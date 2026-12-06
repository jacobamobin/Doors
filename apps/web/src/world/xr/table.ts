/**
 * The city as a tabletop model, for a headset (Apple Vision Pro first). The map round you stands on a
 * round table about 1.3 m across, 1 m in front of you at table height; faces float over their places
 * as photos that always face you, ties run between them as thin tubes, doors stand as pins.
 *
 * Input is the headset's own select (on Vision Pro: look and pinch, a "transient pointer"):
 * - a short pinch on a face opens its card (name, why, door) and lights its ties; on empty space it clears
 * - pinch and drag turns the table; pinch with both hands and pull apart or together to scale it
 * - the - / + / Exit pills in front of the table do the same without gestures
 *
 * Its own WebGL renderer (WebXR on Safari is WebGL only), plain lit materials, no post-processing.
 */
import * as THREE from 'three/webgpu';
import { buildCity } from '../buildings';
import { groundMask } from '../area';
import { initials, portraitSrc, tint } from '../atlas';
import { toLocal } from '../projection';
import type { XrHooks, XrPerson, XrSnapshot, XrTie } from './types';

const TABLE_R = 0.66; // m: the model's radius on the table
const TABLE_H = 0.9; // m: the table top above the floor
const TABLE_D = 1.0; // m: from you to the table's centre
/** eye height assumed when the headset gives no floor (the 'local' space starts at your head) */
const EYE = 1.45;
const ACCENT = '#d4552a', SOFT = '#e7a383', GREY = '#b7b1aa', INK = '#26262c';
const FACE = 0.034; // m: a face's diameter
const FACE_ME = 0.05;
const MAX_PEOPLE = 90;
const MIN_SCALE = 0.5, MAX_SCALE = 2.6;

interface Pickable { kind: 'face' | 'button' | 'more'; id: string; obj: THREE.Object3D; r: number }
interface Face { p: XrPerson; sprite: THREE.Sprite; base: number; y: number; group: Group }
/** people at one place on the table: they fan out round it so every face shows */
interface Group { id: string; ax: number; az: number; members: Face[]; more: THREE.Sprite | null; moreN: number }
/** honeycomb slots, unit spacing: the centre, then each ring of 6r */
const HEX: [number, number][] = [[0, 0]];
for (let r = 1; r <= 4; r++) for (let i = 0; i < 6 * r; i++) {
  const c = Math.floor(i / r), t = (i % r) / r;
  const a0 = (c * Math.PI) / 3 - Math.PI / 2, a1 = ((c + 1) * Math.PI) / 3 - Math.PI / 2;
  HEX.push([(Math.cos(a0) * (1 - t) + Math.cos(a1) * t) * r, (Math.sin(a0) * (1 - t) + Math.sin(a1) * t) * r]);
}
const ringsFor = (n: number) => (n <= 1 ? 0 : n <= 7 ? 1 : n <= 19 ? 2 : n <= 37 ? 3 : 4);
/** a group shows two rings (19 faces) until its "+N" opens it to four */
const FAN_SHOWN = 19;
interface Tie { a: string; b: string; mesh: THREE.Mesh; mat: THREE.MeshBasicNodeMaterial; main: boolean; base: number; col: string }

/** a still copy of everything drawn on the table, with its selection and gestures */
export class Table {
  readonly scene = new THREE.Scene();
  /** placed in the room: the table's centre, at its top */
  readonly root = new THREE.Group();
  /** turns and scales with the gestures */
  readonly turn = new THREE.Group();
  /** the map, in metres, scaled down onto the table */
  readonly map = new THREE.Group();
  /** the table top: it grows and shrinks with the model, the leg stays */
  private plate = new THREE.Group();
  private buttons: THREE.Sprite[] = [];
  private faces = new Map<string, Face>();
  private groups: Group[] = [];
  /** the group opened by its "+N" (four rings) */
  private openGroup: string | null = null;
  /** leaders from each fanned face down to its group's place on the table */
  private leaders: THREE.LineSegments | null = null;
  /** the view the fans were last laid out for: they face whoever looks at the table */
  private viewAz = NaN;
  private viewSin = NaN;
  private viewD = NaN;
  private laidOpen: string | null = null;
  private pinRects: { x: number; z: number; y: number; sp: THREE.Sprite; hot: boolean }[] = [];
  /** every text sprite with its size at a metre: kept a steady size in view */
  private labels: { sp: THREE.Sprite; w: number; h: number }[] = [];
  private lw = new THREE.Vector3();
  private pins = new Map<string, THREE.Vector3>();
  private ties: Tie[] = [];
  private pickables: Pickable[] = [];
  private card: THREE.Sprite | null = null;
  private selected: string | null = null;
  private disposables: { dispose(): void }[] = [];
  private textures: THREE.Texture[] = [];
  scaleK = 1;
  onExit: () => void = () => {};
  /** the runner knows where the viewer is: it calls recentre() with their eye and gaze */
  onRecentre: () => void = () => this.recentre(null, null);
  onSelect: (id: string | null) => void = () => {};

  constructor(private snap: XrSnapshot, floorY: number) {
    this.scene.background = new THREE.Color('#eceae6');
    this.scene.add(new THREE.HemisphereLight('#ffffff', '#d9d2c7', 2.4));
    const sun = new THREE.DirectionalLight('#fffaf2', 1.1);
    sun.position.set(-1.5, 3, 1.2);
    this.scene.add(sun);
    this.root.position.set(0, floorY + TABLE_H, -TABLE_D);
    this.scene.add(this.root);
    this.root.add(this.turn);
    this.turn.add(this.map);
    this.turn.rotation.y = -snap.heading;
    const s = TABLE_R / snap.radius;
    this.map.scale.setScalar(s);
    this.buildRoom(floorY);
    this.buildTable();
    this.buildGround();
    this.buildCity();
    this.buildPins(s);
    this.buildFaces(s);
    this.buildButtons();
  }

  /* ---------- the room and the table ---------- */
  private buildRoom(floorY: number) {
    const floor = this.mesh(new THREE.CircleGeometry(7, 64).rotateX(-Math.PI / 2), new THREE.MeshLambertNodeMaterial({ color: '#dcd7cf' }));
    floor.position.y = floorY;
    this.scene.add(floor);
  }
  private buildTable() {
    const top = this.mesh(new THREE.CylinderGeometry(TABLE_R + 0.05, TABLE_R + 0.05, 0.035, 96), new THREE.MeshLambertNodeMaterial({ color: '#f7f5f1' }));
    top.position.y = -0.02;
    const rim = this.mesh(new THREE.TorusGeometry(TABLE_R + 0.05, 0.004, 8, 128).rotateX(Math.PI / 2), new THREE.MeshLambertNodeMaterial({ color: '#cfc8bd' }));
    rim.position.y = -0.003;
    const leg = this.mesh(new THREE.CylinderGeometry(0.06, 0.16, TABLE_H - 0.04, 32), new THREE.MeshLambertNodeMaterial({ color: '#e4dfd7' }));
    leg.position.y = -(TABLE_H - 0.04) / 2 - 0.035;
    this.plate.add(top, rim);
    this.root.add(this.plate, leg);
  }
  private buildGround() {
    const R = this.snap.radius;
    const geo = new THREE.CircleGeometry(R, 128).rotateX(-Math.PI / 2);
    const area = this.snap.area;
    let map: THREE.Texture | null = null;
    if (area) {
      // the map's own water and parks, read off its ground mask and painted in table colours
      const size = 1024;
      const mask = groundMask(area, R, size);
      const src = mask.getContext('2d')!.getImageData(0, 0, size, size);
      const out = document.createElement('canvas');
      out.width = out.height = size;
      const ctx = out.getContext('2d')!;
      const img = ctx.createImageData(size, size);
      const base = [244, 242, 238], water = [196, 212, 222], park = [214, 226, 202];
      for (let i = 0; i < src.data.length; i += 4) {
        const c = src.data[i] > 128 ? water : src.data[i + 1] > 128 ? park : base;
        img.data[i] = c[0]; img.data[i + 1] = c[1]; img.data[i + 2] = c[2]; img.data[i + 3] = 255;
      }
      ctx.putImageData(img, 0, 0);
      map = new THREE.CanvasTexture(out);
      const tex = map;
      // Lake Ontario from the map's static overview (the area's own water covers rivers and ponds)
      const k = size / (2 * R), o = this.snap.origin;
      void fetch('/geo/gta.json').then((r) => (r.ok ? r.json() : null)).then((j: { features: { properties: { kind: string }; geometry: { type: string; coordinates: number[][][] } }[] } | null) => {
        const lake = j?.features.find((f) => f.properties.kind === 'water' && f.geometry.type === 'Polygon');
        if (!lake) return;
        ctx.beginPath();
        for (const ring of lake.geometry.coordinates) ring.forEach(([lng, lat], i) => {
          const p = toLocal(o, { lat, lng });
          (i ? ctx.lineTo : ctx.moveTo).call(ctx, (p.x + R) * k, (p.z + R) * k);
        });
        ctx.fillStyle = `rgb(${water.join(',')})`;
        ctx.fill('evenodd');
        tex.needsUpdate = true;
      }).catch(() => {});
      map.colorSpace = THREE.SRGBColorSpace;
      map.anisotropy = 4;
      this.textures.push(map);
      // the mask spans -R..R on both axes, row 0 at -z
      const pos = geo.getAttribute('position'), uv = geo.getAttribute('uv');
      for (let i = 0; i < pos.count; i++) uv.setXY(i, (pos.getX(i) + R) / (2 * R), 1 - (pos.getZ(i) + R) / (2 * R));
      uv.needsUpdate = true;
    }
    const ground = this.mesh(geo, new THREE.MeshLambertNodeMaterial({ color: '#ffffff', map }));
    ground.position.y = 0.5;
    this.map.add(ground);
  }
  private buildCity() {
    const area = this.snap.area;
    if (!area) return;
    // the map's own building geometry, with a plain lit material (the map's shader is for its camera)
    const city = buildCity(area, this.snap.radius * 0.985);
    (city.material as THREE.Material).dispose();
    const mesh = this.mesh(city.geometry, new THREE.MeshLambertNodeMaterial({ color: '#fbfaf7' }));
    this.map.add(mesh);
  }

  /* ---------- doors ---------- */
  private buildPins(s: number) {
    const stem = new THREE.CylinderGeometry(0.0018, 0.0018, 1, 8).translate(0, 0.5, 0);
    const head = new THREE.SphereGeometry(0.006, 16, 12);
    const orange = new THREE.MeshLambertNodeMaterial({ color: ACCENT });
    this.disposables.push(stem, head, orange);
    const R = this.snap.radius;
    for (const pin of this.snap.pins) {
      const d = Math.hypot(pin.x, pin.z);
      if (d > R * 0.97) continue;
      const h = pin.hot ? 0.11 : 0.07;
      const at = new THREE.Vector3(pin.x * s, 0, pin.z * s);
      const st = new THREE.Mesh(stem, orange);
      st.position.copy(at);
      st.scale.y = h;
      const hd = new THREE.Mesh(head, orange);
      hd.position.set(at.x, h, at.z);
      if (pin.hot) hd.scale.setScalar(1.5);
      this.turn.add(st, hd);
      this.pins.set(pin.id, new THREE.Vector3(at.x, h, at.z));
      const label = this.textSprite([pin.name, pin.sub], { bold: true, pill: true, accent: pin.hot });
      label.position.set(at.x, h + 0.022, at.z);
      label.center.set(0.5, 0);
      this.turn.add(label);
      this.pinRects.push({ x: at.x, z: at.z, y: h, sp: label, hot: pin.hot });
    }
  }

  /* ---------- people ---------- */
  private buildFaces(s: number) {
    const R = this.snap.radius;
    const me = this.snap.meId;
    const pri = (p: XrPerson) => (p.id === me ? 0 : 10) + (p.inAnswer ? 0 : 5) + (3 - Math.min(3, p.tier));
    const list = [...this.snap.people].sort((a, b) => pri(a) - pri(b) || (a.id < b.id ? -1 : 1)).slice(0, MAX_PEOPLE);
    // people whose faces would touch on the table form one group (you always stand apart); a bigger
    // group then takes in the smaller ones inside its fan, so a crowd fans as one
    const groups: Group[] = [];
    for (const p of list) {
      let x = p.x * s, z = p.z * s;
      const d = Math.hypot(x, z), lim = TABLE_R * 0.95;
      // someone past the table's edge stands on the rim, toward where they are
      if (d > lim) { x *= lim / d; z *= lim / d; }
      const isMe = p.id === me;
      const size = isMe ? FACE_ME : FACE * (p.inAnswer ? 1.15 : p.tier >= 2 ? 1 : 0.82);
      const y = isMe ? 0.07 : 0.05;
      const sprite = new THREE.Sprite(this.faceMaterial(p));
      sprite.scale.setScalar(size);
      sprite.position.set(x, y, z);
      this.turn.add(sprite);
      let g = isMe ? null : groups.find((q) => q.id !== me && Math.hypot(q.ax - x, q.az - z) < FACE * 1.2);
      if (!g) { g = { id: p.id, ax: x, az: z, members: [], more: null, moreN: 0 }; groups.push(g); }
      const f: Face = { p, sprite, base: size, y, group: g };
      g.members.push(f);
      this.faces.set(p.id, f);
      this.pickables.push({ kind: 'face', id: p.id, obj: sprite, r: size * 0.6 });
    }
    const order = [...groups].sort((a, b) => b.members.length - a.members.length);
    const gone = new Set<Group>();
    for (const c of order) {
      if (gone.has(c) || c.id === me || c.members.length < 2) continue;
      for (const o of order) {
        if (o === c || gone.has(o) || o.id === me || o.members.length > c.members.length) continue;
        const reach = ringsFor(Math.min(c.members.length + o.members.length, FAN_SHOWN)) * FACE * 1.3 + FACE * 0.6;
        if (Math.hypot(o.ax - c.ax, o.az - c.az) < reach) { for (const f of o.members) { f.group = c; c.members.push(f); } gone.add(o); }
      }
      c.members.sort((a, b) => pri(a.p) - pri(b.p));
    }
    this.groups = groups.filter((g) => !gone.has(g));
    const lm = new THREE.LineBasicNodeMaterial({ color: '#8d877f', transparent: true, opacity: 0.55 });
    this.leaders = new THREE.LineSegments(new THREE.BufferGeometry(), lm);
    this.disposables.push(lm, this.leaders.geometry);
    this.turn.add(this.leaders);
  }

  /**
   * Lay the groups out for whoever is looking: each group's faces take honeycomb slots round its place
   * in the plane facing the viewer (deeper rows spaced out so they do not hide each other when seen
   * from above), skipping any slot that would touch a face already placed (you first) or a door's
   * label. What does not fit is "+N", under the group. Called when the view has moved enough.
   */
  update(eye: THREE.Vector3) {
    this.turn.updateWorldMatrix(true, false);
    // labels keep their size in view: grow as you step back (never shrink under their size at a metre),
    // and do not grow with the model when it is scaled up
    this.labels = this.labels.filter((l) => l.sp.parent);
    for (const l of this.labels) {
      l.sp.getWorldPosition(this.lw);
      const f = Math.min(2.4, Math.max(1, this.lw.distanceTo(eye))) / (l.sp.parent === this.turn ? this.scaleK : 1);
      l.sp.scale.set(l.w * f, l.h * f, 1);
    }
    const local = this.turn.worldToLocal(eye.clone());
    const az = Math.atan2(local.x, local.z);
    const el = Math.atan2(local.y, Math.hypot(local.x, local.z));
    const da = Math.abs(Math.atan2(Math.sin(az - this.viewAz), Math.cos(az - this.viewAz)));
    if (!(Number.isNaN(this.viewAz) || da > 0.05 || Math.abs(el - this.viewSin) > 0.04 || Math.abs(local.length() - this.viewD) > this.viewD * 0.15 || this.laidOpen !== this.openGroup)) return;
    this.viewAz = az; this.viewSin = el; this.viewD = local.length(); this.laidOpen = this.openGroup;
    this.layout(local);
  }
  private layout(eye: THREE.Vector3) {
    // the viewer's picture, as a pinhole camera at the eye looking at the table's centre: u across,
    // v down, both per unit of depth; a face's radius there is its size over its depth
    const F = new THREE.Vector3(0, 0.05, 0).sub(eye).normalize();
    const Rv = new THREE.Vector3().crossVectors(F, new THREE.Vector3(0, 1, 0)).normalize();
    const Uv = new THREE.Vector3().crossVectors(Rv, F);
    const d = new THREE.Vector3();
    const proj = (x: number, y: number, z: number): [number, number, number] => {
      d.set(x - eye.x, y - eye.y, z - eye.z);
      const depth = Math.max(1e-4, d.dot(F));
      return [d.dot(Rv) / depth, -d.dot(Uv) / depth, depth];
    };
    const occ: [number, number, number][] = [];
    const rects: [number, number, number, number][] = [];
    const seg: number[] = [];
    const hitsRect = (a: number[]) => rects.some((b) => a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3]);
    // doors' labels first (the open door first): a label that would cover another rises a step on a
    // longer stem, up to three; one with no room left is hidden (its pin stays)
    for (const r of [...this.pinRects].sort((a, b) => Number(b.hot) - Number(a.hot))) {
      const lh = r.sp.scale.y, lw = r.sp.scale.x;
      let ok = false;
      for (let k = 0; k < 4 && !ok; k++) {
        const y = r.y + 0.022 + k * (lh + 0.006);
        const [u, v, dep] = proj(r.x, y + lh, r.z);
        const [, vb] = proj(r.x, y, r.z);
        const box = [u - lw / 2 / dep, v, lw / dep, Math.max(0, vb - v)];
        if (hitsRect(box)) continue;
        ok = true;
        r.sp.position.y = y;
        // a raised label hangs on a thin line down to its pin
        if (k > 0) seg.push(r.x, r.y, r.z, r.x, y, r.z);
        const [, vp] = proj(r.x, r.y, r.z);
        // the label and its pin below it
        rects.push(box as [number, number, number, number], [box[0] + box[2] / 2 - 0.004, box[1] + box[3], 0.008, Math.max(0, vp - box[1] - box[3])]);
      }
      r.sp.visible = ok;
    }
    const GAP = 0.0015;
    const free = (u: number, v: number, r: number) =>
      !occ.some(([ou, ov, or]) => Math.hypot(ou - u, ov - v) < or + r + GAP) &&
      !rects.some(([x, y, w, h]) => u + r > x && u - r < x + w && v + r > y && v - r < y + h);
    const me = this.snap.meId;
    const sorted = [...this.groups].sort((a, b) => Number(b.id === me) - Number(a.id === me) || Number(b.members.some((f) => f.p.inAnswer)) - Number(a.members.some((f) => f.p.inAnswer)) || b.members.length - a.members.length);
    const sp = FACE * 1.12;
    for (const g of sorted) {
      const open = this.openGroup === g.id;
      const slots = 1 + 3 * (open ? 4 : 2) * ((open ? 4 : 2) + 1);
      // toward the viewer from this group (T) and to their right (R), on the table; rows nearer the
      // viewer are spaced out by how steeply they look down here, so they read as rows in the picture
      let tx = eye.x - g.ax, tz = eye.z - g.az;
      const hd = Math.hypot(tx, tz) || 1;
      tx /= hd; tz /= hd;
      const rx = tz, rz = -tx;
      const sinEl = Math.min(1, Math.max(0.3, (eye.y - 0.05) / Math.hypot(hd, eye.y - 0.05)));
      let placed = 0, lowV = -Infinity, lowF: Face | null = null;
      for (const f of g.members) {
        let at: [number, number, number] | null = null;
        let pos: [number, number, number] | null = null;
        for (let j = 0; j < slots && !at; j++) {
          const x = g.ax + rx * HEX[j][0] * sp + tx * ((HEX[j][1] * sp) / sinEl), z = g.az + rz * HEX[j][0] * sp + tz * ((HEX[j][1] * sp) / sinEl);
          // never off the table
          if (Math.hypot(x, z) > TABLE_R * 0.99) continue;
          const [u, v, dep] = proj(x, f.y, z);
          const r = f.base / 2 / dep;
          if (free(u, v, r)) { at = [u, v, r]; pos = [x, f.y, z]; }
        }
        f.sprite.visible = !!at;
        if (!at || !pos) continue;
        placed++;
        occ.push(at);
        f.sprite.position.set(pos[0], pos[1], pos[2]);
        if (at[1] > lowV) { lowV = at[1]; lowF = f; }
        // a stem from the group's place on the table up to the face (a leader, when fanned out)
        seg.push(g.ax, 0.002, g.az, pos[0], f.y - f.base / 2, pos[2]);
      }
      const more = g.members.length - placed;
      if (g.more) g.more.visible = false;
      if ((more > 0 || open) && lowF) {
        const text = more > 0 ? `+${more} more` : 'Fold';
        if (!g.more || g.moreN !== more) {
          if (g.more) { this.turn.remove(g.more); this.pickables = this.pickables.filter((p) => p.obj !== g.more); }
          g.more = this.textSprite([text], { bold: true, pill: true });
          g.more.center.set(0.5, 1);
          g.moreN = more;
          this.turn.add(g.more);
          this.pickables.push({ kind: 'more', id: g.id, obj: g.more, r: 0.02 });
        }
        g.more.visible = true;
        // just under one of the group's faces (the lowest in the picture first), else beside one, so it
        // always touches its own group and covers no one
        const shown = g.members.filter((m) => m.sprite.visible).sort((a, b) => proj(b.sprite.position.x, b.y, b.sprite.position.z)[1] - proj(a.sprite.position.x, a.y, a.sprite.position.z)[1]);
        const cand: [number, number, number][] = [];
        for (const m of shown) { const p = m.sprite.position, dz = (m.base / 2 + 0.004) / sinEl; cand.push([p.x + tx * dz, m.y, p.z + tz * dz]); }
        for (const m of shown) { const p = m.sprite.position, dx = m.base / 2 + g.more.scale.x / 2 + 0.004; cand.push([p.x + rx * dx, m.y - m.base / 2, p.z + rz * dx], [p.x - rx * dx, m.y - m.base / 2, p.z - rz * dx]); }
        let pick = cand[0], box: number[] | null = null;
        for (const c of cand) {
          const [u, v, dep] = proj(c[0], c[1], c[2]);
          const w = g.more.scale.x / dep, h = g.more.scale.y / dep;
          const b = [u - w / 2, v, w, h];
          const clear = !hitsRect(b) && !occ.some(([ou, ov, or]) => ou + or > b[0] && ou - or < b[0] + b[2] && ov + or > b[1] && ov - or < b[1] + b[3]);
          if (clear) { pick = c; box = b; break; }
          if (!box) box = b;
        }
        g.more.position.set(pick[0], pick[1], pick[2]);
        if (box) rects.push(box as [number, number, number, number]);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(seg, 3));
    if (this.leaders) { this.leaders.geometry.dispose(); this.leaders.geometry = geo; }
    this.rebuildTies();
    if (this.selected) this.placeCard();
  }
  /** a round photo with its tier ring; initials until the photo loads */
  private faceMaterial(p: XrPerson): THREE.SpriteNodeMaterial {
    const N = 160;
    const cv = document.createElement('canvas');
    cv.width = cv.height = N;
    const ctx = cv.getContext('2d')!;
    const ring = p.id === this.snap.meId || p.tier >= 2 || p.inAnswer ? ACCENT : '#a8a29a';
    const draw = (img: HTMLImageElement | null) => {
      ctx.clearRect(0, 0, N, N);
      ctx.save();
      ctx.beginPath();
      ctx.arc(N / 2, N / 2, N / 2 - 10, 0, Math.PI * 2);
      ctx.clip();
      if (img) {
        const k = Math.max(N / img.width, N / img.height);
        ctx.drawImage(img, (N - img.width * k) / 2, (N - img.height * k) / 2, img.width * k, img.height * k);
      } else {
        const [bg, fg] = tint(p.name);
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, N, N);
        ctx.fillStyle = fg;
        ctx.font = '600 56px Inter, system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(initials(p.name), N / 2, N / 2 + 2);
      }
      ctx.restore();
      ctx.lineWidth = 9;
      ctx.strokeStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(N / 2, N / 2, N / 2 - 10, 0, Math.PI * 2);
      ctx.stroke();
      ctx.lineWidth = 7;
      ctx.strokeStyle = ring;
      ctx.beginPath();
      ctx.arc(N / 2, N / 2, N / 2 - 4, 0, Math.PI * 2);
      ctx.stroke();
    };
    draw(null);
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    this.textures.push(tex);
    const src = portraitSrc(p.photo, 128);
    if (src) {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => { draw(img); tex.needsUpdate = true; };
      img.src = src;
    }
    const mat = new THREE.SpriteNodeMaterial({ map: tex, transparent: true, depthWrite: false });
    mat.alphaTest = 0.02;
    this.disposables.push(mat);
    return mat;
  }

  /* ---------- ties ---------- */
  private endOf(id: string): THREE.Vector3 | null {
    let f = this.faces.get(id);
    // someone folded into their group's "+N" ties to the group's first face
    if (f && !f.sprite.visible) f = f.group.members.find((m) => m.sprite.visible);
    if (f) return f.sprite.position.clone().setY(f.sprite.position.y - f.base * 0.5);
    return this.pins.get(id)?.clone() ?? null;
  }
  private rebuildTies() {
    for (const t of this.ties) { this.turn.remove(t.mesh); t.mesh.geometry.dispose(); t.mat.dispose(); }
    this.ties = [];
    this.buildTies();
    if (this.selected) this.light(this.selected);
  }
  private buildTies() {
    const col = { accent: ACCENT, soft: SOFT, grey: GREY } as const;
    for (const t of this.snap.ties) {
      const a = this.endOf(t.a), b = this.endOf(t.b);
      if (!a || !b || a.distanceTo(b) < 0.004) continue;
      const span = a.distanceTo(b);
      const mid = a.clone().add(b).multiplyScalar(0.5);
      mid.y = Math.max(a.y, b.y) + 0.03 + span * 0.28;
      const curve = new THREE.QuadraticBezierCurve3(a, mid, b);
      const r = t.main ? 0.0017 : 0.0011;
      const geo = new THREE.TubeGeometry(curve, Math.max(12, Math.round(span * 120)), r, 5, false);
      const mat = new THREE.MeshBasicNodeMaterial({ color: col[t.tone], transparent: true, opacity: t.tone === 'grey' ? 0.75 : 0.95, depthWrite: false });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.renderOrder = 1;
      this.turn.add(mesh);
      this.ties.push({ a: t.a, b: t.b, mesh, mat, main: t.main, base: mat.opacity, col: col[t.tone] });
    }
  }

  /* ---------- the controls in front of the table ---------- */
  private buildButtons() {
    // − + Recentre Exit, side by side in front of the table at a reach you can pinch
    const row: [string, string][] = [['less', '−'], ['more', '+'], ['recentre', 'Recentre'], ['exit', 'Exit']];
    const made = row.map(([id, text]) => ({ id, b: this.textSprite([text], { bold: true, pill: true, accent: id === 'exit', big: true }) }));
    const GAP = 0.014;
    const total = made.reduce((w, m) => w + m.b.scale.x, 0) + GAP * (made.length - 1);
    let x = -total / 2;
    for (const { id, b } of made) {
      b.position.set(x + b.scale.x / 2, 0.05, TABLE_R + 0.1);
      x += b.scale.x + GAP;
      this.root.add(b);
      this.buttons.push(b);
      this.pickables.push({ kind: 'button', id, obj: b, r: Math.max(0.025, b.scale.y * 0.7) });
    }
    // the buttons keep their size: they sit side by side
    this.labels = this.labels.filter((l) => !this.buttons.includes(l.sp));
  }

  /* ---------- selection ---------- */
  select(id: string | null) {
    if (id === this.selected) id = null;
    this.selected = id;
    this.light(id);
    this.placeCard();
    this.onSelect(id);
  }
  private light(id: string | null) {
    for (const t of this.ties) {
      const on = !id || t.a === id || t.b === id;
      t.mat.opacity = id ? (on ? 1 : 0.12) : t.base;
      t.mat.color.set(id && on ? ACCENT : t.col);
    }
    for (const f of this.faces.values()) {
      const lit = !id || f.p.id === id || this.ties.some((t) => (t.a === id && t.b === f.p.id) || (t.b === id && t.a === f.p.id));
      f.sprite.scale.setScalar(f.base * (f.p.id === id ? 1.35 : 1));
      (f.sprite.material as THREE.SpriteNodeMaterial).opacity = lit ? 1 : 0.35;
    }
  }
  private placeCard() {
    if (this.card) { this.card.parent?.remove(this.card); (this.card.material as THREE.Material).dispose(); this.card = null; }
    const id = this.selected;
    if (id) {
      const f = this.faces.get(id);
      if (f) {
        const lines = [f.p.name, f.p.why, f.p.door ? `Door: ${f.p.door}` : ''].filter(Boolean);
        const card = this.textSprite(lines, { card: true });
        card.center.set(0.5, 0);
        card.position.copy(f.sprite.position).setY(f.sprite.position.y + f.base * 0.85);
        this.turn.add(card);
        this.card = card;
      }
    }
  }
  get current() { return this.selected; }
  buttonBoxes(camera: THREE.Camera, w: number, h: number) {
    const v = new THREE.Vector3();
    return this.buttons.map((b, i) => { b.getWorldPosition(v); v.project(camera); return { i, x: Math.round((v.x * 0.5 + 0.5) * w), y: Math.round((-v.y * 0.5 + 0.5) * h) }; });
  }
  /** for automated checks: each shown face and "+N" as drawn by this camera (centre and radius in px) */
  drawn(camera: THREE.Camera, w: number, h: number) {
    const v = new THREE.Vector3(), e = new THREE.Vector3();
    const out: { id: string; x: number; y: number; r: number }[] = [];
    const at = (o: THREE.Object3D, rad: number, id: string) => {
      o.getWorldPosition(v);
      const d = v.distanceTo(camera.position);
      e.copy(v).project(camera);
      const fov = (camera as THREE.PerspectiveCamera).fov ?? 60;
      out.push({ id, x: (e.x * 0.5 + 0.5) * w, y: (-e.y * 0.5 + 0.5) * h, r: (rad * this.scaleK / (2 * d * Math.tan((fov * Math.PI) / 360))) * h });
    };
    for (const f of this.faces.values()) if (f.sprite.visible) at(f.sprite, f.sprite.scale.x / 2, f.p.id);
    return out;
  }
  get stats() { return { people: this.snap.people.length, faces: this.faces.size, pins: this.pins.size, ties: this.ties.length, snapPins: this.snap.pins.length, snapTies: this.snap.ties.length }; }

  /** what a ray (in the room's space) hits first: a face or a button, else null */
  pick(origin: THREE.Vector3, dir: THREE.Vector3): Pickable | null {
    let best: Pickable | null = null, bestT = Infinity;
    const w = new THREE.Vector3();
    for (const p of this.pickables) {
      if (!p.obj.visible) continue;
      p.obj.getWorldPosition(w);
      const t = w.clone().sub(origin).dot(dir);
      if (t <= 0) continue;
      const d = origin.clone().addScaledVector(dir, t).distanceTo(w);
      // a look-and-pinch lands a degree or two off: anything within 1.5° of the ray counts, and of
      // those the one nearest the ray (by angle) wins, buttons first when they tie
      const r = p.r * (p.kind === 'face' ? this.scaleK : 1);
      const ang = Math.max(0, d - r) / t;
      if (ang < 0.026 && ang + (p.kind === 'button' ? -0.001 : 0) < bestT) { best = p; bestT = ang; }
    }
    return best;
  }
  /** a short pinch or a click: open a face, press a button, or clear */
  tap(origin: THREE.Vector3, dir: THREE.Vector3) {
    const hit = this.pick(origin, dir);
    if (!hit) { if (this.selected) this.select(null); return; }
    if (hit.kind === 'face') this.select(hit.id);
    // "+N" opens its group to four rings (or folds it again); the next update lays it out
    else if (hit.kind === 'more') this.openGroup = this.openGroup === hit.id ? null : hit.id;
    else if (hit.id === 'exit') this.onExit();
    else if (hit.id === 'recentre') this.onRecentre();
    else this.setScale(this.scaleK * (hit.id === 'more' ? 1.25 : 0.8));
  }
  openFor(id: string) {
    // '*': the biggest group
    const g = id === '*' ? [...this.groups].sort((a, b) => b.members.length - a.members.length)[0] : this.faces.get(id)?.group;
    if (g) this.openGroup = this.openGroup === g.id ? null : g.id;
  }
  /**
   * Put the table back the way it started: its map turned as the map was, at its first size and, given
   * the viewer's eye and gaze, a metre in front of them at table height, its near side toward them.
   */
  recentre(eye: THREE.Vector3 | null, gaze: THREE.Vector3 | null) {
    this.turn.rotation.y = -this.snap.heading;
    this.setScale(1);
    if (eye && gaze) {
      const fx = gaze.x, fz = gaze.z, n = Math.hypot(fx, fz);
      if (n > 1e-3) {
        this.root.position.set(eye.x + (fx / n) * TABLE_D, this.root.position.y, eye.z + (fz / n) * TABLE_D);
        this.root.rotation.y = Math.atan2(-fx / n, -fz / n);
      }
    }
    this.viewAz = NaN;
  }
  rotateBy(rad: number) { this.turn.rotation.y += rad; }
  setScale(k: number) {
    this.scaleK = Math.min(MAX_SCALE, Math.max(MIN_SCALE, k));
    this.turn.scale.setScalar(this.scaleK);
    this.plate.scale.set(this.scaleK, 1, this.scaleK);
    for (const b of this.buttons) b.position.z = (TABLE_R + 0.05) * this.scaleK + 0.06;
  }

  /* ---------- helpers ---------- */
  private mesh(g: THREE.BufferGeometry, m: THREE.Material) {
    this.disposables.push(g, m);
    return new THREE.Mesh(g, m);
  }
  /** a camera-facing label drawn on a canvas; its size is in metres */
  private textSprite(lines: string[], o: { bold?: boolean; pill?: boolean; accent?: boolean; big?: boolean; card?: boolean }): THREE.Sprite {
    // drawn at twice the pixels for a sharp edge in a headset; the sprite's metres stay set by k below
    const px = (o.card ? 30 : o.big ? 34 : 26) * 2;
    const pad = (o.card ? 28 : 18) * 2;
    const cv = document.createElement('canvas');
    const ctx = cv.getContext('2d')!;
    const fonts = lines.map((_, i) => `${i === 0 && (o.bold || o.card) ? 700 : 500} ${i === 0 ? px : px * 0.82}px Inter, system-ui, sans-serif`);
    const maxW = (o.card ? 760 : 900) * 2;
    // wrap the card's lines; labels stay on one line each
    const rows: { text: string; font: string; colour: string }[] = [];
    lines.forEach((l, i) => {
      ctx.font = fonts[i];
      const colour = i === 0 ? (o.accent && !o.pill ? ACCENT : INK) : '#5d5a60';
      if (!o.card) { rows.push({ text: l, font: fonts[i], colour }); return; }
      let cur = '';
      for (const w of l.split(/\s+/)) {
        const next = cur ? cur + ' ' + w : w;
        if (ctx.measureText(next).width > maxW && cur) { rows.push({ text: cur, font: fonts[i], colour }); cur = w; }
        else cur = next;
      }
      if (cur) rows.push({ text: cur, font: fonts[i], colour });
    });
    const lh = (r: { font: string }) => (r.font.includes(` ${px}px`) ? px * 1.3 : px * 1.12);
    let w = 0;
    for (const r of rows) { ctx.font = r.font; w = Math.max(w, ctx.measureText(r.text).width); }
    const h = rows.reduce((s, r) => s + lh(r), 0);
    cv.width = Math.ceil(w + pad * 2);
    cv.height = Math.ceil(h + pad * 1.4);
    const radius = o.pill && rows.length === 1 ? cv.height / 2 : 44;
    ctx.fillStyle = o.pill && o.accent ? ACCENT : 'rgba(255,255,255,0.96)';
    ctx.beginPath();
    ctx.roundRect(0, 0, cv.width, cv.height, radius);
    ctx.fill();
    if (!(o.pill && o.accent)) { ctx.strokeStyle = 'rgba(20,20,30,0.14)'; ctx.lineWidth = 4; ctx.stroke(); }
    let y = pad * 0.7;
    ctx.textBaseline = 'top';
    ctx.textAlign = 'center';
    for (const r of rows) {
      ctx.font = r.font;
      ctx.fillStyle = o.pill && o.accent ? '#ffffff' : r.colour;
      if (o.card) { ctx.textAlign = 'left'; ctx.fillText(r.text, pad, y + 2); }
      else ctx.fillText(r.text, cv.width / 2, y + 2);
      y += lh(r);
    }
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    this.textures.push(tex);
    // over the buildings: a label half hidden by a tower cannot be read
    const mat = new THREE.SpriteNodeMaterial({ map: tex, transparent: true, depthWrite: false, depthTest: false });
    const sp = new THREE.Sprite(mat);
    // a label's first line is about 1.5 cm tall at a metre (about 0.9°, an easy read in a headset); the
    // card's lines a little more; update() keeps that size in view as you lean in or step back
    const k = (o.card ? 0.00052 : o.big ? 0.00052 : 0.00045) / 2;
    sp.scale.set(cv.width * k, cv.height * k, 1);
    this.labels.push({ sp, w: cv.width * k, h: cv.height * k });
    sp.renderOrder = o.card ? 10 : 3;
    if (!o.card) this.disposables.push(mat);
    return sp;
  }

  /**
   * A still copy of the table for Apple's Quick Look (USDZ): the map, its buildings, doors, ties and faces with
   * plain materials, in metres, the table top resting at y = 0. No room, leg, buttons or card. Faces and labels
   * (sprites here) become upright cards facing the way you look at the table.
   */
  exportModel(): THREE.Group {
    this.root.updateMatrixWorld(true);
    const out = new THREE.Group();
    const inv = this.root.matrixWorld.clone().invert();
    type Src = THREE.Material & { color?: THREE.Color; map?: THREE.Texture | null };
    const made = new Map<THREE.Material, THREE.MeshStandardMaterial>();
    const std = (m: Src, glow: boolean) => {
      let s = made.get(m);
      if (!s) {
        const map = m.map ?? null;
        s = new THREE.MeshStandardMaterial({ color: m.color?.clone() ?? new THREE.Color('#ffffff'), map, roughness: 0.85, metalness: 0, transparent: m.transparent, opacity: m.opacity });
        // photos and labels keep their own colours whatever the room's light
        if (glow && map) { s.emissive = new THREE.Color('#ffffff'); s.emissiveMap = map; s.emissiveIntensity = 0.85; s.alphaTest = 0.05; }
        made.set(m, s);
      }
      return s;
    };
    const tieMeshes = new Set<THREE.Object3D>(this.ties.map((t) => t.mesh));
    const skip = new Set<THREE.Object3D>([...this.buttons, ...(this.card ? [this.card] : []), ...tieMeshes]);
    const faceOf = new Map<THREE.Object3D, Face>([...this.faces.values()].map((f) => [f.sprite, f]));
    const card = new THREE.PlaneGeometry(1, 1);
    const ws = new THREE.Vector3(), wp = new THREE.Vector3();
    // in Quick Look the model is seen from further off than at a table: faces and labels are drawn bigger
    const FACE_K = 2.2, LABEL_K = 1.5;
    /** where each face's centre ends up, in the model's space: the ties and distance labels hang off it */
    const faceAt = new Map<string, { at: THREE.Vector3; size: number }>();
    /** an upright card, seen from both sides (USDZ has no double-sided materials: a second card faces back) */
    const upright = (mat: THREE.Material, w: number, h: number, at: THREE.Vector3) => {
      for (const turn of [0, Math.PI]) {
        const m = new THREE.Mesh(card, mat);
        m.scale.set(w, h, 1);
        m.position.copy(at);
        m.rotation.y = turn;
        out.add(m);
      }
    };
    const take = (o: THREE.Object3D) => {
      if (skip.has(o)) return;
      if ((o as THREE.Sprite).isSprite) {
        const sp = o as THREE.Sprite;
        sp.getWorldScale(ws);
        sp.getWorldPosition(wp).applyMatrix4(inv);
        const f = faceOf.get(sp);
        const k = f ? FACE_K : LABEL_K;
        const w = (ws.x / this.root.scale.x) * k, h = (ws.y / this.root.scale.y) * k;
        const at = new THREE.Vector3(wp.x + (0.5 - sp.center.x) * w, wp.y + (0.5 - sp.center.y) * h, wp.z);
        // a bigger face stands higher, so it clears the buildings
        if (f) { at.y += (k - 1) * h * 0.5; faceAt.set(f.p.id, { at, size: w }); }
        upright(std(sp.material as unknown as Src, true), w, h, at);
        return;
      }
      if (!(o as THREE.Mesh).isMesh) return;
      const src = o as THREE.Mesh;
      const m = new THREE.Mesh(src.geometry, std(src.material as Src, false));
      new THREE.Matrix4().multiplyMatrices(inv, src.matrixWorld).decompose(m.position, m.quaternion, m.scale);
      out.add(m);
    };
    this.plate.traverseVisible(take);
    this.turn.traverseVisible(take);
    // the ties, thick enough to see from across a room, from face to face (or to a door's pin)
    const tone = { accent: ACCENT, soft: SOFT, grey: GREY } as const;
    const tieMat = new Map<string, THREE.MeshStandardMaterial>();
    const pinAt = (id: string) => { const p = this.pins.get(id); return p ? p.clone().applyMatrix4(this.turn.matrixWorld).applyMatrix4(inv) : null; };
    const endAt = (id: string) => { const f = faceAt.get(id); return f ? f.at.clone().setY(f.at.y - f.size * 0.5) : pinAt(id); };
    // the map's own ties, then a tie from you to everyone else on the table the map has not already tied to you
    const ties: XrTie[] = [...this.snap.ties];
    const tied = new Set(ties.flatMap((t) => (t.a === this.snap.meId ? [t.b] : t.b === this.snap.meId ? [t.a] : [])));
    for (const p of this.snap.people) {
      if (p.id === this.snap.meId || tied.has(p.id) || !faceAt.has(p.id) || p.tier < 1) continue;
      ties.push({ a: this.snap.meId, b: p.id, tone: p.tier >= 2 || p.inAnswer ? 'soft' : 'grey', main: p.inAnswer });
    }
    for (const t of ties) {
      const a = endAt(t.a), b = endAt(t.b);
      if (!a || !b || a.distanceTo(b) < 0.004) continue;
      const span = a.distanceTo(b);
      const mid = a.clone().add(b).multiplyScalar(0.5);
      mid.y = Math.max(a.y, b.y) + 0.03 + span * 0.28;
      const key = t.tone;
      let mat = tieMat.get(key);
      if (!mat) { mat = new THREE.MeshStandardMaterial({ color: tone[t.tone], emissive: tone[t.tone], emissiveIntensity: 0.5, roughness: 0.6 }); tieMat.set(key, mat); }
      const geo = new THREE.TubeGeometry(new THREE.QuadraticBezierCurve3(a, mid, b), Math.max(12, Math.round(span * 80)), t.main ? 0.0042 : 0.0028, 6, false);
      out.add(new THREE.Mesh(geo, mat));
    }
    // someone further than the table reaches stands on its rim: say how far they really are
    const lim = this.snap.radius * 0.95;
    for (const p of this.snap.people) {
      const d = Math.hypot(p.x, p.z), f = faceAt.get(p.id);
      if (d <= lim || !f) continue;
      const txt = d >= 10_000 ? `${Math.round(d / 1000)} km` : d >= 1000 ? `${(d / 1000).toFixed(1)} km` : `${Math.round(d)} m`;
      const sp = this.textSprite([txt], { pill: true });
      const w = sp.scale.x * LABEL_K, h = sp.scale.y * LABEL_K;
      upright(std(sp.material as unknown as Src, true), w, h, new THREE.Vector3(f.at.x, f.at.y + f.size * 0.5 + h * 0.6, f.at.z));
    }
    // the table top's underside sits 3.75 cm below its surface: lift it so it rests on what Quick Look puts it on
    out.position.y = 0.04;
    const wrap = new THREE.Group();
    wrap.add(out);
    // the exporter writes each object's own matrix, which three only fills in on an update
    wrap.updateMatrixWorld(true);
    return wrap;
  }

  dispose() {
    for (const t of this.ties) { t.mesh.geometry.dispose(); t.mat.dispose(); }
    for (const d of this.disposables) d.dispose();
    for (const t of this.textures) t.dispose();
    if (this.card) (this.card.material as THREE.Material).dispose();
  }
}

/* ---------- a headset session ---------- */
export async function runImmersive(session: XRSession, hooks: XrHooks, done: () => void) {
  let floor = true;
  try { await session.requestReferenceSpace('local-floor'); } catch { floor = false; }
  const canvas = document.createElement('canvas');
  const renderer = new THREE.WebGPURenderer({ canvas, antialias: true, forceWebGL: true });
  renderer.xr.enabled = true;
  renderer.xr.setReferenceSpaceType(floor ? 'local-floor' : 'local');
  await renderer.init();
  const table = new Table(hooks.snapshot(), floor ? 0 : -EYE);
  const camera = new THREE.PerspectiveCamera(60, 1, 0.02, 40);
  const eyeV = new THREE.Vector3(), gazeV = new THREE.Vector3();
  table.onExit = () => { void session.end(); };
  // Recentre: the table a metre in front of where you look now (the session's origin may face anywhere)
  const xrCam = () => renderer.xr.getCamera();
  // from the frame's own viewer pose (the three camera only catches up inside render)
  let pose: XRViewerPose | null = null;
  table.onRecentre = () => {
    if (!pose) { table.recentre(null, null); return; }
    const m = new THREE.Matrix4().fromArray(pose.transform.matrix);
    table.recentre(eyeV.setFromMatrixPosition(m).clone(), gazeV.set(0, 0, -1).transformDirection(m).clone());
  };
  let placed = false;
  table.onSelect = (id) => hooks.select?.(id);

  // pinches: a short one is a tap; held ones turn (one hand) or scale (two hands)
  interface Hold { src: XRInputSource; t0: number; ray: { o: THREE.Vector3; d: THREE.Vector3 } | null; start: THREE.Vector3 | null; last: THREE.Vector3 | null; moved: number }
  const holds = new Map<XRInputSource, Hold>();
  let spread0 = 0, scale0 = 1;
  const ref = () => renderer.xr.getReferenceSpace();
  const handAt = (frame: XRFrame, src: XRInputSource): THREE.Vector3 | null => {
    const space = src.gripSpace ?? src.targetRaySpace;
    const r = ref();
    const pose = r ? frame.getPose(space, r) : null;
    if (!pose) return null;
    const p = pose.transform.position;
    return new THREE.Vector3(p.x, p.y, p.z);
  };
  const rayOf = (frame: XRFrame, src: XRInputSource) => {
    const r = ref();
    const pose = r ? frame.getPose(src.targetRaySpace, r) : null;
    if (!pose) return null;
    const m = new THREE.Matrix4().fromArray(pose.transform.matrix);
    const o = new THREE.Vector3().setFromMatrixPosition(m);
    const d = new THREE.Vector3(0, 0, -1).transformDirection(m);
    return { o, d };
  };
  const onStart = (e: XRInputSourceEvent) => {
    const at = handAt(e.frame, e.inputSource);
    holds.set(e.inputSource, { src: e.inputSource, t0: performance.now(), ray: rayOf(e.frame, e.inputSource), start: at, last: at, moved: 0 });
    if (holds.size === 2) {
      const [a, b] = [...holds.values()];
      spread0 = a.last && b.last ? a.last.distanceTo(b.last) : 0;
      scale0 = table.scaleK;
    }
  };
  const onEnd = (e: XRInputSourceEvent) => {
    const h = holds.get(e.inputSource);
    holds.delete(e.inputSource);
    if (!h) return;
    // a pinch that barely moved, alone, is a tap on whatever was looked at when it began
    if (holds.size === 0 && h.moved < 0.02 && performance.now() - h.t0 < 700 && h.ray) table.tap(h.ray.o, h.ray.d);
  };
  session.addEventListener('selectstart', onStart as EventListener);
  session.addEventListener('selectend', onEnd as EventListener);

  renderer.setAnimationLoop((_t: number, frame?: XRFrame) => {
    if (frame && holds.size) {
      for (const h of holds.values()) {
        const at = handAt(frame, h.src);
        if (!at) continue;
        if (h.start) h.moved = Math.max(h.moved, at.distanceTo(h.start));
        if (holds.size === 1 && h.last && h.moved >= 0.02) table.rotateBy((at.x - h.last.x) * 5);
        h.last = at;
      }
      if (holds.size === 2 && spread0 > 0.02) {
        const [a, b] = [...holds.values()];
        if (a.last && b.last) table.setScale(scale0 * (a.last.distanceTo(b.last) / spread0));
      }
    }
    // the first frame with a head pose puts the table in front of you
    const r = ref();
    pose = frame && r ? frame.getViewerPose(r) ?? null : null;
    if (!placed && pose) { placed = true; table.onRecentre(); }
    // the fans and labels face the viewer: from the headset's own camera
    if (pose) { const p = pose.transform.position; eyeV.set(p.x, p.y, p.z); } else xrCam().getWorldPosition(eyeV);
    table.update(eyeV);
    renderer.render(table.scene, camera);
  });
  session.addEventListener('end', () => {
    renderer.setAnimationLoop(null);
    table.dispose();
    renderer.dispose();
    hooks.pause(false);
    done();
  });
  try {
    await renderer.xr.setSession(session);
  } catch (e) {
    // the 'end' handler above tidies up (and starts the map again)
    void session.end().catch(() => {});
    throw e;
  }
  hooks.pause(true);
}

/* ---------- the desktop emulation (?xr=emu) ---------- */
/**
 * The same table in a full-window overlay, seen from where you would stand. Click a face (or a pill)
 * to tap it, drag to turn the table, scroll to scale, Esc or Exit to leave. `window.__xr` drives it
 * for automated checks.
 */
export async function runEmulated(hooks: XrHooks, done: () => void) {
  const wrap = document.createElement('div');
  Object.assign(wrap.style, { position: 'fixed', inset: '0', zIndex: '1000', background: '#eceae6', cursor: 'grab', touchAction: 'none' } as Partial<CSSStyleDeclaration>);
  wrap.dataset.xr = 'emu';
  const canvas = document.createElement('canvas');
  Object.assign(canvas.style, { width: '100%', height: '100%', display: 'block' });
  wrap.appendChild(canvas);
  const note = document.createElement('div');
  note.textContent = 'Headset preview · click a face · drag to turn · scroll to scale · Esc to leave';
  Object.assign(note.style, { position: 'absolute', left: '50%', bottom: '18px', transform: 'translateX(-50%)', font: '500 12px Inter, system-ui, sans-serif', color: '#6b6a70', background: 'rgba(255,255,255,0.9)', padding: '6px 12px', borderRadius: '999px', pointerEvents: 'none' } as Partial<CSSStyleDeclaration>);
  wrap.appendChild(note);
  document.body.appendChild(wrap);
  const renderer = new THREE.WebGPURenderer({ canvas, antialias: true, forceWebGL: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  const size = () => { renderer.setSize(wrap.clientWidth, wrap.clientHeight, false); camera.aspect = wrap.clientWidth / wrap.clientHeight; camera.updateProjectionMatrix(); };
  const camera = new THREE.PerspectiveCamera(58, 1, 0.02, 40);
  // standing a step back from the table, eyes at 1.6 m
  camera.position.set(0, 1.78, 0.62);
  camera.lookAt(0, TABLE_H, -TABLE_D);
  await renderer.init();
  size();
  const table = new Table(hooks.snapshot(), 0);
  hooks.pause(true);
  table.onSelect = (id) => hooks.select?.(id);
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    renderer.setAnimationLoop(null);
    removeEventListener('resize', size);
    removeEventListener('keydown', key);
    table.dispose();
    renderer.dispose();
    wrap.remove();
    delete (window as unknown as { __xr?: unknown }).__xr;
    hooks.pause(false);
    done();
  };
  table.onExit = end;
  const key = (e: KeyboardEvent) => { if (e.key === 'Escape') end(); };
  addEventListener('resize', size);
  addEventListener('keydown', key);
  const rayAt = (x: number, y: number) => {
    const r = wrap.getBoundingClientRect();
    const ndc = new THREE.Vector2(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1);
    const rc = new THREE.Raycaster();
    rc.setFromCamera(ndc, camera);
    return rc.ray;
  };
  let down: { x: number; y: number; lx: number; moved: number } | null = null;
  wrap.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, lx: e.clientX, moved: 0 }; wrap.setPointerCapture(e.pointerId); wrap.style.cursor = 'grabbing'; });
  wrap.addEventListener('pointermove', (e) => {
    if (!down) return;
    down.moved = Math.max(down.moved, Math.hypot(e.clientX - down.x, e.clientY - down.y));
    if (down.moved > 4) table.rotateBy((e.clientX - down.lx) * 0.008);
    down.lx = e.clientX;
  });
  wrap.addEventListener('pointerup', (e) => {
    wrap.style.cursor = 'grab';
    if (down && down.moved <= 4) { const r = rayAt(e.clientX, e.clientY); table.tap(r.origin, r.direction); }
    down = null;
  });
  wrap.addEventListener('wheel', (e) => { e.preventDefault(); table.setScale(table.scaleK * Math.exp(-e.deltaY * 0.0015)); }, { passive: false });
  // for automated checks: tap a face by id, or at a screen point; turn; scale; leave
  (window as unknown as { __xr: unknown }).__xr = {
    select: (id: string | null) => table.select(id),
    tapAt: (x: number, y: number) => { const r = rayAt(x, y); table.tap(r.origin, r.direction); },
    rotate: (rad: number) => table.rotateBy(rad),
    scale: (k: number) => table.setScale(k),
    exit: end,
    get selected() { return table.current; },
    get stats() { return table.stats; },
    /** shown faces as drawn, and how many pairs overlap */
    faces: () => {
      const d = table.drawn(camera, wrap.clientWidth, wrap.clientHeight);
      let over = 0;
      for (let i = 0; i < d.length; i++) for (let j = i + 1; j < d.length; j++) if (Math.hypot(d[i].x - d[j].x, d[i].y - d[j].y) < d[i].r + d[j].r - 1) over++;
      return { shown: d.length, overlaps: over };
    },
    /** open (or fold) a group by one of its people */
    open: (id: string) => table.openFor(id),
    recentre: () => table.onRecentre(),
    /** the buttons' screen boxes, for clicking them in checks */
    buttons: () => table.buttonBoxes(camera, wrap.clientWidth, wrap.clientHeight),
  };
  renderer.setAnimationLoop(() => { table.update(camera.position); renderer.render(table.scene, camera); });
}

/* ---------- Apple Quick Look (Vision Pro, iPhone, iPad) ---------- */
/**
 * The table as a USDZ model, opened in Quick Look: on Vision Pro it stands in your room with the Safari window
 * still behind it (pinch and drag to move it, two hands to scale). `?ql=file` saves the file instead, for checking.
 */
export async function openQuickLook(hooks: XrHooks): Promise<void> {
  const table = new Table(hooks.snapshot(), 0);
  const eye = new THREE.Vector3(0, 1.6, 0);
  table.update(eye);
  // the faces' photos load on their own: give them a moment, then lay the fans out again
  await new Promise((r) => setTimeout(r, 1500));
  table.update(eye);
  const { USDZExporter } = await import('three/addons/exporters/USDZExporter.js');
  const model = table.exportModel();
  const buf = await new USDZExporter().parseAsync(model as never, {
    quickLookCompatible: true,
    ar: { anchoring: { type: 'plane' }, planeAnchoring: { alignment: 'horizontal' } },
  });
  table.dispose();
  const url = URL.createObjectURL(new Blob([buf], { type: 'model/vnd.usdz+zip' }));
  const a = document.createElement('a');
  if (new URLSearchParams(location.search).get('ql') === 'file') a.download = 'doors-map.usdz';
  else a.rel = 'ar';
  a.href = url;
  // Safari opens Quick Look only for an ar link that holds an image
  a.appendChild(document.createElement('img'));
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 120_000);
}
