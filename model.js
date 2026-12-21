// Swell model: pure math, no DOM. Turns forecast inputs into surf conditions,
// and steps the physics of a surfer on a wave face. Loadable in a browser
// (window.Swell) or in node (require) so it can be tested headless.
(function (root, factory) {
  // Both, where both exist: a bundler hands this file a `module` of its own, and the browser
  // still needs window.Swell. With "else" here the built game could not find its own model.
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.Swell = api;
  else if (root && !(typeof module === 'object' && module.exports)) root.Swell = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const G = 9.81;
  const FT = 0.3048;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  function sizeName(ft) {
    if (ft < 1) return 'flat';
    if (ft < 2) return 'ankle high';
    if (ft < 3) return 'knee to waist high';
    if (ft < 4) return 'waist to chest high';
    if (ft < 5.5) return 'chest to head high';
    if (ft < 7) return 'a bit overhead';
    if (ft < 9) return 'well overhead';
    if (ft < 13) return 'double overhead';
    if (ft < 19) return 'triple overhead';
    return 'the size of a building';
  }

  function windName(kt, deg) {
    if (kt < 3) return 'calm';
    const a = Math.abs(deg);
    if (a < 30) return 'offshore';
    if (a < 70) return 'cross-offshore';
    if (a < 110) return 'cross-shore';
    if (a < 150) return 'cross-onshore';
    return 'onshore';
  }


  // ---- The coast and the sea ------------------------------------------------
  // World meters. x runs along the beach, y runs out to sea. Everything is sampled
  // on one grid. Land has negative depth.
  const GRID = { NX: 160, NY: 128, DX: 2.5, X0: -200, LX: 400, LY: 320 };
  const GAM = 0.78; // a wave breaks when its height reaches this fraction of the depth

  // A shoreline is a list of points sorted by x. Each carries its own seabed slope
  // (percent), so one end of the beach can be steep and the other shallow.
  const pts = (ys, slope) => ys.map((y, i) => ({ x: GRID.X0 + (i * GRID.LX) / (ys.length - 1), y, slope }));
  const flat = (y) => Array.from({ length: 11 }, () => y);
  // Features are things you drop on the seabed.
  // Features are ellipses: r = half length, w = half width, ang = degrees.
  //   reef:  a shallow platform with steep sides. depth = water over it.
  //   bar:   a long soft mound of sand. depth = water over the crest.
  //   rocks: sticks out of the water and stops waves. hgt = meters above the sea.
  const FEATURE_DEFAULTS = {
    reef: { type: 'reef', r: 40, w: 40, ang: 0, depth: 1 },
    bar: { type: 'bar', r: 60, w: 20, ang: 0, depth: 1.2 },
    rocks: { type: 'rocks', r: 14, w: 10, ang: 0, hgt: 2.5 },
  };
  const SPOTS = {
    beach: { shore: pts([58, 61, 63, 60, 57, 58, 61, 63, 60, 58, 57], 3.2), slope: 3.2, barH: 1.6, barD: 90, barGap: 150, features: [] },
    point: { shore: pts([230, 230, 228, 215, 150, 78, 60, 56, 55, 55, 55], 4.5), slope: 4.5, barH: 0, barD: 70, barGap: 150, features: [] },
    reef: { shore: pts(flat(55), 3), slope: 3, barH: 0.3, barD: 60, barGap: 200, features: [{ type: 'reef', x: 10, y: 165, r: 50, w: 50, ang: 0, depth: 0.9 }] },
    cove: { shore: pts([165, 130, 92, 70, 60, 56, 60, 70, 92, 130, 165], 3.5), slope: 3.5, barH: 0.8, barD: 60, barGap: 170, features: [] },
  };
  // Hare Creek Beach, Fort Bragg, traced off a satellite picture (0.53 m to the pixel by its
  // scale bar) at about 68% scale, west up the grid and +x north. From picture pixels:
  // x = 10 + 0.36 * (800 - py), y = 120 + 0.36 * (1300 - px). It sits well up the grid so there
  // is room behind the beach for what makes the place: a deep pocket of sand in two lobes
  // running back into a wooded gulch, and the creek coming down the south side of it under the
  // bluff to reach the sea at the south end of the beach. The cove is a funnel: a north side
  // that runs nearly straight out west and a south side that angles away south-west, both rock,
  // with the sea breaking white on rocks off both heads. The bar was found by search.
  SPOTS.hare = {
    shore: [[-200, 290], [-170, 282], [-134, 271], [-109, 253], [-91, 228], [-80, 192], [-62, 163], [-55, 138], [-48, 113], [-26, 109], [10, 113], [46, 124], [60, 131], [64, 156], [75, 192], [82, 228], [96, 271], [136, 286], [179, 289], [200, 292]]
      .map(([x, y]) => ({ x, y, slope: x < -50 || x > 62 ? 9 : 4, cliff: x < -50 || x > 62 })), // rock walls with deep water under them: the only sand is the beach at the back
    slope: 4, barH: 0, barD: 70, barGap: 150,
    flat: { poly: [[64, 131], [53, 77], [33, 48], [50, -24], [28, -56], [6, -53], [-19, -38], [-1, -2], [-4, 12], [-22, 26], [-55, 66], [-50, 113], [-26, 109], [10, 113], [46, 124]] },
    river: { pts: [[30, -70, 3.5, 0.6], [21, -56, 3.5, 0.6], [-1, -24, 3.5, 0.6], [-12, 6, 3.5, 0.6], [-20, 30, 3.5, 0.5], [-38, 44, 3.5, 0.5], [-42, 66, 3.5, 0.5], [-50, 84, 3.5, 0.5], [-41, 102, 4, 0.5], [-36, 124, 6, 0.5]], flow: 0.35 }, // a creek, not a river: ankle to knee deep
    view: { px: 5, py: -95, ph: 105, tilt: 22, yaw: 0, follow: false },
    deepEdge: true,
    home: { x: 5, y: 195, r: 45 },
    features: [{ type: 'bar', x: 20, y: 180, r: 45, w: 34, ang: 20, depth: 1.4 }].concat(
      [[70, 172, 5, 4, 10, 2.5], [86, 214, 6, 5, -20, 3], [104, 284, 8, 5, 30, 4.5], [150, 298, 7, 5, 0, 4], [-68, 172, 6, 5, 0, 3], [-86, 206, 7, 5, 40, 3.5], [-100, 242, 8, 6, -30, 4], [-124, 272, 7, 5, 10, 3.5], [-152, 290, 9, 6, 20, 5], [-184, 300, 8, 6, -10, 4], [-70, 148, 4, 3, 30, 1.8]]
        .map(([x, y, r, w, ang, hgt]) => ({ type: 'rocks', x, y, r, w, ang, hgt }))),
  };
  // A Mendocino pocket beach. This was the first drawing of Hare Creek, traced off a map at about 80% scale and turned so the sea
  // (west) is up the grid; +x is north. A long north head, a shorter south one, a pocket of sand
  // at the back with the creek coming out at its south end, rocks scattered off both heads and
  // through the south half of the cove, and a sand bar off the beach where the wave is.
  SPOTS.mendo = {
    shore: [[-200, 165], [-165, 160], [-140, 160], [-117, 84], [-95, 62], [-68, 36], [-36, 32], [-14, 20], [4, 34], [30, 40], [68, 46], [101, 112], [114, 166], [132, 190], [170, 200], [200, 203]].map(([x, y]) => ({ x, y, slope: 4 })),
    slope: 4, barH: 0, barD: 70, barGap: 150,
    features: [{ type: 'bar', x: 10, y: 140, r: 60, w: 42, ang: 0, depth: 1.4 }].concat( // a broad bar across the mouth, found by searching for ride time, so the wave peels along it for a while
      [[162, 247, 9, 6, 10, 5], [135, 243, 7, 5, -20, 4], [108, 212, 8, 5, 30, 4.5], [81, 238, 6, 5, 0, 3], [84, 150, 6, 4, 20, 3], [-58, 121, 7, 5, 0, 3], [-72, 162, 8, 6, 40, 4], [-99, 140, 7, 5, -30, 3.5], [-112, 103, 6, 5, 10, 3], [-130, 198, 10, 7, 20, 5], [-155, 190, 8, 6, -10, 4]]
        .map(([x, y, r, w, ang, hgt]) => ({ type: 'rocks', x, y, r, w, ang, hgt }))),
  };
  // Arena Cove at Point Arena, drawn from descriptions and not traced: a harbour cove with a pier
  // in the middle and rock reef on both sides. +x is north. Off the north head a rock ledge angles
  // out into the swell: the wave stands up steep on it and runs right (toward -x) as a fast hollow
  // wall, then backs off into the deep channel by the pier. That is The Point, and the ledge was
  // found by searching for seconds in the barrel. South of the pier a smaller reef, also found
  // by search, makes a longer, softer left that runs in toward the pier. Rock shelves sit inside both, and a ship's boiler rusts in the shallows.
  SPOTS.arena = {
    shore: [[-200, 150], [-170, 145], [-140, 120], [-110, 80], [-80, 55], [-40, 42], [0, 38], [40, 45], [70, 70], [95, 120], [115, 175], [140, 215], [170, 235], [200, 240]].map(([x, y]) => ({ x, y, slope: 5 })),
    slope: 5, barH: 0, barD: 70, barGap: 150,
    pier: { x: -18, y0: 16, y1: 135 },
    home: { x: 50, y: 240, r: 50 },
    features: [{ type: 'reef', x: 70, y: 225, r: 70, w: 28, ang: 50, depth: 1.7 }, { type: 'reef', x: -120, y: 140, r: 40, w: 18, ang: -40, depth: 1.3 }].concat(
      [[88, 150, 9, 6, 20, 2.5], [72, 128, 7, 5, -10, 2], [104, 196, 8, 5, 40, 3], [-150, 112, 8, 6, 10, 2.5], [-165, 172, 9, 6, -20, 3], [-30, 118, 3, 2, 0, 0.6]]
        .map(([x, y, r, w, ang, hgt]) => ({ type: 'rocks', x, y, r, w, ang, hgt }))),
  };
  // Big River Beach, Mendocino, traced off a satellite picture at about 45% scale (0.65 game
  // meters to the picture's 1.45), square to the compass like Hare Creek: west is up the grid
  // and +x is north. From picture pixels: x = 0.65 * (625 - py), y = 108 + 0.65 * (1100 - px).
  //   The beach faces southwest, so its waterline slants: from the river mouth at its south end
  // it runs north and seaward. At its north end the bluff turns and runs due west, out to sea,
  // then turns back north (it must not reach the top edge of the map: the edge row is carried
  // on for ever and would draw a wall out to sea). South of the mouth there is no beach: a rock
  // cliff runs south round a small second cove, steps west, and runs south again. Big River comes in from the east, under the Highway 1 bridge, and runs west to the
  // sea along the foot of the south bluff. The sand is a wedge between the river, the waterline
  // and a bluff on its north side that swings well north behind the beach and comes back down to
  // the river at the bridge. The north head is a thin point with the beach running up under it.
  //   Sand bottom. The wave is a soft peak on the bar off the river mouth. The swell comes in
  // from the southwest, the way the bay opens. The river's current runs out through the lineup:
  // slack near the top of the tide, strong as it drops. The bar was found by search.
  SPOTS.bigriver = {
    shore: [[-200, 224], [-172, 217], [-144, 222], [-116, 215], [-102, 198], [-95, 164], [-80, 140], [-60, 129], [-40, 133], [-20, 139], [-6, 134], [4, 118], [14, 100], [22, 96], [32, 100], [37, 116], [44, 148], [62, 174], [82, 200], [100, 224], [118, 244], [134, 257], [143, 264], [149, 290], [157, 300], [172, 300], [185, 290], [200, 276]]
      .map(([x, y]) => ({ x, y, slope: x < 14 ? 7 : x > 140 ? 6 : 2.8, cliff: x < 14 || x > 140 })), // rock straight out of the water on both sides: the only sand is the beach
    slope: 2.8, barH: 0.4, barD: 60, barGap: 170,
    flat: { poly: [[141, 263], [84, 204], [44, 150], [35, 114], [14, 100], [6, 62], [10, -16], [133, -16], [158, 30], [178, 70], [186, 116], [187, 161], [184, 196], [182, 200], [174, 224], [150, 254]] }, // the wedge of sand, river and all
    river: { pts: [[78, -30, 17, 2.5], [54, 4, 16, 2.3], [38, 42, 16, 2.0], [29, 80, 14, 1.8], [25, 106, 13, 1.6], [16, 136, 15, 1.6]], flow: 0.9 },
    bridge: { x0: 6, y0: 12, x1: 150, y1: 8, h: 17 },
    view: { px: 50, py: -200, ph: 185, tilt: 33, yaw: 0, follow: false },
    deepEdge: true, // the north head is close to the top of the map
    home: { x: 10, y: 190, r: 50 },
    features: [{ type: 'bar', x: 10, y: 178, r: 55, w: 38, ang: 20, depth: 1.5 }].concat( // the river's bar, fanned out off the mouth
      [[-14, 154, 6, 5, 20, 3], [-56, 146, 5, 4, -10, 2.5], [-100, 214, 7, 5, 30, 4], [-112, 236, 8, 6, 30, 4.5], [-150, 240, 6, 4, 60, 3.5], [-186, 238, 7, 5, 10, 4], [-84, 158, 4, 3, 0, 2], [141, 286, 5, 4, 10, 2.5], [164, 307, 5, 4, 30, 3]]
        .map(([x, y, r, w, ang, hgt]) => ({ type: 'rocks', x, y, r, w, ang, hgt }))),
  };
  const CALM = { swell2Ft: 0, period2: 8, dir2Deg: -25, group: 0.7 };
  const PRESETS = {
    hare: Object.assign({}, SPOTS.hare, CALM, { swellFt: 3.5, period: 14, dirDeg: -14, windKt: 4, windDeg: 0, tide: -0.2, fog: 0.7 }),
    mendo: Object.assign({}, SPOTS.mendo, CALM, { swellFt: 4.5, period: 14, dirDeg: -14, windKt: 4, windDeg: 0, tide: -0.2, fog: 0.7 }),
    glassy: Object.assign({}, SPOTS.point, CALM, { swellFt: 4, period: 14, dirDeg: 15, windKt: 3, windDeg: 0, tide: 0 }),
    reef: Object.assign({}, SPOTS.reef, CALM, { swellFt: 5, period: 16, dirDeg: 5, windKt: 10, windDeg: 0, tide: -0.4 }),
    bars: Object.assign({}, SPOTS.beach, CALM, { swellFt: 3.5, period: 11, dirDeg: -8, windKt: 6, windDeg: 20, tide: 0, swell2Ft: 1.5, period2: 8, dir2Deg: 25 }),
    victory: Object.assign({}, SPOTS.beach, CALM, { swellFt: 9, period: 9, dirDeg: 0, windKt: 28, windDeg: 180, tide: 0, swell2Ft: 4, period2: 7, dir2Deg: 30 }),
    big: Object.assign({}, SPOTS.point, CALM, { swellFt: 10, period: 18, dirDeg: 20, windKt: 6, windDeg: 0, tide: -0.2 }),
    arena: Object.assign({}, SPOTS.arena, CALM, { swellFt: 5, period: 15, dirDeg: -18, windKt: 5, windDeg: 0, tide: 0, fog: 0.3 }),
    bigriver: Object.assign({}, SPOTS.bigriver, CALM, { swellFt: 3, period: 12, dirDeg: 26, windKt: 6, windDeg: 0, tide: 0.5, fog: 0.5 }),
    cove: Object.assign({}, SPOTS.cove, CALM, { swellFt: 4, period: 12, dirDeg: -12, windKt: 5, windDeg: 0, tide: 0.2 }),
  };

  // A smooth curve through the shoreline points (cubic Hermite, Catmull-Rom tangents).
  function shoreY(sh, x) {
    const n = sh.length;
    if (x <= sh[0].x) return sh[0].y;
    if (x >= sh[n - 1].x) return sh[n - 1].y;
    let i = 0;
    while (i < n - 2 && x > sh[i + 1].x) i++;
    const p1 = sh[i], p2 = sh[i + 1], w = p2.x - p1.x;
    const tan = (k) => {
      const a = sh[Math.max(0, k - 1)], b = sh[Math.min(n - 1, k + 1)];
      return (b.y - a.y) / Math.max(1e-6, b.x - a.x);
    };
    const t = (x - p1.x) / w, t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * p1.y + (t3 - 2 * t2 + t) * tan(i) * w + (-2 * t3 + 3 * t2) * p2.y + (t3 - t2) * tan(i + 1) * w;
  }
  // Seabed slope (percent) off a stretch of shore: blended between its two points.
  function shoreSlope(sh, x) {
    const n = sh.length;
    if (x <= sh[0].x) return sh[0].slope;
    if (x >= sh[n - 1].x) return sh[n - 1].slope;
    let i = 0;
    while (i < n - 2 && x > sh[i + 1].x) i++;
    const t = (x - sh[i].x) / Math.max(1e-6, sh[i + 1].x - sh[i].x);
    const u = t * t * (3 - 2 * t);
    return sh[i].slope * (1 - u) + sh[i + 1].slope * u;
  }

  // Is this stretch of shore a cliff standing in the sea (1) or a beach (0)? A shore point with
  // `cliff: true` has no sand at its foot: the rock goes straight up out of the water.
  function shoreCliff(sh, x) {
    const n = sh.length, c = (p) => (p.cliff ? 1 : 0);
    if (x <= sh[0].x) return c(sh[0]);
    if (x >= sh[n - 1].x) return c(sh[n - 1]);
    let i = 0;
    while (i < n - 2 && x > sh[i + 1].x) i++;
    const t = (x - sh[i].x) / Math.max(1e-6, sh[i + 1].x - sh[i].x);
    return c(sh[i]) * (1 - t) + c(sh[i + 1]) * t;
  }

  // A river: `inputs.river = { pts: [[x, y, halfWidth, depth], ...], flow }`, listed from inland
  // to the sea, flow in m/s at mid tide. riverAt finds the nearest bit of it to a point: how far
  // off the centre line (dr), the half width and depth there, which way the water runs (tx, ty),
  // and how far past the last point (out, in meters; 0 while still beside the river).
  // (riverNear is a cheap way to say no: is the point anywhere near the river, or near the jet
  // that runs on from its last stretch? Most of the map is not, and riverAt is not free.)
  function riverNear(rv, x, y, jet) {
    if (!rv.box) {
      const p = rv.pts, n = p.length, b = [Infinity, Infinity, -Infinity, -Infinity], add = (px, py, m) => {
        b[0] = Math.min(b[0], px - m); b[1] = Math.min(b[1], py - m); b[2] = Math.max(b[2], px + m); b[3] = Math.max(b[3], py + m);
      };
      for (const q of p) add(q[0], q[1], 90);
      const tx = p[n - 1][0] - p[n - 2][0], ty = p[n - 1][1] - p[n - 2][1], L = Math.hypot(tx, ty) || 1, far = [Infinity, Infinity, -Infinity, -Infinity];
      Object.defineProperty(rv, 'box', { value: b.slice(), enumerable: false }); // not copied with the inputs, not saved
      for (const d of [0, 120, 240, 360]) add(p[n - 1][0] + (tx / L) * d, p[n - 1][1] + (ty / L) * d, 60 + 0.9 * d);
      Object.defineProperty(rv, 'jetBox', { value: b, enumerable: false });
    }
    const b = jet ? rv.jetBox : rv.box;
    return x > b[0] && x < b[2] && y > b[1] && y < b[3];
  }
  const RIV = { dr: 0, hw: 0, depth: 0, tx: 0, ty: 0, out: 0 };
  function riverAt(rv, x, y) {
    const p = rv.pts;
    const best = RIV; // one object, used again each call: this runs for thousands of cells
    best.dr = Infinity;
    for (let i = 0; i < p.length - 1; i++) {
      const ax = p[i][0], ay = p[i][1], bx = p[i + 1][0] - ax, by = p[i + 1][1] - ay, L = Math.hypot(bx, by) || 1;
      let t = ((x - ax) * bx + (y - ay) * by) / (L * L);
      const last = i === p.length - 2;
      t = Math.max(0, last ? t : Math.min(1, t));
      const tc = Math.min(1, t), qx = ax + bx * t, qy = ay + by * t, dr = Math.hypot(x - qx, y - qy);
      if (dr < best.dr) {
        best.dr = dr; best.hw = p[i][2] + (p[i + 1][2] - p[i][2]) * tc; best.depth = p[i][3] + (p[i + 1][3] - p[i][3]) * tc;
        best.tx = bx / L; best.ty = by / L; best.out = Math.max(0, t - 1) * L;
      }
    }
    return best;
  }
  // The river's current, as two grids of meters per second. In the river it runs down the
  // channel, fastest in the middle. Past the mouth it is a jet that spreads and dies over a
  // hundred meters or so. It runs harder as the tide drops and goes nearly slack at the top of
  // the tide, as river mouths do. Shaped by hand from the river's line, not solved.
  function buildCurrent(inp, h) {
    const rv = inp.river;
    if (!rv || !rv.pts || rv.pts.length < 2) return null;
    const { NX, NY, DX, X0 } = GRID, u = new Float32Array(NX * NY), v = new Float32Array(NX * NY);
    const sp = (rv.flow === undefined ? 0.9 : rv.flow) * clamp(1 - 0.7 * inp.tide, 0.25, 1.8);
    for (let j = 0; j < NY; j++)
      for (let i = 0; i < NX; i++) {
        const k = j * NX + i;
        if (h[k] <= 0.05 || !riverNear(rv, X0 + (i + 0.5) * DX, (j + 0.5) * DX, true)) continue;
        const q = riverAt(rv, X0 + (i + 0.5) * DX, (j + 0.5) * DX);
        const wide = q.hw + 0.4 * q.out, a = q.dr / wide;
        if (a > 2.2) continue;
        const s = sp * Math.exp(-1.4 * a * a) * (q.hw / wide) * Math.exp(-q.out / 110);
        u[k] = q.tx * s;
        v[k] = q.ty * s;
      }
    return { u, v, speed: sp };
  }
  function currentAt(sim, x, y) {
    return sim.cur ? [sample(sim.cur.u, x, y), sample(sim.cur.v, x, y)] : [0, 0];
  }
  // How far inside a polygon a point is, in meters: negative outside.
  function insidePoly(poly, x, y) {
    let inside = false, best = Infinity;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const ax = poly[j][0], ay = poly[j][1], bx = poly[i][0], by = poly[i][1];
      if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
      const ex = bx - ax, ey = by - ay, t = clamp(((x - ax) * ex + (y - ay) * ey) / (ex * ex + ey * ey || 1), 0, 1);
      best = Math.min(best, Math.hypot(x - ax - ex * t, y - ay - ey * t));
    }
    return inside ? best : -best;
  }
  function buildDepth(inp) {
    const { NX, NY, DX, X0 } = GRID;
    const h = new Float32Array(NX * NY), reef = new Float32Array(NX * NY), rock = new Float32Array(NX * NY);
    let calm = null; // 1 up a river, where the sea's waves have no business
    const sy = new Float32Array(NX), ss = new Float32Array(NX), sc = new Float32Array(NX);
    for (let i = 0; i < NX; i++) {
      const x = X0 + (i + 0.5) * DX;
      sy[i] = shoreY(inp.shore, x);
      ss[i] = shoreSlope(inp.shore, x) / 100;
      sc[i] = shoreCliff(inp.shore, x);
    }
    const feats = (inp.features || []).map((f) => {
      const a = ((f.ang || 0) * Math.PI) / 180;
      return Object.assign({ ca: Math.cos(a), sa: Math.sin(a) }, f, { w: f.w || f.r, hgt: f.hgt || 2.5 });
    });
    const hinf = 14;
    const varied = inp.shore.some((p) => p.slope !== inp.shore[0].slope);
    for (let j = 0; j < NY; j++) {
      const y = (j + 0.5) * DX;
      for (let i = 0; i < NX; i++) {
        const x = X0 + (i + 0.5) * DX, k0 = j * NX + i;
        // distance to the shoreline, positive at sea, and which bit of shore is nearest
        const dv = y - sy[i];
        let best = Math.abs(dv), bk = i;
        const W = Math.min(48, Math.ceil(best / DX));
        for (let k = Math.max(0, i - W); k <= Math.min(NX - 1, i + W); k++) {
          const ddx = (k - i) * DX;
          if (Math.abs(ddx) >= best) continue;
          const dd = Math.hypot(ddx, y - sy[k]);
          if (dd < best) {
            best = dd;
            bk = k;
          }
        }
        const d = dv >= 0 ? best : -best;
        // Slope here is a blend of the shore's slopes, weighted toward the nearest
        // stretch. Taking only the nearest one leaves hard seams in the seabed.
        let slope = ss[bk];
        if (varied && d > 0) {
          let sw = 0, sv = 0;
          for (let k = 1; k < NX; k += 4) {
            const ddx = (k - i) * DX, ddy = y - sy[k];
            const q = ddx * ddx + ddy * ddy + 4;
            const wgt = 1 / (q * q);
            sw += wgt;
            sv += wgt * ss[k];
          }
          slope = sv / sw;
        }
        let hh;
        if (d >= 0) {
          hh = hinf * (1 - Math.exp((-slope * d) / hinf)) + 0.018 * d;
          if (inp.barH > 0) {
            const q = (d - inp.barD) / 18;
            hh -= inp.barH * Math.exp(-q * q) * (0.5 + 0.5 * Math.cos((2 * Math.PI * x) / inp.barGap + 0.8));
            hh = Math.max(hh, Math.min(0.4, slope * d));
          }
        } else {
          hh = Math.max(-5, (0.07 + 0.6 * sc[bk]) * d); // a beach climbs twenty meters of sand to its bluff; a sea cliff is rock within three
          // A sand flat: inside the polygon flat.poly the beach runs back level instead of
          // climbing into a bluff after twenty meters. River mouths have them.
          if (inp.flat) {
            const fw = sstep(-10, 6, insidePoly(inp.flat.poly, x, y));
            hh += (Math.max(-0.4, 0.03 * d) - hh) * fw; // kept under where the wrack line and the rubble at a cliff's foot begin
          }
        }
        if (inp.river && inp.river.pts && inp.river.pts.length > 1 && riverNear(inp.river, x, y, false)) {
          const q = riverAt(inp.river, x, y);
          if (q.out <= 0 || hh > 0) {
            const a = q.dr / q.hw, fade = Math.exp(-q.out / 60); // past the mouth the channel shoals away
            if (a < 1) hh = Math.max(hh, q.depth * (1 - a * a) * fade + (q.out > 0 ? 0 : 0.06));
            else if (hh < 0 && q.out <= 0) hh = Math.max(hh, -0.25 - 0.13 * (q.dr - q.hw)); // a sloping bank
            if (a < 1.3 && d < 0) (calm = calm || new Float32Array(NX * NY))[k0] = sstep(4, 30, -d);
          }
        }
        for (const f of feats) {
          const fx = x - f.x, fy = y - f.y;
          const u = (fx * f.ca + fy * f.sa) / f.r, v = (-fx * f.sa + fy * f.ca) / f.w;
          const q = u * u + v * v;
          if (q >= 4) continue;
          const r = Math.sqrt(q);
          if (f.type === 'bar') {
            if (hh > 0) hh = Math.min(hh, f.depth + 1.1 * q + 0.5 * q * q);
          } else if (r < 1.6) {
            if (f.type === 'reef') {
              if (hh > 0) hh = Math.min(hh, f.depth * (1 + 0.6 * q) + 9 * Math.pow(Math.max(0, r - 0.75), 2));
              reef[k0] = Math.max(reef[k0], clamp((1.35 - r) / 0.5, 0, 1));
            } else {
              // rocks: a lumpy pile that breaks the surface
              const lump = 0.12 * Math.sin(x * 0.9 + f.x) * Math.sin(y * 1.1 + f.y);
              hh = Math.min(hh, Math.max(-f.hgt * (0.75 + 2 * Math.abs(lump)), (r + lump - 0.85) * 3.2 * f.hgt));
              rock[k0] = Math.max(rock[k0], clamp((1.5 - r) / 0.55, 0, 1));
            }
          }
        }
        // Tide raises or lowers the water, and that is all. The full change is felt wherever the
        // water is over two meters deep, and it tapers to nothing at the water's edge, so the
        // shoreline and the rocks stay exactly where they were drawn. (A real beach would not
        // oblige. This one does, so that shaping the coast and setting the tide are separate jobs.)
        h[k0] = hh > 0 ? hh + inp.tide * 0.9 * clamp(hh / 2, 0, 1) : hh;
      }
    }
    // Past the top of the map the sea is this top row carried on for ever. A headland near the
    // edge leaves a shoal in that row, and the shoal becomes a trench of slow water running out
    // to the horizon, with every swell line kinked over it. So the last forty meters of sea
    // deepen to the deepest water in the row.
    // (Only for a coast that asks, with `deepEdge`: the older coasts were tuned without it and
    // their waves change if it is switched on.)
    let deep = 0;
    if (inp.deepEdge) for (let i = 0; i < NX; i++) deep = Math.max(deep, h[(NY - 1) * NX + i]);
    for (let j = NY - 17; deep && j < NY; j++) {
      const w = sstep(NY - 17, NY - 1, j);
      for (let i = 0; i < NX; i++) if (h[j * NX + i] > 0) h[j * NX + i] = Math.max(h[j * NX + i], deep * w);
    }
    return { h, reef, rock, calm };
  }

  // One swell train over the depth grid.
  //   T   travel time of the wave front to each cell (an eikonal solve, so the
  //       fronts bend toward shallow water and wrap around headlands)
  //   dx, dy   unit direction of travel
  //   Hs  wave height if nothing ever broke (shoaling and refraction only)
  //   M   primary swell only: the smallest set multiplier that is whitewater here
  function solveSwell(h, period, heightFt, dirDeg, wantM, cur) {
    const { NX, NY, DX, X0 } = GRID;
    const N = NX * NY;
    const w = (2 * Math.PI) / period;
    const cs = new Float32Array(N), cg = new Float32Array(N);
    for (let k = 0; k < N; k++) {
      const hh = Math.max(h[k], 0.25);
      const k0 = (w * w) / G;
      const kk = k0 / Math.sqrt(Math.tanh(k0 * hh)); // Eckart's approximation
      const kh = kk * hh;
      cs[k] = w / kk;
      cg[k] = cs[k] * 0.5 * (1 + (2 * kh) / Math.sinh(Math.min(2 * kh, 40)));
    }
    const top = (NY - 1) * NX;
    let cTop = 0, cgTop = 0;
    for (let i = 0; i < NX; i++) {
      cTop += cs[top + i] / NX;
      cgTop += cg[top + i] / NX;
    }
    const c0 = (G * period) / (2 * Math.PI);
    const sin0 = Math.sin((dirDeg * Math.PI) / 180);
    const sinTop = clamp((sin0 * cTop) / c0, -0.95, 0.95); // Snell, deep water to the edge of the map

    const T = new Float32Array(N).fill(1e9);
    const fixed = new Uint8Array(N);
    const xLo = sinTop >= 0 ? X0 : X0 + GRID.LX;
    for (let i = 0; i < NX; i++) {
      T[top + i] = ((X0 + (i + 0.5) * DX - xLo) * sinTop) / cTop;
      fixed[top + i] = 1;
    }
    if (Math.abs(sinTop) > 0.02) {
      // the side the swell enters from: assume the coast is uniform out there
      const is = sinTop > 0 ? 0 : NX - 1;
      for (let j = NY - 2; j >= 0; j--) {
        const k = j * NX + is;
        if (h[k] < 0.3) break;
        const st = clamp((sinTop * cs[k]) / cTop, -0.95, 0.95);
        T[k] = T[k + NX] + (DX * Math.sqrt(1 - st * st)) / cs[k];
        fixed[k] = 1;
      }
    }
    const upd = (i, j) => {
      const k = j * NX + i;
      if (fixed[k]) return;
      const a = Math.min(i > 0 ? T[k - 1] : 1e9, i < NX - 1 ? T[k + 1] : 1e9);
      const b = Math.min(j > 0 ? T[k - NX] : 1e9, j < NY - 1 ? T[k + NX] : 1e9);
      if (a > 1e8 && b > 1e8) return;
      const f = DX / cs[k];
      const t = Math.abs(a - b) >= f ? Math.min(a, b) + f : (a + b + Math.sqrt(2 * f * f - (a - b) * (a - b))) / 2;
      if (t < T[k]) T[k] = t;
    };
    for (let it = 0; it < 3; it++) {
      for (let j = NY - 1; j >= 0; j--) for (let i = 0; i < NX; i++) upd(i, j);
      for (let j = NY - 1; j >= 0; j--) for (let i = NX - 1; i >= 0; i--) upd(i, j);
      for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) upd(i, j);
      for (let j = 0; j < NY; j++) for (let i = NX - 1; i >= 0; i--) upd(i, j);
    }

    const dx = new Float32Array(N), dy = new Float32Array(N);
    for (let j = 0; j < NY; j++)
      for (let i = 0; i < NX; i++) {
        const k = j * NX + i;
        // at the map edges the difference spans one cell, not two
        const i0 = Math.max(0, i - 1), i1 = Math.min(NX - 1, i + 1), j0 = Math.max(0, j - 1), j1 = Math.min(NY - 1, j + 1);
        const gx = (T[j * NX + i1] - T[j * NX + i0]) / (i1 - i0);
        const gy = (T[j1 * NX + i] - T[j0 * NX + i]) / (j1 - j0);
        const n = Math.hypot(gx, gy) || 1;
        dx[k] = gx / n; // T grows the way the wave travels
        dy[k] = gy / n;
      }

    // March the energy flux shoreward row by row, letting it slide sideways with the rays.
    const Hs = new Float32Array(N), HsShow = new Float32Array(N), M = wantM ? new Float32Array(N) : null;
    const H0 = heightFt * FT;
    const cosTop = Math.sqrt(1 - sinTop * sinTop);
    const Htop = H0 * Math.sqrt(c0 / 2 / cgTop) * Math.sqrt(Math.sqrt(1 - sin0 * sin0) / cosTop);
    let Gr = new Float32Array(NX), Gn = new Float32Array(NX);
    const tr = new Float32Array(NX), cv = new Float32Array(NX);
    for (let i = 0; i < NX; i++) {
      const k = top + i;
      Gr[i] = Htop * Htop * cg[k] * Math.max(0.3, -dy[k]);
      Hs[k] = HsShow[k] = Htop;
      if (M) M[k] = Math.min(9, (GAM * Math.max(h[k], 0.05)) / Htop);
    }
    for (let j = NY - 2; j >= 0; j--) {
      const src = (j + 1) * NX;
      for (let i = 0; i < NX; i++) tr[i] = clamp(dx[src + i] / Math.max(0.3, -dy[src + i]), -0.95, 0.95);
      for (let i = 0; i < NX; i++) {
        const k = j * NX + i;
        const tl = tr[Math.max(0, i - 1)], trr = tr[Math.min(NX - 1, i + 1)];
        let g = Gr[i] * (1 - Math.abs(tr[i]));
        if (tl > 0) g += Gr[Math.max(0, i - 1)] * tl;
        if (trr < 0) g += Gr[Math.min(NX - 1, i + 1)] * -trr;
        Gn[i] = h[k] <= 0.05 ? 0 : g;
      }
      // A little sideways leakage. Real waves do this (diffraction), and it keeps
      // the rays from piling up into razor-thin streaks.
      for (let i = 0; i < NX; i++) {
        const k = j * NX + i;
        if (h[k] <= 0.05) {
          Gr[i] = 0;
          continue;
        }
        const l = i > 0 && h[k - 1] > 0.05 ? Gn[i - 1] : Gn[i], r = i < NX - 1 && h[k + 1] > 0.05 ? Gn[i + 1] : Gn[i];
        Gr[i] = Gn[i] + 0.34 * (l - 2 * Gn[i] + r);
      }
      // Where waves that went round both sides of a bar or a rock run into each other, this
      // one-direction-per-cell scheme funnels all of both into a line one cell wide: a wave three
      // times too tall on a streak that breaks all the way to the beach. Real crossing waves pass
      // through each other. So where the directions converge hard, spread the energy out again.
      // It is moved, never made or lost: whatever one cell gives up, its neighbour gets.
      for (let i = 0; i < NX; i++) cv[i] = i > 0 && i < NX - 1 ? clamp((tr[i - 1] - tr[i + 1]) * 1.6 - 0.15, 0, 1) : 0;
      for (let pass = 0; pass < 3; pass++) {
        for (let i = 0; i < NX; i++) Gn[i] = Gr[i];
        for (let i = 0; i < NX - 1; i++) {
          const k = j * NX + i;
          if (h[k] <= 0.05 || h[k + 1] <= 0.05) continue;
          const c = Math.max(cv[i], cv[i + 1]);
          if (c <= 0) continue;
          const F = 0.45 * c * (Gn[i + 1] - Gn[i]);
          Gr[i] += F;
          Gr[i + 1] -= F;
        }
      }
      // Heights and the break multiplier are read off the row after the spreading, so the
      // one-cell spike never gets written down.
      for (let i = 0; i < NX; i++) {
        const k = j * NX + i, hh = h[k];
        if (hh <= 0.05) {
          Hs[k] = HsShow[k] = 0;
          if (M) M[k] = 0;
          continue;
        }
        let H = Math.sqrt(Math.max(0, Gr[i]) / (cg[k] * Math.max(0.3, -dy[k])));
        // A current running out against the swell bunches the waves up: shorter, steeper, and
        // breaking sooner. That is why a river mouth gets peaky on a dropping tide. Done here as
        // a local steepening, by how fast the water runs against the wave for the wave's speed.
        if (cur) {
          const against = -(cur.u[k] * dx[k] + cur.v[k] * dy[k]);
          if (against > 0) H *= Math.min(1.45, 1 / Math.sqrt(Math.max(0.45, 1 - (2 * against) / Math.max(cg[k], 1.5))));
        }
        Hs[k] = H;
        HsShow[k] = Math.min(H, GAM * hh * 1.25);
        if (M) {
          const m0 = H > 1e-3 ? Math.min(9, (GAM * hh) / H) : 9;
          const t = tr[i], iu = clamp(i - (t > 0 ? 1 : -1), 0, NX - 1);
          const mup = M[src + i] * (1 - Math.abs(t)) + M[src + iu] * Math.abs(t);
          // Once broken, a wave stays white until the water gets deeper again. Then it reforms:
          // over a bar and into the trough behind it, the whitewater backs off within a few
          // boat lengths and the wave rolls on green to break again on the beach. Without that,
          // a wave that touched a bar drags a thin white streak all the way to the sand.
          M[k] = m0 < mup ? m0 : Math.min(m0, mup + (DX / 18) * clamp((m0 / Math.max(mup, 0.05) - 1.15) / 0.6, 0, 1));
        }
      }
    }
    // The height used for drawing gets blurred a little. Shadows behind rocks have
    // razor edges in the math, and those look like torn paper when drawn as a surface.
    const tmp = new Float32Array(N);
    for (let pass = 0; pass < 3; pass++) {
      tmp.set(HsShow);
      for (let j = 1; j < NY - 1; j++)
        for (let i = 1; i < NX - 1; i++) {
          const k = j * NX + i;
          if (h[k] <= 0.05) continue;
          let sum = 0, cnt = 0;
          for (let dj = -1; dj <= 1; dj++)
            for (let di = -1; di <= 1; di++) {
              const kk = k + dj * NX + di;
              if (h[kk] > 0.05) {
                sum += tmp[kk];
                cnt++;
              }
            }
          HsShow[k] = Math.min(sum / cnt, GAM * h[k] * 1.25);
        }
    }
    // out: how travel time grows per meter beyond the map, for drawing past its edges
    return { T, dx, dy, Hs, HsShow, M, w, period, out: [sinTop / cTop, -cosTop / cTop] };
  }

  function buildSim(inp) {
    const { h, reef, rock, calm } = buildDepth(inp);
    const cur = buildCurrent(inp, h);
    const sw1 = solveSwell(h, inp.period, inp.swellFt, inp.dirDeg, true, cur);
    const sw2 = inp.swell2Ft > 0.05 ? solveSwell(h, inp.period2, inp.swell2Ft, inp.dir2Deg, false, cur) : null;
    // A swell does not march up a river. The solver would send a line of whitewater all the way
    // to the bridge, so up the river the waves are faded out to a ripple.
    if (calm)
      for (const sw of [sw1, sw2])
        if (sw)
          for (let k = 0; k < calm.length; k++) {
            if (!calm[k]) continue;
            sw.Hs[k] *= 1 - 0.92 * calm[k];
            sw.HsShow[k] *= 1 - 0.92 * calm[k];
            if (sw.M) sw.M[k] += (9 - sw.M[k]) * calm[k];
          }
    const offshore = Math.cos((inp.windDeg * Math.PI) / 180); // 1 offshore, -1 onshore
    const wn = clamp(inp.windKt / 30, 0, 1);
    const chop = clamp(wn * (0.12 + (0.88 * (1 - offshore)) / 2) + (sw2 ? 0.04 * inp.swell2Ft : 0), 0, 1);
    return {
      inp, h, reef, rock, cur, sw1, sw2, M: sw1.M, offshore, chop,
      windName: windName(inp.windKt, inp.windDeg),
      grp: inp.group, N1: 5 + inp.period * 0.25, // waves per set cycle
    };
  }

  function sample(arr, x, y) {
    const { NX, NY, DX, X0 } = GRID;
    const fi = clamp((x - X0) / DX - 0.5, 0, NX - 1.001), fj = clamp(y / DX - 0.5, 0, NY - 1.001);
    const i = Math.floor(fi), j = Math.floor(fj), a = fi - i, b = fj - j, k = j * NX + i;
    return (arr[k] * (1 - a) + arr[k + 1] * a) * (1 - b) + (arr[k + NX] * (1 - a) + arr[k + NX + 1] * a) * b;
  }

  // Sets. Wave number n gets a size multiplier. The same formula runs in the map
  // shader, so keep the two in step.
  function setMult(sim, n) {
    return 1 + sim.grp * (0.38 * Math.cos((6.2832 * n) / sim.N1) + 0.2 * Math.cos((6.2832 * n) / (sim.N1 * 0.37) + 1.3));
  }
  // Multiplier of wave n when its crest passes (x, y), second swell included.
  function waveAt(sim, x, y, n) {
    let m = setMult(sim, n);
    if (sim.sw2) {
      const tArr = sample(sim.sw1.T, x, y) + (6.2832 * n) / sim.sw1.w;
      const r2 = clamp(sample(sim.sw2.HsShow, x, y) / Math.max(sample(sim.sw1.HsShow, x, y), 0.08), 0, 1.2);
      m += r2 * Math.cos(sim.sw2.w * (tArr - sample(sim.sw2.T, x, y)));
    }
    return Math.max(0, m);
  }

  // What a surfer gets from a wave of multiplier m at (x, y). Everything is read off
  // the simulated fields: the peel angle is the angle between the wave crest and the
  // line along which waves of this size start to break.
  // Hollow or crumbly, 0 to 1, from the Iribarren number xi (bed slope against wave steepness).
  // An onshore wind crumbles the lip however steep the reef, so it is scaled by how clean the sea is.
  const hollowOf = (sim, xi) => clamp(clamp((xi - 0.3) / 0.9, 0, 1) * (0.35 + 0.65 * (1 - sim.chop)) + 0.25 * sim.offshore * Math.min(1, sim.inp.windKt / 12), 0, 1);
  function rideCondAt(sim, x, y, m, trace) {
    const h = sample(sim.h, x, y);
    const Hs = sample(sim.sw1.Hs, x, y);
    let dx = sample(sim.sw1.dx, x, y), dy = sample(sim.sw1.dy, x, y);
    const dn = Math.hypot(dx, dy) || 1;
    dx /= dn;
    dy /= dn;
    const ex = -dy, ey = dx; // along the crest. Seen from the beach this points right, which is the surfer's left: peelSign +1 is a left.
    const D = 7.5;
    const grad = (px, py) => [(sample(sim.M, px + D, py) - sample(sim.M, px - D, py)) / (2 * D), (sample(sim.M, px, py + D) - sample(sim.M, px, py - D)) / (2 * D)];
    const cot = (px, py) => {
      const g = grad(px, py);
      const ddx = sample(sim.sw1.dx, px, py), ddy = sample(sim.sw1.dy, px, py);
      const ge = g[0] * -ddy + g[1] * ddx, gd = g[0] * ddx + g[1] * ddy;
      const al = clamp(Math.atan2(Math.abs(ge), Math.abs(gd)), (14 * Math.PI) / 180, (70 * Math.PI) / 180);
      return { cot: 1 / Math.tan(al), ge };
    };
    const here = cot(x, y);
    const peelSign = here.ge >= 0 ? 1 : -1;
    const Hb = Math.min(m * Hs, GAM * Math.max(h, 0.1) * 1.15);
    const period = sim.inp.period;
    const L0 = (G * period * period) / (2 * Math.PI);
    const bed = Math.max(0.005, (sample(sim.h, x - 6 * dx, y - 6 * dy) - sample(sim.h, x + 6 * dx, y + 6 * dy)) / 12);
    const xi = bed / Math.sqrt(Math.max(Hb, 0.05) / L0);
    const hollow = hollowOf(sim, xi);

    let len = 80, peelRatio = here.cot, spread = 0;
    if (trace) {
      // walk the break line in the direction the wave peels
      const level = sample(sim.M, x, y);
      let px = x, py = y, steps = 0, sum = 0, sum2 = 0, cnt = 0, far = 0, stall = 0;
      let lx = ex * peelSign, ly = ey * peelSign; // the way the last step went
      const { X0, LX, LY } = GRID;
      for (; steps < 110; steps++) {
        const g = grad(px, py);
        const gn = Math.hypot(g[0], g[1]);
        if (gn < 1e-5) break;
        let tx = -g[1] / gn, ty = g[0] / gn;
        // Keep going the way you were going. Round a bar the break line is a closed loop, and
        // judging each step against the first crest sends the walker back and forth for ever.
        if (tx * lx + ty * ly < 0) {
          tx = -tx;
          ty = -ty;
        }
        lx = tx;
        ly = ty;
        px += tx * 4;
        py += ty * 4;
        const err = clamp((sample(sim.M, px, py) - level) / gn, -3, 3); // pull back onto the line
        px -= (g[0] / gn) * err;
        py -= (g[1] / gn) * err;
        if (px < X0 + 8 || px > X0 + LX - 8 || py > LY - 8 || py < 4 || sample(sim.h, px, py) < 0.4) break;
        if (cnt < 22) {
          const c = clamp(cot(px, py).cot, 0.4, 3.6);
          sum += c;
          sum2 += c * c;
          cnt++;
        }
        // the length of the wave is how far from the peak the line gets, not how long it wanders
        const d = Math.hypot(px - x, py - y);
        if (d > far + 1) {
          far = d;
          stall = 0;
        } else if (++stall > 6) break;
      }
      len = clamp(Math.round(far), 10, 420);
      if (cnt > 2) {
        const mean = sum / cnt;
        peelRatio = 0.4 * clamp(here.cot, 0.4, 3.6) + 0.6 * mean;
        spread = Math.sqrt(Math.max(0, sum2 / cnt - mean * mean)) / mean;
      }
    }
    return {
      x, y, m, h, Hb, faceFt: Hb / FT, xi, hollow, chop: sim.chop, clean: 1 - sim.chop, offshore: sim.offshore,
      breaker: xi < 0.4 ? 'spilling' : xi < 3.3 ? 'plunging' : 'surging', // the usual bands: surging only starts past 3.3
      peelRatio, peelSign, alphaDeg: (Math.atan(1 / peelRatio) * 180) / Math.PI,
      sectiony: clamp(0.08 + 0.6 * spread + 0.3 * sim.chop, 0.05, 0.6),
      steep: m / Math.max(sample(sim.M, x, y), 0.02), // 1 = breaking right here
      brk: { rideMin: len, rideMax: len }, len,
    };
  }

  const shapeScore = (pr) => (pr < 0.8 ? 0.6 : pr < 1.4 ? 1 : pr < 1.7 ? 0.75 : pr < 2.2 ? 0.3 : 0.1);

  // Scan the break line of a good set wave for the best place to sit. A single
  // point can flatter a wave, so the top candidates get their whole ride line
  // traced before one is picked.
  function spotScore(c, traced) {
    const size = Math.pow(clamp((c.faceFt - 1) / 4, 0.02, 1), 0.7);
    return size * shapeScore(c.peelRatio) * (0.7 + 0.3 * c.hollow) * (traced ? clamp(c.len / 120, 0.35, 1) : 1) * (c.ride ? clamp(c.ride.secs / 14, 0.25, 1) * (1 + 0.2 * Math.min(c.ride.tube, 3)) : 1); // and a wave that barrels beats one that only runs
  }
  function bestSpot(sim) {
    const { NX, NY, DX, X0 } = GRID;
    const m = 1 + 0.3 * sim.grp;
    const cands = [];
    for (let j = 6; j < NY - 8; j += 2)
      for (let i = 12; i < NX - 12; i += 2) {
        const k = j * NX + i;
        const r = m / Math.max(sim.M[k], 0.02);
        if (sim.h[k] < 0.5 || r < 0.86 || r > 0.98) continue;
        const x = X0 + (i + 0.5) * DX, y = (j + 0.5) * DX;
        cands.push([spotScore(rideCondAt(sim, x, y, m, false), false), x, y]);
      }
    cands.sort((p, q) => q[0] - p[0]);
    // The promising ones are then surfed. A spot is only as good as the ride it gives: stand up
    // there on the next two waves that will have you and see how long the autopilot lasts.
    const short = cands.slice(0, 24).map((c) => rideCondAt(sim, c[1], c[2], m, true));
    short.sort((p, q) => spotScore(q, true) - spotScore(p, true));
    let best = null, bestScore = -1;
    for (const full of short.slice(0, 6)) {
      full.ride = trialRides(sim, full.x, full.y, 2, 1 / 30);
      // A coast can name its home peak. Ties and near ties go to it, so the report does not
      // wander off to the other reef every time the tide moves a foot.
      const hm = sim.inp.home, sc = spotScore(full, true) * (hm && Math.hypot(full.x - hm.x, full.y - hm.y) < hm.r ? 1.5 : 1);
      if (sc > bestScore) {
        bestScore = sc;
        best = full;
      }
    }
    return best;
  }
  // What a competent surfer does: hold a line a set way up the face, and slow down when too
  // far out in front of the curl.
  function autopilot(r, target, stallAt) {
    const Y = faceLen(r, r.s), u = r.y / Y, vy = r.c + r.q * Math.sin(r.th), want = (target - u) * Y * 2.5;
    return { up: vy < want - 0.2, down: vy > want + 0.2, stall: !!r.world && r.curl > (stallAt === undefined ? 14 : stallAt) };
  }
  // Ride the real wave from (x, y) on the next few waves that allow a pop-up. Returns averages.
  // Where to sit for the peak at (x, y): of a few spots along the wave's path through it, the one
  // where the most moments allow a pop-up. A few meters seaward of a steep ledge nothing does.
  function sitSpot(sim, x, y) {
    const dx = sample(sim.sw1.dx, x, y), dy = sample(sim.sw1.dy, x, y), per = sim.inp.period;
    let best = [x, y], most = -1;
    for (const off of [0, 3, -3, 6, -6]) {
      const px = x + dx * off, py = y + dy * off;
      if (sample(sim.h, px, py) < 0.8) continue;
      let n = 0;
      for (let t = 30; t < 30 + per * 10; t += 0.15) if (popUp(sim, px, py, t, PADDLE_MAX).ok) n++;
      if (n > most) {
        most = n;
        best = [px, py];
      }
    }
    return best;
  }
  function trialRides(sim, x, y, waves, dt, from, stallAt, line) {
    const out = {}, per = sim.inp.period, t0 = from === undefined ? 30 : from, end = t0 + per * 40;
    let tt = t0, n = 0, secs = 0, dist = 0, tube = 0, bad = false;
    for (let w = 1; w <= waves; w++) {
      let p = null;
      for (; tt < end; tt += 0.05) {
        p = popUp(sim, x, y, tt, PADDLE_MAX);
        if (p.ok && p.u > (p.lo + p.hi) / 2) break;
      }
      if (!p || !p.ok) break;
      let a = w;
      const rand = () => (a = (a * 1664525 + 1013904223) >>> 0) / 4294967296;
      const r = createRideWorld(sim, p.n, x, y, tt, rand, p.u);
      for (let t = tt; !r.over && r.t < 120; t += dt) {
        stepRideWorld(r, dt, autopilot(r, line === undefined ? 0.6 : line, stallAt), rand, t);
        if (r.inBarrel) tube += dt;
      }
      if (!Number.isFinite(r.q) || !Number.isFinite(r.wx) || !Number.isFinite(r.wy)) bad = true;
      out[r.over || 'timeout'] = (out[r.over || 'timeout'] || 0) + 1;
      secs += r.t;
      dist += r.dist;
      n++;
      tt += per * 0.6; // on to the next wave
    }
    return { n, secs: n ? secs / n : 0, dist: n ? dist / n : 0, tube: n ? tube / n : 0, out, bad };
  }

  function report(sim, spot) {
    if (!spot || spot.faceFt < 1)
      return { rating: 0, verdict: 'It is flat. The ocean is taking the day off. So it goes.', peelName: 'nothing to peel', sizeName: 'flat' };
    const pr = spot.peelRatio;
    const peelName = pr < 0.8 ? 'slow and fat' : pr < 1.35 ? 'peeling nicely' : pr < 1.7 ? 'fast and racy' : 'closing out';
    const size = clamp((spot.faceFt - 1) / 4, 0, 1);
    let rating = 5 * Math.pow(size, 0.7) * (0.25 + 0.35 * spot.clean + 0.4 * shapeScore(pr));
    if (spot.ride) rating *= 0.55 + 0.45 * clamp(spot.ride.secs / 12, 0, 1); // stars are for rides, not for looks
    if (spot.ride && spot.ride.n && (spot.ride.out.rocks || 0) * 2 >= spot.ride.n) rating *= 0.5; // and not for rides that end on the rocks
    rating = Math.round(rating * 2) / 2;
    let verdict;
    if (spot.chop > 0.6) verdict = 'The wind is blowing from the sea and has ruined everything. It does that.';
    else if (pr >= 1.7) verdict = 'The whole wave breaks at once, like a dropped tray of dishes. Give it a sandbar, a reef, or a bend in the coast.';
    else if (spot.hollow > 0.6 && spot.clean > 0.7 && spot.faceFt >= 3) verdict = 'Hollow and clean. People quit jobs over days like this.';
    else if (spot.faceFt < 3) verdict = 'Small and tidy. Good for modest ambitions.';
    else if (rating >= 3.5) verdict = 'Good surf. Somebody will lie about it later and say it was better.';
    else verdict = 'Perfectly decent surf. Nobody will write a song about it.';
    if (spot.faceFt >= 13) verdict = 'It is very large. Think it over. ' + verdict;
    return { rating, verdict, peelName, sizeName: sizeName(spot.faceFt) };
  }

  // ---- Riding -------------------------------------------------------------
  // Coordinates travel with the wave. s = meters along the crest (the curl chases you
  // in +s). y = meters up the face from the trough. In this frame the water itself
  // flows up the face at the wave speed c. The board slides through the water along
  // its heading th at speed q, so its motion over the face is (q cos th, c + q sin th).
  // To hold your height you must point downhill, and gravity pays you for it.

  function faceLen(r, s) {
    const d = s - r.sC;
    if (d >= 0) return r.Ymax * (0.5 + 0.5 * Math.exp(-d / r.Lsh));
    return r.Ymax * (0.85 + 0.15 * Math.exp(d / 1.5)) * clamp(1 + d / (2 * r.Lsh), 0.5, 1); // eases down behind the curl, no step
  }

  function slopeAt(r, d, u) {
    let prof;
    if (u <= -0.3) prof = 0;
    else if (u < 0) prof = 0.3 * (1 + u / 0.3);
    else prof = 0.3 + 0.7 * Math.pow(Math.min(u, 1), 1.2);
    const shoulder = 0.4 + 0.6 * Math.exp(-Math.max(d, 0) / r.Lsh);
    return r.Sbase * prof * shoulder;
  }

  function createRide(cond, hMult, d0, rand) {
    rand = rand || Math.random;
    const Hb = Math.max(0.2, cond.Hb * hMult);
    const c = Math.sqrt((G * Hb) / 0.78);
    const barrel = clamp((cond.hollow - 0.35) / 0.65, 0, 1);
    const r = {
      Hb, c,
      Vp: c * cond.peelRatio,
      k: 0.0675 / Hb, // drag. Bigger waves, bigger everything.
      Ymax: 2 * Hb, // face length, stretched a bit so there is room to play
      Lsh: 6 * Hb + 4, // how quickly the wall fades into shoulder
      hollow: cond.hollow, chop: cond.chop, sectiony: cond.sectiony,
      Sbase: (0.6 + 0.4 * cond.hollow) * (1 - 0.25 * cond.chop),
      B: barrel > 0 ? Hb * 3.5 * barrel + 1 : 0, // barrel length ahead of the curl
      len: cond.brk.rideMin + rand() * (cond.brk.rideMax - cond.brk.rideMin),
      sC: 0, s: d0, y: 0, q: c * 1.3, th: -0.85,
      t: 0, score: 0, dist: 0, barrelT: 0, inBarrel: false, turns: 0, maxSpeed: 0,
      lastTroughU: 1, prevVy: -1, over: null,
      sizeF: 0.6 + Hb * 0.5,
      ph1: rand() * 6.28, ph2: rand() * 6.28,
    };
    r.y = 0.78 * faceLen(r, r.s);
    return r;
  }

  // Standing up. A wave gives you a short stretch of its face to get to your feet on, and
  // you have to be moving when it arrives. x, y: where you are. speed: how fast you are
  // paddling toward the beach, m/s. Returns { ok, why, n, m, steep, u, need, lo, hi, quality }.
  // u is where on the face you are: 0 at its foot, 1 at the crest. A soft wave is forgiving
  // about when but wants real paddling. A steep one will take anybody, for about a second.
  const PADDLE_MAX = 2.2;
  function popUp(sim, x, y, clock, speed) {
    const sw = sim.sw1, ph = sw.w * (clock - sample(sw.T, x, y));
    const n = Math.round(ph / 6.2832), loc = ph - n * 6.2832; // loc < 0: the crest has not reached you yet
    const m = waveAt(sim, x, y, n), steep = m / Math.max(sample(sim.M, x, y), 0.02);
    const u = (loc + 1.3) / 1.3;
    const t = clamp((steep - 0.72) / 0.28, 0, 1); // 0 barely catchable, 1 about to throw
    const r = { ok: false, why: '', n, m, steep, u, need: 1.8 - 1.0 * t, lo: 0.25 + 0.25 * t, hi: 0.92 - 0.17 * t, quality: 0 };
    const fail = (why) => ((r.why = why), r);
    if (u < 0 || u > 1.6) return fail('flat'); // between waves
    const pr = sim.inp.pier;
    if (pr && Math.abs(x - pr.x) < 7 && y > pr.y0 && y < pr.y1 + 4) return fail('pier');
    if (steep > 1.06) return fail('broken');
    if (steep < 0.72) return fail('soft');
    if (m * sample(sw.Hs, x, y) < 0.25) return fail('small');
    if (u > 1.04) return fail('gone'); // the crest is past you
    // The ride is judged at the crest behind you, not under your board. So is this: if the crest
    // has already gone white, or is off the edge of the map, standing up would end at once.
    if (u >= r.lo && u <= r.hi) {
      const c = crestSnap(sim, n, clock, x, y, 12);
      if (!inMap(c[0], c[1])) return fail('edge');
      if (brkAt(sim, n, c[0], c[1]) > 1.0) return fail('broken');
    }
    if (u < r.lo) return fail('early');
    if (u > r.hi) return fail(t > 0.55 ? 'pitched' : 'late');
    if (speed < r.need) return fail('slow');
    const mid = (r.lo + r.hi) / 2, half = (r.hi - r.lo) / 2;
    r.quality = clamp(0.6 * (1 - Math.abs(u - mid) / half) + 0.4 * clamp((speed - r.need) / (PADDLE_MAX - r.need), 0, 1), 0, 1);
    r.ok = true;
    return r;
  }

  // inp: { up, down, stall }. Returns a list of events for the UI.
  function stepRide(r, dt, inp, rand) {
    rand = rand || Math.random;
    const ev = [];
    if (r.over) return ev;
    r.t += dt;

    const sect = 1 + r.sectiony * (0.6 * Math.sin(r.sC * 0.11 + r.ph1) + 0.4 * Math.sin(r.sC * 0.29 + r.ph2));
    r.sC += r.Vp * sect * dt;

    const turn = 2.8;
    if (r.world) {
      // a rail takes a moment to bite: the turn eases in and out rather than switching on
      r.turnV = (r.turnV || 0) + (((inp.up ? 1 : 0) - (inp.down ? 1 : 0)) * turn * 0.8 - (r.turnV || 0)) * Math.min(1, dt * 9);
      r.th += r.turnV * dt;
    } else {
      if (inp.up) r.th += turn * dt;
      if (inp.down) r.th -= turn * dt;
    }
    r.th += (rand() - 0.5) * 2 * r.chop * 0.9 * Math.sqrt(dt);
    r.th = clamp(r.th, -1.4, 1.25);

    let d = r.s - r.sC;
    let Y = faceLen(r, r.s);
    let u = r.y / Y;
    const S = slopeAt(r, d, u);
    // Dragging a hand slows you. It should not stop you dead. And chop slows everybody: a board
    // on a ploughed field of a sea never gets going, which is why nobody makes waves in a gale.
    const drag = r.k * (inp.stall ? (r.world ? 2.2 : 4) : 1) * (r.world ? 1 + 2.1 * r.chop : 1);
    // On the real wave, speed builds and bleeds at half the rate: same top speed for the same
    // line, but you feel it come on instead of being fired out of a gun.
    // Off the wave you are a person standing on a plank in flat water, and the plank stops. Out
    // on the flat in front there is no slope to feed you, and over the back there is none either:
    // both bleed speed fast. In front that is all it costs you, because the wave is coming and
    // will pick you up again. Over the back you have about a second to turn round and drop in.
    const flatF = r.world ? clamp(-u / 0.5, 0, 1) : 0, backF = r.world ? clamp((u - 1) / 0.25, 0, 1) : 0;
    r.q += (-G * S * (1 - backF) * Math.sin(r.th) - drag * r.q * r.q) * dt * (r.world ? 0.5 : 1);
    r.q *= Math.exp(-(0.9 * flatF + 1.6 * backF) * dt);
    r.q = Math.max(r.q, 0.3);

    const vs = r.q * Math.cos(r.th);
    // Water runs up the face and carries you with it. On the real wave that carrying fades out
    // near the top: the water there is going over, not up. So the wave no longer floats you off
    // the back on its own. To go over the top you have to point up it and mean it.
    const lift = r.world ? 1 - 0.85 * clamp((r.y / faceLen(r, r.s) - 0.72) / 0.25, 0, 1) : 1;
    const vy = r.c * lift + r.q * Math.sin(r.th);
    r.s += vs * dt;
    r.y += vy * dt;
    r.vs = vs;
    r.vy = vy;
    r.dist += vs * dt;
    r.score += vs * dt * 3 * r.sizeF;
    r.maxSpeed = Math.max(r.maxSpeed, r.q);

    d = r.s - r.sC;
    Y = faceLen(r, r.s);
    u = r.y / Y;
    r.u = u;
    r.d = d;

    // Turns: an apex high on the face, after a real trip to the bottom.
    if (r.prevVy > 0 && vy <= 0) {
      if (u > 0.7 && u - r.lastTroughU > 0.35 && r.q > 1.2 * r.c && !r.inBarrel) { // nobody snaps inside a tube
        const lip = u > 0.9;
        const pts = Math.round(150 * (r.q / r.c) * r.sizeF * (lip ? 1.5 : 1));
        r.score += pts;
        r.turns++;
        r.lastTroughU = 1;
        ev.push({ type: 'turn', label: lip ? 'Off the lip' : 'Snap', pts });
      }
    } else if (r.prevVy < 0 && vy >= 0) {
      r.lastTroughU = Math.min(r.lastTroughU, u);
    }
    r.prevVy = vy;

    const wasIn = r.inBarrel;
    // On the real wave the barrel is where the picture has one: the crest behind you is throwing
    // (the lip only reaches over a head from about 0.86 of breaking) and the curl is close.
    // (stepRideWorld works out r.roof: how far round the lip goes over where you are.) You are in
    // it as long as there is a roof, the wave is big enough to fit a person, and the foam has not
    // got you: right back to where the foam would. A little stickiness stops it flickering.
    // (A soft wave turns its lip over too, but in a curl too small to stand in: that is no barrel.)
    // The roof must also be most of the way to its full throw (0.7 of it to get in, half to stay),
    // because that is when the wall under it has been scooped out into somewhere to stand. And
    // behind the curl is not the tube. It is the foam ball, and it is about to have you.
    const thrown = r.roof / (1.5 + 2.5 * r.hollow);
    if (r.world) r.inBarrel = r.hollow >= 0.5 && r.Hb * (0.2 + 0.42 * r.hollow) * 1.35 >= 0.75 && r.roof >= (wasIn ? 1.5 : 1.9) && thrown >= (wasIn ? 0.5 : 0.7) && d >= -0.4 && u > 0.2 && u < 0.9;
    else r.inBarrel = r.B > 0 && d >= -0.5 && d <= r.B && u > 0.2 && u < 0.9;
    if (r.inBarrel) {
      r.barrelT += dt;
      // deeper pays more: three times as much right back by the foam as out at the mouth
      r.depth = r.world ? clamp(1 - d / Math.max(r.B, 1), 0, 1) * clamp(1 + d / 0.4, 0.3, 1) : 0.33;
      const pay = 400 * r.sizeF * (0.5 + 1.5 * r.depth) * dt;
      r.score += pay;
      r.tubePts = (wasIn || r.t - (r.tubeAt || 0) < 0.7 ? r.tubePts || 0 : 0) + pay; // what this one tube has paid
      r.tubeRun = (r.tubeRun || 0) + dt;
      r.tubeAt = r.t;
      if (!wasIn && r.t - (r.barrelSaid === undefined ? -9 : r.barrelSaid) > 2.5) {
        r.barrelSaid = r.t; // dipping in and out of one tube is one barrel, said once
        ev.push({ type: 'barrel' });
      }
    } else if (wasIn) {
      // Out of it. Out the front, with the wave still under you, is the whole point of going in.
      if (r.world && d > 0.5 && r.tubeRun > 1) {
        const pts = Math.round(250 * r.sizeF * Math.min(r.tubeRun, 4));
        r.score += pts;
        r.spat = (r.spat || 0) + 1;
        r.tubePts = 0; // made it: those points are safe
        ev.push({ type: 'spat', pts });
      }
      r.tubeRun = 0;
    }

    let reason = null;
    if (d < -(0.8 + 0.3 * r.Hb)) reason = 'foam';
    // (the lip has to have you for a third of a second: a twitch up the wall is not a wipeout)
    r.lipT = r.B > 0 && d >= 0 && d < r.B * 0.5 && u > 0.93 ? (r.lipT || 0) + dt : 0;
    if (!reason && r.lipT > (r.world ? 0.3 : 0)) reason = 'lip';
    r.backT = u > 1.08 ? (r.backT || 0) + dt : 0; // how long you have been over the top
    if (reason) { /* already decided */ } else if (r.world ? r.backT > 1.5 || u > 2.2 : u > 1.08) reason = 'kickout';
    else if (r.s >= r.len) reason = 'made';
    else if (r.y < -(r.world ? 10 : 3) * r.Ymax) reason = 'outran'; // on the real wave only if you somehow got a long way clear: the beach usually ends it first
    if (reason) {
      if (reason === 'made') r.score += 500 * r.sizeF;
      // eaten in the tube: half of what this tube paid goes back
      // (you are never killed inside the flag itself: the foam gets you just behind it, so this
      // looks back 0.7 s)
      if ((reason === 'foam' || reason === 'lip') && r.world && r.tubePts > 0 && r.t - (r.tubeAt || 0) < 0.7) r.score = Math.max(0, r.score - 0.5 * r.tubePts);
      r.score = Math.round(r.score);
      r.over = reason;
      ev.push({ type: 'end', reason });
    }
    return ev;
  }

  // ---- Riding the real wave ------------------------------------------------------------
  // The ride above happens on an idealised wave described by a handful of numbers. This wraps
  // it so those numbers are read, every step, off the simulated cove under the board: which
  // wave of the set you are on, where its crest is now, how big and how hollow it is right
  // here, and how far along the crest the whitewater has got. So the wave closes out where
  // the sim says it does, rocks are where the rocks are, and the beach is where it ends.
  const brkAt = (sim, n, x, y) => waveAt(sim, x, y, n) / Math.max(sample(sim.M, x, y), 0.02);
  // Looser than anywhere the lineup lets you sit, or a takeoff near the edge would end before it began.
  const inMap = (x, y) => x > GRID.X0 + 1.5 && x < GRID.X0 + GRID.LX - 1.5 && y > 2 && y < GRID.LY - 2;
  // Slide (x, y) along the direction of travel until it sits on the crest of wave n at time t.
  // Crests are contours of travel time. Returns [x, y, speed of the crest there].
  function crestSnap(sim, n, t, x, y, iters) {
    const T = sim.sw1.T, target = t - (6.2832 * n) / sim.sw1.w, D = 2.5;
    let g2 = 1;
    for (let k = 0; k < (iters || 3); k++) {
      const gx = (sample(T, x + D, y) - sample(T, x - D, y)) / (2 * D), gy = (sample(T, x, y + D) - sample(T, x, y - D)) / (2 * D);
      g2 = gx * gx + gy * gy;
      if (!(g2 > 1e-8)) break;
      const e = (target - sample(T, x, y)) / g2;
      x += clamp(e * gx, -6, 6);
      y += clamp(e * gy, -6, 6);
    }
    return [x, y, 1 / Math.sqrt(Math.max(g2, 1e-4))];
  }
  const sstep = (a, b, v) => { const q = clamp((v - a) / (b - a), 0, 1); return q * q * (3 - 2 * q); };
  // The lip, in one place, for the picture (lipAt in mapview.js) and for the rules.
  // crestBrk: how close to breaking the crest is, averaged a few meters each way along it. Over
  // a rock ledge it jumps from cell to cell, and a lip sized cell by cell is a row of shards.
  function crestBrk(sim, n, x, y, dx, dy) {
    return 0.4 * brkAt(sim, n, x, y) + 0.3 * brkAt(sim, n, x - dy * 3.5, y + dx * 3.5) + 0.3 * brkAt(sim, n, x + dy * 3.5, y - dx * 3.5);
  }
  // lipTurn: how far round the lip is thrown, in radians. Past about 1.9 it is over your head.
  const lipTurn = (brk, hollow) => sstep(0.78, 0.93, brk) * (1.5 + 2.5 * hollow) * (1 - sstep(1.1, 1.35, brk));
  // n: which wave. (x, y): where you stood up. t: the sim clock. u0: how far up the face (0 foot, 1 crest).
  function createRideWorld(sim, n, x, y, t, rand, u0) {
    let [cx, cy] = crestSnap(sim, n, t, x, y, 12); // the crest can be a long way behind you in deep water
    let dx = sample(sim.sw1.dx, cx, cy), dy = sample(sim.sw1.dy, cx, cy);
    const dn = Math.hypot(dx, dy) || 1;
    // go the way the wave is peeling: toward the side that has not broken yet
    const sign = brkAt(sim, n, cx - (dy / dn) * 6, cy + (dx / dn) * 6) <= brkAt(sim, n, cx + (dy / dn) * 6, cy - (dx / dn) * 6) ? 1 : -1;
    // if it is already crumbling right where you stood up, angle the takeoff out onto the shoulder
    for (let k = 0; k < 4 && brkAt(sim, n, cx, cy) > 0.95; k++) {
      cx += (-dy / dn) * sign * 2;
      cy += (dx / dn) * sign * 2;
      [cx, cy] = crestSnap(sim, n, t, cx, cy);
    }
    const cond = rideCondAt(sim, cx, cy, waveAt(sim, cx, cy, n), false);
    const r = createRide(cond, 1, 5, rand);
    Object.assign(r, { sim, n, cx, cy, sign, len: Infinity, Vp: 0, world: true, fade: 0, wx: x, wy: y, dirx: dx / dn, diry: dy / dn, ex: (-dy / dn) * sign, ey: (dx / dn) * sign, steep: cond.steep, faceW: 8 });
    // Where on the face are you? Measure it: how far ahead of the crest you are, against how
    // wide the face is drawn here. Then the first step leaves you where you already were.
    const [, , cT] = crestSnap(sim, n, t, cx, cy);
    const fw = 1.1 + (0.38 - 1.1) * sstep(0.45, 1.0, cond.steep);
    r.faceW = Math.min(25, ((fw + 0.1) / 6.2832) * cT * (6.2832 / sim.sw1.w));
    const ahead = (x - cx) * r.dirx + (y - cy) * r.diry;
    const u = clamp(1 - ahead / r.faceW, 0.3, 0.85);
    r.y = u * faceLen(r, r.s);
    r.u = u;
    r.wx = cx + r.dirx * (1 - u) * r.faceW;
    r.wy = cy + r.diry * (1 - u) * r.faceW;
    r.cover = 0;
    r.tube = 0;
    r.roof = 0;
    r.x0 = x; // where you stood up, so the picture can glide from there
    r.y0 = y;
    return r;
  }
  function stepRideWorld(r, dt, inp, rand, t) {
    if (r.over) return [];
    const sim = r.sim, finish = (reason, ev) => {
      if (reason === 'made' || reason === 'beach') r.score += 500 * r.sizeF;
      r.score = Math.round(r.score);
      r.over = reason;
      ev.push({ type: 'end', reason });
      return ev;
    };
    const [cx, cy, cT] = crestSnap(sim, r.n, t, r.cx, r.cy);
    // Rode it off the edge of the map. That only counts as making the wave if there was a ride.
    if (!inMap(cx, cy)) return finish(r.dist > 30 ? 'made' : 'faded', []);
    if (sample(sim.h, cx, cy) < 0.4) return finish('beach', []);
    const cond = rideCondAt(sim, cx, cy, waveAt(sim, cx, cy, r.n), false);
    let dx = sample(sim.sw1.dx, cx, cy), dy = sample(sim.sw1.dy, cx, cy);
    const dn = Math.hypot(dx, dy) || 1;
    dx /= dn;
    dy /= dn;
    const ex = -dy * r.sign, ey = dx * r.sign;
    // How far ahead of the curl are you? The wave is broken where brk > 1, so along the crest
    // the distance to that line is how far brk is short of 1 over how fast it changes.
    const brk = cond.steep, gb = (brkAt(sim, r.n, cx + ex * 5, cy + ey * 5) - brkAt(sim, r.n, cx - ex * 5, cy - ey * 5)) / 10;
    // Read off a 2.5 m grid by differences, this is jumpy, and everything hangs off it. Ease it.
    const dRaw = clamp((1 - brk) / Math.max(Math.abs(gb), 0.012), -12, 60);
    r.curl = r.curl === undefined ? dRaw : r.curl + (dRaw - r.curl) * Math.min(1, dt * 5);
    const d = r.curl;
    // the wave's vital statistics, eased toward what it is here
    const k = Math.min(1, dt * 4), Hb = Math.max(0.2, cond.Hb), barrel = clamp((cond.hollow - 0.35) / 0.65, 0, 1);
    r.Hb += (Hb - r.Hb) * k;
    r.hollow += (cond.hollow - r.hollow) * k;
    r.c = Math.sqrt((G * r.Hb) / 0.78);
    r.k = 0.0675 / r.Hb;
    r.Ymax = 2 * r.Hb;
    r.Lsh = 6 * r.Hb + 4;
    // Out on the fat shoulder there is not much hill left to slide down, so you slow, and the
    // pocket catches you up. (Near the pocket, where a ride is spent, this factor is 1.)
    r.Sbase = (0.6 + 0.4 * r.hollow) * (1 - 0.25 * r.chop) * (0.3 + 0.7 * sstep(0.4, 0.62, brk));
    r.B = barrel > 0 ? r.Hb * 1.5 * barrel + 0.5 : 0; // a tube is about as long as the wave is tall, and a bit
    r.sizeF = 0.6 + r.Hb * 0.5;
    r.sC = r.s - d;
    const ev = stepRide(r, dt, inp, rand);
    // along the crest by however far the board went, and ahead of the crest by however much face is left
    r.cx = cx + ex * r.vs * dt;
    r.cy = cy + ey * r.vs * dt;
    const fw = 1.1 + (0.38 - 1.1) * sstep(0.45, 1.0, brk);
    const fwNow = Math.min(25, ((fw + 0.1) / 6.2832) * cT * (6.2832 / sim.sw1.w)); // the cap is for the map's edge, where the field goes strange
    r.faceW += (fwNow - r.faceW) * Math.min(1, dt * 3);
    // Under the lip the top of the face is not yours: that is where the lip leaves from. So
    // there the rider is drawn lower on the wall, tucked in under it, and the lip comes over them.
    r.cover += (sstep(0.76, 0.9, brk) * (r.B > 0 ? 1 : 0.4) - r.cover) * Math.min(1, dt * 4);
    // In the barrel proper they stand on the floor of the hollow, a board's width out from the
    // back wall, with the lip going over their head.
    r.tube += ((r.inBarrel ? 1 : 0) - r.tube) * Math.min(1, dt * 5);
    const off = (1 - r.u * (1 - 0.42 * r.cover)) * r.faceW * (1 - r.tube) + (1.0 + (1 - r.u) * 0.6) * r.tube;
    r.wx = r.cx + dx * off;
    r.wy = r.cy + dy * off;
    Object.assign(r, { dirx: dx, diry: dy, ex, ey, steep: brk, roof: lipTurn(crestBrk(sim, r.n, cx, cy, dx, dy), r.hollow) });
    if (r.over) {
      // caught by the foam with the wave also breaking well ahead of you: that was a closeout
      if (r.over === 'foam' && brkAt(sim, r.n, cx + ex * 18, cy + ey * 18) > 1.02) {
        r.over = 'closeout';
        ev[ev.length - 1].reason = 'closeout';
      }
      return ev;
    }
    if (inMap(r.wx, r.wy)) {
      if (sample(sim.rock, r.wx, r.wy) > 0.3) return finish('rocks', ev);
      const pr = sim.inp.pier; // piles are rocks that somebody put there on purpose
      if (pr && Math.abs(r.wx - pr.x) < 2.8 && r.wy > pr.y0 && r.wy < pr.y1) return finish('pier', ev);
      if (sample(sim.h, r.wx, r.wy) < 0.35) return finish('beach', ev);
    }
    // Rolled into deep water and went fat. Not counted while the wave is still standing up under
    // an early takeoff: it has to have been steep once, or four seconds have to pass.
    r.woke = r.woke || brk >= 0.6; // (the summary reads this too: a wave that never stood up is not your fault)
    // And not counted while the wave is still breaking back along the line behind you: then you
    // have only run out ahead of the pocket, and it is on its way. Slow down and it arrives.
    let pocket = false;
    if (brk < 0.55) for (let b = 8; b <= 48 && !pocket; b += 8) pocket = inMap(cx - ex * b, cy - ey * b) && brkAt(sim, r.n, cx - ex * b, cy - ey * b) > 0.85 && sample(sim.h, cx - ex * b, cy - ey * b) > 0.4;
    r.ahead = pocket; // the HUD says so
    // (It has seven and a half seconds to arrive. A wave that leaves you waiting longer than
    // that on a flat shoulder has gone, whatever is happening back up the line.)
    r.fade = brk < 0.55 && (r.woke || r.t > 4) ? r.fade + dt * (pocket ? 0.2 : 1) : 0;
    if (r.fade > 1.5) return finish('faded', ev);
    return ev;
  }

  return {
    G, FT, GAM, GRID, SPOTS, PRESETS, FEATURE_DEFAULTS, clamp, sizeName, windName, shoreY, shoreSlope, shoreCliff, buildSim, sample, setMult, waveAt,
    currentAt, riverAt, rideCondAt, hollowOf, crestBrk, lipTurn, bestSpot, trialRides, sitSpot, autopilot, report, faceLen, slopeAt, createRide, stepRide, popUp, PADDLE_MAX, createRideWorld, stepRideWorld, crestSnap,
  };
});
