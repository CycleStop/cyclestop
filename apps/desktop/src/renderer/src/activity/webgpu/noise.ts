import type { Node } from 'three/webgpu'
import { Fn, dot, float, floor, fract, mix, vec2, vec3 } from 'three/tsl'

type Vec2Node = Node<'vec2'>

const tslHash = Fn(([p]: [Vec2Node]) => {
  const p3 = fract(vec3(p.x, p.y, p.x).mul(0.1031));
  const d = dot(p3, vec3(p3.y, p3.z, p3.x).add(33.33));
  const q = p3.add(d);
  return fract(q.x.add(q.y).mul(q.z));
});

export const tslNoise = Fn(([p]: [Vec2Node]) => {
  const i = floor(p);
  const f = fract(p);
  const u = f.mul(f).mul(float(3.0).sub(f.mul(2.0)));
  const a = tslHash(i);
  const b = tslHash(i.add(vec2(1.0, 0.0)));
  const c = tslHash(i.add(vec2(0.0, 1.0)));
  const d = tslHash(i.add(vec2(1.0, 1.0)));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
});

export const fbm = Fn(([p]: [Vec2Node]) => {
  const turn = vec2(p.x.mul(1.7).sub(p.y.mul(1.1)), p.x.mul(1.1).add(p.y.mul(1.7)))
  return tslNoise(p).mul(.55).add(tslNoise(turn.add(17)).mul(.29)).add(tslNoise(p.mul(4.3).add(31)).mul(.16))
})
