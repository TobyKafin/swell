// The lineup map, as a tilted 3D scene. Two meshes share one grid: the ground
// (seabed, sand, hills, rocks) and the water surface, which is pushed up by the
// simulated swell so the waves have real height. No physics here. Everything is
// read from the grids model.js computed, packed into two float textures.
//
// World: x along the beach, y out to sea. In three.js that is (x, height, -y), so
// the camera sits over the land and looks out to sea.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export const VEX = 3.2; // waves are drawn this much taller than life, or you would not see them
const VEX_LAND = 2.2;

// Shared by both vertex and fragment shaders: read the fields at a world point and
// work out which wave is passing and how tall the water stands.
const COMMON = /* glsl */ `
uniform sampler2D tA; // depth, travel time, wave height, break multiplier
uniform sampler2D tB; // second swell travel time, its height, reef, rocks
uniform vec3 uGrid;   // x0, width, height of the simulated area
uniform vec2 uOut1, uOut2; // travel time gained per meter past the map edge, in deep water
uniform vec3 uCell;        // one cell in texture units (x, y), and in meters
uniform float uTime, uW1, uW2, uHas2, uGrp, uN1;
const float TAU = 6.2832;

// Set multiplier for wave number n. Must match setMult() in model.js.
float mult(float n) {
  return 1.0 + uGrp * (0.38 * cos(TAU * n / uN1) + 0.2 * cos(TAU * n / (uN1 * 0.37) + 1.3));
}
// Travel time past the edge of the simulated area: carry on at the slope it had
// at the edge, so crests run off the map without a kink. ch picks the texture channel.
float beyond(sampler2D tex, vec4 ch, vec2 tc, vec2 over, vec2 deep) {
  if (dot(over, over) < 1e-6) return 0.0;
  vec2 t = clamp(tc, uCell.xy * 1.5, 1.0 - uCell.xy * 1.5);
  vec2 ex = vec2(uCell.x, 0.0), ey = vec2(0.0, uCell.y);
  vec2 g = vec2(dot(texture2D(tex, t + ex) - texture2D(tex, t - ex), ch), dot(texture2D(tex, t + ey) - texture2D(tex, t - ey), ch)) / (2.0 * uCell.z);
  if (abs(g.x) > 0.6 || abs(g.y) > 0.6) g = deep; // land, or nonsense
  return dot(over, g);
}
struct Wv { float h; float Hs; float M; float reef; float rock; float ph; float loc; float m; float brk; float broken; float crest; float eta; };
Wv wave(vec2 w) {
  vec2 wc = clamp(w, vec2(uGrid.x, 0.0), vec2(uGrid.x + uGrid.y, uGrid.z));
  vec2 over = w - wc;
  vec2 tc = vec2((wc.x - uGrid.x) / uGrid.y, wc.y / uGrid.z);
  vec4 A = texture2D(tA, tc);
  vec4 B = texture2D(tB, tc);
  Wv q;
  q.h = A.r; q.Hs = A.b; q.M = A.a; q.reef = B.b; q.rock = B.a;
  // which wave is this, and where in it are we? loc < 0 is the shoreward side.
  q.ph = uW1 * (uTime - A.g - beyond(tA, vec4(0.0, 1.0, 0.0, 0.0), tc, over, uOut1));
  float n = floor(q.ph / TAU + 0.5);
  q.loc = q.ph - n * TAU;
  float ph2 = uW2 * (uTime - B.r - (uHas2 > 0.5 ? beyond(tB, vec4(1.0, 0.0, 0.0, 0.0), tc, over, uOut2) : 0.0));
  float r2 = uHas2 * clamp(B.g / max(q.Hs, 0.08), 0.0, 1.2);
  q.m = max(0.0, mult(n) + r2 * cos(ph2));
  q.brk = q.m / max(q.M, 0.02);
  q.broken = smoothstep(0.96, 1.04, q.brk) * step(0.02, q.h);
  q.crest = pow(0.5 + 0.5 * cos(q.loc), mix(1.3, 7.0, clamp(q.brk, 0.0, 1.0)));
  q.eta = q.m * q.Hs * q.crest * (1.0 - 0.45 * q.broken) + uHas2 * B.g * 0.35 * cos(ph2) * smoothstep(0.5, 3.0, q.h);
  q.eta *= smoothstep(0.0, 0.35, q.h);
  return q;
}
// Land height in meters. The simulated grid only knows a gentle ramp, so hills
// are added here for looks. They start well back from the water.
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
float fbm(vec2 p) {
  float a = 0.5, s = 0.0;
  for (int i = 0; i < 4; i++) { s += a * vnoise(p); p = p * 2.03 + 7.1; a *= 0.5; }
  return s;
}
// Height of the land in meters. The simulation only knows a gentle ramp. The bluff
// behind the beach and the hills on top are scenery, and never touch the sim.
float landEl(vec2 w, float h, float rock) {
  float el = -h + max(0.0, -w.y) * 0.03;
  float bluff = smoothstep(1.5, 1.95, el + (fbm(w * 0.03 + 11.0) - 0.5) * 0.9);
  float hills = (fbm(w * 0.012 + 4.0) - 0.25) * 16.0 + (fbm(w * 0.05) - 0.5) * 3.0;
  return el + (1.0 - step(0.2, rock)) * (bluff * 5.0 + max(0.0, hills) * smoothstep(2.0, 5.0, el));
}
`;

const WATER_VERT = COMMON + /* glsl */ `
uniform float uVex;
varying vec2 vW;
varying vec3 vPos;
void main() {
  vW = position.xy;
  Wv q = wave(vW);
  // far outside the simulated area the mesh is too coarse to carry waves. Flatten them
  // there and let the shading alone suggest the swell.
  vec2 wc = clamp(vW, vec2(uGrid.x, 0.0), vec2(uGrid.x + uGrid.y, uGrid.z));
  float flat_ = 1.0 - smoothstep(40.0, 200.0, length(vW - wc));
  vPos = vec3(vW.x, q.eta * uVex * flat_, -vW.y);
  gl_Position = projectionMatrix * viewMatrix * vec4(vPos, 1.0);
}`;

const WATER_FRAG = COMMON + /* glsl */ `
uniform float uWind, uChop, uLine;
uniform vec2 uWindDir, uFog;
uniform vec3 uSky, uSun;
varying vec2 vW;
varying vec3 vPos;
void main() {
  vec2 w = vW;
  Wv q = wave(w);
  if (q.h < -0.4) discard;
  float d = max(q.h, 0.0);

  // water, by depth. Sandbars and reefs show up because they are shallow.
  // Cold water. Grey-green, not postcard blue.
  vec3 col = mix(vec3(0.58, 0.72, 0.64), vec3(0.34, 0.60, 0.56), smoothstep(0.0, 1.4, d));
  col = mix(col, vec3(0.15, 0.44, 0.46), smoothstep(1.0, 4.0, d));
  col = mix(col, vec3(0.07, 0.30, 0.37), smoothstep(3.5, 9.0, d));
  col = mix(col, vec3(0.05, 0.21, 0.30), smoothstep(8.0, 16.0, d));
  // kelp beds, outside the break
  float kelp = smoothstep(0.57, 0.63, fbm(w * 0.045 + 50.0)) * smoothstep(4.0, 5.5, d) * (1.0 - smoothstep(9.0, 12.0, d)) * (1.0 - q.broken);
  kelp *= smoothstep(0.35, 0.6, fbm(w * vec2(0.5, 0.25) + 8.0)); // stringy, not blobby
  col = mix(col, vec3(0.20, 0.19, 0.08), kelp * 0.55);
  float rk = max(q.reef, q.rock) * exp(-d * 0.3) * (0.45 + 0.75 * fbm(w * 0.3));
  col = mix(col, vec3(0.17, 0.24, 0.20), clamp(rk, 0.0, 0.6));
  col *= 0.94 + 0.12 * fbm(w * 0.05 + 3.0);

  // light it as a real surface: sun on the faces, sky in the glancing angles
  vec3 N = normalize(cross(dFdx(vPos), dFdy(vPos)));
  if (N.y < 0.0) N = -N;
  vec2 rip = vec2(vnoise(w * 0.8 + uTime * 0.3) - 0.5, vnoise(w * 0.8 + 31.0 - uTime * 0.25) - 0.5);
  N = normalize(N + vec3(rip.x, 0.0, rip.y) * (0.05 + 0.3 * uChop));
  vec3 V = normalize(cameraPosition - vPos);
  col += clamp((dot(N, uSun) - uSun.y) * 1.25, -0.22, 0.4) * vec3(0.75, 0.95, 0.92);
  col += vec3(0.20) * smoothstep(0.8, 1.0, q.crest) * (1.0 - q.broken) * clamp(q.m * q.Hs * 0.6, 0.0, 1.0);
  float fres = min(0.6, pow(1.0 - max(dot(N, V), 0.0), 3.0));
  col = mix(col, uSky, fres * 0.5);
  col += vec3(1.0, 0.97, 0.88) * pow(max(dot(reflect(-uSun, N), V), 0.0), 90.0) * 0.55;

  // wind: streaks along the wind, and whitecaps when it blows
  vec2 wp = vec2(-uWindDir.y, uWindDir.x);
  float streak = fbm(vec2(dot(w, wp) * 0.16, dot(w, uWindDir) * 0.03 - uTime * uWind * 0.5));
  col += (streak - 0.5) * 0.22 * uWind * uWind;
  float caps = smoothstep(0.80 - 0.14 * uChop, 0.88, fbm(w * 0.22 - uWindDir * uTime * 0.9) * (0.75 + 0.5 * vnoise(w * 1.3)));
  caps *= uChop * smoothstep(1.2, 3.0, d) * step(0.25, uChop);

  // whitewater: a bright bore at the front of each broken wave, lace left behind
  float fn = fbm(w * 0.3 + vec2(0.0, uTime * 0.2));
  float band = smoothstep(-0.6, -0.28, q.loc) * (1.0 - smoothstep(0.1, 2.9, q.loc));
  float foam = q.broken * band * (0.45 + 0.9 * fn);
  float lace = (1.0 - smoothstep(0.45, 1.5, q.M)) * smoothstep(0.46, 0.7, fbm(w * 0.16 - vec2(0.0, uTime * 0.05))) * 0.5;
  foam = clamp(foam + lace * step(0.02, q.h) + caps, 0.0, 1.0);
  vec3 white = vec3(1.0) * (0.86 + 0.14 * clamp(dot(N, uSun) + 0.4, 0.0, 1.0));
  col = mix(col, white, foam);

  // the line where an average wave starts to break
  float bl = 1.0 - smoothstep(0.0, 1.6, abs(q.M - 1.0) / max(fwidth(q.M), 1e-4));
  bl *= step(0.5, fract((w.x + w.y) * 0.1)) * step(0.4, q.h) * uLine;
  col = mix(col, vec3(1.0, 0.92, 0.55), bl * 0.45);

  // the thin white edge where water meets sand
  float sw = 0.10 + 0.07 * sin(q.ph);
  float edge = smoothstep(sw, sw * 0.4, q.h) * step(0.0, q.h);
  col = mix(col, vec3(1.0), edge * 0.85);

  float dist = length(cameraPosition - vPos);
  col = mix(col, uSky, smoothstep(uFog.x, uFog.y, dist));
  // shallow water is see-through, so the sand and reef show
  float alpha = max(mix(0.45, 1.0, smoothstep(0.0, 1.3, q.h)), max(foam, edge));
  gl_FragColor = vec4(col, alpha);
}`;

const GROUND_VERT = COMMON + /* glsl */ `
uniform float uVexLand;
varying vec2 vW;
varying vec3 vPos;
void main() {
  vW = position.xy;
  vec2 wc = clamp(vW, vec2(uGrid.x, 0.0), vec2(uGrid.x + uGrid.y, uGrid.z));
  vec2 tc = vec2((wc.x - uGrid.x) / uGrid.y, wc.y / uGrid.z);
  float h = texture2D(tA, tc).r;
  vec4 B = texture2D(tB, tc);
  float y = h < 0.0 ? landEl(vW, h, B.a) * uVexLand : -h;
  vPos = vec3(vW.x, y, -vW.y);
  gl_Position = projectionMatrix * viewMatrix * vec4(vPos, 1.0);
}`;

const GROUND_FRAG = COMMON + /* glsl */ `
uniform vec2 uFog;
uniform vec3 uSky, uSun;
varying vec2 vW;
varying vec3 vPos;
void main() {
  vec2 w = vW;
  vec2 wc = clamp(w, vec2(uGrid.x, 0.0), vec2(uGrid.x + uGrid.y, uGrid.z));
  vec2 tc = vec2((wc.x - uGrid.x) / uGrid.y, wc.y / uGrid.z);
  float h = texture2D(tA, tc).r;
  vec4 B = texture2D(tB, tc);
  vec3 N = normalize(cross(dFdx(vPos), dFdy(vPos)));
  if (N.y < 0.0) N = -N;

  vec3 sand = vec3(0.74, 0.69, 0.60) * (0.9 + 0.18 * fbm(w * 1.3));
  vec3 rockC = vec3(0.27, 0.25, 0.24) * (0.55 + 0.9 * fbm(w * 0.5 + 9.0));
  vec3 col;
  if (h > 0.0) {
    // seabed, seen through shallow water
    col = mix(sand * 0.85, vec3(0.30, 0.42, 0.40), smoothstep(0.0, 2.5, h));
    col = mix(col, vec3(0.16, 0.19, 0.17) * (0.6 + 0.8 * fbm(w * 0.4)), clamp(max(B.b, B.a), 0.0, 1.0) * 0.85);
  } else {
    float el = landEl(w, h, B.a);
    col = mix(sand * 0.72, sand, smoothstep(0.0, 0.5, el)); // wet sand by the water
    // a wrack line of kelp and driftwood
    col = mix(col, vec3(0.30, 0.26, 0.19), smoothstep(0.62, 0.72, fbm(w * vec2(0.5, 2.2))) * smoothstep(0.25, 0.4, el) * (1.0 - smoothstep(0.5, 0.75, el)) * 0.8);
    // the bluff face: dark rock wherever it is steep
    col = mix(col, rockC, smoothstep(0.10, 0.30, 1.0 - N.y) * step(1.2, el));
    // on top: coastal prairie, gold and green, with dark clumps of cypress and scrub
    vec3 veg = mix(vec3(0.60, 0.56, 0.31), vec3(0.33, 0.43, 0.24), fbm(w * 0.06 + 1.7));
    veg *= 0.84 + 0.32 * vnoise(w * 0.9);
    veg = mix(veg, vec3(0.11, 0.20, 0.13), smoothstep(0.50, 0.60, fbm(w * 0.02 + 30.0)) * 0.7);
    col = mix(col, veg, smoothstep(5.6, 6.6, el + (fbm(w * 0.25) - 0.5) * 1.2) * smoothstep(0.45, 0.2, 1.0 - N.y));
  }
  col = mix(col, rockC, smoothstep(0.2, 0.55, B.a) * step(h, 0.15));
  // sea rocks: pale on top where the birds sit
  col = mix(col, vec3(0.62, 0.61, 0.57), smoothstep(0.2, 0.55, B.a) * step(h, -1.2) * smoothstep(0.8, 0.95, N.y) * 0.5);
  col *= 0.5 + 0.72 * clamp(dot(N, uSun), 0.0, 1.0);

  float dist = length(cameraPosition - vPos);
  col = mix(col, uSky, smoothstep(uFog.x, uFog.y, dist));
  gl_FragColor = vec4(col, 1.0);
}`;

// Grid lines: fine inside the simulated area, stretching out fast beyond it.
function axis(lo, hi, step, extLo, extHi) {
  const a = [];
  for (let v = lo; v <= hi + 1e-6; v += step) a.push(v);
  let s = step * 2, v = lo;
  while (v > extLo) {
    v = Math.max(extLo, v - s);
    s *= 1.22;
    a.unshift(v);
  }
  s = step * 2;
  v = hi;
  while (v < extHi) {
    v = Math.min(extHi, v + s);
    s *= 1.22;
    a.push(v);
  }
  return a;
}

export function createMapView(canvas) {
  const S = window.Swell;
  const { NX, NY, X0, LX, LY } = S.GRID;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(34, 1, 5, 9000);

  const dataA = new Float32Array(NX * NY * 4), dataB = new Float32Array(NX * NY * 4);
  const mk = (data) => {
    const t = new THREE.DataTexture(data, NX, NY, THREE.RGBAFormat, THREE.FloatType);
    t.minFilter = t.magFilter = THREE.LinearFilter;
    t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
    t.needsUpdate = true;
    return t;
  };
  const tA = mk(dataA), tB = mk(dataB);
  const U = {
    tA: { value: tA }, tB: { value: tB }, uGrid: { value: new THREE.Vector3(X0, LX, LY) },
    uOut1: { value: new THREE.Vector2() }, uOut2: { value: new THREE.Vector2() }, uCell: { value: new THREE.Vector3(1 / NX, 1 / NY, S.GRID.DX) },
    uTime: { value: 0 }, uW1: { value: 1 }, uW2: { value: 1 }, uHas2: { value: 0 }, uGrp: { value: 0 }, uN1: { value: 8 },
    uWind: { value: 0 }, uChop: { value: 0 }, uLine: { value: 1 }, uWindDir: { value: new THREE.Vector2(0, 1) },
    uVex: { value: VEX }, uVexLand: { value: VEX_LAND }, uFog: { value: new THREE.Vector2(700, 3200) },
    uSky: { value: new THREE.Color() }, uSun: { value: new THREE.Vector3(-0.5, 0.78, 0.38).normalize() },
  };

  const xs = axis(X0, X0 + LX, 1.25, -2600, 2600), ys = axis(0, LY, 1.25, -420, 5200);
  const nx = xs.length, ny = ys.length;
  const pos = new Float32Array(nx * ny * 3);
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const k = (j * nx + i) * 3;
      pos[k] = xs[i];
      pos[k + 1] = ys[j];
    }
  const idx = new Uint32Array((nx - 1) * (ny - 1) * 6);
  let n = 0;
  for (let j = 0; j < ny - 1; j++)
    for (let i = 0; i < nx - 1; i++) {
      const a = j * nx + i, b = a + nx;
      idx[n++] = a; idx[n++] = a + 1; idx[n++] = b;
      idx[n++] = b; idx[n++] = a + 1; idx[n++] = b + 1;
    }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));

  const ground = new THREE.Mesh(geo, new THREE.ShaderMaterial({ uniforms: U, vertexShader: GROUND_VERT, fragmentShader: GROUND_FRAG, side: THREE.DoubleSide }));
  const water = new THREE.Mesh(geo, new THREE.ShaderMaterial({ uniforms: U, vertexShader: WATER_VERT, fragmentShader: WATER_FRAG, side: THREE.DoubleSide, transparent: true, depthWrite: false }));
  ground.frustumCulled = water.frustumCulled = false;
  water.renderOrder = 1;
  scene.add(ground, water);

  // Sky: fog at the horizon, pale blue overhead, a warm glow where the sun is.
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(7000, 24, 12),
    new THREE.ShaderMaterial({
      uniforms: U, side: THREE.BackSide, depthWrite: false,
      vertexShader: 'varying vec3 vD; void main() { vD = position; gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0); }',
      fragmentShader: `uniform vec3 uSky, uSun; varying vec3 vD;
        void main() {
          vec3 d = normalize(vD);
          vec3 c = mix(uSky, vec3(0.56, 0.71, 0.82), smoothstep(0.05, 0.5, d.y));
          c += vec3(0.30, 0.16, 0.02) * pow(max(dot(d, normalize(vec3(uSun.x, 0.12, uSun.z))), 0.0), 6.0) * (1.0 - smoothstep(0.0, 0.4, d.y));
          gl_FragColor = vec4(c, 1.0);
        }`,
    })
  );
  sky.renderOrder = -1;
  sky.frustumCulled = false;
  scene.add(sky);

  // Cypress on the bluff tops. Every tree asks the same land function the ground
  // uses how high it stands, and shrinks to nothing if it finds itself on a beach.
  const tint = (g, r, gg, b) => {
    const n = g.attributes.position.count, c = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) c.set([r, gg, b], i * 3);
    g.setAttribute('color', new THREE.BufferAttribute(c, 3));
    return g;
  };
  const blob = (x, y, z, sx, sy, sz) => tint(new THREE.SphereGeometry(1, 7, 5).scale(sx, sy, sz).translate(x, y, z), 0.09, 0.19, 0.12);
  const treeGeo = new THREE.InstancedBufferGeometry().copy(
    mergeGeometries([
      tint(new THREE.CylinderGeometry(0.25, 0.4, 2.2, 5).translate(0, 1.1, 0), 0.22, 0.17, 0.13),
      blob(0.3, 2.5, 0, 2.3, 1.0, 2.0), blob(1.6, 3.0, 0.3, 1.7, 0.7, 1.4), blob(-0.9, 2.0, -0.3, 1.5, 0.8, 1.4), blob(0.2, 3.3, -0.2, 1.3, 0.6, 1.2), // flat-topped, pushed over by the wind
    ])
  );
  const NT = 3200, inst = new Float32Array(NT * 3);
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < NT; i++) inst.set([-1000 + rnd() * 2000, -400 + rnd() * 700, 1.0 + rnd() * 1.3], i * 3);
  treeGeo.setAttribute('aInst', new THREE.InstancedBufferAttribute(inst, 3));
  treeGeo.instanceCount = NT;
  const trees = new THREE.Mesh(
    treeGeo,
    new THREE.ShaderMaterial({
      uniforms: U,
      vertexShader: COMMON + `uniform float uVexLand; attribute vec3 aInst; attribute vec3 color; varying vec3 vC; varying vec3 vP; varying vec3 vN;
        void main() {
          vec2 w = aInst.xy;
          vec2 wc = clamp(w, vec2(uGrid.x, 0.0), vec2(uGrid.x + uGrid.y, uGrid.z));
          vec2 tc = vec2((wc.x - uGrid.x) / uGrid.y, wc.y / uGrid.z);
          float h = texture2D(tA, tc).r;
          float el = landEl(w, h, texture2D(tB, tc).a);
          // only up on top, and only in clumps
          float ok = step(h, 0.0) * step(6.4, el) * step(0.47, fbm(w * 0.02 + 30.0));
          float a = hash(w) * 0.9 - 0.45, ca = cos(a), sa = sin(a);
          vec3 p = vec3(position.x * ca - position.z * sa, position.y, position.x * sa + position.z * ca) * aInst.z * ok;
          vP = vec3(w.x, el * uVexLand, -w.y) + p;
          vN = vec3(normal.x * ca - normal.z * sa, normal.y, normal.x * sa + normal.z * ca);
          vC = color * (0.8 + 0.5 * hash(w + 3.0));
          gl_Position = projectionMatrix * viewMatrix * vec4(vP, 1.0);
        }`,
      fragmentShader: `uniform vec3 uSky, uSun; uniform vec2 uFog; varying vec3 vC; varying vec3 vP; varying vec3 vN;
        void main() {
          vec3 c = vC * (0.55 + 1.1 * clamp(dot(normalize(vN), uSun), 0.0, 1.0));
          gl_FragColor = vec4(mix(c, uSky, smoothstep(uFog.x, uFog.y, length(cameraPosition - vP))), 1.0);
        }`,
    })
  );
  trees.frustumCulled = false;
  scene.add(trees);

  // The surfer. Built about three times life size, or they would be four pixels of nothing.
  const sun = new THREE.DirectionalLight(0xffffff, 2.2);
  sun.position.copy(U.uSun.value);
  scene.add(sun, new THREE.HemisphereLight(0xdff3ff, 0x2a6f80, 1.6));
  const mat = (c) => new THREE.MeshLambertMaterial({ color: c });
  const suit = mat(0x1c2328), skin = mat(0xd9a57e);
  const part = (geo, m, parent, x, y, z) => {
    const o = new THREE.Mesh(geo, m);
    o.position.set(x || 0, y || 0, z || 0);
    parent.add(o);
    return o;
  };
  // The shack on the beach, leaning the way old shacks do, and the dog who waits.
  const wood = mat(0x8f7458), dark = mat(0x33261c);
  const shack = new THREE.Group();
  part(new THREE.BoxGeometry(3.2, 2.3, 2.6), wood, shack, 0, 1.15, 0);
  for (let i = -3; i <= 3; i++) part(new THREE.BoxGeometry(0.04, 2.3, 0.02), dark, shack, i * 0.45, 1.15, 1.31); // gaps between planks
  part(new THREE.BoxGeometry(3.9, 0.16, 3.3), mat(0x9a9c98), shack, 0, 2.6, 0).rotation.z = 0.2;
  part(new THREE.BoxGeometry(0.85, 0.85, 0.06), mat(0xe9eef0), shack, -0.75, 1.4, 1.31);
  part(new THREE.BoxGeometry(0.85, 0.07, 0.08), dark, shack, -0.75, 1.4, 1.32);
  part(new THREE.BoxGeometry(0.07, 0.85, 0.08), dark, shack, -0.75, 1.4, 1.32);
  part(new THREE.BoxGeometry(0.75, 1.65, 0.06), dark, shack, 0.8, 0.83, 1.31);
  const lean = part(new THREE.SphereGeometry(1, 14, 8), mat(0xf6efdc), shack, 2.0, 1.25, 0.5); // a board against the wall
  lean.scale.set(0.27, 1.3, 0.045);
  lean.rotation.z = 0.22;
  part(new THREE.BoxGeometry(0.035, 2.0, 0.02), mat(0xd8523c), lean, 0, 0, 1.1).scale.set(1 / 0.27, 1 / 1.3, 1);
  shack.rotation.set(0, 0.55, 0.07); // door toward the camera, so you can see it
  shack.scale.setScalar(4.5);

  const fur = mat(0xf4ecdc), furDark = mat(0xd9c9a8);
  const dog = new THREE.Group(); // sitting, facing +x
  const dbody = part(new THREE.CapsuleGeometry(0.17, 0.34, 4, 8), fur, dog, -0.05, 0.36, 0);
  dbody.rotation.z = -0.55;
  part(new THREE.SphereGeometry(0.2, 10, 8), fur, dog, -0.2, 0.2, 0); // haunches
  const dhead = new THREE.Group();
  dhead.position.set(0.16, 0.68, 0);
  dog.add(dhead);
  part(new THREE.SphereGeometry(0.15, 10, 8), fur, dhead, 0, 0, 0);
  part(new THREE.BoxGeometry(0.16, 0.09, 0.1), fur, dhead, 0.15, -0.04, 0);
  part(new THREE.SphereGeometry(0.03, 6, 5), dark, dhead, 0.235, -0.02, 0);
  for (const sd of [-1, 1]) {
    part(new THREE.BoxGeometry(0.07, 0.14, 0.03), furDark, dhead, -0.02, -0.02, sd * 0.15);
    part(new THREE.CylinderGeometry(0.04, 0.04, 0.38, 6), fur, dog, 0.12, 0.19, sd * 0.09);
  }
  const tail = new THREE.Group();
  tail.position.set(-0.36, 0.12, 0);
  dog.add(tail);
  part(new THREE.CapsuleGeometry(0.04, 0.3, 3, 6), fur, tail, -0.17, 0.03, 0).rotation.z = Math.PI / 2 - 0.2;
  dog.scale.setScalar(6);
  scene.add(shack, dog);

  // Find a stretch of dry sand for them. Runs each time the coast changes.
  function placeProps(sim) {
    lastSim = sim;
    let best = null;
    for (const x of [-110, 110, -150, 150, -60, 60, 0, -175, 175]) {
      let yw = null, ys = null;
      for (let y = LY - 5; y > 6; y -= 2.5) {
        const h = S.sample(sim.h, x, y), rock = S.sample(sim.rock, x, y) > 0.1;
        if (rock) yw = null; // a sea rock is not a beach
        else if (yw === null && h < -0.1) yw = y;
        if (yw !== null && !rock && h < -0.9) {
          ys = y;
          break;
        }
      }
      if (ys !== null && (!best || yw - ys > best.yw - best.ys)) best = { x, yw, ys };
    }
    shack.visible = dog.visible = !!best;
    if (!best) return;
    const ground = (x, y) => Math.max(0, -S.sample(sim.h, x, y)) * U.uVexLand.value;
    shack.position.set(best.x, ground(best.x, best.ys) - 0.09 * shack.scale.x, -best.ys);
    const dx = best.x + 3.8 * shack.scale.x, dy = best.ys + (best.yw - best.ys) * 0.55;
    dog.position.set(dx, ground(dx, dy), -dy);
  }

  const surfer = new THREE.Group();
  const rig = new THREE.Group(); // board and rider. Faces +x.
  surfer.add(rig);
  const board = part(new THREE.SphereGeometry(1, 20, 10), mat(0xf6efdc), rig, 0, 0.05, 0);
  board.scale.set(1.4, 0.05, 0.36);
  part(new THREE.BoxGeometry(2.2, 0.012, 0.035), mat(0xd8523c), rig, 0, 0.1, 0);
  const hips = new THREE.Group();
  hips.position.set(-0.2, 0.12, 0);
  rig.add(hips);
  part(new THREE.CapsuleGeometry(0.17, 0.42, 4, 10), suit, hips, 0, 0.36, 0);
  part(new THREE.SphereGeometry(0.135, 12, 10), skin, hips, 0.02, 0.82, 0);
  part(new THREE.SphereGeometry(0.15, 12, 10, 0, 6.3, 0, 2.0), suit, hips, -0.015, 0.83, 0).rotation.z = 0.5; // the hood. It is 52 degrees in there.
  const arms = [-1, 1].map((sd) => {
    const sh = new THREE.Group();
    sh.position.set(0, 0.6, sd * 0.23);
    hips.add(sh);
    part(new THREE.CapsuleGeometry(0.055, 0.42, 3, 8), suit, sh, 0, -0.26, 0);
    part(new THREE.SphereGeometry(0.06, 8, 6), suit, sh, 0, -0.54, 0); // gloves
    return sh;
  });
  const legs = [-1, 1].map((sd) => {
    const hip = new THREE.Group();
    hip.position.set(-0.2, 0.12, sd * 0.12);
    rig.add(hip);
    part(new THREE.CapsuleGeometry(0.07, 0.62, 3, 8), suit, hip, -0.4, 0, 0).rotation.z = Math.PI / 2;
    part(new THREE.SphereGeometry(0.075, 8, 6), suit, hip, -0.82, 0, 0); // booties
    return hip;
  });
  surfer.scale.setScalar(5.5);
  scene.add(surfer);
  let pose = 0, face = Math.PI / 2;
  // x, y in meters. lift = water height there. heading = radians in the map plane.
  // paddling = lying down and stroking, otherwise sitting up and waiting.
  function setSurfer(x, y, lift, heading, paddling, t, dt) {
    pose += ((paddling ? 1 : 0) - pose) * Math.min(1, dt * 5);
    let d = heading - face;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    face += d * Math.min(1, dt * 6);
    surfer.position.set(x, lift * U.uVex.value + 0.045 * surfer.scale.x, -y);
    if (zoom > 1 && (x !== sx || y !== sy)) {
      sx = x;
      sy = y;
      placeCamera();
    }
    sx = x;
    sy = y;
    surfer.rotation.y = face;
    // the dog keeps an eye on you
    dog.rotation.y = Math.atan2(y + dog.position.z, x - dog.position.x);
    tail.rotation.y = 0.5 * Math.sin(t * 9) * (paddling ? 1 : 0.35);
    dhead.rotation.z = 0.06 * Math.sin(t * 0.8);
    const sit = 1 - pose;
    rig.rotation.z = 0.16 * sit + 0.03 * Math.sin(t * 1.7);
    rig.rotation.x = 0.05 * Math.sin(t * 1.3);
    hips.rotation.z = -1.32 * pose - 0.1 * sit;
    arms.forEach((a, i) => {
      // sitting: hands resting forward on the board. Paddling: alternate strokes.
      a.rotation.z = 0.5 * sit + pose * (1.5 + 1.2 * Math.sin(t * 7 + i * Math.PI));
      a.rotation.x = (i ? 1 : -1) * 0.3 * pose;
    });
    legs.forEach((l, i) => {
      // sitting: legs hang in the water, straddling the board
      l.rotation.z = 1.25 * sit;
      l.rotation.x = (i ? 1 : -1) * 0.5 * sit;
    });
  }

  let tilt = 52, yaw = 0, zoom = 1, sx = 0, sy = 150, lastSim = null, vw = 1, vh = 1;
  // The camera circles a spot in the lineup. Tilt is how far down it looks (90 is
  // straight down). Yaw swings it around so you look off to the left or right.
  // Zoomed all the way out, things are drawn bigger than life so you can see them:
  // the surfer 5.5 times, waves 3.2 times taller. Zooming in shrinks each of those
  // back toward 1, so by about 5.5x everything on screen is true to scale.
  const ex = (k) => Math.max(1, k / zoom);
  function placeCamera() {
    const th = (tilt * Math.PI) / 180, ya = (yaw * Math.PI) / 180;
    const half = Math.tan((camera.fov * Math.PI) / 360);
    // far enough back that the whole simulated area fits, whichever way the window is shaped
    let dist = Math.max(LY / 2 / half, (LX / 2 + 4) / (camera.aspect * half));
    dist *= 1 + 0.3 * Math.abs(Math.sin(ya)); // seen on the diagonal the map is wider
    U.uFog.value.set(dist * 1.15, dist * 3.4); // the fog bank sits close on this coast
    // tilted, the near ground looms large, so aim further out to sea to keep the land from filling the frame
    // zoomed in, the camera follows the surfer instead of the middle of the map
    const f = Math.min(1, (zoom - 1) / 1.2);
    const tx = sx * f, ty = LY * (0.5 + 0.2 * Math.cos(th)) * (1 - f) + sy * f;
    dist /= zoom;
    const sn = Math.sin(ya), cs = Math.cos(ya);
    camera.position.set(tx - sn * dist * Math.cos(th), dist * Math.sin(th), -ty + cs * dist * Math.cos(th));
    camera.up.set(Math.sin(th) * sn, Math.cos(th) + 1e-4, -Math.sin(th) * cs);
    camera.lookAt(tx, 0, -ty);
    camera.updateMatrixWorld();
  }

  function setSim(sim) {
    const N = NX * NY, a = sim.sw1, b = sim.sw2;
    for (let k = 0; k < N; k++) {
      dataA[k * 4] = sim.h[k];
      dataA[k * 4 + 1] = a.T[k];
      dataA[k * 4 + 2] = a.HsShow[k];
      dataA[k * 4 + 3] = sim.M[k];
      dataB[k * 4] = b ? b.T[k] : 0;
      dataB[k * 4 + 1] = b ? b.HsShow[k] : 0;
      dataB[k * 4 + 2] = sim.reef[k];
      dataB[k * 4 + 3] = sim.rock[k];
    }
    tA.needsUpdate = tB.needsUpdate = true;
    U.uW1.value = a.w;
    U.uOut1.value.set(a.out[0], a.out[1]);
    U.uW2.value = b ? b.w : 1;
    if (b) U.uOut2.value.set(b.out[0], b.out[1]);
    U.uHas2.value = b ? 1 : 0;
    U.uGrp.value = sim.grp;
    U.uN1.value = sim.N1;
    U.uWind.value = Math.min(1, sim.inp.windKt / 30);
    U.uChop.value = sim.chop;
    const wa = (sim.inp.windDeg * Math.PI) / 180;
    U.uWindDir.value.set(Math.sin(wa), Math.cos(wa));
    U.uSky.value.setRGB(0.84, 0.87, 0.87).lerp(new THREE.Color().setRGB(0.68, 0.71, 0.72), Math.min(1, sim.chop * 1.2));
    placeProps(sim);
    renderer.setClearColor(U.uSky.value, 1);
  }
  function resize(w, h) {
    vw = w;
    vh = h;
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    placeCamera();
  }
  function setView(tiltDeg, yawDeg, zoomBy) {
    tilt = tiltDeg;
    yaw = yawDeg;
    if (zoomBy && zoomBy !== zoom) {
      zoom = zoomBy;
      U.uVex.value = ex(VEX);
      U.uVexLand.value = ex(VEX_LAND);
      surfer.scale.setScalar(ex(5.5));
      shack.scale.setScalar(ex(4.5));
      dog.scale.setScalar(ex(6));
      if (lastSim) placeProps(lastSim);
    }
    placeCamera();
  }
  function render(time) {
    U.uTime.value = time;
    sky.position.copy(camera.position);
    renderer.render(scene, camera);
  }

  // world (x, y) at sea level to canvas pixels, and back
  const v = new THREE.Vector3(), ray = new THREE.Vector3();
  function project(x, y, elev) {
    v.set(x, elev || 0, -y).project(camera);
    return [(v.x * 0.5 + 0.5) * vw, (-v.y * 0.5 + 0.5) * vh];
  }
  function unproject(mx, my) {
    v.set((mx / vw) * 2 - 1, -(my / vh) * 2 + 1, 0.5).unproject(camera);
    ray.copy(v).sub(camera.position);
    if (ray.y > -1e-6) return null; // looking at the sky
    const t = -camera.position.y / ray.y;
    return [camera.position.x + ray.x * t, -(camera.position.z + ray.z * t)];
  }
  return { setSim, resize, render, setView, setSurfer, project, unproject };
}
