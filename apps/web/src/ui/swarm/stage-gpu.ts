'use client';
/**
 * The swarm stage's renderer: every source hub, agent node, particle and the "your world" core is one
 * instance of a single quad, drawn in one instanced call. WebGPU (WGSL) first, WebGL2 (GLSL) when
 * WebGPU is missing; null when neither works, and the caller draws in 2D.
 *
 * Drawn for a light ground: alpha-blended orange and grey, soft shadows, no additive glow.
 * Instance (8 floats): x, y, r, kind, p, y, s, a
 *   kind 0 agent  - p: ring progress 0-1, y: yield 0-1 (core colour), s: status
 *   kind 1 hub    - p: share of agents done 0-1
 *   kind 2 spark  - y: 0 recalled (grey) .. 1 read now (orange)
 *   kind 3 core   - p: fill 0-1 (how much has arrived)
 *   status: 0 queued, 1 reading, 2 done, 3 failed, 4 recalled, 5 extracting
 */

export const FLOATS = 8;
export const MAX_INSTANCES = 6000;
export interface StageRenderer { kind: 'webgpu' | 'webgl'; draw(data: Float32Array, n: number, w: number, h: number, dpr: number, time: number): void; destroy(): void }

// shared shading, written once per language
const WGSL = /* wgsl */ `
struct U { size: vec2f, time: f32, dpr: f32 };
@group(0) @binding(0) var<uniform> u: U;
struct I { @location(0) pos: vec2f, @location(1) r: f32, @location(2) kind: f32, @location(3) p: f32, @location(4) y: f32, @location(5) s: f32, @location(6) a: f32 };
struct V { @builtin(position) pos: vec4f, @location(0) uv: vec2f, @location(1) kind: f32, @location(2) p: f32, @location(3) y: f32, @location(4) s: f32, @location(5) a: f32 };
const PAD = 1.7;
@vertex fn vs(@builtin(vertex_index) vi: u32, i: I) -> V {
  var c = array<vec2f, 6>(vec2f(-1, -1), vec2f(1, -1), vec2f(-1, 1), vec2f(-1, 1), vec2f(1, -1), vec2f(1, 1));
  let k = c[vi];
  let px = i.pos + k * i.r * PAD;
  var o: V;
  o.pos = vec4f(px.x / u.size.x * 2.0 - 1.0, 1.0 - px.y / u.size.y * 2.0, 0.0, 1.0);
  o.uv = k * PAD; o.kind = i.kind; o.p = i.p; o.y = i.y; o.s = i.s; o.a = i.a;
  return o;
}
const OR = vec3f(0.831, 0.333, 0.165);
const DEEP = vec3f(0.60, 0.21, 0.07);
const GREY = vec3f(0.80, 0.80, 0.82);
const WHITE = vec3f(1.0, 1.0, 1.0);
const SHADOW = vec3f(0.08, 0.08, 0.12);
// premultiplied: colour c at alpha a over a soft shadow of strength sh (a light ground: no additive glow)
fn over(c: vec3f, a: f32, sh: f32) -> vec4f {
  let s = sh * (1.0 - a);
  return vec4f(c * a + SHADOW * s, a + s);
}
@fragment fn fs(v: V) -> @location(0) vec4f {
  let d = length(v.uv);
  let ang = atan2(v.uv.x, -v.uv.y) / 6.2831 + 0.5;
  let t = u.time;
  let shadow = exp(-max(d - 1.0, 0.0) * 7.0) * step(1.0, d) * 0.10;
  if (v.kind > 1.5 && v.kind < 2.5) {
    // spark: an orange point with a darker core (grey when it carries something recalled)
    let g = exp(-d * d * 3.2);
    let inner = exp(-d * d * 12.0);
    let c = mix(mix(vec3f(0.62, 0.62, 0.66), OR, v.y), mix(vec3f(0.42, 0.42, 0.46), DEEP, v.y), inner);
    let a = clamp(g * 0.9, 0.0, 1.0) * v.a;
    return vec4f(c * a, a);
  }
  if (v.kind > 2.5) {
    // your world: a white disc that fills with orange as findings arrive, a darker orange rim
    let disk = smoothstep(1.0, 0.96, d);
    let fillM = smoothstep(0.02, 0.0, d - 0.93 * sqrt(v.p));
    var c = mix(WHITE, mix(vec3f(0.98, 0.86, 0.80), OR, 0.35 + 0.65 * (1.0 - d)), fillM);
    let rim = smoothstep(0.05, 0.0, abs(d - 0.97)) * (0.75 + 0.25 * sin(t * 2.2));
    c = mix(c, DEEP, rim);
    return over(c, max(disk, rim), shadow * 1.6) * v.a;
  }
  if (v.kind > 0.5) {
    // source hub: a white disc, a ring of grey ticks that turn orange with the share of its pages read
    let disk = smoothstep(1.0, 0.95, d);
    let ring = smoothstep(0.07, 0.0, abs(d - 0.80));
    let ticks = step(0.5, fract(ang * 36.0 + t * 0.15));
    let rc = mix(GREY, OR, step(ang, v.p));
    var c = mix(WHITE, rc, ring * (0.7 + 0.3 * ticks));
    c = mix(c, vec3f(0.84, 0.84, 0.86), smoothstep(0.05, 0.0, abs(d - 0.97)));
    return over(c, disk, shadow * 1.4) * v.a;
  }
  // agent: a core filled with orange by what it found, a ring that says what it is doing
  let st = v.s;
  let reading = st > 0.5 && st < 1.5;
  let coreR = 0.58;
  let core = smoothstep(coreR, coreR - 0.08, d);
  var coreCol = mix(vec3f(0.99, 0.90, 0.85), OR, 0.3 + 0.7 * v.y);
  if (st < 0.5) { coreCol = vec3f(0.93, 0.93, 0.94); }
  if (reading || st > 4.5) { coreCol = WHITE; }
  if (st > 2.5 && st < 3.5) { coreCol = vec3f(0.95, 0.88, 0.86); }
  if (st > 3.5 && st < 4.5) { coreCol = vec3f(0.87, 0.87, 0.89); }
  coreCol = mix(coreCol, coreCol * 0.78, smoothstep(0.05, 0.0, abs(d - coreR + 0.05)));
  let ringM = smoothstep(0.1, 0.03, abs(d - 0.82));
  var rc = OR;
  var litM = step(ang, v.p);
  if (reading) { // a sweep that turns while the page is read
    let head = fract(t * 0.9 + v.y * 3.7);
    let tail = fract(ang - head + 1.0);
    litM = smoothstep(0.0, 0.35, 1.0 - tail) * step(1.0 - tail, 0.45);
    rc = DEEP;
  }
  if (st > 4.5) { litM = 0.6 + 0.4 * sin(t * 9.0 + ang * 30.0); }
  if (st > 3.5 && st < 4.5) { rc = vec3f(0.55, 0.55, 0.60); litM = step(0.45, fract(ang * 14.0)); }
  if (st > 2.5 && st < 3.5) { rc = vec3f(0.69, 0.33, 0.29); litM = 1.0; }
  if (st < 0.5) { rc = vec3f(0.72, 0.72, 0.75); litM = step(0.5, fract(ang * 8.0)); }
  let ringCol = mix(vec3f(0.88, 0.88, 0.90), rc, litM);
  let al = max(core, ringM);
  let col = (coreCol * core + ringCol * ringM * (1.0 - core)) / max(al, 0.0001);
  let sh = exp(-max(d - 0.9, 0.0) * 8.0) * step(0.9, d) * 0.08;
  return over(col, al, sh) * v.a;
}
`;

const GLSL_VS = `#version 300 es
precision highp float;
layout(location=0) in vec2 pos; layout(location=1) in float r; layout(location=2) in float kind; layout(location=3) in float p;
layout(location=4) in float yv; layout(location=5) in float s; layout(location=6) in float a;
uniform vec2 size;
out vec2 uv; out float vkind; out float vp; out float vy; out float vs; out float va;
const float PAD = 1.7;
void main() {
  vec2 c[6] = vec2[6](vec2(-1,-1), vec2(1,-1), vec2(-1,1), vec2(-1,1), vec2(1,-1), vec2(1,1));
  vec2 k = c[gl_VertexID];
  vec2 px = pos + k * r * PAD;
  gl_Position = vec4(px.x / size.x * 2.0 - 1.0, 1.0 - px.y / size.y * 2.0, 0.0, 1.0);
  uv = k * PAD; vkind = kind; vp = p; vy = yv; vs = s; va = a;
}`;

/** the same shading as the WGSL fragment, in GLSL ES 3 */
const GLSL_FS = `#version 300 es
precision highp float;
in vec2 uv; in float vkind; in float vp; in float vy; in float vs; in float va;
uniform float time;
out vec4 o;
const vec3 OR = vec3(0.831, 0.333, 0.165);
const vec3 DEEP = vec3(0.60, 0.21, 0.07);
const vec3 GREY = vec3(0.80, 0.80, 0.82);
const vec3 WHITE = vec3(1.0);
const vec3 SHADOW = vec3(0.08, 0.08, 0.12);
vec4 over(vec3 c, float a, float sh) { float s = sh * (1.0 - a); return vec4(c * a + SHADOW * s, a + s); }
void main() {
  float d = length(uv);
  float ang = atan(uv.x, -uv.y) / 6.2831 + 0.5;
  float t = time;
  float shadow = exp(-max(d - 1.0, 0.0) * 7.0) * step(1.0, d) * 0.10;
  if (vkind > 1.5 && vkind < 2.5) {
    float g = exp(-d * d * 3.2);
    float inner = exp(-d * d * 12.0);
    vec3 c = mix(mix(vec3(0.62, 0.62, 0.66), OR, vy), mix(vec3(0.42, 0.42, 0.46), DEEP, vy), inner);
    float a = clamp(g * 0.9, 0.0, 1.0) * va;
    o = vec4(c * a, a); return;
  }
  if (vkind > 2.5) {
    float disk = smoothstep(1.0, 0.96, d);
    float fillM = smoothstep(0.02, 0.0, d - 0.93 * sqrt(vp));
    vec3 c = mix(WHITE, mix(vec3(0.98, 0.86, 0.80), OR, 0.35 + 0.65 * (1.0 - d)), fillM);
    float rim = smoothstep(0.05, 0.0, abs(d - 0.97)) * (0.75 + 0.25 * sin(t * 2.2));
    c = mix(c, DEEP, rim);
    o = over(c, max(disk, rim), shadow * 1.6) * va; return;
  }
  if (vkind > 0.5) {
    float disk = smoothstep(1.0, 0.95, d);
    float ring = smoothstep(0.07, 0.0, abs(d - 0.80));
    float ticks = step(0.5, fract(ang * 36.0 + t * 0.15));
    vec3 rc = mix(GREY, OR, step(ang, vp));
    vec3 c = mix(WHITE, rc, ring * (0.7 + 0.3 * ticks));
    c = mix(c, vec3(0.84, 0.84, 0.86), smoothstep(0.05, 0.0, abs(d - 0.97)));
    o = over(c, disk, shadow * 1.4) * va; return;
  }
  float st = vs;
  bool reading = st > 0.5 && st < 1.5;
  float coreR = 0.58;
  float core = smoothstep(coreR, coreR - 0.08, d);
  vec3 coreCol = mix(vec3(0.99, 0.90, 0.85), OR, 0.3 + 0.7 * vy);
  if (st < 0.5) coreCol = vec3(0.93, 0.93, 0.94);
  if (reading || st > 4.5) coreCol = WHITE;
  if (st > 2.5 && st < 3.5) coreCol = vec3(0.95, 0.88, 0.86);
  if (st > 3.5 && st < 4.5) coreCol = vec3(0.87, 0.87, 0.89);
  coreCol = mix(coreCol, coreCol * 0.78, smoothstep(0.05, 0.0, abs(d - coreR + 0.05)));
  float ringM = smoothstep(0.1, 0.03, abs(d - 0.82));
  vec3 rc = OR;
  float litM = step(ang, vp);
  if (reading) {
    float head = fract(t * 0.9 + vy * 3.7);
    float tail = fract(ang - head + 1.0);
    litM = smoothstep(0.0, 0.35, 1.0 - tail) * step(1.0 - tail, 0.45);
    rc = DEEP;
  }
  if (st > 4.5) litM = 0.6 + 0.4 * sin(t * 9.0 + ang * 30.0);
  if (st > 3.5 && st < 4.5) { rc = vec3(0.55, 0.55, 0.60); litM = step(0.45, fract(ang * 14.0)); }
  if (st > 2.5 && st < 3.5) { rc = vec3(0.69, 0.33, 0.29); litM = 1.0; }
  if (st < 0.5) { rc = vec3(0.72, 0.72, 0.75); litM = step(0.5, fract(ang * 8.0)); }
  vec3 ringCol = mix(vec3(0.88, 0.88, 0.90), rc, litM);
  float al = max(core, ringM);
  vec3 col = (coreCol * core + ringCol * ringM * (1.0 - core)) / max(al, 0.0001);
  float sh = exp(-max(d - 0.9, 0.0) * 8.0) * step(0.9, d) * 0.08;
  o = over(col, al, sh) * va;
}`;

type Gpu = { requestAdapter(): Promise<{ requestDevice(): Promise<any> } | null>; getPreferredCanvasFormat(): string }; // eslint-disable-line @typescript-eslint/no-explicit-any

async function webgpu(canvas: HTMLCanvasElement): Promise<StageRenderer | null> {
  const gpu = (navigator as unknown as { gpu?: Gpu }).gpu;
  if (!gpu) return null;
  try {
    const adapter = await gpu.requestAdapter();
    if (!adapter) return null;
    const device = await adapter.requestDevice();
    const ctx = canvas.getContext('webgpu') as any; // eslint-disable-line @typescript-eslint/no-explicit-any
    if (!ctx) return null;
    const format = gpu.getPreferredCanvasFormat();
    ctx.configure({ device, format, alphaMode: 'premultiplied' });
    const module = device.createShaderModule({ code: WGSL });
    const STRIDE = FLOATS * 4;
    const attrs = [0, 1, 2, 3, 4, 5, 6].map((i) => ({ shaderLocation: i, offset: i === 0 ? 0 : 4 + i * 4, format: i === 0 ? 'float32x2' : 'float32' }));
    const pipeline = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module, entryPoint: 'vs', buffers: [{ arrayStride: STRIDE, stepMode: 'instance', attributes: attrs }] },
      fragment: { module, entryPoint: 'fs', targets: [{ format, blend: {
        color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
        alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      } }] },
      primitive: { topology: 'triangle-list' },
    });
    const ubuf = device.createBuffer({ size: 16, usage: 0x40 | 0x8 });
    const ibuf = device.createBuffer({ size: MAX_INSTANCES * STRIDE, usage: 0x20 | 0x8 });
    const bind = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: ubuf } }] });
    const uni = new Float32Array(4);
    let lost = false;
    device.lost?.then(() => { lost = true; });
    return {
      kind: 'webgpu',
      draw(data, n, w, h, dpr, time) {
        if (lost) return;
        uni[0] = w * dpr; uni[1] = h * dpr; uni[2] = time; uni[3] = dpr;
        device.queue.writeBuffer(ubuf, 0, uni);
        if (n) device.queue.writeBuffer(ibuf, 0, data, 0, n * FLOATS);
        const enc = device.createCommandEncoder();
        const pass = enc.beginRenderPass({ colorAttachments: [{ view: ctx.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } }] });
        if (n) { pass.setPipeline(pipeline); pass.setBindGroup(0, bind); pass.setVertexBuffer(0, ibuf); pass.draw(6, n); }
        pass.end();
        device.queue.submit([enc.finish()]);
      },
      destroy() { try { ubuf.destroy(); ibuf.destroy(); device.destroy(); } catch { /* gone */ } },
    };
  } catch (e) {
    console.warn('swarm stage: WebGPU unavailable', e);
    return null;
  }
}

function webgl(canvas: HTMLCanvasElement): StageRenderer | null {
  try {
    const gl = canvas.getContext('webgl2', { premultipliedAlpha: true, alpha: true, antialias: false });
    if (!gl) return null;
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
      return s;
    };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, GLSL_VS));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, GLSL_FS));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) ?? 'link');
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, MAX_INSTANCES * FLOATS * 4, gl.DYNAMIC_DRAW);
    const S = FLOATS * 4;
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, S, 0); gl.vertexAttribDivisor(0, 1);
    for (let i = 1; i <= 6; i++) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 1, gl.FLOAT, false, S, 4 + i * 4); gl.vertexAttribDivisor(i, 1); }
    const uSize = gl.getUniformLocation(prog, 'size'), uTime = gl.getUniformLocation(prog, 'time');
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    return {
      kind: 'webgl',
      draw(data, n, w, h, dpr, time) {
        gl.viewport(0, 0, Math.round(w * dpr), Math.round(h * dpr));
        gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
        if (!n) return;
        gl.useProgram(prog);
        gl.uniform2f(uSize, w * dpr, h * dpr); gl.uniform1f(uTime, time);
        gl.bindVertexArray(vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, n * FLOATS);
        gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, n);
      },
      // the canvas keeps its one context (a remount gets the same one back), so it is not lost here
      destroy() { try { gl.deleteBuffer(buf); gl.deleteProgram(prog); gl.deleteVertexArray(vao); } catch { /* gone */ } },
    };
  } catch (e) {
    console.warn('swarm stage: WebGL2 unavailable', e);
    return null;
  }
}

/** WebGPU, else WebGL2, else null (draw in 2D). `prefer` forces a tier (for checking the fallbacks). */
export async function createStageRenderer(gpuCanvas: HTMLCanvasElement, glCanvas: HTMLCanvasElement, prefer?: 'webgl' | '2d'): Promise<StageRenderer | null> {
  if (prefer === '2d') return null;
  if (prefer !== 'webgl') { const r = await webgpu(gpuCanvas); if (r) return r; }
  return webgl(glCanvas);
}
