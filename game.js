// Swell game: controls, the lineup, and the HUD.
// Physics and the swell simulation live in model.js. The map is painted by
// mapview.js, the ride included. The 2D canvas here sits on top
// and only carries handles, markers, the score and messages.
import './model.js';
import { createMapView } from './mapview.js';

(function () {
  'use strict';
  const S = window.Swell;
  const clamp = S.clamp;
  const GRID = S.GRID;
  const $ = (id) => document.getElementById(id);
  const canvas = $('view');
  const ctx = canvas.getContext('2d');
  const mapView = createMapView($('viewmap'));
  const params = new URLSearchParams(window.location.search);
  const AUTO = params.has('auto'); // debug: skip the lineup and let an autopilot surf

  let W = 800, H = 600;
  // map: world meters (x along the beach, y out to sea) to canvas pixels, through the 3D camera
  const PJ = (x, y) => mapView.project(x, y, 0);
  function resize() {
    const r = canvas.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    W = Math.max(320, r.width);
    H = Math.max(240, r.height);
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    mapView.resize(W, H);
  }
  window.addEventListener('resize', resize);

  // ---- Inputs ----------------------------------------------------------------
  const clone = (o) => JSON.parse(JSON.stringify(o));
  let inputs = clone(S.PRESETS.hare);
  try {
    const saved = JSON.parse(window.localStorage.getItem('swell.inputs') || 'null');
    if (saved && Array.isArray(saved.shore) && saved.shore.length >= 3 && typeof saved.shore[0] === 'object' && Array.isArray(saved.features)) {
      // a saved coast is whole: it must not pick up the default coast's creek, sand flat or camera
      for (const k of ['river', 'flat', 'bridge', 'pier', 'view', 'home', 'deepEdge']) if (!(k in saved)) delete inputs[k];
      inputs = Object.assign(inputs, saved);
    }
  } catch (e) { /* no saved coast. fine. */ }
  if (params.get('preset') && S.PRESETS[params.get('preset')]) inputs = clone(S.PRESETS[params.get('preset')]);
  if (params.get('inputs')) Object.assign(inputs, JSON.parse(params.get('inputs'))); // debug: override anything, as JSON

  const side = (d) => (d === 0 ? 'straight in' : Math.abs(d) + '° from the ' + (d > 0 ? 'left' : 'right'));
  const FIELDS = [
    ['swell', 'swellFt', (v) => v.toFixed(1) + ' ft'],
    ['period', 'period', (v) => v.toFixed(1) + ' s'],
    ['dir', 'dirDeg', side],
    ['group', 'group', (v) => (v < 0.25 ? 'steady' : v < 0.6 ? 'some sets' : v < 0.85 ? 'clear sets' : 'feast or famine')],
    ['swell2', 'swell2Ft', (v) => (v < 0.1 ? 'off' : v.toFixed(1) + ' ft')],
    ['period2', 'period2', (v) => v.toFixed(1) + ' s'],
    ['dir2', 'dir2Deg', side],
    ['wind', 'windKt', (v) => v + ' kt'],
    ['windDir', 'windDeg', (v) => S.windName(99, v)],
    ['tide', 'tide', (t) => (t < -0.6 ? 'low' : t < -0.2 ? 'lowish' : t <= 0.2 ? 'mid' : t <= 0.6 ? 'highish' : 'high')],
    ['fog', 'fog', (v) => (v < 0.05 ? 'clear' : v < 0.35 ? 'hazy' : v < 0.7 ? 'foggy' : 'socked in')],
    ['slope', 'slope', (v) => v.toFixed(1) + ' %'],
    ['barH', 'barH', (v) => (v < 0.05 ? 'none' : v.toFixed(1) + ' m')],
    ['barD', 'barD', (v) => v + ' m out'],
    ['barGap', 'barGap', (v) => v + ' m'],
  ];

  let sim = null, spot = null, rep = null, dirty = true;

  function stars(r) {
    let s = '';
    for (let i = 1; i <= 5; i++) s += r >= i ? '★' : r >= i - 0.5 ? '⯪' : '☆';
    return s;
  }
  function syncControls() {
    if (typeof inputs.fog !== 'number') inputs.fog = 0; // presets and old saved coasts are clear unless they say otherwise
    for (const [id, key, fmt] of FIELDS) {
      $(id).value = inputs[key];
      $(id + 'Val').textContent = fmt(inputs[key]);
    }
  }
  let activePreset = null; // { b: the button, js: the inputs it produced }
  // Undo for the beach. The coast is the things shaping changes: shore points, features, and the
  // seabed sliders. Each recompute compares it with the last one seen. A change is one step once
  // it has settled: a whole drag is one step, and so is a run of slider or wheel ticks.
  const COAST_KEYS = ['shore', 'features', 'slope', 'barH', 'barD', 'barGap'];
  const coastOf = () => JSON.stringify(COAST_KEYS.map((k) => inputs[k]));
  let undoStack = [], coastWas = null, undoFrom = null, undoTimer = 0;
  function undoButton() {
    const b = $('undoBeach');
    if (b) {
      b.disabled = !undoStack.length && undoFrom === null;
      b.textContent = undoStack.length + (undoFrom === null ? 0 : 1) ? 'Undo (' + (undoStack.length + (undoFrom === null ? 0 : 1)) + ')' : 'Undo';
    }
  }
  function settleUndo() {
    clearTimeout(undoTimer);
    if (mouse.drag) return void (undoTimer = setTimeout(settleUndo, 250)); // not while something is being dragged
    if (undoFrom !== null && undoFrom !== coastWas) undoStack.push(undoFrom);
    if (undoStack.length > 100) undoStack.shift();
    undoFrom = null;
    undoButton();
  }
  function noteCoast() {
    const now = coastOf();
    if (coastWas !== null && now !== coastWas) {
      if (undoFrom === null) undoFrom = coastWas;
      clearTimeout(undoTimer);
      undoTimer = setTimeout(settleUndo, 400);
    }
    coastWas = now;
    undoButton();
  }
  function forgetUndo() { // a new coast: nothing to go back to
    clearTimeout(undoTimer);
    undoStack = [];
    undoFrom = null;
    coastWas = coastOf();
    undoButton();
  }
  function undoBeach() {
    clearTimeout(undoTimer);
    const to = undoFrom !== null ? undoFrom : undoStack.pop();
    undoFrom = null;
    if (to === undefined || to === null) return say('Nothing to undo.');
    const vals = JSON.parse(to);
    COAST_KEYS.forEach((k, i) => (vals[i] === null || vals[i] === undefined ? delete inputs[k] : (inputs[k] = vals[i])));
    coastWas = to; // so putting it back is not itself an edit
    sel = null;
    mouse.drag = null;
    renderInspector();
    syncControls();
    recompute();
    placeMe();
  }
  function recompute() {
    dirty = false;
    noteCoast();
    sim = S.buildSim(inputs);
    spot = S.bestSpot(sim);
    rep = S.report(sim, spot);
    mapView.setSim(sim);
    $('rStars').textContent = stars(rep.rating);
    if (spot) {
      $('rFace').textContent = spot.faceFt.toFixed(1) + ' ft, ' + rep.sizeName;
      $('rBreaker').textContent = spot.breaker + (spot.hollow > 0.6 ? ', hollow' : spot.hollow < 0.2 ? ', soft' : '') + ' in ' + spot.h.toFixed(1) + ' m of water';
      $('rPeel').textContent = rep.peelName + ', ' + (spot.peelSign > 0 ? 'lefts' : 'rights') + ' (' + spot.alphaDeg.toFixed(0) + '° peel, ' + (spot.ride && spot.ride.n ? Math.round(spot.ride.dist) + ' m rides)' : Math.round(spot.len) + ' m)');
    } else {
      $('rFace').textContent = 'nothing breaking';
      $('rBreaker').textContent = '';
      $('rPeel').textContent = '';
    }
    $('rWind').textContent =
      sim.windName === 'calm' ? 'calm, glassy' : inputs.windKt + ' kt ' + sim.windName + (sim.chop > 0.5 ? ', blown out' : sim.chop > 0.25 ? ', bumpy' : ', clean');
    $('rSets').textContent = 'about ' + Math.round(sim.N1) + ' waves a cycle, ' + inputs.period + ' s apart';
    $('rVerdict').textContent = rep.verdict;
    const js = JSON.stringify(inputs);
    if (activePreset && activePreset.js === null) activePreset.js = js;
    document.querySelectorAll('[data-preset], [data-mine]').forEach((b) => b.classList.toggle('on', !!activePreset && activePreset.b === b && activePreset.js === js));
    if (!AUTO)
      try {
        window.localStorage.setItem('swell.inputs', js);
      } catch (e) { /* fine */ }
    if (S.sample(sim.h, me.x, me.y) < 0.5) placeMe();
  }

  for (const [id, key, fmt] of FIELDS) {
    $(id).addEventListener('input', () => {
      inputs[key] = parseFloat($(id).value);
      $(id + 'Val').textContent = fmt(inputs[key]);
      if (key === 'slope') {
        // the main slider sets every stretch of shore at once
        for (const p of inputs.shore) p.slope = inputs.slope;
        renderInspector();
      }
      dirty = true;
    });
    $(id).addEventListener('change', () => $(id).blur());
  }
  // Pick a preset: one of the built-in ones by name, or one of the player's own (saved).
  function pickPreset(b, name, saved) {
      // Not mid-ride: the ride is on the old sea, and the picture would be of the new one.
      if (mode !== 'lineup') return b.blur();
      rideSign = 0; // a new sea: forget which way the last ride peeled
      activePreset = name === 'dice' ? null : { b, js: null };
      if (name === 'dice') {
        const R = Math.random;
        Object.assign(inputs, {
          swellFt: Math.round((1 + R() * R() * 11) * 2) / 2,
          period: Math.round(6 + R() * 13),
          dirDeg: Math.round((R() - 0.5) * 60),
          group: Math.round(R() * 10) / 10,
          swell2Ft: R() < 0.5 ? 0 : Math.round(R() * 8) / 2,
          period2: Math.round(5 + R() * 8),
          dir2Deg: Math.round((R() - 0.5) * 70),
          windKt: Math.round(R() * R() * 30),
          windDeg: Math.round((R() * 180) / 5) * 5,
          tide: Math.round((R() * 2 - 1) * 10) / 10,
        });
      } else {
        const had = !!inputs.view;
        inputs = clone(saved || S.PRESETS[name]);
        sel = null;
        // A coast can say where the camera should stand for it. Leaving such a coast puts the
        // camera back where the player keeps it.
        if (!editMode && (inputs.view || had)) {
          camAnim = null;
          Object.assign(cam, CAM0, inputs.view || {}, { flip: cam.flip });
          showCam(false);
        }
      }
      renderInspector();
      syncControls();
      recompute();
      forgetUndo();
      placeMe();
      b.blur();
  }
  document.querySelectorAll('[data-preset]').forEach((b) => b.addEventListener('click', () => pickPreset(b, b.getAttribute('data-preset'))));

  // ---- The player's own beaches -------------------------------------------------------
  // Shape a beach, give it a name, and it becomes a preset of your own: the coast and the day
  // both (swell, wind, tide, fog), kept in this browser. Saving under a name you already used
  // replaces that one. Deleting takes two clicks.
  const MINE_KEY = 'swell.myBeaches';
  let mine = [];
  try {
    const m = JSON.parse(window.localStorage.getItem(MINE_KEY) || '[]');
    if (Array.isArray(m)) mine = m.filter((x) => x && typeof x.name === 'string' && x.inputs && Array.isArray(x.inputs.shore));
  } catch (e) { /* fine */ }
  const keepMine = () => {
    try {
      window.localStorage.setItem(MINE_KEY, JSON.stringify(mine));
      return true;
    } catch (e) {
      say('Could not save: this browser will not keep it.');
      return false;
    }
  };
  function renderMine() {
    const box = $('myBeaches');
    const lit = activePreset && activePreset.b && activePreset.b.hasAttribute('data-mine') ? activePreset.b.textContent : null;
    box.textContent = '';
    $('myBeachesWrap').hidden = !mine.length;
    mine.forEach((m, i) => {
      const row = document.createElement('div');
      row.className = 'mineRow';
      const b = document.createElement('button');
      b.textContent = m.name;
      b.setAttribute('data-mine', '');
      b.title = 'Your beach, saved in this browser';
      b.addEventListener('click', () => pickPreset(b, null, m.inputs));
      const x = document.createElement('button');
      x.className = 'del';
      x.textContent = '×';
      x.title = 'Delete ' + m.name;
      let armed = 0;
      x.addEventListener('click', () => {
        if (!armed) {
          // the first click asks, the second deletes
          x.textContent = 'Delete?';
          x.classList.add('armed');
          armed = window.setTimeout(() => { armed = 0; x.textContent = '×'; x.classList.remove('armed'); }, 3000);
          return;
        }
        window.clearTimeout(armed);
        mine.splice(i, 1);
        keepMine();
        renderMine();
        say('Deleted ' + m.name + '.');
      });
      if (lit === m.name && activePreset) activePreset.b = b;
      const ln = document.createElement('button');
      ln.className = 'link';
      ln.textContent = 'Link';
      ln.title = 'Copy a link to ' + m.name + ' to send a friend';
      ln.addEventListener('click', () => { copyLink(m); ln.blur(); });
      row.append(b, ln, x);
      box.append(row);
    });
  }
  function saveBeach() {
    let name = $('beachName').value.trim().replace(/\s+/g, ' ').slice(0, 28);
    if (!name) {
      let n = 1;
      while (mine.some((m) => m.name === 'My beach ' + n)) n++;
      name = 'My beach ' + n;
    }
    const was = mine.findIndex((m) => m.name.toLowerCase() === name.toLowerCase());
    const entry = { name, inputs: clone(inputs) };
    if (was >= 0) mine[was] = entry;
    else mine.push(entry);
    if (!keepMine()) return;
    renderMine();
    // what is on screen now is that preset: light its button
    const nb = [...document.querySelectorAll('#myBeaches [data-mine]')].find((b) => b.textContent === name);
    if (nb) {
      activePreset = { b: nb, js: JSON.stringify(inputs) };
      document.querySelectorAll('[data-preset], [data-mine]').forEach((b) => b.classList.toggle('on', b === nb));
    }
    $('beachName').value = '';
    $('beachName').blur();
    say(was >= 0 ? 'Saved over ' + name + '.' : 'Saved ' + name + '. It is under Your beaches, on the left.');
  }
  $('saveBeach').addEventListener('click', () => { saveBeach(); $('saveBeach').blur(); });
  $('beachName').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); saveBeach(); }
  });
  renderMine();

  // ---- Sharing a beach by link ----------------------------------------------------------
  // The whole beach rides in the address, after a #, squeezed with the browser's own deflate
  // and written in letters a link can carry: https://.../swell/#beach=z<...>. Nothing goes to
  // any server (the part after a # never leaves the browser). Opening such a link loads the
  // beach and adds it to Your beaches.
  //   A link can come from anyone, so everything in it is checked: known settings only, every
  // number finite and inside the range the game can draw, every list a sane length.
  const b64u = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  async function squeeze(data, way) {
    const stream = new Blob([data]).stream().pipeThrough(way === 'in' ? new CompressionStream('deflate-raw') : new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  async function linkFor(m) {
    const js = JSON.stringify({ name: m.name, inputs: m.inputs });
    let tail;
    try {
      tail = 'z' + b64u(await squeeze(js, 'in'));
    } catch (e) {
      tail = 'j' + b64u(new TextEncoder().encode(js)); // no deflate in this browser: longer, still works
    }
    return window.location.origin + window.location.pathname + '#beach=' + tail;
  }
  async function copyLink(m) {
    const url = await linkFor(m);
    try {
      await navigator.clipboard.writeText(url);
    } catch (e) {
      const t = document.createElement('textarea');
      t.value = url;
      document.body.append(t);
      t.select();
      const ok = document.execCommand && document.execCommand('copy');
      t.remove();
      if (!ok) return say('Could not copy the link in this browser.');
    }
    say('Link to ' + m.name + ' copied. Send it to a friend: it opens the game on this beach.');
  }
  const num = (v, lo, hi) => (typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : null);
  // Rebuild a beach from what a link carried, keeping only what checks out. null if it is not a beach.
  function cleanBeach(raw) {
    if (!raw || typeof raw !== 'object' || !raw.inputs || typeof raw.inputs !== 'object') return null;
    const I = raw.inputs, out = {};
    const DAY = { swellFt: [0.5, 15], period: [5, 20], dirDeg: [-40, 40], group: [0, 1], swell2Ft: [0, 8], period2: [5, 16], dir2Deg: [-40, 40], windKt: [0, 35], windDeg: [0, 180], tide: [-1, 1], fog: [0, 1], slope: [1, 12], barH: [0, 2.5], barD: [30, 140], barGap: [60, 260] };
    const base = S.PRESETS.hare;
    for (const k in DAY) {
      const v = num(I[k], DAY[k][0], DAY[k][1]);
      out[k] = v === null ? base[k] : v;
    }
    const W = 1000; // positions: generous, but finite
    if (!Array.isArray(I.shore) || I.shore.length < 3 || I.shore.length > 150) return null;
    out.shore = [];
    for (const q of I.shore) {
      if (!q || num(q.x, -W, W) === null || num(q.y, -W, W) === null) return null;
      const pt = { x: num(q.x, GRID.X0, GRID.X0 + GRID.LX), y: num(q.y, 0, GRID.LY), slope: num(q.slope, 1, 12) || out.slope };
      if (q.cliff === true) pt.cliff = true;
      out.shore.push(pt);
    }
    out.shore.sort((a, b) => a.x - b.x);
    out.features = [];
    for (const f of Array.isArray(I.features) ? I.features.slice(0, 80) : []) {
      if (!f || !S.FEATURE_DEFAULTS[f.type] || num(f.x, -W, W) === null || num(f.y, -W, W) === null) continue;
      const d = S.FEATURE_DEFAULTS[f.type], o = { type: f.type, x: num(f.x, -W, W), y: num(f.y, -W, W) };
      for (const k of ['r', 'w']) o[k] = num(f[k], 2, 200) || d[k];
      o.ang = num(f.ang, -360, 360) || 0;
      if (f.type === 'rocks') o.hgt = num(f.hgt, 0.2, 20) || d.hgt;
      else o.depth = num(f.depth, 0.1, 20) || d.depth;
      out.features.push(o);
    }
    const pts = (a, n, each) => (Array.isArray(a) && a.length >= 2 && a.length <= n && a.every((q) => Array.isArray(q) && q.length === each && q.every((v) => num(v, -W, W) !== null)) ? a.map((q) => q.map((v) => num(v, -W, W))) : null);
    if (I.flat && pts(I.flat.poly, 80, 2)) out.flat = { poly: pts(I.flat.poly, 80, 2) };
    if (I.river && pts(I.river.pts, 40, 4)) out.river = { pts: pts(I.river.pts, 40, 4), flow: num(I.river.flow, 0, 3) || 0 };
    const obj = (o, keys, lo, hi) => (o && typeof o === 'object' && keys.every((k) => num(o[k], lo, hi) !== null) ? Object.fromEntries(keys.map((k) => [k, num(o[k], lo, hi)])) : null);
    const br = obj(I.bridge, ['x0', 'y0', 'x1', 'y1', 'h'], -W, W);
    if (br) out.bridge = br;
    const pr = obj(I.pier, ['x', 'y0', 'y1'], -W, W);
    if (pr) out.pier = pr;
    const hm = obj(I.home, ['x', 'y', 'r'], -W, W);
    if (hm) out.home = hm;
    const vw = obj(I.view, ['px', 'py', 'ph', 'tilt', 'yaw'], -W, W);
    if (vw) out.view = Object.assign(vw, { follow: false });
    if (I.deepEdge === true) out.deepEdge = true;
    const name = (typeof raw.name === 'string' ? raw.name : '').replace(/[\u0000-\u001f]/g, '').trim().replace(/\s+/g, ' ').slice(0, 28) || "A friend's beach";
    return { name, inputs: out };
  }
  async function openLinked() {
    const h = window.location.hash;
    if (!h.startsWith('#beach=')) return;
    window.history.replaceState(null, '', window.location.pathname + window.location.search); // once loaded, a reload should not load it again
    let m = null;
    try {
      const tail = h.slice(7);
      const bytes = unb64u(tail.slice(1));
      const js = new TextDecoder().decode(tail[0] === 'z' ? await squeeze(bytes, 'out') : bytes);
      if (js.length > 200000) throw new Error('too big');
      m = cleanBeach(JSON.parse(js));
    } catch (e) {
      m = null;
    }
    if (!m) return say('That link did not hold a beach the game could read. It may have been cut short.');
    // Into Your beaches. The same beach again is not a second copy; a different one with a name
    // already taken gets a number, so a link never overwrites a beach of yours.
    const same = mine.find((x) => JSON.stringify(x.inputs) === JSON.stringify(m.inputs));
    if (same) m = same;
    else {
      let name = m.name, n = 2;
      while (mine.some((x) => x.name.toLowerCase() === name.toLowerCase())) name = m.name.slice(0, 24) + ' (' + n++ + ')';
      m.name = name;
      mine.push(m);
      keepMine();
      renderMine();
    }
    const nb = [...document.querySelectorAll('#myBeaches [data-mine]')].find((b) => b.textContent === m.name);
    if (nb) pickPreset(nb, null, m.inputs);
    say('Opened ' + m.name + ', a shared beach. It is under Your beaches now.');
  }

  // ---- Keys --------------------------------------------------------------------
  const keys = {};
  // Leave the window with a key down and the key-up never arrives. So let go of everything.
  const dropKeys = () => { for (const k in keys) delete keys[k]; };
  window.addEventListener('blur', dropKeys);
  document.addEventListener('visibilitychange', dropKeys);
  // How to play: a card over the map on a first visit, and whenever H is pressed.
  function showHelp(on) {
    $('help').hidden = !on;
    if (!on) {
      try { window.localStorage.setItem('swell.seenHelp', '1'); } catch (e) { /* fine */ }
    }
  }
  $('helpGo').addEventListener('click', () => { showHelp(false); $('helpGo').blur(); });
  try {
    // (not when the address carries debug settings: those are for screenshots)
    if (!window.localStorage.getItem('swell.seenHelp') && ![...params.keys()].length) showHelp(true);
  } catch (e) { /* fine */ }
  const CAM_KEYS = ['q', 'e', 'shift'];
  const GAME_KEYS = [' ', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'w', 'a', 's', 'd'];
  window.addEventListener('keydown', (e) => {
    const k = (e.key || '').toLowerCase();
    if (e.target && e.target.tagName === 'INPUT' && e.target.type === 'text') {
      // typing a name: the letters are letters, not W A S D
      if (k === 'escape') e.target.blur();
      return;
    }
    if (k === 'z' && (e.metaKey || e.ctrlKey) && !e.shiftKey && !/^(INPUT|TEXTAREA|SELECT)$/.test((e.target && e.target.tagName) || '')) {
      e.preventDefault();
      undoBeach();
      return;
    }
    if ((k === 'delete' || k === 'backspace') && sel && mode === 'lineup') {
      e.preventDefault();
      removeSel();
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return; // leave browser shortcuts alone
    if (mode === 'lineup' && (k === 'c' || (k === 'escape' && camMode))) {
      e.preventDefault();
      return setCamMode(k === 'c' ? !camMode : false);
    }
    if (k === 'h' && !/^(INPUT|TEXTAREA|SELECT)$/.test((e.target && e.target.tagName) || '')) return showHelp($('help').hidden);
    if (!$('help').hidden) {
      if (k === 'escape' || k === 'enter' || k === ' ') { e.preventDefault(); showHelp(false); }
      return; // the card is up: keys are not for the game
    }
    if (mode === 'lineup' && k === 'f') {
      e.preventDefault();
      return setSurfView(!surfView);
    }
    if (k === 'g' && (surfView || mode === 'ride')) {
      // goofy or regular: which foot goes forward
      goofy = !goofy;
      mapView.setStance(goofy);
      try {
        window.localStorage.setItem('swell.goofy', goofy ? '1' : '0');
      } catch (err) { /* fine */ }
      return;
    }
    if (mode === 'lineup' && !camMode && k === 'e') {
      e.preventDefault();
      return setEdit(!editMode);
    }
    if (k === 'escape' && editMode) return setEdit(false);
    if (k === 'escape' && surfView) return setSurfView(false);
    if (GAME_KEYS.indexOf(k) < 0 && !(camMode && CAM_KEYS.indexOf(k) >= 0) && !(surfView && k === 'q')) return;
    e.preventDefault();
    const act = document.activeElement;
    if (act && act !== document.body && act.blur) act.blur();
    if (!keys[k] && k === ' ' && !camMode) onSpace();
    keys[k] = true;
  });
  window.addEventListener('keyup', (e) => {
    keys[(e.key || '').toLowerCase()] = false;
  });
  const kUp = () => keys.arrowup || keys.w;
  const kDown = () => keys.arrowdown || keys.s;
  const kLeft = () => keys.arrowleft || keys.a;
  const kRight = () => keys.arrowright || keys.d;

  // ---- Session -------------------------------------------------------------------
  let best = 0;
  try {
    best = parseInt(window.localStorage.getItem('swell.best') || '0', 10) || 0;
  } catch (e) { /* private mode. fine. */ }
  const session = { score: 0, waves: 0, wipeouts: 0 };
  let mode = 'lineup'; // lineup | ride | wipeout | summary
  let ride = null, rideSign = 0, fx = null, summary = null, wipeT = 0;
  let clock = 0;

  // ---- Lineup ----------------------------------------------------------------------
  const me = { x: 0, y: 150, push: 0, px: 0, py: 0, lastN: null, heading: Math.PI / 2, paddling: false, v: 0, vb: 0, turnV: 0 };
  let msg = '', msgT = 0;
  const say = (t) => {
    msg = t;
    msgT = 2.8;
  };
  function placeMe() {
    if (spot) {
      // at the peak, or a few meters along the wave's path from it: wherever the most waves can be caught
      [me.x, me.y] = S.sitSpot(sim, spot.x, spot.y);
    } else {
      me.x = 0;
      me.y = 200;
    }
    me.lastN = null;
  }

  // The next few waves that will pass under a point: how big, and whether they will
  // have broken by the time they get there.
  function forecast(x, y, count) {
    const T1 = S.sample(sim.sw1.T, x, y), Hs = S.sample(sim.sw1.Hs, x, y), M = Math.max(S.sample(sim.M, x, y), 0.02);
    const turns = (sim.sw1.w * (clock - T1)) / 6.2832;
    const n0 = Math.ceil(turns);
    const out = [];
    for (let k = 0; k < count; k++) {
      const m = S.waveAt(sim, x, y, n0 + k);
      out.push({ n: n0 + k, m, ft: (m * Hs) / S.FT, steep: m / M, eta: ((n0 + k - turns) * 6.2832) / sim.sw1.w });
    }
    return { turns, waves: out };
  }

  // How high the water stands at a spot right now. Mirrors wave() in mapview.js, roughly.
  // How tall the water stands at a point. The same shape the map shader draws, wall, foam heap,
  // barrel and all, or the surfer floats in mid-air or sinks.
  let goofy = true; // right foot forward, as the owner rides. G swaps it.
  try {
    goofy = window.localStorage.getItem('swell.goofy') !== '0';
  } catch (err) { /* fine */ }
  if (params.get('stance')) goofy = params.get('stance') !== 'regular';
  mapView.setStance(goofy);
  let tubeNow = 0; // how hollow the shader is drawing barrels right now
  const nearView = () => surfView || (mode !== 'lineup' && !!ride);
  function waterLift(x, y) {
    const a = sim.sw1, ph = a.w * (clock - S.sample(a.T, x, y));
    const n = Math.round(ph / 6.2832), loc = ph - n * 6.2832;
    const m = S.waveAt(sim, x, y, n);
    let brk = m / Math.max(S.sample(sim.M, x, y), 0.02), tube = 0, xm = 0;
    const ss = (lo, hi, v) => { const t = clamp((v - lo) / (hi - lo), 0, 1); return t * t * (3 - 2 * t); };
    const h = S.sample(sim.h, x, y);
    if (nearView() && loc < 0 && loc > -1.5 && h > 0.3) {
      // down at water level the face is judged by its crest: see wave() in mapview.js
      const D = GRID.DX, gx = (S.sample(a.T, x + D, y) - S.sample(a.T, x - D, y)) / (2 * D), gy = (S.sample(a.T, x, y + D) - S.sample(a.T, x, y - D)) / (2 * D);
      const gl = Math.hypot(gx, gy);
      if (gl > 0.02 && gl < 1.2) {
        xm = -loc / (a.w * gl);
        brk = m / Math.max(S.sample(sim.M, x - (gx / gl) * xm, y - (gy / gl) * xm), 0.02);
        tube = tubeNow * ss(0.78, 0.93, brk) * (1 - ss(1.0, 1.15, brk));
      }
    }
    const wall = ss(0.45, 1.0, brk) * (1 - ss(1.05, 1.3, brk));
    let crest = Math.pow(0.5 + 0.5 * Math.cos(loc), (1.3 + 5.7 * clamp(brk, 0, 1)) * (loc < 0 ? 1 + 8 * wall : 1));
    if (tube > 0) crest += ((xm < 0.35 ? 1 - 0.58 * (xm / 0.35) : 0.42 * Math.exp(-(xm - 0.35) / 1.6)) - crest) * tube;
    const pitch = ss(0.3, 0.98, brk) * (1 - ss(1.02, 1.3, brk)) * ss(0.4, 1.0, h);
    // Broken water is a heap of lumps piled on top of the wave. The shader builds it from noise.
    // Here it is taken as most of its full height, so a board in the whitewater rides on the
    // heap and not inside it.
    const nv = nearView() ? 0.05 : 0; // from the water the white starts a touch later, as in the shader
    const broken = ss(0.96 + nv, 1.04 + nv, brk), band = ss(-0.65, -0.3, loc) * (1 - ss(0.3, 2.2, loc));
    const A = m * S.sample(a.HsShow, x, y);
    // the second swell rides on top, as it does in the shader
    const b = sim.sw2, two = b ? S.sample(b.HsShow, x, y) * 0.35 * Math.cos(b.w * (clock - S.sample(b.T, x, y))) * ss(0.5, 3.0, h) : 0;
    return (A * crest * (1 - 0.45 * broken) * (1 + 0.3 * pitch) + broken * band * A * 0.8 * 0.8 + two) * ss(0, 0.35, h);
  }
  function stepLineup(dt) {
    const sp = surfView ? 2 : 4.5; // from above you get about quickly. In the water you are a person on a board.
    // W is always "up the screen", whichever way the camera is turned
    let kx = (kRight() ? sp : 0) - (kLeft() ? sp : 0), ky = (kUp() ? sp : 0) - (kDown() ? sp : 0);
    if (surfView) {
      // Paddling for the beach takes a couple of seconds to get going, and that speed is what catches waves.
      // And you steer like a person on a board: A and D turn you, W goes the way you point, S backs up.
      if (kUp() && !kDown()) me.v += (S.PADDLE_MAX * 1.12 - me.v) * dt * 0.8;
      else if (kDown()) me.v += (-0.9 - me.v) * Math.min(1, dt * 2);
      else me.v -= me.v * Math.min(1, dt * 1.6);
      me.v = Math.min(me.v, S.PADDLE_MAX);
      const turn = (kRight() ? 1 : 0) - (kLeft() ? 1 : 0);
      me.turnV += (turn * 1.9 - me.turnV) * Math.min(1, dt * 7);
      me.heading -= me.turnV * dt;
      kx = ky = 0;
    } else me.v = me.vb = 0;
    if (camMode) {
      // the keys fly the camera, and the surfer sits and waits
      const v = Math.max(10, cam.ph * 1.3) * dt; // faster the higher you are
      const up = (keys[' '] ? 1 : 0) - (keys.shift ? 1 : 0), turn = (keys.e ? 1 : 0) - (keys.q ? 1 : 0);
      if (kx || ky || up) flyBy(Math.sign(kx) * v, Math.sign(ky) * v, up * v * 0.7);
      if (turn) {
        cam.yaw += turn * 70 * dt;
        showCam(true);
      }
      kx = ky = 0;
    }
    // in the water, "up the screen" is toward the beach, even while you look back over your shoulder
    const ya = ((surfView ? surfYaw : cam.yaw) * Math.PI) / 180;
    let vx = kx * Math.cos(ya) + ky * Math.sin(ya), vy = ky * Math.cos(ya) - kx * Math.sin(ya);
    if (surfView) {
      vx = Math.cos(me.heading) * me.v;
      vy = Math.sin(me.heading) * me.v;
      // what catches a wave is how fast you are going the way it is going
      me.vb = Math.max(0, vx * S.sample(sim.sw1.dx, me.x, me.y) + vy * S.sample(sim.sw1.dy, me.x, me.y));
    }
    me.paddling = surfView ? !!(kUp() || kDown()) : !!(kx || ky);
    // From above: paddling, face where you are going, and waiting, face the waves.
    // In the water you face wherever you turned yourself.
    if (surfView) {
      // nothing to do: A and D already turned you
    } else if (me.paddling) me.heading = Math.atan2(vy, vx);
    else me.heading = Math.atan2(-S.sample(sim.sw1.dy, me.x, me.y), -S.sample(sim.sw1.dx, me.x, me.y));
    if (me.push > 0) {
      me.push -= dt;
      vx += me.px;
      vy += me.py;
    }
    // a river's current carries you whether you paddle or not
    const [cu, cv] = S.currentAt(sim, me.x, me.y);
    me.cur = Math.hypot(cu, cv);
    vx += cu;
    vy += cv;
    const nx = clamp(me.x + vx * dt, GRID.X0 + 6, GRID.X0 + GRID.LX - 6), ny = clamp(me.y + vy * dt, 4, GRID.LY - 8);
    if (S.sample(sim.h, nx, ny) > 0.45) {
      me.x = nx;
      me.y = ny;
    }
    // did a wave just pass? If it was whitewater, it takes you with it for a bit.
    const n = Math.floor((sim.sw1.w * (clock - S.sample(sim.sw1.T, me.x, me.y))) / 6.2832);
    if (me.lastN !== null && n > me.lastN) {
      const steep = S.waveAt(sim, me.x, me.y, n) / Math.max(S.sample(sim.M, me.x, me.y), 0.02);
      if (steep > 1.08 && me.dive > 0.1 && me.dive < DIVE_SECS - 0.1) {
        // under it. It still drags you back a little, more the bigger it is.
        me.push = 0.25;
        me.px = S.sample(sim.sw1.dx, me.x, me.y) * 4;
        me.py = S.sample(sim.sw1.dy, me.x, me.y) * 4;
        session.dives = (session.dives || 0) + 1;
        say('Under it. Clean.');
      } else if (steep > 1.08) {
        me.push = 0.7;
        me.px = S.sample(sim.sw1.dx, me.x, me.y) * 14;
        me.py = S.sample(sim.sw1.dy, me.x, me.y) * 14;
        say(surfView && me.dive > -DIVE_REST ? 'Mistimed. Go under just before it reaches you.' : surfView ? 'Whitewater. Point out to sea and press Space to duck dive under it.' : 'Whitewater. You are sitting too far in for that one.');
      }
    }
    me.lastN = n;
    me.dive = Math.max(-9, (me.dive === undefined ? -9 : me.dive) - dt);
    if (msgT > 0) msgT -= dt;
  }

  // Space. From above it puts you in the water. In the water it is the pop-up: see popUp in model.js.
  const POP_SAYS = {
    flat: 'No wave under you. Wait for a line to reach you.',
    gone: 'That one is past you. Look back with Q and go earlier.',
    broken: 'That one has already broken here. Paddle further out.',
    soft: 'Not steep enough here. It rolls under you. Paddle in, or wait for a bigger one.',
    small: 'There is not enough wave there to stand up on.',
    pier: 'Not under the pier. Paddle clear of it first.',
    edge: 'Too far out. The wave is still off the edge of the map. Paddle in a little.',
    early: 'Too early. It has not picked you up yet.',
    late: 'Too late. It slid out from under you.',
    slow: 'Not enough speed toward the beach. Point at it and start paddling sooner.',
  };
  const DBG_DIVE = parseFloat(params.get('dive')) || 0; // &dive=0.3: hold a duck dive at that point, for a screenshot
  const DIVE_SECS = 1.1, DIVE_REST = 0.9; // how long a duck dive keeps you under, and the breath before the next
  function tryCatch() {
    if (!surfView) {
      setSurfView(true);
      return say('Hold W to paddle for the beach. Space to pop up as the wave lifts you. Q looks back.');
    }
    // Pointing out to sea, Space is a duck dive: you push the nose under and the wave goes over
    // you. It lasts a second and you need a breath after it, so it has to be timed: go under
    // just before the whitewater reaches you.
    const wdx = S.sample(sim.sw1.dx, me.x, me.y), wdy = S.sample(sim.sw1.dy, me.x, me.y);
    if (Math.cos(me.heading) * wdx + Math.sin(me.heading) * wdy < -0.2) {
      if (me.dive > -DIVE_REST) return; // still under, or still getting your breath
      me.dive = DIVE_SECS;
      return;
    }
    const p = S.popUp(sim, me.x, me.y, clock, me.vb);
    if (p.why === 'pitched') {
      // up too late on a steep one: over the falls, and the whitewater takes you for a walk
      session.wipeouts++;
      me.v = 0;
      me.push = 1.3;
      me.px = S.sample(sim.sw1.dx, me.x, me.y) * 11;
      me.py = S.sample(sim.sw1.dy, me.x, me.y) * 11;
      return say('Too late. Over the falls.');
    }
    if (!p.ok) return say(POP_SAYS[p.why]);
    startRideWorld(p);
    ride.q *= 0.85 + 0.25 * p.quality; // a clean, fast takeoff starts you quicker
    me.v = 0;
  }
  // Up and riding, on the wave that is actually under you, in the cove you are actually in.
  function startRideWorld(p) {
    ride = S.createRideWorld(sim, p.n, me.x, me.y, clock, Math.random, p.u);
    rideSign = ride.sign;
    fx = { floats: [], barrelGlow: 0 };
    rideSnap = true;
    mode = 'ride';
  }
  // The ride camera: out in front of the surfer and toward the beach, looking back at them and the curl.
  let rideSnap = false;
  const rcam = { x: 0, y: 0, h: 3, lx: 0, ly: 0, lh: 1 }, rdraw = { x: 0, y: 0, t0: null };
  function rideCam(dt) {
    const r = ride, k = r.Hb, vex = mapView.vex();
    // Under the lip the camera swings round onto the line of the wave, to look back
    // down the tube at you. From out by the beach all it would see is the outside of the lip.
    const cv = r.cover || 0;
    // On a big wave the face runs a long way out in front of the lip, and a camera tucked in
    // close ends up behind that slope. So under cover it stands off toward the beach by an
    // amount that grows with the wave, low enough to look in under the lip.
    const a = (4.5 + 2.2 * k) * (1 + 0.5 * cv), b = (6 + 3 * k) * (1 - cv) + Math.max(2.5, 4.2 * k - 1.5) * cv;
    // Out in front and toward the beach. If that spot is dry land, come in closer until it is
    // not: the camera has no idea how tall the bluff is and would end up inside it.
    let cx = r.wx, cy = r.wy;
    for (const sc of [1, 0.8, 0.6, 0.45, 0.3, 0.15]) {
      cx = r.wx + (r.ex * a + r.dirx * b) * sc;
      cy = r.wy + (r.ey * a + r.diry * b) * sc;
      if (S.sample(sim.h, cx, cy) > 0.3) break;
    }
    const wet = (x, y) => (S.sample(sim.h, x, y) > 0 ? waterLift(x, y) * vex : 0);
    // always above the board, or all you see of it is the underside, which is in the water
    const want = { x: cx, y: cy, h: Math.max(wet(cx, cy), wet(r.wx, r.wy)) * (1 - cv) + Math.max(wet(cx, cy) + 1.9, wet(r.wx, r.wy) + 1.4 + 0.3 * k) * cv + (1.7 + 0.8 * k) * (1 - cv), lx: r.wx - r.ex * (1 + 0.9 * k), ly: r.wy - r.ey * (1 + 0.9 * k), lh: wet(r.wx, r.wy) + 0.9 };
    // The wave bends, and on a big one the wall down the line can stand between camera and rider.
    // Walk the line of sight and lift the camera until it clears the water all the way.
    const hr = want.lh;
    for (let t = 0.15; t < 0.9; t += 0.15) {
      const w = wet(cx + (r.wx - cx) * t, cy + (r.wy - cy) * t) + 0.35;
      const aim = hr - 0.9 * cv; // under a lip, clear the line to the board and not just the chest
      want.h = Math.max(want.h, Math.min((w - aim * t) / (1 - t), want.h + 6));
    }
    const f = rideSnap ? 1 : Math.min(1, dt * 4);
    rideSnap = false;
    for (const q in want) rcam[q] += (want[q] - rcam[q]) * f;
    const ddx = rcam.lx - rcam.x, ddy = rcam.ly - rcam.y, flat = Math.hypot(ddx, ddy) || 1;
    mapView.setView((Math.atan2(rcam.h - rcam.lh, flat) * 180) / Math.PI, (Math.atan2(ddx, ddy) * 180) / Math.PI, 0, { x: rcam.x, y: rcam.y, h: rcam.h });
  }
  const DBG_BANK = parseFloat(params.get('bank')) || 0; // &bank=0.2: hold the board banked, for a screenshot
  let sprayBurst = 0; // a snap just happened: throw a fan of spray off the top
  function drawRideWorld(dt) {
    const r = ride;
    tubeNow = clamp(r.hollow * 2, 0, 1);
    rideCam(dt);
    // the board points along the crest, turned down the face or up it by however you are steering
    const hx = r.ex * Math.cos(r.th) - r.dirx * Math.sin(r.th), hy = r.ey * Math.cos(r.th) - r.diry * Math.sin(r.th);
    const wipe = mode === 'wipeout' ? wipeT : mode === 'summary' && summary && summary.wiped ? 1.3 : 0;
    // You stand up out in front of the wall and it comes to you: for the first moment, glide
    // from where you stood up to where the ride has you.
    const g = clamp(r.t / 0.8, 0, 1), e = g * g * (3 - 2 * g);
    const tx = r.x0 + (r.wx - r.x0) * e, ty = r.y0 + (r.wy - r.y0) * e;
    // and take the last of the jitter out of where the figure is drawn
    const f = rdraw.t0 === r ? Math.min(1, dt * 16) : 1;
    rdraw.t0 = r;
    rdraw.x += (tx - rdraw.x) * f;
    rdraw.y += (ty - rdraw.y) * f;
    const sx = rdraw.x, sy = rdraw.y, vex = mapView.vex();
    // The board lies on the water. Measure the slope of the face under it, nose to tail and
    // rail to rail, and tip the board to match, or it floats level and cuts through the wave.
    const hn = Math.hypot(hx, hy) || 1, ux = hx / hn, uy = hy / hn;
    const wet = (x, y) => (S.sample(sim.h, x, y) > 0 ? waterLift(x, y) * vex : 0);
    // Feel the water at the nose, the tail and both rails, at the size the board is drawn.
    // A face is a hollow: lay a straight board across one and its middle is in the air while
    // its ends are in the water. So the board rides on its ends, never under them.
    const big = mapView.viewInfo().big, L = 1.0 * big, Wd = 0.3 * big;
    const hC = wet(sx, sy), hN = wet(sx + ux * L, sy + uy * L), hT = wet(sx - ux * L, sy - uy * L);
    const hL = wet(sx - uy * Wd, sy + ux * Wd), hR = wet(sx + uy * Wd, sy - ux * Wd);
    // Tip the board to the water, but only so far. On a steep wall a board laid flat against it
    // is seen edge-on and vanishes, and nobody rides like that: the rail bites and the deck
    // stays where feet can stand on it. Then lift it until no end or rail is under.
    const pitch = clamp(Math.atan2(hN - hT, 2 * L), -0.6, 0.6), roll = clamp(Math.atan2(hL - hR, 2 * Wd), -0.5, 0.5); // left rail over right rail
    const tp = Math.tan(pitch) * L, tr = Math.tan(roll) * Wd;
    // (in the barrel the back wall is a foot away and must not count as water under a rail)
    const tb = r.tube || 0;
    const floatH = hC + (Math.max(hC, hN - tp, hT + tp, hL - tr, hR + tr) - hC) * (1 - tb) + 0.08 * big;
    // Legs: folded up through a turn at the bottom of the wave, where the board is loaded, and
    // pushed out straight through one at the top, where it is thrown round.
    const turnAmt = clamp(Math.abs(r.turnV || 0) / 1.6, 0, 1);
    mapView.setSurfer(sx, sy, floatH / vex, Math.atan2(hy, hx), false, clock, dt, false,
      { along: [r.ex, r.ey], tube: tubeNow, pitch: pitch * (1 - 0.7 * tb), roll: roll * (1 - 0.7 * tb), bank: DBG_BANK || -r.sign * clamp(r.turnV || 0, -2.5, 2.5) * 0.1, speed: mode === 'ride' ? r.q : 0, wv: [r.dirx * r.c, r.diry * r.c], burst: (sprayBurst && (sprayBurst = 0, 55)) || 0, crouch: r.inBarrel ? 1 : clamp(clamp(1.2 - r.q / Math.max(r.c, 1), 0, 0.6) + turnAmt * (0.6 * clamp(1 - 1.5 * (r.u || 0), 0, 1) - 0.45 * clamp(((r.u || 0) - 0.55) / 0.35, 0, 1)), -0.25, 1), wipe,
        cover: Math.max(r.tube || 0, clamp(((r.roof || 0) - 0.2) / 0.5, 0, 1)) }); // the ribbon hangs over them long before it is a roof, and still does for a moment on the way out
    mapView.render(clock);
  }
  function onSpace() {
    if (mode === 'lineup') tryCatch();
    else if (mode === 'summary') {
      if (ride && ride.world) {
        // you are wherever the wave left you. If that is the sand, wade back out to where it floats.
        let x = clamp(ride.wx, GRID.X0 + 8, GRID.X0 + GRID.LX - 8), y = clamp(ride.wy, 6, GRID.LY - 10);
        for (let k = 0; k < 40 && S.sample(sim.h, x, y) < 0.9; k++) {
          x -= ride.dirx * 3;
          y -= ride.diry * 3;
        }
        const pr = inputs.pier; // and not left standing among the piles
        if (pr && Math.abs(x - pr.x) < 8 && y < pr.y1 + 4) x = pr.x + (x >= pr.x ? 9 : -9);
        me.x = x;
        me.y = y;
        me.lastN = null;
        if (!surfAfter && !surfView) showCam();
      }
      mode = 'lineup';
    }
  }

  // ---- Editing the coast ---------------------------------------------------------------
  // sel is { type: 'shore' | 'feat', i }. mouse.drag is that, or a shape handle
  // { type: 'len' | 'wid', i } on the selected feature.
  const mouse = { x: 0, y: 0, x0: 0, y0: 0, inside: false, drag: null };
  let sel = null;
  let editMode = false, editBack = null, camAnim = null; // shaping the beach: see setEdit
  const FEAT_NAME = { reef: 'Reef', bar: 'Sandbar', rocks: 'Rocks' };
  const FEAT_COLOR = { reef: '#ffb38a', bar: '#ffe9a8', rocks: '#d5dde2' };
  const FEAT_MAX = { reef: [140, 110], bar: [180, 70], rocks: [70, 50] }; // longest half length, widest half width
  const same = (a, b) => a && b && a.type === b.type && a.i === b.i;
  const selObj = () => (sel ? (sel.type === 'shore' ? inputs.shore[sel.i] : inputs.features[sel.i]) : null);
  // where the two shape handles of a feature sit, in world meters
  function shapeHandles(f) {
    const a = ((f.ang || 0) * Math.PI) / 180, ca = Math.cos(a), sa = Math.sin(a);
    return { len: [f.x + ca * f.r, f.y + sa * f.r], wid: [f.x - sa * f.w, f.y + ca * f.w] };
  }
  // the little x that deletes the selected thing
  function deleteSpot() {
    const o = selObj();
    if (!o) return null;
    const p = PJ(o.x, o.y);
    return [p[0] + 17, p[1] - 17];
  }

  function grabAt(mx, my) {
    if (surfView) return null; // in the water there is nothing to edit
    let hit = null, bestD = 14;
    const near = (wx, wy, id) => {
      const p = PJ(wx, wy);
      const d = Math.hypot(mx - p[0], my - p[1]);
      if (d < bestD) {
        bestD = d;
        hit = id;
      }
    };
    near(me.x, me.y, { type: 'me' });
    if (!editMode) return hit; // the coast is locked until you ask to change it
    inputs.features.forEach((f, i) => near(f.x, f.y, { type: 'feat', i }));
    inputs.shore.forEach((p, i) => near(p.x, p.y, { type: 'shore', i }));
    if (sel && sel.type === 'feat' && inputs.features[sel.i]) {
      const hs = shapeHandles(inputs.features[sel.i]);
      bestD = Math.min(bestD, 11);
      near(hs.len[0], hs.len[1], { type: 'len', i: sel.i });
      near(hs.wid[0], hs.wid[1], { type: 'wid', i: sel.i });
    }
    return hit;
  }
  function removeSel() {
    if (!sel) return;
    if (sel.type === 'feat') inputs.features.splice(sel.i, 1);
    else if (inputs.shore.length > 3 && sel.i > 0 && sel.i < inputs.shore.length - 1) inputs.shore.splice(sel.i, 1);
    else return say('The two end points and at least one in between have to stay.');
    sel = null;
    mouse.drag = null;
    dirty = true;
    renderInspector();
  }
  function addFeature(type) {
    const x = clamp(me.x + 40, GRID.X0 + 30, GRID.X0 + GRID.LX - 30);
    const f = Object.assign({}, S.FEATURE_DEFAULTS[type], { x: Math.round(x), y: Math.round(Math.min(GRID.LY - 40, S.shoreY(inputs.shore, x) + 85)) });
    inputs.features.push(f);
    sel = { type: 'feat', i: inputs.features.length - 1 };
    dirty = true;
    renderInspector();
  }
  document.querySelectorAll('[data-add]').forEach((b) =>
    b.addEventListener('click', () => {
      if (!editMode) setEdit(true);
      addFeature(b.getAttribute('data-add'));
      b.blur();
    })
  );

  // The little panel for whatever is selected.
  function renderInspector() {
    const box = $('inspector');
    box.textContent = '';
    const el = (tag, text, cls) => {
      const e = document.createElement(tag);
      if (text) e.textContent = text;
      if (cls) e.className = cls;
      box.appendChild(e);
      return e;
    };
    const obj = selObj();
    if (!obj) {
      sel = null;
      return el('p', 'Nothing selected. Click a dot on the map.', 'hint');
    }
    const slider = (label, key, min, max, step, fmt) => {
      const lab = el('label', label + ' ');
      const span = document.createElement('span');
      const inp = document.createElement('input');
      inp.type = 'range';
      inp.min = min;
      inp.max = max;
      inp.step = step;
      inp.value = obj[key];
      span.textContent = fmt(obj[key]);
      lab.append(span, inp);
      inp.addEventListener('input', () => {
        obj[key] = parseFloat(inp.value);
        span.textContent = fmt(obj[key]);
        dirty = true;
      });
      inp.addEventListener('change', () => inp.blur());
    };
    const full = (v) => Math.round(2 * v) + ' m', m1 = (v) => v.toFixed(1) + ' m';
    if (sel.type === 'shore') {
      el('h3', 'Shoreline point');
      slider('Steepness here', 'slope', 1, 12, 0.25, (v) => v.toFixed(2) + ' %' + (v < 2.5 ? ', gentle' : v > 6 ? ', drops off fast' : ''));
    } else {
      el('h3', FEAT_NAME[obj.type]);
      const mx = FEAT_MAX[obj.type];
      slider('Length', 'r', 4, mx[0], 1, full);
      slider('Width', 'w', 4, mx[1], 1, full);
      slider('Angle', 'ang', -90, 90, 5, (v) => Math.round(v) + '°');
      if (obj.type === 'reef') slider('Depth of water over it', 'depth', 0.2, 5, 0.1, m1);
      else if (obj.type === 'bar') slider('Depth of water over the crest', 'depth', 0.2, 5, 0.1, m1);
      else slider('Height above the sea', 'hgt', 0.5, 12, 0.5, m1);
    }
    const del = el('button', sel.type === 'shore' ? 'Delete this point' : 'Delete this ' + FEAT_NAME[obj.type].toLowerCase(), 'danger');
    del.addEventListener('click', removeSel);
    el('p', 'Or press Delete, right-click it, or click the red x beside it on the map.', 'hint');
  }

  canvas.addEventListener('mousemove', (e) => {
    const r = canvas.getBoundingClientRect();
    mouse.x = e.clientX - r.left;
    mouse.y = e.clientY - r.top;
    const mdx = mouse.x - mouse.x0, mdy = mouse.y - mouse.y0;
    mouse.x0 = mouse.x;
    mouse.y0 = mouse.y;
    mouse.inside = true;
    if (mode !== 'lineup') return;
    if (camMode) {
      if (camDrag) lookBy(mdx * 0.18, mdy * 0.18);
      return;
    }
    const d = mouse.drag;
    const wp = d ? mapView.unproject(mouse.x, mouse.y) : null;
    if (d && wp) {
      const wx = wp[0], wy = wp[1];
      if (d.type !== 'me') dirty = true;
      if (d.type === 'me') {
        // pick yourself up and put yourself down anywhere there is water
        const inside = wx > GRID.X0 + 4 && wx < GRID.X0 + GRID.LX - 4 && wy > 4 && wy < GRID.LY - 4;
        if (inside && S.sample(sim.h, wx, wy) > 0.5) {
          me.x = wx;
          me.y = wy;
          me.push = 0;
          me.lastN = null;
        }
      } else if (d.type === 'shore') {
        const sh = inputs.shore, p = sh[d.i];
        // points keep their left-to-right order. The two ends stay on the map edges.
        if (d.i > 0 && d.i < sh.length - 1) p.x = Math.round(clamp(wx, sh[d.i - 1].x + 8, sh[d.i + 1].x - 8));
        p.y = Math.round(clamp(wy, 22, GRID.LY - 14)); // never the top edge: the map's last row is carried on for ever, and land there draws a wall out to sea
      } else {
        const f = inputs.features[d.i], mx = FEAT_MAX[f.type];
        if (d.type === 'feat') {
          f.x = Math.round(clamp(wx, GRID.X0 + 10, GRID.X0 + GRID.LX - 10));
          f.y = Math.round(clamp(wy, 25, GRID.LY - 12));
        } else if (d.type === 'len') {
          // the long handle sets length and angle together
          f.r = Math.round(clamp(Math.hypot(wx - f.x, wy - f.y), 4, mx[0]));
          let a = (Math.atan2(wy - f.y, wx - f.x) * 180) / Math.PI;
          if (a > 90) a -= 180;
          if (a < -90) a += 180;
          f.ang = Math.round(a);
        } else {
          const a = ((f.ang || 0) * Math.PI) / 180;
          f.w = Math.round(clamp(Math.abs(-(wx - f.x) * Math.sin(a) + (wy - f.y) * Math.cos(a)), 4, mx[1]));
        }
      }
    }
    const ds = deleteSpot();
    const overX = ds && Math.hypot(mouse.x - ds[0], mouse.y - ds[1]) < 10;
    canvas.style.cursor = d ? 'grabbing' : overX ? 'pointer' : grabAt(mouse.x, mouse.y) ? 'grab' : 'default';
  });
  canvas.addEventListener('mousedown', (e) => {
    if (mode === 'lineup' && camMode) {
      // holding the mouse button and moving looks around too
      camDrag = true;
      e.preventDefault();
      return;
    }
    if (mode !== 'lineup' || e.button !== 0) return;
    const ds = deleteSpot();
    if (ds && Math.hypot(mouse.x - ds[0], mouse.y - ds[1]) < 10) {
      e.preventDefault();
      return removeSel();
    }
    const hit = grabAt(mouse.x, mouse.y);
    mouse.drag = hit;
    if (!hit || hit.type === 'shore' || hit.type === 'feat') {
      if (!same(hit, sel)) {
        sel = hit;
        renderInspector();
      }
    }
    if (hit) e.preventDefault();
  });
  window.addEventListener('mouseup', () => {
    camDrag = null;
    if (mouse.drag) renderInspector(); // show the numbers the drag ended on
    mouse.drag = null;
  });
  canvas.addEventListener('mouseleave', () => {
    mouse.inside = false;
  });
  // right-click a dot to delete it
  canvas.addEventListener('contextmenu', (e) => {
    if (mode !== 'lineup') return;
    if (camMode) return e.preventDefault();
    const hit = grabAt(mouse.x, mouse.y);
    if (!hit || (hit.type !== 'shore' && hit.type !== 'feat')) return;
    e.preventDefault();
    sel = hit;
    removeSel();
  });
  // double-click the shoreline to add a point there
  canvas.addEventListener('dblclick', () => {
    if (mode !== 'lineup' || camMode || surfView || !editMode || grabAt(mouse.x, mouse.y)) return;
    const wp = mapView.unproject(mouse.x, mouse.y);
    if (!wp) return;
    const wx = wp[0], sh = inputs.shore;
    if (Math.abs(mouse.y - PJ(wx, S.shoreY(sh, wx))[1]) > 16) return;
    let i = 0;
    while (i < sh.length - 1 && sh[i + 1].x < wx) i++;
    if (wx - sh[i].x < 8 || sh[i + 1].x - wx < 8) return;
    sh.splice(i + 1, 0, Object.assign({ x: Math.round(wx), y: Math.round(S.shoreY(sh, wx)), slope: Math.round(S.shoreSlope(sh, wx) * 4) / 4 }, sh[i].cliff && sh[i + 1].cliff ? { cliff: true } : {})); // a point added on a sea cliff is cliff too
    sel = { type: 'shore', i: i + 1 };
    dirty = true;
    renderInspector();
  });
  // the wheel is a shortcut: steepness for a shoreline point, overall size for a feature
  canvas.addEventListener('wheel', (e) => {
    if (mode !== 'lineup') return;
    if (camMode) {
      e.preventDefault();
      if (gest) return;
      const k = e.deltaMode === 1 ? 16 : 1; // a mouse wheel counts in lines
      // a trackpad pinch arrives as ctrl + wheel: move along the line of sight
      if (e.ctrlKey || e.metaKey) flyBy(0, 0, 0, -e.deltaY * k * 0.012 * Math.max(15, cam.ph) * 1.5);
      else lookBy(-e.deltaX * k * 0.12, -e.deltaY * k * 0.12); // two fingers look around: the view goes the way the fingers go
      return;
    }
    const hit = grabAt(mouse.x, mouse.y);
    if (!hit || (hit.type !== 'shore' && hit.type !== 'feat')) return;
    e.preventDefault();
    const up = e.deltaY < 0 ? 1 : -1;
    if (hit.type === 'shore') inputs.shore[hit.i].slope = clamp(inputs.shore[hit.i].slope + up * 0.25, 1, 12);
    else {
      const f = inputs.features[hit.i], mx = FEAT_MAX[f.type], k = up > 0 ? 1.06 : 1 / 1.06;
      f.r = clamp(f.r * k, 4, mx[0]);
      f.w = clamp(f.w * k, 4, mx[1]);
    }
    sel = hit;
    dirty = true;
    renderInspector();
  }, { passive: false });

  function drawLineup() {
    ctx.clearRect(0, 0, W, H);
    const line = (pts) => {
      ctx.beginPath();
      pts.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
      ctx.stroke();
    };

    // handles: the shoreline points and the features
    const show = editMode && !surfView && (mouse.inside || mouse.drag || sel);
    if (show) {
      const hot = mouse.drag || grabAt(mouse.x, mouse.y);
      ctx.strokeStyle = 'rgba(255,255,255,0.4)';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 5]);
      const shoreLine = [];
      for (let x = GRID.X0; x <= GRID.X0 + GRID.LX; x += 4) shoreLine.push(PJ(x, S.shoreY(inputs.shore, x)));
      line(shoreLine);
      inputs.features.forEach((f, i) => {
        const on = sel && sel.type === 'feat' && sel.i === i;
        const a = ((f.ang || 0) * Math.PI) / 180, ca = Math.cos(a), sa = Math.sin(a);
        const ring = [];
        for (let k = 0; k <= 48; k++) {
          const t = (k / 48) * 6.2832, u = Math.cos(t) * f.r, v = Math.sin(t) * (f.w || f.r);
          ring.push(PJ(f.x + u * ca - v * sa, f.y + u * sa + v * ca));
        }
        ctx.strokeStyle = on ? '#ffd76a' : FEAT_COLOR[f.type];
        ctx.lineWidth = on ? 2 : 1.2;
        line(ring);
        if (on) {
          const hs = shapeHandles(f), c = PJ(f.x, f.y);
          ctx.lineWidth = 1;
          line([c, PJ(hs.len[0], hs.len[1])]);
          line([c, PJ(hs.wid[0], hs.wid[1])]);
        }
      });
      ctx.setLineDash([]);
      const dot = (p, color, state, square) => {
        ctx.fillStyle = state ? '#ffd76a' : color;
        ctx.strokeStyle = 'rgba(8,35,48,0.9)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        const rr = state ? 7 : 5.5;
        if (square) ctx.rect(p[0] - 5, p[1] - 5, 10, 10);
        else ctx.arc(p[0], p[1], rr, 0, 6.3);
        ctx.fill();
        ctx.stroke();
      };
      inputs.shore.forEach((p, i) => {
        const id = { type: 'shore', i }, on = same(sel, id) || same(hot, id), q = PJ(p.x, p.y);
        dot(q, '#ffffff', on);
        if (on) hudText(p.slope.toFixed(2) + '% slope', q[0], q[1] + 22, 11, '#ffffff', 'center', true);
      });
      inputs.features.forEach((f, i) => {
        const id = { type: 'feat', i }, on = same(sel, id) || same(hot, id), q = PJ(f.x, f.y);
        dot(q, FEAT_COLOR[f.type], on);
        if (on) hudText(FEAT_NAME[f.type], q[0], q[1] + 22, 11, '#ffffff', 'center', true);
        if (same(sel, id)) {
          const hs = shapeHandles(f);
          dot(PJ(hs.len[0], hs.len[1]), '#ffffff', hot && hot.type === 'len', true);
          dot(PJ(hs.wid[0], hs.wid[1]), '#ffffff', hot && hot.type === 'wid', true);
        }
      });
      const ds = deleteSpot();
      if (ds) {
        ctx.fillStyle = '#e2583e';
        ctx.strokeStyle = 'rgba(8,35,48,0.9)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(ds[0], ds[1], 8, 0, 6.3);
        ctx.fill();
        ctx.stroke();
        ctx.strokeStyle = '#ffffff';
        line([[ds[0] - 3, ds[1] - 3], [ds[0] + 3, ds[1] + 3]]);
        line([[ds[0] + 3, ds[1] - 3], [ds[0] - 3, ds[1] + 3]]);
      }
    }

    // the best peak. Not shown from the water: you are probably sitting on it.
    if (spot && !surfView) {
      const p = PJ(spot.x, spot.y), px = p[0], py = p[1];
      ctx.strokeStyle = 'rgba(255,220,110,0.95)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(px, py, 10, 6, 0, 0, 6.3);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(px + 13 * spot.peelSign, py);
      ctx.lineTo(px + 31 * spot.peelSign, py);
      ctx.lineTo(px + 25 * spot.peelSign, py - 5);
      ctx.moveTo(px + 31 * spot.peelSign, py);
      ctx.lineTo(px + 25 * spot.peelSign, py + 5);
      ctx.stroke();
      hudText('best peak', px, py + 24, 11, '#ffe9a8', 'center', true);
    }

    // you, and what is coming at you
    // you are the little 3D figure. The ring just helps find them.
    const u = PJ(me.x, me.y), ux = u[0], uy = u[1];
    const hotMe = mouse.drag ? mouse.drag.type === 'me' : (grabAt(mouse.x, mouse.y) || {}).type === 'me';
    ctx.strokeStyle = hotMe ? '#ffd76a' : 'rgba(255,255,255,0.65)';
    ctx.lineWidth = hotMe ? 2 : 1.2;
    ctx.beginPath();
    ctx.ellipse(ux, uy, 26, 15, 0, 0, 6.3);
    ctx.stroke();

    const f = forecast(me.x, me.y, 5);
    // in the water the forecast sits up top beside the gauges, out of the surfer's way
    const bx = surfView ? W / 2 + 46 : ux + 26 > W - 190 ? ux - 202 : ux + 26, by0 = surfView ? 18 : clamp(uy + 22, 70, H - 70);
    const by = !surfView && bx + 176 > W - 190 && by0 < 132 ? 132 : by0; // keep clear of the compass in the corner
    panel(bx, by, 176, 58);
    const next = f.waves[0];
    const state = next.steep > 1.06 ? ['already whitewater', '#ff9d8a'] : next.steep < 0.72 ? ['too soft here', '#b9d5d9'] : ['takeoff zone', '#8ff0b2'];
    hudText('Next: ' + next.ft.toFixed(1) + ' ft in ' + next.eta.toFixed(0) + ' s', bx + 8, by + 17, 12, '#ffffff', 'left', true);
    hudText(state[0], bx + 8, by + 33, 12, state[1], 'left');
    if (me.cur > 0.15) hudText('river current ' + (me.cur * 1.94).toFixed(1) + ' kt, running out', 16, 66, 13, '#9fe3d0', 'left', true);
    for (let k = 0; k < f.waves.length; k++) {
      const wv = f.waves[k];
      const bh = clamp(wv.ft * 2.2, 2, 20);
      ctx.fillStyle = wv.steep > 1.06 ? '#ffffff' : wv.steep < 0.72 ? '#5d8f9c' : '#8ff0b2';
      ctx.fillRect(bx + 8 + k * 12, by + 54 - bh, 8, bh);
    }
    hudText('the set', bx + 76, by + 51, 10, '#8fb3ba', 'left');

    if (surfView) {
      // Two gauges. Top: how fast you are paddling, with a tick at what this wave asks for.
      // Bottom: the face of the wave passing under you, foot to crest, with the stretch you
      // can stand up on in green and a marker for where you are on it.
      const p = S.popUp(sim, me.x, me.y, clock, me.vb);
      const gw = 240, gx = W / 2 - gw / 2 - 100, gy = 40; // top middle, clear of the surfer
      panel(gx - 12, gy - 22, gw + 24, 76);
      const alive = p.steep >= 0.72 && p.steep <= 1.06;
      hudText('speed toward the beach', gx, gy - 6, 10, '#8fb3ba', 'left');
      ctx.fillStyle = 'rgba(255,255,255,0.16)';
      ctx.fillRect(gx, gy, gw, 8);
      ctx.fillStyle = me.vb >= p.need ? '#8ff0b2' : '#ffd76a';
      ctx.fillRect(gx, gy, (gw * me.vb) / S.PADDLE_MAX, 8);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(gx + (gw * p.need) / S.PADDLE_MAX - 1, gy - 3, 2, 14);
      hudText('the wave', gx, gy + 28, 10, '#8fb3ba', 'left');
      ctx.fillStyle = 'rgba(255,255,255,0.16)';
      ctx.fillRect(gx, gy + 34, gw, 8);
      if (alive) {
        ctx.fillStyle = 'rgba(143,240,178,0.75)';
        ctx.fillRect(gx + gw * p.lo, gy + 34, gw * (p.hi - p.lo), 8);
      }
      if (p.u >= 0 && p.u <= 1.04) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(gx + gw * Math.min(1, p.u) - 2, gy + 30, 4, 16);
      }
      // And in words, in the middle of the screen, because nobody watches gauges with a wave coming.
      const coming = alive && ((p.u >= 0 && p.u < p.hi) || (next.steep >= 0.72 && next.steep <= 1.06 && next.eta < 3.5));
      if (p.ok) {
        ctx.globalAlpha = 0.75 + 0.25 * Math.sin(clock * 18);
        hudText('POP UP!', W / 2, H * 0.3, 44, '#8ff0b2', 'center', true);
        ctx.globalAlpha = 1;
        hudText('Space', W / 2, H * 0.3 + 24, 15, '#ffffff', 'center', true);
      } else if (coming && me.vb < p.need) {
        // paddling hard but across the wave does not count: say so
        const askew = me.v > p.need;
        hudText(askew ? 'POINT AT THE BEACH' : 'PADDLE', W / 2, H * 0.3, askew ? 26 : 34, '#ffd76a', 'center', true);
        hudText(askew ? 'A or D to turn' : 'hold W', W / 2, H * 0.3 + 22, 14, '#ffffff', 'center', true);
      } else if (coming) hudText('wait for it...', W / 2, H * 0.3, 20, '#ffffff', 'center', true);
    }

    drawCompass();
    if (msgT > 0) {
      ctx.globalAlpha = clamp(msgT, 0, 1);
      banner(msg, H * 0.42);
      ctx.globalAlpha = 1;
    }
  }

  function arrow(cx, cy, dx, dy, len, color) {
    const n = Math.hypot(dx, dy) || 1;
    dx /= n;
    dy /= n;
    const x1 = cx - dx * len, y1 = cy - dy * len, x2 = cx + dx * len, y2 = cy + dy * len;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x2 + dx * 6, y2 + dy * 6);
    ctx.lineTo(x2 - dy * 5, y2 + dx * 5);
    ctx.lineTo(x2 + dy * 5, y2 - dx * 5);
    ctx.fill();
  }
  function drawCompass() {
    const two = inputs.swell2Ft >= 0.1;
    const cx = W - 176, cy = 14, rows = two ? 3 : 2;
    panel(cx - 12, cy, 176, 20 + rows * 30);
    const row = (i, ang, flip, color, a, b) => {
      const yy = cy + 26 + i * 30;
      if (ang !== null) {
        // the direction as it looks on screen from where the camera is now
        // measured on a patch of sea in front of the camera: a point behind it projects mirrored
        const c = mapView.unproject(W / 2, H * 0.75) || [me.x, me.y];
        const p0 = PJ(c[0], c[1]), p1 = PJ(c[0] + Math.sin(ang) * 20, c[1] - flip * Math.cos(ang) * 20);
        arrow(cx + 12, yy, p1[0] - p0[0], p1[1] - p0[1], 10, color);
      }
      hudText(a, cx + 34, yy - 1, 12, '#ffffff', 'left');
      if (b) hudText(b, cx + 34, yy + 13, 11, '#b9d5d9', 'left');
    };
    row(0, (inputs.dirDeg * Math.PI) / 180, 1, '#7fe0d8', 'Swell ' + inputs.swellFt.toFixed(1) + ' ft @ ' + inputs.period + ' s');
    let i = 1;
    if (two) row(i++, (inputs.dir2Deg * Math.PI) / 180, 1, '#9fb8ff', 'Swell ' + inputs.swell2Ft.toFixed(1) + ' ft @ ' + inputs.period2 + ' s');
    const calm = sim.windName === 'calm';
    row(i, calm ? null : (inputs.windDeg * Math.PI) / 180, -1, '#ffd76a', 'Wind ' + (calm ? 'calm' : inputs.windKt + ' kt'), calm ? '' : sim.windName);
  }

  // ---- Ride ----------------------------------------------------------------------------
  function stepRideMode(dt, at) {
    const r = ride;
    // on the real wave, either key that points back at the curl is the brake
    let inp = { up: kUp(), down: kDown(), stall: kLeft() || kRight() };
    if (AUTO) {
      const Yf = S.faceLen(r, r.s);
      const want = ((params.get('tube') ? 0.7 : 0.55 + 0.3 * Math.sin(r.t * 1.6)) - r.y / Yf) * Yf * 2.5; // &tube holds a high line and stalls, which is how the tube is made
      const vy = r.c + r.q * Math.sin(r.th);
      inp = { up: vy < want - 0.2, down: vy > want + 0.2, stall: r.curl > (params.get('tube') ? 2.5 : 14) }; // &tube: debug, sit in the pocket
    }
    const ev = S.stepRideWorld(r, dt, inp, Math.random, at);
    for (const e of ev) {
      if (e.type === 'turn') sprayBurst = 1;
      if (e.type === 'turn') fx.floats.push({ text: e.label + ' +' + e.pts, s: r.s, y: r.y, wx: r.wx, wy: r.wy, t: 0 });
      else if (e.type === 'barrel') fx.floats.push({ text: 'Barrel!', s: r.s, y: r.y, wx: r.wx, wy: r.wy, t: 0 });
      else if (e.type === 'spat') fx.floats.push({ text: 'Spat out! +' + e.pts, s: r.s, y: r.y, wx: r.wx, wy: r.wy, t: 0 });
      else if (e.type === 'end') endRide(e.reason);
    }
  }

  function endRide(reason) {
    const r = ride;
    const wiped = reason === 'foam' || reason === 'lip' || reason === 'closeout' || reason === 'rocks' || reason === 'pier';
    session.score += r.score;
    session.waves++;
    if (wiped) session.wipeouts++;
    const newBest = r.score > best;
    if (newBest) {
      best = r.score;
      try {
        window.localStorage.setItem('swell.best', String(best));
      } catch (e) { /* fine */ }
    }
    // A long ride that runs out into deep water is the ride going right, not wrong.
    const good = reason === 'faded' && (r.t > 7 || r.barrelT > 2);
    const titles = {
      foam: 'Eaten by the whitewater',
      lip: 'The lip landed on you',
      kickout: 'Out the back',
      made: 'Made it to the end',
      outran: 'You outran the wave',
      closeout: 'It closed out on you',
      rocks: 'You found the rocks',
      pier: 'You found the pier',
      beach: 'Rode it to the sand',
      faded: 'The wave backed off',
    };
    const notes = {
      foam: 'The curl was faster than you. Ride higher, or find a spot that peels slower.',
      lip: 'Barrels have a roof. You found it.',
      kickout: 'You went over the top. The wave went on without you.',
      made: 'The whole wave, start to finish. Nice.',
      outran: 'It is still back there somewhere.',
      closeout: 'The whole wall came down at once. Nothing to be done but pick a better one.',
      rocks: 'They were on the map. They are always on the map.',
      pier: 'It has stood there for decades. It was not going to move for you.',
      beach: 'All the way in. Now you have to paddle back out.',
      faded: 'It rolled into deep water and went fat. Stay closer to the curl next time.',
    };
    summary = { wiped, title: good ? 'Out into the channel' : titles[reason], note: good ? 'The wave ran out into deep water and let you go. That is how a good one ends.' : reason === 'faded' && !r.woke ? 'That one never stood up. Take off further in, or wait for a bigger one.' : notes[reason], score: r.score, dist: r.dist, barrelT: r.barrelT, turns: r.turns, top: r.maxSpeed, newBest };
    if (wiped) {
      mode = 'wipeout';
      wipeT = 0;
    } else mode = 'summary';
  }

  function stepFx(dt) {
    const r = ride;
    for (const f of fx.floats) f.t += dt;
    fx.floats = fx.floats.filter((f) => f.t < 1.6);
    fx.barrelGlow += ((r.inBarrel ? 1 : 0) - fx.barrelGlow) * Math.min(1, dt * 6);
  }

  function drawRideHud() {
    const r = ride;
    const flip = r.sign > 0; // +1 runs toward +x: to the right seen from the beach, which is the surfer's left
    ctx.clearRect(0, 0, W, H);
    for (const f of fx.floats) {
      const q = PJ(f.wx, f.wy), p = { x: q[0], y: q[1] };
      if (!(p.x === p.x)) continue; // behind the camera
      ctx.globalAlpha = clamp(1.6 - f.t, 0, 1);
      hudText(f.text, clamp(p.x, 80, W - 80), clamp(p.y - 70 - f.t * 40, 60, H - 40), 20, '#fff3b0', 'center', true);
    }
    ctx.globalAlpha = 1;
    if (fx.barrelGlow > 0.02) {
      ctx.globalAlpha = fx.barrelGlow;
      hudText('IN THE BARREL', W / 2, H * 0.12, 22, '#bff6ee', 'center', true);
      ctx.globalAlpha = 1;
    }
    hudText(Math.round(r.score) + ' pts', 16, 74, 22, '#ffffff', 'left', true);
    hudText((r.q * 2.237).toFixed(0) + ' mph', 16, 96, 13, '#eaf7f8', 'left');
    hudText((r.Hb / S.FT).toFixed(1) + ' ft face, going ' + (flip ? 'left' : 'right'), 16, 114, 13, '#eaf7f8', 'left');
    // Where you are on the face, foot to lip. The wave is hard to read from in front of it,
    // so this says it plainly: the red cap is over the back, and you are the yellow mark.
    const gh = Math.min(220, H * 0.36), gx = W - 34, gy = H / 2 - gh / 2, top = 1.15;
    const at = (u) => gy + gh * (1 - clamp(u, 0, top) / top);
    panel(gx - 30, gy - 24, 56, gh + 48);
    hudText('lip', gx, gy - 8, 10, '#8fb3ba', 'center');
    hudText('foot', gx, gy + gh + 16, 10, '#8fb3ba', 'center');
    ctx.fillStyle = 'rgba(255,255,255,0.16)';
    ctx.fillRect(gx - 4, gy, 8, gh);
    ctx.fillStyle = 'rgba(143,240,178,0.75)'; // the fast part of the face
    ctx.fillRect(gx - 4, at(0.9), 8, at(0.35) - at(0.9));
    ctx.fillStyle = '#ff7d6a'; // over the back
    ctx.fillRect(gx - 4, at(top), 8, at(1.0) - at(top));
    ctx.fillStyle = '#ffd76a';
    ctx.fillRect(gx - 12, at(r.u || 0) - 2, 24, 4);
    if ((r.u || 0) > 0.97) hudText('going over the back: S', W / 2, H * 0.2, 18, '#ff9d8a', 'center', true);
    const cd = r.curl || 0;
    hudText(r.u < -0.3 ? 'out on the flat. Hold on: the wave is coming' : r.ahead ? 'ahead of the pocket. Stall and let it catch you' : r.u > 1.03 ? 'over the top. Turn back down, quick' : r.inBarrel ? (cd < 1 ? 'deep. Any deeper and it eats you' : 'in the pocket') : cd < 1 ? 'the curl is on you' : cd > 14 ? 'way out in front. Slow down: A or D' : 'curl ' + cd.toFixed(0) + ' m behind', 16, 132, 13, r.inBarrel ? '#bff6ee' : cd < 1 ? '#ff9d8a' : cd > 14 ? '#ffd76a' : '#8ff0b2', 'left');
  }

  // ---- Shared drawing ---------------------------------------------------------------------
  function hudText(text, x, y, size, color, align, bold) {
    ctx.font = (bold ? '700 ' : '500 ') + size + 'px -apple-system, "Segoe UI", sans-serif';
    ctx.textAlign = align || 'left';
    ctx.fillStyle = 'rgba(0,25,35,0.6)';
    ctx.fillText(text, x + 1, y + 1);
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
  }
  function panel(x, y, w, h, alpha) {
    ctx.fillStyle = 'rgba(24,35,44,' + (alpha || 0.8) + ')';
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 8);
    ctx.fill();
  }
  function banner(text, y) {
    ctx.font = '600 17px -apple-system, "Segoe UI", sans-serif';
    const w = ctx.measureText(text).width + 40;
    panel(W / 2 - w / 2, y - 24, w, 38, 0.88);
    hudText(text, W / 2, y, 17, '#ffffff', 'center', true);
  }
  // The wave summary, painted on an oval plank like a surf shop sign.
  const HAND = '"Marker Felt", "Chalkboard SE", "Comic Sans MS", cursive';
  function signText(text, x, y, font, fill, stroke, sw) {
    ctx.font = font;
    ctx.textAlign = 'center';
    if (stroke) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = sw;
      ctx.strokeStyle = stroke;
      ctx.strokeText(text, x, y);
    }
    ctx.fillStyle = fill;
    ctx.fillText(text, x, y);
  }
  function drawSummary() {
    const s = summary;
    const rx = Math.min(290, W / 2 - 16), ry = 158, cx = W / 2, cy = H / 2, py = cy - ry;
    const oval = (grow) => {
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx + grow, ry + grow, 0, 0, 6.3);
    };
    ctx.fillStyle = 'rgba(10,16,20,0.5)';
    ctx.fillRect(0, 0, W, H);
    oval(9);
    ctx.fillStyle = '#2a1a12';
    ctx.fill();
    oval(7);
    ctx.fillStyle = '#c9382c';
    ctx.fill();
    ctx.save();
    oval(0);
    ctx.clip();
    const wood = ctx.createLinearGradient(0, py, 0, py + 2 * ry);
    wood.addColorStop(0, '#dccba9');
    wood.addColorStop(1, '#bda67c');
    ctx.fillStyle = wood;
    ctx.fillRect(cx - rx, py, 2 * rx, 2 * ry);
    // sun rays coming up from behind the score
    for (let i = 0; i < 13; i++) {
      const a0 = Math.PI + (i / 13) * Math.PI, a1 = a0 + Math.PI / 13;
      ctx.fillStyle = i % 2 ? 'rgba(255,201,77,0.42)' : 'rgba(242,138,46,0.42)';
      ctx.beginPath();
      ctx.moveTo(cx, cy + 6);
      ctx.arc(cx, cy + 6, rx * 1.1, a0, a1);
      ctx.fill();
    }
    ctx.fillStyle = wood;
    ctx.fillRect(cx - rx, cy + 6, 2 * rx, ry);
    // plank seams
    ctx.strokeStyle = 'rgba(110,88,55,0.3)';
    ctx.lineWidth = 1;
    for (let y = py + 38; y < py + 2 * ry; y += 38) {
      ctx.beginPath();
      ctx.moveTo(cx - rx, y + 0.5);
      ctx.lineTo(cx + rx, y + 0.5);
      ctx.stroke();
    }
    ctx.restore();
    const paint = ctx.createLinearGradient(0, py + 50, 0, py + 150);
    paint.addColorStop(0, '#ffb52e');
    paint.addColorStop(1, '#d8342a');
    const plain = '-apple-system, "Segoe UI", sans-serif', ink = '#33241a';
    signText(s.title, cx, py + 84, '400 30px ' + HAND, paint, '#2a1a12', 6);
    signText(s.note, cx, py + 110, '500 13px ' + plain, ink);
    signText(s.score + ' points' + (s.newBest ? '  ★ new best' : ''), cx, py + 152, '400 30px ' + HAND, '#fff3d6', '#2a1a12', 6);
    const line = Math.round(s.dist) + ' m ridden  ★  ' + s.turns + ' turns  ★  ' + s.barrelT.toFixed(1) + ' s barrelled  ★  top ' + (s.top * 2.237).toFixed(0) + ' mph';
    signText(line, cx, py + 186, '600 13px ' + plain, ink);
    signText('Session: ' + session.score + ' pts over ' + session.waves + ' waves, ' + session.wipeouts + ' wipeouts. Best wave ' + best + '.', cx, py + 210, '500 12px ' + plain, '#5a4530');
    signText('Space to paddle back out', cx, py + 252, '400 19px ' + HAND, '#1e5f6b');
  }

  // ---- Main loop ---------------------------------------------------------------------------
  const KEYS = {
    lineup: [['W A S D', 'paddle'], ['F', 'get in the water'], ['C', 'move the camera'], ['E', 'shape the beach'], ['Drag', 'move yourself']],
    edit: [['Drag', 'move a dot'], ['Double-click', 'add a shore point'], ['Right-click', 'delete'], ['C', 'move the camera'], ['E', 'done']],
    ride: [['W', 'up the face'], ['S', 'down the face'], ['A or D', 'slow down, let the curl catch up'], ['G', 'goofy / regular']],
    surf: [['W', 'paddle'], ['A D', 'turn'], ['S', 'back up'], ['Space', 'pop up. Facing out to sea: duck dive'], ['Q', 'look back'], ['G', 'goofy / regular'], ['F', 'back to the map']],
    wipeout: [],
    summary: [['Space', 'paddle back out']],
    camera: [['W A S D', 'move'], ['Two fingers', 'look around'], ['Space', 'up'], ['Shift', 'down'], ['Pinch', 'closer, further'], ['Q E', 'turn'], ['C', 'done']],
  };
  const MODE_NAME = { lineup: 'Lineup', ride: 'Riding', wipeout: 'Wipeout', summary: 'Wave over' };
  let shownMode = '';
  function showMode() {
    shownMode = mode;
    if (mode !== 'lineup' && camMode) setCamMode(false);
    // A ride borrows the screen. When it is over, wiped out or made, you are back in the water
    // behind your own shoulder, not up on the bluff.
    if (mode !== 'lineup' && surfView) {
      surfView = false;
      surfAfter = true;
    } else if (mode === 'lineup' && surfAfter) {
      surfAfter = false;
      setSurfView(true);
    }
    shownMode = mode;
    const hints = camMode ? 'camera' : surfView ? 'surf' : editMode && mode === 'lineup' ? 'edit' : mode;
    $('modeTag').textContent = camMode ? 'Camera' : surfView ? 'In the water' : editMode && mode === 'lineup' ? 'Shaping the beach' : MODE_NAME[mode];
    $('camPanel').hidden = mode !== 'lineup' || surfView;
    const bar = $('keys');
    bar.textContent = '';
    for (const [k, what] of KEYS[hints]) {
      const item = document.createElement('span');
      const kb = document.createElement('kbd');
      kb.textContent = k;
      item.append(kb, ' ' + what);
      bar.appendChild(item);
    }
    bar.hidden = !KEYS[hints].length;
  }
  let last = 0, simAt = -1e9;
  let fpsEl = null, fpsSum = 0, fpsN = 0, fpsMax = 0;
  if (params.has('fps')) {
    fpsEl = document.createElement('div');
    fpsEl.style.cssText = 'position:fixed;left:50%;top:8px;transform:translateX(-50%);z-index:99;padding:3px 9px;border-radius:6px;background:rgba(20,30,36,.8);color:#ffe9a8;font:12px ui-monospace,monospace;pointer-events:none';
    document.body.appendChild(fpsEl);
  }
  function frame(ts) {
    const dt = clamp((ts - last) / 1000 || 0.016, 0.001, 0.05);
    if (fpsEl && last) {
      // debug, ?fps: frame time, averaged over half a second, with the worst frame in it
      fpsSum += ts - last;
      fpsMax = Math.max(fpsMax, ts - last);
      if (++fpsN >= 30) {
        fpsEl.textContent = (fpsSum / fpsN).toFixed(1) + ' ms  (worst ' + fpsMax.toFixed(0) + ')  ' + Math.round((1000 * fpsN) / fpsSum) + ' fps';
        fpsSum = fpsN = fpsMax = 0;
      }
    }
    last = ts;
    clock += dt;
    if (mode !== shownMode) showMode();
    if (mode === 'lineup') {
      // Dragging a slider or a dot asks for a new sea every frame. Fifteen a second is plenty.
      if (dirty && ts - simAt > 66) {
        simAt = ts;
        recompute();
      }
      stepLineup(dt);
      // In the water the waves are drawn as they are on a ride, with lines up the face. They
      // bend back toward whichever side the last ride peeled from, so nothing jumps at the pop-up.
      const fl = rideSign || (spot && spot.peelSign) || 1;
      tubeNow = surfView && spot ? clamp((spot.hollow || 0) * 2, 0, 1) : 0;
      mapView.faceLines(surfView ? [-S.sample(sim.sw1.dy, me.x, me.y) * fl, S.sample(sim.sw1.dx, me.x, me.y) * fl] : null, tubeNow);
      mapView.setSurfer(me.x, me.y, mouse.drag && mouse.drag.type === 'me' ? 0.6 : waterLift(me.x, me.y) - (me.dive > 0 ? 0.75 * Math.sin(Math.PI * Math.pow(1 - me.dive / DIVE_SECS, 0.8)) : 0), me.heading, me.paddling, clock, dt, surfView, null, me.dive > 0 ? clamp(1 - me.dive / DIVE_SECS, 0.001, 1) : DBG_DIVE);
      if (surfView) surfCam(dt);
      else stepCamAnim(dt);
      mapView.render(clock);
      drawLineup();
    } else {
      if (mode === 'ride') {
        // two half steps keep the steering crisp on slow frames
        stepRideMode(dt / 2, clock - dt / 2);
        if (mode === 'ride') stepRideMode(dt / 2, clock);
      } else if (mode === 'wipeout') {
        wipeT += dt;
        if (wipeT > 1.3) mode = 'summary';
      }
      const live = mode === 'summary' ? 0 : dt;
      stepFx(live);
      drawRideWorld(dt);
      drawRideHud();
      if (mode === 'summary') drawSummary();
    }
    window.requestAnimationFrame(frame);
  }

  if (params.get('select')) sel = { type: params.get('select')[0] === 's' ? 'shore' : 'feat', i: parseInt(params.get('select').slice(1), 10) }; // debug: s3 or f0
  // ---- The camera ---------------------------------------------------------------------
  // Two cameras. Normally it circles the surfer: tilt, turn, zoom. Camera mode (the
  // button, or C) is a fly camera, like a first-person game: WASD moves you, two
  // fingers on the trackpad look around. It stays where you leave it.
  // The default: up on the bluff, a little back and off to the right, looking at the surfer.
  // The view from up on the south bluff at Hare Creek, looking north across the cove. Picked by eye.
  const FACTORY = { tilt: 20.2, yaw: -0.3, zoom: 2.3, follow: false, px: -0.3, py: -170.1, ph: 96.4, flip: false };
  // "Save as default" keeps a view of your own here. Reset goes back to it.
  let CAM0 = Object.assign({}, FACTORY), ownDefault = false;
  try {
    const d = JSON.parse(window.localStorage.getItem('swell.camDefault2') || 'null');
    if (d && typeof d.tilt === 'number') {
      CAM0 = Object.assign({}, FACTORY, d);
      ownDefault = true;
    }
  } catch (e) { /* fine */ }
  const cam = Object.assign({}, CAM0);
  let camMode = false, camDrag = null, camSaved = false;
  try {
    const saved = JSON.parse(window.localStorage.getItem('swell.cam8') || 'null');
    camSaved = !!saved;
    if (saved)
      Object.assign(cam, {
        tilt: clamp(typeof saved.tilt === 'number' ? saved.tilt : CAM0.tilt, -30, 90), yaw: +saved.yaw || 0, zoom: clamp(+saved.zoom || CAM0.zoom, 1, 10),
        follow: saved.follow !== false, px: +saved.px || 0, py: +saved.py || 0, ph: +saved.ph || 80, flip: !!saved.flip,
      });
  } catch (e) { /* fine */ }
  // opened straight onto a coast with a view of its own, or a first visit, with no camera of the visitor's own yet
  if ((params.get('preset') || (!camSaved && !ownDefault)) && inputs.view) Object.assign(cam, inputs.view);
  if (params.get('tilt')) cam.tilt = parseFloat(params.get('tilt')); // debug
  const SURF0 = params.get('surf'); // debug: start in the surfer view. surf=back looks over the shoulder
  if (params.get('yaw')) cam.yaw = parseFloat(params.get('yaw'));
  if (params.get('zoom')) cam.zoom = parseFloat(params.get('zoom'));
  if (params.get('at')) {
    const p = params.get('at').split(',').map(Number); // debug: x,y,height of a parked fly camera
    Object.assign(cam, { follow: false, px: p[0], py: p[1], ph: p[2] || 40 });
  }
  function showCam(save) {
    const free = !cam.follow;
    cam.tilt = clamp(cam.tilt, free ? -30 : 4, 90); // only the fly camera can look up at the sky
    cam.zoom = clamp(cam.zoom, 1, 10);
    cam.yaw = ((((cam.yaw + 180) % 360) + 360) % 360) - 180; // keep turning past the back
    cam.ph = clamp(cam.ph, 1.2, 700);
    cam.px = clamp(cam.px, -900, 900);
    cam.py = clamp(cam.py, -500, 1200);
    mapView.setView(cam.tilt, cam.yaw, cam.zoom, free ? { x: cam.px, y: cam.py, h: cam.ph } : null);
    const zoom = free ? mapView.viewInfo().zoom : cam.zoom;
    $('tilt').min = free ? -30 : 4;
    $('camFactory').hidden = !ownDefault;
    $('tilt').value = cam.tilt;
    $('yaw').value = cam.yaw;
    const t = Math.round(cam.tilt);
    $('tiltVal').textContent = t >= 89 ? 'straight down' : t < 0 ? -t + '° up' : t + '°';
    const y = Math.round(cam.yaw);
    $('yawVal').textContent = y === 0 ? 'straight out' : Math.abs(y) + '° ' + (y < 0 ? 'left' : 'right');
    $('zoom').value = zoom;
    $('zoom').disabled = free; // flying, you zoom by getting closer
    // zoomed out, the surfer is drawn bigger than life. Say how much.
    const big = mapView.viewInfo().big;
    $('zoomVal').textContent = (free ? Math.round(cam.ph) + ' m up, ' : zoom.toFixed(1) + '×, ') + (big <= 1.001 ? 'surfer life size' : 'surfer ' + big.toFixed(1) + '×');
    $('follow').checked = cam.follow;
    $('flip').checked = cam.flip;
    if (save && !editMode && !(camAnim && !camAnim.save))
      try {
        window.localStorage.setItem('swell.cam8', JSON.stringify(cam));
      } catch (e) { /* fine */ }
  }
  // Let go of the surfer: the fly camera starts exactly where the circling one is now.
  function freeCam() {
    if (!cam.follow) return;
    const v = mapView.viewInfo();
    Object.assign(cam, { follow: false, px: v.px, py: v.py, ph: v.h });
  }
  // Look around without moving. Degrees to the right, degrees down.
  function lookBy(right, down) {
    freeCam();
    const s = cam.flip ? -1 : 1;
    cam.yaw += right * s;
    cam.tilt += down * s;
    showCam(true);
  }
  // Move without turning. Meters: sideways, forward over the ground, up, and along the line of sight.
  function flyBy(right, fwd, up, along) {
    freeCam();
    const ya = (cam.yaw * Math.PI) / 180, p = (cam.tilt * Math.PI) / 180;
    const f = fwd + (along || 0) * Math.cos(p);
    cam.px += right * Math.cos(ya) + f * Math.sin(ya);
    cam.py += f * Math.cos(ya) - right * Math.sin(ya);
    cam.ph += up - (along || 0) * Math.sin(p);
    showCam(true);
  }
  // ---- Surfer view: down in the water, just behind your own shoulder, facing the beach ----
  let surfAfter = false, surfView = false, surfYaw = 180, surfLook = 0, surfH = 3, surfTilt = 5, surfSnap = false;
  function setSurfView(on) {
    on = on && mode === 'lineup';
    if (on && editMode) setEdit(false, true);
    if (on && camMode) setCamMode(false);
    surfView = on;
    sel = null;
    mouse.drag = null;
    if (on) {
      me.heading = Math.atan2(S.sample(sim.sw1.dy, me.x, me.y), S.sample(sim.sw1.dx, me.x, me.y)); // facing the beach
      me.turnV = 0;
      surfYaw = (Math.atan2(S.sample(sim.sw1.dx, me.x, me.y), S.sample(sim.sw1.dy, me.x, me.y)) * 180) / Math.PI;
      surfLook = 0;
      surfSnap = true; // start where the camera belongs, do not drift there
    } else showCam();
    shownMode = ''; // redraw the key hints
  }
  function surfCam(dt) {
    // the camera sits behind the surfer and looks the way they point
    const want = (Math.atan2(Math.cos(me.heading), Math.sin(me.heading)) * 180) / Math.PI;
    surfYaw += ((((want - surfYaw) % 360) + 540) % 360 - 180) * (surfSnap ? 1 : Math.min(1, dt * 5));
    surfLook += ((keys.q ? 1 : 0) - surfLook) * Math.min(1, dt * 7); // hold Q: look back at what is coming
    const yaw = surfYaw + 180 * surfLook, ya = (yaw * Math.PI) / 180;
    const cx = me.x - Math.sin(ya) * 8.5, cy = me.y - Math.cos(ya) * 8.5;
    // Stay above the highest water anywhere between the camera and the surfer. A crest standing
    // between the two would otherwise hide the surfer just when it matters.
    let top = 0;
    for (let k = 0; k <= 8; k++) {
      const px = cx + ((me.x - cx) * k) / 8, py = cy + ((me.y - cy) * k) / 8;
      if (S.sample(sim.h, px, py) > 0) top = Math.max(top, waterLift(px, py));
    }
    top *= mapView.vex();
    surfH += (top + 3.4 - surfH) * (surfSnap ? 1 : Math.min(1, dt * 6));
    // Aim at the surfer, not the horizon. When a wave lifts the camera first and the surfer is
    // still down in the trough ahead of it, a level camera looks clean over their head.
    const down = (Math.atan2(surfH - (waterLift(me.x, me.y) * mapView.vex() + 0.5), 8.5) * 180) / Math.PI;
    surfTilt += (clamp(down - 9, -4, 45) - surfTilt) * (surfSnap ? 1 : Math.min(1, dt * 8));
    surfSnap = false; // the surfer sits a little below the middle
    mapView.setView(surfTilt, yaw, 0, { x: cx, y: cy, h: surfH });
  }
  // ---- Shaping the beach. The coast is locked until you switch this on. Then the dots appear
  // and the camera climbs to look almost straight down on the whole cove, bluffs and all.
  const EDIT_VIEW = { tilt: 70, yaw: 0, px: 0, py: -68, ph: 470 };
  // The shaping view, raised and pushed seaward until the furthest dot is inside the picture.
  function editView() {
    let top = 0;
    for (const p of inputs.shore) top = Math.max(top, p.y);
    for (const f of inputs.features || []) top = Math.max(top, f.y + (f.r || 0) * 0.5);
    const k = Math.max(1, (top + 30 + 68) / 328); // at k = 1 the picture reaches about y = 260
    return Object.assign({}, EDIT_VIEW, { ph: EDIT_VIEW.ph * k, py: EDIT_VIEW.py - 60 * (k - 1) });
  }
  function setEdit(on, quick) {
    on = !!on && mode === 'lineup';
    if (on === editMode) return;
    if (on && surfView) setSurfView(false);
    editMode = on;
    sel = null;
    mouse.drag = null;
    renderInspector();
    $('editBeach').classList.toggle('on', on);
    $('editBeach').textContent = on ? 'Done shaping' : 'Shape the beach';
    $('coastTools').hidden = !on;
    shownMode = ''; // redraw the key hints
    if (on) {
      // pressed again during the flight home: home is still where that flight was headed
      editBack = Object.assign({}, camAnim && camAnim.save ? camAnim.to : cam);
      freeCam(); // from wherever the camera is now
      camAnim = { to: editView(), t: 0, from: { tilt: cam.tilt, yaw: cam.yaw, px: cam.px, py: cam.py, ph: cam.ph } };
    } else if (editBack) {
      const back = editBack;
      editBack = null;
      if (quick || back.follow) {
        camAnim = null;
        Object.assign(cam, back);
        if (!quick) showCam(true);
      } else camAnim = { to: back, t: 0, from: { tilt: cam.tilt, yaw: cam.yaw, px: cam.px, py: cam.py, ph: cam.ph }, save: true };
    }
  }
  function stepCamAnim(dt) {
    if (!camAnim) return;
    const a = camAnim;
    a.t = Math.min(1, a.t + dt / 0.9);
    const e = a.t * a.t * (3 - 2 * a.t), turn = ((((a.to.yaw - a.from.yaw) % 360) + 540) % 360) - 180;
    cam.follow = false;
    cam.tilt = a.from.tilt + (a.to.tilt - a.from.tilt) * e;
    cam.yaw = a.from.yaw + turn * e;
    cam.px = a.from.px + (a.to.px - a.from.px) * e;
    cam.py = a.from.py + (a.to.py - a.from.py) * e;
    cam.ph = a.from.ph + (a.to.ph - a.from.ph) * e;
    if (a.t >= 1) camAnim = null;
    showCam(a.t >= 1 && !!a.save); // only the view you came back to is remembered
  }
  $('undoBeach').addEventListener('click', () => {
    undoBeach();
    $('undoBeach').blur();
  });
  $('editBeach').addEventListener('click', () => {
    setEdit(!editMode);
    $('editBeach').blur();
  });
  function setCamMode(on) {
    if (on && surfView) setSurfView(false);
    camMode = on && mode === 'lineup';
    camDrag = null;
    mouse.drag = null;
    if (camMode) freeCam();
    $('camMode').classList.toggle('on', camMode);
    $('camMode').textContent = camMode ? 'Done' : 'Move camera';
    canvas.style.cursor = camMode ? 'move' : 'default';
    shownMode = ''; // redraw the key hints
    showCam(true);
  }
  for (const id of ['tilt', 'yaw', 'zoom']) {
    $(id).addEventListener('input', () => {
      cam[id] = parseFloat($(id).value);
      showCam(true);
    });
    $(id).addEventListener('change', () => $(id).blur());
  }
  $('follow').addEventListener('change', () => {
    if ($('follow').checked) {
      // back to circling the surfer, from about as far away as you were
      cam.zoom = mapView.viewInfo().zoom;
      cam.follow = true;
      if (camMode) setCamMode(false);
    } else freeCam();
    showCam(true);
    $('follow').blur();
  });
  $('flip').addEventListener('change', () => {
    cam.flip = $('flip').checked;
    showCam(true);
    $('flip').blur();
  });
  $('camMode').addEventListener('click', () => {
    setCamMode(!camMode);
    $('camMode').blur();
  });
  // Back to the default view. While the beach is being shaped that is where you will land when done.
  function resetCam() {
    if (camMode) setCamMode(false);
    if (editMode) {
      editBack = Object.assign({}, CAM0, { flip: cam.flip });
      return say('The camera will go back to the default view when you are done shaping.');
    }
    camAnim = null;
    Object.assign(cam, CAM0, { flip: cam.flip });
    showCam(true);
  }
  $('camSave').addEventListener('click', () => {
    // whatever you are looking at now becomes the view the game opens with
    if (editMode || camAnim) {
      $('camSave').blur();
      return say('Finish shaping the beach first. This bird\'s-eye view is only for that.');
    }
    CAM0 = Object.assign({}, cam);
    ownDefault = true;
    try {
      window.localStorage.setItem('swell.camDefault2', JSON.stringify(CAM0));
    } catch (e) { /* fine */ }
    showCam(true);
    say('Saved. The game will open on this view, and Reset returns to it.');
    $('camSave').blur();
  });
  $('camFactory').addEventListener('click', () => {
    CAM0 = Object.assign({}, FACTORY);
    ownDefault = false;
    try {
      window.localStorage.removeItem('swell.camDefault2');
    } catch (e) { /* fine */ }
    resetCam();
    $('camFactory').blur();
  });
  $('camReset').addEventListener('click', () => {
    resetCam();
    $('camReset').blur();
  });
  // Safari reports trackpad pinch and twist as its own gesture events
  let gest = null;
  canvas.addEventListener('gesturestart', (e) => {
    if (!camMode) return;
    e.preventDefault();
    gest = { scale: 1, rot: 0 };
  });
  canvas.addEventListener('gesturechange', (e) => {
    if (!camMode || !gest) return;
    e.preventDefault();
    flyBy(0, 0, 0, Math.log(e.scale / gest.scale) * Math.max(15, cam.ph) * 1.5); // pinch out to move in
    cam.yaw -= e.rotation - gest.rot;
    gest = { scale: e.scale, rot: e.rotation };
    showCam(true);
  });
  canvas.addEventListener('gestureend', () => (gest = null));
  showCam(false);
  // the rays on the sign over the door
  for (let i = 0; i < 15; i++) {
    const a0 = Math.PI + (i / 15) * Math.PI, a1 = a0 + Math.PI / 15, R = 220, cx = 142, cy = 100;
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p.setAttribute('d', 'M' + cx + ' ' + cy + ' L' + (cx + R * Math.cos(a0)) + ' ' + (cy + R * Math.sin(a0)) + ' L' + (cx + R * Math.cos(a1)) + ' ' + (cy + R * Math.sin(a1)) + ' Z');
    p.setAttribute('fill', i % 2 ? '#ffd166' : '#f59a3a');
    p.setAttribute('opacity', '0.75');
    $('rays').appendChild(p);
  }
  syncControls();
  renderInspector();
  resize();
  recompute();
  placeMe();
  clock = parseFloat(params.get('clock') || '0'); // debug: start the swell at a given moment
  if (AUTO && spot) {
    // debug: sit on the best peak, stand up on the first wave that will have you, and
    // fast-forward so a screenshot lands mid-ride
    me.x = spot.x;
    me.y = spot.y;
    let p = null;
    for (let k = 0; k < 4000; k++, clock += 0.05) {
      p = S.popUp(sim, me.x, me.y, clock, S.PADDLE_MAX);
      if (p.ok && p.u > (p.lo + p.hi) / 2) break;
    }
    if (p && p.ok) {
      startRideWorld(p);
      const n = Math.round(parseFloat(params.get('t') || '0') * 60);
      for (let i = 0; i < n && mode === 'ride'; i++) {
        clock += 1 / 60;
        stepRideMode(1 / 60, clock);
      }
    }
  }
  if (SURF0 !== null && !AUTO) {
    setSurfView(true);
    if (SURF0 === 'back') keys.q = true, (surfLook = 1);
  }
  if (params.get('edit') !== null || params.get('select')) {
    // debug: start in the beach-shaping view, already up there
    const s0 = sel;
    setEdit(true);
    sel = s0;
    camAnim = null;
    Object.assign(cam, editView(), { follow: false });
    showCam(false);
    renderInspector();
  }
  openLinked();
  window.__swell = { get mode() { return mode; }, get ride() { return ride; }, get sim() { return sim; }, me, get inputs() { return inputs; }, session };
  window.requestAnimationFrame(frame);
})();
