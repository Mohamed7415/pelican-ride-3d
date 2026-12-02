/* ==========================================================================
 *  鹈鹕骑行 · Pelican on a Bicycle
 *  A fully procedural Three.js scene — no textures, no models, no assets.
 *
 *  Everything (sky, ocean, island, lighthouse, palms, bicycle, pelican,
 *  scarf, motes, post-processing, camera) is generated at runtime.
 *
 *  Audio lives in ./audio.js (procedural Web Audio) and is optional:
 *  a failed import only degrades sound, never the visuals.
 * ========================================================================== */

import * as THREE from 'three';

/* --------------------------------------------------------------------------
 *  0. Constants, tiny helpers, URL state
 * ------------------------------------------------------------------------ */
const TAU = Math.PI * 2;
const UP = new THREE.Vector3(0, 1, 0);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const smoothstep = (e0, e1, x) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};
const damp = (a, b, lambda, dt) => lerp(a, b, 1 - Math.exp(-lambda * Math.max(0, dt)));
const dampAngle = (a, b, lambda, dt) => {
  const d = (((b - a + Math.PI) % TAU) + TAU) % TAU - Math.PI;
  return a + d * (1 - Math.exp(-lambda * Math.max(0, dt)));
};
const V3 = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const rr = (a, b) => a + (b - a) * rng();
const nextFrame = () => new Promise((res) => requestAnimationFrame(res));

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const Q = new URLSearchParams(location.search);
const qNum = (k, d) => {
  const v = parseFloat(Q.get(k));
  return Number.isFinite(v) ? v : d;
};
const REDUCED = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const state = {
  paused: Q.get('freeze') === '1',
  speed: clamp(qNum('speed', 1), 0.05, 2),
  night: clamp(qNum('night', 0.14), 0, 1),
  mode: ['hero', 'chase', 'orbit', 'cinema'].includes(Q.get('mode')) ? Q.get('mode') : 'hero',
  ui: Q.get('ui') !== '0',
  quality: Q.get('quality') || 'auto',
  sound: false,
  dprCap: 1.75,
  posterScale: 1,
  bloom: true,
};

const rng = mulberry32(Math.floor(qNum('seed', 20251202)) >>> 0);
const errors = [];

/* --------------------------------------------------------------------------
 *  Palette
 * ------------------------------------------------------------------------ */
const PAL = {
  cream: 0xf7e9c4,
  creamDeep: 0xead6ab,
  sand: 0xe0c193,
  grass: 0x7fa86a,
  grassDeep: 0x5c8750,
  teal: 0x2a9d8f,
  tealDeep: 0x1b6f68,
  coral: 0xff7a55,
  gold: 0xffd166,
  beak: 0xf0c07a,
  beakTip: 0xff9761,
  pouch: 0xef9d70,
  leg: 0xe9a23b,
  navy: 0x0b1020,
  wood: 0xb5835a,
  woodDeep: 0x6f4c2e,
  rock: 0x7d8494,
  metal: 0xc6d0dd,
  rubber: 0x181a22,
  glass: 0xfff2c8,
};

/* --------------------------------------------------------------------------
 *  1. DOM + API surface
 * ------------------------------------------------------------------------ */
const $ = (sel) => document.querySelector(sel);
const canvas = $('#stage');
const loaderEl = $('#loader');
const loaderSub = $('#loader-sub');
const loaderFill = $('#loader-fill');
const loaderPct = $('#loader-pct');
const toastEl = $('#toast');
const hintEl = $('#hint');

const api = {
  ready: false,
  fps: 0,
  errors,
  mode: state.mode,
  night: state.night,
  speed: state.speed,
  paused: state.paused,
  info: () => ({}),
  setMode: (m) => setMode(m),
  setNight: (n) => setNight(n),
  setSpeed: (s) => setSpeed(s),
  setPaused: (p) => setPaused(p),
  setUI: (v) => setUI(v),
  snapshot: () => savePoster(),
};
window.__PELICAN__ = api;

let toastTimer = 0;
function toast(msg, ms = 2000) {
  if (!toastEl) return;
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), ms);
}

function setProgress(p, text) {
  if (loaderFill) loaderFill.style.width = `${p}%`;
  if (loaderPct) loaderPct.textContent = `${Math.round(p)}%`;
  if (loaderSub && text) loaderSub.textContent = text;
}

function setUI(show) {
  state.ui = !!show;
  document.body.classList.toggle('ui-hidden', !show);
}

/* --------------------------------------------------------------------------
 *  2. Geometry / texture helpers
 * ------------------------------------------------------------------------ */
const TUBE_GEO = new THREE.CylinderGeometry(1, 1, 1, 10, 1, false);
const TUBE_TAPER_GEO = new THREE.CylinderGeometry(1, 0.62, 1, 10, 1, false);
const BOX_GEO = new THREE.BoxGeometry(1, 1, 1);
const SPHERE_GEO = new THREE.SphereGeometry(1, 20, 14);

/** place a unit-Y mesh between two world points */
function placeBetween(mesh, a, b, radius) {
  const d = new THREE.Vector3().subVectors(b, a);
  const len = d.length();
  if (len < 1e-6) return mesh;
  mesh.position.copy(a).addScaledVector(d, 0.5);
  mesh.quaternion.setFromUnitVectors(UP, d.normalize());
  if (mesh.isInstancedMesh) return mesh;
  mesh.scale.set(radius, len, radius);
  return mesh;
}

/** rod between two points (own transform) */
function rod(a, b, radius, material, parent, taper = false) {
  const m = new THREE.Mesh(taper ? TUBE_TAPER_GEO : TUBE_GEO, material);
  placeBetween(m, a, b, radius);
  m.castShadow = true;
  if (parent) parent.add(m);
  return m;
}

/** capsule limb that stretches between two points */
function placeCapsule(mesh, a, b, radius) {
  const d = new THREE.Vector3().subVectors(b, a);
  const len = d.length();
  if (len < 1e-5) { mesh.visible = false; return; }
  mesh.visible = true;
  mesh.position.copy(a).addScaledVector(d, 0.5);
  mesh.quaternion.setFromUnitVectors(UP, d.normalize());
  mesh.scale.set(1, len / (1 + 2 * radius), 1);
}

function makeNoiseTexture(base, spot, density = 0.09, size = 256) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, size, size);
  const n = Math.floor(size * size * density);
  for (let i = 0; i < n; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const r = 0.6 + rng() * 2.4;
    ctx.globalAlpha = 0.12 + rng() * 0.4;
    ctx.fillStyle = rng() < 0.5 ? spot : base;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

function makeCobbleTexture() {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#b99c74';
  ctx.fillRect(0, 0, size, size);
  const cell = 32;
  for (let y = 0; y < size / cell; y++) {
    for (let x = 0; x < size / cell; x++) {
      const jx = (rng() - 0.5) * 5;
      const jy = (rng() - 0.5) * 5;
      const w = cell - 4 + (rng() - 0.5) * 4;
      const h = cell - 4;
      const shade = 0.82 + rng() * 0.22;
      ctx.fillStyle = `rgb(${Math.floor(208 * shade)},${Math.floor(182 * shade)},${Math.floor(146 * shade)})`;
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(x * cell + 2 + jx, y * cell + 2 + jy, w, h, 5);
      else ctx.rect(x * cell + 2 + jx, y * cell + 2 + jy, w, h);
      ctx.fill();
      ctx.strokeStyle = 'rgba(60,44,28,0.16)';
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.strokeStyle = 'rgba(255,246,222,0.16)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

function makeCloudTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const ctx = c.getContext('2d');
  const blobs = [
    [128, 150, 82], [88, 142, 58], [172, 146, 62],
    [108, 120, 48], [152, 118, 44], [66, 160, 38],
  ];
  for (const [x, y, r] of blobs) {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, 'rgba(255,255,255,0.94)');
    g.addColorStop(0.5, 'rgba(255,255,255,0.5)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.fill();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function makeDotTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.35, 'rgba(255,255,255,0.55)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function makeGlowTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, 'rgba(255,240,210,1)');
  g.addColorStop(0.25, 'rgba(255,226,180,0.55)');
  g.addColorStop(1, 'rgba(255,200,140,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function stripeCone(radius, height, radialSegments, colorA, colorB) {
  const geo = new THREE.ConeGeometry(radius, height, radialSegments, 1, true).toNonIndexed();
  const pos = geo.getAttribute('position');
  const colors = new Float32Array(pos.count * 3);
  const ca = new THREE.Color(colorA);
  const cb = new THREE.Color(colorB);
  const triCount = pos.count / 3;
  for (let i = 0; i < triCount; i++) {
    const c = i % 2 === 0 ? ca : cb;
    for (let k = 0; k < 3; k++) {
      colors[(i * 3 + k) * 3 + 0] = c.r;
      colors[(i * 3 + k) * 3 + 1] = c.g;
      colors[(i * 3 + k) * 3 + 2] = c.b;
    }
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}

/** lofted tube around +Z: sections = [{z, y, rx, ry}] */
function loftGeometry(sections, radial = 12) {
  const positions = [];
  const indices = [];
  const rings = sections.length;
  for (let s = 0; s < rings; s++) {
    const sec = sections[s];
    for (let i = 0; i < radial; i++) {
      const a = (i / radial) * TAU;
      positions.push(Math.cos(a) * sec.rx, sec.y + Math.sin(a) * sec.ry, sec.z);
    }
  }
  for (let s = 0; s < rings - 1; s++) {
    for (let i = 0; i < radial; i++) {
      const j = (i + 1) % radial;
      const a = s * radial + i;
      const b = s * radial + j;
      const c = (s + 1) * radial + i;
      const d = (s + 1) * radial + j;
      indices.push(a, c, b, b, c, d);
    }
  }
  // caps
  const first = 0;
  const last = (rings - 1) * radial;
  for (let i = 1; i < radial - 1; i++) {
    indices.push(first, first + i + 1, first + i);
    indices.push(last, last + i, last + i + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setIndex(indices);
  g.computeVertexNormals();
  return g;
}

/* --------------------------------------------------------------------------
 *  3. Renderer / scene / camera
 * ------------------------------------------------------------------------ */
let renderer, scene, camera, composer, bloomPass, PostFX = null;
let sky, skyU, ocean, oceanU, farSea, clouds, cloudMat, motePoints, moteU, starDust, starBright;
let sunLight, moonLight, hemi, fillLight, sunTarget;
let lighthouse, beamGroup, beamMat, lanternLight, moonMesh, moonGlow;
let rider = null, rig = null, audio = null;
let clock = null;

const TRACK_R = 3.05;
const WHEEL_R = 0.34;
const BB = V3(0, 0.285, -0.02);
const CRANK_R = 0.12;

const sunDir = V3(0.9998, 0.072, 0.0208).normalize();
const moonDir = V3(0.949, 0.17, 0.315).normalize();

let theta = 0.9;
let wheelAngle = 0;
let crankAngle = 0;
let sceneTime = 0;
let react = 0;
let gullTimer = 9;
let pedalPhase = 0;

const SKY_DAY = {
  zenith: new THREE.Color(0x0d2168),
  mid: new THREE.Color(0xc95f63),
  horizon: new THREE.Color(0xff8a4a),
  sun: new THREE.Color(0xffe3ae),
};
const SKY_NIGHT = {
  zenith: new THREE.Color(0x03071a),
  mid: new THREE.Color(0x121e40),
  horizon: new THREE.Color(0x223258),
  sun: new THREE.Color(0x1d2a52),
};
const SEA_DAY = {
  deep: new THREE.Color(0x0a3550),
  shallow: new THREE.Color(0x1a7a86),
  horizon: new THREE.Color(0xff8a4a),
};
const SEA_NIGHT = {
  deep: new THREE.Color(0x040b16),
  shallow: new THREE.Color(0x0c1e30),
  horizon: new THREE.Color(0x1a2750),
};

async function loadPostFX() {
  if (state.quality === 'low') return null;
  try {
    const [ec, rp, ubp, op] = await Promise.all([
      import('three/addons/postprocessing/EffectComposer.js'),
      import('three/addons/postprocessing/RenderPass.js'),
      import('three/addons/postprocessing/UnrealBloomPass.js'),
      import('three/addons/postprocessing/OutputPass.js'),
    ]);
    if (!ec.EffectComposer || !rp.RenderPass || !ubp.UnrealBloomPass || !op.OutputPass) {
      throw new Error('post-processing exports missing');
    }
    return { EC: ec.EffectComposer, RP: rp.RenderPass, UBP: ubp.UnrealBloomPass, OP: op.OutputPass };
  } catch (e) {
    console.warn('[pelican] post-processing unavailable, falling back to direct render', e);
    return null;
  }
}

function initRenderer() {
  renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    powerPreference: 'high-performance',
    preserveDrawingBuffer: true,
    stencil: false,
    alpha: false,
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, state.dprCap));
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.93;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0x2a3358, 0.0075);

  camera = new THREE.PerspectiveCamera(42, window.innerWidth / window.innerHeight, 0.1, 3000);
  camera.position.set(4.5, 2.6, 5.5);

  if (PostFX) {
    composer = new PostFX.EC(renderer);
    composer.setPixelRatio(renderer.getPixelRatio());
    composer.setSize(window.innerWidth, window.innerHeight);
    composer.addPass(new PostFX.RP(scene, camera));
    bloomPass = new PostFX.UBP(new THREE.Vector2(1, 1), 0.42, 0.55, 0.95);
    composer.addPass(bloomPass);
    composer.addPass(new PostFX.OP());
  }
}

/* --------------------------------------------------------------------------
 *  4. Sky, sun, moon, stars
 * ------------------------------------------------------------------------ */
function buildSky() {
  skyU = {
    uZenith: { value: new THREE.Color() },
    uHorizon: { value: new THREE.Color() },
    uMid: { value: new THREE.Color() },
    uSunColor: { value: new THREE.Color() },
    uSunDir: { value: sunDir.clone() },
    uNight: { value: 0 },
    uTime: { value: 0 },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms: skyU,
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uZenith, uHorizon, uSunColor, uMid;
      uniform vec3 uSunDir;
      uniform float uNight, uTime;
      varying vec3 vDir;

      float hash31(vec3 p) {
        p = fract(p * 0.3183099 + vec3(0.11, 0.17, 0.23));
        p *= 17.0;
        return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
      }

      void main() {
        vec3 d = normalize(vDir);
        float h = clamp(d.y, -1.0, 1.0);
        float hh = clamp(h, 0.0, 1.0);
        vec3 col = mix(uHorizon, uMid, smoothstep(0.0, 0.10, hh));
        col = mix(col, uZenith, smoothstep(0.02, 0.33, hh));

        // warm haze hugging the horizon
        col += uHorizon * pow(1.0 - clamp(h, 0.0, 1.0), 7.0) * 0.32;

        // sun disc + halo
        float sunDot = max(dot(d, uSunDir), 0.0);
        col += uSunColor * pow(sunDot, 1600.0) * 2.3;
        col += uSunColor * pow(sunDot, 90.0) * 0.12;
        col += uSunColor * pow(sunDot, 8.0) * 0.09;


        // milky haze band
        float band = smoothstep(0.86, 1.0, abs(d.y - 0.16)) * 0.0;
        col += vec3(0.5, 0.55, 0.9) * band * uNight;

        gl_FragColor = vec4(col, 1.0);
      }
    `,
    side: THREE.BackSide,
    depthTest: false,
    depthWrite: false,
    fog: false,
  });
  sky = new THREE.Mesh(new THREE.SphereGeometry(900, 40, 24), mat);
  sky.frustumCulled = false;
  sky.renderOrder = -1000;
  scene.add(sky);
}

function buildStars() {
  const dot = makeDotTexture();
  const layer = (count, radius, color, size) => {
    const pos = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const y = 0.02 + Math.abs(rng()) * 0.96;
      const a = rng() * TAU;
      const r = Math.sqrt(Math.max(0, 1 - y * y));
      pos[i * 3] = Math.cos(a) * r * radius;
      pos[i * 3 + 1] = y * radius;
      pos[i * 3 + 2] = Math.sin(a) * r * radius;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const mat = new THREE.PointsMaterial({
      map: dot,
      color,
      size,
      sizeAttenuation: false,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      fog: false,
    });
    const pts = new THREE.Points(geo, mat);
    pts.frustumCulled = false;
    pts.renderOrder = -890;
    scene.add(pts);
    return pts;
  };
  starDust = layer(760, 845, 0xcfdcff, 2.0);
  starBright = layer(130, 838, 0xffffff, 3.6);
}

function buildSunMoon() {
  const glowTex = makeGlowTexture();

  // moon
  const moonMat = new THREE.MeshBasicMaterial({ color: 0xe9f0ff, transparent: true, opacity: 0 });
  moonMesh = new THREE.Mesh(new THREE.SphereGeometry(11, 24, 16), moonMat);
  moonMesh.position.copy(moonDir).multiplyScalar(760);
  moonMesh.renderOrder = -900;
  scene.add(moonMesh);

  moonGlow = new THREE.Sprite(new THREE.SpriteMaterial({
    map: glowTex,
    color: 0xbfd4ff,
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: false,
  }));
  moonGlow.scale.setScalar(78);
  moonGlow.position.copy(moonMesh.position);
  moonGlow.renderOrder = -899;
  scene.add(moonGlow);
}

/* --------------------------------------------------------------------------
 *  5. Ocean
 * ------------------------------------------------------------------------ */
function buildOcean() {
  oceanU = {
    uTime: { value: 0 },
    uAmp: { value: 0.62 },
    uDeep: { value: new THREE.Color() },
    uShallow: { value: new THREE.Color() },
    uHorizon: { value: new THREE.Color() },
    uSunColor: { value: new THREE.Color() },
    uSunDir: { value: sunDir.clone() },
    uMoonDir: { value: moonDir.clone() },
    uMoonColor: { value: new THREE.Color(0xb9ceff) },
    uNight: { value: 0 },
  };

  const WAVES = /* glsl */ `
    vec3 waveTerm(vec2 p, vec2 dir, float freq, float amp, float speed, float t) {
      float phase = dot(dir, p) * freq + t * speed;
      float s = sin(phase), c = cos(phase);
      return vec3(amp * s, amp * c * dir.x * freq, amp * c * dir.y * freq);
    }
    vec3 waveInfo(vec2 p, float t, float hi) {
      vec3 a = vec3(0.0);
      a += waveTerm(p, normalize(vec2( 1.00,  0.10)), 0.42, 0.090, 0.85, t);
      a += waveTerm(p, normalize(vec2(-0.15,  1.00)), 0.33, 0.100, 0.62, t);
      a += waveTerm(p, normalize(vec2( 0.70,  0.70)), 0.19, 0.130, 0.45, t);
      a += waveTerm(p, normalize(vec2( 0.90, -0.40)), 0.62, 0.032, 1.15, t);
      a += waveTerm(p, normalize(vec2(-0.60,  0.80)), 1.10, 0.014, 1.70, t);
      a += waveTerm(p, normalize(vec2( 0.30, -1.00)), 1.90, 0.007, 2.30, t) * hi;
      a += waveTerm(p, normalize(vec2(-1.00, -0.20)), 2.70, 0.004, 2.90, t) * hi;
      a += waveTerm(p, normalize(vec2( 0.80,  0.60)), 3.60, 0.0025, 3.40, t) * hi;
      return a;
    }
  `;

  const geo = new THREE.PlaneGeometry(1000, 1000, 260, 260);
  geo.rotateX(-Math.PI / 2);

  const mat = new THREE.ShaderMaterial({
    uniforms: oceanU,
    vertexShader: /* glsl */ `
      uniform float uTime, uAmp;
      varying vec3 vWorld;
      varying float vHeight;
      ${WAVES}
      void main() {
        vec3 p = position;
        vec3 w = waveInfo(p.xz, uTime, 0.0);
        p.y += w.x * uAmp;
        vHeight = w.x * uAmp;
        vec4 wp = modelMatrix * vec4(p, 1.0);
        vWorld = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uDeep, uShallow, uHorizon, uSunColor, uSunDir, uMoonDir, uMoonColor;
      uniform float uNight, uTime, uAmp;
      varying vec3 vWorld;
      varying float vHeight;
      ${WAVES}
      void main() {
        vec3 w = waveInfo(vWorld.xz, uTime, 1.0);
        vec3 n = normalize(vec3(-w.y * uAmp, 1.0, -w.z * uAmp));
        vec3 V = normalize(cameraPosition - vWorld);
        float fres = pow(1.0 - clamp(dot(n, V), 0.0, 1.0), 4.0);

        vec3 col = mix(uDeep, uShallow, smoothstep(-0.06, 0.16, vHeight));
        col = mix(col, uHorizon * 0.34, clamp(0.08 + 0.42 * fres, 0.0, 1.0));

        vec3 R = reflect(-V, n);
        float sunDot = max(dot(R, uSunDir), 0.0);
        float glit = 0.55 + 0.45 * sin(vWorld.x * 2.3 + uTime * 1.7) * sin(vWorld.z * 1.9 - uTime * 1.3);
        col += uSunColor * pow(sunDot, 900.0) * 2.0 * (1.0 - uNight * 0.7) * glit;
        col += uSunColor * pow(sunDot, 30.0) * 0.07;
        float moonDot = max(dot(R, uMoonDir), 0.0);
        float mg = 0.6 + 0.4 * sin(vWorld.x * 3.1 - uTime * 0.9) * cos(vWorld.z * 2.7 + uTime * 1.1);
        col += uMoonColor * pow(moonDot, 800.0) * 1.9 * uNight * mg;
        col += uMoonColor * pow(moonDot, 40.0) * 0.06 * uNight;

        float dist = length(vWorld.xz - cameraPosition.xz);
        col = mix(col, uHorizon * 0.45, smoothstep(70.0, 380.0, dist) * 0.8);
        col = mix(col, uHorizon * 0.9, smoothstep(330.0, 520.0, dist) * 0.8);
        col *= mix(1.0, 0.42, uNight);

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });

  ocean = new THREE.Mesh(geo, mat);
  ocean.position.y = -0.62;
  scene.add(ocean);

  // flat far sea so the horizon never shows a hard edge
  farSea = new THREE.Mesh(
    new THREE.PlaneGeometry(12000, 12000),
    new THREE.MeshBasicMaterial({ color: 0x1a3350, fog: false })
  );
  farSea.rotation.x = -Math.PI / 2;
  farSea.position.y = -0.95;
  farSea.renderOrder = -800;
  scene.add(farSea);
}

/* --------------------------------------------------------------------------
 *  6. Island, lighthouse, trees, props
 * ------------------------------------------------------------------------ */
let islandGroup;
const TINTS = [];
function addTint(mat, day, night) {
  mat.userData.dayColor = new THREE.Color(day);
  mat.userData.nightColor = new THREE.Color(night);
  mat.color.copy(mat.userData.dayColor);
  TINTS.push(mat);
  return mat;
}

function buildIsland() {
  islandGroup = new THREE.Group();
  scene.add(islandGroup);

  const sandTex = makeNoiseTexture('#dcc094', '#c9a878', 0.10);
  const grassTex = makeNoiseTexture('#8fbf74', '#74a35e', 0.12);
  grassTex.repeat.set(6, 6);

  const matSand = addTint(new THREE.MeshStandardMaterial({ map: sandTex, color: 0xffffff, roughness: 0.96, metalness: 0 }), 0xfff6e6, 0x6f7268);
  const matGrass = addTint(new THREE.MeshStandardMaterial({ map: grassTex, color: 0xffffff, roughness: 0.94, metalness: 0 }), 0xf4ffe6, 0x53655f);
  const matGrassSoft = addTint(new THREE.MeshStandardMaterial({ map: grassTex, color: 0xd8e8c0, roughness: 0.96 }), 0xfff6dd, 0x69706a);

  // rocky skirt
  const skirt = new THREE.Mesh(
    new THREE.CylinderGeometry(6.45, 7.6, 3.6, 72, 1, false),
    new THREE.MeshStandardMaterial({ color: 0x7d7060, roughness: 1 })
  );
  skirt.position.y = -1.85;
  islandGroup.add(skirt);

  // sandy top
  const top = new THREE.Mesh(new THREE.CircleGeometry(6.45, 72), matSand);
  top.rotation.x = -Math.PI / 2;
  top.position.y = 0.001;
  top.receiveShadow = true;
  islandGroup.add(top);

  // grass core
  const core = new THREE.Mesh(new THREE.CircleGeometry(2.62, 64), matGrass);
  core.rotation.x = -Math.PI / 2;
  core.position.y = 0.012;
  core.receiveShadow = true;
  islandGroup.add(core);

  // grass ring outside the track
  const ringGrass = new THREE.Mesh(new THREE.RingGeometry(3.5, 5.62, 80), matGrass);
  ringGrass.rotation.x = -Math.PI / 2;
  ringGrass.position.y = 0.012;
  ringGrass.receiveShadow = true;
  islandGroup.add(ringGrass);

  // beach strip
  const beach = new THREE.Mesh(new THREE.RingGeometry(5.62, 6.45, 80), matSand);
  beach.rotation.x = -Math.PI / 2;
  beach.position.y = 0.014;
  beach.receiveShadow = true;
  islandGroup.add(beach);

  // cobbled promenade ring
  const cobbleTex = makeCobbleTexture();
  cobbleTex.repeat.set(9, 9);
  const track = new THREE.Mesh(
    new THREE.RingGeometry(2.62, 3.5, 110, 1),
    addTint(new THREE.MeshStandardMaterial({ map: cobbleTex, roughness: 0.92, metalness: 0.02 }), 0xfff3e2, 0x71746c)
  );
  track.rotation.x = -Math.PI / 2;
  track.position.y = 0.02;
  track.receiveShadow = true;
  islandGroup.add(track);

  // soft inner + outer edges of the track
  for (const [r0, r1, c] of [[2.58, 2.68, 0x8a7350], [3.46, 3.56, 0x8a7350]]) {
    const edge = new THREE.Mesh(
      new THREE.RingGeometry(r0, r1, 100),
      new THREE.MeshStandardMaterial({ color: c, roughness: 0.95 })
    );
    edge.rotation.x = -Math.PI / 2;
    edge.position.y = 0.017;
    islandGroup.add(edge);
  }

  // foam line where the island meets the sea
  const foam = new THREE.Mesh(
    new THREE.RingGeometry(6.48, 6.95, 90),
    new THREE.MeshBasicMaterial({ color: 0xfff4e0, transparent: true, opacity: 0.07, side: THREE.DoubleSide, depthWrite: false })
  );
  foam.rotation.x = -Math.PI / 2;
  foam.position.y = -0.58;
  islandGroup.add(foam);

  buildLighthouse();
  buildPalms();
  buildRocks();
  buildPier();
  buildBeachProps();
  buildGrassTufts();
}

function buildLighthouse() {
  const g = new THREE.Group();
  islandGroup.add(g);

  const rockMat = new THREE.MeshStandardMaterial({ color: 0x857a6c, roughness: 0.95, flatShading: true });
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * TAU;
    const r = 0.78 + rng() * 0.18;
    const rock = new THREE.Mesh(new THREE.DodecahedronGeometry(0.34 + rng() * 0.22, 0), rockMat);
    rock.position.set(Math.cos(a) * r, 0.08 + rng() * 0.06, Math.sin(a) * r);
    rock.rotation.set(rng() * TAU, rng() * TAU, rng() * TAU);
    rock.castShadow = true;
    rock.receiveShadow = true;
    g.add(rock);
  }

  const towerH = 3.15;
  const rBot = 0.5;
  const rTop = 0.3;
  const bands = 6;
  for (let i = 0; i < bands; i++) {
    const t0 = i / bands;
    const t1 = (i + 1) / bands;
    const geo = new THREE.CylinderGeometry(
      lerp(rTop, rBot, 1 - t1) + 0.004,
      lerp(rTop, rBot, 1 - t0),
      towerH / bands,
      28,
      1,
      false
    );
    const m = new THREE.Mesh(
      geo,
      new THREE.MeshStandardMaterial({
        color: i % 2 === 0 ? 0xf2e6cc : 0xd9544b,
        roughness: 0.7,
        metalness: 0.02,
      })
    );
    m.position.y = 0.32 + (i + 0.5) * (towerH / bands);
    m.castShadow = true;
    m.receiveShadow = true;
    g.add(m);
  }

  const topY = 0.32 + towerH;

  // gallery
  const gallery = new THREE.Mesh(
    new THREE.CylinderGeometry(0.47, 0.47, 0.08, 24),
    new THREE.MeshStandardMaterial({ color: 0x2d3242, roughness: 0.6, metalness: 0.4 })
  );
  gallery.position.y = topY;
  g.add(gallery);

  const rail = new THREE.Mesh(
    new THREE.TorusGeometry(0.44, 0.012, 6, 24),
    new THREE.MeshStandardMaterial({ color: 0x2d3242, metalness: 0.7, roughness: 0.4 })
  );
  rail.rotation.x = Math.PI / 2;
  rail.position.y = topY + 0.16;
  g.add(rail);
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU;
    const post = new THREE.Mesh(BOX_GEO, new THREE.MeshStandardMaterial({ color: 0x2d3242, metalness: 0.7, roughness: 0.4 }));
    post.scale.set(0.018, 0.16, 0.018);
    post.position.set(Math.cos(a) * 0.44, topY + 0.08, Math.sin(a) * 0.44);
    g.add(post);
  }

  // lantern room
  const lanternMat = new THREE.MeshStandardMaterial({
    color: PAL.glass,
    emissive: new THREE.Color(PAL.glass),
    emissiveIntensity: 0.2,
    roughness: 0.25,
    metalness: 0.1,
    transparent: true,
    opacity: 0.92,
  });
  const lantern = new THREE.Mesh(new THREE.CylinderGeometry(0.29, 0.29, 0.42, 16, 1, false), lanternMat);
  lantern.position.y = topY + 0.28;
  g.add(lantern);
  lighthouse = { lantern, lanternMat };

  // roof
  const roof = new THREE.Mesh(
    new THREE.ConeGeometry(0.42, 0.34, 16),
    new THREE.MeshStandardMaterial({ color: 0x2d3242, metalness: 0.5, roughness: 0.5 })
  );
  roof.position.y = topY + 0.66;
  g.add(roof);

  // rotating beam (two opposing cones, additive)
  beamGroup = new THREE.Group();
  beamGroup.position.y = topY + 0.28;
  beamMat = new THREE.MeshBasicMaterial({
    color: 0xffe6b0,
    transparent: true,
    opacity: 0.0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: false,
  });
  const beamGeo = new THREE.ConeGeometry(1.0, 12, 20, 1, true);
  beamGeo.rotateX(-Math.PI / 2);
  beamGeo.translate(0, 0, 6.0);
  const beamA = new THREE.Mesh(beamGeo, beamMat);
  beamGroup.add(beamA);
  g.add(beamGroup);

  lanternLight = new THREE.PointLight(0xffd9a0, 0, 14, 2);
  lanternLight.position.y = topY + 0.28;
  g.add(lanternLight);

  const glowSpr = new THREE.Sprite(new THREE.SpriteMaterial({
    map: makeGlowTexture(),
    color: 0xffd9a0,
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  }));
  glowSpr.scale.setScalar(3.2);
  glowSpr.position.y = topY + 0.28;
  g.add(glowSpr);
  lighthouse.glow = glowSpr;
}

let palmLeaves = [];
function buildPalms() {
  const trunkMat = addTint(new THREE.MeshStandardMaterial({ color: 0x8b6a46, roughness: 0.95 }), 0x8b6a46, 0x4e5856);
  const leafMat = addTint(new THREE.MeshStandardMaterial({
    color: 0x5f9a55,
    roughness: 0.85,
    side: THREE.DoubleSide,
    flatShading: true,
  }), 0x5f9a55, 0x41514e);
  const leafGeo = (() => {
    const segs = 7;
    const len = 1.05;
    const pos = [];
    const idx = [];
    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const x = t * len;
      const y = -0.52 * t * t;
      const w = 0.15 * (1 - t) * (0.45 + 0.85 * Math.sin(Math.PI * Math.min(1, t * 1.35)));
      pos.push(x, y, -w, x, y, w);
    }
    for (let i = 0; i < segs; i++) {
      const a = i * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    return g;
  })();

  const spots = [
    [0.12, 4.85, 1.0], [1.9, 4.6, 0.82], [2.85, 4.95, 1.12],
    [4.15, 4.55, 0.9], [5.25, 4.8, 1.05], [3.35, 5.2, 0.75],
  ];
  for (const [a, r, s] of spots) {
    const g = new THREE.Group();
    g.position.set(Math.cos(a) * r, 0, Math.sin(a) * r);
    g.rotation.y = rng() * TAU;
    islandGroup.add(g);

    const h = 2.45 * s;
    const lean = 0.62 * s;
    const pts = [];
    for (let i = 0; i <= 4; i++) {
      const t = i / 4;
      pts.push(V3(lean * t * t, t * h, Math.sin(t * 2.4) * 0.12 * s));
    }
    const curve = new THREE.CatmullRomCurve3(pts);
    const trunk = new THREE.Mesh(new THREE.TubeGeometry(curve, 18, 0.058 * s, 7, false), trunkMat);
    trunk.castShadow = true;
    g.add(trunk);

    const top = curve.getPoint(1);
    for (let i = 0; i < 9; i++) {
      const leaf = new THREE.Mesh(leafGeo, leafMat);
      leaf.position.copy(top);
      leaf.rotation.set(0, (i / 9) * TAU + rng() * 0.28, 0.28 + rng() * 0.2);
      leaf.scale.setScalar(0.85 + rng() * 0.3);
      leaf.castShadow = true;
      g.add(leaf);
      palmLeaves.push({ mesh: leaf, phase: rng() * TAU, base: leaf.rotation.z });
    }
    for (let i = 0; i < 3; i++) {
      const nut = new THREE.Mesh(
        new THREE.SphereGeometry(0.062 * s, 8, 6),
        new THREE.MeshStandardMaterial({ color: 0x6b4a2c, roughness: 0.9 })
      );
      nut.position.copy(top).add(V3(rng() * 0.14 - 0.07, -0.05, rng() * 0.14 - 0.07));
      g.add(nut);
    }
  }
}

function buildRocks() {
  const rockMat = addTint(new THREE.MeshStandardMaterial({ color: 0x8d8375, roughness: 0.94, flatShading: true }), 0x8d8375, 0x565d5e);
  const rockMat2 = addTint(new THREE.MeshStandardMaterial({ color: 0x746b60, roughness: 0.96, flatShading: true }), 0x746b60, 0x4a5152);
  for (let i = 0; i < 14; i++) {
    const a = rng() * TAU;
    const r = 6.1 + rng() * 0.85;
    const s = 0.16 + rng() * 0.34;
    const rock = new THREE.Mesh(new THREE.DodecahedronGeometry(s, 0), rng() < 0.5 ? rockMat : rockMat2);
    rock.position.set(Math.cos(a) * r, -0.12 + rng() * 0.22, Math.sin(a) * r);
    rock.rotation.set(rng() * TAU, rng() * TAU, rng() * TAU);
    rock.scale.y = 0.6 + rng() * 0.5;
    rock.castShadow = true;
    rock.receiveShadow = true;
    islandGroup.add(rock);
  }
  // a couple of rocks near the lighthouse
  for (let i = 0; i < 5; i++) {
    const a = rng() * TAU;
    const r = 1.35 + rng() * 0.5;
    const s = 0.1 + rng() * 0.18;
    const rock = new THREE.Mesh(new THREE.DodecahedronGeometry(s, 0), rockMat);
    rock.position.set(Math.cos(a) * r, 0.06, Math.sin(a) * r);
    rock.rotation.set(rng() * TAU, rng() * TAU, rng() * TAU);
    rock.castShadow = true;
    islandGroup.add(rock);
  }
}

function buildPier() {
  const g = new THREE.Group();
  g.rotation.y = 2.15;
  islandGroup.add(g);
  const plankMat = new THREE.MeshStandardMaterial({ color: PAL.wood, roughness: 0.88 });
  const postMat = new THREE.MeshStandardMaterial({ color: PAL.woodDeep, roughness: 0.9 });

  const start = 5.7;
  const count = 13;
  for (let i = 0; i < count; i++) {
    const z = start + i * 0.34;
    const plank = new THREE.Mesh(BOX_GEO, plankMat);
    plank.scale.set(0.98, 0.06, 0.3);
    plank.position.set(0, 0.2 + Math.sin(i * 0.7) * 0.006, z);
    plank.rotation.y = (rng() - 0.5) * 0.02;
    plank.castShadow = true;
    plank.receiveShadow = true;
    g.add(plank);
  }
  for (let i = 0; i < 5; i++) {
    const z = start + 0.4 + i * 0.85;
    for (const x of [-0.44, 0.44]) {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.06, 1.25, 8), postMat);
      post.position.set(x, -0.35, z);
      post.castShadow = true;
      g.add(post);
    }
  }
}

function buildBeachProps() {
  const poleMat = new THREE.MeshStandardMaterial({ color: 0xd9c9a8, roughness: 0.8 });
  for (const [a, r, ca, cb] of [[3.55, 5.95, 0xff7a55, 0xf7e9c4], [5.95, 5.9, 0x2a9d8f, 0xf7e9c4]]) {
    const g = new THREE.Group();
    g.position.set(Math.cos(a) * r, 0, Math.sin(a) * r);
    g.rotation.z = 0.13;
    islandGroup.add(g);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 1.35, 7), poleMat);
    pole.position.y = 0.67;
    g.add(pole);
    const canopy = new THREE.Mesh(
      stripeCone(0.78, 0.34, 12, ca, cb),
      new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75, side: THREE.DoubleSide, flatShading: true })
    );
    canopy.position.y = 1.3;
    canopy.castShadow = true;
    g.add(canopy);
  }
  // towels
  for (const [a, r, c, rot] of [[3.2, 5.95, 0x2a9d8f, 0.4], [6.15, 5.9, 0xff7a55, -0.3]]) {
    const towel = new THREE.Mesh(
      new THREE.PlaneGeometry(0.62, 1.05),
      new THREE.MeshStandardMaterial({ color: c, roughness: 0.95, side: THREE.DoubleSide })
    );
    towel.rotation.x = -Math.PI / 2;
    towel.rotation.z = rot;
    towel.position.set(Math.cos(a) * r, 0.024, Math.sin(a) * r);
    towel.receiveShadow = true;
    islandGroup.add(towel);
  }
}

function buildGrassTufts() {
  const count = 240;
  const geo = new THREE.ConeGeometry(0.024, 0.15, 4, 1);
  geo.translate(0, 0.095, 0);
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, flatShading: true });
  const inst = new THREE.InstancedMesh(geo, mat, count);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();
  const p = new THREE.Vector3();
  const col = new THREE.Color();
  for (let i = 0; i < count; i++) {
    let r;
    if (i < count * 0.62) r = rr(0.55, 2.45);
    else r = rr(3.65, 5.5);
    const a = rng() * TAU;
    p.set(Math.cos(a) * r, 0.02, Math.sin(a) * r);
    q.setFromAxisAngle(UP, rng() * TAU);
    s.set(0.7 + rng() * 0.7, 0.7 + rng() * 0.8, 0.7 + rng() * 0.7);
    m.compose(p, q, s);
    inst.setMatrixAt(i, m);
    col.setHSL(0.26 + rng() * 0.05, 0.34 + rng() * 0.18, 0.2 + rng() * 0.12);
    inst.setColorAt(i, col);
  }
  inst.instanceMatrix.needsUpdate = true;
  if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
  islandGroup.add(inst);

  // tiny flowers
  const fCount = 90;
  const fGeo = new THREE.IcosahedronGeometry(0.026, 0);
  const fMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6, flatShading: true });
  const fInst = new THREE.InstancedMesh(fGeo, fMat, fCount);
  const palette = [0xffd166, 0xff8a5b, 0xf7e9c4, 0xffb3c6];
  for (let i = 0; i < fCount; i++) {
    let r;
    if (i < fCount * 0.7) r = rr(0.6, 2.4);
    else r = rr(3.7, 5.4);
    const a = rng() * TAU;
    p.set(Math.cos(a) * r, 0.05, Math.sin(a) * r);
    q.setFromAxisAngle(UP, rng() * TAU);
    s.setScalar(0.7 + rng() * 0.7);
    m.compose(p, q, s);
    fInst.setMatrixAt(i, m);
    col.set(palette[Math.floor(rng() * palette.length)]);
    fInst.setColorAt(i, col);
  }
  fInst.instanceMatrix.needsUpdate = true;
  if (fInst.instanceColor) fInst.instanceColor.needsUpdate = true;
  islandGroup.add(fInst);
}

/* --------------------------------------------------------------------------
 *  7. Clouds, gulls, sailboat, motes
 * ------------------------------------------------------------------------ */
function buildClouds() {
  clouds = new THREE.Group();
  const tex = makeCloudTexture();
  for (let i = 0; i < 9; i++) {
    const mat = new THREE.SpriteMaterial({
      map: tex,
      color: 0xffffff,
      transparent: true,
      opacity: 0.36,
      depthWrite: false,
      fog: false,
    });
    const spr = new THREE.Sprite(mat);
    const a = rng() * TAU;
    const r = 190 + rng() * 210;
    spr.position.set(Math.cos(a) * r, 30 + rng() * 34, Math.sin(a) * r);
    spr.userData.baseY = spr.position.y;
    const w = 34 + rng() * 38;
    spr.scale.set(w, w * (0.32 + rng() * 0.16), 1);
    spr.userData.parallax = 0.5 + rng() * 0.8;
    clouds.add(spr);
  }
  scene.add(clouds);
}

let gulls = [];
function buildGulls() {
  const birdMat = new THREE.MeshBasicMaterial({ color: 0x2a3145, side: THREE.DoubleSide, fog: false });
  const wingGeo = (() => {
    const g = new THREE.BufferGeometry();
    const verts = new Float32Array([
      0, 0, -0.05,
      0.44, 0.03, -0.20,
      0.48, 0.0, 0.16,
      0.13, 0.0, 0.22,
    ]);
    g.setAttribute('position', new THREE.BufferAttribute(verts, 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    g.computeVertexNormals();
    return g;
  })();

  for (let i = 0; i < 8; i++) {
    const group = new THREE.Group();
    const body = new THREE.Mesh(new THREE.SphereGeometry(0.11, 8, 6), birdMat);
    body.scale.set(1, 0.7, 2.4);
    group.add(body);
    const tail = new THREE.Mesh(new THREE.ConeGeometry(0.07, 0.2, 4), birdMat);
    tail.rotation.x = -Math.PI / 2;
    tail.position.z = -0.28;
    group.add(tail);

    const wingR = new THREE.Group();
    const wingL = new THREE.Group();
    const wR = new THREE.Mesh(wingGeo, birdMat);
    const wL = new THREE.Mesh(wingGeo, birdMat);
    wL.scale.x = -1;
    wingR.add(wR);
    wingL.add(wL);
    wingR.position.x = 0.05;
    wingL.position.x = -0.05;
    group.add(wingR, wingL);

    const scale = 1.1 + rng() * 0.9;
    group.scale.setScalar(scale);
    scene.add(group);

    gulls.push({
      group, wingR, wingL,
      radius: 13 + rng() * 17,
      height: 5.5 + rng() * 7,
      speed: 0.055 + rng() * 0.06,
      phase: rng() * TAU,
      flap: 5.5 + rng() * 3,
    });
  }
}

let sailboat;
function buildSailboat() {
  const g = new THREE.Group();
  g.position.set(-24, -0.4, 26);
  const hull = new THREE.Mesh(
    new THREE.CapsuleGeometry(0.42, 1.5, 3, 8),
    new THREE.MeshStandardMaterial({ color: 0xf2e6cc, roughness: 0.7 })
  );
  hull.rotation.z = Math.PI / 2;
  hull.scale.set(1, 1, 0.55);
  g.add(hull);
  const cabin = new THREE.Mesh(BOX_GEO, new THREE.MeshStandardMaterial({ color: 0xd9544b, roughness: 0.7 }));
  cabin.scale.set(0.55, 0.26, 0.3);
  cabin.position.y = 0.3;
  g.add(cabin);
  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 2.6, 6), new THREE.MeshStandardMaterial({ color: 0x8b6a46 }));
  mast.position.y = 1.4;
  g.add(mast);
  const sailGeo = new THREE.BufferGeometry();
  sailGeo.setAttribute('position', new THREE.Float32BufferAttribute([
    0.04, 0.3, 0,
    0.04, 2.55, 0,
    1.05, 0.34, 0,
  ], 3));
  sailGeo.setIndex([0, 1, 2]);
  sailGeo.computeVertexNormals();
  const sail = new THREE.Mesh(sailGeo, new THREE.MeshStandardMaterial({
    color: 0xf7e9c4, roughness: 0.85, side: THREE.DoubleSide, emissive: 0x2a2018, emissiveIntensity: 0.2,
  }));
  g.add(sail);
  g.rotation.y = -0.6;
  scene.add(g);
  sailboat = g;
}

function buildMotes() {
  const count = 300;
  const positions = new Float32Array(count * 3);
  const seeds = new Float32Array(count);
  const sizes = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const a = rng() * TAU;
    const r = 0.6 + rng() * 6.6;
    positions[i * 3 + 0] = Math.cos(a) * r;
    positions[i * 3 + 1] = 0.2 + rng() * 3.4;
    positions[i * 3 + 2] = Math.sin(a) * r;
    seeds[i] = rng();
    sizes[i] = 0.6 + rng() * 1.6;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));
  geo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));

  moteU = {
    uTime: { value: 0 },
    uPixelRatio: { value: renderer.getPixelRatio() },
    uNight: { value: 0 },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms: moteU,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      uniform float uTime, uPixelRatio;
      attribute float aSeed, aSize;
      varying float vSeed;
      void main() {
        vec3 p = position;
        p.x += sin(uTime * 0.32 + aSeed * 6.283) * 0.55;
        p.y += sin(uTime * 0.21 + aSeed * 12.0) * 0.38;
        p.z += cos(uTime * 0.27 + aSeed * 9.0) * 0.55;
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        gl_PointSize = min(aSize * uPixelRatio * (13.0 / max(0.2, -mv.z)), 34.0);
        gl_Position = projectionMatrix * mv;
        vSeed = aSeed;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime, uNight;
      varying float vSeed;
      void main() {
        float d = length(gl_PointCoord - vec2(0.5));
        float a = smoothstep(0.5, 0.06, d);
        vec3 col = mix(vec3(1.0, 0.90, 0.70), vec3(0.72, 1.0, 0.52), uNight);
        float tw = 0.55 + 0.45 * sin(uTime * 2.4 + vSeed * 31.0);
        gl_FragColor = vec4(col, a * tw * mix(0.30, 0.95, uNight));
      }
    `,
  });
  motePoints = new THREE.Points(geo, mat);
  motePoints.frustumCulled = false;
  scene.add(motePoints);
}

/* --------------------------------------------------------------------------
 *  8. Lights
 * ------------------------------------------------------------------------ */
function buildLights() {
  hemi = new THREE.HemisphereLight(0xbcd6ff, 0x55483a, 0.76);
  scene.add(hemi);

  sunTarget = new THREE.Object3D();
  scene.add(sunTarget);

  sunLight = new THREE.DirectionalLight(0xffd8ae, 2.05);
  sunLight.position.copy(sunDir).multiplyScalar(38);
  sunLight.target = sunTarget;
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(2048, 2048);
  sunLight.shadow.camera.near = 1;
  sunLight.shadow.camera.far = 100;
  sunLight.shadow.camera.left = -7.5;
  sunLight.shadow.camera.right = 7.5;
  sunLight.shadow.camera.top = 7.5;
  sunLight.shadow.camera.bottom = -7.5;
  sunLight.shadow.bias = -0.0006;
  sunLight.shadow.normalBias = 0.02;
  scene.add(sunLight);

  moonLight = new THREE.DirectionalLight(0x8fb4ff, 0.0);
  moonLight.position.copy(moonDir).multiplyScalar(40);
  scene.add(moonLight);

  fillLight = new THREE.DirectionalLight(0xffe9d2, 0.62);
  fillLight.position.set(6, 7, 9);
  scene.add(fillLight);
  scene.add(fillLight.target);
}

/* --------------------------------------------------------------------------
 *  9. Bicycle
 * ------------------------------------------------------------------------ */
let M = null;
function buildBicycle() {
  M = M || {
    frame: new THREE.MeshPhysicalMaterial({ color: PAL.teal, metalness: 0.55, roughness: 0.3, clearcoat: 0.8, clearcoatRoughness: 0.22 }),
    frameDeep: new THREE.MeshPhysicalMaterial({ color: PAL.tealDeep, metalness: 0.5, roughness: 0.34, clearcoat: 0.6 }),
    metal: new THREE.MeshStandardMaterial({ color: PAL.metal, metalness: 0.95, roughness: 0.22 }),
    rubber: new THREE.MeshStandardMaterial({ color: PAL.rubber, roughness: 0.93 }),
    leather: new THREE.MeshStandardMaterial({ color: PAL.woodDeep, roughness: 0.68 }),
    wicker: new THREE.MeshStandardMaterial({ color: PAL.wood, roughness: 0.86, side: THREE.DoubleSide }),
    gold: new THREE.MeshStandardMaterial({ color: PAL.gold, metalness: 1, roughness: 0.24 }),
    cream: new THREE.MeshPhysicalMaterial({ color: PAL.cream, roughness: 0.72, sheen: 0.5, sheenColor: new THREE.Color(0xffe9c0), clearcoat: 0.08 }),
    creamSoft: new THREE.MeshStandardMaterial({ color: PAL.creamDeep, roughness: 0.78 }),
    beak: new THREE.MeshStandardMaterial({ color: PAL.beak, roughness: 0.55 }),
    beakTip: new THREE.MeshStandardMaterial({ color: PAL.beakTip, roughness: 0.5 }),
    pouch: new THREE.MeshStandardMaterial({ color: PAL.pouch, roughness: 0.62, side: THREE.DoubleSide }),
    leg: new THREE.MeshStandardMaterial({ color: PAL.leg, roughness: 0.7 }),
    dark: new THREE.MeshStandardMaterial({ color: 0x14161f, roughness: 0.5 }),
    eye: new THREE.MeshPhysicalMaterial({ color: 0x0d0f16, roughness: 0.1, metalness: 0.2, clearcoat: 1 }),
    white: new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.3 }),
    wing: new THREE.MeshPhysicalMaterial({ color: 0xe8d8b4, roughness: 0.74, sheen: 0.4, sheenColor: new THREE.Color(0xfff0cc) }),
    glow: new THREE.MeshStandardMaterial({ color: 0xfff2cc, emissive: new THREE.Color(0xffd9a0), emissiveIntensity: 1 }),
    redGlow: new THREE.MeshStandardMaterial({ color: 0xff5a4a, emissive: new THREE.Color(0xff3b2a), emissiveIntensity: 1 }),
    fish: new THREE.MeshStandardMaterial({ color: 0xa8c8d8, metalness: 0.7, roughness: 0.3 }),
  };

  const group = new THREE.Group();

  /* --- frame geometry points (bike local: +Z forward, Y up) --- */
  const rearAxle = V3(0, WHEEL_R, -0.55);
  const frontAxle = V3(0, WHEEL_R, 0.55);
  const seatTop = V3(0, 0.795, -0.27);
  const headTop = V3(0, 0.825, 0.40);
  const headBot = V3(0, 0.60, 0.50);

  const frameParts = [];
  const tubes = [
    [BB, seatTop, 0.026, M.frame],          // seat tube
    [seatTop, headTop, 0.026, M.frame],     // top tube
    [BB, headBot, 0.028, M.frame],          // down tube
    [headBot, headTop, 0.034, M.frameDeep], // head tube
    [V3(0, 0.80, -0.27), V3(0, 0.855, -0.285), 0.016, M.metal], // seat post
  ];
  for (const [a, b, r, m] of tubes) frameParts.push(rod(a, b, r, m, group));
  // chain + seat stays
  for (const sx of [-0.062, 0.062]) {
    rod(V3(sx, BB.y, BB.z), V3(sx, rearAxle.y, rearAxle.z), 0.014, M.frame, group);
    rod(V3(sx, seatTop.y - 0.01, seatTop.z), V3(sx, rearAxle.y, rearAxle.z), 0.012, M.frame, group);
    rod(V3(sx * 0.7, headBot.y, headBot.z), V3(sx * 0.7, frontAxle.y, frontAxle.z + 0.02), 0.015, M.metal, group, true);
  }

  /* --- saddle --- */
  const saddle = new THREE.Mesh(SPHERE_GEO, M.leather);
  saddle.scale.set(0.095, 0.042, 0.155);
  saddle.position.set(0, 0.875, -0.29);
  saddle.castShadow = true;
  group.add(saddle);
  const saddleNose = new THREE.Mesh(SPHERE_GEO, M.leather);
  saddleNose.scale.set(0.045, 0.03, 0.07);
  saddleNose.position.set(0, 0.878, -0.16);
  group.add(saddleNose);

  /* --- handlebar --- */
  const barPts = [
    V3(-0.195, 0.905, 0.235), V3(-0.12, 0.945, 0.305), V3(0, 0.955, 0.33),
    V3(0.12, 0.945, 0.305), V3(0.195, 0.905, 0.235),
  ];
  const barCurve = new THREE.CatmullRomCurve3(barPts);
  const bar = new THREE.Mesh(new THREE.TubeGeometry(barCurve, 40, 0.016, 8, false), M.frame);
  bar.castShadow = true;
  group.add(bar);
  rod(V3(0, headTop.y + 0.005, headTop.z - 0.03), V3(0, 0.952, 0.328), 0.019, M.metal, group);
  for (const sx of [-1, 1]) {
    const grip = new THREE.Mesh(new THREE.CapsuleGeometry(0.023, 0.075, 3, 8), M.dark);
    grip.rotation.x = Math.PI / 2;
    grip.position.set(0.185 * sx, 0.907, 0.245);
    group.add(grip);
  }

  /* --- wheels --- */
  const wheels = [];
  for (const z of [rearAxle.z, frontAxle.z]) {
    const wheel = buildWheel();
    wheel.position.set(0, WHEEL_R, z);
    group.add(wheel);
    wheels.push(wheel);
  }

  /* --- fenders --- */
  for (const z of [rearAxle.z, frontAxle.z]) {
    const fender = new THREE.Mesh(
      new THREE.TorusGeometry(WHEEL_R + 0.062, 0.016, 6, 26, 2.0),
      M.frame
    );
    fender.rotation.y = Math.PI / 2;
    fender.position.set(0, WHEEL_R, z);
    fender.rotation.x = -0.12;
    fender.castShadow = true;
    group.add(fender);
  }

  /* --- crankset --- */
  const crank = new THREE.Group();
  crank.position.copy(BB);
  group.add(crank);

  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.095, 0.011, 6, 28), M.metal);
  ring.rotation.y = Math.PI / 2;
  crank.add(ring);
  const ringDisc = new THREE.Mesh(new THREE.CylinderGeometry(0.088, 0.088, 0.008, 24), M.frameDeep);
  ringDisc.rotation.z = Math.PI / 2;
  crank.add(ringDisc);
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * TAU;
    const spoke = new THREE.Mesh(BOX_GEO, M.metal);
    spoke.scale.set(0.01, 0.085, 0.012);
    spoke.position.set(0, Math.sin(a) * 0.045, Math.cos(a) * 0.045);
    spoke.rotation.x = a;
    crank.add(spoke);
  }

  const pedals = {};
  for (const side of [1, -1]) {
    const arm = new THREE.Mesh(TUBE_GEO, M.metal);
    arm.scale.set(0.011, CRANK_R, 0.011);
    arm.position.set(0.095 * side, (CRANK_R / 2) * side, 0);
    arm.castShadow = true;
    crank.add(arm);

    const pedal = new THREE.Group();
    pedal.position.set(0.128 * side, CRANK_R * side, 0);
    const pedalBody = new THREE.Mesh(BOX_GEO, M.dark);
    pedalBody.scale.set(0.095, 0.018, 0.062);
    pedalBody.castShadow = true;
    pedal.add(pedalBody);
    const axle = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.1, 6), M.metal);
    axle.rotation.z = Math.PI / 2;
    pedal.add(axle);
    crank.add(pedal);
    pedals[side === 1 ? 'r' : 'l'] = pedal;
  }

  /* --- chain --- */
  const chainMat = new THREE.MeshStandardMaterial({ color: 0x3a3f4c, metalness: 0.8, roughness: 0.5 });
  rod(V3(0.075, BB.y + 0.075, BB.z + 0.02), V3(0.055, 0.35, -0.54), 0.007, chainMat, group);
  rod(V3(0.075, BB.y - 0.075, BB.z + 0.02), V3(0.055, 0.325, -0.55), 0.007, chainMat, group);
  const sprocket = new THREE.Mesh(new THREE.TorusGeometry(0.042, 0.008, 5, 18), chainMat);
  sprocket.rotation.y = Math.PI / 2;
  sprocket.position.set(0.05, WHEEL_R, -0.55);
  group.add(sprocket);

  /* --- basket + fish --- */
  const basket = new THREE.Group();
  basket.position.set(0, 0.78, 0.66);
  group.add(basket);
  const bowl = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.112, 0.15, 14, 1, true), M.wicker);
  bowl.castShadow = true;
  basket.add(bowl);
  const rim = new THREE.Mesh(new THREE.TorusGeometry(0.15, 0.009, 5, 20), M.wicker);
  rim.rotation.x = Math.PI / 2;
  rim.position.y = 0.075;
  basket.add(rim);
  const basketBottom = new THREE.Mesh(new THREE.CircleGeometry(0.112, 14), M.wicker);
  basketBottom.rotation.x = -Math.PI / 2;
  basketBottom.position.y = -0.074;
  basket.add(basketBottom);
  rod(V3(0, 0.71, 0.55), V3(0, 0.795, 0.655), 0.009, M.metal, group);
  // two fish
  for (const [fx, fz, fa, fs] of [[-0.05, 0.02, 0.6, 1], [0.06, -0.01, -0.5, 0.85]]) {
    const fish = new THREE.Group();
    fish.position.set(fx, 0.04, fz);
    fish.rotation.set(0.5, fa, 0.4);
    fish.scale.setScalar(fs);
    const body = new THREE.Mesh(SPHERE_GEO, M.fish);
    body.scale.set(0.032, 0.028, 0.075);
    fish.add(body);
    const tail = new THREE.Mesh(new THREE.ConeGeometry(0.03, 0.05, 4), M.fish);
    tail.rotation.x = Math.PI / 2;
    tail.position.z = -0.085;
    fish.add(tail);
    basket.add(fish);
  }

  /* --- bell --- */
  const bell = new THREE.Mesh(new THREE.SphereGeometry(0.032, 14, 10, 0, TAU, 0, Math.PI * 0.62), M.gold);
  bell.position.set(0.135, 0.945, 0.30);
  bell.castShadow = true;
  group.add(bell);
  const bellPost = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, 0.03, 6), M.metal);
  bellPost.position.set(0.135, 0.925, 0.295);
  group.add(bellPost);

  /* --- headlight --- */
  const headlamp = new THREE.Group();
  headlamp.position.set(0, 0.625, 0.755);
  group.add(headlamp);
  const lampBody = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.036, 0.055, 12), M.metal);
  lampBody.rotation.x = Math.PI / 2;
  headlamp.add(lampBody);
  const lens = new THREE.Mesh(new THREE.CircleGeometry(0.028, 12), M.glow);
  lens.position.z = 0.03;
  rod(V3(0, 0.55, 0.52), V3(0, 0.615, 0.735), 0.009, M.metal, group);
  headlamp.add(lens);
  const headlight = new THREE.PointLight(0xffd9a0, 0, 4, 2);
  headlight.position.set(0, 0.62, 0.85);
  group.add(headlight);

  // real beam that paints a pool of light on the road ahead
  const spot = new THREE.SpotLight(0xffd6a0, 0, 18, 0.52, 0.75, 1.15);
  spot.position.set(0, 0.63, 0.79);
  const spotTarget = new THREE.Object3D();
  spotTarget.position.set(0, 0.0, 5.2);
  group.add(spotTarget);
  spot.target = spotTarget;
  group.add(spot);

  /* --- tail light --- */
  const tailLight = new THREE.Mesh(new THREE.SphereGeometry(0.016, 8, 6), M.redGlow);
  tailLight.position.set(0, 0.44, -0.575);
  group.add(tailLight);

  /* --- shadow flags --- */
  group.traverse((o) => {
    if (o.isMesh) {
      o.castShadow = true;
      o.receiveShadow = false;
    }
  });

  return { group, wheels, crank, pedals, bell, headlight, spot, lens, tailLight, bar, barCurve };
}

function buildWheel() {
  const g = new THREE.Group();
  const tire = new THREE.Mesh(new THREE.TorusGeometry(WHEEL_R - 0.034, 0.034, 8, 40), M.rubber);
  tire.rotation.y = Math.PI / 2;
  tire.castShadow = true;
  g.add(tire);

  const rim = new THREE.Mesh(new THREE.TorusGeometry(WHEEL_R - 0.078, 0.011, 6, 36), M.metal);
  rim.rotation.y = Math.PI / 2;
  g.add(rim);

  const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.085, 12), M.metal);
  hub.rotation.z = Math.PI / 2;
  g.add(hub);

  const spokeGeo = new THREE.CylinderGeometry(0.0035, 0.0035, 1, 4, 1);
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * TAU;
    const dir = V3(0, Math.sin(a), Math.cos(a));
    const spoke = new THREE.Mesh(spokeGeo, M.metal);
    const len = WHEEL_R - 0.085;
    spoke.position.copy(dir).multiplyScalar(len / 2);
    spoke.quaternion.setFromUnitVectors(UP, dir);
    spoke.scale.y = len;
    g.add(spoke);
  }
  return g;
}

/* --------------------------------------------------------------------------
 *  10. Pelican
 * ------------------------------------------------------------------------ */
function buildPelican() {
  const group = new THREE.Group();
  const body = new THREE.Group();
  group.add(body);

  /* torso */
  const torso = new THREE.Mesh(SPHERE_GEO, M.cream);
  torso.scale.set(0.235, 0.245, 0.315);
  torso.position.set(0, 1.045, -0.14);
  torso.rotation.x = 0.12;
  torso.castShadow = true;
  body.add(torso);

  const chest = new THREE.Mesh(SPHERE_GEO, M.cream);
  chest.scale.set(0.168, 0.172, 0.188);
  chest.position.set(0, 1.022, 0.075);
  chest.castShadow = true;
  body.add(chest);

  /* tail feathers */
  const tail = new THREE.Group();
  tail.position.set(0, 1.03, -0.36);
  for (let i = -2; i <= 2; i++) {
    const f = new THREE.Mesh(new THREE.ConeGeometry(0.045, 0.28, 5), M.cream);
    f.rotation.x = -Math.PI / 2 + 0.25;
    f.rotation.z = i * 0.24;
    f.position.set(i * 0.045, 0.01, -0.06);
    f.scale.set(1, 1, 0.42);
    f.castShadow = true;
    tail.add(f);
  }
  body.add(tail);

  /* neck + head rig */
  const neckBase = new THREE.Group();
  neckBase.position.set(0, 1.17, 0.015);
  body.add(neckBase);

  const neckCurve = new THREE.CatmullRomCurve3([
    V3(0, 0, 0),
    V3(0, 0.085, -0.045),
    V3(0.004, 0.19, 0.005),
    V3(0, 0.275, 0.075),
  ]);
  const neck = new THREE.Mesh(new THREE.TubeGeometry(neckCurve, 22, 0.062, 10, false), M.cream);
  neck.castShadow = true;
  neckBase.add(neck);

  const head = new THREE.Group();
  head.position.set(0, 0.285, 0.085);
  neckBase.add(head);

  const skull = new THREE.Mesh(SPHERE_GEO, M.cream);
  skull.scale.set(0.108, 0.118, 0.125);
  skull.castShadow = true;
  head.add(skull);

  const cheekL = new THREE.Mesh(SPHERE_GEO, M.cream);
  cheekL.scale.set(0.055, 0.07, 0.075);
  cheekL.position.set(-0.062, -0.028, 0.02);
  head.add(cheekL);
  const cheekR = cheekL.clone();
  cheekR.position.x = 0.062;
  head.add(cheekR);

  /* eyes */
  const eyes = [];
  for (const sx of [-1, 1]) {
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.027, 12, 10), M.eye);
    eye.position.set(0.068 * sx, 0.036, 0.062);
    head.add(eye);
    const glint = new THREE.Mesh(new THREE.SphereGeometry(0.009, 8, 6), M.white);
    glint.position.set(0.078 * sx, 0.047, 0.082);
    head.add(glint);
    eyes.push({ eye, glint });
  }

  /* beak: upper mandible */
  const beak = new THREE.Group();
  beak.position.set(0, 0.008, 0.085);
  head.add(beak);
  const upperGeo = loftGeometry([
    { z: 0.0, y: 0.0, rx: 0.072, ry: 0.038 },
    { z: 0.09, y: -0.006, rx: 0.06, ry: 0.032 },
    { z: 0.2, y: -0.014, rx: 0.046, ry: 0.025 },
    { z: 0.31, y: -0.024, rx: 0.032, ry: 0.018 },
    { z: 0.4, y: -0.038, rx: 0.02, ry: 0.013 },
    { z: 0.445, y: -0.075, rx: 0.012, ry: 0.03 },
  ], 12);
  const upper = new THREE.Mesh(upperGeo, M.beak);
  upper.castShadow = true;
  beak.add(upper);
  const tip = new THREE.Mesh(new THREE.SphereGeometry(0.021, 10, 8), M.beakTip);
  tip.position.set(0, -0.065, 0.432);
  beak.add(tip);

  /* beak: pouch (lower mandible) */
  const pouch = new THREE.Mesh(loftGeometry([
    { z: 0.01, y: -0.045, rx: 0.062, ry: 0.028 },
    { z: 0.09, y: -0.075, rx: 0.078, ry: 0.052 },
    { z: 0.19, y: -0.082, rx: 0.073, ry: 0.06 },
    { z: 0.29, y: -0.068, rx: 0.052, ry: 0.044 },
    { z: 0.36, y: -0.052, rx: 0.03, ry: 0.026 },
  ], 12), M.pouch);
  pouch.castShadow = true;
  beak.add(pouch);
  beak.rotation.x = 0.04;

  /* helmet */
  const helmet = new THREE.Group();
  helmet.position.set(0, 0.052, -0.008);
  head.add(helmet);
  const shell = new THREE.Mesh(
    new THREE.SphereGeometry(0.122, 22, 14, 0, TAU, 0, Math.PI * 0.56),
    new THREE.MeshPhysicalMaterial({ color: PAL.coral, roughness: 0.4, clearcoat: 0.6, clearcoatRoughness: 0.3 })
  );
  shell.scale.set(1.02, 1.0, 1.06);
  shell.rotation.x = -0.1;
  shell.castShadow = true;
  helmet.add(shell);
  const visor = new THREE.Mesh(BOX_GEO, M.cream);
  visor.scale.set(0.15, 0.014, 0.07);
  visor.position.set(0, 0.018, 0.115);
  visor.rotation.x = -0.24;
  helmet.add(visor);
  for (let i = 0; i < 3; i++) {
    const vent = new THREE.Mesh(BOX_GEO, M.dark);
    vent.scale.set(0.016, 0.012, 0.09);
    vent.position.set(-0.035 + i * 0.035, 0.075, 0.015);
    vent.rotation.x = -0.12;
    helmet.add(vent);
  }
  const strapMat = M.dark;
  for (const sx of [-1, 1]) {
    rod(V3(0.105 * sx, 0.03, 0.01), V3(0.06 * sx, -0.075, 0.045), 0.005, strapMat, helmet);
  }
  const badge = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.016, 0.006, 10), M.gold);
  badge.rotation.x = Math.PI / 2 - 0.15;
  badge.position.set(0, 0.062, 0.108);
  helmet.add(badge);

  /* scarf */
  const scarf = { ribbons: [] };
  const band = new THREE.Mesh(new THREE.TorusGeometry(0.074, 0.022, 8, 20), new THREE.MeshStandardMaterial({ color: PAL.coral, roughness: 0.8 }));
  band.rotation.x = Math.PI / 2;
  band.position.set(0, 0.06, -0.015);
  band.castShadow = true;
  neckBase.add(band);
  scarf.band = band;

  function makeRibbon(length, width, segs) {
    const positions = new Float32Array((segs + 1) * 2 * 3);
    const indices = [];
    for (let i = 0; i < segs; i++) {
      const a = i * 2;
      indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setIndex(indices);
    const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({
      color: PAL.coral, roughness: 0.82, side: THREE.DoubleSide,
    }));
    mesh.castShadow = true;
    mesh.frustumCulled = false;
    return { mesh, geo, length, width, segs, positions };
  }

  const ribbonA = makeRibbon(0.82, 0.12, 18);
  const ribbonB = makeRibbon(0.6, 0.09, 14);
  ribbonA.mesh.position.set(0.06, 0.135, -0.02);
  ribbonB.mesh.position.set(-0.05, 0.115, -0.02);
  neckBase.add(ribbonA.mesh, ribbonB.mesh);
  scarf.ribbons.push(ribbonA, ribbonB);

  /* wings */
  const wings = {};
  for (const side of [1, -1]) {
    const w = buildWing(side);
    group.add(w.group);
    wings[side === 1 ? 'r' : 'l'] = w;
  }

  /* legs */
  const legs = {};
  const thighGeo = new THREE.CapsuleGeometry(0.05, 1, 4, 8);
  const shinGeo = new THREE.CapsuleGeometry(0.026, 1, 4, 8);
  const kneeGeo = new THREE.SphereGeometry(0.048, 10, 8);
  for (const side of [1, -1]) {
    const leg = { side };
    leg.thigh = new THREE.Mesh(thighGeo, M.cream);
    leg.shin = new THREE.Mesh(shinGeo, M.leg);
    leg.knee = new THREE.Mesh(kneeGeo, M.cream);
    leg.foot = makeFoot(side);
    for (const o of [leg.thigh, leg.shin, leg.knee]) {
      o.castShadow = true;
      group.add(o);
    }
    group.add(leg.foot);
    legs[side === 1 ? 'r' : 'l'] = leg;
  }

  return {
    group, body, torso, neckBase, neck, head, skull, beak, upper, pouch, eyes,
    helmet, scarf, wings, legs, tail,
  };
}

function buildWing(side) {
  const g = new THREE.Group();
  const shoulder = V3(0.175 * side, 1.185, -0.02);
  g.position.copy(shoulder);

  const pts = [
    V3(0, 0, 0),
    V3(0.055 * side, -0.075, 0.025),
    V3(0.075 * side, -0.165, 0.10),
    V3(0.05 * side, -0.245, 0.19),
    V3(0.012 * side, -0.275, 0.275),
  ];
  const curve = new THREE.CatmullRomCurve3(pts);
  const arm = new THREE.Mesh(new THREE.TubeGeometry(curve, 26, 0.048, 10, false), M.wing);
  arm.castShadow = true;
  g.add(arm);

  // folded wing surface along the forearm
  const p = curve.getPoint(0.86);
  const tan = curve.getTangent(0.86);
  const paddle = new THREE.Mesh(SPHERE_GEO, M.wing);
  paddle.scale.set(0.042, 0.115, 0.072);
  paddle.position.copy(p).add(V3(0.005 * side, -0.01, -0.015));
  paddle.quaternion.setFromUnitVectors(UP, tan);
  paddle.castShadow = true;
  g.add(paddle);

  const tipBall = new THREE.Mesh(SPHERE_GEO, M.wing);
  tipBall.scale.setScalar(0.036);
  tipBall.position.copy(pts[pts.length - 1]);
  g.add(tipBall);

  // primaries: trailing backwards and down, fanned
  const featherGeo = new THREE.ConeGeometry(0.05, 0.24, 5, 1);
  const dirTmp = new THREE.Vector3();
  for (let i = 0; i < 3; i++) {
    const t = 0.76 + (i / 2) * 0.23;
    const p2 = curve.getPoint(t);
    const f = new THREE.Mesh(featherGeo, M.wing);
    f.position.copy(p2).add(V3(0.035 * side, -0.105, -0.03));
    dirTmp.set(0.1 * side, -0.8, -0.6).normalize();
    f.quaternion.setFromUnitVectors(UP, dirTmp);
    f.scale.set(0.7, 0.85 + i * 0.1, 0.24);
    f.castShadow = true;
    g.add(f);
  }

  return { group: g, curve, arm };
}

function makeFoot(side) {
  const g = new THREE.Group();
  const ankle = new THREE.Mesh(new THREE.SphereGeometry(0.034, 10, 8), M.leg);
  g.add(ankle);
  const toeGeo = new THREE.ConeGeometry(0.026, 0.135, 4, 1);
  for (let i = -1; i <= 1; i++) {
    const pivot = new THREE.Group();
    pivot.rotation.y = i * 0.42;
    const toe = new THREE.Mesh(toeGeo, M.leg);
    toe.rotation.x = Math.PI / 2;
    toe.scale.z = 0.42;
    toe.position.set(0, -0.016, 0.062);
    pivot.add(toe);
    g.add(pivot);
  }
  return g;
}

/* --------------------------------------------------------------------------
 *  11. Rider assembly, IK, animation
 * ------------------------------------------------------------------------ */
function buildRider() {
  const root = new THREE.Group();
  const lean = new THREE.Group();
  root.add(lean);

  const bike = buildBicycle();
  lean.add(bike.group);

  const pel = buildPelican();
  lean.add(pel.group);

  scene.add(root);
  rider = { root, lean, bike, pel };
}

const HIP_R = V3(0.115, 0.935, -0.115);
const HIP_L = V3(-0.115, 0.935, -0.115);
const THIGH_LEN = 0.375;
const SHIN_LEN = 0.42;
const ANKLE_LIFT = 0.052;

function solveLeg(leg, hip, pedal) {
  const ankle = V3(hip.x, pedal.y + ANKLE_LIFT, pedal.z);
  const dy = ankle.y - hip.y;
  const dz = ankle.z - hip.z;
  let d = Math.hypot(dy, dz);
  d = clamp(d, Math.abs(THIGH_LEN - SHIN_LEN) + 0.03, THIGH_LEN + SHIN_LEN - 0.012);
  const a = (THIGH_LEN * THIGH_LEN - SHIN_LEN * SHIN_LEN + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, THIGH_LEN * THIGH_LEN - a * a));
  const uy = dy / d;
  const uz = dz / d;
  // perpendicular chosen so the knee points forward (+Z)
  const knee = V3(hip.x, hip.y + uy * a + uz * h, hip.z + uz * a - uy * h);
  placeCapsule(leg.thigh, hip, knee, 0.05);
  placeCapsule(leg.shin, knee, ankle, 0.026);
  leg.knee.position.copy(knee);
  leg.foot.position.copy(ankle);
  leg.foot.rotation.x = -Math.sin(crankAngle) * 0.16;
}

function updateRider(t, dt) {
  if (!rider) return;
  const speed = state.speed;
  const angVel = 0.365 * speed;
  theta += angVel * dt;
  const dist = angVel * TRACK_R * dt;
  wheelAngle += dist / WHEEL_R;
  crankAngle += dt * (0.35 + 2.45 * speed);

  const R = TRACK_R;
  const ry = 0.018 + Math.sin(theta * 9.0) * 0.004;
  rider.root.position.set(Math.cos(theta) * R, ry, Math.sin(theta) * R);
  rider.root.rotation.y = -theta;

  const targetLean = (REDUCED ? 0 : 1) * 0.088 * speed * speed + Math.sin(t * 1.3) * 0.006;
  rider.lean.rotation.z = damp(rider.lean.rotation.z, targetLean, 2.6, dt);
  rider.lean.rotation.x = Math.sin(t * 1.1) * 0.004;

  for (const w of rider.bike.wheels) w.rotation.x = wheelAngle;
  rider.bike.crank.rotation.x = crankAngle;
  rider.bike.pedals.r.rotation.x = -crankAngle;
  rider.bike.pedals.l.rotation.x = -crankAngle;

  // analytic pedal positions (bike local space)
  const pedalR = V3(0.128, BB.y + CRANK_R * Math.cos(crankAngle), BB.z + CRANK_R * Math.sin(crankAngle));
  const pedalL = V3(-0.128, BB.y - CRANK_R * Math.cos(crankAngle), BB.z - CRANK_R * Math.sin(crankAngle));
  solveLeg(rider.pel.legs.r, HIP_R, pedalR);
  solveLeg(rider.pel.legs.l, HIP_L, pedalL);

  // pelican body motion
  const pel = rider.pel;
  const bob = Math.sin(crankAngle * 2) * 0.006 + Math.sin(t * 2.1) * 0.004;
  pel.body.position.y = bob;
  pel.body.rotation.z = Math.sin(t * 1.4) * 0.012;
  pel.body.rotation.x = Math.sin(t * 0.9) * 0.008;

  // head & neck
  const look = Math.sin(t * 0.55) * 0.5 + Math.sin(t * 0.23) * 0.3;
  const shake = react > 0 ? Math.sin(t * 42) * 0.32 * react : 0;
  pel.neckBase.rotation.y = damp(pel.neckBase.rotation.y, look * 0.16, 2.2, dt);
  pel.neckBase.rotation.x = damp(pel.neckBase.rotation.x, Math.sin(t * 1.6) * 0.035 - speed * 0.02, 2.2, dt);
  pel.head.rotation.z = shake + Math.sin(t * 1.1) * 0.02;
  pel.head.rotation.y = Math.sin(t * 0.7 + 1.0) * 0.06;

  // pouch jiggle
  const wob = Math.sin(crankAngle * 2 + 0.6) * 0.05 + react * Math.sin(t * 26) * 0.12;
  pel.pouch.scale.set(1 + wob * 0.25, 1 + wob, 1 + wob * 0.35);
  pel.beak.rotation.x = 0.04 + react * 0.24 + Math.sin(t * 1.2) * 0.012;

  // eyes blink
  const blinkPhase = (t * 0.55) % 1;
  const blink = blinkPhase > 0.975 ? Math.sin((blinkPhase - 0.975) / 0.025 * Math.PI) : 0;
  for (const e of pel.eyes) {
    e.eye.scale.y = 1 - blink * 0.92;
    e.glint.visible = blink < 0.5;
  }

  // wings flutter
  const flutter = Math.sin(t * 2.4) * (REDUCED ? 0.006 : 0.018) + react * Math.sin(t * 30) * 0.05;
  pel.wings.r.group.rotation.z = flutter;
  pel.wings.l.group.rotation.z = -flutter;
  pel.wings.r.group.rotation.x = Math.sin(t * 1.7) * 0.02;
  pel.wings.l.group.rotation.x = Math.sin(t * 1.7 + 0.4) * 0.02;

  // scarf ribbons
  updateScarf(pel.scarf, t, speed);

  // helmet + head follow (already children of head)
  // bell / lights response
  const nightAmt = smoothstep(0.22, 0.85, state.night);
  rider.bike.headlight.intensity = nightAmt * 0.85;
  rider.bike.spot.intensity = nightAmt * 9.0;
  rider.bike.lens.material.emissiveIntensity = 0.2 + nightAmt * 2.2;
  rider.bike.tailLight.material.emissiveIntensity = 0.3 + nightAmt * 2.4;

  // count pedal strokes for audio
  const phase = crankAngle / Math.PI;
  if (Math.floor(phase) !== Math.floor(pedalPhase)) {
    if (audio && audio.enabled) audio.pedal(phase % 1);
  }
  pedalPhase = phase;
}

function updateScarf(scarf, t, speed) {
  for (let r = 0; r < scarf.ribbons.length; r++) {
    const rb = scarf.ribbons[r];
    const arr = rb.positions;
    const segs = rb.segs;
    const len = rb.length;
    const phase = r * 1.7;
    for (let i = 0; i <= segs; i++) {
      const u = i / segs;
      const flutterAmt = 0.055 * (0.35 + speed * 0.6) * u * u;
      const w1 = Math.sin(t * 7.5 - u * 5.5 + phase);
      const w2 = Math.sin(t * 5.1 - u * 3.2 + phase * 1.3);
      const y = u * 0.10 + Math.sin(u * 3.1 - t * 2.2 + phase) * 0.06 * u + w1 * flutterAmt * 0.55;
      const x = 0.035 * u + w2 * flutterAmt + Math.sin(u * 4.0 + t * 1.3 + phase) * 0.03 * u;
      const z = -u * len + Math.sin(t * 4.3 + u * 2.0) * 0.02 * u;
      const hw = rb.width * 0.5 * (1 - u * 0.55);
      arr[i * 6 + 0] = x - hw;
      arr[i * 6 + 1] = y;
      arr[i * 6 + 2] = z;
      arr[i * 6 + 3] = x + hw;
      arr[i * 6 + 4] = y + Math.sin(t * 6.0 + u * 4.0) * 0.012 * u;
      arr[i * 6 + 5] = z;
    }
    rb.geo.attributes.position.needsUpdate = true;
    rb.geo.computeVertexNormals();
  }
}

/* --------------------------------------------------------------------------
 *  12. Camera rig
 * ------------------------------------------------------------------------ */
const CINEMA_SHOTS = [
  { dist: 4.0, polar: 1.37, targetY: 1.0, az: 'spin', dur: 9.5 },
  { dist: 3.3, polar: 1.5, targetY: 0.55, az: 'side', dur: 6.5 },
  { dist: 11.0, polar: 1.16, targetY: 0.9, az: 'spin', dur: 8.5 },
  { dist: 2.7, polar: 1.28, targetY: 1.15, az: 'frontside', dur: 6.0 },
  { dist: 4.4, polar: 1.42, targetY: 0.85, az: 'behind', dur: 7.0 },
];

class CameraRig {
  constructor(cam) {
    this.camera = cam;
    this.mode = state.mode;
    this.spin = 4.69;
    this.az = 0.62;
    this.polar = 1.34;
    this.dist = 4.3;
    this.target = V3(0, 1.0, 0);
    this.userAz = 0;
    this.userPolar = 0;
    this.userZoom = 1;
    this.dragging = false;
    this.idle = 0;
    this.cinema = { shot: 0, t: 0 };
    this.shake = 0;
    // hero framing (overridable from the URL for deterministic screenshots)
    this.hero = { azOff: 0.62, polar: 1.38, dist: 3.5 };
    const camQ = (Q.get('cam') || '').split(',').map(Number);
    if (camQ.length === 3 && camQ.every(Number.isFinite)) {
      this.hero = { azOff: camQ[0], polar: camQ[1], dist: camQ[2] };
    }
  }

  setMode(m) {
    this.mode = m;
    this.cinema.t = 0;
    this.userAz = 0;
    this.userPolar = 0;
    this.userZoom = 1;
    this.idle = 0;
  }

  drag(dx, dy) {
    this.userAz -= dx * 0.0052;
    this.userPolar -= dy * 0.0042;
    this.userPolar = clamp(this.userPolar, -0.85, 0.55);
    this.idle = 0;
  }

  zoom(delta) {
    this.userZoom = clamp(this.userZoom * Math.exp(delta * 0.0011), 0.42, 2.4);
    this.idle = 0;
  }

  reset() {
    this.userAz = 0;
    this.userPolar = 0;
    this.userZoom = 1;
    this.spin = 0.62;
  }

  update(dt) {
    if (!rider) return;
    const rp = rider.root.position;
    const yaw = rider.root.rotation.y;
    let dAz = 0;
    let dPolar = 1.34;
    let dDist = 4.3;
    let dY = 1.0;
    let tgt = V3(rp.x, 1.0, rp.z);

    if (this.mode === 'orbit') {
      tgt = V3(0, 1.05, 0);
      dAz = this.spin;
      dPolar = 1.27;
      dDist = 13.0;
    } else if (this.mode === 'chase') {
      dAz = Math.PI + yaw;
      dPolar = 1.32;
      dDist = 3.9;
      dY = 0.95;
      tgt = V3(rp.x, dY, rp.z);
    } else if (this.mode === 'cinema') {
      const shot = CINEMA_SHOTS[this.cinema.shot];
      if (!state.paused) {
        this.cinema.t += dt;
        if (this.cinema.t > shot.dur) {
          this.cinema.t = 0;
          this.cinema.shot = (this.cinema.shot + 1) % CINEMA_SHOTS.length;
        }
      }
      const s = CINEMA_SHOTS[this.cinema.shot];
      if (s.az === 'spin') dAz = -(Math.PI / 2 + theta) + this.hero.azOff;
      else if (s.az === 'behind') dAz = Math.PI + yaw;
      else if (s.az === 'side') dAz = yaw + Math.PI * 0.5 + 0.25;
      else dAz = yaw - 0.55;
      dPolar = s.polar;
      dDist = s.dist;
      dY = s.targetY;
      tgt = V3(rp.x, dY, rp.z);
    } else {
      // hero: camera sits between island centre and rider, so the pelican is
      // always silhouetted against the sunset sea
      const sway = REDUCED ? 0 : Math.sin(sceneTime * 0.115) * 0.26;
      dAz = -(Math.PI / 2 + theta) + this.hero.azOff + sway;
      dPolar = this.hero.polar;
      dDist = this.hero.dist;
      tgt = V3(rp.x, 1.0, rp.z);
    }

    dAz += this.userAz;
    dPolar = clamp(dPolar + this.userPolar, 0.32, 1.53);
    const asp = this.camera.aspect || 1.6;
    if (asp < 1.0) {
      const boost = clamp(1.06 / asp, 1, 1.62);
      dDist *= this.mode === 'orbit' ? Math.min(boost, 1.22) : boost;
    }
    dDist = clamp(dDist * this.userZoom, 1.8, 26);

    const k = this.dragging ? 24 : 3.0;
    this.az = dampAngle(this.az, dAz, k, dt);
    this.polar = damp(this.polar, dPolar, k, dt);
    this.dist = damp(this.dist, dDist, k, dt);
    this.target.lerp(tgt, 1 - Math.exp(-4.5 * dt));

    if (!state.paused && !this.dragging) {
      this.idle += dt;
      if (this.idle > 3.5 && this.mode !== 'orbit') {
        this.userAz = damp(this.userAz, 0, 0.9, dt);
        this.userPolar = damp(this.userPolar, 0, 0.9, dt);
        this.userZoom = damp(this.userZoom, 1, 0.9, dt);
      }
      if (this.mode !== 'cinema' && !REDUCED) this.spin += dt * 0.085;
    }

    const sp = Math.sin(this.polar);
    const cp = Math.cos(this.polar);
    let px = this.target.x + this.dist * sp * Math.sin(this.az);
    let py = this.target.y + this.dist * cp;
    let pz = this.target.z + this.dist * sp * Math.cos(this.az);

    if (!REDUCED) {
      const sway = 0.012 * this.dist * 0.1;
      px += Math.sin(sceneTime * 0.7) * sway;
      py += Math.sin(sceneTime * 0.9 + 1.2) * sway * 0.6;
    }
    this.camera.position.set(px, Math.max(py, 0.42), pz);
    this.camera.lookAt(this.target);
    this.camera.fov = damp(this.camera.fov, this.mode === 'orbit' ? 46 : 42, 4, dt);
    this.camera.updateProjectionMatrix();
  }
}

/* --------------------------------------------------------------------------
 *  13. Environment update (day ↔ night)
 * ------------------------------------------------------------------------ */
const tmpCol = new THREE.Color();
const tmpCol2 = new THREE.Color();
const tmpV = new THREE.Vector3();

function updateEnvironment(t, dt) {
  const n = state.night;
  const ease = smoothstep(0, 1, n);

  // sky
  skyU.uZenith.value.copy(SKY_DAY.zenith).lerp(SKY_NIGHT.zenith, ease);
  skyU.uHorizon.value.copy(SKY_DAY.horizon).lerp(SKY_NIGHT.horizon, ease);
  skyU.uMid.value.copy(SKY_DAY.mid).lerp(SKY_NIGHT.mid, ease);
  skyU.uSunColor.value.copy(SKY_DAY.sun).lerp(SKY_NIGHT.sun, ease);
  skyU.uNight.value = ease;
  skyU.uTime.value = t;
  skyU.uSunDir.value.copy(sunDir);

  // sea
  oceanU.uTime.value = t;
  oceanU.uDeep.value.copy(SEA_DAY.deep).lerp(SEA_NIGHT.deep, ease);
  oceanU.uShallow.value.copy(SEA_DAY.shallow).lerp(SEA_NIGHT.shallow, ease);
  oceanU.uHorizon.value.copy(SKY_DAY.horizon).lerp(SKY_NIGHT.horizon, ease);
  oceanU.uSunColor.value.copy(SKY_DAY.sun).lerp(SKY_NIGHT.sun, ease);
  oceanU.uNight.value = ease;
  oceanU.uAmp.value = 0.62 + Math.sin(t * 0.2) * 0.05;

  farSea.material.color.copy(oceanU.uHorizon.value).multiplyScalar(0.9);

  // fog + exposure
  scene.fog.color.copy(skyU.uHorizon.value).multiplyScalar(0.55);
  scene.fog.density = lerp(0.007, 0.0095, ease);
  renderer.toneMappingExposure = lerp(0.93, 1.22, ease);

  // lights
  hemi.intensity = lerp(0.76, 0.42, ease);
  hemi.color.copy(tmpCol.set(0xbcd6ff)).lerp(tmpCol2.set(0x2c3c6e), ease);
  hemi.groundColor.copy(tmpCol.set(0x55483a)).lerp(tmpCol2.set(0x181c2a), ease);

  sunLight.intensity = lerp(2.05, 0.06, ease);
  sunLight.color.copy(tmpCol.set(0xffd8ae)).lerp(tmpCol2.set(0x6d7fb5), ease);
  fillLight.intensity = lerp(0.62, 0.44, ease);
  fillLight.position.copy(camera.position).add(tmpV.set(1.5, 2.5, 1.5));
  fillLight.target.position.copy(rig ? rig.target : sunTarget.position);
  fillLight.color.copy(tmpCol.set(0xffe9d2)).lerp(tmpCol2.set(0x8fa6d8), ease);

  moonLight.intensity = smoothstep(0.15, 0.9, n) * 1.25;

  // moon + stars
  moonMesh.material.opacity = smoothstep(0.3, 0.95, n);
  moonGlow.material.opacity = smoothstep(0.35, 1.0, n) * 0.42;
  moonGlow.visible = moonMesh.material.opacity > 0.01;

  // clouds
  clouds.rotation.y = t * 0.0028;
  const cloudTint = tmpCol.set(0xffd9c0).lerp(tmpCol2.set(0x2b3a68), ease);
  clouds.children.forEach((spr, i) => {
    spr.material.color.copy(cloudTint);
    spr.material.opacity = lerp(0.34, 0.07, ease) * (0.75 + 0.25 * Math.sin(i * 2.3));
    spr.position.y = spr.userData.baseY + Math.sin(t * 0.55 + i * 1.7) * 0.45;
  });

  // time-of-day material tinting
  for (let i = 0; i < TINTS.length; i++) {
    const m = TINTS[i];
    m.color.copy(m.userData.dayColor).lerp(m.userData.nightColor, ease);
  }

  // stars
  if (starDust) starDust.material.opacity = ease * (0.6 + 0.12 * Math.sin(t * 0.7));
  if (starBright) starBright.material.opacity = ease * 0.95;
  if (moteU) {
  // motes
  moteU.uTime.value = t;
  moteU.uNight.value = ease;
  moteU.uPixelRatio.value = renderer.getPixelRatio();
  }

  // gulls
  for (const b of gulls) {
    const a = t * b.speed + b.phase;
    b.group.position.set(Math.cos(a) * b.radius, b.height + Math.sin(t * 0.4 + b.phase) * 0.8, Math.sin(a) * b.radius);
    b.group.rotation.y = -(a + Math.PI / 2);
    const flap = Math.sin(t * b.flap + b.phase) * 0.65;
    b.wingR.rotation.z = -flap;
    b.wingL.rotation.z = flap;
  }

  // palms sway
  for (const p of palmLeaves) {
    p.mesh.rotation.z = p.base + Math.sin(t * 1.1 + p.phase) * 0.035;
  }

  // sailboat
  if (sailboat) {
    sailboat.position.y = -0.42 + Math.sin(t * 0.6) * 0.06;
    sailboat.rotation.z = Math.sin(t * 0.5) * 0.03;
  }

  // lighthouse
  beamGroup.rotation.y = t * 0.4;
  beamGroup.visible = Math.hypot(camera.position.x, camera.position.z) > 8.5;
  beamMat.opacity = smoothstep(0.3, 0.9, n) * 0.09;
  lighthouse.lanternMat.emissiveIntensity = 0.18 + smoothstep(0.2, 0.9, n) * 1.6;
  lanternLight.intensity = smoothstep(0.3, 0.9, n) * 7.5;
  lighthouse.glow.material.opacity = smoothstep(0.3, 0.95, n) * 0.8;
}

/* --------------------------------------------------------------------------
 *  14. Render loop
 * ------------------------------------------------------------------------ */
let fps = 60, fpsFrames = 0, fpsTime = 0, qualityStep = 0;

function renderFrame() {
  if (composer && state.bloom) composer.render();
  else renderer.render(scene, camera);
  if (bloomPass) bloomPass.enabled = state.bloom;
  if (starDust) { starDust.material.size = 2.0 * renderer.getPixelRatio(); starBright.material.size = 3.6 * renderer.getPixelRatio(); }
}

function animate() {
  requestAnimationFrame(animate);
  const rawDt = Math.min(clock.getDelta(), 0.06);
  const dt = state.paused ? 0 : rawDt;
  if (!state.paused) sceneTime += dt;

  const t = sceneTime;

  if (!state.paused) {
    updateRider(t, dt);
    updateScarf(rider.pel.scarf, t, state.speed);
  } else {
    // keep camera and environment responsive while paused
    updateScarf(rider.pel.scarf, t, 0);
  }

  rig.update(rawDt);
  updateEnvironment(t, rawDt);
  react = Math.max(0, react - rawDt * 1.5);

  // audio follow
  if (audio && audio.enabled) {
    audio.setSpeed(state.speed);
    audio.setNight(state.night);
    gullTimer -= rawDt;
    if (gullTimer <= 0) {
      gullTimer = 12 + Math.random() * 16;
      audio.gull();
    }
  }

  if (sky) sky.position.copy(camera.position);

  renderFrame();

  if (Q.get('pick') && !api._picked && api.fps > 0) {
    api._picked = true;
    const [px, py] = (Q.get('pick') || '').split(',').map(Number);
    if (Number.isFinite(px) && Number.isFinite(py)) {
      ndc.x = (px / window.innerWidth) * 2 - 1;
      ndc.y = -(py / window.innerHeight) * 2 + 1;
      raycaster.setFromCamera(ndc, camera);
      const hits = raycaster.intersectObjects(scene.children, true).slice(0, 4).map((h) => {
        const wp = h.object.getWorldPosition(new THREE.Vector3());
        return {
          d: +h.distance.toFixed(2),
          geo: h.object.geometry ? h.object.geometry.type : h.object.type,
          col: h.object.material && h.object.material.color ? '#' + h.object.material.color.getHexString() : '',
          pos: wp.toArray().map((v) => +v.toFixed(2)),
        };
      });
      console.log('[pelican] pick ' + JSON.stringify(hits));
    }
  }

  if (Q.has('debug') && !api._dbg && api.fps > 0) {
    api._dbg = true;
    console.log('[pelican] dbg ' + JSON.stringify({
      cam: camera.position.toArray().map((v) => +v.toFixed(2)),
      tgt: rig.target.toArray().map((v) => +v.toFixed(2)),
      dist: +rig.dist.toFixed(2),
      rider: rider.root.position.toArray().map((v) => +v.toFixed(2)),
      pixel: renderer.getPixelRatio(),
      dprCap: state.dprCap,
    }));
  }

  // fps + adaptive quality
  fpsFrames++;
  fpsTime += rawDt;
  if (fpsTime > 0.5) {
    fps = fpsFrames / fpsTime;
    fpsFrames = 0;
    fpsTime = 0;
    api.fps = Math.round(fps);
    if (state.quality === 'auto' && !state.paused) {
      if (sceneTime > 3 && qualityStep === 0 && fps < 32) {
        qualityStep = 1;
        state.dprCap = 1.0;
        applySize();
      } else if (qualityStep === 1 && fps < 22) {
        qualityStep = 2;
        state.bloom = false;
        applySize();
      }
    }
  }
}

/* --------------------------------------------------------------------------
 *  15. Sizing, poster export
 * ------------------------------------------------------------------------ */
function applySize() {
  const w = Math.max(1, window.innerWidth);
  const h = Math.max(1, window.innerHeight);
  const dpr = Math.min(window.devicePixelRatio || 1, state.dprCap) * state.posterScale;
  renderer.setPixelRatio(dpr);
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  if (composer) {
    if (composer.setPixelRatio) composer.setPixelRatio(dpr);
    composer.setSize(w, h);
  }
  if (moteU) moteU.uPixelRatio.value = dpr;
  if (bloomPass) bloomPass.enabled = state.bloom;
}

let posterBusy = false;
async function savePoster() {
  if (posterBusy) return;
  posterBusy = true;
  const wasHidden = document.body.classList.contains('ui-hidden');
  const flash = document.createElement('div');
  flash.style.cssText = 'position:fixed;inset:0;z-index:40;background:#fff;opacity:0.85;pointer-events:none;transition:opacity .5s;';
  document.body.appendChild(flash);
  requestAnimationFrame(() => { flash.style.opacity = '0'; });
  setTimeout(() => flash.remove(), 700);

  try {
    document.body.classList.add('ui-hidden');
    state.posterScale = 2;
    applySize();
    await nextFrame();
    await nextFrame();
    renderFrame();
    const url = canvas.toDataURL('image/png');
    state.posterScale = 1;
    applySize();
    renderFrame();
    if (!wasHidden) document.body.classList.remove('ui-hidden');
    const a = document.createElement('a');
    a.href = url;
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    a.download = `pelican-ride-${stamp}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    toast('海报已保存 · poster saved');
  } catch (e) {
    console.warn('[pelican] poster failed', e);
    state.posterScale = 1;
    applySize();
    document.body.classList.remove('ui-hidden');
    toast('保存失败 · export failed');
  }
  posterBusy = false;
}

/* --------------------------------------------------------------------------
 *  16. UI wiring
 * ------------------------------------------------------------------------ */
const els = {};
function cacheEls() {
  els.btnPlay = $('#btn-play');
  els.btnSound = $('#btn-sound');
  els.btnShot = $('#btn-shot');
  els.btnHide = $('#btn-hide');
  els.btnAbout = $('#btn-about');
  els.btnCloseAbout = $('#btn-close-about');
  els.uiRestore = $('#ui-restore');
  els.speed = $('#speed');
  els.speedVal = $('#speed-val');
  els.night = $('#night');
  els.nightVal = $('#night-val');
  els.about = $('#about');
  els.modeBtns = Array.from(document.querySelectorAll('[data-mode]'));
}

function nightLabel(v) {
  if (v < 0.22) return '黄昏';
  if (v < 0.5) return '日落';
  if (v < 0.78) return '入夜';
  return '夜晚';
}

function setSpeed(v) {
  state.speed = clamp(v, 0.05, 2);
  api.speed = state.speed;
  if (els.speedVal) els.speedVal.textContent = `${state.speed.toFixed(1)}×`;
  if (els.speed) els.speed.value = String(state.speed);
  if (audio && audio.enabled) audio.setSpeed(state.speed);
}

function setNight(v) {
  state.night = clamp(v, 0, 1);
  api.night = state.night;
  if (els.nightVal) els.nightVal.textContent = nightLabel(state.night);
  if (els.night) els.night.value = String(state.night);
  if (audio && audio.enabled) audio.setNight(state.night);
}

function setPaused(p) {
  state.paused = !!p;
  api.paused = state.paused;
  if (els.btnPlay) {
    els.btnPlay.classList.toggle('paused', !state.paused);
    els.btnPlay.setAttribute('aria-pressed', String(state.paused));
    els.btnPlay.setAttribute('aria-label', state.paused ? '继续骑行' : '暂停骑行');
  }
  if (audio) audio.setEnabled(state.sound && !state.paused && !document.hidden);
}

function setMode(m) {
  state.mode = m;
  api.mode = m;
  rig.setMode(m);
  for (const b of els.modeBtns) {
    const on = b.dataset.mode === m;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  }
}

async function toggleSound() {
  if (!audio) {
    toast('声音模块加载中…');
    return;
  }
  try {
    if (!audio.ready) await audio.init();
    const on = !audio.enabled;
    audio.setEnabled(on);
    audio.setSpeed(state.speed);
    audio.setNight(state.night);
    state.sound = on;
    api.sound = on;
    if (els.btnSound) {
      els.btnSound.setAttribute('aria-pressed', String(on));
      els.btnSound.setAttribute('aria-label', on ? '关闭声音' : '开启声音');
    }
    toast(on ? '♪ 海岸的声音' : '静音');
  } catch (e) {
    console.warn('[pelican] audio init failed', e);
    toast('这个浏览器无法播放声音');
  }
}

function bindUI() {
  cacheEls();
  if (els.btnPlay) els.btnPlay.addEventListener('click', () => setPaused(!state.paused));
  if (els.btnSound) els.btnSound.addEventListener('click', toggleSound);
  if (els.btnShot) els.btnShot.addEventListener('click', savePoster);
  if (els.btnHide) els.btnHide.addEventListener('click', () => setUI(false));
  if (els.uiRestore) els.uiRestore.addEventListener('click', () => setUI(true));
  if (els.btnAbout) {
    els.btnAbout.addEventListener('click', () => {
      if (els.about && !els.about.open) els.about.showModal();
    });
  }
  if (els.btnCloseAbout) {
    els.btnCloseAbout.addEventListener('click', () => els.about && els.about.close());
  }
  if (els.about) {
    els.about.addEventListener('click', (e) => {
      if (e.target === els.about) els.about.close();
    });
  }
  if (els.speed) els.speed.addEventListener('input', (e) => setSpeed(parseFloat(e.target.value)));
  if (els.night) els.night.addEventListener('input', (e) => setNight(parseFloat(e.target.value)));
  for (const b of els.modeBtns) b.addEventListener('click', () => setMode(b.dataset.mode));

  window.addEventListener('keydown', (e) => {
    if (e.target && /input|textarea|select/i.test(e.target.tagName)) return;
    const k = e.key.toLowerCase();
    if (k === ' ' || e.code === 'Space') {
      e.preventDefault();
      setPaused(!state.paused);
    } else if (k === 'h') {
      setUI(!state.ui);
    } else if (k === 's') {
      toggleSound();
    } else if (k === 'p') {
      savePoster();
    } else if (k === 'i') {
      if (els.about) (els.about.open ? els.about.close() : els.about.showModal());
    } else if (k === 'r') {
      rig.reset();
      setMode('hero');
      toast('镜头已复位');
    } else if (k === '1') setMode('hero');
    else if (k === '2') setMode('chase');
    else if (k === '3') setMode('orbit');
    else if (k === '4') setMode('cinema');
    else if (k === 'escape' && els.about && els.about.open) els.about.close();
  });

  // intro hint fade
  setTimeout(() => hintEl && hintEl.classList.add('fade'), 9000);
}

/* --------------------------------------------------------------------------
 *  17. Pointer / touch camera input + pelican pick
 * ------------------------------------------------------------------------ */
const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();

function bindInput() {
  const el = canvas;
  let pointerId = null;
  let lastX = 0;
  let lastY = 0;
  let downX = 0;
  let downY = 0;
  let downTime = 0;
  let moved = 0;
  const pointers = new Map();

  el.addEventListener('pointerdown', (e) => {
    el.setPointerCapture?.(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 1) {
      pointerId = e.pointerId;
      lastX = e.clientX;
      lastY = e.clientY;
      downX = e.clientX;
      downY = e.clientY;
      downTime = performance.now();
      moved = 0;
      rig.dragging = true;
      rig.idle = 0;
      canvas.style.cursor = 'grabbing';
    }
  });

  el.addEventListener('pointermove', (e) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size >= 2) {
      // pinch zoom
      const pts = Array.from(pointers.values());
      const d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      if (el._lastPinch) rig.zoom((el._lastPinch - d) * 2.2);
      el._lastPinch = d;
      return;
    }
    if (e.pointerId !== pointerId) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    moved += Math.abs(dx) + Math.abs(dy);
    rig.drag(dx, dy);
  });

  function endPointer(e) {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) el._lastPinch = 0;
    if (e.pointerId !== pointerId) return;
    pointerId = null;
    rig.dragging = false;
    canvas.style.cursor = 'grab';
    if (moved < 6 && performance.now() - downTime < 420) handlePick(e.clientX, e.clientY);
  }

  el.addEventListener('pointerup', endPointer);
  el.addEventListener('pointercancel', endPointer);

  el.addEventListener('wheel', (e) => {
    e.preventDefault();
    rig.zoom(e.deltaY);
  }, { passive: false });

  el.addEventListener('dblclick', () => {
    rig.reset();
    toast('镜头已复位');
  });

  // first gesture unlocks audio
  const unlock = () => {
    if (audio && !audio.ready && state.sound) {
      audio.init().then(() => audio.setEnabled(true)).catch(() => {});
    }
  };
  window.addEventListener('pointerdown', unlock, { once: true });
  window.addEventListener('keydown', unlock, { once: true });
}

function handlePick(cx, cy) {
  if (!rider) return;
  const rect = canvas.getBoundingClientRect();
  ndc.x = ((cx - rect.left) / rect.width) * 2 - 1;
  ndc.y = -((cy - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(ndc, camera);
  const hits = raycaster.intersectObject(rider.pel.group, true);
  const hitsBike = raycaster.intersectObject(rider.bike.group, true);
  if (hits.length || hitsBike.length) {
    react = 1;
    if (audio && audio.enabled) {
      audio.bell();
      toast('叮——');
    } else {
      toast('叮—— 打开 ♪ 试试声音');
    }
  }
}

/* --------------------------------------------------------------------------
 *  18. Boot
 * ------------------------------------------------------------------------ */
async function boot() {
  try {
    setProgress(4, '正在给轮胎打气…');
    await nextFrame();

    PostFX = await loadPostFX();
    initRenderer();

    setProgress(18, '正在铺好海面…');
    await nextFrame();
    buildSky();
    buildStars();
    buildSunMoon();
    buildOcean();
    buildLights();

    setProgress(36, '正在种下第一棵棕榈…');
    await nextFrame();
    buildIsland();
    buildClouds();
    buildGulls();
    buildSailboat();
    buildMotes();

    setProgress(58, '正在组装自行车…');
    await nextFrame();
    buildRider();

    setProgress(76, '正在给鹈鹕戴头盔…');
    await nextFrame();
    updateRider(0, 0);
    sceneTime = 2.0;
    rig = new CameraRig(camera);
    rig.setMode(state.mode);
    applySize();
    rig.update(1);
    rig.update(1);
    updateRider(0, 0);
    updateEnvironment(2.0, 0.016);

    setProgress(88, '正在调整落日角度…');
    await nextFrame();
    bindUI();
    bindInput();
    setSpeed(state.speed);
    setNight(state.night);
    setPaused(state.paused);
    setUI(state.ui);
    if (!state.ui) document.body.classList.add('capture-mode');
    for (const b of els.modeBtns) {
      const on = b.dataset.mode === state.mode;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    }

    // audio is optional — never block the scene on it
    import('./audio.js')
      .then((m) => {
        audio = m && typeof m.createAudioEngine === 'function' ? m.createAudioEngine() : null;
        api.audio = !!audio;
      })
      .catch((e) => {
        console.info('[pelican] audio module unavailable (visuals unaffected)', e && e.message);
        api.audio = false;
      });

    setProgress(96, '准备好了，出发 —');
    await nextFrame();
    renderFrame();
    await nextFrame();
    renderFrame();

    applySize();
    window.addEventListener('resize', applySize);
    document.addEventListener('visibilitychange', () => {
      if (audio) audio.setEnabled(!document.hidden && state.sound && !state.paused);
    });

    if (Q.get('skipintro') === '1' && loaderEl && loaderEl.parentNode) {
      loaderEl.remove();
      document.body.classList.remove('is-loading');
    }

    setProgress(100);
    api.ready = true;
    document.title = '鹈鹕骑行 · Pelican on a Bicycle — 3D';
    document.body.classList.add('loaded');
    setTimeout(() => document.body.classList.remove('is-loading'), 1200);
    setTimeout(() => { if (loaderEl && loaderEl.parentNode) loaderEl.remove(); }, 2200);

    api.info = () => ({
      fps: api.fps,
      drawCalls: renderer.info.render.calls,
      triangles: renderer.info.render.triangles,
      pixelRatio: renderer.getPixelRatio(),
      mode: state.mode,
      paused: state.paused,
      night: state.night,
      speed: state.speed,
      audio: !!audio,
      gpu: (() => {
        try {
          const gl = renderer.getContext();
          const ext = gl.getExtension('WEBGL_debug_renderer_info');
          return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
        } catch (e) { return 'unknown'; }
      })(),
    });

    const hide = (Q.get('hide') || '').split(',').filter(Boolean);
    for (const name of hide) {
      if (name === 'clouds' && clouds) clouds.visible = false;
      if (name === 'motes' && motePoints) motePoints.visible = false;
      if (name === 'stars') { if (starDust) starDust.visible = false; if (starBright) starBright.visible = false; }
      if (name === 'moon') { moonMesh.visible = false; moonGlow.visible = false; }
      if (name === 'gulls') gulls.forEach((g) => (g.group.visible = false));
      if (name === 'island' && islandGroup) islandGroup.visible = false;
      if (name === 'rider' && rider) rider.root.visible = false;
    }
    if (hide.length) console.log('[pelican] hid ' + hide.join(','));

    console.log('[pelican] ready', api.info());
    clock = new THREE.Clock();
    clock.start();
    animate();
  } catch (err) {
    console.error('[pelican] fatal', err);
    errors.push(String((err && err.stack) || err));
    if (loaderEl) {
      loaderEl.innerHTML = `<div class="loader-inner"><div class="loader-mark">🐦</div>
        <div class="loader-title">加载失败</div>
        <div class="loader-sub">${String((err && err.message) || err)}</div></div>`;
    }
  }
}

boot();
