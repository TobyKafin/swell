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
// seconds an autopilot ride at the best peak should last, on the real wave
const WANT = { hare: [8, 90], bigriver: [8, 90], arena: [8, 90], mendo: [10, 90], glassy: [8, 90], reef: [5, 90], cove: [6, 90], victory: [0, 6] };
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
      `hollow ${c.hollow.toFixed(2)} chop ${c.chop.toFixed(2)} peel ${c.peelRatio.toFixed(2)}c ${c.peelSign > 0 ? 'left' : 'right'} line ${c.len}m  rating ${rep.rating}`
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
  // The same, on the real wave: stand up at the best peak on each of the next twelve waves
  // that will have you, and ride what the cove actually does with it. This is the one that
  // counts: the breaks that are meant to be good must give a real ride, and the storm must not.
  {
    const q = S.trialRides(sim, c.x, c.y, 12, 1 / 60);
    console.log(`   real wave  ${JSON.stringify(q.out)} avg ${q.dist.toFixed(0)} m in ${q.secs.toFixed(1)} s over ${q.n} rides, ${q.tube.toFixed(1)} s in the barrel`);
    if (q.bad) failed = true;
    const need = WANT[name];
    if (need && (q.n < 6 || q.secs < need[0] || q.secs > need[1])) {
      console.error(`   ${name}: rides should last ${need[0]} to ${need[1]} s at the best peak`);
      failed = true;
    }
    // Point Arena is the barrel. A pilot who holds a line and never slows gets next to
    // none of it; one who drags a hand to let the curl catch up gets a few seconds and comes out.
    if (name === 'arena') {
      const hi = S.trialRides(sim, c.x, c.y, 12, 1 / 60, undefined, 99), st = S.trialRides(sim, c.x, c.y, 12, 1 / 60, undefined, 2.5, 0.7); // stalling from a high line
      console.log(`   barrel     never slowing ${hi.tube.toFixed(1)} s, stalling into it ${st.tube.toFixed(1)} s of a ${st.secs.toFixed(1)} s ride`);
      // Trimming low in the pocket gets barrelled too, as in life. A robot can hold that knife
      // edge; a person with slow hands is eaten there. It must not beat the stall.
      const lo = S.trialRides(sim, c.x, c.y, 12, 1 / 60, undefined, 99, 0.4);
      console.log(`              a low line, never slowing: ${lo.tube.toFixed(1)} s`);
      if (lo.tube > st.tube + 1) { console.error('   arena: the low line should not out-barrel stalling into it by much'); failed = true; }
      if (hi.tube > 1.5 || st.tube < 2 || st.tube > 8 || st.secs < 8) {
        console.error('   arena: the barrel should be earned (under 1.5 s without slowing, 2 to 8 s stalling, and made)');
        failed = true;
      }
    }
  }
}
// Popping up: at the best peak of the home break, sweep a few wave periods in small steps.
// Paddling flat out there must be a window to stand up in, between a quarter second and
// three seconds long. Sitting still there must be none unless the wave is about to throw.
{
  const sim = S.buildSim(JSON.parse(JSON.stringify(S.PRESETS.mendo)));
  const c = S.bestSpot(sim), dt = 0.02, span = sim.inp.period * 6;
  let fast = 0, still = 0, best = 0, whys = {};
  for (let k = 0, run = 0, runS = 0; k * dt < span; k++) {
    const a = S.popUp(sim, c.x, c.y, 40 + k * dt, S.PADDLE_MAX), b = S.popUp(sim, c.x, c.y, 40 + k * dt, 0);
    whys[a.ok ? 'ok' : a.why] = (whys[a.ok ? 'ok' : a.why] || 0) + 1;
    run = a.ok ? run + dt : 0;
    runS = b.ok ? runS + dt : 0;
    fast = Math.max(fast, run);
    still = Math.max(still, runS);
    best = Math.max(best, a.quality);
  }
  console.log(`pop-up   at the home peak: window ${fast.toFixed(2)}s paddling flat out, ${still.toFixed(2)}s sitting still, best quality ${best.toFixed(2)}  ${JSON.stringify(whys)}`);
  if (!(fast > 0.25 && fast < 3) || still >= fast || best < 0.8) {
    console.error('pop-up window is wrong');
    failed = true;
  }
}
if (failed) {
  console.error('physics or pop-up check failed');
  process.exit(1);
}
