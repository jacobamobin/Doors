'use client';
/**
 * The agent nodes on WebGPU: one instanced quad per agent, shaded in WGSL as a small brushed-metal
 * bead (an anisotropic highlight along circular brush marks) with a rim in the agent's status colour.
 * Returns null when WebGPU is missing or fails, and the caller draws the beads in 2D instead.
 */

export interface Bead { x: number; y: number; r: number; alpha: number; status: number; pulse: number }
/** status: 0 running, 1 done, 2 failed, 3 queued */
export interface BeadRenderer { draw(beads: Bead[], w: number, h: number, dpr: number, time: number): void; destroy(): void }

const WGSL = /* wgsl */ `
struct U { size: vec2f, time: f32, dpr: f32 };
@group(0) @binding(0) var<uniform> u: U;
struct I { @location(0) pos: vec2f, @location(1) r: f32, @location(2) alpha: f32, @location(3) status: f32, @location(4) pulse: f32 };
struct V { @builtin(position) p: vec4f, @location(0) uv: vec2f, @location(1) alpha: f32, @location(2) status: f32, @location(3) pulse: f32 };

@vertex fn vs(@builtin(vertex_index) vi: u32, i: I) -> V {
  var c = array<vec2f, 6>(vec2f(-1, -1), vec2f(1, -1), vec2f(-1, 1), vec2f(-1, 1), vec2f(1, -1), vec2f(1, 1));
  let k = c[vi];
  let rr = i.r * 1.6; // room for the rim glow
  let px = i.pos + k * rr;
  var o: V;
  o.p = vec4f(px.x / u.size.x * 2.0 - 1.0, 1.0 - px.y / u.size.y * 2.0, 0.0, 1.0);
  o.uv = k * 1.6;
  o.alpha = i.alpha; o.status = i.status; o.pulse = i.pulse;
  return o;
}

fn hash(p: vec2f) -> f32 { return fract(sin(dot(p, vec2f(12.9898, 78.233))) * 43758.5453); }

@fragment fn fs(v: V) -> @location(0) vec4f {
  let d = length(v.uv);
  var rim = vec3f(0.83, 0.33, 0.16);            // running: door-light orange
  if (v.status > 0.5 && v.status < 1.5) { rim = vec3f(0.96, 0.78, 0.56); }  // done: warm brass
  if (v.status > 1.5 && v.status < 2.5) { rim = vec3f(0.42, 0.40, 0.40); }  // failed: dim
  if (v.status > 2.5) { rim = vec3f(0.55, 0.53, 0.5); }                      // queued
  // the halo outside the bead
  if (d > 1.0) {
    let g = exp(-(d - 1.0) * 7.0) * (0.35 + 0.65 * v.pulse) * v.alpha;
    let a = select(g * 0.9, g * 0.25, v.status > 1.5);
    return vec4f(rim * a, a);
  }
  let n = normalize(vec3f(v.uv, sqrt(max(0.0, 1.0 - d * d))));
  let l = normalize(vec3f(-0.5, -0.7, 0.8));
  let h = normalize(l + vec3f(0.0, 0.0, 1.0));
  // brush marks run in circles round the bead's centre: the tangent is perpendicular to the radius
  let t = normalize(vec3f(-v.uv.y, v.uv.x, 0.0) + vec3f(1e-4, 0.0, 0.0));
  let b = normalize(cross(n, t));
  let th = dot(h, t); let bh = dot(h, b); let nh = max(dot(n, h), 1e-3);
  let ax = 0.12; let ay = 0.55;                   // stretched highlight (anisotropic, Ward-like)
  let spec = exp(-((th / ax) * (th / ax) + (bh / ay) * (bh / ay)) / (nh * nh + 0.2)) * 1.4;
  let streak = 0.85 + 0.3 * hash(vec2f(floor(atan2(v.uv.y, v.uv.x) * 40.0), floor(d * 6.0)));
  let base = vec3f(0.19, 0.18, 0.17) * (0.55 + 0.45 * max(dot(n, l), 0.0)) * streak;
  var col = base + vec3f(0.95, 0.9, 0.82) * spec * streak;
  // the status rim
  let edge = smoothstep(0.62, 1.0, d);
  let pulse = select(1.0, 0.6 + 0.4 * v.pulse, v.status < 0.5);
  col = mix(col, rim * (0.8 + 0.6 * pulse), edge * select(0.85, 0.35, v.status > 1.5));
  let aa = 1.0 - smoothstep(0.96, 1.0, d);
  let dim = select(1.0, 0.45, v.status > 1.5 && v.status < 2.5);
  let a = aa * v.alpha * dim;
  return vec4f(col * a, a);
}
`;

const MAX = 1024;
type Gpu = {
  requestAdapter(): Promise<{ requestDevice(): Promise<GDevice> } | null>;
  getPreferredCanvasFormat(): string;
};
// minimal shapes of the WebGPU objects used here (the project does not ship @webgpu/types)
/* eslint-disable @typescript-eslint/no-explicit-any */
type GDevice = any;

export async function createBeadRenderer(canvas: HTMLCanvasElement): Promise<BeadRenderer | null> {
  const gpu = (navigator as unknown as { gpu?: Gpu }).gpu;
  if (!gpu) return null;
  try {
    const adapter = await gpu.requestAdapter();
    if (!adapter) return null;
    const device: GDevice = await adapter.requestDevice();
    const ctx = canvas.getContext('webgpu') as any;
    if (!ctx) return null;
    const format = gpu.getPreferredCanvasFormat();
    ctx.configure({ device, format, alphaMode: 'premultiplied' });
    const module = device.createShaderModule({ code: WGSL });
    const STRIDE = 8 * 4;
    const pipeline = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module, entryPoint: 'vs', buffers: [{ arrayStride: STRIDE, stepMode: 'instance', attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x2' },
        { shaderLocation: 1, offset: 8, format: 'float32' },
        { shaderLocation: 2, offset: 12, format: 'float32' },
        { shaderLocation: 3, offset: 16, format: 'float32' },
        { shaderLocation: 4, offset: 20, format: 'float32' },
      ] }] },
      fragment: { module, entryPoint: 'fs', targets: [{ format, blend: {
        color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
        alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      } }] },
      primitive: { topology: 'triangle-list' },
    });
    const ubuf = device.createBuffer({ size: 16, usage: 0x40 | 0x8 }); // UNIFORM | COPY_DST
    const ibuf = device.createBuffer({ size: MAX * STRIDE, usage: 0x20 | 0x8 }); // VERTEX | COPY_DST
    const bind = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: ubuf } }] });
    const data = new Float32Array(MAX * 8);
    let lost = false;
    device.lost?.then(() => { lost = true; });
    return {
      draw(beads, w, h, dpr, time) {
        if (lost) return;
        const n = Math.min(MAX, beads.length);
        for (let i = 0; i < n; i++) {
          const b = beads[i], o = i * 8;
          data[o] = b.x * dpr; data[o + 1] = b.y * dpr; data[o + 2] = b.r * dpr; data[o + 3] = b.alpha; data[o + 4] = b.status; data[o + 5] = b.pulse;
        }
        device.queue.writeBuffer(ubuf, 0, new Float32Array([w * dpr, h * dpr, time, dpr]));
        if (n) device.queue.writeBuffer(ibuf, 0, data, 0, n * 8);
        const enc = device.createCommandEncoder();
        const pass = enc.beginRenderPass({ colorAttachments: [{ view: ctx.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } }] });
        if (n) { pass.setPipeline(pipeline); pass.setBindGroup(0, bind); pass.setVertexBuffer(0, ibuf); pass.draw(6, n); }
        pass.end();
        device.queue.submit([enc.finish()]);
      },
      destroy() { try { ubuf.destroy(); ibuf.destroy(); device.destroy(); } catch { /* gone */ } },
    };
  } catch (e) {
    console.warn('swarm: WebGPU unavailable, drawing in 2D', e);
    return null;
  }
}
