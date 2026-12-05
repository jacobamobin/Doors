// @ts-nocheck -- TSL node typings fight swizzles and overloads; the shader graph is checked at runtime by three.
/**
 * The downtown skyline: every building from Eglinton Ave to the lake, Dufferin St to the DVP
 * (public/geo/buildings.json, from OpenStreetMap, built by scripts/osm-buildings.mts), extruded to
 * its real height in the same material as the city round you (./buildings.ts): soft lit walls, a
 * pale roof, a darker foot, window bands on towers close in, lit windows at night.
 *
 * Fast enough for a laptop: merged geometry in ~1 km cells (frustum culled), three height classes per
 * cell (low ones only close in, mid-rise to ~16 km, towers over ~60 m always), built a slice per frame
 * so nothing waits on it. Inside the city round you it steps back: that city (with its rising wave)
 * already stands there. Landmarks the footprints cannot carry (CN Tower, Rogers Centre) are modelled.
 */
import * as THREE from 'three/webgpu';
import { ShapeUtils, Vector2 } from 'three';
import { attribute, cameraPosition, clamp, color, float, fract, max, mix, normalLocal, positionLocal, positionWorld, smoothstep, step, uniform, vec3 } from 'three/tsl';
import { cityFade, rim } from './buildings';
import { toLocal, type LatLng } from './projection';

interface Data { box: { s: number; w: number; n: number; e: number }; b: number[][] }

/** hand-modelled landmarks: where they stand, and how far round them the footprints give way */
export const LANDMARKS = {
  cnTower: { lat: 43.64256, lng: -79.38706, clear: 45 },
  rogers: { lat: 43.64147, lng: -79.38915, clear: 125 },
};

const CELL = 1100; // metres
const CLASSES = [0, 22, 60]; // low, mid, tower (metres)

/** 0 = day, 1 = night: lit windows on the towers (`?tod=night|dusk|day`) */
export const night = uniform(0);
const camDist = uniform(3000);
const homeR = uniform(1600);

export class Skyline {
  readonly group = new THREE.Group();
  private data: Data | null = null;
  private origin: LatLng | null = null;
  private next = 0;
  private cells = new Map<string, { b: number[][][] }>();
  private building: Map<string, Builder[]> | null = null;
  private meshes: { mesh: THREE.Mesh; cls: number }[] = [];
  private mat: THREE.Material;
  private landmarkMat: THREE.Material;
  private fetching = false;
  /** triangles drawn by the skyline, for the report and the budget */
  triangles = 0;

  constructor(scene: THREE.Scene, radius: number) {
    homeR.value = radius;
    this.mat = material();
    this.landmarkMat = landmarkMaterial();
    scene.add(this.group);
  }

  /** Fetch once; build round this origin a slice per frame (call `tick`). */
  load(origin: LatLng) {
    if (this.origin && this.origin.lat === origin.lat && this.origin.lng === origin.lng) return;
    this.origin = origin;
    this.clear();
    this.addLandmarks();
    if (this.data) { this.start(); return; }
    if (this.fetching) return;
    this.fetching = true;
    void fetch('/geo/buildings.json').then((r) => (r.ok ? r.json() : null)).then((d: Data | null) => {
      if (!d) return;
      this.data = d;
      this.start();
    }).catch((e) => console.warn('skyline unavailable', e)).finally(() => { this.fetching = false; });
  }

  private start() {
    this.next = 0;
    this.building = new Map();
  }

  private clear() {
    rim.value = 1;
    for (const { mesh } of this.meshes) { mesh.removeFromParent(); mesh.geometry.dispose(); }
    this.meshes = [];
    for (const o of [...this.group.children]) { o.removeFromParent(); (o as THREE.Mesh).geometry?.dispose(); }
    this.building = null;
    this.triangles = 0;
  }

  /** Build for up to `budgetMs`, then hand back; LOD and fades follow the camera. */
  tick(dist: number, budgetMs = 5) {
    camDist.value = dist;
    for (const m of this.meshes) {
      // each height class only where it can be seen
      m.mesh.visible = m.cls === 2 || (m.cls === 1 ? dist < 17000 : dist < 5500);
    }
    if (!this.building || !this.data || !this.origin) return;
    const t0 = performance.now(), o = this.origin, list = this.data.b;
    const lm = Object.values(LANDMARKS).map((l) => ({ ...toLocal(o, l), r: l.clear }));
    while (this.next < list.length && performance.now() - t0 < budgetMs) {
      const end = Math.min(list.length, this.next + 400);
      for (; this.next < end; this.next++) {
        const row = list[this.next];
        const h = row[0] / 10, base = row[1] / 10;
        const ring: number[] = [];
        let x = 0, y = 0, cx = 0, cz = 0;
        for (let i = 2; i < row.length; i += 2) {
          x += row[i]; y += row[i + 1];
          const l = toLocal(o, { lat: y / 1e6, lng: x / 1e6 });
          ring.push(l.x, l.z); cx += l.x; cz += l.z;
        }
        const n = ring.length / 2;
        cx /= n; cz /= n;
        if (lm.some((l) => Math.hypot(cx - l.x, cz - l.z) < l.r)) continue;
        const cls = h >= CLASSES[2] ? 2 : h >= CLASSES[1] ? 1 : 0;
        const key = `${Math.floor(cx / CELL)}_${Math.floor(cz / CELL)}`;
        let bs = this.building.get(key);
        if (!bs) { bs = [new Builder(), new Builder(), new Builder()]; this.building.set(key, bs); }
        bs[cls].add(ring, h, base, Math.hypot(cx, cz), (Math.sin(cx * 12.9898 + cz * 78.233) * 43758.5453) % 1);
      }
    }
    if (this.next >= list.length) {
      for (const bs of this.building.values()) bs.forEach((b, cls) => {
        if (b.empty) return;
        const mesh = new THREE.Mesh(b.geometry(), this.mat);
        mesh.castShadow = cls > 0; // houses and shops are too many for the shadow pass, and too short to matter from up here
        mesh.receiveShadow = true;
        this.group.add(mesh);
        this.meshes.push({ mesh, cls });
        this.triangles += b.pos.length / 9;
      });
      this.building = null;
      // the city round you now stands to its rim: the skyline carries on from there
      const b = this.data.box, o2 = this.origin;
      if (o2.lat > b.s && o2.lat < b.n && o2.lng > b.w && o2.lng < b.e) rim.value = 0;
    }
  }

  /** CN Tower and Rogers Centre, which footprints cannot carry */
  private addLandmarks() {
    const o = this.origin!;
    const add = (g: THREE.BufferGeometry, at: LatLng) => {
      const l = toLocal(o, at);
      const m = new THREE.Mesh(g, this.landmarkMat);
      m.position.set(l.x, 0, l.z);
      m.castShadow = true; m.receiveShadow = true;
      this.group.add(m);
    };
    // CN Tower: the tapering Y-shaped shaft to the main pod (~342 m), the SkyPod (~447 m), the mast to 553 m
    const tower: THREE.BufferGeometry[] = [];
    const lathe = (pts: [number, number][], seg = 24) => new THREE.LatheGeometry(pts.map(([r, y]) => new THREE.Vector2(r, y)), seg);
    for (let k = 0; k < 3; k++) {
      // three legs of the Y, leaning in toward the core
      const leg = new THREE.CylinderGeometry(4, 12, 330, 6, 1).translate(0, 165, 0);
      const a = (k * 2 * Math.PI) / 3;
      leg.translate(Math.cos(a) * 13, 0, Math.sin(a) * 13);
      tower.push(leg);
    }
    tower.push(new THREE.CylinderGeometry(9, 14, 340, 12, 1).translate(0, 170, 0)); // the hexagonal core
    tower.push(lathe([[0, 326], [20, 328], [29, 337], [32, 347], [29, 357], [22, 364], [12, 368], [0, 369]])); // main pod
    tower.push(new THREE.CylinderGeometry(7.5, 9, 80, 12).translate(0, 406, 0)); // shaft to the SkyPod
    tower.push(lathe([[0, 442], [12, 443], [14, 449], [12, 455], [0, 456]], 16)); // SkyPod
    tower.push(new THREE.CylinderGeometry(1.5, 5, 100, 8).translate(0, 503, 0)); // the mast
    add(merge(tower), LANDMARKS.cnTower);
    // Rogers Centre: a round bowl ~210 m across, its domed roof ~86 m up
    const dome: THREE.BufferGeometry[] = [];
    dome.push(new THREE.CylinderGeometry(102, 106, 42, 48, 1, true).translate(0, 21, 0));
    dome.push(new THREE.SphereGeometry(118, 48, 12, 0, Math.PI * 2, 0, 0.98).scale(1, 0.38, 1).translate(0, 42 - 118 * 0.38 * Math.cos(0.98) + 0, 0));
    add(merge(dome), LANDMARKS.rogers);
  }

  dispose() {
    this.clear();
    this.group.removeFromParent();
  }
}

/** merge geometries to one (positions and normals only) */
function merge(gs: THREE.BufferGeometry[]) {
  const pos: number[] = [], nor: number[] = [];
  for (const g0 of gs) {
    const g = g0.index ? g0.toNonIndexed() : g0;
    g.computeVertexNormals();
    pos.push(...(g.attributes.position.array as Float32Array));
    nor.push(...(g.attributes.normal.array as Float32Array));
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  return out;
}

/** walls and roofs of many buildings, one geometry */
class Builder {
  pos: number[] = []; nor: number[] = []; hgt: number[] = []; dist: number[] = []; seed: number[] = [];
  get empty() { return !this.pos.length; }
  add(r: number[], top: number, bot: number, d: number, s: number) {
    const n = r.length / 2;
    let signed = 0;
    for (let i = 0; i < n; i++) { const j = (i + 1) % n; signed += r[i * 2] * r[j * 2 + 1] - r[j * 2] * r[i * 2 + 1]; }
    const ccw = signed > 0;
    const push = (x: number, y: number, z: number, nx: number, ny: number, nz: number) => { this.pos.push(x, y, z); this.nor.push(nx, ny, nz); this.hgt.push(top); this.dist.push(d); this.seed.push(s); };
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const ax = r[i * 2], az = r[i * 2 + 1], bx = r[j * 2], bz = r[j * 2 + 1];
      let nx = bz - az, nz = -(bx - ax);
      const l = Math.hypot(nx, nz) || 1;
      nx /= l; nz /= l;
      if (!ccw) { nx = -nx; nz = -nz; }
      const quad = [[ax, bot, az], [bx, bot, bz], [bx, top, bz], [ax, bot, az], [bx, top, bz], [ax, top, az]];
      if (ccw) quad.reverse();
      for (const [x, y, z] of quad) push(x, y, z, nx, 0, nz);
    }
    const contour: Vector2[] = [];
    for (let i = 0; i < n; i++) contour.push(new Vector2(r[i * 2], r[i * 2 + 1]));
    let tris: number[][] = [];
    try { tris = ShapeUtils.triangulateShape(contour, []); } catch { return; }
    for (const t of tris) {
      const [a, b, c] = t.map((k) => contour[k]);
      const cross = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
      for (const v of cross < 0 ? [a, b, c] : [a, c, b]) push(v.x, top, v.y, 0, 1, 0);
    }
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('aH', new THREE.Float32BufferAttribute(this.hgt, 1));
    g.setAttribute('aDist', new THREE.Float32BufferAttribute(this.dist, 1));
    g.setAttribute('aSeed', new THREE.Float32BufferAttribute(this.seed, 1));
    g.computeBoundingSphere();
    return g;
  }
}

/** how much of a building stands: not inside the city round you, sunk in the network view, by LOD */
function standing(h: THREE.Node, d: THREE.Node) {
  // inside the city round you that city stands (it rises with its own wave, to its rim); past it, this one
  const away = step(homeR, d);
  // the least height drawn at this distance: everything close in, mid-rise further, towers far out
  const least = smoothstep(3800, 5500, camDist).mul(CLASSES[1]).add(smoothstep(13000, 17000, camDist).mul(CLASSES[2] - CLASSES[1]));
  const lod = clamp(h.sub(least).div(8), 0, 1);
  return away.mul(lod).mul(float(1).sub(cityFade.mul(0.98)));
}

function material() {
  const mat = new THREE.MeshLambertNodeMaterial();
  const h = attribute('aH', 'float'), d = attribute('aDist', 'float'), sd = attribute('aSeed', 'float');
  const up = standing(h, d);
  mat.positionNode = vec3(positionLocal.x, positionLocal.y.mul(up), positionLocal.z);
  const y = positionLocal.y.mul(up);
  const wall = mix(color('#e9e8e3'), color('#f5f3ee'), sd.abs());
  const roof = color('#fbfaf7');
  const isRoof = normalLocal.y.clamp(0, 1);
  // a darker foot, like the city round you
  const ao = mix(float(0.8), float(1), smoothstep(0, 12, y));
  // window bands on towers, close in: a floor every 3.4 m, glass a little darker than the spandrel
  const near = smoothstep(4200, 1800, positionWorld.sub(cameraPosition).length());
  const band = step(0.42, fract(y.div(3.4))).mul(step(28, h)).mul(float(1).sub(isRoof)).mul(step(4, y));
  const glass = float(1).sub(band.mul(near).mul(0.07));
  // high things catch a little more light: the skyline reads against the haze
  const lift = mix(float(0.97), float(1.03), smoothstep(20, 200, y));
  mat.colorNode = mix(wall, roof, isRoof).mul(ao).mul(glass).mul(lift);
  // night: warm lit windows on the towers, some floors dark
  const lit = step(0.45, fract(sd.mul(91.7).add(y.div(3.4).floor().mul(0.618))));
  mat.emissiveNode = color('#ffcf8a').mul(band.mul(lit).mul(night).mul(0.85));
  return mat;
}

function landmarkMaterial() {
  const mat = new THREE.MeshLambertNodeMaterial();
  const y = positionWorld.y;
  mat.colorNode = mix(color('#bcb6ac'), color('#e2ded6'), smoothstep(0, 400, y));
  mat.positionNode = vec3(positionLocal.x, positionLocal.y.mul(max(float(1).sub(cityFade.mul(0.98)), 0.02)), positionLocal.z);
  mat.emissiveNode = color('#ffd9a0').mul(night.mul(0.35));
  return mat;
}
