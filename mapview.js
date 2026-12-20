// The lineup map, as a tilted 3D scene. Two meshes share one grid: the ground
// (seabed, sand, hills, rocks) and the water surface, which is pushed up by the
// simulated swell so the waves have real height. No physics here. Everything is
// read from the grids model.js computed, packed into two float textures.
//
// World: x along the beach, y out to sea. In three.js that is (x, height, -y), so
// the camera sits over the land and looks out to sea.
import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

// Zoomed out, the surfer and the height of the waves are both drawn this many times
// life size, or you would not see either. Same factor for both, so a wave is the
// right size next to the surfer. Everything else (land, rocks, trees, shack, dog)
// is life size at every zoom.
export const BIG = 2.1;
const REACH = 4;
// Waves are drawn this much taller than life at every zoom. At true height a six foot
// swell seen from a bluff is a ripple, and nobody paints a ripple on a surf shop sign.
const TALL = 1.6; // by this zoom they are back to life size. In between: a little bigger than life.

// Shared by both vertex and fragment shaders: read the fields at a world point and
// work out which wave is passing and how tall the water stands.
const COMMON = /* glsl */ `
uniform sampler2D tA; // depth, travel time, wave height, break multiplier
uniform sampler2D tB; // second swell travel time, its height, reef, rocks
uniform sampler2D tC; // a river's current, x and y, in m/s
uniform float uFlow;  // 1 when there is one
uniform vec3 uGrid;   // x0, width, height of the simulated area
uniform vec2 uOut1, uOut2; // travel time gained per meter past the map edge, in deep water
uniform vec3 uCell;        // one cell in texture units (x, y), and in meters
uniform float uTime, uW1, uW2, uHas2, uGrp, uN1, uRide, uTube;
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
struct Wv { float h; float Hs; float M; float reef; float rock; float ph; float loc; float m; float brk; float broken; float crest; float eta; float tube; float xm; };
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
  // Down at water level the front of a wave is judged by its crest, not by the ground under
  // each bit of it: a face is clean until the crest behind it has broken. Find the crest (so many
  // meters back up the travel-time slope) and ask how close to breaking the wave is there.
  // xm is how far ahead of the crest this point is, in meters.
  q.tube = 0.0; q.xm = 0.0;
  if (uRide > 0.5 && q.loc < 0.0 && q.loc > -1.5 && A.r > 0.3 && dot(over, over) < 1e-6) {
    vec2 t = clamp(tc, uCell.xy * 1.5, 1.0 - uCell.xy * 1.5);
    vec2 gT = vec2(texture2D(tA, t + vec2(uCell.x, 0.0)).g - texture2D(tA, t - vec2(uCell.x, 0.0)).g, texture2D(tA, t + vec2(0.0, uCell.y)).g - texture2D(tA, t - vec2(0.0, uCell.y)).g) / (2.0 * uCell.z);
    float gl = length(gT);
    if (gl > 0.02 && gl < 1.2) {
      q.xm = -q.loc / (uW1 * gl);
      vec2 pc = w - gT / gl * q.xm;
      float Mc = texture2D(tA, vec2((pc.x - uGrid.x) / uGrid.y, pc.y / uGrid.z)).a;
      q.brk = q.m / max(Mc, 0.02);
      q.tube = uTube * smoothstep(0.78, 0.93, q.brk) * (1.0 - smoothstep(1.0, 1.15, q.brk));
    }
  }
  // From the water the white starts a touch later, so the pocket right at the curl is still face.
  q.broken = smoothstep(0.96 + 0.05 * uRide, 1.04 + 0.05 * uRide, q.brk) * step(0.02, q.h);
  // A wave about to throw has a wall for a front: the face goes nearly vertical under the lip.
  float wall = smoothstep(0.45, 1.0, q.brk) * (1.0 - smoothstep(1.05, 1.3, q.brk));
  q.crest = pow(0.5 + 0.5 * cos(q.loc), mix(1.3, 7.0, clamp(q.brk, 0.0, 1.0)) * (q.loc < 0.0 ? 1.0 + 8.0 * wall : 1.0));
  // Under a throwing lip the wall is scooped out: nearly sheer for a foot or so behind you,
  // then a curved floor running out toward the beach. That hollow is the barrel.
  if (q.tube > 0.0) q.crest = mix(q.crest, q.xm < 0.35 ? mix(1.0, 0.42, q.xm / 0.35) : 0.42 * exp(-(q.xm - 0.35) / 1.6), q.tube);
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
// distance to the nearest of a scatter of points: the stuff cauliflower foam is made of
float blobs(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  float d = 1.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 g = vec2(float(x), float(y));
    vec2 o = vec2(hash(i + g), hash(i + g + 37.0));
    d = min(d, length(g + o - f));
  }
  return d;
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
  // A craggy rock cliff. It goes up in two goes, with a ledge between, and its line wanders.
  float n = el + (fbm(w * 0.03 + 11.0) - 0.5) * 0.9 + (fbm(w * 0.15 + 3.0) - 0.5) * 0.3;
  float bluff = 0.4 * smoothstep(1.45, 1.58, n) + 0.6 * smoothstep(1.64, 1.82, n);
  float hills = (fbm(w * 0.012 + 4.0) - 0.25) * 16.0 + (fbm(w * 0.05) - 0.5) * 3.0;
  float tall = 8.0 + 5.0 * fbm(w * 0.012 + 60.0); // 25 to 40 feet, depending where you stand
  // boulders and shelves of rock lying at the foot
  float rub = smoothstep(0.55, 1.2, el) * max(0.0, fbm(w * 0.22 + 17.0) - 0.47) * 6.0 * (1.0 - bluff) * step(0.0, w.y); // (not behind the back of the map, where a sand flat climbs slowly to the hills and would be all rubble)
  return el + (1.0 - step(0.2, rock)) * (bluff * tall + rub + max(0.0, hills) * 1.8 * smoothstep(2.0, 5.0, el));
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
  // Which way the wave is going: downhill in travel time, backwards.
  vec2 tc = clamp(vec2((wc.x - uGrid.x) / uGrid.y, wc.y / uGrid.z), uCell.xy * 1.5, 1.0 - uCell.xy * 1.5);
  vec2 g = vec2(texture2D(tA, tc + vec2(uCell.x, 0.0)).g - texture2D(tA, tc - vec2(uCell.x, 0.0)).g, texture2D(tA, tc + vec2(0.0, uCell.y)).g - texture2D(tA, tc - vec2(0.0, uCell.y)).g);
  vec2 dir = length(g) > 1e-5 && length(g) < 1.2 * uCell.z ? normalize(g) : vec2(0.0, -1.0);
  // A wave about to break stands up and throws its lip ahead of itself. A sheet of
  // heights cannot overhang, so the top of the crest is slid shoreward instead.
  float pitch = smoothstep(0.3, 0.98, q.brk) * (1.0 - smoothstep(1.02, 1.3, q.brk)) * smoothstep(0.4, 1.0, q.h);
  float y = q.eta * (1.0 + 0.3 * pitch); // it stands up a little as it goes, no more: a spike at the break looks wrong
  float lip = 0.0; // the thrown lip is its own piece of geometry now: see LIP_VERT
  // broken water is a heap of lumps, tallest right where it lands
  float band = smoothstep(-0.65, -0.3, q.loc) * (1.0 - smoothstep(0.3, 2.2, q.loc));
  float lump = 1.0 - blobs(vW * 0.22 + vec2(0.0, uTime * 0.12));
  y += q.broken * band * q.m * q.Hs * (0.25 + 0.75 * lump * lump) * 0.8 * smoothstep(0.0, 0.35, q.h);
  vPos = vec3(vW.x + dir.x * lip * uVex * flat_, y * uVex * flat_, -(vW.y + dir.y * lip * uVex * flat_));
  gl_Position = projectionMatrix * viewMatrix * vec4(vPos, 1.0);
}`;

const WATER_FRAG = COMMON + /* glsl */ `
uniform float uWind, uChop, uLine;
uniform vec2 uWindDir, uFog, uRideE;
uniform vec3 uSky, uSun;
varying vec2 vW;
varying vec3 vPos;
// A hard edge that is still smooth at the pixel level. Everything here is painted
// in flat colours with edges like this, the way a sign painter would.
float cut(float e, float v) { float a = fwidth(v) * 1.7 + 1e-5; return smoothstep(e - a, e + a, v); }
const vec3 INK = vec3(0.07, 0.17, 0.24);
void main() {
  vec2 w = vW;
  Wv q = wave(w);
  if (q.h < 0.0) discard;
  float d = q.h;

  // depth, in five flat bands with wobbly edges
  float dw = d * (1.0 + 0.16 * (fbm(w * 0.03 + 2.0) - 0.5));
  vec3 col = vec3(0.62, 0.86, 0.76);
  col = mix(col, vec3(0.33, 0.72, 0.69), cut(0.7, dw));
  col = mix(col, vec3(0.15, 0.55, 0.60), cut(2.0, dw));
  col = mix(col, vec3(0.08, 0.41, 0.52), cut(4.5, dw));
  col = mix(col, vec3(0.06, 0.30, 0.43), cut(8.5, dw));

  // reef and kelp: flat patches with an inked edge
  // Noise is the dear part of this shader, so each pattern is only worked out where it can show.
  float reefV = max(q.reef, q.rock) * (1.0 - smoothstep(2.5, 5.0, d));
  if (reefV > 0.0) reefV *= 0.75 + 0.5 * fbm(w * 0.12);
  col = mix(col, INK, cut(0.36, reefV) * 0.55);
  col = mix(col, vec3(0.25, 0.40, 0.36), cut(0.44, reefV));
  // a few beds, not a rash
  float kelpV = smoothstep(4.2, 5.0, d) * (1.0 - smoothstep(8.0, 9.5, d)) * (1.0 - q.broken);
  if (kelpV > 0.0) kelpV *= 0.5 * vnoise(w * 0.022 + 50.0) + 0.5 * vnoise(w * 0.06 + 9.0);
  col = mix(col, INK, cut(0.715, kelpV) * 0.5);
  col = mix(col, vec3(0.30, 0.37, 0.16), cut(0.74, kelpV));

  // swell: each wave is a lit front, a shadowed back, and a bright line along the crest
  float size = clamp(q.m * q.Hs / 0.9, 0.0, 1.0) * smoothstep(0.1, 0.6, d) * (1.0 - q.broken);
  // Halfway between two waves the count of where-in-the-wave-are-we jumps from one wave to the
  // next. Every soft edge below goes wrong on that one row of pixels and draws a thin dark line
  // across the sea. So nothing wave-shaped is painted there.
  size *= 1.0 - step(1.0, fwidth(q.loc));
  float front = cut(-1.15, q.loc) * (1.0 - cut(mix(-0.12, -0.02, q.tube), q.loc)); // loc < 0 is the shoreward face
  float back = cut(0.12, q.loc) * (1.0 - cut(1.3, q.loc));
  col = mix(col, col * 1.3 + 0.05, front * size * 0.9);
  col = mix(col, col * 0.68, back * size);
  // the trough in front of a wave lies in its shadow, and a dark line runs along its back
  col = mix(col, col * 0.80, cut(-1.9, q.loc) * (1.0 - cut(-1.15, q.loc)) * size * 0.8);
  col = mix(col, vec3(0.04, 0.10, 0.16), cut(0.13, q.loc) * (1.0 - cut(0.21, q.loc)) * size * 0.55);
  // A wave standing up to break is drawn like a cartoon: flat blue bands down the face
  // with black lines between them, a white lip outlined in black, and a black line at its foot.
  // Toward the curl the lines sweep up into the lip, which is a real curl of geometry.
  const vec3 BLACK = vec3(0.04, 0.06, 0.09);
  float sk = smoothstep(0.3, 0.85, q.brk) * size; // eases in from well out on the shoulder
  float fw = mix(1.1, 0.38, smoothstep(0.45, 1.0, q.brk)); // the face narrows as it stands up into a wall
  float u = clamp((q.loc + fw + 0.1) / fw, 0.0, 1.0); // 0 at the foot of the face, 1 at the lip
  float t = smoothstep(0.55, 1.0, q.brk);         // 0 out on the shoulder, 1 where it is breaking
  float su = u * 3.0 - t * t * 1.6 + (sk > 0.0 ? 0.2 * (fbm(w * 0.04) - 0.5) : 0.0);
  // Riding, the lines run up the face instead of along it, the way water is drawn up a wave:
  // each starts at the foot and climbs to the lip, bending back toward the curl as it goes.
  // So each line is a slice through the wave and shows its shape, steep where the line stands
  // up and gentle where it lies down, and they stream past as you travel.
  if (uRide > 0.5) su = (dot(w, uRideE) + 3.2 * u * u) / 1.7;
  float fs = abs(fract(su) - 0.5) * 2.0; // 0 on a line, 1 in the middle of a band
  vec3 faceC = mix(vec3(0.20, 0.60, 0.78), vec3(0.50, 0.84, 0.90), step(0.5, fract(su * 0.5)));
  faceC = mix(faceC, vec3(0.78, 0.94, 0.95), cut(0.82, u) * (1.0 - t) * (1.0 - uRide)); // light catches the top of the shoulder
  if (uRide > 0.5) faceC = mix(vec3(0.56, 0.88, 0.90), vec3(0.10, 0.42, 0.66), smoothstep(0.0, 1.0, u)) * (0.94 + 0.12 * step(0.5, fract(su * 0.5)));
  // Riding, the lines start as nothing out on the flat and thicken as they climb, and the
  // face's colour melts into the trough instead of stopping at an edge.
  float grow = mix(1.0, smoothstep(0.02, 0.55, u), uRide);
  faceC = mix(faceC, mix(BLACK, faceC, cut(mix(0.13, 0.10, uRide) * grow, fs)), mix(1.0, smoothstep(0.0, 0.3, u), uRide));
  faceC *= 1.0 - 0.45 * q.tube * (1.0 - smoothstep(0.3, 2.4, q.xm)); // it is dark in there, darkest against the back wall
  float onFace = front * sk * mix(cut(0.03, u), smoothstep(0.0, 0.4, u), uRide);
  col = mix(col, faceC, onFace);
  float line = cut(-0.13, q.loc) * (1.0 - cut(0.13, q.loc));
  col = mix(col, vec3(0.84, 0.96, 0.92), line * size * 0.9 * (1.0 - sk));
  // The lip itself, white. Its width is set in phase, which on a long swell is meters of face:
  // from the bluff that reads well, but down at water level it paints a white shelf under the
  // rider. There it is held to the top half meter.
  float lipW = cut(mix(-0.2, -0.02, q.tube), q.loc) * (1.0 - cut(0.18, q.loc));
  if (uRide > 0.5 && q.loc < 0.0) lipW *= 1.0 - smoothstep(0.3, 0.55, q.xm);
  col = mix(col, vec3(1.0, 0.99, 0.95), lipW * sk);
  col = mix(col, BLACK, cut(-0.26, q.loc) * (1.0 - cut(-0.2, q.loc)) * sk * (1.0 - q.tube) * (1.0 - uRide));  // black under the lip
  col = mix(col, BLACK, cut(0.18, q.loc) * (1.0 - cut(0.27, q.loc)) * sk);   // black over it
  col = mix(col, BLACK, cut(-fw - 0.16, q.loc) * (1.0 - cut(-fw - 0.08, q.loc)) * sk * (1.0 - uRide)); // black at the foot

  // Down at water level, an ink line runs along the very top of every wave, so its top edge
  // stands out against the sky, the sea behind it, or the next wave.
  if (uRide > 0.5) {
    float top = (1.0 - smoothstep(0.6, 1.0, abs(q.loc - 0.015) / (fwidth(q.loc) * 2.2 + 0.014))) * step(abs(q.loc), 0.6);
    // only once a wave is standing up: a line along a low swell in open water looks like a crack in the sea
    col = mix(col, BLACK, top * smoothstep(0.08, 0.3, size + q.broken * 0.3) * smoothstep(0.4, 0.7, q.brk));
  }

  // wind: on a blown-out day, little white dabs all over the place
  float capV = 0.0;
  if (uChop >= 0.25 && d > 1.2) capV = fbm(w * 0.22 - uWindDir * uTime * 0.9) * (0.75 + 0.5 * vnoise(w * 1.3));
  float caps = cut(0.80 - 0.12 * uChop, capV) * step(0.25, uChop) * smoothstep(1.2, 3.0, d);
  vec2 wp = vec2(-uWindDir.y, uWindDir.x);
  float streak = cut(0.62, fbm(vec2(dot(w, wp) * 0.2, dot(w, uWindDir) * 0.035 - uTime * uWind * 0.5)));
  col = mix(col, col * 1.12, streak * uWind * 0.8);

  // whitewater: cauliflower. Round white lobes, pale blue in the creases, an ink outline.
  float band = smoothstep(-0.65, -0.3, q.loc) * (1.0 - smoothstep(0.3, 3.0, q.loc));
  float foamV = q.broken * band, bl0 = 1.0;
  if (foamV > 0.0) {
    bl0 = blobs(w * 0.22 + vec2(0.0, uTime * 0.12));
    foamV *= 0.5 + 0.5 * fbm(w * 0.16 + vec2(0.0, uTime * 0.15)) + 0.35 * (1.0 - bl0);
  }
  float laceV = (1.0 - smoothstep(0.45, 1.5, q.M)) * step(0.02, q.h) * 0.95;
  if (laceV > 0.0) laceV *= 0.9 * fbm(w * 0.11 - vec2(0.0, uTime * 0.04)) + 0.1 * (1.0 - blobs(w * 0.14 + 5.0));
  foamV = max(max(foamV, laceV), caps * 0.7);
  col = mix(col, vec3(0.04, 0.06, 0.09), cut(0.40, foamV) * 0.9);
  col = mix(col, vec3(0.74, 0.90, 0.94), cut(0.455, foamV));
  col = mix(col, vec3(1.0, 0.99, 0.95), cut(0.56, foamV));
  // creases between the lobes of a fresh pile
  col = mix(col, vec3(0.62, 0.84, 0.93), cut(0.62, foamV) * q.broken * band * cut(0.40, bl0) * 0.9);

  // the line where an average wave starts to break
  float bl = 1.0 - smoothstep(0.0, 1.6, abs(q.M - 1.0) / max(fwidth(q.M), 1e-4));
  bl *= step(0.5, fract((w.x + w.y) * 0.1)) * step(0.4, q.h) * uLine;
  col = mix(col, vec3(1.0, 0.86, 0.42), bl * 0.7);

  // A river's current: the water it carries is greener and cloudier, and streaks of foam and
  // silt slide down it the way it runs.
  if (uFlow > 0.5) {
    vec2 tcc = vec2((vW.x - uGrid.x) / uGrid.y, vW.y / uGrid.z);
    vec2 cu = texture2D(tC, tcc).xy;
    float sp = length(cu);
    if (sp > 0.04 && tcc.x > 0.0 && tcc.x < 1.0 && tcc.y > 0.0 && tcc.y < 1.0) {
      vec2 d = cu / sp;
      float k = min(1.0, sp * 1.3) * (1.0 - q.broken);
      col = mix(col, vec3(0.30, 0.52, 0.44), k * 0.45);
      float st = fbm(vec2(dot(vW, vec2(-d.y, d.x)) * 0.55, dot(vW, d) * 0.06 - uTime * 0.11));
      col = mix(col, vec3(0.80, 0.93, 0.86), cut(0.6, st) * k * 0.55);
    }
  }
  // the wash on the sand: white, breathing in and out with the waves
  float sw = 0.16 + 0.09 * sin(q.ph);
  col = mix(col, vec3(1.0, 0.99, 0.95), 1.0 - cut(sw, q.h));

  float dist = length(cameraPosition - vPos);
  col = mix(col, uSky, smoothstep(uFog.x, uFog.y, dist) * 0.9);
  gl_FragColor = vec4(col, 1.0);
}`;

// The lip. A sheet of heights cannot curl over itself, so the part of a breaking wave
// that does is a separate ribbon, rebuilt every frame along each crest: it leaves the top
// of the wave, goes forward, over and down in a tightening spiral. How far round it has got
// depends on how close that stretch of wave is to breaking, so along a peeling wave the
// ribbon opens from nothing on the shoulder to a full tube at the curl. You can see into it.
const LIP_VERT = /* glsl */ `
attribute vec3 aRad;  // which way is out, from the middle of the tube
attribute vec4 aInfo; // angle round the curl, how far round this stretch goes, foam, hollowness
varying vec3 vPos; varying vec3 vRad; varying vec4 vInfo;
void main() {
  vPos = position; vRad = aRad; vInfo = aInfo;
  gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
}`;
const LIP_FRAG = /* glsl */ `
uniform vec3 uSky; uniform vec2 uFog; uniform float uTime, uRide; uniform vec4 uCutaway;
varying vec3 vPos; varying vec3 vRad; varying vec4 vInfo;
float cut(float e, float v) { float a = fwidth(v) * 1.7 + 1e-5; return smoothstep(e - a, e + a, v); }
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
void main() {
  const vec3 BLACK = vec3(0.04, 0.06, 0.09);
  float th = vInfo.x, end = vInfo.y, foam = vInfo.z;
  float u = clamp((th + 0.4) / max(end + 0.4, 0.05), 0.0, 1.0); // 0 where it leaves the crest, 1 at the falling edge
  // a ragged falling edge
  float rag = vnoise(vec2(dot(vPos.xz, vec2(0.9, 0.7)) * 1.6, uTime * 1.5));
  if (u > 0.9 + 0.1 * rag) discard;
  // A window in the lip. Whoever is riding under it would be hidden by the curtain of water
  // between them and the camera, so that bit of curtain is left out, with a ragged edge.
  if (uCutaway.w > 0.0) {
    vec3 ray = uCutaway.xyz - cameraPosition;
    float along = dot(vPos - cameraPosition, ray) / dot(ray, ray);
    float off = length(vPos - cameraPosition - ray * along);
    if (along > 0.0 && along < 1.02 && off < uCutaway.w * (0.85 + 0.3 * rag)) discard;
  }
  bool outside = dot(vRad, cameraPosition - vPos) > 0.0;
  // bands that run along the wave, so they wrap round the curl, with black between them
  float b = th * 2.2;
  float fs = abs(fract(b) - 0.5) * 2.0;
  float alt = step(0.5, fract(b * 0.5));
  // Outside it is the back of the wave carried over the top: sea blue, paling as it falls.
  // Inside is the roof of the tube: deep and dark.
  vec3 over = mix(mix(vec3(0.16, 0.52, 0.66), vec3(0.24, 0.62, 0.74), alt), mix(vec3(0.55, 0.84, 0.90), vec3(0.78, 0.94, 0.95), alt), smoothstep(0.3, 1.4, th));
  vec3 c = outside ? over : mix(vec3(0.04, 0.18, 0.32), vec3(0.09, 0.32, 0.48), alt);
  c = mix(BLACK, c, max(cut(0.16, fs), outside ? max(uRide, 1.0 - smoothstep(0.2, 0.7, th)) : uRide * smoothstep(0.7, 1.2, th))); // no lines on the back of the wave, and from the water none on the outside at all
  // the falling edge: a black line, then white water
  // (from the water the white edge is kept thin, or at a glancing angle the roof is all zebra)
  float we = mix(0.80, 0.89, uRide);
  c = mix(c, BLACK, cut(we - mix(0.06, 0.025, uRide), u) * (1.0 - cut(we, u)));
  c = mix(c, vec3(1.0, 0.99, 0.95), cut(we, u));
  c = mix(c, vec3(1.0, 0.99, 0.95), foam * (outside ? 1.0 : mix(0.6, 0.2, uRide))); // once it has landed it is all whitewater (from inside the tube the roof stays blue)
  float dist = length(cameraPosition - vPos);
  gl_FragColor = vec4(mix(c, uSky, smoothstep(uFog.x, uFog.y, dist) * 0.9), 1.0);
}`;

const GROUND_VERT = COMMON + /* glsl */ `
uniform float uVexLand;
varying vec2 vW;
varying vec3 vPos;
varying vec3 vSmooth; // the lie of the land over several meters, for soft round shading
float hgt(vec2 w) {
  vec2 wc = clamp(w, vec2(uGrid.x, 0.0), vec2(uGrid.x + uGrid.y, uGrid.z));
  vec2 tc = vec2((wc.x - uGrid.x) / uGrid.y, wc.y / uGrid.z);
  float h = texture2D(tA, tc).r;
  return h < 0.0 ? landEl(w, h, texture2D(tB, tc).a) * uVexLand : -h;
}
void main() {
  vW = position.xy;
  float y = hgt(vW), e = 5.0;
  vSmooth = normalize(vec3(-(hgt(vW + vec2(e, 0.0)) - hgt(vW - vec2(e, 0.0))) / (2.0 * e), 1.0, (hgt(vW + vec2(0.0, e)) - hgt(vW - vec2(0.0, e))) / (2.0 * e)));
  vPos = vec3(vW.x, y, -vW.y);
  gl_Position = projectionMatrix * viewMatrix * vec4(vPos, 1.0);
}`;

// The ink line along every crest. It is the land drawn a second time, in ink. Where a
// slope faces the camera the copy is tucked just under the real ground, out of sight.
// Where a slope faces away, over the back of a hill, the copy is puffed out, so a sliver
// of it shows above the crest. The puff grows with distance to keep the line a steady width.
const CREST_VERT = COMMON + /* glsl */ `
uniform float uVexLand;
varying vec3 vPos;
varying vec3 vBase;
float hgt(vec2 w) {
  vec2 wc = clamp(w, vec2(uGrid.x, 0.0), vec2(uGrid.x + uGrid.y, uGrid.z));
  vec2 tc = vec2((wc.x - uGrid.x) / uGrid.y, wc.y / uGrid.z);
  float h = texture2D(tA, tc).r;
  return h < 0.0 ? landEl(w, h, texture2D(tB, tc).a) * uVexLand : -h;
}
void main() {
  vec2 w = position.xy;
  float y = hgt(w), e = 4.0;
  vec3 N = normalize(vec3(-(hgt(w + vec2(e, 0.0)) - hgt(w - vec2(e, 0.0))) / (2.0 * e), 1.0, (hgt(w + vec2(0.0, e)) - hgt(w - vec2(0.0, e))) / (2.0 * e)));
  vec3 p = vec3(w.x, y, -w.y);
  vBase = p;
  vec3 V = cameraPosition - p;
  float dist = length(V);
  float d = clamp(dist * 0.0022, 0.04, 1.6);
  float away = smoothstep(0.0, 0.06, -dot(N, V / dist));
  p += y > 1.2 ? N * d * (away * 2.0 - 1.0) : vec3(0.0, -1.0, 0.0);
  vPos = p;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}`;
const CREST_FRAG = /* glsl */ `
uniform vec3 uSky; uniform vec2 uFog;
varying vec3 vPos;
varying vec3 vBase;
void main() {
  // only ground that truly faces away may show: the big far triangles are not to be trusted
  vec3 N = normalize(cross(dFdx(vBase), dFdy(vBase)));
  if (N.y < 0.0) N = -N;
  if (dot(N, cameraPosition - vBase) > 0.0) discard;
  float dist = length(cameraPosition - vPos);
  vec3 c = mix(vec3(0.27, 0.25, 0.15), vec3(0.93, 0.87, 0.72), 0.5 * smoothstep(50.0, 520.0, dist)); // dark olive, not black
  gl_FragColor = vec4(mix(c, uSky, smoothstep(uFog.x, uFog.y, dist) * 0.9), 1.0);
}`;

const GROUND_FRAG = COMMON + /* glsl */ `
uniform vec2 uFog;
uniform vec3 uSky, uSun;
varying vec2 vW;
varying vec3 vPos;
varying vec3 vSmooth;
float cut(float e, float v) { float a = fwidth(v) * 1.7 + 1e-5; return smoothstep(e - a, e + a, v); }
// 1 on a contour line of v at e, about px pixels wide
float inkLine(float e, float v, float px) { return 1.0 - smoothstep(0.0, 1.0, abs(v - e) / (fwidth(v) * px + 1e-5)); }
const vec3 INK = vec3(0.13, 0.10, 0.09);
void main() {
  vec2 w = vW;
  vec2 wc = clamp(w, vec2(uGrid.x, 0.0), vec2(uGrid.x + uGrid.y, uGrid.z));
  vec2 tc = vec2((wc.x - uGrid.x) / uGrid.y, wc.y / uGrid.z);
  float h = texture2D(tA, tc).r;
  vec4 B = texture2D(tB, tc);
  vec3 N = normalize(cross(dFdx(vPos), dFdy(vPos)));
  if (N.y < 0.0) N = -N;
  float el = landEl(w, h, B.a);
  float steep = 1.0 - N.y;

  // Noise is the dear part of this shader. Each kind of ground (sand, cliff, bluff top, sea
  // rock) only has its paint mixed where it shows. Where a block is skipped its weight is zero.
  float f02 = fbm(w * 0.2);
  float tall = 8.0 + 5.0 * fbm(w * 0.012 + 60.0);
  float up = (el - 1.6) / tall; // 0 at the foot of the cliff, 1 at the lip
  float face = cut(0.13, steep) * cut(1.3, el) * (1.0 - cut(1.04, up));
  float top = cut(0.97, up + (f02 - 0.5) * 0.04) * cut(1.3, el);
  float isRock = cut(0.35, B.a);
  float lit = cut(0.16, dot(N, uSun) + 0.3 * (fbm(w * 0.3 + 2.0) - 0.5));
  vec3 darkR = mix(vec3(0.17, 0.15, 0.16), vec3(0.34, 0.30, 0.28), lit);

  // sand: one warm colour, a darker wet band, a line of wrack
  vec3 col = mix(vec3(0.72, 0.62, 0.44), vec3(0.93, 0.82, 0.58), cut(0.32, el + 0.1 * (f02 - 0.5)));
  if (top < 1.0) col = mix(col, vec3(0.42, 0.33, 0.22), cut(0.6, fbm(w * vec2(0.45, 2.0))) * cut(0.45, el) * (1.0 - cut(0.7, el)) * step(0.0, w.y));
  // The cliff: dark wet rock at the bottom, weathered ochre above, in blocky patches.
  if (face > 0.0) {
    vec3 ochre = mix(vec3(0.52, 0.36, 0.17), vec3(0.80, 0.60, 0.26), lit);
    ochre = mix(ochre, vec3(0.90, 0.74, 0.40), lit * cut(0.6, fbm(w * 0.2 + up * 2.0 + 40.0))); // sunlit slabs
    float line = 0.42 + 0.5 * (fbm(w * 0.06 + 9.0) - 0.5) + 0.22 * (fbm(w * 0.5) - 0.5); // where dark gives way to ochre
    vec3 stone = mix(darkR, ochre, cut(line, up));
    stone = mix(stone, darkR, cut(0.66, fbm(w * 0.12 + up * 3.0 + 70.0))); // dark outcrops higher up
    // gullies and cracks running down the face
    stone = mix(stone, INK, cut(0.68, fbm(vec2(dot(w, vec2(0.7, 0.7)) * 0.8, up * 1.2))) * 0.5);
    // green spilling over the lip
    stone = mix(stone, vec3(0.46, 0.44, 0.22), cut(0.60, fbm(w * 0.07 + 2.0)) * cut(0.62 + 0.3 * (fbm(w * 0.4) - 0.5), up));
    col = mix(col, stone, face);
  }
  // rock lying at the foot of it
  float rub = smoothstep(0.55, 1.2, -h + max(0.0, -w.y) * 0.03);
  if (rub > 0.0 && top < 1.0) rub *= max(0.0, fbm(w * 0.22 + 17.0) - 0.47);
  col = mix(col, darkR, cut(0.012, rub) * (1.0 - face) * (1.0 - cut(0.5, up)));
  // the top: dry grass, gold, with tawny and yellow-brown patches. Green only in the shade of the stands.
  if (top > 0.0) {
    float stands = fbm(w * 0.02 + 30.0);
    vec3 veg = mix(vec3(0.88, 0.72, 0.34), vec3(0.74, 0.57, 0.27), cut(0.5, fbm(w * 0.035 + 1.7)));
    veg = mix(veg, vec3(0.60, 0.45, 0.22), cut(0.56, stands));
    veg = mix(veg, vec3(0.93, 0.80, 0.45), cut(0.62, fbm(w * 0.06 + 50.0))); // bleached patches
    veg = mix(veg, vec3(0.33, 0.36, 0.19), cut(0.63, stands));
    veg *= mix(0.86, 1.0, smoothstep(0.30, 0.50, dot(normalize(vSmooth), uSun))); // hills get a soft shadow side
    // Hollows are darker and crowns lighter, in steps, so the top of one hill
    // stands out against the flank of the hill behind it.
    float hillH = el - (-h + max(0.0, -w.y) * 0.03) - tall;
    veg *= 0.80 + 0.13 * cut(2.5, hillH) + 0.12 * cut(6.5, hillH) + 0.10 * cut(11.0, hillH);
    col = mix(col, veg, top);
  }
  // sea rocks and stacks: two dark tones, lit and shadowed
  if (isRock > 0.0) {
    vec3 rockC = mix(vec3(0.24, 0.20, 0.21), vec3(0.47, 0.40, 0.36), cut(0.30, dot(N, uSun) + 0.25 * (fbm(w * 0.35) - 0.5)));
    col = mix(col, rockC, isRock);
    col = mix(col, vec3(0.86, 0.84, 0.76), isRock * cut(0.93, N.y) * cut(1.6, -h)); // where the birds sit
  }

  // ink: around every rock at the waterline, along the foot and the lip of the cliff
  float ink = inkLine(-0.12, h, 2.2) * isRock + (inkLine(1.62, el, 1.6) + inkLine(0.985, up, 1.8)) * (1.0 - isRock);
  col = mix(col, INK, clamp(ink, 0.0, 1.0) * 0.6);

  float dist = length(cameraPosition - vPos);
  // sea haze: far land pales, which is the other way the eye tells hills apart
  col = mix(col, vec3(0.93, 0.87, 0.72), step(h, 0.0) * 0.42 * smoothstep(50.0, 520.0, dist));
  col = mix(col, uSky, smoothstep(uFog.x, uFog.y, dist) * 0.9);
  gl_FragColor = vec4(col, 1.0);
}`;

// Grid lines: fine inside the simulated area, stretching out fast beyond it.
// capLo / capHi hold the step down for the first 500 m on that side: hills need a fine
// mesh or they come out as shards. The open sea does not.
function axis(lo, hi, step, extLo, extHi, capLo = Infinity, capHi = Infinity) {
  const a = [];
  for (let v = lo; v <= hi + 1e-6; v += step) a.push(v);
  let s = step * 2, v = lo;
  while (v > extLo) {
    v = Math.max(extLo, v - s);
    s = Math.min(s * 1.22, lo - v < 500 ? capLo : Infinity);
    a.unshift(v);
  }
  s = step * 2;
  v = hi;
  while (v < extHi) {
    v = Math.min(extHi, v + s);
    s = Math.min(s * 1.22, v - hi < 500 ? capHi : Infinity);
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
  const dataC = new Float32Array(NX * NY * 4);
  const tA = mk(dataA), tB = mk(dataB), tC = mk(dataC);
  const U = {
    tA: { value: tA }, tB: { value: tB }, tC: { value: tC }, uFlow: { value: 0 }, uGrid: { value: new THREE.Vector3(X0, LX, LY) },
    uOut1: { value: new THREE.Vector2() }, uOut2: { value: new THREE.Vector2() }, uCell: { value: new THREE.Vector3(1 / NX, 1 / NY, S.GRID.DX) },
    uTime: { value: 0 }, uW1: { value: 1 }, uW2: { value: 1 }, uHas2: { value: 0 }, uGrp: { value: 0 }, uN1: { value: 8 },
    uWind: { value: 0 }, uChop: { value: 0 }, uLine: { value: 1 }, uCutaway: { value: new THREE.Vector4(0, 0, 0, 0) }, uRide: { value: 0 }, uTube: { value: 0 }, uRideE: { value: new THREE.Vector2(1, 0) }, uWindDir: { value: new THREE.Vector2(0, 1) },
    uVex: { value: BIG }, uVexLand: { value: 1 }, uClear: { value: 1 }, uFogK: { value: 0 }, uFog: { value: new THREE.Vector2(700, 3200) },
    uSky: { value: new THREE.Color() }, uSun: { value: new THREE.Vector3(-0.5, 0.78, 0.38).normalize() },
  };

  const xs = axis(X0, X0 + LX, 1.25, -2600, 2600, 6, 6), ys = axis(0, LY, 1.25, -420, 5200, 4);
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
  const water = new THREE.Mesh(geo, new THREE.ShaderMaterial({ uniforms: U, vertexShader: WATER_VERT, fragmentShader: WATER_FRAG, side: THREE.DoubleSide }));
  ground.frustumCulled = water.frustumCulled = false;
  // The sea goes down first. The ground shader is the dearest thing here, and this way the
  // graphics chip never runs it for seabed that is hidden under opaque water.
  water.renderOrder = -0.5;
  const crest = new THREE.Mesh(geo, new THREE.ShaderMaterial({ uniforms: U, vertexShader: CREST_VERT, fragmentShader: CREST_FRAG, side: THREE.DoubleSide }));
  crest.frustumCulled = false;
  scene.add(ground, crest, water);

  // the lip ribbon: room for LIP_MAX stretches of crest, LIP_J steps round the curl each
  const LIP_MAX = 2400, LIP_J = 14, LIP_V = 2 * (LIP_J + 1);
  const lipPos = new Float32Array(LIP_MAX * LIP_V * 3), lipRad = new Float32Array(LIP_MAX * LIP_V * 3), lipInfo = new Float32Array(LIP_MAX * LIP_V * 4);
  const lipIdx = new Uint32Array(LIP_MAX * LIP_J * 6);
  for (let s = 0, o = 0; s < LIP_MAX; s++) {
    for (let j = 0; j < LIP_J; j++) {
      const a = s * LIP_V + j * 2;
      lipIdx[o++] = a; lipIdx[o++] = a + 1; lipIdx[o++] = a + 2;
      lipIdx[o++] = a + 1; lipIdx[o++] = a + 3; lipIdx[o++] = a + 2;
    }
  }
  const lipGeo = new THREE.BufferGeometry();
  lipGeo.setAttribute('position', new THREE.BufferAttribute(lipPos, 3).setUsage(THREE.DynamicDrawUsage));
  lipGeo.setAttribute('aRad', new THREE.BufferAttribute(lipRad, 3).setUsage(THREE.DynamicDrawUsage));
  lipGeo.setAttribute('aInfo', new THREE.BufferAttribute(lipInfo, 4).setUsage(THREE.DynamicDrawUsage));
  lipGeo.setIndex(new THREE.BufferAttribute(lipIdx, 1));
  lipGeo.setDrawRange(0, 0);
  const lips = new THREE.Mesh(lipGeo, new THREE.ShaderMaterial({ uniforms: U, vertexShader: LIP_VERT, fragmentShader: LIP_FRAG, side: THREE.DoubleSide }));
  lips.frustumCulled = false;
  scene.add(lips);
  const sstep = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  // One end of one stretch of crest: where is it, how tall, how close to breaking, how hollow?
  const lipEnd = { x: 0, y: 0, dx: 0, dy: 1, top: 0, R: 0, end: 0, foam: 0, hol: 0 };
  function lipAt(sim, x, y, n, out) {
    const sw = sim.sw1, h = S.sample(sim.h, x, y);
    const m = S.waveAt(sim, x, y, n);
    let dx = S.sample(sw.dx, x, y), dy = S.sample(sw.dy, x, y);
    const dn = Math.hypot(dx, dy) || 1;
    dx /= dn; dy /= dn;
    const brk = S.crestBrk(sim, n, x, y, dx, dy); // smoothed along the crest: see model.js
    // the same height the water shader gives the crest here
    const nv = 0.05 * U.uRide.value; // as q.broken in the water shader
    const broken = sstep(0.96 + nv, 1.04 + nv, brk);
    const pitch = sstep(0.3, 0.98, brk) * (1 - sstep(1.02, 1.3, brk)) * sstep(0.4, 1.0, h);
    const top = m * S.sample(sw.HsShow, x, y) * (1 - 0.45 * broken) * sstep(0, 0.35, h) * (1 + 0.3 * pitch) * U.uVex.value;
    // Hollow or crumbly? The Iribarren number: bed slope against wave steepness. Steep bed and
    // long swell throw a lip. A gentle bed lets the top dribble down the face.
    const per = 6.2832 / sw.w, L0 = (S.G * per * per) / 6.2832;
    const bed = Math.max(0.005, (S.sample(sim.h, x - 6 * dx, y - 6 * dy) - S.sample(sim.h, x + 6 * dx, y + 6 * dy)) / 12);
    const Hb = Math.min(m * S.sample(sw.Hs, x, y), S.GAM * Math.max(h, 0.1) * 1.15);
    const xi = bed / Math.sqrt(Math.max(Hb, 0.05) / L0);
    const hol = S.hollowOf(sim, xi);
    const life = (1 - sstep(1.1, 1.35, brk)) * sstep(0.5, 1.2, h);
    out.x = x; out.y = y; out.dx = dx; out.dy = dy; out.top = top; out.hol = hol;
    out.R = top * (0.2 + 0.42 * hol) * life * (1 + 0.35 * U.uRide.value); // from the water it is drawn a size up, so a person fits
    //        // a crumbler gets a small curl, a hollow wave one big enough to stand in
    out.end = S.lipTurn(brk, hol); // how far round, in radians. The rules read the same number: past 1.9 it is a roof.
    out.foam = sstep(1.0, 1.18, brk);
    return out;
  }
  const lipA = Object.assign({}, lipEnd), lipB = Object.assign({}, lipEnd);
  function lipRing(e, s, side) {
    for (let j = 0; j <= LIP_J; j++) {
      const th = -0.4 + ((e.end + 0.4) * j) / LIP_J;
      const r = e.R * (1 - 0.1 * Math.max(0, th)); // tightening as it goes round
      const sn = Math.sin(th), cs = Math.cos(th), fwd = e.R * (0.45 + 0.6 * e.hol) * (1 - U.uRide.value) + e.R * 0.39 * U.uRide.value + r * sn; // a hollow lip is thrown well out over the face. From the water it is rooted on the crest itself, so it comes over whoever stands in the hollow under it
      const v = s * LIP_V + j * 2 + side;
      lipPos[v * 3] = e.x + e.dx * fwd; lipPos[v * 3 + 1] = e.top - e.R + r * cs; lipPos[v * 3 + 2] = -(e.y + e.dy * fwd);
      lipRad[v * 3] = e.dx * sn; lipRad[v * 3 + 1] = cs; lipRad[v * 3 + 2] = -e.dy * sn;
      lipInfo[v * 4] = th; lipInfo[v * 4 + 1] = e.end; lipInfo[v * 4 + 2] = e.foam; lipInfo[v * 4 + 3] = e.hol;
    }
  }
  const lipPt = [0, 0, 0, 0, 0, 0, 0, 0];
  let lipWas = 1e9; // rings sent last frame; the first upload sends everything
  function updateLips(time) {
    const sim = lastSim;
    let ns = 0;
    if (sim) {
      const { NX, NY, DX, X0 } = S.GRID, T = sim.sw1.T, per = 6.2832 / sim.sw1.w, H = sim.h, M = sim.M;
      for (let j = 0; j < NY - 1 && ns < LIP_MAX; j++) {
        for (let i = 0; i < NX - 1 && ns < LIP_MAX; i++) {
          const k = j * NX + i;
          if (Math.min(M[k], M[k + 1], M[k + NX], M[k + NX + 1]) > 2.3) continue; // nothing breaks here
          if (Math.min(H[k], H[k + 1], H[k + NX], H[k + NX + 1]) < 0.4) continue;
          // crests are where (time - T) / period is a whole number
          const v0 = (time - T[k]) / per, v1 = (time - T[k + 1]) / per, v2 = (time - T[k + NX + 1]) / per, v3 = (time - T[k + NX]) / per;
          const lo = Math.min(v0, v1, v2, v3), hi = Math.max(v0, v1, v2, v3), n = Math.ceil(lo);
          if (n > hi || hi - lo > 0.6) continue;
          const x0 = X0 + (i + 0.5) * DX, y0 = (j + 0.5) * DX;
          let c = 0;
          const edge = (va, vb, ax, ay, bx, by) => {
            if (c < 4 && (va - n) * (vb - n) < 0) {
              const t = (n - va) / (vb - va);
              lipPt[c * 2] = ax + (bx - ax) * t; lipPt[c * 2 + 1] = ay + (by - ay) * t;
              c++;
            }
          };
          edge(v0, v1, x0, y0, x0 + DX, y0);
          edge(v1, v2, x0 + DX, y0, x0 + DX, y0 + DX);
          edge(v2, v3, x0 + DX, y0 + DX, x0, y0 + DX);
          edge(v3, v0, x0, y0 + DX, x0, y0);
          if (c < 2) continue;
          lipAt(sim, lipPt[0], lipPt[1], n, lipA);
          lipAt(sim, lipPt[2], lipPt[3], n, lipB);
          if (lipA.R * lipA.end < 0.02 && lipB.R * lipB.end < 0.02) continue;
          lipRing(lipA, ns, 0);
          lipRing(lipB, ns, 1);
          ns++;
        }
      }
      // send the chip only the rings in use (or that were in use last time), not the whole 3 MB
      const nv = Math.max(ns, lipWas) * LIP_V;
      lipWas = ns;
      for (const [name, size] of [['position', 3], ['aRad', 3], ['aInfo', 4]]) {
        const at = lipGeo.attributes[name];
        at.clearUpdateRanges();
        at.addUpdateRange(0, nv * size);
        at.needsUpdate = true;
      }
    }
    lipGeo.setDrawRange(0, ns * LIP_J * 6);
  }

  // Sky: fog at the horizon, pale blue overhead, a warm glow where the sun is.
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(7000, 24, 12),
    new THREE.ShaderMaterial({
      uniforms: U, side: THREE.BackSide, depthWrite: false,
      vertexShader: 'varying vec3 vD; void main() { vD = position; gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0); }',
      fragmentShader: `uniform vec3 uSky; uniform float uFogK; varying vec3 vD;
        void main() {
          vec3 d = normalize(vD);
          // the sun sits on the horizon straight out to sea, and throws rays
          vec2 p = vec2(atan(d.x, -d.z), d.y - 0.02);
          float r = length(p), a = atan(p.y, p.x);
          float ray = smoothstep(-0.04, 0.04, sin(a * 15.0));
          vec3 c = mix(vec3(0.97, 0.62, 0.24), vec3(1.0, 0.82, 0.42), ray);
          c = mix(c, vec3(0.99, 0.88, 0.62), smoothstep(0.5, 1.5, r)); // rays fade into evening sky
          c = mix(c, vec3(0.72, 0.86, 0.88), smoothstep(1.2, 2.4, r));
          // low down, everything melts into the same haze the sea fades to
          c = mix(uSky, c, smoothstep(0.0, 0.07, d.y) * 0.85 + 0.15 * (1.0 - smoothstep(0.2, 0.6, r)));
          c = mix(c, vec3(0.13, 0.10, 0.09), (1.0 - smoothstep(0.002, 0.005, abs(r - 0.052))) * 0.8);
          c = mix(c, vec3(1.0, 0.93, 0.62), 1.0 - smoothstep(0.047, 0.051, r));
          // fog: the sunburst goes, and what is left is a pale disc in a bright grey sky
          vec3 f = mix(uSky, vec3(0.90, 0.92, 0.91), smoothstep(0.0, 0.6, d.y));
          f = mix(f, vec3(0.98, 0.97, 0.90), (1.0 - smoothstep(0.03, 0.16, r)) * 0.8);
          c = mix(c, f, smoothstep(0.0, 0.6, uFogK));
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
  // Monterey cypress, as the wind leaves them. A thick trunk that bends inland (+z here)
  // as it climbs, bare limbs, and one dense wedge of foliage swept out behind: flat
  // underneath, lumpy on top, thick at the trunk and thinning to a ragged tip.
  const lump = (x, y, z, sx, sy, sz, k) => {
    const g = new THREE.IcosahedronGeometry(1, 2), p = g.attributes.position, nrm = g.attributes.normal;
    for (let i = 0; i < p.count; i++) {
      const a = p.getX(i), b = p.getY(i), c = p.getZ(i);
      const r = 1 + 0.11 * Math.sin(a * 3.1 + k) * Math.sin(c * 2.7 + k * 2) + 0.07 * Math.sin(b * 4 + a * 2 + k * 3);
      const fb = b < 0 ? b * 0.45 : b * r; // flatter underneath, but still a curve
      p.setXYZ(i, a * r * sx + x, fb * sy + y + c * sz * 0.16, c * r * sz + z); // rises a little downwind
      // the normal of the squashed ball it started as: every corner shares it, so it shades round
      const n = new THREE.Vector3(a / sx, (b < 0 ? b / 0.45 : b) / sy, c / sz).normalize();
      nrm.setXYZ(i, n.x, n.y, n.z);
    }
    return tint(g, 0.10, 0.21, 0.13);
  };
  const UP = new THREE.Vector3(0, 1, 0);
  const limb = (a, b, r0, r1) => {
    const d = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]), len = d.length();
    const g = new THREE.CylinderGeometry(r1, r0, len, 10).translate(0, len / 2, 0);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(UP, d.normalize()));
    return tint(g.translate(a[0], a[1], a[2]), 0.30, 0.25, 0.22);
  };
  // Corners that sit in the same place with the same normal are shared (mergeVertices). Every
  // vertex of every tree runs the land-height maths, so the count matters a great deal.
  const treeGeo = new THREE.InstancedBufferGeometry().copy(
    mergeVertices(mergeGeometries([
      limb([0, 0, 0], [0.05, 1.1, 0.35], 0.5, 0.36), limb([0.05, 1.0, 0.3], [0, 2.1, 1.2], 0.37, 0.27), limb([0, 2.0, 1.15], [0.1, 2.9, 2.5], 0.28, 0.17),
      limb([0.05, 1.3, 0.5], [0.7, 2.4, 2.4], 0.17, 0.08), limb([0, 2.0, 1.2], [-0.8, 2.9, 3.4], 0.15, 0.07), limb([0.1, 2.6, 2.1], [0.2, 3.3, 4.6], 0.13, 0.05),
      lump(0, 3.0, 2.3, 2.0, 0.95, 2.5, 1), lump(0.3, 3.65, 3.5, 1.5, 0.7, 2.3, 2), lump(-0.5, 3.1, 4.6, 1.3, 0.55, 2.0, 3),
      lump(0.1, 4.0, 5.6, 0.9, 0.45, 1.6, 4), lump(0.4, 3.0, 0.5, 1.1, 0.65, 1.1, 5), lump(1.0, 2.45, 2.7, 0.8, 0.4, 1.2, 6), lump(-1.0, 2.6, 2.4, 0.7, 0.35, 1.0, 7),
    ].map((g) => (g.index ? g.toNonIndexed() : g))))
  );
  const NT = 3200, inst = new Float32Array(NT * 3);
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < NT; i++) inst.set([-1000 + rnd() * 2000, -400 + rnd() * 700, 1.9 + rnd() * 1.3], i * 3);
  // 3200 places a tree might stand. Nearly all of them fail the test (not on the bluff top, not
  // in a stand), and running every vertex of every failed tree through the land-height maths
  // each frame was most of the frame. So the graphics chip is asked once per coast, one pixel
  // per candidate: does a tree stand here, and how high is the ground? Only the trees that
  // pass are drawn, and they are told their ground height instead of working it out.
  const liveInst = new Float32Array(NT * 4);
  const liveAttr = new THREE.InstancedBufferAttribute(liveInst, 4).setUsage(THREE.DynamicDrawUsage);
  treeGeo.setAttribute('aInst', liveAttr);
  treeGeo.instanceCount = 0;
  const askGeo = new THREE.BufferGeometry();
  askGeo.setAttribute('position', new THREE.BufferAttribute(Float32Array.from({ length: NT * 3 }, (_, k) => (k % 3 === 2 ? (k - 2) / 3 : inst[k])), 3));
  const ask = new THREE.Points(askGeo, new THREE.ShaderMaterial({
    uniforms: U, depthTest: false,
    vertexShader: COMMON + `varying vec2 vAns;
      void main() {
        vec2 w = position.xy;
        vec2 wc = clamp(w, vec2(uGrid.x, 0.0), vec2(uGrid.x + uGrid.y, uGrid.z));
        vec2 tc = vec2((wc.x - uGrid.x) / uGrid.y, wc.y / uGrid.z);
        float h = texture2D(tA, tc).r;
        float el = landEl(w, h, texture2D(tB, tc).a);
        // only up on top, and only in a few small stands, with the odd loner out in the grass
        float stand = step(0.6, fbm(w * 0.02 + 30.0)) * step(0.45, hash(w + 11.0));
        float ok = step(h, 0.0) * step(8.0 + 5.0 * fbm(w * 0.012 + 60.0) + 1.9, el) * max(stand, step(0.975, hash(w + 23.0)));
        vAns = vec2(ok, el);
        gl_Position = vec4((position.z + 0.5) / ${NT}.0 * 2.0 - 1.0, 0.0, 0.0, 1.0);
        gl_PointSize = 1.0;
      }`,
    fragmentShader: 'varying vec2 vAns; void main() { gl_FragColor = vec4(vAns, 0.0, 1.0); }',
  }));
  ask.frustumCulled = false;
  const askScene = new THREE.Scene().add(ask), askCam = new THREE.Camera();
  renderer.extensions.get('EXT_color_buffer_float');
  const askRT = new THREE.WebGLRenderTarget(NT, 1, { type: THREE.FloatType, format: THREE.RGBAFormat, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
  const askOut = new Float32Array(NT * 4);
  function plantTrees() {
    renderer.setRenderTarget(askRT);
    renderer.render(askScene, askCam);
    renderer.readRenderTargetPixels(askRT, 0, 0, NT, 1, askOut);
    renderer.setRenderTarget(null);
    let n = 0;
    for (let i = 0; i < NT; i++) {
      if (askOut[i * 4] < 0.5) continue;
      liveInst.set([inst[i * 3], inst[i * 3 + 1], inst[i * 3 + 2], askOut[i * 4 + 1]], n * 4);
      n++;
    }
    liveAttr.needsUpdate = true;
    treeGeo.instanceCount = n;
  }
  const treeMat = (hull) =>
    new THREE.ShaderMaterial({
      uniforms: U, side: hull ? THREE.BackSide : THREE.FrontSide,
      vertexShader: COMMON + `uniform float uVexLand, uClear; attribute vec4 aInst; attribute vec3 color; varying vec3 vC; varying vec3 vP; varying vec3 vN;
        void main() {
          vec2 w = aInst.xy;
          float el = aInst.w, ok = 1.0; // where to stand was settled in plantTrees
          // Following the surfer, trees right in front of the lens step aside so a low camera can
          // still see the surf. The fly camera leaves them alone: you may walk up to a tree.
          ok *= mix(1.0, smoothstep(70.0, 110.0, distance(cameraPosition.xz, vec2(w.x, -w.y))), uClear);
          // they all lean the same way, give or take, and no two are the same height
          float a = 0.2 + hash(w) * 1.4 - 0.7, ca = cos(a), sa = sin(a);
          vec3 q = position + normal * ${hull ? '0.085' : '0.0'}; // the hull is the tree, a little fatter, inside out
          // No two alike: some barely lean and stand tall, some are combed right over,
          // some are fat, some thin, and each is turned its own way.
          float sw = hash(w + 7.0);
          q.z *= mix(0.3, 0.72, sw);
          q.y *= mix(1.35, 0.85, sw) * (0.8 + 0.4 * hash(w + 13.0));
          q.x *= 0.85 + 0.5 * hash(w + 19.0);
          q.xz += q.y * q.y * 0.03 * (vec2(hash(w + 29.0), hash(w + 31.0)) - 0.5); // each trunk bends its own way
          vec3 p = vec3(q.x * ca - q.z * sa, q.y, q.x * sa + q.z * ca) * aInst.z * ok;
          vP = vec3(w.x, el * uVexLand, -w.y) + p;
          vN = vec3(normal.x * ca - normal.z * sa, normal.y, normal.x * sa + normal.z * ca);
          vC = color * (0.85 + 0.4 * hash(w + 3.0));
          gl_Position = projectionMatrix * viewMatrix * vec4(vP, 1.0);
        }`,
      fragmentShader: `uniform vec3 uSky, uSun; uniform vec2 uFog; varying vec3 vC; varying vec3 vP; varying vec3 vN;
        void main() {
          vec3 c = ${hull ? 'vec3(0.10, 0.08, 0.07)' : 'vC * mix(0.95, 1.8, smoothstep(0.24, 0.42, dot(normalize(vN), uSun) * 0.45 + normalize(vN).y * 0.55))'};
          float d = length(cameraPosition - vP);
          c = mix(c, vec3(0.93, 0.87, 0.72), 0.42 * smoothstep(50.0, 520.0, d));
          gl_FragColor = vec4(mix(c, uSky, smoothstep(uFog.x, uFog.y, d) * 0.9), 1.0);
        }`,
    });
  const trees = [];
  for (const hull of [false, true]) {
    const t = new THREE.Mesh(treeGeo, treeMat(hull));
    t.frustumCulled = false;
    scene.add(t);
    trees.push(t);
  }

  // The surfer. Built about three times life size, or they would be four pixels of nothing.
  const sun = new THREE.DirectionalLight(0xffffff, 2.2);
  sun.position.copy(U.uSun.value);
  scene.add(sun, new THREE.HemisphereLight(0xdff3ff, 0x2a6f80, 1.6));
  const mat = (c) => new THREE.MeshToonMaterial({ color: c });
  const inkMat = new THREE.MeshBasicMaterial({ color: 0x1a1512, side: THREE.BackSide });
  // Outline a model the cheap old way: every part gets a slightly bigger, inside-out, black twin.
  const inked = (root, grow) => {
    const parts = [];
    root.traverse((o) => o.isMesh && parts.push(o));
    for (const o of parts) {
      const g = o.geometry.clone(), p = g.attributes.position, n = g.attributes.normal;
      for (let i = 0; i < p.count; i++) p.setXYZ(i, p.getX(i) + n.getX(i) * grow / o.scale.x, p.getY(i) + n.getY(i) * grow / o.scale.y, p.getZ(i) + n.getZ(i) * grow / o.scale.z);
      o.add(new THREE.Mesh(g, inkMat));
    }
  };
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
  inked(shack, 0.05);
  inked(dog, 0.025);
  scene.add(shack, dog);

  // A pier, for coasts that have one (inputs.pier = { x, y0, y1 }: it runs straight out to sea
  // at x, from y0 on the land to y1 over the water). Timber deck on pairs of piles, a rail, and
  // a boat hoist with a hut at the sea end. Scenery to look at, and a thing to hit: see
  // stepRideWorld in model.js.
  const pier = new THREE.Group();
  let pierKey = '';
  scene.add(pier);
  function buildPier(sim) {
    // (the seabed under it is part of the key: reshape the coast and the piles are cut to fit again)
    const p = sim.inp.pier, key = p ? [p.x, p.y0, p.y1, S.sample(sim.h, p.x, p.y0 + 20).toFixed(1), S.sample(sim.h, p.x, (p.y0 + p.y1) / 2).toFixed(1), S.sample(sim.h, p.x, p.y1).toFixed(1)].join() : '';
    pier.visible = !!p;
    if (key === pierKey) return;
    pierKey = key;
    pier.traverse((o) => o.isMesh && o.geometry.dispose());
    pier.clear();
    if (!p) return;
    const len = p.y1 - p.y0, deckH = 5.2, wide = 5, pile = mat(0x4a3a2c), plank = mat(0xa58a66), rail = mat(0xd9d2c0);
    part(new THREE.BoxGeometry(wide, 0.35, len), plank, pier, 0, deckH, -len / 2);
    for (let k = 1; k < len / 2.2; k++) part(new THREE.BoxGeometry(wide, 0.02, 0.06), dark, pier, 0, deckH + 0.18, -k * 2.2); // gaps between planks
    for (let d = 3; d <= len - 1; d += 8) {
      const y = p.y0 + d, bed = Math.max(0.5, S.sample(sim.h, p.x, y)) + 1.5, top = deckH;
      for (const sd of [-1, 1]) part(new THREE.CylinderGeometry(0.28, 0.32, top + bed, 8), pile, pier, sd * (wide / 2 - 0.5), (top - bed) / 2, -d);
      part(new THREE.BoxGeometry(wide - 0.6, 0.3, 0.3), pile, pier, 0, deckH - 0.4, -d); // the cap beam
      const brace = part(new THREE.BoxGeometry(wide + 0.6, 0.16, 0.16), pile, pier, 0, deckH - 2.2, -d);
      brace.rotation.z = (d / 8) % 2 ? 0.62 : -0.62;
    }
    for (const sd of [-1, 1]) {
      part(new THREE.BoxGeometry(0.1, 0.1, len), rail, pier, sd * (wide / 2 - 0.1), deckH + 1.15, -len / 2);
      for (let d = 0; d <= len; d += 4) part(new THREE.BoxGeometry(0.12, 1.1, 0.12), rail, pier, sd * (wide / 2 - 0.1), deckH + 0.7, -d);
    }
    // the hut and the boat hoist at the end
    part(new THREE.BoxGeometry(3.4, 2.6, 4.2), wood, pier, -0.5, deckH + 1.45, -(len - 14));
    part(new THREE.BoxGeometry(4.0, 0.18, 4.9), mat(0x9a9c98), pier, -0.5, deckH + 2.85, -(len - 14)).rotation.z = 0.12;
    part(new THREE.CylinderGeometry(0.22, 0.26, 5.5, 8), mat(0xd8523c), pier, 1.4, deckH + 2.9, -(len - 3));
    const jib = part(new THREE.BoxGeometry(5.5, 0.28, 0.28), mat(0xd8523c), pier, 3.4, deckH + 5.3, -(len - 3));
    jib.rotation.z = 0.12;
    part(new THREE.BoxGeometry(0.05, 3.2, 0.05), dark, pier, 5.6, deckH + 3.9, -(len - 3)); // the cable
    // about 160 parts, drawn as one mesh per colour
    const byMat = new Map();
    for (const o of pier.children.slice()) {
      o.updateMatrix();
      const g = o.geometry.clone().applyMatrix4(o.matrix);
      if (!byMat.has(o.material)) byMat.set(o.material, []);
      byMat.get(o.material).push(g);
      o.geometry.dispose();
    }
    pier.clear();
    for (const [material, list] of byMat) {
      pier.add(new THREE.Mesh(mergeGeometries(list), material));
      for (const g of list) g.dispose();
    }
    inked(pier, 0.07);
    pier.position.set(p.x, 0, -p.y0);
  }

  // A highway bridge over a river: `inputs.bridge = { x0, y0, x1, y1, h }`, a deck from one
  // point to the other at height h on tall concrete piers. Scenery only.
  const bridge = new THREE.Group();
  let bridgeKey = '';
  scene.add(bridge);
  function buildBridge(sim) {
    const b = sim.inp.bridge, key = b ? [b.x0, b.y0, b.x1, b.y1, b.h].join() : '';
    bridge.visible = !!b;
    if (key === bridgeKey) return;
    bridgeKey = key;
    bridge.traverse((o) => o.isMesh && o.geometry.dispose());
    bridge.clear();
    if (!b) return;
    const len = Math.hypot(b.x1 - b.x0, b.y1 - b.y0), wide = 8, run = 14; // run: how far the road carries on past each end, onto the bluff
    const conc = mat(0xcfc8b6), shade = mat(0x9c988c), rail = mat(0xe6e0d0), road = mat(0x4b4f55), paint = mat(0xe9c85a);
    part(new THREE.BoxGeometry(len + 2 * run, 0.7, wide), conc, bridge, len / 2, b.h, 0); // the deck
    part(new THREE.BoxGeometry(len + 2 * run, 0.1, wide - 2.2), road, bridge, len / 2, b.h + 0.4, 0); // the road on it
    for (let d = -run + 2; d < len + run - 4; d += 7) part(new THREE.BoxGeometry(3.2, 0.04, 0.22), paint, bridge, d, b.h + 0.47, 0); // and its centre line
    part(new THREE.BoxGeometry(len + 2 * run, 1.6, wide * 0.5), shade, bridge, len / 2, b.h - 1.1, 0); // the girder under it
    for (const sd of [-1, 1]) {
      part(new THREE.BoxGeometry(len + 2 * run, 0.16, 0.16), rail, bridge, len / 2, b.h + 1.35, sd * (wide / 2 - 0.2));
      part(new THREE.BoxGeometry(len + 2 * run, 0.5, 0.3), conc, bridge, len / 2, b.h + 0.55, sd * (wide / 2 - 0.2)); // the kerb
      for (let d = -run; d <= len + run; d += 3) part(new THREE.BoxGeometry(0.14, 0.8, 0.14), rail, bridge, d, b.h + 1.0, sd * (wide / 2 - 0.2));
    }
    const n = Math.max(2, Math.round(len / 30));
    for (let k = 0; k <= n; k++) {
      const d = (len * (k + 0.5)) / (n + 1), tall = b.h + 5;
      for (const sd of [-1, 1]) part(new THREE.CylinderGeometry(0.75, 0.95, tall, 10), conc, bridge, d, b.h - 1.9 - tall / 2, sd * 2.2); // a pair of columns, footed well below the sand
      part(new THREE.BoxGeometry(1.8, 1.0, wide * 0.86), shade, bridge, d, b.h - 2.2, 0); // and the cap across them
    }
    const byMat = new Map();
    for (const o of bridge.children.slice()) {
      o.updateMatrix();
      const g = o.geometry.clone().applyMatrix4(o.matrix);
      if (!byMat.has(o.material)) byMat.set(o.material, []);
      byMat.get(o.material).push(g);
      o.geometry.dispose();
    }
    bridge.clear();
    for (const [material, list] of byMat) {
      bridge.add(new THREE.Mesh(mergeGeometries(list), material));
      for (const g of list) g.dispose();
    }
    inked(bridge, 0.09);
    bridge.position.set(b.x0, 0, -b.y0);
    bridge.rotation.y = Math.atan2(b.y1 - b.y0, b.x1 - b.x0); // local +x runs along the deck
  }

  // Find a stretch of dry sand for them. Runs each time the coast changes.
  function placeProps(sim) {
    lastSim = sim;
    buildPier(sim);
    buildBridge(sim);
    let best = null;
    // the middle of the beach if there is one there, working outward if not
    for (const x of [-18, 18, -45, 45, -75, 75, -110, 110, -150, 150, -180, 180]) {
      if (sim.inp.pier && Math.abs(x - sim.inp.pier.x) < 14) continue; // not under the pier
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
      if (best && best.yw - best.ys >= 10) break; // enough sand to stand a shack on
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
  // The board, with fins, and the rider, as two groups: in a wipeout they part company.
  const boardG = new THREE.Group(), body = new THREE.Group();
  rig.add(boardG, body);
  const board = part(new THREE.SphereGeometry(1, 20, 10), mat(0xf6efdc), boardG, 0, 0.05, 0);
  board.scale.set(1.4, 0.05, 0.36);
  part(new THREE.BoxGeometry(2.2, 0.012, 0.035), mat(0xd8523c), boardG, 0, 0.1, 0);
  for (const [fx, fz, fs] of [[-1.12, 0, 1], [-0.95, 0.16, 0.8], [-0.95, -0.16, 0.8]]) {
    const fin = part(new THREE.ConeGeometry(0.09 * fs, 0.2 * fs, 4), suit, boardG, fx, -0.06, fz);
    fin.rotation.z = Math.PI - 0.45; // raked back
    fin.scale.z = 0.25;
  }
  // The rider is a stick figure with joints, drawn fat: every limb is two capsules stretched
  // between points worked out each frame (hip, knee, foot; shoulder, elbow, hand). A pose is
  // just where the pelvis, feet and hands should be. The knees and elbows find themselves.
  const panel = mat(0xd8523c), hairM = mat(0x5b3a24); // brunette
  const bone = (r, m2) => part(new THREE.CapsuleGeometry(r, 1, 3, 8), m2, body);
  const torso = bone(0.165, suit), chest = bone(0.18, panel);
  const pelvis = part(new THREE.SphereGeometry(0.165, 10, 8), suit, body);
  const head = new THREE.Group();
  body.add(head);
  part(new THREE.SphereGeometry(0.15, 12, 10), skin, head);
  const nose = part(new THREE.SphereGeometry(0.042, 10, 8), skin, head, 0.155, -0.02, 0); // a nose, so the head has a front
  nose.scale.set(1.35, 1, 1);
  part(new THREE.SphereGeometry(0.163, 12, 10, 0, 6.3, 0, 1.85), hairM, head, -0.012, 0.012, 0).rotation.z = 0.55; // a mop of hair
  part(new THREE.SphereGeometry(0.1, 8, 6), suit, head, -0.1, -0.15, 0).scale.set(1, 0.7, 1.4); // the hood, pushed back
  const mkLimbs = (r1, r2, endGeo, endMat) => [0, 1].map(() => ({
    a: bone(r1, suit), b: bone(r2, suit), j: part(new THREE.SphereGeometry(r1 * 1.05, 8, 6), suit, body), e: part(endGeo, endMat, body),
  }));
  const legsL = mkLimbs(0.082, 0.066, new THREE.SphereGeometry(0.075, 8, 6), skin);
  const armsL = mkLimbs(0.06, 0.05, new THREE.SphereGeometry(0.06, 8, 6), skin);
  legsL.forEach((l) => l.e.scale.set(1.25, 0.6, 1.25)); // bare feet, flat on the deck
  const shoulders = [0, 1].map(() => part(new THREE.SphereGeometry(0.075, 8, 6), suit, body));
  inked(rig, 0.03);
  nose.children[0].scale.setScalar(1.3); // a fat cartoon line round the nose
  // the leash, from the tail of the board to the back ankle. Too thin to outline.
  const leash = [0, 1].map(() => part(new THREE.CapsuleGeometry(0.014, 1, 2, 5), mat(0x15191c), rig));
  surfer.scale.setScalar(BIG);
  scene.add(surfer);
  let pose = 0, stroke = 0, stand = 0, pitchS = 0, rollS = 0, bankS = 0, crouchS = 0, face = Math.PI / 2;
  // x, y in meters. lift = water height there. heading = radians in the map plane.
  // paddling = lying down and stroking, otherwise sitting up and waiting.
  // prone: lying on the board ready to go, whether or not the arms are working
  // riding: { bank, crouch, wipe } once they are up on their feet. bank leans the board into
  // a turn, crouch folds them down, wipe (seconds since it went wrong) sends them tumbling.
  let lines = null, lineTube = 0; // which way is along the crest, when the faces should be drawn with lines up them, and how hollow
  const faceLines = (e, tube) => { lines = e; lineTube = tube || 0; };
  // ---- Spray. A pool of small white lumps, thrown and left to fall: off the rail in a turn,
  // in a fan off the top of a snap, and in a ring where a duck dive goes under and comes up.
  // Flat white and hard-edged, like the rest of the whitewater.
  const NSPRAY = 260, sprayMesh = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 0), new THREE.MeshBasicMaterial({ color: 0xf6fbff }), NSPRAY);
  sprayMesh.frustumCulled = false;
  sprayMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  scene.add(sprayMesh);
  const sprayP = [], sprayM = new THREE.Matrix4(), sprayV = new THREE.Vector3(), sprayQ = new THREE.Quaternion(), sprayS = new THREE.Vector3();
  for (let i = 0; i < NSPRAY; i++) sprayP.push({ x: 0, y: -99, z: 0, vx: 0, vy: 0, vz: 0, life: 0, span: 1, size: 0, floor: 0 });
  let sprayNext = 0, sprayOwed = 0, wasDive = 0;
  // from a point on the board (meters, +x the nose, +z the right rail... of the figure as built),
  // thrown at about vel (same axes, m/s), n lumps, each a bit different
  function spray(n, at, vel, spread, size) {
    const k = surfer.scale.x;
    surfer.updateMatrixWorld();
    for (let i = 0; i < n; i++) {
      const p = sprayP[sprayNext];
      sprayNext = (sprayNext + 1) % NSPRAY;
      sprayV.set(at[0] + (Math.random() - 0.5) * 0.5, at[1], at[2] + (Math.random() - 0.5) * 0.2).applyMatrix4(surfer.matrixWorld);
      p.x = sprayV.x; p.y = sprayV.y; p.z = sprayV.z;
      p.floor = sprayV.y - 0.25 * k;
      const j = () => 1 + (Math.random() - 0.5) * 2 * spread;
      sprayV.set(vel[0] * j(), 0, vel[2] * j() + (vel[2] === 0.01 ? (Math.random() - 0.5) * 3 : 0)).applyAxisAngle(YAX, surfer.rotation.y);
      p.vx = sprayV.x * k; p.vz = sprayV.z * k; p.vy = vel[1] * j() * k;
      p.span = p.life = 0.45 + Math.random() * 0.5;
      p.size = size * k * (0.6 + Math.random() * 0.8);
    }
  }
  function stepSpray(dt) {
    const k = surfer.scale.x;
    for (let i = 0; i < NSPRAY; i++) {
      const p = sprayP[i];
      if (p.life > 0) {
        p.life -= dt;
        p.vy -= 9.8 * k * dt;
        p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
        if (p.y < p.floor && p.vy < 0) p.life = 0; // back in the sea
      }
      const s = p.life > 0 ? p.size * Math.min(1, (p.life / p.span) * 2.2) : 0;
      sprayM.compose(sprayV.set(p.x, p.y, p.z), sprayQ, sprayS.set(s, s * 0.8, s));
      sprayMesh.setMatrixAt(i, sprayM);
    }
    sprayMesh.instanceMatrix.needsUpdate = true;
  }
  // ---- The wake: the white track the board leaves on the face. A ribbon of the last second of
  // where the tail has been, laid flat to the water as the board was when it passed, and carried
  // along with the wave so it stays on the face it was drawn on. Wide where the board was turning.
  const NWAKE = 34, wakePts = [], wakeGeo = new THREE.BufferGeometry(), wakePos = new Float32Array(NWAKE * 2 * 3), wakeIdx = [];
  for (let i = 0; i < NWAKE - 1; i++) wakeIdx.push(2 * i, 2 * i + 1, 2 * i + 2, 2 * i + 1, 2 * i + 3, 2 * i + 2);
  wakeGeo.setAttribute('position', new THREE.BufferAttribute(wakePos, 3).setUsage(THREE.DynamicDrawUsage));
  wakeGeo.setIndex(wakeIdx);
  const wakeMesh = new THREE.Mesh(wakeGeo, new THREE.MeshBasicMaterial({ color: 0xf6fbff, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -60 }));
  wakeMesh.frustumCulled = false;
  if (new URLSearchParams(window.location.search).get('wakedbg') !== null) wakeMesh.material.depthTest = false, (wakeMesh.renderOrder = 9), (window.__wake = { wakePts, wakeMesh });
  scene.add(wakeMesh);
  const wakeA = new THREE.Vector3(), wakeN = new THREE.Vector3(), wakeD = new THREE.Vector3(), wakeS = new THREE.Vector3();
  let wakeT = 0;
  function stepWake(dt, riding, on) {
    const k = surfer.scale.x, SPAN = 1.1;
    for (const p of wakePts) {
      p.age += dt;
      if (riding && riding.wv) p.x += riding.wv[0] * dt, p.z -= riding.wv[1] * dt; // with the wave
    }
    while (wakePts.length && wakePts[0].age > SPAN) wakePts.shift();
    wakeT -= dt;
    if (on && wakeT <= 0) {
      wakeT = SPAN / (NWAKE - 2);
      rig.updateWorldMatrix(true, false);
      wakeA.set(-1.05, 0.03, 0).applyMatrix4(rig.matrixWorld);
      wakeN.set(0, 1, 0).transformDirection(rig.matrixWorld);
      wakePts.push({ x: wakeA.x, y: wakeA.y, z: wakeA.z, nx: wakeN.x, ny: wakeN.y, nz: wakeN.z, age: 0, w: (0.24 + 0.5 * Math.min(1, Math.abs(riding.bank) / 0.16)) * Math.min(1, (riding.speed || 0) / 5) });
      if (wakePts.length > NWAKE) wakePts.shift();
    }
    if (!on && !wakePts.length) { wakeMesh.visible = false; return; }
    wakeMesh.visible = true;
    const n = wakePts.length, up = 0.13 * k; // held a hand's width off the face: the board rides a little proud of the water, and its track must not sink into it
    for (let i = 0; i < NWAKE; i++) {
      const p = wakePts[Math.min(i, n - 1)] || { x: 0, y: -99, z: 0, nx: 0, ny: 1, nz: 0, age: SPAN, w: 0 };
      const a = wakePts[Math.max(0, Math.min(i, n - 1) - 1)] || p, b = wakePts[Math.min(n - 1, i + 1)] || p;
      wakeD.set(b.x - a.x, b.y - a.y, b.z - a.z);
      wakeS.crossVectors(wakeD, wakeN.set(p.nx, p.ny, p.nz)).normalize();
      // newest at the end of the list: narrow at the board, widest a little way back, gone at the old end
      const f = p.age / SPAN, hw = i >= n ? 0 : p.w * k * Math.min(1, f * 6 + 0.25) * (1 - f) * 1.3;
      wakePos[i * 6] = p.x + wakeS.x * hw + p.nx * up; wakePos[i * 6 + 1] = p.y + wakeS.y * hw + p.ny * up; wakePos[i * 6 + 2] = p.z + wakeS.z * hw + p.nz * up;
      wakePos[i * 6 + 3] = p.x - wakeS.x * hw + p.nx * up; wakePos[i * 6 + 4] = p.y - wakeS.y * hw + p.ny * up; wakePos[i * 6 + 5] = p.z - wakeS.z * hw + p.nz * up;
    }
    wakeGeo.attributes.position.needsUpdate = true;
  }
  // dive: 0, or how far through a duck dive they are, up to 1
  function setSurfer(x, y, lift, heading, paddling, t, dt, prone, riding, dive) {
    dive = dive || 0;
    if (dive) paddling = false, prone = true;
    pose += ((paddling || prone ? 1 : 0) - pose) * Math.min(1, dt * 5);
    stand += ((riding ? 1 : 0) - stand) * Math.min(1, dt * 5.5); // the pop-up takes a moment: feet swing under, then up
    // riding or paddling, anyone down at water level gets the faces drawn to be read
    const along = riding ? riding.along : lines;
    if (along) U.uRideE.value.set(along[0], along[1]);
    U.uRide.value = along ? 1 : 0;
    U.uTube.value = riding ? riding.tube || 0 : lineTube; // the sea paints its faces to be read, not admired, while someone is on one
    stroke += ((paddling ? 1 : 0) - stroke) * Math.min(1, dt * 8);
    let d = heading - face;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    face += d * Math.min(1, dt * (riding ? 14 : 6));
    surfer.position.set(x, lift * U.uVex.value + 0.045 * surfer.scale.x, -y);
    U.uCutaway.value.set(x, surfer.position.y + 0.7 * surfer.scale.x, -y, riding ? 1.35 * surfer.scale.x * (riding.cover || 0) : 0); // a window in the lip only while the lip is over them
    if (!free && zoom > 1 && (x !== sx || y !== sy)) {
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
    if (DBG_POSE) { pose = DBG_POSE === 'lie' || DBG_POSE === 'paddle' ? 1 : 0; stroke = DBG_POSE === 'paddle' ? 1 : 0; } // &pose=sit|lie|paddle: hold a pose for a screenshot
    const up = stand * stand * (3 - 2 * stand), sit = (1 - pose) * (1 - up), lie = pose * (1 - up);
    const bank = riding ? riding.bank : 0, crouch = riding ? riding.crouch : 0, wipe = riding ? riding.wipe || 0 : 0;
    // riding, the board lies on the face: nose up or down with the slope, and rolled to it
    const kk = Math.min(1, dt * 30); // quick, or the board lags the water and sinks into it
    pitchS += ((riding ? riding.pitch || 0 : 0) - pitchS) * kk;
    rollS += ((riding ? (riding.roll || 0) + bank : 0) - rollS) * kk;
    bankS += (bank - bankS) * Math.min(1, dt * 8);
    crouchS += (crouch - crouchS) * Math.min(1, dt * 7);
    // A duck dive: up on straight arms to sink the nose, a knee on the tail and the other leg
    // in the air to follow it down, then the nose comes up and you with it.
    const dvPush = dive ? Math.sin(Math.PI * Math.min(1, dive / 0.4)) : 0, dvKick = dive ? Math.sin(Math.PI * Math.min(1, Math.max(0, dive - 0.12) / 0.55)) : 0;
    const dvNose = dive ? (dive < 0.5 ? -0.5 * Math.sin((Math.PI * dive) / 0.5) : 0.3 * Math.sin((Math.PI * (dive - 0.5)) / 0.5)) : 0;
    rig.rotation.z = 0.16 * sit + 0.03 * Math.sin(t * 1.7) * (1 - up) + pitchS * up + dvNose * pose;
    rig.rotation.x = 0.05 * Math.sin(t * 1.3) * (1 - up) + rollS * up;
    rig.position.y = 0.06 * up;
    // A wipeout: the rider goes one way, tumbling, and the board goes the other, end over end.
    const w1 = Math.min(1, wipe * 1.2);
    body.rotation.set(wipe * 7, 0, wipe * 5);
    body.position.set(0.5 * w1, 0.5 * Math.sin(w1 * Math.PI) - Math.min(1.3, wipe * 1.5), 0);
    boardG.rotation.set(wipe * 2.5, 0, -wipe * 4);
    boardG.position.set(-1.8 * w1, 0.9 * Math.sin(w1 * Math.PI), 0.4 * w1);
    leash.forEach((l) => { l.visible = wipe === 0; });

    // ---- the three poses, as where things should be, in meters on the board (+x is the nose)
    const g = goofy ? -1 : 1; // which way the chest faces when standing. Regular: left foot forward.
    const fi = goofy ? 1 : 0; // which leg and arm are the front ones (0 is the left)
    const cr = crouchS, deck = 0.14, sway = Math.sin(t * 2.3) * 0.015;
    const tw = 0.6 - bankS * 0.8; // chest opened toward the nose, more when turning that way
    const lead = Math.max(-1, Math.min(1, bankS / 0.2)); // which way the turn goes across the board (+ is toward +z), and how hard
    const P = mix3([-0.2, 0.2, 0], [-0.35, 0.17, 0], [-0.3, deck + 0.69 - 0.3 * cr + sway, g * (-0.06 - 0.25 * bankS)]);
    const Uu = norm(mix3([0.12, 1, 0], [1, 0.24 + 0.05 * stroke + 0.28 * dvPush, 0], [0.16, 1, g * (0.4 + 0.5 * cr + 0.5 * bankS)]));
    let A = mix3([0, 0, 1], [0, 0, 1], [-g * Math.cos(tw), 0, Math.sin(tw)]);
    A = norm(sub(A, mul(Uu, dot(A, Uu))));
    const C = add(P, mul(Uu, 0.5));
    for (let i = 0; i < 2; i++) {
      const s = i ? 1 : -1, front = i === fi;
      const Sh = add(C, mul(A, s * 0.21)), Hp = add(P, mul(A, s * 0.1));
      // feet
      const foot = mix3([0.02, -0.42 + 0.03 * Math.sin(t * 1.9 + i * 2), s * 0.31], [-1.22 + (i ? 0.25 * dvKick : 0), 0.16 + (i ? 0.45 * dvKick : 0), s * 0.11], front ? [0.14, deck, g * 0.03] : [-0.68, deck, -g * 0.02]);
      const kpole = mix3([1, 0.4, s * 0.4], [0, 1, 0], [front ? 0.7 : -0.7, 0.2, g]);
      const [knee, fend] = ik(Hp, foot, 0.45, 0.45, kpole);
      const L = legsL[i];
      seg(L.a, Hp, knee); seg(L.b, knee, fend);
      L.j.position.set(knee[0], knee[1], knee[2]); L.e.position.set(fend[0], fend[1] - 0.02, fend[2]);
      // hands. Sitting: resting on the board. Lying: by the rails, or stroking, one then the other.
      const ph = t * 7 + i * Math.PI;
      const rest = [Sh[0] + 0.1, 0.13, s * 0.25], pull = [Sh[0] + 0.12 + 0.4 * Math.cos(ph), 0.0 - 0.24 * Math.sin(ph), s * 0.37];
      let lieH = [rest[0] + (pull[0] - rest[0]) * stroke, rest[1] + (pull[1] - rest[1]) * stroke, rest[2] + (pull[2] - rest[2]) * stroke];
      if (dive) lieH = [rest[0] + 0.16, 0.1, s * 0.27]; // both hands on the rails, up by the shoulders
      // Standing: the front arm points down the line, the back arm is out behind for balance.
      // Both drop in a crouch and swing against a turn.
      // In a turn the front arm reaches round into it and the back arm comes up and out the
      // other way: the arms go first, the shoulders follow, and the board comes round after them.
      const upH = front ? [Sh[0] + 0.5 - 0.14 * Math.abs(lead), Sh[1] - 0.06 - 0.12 * cr - 0.06 * Math.abs(lead), Sh[2] + g * 0.08 + 0.5 * lead] : [Sh[0] - 0.46 + 0.1 * Math.abs(lead), Sh[1] + 0.06 - 0.2 * cr + 0.22 * Math.abs(lead), Sh[2] + g * 0.12 - 0.34 * lead];
      const hand = mix3([0.24, 0.14, s * 0.14], lieH, upH);
      const epole = mix3([-0.4, -0.3, s], [0, 1, s], [0, -1, -g * 0.5]);
      const [elbow, hend] = ik(Sh, hand, 0.29, 0.27, epole);
      const Ar = armsL[i];
      seg(Ar.a, Sh, elbow); seg(Ar.b, elbow, hend);
      Ar.j.position.set(elbow[0], elbow[1], elbow[2]); Ar.e.position.set(hend[0], hend[1], hend[2]);
      shoulders[i].position.set(Sh[0], Sh[1], Sh[2]);
      if (i !== fi) {
        // the leash runs from the back ankle to the tail, with some slack in it
        const tailP = [-1.3, 0.1, 0], mid = [(fend[0] + tailP[0]) / 2, Math.min(fend[1], 0.12) - 0.02 + 0.1 * (sit + lie), (fend[2] + tailP[2]) / 2 + 0.12];
        seg(leash[0], fend, mid); seg(leash[1], mid, tailP);
      }
    }
    seg(torso, add(P, mul(Uu, 0.05)), add(P, mul(Uu, 0.42)));
    seg(chest, add(P, mul(Uu, 0.3)), add(P, mul(Uu, 0.44)));
    pelvis.position.set(P[0], P[1], P[2]);
    const Hd = add(P, mul(Uu, 0.78));
    // the head looks where they are going, chin up when lying down
    head.position.set(Hd[0] + 0.03 * lie, Hd[1] + 0.07 * lie, Hd[2]);
    head.rotation.set(0, -0.5 * lead * up, 0.25 * lie - 0.1 * up * cr); // and the head looks into the turn first of all
    // spray: a ring where a dive goes under and where it comes up
    if (dive && !wasDive) spray(22, [0.5, 0.1, 0], [0.8, 2.0, 0.01], 1.5, 0.035), spray(10, [0.9, 0.1, 0], [1.6, 1.2, 0.01], 2.2, 0.03);
    if (!dive && wasDive) spray(16, [0.6, 0.1, 0], [1.0, 1.8, 0.01], 1.8, 0.035);
    wasDive = dive;
    if (riding && !wipe) {
      // Off the rail in a turn, thrown up and out the far side from the way they lean, more
      // the harder the turn and the faster the board. And a little off the tail all the time.
      const sp = Math.min(1, (riding.speed || 0) / 7), lean = Math.min(1, Math.abs(bank) / 0.16), side = bank > 0 ? -1 : 1, tubeF = 1 - Math.min(1, (riding.tube || 0) * 2);
      sprayOwed += (90 * lean * lean * sp + 10 * sp) * tubeF * dt;
      const n = Math.floor(sprayOwed);
      sprayOwed -= n;
      if (n) spray(n, [-0.75, 0.08, side * 0.22], [-1.2 - 2 * sp, (1.6 + 3.2 * lean) * (0.5 + 0.5 * sp), side * (0.6 + 4.2 * lean)], 0.5, 0.05 + 0.05 * lean);
      // the fan off the top of a snap
      if (riding.burst) spray(Math.min(70, riding.burst), [-0.6, 0.1, side * 0.25], [-2.5, 5.5, side * 5], 0.7, 0.11);
    }
    stepSpray(dt);
    stepWake(dt, riding, !!riding && !wipe && (riding.speed || 0) > 1 && (riding.tube || 0) < 0.5);
    function mix3(a, b, c) { return [a[0] * sit + b[0] * lie + c[0] * up, a[1] * sit + b[1] * lie + c[1] * up, a[2] * sit + b[2] * lie + c[2] * up]; }
  }
  // Small vector sums, and the one bit of real work: given where a limb starts and where its end
  // should be, find the knee or elbow. pole says which way it should stick out.
  const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]], sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const norm = (a) => mul(a, 1 / (Math.hypot(a[0], a[1], a[2]) || 1));
  function ik(a, b, l1, l2, pole) {
    let d = sub(b, a), n = Math.hypot(d[0], d[1], d[2]) || 1e-4;
    const dir = mul(d, 1 / n);
    n = Math.max(Math.abs(l1 - l2) + 0.02, Math.min(l1 + l2 - 0.004, n));
    const a1 = (l1 * l1 - l2 * l2 + n * n) / (2 * n), hgt = Math.sqrt(Math.max(0, l1 * l1 - a1 * a1));
    const perp = norm(sub(pole, mul(dir, dot(pole, dir))));
    return [add(add(a, mul(dir, a1)), mul(perp, hgt)), add(a, mul(dir, n))];
  }
  const YAX = new THREE.Vector3(0, 1, 0), segV = new THREE.Vector3();
  function seg(mesh, a, b) {
    const d = sub(b, a), n = Math.hypot(d[0], d[1], d[2]) || 1e-4;
    mesh.position.set((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2);
    mesh.quaternion.setFromUnitVectors(YAX, segV.set(d[0] / n, d[1] / n, d[2] / n));
    mesh.scale.y = n;
  }
  const DBG_POSE = new URLSearchParams(window.location.search).get('pose');
  let goofy = true;
  const setStance = (gf) => { goofy = !!gf; };

  let tilt = 52, yaw = 0, zoom = 1, sx = 0, sy = 150, lastSim = null, vw = 1, vh = 1, free = null, cur = { px: 0, py: 0, h: 100, zoom: 1, big: 1 };
  // The camera circles a spot in the lineup. Tilt is how far down it looks (90 is
  // straight down). Yaw swings it around so you look off to the left or right.
  // Zooming in shrinks the surfer and the waves back toward life size. See BIG.
  const ex = (k) => Math.max(1, Math.min(k, REACH / zoom));
  function placeCamera() {
    const th = (tilt * Math.PI) / 180, ya = (yaw * Math.PI) / 180;
    const half = Math.tan((camera.fov * Math.PI) / 360);
    // far enough back that the whole simulated area fits, whichever way the window is shaped
    let dist = Math.max(LY / 2 / half, (LX / 2 + 4) / (camera.aspect * half));
    dist *= 1 + 0.3 * Math.abs(Math.sin(ya)); // seen on the diagonal the map is wider
    const d0 = dist;
    // tilted, the near ground looms large, so aim further out to sea to keep the land from filling the frame
    // zoomed in, the camera follows the surfer instead of the middle of the map
    const f = Math.min(1, (zoom - 1) / 1.2);
    let tx = sx * f, ty = LY * (0.5 + 0.2 * Math.cos(th)) * (1 - f) + sy * f;
    const sn = Math.sin(ya), cs = Math.cos(ya);
    if (free) {
      // The fly camera: a position, and a direction to look in. th is how far down it looks.
      // Down near the water it must be able to see the water at its feet.
      const near = free.h < 30 ? 0.6 : 5;
      if (camera.near !== near) {
        camera.near = near;
        camera.updateProjectionMatrix();
      }
      camera.position.set(free.x, free.h, -free.y);
      camera.up.set(Math.sin(th) * sn, Math.cos(th) + 1e-4, -Math.sin(th) * cs);
      camera.lookAt(free.x + sn * Math.cos(th), free.h - Math.sin(th), -free.y - cs * Math.cos(th));
      // how zoomed in this feels: how far away is the water you are looking at?
      const reach = free.h / Math.max(0.15, Math.sin(th));
      setZoom(Math.min(10, Math.max(1, dist / reach)));
    } else {
      if (camera.near !== 5) {
        camera.near = 5;
        camera.updateProjectionMatrix();
      }
      dist /= zoom;
      camera.position.set(tx - sn * dist * Math.cos(th), dist * Math.sin(th), -ty + cs * dist * Math.cos(th));
      camera.up.set(Math.sin(th) * sn, Math.cos(th) + 1e-4, -Math.sin(th) * cs);
      camera.lookAt(tx, 0, -ty);
    }
    // Haze toward the horizon. On a foggy day, fog a few hundred meters off instead: thick
    // seen from the bluff, thinner from high above, or the map would be a white sheet.
    const fk = 1 - Math.pow(1 - U.uFogK.value, 3), ch = camera.position.y; // a little fog goes a long way
    U.uFog.value.set(d0 * 1.3 * (1 - fk) + (20 + ch * 0.6) * fk, d0 * 4.2 * (1 - fk) + (420 + ch * 2.0 + (free ? 0 : Math.max(0, dist - 300) * 1.5)) * fk); // pulled back, the fog backs off too
    camera.updateMatrixWorld();
    cur = { px: camera.position.x, py: -camera.position.z, h: camera.position.y, zoom, big: ex(BIG) };
  }
  const viewInfo = () => cur; // where the camera is, and how zoomed in it is

  let landKey = null;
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
    U.uFlow.value = sim.cur ? 1 : 0;
    for (let k = 0; k < NX * NY; k++) {
      dataC[k * 4] = sim.cur ? sim.cur.u[k] : 0;
      dataC[k * 4 + 1] = sim.cur ? sim.cur.v[k] : 0;
    }
    tA.needsUpdate = tB.needsUpdate = tC.needsUpdate = true;
    // Trees only care where the land and the rocks are. Planting means asking the chip and
    // waiting for its answer, so it is not done again for a change of swell, wind or tide.
    let land = 7;
    for (let k = 0; k < N; k++) land = (Math.imul(land, 31) + (sim.h[k] <= 0 ? Math.round(sim.h[k] * 100) : 9973) + Math.round(sim.rock[k] * 50)) | 0;
    if (land !== landKey) {
      landKey = land;
      plantTrees();
    }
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
    U.uSky.value.setRGB(0.99, 0.85, 0.58).lerp(new THREE.Color().setRGB(0.78, 0.76, 0.70), Math.min(1, sim.chop * 1.2)); // evening haze
    U.uFogK.value = Math.max(0, Math.min(1, sim.inp.fog || 0));
    U.uSky.value.lerp(new THREE.Color().setRGB(0.80, 0.83, 0.83), Math.min(1, U.uFogK.value * 1.6)); // fog is grey, whatever the hour
    placeProps(sim);
    renderer.setClearColor(U.uSky.value, 1);
    placeCamera();
  }
  function resize(w, h) {
    vw = w;
    vh = h;
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1) * resScale);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    placeCamera();
  }
  function setZoom(z) {
    if (z === zoom) return;
    zoom = z;
    // The surfer swells to BIG times life size zoomed out, to stay visible. The waves do not
    // follow them all the way up: they gain a fifth of that and no more.
    U.uVex.value = TALL * (1 + 0.2 * (ex(BIG) - 1));
    surfer.scale.setScalar(ex(BIG));
  }
  // freeAt = { x, y, h } switches to the fly camera. Otherwise it circles the surfer.
  function setView(tiltDeg, yawDeg, zoomBy, freeAt) {
    free = freeAt || null;
    U.uClear.value = free ? 0 : 1; // only the follow camera needs trees out of its way
    tilt = tiltDeg;
    yaw = yawDeg;
    if (!free && zoomBy) setZoom(zoomBy);
    placeCamera();
  }
  // Debug: ?hide=ground,crest,water,lips,trees,sky leaves layers out, to see what each costs.
  const hidden = (new URLSearchParams(window.location.search).get('hide') || '').split(',');
  const LAYERS = { ground: [ground], crest: [crest], water: [water], lips: [lips], trees, sky: [sky] };
  for (const k of hidden) for (const o of LAYERS[k] || []) o.visible = false;
  window.__layers = LAYERS; // so the console can switch them while timing frames
  // Some views cost the graphics chip far more than others: looking straight down on the land
  // shades cliff and grass on every pixel, and a laptop on battery has half a chip. So the chip
  // is asked how long each frame took it (a timer query), and the picture is drawn with fewer
  // pixels when that runs long, and with more again when there is time to spare. Without the
  // timer (headless Chrome, some browsers) nothing changes and the picture stays full size.
  const gl = renderer.getContext();
  const timerExt = gl.createQuery ? gl.getExtension('EXT_disjoint_timer_query_webgl2') : null;
  const fixedRes = parseFloat(new URLSearchParams(window.location.search).get('res')) || 0;
  let resScale = fixedRes || 1, gpuMs = 0, gpuN = 0, waiting = [];
  function adaptRes() {
    for (let i = waiting.length - 1; i >= 0; i--) {
      const q = waiting[i];
      if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) continue;
      if (!gl.getParameter(timerExt.GPU_DISJOINT_EXT)) {
        const ms = gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6;
        gpuMs = gpuN ? gpuMs + (ms - gpuMs) * 0.2 : ms;
        gpuN++;
      }
      gl.deleteQuery(q);
      waiting.splice(i, 1);
    }
    if (fixedRes) return; // debug, &res=0.5: hold the scale and just report the timing
    if (gpuN < 12) return; // let the average settle after every change
    let next = resScale;
    if (gpuMs > 14) next = Math.max(0.5, resScale * Math.max(0.6, Math.sqrt(11.5 / gpuMs)));
    else if (gpuMs * 1.32 < 12 && resScale < 1) next = Math.min(1, resScale * 1.15); // 1.15 squared more pixels would still fit
    if (next === resScale) return;
    resScale = next;
    gpuN = 0;
    for (const q of waiting) gl.deleteQuery(q); // timings of the old size would muddy the new average
    waiting = [];
    resize(vw, vh);
  }
  function render(time) {
    U.uTime.value = time;
    if (lips.visible) updateLips(time);
    sky.position.copy(camera.position);
    if (!timerExt) return renderer.render(scene, camera);
    adaptRes();
    const q = waiting.length < 4 ? gl.createQuery() : null;
    if (q) gl.beginQuery(timerExt.TIME_ELAPSED_EXT, q);
    renderer.render(scene, camera);
    if (q) {
      gl.endQuery(timerExt.TIME_ELAPSED_EXT);
      waiting.push(q);
    }
    window.__res = { scale: resScale, gpuMs };
  }

  // world (x, y) at sea level to canvas pixels, and back
  const v = new THREE.Vector3(), ray = new THREE.Vector3();
  function project(x, y, elev) {
    v.set(x, elev || 0, -y).project(camera);
    if (v.z > 1) return [NaN, NaN]; // behind the camera: nowhere on screen. The canvas skips NaN and no click can hit it.
    return [(v.x * 0.5 + 0.5) * vw, (-v.y * 0.5 + 0.5) * vh];
  }
  function unproject(mx, my) {
    v.set((mx / vw) * 2 - 1, -(my / vh) * 2 + 1, 0.5).unproject(camera);
    ray.copy(v).sub(camera.position);
    if (ray.y > -1e-6) return null; // looking at the sky
    const t = -camera.position.y / ray.y;
    return [camera.position.x + ray.x * t, -(camera.position.z + ray.z * t)];
  }
  return { setSim, resize, render, setView, viewInfo, setSurfer, setStance, faceLines, project, unproject, vex: () => U.uVex.value };
}
