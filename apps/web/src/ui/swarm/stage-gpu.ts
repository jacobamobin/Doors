'use client';
/**
 * The swarm stage's renderer: every source hub, agent node, particle and the "your world" core is one
 * instance of a single quad, drawn in one instanced call. WebGPU (WGSL) first, WebGL2 (GLSL) when
 * WebGPU is missing; null when neither works, and the caller draws in 2D.
 *
 * Instance (8 floats): x, y, r, kind, p, y, s, a
 *   kind 0 agent  - p: ring progress 0-1, y: yield 0-1 (core colour), s: status
 *   kind 1 hub    - p: share of agents done 0-1, y: hue slot 0-1
 *   kind 2 spark  - y: 0 recalled (cool) .. 1 read now (warm)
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
fn yieldCol(y: f32) -> vec3f {
  if (y <= 0.001) { return vec3f(0.42, 0.41, 0.40); }
  let c1 = vec3f(0.93, 0.70, 0.42); let c2 = vec3f(1.0, 0.46, 0.20); let c3 = vec3f(1.0, 0.94, 0.80);
  if (y < 0.45) { return mix(c1 * 0.75, c1, y / 0.45); }
  if (y < 0.8) { return mix(c1, c2, (y - 0.45) / 0.35); }
  return mix(c2, c3, (y - 0.8) / 0.2);
}
fn hueCol(h: f32) -> vec3f {
  let k = vec3f(0.0, 0.33, 0.67);
  return 0.55 + 0.4 * cos(6.2831 * (h * 0.85 + k + 0.08));
}
@fragment fn fs(v: V) -> @location(0) vec4f {
  let d = length(v.uv);
  let ang = atan2(v.uv.x, -v.uv.y) / 6.2831 + 0.5;
  let t = u.time;
  if (v.kind > 1.5 && v.kind < 2.5) {
    // spark: a soft point of light, added to what is under it
    let g = exp(-d * d * 3.2) * v.a;
    let col = mix(vec3f(0.62, 0.76, 1.0), vec3f(1.0, 0.78, 0.46), v.y);
    return vec4f(col * g * 1.3, 0.0);
  }
  if (v.kind > 2.5) {
    // your world: a warm core that fills as findings arrive
    let core = smoothstep(1.0, 0.0, d);
    let rim = exp(-abs(d - 1.0) * 9.0) * (0.55 + 0.25 * sin(t * 2.2));
    let fill = smoothstep(0.02, 0.0, d - 0.95 * sqrt(v.p)) * 0.55;
    let col = vec3f(1.0, 0.78, 0.48) * (core * 0.5 + fill) + vec3f(1.0, 0.55, 0.25) * rim;
    let halo = exp(-max(d - 1.0, 0.0) * 3.0) * 0.35;
    return vec4f(col * v.a + vec3f(1.0, 0.6, 0.3) * halo * v.a, clamp(core * 0.8 + rim * 0.5, 0.0, 1.0) * v.a);
  }
  if (v.kind > 0.5) {
    // source hub: a ring of ticks that fills with the share of its pages read, its own hue
    let hc = hueCol(v.y);
    let disk = smoothstep(1.0, 0.95, d);
    let body = vec3f(0.11, 0.105, 0.10) + hc * 0.10 * (1.0 - d);
    let ring = smoothstep(0.06, 0.0, abs(d - 0.86));
    let ticks = step(0.5, fract(ang * 36.0 + t * 0.15));
    let lit = step(ang, v.p);
    let rc = mix(hc * 0.25, hc * 1.1, lit) * (0.7 + 0.3 * ticks);
    var col = mix(body, rc, ring);
    let halo = exp(-max(d - 1.0, 0.0) * 5.0) * (1.0 - disk) * 0.35;
    return vec4f(col * disk * v.a + hc * halo * v.a, disk * v.a);
  }
  // agent: a core coloured by what it found, a ring that says what it is doing
  let st = v.s;
  let yc = yieldCol(v.y);
  let coreR = 0.58;
  let core = smoothstep(coreR, coreR - 0.08, d);
  let n = sqrt(max(0.0, 1.0 - (d / coreR) * (d / coreR)));
  var coreCol = yc * (0.55 + 0.45 * n) + vec3f(1.0) * pow(max(0.0, dot(normalize(vec3f(v.uv / coreR, n)), normalize(vec3f(-0.4, -0.6, 0.7)))), 18.0) * 0.6;
  if (st < 0.5) { coreCol = vec3f(0.16, 0.155, 0.15); }
  if (st > 2.5 && st < 3.5) { coreCol = vec3f(0.22, 0.17, 0.16); }
  let ringD = abs(d - 0.82);
  let ringM = smoothstep(0.1, 0.03, ringD);
  var arc = v.p;
  var rc = vec3f(0.96, 0.76, 0.48);
  if (st > 0.5 && st < 1.5) { // reading: a sweep that turns while the page is read
    let head = fract(t * 0.9 + v.y * 3.7);
    let tail = fract(ang - head + 1.0);
    arc = 0.0;
    rc = vec3f(1.0, 0.45, 0.2) * smoothstep(0.0, 0.35, 1.0 - tail) * step(1.0 - tail, 0.45);
  }
  if (st > 4.5) { // extracting
    rc = vec3f(1.0, 0.62, 0.3) * (0.6 + 0.4 * sin(t * 9.0 + ang * 30.0));
    arc = 1.0;
  }
  if (st > 3.5 && st < 4.5) { // recalled from memory: a dashed silver ring
    rc = vec3f(0.74, 0.80, 0.92) * step(0.45, fract(ang * 14.0));
    arc = 1.0;
  }
  if (st > 2.5 && st < 3.5) { rc = vec3f(0.48, 0.30, 0.27); arc = 1.0; }
  if (st < 0.5) { rc = vec3f(0.32, 0.31, 0.30) * step(0.5, fract(ang * 8.0)); arc = 1.0; }
  let lit = select(step(ang, arc), 1.0, st > 0.5 && st < 1.5);
  let track = vec3f(0.2, 0.19, 0.18);
  let ringCol = mix(track, rc, lit);
  var col = mix(vec3f(0.0), coreCol, core);
  var al = core;
  col = col + ringCol * ringM * (1.0 - core);
  al = max(al, ringM);
  // glow by yield once done, a pulse while reading
  let glowK = select(0.0, 0.25 + 0.75 * v.y, st > 1.5 && st < 2.5) + select(0.0, 0.35, st > 0.5 && st < 1.5) + select(0.0, 0.18, st > 3.5 && st < 4.5);
  let halo = exp(-max(d - 0.9, 0.0) * 4.5) * step(0.9, d) * glowK;
  let hcol = select(yc, vec3f(0.7, 0.78, 0.95), st > 3.5 && st < 4.5);
  return vec4f((col * al + hcol * halo * 0.8) * v.a, al * v.a);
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
vec3 yieldCol(float y) {
  if (y <= 0.001) return vec3(0.42, 0.41, 0.40);
  vec3 c1 = vec3(0.93, 0.70, 0.42); vec3 c2 = vec3(1.0, 0.46, 0.20); vec3 c3 = vec3(1.0, 0.94, 0.80);
  if (y < 0.45) return mix(c1 * 0.75, c1, y / 0.45);
  if (y < 0.8) return mix(c1, c2, (y - 0.45) / 0.35);
  return mix(c2, c3, (y - 0.8) / 0.2);
}
vec3 hueCol(float h) { return 0.55 + 0.4 * cos(6.2831 * (h * 0.85 + vec3(0.0, 0.33, 0.67) + 0.08)); }
void main() {
  float d = length(uv);
  float ang = atan(uv.x, -uv.y) / 6.2831 + 0.5;
  float t = time;
  if (vkind > 1.5 && vkind < 2.5) {
    float g = exp(-d * d * 3.2) * va;
    vec3 col = mix(vec3(0.62, 0.76, 1.0), vec3(1.0, 0.78, 0.46), vy);
    o = vec4(col * g * 1.3, 0.0); return;
  }
  if (vkind > 2.5) {
    float core = smoothstep(1.0, 0.0, d);
    float rim = exp(-abs(d - 1.0) * 9.0) * (0.55 + 0.25 * sin(t * 2.2));
    float fill = smoothstep(0.02, 0.0, d - 0.95 * sqrt(vp)) * 0.55;
    vec3 col = vec3(1.0, 0.78, 0.48) * (core * 0.5 + fill) + vec3(1.0, 0.55, 0.25) * rim;
    float halo = exp(-max(d - 1.0, 0.0) * 3.0) * 0.35;
    o = vec4(col * va + vec3(1.0, 0.6, 0.3) * halo * va, clamp(core * 0.8 + rim * 0.5, 0.0, 1.0) * va); return;
  }
  if (vkind > 0.5) {
    vec3 hc = hueCol(vy);
    float disk = smoothstep(1.0, 0.95, d);
    vec3 body = vec3(0.11, 0.105, 0.10) + hc * 0.10 * (1.0 - d);
    float ring = smoothstep(0.06, 0.0, abs(d - 0.86));
    float ticks = step(0.5, fract(ang * 36.0 + t * 0.15));
    float lit = step(ang, vp);
    vec3 rc = mix(hc * 0.25, hc * 1.1, lit) * (0.7 + 0.3 * ticks);
    vec3 col = mix(body, rc, ring);
    float halo = exp(-max(d - 1.0, 0.0) * 5.0) * (1.0 - disk) * 0.35;
    o = vec4(col * disk * va + hc * halo * va, disk * va); return;
  }
  float st = vs;
  vec3 yc = yieldCol(vy);
  float coreR = 0.58;
  float core = smoothstep(coreR, coreR - 0.08, d);
  float n = sqrt(max(0.0, 1.0 - (d / coreR) * (d / coreR)));
  vec3 coreCol = yc * (0.55 + 0.45 * n) + vec3(1.0) * pow(max(0.0, dot(normalize(vec3(uv / coreR, n)), normalize(vec3(-0.4, -0.6, 0.7)))), 18.0) * 0.6;
  if (st < 0.5) coreCol = vec3(0.16, 0.155, 0.15);
  if (st > 2.5 && st < 3.5) coreCol = vec3(0.22, 0.17, 0.16);
  float ringM = smoothstep(0.1, 0.03, abs(d - 0.82));
  float arc = vp;
  vec3 rc = vec3(0.96, 0.76, 0.48);
  bool reading = st > 0.5 && st < 1.5;
  if (reading) {
    float head = fract(t * 0.9 + vy * 3.7);
    float tail = fract(ang - head + 1.0);
    arc = 0.0;
    rc = vec3(1.0, 0.45, 0.2) * smoothstep(0.0, 0.35, 1.0 - tail) * step(1.0 - tail, 0.45);
  }
  if (st > 4.5) { rc = vec3(1.0, 0.62, 0.3) * (0.6 + 0.4 * sin(t * 9.0 + ang * 30.0)); arc = 1.0; }
  if (st > 3.5 && st < 4.5) { rc = vec3(0.74, 0.80, 0.92) * step(0.45, fract(ang * 14.0)); arc = 1.0; }
  if (st > 2.5 && st < 3.5) { rc = vec3(0.48, 0.30, 0.27); arc = 1.0; }
  if (st < 0.5) { rc = vec3(0.32, 0.31, 0.30) * step(0.5, fract(ang * 8.0)); arc = 1.0; }
  float lit = reading ? 1.0 : step(ang, arc);
  vec3 ringCol = mix(vec3(0.2, 0.19, 0.18), rc, lit);
  vec3 col = coreCol * core + ringCol * ringM * (1.0 - core);
  float al = max(core, ringM);
  float glowK = ((st > 1.5 && st < 2.5) ? 0.25 + 0.75 * vy : 0.0) + (reading ? 0.35 : 0.0) + ((st > 3.5 && st < 4.5) ? 0.18 : 0.0);
  float halo = exp(-max(d - 0.9, 0.0) * 4.5) * step(0.9, d) * glowK;
  vec3 hcol = (st > 3.5 && st < 4.5) ? vec3(0.7, 0.78, 0.95) : yc;
  o = vec4((col * al + hcol * halo * 0.8) * va, al * va);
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
