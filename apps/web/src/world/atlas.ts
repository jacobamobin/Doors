import { loadImage } from '@/ui/images';
/**
 * Portrait atlas: one canvas of 96 px tiles (photo, or initials on a soft tint) uploaded as a single
 * texture, so every person on the map is one instanced draw.
 */
import * as THREE from 'three/webgpu';

/** 96 px: a face is drawn up to ~48 CSS px, ~96 device px on a 2x screen, so the photo stays crisp */
export const TILE = 96;

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

export function tint(name: string): [string, string] {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const hue = h % 360;
  return [`hsl(${hue} 14% 90%)`, `hsl(${(hue + 30) % 360} 12% 80%)`];
}

/** Same-origin portrait URL (remote photos go through the /portrait proxy so the canvas stays clean). */
export function portraitSrc(url: string | null, size = 128): string | null {
  if (!url) return null;
  if (url.startsWith('/')) return url;
  return `/portrait?u=${encodeURIComponent(url)}&s=${size}`;
}

export class Atlas {
  /** photos landed in the atlas (the map draws them on its next frame) */
  onChange: (() => void) | null = null;
  readonly canvas: HTMLCanvasElement;
  readonly texture: THREE.CanvasTexture;
  readonly cols: number;
  readonly rows: number;
  private ctx: CanvasRenderingContext2D;
  private slots = new Map<string, number>();
  private srcs = new Map<string, string>();
  private urgent = new Set<string>();
  /** A face on screen: its photo jumps the portrait queue (the rest keep their initials a little longer). */
  promote(id: string) {
    if (this.urgent.has(id)) return;
    this.urgent.add(id);
    const src = this.srcs.get(id);
    if (src) void loadImage(src, true);
  }
  private next = 0;
  private dirty = false;
  private pendingFlush = false;

  constructor(capacity: number) {
    this.cols = 32;
    this.rows = Math.max(8, 2 ** Math.ceil(Math.log2(Math.ceil(capacity / this.cols))));
    this.canvas = document.createElement('canvas');
    this.canvas.width = this.cols * TILE;
    this.canvas.height = this.rows * TILE;
    this.ctx = this.canvas.getContext('2d')!;
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.flipY = false;
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.generateMipmaps = true;
    this.texture.minFilter = THREE.LinearMipmapLinearFilter;
    this.texture.anisotropy = 4;
  }

  get capacity() {
    return this.cols * this.rows;
  }

  /** Tile index for a person, drawing initials now and the photo when it loads. */
  slot(id: string, name: string, photoUrl: string | null): number {
    const have = this.slots.get(id);
    if (have != null) return have;
    const i = this.next++ % this.capacity;
    this.slots.set(id, i);
    const x = (i % this.cols) * TILE, y = Math.floor(i / this.cols) * TILE;
    const [a, b] = tint(name);
    const g = this.ctx.createLinearGradient(x, y, x + TILE, y + TILE);
    g.addColorStop(0, a);
    g.addColorStop(1, b);
    this.ctx.fillStyle = g;
    this.ctx.fillRect(x, y, TILE, TILE);
    this.ctx.fillStyle = 'rgba(40,40,52,0.78)';
    this.ctx.font = `600 ${TILE * 0.34}px Inter, system-ui, sans-serif`;
    this.ctx.textAlign = 'center';
    this.ctx.textBaseline = 'middle';
    this.ctx.fillText(initials(name), x + TILE / 2, y + TILE / 2 + 1);
    this.markDirty();
    const src = portraitSrc(photoUrl, TILE * 2);
    if (src) {
      this.srcs.set(id, src);
      loadImage(src, this.urgent.has(id)).then((img) => {
        if (!img || this.slots.get(id) !== i) return;
        const s = Math.min(img.naturalWidth, img.naturalHeight);
        this.ctx.drawImage(img, (img.naturalWidth - s) / 2, (img.naturalHeight - s) / 3, s, s, x, y, TILE, TILE);
        this.markDirty();
      });
    }
    return i;
  }

  private markDirty() {
    this.dirty = true;
    if (this.pendingFlush) return;
    this.pendingFlush = true;
    // batch uploads: at most a few per second while photos stream in
    setTimeout(() => {
      this.pendingFlush = false;
      if (this.dirty) {
        this.dirty = false;
        this.texture.needsUpdate = true;
        this.onChange?.();
      }
    }, 120);
  }
}
