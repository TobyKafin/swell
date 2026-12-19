// Headless sanity check: simulate each preset, find the best peak, then let a
// simple autopilot ride a set wave there. Run: node test/model.test.js
const S = require('../model.js');

function seeded(seed) {
  let a = seed;
  return () => ((a = (a * 1664525 + 1013904223) >>> 0) / 4294967296);
}

function autopilot(r, target) {
  const Y = S.faceLen(r, r.s);
  const u = r.y / Y;
  const vy = r.c + r.q * Math.sin(r.th);
  const want = (target - u) * Y * 2.5;
  return { up: vy < want - 0.2, down: vy > want + 0.2, stall: false };
}

function run(cond, pilot, seed) {
  const rand = seeded(seed);
  const r = S.createRide(cond, 1, 5, rand);
  const dt = 1 / 60;
  while (!r.over && r.t < 180) S.stepRide(r, dt, pilot(r), rand);
  return r;
}

let failed = false;
for (const [name, inp] of Object.entries(S.PRESETS)) {
  const t0 = Date.now();
  const sim = S.buildSim(inp);
  const ms = Date.now() - t0;
  const c = S.bestSpot(sim);
  if (!c) {
    console.log(`${name.padEnd(8)} no rideable spot (sim ${ms}ms)`);
    continue;
  }
  const rep = S.report(sim, c);
  console.log(
    `${name.padEnd(8)} sim ${ms}ms  best peak (${c.x.toFixed(0)}, ${c.y.toFixed(0)}) depth ${c.h.toFixed(1)}m  face ${c.faceFt.toFixed(1)}ft ${c.breaker} ` +
      `hollow ${c.hollow.toFixed(2)} chop ${c.chop.toFixed(2)} peel ${c.peelRatio.toFixed(2)}c ${c.peelSign > 0 ? 'right' : 'left'} len ${c.len}m  rating ${rep.rating}`
  );
  for (const [label, pilot] of [
    ['high line', (r) => autopilot(r, 0.7)],
    ['mid line', (r) => autopilot(r, 0.5)],
    ['no hands', () => ({})],
  ]) {
    const outcomes = {};
    let pct = 0;
    for (let seed = 1; seed <= 20; seed++) {
      const r = run(c, pilot, seed);
      outcomes[r.over || 'timeout'] = (outcomes[r.over || 'timeout'] || 0) + 1;
      pct += Math.min(1, r.s / r.len) / 20;
      if (!Number.isFinite(r.q) || !Number.isFinite(r.y)) failed = true;
    }
    console.log(`   ${label.padEnd(10)} ${JSON.stringify(outcomes)} avg ${(pct * 100).toFixed(0)}% of wave`);
  }
}
if (failed) {
  console.error('NaN in physics');
  process.exit(1);
}
