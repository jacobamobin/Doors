/**
 * The rest of the City of Toronto in 3D, past the downtown skyline: static binary tiles from
 * scripts/osm-city.mts (public/geo/city), all fetched in parallel at the start and built a slice per
 * frame, nearest the view first, each tile one merged mesh in the skyline's material (same faces,
 * glass). Every tile stays: the whole city is drawn to the horizon. They cast no shadow
 * (the shadow frame covers the skyline round the target).
 */
import * as THREE from 'three/webgpu';
import { Builder } from './skyline';
import { fetchRetry } from './fetchretry';
import { toLocal, type LatLng } from './projection';

interface Index { box: { s: number; w: number; n: number; e: number }; cell: [number, number]; tiles: Record<string, number> }
interface Tile { key: string; x: number; z: number; state: 'loading' | 'parsing' | 'ready'; mesh?: THREE.Mesh; buf?: DataView; at?: number; b?: Builder; ox?: number; oy?: number; tries?: number }

export class CityTiles {
  readonly group = new THREE.Group();
  private index: Index | null = null;
  private origin: LatLng | null = null;
  private tiles = new Map<string, Tile>();
  /** triangles in the loaded tiles */
  triangles = 0;
  /** a tile is being fetched or built (its frames are not the steady state) */
  get busy() { for (const t of this.tiles.values()) if (t.state !== 'ready') return true; return false; }

  constructor(scene: THREE.Scene, private mat: THREE.Material) {
    scene.add(this.group);
    void fetchRetry('/geo/city/index.json', 12).then((r) => (r ? r.json() : null)).then((d: Index | null) => { this.index = d; }).catch(() => {});
  }

  load(origin: LatLng) {
    if (this.origin && this.origin.lat === origin.lat && this.origin.lng === origin.lng) return;
    this.origin = origin;
    for (const t of this.tiles.values()) this.drop(t);
    this.tiles.clear();
    this.started = false; this.doneAt = null;
  }

  private drop(t: Tile) {
    if (t.mesh) { this.group.remove(t.mesh); t.mesh.geometry.dispose(); this.triangles -= t.mesh.geometry.attributes.position.count / 3; }
    t.mesh = undefined; t.buf = undefined; t.b = undefined;
  }

  /** when every tile was fetched and built (ms since page start), for the load report */
  doneAt: number | null = null;
  private started = false;

  /** `target` the camera's ground target; `on` whether the city view shows. Every tile is fetched at
   * the start, in parallel, and built a slice per frame, nearest first; none is ever dropped. */
  tick(target: { x: number; z: number }, on: boolean, budgetMs = 6) {
    this.group.visible = on;
    const ix = this.index, o = this.origin;
    if (!ix || !o) return;
    if (!this.started) {
      this.started = true;
      const [TX, TY] = ix.cell;
      const keys = Object.keys(ix.tiles);
      for (const key of keys) {
        const [tx, ty] = key.split('_').map(Number);
        const c = toLocal(o, { lat: ix.box.s + (ty + 0.5) * TY, lng: ix.box.w + (tx + 0.5) * TX });
        this.tiles.set(key, { key, x: c.x, z: c.z, state: 'loading' });
      }
      let next = 0;
      const pump = async () => {
        while (next < keys.length) {
          const key = keys[next++], t = this.tiles.get(key)!;
          try {
            const r = await fetchRetry(`/geo/city/${key}.bin`);
            const ab = r ? await r.arrayBuffer() : null;
            if (this.tiles.get(key) !== t) continue;
            if (!ab) { t.state = 'ready'; continue; }
            const [tx, ty] = key.split('_').map(Number);
            t.buf = new DataView(ab); t.at = 0; t.b = new Builder(); t.state = 'parsing';
            t.oy = ix.box.s + ty * ix.cell[1]; t.ox = ix.box.w + tx * ix.cell[0];
          } catch {
            // the body broke off mid-read: queue it again rather than leave the block empty
            if (this.tiles.get(key) === t && (t.tries = (t.tries ?? 0) + 1) < 4) keys.push(key);
            else t.state = 'ready';
          }
        }
      };
      for (let i = 0; i < 12; i++) void pump();
    }
    // build, nearest first, within the frame budget
    const t0 = performance.now(), now = t0;
    const k = Math.cos((o.lat * Math.PI) / 180) * 111320;
    for (const t of [...this.tiles.values()].filter((t) => t.state === 'parsing').sort((a, b) => Math.hypot(a.x - target.x, a.z - target.z) - Math.hypot(b.x - target.x, b.z - target.z))) {
      const v = t.buf!, b = t.b!;
      while (t.at! < v.byteLength) {
        if (performance.now() - t0 > budgetMs) return;
        let at = t.at!;
        const h = v.getUint16(at, true) / 10, n = v.getUint8(at + 2);
        at += 3;
        const ring: number[] = [];
        let cx = 0, cz = 0;
        for (let i = 0; i < n; i++) {
          const lng = t.ox! + v.getUint16(at, true) / 1e6, lat = t.oy! + v.getUint16(at + 2, true) / 1e6;
          at += 4;
          const x = (lng - o.lng) * k, z = -(lat - o.lat) * 111320;
          ring.push(x, z); cx += x; cz += z;
        }
        t.at = at;
        cx /= n; cz /= n;
        b.add(ring, h, 0, Math.hypot(cx, cz), (Math.sin(cx * 12.9898 + cz * 78.233) * 43758.5453) % 1);
      }
      if (!b.empty) {
        const mesh = new THREE.Mesh(b.geometry(), this.mat);
        mesh.castShadow = false; // the shadow frame covers the skyline round the target; out here it would cost the most
        mesh.receiveShadow = true;
        this.group.add(mesh);
        t.mesh = mesh;
        this.triangles += b.pos.length / 9;
      }
      t.state = 'ready'; t.buf = undefined; t.b = undefined;
    }
    if (this.doneAt === null && !this.busy) this.doneAt = Math.round(now);
  }
}
