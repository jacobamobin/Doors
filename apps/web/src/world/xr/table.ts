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
import type { XrHooks, XrPerson, XrSnapshot } from './types';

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
  private pinRects: { x: number; z: number; y: number; w: number; h: number }[] = [];
  private pins = new Map<string, THREE.Vector3>();
  private ties: Tie[] = [];
  private pickables: Pickable[] = [];
  private card: THREE.Sprite | null = null;
  private selected: string | null = null;
  private disposables: { dispose(): void }[] = [];
  private textures: THREE.Texture[] = [];
  scaleK = 1;
  onExit: () => void = () => {};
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
      this.pinRects.push({ x: at.x, z: at.z, y: h, w: label.scale.x, h: label.scale.y + 0.022 });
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
    for (const r of this.pinRects) {
      const [u, v, dep] = proj(r.x, r.y + r.h, r.z);
      const [, vb] = proj(r.x, r.y, r.z);
      rects.push([u - r.w / 2 / dep, v, r.w / dep, Math.max(0, vb - v)]);
    }
    const GAP = 0.0015;
    const free = (u: number, v: number, r: number) =>
      !occ.some(([ou, ov, or]) => Math.hypot(ou - u, ov - v) < or + r + GAP) &&
      !rects.some(([x, y, w, h]) => u + r > x && u - r < x + w && v + r > y && v - r < y + h);
    const me = this.snap.meId;
    const sorted = [...this.groups].sort((a, b) => Number(b.id === me) - Number(a.id === me) || Number(b.members.some((f) => f.p.inAnswer)) - Number(a.members.some((f) => f.p.inAnswer)) || b.members.length - a.members.length);
    const seg: number[] = [];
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
        // just under the group's lowest face in the picture: nearer the viewer on the table
        const p = lowF.sprite.position, dz = (lowF.base / 2 + 0.004) / sinEl;
        g.more.position.set(p.x + tx * dz, lowF.y, p.z + tz * dz);
        const [u, v, dep] = proj(g.more.position.x, lowF.y, g.more.position.z);
        const w = g.more.scale.x / dep, h = g.more.scale.y / dep;
        rects.push([u - w / 2, v, w, h]);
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
    const row: [string, string, number][] = [['less', '−', -0.12], ['more', '+', -0.05], ['exit', 'Exit', 0.07]];
    for (const [id, text, x] of row) {
      const b = this.textSprite([text], { bold: true, pill: true, accent: id === 'exit', big: true });
      b.position.set(x, 0.05, TABLE_R + 0.1);
      this.root.add(b);
      this.buttons.push(b);
      this.pickables.push({ kind: 'button', id, obj: b, r: 0.03 });
    }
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
      const r = p.r * (p.kind === 'face' ? this.scaleK : 1) * 1.15;
      if (d < r && t < bestT) { best = p; bestT = t; }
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
    else this.setScale(this.scaleK * (hit.id === 'more' ? 1.25 : 0.8));
  }
  openFor(id: string) {
    // '*': the biggest group
    const g = id === '*' ? [...this.groups].sort((a, b) => b.members.length - a.members.length)[0] : this.faces.get(id)?.group;
    if (g) this.openGroup = this.openGroup === g.id ? null : g.id;
  }
  rotateBy(rad: number) { this.turn.rotation.y += rad; }
  setScale(k: number) {
    this.scaleK = Math.min(MAX_SCALE, Math.max(MIN_SCALE, k));
    this.turn.scale.setScalar(this.scaleK);
    this.plate.scale.set(this.scaleK, 1, this.scaleK);
    for (const b of this.buttons) b.position.z = (TABLE_R + 0.05) * this.scaleK + 0.05;
  }

  /* ---------- helpers ---------- */
  private mesh(g: THREE.BufferGeometry, m: THREE.Material) {
    this.disposables.push(g, m);
    return new THREE.Mesh(g, m);
  }
  /** a camera-facing label drawn on a canvas; its size is in metres */
  private textSprite(lines: string[], o: { bold?: boolean; pill?: boolean; accent?: boolean; big?: boolean; card?: boolean }): THREE.Sprite {
    const px = o.card ? 30 : o.big ? 34 : 26;
    const pad = o.card ? 28 : 18;
    const cv = document.createElement('canvas');
    const ctx = cv.getContext('2d')!;
    const fonts = lines.map((_, i) => `${i === 0 && (o.bold || o.card) ? 700 : 500} ${i === 0 ? px : px * 0.82}px Inter, system-ui, sans-serif`);
    const maxW = o.card ? 760 : 900;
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
    const radius = o.pill && rows.length === 1 ? cv.height / 2 : 22;
    ctx.fillStyle = o.pill && o.accent ? ACCENT : 'rgba(255,255,255,0.96)';
    ctx.beginPath();
    ctx.roundRect(0, 0, cv.width, cv.height, radius);
    ctx.fill();
    if (!(o.pill && o.accent)) { ctx.strokeStyle = 'rgba(20,20,30,0.12)'; ctx.lineWidth = 2; ctx.stroke(); }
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
    const mat = new THREE.SpriteNodeMaterial({ map: tex, transparent: true, depthWrite: false, depthTest: !o.card });
    const sp = new THREE.Sprite(mat);
    // about 1 mm per 4 canvas px: a 26 px label line is ~7 mm tall at arm's length plus a metre
    const k = o.card ? 0.00034 : o.big ? 0.0004 : 0.0003;
    sp.scale.set(cv.width * k, cv.height * k, 1);
    sp.renderOrder = o.card ? 10 : 3;
    if (!o.card) this.disposables.push(mat);
    return sp;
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
  const eyeV = new THREE.Vector3();
  table.onExit = () => { void session.end(); };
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
    // the fans face the viewer: from the headset's own camera
    table.update(renderer.xr.getCamera().getWorldPosition(eyeV));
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
  };
  renderer.setAnimationLoop(() => { table.update(camera.position); renderer.render(table.scene, camera); });
}
