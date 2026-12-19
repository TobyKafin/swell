// The 3D ride view. Reads the ride state from model.js and draws it. No physics here.
//
// World axes: X runs along the crest (same as the model's s). Y is up. The wave face
// looks toward +Z, which is the beach. The trough sits at z = 0 and flat water lies in
// front of it. The wave's shape depends only on distance from the curl, so the wave mesh
// is built once per ride and simply slid along X as the curl advances.
import * as THREE from 'three';

const DEG = Math.PI / 180;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const rnd = (a, b) => a + Math.random() * (b - a);
const UP = new THREE.Vector3(0, 1, 0);

// ---- Wave cross-section -----------------------------------------------------
// At a distance d ahead of the curl, the face is a circular arc that starts flat at
// the trough and steepens to angle phiMax. Past that, the lip is a tighter arc that
// keeps curling by psi. In the barrel psi is about 200 degrees, which makes a tube.
function column(r, d, c) {
  const S = window.Swell;
  const Hf = S.faceLen(r, d + r.sC) * 0.5;
  const sh = Math.exp(-Math.max(d, 0) / r.Lsh);
  let phiMax = (50 + 38 * r.hollow) * (0.6 + 0.4 * sh) * DEG;
  if (d < 0) phiMax *= clamp(1 + d / 6, 0.65, 1);
  const base = (10 + 25 * r.hollow) * DEG;
  let psi = base;
  if (r.B > 0) {
    if (d >= 0 && d < r.B) psi = base + Math.pow(1 - d / r.B, 0.6) * (200 * DEG - base);
    else if (d < 0) psi = 200 * DEG * clamp(1 + d / 2, 0, 1);
  } else if (d < 0) psi = base * clamp(1 + d / 2, 0, 1);
  const Rl = Hf * (r.B > 0 ? 0.42 : 0.25);
  const lipFrac = clamp(psi / (Math.PI - phiMax), 0, 1);
  c.Hf = Hf;
  c.phiMax = phiMax;
  c.psi = psi;
  c.Rl = Rl;
  c.R = (Hf - Rl * (1 + Math.cos(phiMax)) * lipFrac) / (1 - Math.cos(phiMax));
  return c;
}
// w in [0,1] walks up the face, w in (1,2] walks along the lip. Writes z, h and the
// outward normal (nz, nh) into o.
function colPoint(c, w, o) {
  if (w <= 1) {
    const phi = w * c.phiMax;
    o.z = -c.R * Math.sin(phi);
    o.h = c.R * (1 - Math.cos(phi));
    o.nz = Math.sin(phi);
    o.nh = Math.cos(phi);
  } else {
    const sm = Math.sin(c.phiMax), cm = Math.cos(c.phiMax);
    const th = c.phiMax + c.psi * (w - 1);
    o.z = -c.R * sm + c.Rl * sm - c.Rl * Math.sin(th);
    o.h = c.R * (1 - cm) + c.Rl * cm - c.Rl * Math.cos(th);
    o.nz = Math.sin(th);
    o.nh = Math.cos(th);
  }
  return o;
}

// ---- Small texture factories -------------------------------------------------
function canvasTex(w, h, draw, srgb) {
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  draw(cv.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(cv);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
function skyTexture(grey) {
  const t = canvasTex(8, 256, (g, w, h) => {
    const gr = g.createLinearGradient(0, 0, 0, h);
    // v = 0 is the top of the sphere, 0.5 the horizon
    if (grey) {
      gr.addColorStop(0, '#5f6d75');
      gr.addColorStop(0.45, '#a9b4b8');
      gr.addColorStop(0.5, '#bcc5c7');
      gr.addColorStop(1, '#6d8088');
    } else {
      gr.addColorStop(0, '#6f9bb8');
      gr.addColorStop(0.38, '#b4ccd8');
      gr.addColorStop(0.5, '#e6eae8');
      gr.addColorStop(0.56, '#7fa6a8');
      gr.addColorStop(1, '#356d74');
    }
    g.fillStyle = gr;
    g.fillRect(0, 0, w, h);
  }, true);
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}
function noiseTexture() {
  return canvasTex(256, 256, (g, w, h) => {
    g.fillStyle = '#808080';
    g.fillRect(0, 0, w, h);
    for (let i = 0; i < 900; i++) {
      const x = Math.random() * w, y = Math.random() * h, rr = 3 + Math.random() * 14;
      const v = Math.random() < 0.5 ? 255 : 0;
      const gr = g.createRadialGradient(x, y, 0, x, y, rr);
      gr.addColorStop(0, 'rgba(' + v + ',' + v + ',' + v + ',0.22)');
      gr.addColorStop(1, 'rgba(' + v + ',' + v + ',' + v + ',0)');
      g.fillStyle = gr;
      for (const ox of [-w, 0, w]) for (const oy of [-h, 0, h]) {
        g.setTransform(1, 0, 0, 1, ox, oy);
        g.fillRect(x - rr, y - rr, rr * 2, rr * 2);
      }
    }
    g.setTransform(1, 0, 0, 1, 0, 0);
  });
}
// Faint foam lines that get dragged up the face.
function streakTexture() {
  return canvasTex(256, 256, (g, w, h) => {
    g.fillStyle = '#000';
    g.fillRect(0, 0, w, h);
    for (let i = 0; i < 70; i++) {
      const x = Math.random() * w, y = Math.random() * h, len = 30 + Math.random() * 110;
      const a = 0.08 + Math.random() * 0.35;
      const gr = g.createLinearGradient(0, y, 0, y + len);
      gr.addColorStop(0, 'rgba(255,255,255,0)');
      gr.addColorStop(0.5, 'rgba(255,255,255,' + a + ')');
      gr.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = gr;
      const wd = 1 + Math.random() * 2.5;
      for (const oy of [-h, 0]) g.fillRect(x, y + oy, wd, len);
    }
  });
}

export function createRideView(canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.toneMapping = THREE.NoToneMapping;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(48, 1, 0.1, 6000);
  let viewH = 600;

  // sky, light, reflections
  const skies = {}, envs = {};
  const pmrem = new THREE.PMREMGenerator(renderer);
  const skyMat = new THREE.MeshBasicMaterial({ side: THREE.BackSide, fog: false, depthWrite: false });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(3000, 24, 16), skyMat);
  scene.add(sky);
  for (const grey of [false, true]) {
    skies[grey] = skyTexture(grey);
    const sc = new THREE.Scene();
    sc.add(new THREE.Mesh(new THREE.SphereGeometry(100, 24, 16), new THREE.MeshBasicMaterial({ map: skies[grey], side: THREE.BackSide })));
    envs[grey] = pmrem.fromScene(sc).texture;
  }
  const hemi = new THREE.HemisphereLight(0xdff4ff, 0x245f66, 0.75);
  const sun = new THREE.DirectionalLight(0xfff2d6, 1.5);
  sun.position.set(0.55, 1, 0.5);
  scene.add(hemi, sun);
  scene.fog = new THREE.Fog(0xdfe5e4, 400, 3200);

  // water
  const bump = noiseTexture();
  const bumpSea = bump.clone();
  bumpSea.repeat.set(260, 260);
  const streak = streakTexture();
  const faceMat = new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.2, metalness: 0, side: THREE.DoubleSide,
    bumpMap: bump, bumpScale: 0.6, envMapIntensity: 0.6, emissive: 0xffffff, emissiveMap: streak, emissiveIntensity: 0.22,
  });
  const seaMat = new THREE.MeshStandardMaterial({ color: 0x2a7078, roughness: 0.22, metalness: 0, envMapIntensity: 0.7, bumpMap: bumpSea, bumpScale: 0.8 });
  const sea = new THREE.Mesh(new THREE.PlaneGeometry(6000, 6000), seaMat);
  sea.rotation.x = -Math.PI / 2;
  sea.position.y = -0.03;
  scene.add(sea);
  let face = null;

  // whitewater pile, rebuilt every frame so it can boil
  const FN = 110, FM = 14;
  const foamGeo = new THREE.BufferGeometry();
  const foamPos = new Float32Array(FN * (FM + 1) * 3);
  foamGeo.setAttribute('position', new THREE.BufferAttribute(foamPos, 3));
  {
    const idx = [];
    for (let i = 0; i < FN - 1; i++)
      for (let m = 0; m < FM; m++) {
        const a = i * (FM + 1) + m, b = a + FM + 1;
        idx.push(a, a + 1, b, b, a + 1, b + 1);
      }
    foamGeo.setIndex(idx);
  }
  const foamMat = new THREE.MeshStandardMaterial({ color: 0xf6fbfa, roughness: 1, metalness: 0, side: THREE.DoubleSide });
  const foam = new THREE.Mesh(foamGeo, foamMat);
  foam.frustumCulled = false;
  scene.add(foam);
  let foamD = [];

  // spray
  const PN = 3200;
  const pPos = new Float32Array(PN * 3), pVel = new Float32Array(PN * 3);
  const pAlpha = new Float32Array(PN), pSize = new Float32Array(PN), pLife = new Float32Array(PN), pMax = new Float32Array(PN);
  let pNext = 0;
  const pGeo = new THREE.BufferGeometry();
  pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
  pGeo.setAttribute('aAlpha', new THREE.BufferAttribute(pAlpha, 1));
  pGeo.setAttribute('aSize', new THREE.BufferAttribute(pSize, 1));
  const pMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: { uScale: { value: 600 } },
    vertexShader:
      'attribute float aAlpha; attribute float aSize; uniform float uScale; varying float vA;' +
      'void main(){ vA = aAlpha; vec4 mv = modelViewMatrix * vec4(position, 1.0);' +
      'gl_PointSize = aSize * uScale / max(0.1, -mv.z); gl_Position = projectionMatrix * mv; }',
    fragmentShader:
      'varying float vA; void main(){ float d = length(gl_PointCoord - 0.5);' +
      'float a = smoothstep(0.5, 0.1, d) * vA; if (a < 0.01) discard; gl_FragColor = vec4(1.0, 1.0, 1.0, a); }',
  });
  const points = new THREE.Points(pGeo, pMat);
  points.frustumCulled = false;
  scene.add(points);
  function emit(x, y, z, vx, vy, vz, life, size) {
    const i = pNext;
    pNext = (pNext + 1) % PN;
    pPos[i * 3] = x; pPos[i * 3 + 1] = y; pPos[i * 3 + 2] = z;
    pVel[i * 3] = vx; pVel[i * 3 + 1] = vy; pVel[i * 3 + 2] = vz;
    pLife[i] = 0; pMax[i] = life; pSize[i] = size;
  }

  // wake ribbon
  const TN = 90;
  const tPos = new Float32Array(TN * 2 * 3), tCol = new Float32Array(TN * 2 * 4);
  const tGeo = new THREE.BufferGeometry();
  tGeo.setAttribute('position', new THREE.BufferAttribute(tPos, 3));
  tGeo.setAttribute('color', new THREE.BufferAttribute(tCol, 4));
  {
    const idx = [];
    for (let i = 0; i < TN - 1; i++) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 2, i * 2 + 1, i * 2 + 3);
    tGeo.setIndex(idx);
  }
  const trail = new THREE.Mesh(tGeo, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide }));
  trail.frustumCulled = false;
  scene.add(trail);

  // ---- Surfer: capsules and a board, posed by code ---------------------------
  const surfer = new THREE.Group();
  const boardG = new THREE.Group();
  const bodyG = new THREE.Group();
  surfer.add(boardG, bodyG);
  scene.add(surfer);
  const suitMat = new THREE.MeshStandardMaterial({ color: 0x1a2128, roughness: 0.7 });
  const skinMat = new THREE.MeshStandardMaterial({ color: 0xd9a57c, roughness: 0.8 });
  const board = new THREE.Mesh(new THREE.SphereGeometry(1, 28, 12), new THREE.MeshStandardMaterial({ color: 0xfff3d2, roughness: 0.35 }));
  board.scale.set(0.98, 0.035, 0.25);
  board.position.y = 0.035;
  boardG.add(board);
  const stripe = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.012, 0.03), new THREE.MeshStandardMaterial({ color: 0xe2583e, roughness: 0.5 }));
  stripe.position.y = 0.068;
  boardG.add(stripe);
  const limb = (rad, mat) => {
    const m = new THREE.Mesh(new THREE.CapsuleGeometry(rad, 1, 4, 10), mat);
    m.userData.rad = rad;
    bodyG.add(m);
    return m;
  };
  const L = {
    thighB: limb(0.075, suitMat), shinB: limb(0.06, suitMat), thighF: limb(0.075, suitMat), shinF: limb(0.06, suitMat),
    torso: limb(0.13, suitMat), armBU: limb(0.05, suitMat), armBL: limb(0.045, suitMat), armFU: limb(0.05, suitMat), armFL: limb(0.045, suitMat),
  };
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.115, 16, 12), skinMat);
  const handB = new THREE.Mesh(new THREE.SphereGeometry(0.055, 10, 8), skinMat);
  const handF = handB.clone();
  bodyG.add(head, handB, handF);
  const J = {};
  for (const k of ['footB', 'footF', 'kneeB', 'kneeF', 'hip', 'sh', 'elB', 'elF', 'hB', 'hF']) J[k] = new THREE.Vector3();
  const tmpDir = new THREE.Vector3();
  function setLimb(m, a, b) {
    tmpDir.subVectors(b, a);
    const len = tmpDir.length();
    m.position.addVectors(a, b).multiplyScalar(0.5);
    m.quaternion.setFromUnitVectors(UP, tmpDir.normalize());
    m.scale.set(1, len / (1 + 2 * m.userData.rad), 1);
  }
  // c: 1 standing tall, 0.55 tucked. tw: -1..1, shoulders twisting into the turn.
  function pose(c, tw) {
    const hipY = 0.42 * c + 0.2;
    J.footB.set(-0.4, 0.07, 0);
    J.footF.set(0.34, 0.07, 0);
    J.hip.set(-0.04, hipY, 0.02 + (1 - c) * 0.1);
    J.kneeB.set(-0.3, hipY * 0.56, 0.16);
    J.kneeF.set(0.3, hipY * 0.56, 0.16);
    J.sh.set(0.1 + tw * 0.06, hipY + 0.5 - (1 - c) * 0.14, 0.06 + (1 - c) * 0.22);
    J.hF.set(J.sh.x + 0.5, J.sh.y - 0.16 + tw * 0.12, J.sh.z + 0.14 + tw * 0.2);
    J.hB.set(J.sh.x - 0.5, J.sh.y - 0.04 - tw * 0.12, J.sh.z - 0.1 - tw * 0.2);
    J.elF.lerpVectors(J.sh, J.hF, 0.5).y -= 0.08;
    J.elB.lerpVectors(J.sh, J.hB, 0.5).y -= 0.08;
    setLimb(L.shinB, J.footB, J.kneeB);
    setLimb(L.thighB, J.kneeB, J.hip);
    setLimb(L.shinF, J.footF, J.kneeF);
    setLimb(L.thighF, J.kneeF, J.hip);
    setLimb(L.torso, J.hip, J.sh);
    setLimb(L.armFU, J.sh, J.elF);
    setLimb(L.armFL, J.elF, J.hF);
    setLimb(L.armBU, J.sh, J.elB);
    setLimb(L.armBL, J.elB, J.hB);
    head.position.set(J.sh.x + 0.05, J.sh.y + 0.21, J.sh.z + 0.03);
    handF.position.copy(J.hF);
    handB.position.copy(J.hB);
  }

  // ---- Mapping model coordinates onto the surface -----------------------------
  const col = {}, pt = {};
  function surface(r, s, y, P, N, Tv) {
    if (y < 0) {
      P.set(s, 0, -y * 0.6);
      N.set(0, 1, 0);
      Tv.set(0, 0, -1);
      return;
    }
    column(r, s - r.sC, col);
    const w = Math.min(1, y / window.Swell.faceLen(r, s));
    colPoint(col, w, pt);
    P.set(s, pt.h, pt.z);
    N.set(0, pt.nh, pt.nz);
    Tv.set(0, pt.nz, -pt.nh);
  }

  function buildFace(r) {
    if (face) {
      scene.remove(face);
      face.geometry.dispose();
    }
    // sample densely around the curl and the barrel, sparsely far away
    const ds = [];
    const lo = -(140 + 70 * r.Hb), hi = 90 + 45 * r.Hb;
    let d = -3, step = 0.3;
    while (d > lo) {
      ds.unshift(d);
      step *= 1.1;
      d -= step;
    }
    const fine = Math.max(0.12, Math.min(0.3, (r.B + 6) / 60));
    for (d = -3 + fine; d < r.B + 3; d += fine) ds.push(d);
    step = fine;
    while (d < hi) {
      ds.push(d);
      step *= 1.1;
      d += step;
    }
    const NF = 22, NL = 18, NR = NF + NL + 1, NS = ds.length;
    const pos = new Float32Array(NS * NR * 3), colr = new Float32Array(NS * NR * 3), uv = new Float32Array(NS * NR * 2);
    const cTrough = new THREE.Color(0x7fb8a4), cMid = new THREE.Color(0x2c7f80), cDeep = new THREE.Color(0x0e4a55);
    const cGlow = new THREE.Color(0x8fd3a6), cWhite = new THREE.Color(0xf3fffb), cFoam = new THREE.Color(0xd9efec), cGrey = new THREE.Color(0x6f8d90);
    const cc = new THREE.Color();
    const c = {}, o = {};
    for (let i = 0; i < NS; i++) {
      column(r, ds[i], c);
      for (let j = 0; j < NR; j++) {
        const w = j <= NF ? j / NF : 1 + (j - NF) / NL;
        colPoint(c, w, o);
        const k = i * NR + j;
        pos[k * 3] = ds[i];
        pos[k * 3 + 1] = o.h;
        pos[k * 3 + 2] = o.z;
        uv[k * 2] = ds[i] / (5 + 2 * r.Hb);
        uv[k * 2 + 1] = w * 0.9;
        if (w <= 1) {
          if (w < 0.5) cc.lerpColors(cTrough, cMid, w / 0.5);
          else cc.lerpColors(cMid, cDeep, (w - 0.5) / 0.5);
          cc.lerp(cGlow, smooth(0.72, 1, w) * (0.3 + 0.45 * r.hollow));
        } else {
          cc.lerpColors(cDeep, cGlow, 0.3 + 0.45 * r.hollow);
          cc.lerp(cWhite, Math.pow(w - 1, 1.6) * clamp(c.psi / (60 * DEG), 0.35, 1));
        }
        if (ds[i] < 0) cc.lerp(cFoam, clamp(-ds[i] / 2.5, 0, 1) * 0.75);
        cc.lerp(cGrey, r.chop * 0.55);
        colr[k * 3] = cc.r;
        colr[k * 3 + 1] = cc.g;
        colr[k * 3 + 2] = cc.b;
      }
    }
    const idx = [];
    for (let i = 0; i < NS - 1; i++)
      for (let j = 0; j < NR - 1; j++) {
        const a = i * NR + j, b = a + NR;
        idx.push(a, b, a + 1, a + 1, b, b + 1);
      }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colr, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    face = new THREE.Mesh(geo, faceMat);
    face.frustumCulled = false;
    scene.add(face);

    foamD = [];
    d = 0.6;
    step = 0.35;
    for (let i = 0; i < FN; i++) {
      foamD.push(d);
      d -= step;
      step *= 1.05;
    }
  }

  function updateFoam(r, t) {
    const c = {};
    for (let i = 0; i < FN; i++) {
      const d = foamD[i];
      column(r, Math.min(d, 0), c);
      const grow = smooth(0.6, -1.5, d); // 0 at the leading edge, 1 once fully broken
      const age = clamp(1 + d / (7 * r.Lsh), 0.5, 1);
      const rh = c.Hf * 0.55 * grow * age;
      const zf = c.Hf * (0.55 + 0.5 * grow), zb = -c.Hf * (0.9 + 0.3 * grow);
      for (let m = 0; m <= FM; m++) {
        const a = (Math.PI * m) / FM;
        const n = 1 + 0.14 * Math.sin(d * 0.9 + m * 0.8 + t * 5) + 0.09 * Math.sin(d * 2.3 - m * 1.3 - t * 8);
        const k = (i * (FM + 1) + m) * 3;
        foamPos[k] = d;
        foamPos[k + 1] = Math.max(-0.05, rh * Math.sin(a) * n) - 0.04;
        foamPos[k + 2] = lerp(zf, zb, m / FM) + 0.12 * c.Hf * Math.sin(d * 1.7 + t * 4) * Math.sin(a);
      }
    }
    foamGeo.attributes.position.needsUpdate = true;
    foamGeo.computeVertexNormals();
  }

  // ---- Per-frame ----------------------------------------------------------------
  const P = new THREE.Vector3(), N = new THREE.Vector3(), Tv = new THREE.Vector3();
  const F = new THREE.Vector3(), Zb = new THREE.Vector3(), Nb = new THREE.Vector3(), up2 = new THREE.Vector3();
  const mBasis = new THREE.Matrix4(), qA = new THREE.Quaternion(), qB = new THREE.Quaternion();
  const camPos = new THREE.Vector3(), camLook = new THREE.Vector3(), wantPos = new THREE.Vector3(), wantLook = new THREE.Vector3();
  const P2 = new THREE.Vector3(), N2 = new THREE.Vector3(), T2 = new THREE.Vector3(), side = new THREE.Vector3(), dirv = new THREE.Vector3();
  let camS = 0, prevTh = 0, thRate = 0, lean = 0, crouch = 1, acc = { curl: 0, pile: 0, lip: 0, wake: 0 }, burst = false, firstFrame = true;

  function start(r, cond) {
    const grey = r.chop > 0.55;
    skyMat.map = skies[grey];
    skyMat.needsUpdate = true;
    scene.environment = envs[grey];
    scene.fog.color.set(grey ? 0xbcc5c7 : 0xdfe5e4);
    seaMat.color.set(grey ? 0x4f8085 : 0x2a7078);
    sun.intensity = grey ? 0.5 : 1.5;
    hemi.intensity = grey ? 1.0 : 0.75;
    faceMat.bumpScale = 0.3 + 2.2 * r.chop;
    seaMat.bumpScale = 0.5 + 2.5 * r.chop;
    bump.repeat.set(1, 1);
    buildFace(r);
    pAlpha.fill(0);
    pMax.fill(0);
    camS = r.s;
    prevTh = r.th;
    thRate = 0;
    lean = 0;
    burst = false;
    firstFrame = true;
  }

  function placeSurfer(r, st, dt) {
    surface(r, r.s, r.y, P, N, Tv);
    const vs = r.vs === undefined ? 1 : r.vs, vy = r.vy || 0;
    F.set(vs, 0, 0).addScaledVector(Tv, vy).normalize();
    Zb.crossVectors(F, N).normalize();
    Nb.crossVectors(Zb, F);
    mBasis.makeBasis(F, Nb, Zb);
    qA.setFromRotationMatrix(mBasis);
    boardG.quaternion.copy(qA);

    if (dt > 0) thRate = lerp(thRate, (r.th - prevTh) / dt, Math.min(1, dt * 10));
    prevTh = r.th;
    lean = lerp(lean, clamp(thRate * 0.22, -0.55, 0.55), Math.min(1, dt * 8));
    const speed = clamp(r.q / (2.2 * r.c), 0, 1);
    const wantCrouch = 1 - 0.28 * speed - 0.2 * (r.inBarrel ? 1 : 0) - 0.25 * Math.abs(lean);
    crouch = lerp(crouch, clamp(wantCrouch, 0.5, 1), Math.min(1, dt * 6));
    // The body stands more upright than the face it is riding, and leans into turns.
    up2.copy(Nb).lerp(UP, 0.85).addScaledVector(Zb, -lean * 0.9).normalize();
    dirv.copy(F).addScaledVector(up2, -F.dot(up2)).normalize();
    side.crossVectors(dirv, up2);
    mBasis.makeBasis(dirv, up2, side);
    qB.setFromRotationMatrix(mBasis);
    bodyG.quaternion.copy(qB);
    pose(crouch, clamp(lean * 1.8, -1, 1));

    surfer.position.copy(P);
    surfer.scale.setScalar(0.9);
    surfer.rotation.set(0, 0, 0);
    if (st.mode === 'wipeout') {
      surfer.position.y -= st.wipeT * 0.9;
      surfer.position.x -= st.wipeT * 1.5;
      surfer.rotation.set(st.wipeT * 7, st.wipeT * 3, st.wipeT * 5);
    }
  }

  function spray(r, st, dt) {
    const k = Math.sqrt(r.Hb);
    const live = st.mode !== 'summary';
    if (live) {
      // where the lip lands
      acc.curl += dt * 140 * k;
      while (acc.curl > 1) {
        acc.curl--;
        emit(r.sC + rnd(-2.5, 0.6), rnd(0, 0.3 * r.Hb), rnd(-0.5, 0.9) * r.Hb, rnd(-1.5, 2.5), rnd(1.5, 4.5) * k, rnd(-0.5, 3) * k, rnd(0.5, 1.2), rnd(0.25, 0.7) * k);
      }
      // mist over the whitewater
      // big soft puffs that sit on the whitewater and hide its bones
      acc.pile += dt * 420;
      while (acc.pile > 1) {
        acc.pile--;
        const d = -Math.pow(Math.random(), 1.8) * (40 + 20 * r.Hb);
        const near = clamp(1 + d / 12, 0.35, 1);
        emit(r.sC + d, rnd(0.15, 0.75) * r.Hb * near, rnd(-0.9, 1.3) * r.Hb, rnd(-0.8, 0.8), rnd(0.2, 1.8) * k * near, rnd(0, 1.6) * k, rnd(0.6, 1.3), rnd(0.6, 1.6) * k);
      }
      // offshore wind tearing the top off
      if (st.blow > 0.1) {
        acc.lip += dt * 160 * st.blow;
        const c = {}, o = {};
        while (acc.lip > 1) {
          acc.lip--;
          const d = Math.random() * 45;
          column(r, d, c);
          colPoint(c, 1.5, o);
          emit(r.sC + d, o.h + 0.05, o.z, rnd(-0.5, 0.5), rnd(0.8, 2.2), -rnd(2, 5) * st.blow, rnd(0.5, 1.1), rnd(0.2, 0.5) * k);
        }
      }
    }
    if (st.mode === 'ride' && r.y > -0.5 && r.d > -1) {
      // spray off the rail, a lot more of it when turning hard
      acc.wake += dt * (12 + Math.min(260, Math.abs(thRate) * r.q * 9));
      const sgn = thRate >= 0 ? -1 : 1;
      const hard = clamp(Math.abs(thRate) / 2.5, 0, 1);
      while (acc.wake > 1) {
        acc.wake--;
        emit(
          P.x - F.x * 0.7 + rnd(-0.15, 0.15), P.y - F.y * 0.7 + 0.05, P.z - F.z * 0.7 + rnd(-0.15, 0.15),
          -F.x * 2 + Nb.x * (1.5 + 3.5 * hard) + Zb.x * sgn * 3 * hard + rnd(-0.6, 0.6),
          -F.y * 2 + Nb.y * (1.5 + 3.5 * hard) + Zb.y * sgn * 3 * hard + rnd(0, 1.2),
          -F.z * 2 + Nb.z * (1.5 + 3.5 * hard) + Zb.z * sgn * 3 * hard + rnd(-0.6, 0.6),
          rnd(0.3, 0.75), rnd(0.12, 0.3) * (1 + hard)
        );
      }
    }
    if (st.mode === 'wipeout' && !burst) {
      burst = true;
      for (let i = 0; i < 110; i++) emit(P.x + rnd(-0.5, 0.5), P.y + rnd(0, 0.4), P.z + rnd(-0.5, 0.5), rnd(-4, 4), rnd(2, 7) * k, rnd(-3, 4), rnd(0.5, 1.2), rnd(0.15, 0.45) * k);
    }
    for (let i = 0; i < PN; i++) {
      if (pLife[i] >= pMax[i]) {
        pAlpha[i] = 0;
        continue;
      }
      pLife[i] += dt;
      pVel[i * 3 + 1] -= 7 * dt;
      pPos[i * 3] += pVel[i * 3] * dt;
      pPos[i * 3 + 1] += pVel[i * 3 + 1] * dt;
      pPos[i * 3 + 2] += pVel[i * 3 + 2] * dt;
      const f = pLife[i] / pMax[i];
      pAlpha[i] = pPos[i * 3 + 1] < -0.1 ? 0 : 0.6 * Math.min(1, f * 8) * (1 - f);
    }
    pGeo.attributes.position.needsUpdate = true;
    pGeo.attributes.aAlpha.needsUpdate = true;
    pGeo.attributes.aSize.needsUpdate = true;
  }

  function updateTrail(r, pts) {
    const n = pts.length;
    for (let i = 0; i < TN; i++) {
      const a = i * 2;
      if (i >= n) {
        // park unused vertices on the last real point so they draw nothing
        for (const q of [a, a + 1]) {
          tPos[q * 3] = P2.x; tPos[q * 3 + 1] = P2.y; tPos[q * 3 + 2] = P2.z;
          tCol[q * 4 + 3] = 0;
        }
        continue;
      }
      const p = pts[i], nx = pts[Math.min(n - 1, i + 1)], pv = pts[Math.max(0, i - 1)];
      surface(r, p.s, p.y, P2, N2, T2);
      dirv.set(nx.s - pv.s, 0, 0).addScaledVector(T2, nx.y - pv.y);
      if (dirv.lengthSq() < 1e-8) dirv.set(1, 0, 0);
      side.crossVectors(N2, dirv.normalize()).normalize();
      const age = 1 - i / Math.max(1, n - 1); // 1 oldest, 0 newest
      const wdt = 0.1 + 0.5 * age;
      const gone = p.y > window.Swell.faceLen(r, p.s) || p.s < r.sC || p.y < 0;
      const al = gone ? 0 : 0.6 * (1 - age) * Math.min(1, i / 3 + 0.2);
      for (const [q, sg] of [[a, 1], [a + 1, -1]]) {
        tPos[q * 3] = P2.x + side.x * wdt * sg + N2.x * 0.04;
        tPos[q * 3 + 1] = P2.y + side.y * wdt * sg + N2.y * 0.04;
        tPos[q * 3 + 2] = P2.z + side.z * wdt * sg + N2.z * 0.04;
        tCol[q * 4] = tCol[q * 4 + 1] = tCol[q * 4 + 2] = 1;
        tCol[q * 4 + 3] = al;
      }
    }
    tGeo.attributes.position.needsUpdate = true;
    tGeo.attributes.color.needsUpdate = true;
  }

  // st: { mode, wipeT, dt, clock, trail, blow, barrel }
  function render(r, st) {
    const dt = st.dt;
    face.position.x = r.sC;
    foam.position.x = r.sC;
    updateFoam(r, st.clock);

    // textures: streaks and ripples stay put in the world while the water climbs the face
    const tile = 5 + 2 * r.Hb;
    streak.offset.set(r.sC / tile, -(st.clock * r.c * 0.45) / (2 * r.Hb));
    bump.offset.set(r.sC / tile, -(st.clock * r.c * 0.45) / (2 * r.Hb));
    bumpSea.offset.y = (st.clock * r.c) / (6000 / 260);

    placeSurfer(r, st, dt);
    if (firstFrame) {
      // the wave has been breaking for a while before you stood up
      const pre = { mode: 'prewarm', blow: st.blow };
      for (let i = 0; i < 40; i++) spray(r, pre, 1 / 30);
    }
    spray(r, st, dt);
    updateTrail(r, st.trail);

    // camera: ahead of the surfer and out toward the beach, looking back at the curl
    const k = r.Hb, g = st.barrel;
    camS = lerp(camS, r.s, firstFrame ? 1 : Math.min(1, dt * 5));
    const a = 3.2 + 1.7 * k + g * 0.8 * k;
    const b = lerp(4.2 + 2.3 * k, 1.8 + 1.2 * k, g);
    const hgt = lerp(1.1 + 0.55 * k, 0.6 + 0.4 * k, g);
    wantPos.set(camS + a, hgt, b);
    wantLook.set(camS - 1.0 - 0.9 * k, lerp(0.55 * k, P.y, 0.5) + 0.35, lerp(-0.45 * k, P.z, 0.5));
    const cl = firstFrame ? 1 : Math.min(1, dt * 4);
    camPos.lerp(wantPos, cl);
    camLook.lerp(wantLook, cl);
    camPos.x = wantPos.x;
    camLook.x = wantLook.x;
    camera.position.copy(camPos);
    camera.lookAt(camLook);
    sky.position.copy(camPos);
    sea.position.x = Math.round(camPos.x / 100) * 100;
    firstFrame = false;

    renderer.render(scene, camera);
  }

  const pv = new THREE.Vector3();
  function project(r, s, y, viewW, vH) {
    surface(r, s, y, pv, N2, T2);
    pv.project(camera);
    return { x: (pv.x * 0.5 + 0.5) * viewW, y: (-pv.y * 0.5 + 0.5) * vH };
  }

  function resize(w, h) {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    viewH = h;
    renderer.setPixelRatio(dpr);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    pMat.uniforms.uScale.value = (viewH * dpr) / (2 * Math.tan((camera.fov * DEG) / 2));
  }

  return { start, render, project, resize };
}
