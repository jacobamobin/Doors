// @ts-nocheck -- TSL node typings fight swizzles and overloads; the shader graph is checked at runtime by three.
/** Agent particles: one spark per page read, arcing from the user out towards what it found. GPU-animated. */
import * as THREE from 'three/webgpu';
import { float, Fn, instancedBufferAttribute, length, mix, sin, smoothstep, uniform, uv, vec2, vec3, vec4, clamp } from 'three/tsl';
import { ACCENT } from './buildings';

const N = 512;

export class Particles {
  readonly sprite: THREE.Sprite;
  readonly time = uniform(0);
  readonly pxScale = uniform(1);
  private from: THREE.InstancedBufferAttribute;
  private to: THREE.InstancedBufferAttribute;
  private slot = 0;

  constructor() {
    this.from = new THREE.InstancedBufferAttribute(new Float32Array(N * 4).fill(-1e6), 4); // xyz, start
    this.to = new THREE.InstancedBufferAttribute(new Float32Array(N * 4), 4); // xyz, duration
    const f = instancedBufferAttribute(this.from, 'vec4');
    const t = instancedBufferAttribute(this.to, 'vec4');
    const k = clamp(this.time.sub(f.w).div(t.w), 0, 1);
    const e = float(1).sub(float(1).sub(k).pow(3)); // ease out
    const span = length(t.xz.sub(f.xz));
    const pos = mix(f.xyz, t.xyz, e).add(vec3(0, sin(e.mul(Math.PI)).mul(span.mul(0.22).add(20)), 0));
    const life = sin(k.mul(Math.PI)).mul(k.lessThan(1).select(float(1), float(0)));
    const mat = new THREE.SpriteNodeMaterial({ transparent: true, depthWrite: false, depthTest: false, blending: THREE.NormalBlending });
    mat.sizeAttenuation = false;
    mat.positionNode = pos;
    mat.scaleNode = vec2(this.pxScale.mul(float(9).mul(life).add(0.001)));
    mat.colorNode = Fn(() => {
      const d = length(uv().sub(0.5)).mul(2);
      const core = smoothstep(float(0.55), float(0.2), d);
      const halo = smoothstep(float(1), float(0.3), d).mul(0.35);
      return vec4(mix(vec3(ACCENT.r, ACCENT.g, ACCENT.b), vec3(1, 0.93, 0.88), core.mul(0.5)), core.add(halo).mul(life));
    })();
    this.sprite = new THREE.Sprite(mat);
    this.sprite.count = N;
    this.sprite.frustumCulled = false;
    this.sprite.renderOrder = 20;
  }

  emit(from: THREE.Vector3, to: THREE.Vector3, now: number, duration = 1.8) {
    const i = this.slot++ % N;
    const F = this.from.array as Float32Array, T = this.to.array as Float32Array;
    F.set([from.x, from.y, from.z, now], i * 4);
    T.set([to.x, to.y, to.z, duration], i * 4);
    this.from.needsUpdate = true;
    this.to.needsUpdate = true;
  }
}
