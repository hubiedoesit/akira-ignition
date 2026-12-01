/* Add-on layer for the test bench: neon city, extra render modes, ride feel, sound, cinema mode and clip export.
   Talks to the core bundle only through window.app. */
(() => {
'use strict';
const app = window.app;
if (!app || !app.THREE) return;
const T = app.THREE;
const { scene, camera, renderer, bike, sim, ctl, stage, controls, composer, bloom } = app;
const $ = id => document.getElementById(id);
const stageEl = $('stage'), overlay = $('overlay'), octx = overlay.getContext('2d');
const night = stage.groups.night, studio = stage.groups.studio;
const small = Math.min(innerWidth, innerHeight) < 520;
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const basePR = renderer.getPixelRatio();
/* speed bumps are out: none thrown automatically, none in the film, no button */
try { ctl.autoBumps = false; sim.addBump = () => {}; if (sim.bumps) { sim.bumps.length = 0; setInterval(() => { if (sim.bumps.length) sim.bumps.length = 0; }, 80); } const au = $('auto'); if (au) { au.checked = false; au.dispatchEvent(new Event('input', { bubbles: true })); au.dispatchEvent(new Event('change', { bubbles: true })); (au.closest('label') || au).style.display = 'none'; } const bb = $('bump'); if (bb) bb.style.display = 'none'; } catch (e) {}
const spec = bike.spec;
const G = 240;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const lerp = (a, b, t) => a + (b - a) * t;
const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const rng = seed => () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const wrapX = (x, d) => ((x - d) % G + G * 1.5) % G - G / 2;
const V = (x, y, z) => new T.Vector3(x, y, z);
const hot = (hex, k) => new T.Color(hex).multiplyScalar(k);

const S = {
  mode: 'paint', env: stage.kind, map: stage.kind, cinema: false, fmt: '16x9', rain: true, slowmo: false, forceSlow: false,
  speedFx: !reduced, hud: true, gas: false, freeze: false, cut: 'feature', photo: false, bloomK: 1.4, ss: small ? 1 : 1.5, code: true, grain: true, bars: false, pr: 0, flash: 0, card: null, capSub: '', explode: 0, ts: 1, now: 0, leanKey: 0, leanBtn: 0, leanScript: 0, lean: 0, lat: 0,
  latV: 0, shake: 0, caption: '', brakeKey: false
};
const FMTS = small ? { '16x9': [1280, 720], '4x5': [864, 1080], '1x1': [960, 960] } : { '16x9': [1920, 1080], '4x5': [1080, 1350], '1x1': [1080, 1080] };
const fmt = () => FMTS[S.fmt];

/* ---------- image quality: 8x multisampling where the GPU allows, full anisotropic filtering ---------- */
const QUAL = { msaa: 4, aniso: Math.min(16, renderer.capabilities.getMaxAnisotropy ? renderer.capabilities.getMaxAnisotropy() : 4) };
try { const cap = renderer.capabilities, ms = small ? 4 : Math.min(8, cap.maxSamples || 4); QUAL.msaa = ms; QUAL.aniso = Math.min(16, cap.getMaxAnisotropy ? cap.getMaxAnisotropy() : 4);
  if (composer) for (const rt of [composer.renderTarget1, composer.renderTarget2]) if (rt && rt.samples !== ms) { rt.samples = ms; rt.dispose(); } } catch (e) {}

/* ---------- scene plumbing ---------- */
const bumpMeshes = scene.children.filter(c => c.isMesh);
const carrier = new T.Group(); scene.add(carrier); carrier.add(bike.root);
const fxg = new T.Group(); scene.add(fxg);
const nightBase = night.children.filter(c => c.isGroup || (c.isMesh && c.geometry && c.geometry.type === 'BoxGeometry'));
const city = new T.Group(); night.add(city);
const scroll = [];
const flick = [];
const beacons = [];

function ctex(w, h, draw, repeat) {
  const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w, h);
  const t = new T.CanvasTexture(c); t.colorSpace = T.SRGBColorSpace; t.anisotropy = QUAL.aniso;
  if (repeat) t.wrapS = t.wrapT = T.RepeatWrapping;
  return t;
}
const glowTex = ctex(64, 64, (g) => { const r = g.createRadialGradient(32, 32, 0, 32, 32, 32); r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(.25, 'rgba(255,255,255,.55)'); r.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = r; g.fillRect(0, 0, 64, 64); });

/* ---------- bends: the world curves away ahead of the bike. Every material's vertex stage shifts points sideways by the square and cube of their distance ahead, so the road sweeps left and right while the bike, at zero, stays put ---------- */
const BEND = { value: new T.Vector3() }, BENDS = { dirty: true, k: 0 };
{ const line = 'bw.z += uBend.x * bw.x * bw.x + uBend.y * bw.x * bw.x * bw.x; bw.y += uBend.z * bw.x * bw.x;';
  const chunk = T.ShaderChunk.project_vertex.replace('mvPosition = modelViewMatrix * mvPosition;', `vec4 bw = modelMatrix * mvPosition; ${line} mvPosition = viewMatrix * bw;`);
  T.Material.prototype.onBeforeCompile = function (sh) {
    const v = sh.vertexShader; let o = v;
    if (v.indexOf('#include <project_vertex>') >= 0) o = v.replace('#include <project_vertex>', chunk);
    else if (v.indexOf('vec4 mvPosition = modelViewMatrix[ 3 ];') >= 0) o = v.replace('vec4 mvPosition = modelViewMatrix[ 3 ];', `vec4 bw = modelMatrix[ 3 ]; ${line} vec4 mvPosition = viewMatrix * bw;`);
    if (o !== v) { sh.uniforms.uBend = BEND; sh.vertexShader = 'uniform vec3 uBend;\n' + o; }
  };
  /* culling has to know that far objects have moved sideways */
  const fis = T.Frustum.prototype.intersectsSphere;
  T.Frustum.prototype.intersectsSphere = function (s) { const x = s.center.x, b = BEND.value, pad = Math.abs(b.x) * x * x + Math.abs(b.y * x * x * x) + Math.abs(b.z) * x * x; if (pad < .05) return fis.call(this, s); const r = s.radius; s.radius = r + pad; const hit = fis.call(this, s); s.radius = r; return hit; };
}
/* long straight strips need vertices along their length before they can bend */
function bendPrep(root) {
  root.traverse(o => { if (o.material && !o.userData.bm) { o.userData.bm = 1; for (const m of [].concat(o.material)) m.needsUpdate = true; }
    const g = o.geometry, q = g && g.parameters; if (!q || o.userData.bp) return; o.userData.bp = 1; let ng = null; const n = l => Math.min(160, Math.ceil(l / 4));
    if (g.type === 'PlaneGeometry' && Math.max(q.width, q.height) > 50 && Math.min(q.width, q.height) < 45 && (q.widthSegments || 1) * (q.heightSegments || 1) < 8) ng = new T.PlaneGeometry(q.width, q.height, q.width > 50 ? n(q.width) : 1, q.height > 50 ? n(q.height) : 1);
    else if (g.type === 'BoxGeometry' && q.width > 50 && (q.widthSegments || 1) < 8) ng = new T.BoxGeometry(q.width, q.height, q.depth, n(q.width), 1, 1);
    else if (g.type === 'CylinderGeometry' && q.height > 50 && (q.heightSegments || 1) < 8) ng = new T.CylinderGeometry(q.radiusTop, q.radiusBottom, q.height, q.radialSegments, n(q.height), q.openEnded, q.thetaStart, q.thetaLength);
    if (!ng) return; g.computeBoundingBox(); ng.computeBoundingBox(); if (g.boundingBox.min.distanceTo(ng.boundingBox.min) > .01 || g.boundingBox.max.distanceTo(ng.boundingBox.max) > .01) return;
    const u0 = g.attributes.uv, u1 = ng.attributes.uv; if (u0 && u1) { let a = 0, b = 0, c = 0, d = 0; for (let i = 0; i < u0.count; i++) { a = Math.max(a, Math.abs(u0.getX(i))); b = Math.max(b, Math.abs(u0.getY(i))); } for (let i = 0; i < u1.count; i++) { c = Math.max(c, Math.abs(u1.getX(i))); d = Math.max(d, Math.abs(u1.getY(i))); } if (c > 0 && d > 0 && (Math.abs(a - c) > 1e-3 || Math.abs(b - d) > 1e-3)) for (let i = 0; i < u1.count; i++) u1.setXY(i, u1.getX(i) * a / c, u1.getY(i) * b / d); }
    o.geometry = ng; });
}
function updBend(dt) {
  if (BENDS.dirty) { BENDS.dirty = false; bendPrep(scene); }
  const d = sim.s.dist, want = S.env === 'night' && ctl.ride && !S.freeze ? sstep(4, 22, sim.s.v) : 0; BENDS.k += (want - BENDS.k) * Math.min(1, dt * 1.2); const k = BENDS.k * (S.bendAmt == null ? 1 : S.bendAmt);
  BEND.value.set(k * .0011 * (Math.sin(d / 290) + .55 * Math.sin(d / 131 + 1.3)), k * 3.4e-6 * Math.sin(d / 207 + .7), 0);
}

/* ---------- city ---------- */
const NEON = ['#ff2d6f', '#19e3ff', '#ffd23f', '#7dff6a', '#ff7a1a', '#b98bff', '#ffffff'];
function cjkOK() {
  const px = ch => { const c = document.createElement('canvas'); c.width = c.height = 24; const g = c.getContext('2d'); g.font = '20px sans-serif'; g.fillText(ch, 2, 20); return g.getImageData(0, 0, 24, 24).data.join(''); };
  try { return px('酒') !== px('ラ'); } catch (e) { return false; }
}
function facadeTex(seed, pal, mega) {
  return ctex(512, 1024, (g, w, h) => {
    const r = rng(seed), C = 32; g.fillStyle = '#0b0d18'; g.fillRect(0, 0, w, h);
    for (let y = 0; y < h; y += C) for (let x = 0; x < w; x += C) { g.fillStyle = `rgba(${r() < .5 ? '255,255,255' : '0,0,0'},${r() * .035})`; g.fillRect(x, y, C, C); }
    g.fillStyle = '#06070d'; for (let x = 0; x < w; x += 64) g.fillRect(x, 0, 5, h);
    for (let y = 0; y < h; y += C) { g.fillStyle = 'rgba(255,255,255,.04)'; g.fillRect(0, y, w, 1.5); g.fillStyle = 'rgba(0,0,0,.4)'; g.fillRect(0, y + 1.5, w, 2); }
    for (let y = 0; y < 32; y++) { const office = r() < .1, p = office ? .95 : r() < .24 ? .7 : .06, oc = pal[(r() * pal.length) | 0];
      for (let x = 0; x < 16; x++) { const X = x * C + 9, Y = y * C + 8, W2 = 18, H2 = 18; g.globalAlpha = 1; g.fillStyle = '#05060b'; g.fillRect(X - 2, Y - 2, W2 + 4, H2 + 4);
        if (r() < p) { const a = .35 + r() * .6, col = office ? oc : pal[(r() * pal.length) | 0]; g.globalAlpha = a; g.fillStyle = col; g.fillRect(X, Y, W2, H2); g.globalAlpha = a * .22; g.fillStyle = '#fff'; g.fillRect(X, Y + H2 * .62, W2, H2 * .38);
          g.globalAlpha = 1; const k = r(); if (k < .3) { g.fillStyle = 'rgba(0,0,0,.35)'; for (let b = 0, n = H2 * (.3 + r() * .6); b < n; b += 3) g.fillRect(X, Y + b, W2, 1.4); } else if (k < .42) { g.fillStyle = 'rgba(0,0,0,.6)'; const px = X + 3 + r() * 8; g.fillRect(px, Y + 9, 5, 9); g.beginPath(); g.arc(px + 2.5, Y + 7, 2.6, 0, 7); g.fill(); } else if (k < .5) { g.fillStyle = 'rgba(0,0,0,.45)'; g.fillRect(X + W2 * r() * .6, Y, W2 * .4, H2); }
          g.fillStyle = 'rgba(0,0,0,.55)'; g.fillRect(X + W2 / 2 - .7, Y, 1.4, H2); }
        else { g.fillStyle = 'rgba(60,80,120,.16)'; g.fillRect(X, Y, W2, H2); g.fillStyle = 'rgba(255,255,255,.05)'; g.fillRect(X, Y, W2, 2); }
        if (r() < .07) { g.fillStyle = '#1a1c24'; g.fillRect(X + 2, Y + H2 + 2, 13, 6); g.fillStyle = '#0a0b10'; g.fillRect(X + 4, Y + H2 + 3.5, 9, 1); g.fillRect(X + 4, Y + H2 + 5.5, 9, 1); } } }
    g.globalAlpha = 1; for (let i = 0; i < 3; i++) { const x = (r() * 8 | 0) * 64 + 58; g.fillStyle = '#12141c'; g.fillRect(x, 0, 4, h); g.fillStyle = 'rgba(255,255,255,.06)'; g.fillRect(x, 0, 1, h); }
    for (let i = 0; i < 14; i++) { const x = r() * w, y = r() * h, gr = g.createLinearGradient(0, y, 0, y + 90); gr.addColorStop(0, 'rgba(0,0,0,.28)'); gr.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = gr; g.fillRect(x, y, 6 + r() * 14, 90); }
    if (mega) { for (let y = 0; y < h; y += 256) { g.fillStyle = '#05060a'; g.fillRect(0, y + 100, w, 26); for (let x = 8; x < w; x += 24) { g.fillStyle = r() < .3 ? '#ff5a3a' : 'rgba(255,190,120,.7)'; g.fillRect(x, y + 111, 4, 3); } }
      for (const x of [128, 384]) { g.fillStyle = '#05060a'; g.fillRect(x - 12, 0, 24, h); g.fillStyle = 'rgba(120,220,255,.75)'; g.fillRect(x - 2, 0, 4, h); } }
  }, true);
}
let JPOK = null;
function shopTex(seed) {
  if (JPOK == null) JPOK = cjkOK(); const words = JPOK ? ['酒', '薬', '本', '麺', '茶', '花', '米', '魚', '湯', '靴'] : ['BAR', 'TEA', 'BOOK', 'SOBA', 'CAFE', 'FILM'];
  return ctex(1024, 192, (g, w, h) => {
    const r = rng(seed); g.fillStyle = '#07080d'; g.fillRect(0, 0, w, h); let x = 8;
    while (x < w - 60) {
      const bw = Math.min(w - x - 8, 88 + r() * 140), kind = r(), c = r() < .6 ? '242,214,162' : '168,220,240', a = .45 + r() * .4, top = 56, col = NEON[(r() * 6) | 0];
      if (kind < .2) { /* shutter down */ g.fillStyle = '#16181f'; g.fillRect(x, top, bw, h - top - 10); g.fillStyle = 'rgba(255,255,255,.07)'; for (let y = top; y < h - 12; y += 7) g.fillRect(x, y, bw, 1.5); g.fillStyle = 'rgba(255,255,255,.1)'; g.fillRect(x + bw / 2 - 10, h - 24, 20, 4); }
      else { const gr = g.createLinearGradient(0, top, 0, h); gr.addColorStop(0, `rgba(${c},${a * .45})`); gr.addColorStop(1, `rgba(${c},${a})`); g.fillStyle = gr; g.fillRect(x, top, bw, h - top - 10);
        g.fillStyle = 'rgba(0,0,0,.3)'; for (let k = 0, n = 3 + r() * 5; k < n; k++) { const sx = x + 6 + r() * (bw - 22), sh = 20 + r() * 40; g.fillRect(sx, h - 10 - sh, 8 + r() * 12, sh); }
        g.fillStyle = '#07080d'; for (let mx = x + 26; mx < x + bw - 8; mx += 28) g.fillRect(mx, top, 3, h - top - 10); g.fillRect(x, top + (h - top) * .36, bw, 2);
        const dx = x + bw * (.2 + r() * .5); g.fillStyle = '#0b0c12'; g.fillRect(dx, top + 12, 30, h - top - 22); g.fillStyle = `rgba(${c},${a * .8})`; g.fillRect(dx + 4, top + 18, 22, h - top - 62); g.fillStyle = '#c9ced6'; g.fillRect(dx + 23, top + 70, 2, 12);
        if (kind > .7) { g.fillStyle = kind > .85 ? '#7a1420' : '#1a2a5a'; for (let k = 0; k < 4; k++) g.fillRect(x + 4 + k * (bw - 8) / 4, top, (bw - 8) / 4 - 3, 34); g.fillStyle = 'rgba(255,255,255,.85)'; g.font = '700 22px "Hiragino Sans","Yu Gothic","Noto Sans CJK JP",sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; for (let k = 0; k < 4; k++) g.fillText(words[(r() * words.length) | 0], x + 4 + (k + .5) * (bw - 8) / 4, top + 18); } }
      /* fascia sign with lettering and an awning stripe */
      g.fillStyle = '#0d0e14'; g.fillRect(x, 14, bw, 36); g.fillStyle = col; g.globalAlpha = .8; g.fillRect(x, 14, bw, 3); g.fillRect(x, 47, bw, 3); g.globalAlpha = 1; g.shadowColor = col; g.shadowBlur = 10; g.fillStyle = col; g.textAlign = 'center'; g.textBaseline = 'middle'; g.font = '700 24px "Barlow Condensed","Hiragino Sans","Yu Gothic","Noto Sans CJK JP",sans-serif'; const wd = words[(r() * words.length) | 0] + (JPOK ? words[(r() * words.length) | 0] : ' ' + (10 + (r() * 89 | 0))); g.fillText(wd, x + bw / 2, 33, bw - 12); g.shadowBlur = 0;
      if (r() < .4) { g.fillStyle = '#e8f6ff'; g.globalAlpha = .9; g.fillRect(x + bw - 16, top + 30, 12, h - top - 44); g.globalAlpha = 1; g.fillStyle = '#e0232b'; for (let k = 0; k < 5; k++) g.fillRect(x + bw - 14, top + 34 + k * 14, 8, 6); }
      x += bw + 10 + r() * 28;
    }
    g.fillStyle = '#1b1c22'; g.fillRect(0, h - 10, w, 10);
  });
}
function signTex(text, col, vertical, filled) {
  const w = vertical ? 256 : 1024, h = vertical ? 1024 : 352;
  return ctex(w, h, (g) => {
    g.fillStyle = filled ? col : '#05060a'; g.fillRect(0, 0, w, h);
    if (!filled) { g.fillStyle = 'rgba(255,255,255,.03)'; for (let y = 0; y < h; y += 6) g.fillRect(0, y, w, 2); }
    g.strokeStyle = filled ? '#05060a' : col; g.lineWidth = 12; g.strokeRect(16, 16, w - 32, h - 32); g.lineWidth = 3; g.globalAlpha = .7; g.strokeRect(34, 34, w - 68, h - 68); g.globalAlpha = 1;
    g.fillStyle = filled ? '#05060a' : '#30323a'; for (const [x, y] of [[16, 16], [w - 16, 16], [16, h - 16], [w - 16, h - 16]]) { g.beginPath(); g.arc(x, y, 9, 0, 7); g.fill(); }
    g.fillStyle = filled ? '#07080c' : col; g.textAlign = 'center'; g.textBaseline = 'middle';
    if (!filled) { g.shadowColor = col; g.shadowBlur = 30; }
    const fam = '"Barlow Condensed","Hiragino Sans","Yu Gothic","Noto Sans CJK JP","Noto Sans JP",sans-serif';
    const put = (s, x, y) => { g.fillText(s, x, y); if (!filled) { g.save(); g.shadowBlur = 0; g.globalAlpha = .55; g.fillStyle = '#fff'; g.fillText(s, x, y); g.restore(); } };
    if (vertical) {
      const ch = [...text], cell = (h - 96) / ch.length, fs = Math.min(w * .66, cell * .86);
      g.font = `700 ${fs}px ${fam}`; ch.forEach((c, i) => put(c, w / 2, 48 + cell * (i + .5)));
    } else {
      let fs = h * .58; g.font = `700 ${fs}px ${fam}`; const tw = g.measureText(text).width;
      if (tw > w - 140) { fs *= (w - 140) / tw; g.font = `700 ${fs}px ${fam}`; }
      put(text, w / 2, h / 2 + fs * .04);
    }
  });
}
/* ---------- street architecture: ledges, balconies, plant and roof clutter, built as real geometry and merged per building ---------- */
const DET = { tris: 0, mat: null, tpl: null, on: true };
function detKit() { if (DET.tpl) return DET; const nn = g => g.toNonIndexed(); DET.tpl = { box: nn(new T.BoxGeometry(1, 1, 1)), cyl: nn(new T.CylinderGeometry(.5, .5, 1, 18)), cone: nn(new T.CylinderGeometry(.04, .5, 1, 18)), dish: nn(new T.SphereGeometry(.5, 14, 5, 0, 6.2832, 0, 1.05)) }; DET.mat = new T.MeshBasicMaterial({ vertexColors: true }); return DET; }
/* parts: [type, x, y, z, sx, sy, sz, colour, rx, rz]. Shading is baked per vertex: tops catch the sky, undersides and road-facing faces catch the street's neon */
function detMesh(parts, side, tint) {
  const K = detKit(), m4 = new T.Matrix4(), q = new T.Quaternion(), e = new T.Euler(), p = new T.Vector3(), s = new T.Vector3(), v = new T.Vector3(), nv = new T.Vector3(), n3 = new T.Matrix3(), col = new T.Color(), tc = new T.Color(tint);
  let n = 0; for (const a of parts) n += K.tpl[a[0]].attributes.position.count; const pos = new Float32Array(n * 3), cols = new Float32Array(n * 3), nor = new Float32Array(n * 3); let o = 0;
  for (const a of parts) { const g = K.tpl[a[0]], P = g.attributes.position, N = g.attributes.normal; e.set(a[8] || 0, 0, a[9] || 0); q.setFromEuler(e); m4.compose(p.set(a[1], a[2], a[3]), q, s.set(a[4], a[5], a[6])); n3.getNormalMatrix(m4); col.set(a[7]);
    for (let i = 0; i < P.count; i++) { v.fromBufferAttribute(P, i).applyMatrix4(m4); nv.fromBufferAttribute(N, i).applyMatrix3(n3).normalize(); const f = nv.z * side, sh = nv.y > .5 ? 1.35 : nv.y < -.5 ? .55 : f < -.5 ? 1 : f > .5 ? .42 : .7, k = clamp(1 - v.y / 18, 0, 1) * (nv.y < -.5 ? .34 : f < -.3 ? .2 : nv.y > .5 ? .05 : .09), up = nv.y > .5 ? .035 : 0;
      pos[o] = v.x; pos[o + 1] = v.y; pos[o + 2] = v.z; nor[o] = nv.x; nor[o + 1] = nv.y; nor[o + 2] = nv.z; cols[o] = col.r * sh + tc.r * k + up * 1.2; cols[o + 1] = col.g * sh + tc.g * k + up * .5; cols[o + 2] = col.b * sh + tc.b * k + up * 1.5; o += 3; } }
  const geo = new T.BufferGeometry(); geo.setAttribute('position', new T.BufferAttribute(pos, 3)); geo.setAttribute('color', new T.BufferAttribute(cols, 3)); geo.setAttribute('normal', new T.BufferAttribute(nor, 3)); geo.computeBoundingSphere(); DET.tris += n / 3; const m = new T.Mesh(geo, K.mat); m.userData.det = 1; return m;
}
function detBuilding(g, w, h, d, zf, side, n, tall, glowMat, tint) {
  if (!DET.on) return; const rd = rng(9100 + n * 13), top = h - .5, F = pr => side * (zf - pr), Zr = t => side * (zf + t), A = [], GL = [], CON = 0x2a3042, MET = 0x3a4458, LITE = 0x6a7890, DRK = 0x10131c, RUST = 0x4a3428;
  const B = (x, y, z, sx, sy, sz, c, rx) => A.push(['box', x, y, z, sx, sy, sz, c == null ? CON : c, rx || 0, 0]), C = (x, y, z, dia, hh, c, rx, t) => A.push([t || 'cyl', x, y, z, dia, hh, dia, c == null ? MET : c, rx || 0, 0]);
  /* what is already hung on the front: nothing deep goes in front of a sign */
  const rects = []; for (const c of g.children) { const q = c.geometry && c.geometry.parameters; if (!q || c.geometry.type !== 'PlaneGeometry') continue; const vert = Math.abs(Math.abs(c.rotation.y) - Math.PI / 2) < .1; rects.push(vert ? [c.position.x - .5, c.position.x + .5, c.position.y - q.height / 2 - .3, c.position.y + q.height / 2 + .3] : [c.position.x - q.width / 2 - .3, c.position.x + q.width / 2 + .3, c.position.y - q.height / 2 - .3, c.position.y + q.height / 2 + .3]); }
  const free = (x0, x1, y0, y1) => !rects.some(r => x0 < r[1] && x1 > r[0] && y0 < r[3] && y1 > r[2]), take = (x0, x1, y0, y1) => rects.push([x0, x1, y0, y1]);
  const nb = Math.max(2, Math.round(w / 3.1)), bw = w / nb, nf = Math.max(1, Math.floor((top - 5.2) / 3.2)), fy = k => 4.7 + k * 3.2, style = rd() < .42 ? 'balc' : rd() < .55 ? 'fins' : 'plant';
  /* roof edge */
  B(0, top + .3, Zr(.11), w, .6, .22); B(0, top + .3, Zr(d - .11), w, .6, .22); for (const sx of [-1, 1]) B(sx * (w / 2 - .11), top + .3, Zr(d / 2), .22, .6, d - .44); B(0, top + .635, Zr(.08), w + .12, .07, .36, MET);
  /* cornice, floor lines, corner piers, window heads */
  if (free(-w / 2, w / 2, top - 1.3, top - .8)) { B(0, top - 1.02, F(.13), w + .16, .3, .26); B(0, top - 1.26, F(.08), w + .06, .1, .16, MET); if (n % 2 === 0) GL.push([0, top - 1.38, F(.15), w * .94, .05, .05]); }
  for (let k = 0; k <= nf; k++) B(0, fy(k) - .1, F(.05), w, .11, .1);
  for (const sx of [-1, 1]) B(sx * (w / 2 - .17), (top + 3.5) / 2, F(.075), .34, top - 3.5, .15);
  for (let b = 1; b < nb; b++) B(-w / 2 + b * bw, (top + 3.9) / 2, F(.05), style === 'fins' ? .16 : .1, top - 4.6, style === 'fins' ? .16 : .1, style === 'fins' ? MET : CON);
  for (let k = 0; k < nf; k++) for (let b = 0; b < nb; b++) { const cx = -w / 2 + (b + .5) * bw; B(cx, fy(k) + 2.5, F(.06), bw * .66, .08, .12, MET); B(cx, fy(k) + .78, F(.07), bw * .7, .06, .14, LITE); }
  /* balconies: slab, rail, balusters */
  if (style === 'balc') for (let b = (n % 2); b < nb; b += 2) for (let k = 0; k < nf; k++) { const cx = -w / 2 + (b + .5) * bw, y = fy(k), bx = bw * .8; if (!free(cx - bx / 2, cx + bx / 2, y - .2, y + 1.2)) continue; take(cx - bx / 2, cx + bx / 2, y - .2, y + 1.2);
    B(cx, y, F(.46), bx, .1, .92); B(cx, y + .95, F(.9), bx, .05, .05, LITE); B(cx, y + .5, F(.9), bx, .03, .03, MET); for (const sx of [-1, 1]) { B(cx + sx * (bx / 2 - .025), y + .95, F(.46), .05, .05, .9, LITE); B(cx + sx * (bx / 2 - .025), y + .5, F(.46), .03, .03, .9, MET); }
    const np = Math.max(3, Math.round(bx / .34)); for (let i = 0; i <= np; i++) B(cx - bx / 2 + .03 + i * (bx - .06) / np, y + .5, F(.9), .028, .92, .028, MET); if (rd() < .5) { B(cx + bx * .22, y + .36, F(.35), .7, .52, .4, LITE); C(cx + bx * .22, y + .36, F(.56), .4, .03, DRK, Math.PI / 2); } if (rd() < .25) GL.push([cx, y - .08, F(.5), bx * .8, .03, .03]); }
  /* wall units, brackets, conduit */
  { const want = Math.round(nf * nb * (style === 'plant' ? .55 : style === 'fins' ? .22 : .12)); for (let i = 0, tries = 0; i < want && tries < want * 5; tries++) { const b = rd() * nb | 0, k = rd() * nf | 0, cx = -w / 2 + (b + .28 + rd() * .44) * bw, y = fy(k) + .42; if (!free(cx - .55, cx + .55, y - .5, y + .45)) continue; take(cx - .55, cx + .55, y - .5, y + .45); i++;
      B(cx, y, F(.25), .82, .56, .44, LITE); C(cx - .1, y, F(.48), .42, .03, DRK, Math.PI / 2); B(cx, y - .32, F(.26), .9, .05, .52, MET); B(cx + .3, y - .78, F(.06), .04, .9, .04, DRK); } }
  for (let i = 0, np = 1 + (rd() * 3 | 0); i < np; i++) { const px = (rd() - .5) * (w - 1.2), deep = free(px - .12, px + .12, 3.6, top); B(px, (top + 3.6) / 2, F(deep ? .13 : .06), .11, top - 3.6, .11, i ? MET : RUST); if (deep) for (let y = 5; y < top - 1; y += 3.2) B(px, y, F(.1), .2, .07, .2, DRK); }
  /* shop awning */
  if (n % 3 !== 1) { const col = new T.Color(tint).multiplyScalar(.2).add(new T.Color(0x1a1e2a)).getHex(); A.push(['box', 0, 3.86, F(.56), w * .92, .06, 1.2, col, side * .3, 0]); B(0, 3.56, F(1.12), w * .92, .26, .04, col); for (let b = 0; b <= nb; b++) B(-w / 2 * .92 + b * w * .92 / nb, 3.82, F(.56), .04, .04, 1.16, MET, side * .3); if (n % 4 === 0) GL.push([0, 3.42, F(1.12), w * .9, .04, .04]); }
  /* roof: stair head, tank, plant, ducts, masts */
  { const slots = Math.max(2, Math.floor((w - 1) / 2.9)), sw = (w - 1) / slots, order = [...Array(slots).keys()].sort(() => rd() - .5), sx2 = i => -w / 2 + .5 + (order[i] + .5) * sw; let si = 0; const zc = () => Zr(1.6 + rd() * Math.max(.2, d - 3.6));
    if (si < slots) { const x = sx2(si++), z = zc(); B(x, top + 1.15, z, 2.3, 2.3, 2.5); B(x, top + 2.34, z, 2.5, .09, 2.7, MET); B(x - .4, top + .95, z - side * 1.26, .8, 1.8, .05, DRK); }
    if (si < slots && rd() < .7) { const x = sx2(si++), z = zc(), r2 = .8 + rd() * .35; for (const [a, b] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) B(x + a * r2 * .62, top + .5, z + b * r2 * .62, .09, 1, .09, MET); B(x, top + 1.02, z, r2 * 1.5, .06, r2 * 1.5, MET); C(x, top + 1.95, z, r2 * 2, 1.8, RUST); C(x, top + 3.07, z, r2 * 2.08, .45, MET, 0, 'cone'); for (const yy of [1.4, 2.5]) C(x, top + yy, z, r2 * 2.05, .06, DRK); }
    while (si < slots) { const x = sx2(si++), z = zc(), kind = rd(); if (kind < .5) { const nx = 1 + (rd() * 2 | 0); for (let i = 0; i < nx; i++) { const xx = x + (i - (nx - 1) / 2) * 1.5; B(xx, top + .55, z, 1.3, .9, 1.05, LITE); C(xx, top + 1.02, z, .8, .05, DRK); B(xx, top + .08, z, 1.4, .08, 1.15, MET); } } else if (kind < .78) { B(x, top + .32, z, sw * .9, .3, .36, MET); B(x + sw * .4, top + .62, z, .36, .9, .36, MET); C(x + sw * .4, top + 1.12, z, .5, .1, DRK); } else { const H = tall ? 9 + rd() * 6 : 3 + rd() * 4; B(x, top + H / 2, z, .07, H, .07, MET); for (let i = 0; i < 3; i++) B(x, top + H * (.55 + i * .15), z, 1.1 - i * .25, .04, .04, MET); if (tall || rd() < .4) A.push(['dish', x + .3, top + H * .4, z, 1.1, 1.1, 1.1, LITE, side * 1.2, .3]); } }
    if (tall) { const z = Zr(d / 2), H = 13; for (const [a, b] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) B(a * .5, top + H / 2, z + b * .5, .08, H, .08, MET); for (let y = 1.5; y < H; y += 1.9) { B(0, top + y, z - .5, 1.08, .05, .05, MET); B(0, top + y, z + .5, 1.08, .05, .05, MET); B(-.5, top + y, z, .05, .05, 1.08, MET); B(.5, top + y, z, .05, .05, 1.08, MET); } GL.push([w / 2 - .06, h * .6, F(.16), .07, h * .5, .07]); } }
  /* side walls: downpipes and vents in the gaps between buildings */
  for (const sx of [-1, 1]) { B(sx * (w / 2 + .06), (top + 1) / 2, Zr(d * (.25 + rd() * .5)), .1, top - 1, .1, MET); for (let i = 0, nv = 1 + (rd() * 3 | 0); i < nv; i++) B(sx * (w / 2 + .12), 5 + rd() * Math.max(1, top - 8), Zr(1 + rd() * (d - 2)), .22, .5, .7, LITE); }
  g.add(detMesh(A, side, tint));
  if (GL.length) { const m = detMesh(GL.map(q => ['box', q[0], q[1], q[2], q[3], q[4], q[5], 0xffffff, 0, 0]), side, 0); m.material = glowMat; m.geometry.deleteAttribute('color'); g.add(m); }
}

/* the towers behind the street were plain boxes: each gets ribs on every face, floor bands, corner piers, set-back tiers, a crown and roof plant. Parts are in the box's own frame, origin at its centre */
function detTower(mesh, n) {
  if (!DET.on) return; const q = mesh.geometry.parameters, w = q.width, h = q.height, d = q.depth, rd = rng(4400 + n * 7), A = [], side = Math.sign(mesh.position.z) || 1, c1 = 0x1b2030, c2 = 0x2a3246, c3 = 0x3a4660, B = (x, y, z, sx, sy, sz, c) => A.push(['box', x, y, z, sx, sy, sz, c == null ? c1 : c, 0, 0]), top = h / 2, kind = rd();
  const pitch = 2.2 + rd() * 1.4, nx = Math.max(2, Math.round(w / pitch)), nz = Math.max(2, Math.round(d / pitch)), rib = .22 + rd() * .16, dep = .22 + rd() * .2;
  for (let i = 0; i <= nx; i++) for (const s of [-1, 1]) B(-w / 2 + i * w / nx, 0, s * (d / 2 + dep / 2), rib, h, dep);
  for (let i = 0; i <= nz; i++) for (const s of [-1, 1]) B(s * (w / 2 + dep / 2), 0, -d / 2 + i * d / nz, dep, h, rib);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) B(sx * w / 2, 0, sz * d / 2, .7, h + .4, .7, c2);
  const band = 7 + rd() * 6; for (let y = -top + band; y < top - 3; y += band) B(0, y, 0, w + dep * 2 + .3, .55, d + dep * 2 + .3, c2);
  B(0, top + .5, 0, w + .9, 1, d + .9, c2);
  if (kind < .55 && h > 30) { const t1 = h * (.1 + rd() * .1), w1 = w * .72, d1 = d * .72; B(0, top + 1 + t1 / 2, 0, w1, t1, d1, c1); const n1 = Math.max(2, Math.round(w1 / pitch)); for (let i = 0; i <= n1; i++) for (const s of [-1, 1]) B(-w1 / 2 + i * w1 / n1, top + 1 + t1 / 2, s * (d1 / 2 + .12), .2, t1, .24); B(0, top + 1 + t1 + .3, 0, w1 + .6, .6, d1 + .6, c2);
    if (rd() < .6) { const t2 = t1 * .7, w2 = w1 * .55, d2 = d1 * .55; B(0, top + 1.6 + t1 + t2 / 2, 0, w2, t2, d2, c1); B(0, top + 1.6 + t1 + t2 + .2, 0, w2 + .4, .4, d2 + .4, c2); if (rd() < .7) { const H = 8 + rd() * 14; B(0, top + 1.8 + t1 + t2 + H / 2, 0, .35, H, .35, c3); for (let k = 0; k < 3; k++) B(0, top + 1.8 + t1 + t2 + H * (.3 + k * .2), 0, 2.2 - k * .5, .12, .12, c3); } } }
  else if (kind < .8) { /* crown: a ring of fins round the roof */ const ch = 2.5 + rd() * 3; for (let i = 0; i <= nx; i++) for (const s of [-1, 1]) B(-w / 2 + i * w / nx, top + 1 + ch / 2, s * (d / 2 - .2), .25, ch, .5, c2); for (let i = 0; i <= nz; i++) for (const s of [-1, 1]) B(s * (w / 2 - .2), top + 1 + ch / 2, -d / 2 + i * d / nz, .5, ch, .25, c2); B(0, top + 1 + ch, 0, w + .3, .3, d + .3, c3); }
  for (let i = 0, np = 2 + (rd() * 4 | 0); i < np; i++) { const px = (rd() - .5) * w * .6, pz = (rd() - .5) * d * .6, k = rd(); if (kind < .55 && h > 30) break; if (k < .5) { B(px, top + 1.7, pz, 1.8 + rd() * 2, 1.4, 1.4 + rd() * 1.6, c3); } else if (k < .8) { A.push(['cyl', px, top + 2.2, pz, 2.2, 2.4, 2.2, c2, 0, 0]); A.push(['cone', px, top + 3.7, pz, 2.3, .6, 2.3, c3, 0, 0]); } else { const H = 5 + rd() * 9; B(px, top + 1 + H / 2, pz, .2, H, .2, c3); } }
  mesh.add(detMesh(A, side, 0x7a48ff));
}
/* the megablocks in the haze get floor bands, fins and roof plant */
function detMega(g, w, h, d, z, side, n) {
  if (!DET.on) return; const rd = rng(7700 + n), A = [], c1 = 0x1a1f2e, c2 = 0x262d40, zf = z - side * (d / 2), B = (x, y, zz, sx, sy, sz, c) => A.push(['box', x, y, zz, sx, sy, sz, c == null ? c1 : c, 0, 0]);
  for (let y = 10; y < h - 4; y += 12 + rd() * 6) B(0, y, z, w + .9, .9, d + .9, c2);
  const nfin = Math.round(w / 3.6); for (let i = 0; i <= nfin; i++) B(-w / 2 + i * w / nfin, h / 2, zf - side * .35, .5, h, .7);
  const nfz = Math.round(d / 3.6); for (let i = 0; i <= nfz; i++) for (const sx of [-1, 1]) B(sx * (w / 2 + .35), h / 2, z - d / 2 + i * d / nfz, .7, h, .5); for (const sx of [-1, 1]) for (const sz of [-1, 1]) B(sx * w / 2, h / 2, z + sz * d / 2, 1.4, h + 1, 1.4, c2); { const cw = w * .6, cd = d * .6, chh = h * .22, cy = h * 1.11, nc = Math.round(cw / 3.2); for (let i = 0; i <= nc; i++) for (const sz of [-1, 1]) B(-cw / 2 + i * cw / nc, cy, z + sz * (cd / 2 + .25), .45, chh, .5); B(0, cy + chh / 2 + .4, z, cw + .8, .8, cd + .8, c2); }
  B(0, h + .6, z, w + .5, 1.2, d + .5, c2); for (let i = 0, nx = 3 + (rd() * 4 | 0); i < nx; i++) B((rd() - .5) * w * .5, h * 1.22 + 1.5 + rd() * 2, z + (rd() - .5) * d * .4, 2 + rd() * 5, 3 + rd() * 4, 2 + rd() * 4, c2);
  for (const dx of [-1, 1]) { const H = 14 + rd() * 16; B(dx * w * .2, h * 1.22 + H / 2, z, .3, H, .3, c2); for (let k = 0; k < 4; k++) B(dx * w * .2, h * 1.22 + H * (.4 + k * .14), z, 3 - k * .6, .12, .12, c2); }
  g.add(detMesh(A, side, 0x6a3cff));
}
function buildCity() {
  const r = rng(7), jp = cjkOK();
  const vWords = jp ? ['ラーメン', 'カラオケ', 'ホテル', '居酒屋', '薬局', '電気', '喫茶', 'サウナ', '寿司', '映画', '駐車場'] : ['HOTEL', 'SAUNA', 'BAR', 'RAMEN', 'TAXI', 'CINEMA', 'ARCADE', 'SUSHI'];
  const hWords = ['OPEN 24H', 'NOODLES', 'ARCADE', 'PARKING', 'SAUNA', 'CINEMA 3', 'BAR 88', 'CAPSULE HOTEL'].concat(jp ? ['酒場', '営業中', 'ゲームセンター', '深夜食堂'] : []);
  const signMat = (t) => new T.MeshBasicMaterial({ map: t, color: hot(0xffffff, 1.5), side: T.DoubleSide });
  const vSigns = vWords.map((wd, i) => signMat(signTex(wd, NEON[i % NEON.length], true, i % 4 === 3)));
  const hSigns = hWords.map((wd, i) => signMat(signTex(wd, NEON[(i * 3 + 1) % NEON.length], false, i % 3 === 2)));
  const pals = [['#e8c890', '#f0b868', '#f6e6c8'], ['#9cc8e8', '#c8e4f4', '#78a8dc'], ['#e8c890', '#9cc8e8', '#e878a8'], ['#a8e8cc', '#9cc8e8', '#f0dca0']];
  const facades = pals.map((p, i) => new T.MeshBasicMaterial({ map: facadeTex(11 + i * 5, p) })); CITYM.facades = facades;
  const shops = [0, 1, 2].map(i => new T.MeshBasicMaterial({ map: shopTex(31 + i), color: hot(0xffffff, 1.05) }));
  const dark = new T.MeshBasicMaterial({ color: 0x07080d });
  const roofMats = [0xff2d6f, 0x19e3ff, 0xffb060, 0xb98bff].map(c => new T.MeshBasicMaterial({ color: hot(c, 1.25) }));
  const beaconMat = new T.MeshBasicMaterial({ color: hot(0xff2020, 2) });
  const lanternMat = new T.MeshBasicMaterial({ map: ctex(1024, 102, (g, w, h) => { g.strokeStyle = 'rgba(20,20,24,.9)'; g.lineWidth = 3; g.beginPath(); g.moveTo(0, 14); for (let x = 0; x <= w; x += 8) g.lineTo(x, 14 + 5 * Math.sin(x / w * Math.PI * 10) ** 2); g.stroke(); for (let i = 0; i < 10; i++) { const x = 51 + i * 102.4, y = 58; const gl = g.createRadialGradient(x, y, 4, x, y, 50); gl.addColorStop(0, 'rgba(255,90,40,.5)'); gl.addColorStop(1, 'rgba(255,90,40,0)'); g.fillStyle = gl; g.fillRect(x - 50, 8, 100, 94); g.fillStyle = i % 5 === 2 ? '#fff2e0' : '#ff3a22'; g.beginPath(); g.ellipse(x, y, 24, 30, 0, 0, 7); g.fill(); g.fillStyle = 'rgba(255,220,160,.55)'; g.beginPath(); g.ellipse(x, y, 12, 22, 0, 0, 7); g.fill(); g.fillStyle = '#15151a'; g.fillRect(x - 13, y - 34, 26, 7); g.fillRect(x - 13, y + 27, 26, 7); g.fillRect(x - 1.5, 16, 3, 10); g.strokeStyle = 'rgba(0,0,0,.25)'; g.lineWidth = 1.5; for (const k of [-12, 0, 12]) { g.beginPath(); g.moveTo(x - 23, y + k); g.lineTo(x + 23, y + k); g.stroke(); } } }), color: hot(0xffffff, 1.5), transparent: true, depthWrite: false, side: T.DoubleSide });
  let n = 0;
  for (const side of [1, -1]) {
    const zFront = side > 0 ? 22 : 15.5;
    let x = 0;
    while (x < G - 6) {
      const w = 7 + r() * 8, d = 9 + r() * 6, tall = r() < .22, h = tall ? 46 + r() * 34 : 14 + r() * 26, zf = zFront + r() * 3.5;
      const g = new T.Group();
      const geo = new T.BoxGeometry(w, h, d), uv = geo.attributes.uv, ux = Math.max(1, Math.round(w / 8)), uy = Math.max(1, Math.round(h / 16));
      for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * ux, uv.getY(i) * uy);
      const box = new T.Mesh(geo, facades[n % facades.length]); box.position.set(0, h / 2 - .5, side * (zf + d / 2)); g.add(box);
      const shop = new T.Mesh(new T.PlaneGeometry(w * .96, 3.4), shops[n % 3]); shop.position.set(0, 1.5, side * (zf - .06)); if (side > 0) shop.rotation.y = Math.PI; g.add(shop);
      const nb = r() < .75 ? (tall ? 2 : 1) : 0;
      for (let k = 0; k < nb; k++) {
        const bw = Math.min(w * .9, 5 + r() * 4), bh = bw * .34, y = side > 0 && k === 0 ? 14.5 + r() * Math.max(1, h - 20) * .5 : 4.5 + r() * Math.min(h - 8, 14);
        let m = hSigns[(n * 2 + k * 5) % hSigns.length]; if (r() < .18) { m = m.clone(); flick.push({ m, ph: r() * 9, sp: 5 + r() * 14 }); }
        const s = new T.Mesh(new T.PlaneGeometry(bw, bh), m); s.position.set((r() - .5) * (w - bw), Math.min(y, h - 2), side * (zf - .18)); if (side > 0) s.rotation.y = Math.PI; g.add(s);
      }
      if (n % 3 === 1) { const ln = new T.Mesh(new T.PlaneGeometry(w * .94, w * .94 / 10), lanternMat); ln.position.set(0, 3.62, side * (zf - .34)); if (side > 0) ln.rotation.y = Math.PI; g.add(ln); }
      if (!tall && n % 4 === 2) { const bw = Math.min(w * .92, 7.5), bh = bw * .34, sg = new T.Mesh(new T.PlaneGeometry(bw, bh), hSigns[(n * 5 + 3) % hSigns.length]), fr = new T.Mesh(new T.BoxGeometry(bw * .86, 1.3, .12), dark); sg.position.set(0, h + .7 + bh / 2, side * (zf + .5)); fr.position.set(0, h + .1, side * (zf + .62)); if (side > 0) sg.rotation.y = Math.PI; g.add(sg, fr); }
      const roof = new T.Mesh(new T.BoxGeometry(w, .12, .12), roofMats[n % roofMats.length]); roof.position.set(0, h - .5, side * (zf - .02)); g.add(roof);
      for (let k = 0, nv = 1 + (r() * 2.4 | 0); k < nv; k++) {
        const bh = 5 + r() * 9, y = Math.min(h - bh / 2 - 1, 4.5 + bh / 2 + r() * (side > 0 ? 3 : 10) + (side > 0 && k ? 11 : 0));
        let m = vSigns[(n * 3 + k * 4) % vSigns.length]; if (r() < .15) { m = m.clone(); flick.push({ m, ph: r() * 9, sp: 4 + r() * 10 }); }
        const s = new T.Mesh(new T.PlaneGeometry(bh * .25, bh), m); s.rotation.y = Math.PI / 2; s.position.set((k % 2 ? -1 : 1) * w * (.2 + r() * .26), y, side * (zf - bh * .14)); g.add(s);
      }
      if (tall) { const b = new T.Mesh(new T.SphereGeometry(.35, 8, 6), beaconMat); b.position.set(0, h - .2, side * (zf + d / 2)); g.add(b); beacons.push({ o: b, ph: r() * 3 }); }
      detBuilding(g, w, h, d, zf, side, n, tall, roofMats[n % roofMats.length], [0xff2d6f, 0x19e3ff, 0xffb060, 0xb98bff][n % 4]);
      city.add(g); scroll.push({ o: g, x: x + w / 2 }); x += w + .6 + r() * 3.2; n++;
    }
  }
  /* megablocks in the haze, some carrying giant screens */
  const megaMat = new T.MeshBasicMaterial({ map: facadeTex(77, ['#e8c890', '#f0b868', '#9cc8e8', '#e85a6a'], true), color: hot(0xffffff, .62) }); CITYM.mega = megaMat;
  const scr = c => { const tx = ctex(256, 512, (g, w, h) => { g.scale(2, 2); w /= 2; h /= 2; const r2 = rng(c); g.fillStyle = '#060810'; g.fillRect(0, 0, w, h); for (let y = 0; y < h; y += 8) { g.fillStyle = [NEON[c % 6], NEON[(c + 2) % 6], '#ffffff', '#101422'][(r2() * 4) | 0]; g.globalAlpha = .25 + r2() * .75; g.fillRect(0, y, w * (.3 + r2() * .7), 5); } g.globalAlpha = 1; g.strokeStyle = NEON[(c + 3) % 6]; g.lineWidth = 6; g.beginPath(); g.arc(w / 2, h * .3, 34, 0, 7); g.stroke(); }, true); screens.push(tx); return new T.MeshBasicMaterial({ map: tx, color: hot(0xffffff, 1.5) }); };
  for (const side of [1, -1]) for (let i = 0; i < 5; i++) {
    const g = new T.Group(), w = 26 + r() * 22, h = 90 + r() * 90, d = 30, z = side * (64 + r() * 30), geo = new T.BoxGeometry(w, h, d), uv = geo.attributes.uv; for (let k = 0; k < uv.count; k++) uv.setXY(k, uv.getX(k) * Math.round(w / 8), uv.getY(k) * Math.round(h / 16));
    const box = new T.Mesh(geo, megaMat); box.position.set(0, h / 2, z); const cap = new T.Mesh(new T.BoxGeometry(w * .6, h * .22, d * .6), megaMat); cap.position.set(0, h * 1.11, z); g.add(box, cap);
    for (const dx of [-1, 1]) { const b = new T.Mesh(new T.SphereGeometry(1.1, 8, 6), beaconMat); b.position.set(dx * w * .28, h * 1.22 + 1, z); g.add(b); beacons.push({ o: b, ph: r() * 3 }); }
    if (i % 2 === 0) { const s = new T.Mesh(new T.PlaneGeometry(w * .62, w * .9), scr(i + (side > 0 ? 0 : 3))); s.position.set(0, h * .5, z - side * (d / 2 + .3)); if (side > 0) s.rotation.y = Math.PI; g.add(s); }
    detMega(g, w, h, d, z, side, i + (side > 0 ? 0 : 5));
    city.add(g); scroll.push({ o: g, x: i * 48 + (side > 0 ? 8 : 30) });
  }
  /* light streams on the expressway */
  for (const [c, y, sp, on] of [['#fff2d8', 9.72, .5, .12], ['#ff2a18', 9.95, -.38, .1]]) { const tx = ctex(256, 4, (g) => { const r2 = rng(y * 10 | 0); g.fillStyle = '#000'; g.fillRect(0, 0, 256, 4); g.fillStyle = c; for (let x = 0; x < 256; x += 16 + r2() * 40) g.fillRect(x, 0, 256 * on * .12, 4); }, true); tx.repeat.set(4, 1); const m = new T.Mesh(new T.PlaneGeometry(320, .13), new T.MeshBasicMaterial({ map: tx, color: hot(0xffffff, 1.9), side: T.DoubleSide, transparent: true, blending: T.AdditiveBlending, depthWrite: false })); m.position.set(0, y, 13.72); city.add(m); streams.push({ t: tx, sp }); }
  /* steam rising from the kerbs */
  const steamMat = () => new T.SpriteMaterial({ map: glowTex, color: 0x9aa0b8, transparent: true, opacity: .1, depthWrite: false });
  for (let i = 0; i < 6; i++) { const g = new T.Group(); g.position.z = (i % 2 ? 1 : -1) * 7.3; for (let k = 0; k < 4; k++) { const s = new T.Sprite(steamMat()); g.add(s); steam.push({ s, ph: k / 4 + r() }); } city.add(g); scroll.push({ o: g, x: i * 40 + 14 }); }
  /* elevated expressway on the far side */
  const deck = new T.Mesh(new T.BoxGeometry(320, 1.3, 6.4), dark); deck.position.set(0, 8.7, 17); city.add(deck);
  for (const dz of [-3.25, 3.25]) { const lip = new T.Mesh(new T.BoxGeometry(320, .1, .1), new T.MeshBasicMaterial({ color: hot(0xffb060, 1.5) })); lip.position.set(0, 9.5, 17 + dz); city.add(lip); }
  const lampMat = new T.MeshBasicMaterial({ color: hot(0x9fe8ff, 1.8) });
  for (let i = 0; i < 8; i++) {
    const g = new T.Group(), p = new T.Mesh(new T.BoxGeometry(1.5, 8.2, 1.5), dark); p.position.set(0, 4, 17);
    const l = new T.Mesh(new T.BoxGeometry(2.2, .08, .5), lampMat); l.position.set(0, 7.95, 14.6); g.add(p, l); city.add(g); scroll.push({ o: g, x: i * 30 + 6 });
  }
  /* crossings overhead */
  const road = ctex(1024, 256, (g, w, h) => { g.scale(2, 2); w /= 2; h /= 2; g.fillStyle = '#0b5a3a'; g.fillRect(0, 0, w, h); g.strokeStyle = '#eafff2'; g.lineWidth = 5; g.strokeRect(8, 8, w - 16, h - 16); g.fillStyle = '#eafff2'; g.font = '700 54px "Barlow Condensed",sans-serif'; g.textBaseline = 'middle'; if (jp) { g.font = '700 50px "Hiragino Sans","Yu Gothic","Noto Sans CJK JP","Noto Sans JP",sans-serif'; g.fillText('↑ 都心環状線', 26, 42); g.font = '700 30px "Hiragino Sans","Yu Gothic","Noto Sans CJK JP","Noto Sans JP",sans-serif'; g.fillText('湾岸線 ・ 出口 14', 30, 92); g.font = '500 20px "IBM Plex Mono",monospace'; g.fillText('2km', 300, 94); g.fillText('Central Loop', 350, 30); g.fillText('Bayshore', 392, 94); } else { g.fillText('↑  CENTRAL LOOP', 30, 44); g.font = '500 30px "IBM Plex Mono",monospace'; g.fillText('HARBOR  /  EXIT 14  2 KM', 30, 96); } });
  [[52, 7.4, 1.2], [171, 6.6, .5]].forEach(([x, y, th], i) => {
    const g = new T.Group(), slab = new T.Mesh(new T.BoxGeometry(i ? 2.6 : 6, th, 70), dark); slab.position.y = y;
    g.add(slab);
    for (const dx of i ? [0] : [-1.6, 1.6]) { const l = new T.Mesh(new T.BoxGeometry(.22, .06, 15), new T.MeshBasicMaterial({ color: hot(i ? 0xff5fa0 : 0x9fe8ff, 1.8) })); l.position.set(dx, y - th / 2 - .04, 0); g.add(l); }
    for (const z of [-8.6, 8.6]) { const p = new T.Mesh(new T.BoxGeometry(1.1, y, 1.1), dark); p.position.set(0, y / 2, z); g.add(p); }
    if (!i) { const s = new T.Mesh(new T.PlaneGeometry(8, 2), new T.MeshBasicMaterial({ map: road, color: hot(0xffffff, 1.5) })); s.rotation.y = -Math.PI / 2; s.position.set(-3.06, y + 1.5, 0); g.add(s); }
    g.userData.sfx = 'over'; (window.__overs = window.__overs || []).push(g); city.add(g); scroll.push({ o: g, x });
  });
  /* guard rails with running light */
  const dash = c => { const t = ctex(64, 4, (g) => { g.fillStyle = '#000'; g.fillRect(0, 0, 64, 4); g.fillStyle = c; g.fillRect(0, 0, 46, 4); }, true); t.repeat.set(100, 1); return t; };
  for (const [z, c] of [[7.7, '#ff2d6f'], [-7.7, '#19e3ff']]) {
    const m = new T.MeshBasicMaterial({ map: dash(c), color: hot(0xffffff, 1.6), side: T.DoubleSide }); rails.push(m.map);
    if (z < 0) { const wall = new T.Mesh(new T.BoxGeometry(320, .8, .3), dark); wall.position.set(0, .4, z); city.add(wall); const st = new T.Mesh(new T.PlaneGeometry(300, .06), m); st.position.set(0, .86, z - Math.sign(z) * .17); city.add(st); continue; }
    /* the right-hand wall comes in 30 m pieces so one of them can be an exit onto the side road */
    const wGeo = new T.BoxGeometry(30, .8, .3, 8, 1, 1), sGeo = new T.PlaneGeometry(30, .06, 8, 1); { const uv = sGeo.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setX(i, uv.getX(i) * .1); }
    for (let i = 0; i < 8; i++) { const g = new T.Group(); if (i !== 3) { const wall = new T.Mesh(wGeo, dark); wall.position.set(0, .4, z); const st = new T.Mesh(sGeo, m); st.position.set(0, .86, z - .17); g.add(wall, st); }
      else { const slip = new T.Mesh(new T.PlaneGeometry(30, 2.4, 8, 1), new T.MeshStandardMaterial({ color: 0x15171b, roughness: .5, metalness: .1, transparent: true, opacity: .8, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })); slip.rotation.x = -Math.PI / 2; slip.position.set(0, .008, z + .1); slip.renderOrder = 1;
        const ptx = ctex(1024, 96, (q, w, h) => { q.strokeStyle = '#e8e8e2'; q.lineWidth = 5; q.setLineDash([34, 22]); q.beginPath(); q.moveTo(0, h - 8); q.lineTo(w * .8, 8); q.stroke(); q.setLineDash([]); q.beginPath(); q.moveTo(w * .1, h - 4); q.lineTo(w, h - 4); q.lineTo(w, h * .3); q.closePath(); q.lineWidth = 4; q.stroke(); q.save(); q.clip(); q.lineWidth = 7; for (let x = w * .2; x < w * 1.2; x += 34) { q.beginPath(); q.moveTo(x, h); q.lineTo(x - 50, 0); q.stroke(); } q.restore(); });
        const pt = new T.Mesh(new T.PlaneGeometry(30, 2.4, 8, 1), new T.MeshBasicMaterial({ map: ptx, transparent: true, opacity: .7, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 })); pt.rotation.x = -Math.PI / 2; pt.position.set(0, .016, z + .1); pt.renderOrder = 2;
        const cush = new T.Mesh(new T.BoxGeometry(1.6, 1.0, .9), new T.MeshBasicMaterial({ map: ctex(128, 64, (q) => { q.fillStyle = '#f2c21a'; q.fillRect(0, 0, 128, 64); q.fillStyle = '#15151a'; for (let x = -64; x < 160; x += 32) { q.beginPath(); q.moveTo(x, 64); q.lineTo(x + 16, 64); q.lineTo(x + 48, 0); q.lineTo(x + 32, 0); q.closePath(); q.fill(); } }) })); cush.position.set(15.6, .5, z);
        const post = new T.Mesh(new T.BoxGeometry(.16, 5.2, .16), dark); post.position.set(14.6, 2.6, z + .3);
        const etx = ctex(512, 256, (q, w, h) => { q.fillStyle = '#0b5a3a'; q.fillRect(0, 0, w, h); q.strokeStyle = '#eafff2'; q.lineWidth = 8; q.strokeRect(10, 10, w - 20, h - 20); q.fillStyle = '#eafff2'; q.textAlign = 'center'; q.textBaseline = 'middle'; q.font = '700 110px "Barlow Condensed","Arial Narrow",sans-serif'; if (jp) { q.font = '700 104px "Hiragino Sans","Yu Gothic","Noto Sans CJK JP","Noto Sans JP",sans-serif'; q.fillText('出口 14 ↗', w / 2, 92); q.font = '700 46px "Hiragino Sans","Yu Gothic","Noto Sans CJK JP","Noto Sans JP",sans-serif'; q.fillText('港 ・ 埠頭', w / 2 - 80, 190); q.font = '500 30px "IBM Plex Mono",monospace'; q.fillText('Harbor', w / 2 + 130, 194); } else { q.fillText('EXIT 14 ↗', w / 2, 92); q.font = '500 44px "IBM Plex Mono",monospace'; q.fillText('HARBOR / DOCKS', w / 2, 192); } });
        const sign = new T.Mesh(new T.PlaneGeometry(3.4, 1.7), new T.MeshBasicMaterial({ map: etx, color: hot(0xffffff, 1.4) })); sign.rotation.y = -Math.PI / 2; sign.position.set(14.5, 4.6, z + .3); g.add(slip, pt, cush, post, sign);
        for (const dz of [-.3, .3]) { const b = new T.Mesh(new T.SphereGeometry(.1, 8, 6), new T.MeshBasicMaterial({ color: hot(0xffa018, 2.2) })); b.position.set(14.8, 1.12, z + dz); g.add(b); beacons.push({ o: b, ph: dz * 2 }); } }
      city.add(g); scroll.push({ o: g, x: i * 30 + 15 }); }
  }
  /* colour wash from the signs */
  [[0xff2d6f, 20, 8], [0x19e3ff, 100, -8], [0xffa040, 180, 8]].forEach(([c, x, z]) => { const l = new T.PointLight(c, 62, 19, 2); l.position.set(0, 4.5, z); const g = new T.Group(); g.add(l); city.add(g); scroll.push({ o: g, x }); });
  /* street furniture: utility poles with sagging lines, sodium lamps, vending machines, lantern strings, rooftop boards, cranes, signals, road paint */
  { const poleMat = new T.MeshBasicMaterial({ color: 0x1b1d24 }), wireMat = new T.LineBasicMaterial({ color: 0x0d0e14 }), sodium = new T.MeshBasicMaterial({ color: hot(0xffc078, 2) }), canMat = new T.MeshBasicMaterial({ color: 0x2a2d36 });
    const wg = new T.BufferGeometry(), wp = []; for (const [y0, z0, sag] of [[9.1, -.7, .5], [9.1, 0, .55], [9.1, .7, .5], [7.9, -.35, .7], [7.9, .35, .7], [6.6, 0, .9]]) for (let k = 0; k < 14; k++) for (const u of [k / 14, (k + 1) / 14]) wp.push(u * 40, y0 - sag * 4 * u * (1 - u), z0);
    for (const [zz, len] of [[-.7, 6.6], [.35, 6.6]]) for (let k = 0; k < 6; k++) for (const u of [k / 6, (k + 1) / 6]) wp.push(.2, 8.6 - 2.2 * u - .8 * 4 * u * (1 - u), zz - len * u); wg.setAttribute('position', new T.Float32BufferAttribute(wp, 3));
    const coneGeo = new T.ConeGeometry(3.1, 6.6, 24, 1, true), coneMat = new T.MeshBasicMaterial({ color: 0xffc078, transparent: true, opacity: .022, blending: T.AdditiveBlending, depthWrite: false, side: T.DoubleSide }), poolGeo = new T.PlaneGeometry(8.5, 8.5), poolMat = new T.MeshBasicMaterial({ map: glowTex, color: 0xffb060, transparent: true, opacity: .34, blending: T.AdditiveBlending, depthWrite: false }), flareMat = new T.SpriteMaterial({ map: glowTex, color: hot(0xffd9a8, 1.6), transparent: true, opacity: .8, blending: T.AdditiveBlending, depthWrite: false });
    /* signs on the poles: the 60 limit and a blue ahead-only arrow, as posted in Japan */
    const psGeo = new T.PlaneGeometry(.78, .78), psMatA = new T.MeshBasicMaterial({ transparent: true, color: hot(0xffffff, 1.1), map: ctex(256, 256, (q) => { q.fillStyle = '#f4f4f0'; q.beginPath(); q.arc(128, 128, 124, 0, 7); q.fill(); q.strokeStyle = '#d0202a'; q.lineWidth = 30; q.beginPath(); q.arc(128, 128, 106, 0, 7); q.stroke(); q.fillStyle = '#1a3a9a'; q.textAlign = 'center'; q.textBaseline = 'middle'; q.font = '700 128px "Barlow Condensed","Arial Narrow",sans-serif'; q.fillText('60', 128, 136); }) }), psMatB = new T.MeshBasicMaterial({ transparent: true, color: hot(0xffffff, 1.1), map: ctex(256, 256, (q) => { q.fillStyle = '#1a4ab0'; q.beginPath(); q.arc(128, 128, 124, 0, 7); q.fill(); q.strokeStyle = '#f4f4f0'; q.lineWidth = 8; q.beginPath(); q.arc(128, 128, 114, 0, 7); q.stroke(); q.fillStyle = '#f4f4f0'; q.beginPath(); q.moveTo(128, 36); q.lineTo(190, 118); q.lineTo(150, 118); q.lineTo(150, 216); q.lineTo(106, 216); q.lineTo(106, 118); q.lineTo(66, 118); q.closePath(); q.fill(); }) });
    const psMk = draw => new T.MeshBasicMaterial({ transparent: true, alphaTest: .4, color: hot(0xffffff, 1.1), map: ctex(256, 256, draw) }), JF = '"Hiragino Sans","Yu Gothic","Noto Sans CJK JP","Noto Sans JP","Barlow Condensed",sans-serif';
    const psMats = [psMatA, psMatB,
      psMk(q => { /* stop: red inverted triangle */ q.fillStyle = '#f4f4f0'; q.beginPath(); q.moveTo(8, 22); q.lineTo(248, 22); q.lineTo(128, 240); q.closePath(); q.fill(); q.fillStyle = '#d0202a'; q.beginPath(); q.moveTo(24, 32); q.lineTo(232, 32); q.lineTo(128, 220); q.closePath(); q.fill(); q.fillStyle = '#f4f4f0'; q.textAlign = 'center'; q.textBaseline = 'middle'; q.font = `900 ${jp ? 50 : 44}px ${JF}`; q.fillText(jp ? '止まれ' : 'STOP', 128, 86); }),
      psMk(q => { /* warning: yellow diamond */ q.translate(128, 128); q.rotate(Math.PI / 4); q.fillStyle = '#15151a'; q.beginPath(); q.roundRect(-88, -88, 176, 176, 14); q.fill(); q.fillStyle = '#f6c81e'; q.beginPath(); q.roundRect(-80, -80, 160, 160, 10); q.fill(); q.rotate(-Math.PI / 4); q.strokeStyle = '#15151a'; q.lineWidth = 16; q.lineCap = 'round'; q.lineJoin = 'round'; q.beginPath(); q.moveTo(-10, 56); q.lineTo(-10, 10); q.quadraticCurveTo(-10, -24, 30, -34); q.stroke(); q.fillStyle = '#15151a'; q.beginPath(); q.moveTo(22, -62); q.lineTo(60, -40); q.lineTo(26, -8); q.closePath(); q.fill(); }),
      psMk(q => { /* no parking: blue disc, red ring and slash */ q.fillStyle = '#f4f4f0'; q.beginPath(); q.arc(128, 128, 124, 0, 7); q.fill(); q.fillStyle = '#1a4ab0'; q.beginPath(); q.arc(128, 128, 96, 0, 7); q.fill(); q.strokeStyle = '#d0202a'; q.lineWidth = 26; q.beginPath(); q.arc(128, 128, 104, 0, 7); q.stroke(); q.beginPath(); q.moveTo(58, 58); q.lineTo(198, 198); q.stroke(); }),
      psMk(q => { /* district plate */ q.fillStyle = '#1a4ab0'; q.beginPath(); q.roundRect(14, 60, 228, 136, 12); q.fill(); q.strokeStyle = '#f4f4f0'; q.lineWidth = 6; q.beginPath(); q.roundRect(22, 68, 212, 120, 8); q.stroke(); q.fillStyle = '#f4f4f0'; q.textAlign = 'center'; q.textBaseline = 'middle'; q.font = `800 ${jp ? 54 : 44}px ${JF}`; q.fillText(jp ? '新宿 3' : 'WARD 3', 128, 112); q.font = '500 24px "IBM Plex Mono",monospace'; q.fillText(jp ? 'Shinjuku' : 'Central', 128, 160); })];
    const poleGeo = new T.CylinderGeometry(.13, .17, 9.6, 8), armGeo = new T.BoxGeometry(.1, .1, 1.9), canGeo = new T.CylinderGeometry(.26, .26, .8, 10), lampGeo = new T.BoxGeometry(.5, .08, .22);
    for (let i = 0; i < 6; i++) { const g = new T.Group(); g.position.z = -8.75; const pole = new T.Mesh(poleGeo, poleMat); pole.position.y = 4.8; const a1 = new T.Mesh(armGeo, poleMat); a1.position.y = 9.1; const a2 = new T.Mesh(armGeo, poleMat); a2.position.y = 7.9; a2.scale.z = .6; const can = new T.Mesh(canGeo, canMat); can.position.set(.05, 7.1, -.36); const arm = new T.Mesh(armGeo, poleMat); arm.position.set(0, 6.7, 1.0); arm.scale.set(.7, .7, 1.05); const lamp = new T.Mesh(lampGeo, sodium); lamp.position.set(0, 6.62, 1.9); const wires = new T.LineSegments(wg, wireMat); g.add(pole, a1, a2, can, arm, lamp, wires);
      { const cone = new T.Mesh(coneGeo, coneMat); cone.position.set(0, 3.3, 1.9); const pool = new T.Mesh(poolGeo, poolMat); pool.rotation.x = -Math.PI / 2; pool.position.set(0, .03, 1.9); pool.renderOrder = 3; const fl = new T.Sprite(flareMat); fl.scale.set(5.2, .2, 1); fl.position.set(0, 6.6, 1.9); const fl2 = new T.Sprite(flareMat); fl2.scale.set(.9, .9, 1); fl2.position.copy(fl.position); g.add(cone, pool, fl, fl2);
        const sg = new T.Mesh(psGeo, psMats[i % psMats.length]); sg.rotation.y = -Math.PI / 2; sg.position.set(-.16, 3.3, .45); g.add(sg); } city.add(g); scroll.push({ o: g, x: i * 40 + 20 }); }
    /* tall overhead masts at uneven spacing: a hard white lamp out over the lanes, each with a real light on the road */
    { const mastMat = new T.MeshBasicMaterial({ color: 0x23262e }), headMat = new T.MeshBasicMaterial({ color: hot(0xf2f6ff, 2.6) }), mPool = new T.MeshBasicMaterial({ map: glowTex, color: 0xdfe8ff, transparent: true, opacity: .2, blending: T.AdditiveBlending, depthWrite: false }), mCone = new T.MeshBasicMaterial({ color: 0xdfe8ff, transparent: true, opacity: .03, blending: T.AdditiveBlending, depthWrite: false, side: T.DoubleSide }), mFl = new T.SpriteMaterial({ map: glowTex, color: hot(0xeaf0ff, 1.8), transparent: true, opacity: .9, blending: T.AdditiveBlending, depthWrite: false });
      [[33, -1.5, 1], [97, 1.2, .8], [121, -2.4, 1.15], [163, 0, .9], [211, -1, 1.1]].forEach(([x, zc, k], i) => { const g = new T.Group(), side = i % 2 ? 1 : -1, zb = side * 8.7, H = 11 + (i % 3), post = new T.Mesh(new T.CylinderGeometry(.16, .22, H, 8), mastMat), arm = new T.Mesh(new T.BoxGeometry(.16, .16, Math.abs(zb - zc) + .4), mastMat), head = new T.Mesh(new T.BoxGeometry(1.5, .12, .5), headMat);
        post.position.set(0, H / 2, zb); arm.position.set(0, H - .1, (zb + zc) / 2); head.position.set(0, H - .22, zc); const cone = new T.Mesh(new T.ConeGeometry(5.2, H - .4, 24, 1, true), mCone); cone.position.set(0, (H - .4) / 2, zc); const pool = new T.Mesh(new T.PlaneGeometry(15, 15), mPool); pool.rotation.x = -Math.PI / 2; pool.position.set(0, .034, zc); pool.renderOrder = 3; const fl = new T.Sprite(mFl); fl.scale.set(8, .26, 1); fl.position.set(0, H - .25, zc); const fl2 = new T.Sprite(mFl); fl2.scale.set(1.5, 1.5, 1); fl2.position.copy(fl.position);
        g.add(post, arm, head, cone, pool, fl, fl2); MASTS.push({ g, zc, H, k }); city.add(g); scroll.push({ o: g, x }); }); }
    /* vending machines glowing against the shopfronts */
    const vend = k => ctex(256, 448, (g, w, h) => { const r2 = rng(90 + k); g.fillStyle = k % 2 ? '#e9eef2' : '#c81e2a'; g.fillRect(0, 0, w, h); g.fillStyle = '#0c1016'; g.fillRect(14, 16, w - 28, h * .58); for (let y = 0; y < 4; y++) { g.fillStyle = 'rgba(210,240,255,.9)'; g.fillRect(18, 22 + y * 62, w - 36, 54); for (let x = 0; x < 8; x++) { g.fillStyle = ['#e0232b', '#f2a51d', '#1d6fd8', '#2aa84a', '#f1ece6', '#6a3a1a'][(r2() * 6) | 0]; g.fillRect(24 + x * 27, 30 + y * 62, 17, 36); g.fillStyle = r2() < .3 ? '#ff4a3a' : '#38c6ff'; g.fillRect(24 + x * 27, 70 + y * 62, 17, 4); } } g.fillStyle = '#0c1016'; g.fillRect(14, h * .64, w - 28, 46); g.fillStyle = '#4ade80'; g.fillRect(w - 70, h * .64 + 10, 40, 10); g.fillStyle = '#0c1016'; g.fillRect(30, h * .8, w - 60, 44); });
    const vMats = [0, 1, 2].map(k => new T.MeshBasicMaterial({ map: vend(k), color: hot(0xffffff, 1.25) })), vGeo = new T.PlaneGeometry(1.05, 1.84), vBox = new T.BoxGeometry(1.05, 1.84, .7);
    for (let i = 0; i < 6; i++) { const g = new T.Group(); for (let k = 0, n = 1 + (i % 2); k < n; k++) { const f = new T.Mesh(vGeo, vMats[(i + k) % 3]); f.position.set(k * 1.15, 1.08, -14.38); const b = new T.Mesh(vBox, dark); b.position.set(k * 1.15, 1.08, -14.75); g.add(f, b); } city.add(g); scroll.push({ o: g, x: i * 40 + 9 + (i % 3) * 7 }); }
    /* construction corner: cones, a striped plank, two lamps */
    { const g = new T.Group(), cone = new T.InstancedMesh(new T.ConeGeometry(.17, .62, 10), new T.MeshBasicMaterial({ color: 0xd8501c }), 6), o = new T.Object3D(); for (let k = 0; k < 6; k++) { o.position.set(k * 1.5, .31, -7.35 - (k % 2) * .12); o.updateMatrix(); cone.setMatrixAt(k, o.matrix); } const st = ctex(256, 32, (q) => { for (let x = -32; x < 256; x += 32) { q.fillStyle = '#f2a51d'; q.fillRect(0, 0, 256, 32); } q.fillStyle = '#15151a'; for (let x = -32; x < 288; x += 40) { q.beginPath(); q.moveTo(x, 32); q.lineTo(x + 20, 32); q.lineTo(x + 40, 0); q.lineTo(x + 20, 0); q.closePath(); q.fill(); } }), plank = new T.Mesh(new T.PlaneGeometry(7.6, .32), new T.MeshBasicMaterial({ map: st, side: T.DoubleSide })); plank.position.set(3.75, .95, -7.5); g.add(cone, plank); for (const x of [0, 7.5]) { const b = new T.Mesh(new T.SphereGeometry(.11, 8, 6), new T.MeshBasicMaterial({ color: hot(0xffa018, 2.2) })); b.position.set(x, 1.22, -7.5); g.add(b); beacons.push({ o: b, ph: x }); const leg = new T.Mesh(new T.BoxGeometry(.06, 1.1, .06), poleMat); leg.position.set(x, .55, -7.5); g.add(leg); } city.add(g); scroll.push({ o: g, x: 148 }); }
    /* signal heads under the first crossing: green on the left, as in Japan */
    { const tx = ctex(256, 96, (q, w, h) => { q.fillStyle = '#0a0b0f'; q.fillRect(0, 0, w, h); [['#28f0c0', 1], ['#5a4208', 0], ['#4a0e0e', 0]].forEach(([c, on], i) => { const x = 48 + i * 80; if (on) { q.shadowColor = c; q.shadowBlur = 22; } q.fillStyle = c; q.beginPath(); q.arc(x, 48, 28, 0, 7); q.fill(); q.shadowBlur = 0; q.fillStyle = 'rgba(0,0,0,.35)'; q.beginPath(); q.arc(x, 30, 30, Math.PI, 0); q.fill(); }); }), m = new T.MeshBasicMaterial({ map: tx, color: hot(0xffffff, 1.5) }), g = new T.Group(); for (const z of [-4.7, 0, 4.7]) { const s = new T.Mesh(new T.PlaneGeometry(1.25, .47), m); s.rotation.y = -Math.PI / 2; s.position.set(-3.1, 6.42, z); g.add(s); } city.add(g); scroll.push({ o: g, x: 52 }); }
    /* tower cranes on the megablocks */
    for (const [x, z, h2] of []) { const g = new T.Group(), mast = new T.Mesh(new T.BoxGeometry(1.6, 44, 1.6), poleMat), jib = new T.Mesh(new T.BoxGeometry(46, 1.1, 1.1), poleMat), b = new T.Mesh(new T.SphereGeometry(.9, 8, 6), beaconMat); mast.position.set(0, h2 + 22, z); jib.position.set(11, h2 + 42, z); jib.rotation.y = .5; b.position.set(0, h2 + 45, z); g.add(mast, jib, b); beacons.push({ o: b, ph: x }); city.add(g); scroll.push({ o: g, x }); }
    /* paint on the road: a crossing, speed numerals, lane arrows */
    const paint = (tx, lx, lz, x, z, op) => { const m = new T.Mesh(new T.PlaneGeometry(lx, lz), new T.MeshBasicMaterial({ map: tx, transparent: true, opacity: op || .62, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })); m.rotation.x = -Math.PI / 2; m.position.set(0, .014, z); m.renderOrder = 1; const g = new T.Group(); g.add(m); city.add(g); scroll.push({ o: g, x }); };
    const worn = (q, w, h) => { q.globalCompositeOperation = 'destination-out'; const r2 = rng(w + h); for (let k = 0; k < 220; k++) { q.fillStyle = `rgba(0,0,0,${r2() * .5})`; q.fillRect(r2() * w, r2() * h, 2 + r2() * 22, 1 + r2() * 3); } q.globalCompositeOperation = 'source-over'; };
    paint(ctex(128, 512, (q, w, h) => { q.fillStyle = '#e8e8e2'; for (let y = 10; y < h; y += 44) q.fillRect(0, y, w, 24); worn(q, w, h); }), 3.4, 13.4, 118, 0);
    if (jp) paint(ctex(1024, 128, (q, w, h) => { q.fillStyle = '#e8e8e2'; q.textAlign = 'center'; q.textBaseline = 'middle'; q.font = '700 92px "Hiragino Sans","Yu Gothic","Noto Sans CJK JP","Noto Sans JP",sans-serif'; [...'速度落せ'].forEach((ch, i) => { q.save(); q.translate(128 + i * 256, h / 2); q.rotate(Math.PI / 2); q.scale(1, 2.3); q.fillText(ch, 0, 2); q.restore(); }); worn(q, w, h); }), 15, 1.9, 186, -4.7);
    for (const [x, z] of [[60, 0], [232, 4.7]]) paint(ctex(512, 384, (q, w, h) => { q.translate(w / 2, h / 2); q.rotate(Math.PI / 2); q.fillStyle = '#f2d21c'; q.textAlign = 'center'; q.textBaseline = 'middle'; q.font = '700 104px "Barlow Condensed","Arial Narrow",sans-serif'; q.scale(1, 3.4); q.fillText('@hubie', 0, 3, 350); q.setTransform(1, 0, 0, 1, 0, 0); worn(q, w, h); }), 6.4, 3.2, x, z, .31);
    for (const [txt, x, z] of [['60', 30, 0], ['60', 150, 4.7], ['↑', 84, -4.7], ['↑', 205, 0]]) paint(ctex(512, 128, (q, w, h) => { q.translate(w / 2, h / 2); q.rotate(Math.PI / 2); q.fillStyle = '#e8e8e2'; q.textAlign = 'center'; q.textBaseline = 'middle'; q.font = '700 96px "Barlow Condensed","Arial Narrow",sans-serif'; q.scale(1, 4); q.fillText(txt, 0, 4); q.setTransform(1, 0, 0, 1, 0, 0); worn(q, w, h); }), 6.4, 1.7, x, z);
  }
  /* showpiece signs in the Dotonbori manner: oversized food and luck mascots in chasing bulbs, each drawn here as two frames that alternate */
  { const KF = '"Hiragino Sans","Yu Gothic","Noto Sans CJK JP","Noto Sans JP","Barlow Condensed",sans-serif', glow = (q, c, b) => { q.shadowColor = c; q.shadowBlur = b; };
    const ring = (n, fr) => Array.from({ length: n }, (_, i) => { const a = i / n * Math.PI * 2 - Math.PI / 2, [rx, ry] = fr(a, i); return [256 + Math.cos(a) * rx, 256 + Math.sin(a) * ry]; });
    const SHAPES = { circle: ring(56, () => [240, 240]), oct: ring(8, () => [248, 248]).map(([x, y]) => { const a = Math.PI / 8, dx = x - 256, dy = y - 256; return [256 + dx * Math.cos(a) - dy * Math.sin(a), 256 + dx * Math.sin(a) + dy * Math.cos(a)]; }), hex: ring(6, () => [250, 250]), star: ring(28, (a, i) => i % 2 ? [198, 198] : [250, 250]), lantern: ring(56, () => [192, 246]), wide: ring(56, () => [250, 178]), egg: ring(56, (a) => [214 + 14 * Math.sin(a), 244]),
      arch: [...ring(56, () => [214, 214]).filter(([, y]) => y <= 256).sort((p1, p2) => p1[0] - p2[0]).map(([x, y]) => [x, y - 16]), [470, 488], [42, 488]], fish: [...ring(48, () => [196, 150]).map(([x, y]) => [x - 34, y]).filter(([x, y]) => !(x > 380 && Math.abs(y - 256) < 62)), [502, 120], [452, 256], [502, 392]].sort((p1, p2) => Math.atan2(p1[1] - 256, p1[0] - 236) - Math.atan2(p2[1] - 256, p2[0] - 236)) };
    const LBL = { circle: [106, 366, 300, 62], oct: [70, 392, 372, 66], hex: [96, 380, 320, 64], star: [128, 352, 256, 56], lantern: null, wide: [146, 346, 220, 52], egg: [112, 392, 288, 60], arch: [62, 404, 388, 66], fish: [150, 330, 190, 46] };
    let CUR = 'oct';
    const pth = (q, pts, k) => { q.beginPath(); pts.forEach(([x, y], i) => { const X = 256 + (x - 256) * k, Y = 256 + (y - 256) * k; if (i) q.lineTo(X, Y); else q.moveTo(X, Y); }); q.closePath(); };
    const board = (q, f, col, label) => { const pts = SHAPES[CUR]; pth(q, pts, 1); q.fillStyle = '#090a0f'; q.fill(); q.strokeStyle = col; q.lineWidth = 8; glow(q, col, 18); pth(q, pts, .9); q.stroke(); q.shadowBlur = 0;
      let i = 0, carry = 0; const bulb = (x, y) => { const on = (i++ + f) % 2 === 0; q.fillStyle = on ? '#fff1b8' : '#4a3a10'; if (on) glow(q, '#ffc840', 12); q.beginPath(); q.arc(x, y, 6.5, 0, 7); q.fill(); q.shadowBlur = 0; };
      for (let s = 0; s < pts.length; s++) { const a = pts[s], b = pts[(s + 1) % pts.length], ax = 256 + (a[0] - 256) * .955, ay = 256 + (a[1] - 256) * .955, bx2 = 256 + (b[0] - 256) * .955, by2 = 256 + (b[1] - 256) * .955, L = Math.hypot(bx2 - ax, by2 - ay); let d = carry; while (d < L) { bulb(ax + (bx2 - ax) * d / L, ay + (by2 - ay) * d / L); d += 27; } carry = d - L; }
      const lb = LBL[CUR]; if (lb && label) { q.fillStyle = col; q.fillRect(lb[0], lb[1], lb[2], lb[3]); q.fillStyle = '#090a0f'; q.textAlign = 'center'; q.textBaseline = 'middle'; q.font = `900 ${lb[3] * .8}px ${KF}`; q.fillText(label, lb[0] + lb[2] / 2, lb[1] + lb[3] / 2 + 2, lb[2] - 20); } };
    const eye = (q, x, y, r, dx) => { q.fillStyle = '#fff'; q.beginPath(); q.arc(x, y, r, 0, 7); q.fill(); q.fillStyle = '#111'; q.beginPath(); q.arc(x + (dx || 0), y + r * .15, r * .5, 0, 7); q.fill(); };
    const ART = {
      crab: (q, f) => { board(q, f, '#ff3a22', jp ? 'かに本舗' : 'CRAB HOUSE'); glow(q, '#ff5a30', 20); q.strokeStyle = '#ff5a30'; q.lineWidth = 13; q.lineCap = 'round'; q.lineJoin = 'round';
        for (const s of [-1, 1]) { for (let k = 0; k < 4; k++) { const y0 = 215 + k * 26, w = (f ? 1 : -1) * (k % 2 ? 8 : -8); q.beginPath(); q.moveTo(256 + s * 96, y0); q.lineTo(256 + s * (150 + k * 6), y0 - 34 + k * 10 + w); q.lineTo(256 + s * (196 + k * 4), y0 + 30 + k * 12 - w); q.stroke(); }
          const cx = 256 + s * 150, cy = 122 + (f ? -10 : 0); q.beginPath(); q.moveTo(256 + s * 86, 196); q.lineTo(256 + s * 120, 150); q.lineTo(cx, cy + 30); q.stroke(); q.fillStyle = '#ff3a22'; q.beginPath(); q.ellipse(cx, cy, 44, 34, s * -.5, 0, 7); q.fill(); q.fillStyle = '#090a0f'; q.beginPath(); q.moveTo(cx, cy); q.lineTo(cx + s * 60, cy - (f ? 52 : 36)); q.lineTo(cx + s * 62, cy - (f ? 6 : 22)); q.closePath(); q.fill(); }
        const gr = q.createRadialGradient(256, 220, 20, 256, 240, 130); gr.addColorStop(0, '#ff7a4a'); gr.addColorStop(1, '#d81e12'); q.fillStyle = gr; q.beginPath(); q.ellipse(256, 244, 118, 84, 0, 0, 7); q.fill(); q.shadowBlur = 0; q.strokeStyle = '#ffb38a'; q.lineWidth = 4; for (const s of [-1, 1]) { q.beginPath(); q.arc(256 + s * 46, 270, 30, Math.PI * 1.1, Math.PI * 1.9); q.stroke(); }
        for (const s of [-1, 1]) { q.strokeStyle = '#ff5a30'; q.lineWidth = 8; q.beginPath(); q.moveTo(256 + s * 30, 176); q.lineTo(256 + s * 36, 138); q.stroke(); eye(q, 256 + s * 36, 130, 15, f ? 3 : -3); } q.strokeStyle = '#7a0a06'; q.lineWidth = 6; q.beginPath(); q.arc(256, 262, 34, .2, Math.PI - .2); q.stroke(); },
      fugu: (q, f) => { board(q, f, '#38c6ff', jp ? 'ふぐ料理' : 'FUGU'); const R = f ? 128 : 120; glow(q, '#9fe8ff', 24); const gr = q.createRadialGradient(236, 190, 20, 256, 220, R); gr.addColorStop(0, '#fffbe8'); gr.addColorStop(.6, '#ffe9a8'); gr.addColorStop(1, '#f2b23a'); q.fillStyle = '#2a6ab0'; q.beginPath(); q.moveTo(256 + R - 10, 220); q.lineTo(256 + R + 62, 170); q.lineTo(256 + R + 62, 270); q.closePath(); q.fill(); q.beginPath(); q.ellipse(256, 118, 30, 44, f ? .2 : -.1, 0, 7); q.fill();
        q.strokeStyle = '#f2b23a'; q.lineWidth = 6; for (let a = 0; a < 6.28; a += .33) { q.beginPath(); q.moveTo(256 + Math.cos(a) * (R - 4), 222 + Math.sin(a) * (R - 4)); q.lineTo(256 + Math.cos(a) * (R + 16), 222 + Math.sin(a) * (R + 16)); q.stroke(); } q.fillStyle = gr; q.beginPath(); q.arc(256, 222, R, 0, 7); q.fill(); q.shadowBlur = 0; q.fillStyle = 'rgba(42,106,176,.55)'; q.beginPath(); q.arc(256, 222, R, Math.PI * 1.08, Math.PI * 1.92); q.closePath(); q.fill();
        eye(q, 200, 196, 24, -5); eye(q, 300, 196, 24, -5); q.fillStyle = '#e0232b'; q.beginPath(); q.ellipse(232, 270, f ? 26 : 20, f ? 22 : 13, 0, 0, 7); q.fill(); q.fillStyle = '#7a0a06'; q.beginPath(); q.ellipse(232, 270, f ? 13 : 9, f ? 10 : 4, 0, 0, 7); q.fill(); },
      tako: (q, f) => { board(q, f, '#ff2d6f', jp ? 'たこ焼き' : 'TAKOYAKI'); glow(q, '#ff5a8a', 22); q.strokeStyle = '#e8244a'; q.lineWidth = 26; q.lineCap = 'round'; for (let k = 0; k < 6; k++) { const x0 = 150 + k * 42, ph = k * 1.3 + (f ? 1.6 : 0); q.beginPath(); q.moveTo(x0, 250); q.bezierCurveTo(x0 + 26 * Math.sin(ph), 300, x0 - 30 * Math.sin(ph), 330, x0 + 34 * Math.sin(ph + 1), 372); q.stroke(); }
        const gr = q.createRadialGradient(230, 130, 20, 256, 180, 130); gr.addColorStop(0, '#ff7a9a'); gr.addColorStop(1, '#d81e42'); q.fillStyle = gr; q.beginPath(); q.ellipse(256, 180, 124, 112, 0, 0, 7); q.fill(); q.shadowBlur = 0; q.fillStyle = '#fff'; q.fillRect(136, 104, 240, 26); q.fillStyle = '#e0232b'; q.beginPath(); q.arc(256, 117, 10, 0, 7); q.fill(); eye(q, 210, 180, 26, f ? 6 : -6); eye(q, 302, 180, 26, f ? 6 : -6); q.fillStyle = '#ffb3c6'; q.beginPath(); q.arc(256, 232, 22, 0, 7); q.fill(); q.fillStyle = '#7a0a22'; q.beginPath(); q.arc(256, 232, 10, 0, 7); q.fill(); },
      neko: (q, f) => { board(q, f, '#ffd23f', jp ? '招福堂' : 'LUCKY CAT'); glow(q, '#fff1b8', 22); q.fillStyle = '#fbf8ee'; q.beginPath(); q.ellipse(256, 290, 104, 96, 0, 0, 7); q.fill(); for (const s of [-1, 1]) { q.beginPath(); q.moveTo(256 + s * 96, 130); q.lineTo(256 + s * 86, 50); q.lineTo(256 + s * 30, 96); q.closePath(); q.fill(); } q.beginPath(); q.ellipse(256, 160, 106, 88, 0, 0, 7); q.fill();
        q.save(); q.translate(352, 190); q.rotate(f ? -.5 : .15); q.beginPath(); q.ellipse(14, -52, 30, 62, 0, 0, 7); q.fill(); q.restore(); q.shadowBlur = 0; q.fillStyle = '#ffb3a0'; for (const s of [-1, 1]) { q.beginPath(); q.moveTo(256 + s * 84, 116); q.lineTo(256 + s * 78, 72); q.lineTo(256 + s * 48, 100); q.closePath(); q.fill(); }
        q.strokeStyle = '#111'; q.lineWidth = 7; q.lineCap = 'round'; for (const s of [-1, 1]) { q.beginPath(); q.arc(256 + s * 44, 156, 20, Math.PI * 1.15, Math.PI * 1.85); q.stroke(); for (const d of [-12, 4]) { q.lineWidth = 3; q.beginPath(); q.moveTo(256 + s * 60, 196 + d); q.lineTo(256 + s * 118, 190 + d * 2); q.stroke(); q.lineWidth = 7; } } q.fillStyle = '#e0232b'; q.beginPath(); q.arc(256, 186, 9, 0, 7); q.fill(); q.fillRect(160, 236, 192, 22); q.fillStyle = '#ffc840'; q.beginPath(); q.arc(256, 262, 20, 0, 7); q.fill();
        q.fillStyle = '#ffc840'; q.beginPath(); q.ellipse(206, 322, 40, 56, -.2, 0, 7); q.fill(); q.fillStyle = '#7a4a06'; q.font = `900 50px ${KF}`; q.textAlign = 'center'; q.fillText(jp ? '福' : '$', 206, 326); },
      ramen: (q, f) => { board(q, f, '#ff7a1a', jp ? 'ラーメン' : 'RAMEN'); q.strokeStyle = 'rgba(255,255,255,.75)'; q.lineWidth = 8; q.lineCap = 'round'; glow(q, '#fff', 14); for (let k = 0; k < 3; k++) { const x0 = 190 + k * 66; q.beginPath(); q.moveTo(x0, 150); q.bezierCurveTo(x0 + (f ? 26 : -26), 120, x0 + (f ? -26 : 26), 92, x0 + (f ? 14 : -14), 58); q.stroke(); }
        glow(q, '#ff7a1a', 20); q.fillStyle = '#d81e12'; q.beginPath(); q.moveTo(96, 220); q.lineTo(416, 220); q.quadraticCurveTo(396, 372, 256, 380); q.quadraticCurveTo(116, 372, 96, 220); q.fill(); q.shadowBlur = 0; q.fillStyle = '#fff'; q.fillRect(112, 250, 288, 14); q.fillStyle = '#d81e12'; for (let x = 120; x < 392; x += 24) q.fillRect(x, 253, 12, 8); q.fillStyle = '#f7e2a0'; q.beginPath(); q.ellipse(256, 220, 160, 34, 0, 0, 7); q.fill(); q.strokeStyle = '#e2b84a'; q.lineWidth = 5; for (let k = 0; k < 7; k++) { q.beginPath(); q.arc(160 + k * 32, 220, 22, .2 + k, 3 + k); q.stroke(); }
        q.fillStyle = '#fff'; q.beginPath(); q.arc(330, 214, 24, 0, 7); q.fill(); q.strokeStyle = '#ff5a8a'; q.lineWidth = 5; q.beginPath(); q.arc(330, 214, 13, 0, 4.6); q.stroke(); q.fillStyle = '#fff'; q.beginPath(); q.ellipse(196, 212, 30, 20, 0, 0, 7); q.fill(); q.fillStyle = '#ffb020'; q.beginPath(); q.arc(196, 212, 11, 0, 7); q.fill();
        const ly = f ? 110 : 136; q.strokeStyle = '#f7e2a0'; q.lineWidth = 6; for (const dx of [-10, 0, 10]) { q.beginPath(); q.moveTo(256 + dx, 216); q.quadraticCurveTo(262 + dx * 2, 170, 270 + dx, ly + 18); q.stroke(); } q.strokeStyle = '#5a2a10'; q.lineWidth = 9; q.beginPath(); q.moveTo(250, ly + 26); q.lineTo(424, ly - 46); q.moveTo(262, ly + 6); q.lineTo(430, ly - 78); q.stroke(); },
      gyoza: (q, f) => { board(q, f, '#7dff6a', jp ? '餃子' : 'GYOZA'); q.fillStyle = '#e8e8e2'; glow(q, '#7dff6a', 18); q.beginPath(); q.ellipse(256, 300, 190, 46, 0, 0, 7); q.fill(); q.shadowBlur = 0; for (let k = 0; k < 3; k++) { const cx = 150 + k * 106, cy = 262 - (k === 1 ? (f ? 76 : 40) : 0); const gr = q.createLinearGradient(0, cy - 60, 0, cy + 20); gr.addColorStop(0, '#fff6dc'); gr.addColorStop(.6, '#f2cf88'); gr.addColorStop(1, '#b8752a'); q.fillStyle = gr; q.beginPath(); q.moveTo(cx - 62, cy + 14); q.quadraticCurveTo(cx, cy - 96, cx + 62, cy + 14); q.quadraticCurveTo(cx, cy + 34, cx - 62, cy + 14); q.fill(); q.strokeStyle = '#c8923a'; q.lineWidth = 4; for (let j = -3; j <= 3; j++) { q.beginPath(); q.moveTo(cx + j * 14, cy - 44 + Math.abs(j) * 12); q.lineTo(cx + j * 17, cy - 14 + Math.abs(j) * 6); q.stroke(); } }
        const cy = 262 - (f ? 76 : 40); q.strokeStyle = '#5a2a10'; q.lineWidth = 10; q.lineCap = 'round'; q.beginPath(); q.moveTo(222, cy - 6); q.lineTo(430, cy - 150); q.moveTo(248, cy + 14); q.lineTo(452, cy - 118); q.stroke(); q.strokeStyle = 'rgba(255,255,255,.7)'; q.lineWidth = 7; for (const x0 of [130, 370]) { q.beginPath(); q.moveTo(x0, 190); q.bezierCurveTo(x0 + (f ? 22 : -22), 160, x0 + (f ? -22 : 22), 130, x0, 96); q.stroke(); } },
      daruma: (q, f) => { board(q, f, '#ff3a22', jp ? 'だるま' : 'DARUMA'); glow(q, '#ff5a30', 22); const gr = q.createRadialGradient(220, 170, 20, 256, 230, 180); gr.addColorStop(0, '#ff6a4a'); gr.addColorStop(1, '#c81810'); q.fillStyle = gr; q.beginPath(); q.ellipse(256, 222, 150, 160, 0, 0, 7); q.fill(); q.shadowBlur = 0; q.fillStyle = '#f6ead2'; q.beginPath(); q.ellipse(256, 180, 104, 82, 0, 0, 7); q.fill();
        q.strokeStyle = '#111'; q.lineWidth = 15; q.lineCap = 'round'; for (const s of [-1, 1]) { q.beginPath(); q.moveTo(256 + s * 22, 138); q.quadraticCurveTo(256 + s * 60, 108, 256 + s * 96, 142); q.stroke(); q.beginPath(); q.moveTo(256 + s * 14, 224); q.quadraticCurveTo(256 + s * 50, 250, 256 + s * 84, 218); q.stroke(); }
        for (const s of [-1, 1]) { q.fillStyle = '#fff'; q.beginPath(); q.arc(256 + s * 46, 178, 24, 0, 7); q.fill(); q.strokeStyle = '#111'; q.lineWidth = 4; q.stroke(); if (s < 0 || f) { q.fillStyle = '#111'; q.beginPath(); q.arc(256 + s * 46, 180, 12, 0, 7); q.fill(); } } q.fillStyle = '#ffc840'; q.font = `900 76px ${KF}`; q.textAlign = 'center'; q.textBaseline = 'middle'; q.fillText(jp ? '福' : 'W', 256, 312); },
      lantern: (q, f) => { board(q, f, '#ff7a1a', ''); const gr = q.createRadialGradient(256, 256, 20, 256, 256, 230); gr.addColorStop(0, f ? '#fff0c0' : '#ffd890'); gr.addColorStop(.45, '#ff5a2a'); gr.addColorStop(1, '#b81808'); glow(q, '#ff7a1a', 26); q.fillStyle = gr; q.beginPath(); q.ellipse(256, 256, 150, 186, 0, 0, 7); q.fill(); q.shadowBlur = 0; q.strokeStyle = 'rgba(90,10,0,.5)'; q.lineWidth = 3; for (let y = 96; y < 430; y += 22) { const hw2 = 150 * Math.sqrt(Math.max(0, 1 - ((y - 256) / 186) ** 2)); q.beginPath(); q.moveTo(256 - hw2, y); q.quadraticCurveTo(256, y + 8, 256 + hw2, y); q.stroke(); }
        q.fillStyle = '#111'; q.fillRect(196, 54, 120, 30); q.fillRect(196, 428, 120, 30); q.fillStyle = '#ffc840'; q.fillRect(196, 80, 120, 5); q.fillRect(196, 426, 120, 5); q.fillStyle = '#140402'; q.font = `900 ${jp ? 190 : 110}px ${KF}`; q.textAlign = 'center'; q.textBaseline = 'middle'; q.fillText(jp ? '祭' : 'BAR', 256, 262); },
      sushi: (q, f) => { board(q, f, '#19e3ff', jp ? 'すし' : 'SUSHI'); for (const [cx, col, st] of [[176, '#ff7a3a', 1], [336, '#d81e2a', 0]]) { glow(q, '#9fe8ff', 14); q.fillStyle = '#fbfbf4'; q.beginPath(); q.roundRect(cx - 72, 236, 144, 62, 26); q.fill(); q.shadowBlur = 0; q.fillStyle = col; q.beginPath(); q.moveTo(cx - 84, 246); q.quadraticCurveTo(cx, 168 - (f ? 6 : 0), cx + 84, 246); q.quadraticCurveTo(cx, 262, cx - 84, 246); q.fill(); if (st) { q.strokeStyle = 'rgba(255,255,255,.75)'; q.lineWidth = 5; for (let k = -2; k <= 2; k++) { q.beginPath(); q.moveTo(cx + k * 26 - 8, 244); q.lineTo(cx + k * 26 + 8, 204); q.stroke(); } } else { q.fillStyle = '#0c1a12'; q.fillRect(cx - 14, 196, 28, 104); } }
        q.strokeStyle = '#5a2a10'; q.lineWidth = 9; q.lineCap = 'round'; q.beginPath(); q.moveTo(120, 150); q.lineTo(400, 120); q.moveTo(126, 172); q.lineTo(404, 150); q.stroke(); q.fillStyle = '#fff'; for (const [x, y] of f ? [[96, 250], [420, 220]] : [[110, 216], [404, 262]]) { q.beginPath(); q.moveTo(x, y - 14); q.lineTo(x + 4, y - 4); q.lineTo(x + 14, y); q.lineTo(x + 4, y + 4); q.lineTo(x, y + 14); q.lineTo(x - 4, y + 4); q.lineTo(x - 14, y); q.lineTo(x - 4, y - 4); q.fill(); } },
      taiyaki: (q, f) => { board(q, f, '#ffd23f', jp ? 'たい焼き' : 'TAIYAKI'); glow(q, '#ffc840', 20); const gr = q.createLinearGradient(0, 130, 0, 380); gr.addColorStop(0, '#f6c860'); gr.addColorStop(1, '#a8601a'); q.fillStyle = gr; q.beginPath(); q.ellipse(214, 236, 150, 86, 0, 0, 7); q.fill(); q.beginPath(); q.moveTo(340, 236); q.lineTo(462, 150 - (f ? 10 : 0)); q.lineTo(430, 236); q.lineTo(462, 322 + (f ? 10 : 0)); q.closePath(); q.fill(); q.shadowBlur = 0;
        q.strokeStyle = '#7a4208'; q.lineWidth = 5; for (let r = 0; r < 3; r++) for (let k = 0; k < 5 - r % 2; k++) { q.beginPath(); q.arc(168 + k * 38 + (r % 2) * 19, 204 + r * 30, 20, .2, Math.PI - .2); q.stroke(); } eye(q, 112, 214, 17, -3); q.strokeStyle = '#7a4208'; q.lineWidth = 6; q.beginPath(); q.arc(84, 250, 20, -.6, .7); q.stroke(); q.beginPath(); q.moveTo(196, 152); q.quadraticCurveTo(236, 112, 290, 160); q.stroke(); },
      arcade: (q, f) => { board(q, f, f ? '#ff2d6f' : '#ffd23f', jp ? 'ゲーム' : 'ARCADE'); glow(q, '#fff', 20); q.fillStyle = f ? '#ffd23f' : '#ff2d6f'; q.font = `900 150px "Barlow Condensed","Arial Narrow",sans-serif`; q.textAlign = 'center'; q.textBaseline = 'middle'; q.fillText('777', 256, 236); q.shadowBlur = 0; q.strokeStyle = '#fff'; q.lineWidth = 4; q.strokeText('777', 256, 236); q.fillStyle = '#19e3ff'; q.font = `900 46px "Barlow Condensed","Arial Narrow",sans-serif`; q.fillText(f ? '★ JACKPOT ★' : '☆ JACKPOT ☆', 256, 128); }
    };
    const SHAPE_OF = { crab: 'oct', fugu: 'circle', neko: 'arch', tako: 'circle', ramen: 'hex', gyoza: 'oct', daruma: 'egg', lantern: 'lantern', sushi: 'wide', taiyaki: 'fish', arcade: 'star' };
    const mkSign = k => { const tx = ctex(1024, 512, (q) => { CUR = SHAPE_OF[k]; for (const f of [0, 1]) { q.save(); q.translate(f * 512, 0); pth(q, SHAPES[CUR], 1); q.clip(); ART[k](q, f); q.restore(); q.shadowBlur = 0; } }); tx.repeat.set(.5, 1); bigSigns.push({ t: tx, ph: bigSigns.length * .37, sp: 1.6 + bigSigns.length % 3 * .5 }); return new T.MeshBasicMaterial({ map: tx, color: hot(0xffffff, 1.45), side: T.DoubleSide, transparent: true, alphaTest: .5 }); };
    const spill = (c, x, z, g) => { const m = new T.Mesh(new T.PlaneGeometry(13, 9), new T.MeshBasicMaterial({ map: glowTex, color: c, transparent: true, opacity: .2, blending: T.AdditiveBlending, depthWrite: false })); m.rotation.x = -Math.PI / 2; m.position.set(x, .2, z); m.renderOrder = 3; g.add(m); };
    [['crab', 0xff3a22, 0, 9.6], ['lantern', 0xff7a1a, 1, 7.4], ['neko', 0xffd23f, 0, 9.4], ['fugu', 0x38c6ff, 1, 6.6], ['sushi', 0x19e3ff, 0, 11], ['arcade', 0xff2d6f, 1, 6.8], ['ramen', 0xff7a1a, 0, 9.2], ['tako', 0xff2d6f, 1, 6.6], ['daruma', 0xff3a22, 0, 9], ['gyoza', 0x7dff6a, 1, 6.4], ['taiyaki', 0xffd23f, 0, 10.5]].forEach(([k, c, blade, s], i) => { const g = new T.Group(), mat = mkSign(k), yy = 8.6 + (i * 37 % 5) * .7;
      if (!blade) { const m = new T.Mesh(new T.PlaneGeometry(s, s), mat), mount = new T.Mesh(new T.BoxGeometry(s * .34, s * .3, 3.4), dark); m.position.set(0, yy + 1, -15.1); m.rotation.z = (i % 3 - 1) * .05; mount.position.set(0, yy + 1, -16.9); g.add(m, mount); spill(c, 0, -10.6, g); }
      else { const m = new T.Mesh(new T.PlaneGeometry(s, s), mat), m2 = new T.Mesh(new T.PlaneGeometry(s, s), mat), arm = new T.Mesh(new T.BoxGeometry(.3, .3, 6.5), dark); m.rotation.y = -Math.PI / 2; m.position.set(-.08, yy, -11.4); m2.rotation.y = Math.PI / 2; m2.position.set(.08, yy, -11.4); arm.position.set(0, yy + s * .42, -12.6); g.add(m, m2, arm); spill(c, 0, -9.6, g); }
      city.add(g); scroll.push({ o: g, x: 8 + i * 21.6 }); });
  }
  /* a second layer of signage: open neon tubes with no backing board, shaped lightboxes, and fal advertising */
  { const KF = '"Hiragino Sans","Yu Gothic","Noto Sans CJK JP","Noto Sans JP","Barlow Condensed",sans-serif', img = $('fallogo'), redraw = [];
    const cut = (w, h, draw, k) => { const tx = ctex(w, h, draw); return new T.MeshBasicMaterial({ map: tx, color: hot(0xffffff, k || 1.5), transparent: true, alphaTest: .08, side: T.DoubleSide, depthWrite: false }); };
    const tube = (q, col, lw, path) => { q.lineCap = 'round'; q.lineJoin = 'round'; q.strokeStyle = col; q.shadowColor = col; q.shadowBlur = 26; q.lineWidth = lw; q.beginPath(); path(q); q.stroke(); q.shadowBlur = 8; q.strokeStyle = 'rgba(255,255,255,.85)'; q.lineWidth = lw * .34; q.beginPath(); path(q); q.stroke(); q.shadowBlur = 0; };
    const txt = (q, s, x, y, fs, col, mw) => { q.font = `800 ${fs}px ${KF}`; q.textAlign = 'center'; q.textBaseline = 'middle'; q.shadowColor = col; q.shadowBlur = 22; q.fillStyle = col; q.fillText(s, x, y, mw); q.shadowBlur = 0; q.fillStyle = 'rgba(255,255,255,.7)'; q.fillText(s, x, y, mw); };
    const N = {
      cocktail: [512, 512, q => { tube(q, '#ff2d6f', 16, p => { p.moveTo(110, 110); p.lineTo(402, 110); p.lineTo(256, 280); p.closePath(); p.moveTo(256, 280); p.lineTo(256, 420); p.moveTo(176, 426); p.lineTo(336, 426); }); tube(q, '#7dff6a', 12, p => { p.arc(330, 96, 26, 0, 7); }); tube(q, '#19e3ff', 10, p => { p.moveTo(300, 150); p.lineTo(410, 40); }); txt(q, 'BAR', 256, 474, 54, '#19e3ff'); }],
      note: [512, 512, q => { tube(q, '#19e3ff', 16, p => { p.ellipse(170, 380, 52, 38, -.3, 0, 7); p.moveTo(218, 366); p.lineTo(218, 110); p.lineTo(400, 70); p.lineTo(400, 320); p.moveTo(218, 180); p.lineTo(400, 140); }); tube(q, '#19e3ff', 16, p => { p.ellipse(352, 336, 52, 38, -.3, 0, 7); }); txt(q, jp ? 'カラオケ' : 'KARAOKE', 256, 470, 60, '#ff2d6f', 440); }],
      arrow: [768, 384, q => { tube(q, '#ffd23f', 18, p => { p.moveTo(60, 130); p.lineTo(470, 130); p.lineTo(470, 50); p.lineTo(710, 192); p.lineTo(470, 334); p.lineTo(470, 254); p.lineTo(60, 254); p.closePath(); }); txt(q, jp ? '駐車場' : 'PARKING', 290, 194, 92, '#7dff6a', 380); }],
      pill: [320, 960, q => { q.fillStyle = '#07080c'; q.beginPath(); q.roundRect(30, 30, 260, 900, 130); q.fill(); tube(q, '#b98bff', 14, p => { p.roundRect(44, 44, 232, 872, 116); }); [...(jp ? 'サウナ湯' : 'SPA24')].forEach((c, i, a) => txt(q, c, 160, 170 + i * (640 / (a.length - 1)), 150, '#ffffff', 190)); }],
      diamond: [512, 512, q => { q.save(); q.translate(256, 256); q.rotate(Math.PI / 4); q.fillStyle = '#07080c'; q.fillRect(-160, -160, 320, 320); tube(q, '#ff7a1a', 14, p => { p.rect(-150, -150, 300, 300); }); tube(q, '#ffd23f', 8, p => { p.rect(-124, -124, 248, 248); }); q.restore(); txt(q, '24', 256, 232, 170, '#ffffff'); txt(q, 'OPEN', 256, 340, 54, '#ff7a1a'); }],
      cloud: [768, 448, q => { const path = p => { p.moveTo(160, 330); p.bezierCurveTo(40, 330, 40, 200, 150, 190); p.bezierCurveTo(150, 80, 320, 50, 380, 130); p.bezierCurveTo(450, 40, 640, 80, 620, 200); p.bezierCurveTo(740, 210, 730, 330, 610, 330); p.lineTo(300, 330); p.lineTo(220, 410); p.lineTo(236, 330); p.closePath(); }; q.fillStyle = '#07080c'; q.beginPath(); path(q); q.fill(); tube(q, '#7dff6a', 14, path); txt(q, jp ? 'ゲーセン' : 'GAMES', 384, 220, 110, '#ff2d6f', 440); }],
      fish: [768, 384, q => { tube(q, '#19e3ff', 16, p => { p.moveTo(90, 192); p.bezierCurveTo(220, 40, 470, 40, 560, 192); p.bezierCurveTo(470, 344, 220, 344, 90, 192); p.moveTo(560, 192); p.lineTo(700, 90); p.lineTo(660, 192); p.lineTo(700, 294); p.closePath(); }); tube(q, '#ffffff', 10, p => { p.arc(190, 170, 14, 0, 7); }); tube(q, '#ff2d6f', 10, p => { p.moveTo(300, 110); p.quadraticCurveTo(340, 192, 300, 274); p.moveTo(380, 100); p.quadraticCurveTo(420, 192, 380, 284); }); }],
      torii: [512, 512, q => { tube(q, '#ff3a22', 20, p => { p.moveTo(50, 120); p.quadraticCurveTo(256, 70, 462, 120); p.moveTo(90, 196); p.lineTo(422, 196); p.moveTo(150, 130); p.lineTo(130, 460); p.moveTo(362, 130); p.lineTo(382, 460); }); txt(q, jp ? '横丁' : 'ALLEY', 256, 330, 120, '#ffd23f', 200); }]
    };
    const falArt = (w, h, lay) => { const cv = document.createElement('canvas'); cv.width = w; cv.height = h; const tx = new T.CanvasTexture(cv); tx.colorSpace = T.SRGBColorSpace; tx.anisotropy = QUAL.aniso; const d = () => { const q = cv.getContext('2d'), r2 = rng(w + h), cell = Math.min(w, h) / 9; q.fillStyle = '#8fc7f2'; q.fillRect(0, 0, w, h); for (let gx = 0; gx < w / cell; gx++) for (let gy = 0; gy < h / cell; gy++) { const e = Math.max(Math.abs(gx * cell / w - .5), Math.abs(gy * cell / h - .5)) * 2, p0 = .06 + .5 * e * e, v = r2(); if (v < p0) { q.fillStyle = v < p0 * .4 ? '#1f5fd0' : v < p0 * .7 ? '#5a9be8' : '#d6ebfb'; q.fillRect(gx * cell, gy * cell, cell, cell); } }
        const pw = lay.pw * w, ph = pw * .44, cx = w / 2, cy = lay.cy * h; q.fillStyle = '#8fc7f2'; q.fillRect(cx - pw / 2 - cell * .4, cy - ph / 2 - cell * .4, pw + cell * .8, ph + cell * .8 + (lay.tag ? ph * .6 : 0)); q.fillStyle = '#1f5fd0'; q.beginPath(); q.roundRect(cx - pw / 2, cy - ph / 2, pw, ph, ph * .08); q.fill();
        if (img && img.naturalWidth) { const lh = ph * .62, lw = lh * img.naturalWidth / img.naturalHeight; q.drawImage(img, cx - lw / 2, cy - lh / 2, lw, lh); }
        if (lay.tag) { const words = lay.tag, fs = ph * .19; q.font = `500 ${fs}px "IBM Plex Mono",ui-monospace,monospace`; q.textBaseline = 'middle'; q.textAlign = 'left'; const gap = fs * .28, ws = words.map(s => q.measureText(s).width + fs * .5), tot = ws.reduce((a, b) => a + b, 0) + gap * (words.length - 1); let x = cx - tot / 2; const y = cy + ph / 2 + fs * 1.3; words.forEach((s, i) => { q.fillStyle = '#1f5fd0'; q.fillRect(x, y - fs * .68, ws[i], fs * 1.36); q.fillStyle = '#eaf4ff'; q.fillText(s, x + fs * .25, y + fs * .04); x += ws[i] + gap; }); }
        if (lay.head) { q.fillStyle = '#0c2a66'; q.textAlign = 'center'; q.textBaseline = 'middle'; q.font = `800 ${lay.hs * h}px "Barlow Condensed","Arial Narrow",sans-serif`; lay.head.forEach((s, i) => q.fillText(s, cx, lay.hy * h + i * lay.hs * h * 1.05, w * .86)); }
        q.strokeStyle = '#f4f8ff'; q.lineWidth = Math.max(6, w * .012); q.strokeRect(q.lineWidth / 2, q.lineWidth / 2, w - q.lineWidth, h - q.lineWidth); tx.needsUpdate = true; }; d(); redraw.push(d); return new T.MeshBasicMaterial({ map: tx, color: hot(0xffffff, 1.3), side: T.DoubleSide }); };
    if (img && !img.naturalWidth) img.addEventListener('load', () => redraw.forEach(f => f()));
    const TAG = ['Build,', 'deploy,', 'train', 'on', 'fal.ai.'];
    const posters = { tall: [falArt(512, 896, { pw: .74, cy: .62, tag: null, head: ['GENERATE', 'ANYTHING.'], hs: .095, hy: .2 }), 2.6, 4.55], wide: [falArt(1536, 512, { pw: .34, cy: .42, tag: TAG }), 13, 4.33], banner: [falArt(320, 1152, { pw: .82, cy: .5, tag: null, head: ['BUILD', 'ON'], hs: .075, hy: .16 }), 1.5, 5.4], box: [falArt(640, 640, { pw: .66, cy: .44, tag: TAG }), 3.6, 3.6] };
    const add = (mesh, x) => { const g = new T.Group(); [].concat(mesh).forEach(m => g.add(m)); city.add(g); scroll.push({ o: g, x }); return g; };
    const pl = (mat, w, h, x0, y, z, ry, rz) => { const m = new T.Mesh(new T.PlaneGeometry(w, h), mat); m.position.set(x0, y, z); m.rotation.set(0, ry || 0, rz || 0); return m; };
    /* open neon on the left frontages, at mixed heights and tilts */
    [['cocktail', 4.6, 4.6, 27, 6.4, 0, .06], ['arrow', 6.2, 3.1, 58, 5.2, 0, 0], ['note', 4.8, 4.8, 92, 14.5, 0, -.05], ['cloud', 6.6, 3.85, 127, 6.0, 0, .04], ['diamond', 5.2, 5.2, 163, 15.5, 0, 0], ['fish', 6.4, 3.2, 199, 5.6, 0, -.06], ['torii', 5, 5, 228, 6.2, 0, 0]].forEach(([k, w, h, x, y, _, rz]) => { const d = N[k], m = pl(cut(d[0], d[1], d[2]), w, h, 0, y, -15.2, 0, rz); add(m, x); flick.push({ m: m.material, ph: x, sp: 2.5 + (x % 5) }); });
    /* blade signs hung out over the pavement, double sided */
    [['pill', 1.6, 4.8, 44, 7.6], ['pill', 1.6, 4.8, 141, 9.4], ['diamond', 3.4, 3.4, 110, 6.8], ['cocktail', 3.2, 3.2, 214, 7.2]].forEach(([k, w, h, x, y]) => { const d = N[k], mat = cut(d[0], d[1], d[2]); add([pl(mat, w, h, 0, y, -12.4, -Math.PI / 2), new T.Mesh(new T.BoxGeometry(.14, .14, 3.2), dark)].map((m, i) => { if (i) m.position.set(0, y + h / 2 + .1, -13.6); return m; }), x); });
    /* fal advertising: a bus-shelter lightbox, a rooftop billboard, a pole banner, a lit box on the expressway side */
    { const [m, w, h] = posters.tall; add([pl(m, w, h, 0, 2.6, -9.2, -Math.PI / 2), pl(m, w, h, .1, 2.6, -9.2, Math.PI / 2), (() => { const f = new T.Mesh(new T.BoxGeometry(.16, h + .5, w + .3), dark); f.position.set(.05, 2.6, -9.2); return f; })()], 74); }
    { const [m, w, h] = posters.tall; add([pl(m, w, h, 0, 2.6, -9.2, -Math.PI / 2), pl(m, w, h, .1, 2.6, -9.2, Math.PI / 2), (() => { const f = new T.Mesh(new T.BoxGeometry(.16, h + .5, w + .3), dark); f.position.set(.05, 2.6, -9.2); return f; })()], 176); }
    { const [m, w, h] = posters.wide; add([pl(m, w, h, 0, 24.4, -15.4), (() => { const f = new T.Mesh(new T.BoxGeometry(w + .5, h + .5, .8), dark); f.position.set(0, 24.4, -15.9); return f; })(), (() => { const f = new T.Mesh(new T.BoxGeometry(w * .7, 4, .3), dark); f.position.set(0, 20.4, -16.1); return f; })()], 104); }
    { const [m, w, h] = posters.banner; for (const x of [20, 140]) add([pl(m, w, h, 0, 6.4, -9.7, -Math.PI / 2), pl(m, w, h, .06, 6.4, -9.7, Math.PI / 2)], x + .9); }
    { const [m, w, h] = posters.box; const b = pl(m, w, h, 0, 11.9, 13.55); b.rotation.y = Math.PI; add([b, (() => { const f = new T.Mesh(new T.BoxGeometry(w + .3, h + .3, .5), dark); f.position.set(0, 11.9, 13.85); return f; })()], 150); }
    /* the rider's handle and the fal mark, as their own neon and lightboxes */
    { const mark = (q, cx, cy, hgt) => { if (img && img.naturalWidth) { const mw = img.naturalWidth * .39, mh = img.naturalHeight, k = hgt / mh; q.drawImage(img, 0, 0, mw, mh, cx - mw * k / 2, cy - hgt / 2, mw * k, hgt); } }, live = [];
      const mkc = (w, h, draw, k) => { const cv = document.createElement('canvas'); cv.width = w; cv.height = h; const tx = new T.CanvasTexture(cv); tx.colorSpace = T.SRGBColorSpace; tx.anisotropy = QUAL.aniso; const d = () => { const q = cv.getContext('2d'); q.clearRect(0, 0, w, h); draw(q, w, h); tx.needsUpdate = true; }; d(); live.push(d); return new T.MeshBasicMaterial({ map: tx, color: hot(0xffffff, k || 1.5), transparent: true, alphaTest: .06, side: T.DoubleSide, depthWrite: false }); };
      if (img && !img.naturalWidth) img.addEventListener('load', () => live.forEach(f => f()));
      /* 1. vertical blade: @hubie stacked, magenta tube frame */
      { const m = mkc(320, 1100, (q, w, h) => { q.fillStyle = '#07080c'; q.beginPath(); q.roundRect(24, 24, w - 48, h - 48, 40); q.fill(); tube(q, '#ff2d6f', 12, p2 => { p2.roundRect(36, 36, w - 72, h - 72, 30); }); [...'@hubie'].forEach((c, i2) => txt(q, c, w / 2, 150 + i2 * 160, 150, i2 ? '#ffffff' : '#19e3ff', 220)); }); add([pl(m, 1.7, 5.85, 0, 8.4, -12.3, -Math.PI / 2), pl(m, 1.7, 5.85, .08, 8.4, -12.3, Math.PI / 2), (() => { const a2 = new T.Mesh(new T.BoxGeometry(.14, .14, 3.2), dark); a2.position.set(0, 11.5, -13.6); return a2; })()], 66); }
      /* 2. speech-bubble neon on a frontage */
      { const m = mkc(1024, 512, (q, w, h) => { const path = p2 => { p2.roundRect(40, 40, w - 80, h - 150, 90); p2.moveTo(260, h - 110); p2.lineTo(200, h - 30); p2.lineTo(360, h - 110); }; tube(q, '#19e3ff', 14, path); txt(q, '@hubie', w / 2, 200, 210, '#ffd23f', 820); txt(q, 'ON  X', w / 2, 340, 56, '#19e3ff'); }); const s = pl(m, 7.6, 3.8, 0, 11.2, -15.2, 0, -.04); add(s, 154); flick.push({ m: s.material, ph: 5, sp: 2.2 }); add(pl(m, 6.4, 3.2, 0, 7.6, 15.6, Math.PI, .03), 96); }
      /* 3. dot-matrix ticker box over the pavement */
      { const m = mkc(1024, 192, (q, w, h) => { q.fillStyle = '#060608'; q.fillRect(0, 0, w, h); q.fillStyle = '#ff8a14'; q.font = '700 120px "IBM Plex Mono",monospace'; q.textAlign = 'center'; q.textBaseline = 'middle'; q.fillText('>> @hubie <<', w / 2, h / 2 + 6); q.globalCompositeOperation = 'destination-in'; for (let y = 0; y < h; y += 8) for (let x = 0; x < w; x += 8) { q.fillStyle = '#000'; q.beginPath(); q.arc(x + 4, y + 4, 2.8, 0, 7); q.fill(); } q.globalCompositeOperation = 'destination-over'; q.fillStyle = '#060608'; q.fillRect(0, 0, w, h); q.globalCompositeOperation = 'source-over'; q.strokeStyle = '#3a2208'; q.lineWidth = 8; q.strokeRect(4, 4, w - 8, h - 8); }, 1.7); add([pl(m, 8, 1.5, 0, 4.9, -14.9), (() => { const b = new T.Mesh(new T.BoxGeometry(8.2, 1.7, .5), dark); b.position.set(0, 4.9, -15.2); return b; })()], 222); }
      /* 4. fal roundel in a neon ring, on a tower */
      { const m = mkc(768, 768, (q, w, h) => { q.fillStyle = '#0b1220'; q.beginPath(); q.arc(w / 2, h / 2, 330, 0, 7); q.fill(); tube(q, '#5a9be8', 18, p2 => { p2.arc(w / 2, h / 2, 340, 0, 7); }); tube(q, '#ffffff', 6, p2 => { p2.arc(w / 2, h / 2, 300, 0, 7); }); mark(q, w / 2, h / 2, 360); }, 1.6); add(pl(m, 7.5, 7.5, 0, 21, -15.3), 44); add(pl(m, 6, 6, 0, 13.5, 13.6, Math.PI), 196); }
      /* 5. vertical fal banner sign with the wordmark */
      { const m = mkc(320, 1024, (q, w, h) => { q.fillStyle = '#1f5fd0'; q.beginPath(); q.roundRect(20, 20, w - 40, h - 40, 24); q.fill(); q.strokeStyle = '#d6ebfb'; q.lineWidth = 8; q.beginPath(); q.roundRect(34, 34, w - 68, h - 68, 16); q.stroke(); mark(q, w / 2, 190, 200); if (img && img.naturalWidth) { const wm = img.naturalWidth * .61, mh = img.naturalHeight; q.save(); q.translate(w / 2, 640); q.rotate(Math.PI / 2); const k = 170 / mh; q.drawImage(img, img.naturalWidth * .39, 0, wm, mh, -wm * k / 2, -85, wm * k, 170); q.restore(); } }, 1.35); add([pl(m, 1.9, 6.1, 0, 9.5, -12.3, -Math.PI / 2), pl(m, 1.9, 6.1, .08, 9.5, -12.3, Math.PI / 2), (() => { const a2 = new T.Mesh(new T.BoxGeometry(.14, .14, 3.2), dark); a2.position.set(0, 12.7, -13.6); return a2; })()], 112); add([pl(m, 1.9, 6.1, 0, 9.5, 12.3, -Math.PI / 2), pl(m, 1.9, 6.1, .08, 9.5, 12.3, Math.PI / 2), (() => { const a2 = new T.Mesh(new T.BoxGeometry(.14, .14, 3.2), dark); a2.position.set(0, 12.7, 13.6); return a2; })()], 128); /* on a bracket off the right-hand frontage, well clear of both overpasses */ }
      /* 6. rooftop fal logo in open white tube letters */
      { const m = mkc(1024, 420, (q, w, h) => { q.shadowColor = '#9fd0ff'; q.shadowBlur = 30; if (img && img.naturalWidth) { const k = 300 / img.naturalHeight, lw = img.naturalWidth * k; q.drawImage(img, w / 2 - lw / 2, 60, lw, 300); q.drawImage(img, w / 2 - lw / 2, 60, lw, 300); } }, 1.8); add([pl(m, 12, 4.9, 0, 30.5, -15.6), (() => { const f = new T.Mesh(new T.BoxGeometry(10, 2.4, .25), dark); f.position.set(0, 27.4, -15.9); return f; })()], 184); }
      /* 7. kerbside ad totems at head height, lit both sides */
      { const m = mkc(384, 720, (q, w, h) => { q.fillStyle = '#0a0b10'; q.fillRect(0, 0, w, h); q.fillStyle = '#f1ece6'; q.fillRect(18, 18, w - 36, h - 36); q.fillStyle = '#0a0b10'; q.fillRect(30, 30, w - 60, h - 60); q.save(); q.translate(w / 2, h / 2 - 20); q.rotate(-Math.PI / 2); txt(q, '@hubie', 0, 0, 190, '#19e3ff', 520); q.restore(); txt(q, 'ON X', w / 2, h - 80, 54, '#ff2d6f'); }, 1.6); for (const x of [96]) add([pl(m, 1.25, 2.35, 0, 1.55, -8.5, -Math.PI / 2), pl(m, 1.25, 2.35, .16, 1.55, -8.5, Math.PI / 2), (() => { const b = new T.Mesh(new T.BoxGeometry(.14, 2.75, 1.35), dark); b.position.set(.08, 1.4, -8.5); return b; })()], x); for (const x of [168]) add([pl(m, 1.25, 2.35, 0, 1.55, 15.5, -Math.PI / 2), pl(m, 1.25, 2.35, .16, 1.55, 15.5, Math.PI / 2), (() => { const b = new T.Mesh(new T.BoxGeometry(.14, 2.75, 1.35), dark); b.position.set(.08, 1.4, 15.5); return b; })()], x); }
      /* 8. a long shop awning strip just above the pavement */
      { const m = mkc(2048, 256, (q, w, h) => { q.fillStyle = '#c81e2a'; q.fillRect(0, 0, w, h); q.fillStyle = '#f1ece6'; q.fillRect(0, 0, w, 14); q.fillRect(0, h - 14, w, 14); for (let k = 0; k < 2; k++) { txt(q, '@hubie', 512 + k * 1024, h / 2 + 4, 170, '#ffffff', 520); if (k < 1) { q.fillStyle = '#ffd23f'; q.beginPath(); q.arc(1024, h / 2, 16, 0, 7); q.fill(); } } }, 1.5); add([pl(m, 13, 1.6, 0, 2.9, -14.75), (() => { const b = new T.Mesh(new T.BoxGeometry(13.2, 1.7, .5), dark); b.position.set(0, 2.9, -15.05); return b; })()], 132); add([pl(m, 13, 1.6, 0, 2.9, -14.75)], 18); { const md = mkc(2048, 256, (q, w, h) => { q.fillStyle = '#07080c'; q.fillRect(0, 0, w, h); q.fillStyle = 'rgba(241,236,230,.35)'; q.fillRect(0, 0, w, 6); q.fillRect(0, h - 6, w, 6); q.font = `800 150px ${KF}`; q.textAlign = 'center'; q.textBaseline = 'middle'; for (let k = 0; k < 2; k++) { q.fillStyle = 'rgba(241,236,230,.78)'; q.fillText('@hubie', 512 + k * 1024, h / 2 + 4, 520); if (k < 1) { q.fillStyle = 'rgba(25,227,255,.7)'; q.beginPath(); q.arc(1024, h / 2, 10, 0, 7); q.fill(); } } }, .9); /* the right-hand strips are quiet: off-white on black, no glow */
        for (const x of [76, 200]) add([pl(md, 13, 1.6, 0, 3.2, 15.7, Math.PI), (() => { const b = new T.Mesh(new T.BoxGeometry(13.2, 1.7, .4), dark); b.position.set(0, 3.2, 15.95); return b; })()], x); } }
    }
  }
  /* haze: two curtains of lit mist across the far road, thick at street level and gone by the rooftops, plus the same behind */
  { const hz = ctex(8, 256, (q) => { const gr = q.createLinearGradient(0, 0, 0, 256); gr.addColorStop(0, 'rgba(255,255,255,0)'); gr.addColorStop(.45, 'rgba(255,255,255,.2)'); gr.addColorStop(.8, 'rgba(255,255,255,.7)'); gr.addColorStop(1, 'rgba(255,255,255,1)'); q.fillStyle = gr; q.fillRect(0, 0, 8, 256); });
    for (const [x, a, c] of [[120, .2, 0x5a2a58], [185, .42, 0x6a3058], [232, .7, 0x7a3a5a], [-110, .4, 0x4a2450]]) { const m = new T.Mesh(new T.PlaneGeometry(420, 70), new T.MeshBasicMaterial({ map: hz, color: c, transparent: true, opacity: a, depthWrite: false, fog: false, side: T.DoubleSide })); m.rotation.y = -Math.PI / 2; m.position.set(x, 35, 0); m.renderOrder = 4; city.add(m); } }
  /* the rider's own sign */
  { const tx = ctex(1024, 384, (q, w, h) => { q.fillStyle = '#05060a'; q.fillRect(0, 0, w, h); q.strokeStyle = '#f1ece6'; q.lineWidth = 10; q.shadowColor = '#9fd0ff'; q.shadowBlur = 26; q.strokeRect(22, 22, w - 44, h - 44); q.fillStyle = '#ffffff'; q.textAlign = 'center'; q.textBaseline = 'middle'; q.font = '700 210px "Barlow Condensed","Arial Narrow",sans-serif'; q.fillText('@hubie', w / 2, 158); q.shadowBlur = 10; q.font = '500 54px "IBM Plex Mono",monospace'; q.fillStyle = '#9fd0ff'; q.fillText('FOLLOW ON X', w / 2, 306); });
    const g = new T.Group(), m = new T.Mesh(new T.PlaneGeometry(12, 4.5), new T.MeshBasicMaterial({ map: tx, color: hot(0xffffff, 1.5) })), back = new T.Mesh(new T.BoxGeometry(12.4, 4.9, 1.2), dark), legs = new T.Mesh(new T.BoxGeometry(9, 5, .3), dark); m.position.set(0, 20.6, -15.0); back.position.set(0, 20.6, -15.65); legs.position.set(0, 16, -15.8); g.add(m, back, legs); const flk = m.material; flick.push({ m: flk, ph: 2, sp: 3 }); city.add(g); scroll.push({ o: g, x: 196 }); }
  /* road surface, kerbs and traffic */
  const N = MAPS.night;
  addRoad(N, 14.6, 0, [[-7, 'solid'], [-2.35, 'dash'], [2.35, 'dash'], [7, 'solid']], 3);
  addRoad(N, 6.8, 11.6, [[8.5, 'solid'], [11.6, 'dash'], [14.7, 'solid']].map(([z, k]) => [z - 11.6, k]), 8);
  const pave = ctex(512, 512, (g) => { g.scale(2, 2); const r2 = rng(4); g.fillStyle = '#2a2b30'; g.fillRect(0, 0, 256, 256); for (let y = 0; y < 256; y += 32) for (let x = 0; x < 256; x += 64) { g.fillStyle = `rgba(${r2() < .5 ? '255,255,255' : '0,0,0'},${r2() * .06})`; g.fillRect(x + (y / 32 % 2) * 32, y, 64, 32); } g.strokeStyle = 'rgba(0,0,0,.5)'; for (let y = 0; y <= 256; y += 32) { g.beginPath(); g.moveTo(0, y); g.lineTo(256, y); g.stroke(); for (let x = (y / 32 % 2) * 32; x <= 256; x += 64) { g.beginPath(); g.moveTo(x, y); g.lineTo(x, y + 32); g.stroke(); } } }, true);
  pave.repeat.set(320 / 4, 2); const walk = new T.Mesh(new T.PlaneGeometry(320, 7.6), new T.MeshStandardMaterial({ map: pave, roughness: .8 })); walk.rotation.x = -Math.PI / 2; walk.position.set(0, .16, -11.7); city.add(walk); N.tex.push({ t: pave, len: 4, ax: 'x', sign: 1 });
  const kerb = new T.Mesh(new T.BoxGeometry(320, .18, .3), new T.MeshStandardMaterial({ color: 0x6a6c70, roughness: .8 })); kerb.position.set(0, .09, -7.95); city.add(kerb);
  traffic(N, [['wedge', 4.7, 23, 12], ['van', 4.7, 27, 96], ['lift', 4.7, 30, 170], ['van', -4.7, 26, 130], ['truck', 10.1, -24, 40], ['sedan', 13.1, -31, 120], ['hatch', 10.1, -27, 200], ['sedan', 13.1, -29, 20], ['hatch', 0, 21, 70], ['coupe', 0, 24, 165], ['adtruck', 4.7, 19, 205], ['adbus', -4.7, 20, 58], ['race1', 0, 34, 110], ['race2', 4.7, 36, 150], ['race3', -4.7, 38, 225], ['kei', -4.7, 22, 15, 0x7fe0c0], ['kei', 10.1, -25, 90, 0xffc21a], ['rally', 0, 30, 190, 0x2458e6], ['rally', 13.1, -33, 170, 0xe02a30], ['kaido', 4.7, 32, 60, 0x8a4cff], ['kaido', 10.1, -28, 240, 0xff6e1c]]);
}
/* ---------- generated city dressing: photographic facades, sign sculptures and tower cranes, fetched after start and swapped in ---------- */
const CITYM = {};
function propsLoad() { const s = document.createElement('script'); s.src = 'props.js'; s.onload = () => { try { const b64 = x => { const bs = atob(x), u8 = new Uint8Array(bs.length); for (let i = 0; i < bs.length; i++) u8[i] = bs.charCodeAt(i); return u8; };
    const texOf = (j, rep) => { const tx = new T.Texture(), im = new Image(); im.onload = () => { tx.image = im; tx.needsUpdate = true; }; im.src = 'data:image/jpeg;base64,' + j; tx.colorSpace = T.SRGBColorSpace; tx.anisotropy = QUAL.aniso; if (rep) tx.wrapS = tx.wrapT = T.RepeatWrapping; else tx.flipY = false; return tx; };
    const TX = window.CITY_TEX; if (TX && CITYM.facades) { [TX.tex1, TX.tex2, TX.tex3].forEach((j, i) => { const m = CITYM.facades[i]; m.map = texOf(j, true); m.color.copy(hot(0xffffff, 1.15)); m.needsUpdate = true; }); if (CITYM.mega) { const mt = texOf(TX.tex2, true); mt.repeat.set(.5, .5); CITYM.mega.map = mt; CITYM.mega.color.copy(hot(0xffffff, .7)); CITYM.mega.needsUpdate = true; } }
    const PM = window.PROP_MESH, mk = (k, glow) => { const c = PM[k], q = new Int16Array(b64(c.p).buffer), pos = new Float32Array(q.length); for (let i = 0; i < q.length; i++) pos[i] = q[i] / 32767 * c.s; const geo = new T.BufferGeometry(); geo.setAttribute('position', new T.BufferAttribute(pos, 3)); geo.setAttribute('uv', new T.BufferAttribute(new Uint16Array(b64(c.u).buffer), 2, true)); const ib = b64(c.i).buffer; geo.setIndex(new T.BufferAttribute(c.i32 ? new Uint32Array(ib) : new Uint16Array(ib), 1)); geo.computeVertexNormals(); const tx = texOf(c.j, false); return () => new T.Mesh(geo, new T.MeshStandardMaterial({ map: tx, emissiveMap: tx, emissive: 0xffffff, emissiveIntensity: glow, roughness: .45, metalness: .1 })); };
    const put = (mesh, x, y, z, ry, extra) => { const g = new T.Group(); mesh.position.set(0, y, z); mesh.rotation.y = ry || 0; g.add(mesh); if (extra) extra(g); city.add(g); scroll.push({ o: g, x }); return g; };
    const dark2 = new T.MeshBasicMaterial({ color: 0x07080d }), spill = (c, z) => g => { const m = new T.Mesh(new T.PlaneGeometry(12, 9), new T.MeshBasicMaterial({ map: glowTex, color: c, transparent: true, opacity: .22, blending: T.AdditiveBlending, depthWrite: false })); m.rotation.x = -Math.PI / 2; m.position.set(0, .2, z); m.renderOrder = 3; g.add(m); const sh = new T.Mesh(new T.BoxGeometry(3.2, .3, 3), dark2); sh.position.set(0, 4.75, -14.6); g.add(sh); };
    /* extra colourways: the same sculptures with their paint shifted pixel by pixel (white cat to gold, blue fish to pink, red bowl to blue) */
    const reTex = (j, fn) => { const tx = new T.Texture(); tx.colorSpace = T.SRGBColorSpace; tx.anisotropy = QUAL.aniso; tx.flipY = false; const im = new Image(); im.onload = () => { const cv = document.createElement('canvas'); cv.width = im.naturalWidth; cv.height = im.naturalHeight; const q = cv.getContext('2d'); q.drawImage(im, 0, 0); const d = q.getImageData(0, 0, cv.width, cv.height), a = d.data, c = new T.Color(), hsl = {}; for (let i = 0; i < a.length; i += 4) { c.setRGB(a[i] / 255, a[i + 1] / 255, a[i + 2] / 255).getHSL(hsl); if (fn(hsl)) { c.setHSL(hsl.h, hsl.s, hsl.l); a[i] = c.r * 255; a[i + 1] = c.g * 255; a[i + 2] = c.b * 255; } } q.putImageData(d, 0, 0); tx.image = cv; tx.needsUpdate = true; }; im.src = 'data:image/jpeg;base64,' + j; return tx; };
    const alt = (base, k, fn) => { const tx = reTex(PM[k].j, fn); return () => { const m = base(); m.material.map = m.material.emissiveMap = tx; return m; }; };
    const neko = mk('neko', .75), ramen = mk('ramen', .7), fugu = mk('fugu', 1.0), crane = mk('crane', .16);
    const nekoGold = alt(neko, 'neko', o => { if (o.s < .3 && o.l > .35) { o.h = .125; o.s = .85; o.l *= .62; return 1; } }), nekoBlack = alt(neko, 'neko', o => { if (o.s < .3 && o.l > .35) { o.l = .05 + (1 - o.l) * .5; o.s = .1; o.h = .65; return 1; } }), fuguPink = alt(fugu, 'fugu', o => { if (o.h > .45 && o.h < .78 && o.s > .15) { o.h = .91; o.s = Math.min(1, o.s * 1.15); return 1; } }), ramenBlue = alt(ramen, 'ramen', o => { if ((o.h < .06 || o.h > .93) && o.s > .35) { o.h = .6; return 1; } });
    put(neko(), 34, 4.9, -13.6, .25, spill(0xffe2a0, -10.4)); put(ramen(), 124, 4.9, -13.5, .2, spill(0xff6a3a, -10.4)); put(nekoGold(), 206, 4.9, -13.6, -.2, spill(0xffc640, -10.4)); put(ramenBlue(), 12, 4.9, -13.5, -.15, spill(0x4a8cff, -10.4)); put(nekoBlack(), 92, 4.9, -13.6, .1, spill(0xbfd0ff, -10.4));
    put(fugu(), 78, 6.2, -11.6, .5, g => { const arm = new T.Mesh(new T.BoxGeometry(.2, .2, 4.4), dark2); arm.position.set(0, 9.75, -13.4); g.add(arm); }); put(fuguPink(), 168, 6.6, -11.6, .5, g => { const arm = new T.Mesh(new T.BoxGeometry(.2, .2, 4.4), dark2); arm.position.set(0, 10.15, -13.4); g.add(arm); });
    for (const [x, y, z, ry] of [[58, 24, -27, .6], [150, 30, -30, -.9], [104, 16, 31, 2.4], [212, 20, 33, .3]]) put(crane(), x, y, z, ry, g => { const b = new T.Mesh(new T.SphereGeometry(.7, 8, 6), new T.MeshBasicMaterial({ color: hot(0xff2020, 2) })); b.position.set(0, y + 34.5, z); g.add(b); beacons.push({ o: b, ph: x }); });
    window.PROP_MESH = window.CITY_TEX = null; BENDS.dirty = true; } catch (e) { console.warn('props', e); } }; document.head.appendChild(s); }
setTimeout(propsLoad, 4000);
const rails = [], cars = [], screens = [], streams = [], steam = [], bigSigns = [], MASTS = [];
/* the two masts nearest the bike carry real spot lights; the nearest one throws shadows, so the bike and the cars drag hard shadows across the road as they pass under */
const SHL = [0, 1].map(i => { const l = new T.SpotLight(0xe6eeff, 0, 34, 1.02, .55, 1.6); l.castShadow = i === 0; if (i === 0) { l.shadow.mapSize.set(small ? 1024 : 2048, small ? 1024 : 2048); l.shadow.camera.near = 2; l.shadow.camera.far = 30; l.shadow.bias = -.0006; l.shadow.normalBias = .02; } scene.add(l, l.target); return l; });
function updMasts() {
  const on = S.env === 'night' && S.map === 'night' && MASTS.length && S.mode !== 'blueprint' && S.mode !== 'chrome'; if (!on) { for (const l of SHL) l.intensity = 0; return; }
  const near = MASTS.map(m => ({ m, d: Math.abs(m.g.position.x + 1) })).sort((a, b) => a.d - b.d);
  for (let i = 0; i < 2; i++) { const q = near[i], l = SHL[i]; if (!q) { l.intensity = 0; continue; } l.position.set(q.m.g.position.x, q.m.H - .4, q.m.zc); l.target.position.set(q.m.g.position.x, 0, q.m.zc); l.target.updateMatrixWorld(); l.intensity = 55 * q.m.k * sstep(60, 34, q.d); }
}

/* sky: horizon glow and a far skyline, painted once */
const skyTex = null && ctex(2048, 1024, (g, w, h) => {
  const r = rng(3), gr = g.createLinearGradient(0, 0, 0, h);
  gr.addColorStop(0, '#020208'); gr.addColorStop(.3, '#07061a'); gr.addColorStop(.43, '#1c0d33'); gr.addColorStop(.485, '#6a2450'); gr.addColorStop(.5, '#b04a62'); gr.addColorStop(.52, '#120a1c'); gr.addColorStop(1, '#020208');
  g.fillStyle = gr; g.fillRect(0, 0, w, h);
  for (let i = 0; i < 5; i++) { const x = r() * w, rad = 180 + r() * 220, rg = g.createRadialGradient(x, h * .5, 0, x, h * .5, rad); rg.addColorStop(0, i % 2 ? 'rgba(40,200,230,.32)' : 'rgba(255,90,150,.3)'); rg.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = rg; g.fillRect(x - rad, h * .5 - rad * .5, rad * 2, rad * .5); }
  for (let i = 0; i < 260; i++) { g.fillStyle = `rgba(200,210,255,${.1 + r() * .35})`; g.fillRect(r() * w, r() * h * .4, 1.5, 1.5); }
  for (let x = 0; x < w;) { const bw = 6 + r() * 26, bh = 6 + r() * r() * 90; g.fillStyle = '#0a0916'; g.fillRect(x, h * .5 - bh, bw, bh + 4); for (let k = 0; k < bh * bw / 60; k++) { g.fillStyle = ['rgba(255,214,150,.8)', 'rgba(150,220,255,.8)', 'rgba(255,90,150,.8)'][(r() * 3) | 0]; g.fillRect(x + 1 + r() * (bw - 3), h * .5 - r() * bh, 1.6, 1.6); } x += bw + r() * 4; }
});
const skyDome = night.children.find(c => c.isMesh && c.geometry && c.geometry.type === 'SphereGeometry');
/* ---------- sky: drawn per pixel in a shader so horizons stay sharp at any zoom ---------- */
const skyMat = new T.ShaderMaterial({
  side: T.BackSide, depthWrite: false, fog: false,
  uniforms: { c0: { value: new T.Color() }, c1: { value: new T.Color() }, c2: { value: new T.Color() }, c3: { value: new T.Color() }, c4: { value: new T.Color() }, stops: { value: new T.Vector4(.03, .15, .4, 1) }, below: { value: new T.Color() }, mirrorK: { value: 0 },
    sunDir: { value: V(0, 1, 0) }, sunCol: { value: new T.Color() }, sun: { value: V(0, 0, 0) }, r1c: { value: new T.Color() }, r2c: { value: new T.Color() }, ridge: { value: new T.Vector4() }, fx: { value: new T.Vector4() }, ext: { value: new T.Vector2() }, hazeA: { value: new T.Color() }, hazeB: { value: new T.Color() }, cloudCol: { value: new T.Color() }, time: { value: 0 } },
  vertexShader: 'varying vec3 vDir;void main(){vDir=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
  fragmentShader: `precision highp float;varying vec3 vDir;uniform vec3 c0,c1,c2,c3,c4,below,sunDir,sunCol,sun,r1c,r2c,hazeA,hazeB,cloudCol;uniform vec4 stops,ridge,fx;uniform vec2 ext;uniform float mirrorK,time;
float hash(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y);}
float fbm(vec2 p){float v=0.,a=.5;for(int i=0;i<5;i++){v+=a*noise(p);p=p*2.03+7.1;a*=.5;}return v;}
vec3 skyAt(vec3 d){float e=max(d.y,0.);float a=atan(d.z,d.x);vec2 cs=vec2(cos(a),sin(a));
vec3 col=mix(c0,c1,smoothstep(0.,stops.x,e));col=mix(col,c2,smoothstep(stops.x,stops.y,e));col=mix(col,c3,smoothstep(stops.y,stops.z,e));col=mix(col,c4,smoothstep(stops.z,stops.w,e));
float hz=exp(-e*16.);col+=hz*(hazeA*smoothstep(.35,.75,fbm(cs*1.7+2.))+hazeB*smoothstep(.4,.8,fbm(cs*1.7+9.)));
if(fx.z>0.){col+=fx.z*(vec3(.5,.1,.65)*smoothstep(.5,.9,fbm(d.xz/(e+.4)*1.4+3.))+vec3(.08,.25,.75)*smoothstep(.5,.92,fbm(d.zy*2.1+9.))+vec3(.7,.15,.4)*smoothstep(.6,.95,fbm(d.xy*1.7+21.))*.6);}
if(fx.x>0.){vec3 q=d*190.;vec3 id=floor(q);vec3 f=fract(q)-.5;float h=hash(id.xy+id.z*17.31);float s=step(1.-fx.x*.02,h)*smoothstep(.2,0.,length(f));col+=s*(.55+.45*sin(time*1.7+h*60.))*vec3(.85,.92,1.)*smoothstep(.0,.1,e);}
if(fx.w>0.){float cl=smoothstep(.52,.78,fbm(vec2(a*2.6,e*34.)+4.))*smoothstep(.02,.12,e)*smoothstep(.5,.2,e);col=mix(col,cloudCol,cl*fx.w);}
if(sun.x>0.){float ang=acos(clamp(dot(d,sunDir),-1.,1.));float disc=1.-smoothstep(sun.x-.0018,sun.x+.0018,ang);float y=(d.y-sunDir.y)/sun.x;if(sun.z>0.)disc*=mix(1.,step(.38,fract(y*sun.z)),step(y,.12));col+=sunCol*sun.y*exp(-ang*ang/(sun.x*sun.x*22.));col=mix(col,mix(sunCol,vec3(1.),clamp(y*.5+.5,0.,1.)*.6)*1.25,disc);}
if(ridge.y>0.){float h1=ridge.x+ridge.y*fbm(cs*3.1+1.7);col=mix(col,mix(r1c,c0,.25*smoothstep(h1,0.,e)),1.-smoothstep(h1-.0012,h1+.0012,e));}
if(ridge.w>0.){float h2=ridge.z+ridge.w*fbm(cs*6.3+8.3);col=mix(col,r2c,1.-smoothstep(h2-.0012,h2+.0012,e));}
if(ext.y>0.){for(int i=0;i<4;i++){float fi=float(i);float da=a-(fi*1.7+.4);da=atan(sin(da),cos(da));float th=.85*sin(time*(.22+.06*fi)+fi*2.1);vec2 dir=vec2(sin(th),cos(th));vec2 p=vec2(da,e);float al=dot(p,dir);float pe=abs(p.x*dir.y-p.y*dir.x);float w=.01+al*.04;col+=ext.y*vec3(.5,.72,1.)*smoothstep(w,0.,pe)*step(0.,al)*exp(-al*2.4)*.45;}}
if(ext.x>0.){float n=30.;float x=(a/6.2831853+.5)*n;float id=floor(x);float fxx=fract(x);float h0=hash(vec2(id,91.));float pres=step(.3,h0);float Hh=(.15+.33*hash(vec2(id,17.)))*ext.x;float w=.2+.2*hash(vec2(id,5.));float cx=abs(fxx-.5)/w;float prof=e<Hh*.58?1.:(e<Hh*.84?.68:.4);float inside=pres*step(cx,prof)*step(e,Hh);
vec2 wuv=vec2(fxx*70.,e*560.);vec2 wid=floor(wuv);float lit=step(.8,hash(wid+id*7.3))*step(.3,fract(wuv.x))*step(.3,fract(wuv.y));float band=step(.965,hash(vec2(floor(e*70.),id)))*.5;
vec3 body=mix(c0*.26,vec3(.016,.016,.04),smoothstep(0.,.22,e));vec3 wc=mix(vec3(1.,.7,.38),vec3(.6,.85,1.),step(.72,hash(wid.yx+id)));
col=mix(col,body+(lit*.4+band*.3)*wc*smoothstep(0.,.07,e),inside);
float bd=length(vec2((fxx-.5)*6.2831853/n,e-Hh));col+=pres*vec3(1.,.1,.07)*smoothstep(.0055,0.,bd)*step(.5,fract(time*.55+h0*3.))*2.2;}
if(fx.y>0.){for(int L=0;L<2;L++){float l=float(L);float n=mix(210.,380.,l);float x=(a/6.2831853+.5)*n;float id=floor(x);float fxx=fract(x);float hh=(.012+.1*pow(hash(vec2(id,l*7.+1.)),2.4))*(1.-.4*l);float inside=step(e,hh)*step(.05,fxx)*step(fxx,.95);vec2 wuv=vec2(fxx*5.,e*820.);vec2 wid=floor(wuv);float lit=step(.74,hash(wid+id*3.17+l*11.))*step(.22,fract(wuv.x))*step(fract(wuv.x),.78)*step(.28,fract(wuv.y))*step(fract(wuv.y),.8);vec3 wc=mix(vec3(1.,.8,.5),mix(vec3(.5,.85,1.),vec3(1.,.35,.6),step(.85,hash(wid.yx+id+3.))),step(.55,hash(wid.yx+id)));col=mix(col,mix(vec3(.03,.026,.065),vec3(.014,.012,.03),l)+lit*wc*.75,inside);}}
return col;}
void main(){vec3 d=normalize(vDir);vec3 up=skyAt(vec3(d.x,abs(d.y),d.z));vec3 dn=mix(below,up*mix(vec3(1.),below*1.6,.35),mirrorK);gl_FragColor=vec4(mix(dn,up,smoothstep(-.0012,.0012,d.y)),1.);}`
});
const SKY = {
  night: { g: [0xd9603a, 0x6e2630, 0x1b0f26, 0x06081a, 0x020208], s: [.028, .11, .4, 1], below: 0x06040a, fx: [.35, 1, 0, 0], ext: [1, 1], haze: [0x4a2408, 0x083a44] },
  forest: { g: [0x1c2c2e, 0x1c2c2e, 0x0f1e22, 0x081014, 0x04080b], s: [.04, .2, .5, 1], below: 0x1c2c2e, fx: [.2, 0, 0, 0], sun: [[-.35, .48, .8], 0xe8f2ff, .03, .3, 0], ridge: [.05, .11, 0x0b1513, .02, .06, 0x131f20] },
  rainbow: { g: [0x0c0420, 0x08031a, 0x05020f, 0x03010a, 0x03010a], s: [.05, .2, .5, 1], below: 0x04010a, mirror: .85, fx: [1.6, 0, 1, 0] },
  tunnel: { g: [0x0a0604, 0x0a0604, 0x0a0604, 0x0a0604, 0x0a0604], s: [.1, .2, .5, 1], below: 0x0a0604, fx: [0, 0, 0, 0] },
  coast: { g: [0xffd27a, 0xff8e4a, 0xd84a86, 0x4a2470, 0x140c36], s: [.03, .13, .4, 1], below: 0x2a1438, mirror: .8, fx: [.18, 0, 0, .5], cloud: 0xff9aa8, sun: [[0, .05, 1], 0xffc060, .075, .55, 5.5] },
  circuit: { g: [0xcfe8ff, 0x9fd0ff, 0x5aa8f0, 0x2f7fe0, 0x1e5fc8], s: [.05, .22, .55, 1], below: 0x3f9a3c, fx: [0, 0, 0, .85], cloud: 0xffffff, sun: [[.4, .7, -.5], 0xfff6d8, .035, .5, 0], ridge: [.02, .075, 0x57b455, .008, .035, 0x2f8a3a] },
  lava: { g: [0xff5a1a, 0x7a1a08, 0x2a0a08, 0x100608, 0x050305], s: [.04, .18, .5, 1], below: 0xff5a10, fx: [.2, 0, 0, .3], cloud: 0x3a100a, haze: [0x802000, 0x601000], ridge: [.04, .17, 0x0c0608, .014, .06, 0x1c0a08] },
  snow: { g: [0xbfd8f0, 0x7fa8d8, 0x34508a, 0x101c44, 0x060a20], s: [.04, .2, .55, 1], below: 0x8aa4c8, fx: [.8, 0, 0, .25], cloud: 0x9ab0d8, haze: [0x106850, 0x203a90], sun: [[.5, .5, .6], 0xf0f6ff, .028, .3, 0], ridge: [.03, .14, 0xa8bcd8, .012, .05, 0x5a7098] },
  salt: { g: [0xffe8cc, 0xeec4ac, 0x8fb0d4, 0x5a82b6, 0x213a68], s: [.05, .2, .5, 1], below: 0xe8c8b4, mirror: .9, fx: [0, 0, 0, .4], cloud: 0xffffff, sun: [[1, .035, .1], 0xfff6e0, .028, .9, 0], ridge: [.014, .045, 0x8494b4, .006, .024, 0x5c6c90] }
};
function applySky(name) {
  const k = SKY[name] || SKY.night, u = skyMat.uniforms;
  ['c0', 'c1', 'c2', 'c3', 'c4'].forEach((n, i) => u[n].value.setHex(k.g[i])); u.stops.value.fromArray(k.s); u.below.value.setHex(k.below); u.mirrorK.value = k.mirror || 0; u.fx.value.fromArray(k.fx); u.ext.value.fromArray(k.ext || [0, 0]);
  const h = k.haze || [0, 0]; u.hazeA.value.setHex(h[0]); u.hazeB.value.setHex(h[1]); u.cloudCol.value.setHex(k.cloud || 0xffffff);
  if (k.sun) { u.sunDir.value.fromArray(k.sun[0]).normalize(); u.sunCol.value.setHex(k.sun[1]); u.sun.value.set(k.sun[2], k.sun[3], k.sun[4]); } else u.sun.value.set(0, 0, 0);
  const r = k.ridge; if (r) { u.ridge.value.set(r[0], r[1], r[3], r[4]); u.r1c.value.setHex(r[2]); u.r2c.value.setHex(r[5]); } else u.ridge.value.set(0, 0, 0, 0);
  if (skyDome && skyDome.material !== skyMat) skyDome.material = skyMat;
}

/* ---------- maps ---------- */
const HARSH = .58;
const moon = stage.lights.moon, hemi = night.children.find(c => c.isHemisphereLight);
const lanes = night.children.find(c => c.isMesh && c.material && c.material.alphaMap);
const ground = stage.mirror || night.children.find(c => c.isMesh && c.geometry && c.geometry.type === 'PlaneGeometry' && c !== lanes);
const mirCol = ground && ground.material.uniforms && ground.material.uniforms.color ? ground.material.uniforms.color.value : null;
const DEF = { gx: ground ? ground.scale.x : 1, moonC: moon.color.getHex(), moonI: moon.intensity, moonP: moon.position.toArray(), hemiC: hemi ? hemi.color.getHex() : 0, hemiG: hemi ? hemi.groundColor.getHex() : 0, hemiI: hemi ? hemi.intensity : 0, mirC: mirCol ? mirCol.getHex() : 0, gy: ground ? ground.scale.y : 1 };
const grad = (g, w, h, stops) => { const gr = g.createLinearGradient(0, 0, 0, h); stops.forEach(([p, c]) => gr.addColorStop(p, c)); g.fillStyle = gr; g.fillRect(0, 0, w, h); };
const m4 = new T.Matrix4(), e4 = new T.Euler(), q4 = new T.Quaternion();
const mat4 = (x, y, z, sx, sy, sz, rx = 0, ry = 0, rz = 0) => new T.Matrix4().compose(V(x, y, z), q4.setFromEuler(e4.set(rx, ry, rz)), V(sx, sy, sz));
function inst(geo, mat, list) { const im = new T.InstancedMesh(geo, mat, list.length); list.forEach((m, i) => im.setMatrixAt(i, m)); im.frustumCulled = false; return im; }
function chunks(M, n, fn) { const r = rng(M.seed || 17); for (let i = 0; i < n; i++) { const g = new T.Group(); fn(g, r, i); M.group.add(g); M.scroll.push({ o: g, x: (i + .5) * G / n }); } }
function strip(M, tex, len, h, pos, rot, k, tile, sign) { tex.repeat.set(len / tile, 1); const m = new T.Mesh(new T.PlaneGeometry(len, h), new T.MeshBasicMaterial({ map: tex, color: hot(0xffffff, k), side: T.DoubleSide })); m.position.set(...pos); m.rotation.set(...rot); M.group.add(m); M.tex.push({ t: tex, len: tile, ax: 'x', sign: sign || 1 }); return m; }
const dashTex = (c, on) => ctex(64, 4, (g) => { g.fillStyle = '#000'; g.fillRect(0, 0, 64, 4); g.fillStyle = c; g.fillRect(0, 0, 64 * on, 4); }, true);
const flatTex = c => ctex(4, 4, (g) => { g.fillStyle = c; g.fillRect(0, 0, 4, 4); });
const MAPS = {
  night: { longY: 1.45, fog: [0x1f1328, .0155], bg: 0x06040a, sky: () => skyTex, bloom: [.3, .55], rain: true, lanes: false, base: true },
  forest: {
    longZ: -7, fog: [0x1c2c2e, .03], bg: 0x1c2c2e, bloom: [.34, .6], rain: true, lanes: false, moon: [0x9fc0ff, 1.7], hemi: [0x3a5a66, 0x0a0f0a, 1], seed: 21,
    sky: () => ctex(1024, 512, (g, w, h) => { grad(g, w, h, [[0, '#04080b'], [.36, '#0c191d'], [.5, '#1c2c2e'], [1, '#1c2c2e']]); const x = w * .32, y = h * .24, rg = g.createRadialGradient(x, y, 0, x, y, 90); rg.addColorStop(0, 'rgba(235,245,255,1)'); rg.addColorStop(.12, 'rgba(225,238,255,.95)'); rg.addColorStop(.14, 'rgba(150,190,230,.3)'); rg.addColorStop(1, 'rgba(120,170,220,0)'); g.fillStyle = rg; g.fillRect(x - 90, y - 90, 180, 180); }),
    build(M) {
      addRoad(M, 9.6, 0, [[-4.4, 'solid'], [4.4, 'solid']], 5);
      const bark = new T.MeshStandardMaterial({ color: 0x3a2318, roughness: 1 }), leaf = new T.MeshStandardMaterial({ color: 0x143422, roughness: 1 }), moss = new T.MeshStandardMaterial({ color: 0x111e14, roughness: 1 }), stone = new T.MeshStandardMaterial({ color: 0x74746c, roughness: .95 });
      const red = new T.MeshStandardMaterial({ color: 0xc8321e, roughness: .6, emissive: 0x5a1408 }), dark = new T.MeshBasicMaterial({ color: 0x0b0d0c }), glow = new T.MeshBasicMaterial({ color: hot(0xffb060, 1.7) }), paper = new T.MeshBasicMaterial({ color: hot(0xff5a28, 1.6) });
      const fly = new T.PointsMaterial({ size: .13, map: glowTex, color: hot(0xc8ff60, 2), blending: T.AdditiveBlending, transparent: true, depthWrite: false });
      for (const s of [1, -1]) { const p = new T.Mesh(new T.PlaneGeometry(640, 300), moss); p.rotation.x = -Math.PI / 2; p.position.set(0, .03, s * 155.6); M.group.add(p); }
      const tg = new T.CylinderGeometry(.42, .6, 1, 7), cg = new T.ConeGeometry(1, 1, 7), box = new T.BoxGeometry(1, 1, 1);
      chunks(M, 8, (g, r, i) => {
        const tm = [], cm = [];
        for (let k = 0; k < 24; k++) { const s = r() < .5 ? 1 : -1, z = s * (7.6 + r() * r() * 40), x = (r() - .5) * 30, h = 24 + r() * 18, rad = .8 + r() * .9; tm.push(mat4(x, h / 2, z, rad, h, rad)); for (let j = 0; j < 3; j++) { const cr = 3.6 + r() * 2.2 - j * .8; cm.push(mat4(x, h * (.56 + .16 * j), z, cr, 10, cr)); } }
        g.add(inst(tg, bark, tm), inst(cg, leaf, cm));
        const s = i % 2 ? 1 : -1, L = new T.Group(); L.position.set(-6, 0, s * 6.3);
        [[.56, .28, .56, .14, stone], [.2, 1.1, .2, .83, stone], [.5, .12, .5, 1.44, stone], [.4, .36, .4, 1.68, glow], [.74, .14, .74, 1.93, stone]].forEach(([a, b, c, y, m]) => { const o = new T.Mesh(box, m); o.scale.set(a, b, c); o.position.y = y; L.add(o); });
        if (i % 3 === 0) { const pl = new T.PointLight(0xffa050, 26, 15, 2); pl.position.y = 1.9; L.add(pl); } g.add(L);
        const pts = new Float32Array(42); for (let k = 0; k < 14; k++) { pts[k * 3] = (r() - .5) * 30; pts[k * 3 + 1] = .4 + r() * 2.8; pts[k * 3 + 2] = (r() < .5 ? 1 : -1) * (5.8 + r() * 9); } const pg = new T.BufferGeometry(); pg.setAttribute('position', new T.BufferAttribute(pts, 3)); const P = new T.Points(pg, fly); P.frustumCulled = false; g.add(P);
        if (i === 2 || i === 6) { g.userData.sfx = 'torii'; g.userData.sx = 6; for (const z of [-5.3, 5.3]) { const p = new T.Mesh(new T.CylinderGeometry(.26, .3, 7, 10), red); p.position.set(6, 3.5, z); g.add(p); } [[.6, .46, 13.2, 7.05, red], [.74, .14, 13.9, 7.35, dark], [.36, .36, 11.4, 5.85, red]].forEach(([a, b, c, y, m]) => { const o = new T.Mesh(box, m); o.scale.set(a, b, c); o.position.set(6, y, 0); g.add(o); }); }
        if (i === 4) for (let k = 0; k < 11; k++) { const o = new T.Mesh(new T.SphereGeometry(.26, 10, 8), paper); o.scale.y = 1.3; o.position.set(-12 + k * 2.4, 3.3 - Math.sin(k / 10 * Math.PI) * .45, -6.1); g.add(o); }
      });
    }
  },
  rainbow: {
    longZ: -9.5, fog: [0x06020f, .0042], bg: 0x04010a, bloom: [.42, .6], rain: false, lanes: false, mirror: [11, 0x9090b0], moon: [0xd8c8ff, 1.4], hemi: [0xff70d0, 0x3060ff, 1.3], seed: 5,
    sky: () => ctex(2048, 1024, (g, w, h) => { const r = rng(12); g.fillStyle = '#03010a'; g.fillRect(0, 0, w, h); for (let i = 0; i < 9; i++) { const x = r() * w, y = h * (.15 + r() * .7), rad = 160 + r() * 260, rg = g.createRadialGradient(x, y, 0, x, y, rad); rg.addColorStop(0, ['rgba(160,40,200,.3)', 'rgba(30,90,220,.28)', 'rgba(230,60,140,.22)'][i % 3]); rg.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = rg; g.fillRect(x - rad, y - rad, rad * 2, rad * 2); } for (let i = 0; i < 1500; i++) { const s = r() < .06 ? 2.4 : 1.2; g.fillStyle = `rgba(${200 + r() * 55 | 0},${200 + r() * 55 | 0},255,${.3 + r() * .7})`; g.fillRect(r() * w, r() * h, s, s); } }),
    build(M) {
      const C = ['#ff2a4f', '#ff8a1a', '#ffe02a', '#3ee06a', '#22c8ff', '#4a5cff', '#b44aff'];
      const st = ctex(128, 256, (g, w, h) => { C.forEach((c, i) => { g.fillStyle = c; g.fillRect(0, i * h / 7, w, h / 7 + 1); }); g.fillStyle = 'rgba(255,255,255,.3)'; g.fillRect(0, 0, 10, h); g.fillStyle = 'rgba(0,0,0,.16)'; g.fillRect(64, 0, 64, h); }, true); st.repeat.set(160, 1);
      const road = new T.Mesh(new T.PlaneGeometry(640, 11), new T.MeshBasicMaterial({ map: st, transparent: true, opacity: .6, depthWrite: false, color: hot(0xffffff, 1.1) })); road.rotation.x = -Math.PI / 2; road.position.y = .02; road.renderOrder = 1; M.group.add(road); M.tex.push({ t: st, len: 4, ax: 'x', sign: 1 });
      const rt = () => ctex(256, 4, (g) => { C.forEach((c, i) => { g.fillStyle = c; g.fillRect(i * 256 / 7, 0, 256 / 7 - 6, 4); }); }, true);
      for (const z of [-5.7, 5.7]) strip(M, rt(), 320, .22, [0, .4, z], [0, 0, 0], 1.6, 14);
      C.concat(C[0]).forEach((c, i) => { const g = new T.Group(), o = new T.Mesh(new T.TorusGeometry(8.6, .2, 8, 56), new T.MeshBasicMaterial({ color: hot(c, 1.5) })); o.rotation.y = Math.PI / 2; o.position.y = 2.4; g.add(o); g.userData.sfx = 'ring'; M.group.add(g); M.scroll.push({ o: g, x: i * 30 + 10 }); });
      const sm = new T.PointsMaterial({ size: .3, map: glowTex, color: hot(0xdfe6ff, 1.6), blending: T.AdditiveBlending, transparent: true, depthWrite: false });
      chunks(M, 8, (g, r) => { const pts = new Float32Array(150); for (let k = 0; k < 50; k++) { pts[k * 3] = (r() - .5) * 30; pts[k * 3 + 1] = -8 + r() * 26; pts[k * 3 + 2] = (r() < .5 ? 1 : -1) * (9 + r() * 46); } const pg = new T.BufferGeometry(); pg.setAttribute('position', new T.BufferAttribute(pts, 3)); const P = new T.Points(pg, sm); P.frustumCulled = false; g.add(P); });
      const pt = ctex(256, 128, (g, w, h) => { const r = rng(4); grad(g, w, h, [[0, '#ffb070'], [.3, '#e8608a'], [.55, '#8a4ac8'], [.8, '#3a5ad0'], [1, '#1a2a6a']]); for (let i = 0; i < 26; i++) { g.fillStyle = `rgba(255,255,255,${r() * .16})`; g.fillRect(0, r() * h, w, 1 + r() * 5); } });
      const planet = new T.Mesh(new T.SphereGeometry(24, 40, 20), new T.MeshBasicMaterial({ map: pt, fog: false })); planet.position.set(50, 30, 135); planet.rotation.z = .35; M.group.add(planet);
      const ring = new T.Mesh(new T.RingGeometry(31, 43, 64), new T.MeshBasicMaterial({ color: 0xc8a8ff, transparent: true, opacity: .32, side: T.DoubleSide, fog: false, depthWrite: false })); ring.position.copy(planet.position); ring.rotation.set(1.25, .2, 0); M.group.add(ring);
    }
  },
  tunnel: {
    longZ: -8, fog: [0x1c1008, .012], bg: 0x0a0604, bloom: [.38, .6], rain: false, lanes: false, mirror: [17.2, 0x6a6058], moon: [0xffb070, .8], hemi: [0xffa860, 0x402010, .85], sky: () => flatTex('#0a0604'),
    build(M) {
      addRoad(M, 14.8, 0, [[-7.1, 'solid'], [-2.35, 'dash'], [2.35, 'dash'], [7.1, 'solid']], 6);
      for (const z of [-7.95, 7.95]) { const k = new T.Mesh(new T.BoxGeometry(320, .32, 1.1), new T.MeshStandardMaterial({ color: 0x5a5852, roughness: .85 })); k.position.set(0, .16, z); M.group.add(k); }
      traffic(M, [['sedan', 4.7, 24, 30], ['truck', 4.7, 29, 120], ['hatch', 4.7, 26, 200], ['van', 0, 22, 95], ['sedan', -4.7, 25, 150]]);
      const wall = ctex(512, 256, (g, w, h) => { const r = rng(8); g.fillStyle = '#2c231a'; g.fillRect(0, 0, w, h); for (const [a, b] of [[0, .15], [.85, 1]]) { g.fillStyle = '#8c8676'; g.fillRect(a * w, 0, (b - a) * w, h); g.fillStyle = '#5c574c'; for (let x = a * w; x < b * w; x += 13) g.fillRect(x, 0, 1.5, h); for (let y = 0; y < h; y += 32) g.fillRect(a * w, y, (b - a) * w, 1.5); } g.fillStyle = '#b8401e'; g.fillRect(.15 * w, 0, 5, h); g.fillRect(.85 * w - 5, 0, 5, h); g.fillStyle = '#1c1610'; g.fillRect(0, 0, w, 4); g.fillRect(0, h / 2, w, 3); for (let i = 0; i < 60; i++) { g.fillStyle = `rgba(0,0,0,${r() * .18})`; g.fillRect(r() * w, r() * h, 6 + r() * 30, 20 + r() * 80); } }, true);
      wall.repeat.set(1, 40); const shell = new T.Mesh(new T.CylinderGeometry(8.6, 8.6, 320, 40, 1, true, 0, Math.PI), new T.MeshBasicMaterial({ map: wall, side: T.BackSide })); shell.rotation.z = Math.PI / 2; M.group.add(shell); M.tex.push({ t: wall, len: 8, ax: 'y', sign: -1 });
      for (const z of [-3.1, 3.1]) strip(M, dashTex('#ffb468', .62), 320, .55, [0, 7.6, z], [Math.PI / 2, 0, 0], 1.9, 5);
      const rib = new T.MeshBasicMaterial({ color: 0x14100b }), exit = new T.MeshBasicMaterial({ map: ctex(256, 96, (g) => { g.fillStyle = '#0a7a3a'; g.fillRect(0, 0, 256, 96); g.fillStyle = '#eafff2'; g.font = '700 60px "Barlow Condensed",sans-serif'; g.textBaseline = 'middle'; g.fillText('EXIT  →', 26, 50); }), color: hot(0xffffff, 1.5) });
      for (let i = 0; i < 12; i++) { const g = new T.Group(), o = new T.Mesh(new T.TorusGeometry(8.5, .2, 6, 28, Math.PI), rib); o.rotation.y = Math.PI / 2; g.add(o); if (i % 3 === 0) { const l = new T.PointLight(0xffa050, 55, 22, 2); l.position.set(10, 6.6, 0); g.add(l); } if (i % 4 === 1) { const s = new T.Mesh(new T.PlaneGeometry(1.7, .64), exit); s.position.set(4, 2.6, 8.1); s.rotation.y = Math.PI; g.add(s); } g.userData.sfx = 'rib'; M.group.add(g); M.scroll.push({ o: g, x: i * 20 }); }
    }
  },
  coast: {
    fog: [0x8a4060, .005], bg: 0x2a1438, bloom: [.36, .6], rain: false, lanes: false, moon: [0xffa868, 2.4, [4, 2.3, 9]], hemi: [0xff9a70, 0x40204a, 1.25], exposure: 1.15, seed: 9,
    sky: () => ctex(2048, 1024, (g, w, h) => { grad(g, w, h, [[0, '#140c36'], [.28, '#4a2470'], [.41, '#d84a86'], [.475, '#ff8e4a'], [.5, '#ffd27a'], [.505, '#2a1438'], [1, '#2a1438']]); const x = w * .25, y = h * .468, R = 74, gl = g.createRadialGradient(x, y, R * .6, x, y, R * 4); gl.addColorStop(0, 'rgba(255,200,120,.55)'); gl.addColorStop(1, 'rgba(255,120,80,0)'); g.fillStyle = gl; g.fillRect(x - R * 4, y - R * 4, R * 8, R * 4 + (h * .5 - y)); g.save(); g.beginPath(); g.rect(0, 0, w, h * .5); g.clip(); const sg = g.createLinearGradient(0, y - R, 0, y + R); sg.addColorStop(0, '#fff6b8'); sg.addColorStop(.6, '#ffb04a'); sg.addColorStop(1, '#ff5a6a'); g.fillStyle = sg; g.beginPath(); g.arc(x, y, R, 0, 7); g.fill(); g.restore(); const r = rng(2); for (let i = 0; i < 14; i++) { g.fillStyle = `rgba(255,${150 + r() * 60 | 0},${150 + r() * 60 | 0},${.1 + r() * .16})`; g.fillRect(r() * w, h * (.3 + r() * .16), 120 + r() * 320, 2 + r() * 5); } }),
    build(M) {
      addRoad(M, 12.6, 0, [[-6, 'solid'], [-2.1, 'yellow'], [2.1, 'dash'], [6, 'solid']], 7); traffic(M, [['hatch', 4.1, 22, 60], ['sedan', 4.1, 28, 180], ['sedan', 0, 20, 120]]);
      const land = new T.Mesh(new T.PlaneGeometry(640, 300), new T.MeshStandardMaterial({ color: 0x1c1418, roughness: 1 })); land.rotation.x = -Math.PI / 2; land.position.set(0, .02, -156.4); M.group.add(land);
      const rock = new T.MeshStandardMaterial({ color: 0x2a1e26, roughness: 1, flatShading: true }), sil = new T.MeshBasicMaterial({ color: 0x140c16, side: T.DoubleSide }), white = new T.MeshStandardMaterial({ color: 0xd8d0c8, roughness: .6 });
      const beam = new T.Mesh(new T.BoxGeometry(320, .14, .06), white); beam.position.set(0, .62, 6.7); M.group.add(beam);
      const ico = new T.IcosahedronGeometry(1, 0), box = new T.BoxGeometry(1, 1, 1), trunk = new T.CylinderGeometry(.13, .2, 1, 6);
      const fg = new T.PlaneGeometry(3.4, .8, 6, 1), fp = fg.attributes.position; for (let i = 0; i < fp.count; i++) { const u = fp.getX(i) / 3.4 + .5; fp.setXYZ(i, u * 3.4, -u * u * 1.5, fp.getY(i) * (1 - u * .85)); } fg.computeVertexNormals();
      chunks(M, 8, (g, r) => {
        const rm = [], pm = [], tm = [], fm = [];
        for (let k = 0; k < 6; k++) rm.push(mat4((r() - .5) * 30, 1 + r() * 3, -(13 + r() * 24), 5 + r() * 7, 5 + r() * 10, 5 + r() * 6, r(), r() * 3, r()));
        for (let k = 0; k < 6; k++) pm.push(mat4(-12.5 + k * 5, .3, 6.7, .09, .6, .09));
        for (let k = 0; k < 2; k++) { const x = -8 + k * 15 + r() * 3, h = 6 + r() * 2.5, tl = (r() - .5) * .2; tm.push(mat4(x, h / 2, 8.2, 1, h, 1, 0, 0, tl)); const tx = x - Math.sin(tl) * h / 2; for (let j = 0; j < 8; j++) fm.push(mat4(tx, h, 8.2, 1, 1, 1, 0, j / 8 * 6.283 + r() * .3, .25 - r() * .3)); }
        g.add(inst(ico, rock, rm), inst(box, white, pm), inst(trunk, sil, tm), inst(fg, sil, fm));
      });
    }
  },
  circuit: {
    fog: [0xcfe8ff, .0026], bg: 0xcfe8ff, bloom: [.14, .4], rain: false, lanes: false, noMirror: true, moon: [0xfff4e0, 3, [3, 7, -4]], hemi: [0xbfe0ff, 0x6aa84a, 1.6], exposure: 1, envI: .7, seed: 31,
    build(M) {
      const flat = (w, d, z, y, mat) => { const p = new T.Mesh(new T.PlaneGeometry(w, d), mat); p.rotation.x = -Math.PI / 2; p.position.set(0, y, z); p.receiveShadow = true; M.group.add(p); return p; };
      const grass = new T.MeshStandardMaterial({ color: 0x3f9a3c, roughness: 1 }); flat(640, 300, 158.2, .0, grass); flat(640, 300, -158.2, .0, grass); flat(640, 16.6, 0, .001, new T.MeshStandardMaterial({ color: 0x2a2b30, roughness: .8 }));
      addRoad(M, 14.6, 0, [[-7, 'solid'], [-2.35, 'dash'], [2.35, 'dash'], [7, 'solid']], 11);
      const kerb = () => ctex(64, 8, (g) => { g.fillStyle = '#e8e8e8'; g.fillRect(0, 0, 64, 8); g.fillStyle = '#d8202a'; g.fillRect(0, 0, 32, 8); }, true), wall = () => ctex(64, 8, (g) => { g.fillStyle = '#f4f4f4'; g.fillRect(0, 0, 64, 8); g.fillStyle = '#1f5fd0'; g.fillRect(0, 0, 32, 8); }, true);
      for (const s of [-1, 1]) { strip(M, kerb(), 640, .9, [0, .012, s * 7.75], [-Math.PI / 2, 0, 0], 1, 3); strip(M, wall(), 640, .8, [0, .4, s * 10.2], [0, 0, 0], 1, 6); }
      const trunk = new T.MeshStandardMaterial({ color: 0x6a4a2a, roughness: 1 }), leaf = new T.MeshStandardMaterial({ color: 0x2f8f3a, roughness: 1 }), cols = [0xe0232b, 0xffd23f, 0x19a8ff, 0xff7ab8, 0x7dff6a].map(c => new T.MeshStandardMaterial({ color: c, roughness: .4 })), post = new T.MeshStandardMaterial({ color: 0xdfe3e8, roughness: .5, metalness: .4 });
      const cyl = new T.CylinderGeometry(.2, .28, 1, 7), ball = new T.SphereGeometry(1, 14, 10), box = new T.BoxGeometry(1, 1, 1);
      const chk = ctex(256, 64, (g) => { for (let y = 0; y < 4; y++) for (let x = 0; x < 16; x++) { g.fillStyle = (x + y) % 2 ? '#111' : '#f4f4f4'; g.fillRect(x * 16, y * 16, 16, 16); } }), crowd = ctex(256, 64, (g) => { const r = rng(3); g.fillStyle = '#39404c'; g.fillRect(0, 0, 256, 64); for (let i = 0; i < 900; i++) { g.fillStyle = ['#e0232b', '#ffd23f', '#f4f4f4', '#19a8ff', '#ff9a4a', '#2a2a2a'][(r() * 6) | 0]; g.fillRect(r() * 256, r() * 64, 3, 4); } });
      chunks(M, 8, (g, r, i) => {
        const tm = [], lm = [];
        for (let k = 0; k < 9; k++) { const s = r() < .5 ? 1 : -1, z = s * (14 + r() * 40), x = (r() - .5) * 30, h = 2.5 + r() * 2, R = 1.8 + r() * 1.4; tm.push(mat4(x, h / 2, z, 1, h, 1)); lm.push(mat4(x, h + R * .7, z, R, R, R)); }
        g.add(inst(cyl, trunk, tm), inst(ball, leaf, lm));
        for (let k = 0; k < 3; k++) { const b = new T.Mesh(ball, cols[(i + k) % 5]); b.scale.set(.5, .62, .5); b.position.set((r() - .5) * 26, 7 + r() * 9, (r() < .5 ? 1 : -1) * (11 + r() * 12)); g.add(b); }
        if (i === 1 || i === 5) { g.userData.sfx = 'crowd'; for (let k = 0; k < 4; k++) { const st = new T.Mesh(box, new T.MeshBasicMaterial({ map: crowd })); st.scale.set(26, 1.5, 2.2); st.position.set(0, 1.2 + k * 1.3, (i === 1 ? 1 : -1) * (13 + k * 2)); g.add(st); } }
        if (i === 3) { g.userData.sfx = 'gantry'; for (const z of [-8.6, 8.6]) { const p = new T.Mesh(box, post); p.scale.set(.4, 7, .4); p.position.set(0, 3.5, z); g.add(p); } const b = new T.Mesh(new T.PlaneGeometry(17.2, 1.8), new T.MeshBasicMaterial({ map: chk, side: T.DoubleSide })); b.rotation.y = Math.PI / 2; b.position.y = 6.6; g.add(b); }
      });
    }
  },
  lava: {
    longZ: -7, fog: [0x2a0a06, .011], bg: 0x120504, bloom: [.5, .65], rain: false, lanes: false, mirror: [15, 0x6a4038], moon: [0xff7a3a, 1.3, [2, 5, 4]], hemi: [0xff5a20, 0x200804, 1.25], seed: 41,
    build(M) {
      const lt = ctex(512, 512, (g, w, h) => { const r = rng(9); g.fillStyle = '#ff7a10'; g.fillRect(0, 0, w, h); for (let i = 0; i < 60; i++) { const x = r() * w, y = r() * h, R = 20 + r() * 50; for (const [dx, dy] of [[0, 0], [w, 0], [-w, 0], [0, h], [0, -h]]) { const rg = g.createRadialGradient(x + dx, y + dy, 0, x + dx, y + dy, R); rg.addColorStop(0, 'rgba(255,230,120,.9)'); rg.addColorStop(1, 'rgba(255,120,20,0)'); g.fillStyle = rg; g.fillRect(x + dx - R, y + dy - R, R * 2, R * 2); } } for (let i = 0; i < 24; i++) { const x = r() * w, y = r() * h, R = 26 + r() * 60; g.fillStyle = `rgba(${22 + r() * 16 | 0},7,4,.94)`; for (const [dx, dy] of [[0, 0], [w, 0], [-w, 0], [0, h], [0, -h]]) { g.beginPath(); for (let k = 0; k < 9; k++) { const a = k / 9 * 6.283, rr = R * (.6 + r() * .5); g.lineTo(x + dx + Math.cos(a) * rr, y + dy + Math.sin(a) * rr); } g.fill(); } } }, true);
      for (const s of [-1, 1]) { const t = s > 0 ? lt : lt.clone(); t.needsUpdate = true; t.repeat.set(640 / 40, 300 / 40); const p = new T.Mesh(new T.PlaneGeometry(640, 300), new T.MeshBasicMaterial({ map: t, color: hot(0xffffff, 1.3), fog: false })); p.rotation.x = -Math.PI / 2; p.position.set(0, -.6, s * 158.2); M.group.add(p); M.tex.push({ t, len: 40, ax: 'x', sign: 1 }); }
      addRoad(M, 14.6, 0, [[-7, 'solid'], [7, 'solid']], 13);
      const stone = new T.MeshStandardMaterial({ color: 0x3a2c2a, roughness: .95 }), rock = new T.MeshStandardMaterial({ color: 0x1c1010, roughness: 1, flatShading: true }), fire = new T.MeshBasicMaterial({ color: hot(0xff8a20, 2) }), ember = new T.PointsMaterial({ size: .16, map: glowTex, color: hot(0xff7a20, 2), blending: T.AdditiveBlending, transparent: true, depthWrite: false });
      const box = new T.BoxGeometry(1, 1, 1), cone = new T.ConeGeometry(1, 1, 6);
      for (const s of [-1, 1]) { const w = new T.Mesh(box, stone); w.scale.set(640, 1.1, .7); w.position.set(0, .1, s * 7.85); M.group.add(w); }
      chunks(M, 8, (g, r, i) => {
        const mm = [], rm = [];
        for (let k = 0; k < 10; k++) for (const s of [-1, 1]) mm.push(mat4(-13.5 + k * 3, .9, s * 7.85, 1.4, .5, .7));
        for (let k = 0; k < 7; k++) { const h = 6 + r() * 26, R = 2 + r() * 5; rm.push(mat4((r() - .5) * 30, h / 2 - 1, (r() < .5 ? 1 : -1) * (16 + r() * 60), R, h, R, 0, r() * 3, (r() - .5) * .2)); }
        g.add(inst(box, stone, mm), inst(cone, rock, rm));
        for (const s of [-1, 1]) { const f = new T.Mesh(new T.SphereGeometry(.28, 8, 6), fire); f.position.set(0, 2.1, s * 7.85); const p = new T.Mesh(box, stone); p.scale.set(.3, 1, .3); p.position.set(0, 1.5, s * 7.85); g.add(f, p); }
        if (i % 3 === 0) { const l = new T.PointLight(0xff6a20, 60, 22, 2); l.position.set(0, 3, 0); g.add(l); }
        if (i === 2 || i === 6) { g.userData.sfx = 'arch'; g.userData.sx = 8; for (const z of [-8.6, 8.6]) { const p = new T.Mesh(box, stone); p.scale.set(2.2, 9, 2.2); p.position.set(8, 4.5, z); g.add(p); } const a = new T.Mesh(new T.TorusGeometry(8.6, 1.1, 6, 20, Math.PI), stone); a.rotation.y = Math.PI / 2; a.position.set(8, 8.4, 0); a.scale.y = .55; g.add(a); }
        const pts = new Float32Array(90); for (let k = 0; k < 30; k++) { pts[k * 3] = (r() - .5) * 30; pts[k * 3 + 1] = r() * 9; pts[k * 3 + 2] = (r() < .5 ? 1 : -1) * (8.5 + r() * 22); } const pg = new T.BufferGeometry(); pg.setAttribute('position', new T.BufferAttribute(pts, 3)); const P = new T.Points(pg, ember); P.frustumCulled = false; g.add(P);
      });
    }
  },
  snow: {
    longZ: -8, fog: [0x8aa4c8, .011], bg: 0x8aa4c8, bloom: [.3, .55], rain: true, snow: true, lanes: false, mirror: [15, 0x8898b0], moon: [0xcfe0ff, 2, [-3, 6, -3]], hemi: [0xa8c8ff, 0x8090b0, 1.3], exposure: 1.15, seed: 51,
    build(M) {
      const snow = new T.MeshStandardMaterial({ color: 0xe4ecf6, roughness: .9 }), pine = new T.MeshStandardMaterial({ color: 0x1c4a34, roughness: 1 }), bark = new T.MeshStandardMaterial({ color: 0x3a2a20, roughness: 1 }), red = new T.MeshStandardMaterial({ color: 0xd8202a, roughness: .6, emissive: 0x3a0606 }), wood = new T.MeshStandardMaterial({ color: 0x5a3a26, roughness: .9 }), warm = new T.MeshBasicMaterial({ color: hot(0xffc060, 1.7) });
      for (const s of [-1, 1]) { const p = new T.Mesh(new T.PlaneGeometry(640, 300), snow); p.rotation.x = -Math.PI / 2; p.position.set(0, .05, s * 157.6); p.receiveShadow = true; M.group.add(p); }
      addRoad(M, 14.6, 0, [[-7, 'solid'], [0, 'yellow'], [7, 'solid']].filter(l => l[0] !== 0), 15);
      const ball = new T.SphereGeometry(1, 12, 8), cone = new T.ConeGeometry(1, 1, 8), cyl = new T.CylinderGeometry(.2, .3, 1, 6), box = new T.BoxGeometry(1, 1, 1);
      chunks(M, 8, (g, r, i) => {
        const bm = [], tm = [], pm = [], sm = [], rm = [];
        for (let k = 0; k < 8; k++) for (const s of [-1, 1]) bm.push(mat4(-14 + k * 4 + r() * 2, .1, s * (8.4 + r() * .8), 2.4 + r(), .7 + r() * .5, 1.3));
        for (let k = 0; k < 14; k++) { const s = r() < .5 ? 1 : -1, z = s * (11 + r() * r() * 44), x = (r() - .5) * 30, h = 7 + r() * 9; tm.push(mat4(x, h * .12, z, 1, h * .24, 1)); for (let j = 0; j < 3; j++) { const R = (2.6 - j * .7) * (h / 11), y = h * (.3 + j * .24); pm.push(mat4(x, y, z, R, h * .36, R)); sm.push(mat4(x, y + h * .1, z, R * .72, h * .2, R * .72)); } }
        for (let k = 0; k < 3; k++) for (const s of [-1, 1]) rm.push(mat4(-10 + k * 10, 1.1, s * 7.5, .3, 2.2, .3));
        g.add(inst(ball, snow, bm), inst(cyl, bark, tm), inst(cone, pine, pm), inst(cone, snow, sm), inst(cyl, red, rm));
        if (i === 3) { const c = new T.Group(); c.position.set(0, 0, 15); const b = new T.Mesh(box, wood); b.scale.set(7, 3, 5); b.position.y = 1.5; const rf = new T.Mesh(new T.ConeGeometry(5, 2.4, 4), snow); rf.rotation.y = Math.PI / 4; rf.scale.set(1.15, 1, .85); rf.position.y = 4.2; c.add(b, rf); for (const x of [-2, 0, 2]) { const w = new T.Mesh(box, warm); w.scale.set(1, 1, .1); w.position.set(x, 1.7, -2.52); c.add(w); } const l = new T.PointLight(0xffb060, 40, 18, 2); l.position.set(0, 2, -4); c.add(l); g.add(c); }
      });
    }
  },
  salt: {
    fog: [0xe8c8b4, .0034], bg: 0xe8c8b4, bloom: [.16, .4], rain: false, lanes: false, mirror: [null, 0xa8b0c0], moon: [0xffe4c4, 2.6, [6, 3, -5]], hemi: [0xbcd4ff, 0xffd8b8, 1.5], exposure: 1.02, envI: .6, seed: 14,
    sky: () => ctex(2048, 1024, (g, w, h) => { const r = rng(6); grad(g, w, h, [[0, '#213a68'], [.3, '#5a82b6'], [.43, '#eec4ac'], [.5, '#ffe8cc'], [.51, '#e8c8b4'], [1, '#e8c8b4']]); const x = w * .5, y = h * .485, gl = g.createRadialGradient(x, y, 0, x, y, 300); gl.addColorStop(0, 'rgba(255,250,232,1)'); gl.addColorStop(.08, 'rgba(255,240,210,.8)'); gl.addColorStop(1, 'rgba(255,220,180,0)'); g.fillStyle = gl; g.fillRect(x - 300, y - 300, 600, 300 + (h * .5 - y)); for (const [c, a, b] of [['#8494b4', 10, 30], ['#5c6c90', 4, 18]]) { g.fillStyle = c; g.beginPath(); g.moveTo(0, h * .5); let yy = a; for (let px = 0; px <= w; px += 14) { yy = clamp(yy + (r() - .5) * 9, a * .4, b); g.lineTo(px, h * .5 - yy); } g.lineTo(w, h * .5); g.fill(); } for (let i = 0; i < 18; i++) { g.fillStyle = `rgba(255,255,255,${.08 + r() * .14})`; g.fillRect(r() * w, h * (.22 + r() * .2), 160 + r() * 380, 2 + r() * 4); } }),
    build(M) {
      const line = new T.Mesh(new T.PlaneGeometry(640, .22), new T.MeshBasicMaterial({ color: 0x15151a })); line.rotation.x = -Math.PI / 2; line.position.set(0, .012, -2.4); M.group.add(line);
      const cone = new T.MeshStandardMaterial({ color: 0xff5a14, roughness: .7, emissive: 0x4a1400 }), steel = new T.MeshStandardMaterial({ color: 0x8a8f98, roughness: .5, metalness: .6 }), flag = new T.MeshBasicMaterial({ color: 0xe0232b, side: T.DoubleSide });
      const cg = new T.ConeGeometry(.2, .62, 10), box = new T.BoxGeometry(1, 1, 1);
      chunks(M, 12, (g, r, i) => {
        g.add(inst(cg, cone, [mat4(0, .31, 6, 1, 1, 1), mat4(0, .31, -6, 1, 1, 1), mat4(10, .31, 6, 1, 1, 1), mat4(10, .31, -6, 1, 1, 1)]));
        if (i % 3 === 0) for (const z of [-7.2, 7.2]) { const p = new T.Mesh(box, steel); p.scale.set(.05, 2.6, .05); p.position.set(4, 1.3, z); const f = new T.Mesh(new T.PlaneGeometry(.7, .42), flag); f.position.set(3.63, 2.36, z); g.add(p, f); }
        if (i === 5) { for (const z of [-7.4, 7.4]) { const p = new T.Mesh(box, steel); p.scale.set(.3, 6, .3); p.position.set(-4, 3, z); g.add(p); } const b = new T.Mesh(box, steel); b.scale.set(.3, .5, 15); b.position.set(-4, 6, 0); const s = new T.Mesh(new T.PlaneGeometry(9, 1.2), new T.MeshBasicMaterial({ map: ctex(512, 68, (c) => { c.fillStyle = '#17191c'; c.fillRect(0, 0, 512, 68); c.fillStyle = '#f1ece6'; c.font = '700 46px "Barlow Condensed",sans-serif'; c.textBaseline = 'middle'; c.textAlign = 'center'; c.fillText('TIMED KILOMETRE', 256, 36); }), side: T.DoubleSide })); s.rotation.y = -Math.PI / 2; s.position.set(-4.2, 6.9, 0); g.add(b, s); }
      });
    }
  }
};
/* ---------- road surface and traffic ---------- */
function roadTex(Wd, lines, seed) {
  const TL = 12, w = 512, h = 1024, r = rng(seed || 3), zy = z => (z / Wd + .5) * h, px = h / Wd;
  return ctex(w, h, (g) => {
    const wrap = fn => { for (const dx of [-w, 0, w]) { g.save(); g.translate(dx, 0); fn(); g.restore(); } };
    g.fillStyle = 'rgba(27,28,32,.86)'; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 16000; i++) { const v = r(); g.fillStyle = v < .5 ? `rgba(0,0,0,${.05 + r() * .12})` : `rgba(210,215,225,${.02 + r() * .06})`; g.fillRect(r() * w, r() * h, 1 + r() * 1.6, 1 + r() * 1.6); }
    for (let i = 0; i + 1 < lines.length; i++) { const a = zy(lines[i][0]), b = zy(lines[i + 1][0]); for (const f of [.3, .7]) { const y = a + (b - a) * f, gr = g.createLinearGradient(0, y - px * .5, 0, y + px * .5); gr.addColorStop(0, 'rgba(0,0,0,0)'); gr.addColorStop(.5, 'rgba(0,0,0,.2)'); gr.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = gr; g.fillRect(0, y - px * .5, w, px); } }
    g.strokeStyle = 'rgba(6,6,8,.55)'; g.lineWidth = 1.6;
    for (let i = 0; i < 5; i++) { const x0 = r() * w, y0 = r() * h; wrap(() => { g.beginPath(); g.moveTo(x0, y0); let x = x0, y = y0; for (let k = 0; k < 9; k++) { x += 14 + r() * 26; y += (r() - .5) * 26; g.lineTo(x, y); } g.stroke(); }); }
    for (let i = 0; i < 2; i++) { const x = r() * (w - 150), y = r() * (h - 160), pw = 70 + r() * 80, ph = 60 + r() * 90; g.fillStyle = 'rgba(8,8,10,.34)'; g.fillRect(x, y, pw, ph); g.strokeStyle = 'rgba(0,0,0,.5)'; g.strokeRect(x, y, pw, ph); }
    const worn = (x, y, lw, lh) => { g.save(); g.globalCompositeOperation = 'destination-out'; for (let k = 0; k < lw * lh / 34; k++) { g.fillStyle = `rgba(0,0,0,${.2 + r() * .5})`; g.fillRect(x + r() * lw, y + r() * lh, 1 + r() * 4, 1 + r() * 2); } g.restore(); };
    for (const [z, kind] of lines) {
      const y = zy(z), t = Math.max(3, px * .15);
      if (kind === 'solid') { g.fillStyle = 'rgba(226,228,222,.88)'; g.fillRect(0, y - t / 2, w, t); worn(0, y - t / 2, w, t); }
      else if (kind === 'dash') { g.fillStyle = 'rgba(226,228,222,.88)'; g.fillRect(0, y - t / 2, w * .46, t); worn(0, y - t / 2, w * .46, t); g.fillStyle = 'rgba(255,236,170,1)'; g.fillRect(w * .72, y - 2.5, 5, 5); }
      else if (kind === 'yellow') { g.fillStyle = 'rgba(236,176,48,.9)'; for (const o of [-t, t]) { g.fillRect(0, y + o - t / 2, w, t * .8); worn(0, y + o - t / 2, w, t); } }
    }
    g.globalCompositeOperation = 'destination-out';
    for (let i = 0; i < 9; i++) { const x = r() * w, y = r() * h, rx = 24 + r() * 60, ry = 12 + r() * 34; wrap(() => { for (let k = 0; k < 5; k++) { const ox = x + (r() - .5) * rx, oy = y + (r() - .5) * ry, rad = (rx + ry) * (.25 + r() * .3), rg = g.createRadialGradient(ox, oy, 0, ox, oy, rad); rg.addColorStop(0, 'rgba(0,0,0,.62)'); rg.addColorStop(.7, 'rgba(0,0,0,.5)'); rg.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = rg; g.fillRect(ox - rad, oy - rad, rad * 2, rad * 2); } }); }
    g.globalCompositeOperation = 'source-over';
  }, true);
}
function addRoad(M, Wd, z, lines, seed) {
  const t = roadTex(Wd, lines, seed); t.repeat.set(640 / 12, 1); t.anisotropy = 8;
  const m = new T.Mesh(new T.PlaneGeometry(640, Wd), new T.MeshStandardMaterial({ map: t, transparent: true, roughness: M === MAPS.night ? .52 : .6, metalness: .05, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
  m.rotation.x = -Math.PI / 2; m.position.set(0, .006, z); m.renderOrder = 1; m.receiveShadow = true; M.group.add(m); M.tex.push({ t, len: 12, ax: 'x', sign: 1 }); return m;
}
const CARS = {
  sedan: { L: 4.5, W: 1.78, r: .32, body: [[-2.25, .3], [-2.25, .76], [-1.6, .86], [1.05, .84], [2.08, .72], [2.25, .56], [2.25, .3]], cab: [[-1.55, .85], [-1.02, 1.37], [.45, 1.39], [1.12, .84]] },
  hatch: { L: 3.7, W: 1.68, r: .3, body: [[-1.85, .3], [-1.85, .86], [-1.55, .93], [.92, .9], [1.72, .77], [1.85, .56], [1.85, .3]], cab: [[-1.76, .92], [-1.5, 1.5], [.5, 1.5], [1.02, .9]] },
  van: { L: 4.9, W: 1.86, r: .34, body: [[-2.45, .32], [-2.45, 1.02], [1.62, 1.02], [2.34, .82], [2.45, .58], [2.45, .32]], cab: [[-2.4, 1.02], [-2.36, 1.9], [1.2, 1.9], [1.78, 1.02]] },
  /* three more body styles in a late-80s Japanese manner, each an original shape: a low mid-engined wedge, a square-cut two-door, a small liftback */
  wedge: { L: 4.4, W: 1.81, r: .31, body: [[-2.2, .28], [-2.2, .76], [-1.5, .81], [.85, .72], [1.95, .5], [2.2, .42], [2.2, .28]], cab: [[-1.3, .79], [-.78, 1.13], [.22, 1.15], [1.05, .71]], wing: [-2.0, .98, .3] },
  coupe: { L: 4.6, W: 1.76, r: .32, body: [[-2.3, .3], [-2.3, .82], [-1.7, .88], [1.3, .84], [2.2, .74], [2.3, .56], [2.3, .3]], cab: [[-1.5, .87], [-.98, 1.3], [.28, 1.32], [1.0, .84]], wing: [-2.14, .95, .22] },
  lift: { L: 4.2, W: 1.63, r: .3, body: [[-2.1, .3], [-2.1, .8], [-1.92, .87], [1.1, .84], [1.95, .72], [2.1, .56], [2.1, .3]], cab: [[-1.9, .86], [-1.15, 1.3], [.2, 1.32], [.85, .84]] },
  adbus: { L: 10.6, W: 2.5, r: .5 },
  race1: { L: 4.5, W: 1.9, r: .31, body: [[-2.2, .28], [-2.2, .76], [-1.5, .81], [.85, .72], [1.95, .5], [2.2, .42], [2.2, .28]], cab: [[-1.3, .79], [-.78, 1.13], [.22, 1.15], [1.05, .71]] },
  truck: { L: 7.6, W: 2.3, r: .46, body: [[1.5, .5], [1.5, 1.25], [3.05, 1.25], [3.62, 1.05], [3.8, .75], [3.8, .5]], cab: [[1.56, 1.25], [1.6, 2.25], [3.02, 2.25], [3.36, 1.25]], box: true }
};
const carParts = {};
function carKit() {
  if (carParts.glass) return carParts;
  carParts.glass = new T.MeshStandardMaterial({ color: 0x0a1018, metalness: .5, roughness: .32 });
  carParts.rubber = new T.MeshStandardMaterial({ color: 0x0c0c0e, roughness: .9 });
  carParts.hub = new T.MeshStandardMaterial({ color: 0x9a9ea6, metalness: .8, roughness: .35 });
  carParts.under = new T.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: .55, depthWrite: false });
  carParts.head = new T.MeshBasicMaterial({ color: hot(0xfff2d8, 2.2) }); carParts.tail = new T.MeshBasicMaterial({ color: hot(0xff1a10, 1.1) }); carParts.plate = new T.MeshBasicMaterial({ color: 0xcfd2cc });
  const sp = (c, k) => new T.SpriteMaterial({ map: glowTex, color: hot(c, k), blending: T.AdditiveBlending, depthWrite: false });
  carParts.gh = sp(0xdfeaff, .9); carParts.gt = sp(0xff2010, .4);
  const pool = ctex(256, 128, (g) => { const gr = g.createLinearGradient(0, 0, 256, 0); gr.addColorStop(0, 'rgba(255,255,255,.95)'); gr.addColorStop(.35, 'rgba(255,255,255,.4)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.fillRect(0, 0, 256, 128); g.globalCompositeOperation = 'destination-in'; const rg = g.createRadialGradient(40, 64, 4, 110, 64, 150); rg.addColorStop(0, 'rgba(0,0,0,1)'); rg.addColorStop(.45, 'rgba(0,0,0,.7)'); rg.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = rg; g.fillRect(0, 0, 256, 128); });
  carParts.pool = new T.MeshBasicMaterial({ map: pool, color: 0xfff0d8, transparent: true, opacity: .2, blending: T.AdditiveBlending, depthWrite: false });
  carParts.poolR = new T.MeshBasicMaterial({ map: pool, color: 0xff2010, transparent: true, opacity: .16, blending: T.AdditiveBlending, depthWrite: false });
  carParts.wheel = new T.CylinderGeometry(1, 1, 1, 18); carParts.box = new T.BoxGeometry(1, 1, 1); carParts.flat = new T.PlaneGeometry(1, 1);
  return carParts;
}
/* a city bus in a full fal wrap: sky blue, pixel blocks, logo plate, boxed tagline, on both sides and the rear */
function makeBus() {
  const K = carKit(), g = new T.Group(), L = 10.6, W = 2.5, Hh = 2.75, y0 = .42, img = $('fallogo'), draws = []; let BL0 = '#8fc7f2', B1 = '#1f5fd0', B2 = '#5a9be8', B3 = '#d6ebfb'; const PALS = [['#8fc7f2', '#1f5fd0', '#5a9be8', '#d6ebfb'], ['#8fe6ee', '#0e8fa8', '#45c3d6', '#dcf9fc'], ['#f6a6cf', '#d0247f', '#ea6aae', '#fde0ee']];
  const tex = (w, h, paint) => { const cv = document.createElement('canvas'); cv.width = w; cv.height = h; const tx = new T.CanvasTexture(cv); tx.colorSpace = T.SRGBColorSpace; tx.anisotropy = QUAL.aniso; const d = () => { paint(cv.getContext('2d'), w, h); tx.needsUpdate = true; }; d(); draws.push(d); return new T.MeshStandardMaterial({ map: tx, emissive: 0xffffff, emissiveMap: tx, emissiveIntensity: .42, roughness: .38, metalness: .1 }); };
  const blocks = (q, w, h, cell, seed, dens) => { const r = rng(seed); for (let gx = 0; gx < w / cell; gx++) for (let gy = 0; gy < h / cell; gy++) { const v = r(), p0 = dens(gx * cell + cell / 2, gy * cell + cell / 2); if (v < p0) { q.fillStyle = v < p0 * .4 ? B1 : v < p0 * .7 ? B2 : B3; q.fillRect(gx * cell, gy * cell, cell, cell); } } };
  const plate = (q, cx, cy, pw) => { const ph = pw * .44; q.fillStyle = B1; q.beginPath(); q.roundRect(cx - pw / 2, cy - ph / 2, pw, ph, ph * .08); q.fill(); if (img && img.naturalWidth) { const lh = ph * .62, lw = lh * img.naturalWidth / img.naturalHeight; q.drawImage(img, cx - lw / 2, cy - lh / 2, lw, lh); } else { q.fillStyle = '#fff'; q.textAlign = 'center'; q.textBaseline = 'middle'; q.font = `700 ${ph * .6}px "Barlow Condensed",sans-serif`; q.fillText('fal', cx, cy); } return ph; };
  const tagline = (q, cx, y, fs) => { const words = ['Build,', 'deploy,', 'train', 'on', 'fal.ai.']; q.font = `500 ${fs}px "IBM Plex Mono",ui-monospace,monospace`; q.textBaseline = 'middle'; q.textAlign = 'left'; const gap = fs * .28, ws = words.map(s => q.measureText(s).width + fs * .5), tot = ws.reduce((a, b) => a + b, 0) + gap * 4; let x = cx - tot / 2; words.forEach((s, i) => { q.fillStyle = B1; q.fillRect(x, y - fs * .68, ws[i], fs * 1.36); q.fillStyle = '#eaf4ff'; q.fillText(s, x + fs * .25, y + fs * .04); x += ws[i] + gap; }); };
  const side = (seed, far) => tex(2048, 532, (q, w, h) => { q.fillStyle = BL0; q.fillRect(0, 0, w, h); blocks(q, w, h, 38, seed, (x, y) => .1 + .32 * Math.abs(x / w - .5) * 2 + (y < 60 || y > h - 80 ? .14 : 0)); /* the off side is laid out as a mirror of the kerb side, with glazing where the door would be, so windows and wheel arches sit over the same parts of the bus on both sides */ const we = far ? 80 : 250; if (far) { q.save(); q.translate(w, 0); q.scale(-1, 1); }
    /* glazing band, doors, panel seams */
    const wy = 86, wh = 150; q.fillStyle = '#0a1420'; q.beginPath(); q.roundRect(40, wy, w - we - (far ? 0 : 0), wh, 16); q.fill(); for (let x = 54; x < w - we - 60; x += 172) { const gr = q.createLinearGradient(0, wy, 0, wy + wh); gr.addColorStop(0, 'rgba(120,170,210,.5)'); gr.addColorStop(1, 'rgba(255,220,160,.28)'); q.fillStyle = gr; q.beginPath(); q.roundRect(x, wy + 10, 156, wh - 20, 10); q.fill(); }
    for (const dx of far ? [] : [w - 196]) { q.fillStyle = '#0a1420'; q.beginPath(); q.roundRect(dx, 74, 150, h - 150, 10); q.fill(); for (const k of [0, 1]) { q.fillStyle = 'rgba(140,190,230,.4)'; q.fillRect(dx + 8 + k * 71, 86, 63, h - 250); } }
    q.strokeStyle = 'rgba(20,60,120,.35)'; q.lineWidth = 2; q.beginPath(); q.moveTo(0, wy + wh + 26); q.lineTo(w, wy + wh + 26); q.stroke(); for (const fx2 of [.17, .77]) { q.fillStyle = '#0c0f14'; q.beginPath(); q.arc(w * fx2, h + 4, 112, Math.PI, 0); q.fill(); } if (far) q.restore();
    q.fillStyle = BL0; q.fillRect(600, 262, 730, 250); const ph = plate(q, 964, 356, 430); tagline(q, 964, 356 + ph / 2 + 44, 34);
    });
  const rear = tex(512, 532, (q, w, h) => { q.fillStyle = BL0; q.fillRect(0, 0, w, h); blocks(q, w, h, 38, 21, (x, y) => .1 + .4 * Math.abs(x / w - .5) * 2); q.fillStyle = '#7fb6e6'; for (let k = 0; k < 4; k++) q.fillRect(60, 30 + k * 22, 250, 12); q.fillStyle = '#0a0c10'; q.fillRect(330, 22, 150, 86); q.fillStyle = '#ffb020'; q.shadowColor = '#ffb020'; q.shadowBlur = 8; q.textAlign = 'center'; q.textBaseline = 'middle'; q.font = '700 30px "IBM Plex Mono",monospace'; q.fillText('FAL', 405, 50); q.fillText('EXPRESS', 405, 84); q.shadowBlur = 0;
    q.fillStyle = BL0; q.fillRect(70, 170, 372, 240); const ph = plate(q, 256, 268, 330); tagline(q, 256, 268 + ph / 2 + 34, 21); q.fillStyle = '#ff2a18'; q.shadowColor = '#ff2a18'; q.shadowBlur = 14; q.fillRect(70, 440, 150, 9); q.fillRect(292, 440, 150, 9); for (const x of [34, 478]) for (const y of [470, 504]) { q.beginPath(); q.arc(x, y, 13, 0, 7); q.fill(); } q.shadowBlur = 0; });
  const front = tex(512, 532, (q, w, h) => { q.fillStyle = BL0; q.fillRect(0, 0, w, h); blocks(q, w, h, 38, 33, (x, y) => y > 330 ? .3 : 0); q.fillStyle = '#0a1420'; q.beginPath(); q.roundRect(26, 96, w - 52, 230, 20); q.fill(); const gr = q.createLinearGradient(0, 96, 0, 326); gr.addColorStop(0, 'rgba(120,170,210,.45)'); gr.addColorStop(1, 'rgba(255,220,160,.2)'); q.fillStyle = gr; q.beginPath(); q.roundRect(38, 108, w - 76, 206, 14); q.fill(); q.fillStyle = '#0a0c10'; q.fillRect(60, 24, w - 120, 58); q.fillStyle = '#ffb020'; q.shadowColor = '#ffb020'; q.shadowBlur = 8; q.textAlign = 'center'; q.textBaseline = 'middle'; q.font = '700 36px "IBM Plex Mono",monospace'; q.fillText('01  FAL EXPRESS', w / 2, 54); q.shadowBlur = 0; q.fillStyle = '#fff6dc'; q.shadowColor = '#fff6dc'; q.shadowBlur = 18; for (const x of [70, w - 70]) { q.beginPath(); q.roundRect(x - 44, 420, 88, 40, 10); q.fill(); } q.shadowBlur = 0; });
  const plain = new T.MeshStandardMaterial({ color: 0x8fc7f2, roughness: .4, metalness: .15 }), body = new T.Mesh(new T.BoxGeometry(L, Hh, W, 10, 1, 1), [front, rear, plain, K.rubber, side(5), side(9, true)]); body.position.y = y0 + Hh / 2; g.add(body);
  const ac = new T.Mesh(new T.BoxGeometry(2.6, .28, 1.7), plain); ac.position.set(-2.6, y0 + Hh + .14, 0); const ac2 = new T.Mesh(new T.BoxGeometry(1.5, .2, 1.5), plain); ac2.position.set(2.4, y0 + Hh + .1, 0); g.add(ac, ac2);
  for (const x of [L * .27, -L * .33]) for (const z of [-1, 1]) { const wl = new T.Mesh(K.wheel, K.rubber); wl.scale.set(.5, .3, .5); wl.rotation.x = Math.PI / 2; wl.position.set(x, .5, z * (W / 2 - .14)); const hb = new T.Mesh(K.wheel, K.hub); hb.scale.set(.27, .31, .27); hb.rotation.x = Math.PI / 2; hb.position.copy(wl.position); g.add(wl, hb); }
  for (const z of [-.85, .85]) { const a = new T.Sprite(K.gh); a.scale.set(.9, .4, 1); a.position.set(L / 2 + .3, .95, z); const b = new T.Sprite(K.gt); b.scale.set(.7, .3, 1); b.position.set(-L / 2 - .3, .8, z); g.add(a, b); }
  for (const z of [-1, 1]) { const mr = new T.Mesh(K.box, K.rubber); mr.scale.set(.12, .34, .2); mr.position.set(L / 2 - .2, 2.3, z * (W / 2 + .16)); g.add(mr); }
  const u = new T.Mesh(K.flat, K.under); u.rotation.x = -Math.PI / 2; u.scale.set(L * 1.04, W * 1.08, 1); u.position.y = .012; u.renderOrder = 2; g.add(u);
  const p = new T.Mesh(K.flat, K.pool); p.rotation.x = -Math.PI / 2; p.scale.set(13, 5, 1); p.position.set(L / 2 + 6.4, .02, 0); p.renderOrder = 3; g.add(p);
  if (img && !img.naturalWidth) img.addEventListener('load', () => draws.forEach(f => f()));
  g.userData.recolor = i => { const P = PALS[(i == null ? Math.random() * PALS.length | 0 : i) % PALS.length]; if (P[0] === BL0) return; [BL0, B1, B2, B3] = P; plain.color.set(BL0); draws.forEach(f => f()); };
  g.scale.setScalar(.9); return g;
}
function makeCar(type, color) {
  if (type === 'adbus') return makeBus();
  const ad = type === 'adtruck'; if (ad) color = 0x8fc7f2; const c = CARS[ad ? 'truck' : type], K = carKit(), g = new T.Group(), paint = new T.MeshStandardMaterial({ color, metalness: .4, roughness: .5 });
  const half = c.L / 2, bodyTop = Math.max(...c.body.map(q => q[1])), bodyLow = Math.min(...c.body.map(q => q[1]));
  const ext = (pts, wd, mat, cab) => { const s = new T.Shape(), n = pts.length, R = cab ? .16 : .13;
    pts.forEach(([x, y], i) => { const p0 = pts[(i + n - 1) % n], q = pts[(i + 1) % n], a = Math.hypot(x - p0[0], y - p0[1]), b = Math.hypot(q[0] - x, q[1] - y), r = Math.min(R, a / 2.2, b / 2.2), ax = x + (p0[0] - x) / a * r, ay = y + (p0[1] - y) / a * r, bx2 = x + (q[0] - x) / b * r, by2 = y + (q[1] - y) / b * r; if (i) s.lineTo(ax, ay); else s.moveTo(ax, ay); s.quadraticCurveTo(x, y, bx2, by2); }); s.closePath();
    const geo = new T.ExtrudeGeometry(s, { depth: wd - .22, bevelEnabled: true, bevelSize: .05, bevelThickness: .11, bevelSegments: 4, curveSegments: 6 }); geo.translate(0, 0, -(wd - .22) / 2);
    const P = geo.attributes.position, y0 = cab ? pts[0][1] : bodyLow, y1 = cab ? pts[1][1] : bodyTop;
    for (let i = 0; i < P.count; i++) { const x = P.getX(i), y = P.getY(i); let k = cab ? 1 - .21 * sstep(y0, y1, y) : 1 - .07 * sstep(y1 - .22, y1 + .02, y) - .06 * sstep(y0 + .22, y0, y); const e = sstep(.52, 1.02, Math.abs(x) / half); k *= 1 - (c.box ? .08 : .17) * e * e; P.setZ(i, P.getZ(i) * k); }
    geo.computeVertexNormals(); const m = new T.Mesh(geo, mat); g.add(m); return m; };
  const bx = (mat, sx, sy, sz, x, y, z) => { const m = new T.Mesh(K.box, mat); m.scale.set(sx, sy, sz); m.position.set(x, y, z); g.add(m); return m; };
  ext(c.body, c.W, paint); ext(c.cab, c.W - .14, K.glass, true);
  { const top = c.cab[1], top2 = c.cab[2], tw = (c.W - .14) * .79, rf = new T.Mesh(new T.BoxGeometry(top2[0] - top[0] - .16, .06, tw - .06, 1, 1, 1), paint); rf.position.set((top[0] + top2[0]) / 2, top[1] + .045, 0); g.add(rf);
    /* pillars follow the glass: thin body-colour strips at the front, middle and rear of the cabin */
    for (const fx2 of c.box ? [] : [.12, .5, .9]) { const x = lerp(c.cab[0][0], c.cab[3][0], fx2), hgt = top[1] - c.cab[0][1]; for (const z of [-1, 1]) { const pl = bx(paint, .07, hgt * 1.02, .03, x + (fx2 < .3 ? .2 : fx2 > .8 ? -.24 : 0), c.cab[0][1] + hgt / 2, z * ((c.W - .14) / 2 * .9)); pl.rotation.x = z * -.2; pl.rotation.z = fx2 < .3 ? -.5 : fx2 > .8 ? .55 : 0; } }
    if (!c.box) { for (const z of [-1, 1]) { bx(paint, .13, .08, .17, c.cab[3][0] - .3, c.cab[0][1] + .1, z * (c.W / 2 + .03)); const arch = new T.Mesh(K.wheel, K.rubber); arch.scale.set(c.r * 1.27, .05, c.r * 1.27); arch.rotation.x = Math.PI / 2; for (const x of [c.L * .31, -c.L * .3]) { const a2 = arch.clone(); a2.position.set(x, c.r * 1.02, z * (c.W / 2 - .045)); g.add(a2); } }
      bx(K.rubber, .16, .17, c.W * .86, half - .03, bodyLow + .1, 0); bx(K.rubber, .16, .17, c.W * .86, -half + .03, bodyLow + .1, 0); bx(K.rubber, c.L * .5, .05, c.W + .01, 0, bodyLow + .03, 0);
      if (c.wing) { bx(paint, c.wing[2], .035, c.W * .9, c.wing[0], c.wing[1], 0); for (const z of [-1, 1]) bx(paint, .05, c.wing[1] - c.body[1][1] - .02, .04, c.wing[0], (c.wing[1] + c.body[1][1]) / 2 + .02, z * c.W * .36); }
      bx(K.tail, .04, .05, c.W * .5, -half - .005, c.body[1][1] - .06, 0); bx(K.glass, .04, .13, c.W * .44, half + .0, c.body[c.body.length - 2][1] - .06, 0); } }
  if (c.box) { bx(new T.MeshStandardMaterial({ color: ad ? 0x8fc7f2 : 0xc9ccd0, roughness: ad ? .4 : .6, metalness: .2 }), 5.1, 2.5, c.W, -1.15, 2.0, 0); bx(K.rubber, 7.2, .28, 1.2, 0, .62, 0); for (const z of [-c.W / 2, c.W / 2]) for (let k = 0; k < 4; k++) bx(new T.MeshBasicMaterial({ color: hot(0xffa030, 1.5) }), .12, .06, .03, -3.4 + k * 1.5, .78, z); }
  const front = c.L / 2, rear = c.box ? -3.7 : -c.L / 2, lzk = c.box ? 1 : .86, ax = c.box ? [2.7, -2.4, -3.1] : [c.L * .31, -c.L * .3];
  for (const x of ax) for (const z of [-1, 1]) { const wl = new T.Mesh(K.wheel, K.rubber); wl.scale.set(c.r, .24, c.r); wl.rotation.x = Math.PI / 2; wl.position.set(x, c.r, z * (c.W / 2 - .1)); const hb = new T.Mesh(K.wheel, K.hub); hb.scale.set(c.r * .56, .25, c.r * .56); hb.rotation.x = Math.PI / 2; hb.position.copy(wl.position); g.add(wl, hb); }
  const hy = c.box ? .82 : c.body[c.body.length - 2][1] - .06, ty = c.box ? .9 : c.body[1][1] - .06, lz = (c.W / 2 - .3) * lzk;
  for (const z of [-lz, lz]) {
    bx(K.head, .06, .13, .36, front + .02, hy, z); bx(K.tail, .06, .12, .4, rear - .02, ty, z);
    const a = new T.Sprite(K.gh); a.scale.set(.7, .3, 1); a.position.set(front + .3, hy, z); const b = new T.Sprite(K.gt); b.scale.set(.6, .24, 1); b.position.set(rear - .3, ty, z); g.add(a, b);
  }
  bx(K.plate, .03, .13, .36, rear - .03, ty - .22, 0);
  if (ad) { /* full vinyl wrap in the fal campaign style: sky blue, pixel blocks, the logo in a blue plate, the tagline in boxed words */
    const img = $('fallogo'), wraps = [];
    const wrap = (w, h, seed) => { const cv = document.createElement('canvas'); cv.width = w; cv.height = h; const tx = new T.CanvasTexture(cv); tx.colorSpace = T.SRGBColorSpace; tx.anisotropy = QUAL.aniso;
      const draw = () => { const q = cv.getContext('2d'), r = rng(seed), cell = h / 8, cx = w / 2; q.fillStyle = '#8fc7f2'; q.fillRect(0, 0, w, h);
        for (let gx = 0; gx < w / cell; gx++) for (let gy = 0; gy < 8; gy++) { const edge = Math.abs(gx * cell + cell / 2 - cx) / (w / 2), p0 = .08 + .5 * edge * edge + (gy === 0 || gy === 7 ? .12 : 0), v = r(); if (v < p0) { q.fillStyle = v < p0 * .4 ? '#1f5fd0' : v < p0 * .7 ? '#5a9be8' : '#d6ebfb'; q.fillRect(gx * cell, gy * cell, cell, cell); } }
        const pw = Math.min(w * .46, h * 1.05), ph = pw * .44, px = cx - pw / 2, py = h * .42 - ph / 2; q.fillStyle = '#8fc7f2'; q.fillRect(px - cell * .5, py - cell * .4, pw + cell, ph + cell * 1.9); q.fillStyle = '#1f5fd0'; q.beginPath(); q.roundRect(px, py, pw, ph, ph * .08); q.fill();
        if (img && img.naturalWidth) { const lh = ph * .62, lw = lh * img.naturalWidth / img.naturalHeight, k = Math.min(1, pw * .84 / lw); q.drawImage(img, cx - lw * k / 2, py + ph / 2 - lh * k / 2, lw * k, lh * k); } else { q.fillStyle = '#fff'; q.textAlign = 'center'; q.textBaseline = 'middle'; q.font = `700 ${ph * .6}px "Barlow Condensed",sans-serif`; q.fillText('fal', cx, py + ph / 2); }
        const words = ['Build,', 'deploy,', 'train', 'on', 'fal.ai.'], fs = ph * .2; q.font = `500 ${fs}px "IBM Plex Mono",ui-monospace,monospace`; q.textBaseline = 'middle'; q.textAlign = 'left'; const gap = fs * .28, ws = words.map(s => q.measureText(s).width + fs * .5), tot = ws.reduce((a, b) => a + b, 0) + gap * 4; let x = cx - tot / 2; const y = py + ph + fs * 1.15;
        words.forEach((s, i) => { q.fillStyle = '#1f5fd0'; q.fillRect(x, y - fs * .68, ws[i], fs * 1.36); q.fillStyle = '#eaf4ff'; q.fillText(s, x + fs * .25, y + fs * .04); x += ws[i] + gap; }); tx.needsUpdate = true; };
      draw(); wraps.push(draw); return new T.MeshStandardMaterial({ map: tx, emissive: 0xffffff, emissiveMap: tx, emissiveIntensity: .42, roughness: .38, metalness: .1 }); };
    const side = wrap(1024, 512, 5), rearM = wrap(512, 512, 9); if (img && !img.naturalWidth) img.addEventListener('load', () => wraps.forEach(f => f()));
    for (const z of [-1, 1]) { const pl = new T.Mesh(new T.PlaneGeometry(5.1, 2.5), side); pl.position.set(-1.15, 2.0, z * (c.W / 2 + .012)); if (z < 0) pl.rotation.y = Math.PI; g.add(pl); }
    const rp = new T.Mesh(new T.PlaneGeometry(c.W, 2.5), rearM); rp.rotation.y = -Math.PI / 2; rp.position.set(-3.712, 2.0, 0); g.add(rp);
    /* cab doors carry the blocks too */
    for (const z of [-1, 1]) for (const [dx, dy, col] of [[0, 0, 0x1f5fd0], [.34, .3, 0xd6ebfb], [-.3, .32, 0x5a9be8], [.3, -.28, 0x5a9be8]]) { const b = new T.Mesh(K.flat, new T.MeshStandardMaterial({ color: col, roughness: .4 })); b.scale.set(.3, .3, 1); b.position.set(2.5 + dx, .98 + dy * .6, z * (c.W / 2 - .02)); if (z < 0) b.rotation.y = Math.PI; g.add(b); } }
  const u = new T.Mesh(K.flat, K.under); u.rotation.x = -Math.PI / 2; u.scale.set(c.L * 1.04, c.W * 1.08, 1); u.position.y = .012; u.renderOrder = 2; g.add(u);
  const p = new T.Mesh(K.flat, K.pool); p.rotation.x = -Math.PI / 2; p.scale.set(13, 5, 1); p.position.set(front + 6.4, .02, 0); p.renderOrder = 3; g.add(p);
  const pr = new T.Mesh(K.flat, K.poolR); pr.rotation.x = -Math.PI / 2; pr.rotation.z = Math.PI; pr.scale.set(3.4, 3, 1); pr.position.set(rear - 1.6, .02, 0); pr.renderOrder = 3; g.add(pr);
  g.scale.setScalar(.9); g.traverse(o => { if (o.isMesh && o.material && !o.material.transparent && o.geometry.type !== 'PlaneGeometry') o.castShadow = true; });
  if (CARMESH_OF[type]) { g.userData.car = { type, color, L: c.L }; CARGROUPS.push(g); if (CARGEO) carSwap(g); }
  return g;
}
/* generated car bodies: two unbranded shapes, tinted per car, swapped in for the hand-built ones once their file has loaded */
CARS.race2 = Object.assign({}, CARS.race1, { L: 4.7 }); CARS.race3 = Object.assign({}, CARS.race1, { L: 4.6 }); CARS.kei = Object.assign({}, CARS.hatch, { L: 3.4 }); CARS.rally = Object.assign({}, CARS.hatch, { L: 4.0 }); CARS.kaido = Object.assign({}, CARS.race1, { L: 4.3 });
const CARMESH_OF = { sedan: 'a', hatch: 'a', lift: 'a', wedge: 'b', coupe: 'b', race1: 'c', race2: 'd', race3: 'e', kei: 'f', rally: 'g', kaido: 'h' }, CARGROUPS = []; let CARGEO = null;
function carSwap(g) { const u = g.userData.car, d = CARGEO[CARMESH_OF[u.type]]; if (!d || u.done) return; u.done = true; const K = carKit();
  for (const o of g.children) if (o.isMesh && o.geometry !== K.flat) o.visible = false;
  const m = new T.Mesh(d.geo, new T.MeshPhysicalMaterial({ map: d.tex, color: /^race/.test(u.type) ? new T.Color(0xffffff) : /^k|^rally/.test(u.type) ? new T.Color(u.color) : new T.Color(u.color).lerp(new T.Color(0xffffff), .12), metalness: .32, roughness: .52, clearcoat: .35, clearcoatRoughness: .35 })); m.scale.setScalar(u.L / d.L * (u.type === 'hatch' ? 1.05 : 1)); m.castShadow = true; g.add(m); }
function carsLoad() { const s = document.createElement('script'); s.src = 'cars.js'; s.onload = () => { try { const b64 = x => { const bs = atob(x), u8 = new Uint8Array(bs.length); for (let i = 0; i < bs.length; i++) u8[i] = bs.charCodeAt(i); return u8; }, out = {};
    for (const k in window.CAR_MESH) { const c = window.CAR_MESH[k], q = new Int16Array(b64(c.p).buffer), pos = new Float32Array(q.length); for (let i = 0; i < q.length; i++) pos[i] = q[i] / 32767 * 4; const geo = new T.BufferGeometry(); geo.setAttribute('position', new T.BufferAttribute(pos, 3)); geo.setAttribute('uv', new T.BufferAttribute(new Uint16Array(b64(c.u).buffer), 2, true)); geo.setIndex(new T.BufferAttribute(new Uint16Array(b64(c.i).buffer), 1)); geo.computeVertexNormals(); geo.computeBoundingBox();
      const tex = new T.Texture(), im = new Image(); im.onload = () => { tex.image = im; tex.needsUpdate = true; }; im.src = 'data:image/jpeg;base64,' + c.j; tex.flipY = false; tex.colorSpace = T.SRGBColorSpace; tex.anisotropy = 4; out[k] = { geo, tex, L: geo.boundingBox.max.x - geo.boundingBox.min.x }; }
    window.CAR_MESH = null; CARGEO = out; CARGROUPS.forEach(carSwap); BENDS.dirty = true; } catch (e) { console.warn('cars', e); } }; document.head.appendChild(s); }
setTimeout(carsLoad, 2500);
const PAINTS = [0xe8e8ea, 0x9aa0a8, 0x15171c, 0x1d3a6a, 0x8a1418, 0xf2c21a, 0x2a5a48, 0xdadce0];
function traffic(M, list) {
  M.cars = M.cars || [];
  list.forEach(([type, z, v, x, col], i) => { const o = makeCar(type, col || PAINTS[(i * 3 + (M.seed || 0)) % PAINTS.length]); if (v < 0) o.rotation.y = Math.PI; o.position.z = z; M.group.add(o); M.cars.push({ o, wx: x, v, len: CARS[type === 'adtruck' ? 'truck' : type].L * .9, tz: z, kind: type, off: type === 'adtruck' }); });
}

/* ---------- dash: gearbox, revs, odometer, battery, temperature, warning lamps ---------- */
const DASH = { gear: 0, rpm: 1100, shift: 0, cruise: 0, odo: 1988, trip: 0, batt: .92, temp: .3, tc: 0, t: 0, last: -1, lamps: [0, 0, 0, 0, 0, 0], d0: sim.s.dist, saved: 0 };
const VMAX = [0, 62, 100, 138, 174, 208, 244];
try { const o = parseFloat(localStorage.getItem('bench-odo')); if (o > 1988 && o < 9e5) DASH.odo = o; } catch (e) {}
const dispMesh = app.meshes.find(m => m.name === 'display'), dispMat = dispMesh && dispMesh.userData.mat, dispTex = dispMat && (dispMat.emissiveMap || dispMat.map), dctx = dispTex && dispTex.image && dispTex.image.getContext ? dispTex.image.getContext('2d') : null;
const leds = app.meshes.filter(m => m.name === 'warnLed').map(m => m.userData.mat);
function updDash(dt, sdt) {
  const D = DASH, riding = ctl.ride, v = riding ? sim.s.v : 0, kmh = v * 3.6, ax = riding ? sim.s.ax : 0, dd = Math.max(0, sim.s.dist - D.d0); D.d0 = sim.s.dist; D.t += dt;
  D.odo += dd / 1e3; D.trip += dd / 1e3;
  /* gearbox: hold a gear until revs say otherwise, short-shift when cruising, kick down under load */
  const rpmIn = g => g ? kmh / VMAX[g] * 11000 : 1100;
  if (!riding || (kmh < 1.5 && ctl.speed < .5)) D.gear = 0;
  else {
    if (D.gear === 0) D.gear = 1;
    D.cruise = Math.abs(ax) < .35 ? D.cruise + sdt : 0;
    if (D.shift <= 0) {
      const rp = rpmIn(D.gear);
      if (D.gear < 6 && (rp > 9600 || (D.cruise > .9 && rpmIn(D.gear + 1) > 3600))) { D.gear++; D.shift = .2; }
      else if (D.gear > 1 && (rp < 2700 || (ax > 2.2 && rpmIn(D.gear - 1) < 8200 && rp < 5200) || (ctl.brake > 0 && rpmIn(D.gear - 1) < 9000 && rp < 6200))) { D.gear--; D.shift = .16; }
    }
  }
  D.shift = Math.max(0, D.shift - sdt);
  const tgt = D.gear ? clamp(rpmIn(D.gear), 1100, 12000) - (D.shift > 0 ? 900 : 0) : (riding ? 1100 : 0);
  D.rpm += (tgt - D.rpm) * Math.min(1, sdt * (D.shift > 0 ? 22 : 9));
  /* energy and heat */
  const load = Math.max(0, ax) / 5, drag = Math.pow(kmh / 160, 2);
  D.batt = clamp(D.batt + sdt * (riding ? -(drag * .0021 + load * .0016 + .00004) + (ax < -2 ? .0009 * -ax / 7 : 0) : .004), .06, 1);
  const heat = riding ? .26 + .5 * Math.pow(D.rpm / 11000, 1.6) + .22 * load - .16 * Math.min(1, kmh / 200) : .12;
  D.temp += (clamp(heat, 0, 1) - D.temp) * Math.min(1, sdt / 7);
  const st = bike.state; if (riding && (st.frontTravel > .03 || st.rearTravel > .03)) D.tc = .45; D.tc = Math.max(0, D.tc - dt);
  const blink = (D.t * 3 % 1) < .5, dark = S.env === 'night' && S.map !== 'salt' && S.map !== 'coast';
  D.lamps = [D.gear === 0 ? 1 : 0, (D.tc > 0 || (D.batt < .18 && blink)) ? 1 : 0, (Math.abs(S.lean) > .12 && blink) ? 1 : 0, ctl.brake > 0 ? 1 : 0, (D.rpm > 9800 && (D.t * 9 % 1) < .5) || D.temp > .86 ? 1 : 0, dark ? 1 : 0];
  if (leds.length >= 5) [0, 1, 4, 5, 2].forEach((li, i) => { leds[i].emissiveIntensity = D.lamps[li] ? 1.8 : .06; });
  if (D.t - D.saved > 6) { D.saved = D.t; try { localStorage.setItem('bench-odo', D.odo.toFixed(3)); } catch (e) {} }
  if (dctx && D.t - D.last > (small ? .08 : .05)) { D.last = D.t; drawDash(kmh); dispTex.needsUpdate = true; }
  updCockpit();
}
/* the display is drawn at twice the old resolution on a canvas that matches the panel's real shape */
const DW = 630, DH = 400, DS = 2; let dashGrid = null;
if (dctx) { const c = dispTex.image; c.width = DW * DS; c.height = DH * DS; dispTex.dispose(); dispTex.anisotropy = QUAL.aniso; dispTex.needsUpdate = true; }
function drawDash(kmh) {
  const g = dctx, D = DASH, F = '"Helvetica Neue",Arial,sans-serif', ox = 59, GREY = '#c27a2c', CY = '#ff8a14', st = bike.state || {}, lean = S.lean || 0, ax = ctl.ride ? sim.s.ax || 0 : 0;
  g.setTransform(DS, 0, 0, DS, 0, 0); g.globalAlpha = 1; g.shadowBlur = 0; g.fillStyle = '#070503'; g.fillRect(0, 0, DW, DH);
  { const bg = g.createRadialGradient(307, 215, 20, 307, 215, 330); bg.addColorStop(0, 'rgba(120,52,0,.36)'); bg.addColorStop(1, 'rgba(4,7,12,0)'); g.fillStyle = bg; g.fillRect(0, 0, DW, DH); }
  if (!DASH.hex) { const c = document.createElement('canvas'); c.width = 42; c.height = 72; const q = c.getContext('2d'); q.strokeStyle = 'rgba(255,138,20,.09)'; q.lineWidth = 1; for (const [ox2, oy2] of [[0, 0], [21, 36], [-21, 36], [0, 72], [42, 0], [42, 72]]) { q.beginPath(); for (let k = 0; k < 6; k++) { const a = Math.PI / 3 * k + Math.PI / 6, x = ox2 + 21 + Math.cos(a) * 23, y = oy2 + Math.sin(a) * 23; k ? q.lineTo(x, y) : q.moveTo(x, y); } q.closePath(); q.stroke(); } DASH.hex = g.createPattern(c, 'repeat'); } g.fillStyle = DASH.hex; g.fillRect(0, 0, DW, DH);
  { g.save(); g.beginPath(); g.rect(14, DH - 22, DW - 28, 6); g.clip(); for (let x = -20; x < DW; x += 16) { g.fillStyle = '#ff8a14'; g.beginPath(); g.moveTo(x, DH - 16); g.lineTo(x + 8, DH - 16); g.lineTo(x + 14, DH - 22); g.lineTo(x + 6, DH - 22); g.closePath(); g.fill(); } g.restore(); }
  g.strokeStyle = '#6a3a0a'; g.lineWidth = 2; g.strokeRect(8, 8, DW - 16, DH - 16); g.strokeStyle = '#3a2006'; g.lineWidth = 1; g.strokeRect(13, 13, DW - 26, DH - 26);
  for (const [x, y] of [[8, 8], [DW - 8, 8], [8, DH - 8], [DW - 8, DH - 8]]) { g.fillStyle = CY; g.fillRect(x - 5, y - 1, 10, 2); g.fillRect(x - 1, y - 5, 2, 10); }
  g.textBaseline = 'middle';
  /* top strip: clock, air temperature, ride mode, map */
  { const d = new Date(), hh = String(d.getHours()).padStart(2, '0'), mm = String(d.getMinutes()).padStart(2, '0'); g.textAlign = 'left'; g.fillStyle = '#ffd9a0'; g.font = `700 17px ${F}`; g.fillText(hh + ((D.t * 2 % 2) < 1 ? ':' : ' ') + mm, 26, 33);
    g.fillStyle = GREY; g.font = `700 10px ${F}`; g.fillText(`AIR ${({ snow: -4, lava: 41, salt: 33, coast: 24, forest: 16 })[S.map] || 19}°C`, 26, 52); g.fillText(isWetSafe() ? 'ROAD WET' : 'ROAD DRY', 26, 66);
    g.textAlign = 'right'; const mode = kmh > 140 ? 'RACE' : kmh > 70 ? 'SPORT' : 'STREET'; g.font = `800 11px ${F}`; const mw = g.measureText(mode).width + 14; g.fillStyle = mode === 'RACE' ? '#ff4a3a' : CY; g.fillRect(DW - 26 - mw, 24, mw, 18); g.fillStyle = '#070503'; g.fillText(mode, DW - 33, 34);
    g.fillStyle = GREY; g.font = `700 10px ${F}`; g.fillText((typeof MAPNAME !== 'undefined' && MAPNAME[S.map]) || 'TEST BENCH', DW - 26, 52); g.fillStyle = '#4ade80'; g.beginPath(); g.arc(DW - 30, 66, 3, 0, 7); g.fill(); g.fillStyle = '#ffd9a0'; g.fillText('KEY PAIRED  @hubie', DW - 38, 66); }
  g.fillStyle = GREY; g.textAlign = 'left'; g.font = `700 13px ${F}`; g.fillText('x1000 r/min', 40 + ox, 39);
  /* rev arc */
  const cx = 248 + ox, cy = 236, N = 48, lit = D.rpm / 12000 * N, shiftNow = D.rpm > 9800 && (D.t * 9 % 1) < .5;
  for (let i = 0; i < N; i++) {
    const a0 = Math.PI * (1.02 - (i + .12) / N * 1.04), a1 = Math.PI * (1.02 - (i + .88) / N * 1.04), red = i >= 40, on = i < lit;
    g.fillStyle = on ? (red || shiftNow ? '#ff4a3a' : i > lit - 1.5 ? '#ffe0a0' : CY) : (red ? '#4a1518' : '#3a2208');
    g.beginPath(); g.arc(cx, cy, 168, -a0, -a1); g.arc(cx, cy, 138, -a1, -a0, true); g.closePath(); g.fill();
  }
  g.strokeStyle = '#6a3a0a'; g.lineWidth = 1.5; g.beginPath(); g.arc(cx, cy, 132, -Math.PI * 1.02, Math.PI * .02); g.stroke();
  for (let k = 0; k <= 24; k++) { const a = Math.PI * (1.02 - k / 24 * 1.04), r0 = 172, r1 = k % 2 ? 176 : 180; g.strokeStyle = k >= 20 ? '#ff4a3a' : GREY; g.lineWidth = k % 2 ? 1 : 2; g.beginPath(); g.moveTo(cx + Math.cos(a) * r0, cy - Math.sin(a) * r0); g.lineTo(cx + Math.cos(a) * r1, cy - Math.sin(a) * r1); g.stroke(); }
  g.fillStyle = GREY; g.font = `700 14px ${F}`; g.textAlign = 'center';
  for (let k = 0; k <= 12; k += 2) { if (k === 10) continue; const a = Math.PI * (1.02 - k / 12 * 1.04); g.fillText(String(k), cx + Math.cos(a) * 192, cy - Math.sin(a) * 192); }
  /* speed, with tenths so it never sits still */
  g.textAlign = 'right'; g.fillStyle = '#ffffff'; g.shadowColor = 'rgba(255,170,60,.8)'; g.shadowBlur = 14; g.font = `italic 800 ${kmh >= 99.5 ? 84 : 104}px ${F}`; g.fillText(String(Math.floor(kmh + .05)), 310 + ox, 212);
  g.shadowBlur = 6; g.textAlign = 'left'; g.fillStyle = '#ffe0a0'; g.font = `italic 800 30px ${F}`; g.fillText('.' + Math.floor((kmh + .05) * 10 % 10), 313 + ox, 196);
  g.shadowBlur = 0; g.fillStyle = CY; g.font = `700 18px ${F}`; g.fillText('km/h', 318 + ox, 240);
  g.fillStyle = GREY; g.font = `700 13px ${F}`; g.fillText('GEAR', 392 + ox, 146);
  g.fillStyle = D.shift > 0 ? CY : '#ffffff'; g.shadowColor = 'rgba(255,170,60,.8)'; g.shadowBlur = 10; g.font = `800 58px ${F}`; g.textAlign = 'center'; g.fillText(D.gear ? String(D.gear) : 'N', 414 + ox, 190); g.shadowBlur = 0;
  g.strokeStyle = '#6a3a0a'; g.lineWidth = 1; g.strokeRect(388 + ox, 158, 52, 62); g.font = `700 9px ${F}`; g.fillStyle = GREY; for (let i = 1; i <= 6; i++) { g.fillStyle = i === D.gear ? CY : '#4a2a08'; g.fillRect(389 + ox + (i - 1) * 8.6, 224, 6.6, 3); }
  /* lean gauge, left */
  { const lx = 62, ly = 196, R = 36, deg = lean * 57.3; g.strokeStyle = '#6a3a0a'; g.lineWidth = 5; g.beginPath(); g.arc(lx, ly, R, Math.PI * 1.1, Math.PI * 1.9); g.stroke();
    g.strokeStyle = Math.abs(deg) > 30 ? '#ff4a3a' : CY; g.beginPath(); const a0 = -Math.PI / 2, a1 = a0 + clamp(deg / 50, -1, 1) * Math.PI * .4; g.arc(lx, ly, R, Math.min(a0, a1), Math.max(a0, a1)); g.stroke();
    for (let k = -4; k <= 4; k++) { const a = -Math.PI / 2 + k / 4 * Math.PI * .4; g.strokeStyle = GREY; g.lineWidth = k % 2 ? 1 : 1.6; g.beginPath(); g.moveTo(lx + Math.cos(a) * (R + 5), ly + Math.sin(a) * (R + 5)); g.lineTo(lx + Math.cos(a) * (R + (k % 2 ? 8 : 11)), ly + Math.sin(a) * (R + (k % 2 ? 8 : 11))); g.stroke(); }
    g.save(); g.translate(lx, ly); g.rotate(clamp(deg / 50, -1, 1) * Math.PI * .4); g.fillStyle = '#ffd9a0'; g.beginPath(); g.moveTo(0, -R + 8); g.lineTo(-5, -4); g.lineTo(5, -4); g.closePath(); g.fill(); g.fillRect(-13, -3, 26, 3); g.restore();
    g.textAlign = 'center'; g.fillStyle = GREY; g.font = `700 10px ${F}`; g.fillText('LEAN', lx, ly + 16); g.fillStyle = '#ffd9a0'; g.font = `800 17px ${F}`; g.fillText(Math.abs(Math.round(deg)) + '°' + (Math.abs(deg) < .5 ? '' : deg > 0 ? ' R' : ' L'), lx, ly + 34);
    D.leanMax = Math.max((D.leanMax || 0) * .9995, Math.abs(deg)); g.fillStyle = GREY; g.font = `700 9px ${F}`; g.fillText('MAX ' + Math.round(D.leanMax) + '°', lx, ly + 50); }
  /* g meter, right */
  { const gx = 532, gy = 122, s = 70, mx = gx + s / 2, my = gy + s / 2, gl = Math.tan(lean) * .9, gf = ax / 9.8; g.strokeStyle = '#6a3a0a'; g.lineWidth = 1; g.strokeRect(gx, gy, s, s); g.beginPath(); g.moveTo(mx, gy); g.lineTo(mx, gy + s); g.moveTo(gx, my); g.lineTo(gx + s, my); g.stroke(); for (const rr of [14, 28]) { g.beginPath(); g.arc(mx, my, rr, 0, 7); g.stroke(); }
    D.gx = (D.gx || 0) + (clamp(gl, -1.2, 1.2) - (D.gx || 0)) * .35; D.gy = (D.gy || 0) + (clamp(-gf, -1.2, 1.2) - (D.gy || 0)) * .35; g.fillStyle = CY; g.shadowColor = CY; g.shadowBlur = 8; g.beginPath(); g.arc(mx + D.gx * 28, my + D.gy * 28, 4, 0, 7); g.fill(); g.shadowBlur = 0;
    g.textAlign = 'center'; g.fillStyle = GREY; g.font = `700 10px ${F}`; g.fillText('G-FORCE', mx, gy + s + 12); g.fillStyle = '#ffd9a0'; g.font = `800 15px ${F}`; g.fillText(Math.hypot(gl, gf).toFixed(2) + ' g', mx, gy + s + 28); }
  /* power and regeneration, speed trace */
  { const v = sim.s.v || 0, kw = ctl.ride ? (232 * ax * v + .34 * v * v * v + 9 * v) / 1000 : 0, f = clamp(Math.abs(kw) / 150, 0, 1), n = 26; D.kw = (D.kw || 0) + (kw - (D.kw || 0)) * .3; g.textAlign = 'left'; g.fillStyle = GREY; g.font = `700 11px ${F}`; g.fillText(D.kw < -1 ? 'REGEN' : 'PWR', 40 + ox, 263);
    for (let i = 0; i < n; i++) { g.fillStyle = i < f * n ? (D.kw < -1 ? '#4ade80' : i > n * .8 ? '#ff6a2a' : CY) : '#1c1206'; g.fillRect(142 + i * 6, 257, 4, 12); } g.fillStyle = '#ffd9a0'; g.font = `700 12px ${F}`; g.fillText(Math.round(D.kw) + ' kW', 304, 263);
    if (!D.hist) D.hist = []; if (D.t - (D.ht || 0) > .25) { D.ht = D.t; D.hist.push(kmh); if (D.hist.length > 64) D.hist.shift(); }
    const x0 = 372, w = 196, y0 = 284, hgt = 13, mxv = Math.max(60, ...D.hist) * 1.05; g.strokeStyle = '#4a2a08'; g.lineWidth = 1; g.strokeRect(x0, y0 - hgt - 2, w, hgt + 4); g.strokeStyle = CY; g.lineWidth = 1.5; g.beginPath(); D.hist.forEach((q, i) => { const x = x0 + w * i / 63, y = y0 - hgt * q / mxv; i ? g.lineTo(x, y) : g.moveTo(x, y); }); g.stroke(); }
  g.textAlign = 'left'; g.font = `700 13px ${F}`;
  const bar = (label, y, val, col, hotCol) => { g.fillStyle = GREY; g.fillText(label, 40 + ox, y + 1); const n = Math.round(val * 14); for (let i = 0; i < 14; i++) { g.fillStyle = i < n ? (hotCol && i >= 11 ? hotCol : col) : '#1c1206'; g.fillRect(96 + ox + i * 12, y - 8, 9, 16); } g.fillStyle = '#ffd9a0'; g.font = `700 11px ${F}`; g.fillText(label === 'BATT' ? Math.round(val * 100) + '%' : Math.round(38 + val * 74) + '°', 328, y + 1); g.font = `700 13px ${F}`; };
  bar('BATT', 296, D.batt, D.batt < .18 ? '#ffb020' : '#4ade80'); bar('TEMP', 320, D.temp, CY, '#ff6a2a');
  D.rideT = (D.rideT || 0) + (kmh > 3 ? .05 : 0);
  [['ODO', D.odo.toFixed(1).padStart(8, '0') + ' km', 296, 372], ['TRIP', D.trip.toFixed(2) + ' km', 320, 372], ['RNG', Math.round(D.batt * 268) + ' km', 296, 508], ['AVG', (D.rideT > 2 ? Math.round(D.trip / D.rideT * 3600) : 0) + ' km/h', 320, 508]].forEach(([l, v, y, x]) => { g.fillStyle = GREY; g.fillText(l, x, y + 1); g.fillStyle = '#ffd9a0'; g.fillText(v, x + 40, y + 1); });
  /* chassis line: suspension travel, tyres, bus voltage */
  { g.font = `700 10px ${F}`; const f = Math.round((st.frontTravel || 0) * 1000), r = Math.round((st.rearTravel || 0) * 1000), cells = [['FORK', f + ' mm'], ['REAR', r + ' mm'], ['TYRE F', (2.3 + D.temp * .12).toFixed(2)], ['TYRE R', (2.5 + D.temp * .16).toFixed(2) + ' bar'], ['BUS', (11.9 + D.batt * 1.1).toFixed(1) + ' V'], ['TC', D.tc > 0 ? 'ACTIVE' : 'ARMED']]; let x = 26; g.fillStyle = '#3a2006'; g.fillRect(22, 336, DW - 44, 1);
    for (const [l, v] of cells) { g.fillStyle = GREY; g.fillText(l, x, 346); const lw = g.measureText(l).width + 5; g.fillStyle = l === 'TC' && D.tc > 0 ? '#facc15' : '#ffd9a0'; g.fillText(v, x + lw, 346); x += lw + g.measureText(v).width + 16; } }
  const blink = (D.t * 3 % 1) < .5, cols = [['#22c55e', '#0c3a1c', 'N'], ['#facc15', '#3d3206', 'TC'], ['#22c55e', '#0c3a1c', 'TURN'], ['#f97316', '#40200a', 'BRK'], ['#ef4444', '#3c1010', 'REV'], ['#3b82f6', '#0e2040', 'BEAM'], ['#facc15', '#3d3206', 'ABS'], ['#4ade80', '#0c3a1c', 'ECO']], lamps = D.lamps.concat([ctl.brake > 0 && kmh > 30 && blink ? 1 : 0, D.cruise > 2.5 && kmh > 20 ? 1 : 0]);
  g.textAlign = 'center'; g.font = `800 11px ${F}`;
  cols.forEach(([on, off, label], i) => { const x = 28 + i * 72.4, lit2 = lamps[i]; g.fillStyle = lit2 ? on : off; g.fillRect(x, 358, 60, 20); g.fillStyle = lit2 ? '#070503' : 'rgba(255,255,255,.28)'; g.fillText(label, x + 30, 369); });
  /* panel grain: faint scan lines */
  if (!dashGrid) { const c = document.createElement('canvas'); c.width = 4; c.height = 4; const q = c.getContext('2d'); q.fillStyle = 'rgba(0,0,0,.2)'; q.fillRect(0, 3, 4, 1); q.fillStyle = 'rgba(0,0,0,.07)'; q.fillRect(3, 0, 1, 4); dashGrid = g.createPattern(c, 'repeat'); }
  g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = dashGrid; g.fillRect(0, 0, DW * DS, DH * DS);
}
const isWetSafe = () => { try { return typeof isWet === 'function' ? isWet() : false; } catch (e) { return false; } };

/* ---------- cockpit hardware: shift lights, a guarded switch row, bezel screws, plates and brake lines ---------- */
const CK = { g: null, parts: [] };
function cockpitBuild() {
  if (CK.g || !dispMesh) return; const ch = bike.nodes.chassis, bars = bike.nodes.bars; if (!ch) return; bike.root.updateMatrixWorld(true);
  const g = CK.g = new T.Group(), pos = dispMesh.geometry.attributes.position, c = V(0, 0, 0), a = V(0, 0, 0); for (let i = 0; i < 4; i++) c.add(a.fromBufferAttribute(pos, i).applyMatrix4(dispMesh.matrixWorld)); c.multiplyScalar(.25);
  const top = V(0, 0, 0).fromBufferAttribute(pos, 0).applyMatrix4(dispMesh.matrixWorld), bot = V(0, 0, 0).fromBufferAttribute(pos, 2).applyMatrix4(dispMesh.matrixWorld), up = top.clone().sub(bot).normalize(), right = V(0, 0, 1), out = right.clone().cross(up).normalize();
  g.matrix.makeBasis(right, up, out); g.quaternion.setFromRotationMatrix(g.matrix); g.position.copy(c); scene.add(g); g.updateMatrixWorld(true);
  const metal = new T.MeshStandardMaterial({ color: 0x15171c, metalness: .7, roughness: .4 }), steel = new T.MeshStandardMaterial({ color: 0xa8adb6, metalness: .9, roughness: .28 }), o = new T.Object3D();
  const inst = (geo, mat, list) => { const m = new T.InstancedMesh(geo, mat, list.length); list.forEach((p, i) => { o.position.set(p[0], p[1], p[2]); o.rotation.set(p[3] || 0, p[4] || 0, p[5] || 0); o.scale.setScalar(p[6] || 1); o.updateMatrix(); m.setMatrixAt(i, o.matrix); }); g.add(m); return m; };
  /* shift lights under the hood */
  const ledGeo = new T.BoxGeometry(.0072, .0036, .003); CK.shift = inst(ledGeo, new T.MeshBasicMaterial({ color: 0xffffff }), Array.from({ length: 11 }, (_, i) => [(i - 5) * .0105, .0545, .004])); CK.shiftCol = [0x22ff66, 0x22ff66, 0x22ff66, 0x22ff66, 0xffc020, 0xffc020, 0xffc020, 0xff3a20, 0xff3a20, 0xff3a20, 0xff3a20].map(h => new T.Color(h));
  { const strip = new T.Mesh(new T.BoxGeometry(.124, .0075, .003), metal); strip.position.set(0, .0545, .002); g.add(strip); }
  /* bezel screws */
  inst(new T.CylinderGeometry(.0022, .0022, .002, 6), steel, [[-.0755, .046, .004], [.0755, .046, .004], [-.0755, -.046, .004], [.0755, -.046, .004], [0, .0475, .004], [0, -.0475, .004]].map(p => [p[0], p[1], p[2], Math.PI / 2, 0, 0]));
  /* switch row: printed plate, collars, toggles, status lamps */
  const xs = [-.058, -.035, -.012, .012, .035, .058], names = ['LIGHT', 'FOG', 'MAP', 'TC', 'PIT', 'AUX'];
  const plateTex = ctex(1024, 176, (q, w, h) => { q.fillStyle = '#101216'; q.fillRect(0, 0, w, h); q.strokeStyle = '#3a4048'; q.lineWidth = 3; q.strokeRect(5, 5, w - 10, h - 10); for (let i = 0; i < 2; i++) { const x0 = i ? w - 52 : 12; for (let k = 0; k < 5; k++) { q.fillStyle = k % 2 ? '#101216' : '#f2a51d'; q.beginPath(); q.moveTo(x0 + k * 8, 12); q.lineTo(x0 + k * 8 + 8, 12); q.lineTo(x0 + k * 8, h - 12); q.lineTo(x0 + k * 8 - 8, h - 12); q.closePath(); q.fill(); } }
    q.textAlign = 'center'; q.textBaseline = 'middle'; xs.forEach((x, i) => { const px = w / 2 + x / .15 * w; q.fillStyle = '#c9ced6'; q.font = '700 24px "Barlow Condensed","Arial Narrow",sans-serif'; q.fillText(names[i], px, 150); q.fillStyle = '#6a7078'; q.font = '700 15px "IBM Plex Mono",monospace'; q.fillText('ON', px - 30, 62); q.fillText('0' + (i + 1), px + 32, 62); q.strokeStyle = '#3a4048'; q.lineWidth = 2; q.beginPath(); q.arc(px, 88, 26, 0, 7); q.stroke(); }); });
  { const plate = new T.Mesh(new T.BoxGeometry(.15, .0258, .003), [metal, metal, metal, metal, new T.MeshStandardMaterial({ map: plateTex, metalness: .5, roughness: .5 }), metal]); plate.position.set(0, -.0665, .0025); g.add(plate); }
  inst(new T.CylinderGeometry(.0034, .0038, .003, 12), steel, xs.map(x => [x, -.0665, .0055, Math.PI / 2, 0, 0]));
  CK.tog = xs.map((x, i) => i % 3 !== 1); inst(new T.CylinderGeometry(.0013, .0019, .013, 8), steel, xs.map((x, i) => [x, -.0665 + (CK.tog[i] ? .0028 : -.0028), .011, Math.PI / 2 + (CK.tog[i] ? -.42 : .42), 0, 0]));
  CK.lamp = inst(new T.SphereGeometry(.0016, 8, 6), new T.MeshBasicMaterial({ color: 0xffffff }), xs.map(x => [x, -.0575, .0045]));
  /* guards either side of the row, harness under the pod */
  for (const s of [-1, 1]) { const gd = new T.Mesh(new T.TorusGeometry(.011, .0012, 6, 14, Math.PI), steel); gd.position.set(s * .0715, -.0665, .004); gd.rotation.set(0, Math.PI / 2, Math.PI / 2); g.add(gd); }
  const tube = (pts, r, mat, parent) => { const m = new T.Mesh(new T.TubeGeometry(new T.CatmullRomCurve3(pts.map(p => V(p[0], p[1], p[2]))), 20, r, 6), mat); (parent || g).add(m); return m; };
  const rubber = new T.MeshStandardMaterial({ color: 0x0b0b0d, roughness: .7, metalness: .1 });
  tube([[-.03, -.082, 0], [-.036, -.1, -.006], [-.03, -.12, -.03], [-.02, -.13, -.06]], .003, rubber); tube([[.03, -.082, 0], [.038, -.102, -.008], [.034, -.122, -.03], [.024, -.132, -.06]], .0026, rubber); tube([[.02, -.082, 0], [.022, -.1, -.01], [.016, -.118, -.034], [.01, -.128, -.06]], .0018, new T.MeshStandardMaterial({ color: 0xb02020, roughness: .6 }));
  ch.attach(g);
  /* on the bars: braided brake lines from both master cylinders, engraved plates on the top clamp */
  if (bars) { const bg = CK.bg = new T.Group(); scene.add(bg); const braid = new T.MeshStandardMaterial({ color: 0x8a9098, metalness: .85, roughness: .35 });
    for (const s of [-1, 1]) { tube([[.165 - ERGO.barBack, .905, s * .16], [.2 - ERGO.barBack, .915, s * .15], [.24, .88, s * .125], [.26, .82, s * .11], [.27, .76, s * .1]], .0032, braid, bg); const banjo = new T.Mesh(new T.CylinderGeometry(.006, .006, .006, 6), steel); banjo.position.set(.165 - ERGO.barBack, .905, s * .16); banjo.rotation.z = Math.PI / 2; bg.add(banjo);
      const tx = ctex(256, 96, (q, w, h) => { q.fillStyle = '#b9bec6'; q.fillRect(0, 0, w, h); q.strokeStyle = '#3a4048'; q.lineWidth = 3; q.strokeRect(4, 4, w - 8, h - 8); q.fillStyle = '#15171c'; q.textAlign = 'center'; q.textBaseline = 'middle'; q.font = '700 30px "Barlow Condensed","Arial Narrow",sans-serif'; q.fillText(s < 0 ? 'IGNITION  488' : 'TORQUE 24 N·m', w / 2, 34); q.font = '700 17px "IBM Plex Mono",monospace'; q.fillText(s < 0 ? 'RIDER @HUBIE / 0007' : 'CHECK EVERY 500 KM', w / 2, 68); for (const x of [14, w - 14]) { q.beginPath(); q.arc(x, h / 2, 5, 0, 7); q.fill(); } });
      const pl = new T.Mesh(new T.PlaneGeometry(.046, .0172), new T.MeshStandardMaterial({ map: tx, metalness: .7, roughness: .4 })); pl.rotation.set(-Math.PI / 2, 0, -Math.PI / 2); pl.position.set(.13, .8665, s * .075); bg.add(pl); }
    bars.attach(bg); }
  CK.p0 = dispMesh.position.clone();
}
function updCockpit() {
  if (!CK.g) return; const D = DASH, ok = S.mode === 'paint' && dispMesh.visible && dispMesh.position.distanceToSquared(CK.p0) < 1e-6 && dispMesh.scale.x > .99 && !(BL.a > 0) && !BL.target && !S.explode;
  CK.g.visible = ok; if (CK.bg) CK.bg.visible = ok; if (!ok) return;
  const f = clamp((D.rpm - 4200) / 6000, 0, 1) * 11, flash = D.rpm > 10400 && (D.t * 10 % 1) < .5, col = new T.Color();
  for (let i = 0; i < 11; i++) { col.copy(CK.shiftCol[i]).multiplyScalar(flash ? 2.2 : i < f ? 1.8 : .07); if (flash) col.set(0x4aa8ff).multiplyScalar(2.2); CK.shift.setColorAt(i, col); } CK.shift.instanceColor.needsUpdate = true;
  const blink = (D.t * 3 % 1) < .5, st = [D.lamps[5], 0, 1, D.tc > 0 ? blink : 1, 0, ctl.ride ? 1 : 0], cs = [0x9fd0ff, 0xffc020, 0x22ff66, 0xffc020, 0xff3a20, 0x22ff66];
  for (let i = 0; i < 6; i++) { col.set(cs[i]).multiplyScalar(st[i] ? 1.9 : .08); CK.lamp.setColorAt(i, col); } CK.lamp.instanceColor.needsUpdate = true;
}

for (const k of Object.keys(MAPS)) Object.assign(MAPS[k], { scroll: [], tex: [], cars: [], group: null, built: false });
MAPS.night.group = city; MAPS.night.built = true; try { nightBase.filter(c => c.isMesh && c.geometry && c.geometry.type === 'BoxGeometry' && c.geometry.parameters.height > 12).forEach((c, i) => detTower(c, i)); } catch (e) { console.warn('towers', e); }
function applyMap() {
  const M = MAPS[S.map]; if (!M) return;
  if (!M.built) { M.built = true; M.group = new T.Group(); night.add(M.group); try { M.build(M); } catch (e) { console.error('map', S.map, e); } BENDS.dirty = true; }
  for (const k of Object.keys(MAPS)) if (MAPS[k].group) MAPS[k].group.visible = k === S.map;
  nightBase.forEach(o => o.visible = !!M.base);
  applySky(S.map);
  scene.fog = new T.FogExp2(M.fog[0], M.fog[1] * 1.32); scene.background = new T.Color(M.bg);
  if (bloom) { bloom.strength = M.bloom[0] * S.bloomK; bloom.radius = M.bloom[1]; bloom.threshold = .88; }
  renderer.toneMappingExposure = M.exposure || 1.3; scene.environmentIntensity = M.envI || .9;
  const mo = M.moon || [DEF.moonC, DEF.moonI]; moon.color.setHex(mo[0]); moon.intensity = mo[1]; moon.position.fromArray(mo[2] || DEF.moonP);
  if (hemi) { const hm = M.hemi || [DEF.hemiC, DEF.hemiG, DEF.hemiI]; hemi.color.setHex(hm[0]); hemi.groundColor.setHex(hm[1]); hemi.intensity = hm[2] * HARSH; }
  if (stage.lights.rim) { if (DEF.rimI == null) DEF.rimI = stage.lights.rim.intensity; stage.lights.rim.intensity = DEF.rimI * 1.8; }
  if (ground) ground.visible = !M.noMirror;
  if (ground) { const mi = M.mirror || [null, DEF.mirC]; ground.scale.x = DEF.gx * 3; ground.scale.y = mi[0] ? DEF.gy * mi[0] / 240 : DEF.gy * 3; if (mirCol) mirCol.setHex(mi[1]); }
  if (lanes) { lanes.visible = !!M.lanes; lanes.position.y = M.lanesY || .002; }
}

/* ---------- rain, speed streaks, tail trail, sparks ---------- */
const RN = small ? 450 : 1300, rainP = new Float32Array(RN * 3), rainGeo = new T.BufferGeometry(), rr = rng(5);
for (let i = 0; i < RN; i++) { rainP[i * 3] = rr() * 32 - 16; rainP[i * 3 + 1] = rr() * 11; rainP[i * 3 + 2] = rr() * 24 - 12; }
rainGeo.setAttribute('position', new T.BufferAttribute(new Float32Array(RN * 6), 3).setUsage(T.DynamicDrawUsage));
const rain = new T.LineSegments(rainGeo, new T.LineBasicMaterial({ color: 0xa8c0ff, transparent: true, opacity: .17, depthWrite: false })); rain.frustumCulled = false; night.add(rain);
function updRain(dt, v) {
  const on = S.rain && !!(MAPS[S.map] && MAPS[S.map].rain); rain.visible = on; if (!on) return;
  const sn = MAPS[S.map].snow, vx = -(v * (sn ? .9 : .55) + 1.5), vy = sn ? -2.4 : -13, a = rainGeo.attributes.position.array, L = sn ? .006 : .032; rain.material.opacity = sn ? .75 : .17;
  for (let i = 0; i < RN; i++) {
    let x = rainP[i * 3] + vx * dt, y = rainP[i * 3 + 1] + vy * dt; if (y < 0) y += 11; if (x < -16) x += 32;
    rainP[i * 3] = x; rainP[i * 3 + 1] = y; const z = rainP[i * 3 + 2], j = i * 6;
    a[j] = x; a[j + 1] = y; a[j + 2] = z; a[j + 3] = x - vx * L; a[j + 4] = y - vy * L; a[j + 5] = z;
  }
  if (TRK.tau > 0) { const R = TRK.R * 1.18, cx = TRK.g.position.x - .4, cy = 2, cz = 1.4; for (let i = 0; i < RN * 2; i++) { const j = i * 3, dx = a[j] - cx, dy = a[j + 1] - cy, dz = a[j + 2] - cz, dd = Math.hypot(dx, dy, dz); if (dd < R && dd > .01) { const s = R / dd; a[j] = cx + dx * s; a[j + 1] = cy + dy * s; a[j + 2] = cz + dz * s; } } }
  rainGeo.attributes.position.needsUpdate = true;
}
const SN = 130, stP = new Float32Array(SN * 3), stGeo = new T.BufferGeometry();
for (let i = 0; i < SN; i++) { stP[i * 3] = rr() * 36 - 18; stP[i * 3 + 1] = .15 + rr() * 4; const z = 1.2 + rr() * 6; stP[i * 3 + 2] = rr() < .5 ? z : -z; }
stGeo.setAttribute('position', new T.BufferAttribute(new Float32Array(SN * 6), 3).setUsage(T.DynamicDrawUsage));
const streaks = new T.LineSegments(stGeo, new T.LineBasicMaterial({ color: hot(0xbfd4ff, 1.6), transparent: true, opacity: 0, blending: T.AdditiveBlending, depthWrite: false })); streaks.frustumCulled = false; fxg.add(streaks);
function updStreaks(dt, v) {
  const kmh = v * 3.6, o = S.speedFx && ctl.ride ? sstep(105, 150, kmh) * .34 : 0; streaks.visible = o > .01; if (!streaks.visible) return;
  streaks.material.opacity = o; const a = stGeo.attributes.position.array, len = clamp((kmh - 95) * .03, .2, 2.4);
  for (let i = 0; i < SN; i++) { let x = stP[i * 3] - v * dt; if (x < -18) x += 36; stP[i * 3] = x; const j = i * 6; a[j] = x; a[j + 1] = a[j + 4] = stP[i * 3 + 1]; a[j + 2] = a[j + 5] = stP[i * 3 + 2]; a[j + 3] = x + len; }
  stGeo.attributes.position.needsUpdate = true;
}
/* tail light trail */
const TM = 60, trGeo = new T.BufferGeometry(), trPos = new Float32Array(TM * 4 * 3), trCol = new Float32Array(TM * 4 * 3), trIdx = [];
for (let i = 0; i < TM; i++) { const f = Math.pow(1 - i / (TM - 1), 1.6); for (let k = 0; k < 4; k++) { trCol[(i * 4 + k) * 3] = f; trCol[(i * 4 + k) * 3 + 1] = f; trCol[(i * 4 + k) * 3 + 2] = f; } if (i < TM - 1) { const a = i * 4, b = a + 4; trIdx.push(a, b, a + 1, a + 1, b, b + 1, a + 2, b + 2, a + 3, a + 3, b + 2, b + 3); } }
trGeo.setAttribute('position', new T.BufferAttribute(trPos, 3).setUsage(T.DynamicDrawUsage)); trGeo.setAttribute('color', new T.BufferAttribute(trCol, 3)); trGeo.setIndex(trIdx);
const trail = new T.Mesh(trGeo, new T.MeshBasicMaterial({ color: new T.Color(1.5, .1, .07), vertexColors: true, blending: T.AdditiveBlending, transparent: true, depthWrite: false, side: T.DoubleSide })); trail.frustumCulled = false; fxg.add(trail);
const hist = []; let tailLocal = null; const tv = V(0, 0, 0);
function tailWorld() {
  const ch = bike.nodes.chassis || bike.root;
  if (!tailLocal) { const b = new T.Box3(); app.meshes.forEach(m => { if (/^tailStrip/.test(m.name)) b.expandByObject(m); }); if (b.isEmpty()) app.meshes.forEach(m => { if (/^tail/.test(m.name) && m.userData.mat === bike.M.tailRed) b.expandByObject(m); }); tailLocal = (b.isEmpty() ? V(-.87, .8, 0) : b.getCenter(V(0, 0, 0))).applyMatrix4(ch.matrixWorld.clone().invert()); }
  return tv.copy(tailLocal).applyMatrix4(ch.matrixWorld);
}
function updTrail(v) {
  const on = ctl.ride && v > 3; trail.visible = on; if (!on) { hist.length = 0; return; }
  const p = tailWorld(), d = sim.s.dist;
  if (!hist.length || d - hist[0].d > .1) { hist.unshift({ d, y: p.y, z: p.z }); if (hist.length > TM - 1) hist.pop(); }
  for (let i = 0; i < TM; i++) {
    const h = i === 0 ? null : hist[Math.min(i - 1, hist.length - 1)], x = h ? p.x - (d - h.d) : p.x, y = h ? h.y : p.y, z = h ? h.z : p.z, j = i * 12, w = .022;
    trPos[j] = x; trPos[j + 1] = y - w; trPos[j + 2] = z; trPos[j + 3] = x; trPos[j + 4] = y + w; trPos[j + 5] = z;
    trPos[j + 6] = x; trPos[j + 7] = y; trPos[j + 8] = z - w * 3; trPos[j + 9] = x; trPos[j + 10] = y; trPos[j + 11] = z + w * 3;
  }
  trGeo.attributes.position.needsUpdate = true;
}
/* sparks */
const SP = 180, spPos = new Float32Array(SP * 3).fill(-50), spVel = new Float32Array(SP * 3), spLife = new Float32Array(SP), spGeo = new T.BufferGeometry(); let spNext = 0;
spGeo.setAttribute('position', new T.BufferAttribute(spPos, 3).setUsage(T.DynamicDrawUsage));
const sparks = new T.Points(spGeo, new T.PointsMaterial({ size: .07, map: glowTex, color: new T.Color(3.2, 1.7, .5), blending: T.AdditiveBlending, transparent: true, depthWrite: false })); sparks.frustumCulled = false; fxg.add(sparks);
function burst(x, y, z, n, v) {
  if (n > 10 && A.on && A.ctx.currentTime - (A.p.sp || 0) > .15) { A.p.sp = A.ctx.currentTime; SFX.sparks(); }
  for (let i = 0; i < n; i++) { const k = spNext++ % SP; spPos[k * 3] = x; spPos[k * 3 + 1] = y; spPos[k * 3 + 2] = z + (Math.random() - .5) * .12; spVel[k * 3] = -v * .3 - Math.random() * 5; spVel[k * 3 + 1] = .6 + Math.random() * 3.4; spVel[k * 3 + 2] = (Math.random() - .5) * 3; spLife[k] = .25 + Math.random() * .55; }
}
function updSparks(dt) {
  for (let k = 0; k < SP; k++) { if (spLife[k] <= 0) continue; spLife[k] -= dt; const j = k * 3; if (spLife[k] <= 0) { spPos[j + 1] = -50; continue; } spVel[j + 1] -= 9.8 * dt; spPos[j] += spVel[j] * dt; spPos[j + 1] += spVel[j + 1] * dt; spPos[j + 2] += spVel[j + 2] * dt; if (spPos[j + 1] < .01) { spPos[j + 1] = .01; spVel[j + 1] *= -.35; } }
  spGeo.attributes.position.needsUpdate = true;
}

/* ---------- extra looks: wire, blueprint, chrome characters ---------- */
const NATIVE = new Set(['paint', 'clay', 'xray']);
const isDecal = m => !!(m.userData.mat && m.userData.mat.userData && m.userData.mat.userData.decal) || m.userData.part === 'decals';
const wireMat = new T.MeshBasicMaterial({ color: 0x35d8ff, wireframe: true, transparent: true, opacity: .075, blending: T.AdditiveBlending, depthWrite: false });
const BP = 0x0c2f66;
const bpFill = new T.MeshBasicMaterial({ color: BP, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1, side: T.DoubleSide });
const bpLine = new T.LineBasicMaterial({ color: 0xe2efff, transparent: true, opacity: .85 });
const bpGrid = new T.Group(); bpGrid.visible = false; scene.add(bpGrid);
{ const a = new T.GridHelper(24, 24, 0x2a5cae, 0x1b468f); a.material.transparent = true; a.material.opacity = .7; bpGrid.add(a); }
const edgeCache = new Map(); let edgesBuilt = false;
function buildEdges() {
  if (edgesBuilt) return; edgesBuilt = true;
  app.meshes.forEach(m => { let g = edgeCache.get(m.geometry); if (!g) { g = new T.EdgesGeometry(m.geometry, 32); edgeCache.set(m.geometry, g); } const l = new T.LineSegments(g, bpLine); l.userData.bp = true; l.visible = false; m.add(l); m.userData.bpLine = l; });
}
let chromeMat = null, autoRot = false;
function chromeEnv() {
  const t = ctex(1024, 512, (g, w, h) => {
    const gr = g.createLinearGradient(0, 0, 0, h);
    gr.addColorStop(0, '#081640'); gr.addColorStop(.32, '#3a78cc'); gr.addColorStop(.47, '#eaf6ff'); gr.addColorStop(.497, '#ffffff'); gr.addColorStop(.503, '#0a0a12'); gr.addColorStop(.56, '#6a3a16'); gr.addColorStop(.74, '#e09040'); gr.addColorStop(1, '#3a200c');
    g.fillStyle = gr; g.fillRect(0, 0, w, h); g.fillStyle = '#fff';
    for (const x of [.08, .3, .46, .71, .9]) g.fillRect(x * w, h * .1, w * .022, h * .36);
    g.fillStyle = '#05050a'; for (const x of [.19, .6, .82]) g.fillRect(x * w, h * .2, w * .05, h * .3);
  });
  t.mapping = T.EquirectangularReflectionMapping;
  const pm = new T.PMREMGenerator(renderer), env = pm.fromEquirectangular(t).texture; pm.dispose(); t.dispose();
  return env;
}
function applyExtra(mode) {
  if (mode === 'blueprint') buildEdges();
  if (mode === 'chrome' && !chromeMat) chromeMat = new T.MeshStandardMaterial({ color: 0xffffff, metalness: 1, roughness: .2, envMap: chromeEnv(), envMapIntensity: 1.35 });
  const mat = mode === 'wire' ? wireMat : mode === 'blueprint' ? bpFill : chromeMat;
  app.meshes.forEach(m => { m.material = mat; m.userData.hideByMode = isDecal(m); m.visible = !m.userData.hideByMode && !m.userData.hideByBuild; if (m.userData.bpLine) m.userData.bpLine.visible = mode === 'blueprint'; });
}
function syncStage() {
  const bp = S.mode === 'blueprint'; bpGrid.visible = bp;
  if (bp) { studio.visible = night.visible = false; scene.background = new T.Color(BP); scene.fog = null; }
  else { origSetEnv(S.env); if (S.env === 'night') applyMap(); }
  if (controls) { if (S.mode === 'chrome' && !autoRot) { autoRot = true; controls.autoRotate = !reduced; controls.autoRotateSpeed = 3.2; } else if (S.mode !== 'chrome' && autoRot) { autoRot = false; controls.autoRotate = false; } }
}
const origSetMode = app.setMode, origSetEnv = app.setEnv;
app.setMode = m => {
  if (edgesBuilt) app.meshes.forEach(x => { if (x.userData.bpLine) x.userData.bpLine.visible = false; });
  origSetMode(NATIVE.has(m) ? m : 'paint'); if (!NATIVE.has(m)) applyExtra(m);
  const was = S.mode; S.mode = m; if (was !== m && (was === 'blueprint' || m === 'blueprint' || was === 'chrome' || m === 'chrome')) syncStage();
};
app.setEnv = e => { S.map = e; S.env = e === 'studio' ? 'studio' : 'night'; origSetEnv(S.env); if (S.env === 'night') applyMap(); else if (bloom) { bloom.strength = .12 * S.bloomK; bloom.radius = .4; bloom.threshold = 1; } if (S.mode === 'blueprint') syncStage(); };

/* chrome characters: render the bike small, then draw one glyph per cell from its brightness */
const RAMP = " .`:-~=+*xo#%8&@$";
const CH = { rt: null, cols: 0, rows: 0, scene: new T.Scene(), cam: new T.Camera(), mat: null };
function chromeInit() {
  const n = RAMP.length, cw = 32, ch = 58;
  const atlas = ctex(cw * n, ch, (g) => { g.fillStyle = '#000'; g.fillRect(0, 0, cw * n, ch); g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.font = `700 46px "IBM Plex Mono",ui-monospace,Menlo,monospace`; [...RAMP].forEach((c, i) => { g.save(); g.beginPath(); g.rect(i * cw, 0, cw, ch); g.clip(); g.fillText(c, i * cw + cw / 2, ch / 2 + 2); g.restore(); }); });
  atlas.colorSpace = T.NoColorSpace; atlas.generateMipmaps = false; atlas.minFilter = atlas.magFilter = T.LinearFilter;
  CH.mat = new T.ShaderMaterial({
    depthTest: false, depthWrite: false,
    uniforms: { tScene: { value: null }, tGlyph: { value: atlas }, res: { value: new T.Vector2() }, cell: { value: new T.Vector2() }, nG: { value: n }, time: { value: 0 }, spd: { value: .2 } },
    vertexShader: 'void main(){gl_Position=vec4(position.xy,0.,1.);}',
    fragmentShader: `precision highp float;uniform sampler2D tScene,tGlyph;uniform vec2 res,cell;uniform float nG,time,spd;
float hs(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
void main(){vec2 px=vec2(gl_FragCoord.x,res.y-gl_FragCoord.y);vec2 ci=floor(px/cell),f=fract(px/cell);
vec2 uv=(ci+.5)*cell/res;uv.y=1.-uv.y;vec4 s=texture2D(tScene,uv);
float lum=dot(s.rgb,vec3(.2126,.7152,.0722));float l=pow(clamp(lum,0.,1.),.78);if(s.a>=.35)l=.1+.9*l;
float gi=s.a<.35?0.:max(1.,floor(l*(nG-1.)+.5));
float bgl=0.;vec3 bgc=vec3(0.);
if(s.a<.35){float row=ci.y;float rh=hs(vec2(row,3.));float sx=ci.x+floor(time*(6.+rh*26.)*(.35+spd*1.6));
if(rh>.42){float word=step(.38,hs(vec2(floor(sx/(3.+floor(rh*9.))),row)));float ch=hs(vec2(sx,row));gi=word*step(.18,ch)*(1.+floor(ch*(nG-1.)));bgl=.1+.1*hs(vec2(row,9.));bgc=mix(vec3(.25,.5,.8),vec3(.3,.8,.6),step(.8,rh));}
float seg=18.+floor(hs(vec2(row,5.))*30.);float px2=ci.x+time*(30.+hs(vec2(row,7.))*60.)*(.25+spd*2.);float sid=floor(px2/seg);float on=step(.86-spd*.12,hs(vec2(sid,row*1.3)));float fr=fract(px2/seg);float tail=on*smoothstep(.0,.55,fr)*step(fr,.55+.4*hs(vec2(sid,row)));
if(tail>.02){gi=fr>.5?6.:4.;bgl=.2+.7*tail*tail;bgc=vec3(.6,.8,1.);}}
float m=texture2D(tGlyph,vec2((gi+clamp(f.x,.02,.98))/nG,1.-f.y)).r;
vec3 steel=mix(vec3(.05,.09,.17),vec3(.42,.58,.78),smoothstep(0.,.55,l));steel=mix(steel,vec3(.93,.97,1.),smoothstep(.5,.92,l));
vec3 hue=pow(s.rgb/max(max(s.r,max(s.g,s.b)),.001),vec3(.45));
vec3 tint=mix(steel,hue*(.4+.7*l),.55);
vec3 col=tint*m*(.5+.9*l)+tint*l*l*.1*step(.35,s.a);
if(s.a<.35)col=bgc*m*bgl;
gl_FragColor=vec4(vec3(.012,.016,.028)+col,1.);}`
  });
  const q = new T.Mesh(new T.PlaneGeometry(2, 2), CH.mat); q.frustumCulled = false; CH.scene.add(q);
}
const v2 = new T.Vector2(), cc = new T.Color();
function renderChrome() {
  if (!CH.mat) chromeInit();
  renderer.getDrawingBufferSize(v2);
  const cellH = Math.max(11, Math.round(v2.y / 48)), cellW = Math.max(6, Math.round(cellH * .55)), cols = Math.ceil(v2.x / cellW), rows = Math.ceil(v2.y / cellH);
  if (!CH.rt || CH.cols !== cols || CH.rows !== rows) { if (CH.rt) CH.rt.dispose(); CH.rt = new T.WebGLRenderTarget(cols * 2, rows * 2, { minFilter: T.LinearFilter, magFilter: T.LinearFilter, samples: 4 }); CH.cols = cols; CH.rows = rows; }
  const vis = scene.children.map(c => c.visible); scene.children.forEach(c => c.visible = c === carrier);
  const bg = scene.background, fog = scene.fog; scene.background = null; scene.fog = null;
  renderer.getClearColor(cc); const ca = renderer.getClearAlpha(); renderer.setClearColor(0x000000, 0);
  /* the target covers cols*cellW by rows*cellH pixels, slightly more than the canvas: match that so cells line up */
  const asp = camera.aspect, vo = camera.view ? Object.assign({}, camera.view) : null;
  renderer.setRenderTarget(CH.rt); renderer.clear(); renderer.render(scene, camera); renderer.setRenderTarget(null);
  renderer.setClearColor(cc, ca); scene.background = bg; scene.fog = fog; scene.children.forEach((c, i) => c.visible = vis[i]);
  const u = CH.mat.uniforms; u.time.value = S.freeze ? u.time.value : S.now; u.spd.value = ctl.ride ? clamp(sim.s.v / 44, 0, 1) : 0; u.tScene.value = CH.rt.texture; u.res.value.copy(v2); u.cell.value.set(v2.x / cols, v2.y / rows);
  renderer.render(CH.scene, CH.cam);
}

/* ---------- ergonomics: pegs raised and tucked in, bars pulled back toward the seat. Done before rest positions are recorded so every other system sees the new layout ---------- */
const ERGO = { pegUp: .03, pegIn: .03, pegFwd: .25, barBack: .08, barYaw: .3, barLift: .22 };
{ bike.root.updateMatrixWorld(true); const q = new T.Quaternion(), sc = V(1, 1, 1), ctr = V(0, 0, 0), nudge = (o, dx, dy, dz) => { o.parent.getWorldQuaternion(q).invert(); o.parent.getWorldScale(sc); o.position.add(V(dx, dy, dz).applyQuaternion(q).divide(sc)); };
  for (const m of app.meshes) if (/^(peg|footpeg|pedal)/i.test(m.name)) { new T.Box3().setFromObject(m).getCenter(ctr); nudge(m, ERGO.pegFwd, ERGO.pegUp, -Math.sign(ctr.z) * ERGO.pegIn); }
  const bars = bike.nodes.bars; if (bars) for (const c of bars.children) if (/^bar(Left|Right)$/.test(c.name)) { nudge(c, -ERGO.barBack, 0, 0); c.updateMatrixWorld(true);
    /* straighten the bars: swing each side forward about its riser and lift the drooping outer end */
    const bb = new T.Box3().setFromObject(c), s = Math.sign(bb.getCenter(ctr).z) || 1, piv = V(.1 - ERGO.barBack, .84, s * .09), R = new T.Matrix4().makeRotationY(s * ERGO.barYaw).multiply(new T.Matrix4().makeRotationX(-s * ERGO.barLift)), M = new T.Matrix4().makeTranslation(piv.x, piv.y, piv.z).multiply(R).multiply(new T.Matrix4().makeTranslation(-piv.x, -piv.y, -piv.z)).multiply(c.matrixWorld);
    c.parent.updateMatrixWorld(true); new T.Matrix4().copy(c.parent.matrixWorld).invert().multiply(M).decompose(c.position, c.quaternion, c.scale); c.updateMatrixWorld(true); }
  /* windscreen: the bubble is pressed down to 80% of its height and drawn in up to 30% toward the centreline as it rises, keeping its lower edge where it meets the cowl */
  { const ws = app.meshes.filter(m => /^windscreen/.test(m.name)), bb = new T.Box3(), v = V(0, 0, 0), inv = new T.Matrix4(); for (const m of ws) bb.union(new T.Box3().setFromObject(m)); for (const m of ws) { const g = m.geometry = m.geometry.clone(), p2 = g.attributes.position; inv.copy(m.matrixWorld).invert(); for (let i = 0; i < p2.count; i++) { v.fromBufferAttribute(p2, i).applyMatrix4(m.matrixWorld); { const yc = Math.min(bb.max.y - .02, .975); if (v.y > yc) { const hf = (v.y - yc) / Math.max(1e-6, bb.max.y - yc); v.z *= 1 - .3 * sstep(0, .8, hf); v.y = yc + (v.y - yc) * .62; } } v.applyMatrix4(inv); p2.setXYZ(i, v.x, v.y, v.z); } p2.needsUpdate = true; g.computeVertexNormals(); g.computeBoundingBox(); g.computeBoundingSphere(); } }
  bike.root.updateMatrixWorld(true); }

/* ---------- exploded view ---------- */
const nodeSet = new Set(Object.values(bike.nodes)), items = [];
for (const n of nodeSet) for (const c of n.children) if (!nodeSet.has(c)) { const b = new T.Box3().setFromObject(c); if (!b.isEmpty()) items.push({ o: c, rest: c.position.clone(), ctr: b.getCenter(V(0, 0, 0)) }); }
const q0 = new T.Quaternion(), ov = V(0, 0, 0); let exploded = false;
function updExplode() {
  if (S.explode <= 0) { if (exploded) { items.forEach(i => i.o.position.copy(i.rest)); exploded = false; } return; }
  exploded = true; const a = S.explode;
  for (const i of items) {
    const dx = i.ctr.x, dy = i.ctr.y - .5, dz = i.ctr.z;
    ov.set(dx * .85, dy * .9 + (dy > 0 ? .12 : -.02), Math.abs(dz) > .04 ? Math.sign(dz) * (.3 + Math.abs(dz) * 1.5) : 0).multiplyScalar(a);
    i.o.parent.getWorldQuaternion(q0).invert(); i.o.position.copy(i.rest).add(ov.applyQuaternion(q0));
  }
}

/* ---------- blow apart: every mesh floats on its own, then comes back ---------- */
const BL = { a: 0, target: 0, pieces: null, rideAfter: false, cam: 1 };
const bq = new T.Quaternion(), bv = V(0, 0, 0);
function blowPrep(mom) {
  const r = rng(99), c0 = V(0, .55, carrier.position.z);
  BL.pieces = app.meshes.map(m => {
    m.updateWorldMatrix(true, false); const g = m.geometry; if (!g.boundingBox) g.computeBoundingBox();
    const cg = g.boundingBox.getCenter(V(0, 0, 0)), cw = cg.clone().applyMatrix4(m.matrixWorld), pq = m.parent.getWorldQuaternion(new T.Quaternion()).invert(), ps = m.parent.getWorldScale(V(0, 0, 0));
    const dir = cw.clone().sub(c0), len = dir.length(); if (len < 1e-3) dir.set(r() - .5, r(), r() - .5); dir.normalize();
    dir.x += (r() - .5) * .7; dir.y += (r() - .5) * .5 + .15; dir.z += (r() - .5) * .7; dir.normalize();
    if (mom) { const f = .8 + r() * 1.2; dir.multiplyScalar(.5).add(V(f, .22 + r() * .3, -.25 - r() * .35)).normalize(); }
    const off = dir.multiplyScalar(mom ? 1.1 + r() * r() * 6.5 + len * .7 : .5 + r() * 1.4 + len * .75); off.y = Math.max(off.y, .16 - cw.y + r() * .35); off.applyQuaternion(pq).divide(ps);
    return { m, pos: m.position.clone(), quat: m.quaternion.clone(), off, cp: cg.clone().multiply(m.scale).applyQuaternion(m.quaternion).add(m.position), axis: V(r() - .5, r() - .5, r() - .5).normalize(), ang: (r() - .5) * 2.8, spin: (r() - .5) * .45, ph: r() * 6.28, bob: .02 + r() * .04 };
  });
}
function blowUI(on) { const b = $('blow'); b.textContent = on ? 'Reassemble' : 'Explode to parts'; b.setAttribute('aria-pressed', on ? 'true' : 'false'); $('explode').disabled = on; }
function blow(on) {
  if (on) {
    if (S.cinema) return;
    if (BL.a === 0) { uiExplode(0); items.forEach(i => i.o.position.copy(i.rest)); exploded = false; uiMode(S.mode); uiRide(false); blowPrep(); }
    BL.target = 1; S.shake = 1.4; thump(1);
    blowBurst();
  } else BL.target = 0;
  blowUI(on);
}
function blowBurst() {
  if (S.speedFx) for (let i = 0; i < 70; i++) { const k = spNext++ % SP, a = Math.random() * 6.28, e = Math.random() * 1.4 - .3, v = 2 + Math.random() * 6; spPos[k * 3] = 0; spPos[k * 3 + 1] = .6; spPos[k * 3 + 2] = carrier.position.z; spVel[k * 3] = Math.cos(a) * Math.cos(e) * v; spVel[k * 3 + 1] = Math.sin(e) * v + 1; spVel[k * 3 + 2] = Math.sin(a) * Math.cos(e) * v; spLife[k] = .4 + Math.random() * .7; }
}
function blowSnap() { if (!BL.pieces || (BL.a === 0 && BL.target === 0)) return; BL.target = 0; BL.a = 0; BL.rideAfter = false; for (const p of BL.pieces) { p.m.position.copy(p.pos); p.m.quaternion.copy(p.quat); } blowCam(); blowUI(false); }
function blowCam() { const f = 1 + .6 * BL.a; if (controls && f !== BL.cam) { camera.position.sub(controls.target).multiplyScalar(f / BL.cam).add(controls.target); BL.cam = f; } }
function updBlow(dt) {
  if (!BL.pieces || (BL.a === 0 && BL.target === 0)) return;
  BL.a += (BL.target - BL.a) * (1 - Math.exp(-dt * (BL.target ? 4.2 : 3.2))); if (!BL.target && BL.a < .004) BL.a = 0;
  const a = BL.a;
  for (const p of BL.pieces) {
    if (a === 0) { p.m.position.copy(p.pos); p.m.quaternion.copy(p.quat); continue; }
    bq.setFromAxisAngle(p.axis, a * (p.ang + S.now * p.spin));
    bv.copy(p.pos).sub(p.cp).applyQuaternion(bq).add(p.cp).addScaledVector(p.off, a); bv.y += Math.sin(S.now * .9 + p.ph) * p.bob * a;
    p.m.position.copy(bv); p.m.quaternion.copy(bq).multiply(p.quat);
  }
  blowCam();
  if (a === 0 && BL.rideAfter) { BL.rideAfter = false; uiRide(true); }
}

/* ---------- part callouts for the blueprint ---------- */
const rootInv0 = bike.root.matrixWorld.clone().invert(), callouts = [];
{
  const names = { frontend: 'FRONT END', fairing: 'FAIRING', cockpit: 'COCKPIT', windscreen: 'WINDSCREEN', seat: 'SEAT', tail: 'TAIL', body: 'FRAME + BODY', engine: 'POWER UNIT', rear: 'REAR SUSPENSION' }, boxes = {};
  app.meshes.forEach(m => { let p = null, o = m; while (o && !p) { p = o.userData.part; o = o.parent; } if (!names[p]) return; (boxes[p] = boxes[p] || new T.Box3()).expandByObject(m); });
  for (const k of Object.keys(names)) if (boxes[k]) { const s = boxes[k].getSize(V(0, 0, 0)); callouts.push({ name: names[k], dim: `${Math.round(s.x * 1e3)} x ${Math.round(s.y * 1e3)} x ${Math.round(s.z * 1e3)} MM`, a: boxes[k].getCenter(V(0, 0, 0)).applyMatrix4(rootInv0) }); }
  callouts.push({ name: 'FRONT WHEEL', dim: `DIA ${Math.round(spec.front.r * 2e3)} MM`, a: V(spec.front.axle.x, spec.front.axle.y, 0) }, { name: 'REAR WHEEL', dim: `DIA ${Math.round(spec.rear.r * 2e3)} MM`, a: V(spec.rear.axle.x, spec.rear.axle.y, 0) });
}
const pv = V(0, 0, 0);
function project(v, W, H) { pv.copy(v).project(camera); return { x: (pv.x * .5 + .5) * W, y: (-pv.y * .5 + .5) * H, ok: pv.z < 1 }; }
function drawCallouts(g, W, H, k) {
  const pts = callouts.map(c => Object.assign({ c }, project(V(0, 0, 0).copy(c.a).applyMatrix4(bike.root.matrixWorld), W, H))).filter(p => p.ok);
  if (!pts.length) return;
  const xs = pts.map(p => p.x), cx = (Math.min(...xs) + Math.max(...xs)) / 2, tw = 150 * k, compact = W < 700 * k;
  const freeR = W - (S.cinema ? 24 * k : (compact ? 12 * k : 324 * k)) - tw, colL = Math.max(tw + 16 * k, Math.min(...xs) - 70 * k), colR = Math.min(freeR, Math.max(...xs) + 70 * k);
  g.lineWidth = Math.max(1, k); g.strokeStyle = 'rgba(226,239,255,.75)'; g.fillStyle = '#e2efff'; g.textBaseline = 'alphabetic';
  for (const side of [-1, 1]) {
    const col = pts.filter(p => (p.x < cx ? -1 : 1) === side).sort((a, b) => a.y - b.y), gap = (compact ? 22 : 40) * k;
    col.forEach((p, i) => { p.ly = i ? Math.max(p.y, col[i - 1].ly + gap) : Math.max(70 * k, p.y); });
    const x = side < 0 ? colL : colR;
    for (const p of col) {
      g.beginPath(); g.moveTo(p.x, p.y); g.lineTo(x - side * 16 * k, p.ly); g.lineTo(x + side * tw * .82, p.ly); g.stroke();
      g.beginPath(); g.arc(p.x, p.y, 2.6 * k, 0, 7); g.fill();
      g.textAlign = side < 0 ? 'right' : 'left'; g.font = `500 ${11 * k}px "IBM Plex Mono",ui-monospace,monospace`; g.fillText(p.c.name, x, p.ly - 5 * k);
      if (!compact) { g.globalAlpha = .65; g.font = `400 ${9.5 * k}px "IBM Plex Mono",ui-monospace,monospace`; g.fillText(p.c.dim, x, p.ly + 13 * k); g.globalAlpha = 1; }
    }
  }
  const m = carrier.matrixWorld, A = project(V(spec.rear.axle.x, 0, 0).applyMatrix4(m), W, H), B = project(V(spec.front.axle.x, 0, 0).applyMatrix4(m), W, H), off = 26 * k;
  if (A.ok && B.ok && Math.abs(B.x - A.x) > 120 * k) {
    g.beginPath(); g.moveTo(A.x, A.y + 4 * k); g.lineTo(A.x, A.y + off + 6 * k); g.moveTo(B.x, B.y + 4 * k); g.lineTo(B.x, B.y + off + 6 * k); g.moveTo(A.x, A.y + off); g.lineTo(B.x, B.y + off); g.stroke();
    g.textAlign = 'center'; g.font = `500 ${11 * k}px "IBM Plex Mono",ui-monospace,monospace`; g.fillText(`WHEELBASE ${Math.round((spec.front.axle.x - spec.rear.axle.x) * 1e3)} MM`, (A.x + B.x) / 2, (A.y + B.y) / 2 + off + 16 * k);
  }
}

/* ---------- sound ---------- */
const A = { ctx: null, on: false, p: {}, L: {} };
function audioInit() {
  const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return false;
  let ac; try { ac = new AC({ latencyHint: small ? 'playback' : 'interactive' }); } catch (e) { ac = new AC(); } A.ctx = ac; const G = (v, to) => { const g = ac.createGain(); g.gain.value = v; if (to) g.connect(to); return g; };
  const comp = ac.createDynamicsCompressor(), lim = ac.createDynamicsCompressor(); comp.threshold.value = -14; comp.ratio.value = 2.5; comp.attack.value = .012; comp.release.value = .22; comp.knee.value = 12; lim.threshold.value = -2.5; lim.ratio.value = 20; lim.attack.value = .002; lim.release.value = .12; lim.knee.value = 0; lim.threshold.value = -3; lim.connect(ac.destination); A.lim = lim; A.comp = comp;
  try { A.dest = ac.createMediaStreamDestination(); lim.connect(A.dest); } catch (e) { A.dest = null; }
  /* everything passes one low-pass that closes in slow motion; the post bus skips it */
  A.out = G(0, lim); A.post = G(1, A.out); const mf = A.mf = ac.createBiquadFilter(); mf.type = 'lowpass'; mf.frequency.value = 20000; mf.Q.value = .4; mf.connect(A.out);
  const master = A.master = G(1, mf); A.sfx = G(.9, master); A.eng = G(1, master); A.amb = G(1, master); A.mus = G(.62, master);
  /* a small room for tails */
  const len = Math.floor(ac.sampleRate * (small ? .8 : 2)), ir = ac.createBuffer(small ? 1 : 2, len, ac.sampleRate); for (let c = 0; c < ir.numberOfChannels; c++) { const d = ir.getChannelData(c); for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.6); }
  const cv = ac.createConvolver(); cv.buffer = ir; A.rev = G(1, cv); cv.connect(G(.34, master));
  const nb = ac.createBuffer(1, ac.sampleRate * 2, ac.sampleRate), d = nb.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; A.noise = nb;
  /* engine: stacked oscillators through a load-driven filter, a motor whine, and a tunnel echo */
  const lp = A.lp = ac.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 400; lp.Q.value = 3; A.eg = G(0, A.eng); lp.connect(A.eg);
  A.osc = [['sawtooth', 1, .5], ['sawtooth', 1.505, .22], ['square', .5, .3], ['triangle', 4.02, .06]].concat(small ? [['sawtooth', 3.01, .2], ['sawtooth', 2, .22]] : []).map(([type, mul, gain]) => { const o = ac.createOscillator(); o.type = type; o.frequency.value = 60 * mul; o.connect(G(gain, lp)); o.start(); return { o, mul }; });
  { const j = ac.createBufferSource(), jf = ac.createBiquadFilter(), jg = G(260); j.buffer = nb; j.loop = true; jf.type = 'lowpass'; jf.frequency.value = 11; j.connect(jf); jf.connect(jg); A.osc.forEach(o => jg.connect(o.o.detune)); j.start(); const body = ac.createBiquadFilter(); body.type = 'peaking'; body.frequency.value = 310; body.Q.value = 1.4; body.gain.value = 5; const hp = ac.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 32; A.eg.disconnect(); A.eg.connect(body); body.connect(hp); hp.connect(A.eng); }
  A.whine = ac.createOscillator(); A.whine.type = 'sine'; A.wg = G(0, A.eng); A.whine.connect(A.wg); A.whine.start();
  const dl = ac.createDelay(.5); dl.delayTime.value = .13; const fb = G(.42, dl); A.eng.connect(dl); dl.connect(fb); A.tun = G(0, master); dl.connect(A.tun);
  /* looping beds: each is filtered noise or a tone with its own gain */
  const loop = (name, type, f, q, to) => { const s = ac.createBufferSource(); s.buffer = nb; s.loop = true; const fl = ac.createBiquadFilter(); fl.type = type; fl.frequency.value = f; fl.Q.value = q; const g = G(0, to || A.amb); s.connect(fl); fl.connect(g); s.start(0, Math.random() * 1.5); A.L[name] = { g, fl }; };
  loop('wind', 'bandpass', 700, .6); loop('rain', 'highpass', 5200, .3); loop('tyre', 'highpass', 2600, .3); loop('squeal', 'bandpass', 1900, 4.5, A.sfx); loop('rumble', 'lowpass', 85, .7); loop('city', 'bandpass', 210, .4); loop('crowd', 'bandpass', 1100, .7); loop('waves', 'lowpass', 650, .5); loop('fire', 'bandpass', 420, .5, A.sfx); loop('air', 'bandpass', 900, .5, A.sfx); loop('scrub', 'bandpass', 520, 1, A.sfx); loop('whistle', 'bandpass', 3400, 9, A.amb);
  const tone = (name, type, f, to) => { const o = ac.createOscillator(); o.type = type; o.frequency.value = f; const g = G(0, to || A.amb); o.connect(g); o.start(); A.L[name] = { g, o }; return g; };
  { const o = ac.createOscillator(), vca = G(.5), lvl = G(0, A.amb), am = ac.createOscillator(), amg = G(.5, vca.gain); o.frequency.value = 4350; am.frequency.value = 23; o.connect(vca); vca.connect(lvl); am.connect(amg); o.start(); am.start(); A.L.crick = { g: lvl, o }; }
  for (const [n, f] of [['sh1', 880], ['sh2', 1318.5], ['sh3', 1760]]) tone(n, 'sine', f, A.rev);
  { const g = tone('hum', 'sawtooth', 55), f = ac.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 180; g.disconnect(); g.connect(f); f.connect(A.amb); }
  tone('sub', 'sine', 46, A.post); tone('ring', 'sine', 3150, A.post);
  A.p = { mode: S.mode, map: S.map, gear: DASH.gear, ride: ctl.ride, trk: 0, blow: 0, vis: -1, gate: false, t: ac.currentTime, honk: 0, click: 0, stop: true, horn: false, cars: new Map() };
  return true;
}
function setSound(on) {
  if (on && !A.ctx && !audioInit()) on = false;
  A.on = on; if (A.ctx) { if (on) A.ctx.resume().catch(() => {}); A.out.gain.setTargetAtTime(on ? 1 : 0, A.ctx.currentTime, .08); }
  $('snd').checked = on;
}
/* one-shots */
let GSET = null; /* in a run, the chosen sound set reshapes every cue: level, brightness, reverb */
function sTone(type, f0, f1, dur, gain, o) {
  if (!A.on) return; o = o || {}; if (GSET && GSET.on() && !o.raw) { gain *= GSET.k; if (GSET.cut && !o.cut) o = Object.assign({}, o, { cut: GSET.cut }); if (GSET.rev) o = Object.assign({}, o, { rev: (o.rev || 0) + GSET.rev }); if (GSET.soft && (type === 'square' || type === 'sawtooth')) type = 'triangle'; } const ac = A.ctx, t = Math.max(ac.currentTime, o.t || 0) + (o.at || 0), osc = ac.createOscillator(), g = ac.createGain(), a = o.attack || .004; osc.type = type; osc.frequency.setValueAtTime(Math.max(1, f0), t); if (f1) osc.frequency.exponentialRampToValueAtTime(Math.max(1, f1), t + dur);
  g.gain.setValueAtTime(.0001, t); g.gain.linearRampToValueAtTime(gain, t + a); if (o.hold) g.gain.setValueAtTime(gain, t + a + o.hold); g.gain.exponentialRampToValueAtTime(.0005, t + dur + (o.hold || 0));
  let n = osc; if (o.cut) { const f = ac.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = o.cut; n.connect(f); n = f; } n.connect(g); let out = g; if (o.pan && ac.createStereoPanner) { const p = ac.createStereoPanner(); p.pan.value = clamp(o.pan, -1, 1); g.connect(p); out = p; }
  out.connect(o.to || A.sfx); if (o.rev) { const r = ac.createGain(); r.gain.value = o.rev; out.connect(r); r.connect(A.rev); } osc.start(t); osc.stop(t + dur + (o.hold || 0) + .05); return osc;
}
function sNoise(ftype, f0, f1, dur, gain, o) {
  if (!A.on) return; o = o || {}; if (GSET && GSET.on() && !o.raw) { gain *= GSET.kn; if (GSET.rev) o = Object.assign({}, o, { rev: (o.rev || 0) + GSET.rev }); } const ac = A.ctx, t = Math.max(ac.currentTime, o.t || 0) + (o.at || 0), s = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain(), a = o.attack || .003; s.buffer = A.noise; s.loop = true; f.type = ftype; f.Q.value = o.q || .7; f.frequency.setValueAtTime(f0, t); if (f1) f.frequency.exponentialRampToValueAtTime(f1, t + dur); if (o.mid) { f.frequency.exponentialRampToValueAtTime(o.mid, t + dur * .45); f.frequency.exponentialRampToValueAtTime(f1 || f0, t + dur); }
  g.gain.setValueAtTime(.0001, t); g.gain.linearRampToValueAtTime(gain, t + a); g.gain.exponentialRampToValueAtTime(.0005, t + dur); s.connect(f); f.connect(g); let out = g; if (o.pan && ac.createStereoPanner) { const p = ac.createStereoPanner(); p.pan.value = clamp(o.pan, -1, 1); g.connect(p); out = p; }
  out.connect(o.to || A.sfx); if (o.rev) { const r = ac.createGain(); r.gain.value = o.rev; out.connect(r); r.connect(A.rev); } s.start(t, Math.random() * 1.5); s.stop(t + dur + .05);
}
function thump(k) { sTone('sine', 120, 38, .26, .5 * k); sNoise('lowpass', 900, 0, .12, .28 * k); if (k >= .8 && SFX.rattle) SFX.rattle(k); }
const SFX = {
  tick() { sNoise('highpass', 5200, 0, .018, .05); sTone('sine', 1900, 1500, .03, .03); },
  mode(m) { const f = ({ paint: 523, clay: 330, xray: 880, wire: 1175, blueprint: 659, chrome: 988 })[m] || 523; sNoise('bandpass', 500, 5200, .16, .09, { q: 2.5 }); sTone('triangle', f, 0, .09, .09, { rev: .3 }); sTone('triangle', f * 1.5, 0, .14, .08, { at: .06, rev: .4 });
    if (m === 'chrome') for (let i = 0; i < 6; i++) sTone('square', 1200 + (i * 7 % 5) * 310, 0, .035, .03, { at: .1 + i * .035, cut: 5000 }); if (m === 'xray') sTone('sine', 2400, 500, .3, .05, { rev: .5 }); if (m === 'blueprint') sNoise('highpass', 3000, 0, .25, .03, { at: .05 }); },
  map() { sNoise('lowpass', 180, 220, .55, .14, { mid: 2600, attack: .12 }); sTone('sine', 82, 40, .4, .2); },
  click() { sNoise('highpass', 3200, 0, .02, .06); sTone('triangle', 1300 + Math.random() * 1500, 0, .035, .05, { rev: .15 }); },
  ignite() { sTone('sawtooth', 55, 190, .42, .22, { cut: 900, attack: .05 }); sNoise('bandpass', 300, 1400, .4, .1, { attack: .08 }); thump(.6); },
  shift(up) { sNoise('lowpass', 1500, 0, .05, .2); sTone('square', up ? 170 : 240, up ? 110 : 150, .07, .09, { cut: 700 }); },
  pop() { sNoise('lowpass', 1300 + Math.random() * 600, 0, .05, .2 + Math.random() * .12); },
  pass(pan, k) { sNoise('bandpass', 420, 380, .5, .2 * k, { mid: 1700, q: 1.2, attack: .16, pan }); sTone('sawtooth', 150, 96, .5, .07 * k, { cut: 600, attack: .15, pan }); },
  honk(pan, big, dop) { /* a real horn is two reeds about a third apart, buzzy, with a hard start; drivers tap, double-tap or lean on it */
    dop = dop || 0; const r = Math.random(), pair = big ? [147, 185] : [[392, 494], [415, 523], [349, 440], [440, 554]][Math.random() * 4 | 0], det = 1 + (Math.random() - .5) * .02, pat = big ? [[0, 1.0 + Math.random() * .4]] : r < .4 ? [[0, .4 + Math.random() * .35]] : r < .75 ? [[0, .1], [.19, .13]] : [[0, .09], [.16, .45 + Math.random() * .2]];
    for (const [at, d] of pat) { for (const f of pair) { const f0 = f * det * (1 + dop); sTone('sawtooth', f0 * .985, f0 * (1 - dop * .6), .05, big ? .1 : .055, { hold: d, cut: big ? 1500 : 3200, pan, rev: .3, attack: big ? .035 : .006, at }); sTone('square', f0 * 2.003, f0 * 2 * (1 - dop * .6), .05, big ? .03 : .018, { hold: d, cut: big ? 2200 : 4200, pan, rev: .2, attack: big ? .04 : .008, at }); } sNoise('bandpass', big ? 500 : 1400, 0, d + .05, .01, { pan, q: 1, at }); } },
  boom() { sNoise('highpass', 1800, 0, .2, .3, { rev: .5 }); sNoise('lowpass', 520, 55, 2.8, .38, { attack: .01, rev: .35 }); sNoise('bandpass', 900, 200, 1.2, .13, { at: .08, q: .8, rev: .6 }); sTone('sine', 74, 25, 2.2, .4); sTone('triangle', 130, 40, .5, .22); for (let i = 0; i < 16; i++) sTone('triangle', 1700 + Math.random() * 3800, 0, .06 + Math.random() * .2, .03 + Math.random() * .03, { at: .12 + Math.random() * 2.6, rev: .6, pan: Math.random() * 2 - 1 }); },
  burst() { sNoise('highpass', 1500, 0, .12, .2); sNoise('lowpass', 700, 90, .7, .28); sTone('sine', 90, 34, .6, .34); for (let i = 0; i < 10; i++) sTone('triangle', 1500 + Math.random() * 3500, 0, .05 + Math.random() * .15, .04, { at: .05 + Math.random() * .9, rev: .5, pan: Math.random() * 2 - 1 }); },
  rewind(dur) { sTone('sawtooth', 70, 1100, dur, .09, { to: A.post, cut: 2600, attack: dur * .5 }); sNoise('bandpass', 300, 6500, dur, .16, { to: A.post, q: 3, attack: dur * .7 }); for (let i = 0; i < 14; i++) sNoise('highpass', 2500, 0, .03, .08, { to: A.post, at: i * dur / 14 }); },
  snap() { sTone('sine', 160, 45, .3, .6, { to: A.post }); sNoise('highpass', 4000, 0, .08, .25, { to: A.post }); },
  whirr() { sTone('sawtooth', 90, 520, .9, .08, { cut: 1500, attack: .3 }); for (let i = 0; i < 12; i++) sNoise('highpass', 3200, 0, .02, .05, { at: .1 + i * .07 }); sTone('sine', 110, 60, .2, .4, { at: .95 }); },
  screen() { sTone('sine', 48, 96, 1.2, .3, { attack: .5, rev: .4 }); sTone('triangle', 660, 0, .5, .05, { at: .9, rev: .6 }); sTone('triangle', 990, 0, .7, .05, { at: 1.05, rev: .6 }); },
  alarm() { sTone('square', 740, 0, .16, .028, { cut: 2200, rev: .5 }); sTone('square', 587, 0, .2, .028, { cut: 2200, rev: .5, at: .22 }); },
  shutter() { sNoise('highpass', 2500, 0, .03, .2); sNoise('highpass', 1800, 0, .05, .18, { at: .07 }); },
  rec() { sTone('sine', 880, 0, .09, .08); sTone('sine', 1320, 0, .14, .08, { at: .12 }); }
};
Object.assign(SFX, {
  cut(k) { sNoise('bandpass', 2400, 300, .22, .1 * k, { q: 1.2, attack: .002 }); sTone('sine', 70, 40, .22, .22 * k); },
  type() { sNoise('highpass', 4200, 0, .012, .04); sNoise('highpass', 4200, 0, .012, .035, { at: .045 }); sTone('square', 1480, 0, .02, .012, { at: .09, cut: 3000 }); },
  blowoff() { sNoise('highpass', 6200, 1600, .28, .09, { attack: .01 }); },
  rattle(k) { for (let i = 0; i < 4; i++) sTone('triangle', 900 + Math.random() * 1600, 0, .03, .04 * k, { at: .02 + i * .028 + Math.random() * .01 }); },
  sparks() { for (let i = 0; i < 7; i++) sNoise('highpass', 5000 + Math.random() * 3000, 0, .012, .05, { at: Math.random() * .22 }); },
  over(big) { sNoise('lowpass', 240, 90, .34, .32 * big, { mid: 700, attack: .09 }); },
  rib() { sNoise('lowpass', 300, 120, .12, .12, { attack: .03 }); },
  ring(n) { const f = [523, 587, 659, 784, 880, 1047, 1175, 1319][Math.floor(n || 0) % 8]; sTone('sine', f, 0, .9, .05, { rev: .8 }); sTone('sine', f * 2, 0, .5, .02, { rev: .8, at: .02 }); },
  torii() { sTone('triangle', 196, 0, 1.4, .06, { rev: .8 }); sTone('sine', 392, 0, 1.0, .03, { rev: .8 }); sNoise('lowpass', 260, 110, .3, .18, { mid: 600, attack: .08 }); },
  cheer() { sNoise('bandpass', 900, 1500, 1.6, .1, { mid: 1900, q: .6, attack: .5 }); for (let i = 0; i < 3; i++) sTone('sawtooth', 220 * (1 + i * .26), 0, .5, .03, { at: .2 + i * .08, cut: 1400, rev: .4 }); },
  tick2(f) { sTone('sine', f, 0, .025, .02); },
  beep(f, d) { sTone('square', f, 0, d || .09, .035, { cut: 2600 }); },
  reel(on) { for (let i = 0; i < 8; i++) sNoise('highpass', 2600, 0, .012, .05, { at: i * (on ? .05 - i * .003 : .03 + i * .004) }); sTone('sine', on ? 180 : 320, on ? 320 : 150, .4, .05, { attack: .1 }); },
  zip() { sNoise('bandpass', 1800, 4200, .16, .07, { q: 4 }); },
  spray(d) { sNoise('highpass', 3200, 5200, d, .07, { attack: d * .2 }); sTone('sine', 300, 900, d, .03, { attack: d * .4, rev: .5 }); },
  wrench() { for (let i = 0; i < 6; i++) sNoise('bandpass', 1500, 0, .018, .06, { at: i * .028, q: 3 }); },
  bell() { sTone('sine', 300 + Math.random() * 700, 0, 2.2, .022, { to: A.post, rev: .9, attack: .2 }); },
  ding() { sTone('sine', 1319, 0, .5, .03, { rev: .6 }); sTone('sine', 1976, 0, .5, .02, { rev: .6, at: .09 }); },
  go() { [392, 523, 659, 784].forEach((f, i) => sTone('triangle', f, 0, .14, .07, { at: i * .08, rev: .4 })); },
  down() { sTone('triangle', 440, 300, .2, .05); },
  fail() { [392, 330, 262, 196].forEach((f, i) => sTone('triangle', f, 0, .3, .07, { at: i * .16, rev: .5 })); },
  fanfare() { [523, 659, 784, 1047, 784, 1047, 1319].forEach((f, i) => sTone('triangle', f, 0, i === 6 ? .9 : .16, .07, { at: i * .11, rev: .6 })); },
  best() { [1047, 1319, 1568, 2093].forEach((f, i) => sTone('sine', f, 0, .5, .05, { at: .9 + i * .09, rev: .8 })); },
  stinger(m) { const o = { night() { sNoise('bandpass', 3000, 6000, .12, .08, { q: 6 }); sTone('sawtooth', 100, 0, .2, .05, { cut: 400 }); }, coast() { sNoise('lowpass', 500, 1400, 1.3, .18, { attack: .5 }); }, rainbow() { [1319, 1568, 1976, 2637].forEach((f, i) => sTone('sine', f, 0, .5, .035, { at: i * .05, rev: .8 })); }, forest() { sTone('triangle', 660, 0, .08, .06, { rev: .5 }); sTone('sine', 2300, 2900, .12, .03, { at: .2, rev: .6 }); sTone('sine', 2500, 3100, .1, .03, { at: .36, rev: .6 }); }, lava() { sTone('sine', 55, 30, 1.1, .24); sNoise('lowpass', 200, 60, 1, .15); }, tunnel() { sTone('triangle', 220, 0, .9, .08, { rev: .9 }); sNoise('bandpass', 700, 0, .15, .1, { rev: .9 }); }, snow() { sNoise('bandpass', 600, 1500, .9, .1, { attack: .4, q: .6 }); sTone('sine', 2093, 0, .7, .03, { rev: .8, at: .2 }); }, circuit() { SFX.cheer(); }, salt() { sNoise('highpass', 1500, 4000, 1, .07, { attack: .5 }); }, studio() {} }; (o[m] || o.studio)(); },
  ambient(m) { const p = Math.random() * 1.6 - .8, o = {
    night() { if (Math.random() < .5) { for (let i = 0; i < 6; i++) { sTone('sine', 650, 900, .45, .014, { at: i * .9, pan: p, rev: .7, attack: .1 }); sTone('sine', 900, 650, .45, .014, { at: i * .9 + .45, pan: p, rev: .7, attack: .1 }); } } else sNoise('lowpass', 140, 110, 3.5, .1, { mid: 260, attack: 1.4, pan: p }); },
    forest() { if (Math.random() < .6) { sTone('sine', 340, 300, .35, .03, { pan: p, rev: .9, attack: .08 }); sTone('sine', 300, 270, .5, .03, { at: .5, pan: p, rev: .9, attack: .08 }); } else sNoise('bandpass', 500, 900, 2.4, .05, { attack: 1, q: .5 }); },
    coast() { [0, .28, .5].forEach((at, i) => sTone('sine', 1500 - i * 120, 1050, .22, .016, { at, pan: p, rev: .7, attack: .04 })); },
    lava() { for (let i = 0; i < 4; i++) sTone('sine', 90 + Math.random() * 80, 220 + Math.random() * 120, .09, .06, { at: Math.random() * 1.2, pan: p }); },
    snow() { [1760, 2093, 2637].forEach((f, i) => sTone('sine', f, 0, 1.2, .012, { at: i * .22 + Math.random() * .1, rev: .9, pan: p })); },
    rainbow() { [0, 1, 2, 3, 4].forEach(i => sTone('sine', 1047 * Math.pow(1.122, [0, 2, 4, 7, 9][Math.floor(Math.random() * 5)]), 0, .8, .012, { at: i * .13, rev: .9, pan: Math.random() * 2 - 1 })); },
    circuit() { if (Math.random() < .5) SFX.cheer(); else { sTone('sawtooth', 440, 0, .05, .03, { hold: .5, cut: 1500, rev: .6, pan: p }); } },
    tunnel() { sTone('triangle', 130 + Math.random() * 60, 0, 1.6, .03, { rev: .9, pan: p }); sNoise('highpass', 3000, 0, .05, .03, { at: .4 + Math.random(), rev: .9 }); },
    salt() { sNoise('bandpass', 400, 1100, 3, .06, { attack: 1.4, q: .5 }); } }; if (o[m]) o[m](); }
});
function updAudio2(v, t, dt) {
  const P = A.p, L = A.L, run = ctl.ride, kmh = v * 3.6, pov = S.cinema ? S.pov || 0 : 0, M = MAPS[S.map], prep = S.cinema && cine.prep && cine.prep.length > 0, set = (n, val, tc) => L[n].g.gain.setTargetAtTime(val, t, tc || .12);
  /* cuts, captions, camera moves */
  if (S.flash > .28 && (P.flash || 0) <= .28 && !prep) SFX.cut(Math.min(1, S.flash)); P.flash = S.flash;
  if (S.cinema && S.caption !== P.cap && !prep) { if (P.cap !== undefined && S.caption) SFX.type(); P.cap = S.caption; } if (!S.cinema) P.cap = undefined;
  if (S.cinema && cam.live) { const sp = P.cx === undefined ? 0 : Math.hypot(cam.p.x - P.cx, cam.p.y - P.cy, cam.p.z - P.cz) / Math.max(dt, .008); P.cx = cam.p.x; P.cy = cam.p.y; P.cz = cam.p.z; P.cs = (P.cs || 0) + (Math.min(sp, 40) - (P.cs || 0)) * .2; set('air', clamp((P.cs - 3.5) / 16, 0, 1) * .06); } else { set('air', 0); P.cx = undefined; }
  if (S.cinema !== P.cin) { if (P.cin !== undefined) SFX.reel(S.cinema); P.cin = S.cinema; } if (S.photo !== P.photo) { if (S.photo) SFX.shutter(); P.photo = S.photo; }
  /* riding detail */
  const dl = Math.abs(S.lean - (P.lean || 0)) / Math.max(dt, .008); P.lean = S.lean; set('scrub', run ? clamp(dl * .09, 0, .045) * clamp(kmh / 80, 0, 1) : 0, .06);
  const load = run ? clamp(sim.s.ax / 5, 0, 1) : 0; if (P.load > .6 && load < .15 && DASH.rpm > 6000) SFX.blowoff(); P.load = P.load === undefined ? load : P.load + (load - P.load) * .3;
  const blink = (S.now * 3 % 1) < .5; if (run && Math.abs(S.lean) > .12 && blink !== P.blink && (pov > .3 || !S.cinema)) SFX.tick2(blink ? 1500 : 1150); P.blink = blink;
  if (run && DASH.rpm > 9800 && pov > .3 && t - (P.rev || 0) > .13) { P.rev = t; SFX.beep(2100, .05); }
  if (run && kmh > 150) set('whistle', clamp((kmh - 150) / 20, 0, 1) * .012); else set('whistle', 0);
  const km = Math.floor(DASH.odo); if (P.km !== undefined && km !== P.km && !S.cinema) SFX.ding(); P.km = km;
  if (SL.on && v > 2 && Math.random() < dt * 14) sNoise('highpass', 4000 + Math.random() * 3000, 0, .014, .05);
  /* scenery going by: overpasses, tunnel ribs, gates, rings, grandstands */
  if (run && S.env === 'night' && S.mode !== 'blueprint' && !S.freeze && M) for (const s of (S.map === 'night' ? scroll : M.scroll)) { const k = s.o.userData.sfx; if (!k) continue; const x = s.o.position.x + (s.o.userData.sx || 0), px = s.apx; s.apx = x; if (px === undefined || !(px > 0 && x <= 0 && px < 30)) continue;
    if (k === 'over') SFX.over(1); else if (k === 'rib') SFX.rib(); else if (k === 'ring') SFX.ring(P.rn = (P.rn || 0) + 1); else if (k === 'torii') SFX.torii(); else if (k === 'arch') SFX.over(1.2); else if (k === 'gantry') SFX.over(.7); else if (k === 'crowd') SFX.cheer(); }
  /* now and then, something in the distance */
  if (P.amb === undefined || S.map !== P.ambMap) { P.amb = t + 5 + Math.random() * 8; P.ambMap = S.map; } if (t > P.amb && S.env === 'night' && !S.freeze && S.mode !== 'blueprint') { P.amb = t + 9 + Math.random() * 14; SFX.ambient(S.map); }
  /* build: a wrench now and then, the spray pass, and frozen parts ringing in bullet time */
  if (S.cinema && !cine.built && !prep) { const d = app.buildDuration(.4) - .1, mt = cine.t; if (mt > d && !P.paint) { P.paint = true; SFX.spray(1.05); } if (mt < d && t - (P.wr || 0) > 1.15) { P.wr = t; SFX.wrench(); } } else P.paint = false;
  if (S.freeze && BL.a > .5 && Math.random() < dt * 1.6) SFX.bell();
}
const AMB = { night: { city: .06, rumble: .035 }, forest: { crick: .012, wind: .03 }, tunnel: { rumble: .1, tun: .55 }, coast: { waves: .1, wind: .02 }, salt: { wind: .05 }, rainbow: { sh: .014 }, circuit: { crowd: .06 }, lava: { rumble: .13, fire: .05 }, snow: { wind: .045 }, studio: {} };
function updAudio(v) {
  if (!A.on) return; const ac = A.ctx, t = ac.currentTime, P = A.p, dt = Math.min(.1, t - P.t), L = A.L, set = (n, val, tc) => L[n].g.gain.setTargetAtTime(val, t, tc || .15); P.t = t;
  const kmh = v * 3.6, run = ctl.ride ? 1 : 0, slow = Math.pow(Math.max(S.ts, .02), .45), ax = run ? sim.s.ax : 0, load = clamp(ax / 5, 0, 1), flat = S.mode === 'blueprint' ? .3 : 1, M = MAPS[S.map], amb = AMB[S.map] || {}, wet = isWet(), pov = S.cinema ? S.pov || 0 : 0, gate0 = !!(GATE.g && GATE.g.visible), mOn = MU.on ? .6 : 1;
  /* the mix follows the scene; loud events duck the music and beds, and the kick nudges the engine */
  P.duck = Math.max(0, (P.duck || 0) - dt / 1.3); const sc = GM.on ? [.55, 1] : !S.cinema ? [.6, 1] : !cine.built ? [.5, 1] : pov > .5 ? [.42, 1.3] : S.freeze ? [.55, .5] : gate0 && v < 1 ? [.72, .6] : SL.on ? [.5, 1.1] : [.6, 1];
  { const vS = S.volS == null ? 1 : S.volS; A.sfx.gain.setTargetAtTime(.9 * vS, t, .05); if (A.rev && A.rev.context && !A.revOut) { /* reverb return follows the louder of the two faders */ } }
  A.mus.gain.setTargetAtTime(sc[0] * 1.3 * (1 - .7 * P.duck) * (S.volM == null ? 1 : S.volM) * (GM.on && GOPT.music === 'off' ? 0 : GM.on && GM.heat ? 1.12 : 1) * (S.cinema && S.ts < .6 ? .5 : 1), t, .06); A.amb.gain.setTargetAtTime((1 - .5 * P.duck) * (S.volS == null ? 1 : S.volS), t, .08); A.eng.gain.setTargetAtTime((S.volS == null ? 1 : S.volS) * sc[1] * (1 - .35 * P.duck) * (MU.kick && t - MU.kick < .09 && t >= MU.kick ? .82 : 1), t, .03);
  /* engine */
  const f = (34 + DASH.rpm / 60 * .86) * slow; A.osc.forEach(o => o.o.frequency.setTargetAtTime(f * o.mul, t, .05));
  A.lp.frequency.setTargetAtTime(((small ? 520 : 240) + DASH.rpm * .17 + load * 1100) * slow, t, .05); A.eg.gain.setTargetAtTime(run * (.076 + Math.min(kmh, 170) / 170 * .068 + load * .06) * (1 + pov * .3), t, .08);
  A.whine.frequency.setTargetAtTime(Math.max(60, DASH.rpm / 60 * 6.1 * slow), t, .06); A.wg.gain.setTargetAtTime(run * (.004 + load * .012) * (small ? .4 : 1), t, .1); A.tun.gain.setTargetAtTime(amb.tun || 0, t, .3);
  if (DASH.gear !== P.gear) { if (DASH.gear && P.gear && run) SFX.shift(DASH.gear > P.gear); P.gear = DASH.gear; }
  if (run && ax < -1.2 && DASH.rpm > 4200 && Math.random() < dt * 5) SFX.pop();
  if (ctl.ride !== P.ride) { P.ride = ctl.ride; if (ctl.ride) SFX.ignite(); }
  /* tyres, wind, weather, place */
  set('wind', (run * Math.pow(Math.min(kmh, 175) / 170, 2) * .26 * slow + (amb.wind || 0)) * flat, .1); L.wind.fl.frequency.setTargetAtTime(480 + kmh * 6, t, .1);
  set('rain', S.rain && M && M.rain && !M.snow ? .034 * flat : 0, .2); set('tyre', run && wet ? Math.min(1, kmh / 150) * .05 * slow : 0, .1);
  set('squeal', run && ctl.brake > 0 && v > 5 && !SL.on ? (small ? .025 : .05) * Math.min(1, v / 25) : 0, .04); L.squeal.fl.frequency.setTargetAtTime(1500 + v * 22 + 140 * Math.sin(t * 31) + 90 * Math.sin(t * 47), t, .03);
  for (const n of ['rumble', 'city', 'crowd', 'waves', 'crick']) set(n, (amb[n] || 0) * flat * (n === 'rumble' ? mOn : 1) * (n === 'waves' ? .6 + .4 * Math.sin(t * .7) : n === 'crowd' ? .8 + .2 * Math.sin(t * 1.9) : 1), .3);
  for (const [i, n] of ['sh1', 'sh2', 'sh3'].entries()) set(n, (amb.sh || 0) * (.6 + .4 * Math.sin(t * (.3 + i * .17) + i * 2)), .3);
  set('fire', (amb.fire || 0) + (TRK.tau > 0 ? .16 * Math.max(S.ts, .12) : 0), .1);
  /* slow motion: the world goes dull, a low drone and a thin ring take over */
  const still = 1 - Math.min(1, S.ts), cut = TRK.phase === 3 ? lerp(420, 9000, TRK.rw * TRK.rw) : S.ts < .98 ? Math.max(420, 20000 * Math.pow(S.ts, 1.5)) : 20000;
  A.mf.frequency.setTargetAtTime(cut, t, .09); set('sub', still * .07, .2); set('ring', small ? 0 : (S.freeze ? still : 0) * .011, .5);
  /* changes of look and place */
  const prep = S.cinema && cine.prep && cine.prep.length > 0;
  if (S.mode !== P.mode) { if (!prep && !(S.cinema && cine.t < .2)) SFX.mode(S.mode); P.mode = S.mode; }
  if (S.map !== P.map) { if (!prep) { SFX.map(); SFX.stinger(S.map); } P.map = S.map; }
  /* parts seating during a build */
  if (S.cinema && !cine.built && !prep) { let n = 0; for (const m of app.meshes) if (!m.userData.hideByBuild) n++; if (P.vis >= 0 && n > P.vis && t - P.click > .045) { SFX.click(); P.click = t; } P.vis = n; } else P.vis = -1;
  /* traffic: a whoosh as each car goes by, a horn from the ones the bike cuts close to */
  if (M && M.cars && run && S.env === 'night' && !S.freeze) for (const c of M.cars) { const x = c.o.position.x, px = P.cars.get(c); P.cars.set(c, x); if (px === undefined || !c.o.visible || Math.abs(x - px) > 20) continue;
    if ((px > 0) !== (x > 0)) { const dz = c.o.position.z - S.lat, rel = Math.abs(v - (c.v > 0 ? (c.cur == null ? c.v : c.cur) : c.v)), pan = clamp(dz / 6, -1, 1) * .8, k = clamp(rel / 30, .25, 1.3) * clamp(1.6 - Math.abs(dz) / 9, .3, 1); SFX.pass(pan, k);
      if (c.v > 0 && Math.abs(dz) < 2.5 && rel > 6 && t - P.honk > 2.2 && Math.random() < .6) { P.honk = t; SFX.honk(pan, false, .045); P.duck = Math.max(P.duck, .3); } else if (c.v < 0 && t - P.honk > 6 && Math.random() < .14) { P.honk = t; SFX.honk(pan, false, .09); } } }
  /* tanker: air horn on the way in, then the blast, the rewind and the snap back */
  if (TRK.phase === 1 && TRK.rel < 75 && !P.horn) { P.horn = true; SFX.honk(.3, true, -.03); P.duck = Math.max(P.duck, .45); } if (TRK.phase !== 1) P.horn = false;
  if (TRK.phase !== P.trk) { if (TRK.phase === 2) { SFX.boom(); P.duck = 1; } else if (TRK.phase === 3) { SFX.rewind(1.35); P.duck = .6; } else if (TRK.phase === 4) SFX.snap(); P.trk = TRK.phase; }
  const bl = BL.target ? 1 : 0; if (bl !== P.blow) { if (!TRK.phase) { if (bl) { SFX.burst(); P.duck = .8; } else SFX.whirr(); } P.blow = bl; }
  /* the gate: a hum that grows, a two-tone alarm, the screen waking, the bike settling */
  const gate = !!(GATE.g && GATE.g.visible); set('hum', gate ? clamp(1 - GATE.rel / 70, 0, 1) * .05 : 0, .3);
  if (gate !== P.gate) { P.gate = gate; P.alarm = t; P.stop = !gate; } if (gate && t - P.alarm > 1.15) { P.alarm = t; SFX.alarm(); }
  updAudio2(v, t, dt);
  if (gate && !P.stop && v < .3) { P.stop = true; thump(.7); sNoise('highpass', 3000, 0, .5, .05, { attack: .1 }); SFX.screen(); }
}

/* ---------- ui helpers ---------- */
const uiRide = b => { if (ctl.ride !== b) $('ride').click(); };
const uiSpeed = v => { const e = $('speed'); e.value = v; e.dispatchEvent(new Event('input')); };
const uiMode = m => { const b = $('mode').querySelector(`[data-v="${m}"]`); if (b) b.click(); };
const uiExplode = v => { const e = $('explode'); e.value = v; e.dispatchEvent(new Event('input')); };
const seg = (id, fn) => $(id).addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; for (const c of $(id).children) c.setAttribute('aria-pressed', c === b ? 'true' : 'false'); fn(b.dataset.v); });

/* ---------- cinema: two cuts, both timed to a 110 BPM grid ---------- */
const BEAT = 60 / 88, HOOK = 0, MAPBEAT = BEAT * 4;
const cine = { t: 0, idx: -1, saved: null, built: true, map: -1 };
const partsLabel = ($('stats').textContent.match(/(\d+) parts, (\d+)k/) || []);
{ const st = $('stats'), fixStats = () => { if (/hand-built mesh/i.test(st.textContent)) st.textContent = st.textContent.replace(/hand-built mesh/i, 'bike mesh written in code'); }; fixStats(); new MutationObserver(fixStats).observe(st, { childList: true, characterData: true, subtree: true }); }
const envClick = m => { const b = $('env').querySelector(`[data-v="${m}"]`); if (b) b.click(); };
const TOUR = ['night', 'tunnel', 'forest', 'snow', 'coast', 'circuit', 'salt', 'lava', 'rainbow'];
const MAPNAME = { night: 'NEON CITY', tunnel: 'TUNNEL', forest: 'FOREST ROAD', snow: 'SNOW PASS', coast: 'COAST', circuit: 'CIRCUIT', salt: 'SALT FLAT', lava: 'LAVA', rainbow: 'RAINBOW ROAD' };
/* camera poses: [time, position, target, fov]. z of -99 means the map's long-lens distance */
const HOOKKEYS = [[0, [2.5, .42, -2.5], [.1, .5, 0], 40], [HOOK, [3.5, .75, -3.2], [0, .5, 0], 34]];
/* map section: the camera makes one full orbit of the bike while the maps change, so each stage is seen from its own side */
const ORB0 = 33.7, ORB1 = 44.4, pw = (pts, u) => { let i = 0; while (i < pts.length - 2 && u > pts[i + 1][0]) i++; const a = pts[i], b = pts[i + 1]; return lerp(a[1], b[1], sstep(a[0], b[0], u)); };
const ORBIT = Array.from({ length: 21 }, (_, i) => { const u = i / 20, th = (-42.2 - 352.3 * u) * Math.PI / 180, r = pw([[0, 4.3], [.15, 5], [.45, 5.6], [.8, 7.2], [1, 7.8]], u), y = pw([[0, 1.1], [.12, .55], [.3, 1], [.45, 2.3], [.62, 1.3], [.8, 3.1], [.92, 1.8], [1, 1.1]], u);
  return [lerp(ORB0, ORB1, u), [Math.cos(th) * r, y, Math.sin(th) * r], [.2, pw([[0, .45], [.45, 1.25], [.8, .6], [1, .45]], u), 0], pw([[0, 40], [.2, 45], [.8, 47], [.93, 38], [1, 25]], u)]; });
const KEYS = [
  [0, [4.6, 1.7, -4.0], [0, .5, 0], 30], [2.8, [2.3, 1.25, -4.7], [0, .5, 0], 30], [5.6, [3.3, .9, -2.9], [0, .5, 0], 30],
  [6.7, [3.0, .42, -2.6], [.1, .5, 0], 35], [9.4, [1.4, .32, -3.6], [.1, .5, 0], 37],
  [11.0, [-1.55, .5, -1.4], [-.72, .4, 0], 30], [12.7, [-1.38, .46, -1.18], [-.72, .4, 0], 30],
  [14.7, [-4.7, 1.15, -1.0], [.6, .55, 0], 38], [16.2, [-1.9, 1.62, -.5], [.45, .9, 0], 42], [16.8, [-.78, 1.4, -.1], [1.2, .85, 0], 50], [17.25, [-.3, 1.24, 0], [1.0, .8, 0], 58], [18.5, [-.3, 1.245, 0], [1.0, .82, 0], 60], [19.3, [-.31, 1.26, 0], [1.0, .88, 0], 60], [19.75, [-3.0, 1.9, -1.5], [6, 1.2, .8], 50],
  [20.35, [-6.4, 2.6, -3.8], [5, 1.4, 1], 52],
  [21.7, [-5.6, 2.4, -4.4], [2.2, 1.2, .6], 42], [23.3, [.8, 1.2, -8.2], [2.6, 1.3, .6], 40], [24.9, [8.6, 1.8, -5.4], [2.6, 1.3, .6], 40], [26.5, [6.2, 2.4, -6.2], [1.6, 1, .4], 40],
  [27.8, [-6.4, 1.7, -2.6], [3, .8, .6], 40], [28.9, [-.9, .95, -99], [0, .6, 0], 13], [32.6, [1.1, .9, -99], [0, .6, 0], 12],
  /* the long side-on lens holds through the cut back to paint, so wire, blueprint, characters and the real bike all sit in the same place in frame; then a hard cut to the orbit */
  [33.12, [1.38, .9, -99], [0, .6, 0], 12], [33.16, [3.185, 1.1, -2.888], [.2, .45, 0], 40],
  ...ORBIT,
  [46.6, [3.9, .34, -3.9], [.2, .5, -.5], 31], [47.9, [2.6, .5, -4.6], [.6, .7, -.4], 33], [49.3, [-3.4, 1.0, -5.2], [6, 2.6, 0], 42], [51.2, [-7.6, 1.35, -2.5], [14, 4.4, .3], 46], [53.6, [-5.8, 1.3, -2.2], [14, 4.4, .2], 46]
];
/* with the rider seated the camera comes in over his shoulder and leaves the same way, not through his back */
const KEYS_R = KEYS.flatMap(k => k[0] === 16.2 ? [[16.2, [-1.25, 1.8, -1.1], [.6, .95, 0], 44]] : k[0] === 16.8 ? [[16.8, [-.72, 1.64, -.6], [1.0, .86, 0], 50]] : k[0] === 19.75 ? [[19.52, [-.8, 1.72, -.85], [1.6, .95, .1], 56], [19.8, [-2.6, 2.0, -1.9], [5, 1.2, .6], 50]] : [k]);
const MAINLEN = KEYS[KEYS.length - 1][0], total = () => S.cut === 'tour' ? TOURLEN : HOOK + MAINLEN;
const qb = t => Math.round(t / (BEAT / 2)) * (BEAT / 2), LAUNCH = qb(6.3);
const sched = (t0, beats, maps) => { let t = t0; return beats.map((b, i) => { const e = [t, maps[i]]; t += b * BEAT; return e; }); };
/* map flips speed up to a half-beat, then slow back down */
const FLIPS = sched(qb(33.8), [2.5, 2.5, 2.5, 2.5, 1, 1, 1, 1, 1], ['coast', 'rainbow', 'forest', 'lava', 'tunnel', 'snow', 'circuit', 'salt', 'home']);
const TOURBEATS = [5, 5, 4, 4, 3, 3, 3, 3, 3, .5, .5, .5, .5, .5, .5, .5, .5, 1, 1, 2, 4], TOURLEN = TOURBEATS.reduce((a, b) => a + b, 0) * BEAT, TOURSCHED = sched(0, TOURBEATS, TOURBEATS.map((b, i) => i === TOURBEATS.length - 1 ? TOUR[0] : TOUR[i % TOUR.length]));
const TOURKEYS = Array.from({ length: 31 }, (_, i) => { const u = i / 30, th = (-150 - 540 * u) * Math.PI / 180, r = 5.6 + 1.2 * Math.sin(u * 9.4), y = 1.5 + 1.1 * Math.sin(u * 12.6 + 4); return [TOURLEN * u, [Math.cos(th) * r, Math.max(.5, y), Math.sin(th) * r], [.2, .6 + .4 * Math.sin(u * 6.3), 0], 44]; });
const CAPS = [[0, () => ['01', 'BUILD', `${partsLabel[1] || ''} PARTS  /  ${({ clay: 'CLAY', wire: 'WIRE', xray: 'X-RAY' })[S.mode] || 'PAINT'}`]], [LAUNCH, () => ['02', 'LAUNCH', `${Math.round(sim.s.v * 3.6)} KM/H`]], [10.2, () => ['03', 'REAR SHOCK', S.ts < .6 ? 'SLOW ' + S.ts.toFixed(2) + 'X' : 'BUMP 50 MM']], [12.9, () => ['04', 'TRAFFIC', (AUTO.side ? (AUTO.side > 0 ? 'PASSING RIGHT' : 'PASSING LEFT') : 'CLEAR') + '  /  LEAN ' + Math.abs(Math.round(S.lean * 57.3)) + ' DEG']], [16.5, () => ['05', 'DASH', `GEAR ${DASH.gear || 'N'}, ${Math.round(DASH.rpm / 100) * 100} RPM`]], [qb(16.9), () => ['05', 'COCKPIT', `GEAR ${DASH.gear || 'N'}, ${Math.round(DASH.rpm / 100) * 100} RPM`]], [19.7, () => ['06', 'CRANE', `${Math.round(sim.s.v * 3.6)} KM/H`]], [qb(18.9), () => ['06', 'TANKER', 'CROSSING AHEAD']], [qb(20.5), () => ['07', 'BULLET TIME', `${partsLabel[1] || ''} PARTS, TIME STOPPED`]], [qb(25.2), () => ['07', 'REWIND', '<<  ' + Math.round(TRK.back) + ' M']], [qb(26.6), () => ['07', 'SECOND TAKE', TRK.dodge ? 'PASSING LEFT' : 'CLEAR']], [qb(28.6), () => ['08', ({ xray: 'X-RAY', wire: 'WIRE', blueprint: 'BLUEPRINT' })[S.mode] || 'LONG LENS', S.mode === 'paint' ? 'PARALLAX' : 'SAME BIKE, NEW LOOK']], [qb(31.2), () => ['09', 'ASCII', 'DRAWN IN CHARACTERS']], [qb(32.8), () => ['10', 'FULL RUN', `${Math.round(sim.s.v * 3.6)} KM/H`]], [qb(44.4), () => ['11', sim.s.v < .5 ? 'SECTOR GATE 07' : 'POWER SLIDE', sim.s.v < .5 ? 'END OF THE ROAD' : `${Math.round(sim.s.v * 3.6)} KM/H`]]];
const EVENTS = [
  [0, () => { uiRide(false); app.setMode('clay'); cine.built = false; S.forceSlow = false; S.leanScript = 0; }],
  ...[[1.6, 'wire'], [2.7, 'xray'], [3.3, 'clay'], [3.8, 'wire'], [4.35, 'xray']].map(([at, m]) => [qb(at), () => { if (!cine.built) { app.setMode(m); S.flash = .3; } }]), [4.82, () => { if (!cine.built) app.setMode('clay'); }],
  [LAUNCH, () => { cine.built = true; app.setBuild(null); app.setMode('paint'); sim.s.v = 15; uiSpeed(150); uiRide(true); S.flash = .5; }],
  [qb(10.3), () => { S.forceSlow = true; sim.addBump(sim.s.v * .8 + .9, .05, .5); }], [qb(12.8), () => { S.forceSlow = false; carAhead(44, 0); carAhead(105, 1); }],
  [qb(16.5), () => { S.leanScript = 0; uiSpeed(104); }], [qb(18.2), () => uiSpeed(160)],
  [qb(16.1), () => truck('spawn')], [qb(20.5), () => { cineBlow(true); truck('boom'); }], [qb(25.2), () => { BL.target = 0; truck('rewind'); }], [qb(26.6), () => { S.freeze = false; blowSnap(); truck('second'); }],
  [qb(29.2), () => { app.setMode(small ? 'wire' : 'blueprint'); S.flash = .45; }], /* two looks held for nearly two seconds each, where there were four in a hurry */
  [qb(31.0), () => { app.setMode('chrome'); S.flash = .6; }], [qb(32.8), () => { app.setMode('paint'); S.flash = .6; sim.addBump(sim.s.v * 1.4, .045, .5); carAhead(70, 0); }],
  [FLIPS[FLIPS.length - 1][0], () => uiSpeed(118)], [qb(44.4), () => slide(true)]
];
function cineBlow(on) {
  if (on) { S.freeze = true; S.leanScript = 0; items.forEach(i => i.o.position.copy(i.rest)); blowPrep(true); BL.target = 1; S.shake = 1.2; thump(1); blowBurst(); } else BL.target = 0;
}
const cr = (a, b, c, d, u) => .5 * ((2 * b) + (-a + c) * u + (2 * a - 5 * b + 4 * c - d) * u * u + (-a + 3 * b - 3 * c + d) * u * u * u);
const cam = { p: V(0, 0, 0), t: V(0, 0, 0), fov: 30, live: false };
function cinePose(K, time) {
  let i = 0; while (i < K.length - 2 && time >= K[i + 1][0]) i++;
  const lz = (MAPS[S.map] && MAPS[S.map].longZ) || -9.5, k = n => { const q = K[clamp(n, 0, K.length - 1)]; return q[1][2] === -99 ? [q[0], [q[1][0], (MAPS[S.map] && MAPS[S.map].longY) || q[1][1], lz], q[2], q[3] * 9.5 / -lz] : q; }, a = k(i - 1), b = k(i), c = k(i + 1), d = k(i + 2), raw = clamp((time - b[0]) / (c[0] - b[0]), 0, 1), u = lerp(raw, sstep(0, 1, raw), .55);
  const out = { p: [0, 0, 0], t: [0, 0, 0], fov: clamp(cr(a[3], b[3], c[3], d[3], u), 9, 55) };
  for (let n = 0; n < 3; n++) { out.p[n] = cr(a[1][n], b[1][n], c[1][n], d[1][n], u); out.t[n] = cr(a[2][n], b[2][n], c[2][n], d[2][n], u); }
  out.p[1] = Math.max(.16, out.p[1]); return out;
}
function cineRestart(loop) { const again = loop && S.cut !== 'tour'; cine.looped = again; cine.t = again ? HOOK + LAUNCH + .001 : 0; if (!again) cine.idx = -1; cine.map = -1; cam.live = false; hud.length = 0; hist.length = 0; MU.step = -1; S.card = null; S.freeze = false; blowSnap(); slide(false); truck('off'); if (again) { sim.s.v = 15; uiRide(true); if (S.map !== cine.home) envClick(cine.home); app.setMode('paint'); uiSpeed(150); S.flash = .6; } }
function enterCinema() {
  if (S.cinema) return; if (GM.on) gameExit(); if (S.photo) photo(false);
  cine.saved = { speed: +$('speed').value, ride: ctl.ride, env: S.map }; blowSnap();
  uiExplode(0); uiMode('paint');
  if (S.map === 'studio') envClick('night'); cine.home = S.cut === 'tour' ? TOUR[0] : S.map;
  /* warm every map and look one step per frame, behind a progress card, so nothing freezes */
  cine.prep = TOUR.filter(m => !MAPS[m].warm).map(m => () => { envClick(m); MAPS[m].warm = true; });
  if (cine.prep.length) cine.prep.push(() => envClick(cine.home));
  if (S.cut !== 'tour' && !small && !cine.looksWarm) { for (const m of ['xray', 'wire', 'blueprint', 'chrome', 'paint']) cine.prep.push(() => app.setMode(m)); cine.looksWarm = true; }
  cine.prepN = cine.prep.length; cine.prepTick = 0;
  if (small && innerHeight > innerWidth && S.fmt === '16x9') { const b = $('fmt').querySelector('[data-v="4x5"]'); if (b) { for (const c of $('fmt').children) c.setAttribute('aria-pressed', c === b ? 'true' : 'false'); S.fmt = '4x5'; } }
  ctl.autoBumps = false; S.cinema = true; cineRestart();
  document.body.classList.add('cinema'); $('cine').setAttribute('aria-pressed', 'true'); if (controls) controls.enabled = false;
  renderer.setPixelRatio(S.ss); if (composer) composer.setPixelRatio(S.ss); dispatchEvent(new Event('resize'));
}
function exitCinema() {
  if (!S.cinema) return; if (REC.mr) stopRec(true);
  S.cinema = false; S.pov = 0; S.forceSlow = false; S.freeze = false; blowSnap(); slide(false); truck('off'); S.leanScript = 0; S.caption = ''; S.card = null; MU.step = -1; app.setBuild(null); uiMode('paint');
  const s = cine.saved; uiSpeed(s.speed); uiRide(s.ride); if (s.env !== S.map) envClick(s.env); ctl.autoBumps = false;
  document.body.classList.remove('cinema'); $('cine').setAttribute('aria-pressed', 'false'); if (controls) controls.enabled = true;
  renderer.setPixelRatio(S.pr || basePR); if (composer) composer.setPixelRatio(S.pr || basePR); dispatchEvent(new Event('resize'));
}
function updCinema(dt) {
  if (!S.cinema) return;
  if (cine.prep && cine.prep.length) {
    if (cine.prepTick++ % 3 === 0) { try { cine.prep.shift()(); } catch (e) { console.warn(e); } }
    S.caption = ''; S.capSub = ''; S.card = { type: 'prep', a: 1, k: 1 - cine.prep.length / cine.prepN };
    const c0 = cinePose(S.cut === 'tour' ? TOURKEYS : KEYS, 0); cam.p.fromArray(c0.p); cam.t.fromArray(c0.t); cam.fov = c0.fov; cam.live = false; cine.t = 0; cine.idx = -1; cine.map = -1;
    if (!cine.prep.length && S.map !== cine.home) envClick(cine.home);
    return;
  }
  const t0 = cine.t; cine.t += dt; const first = cine.idx < 0, kmh = Math.round(sim.s.v * 3.6); let c;
  if (cine.t >= total()) { if (REC.mr) stopRec(false); cineRestart(true); return; }
  S.card = null;
  if (first) { cine.idx = 1; cine.built = true; app.setBuild(null); app.setMode('paint'); S.forceSlow = false; S.leanScript = 0; sim.s.v = 43; uiSpeed(160); uiRide(true); }
  if (S.cut === 'tour') {
    let mi = 0; while (mi < TOURSCHED.length - 1 && cine.t >= TOURSCHED[mi + 1][0]) mi++;
    if (mi !== cine.map) { cine.map = mi; const fast = TOURBEATS[mi] < 1; if (S.map !== TOURSCHED[mi][1]) envClick(TOURSCHED[mi][1]); S.flash = fast ? .3 : .8; if (!fast) thump(.5); if (mi % 4 === 1) sim.addBump(sim.s.v * 1.1, .045, .5); if (mi === TOURSCHED.length - 1) uiSpeed(110); }
    S.caption = MAPNAME[S.map] || ''; S.capSub = `${TOUR.length} MAPS  /  ${kmh} KM/H`;
    if (cine.t < 1.7) S.card = { type: 'tour', a: sstep(0, .25, cine.t) * sstep(1.7, 1.3, cine.t) };
    c = cinePose(TOURKEYS, cine.t);
  } else {
    const mt = cine.t - HOOK, m0 = t0 - HOOK;
    if (mt < 0) { S.caption = 'FULL RUN'; S.capSub = `00  /  ${kmh} KM/H`; c = cinePose(HOOKKEYS, cine.t); }
    else {
      if (m0 < 0) { cam.live = false; S.flash = 1; }
      for (const [at, fn] of EVENTS) if (at === 0 ? first : at > m0 && at <= mt) fn();
      if (!cine.built) { const d = app.buildDuration(.4) - .1; app.setBuild(Math.min(mt, d), .4); if (mt > d) app.sweepMode('clay', 'paint', (mt - d) / 1.05); }
      { let fi = -1; while (fi < FLIPS.length - 1 && mt >= FLIPS[fi + 1][0]) fi++; if (fi >= 0 && fi !== cine.map) { cine.map = fi; const m = FLIPS[fi][1] === 'home' ? cine.home : FLIPS[fi][1]; if (S.map !== m) envClick(m); S.flash = fi > 3 && fi < 8 ? .3 : .7; } }
      let cap = CAPS[0][1]; for (const [at, fn] of CAPS) if (mt >= at) cap = fn; const cp = cap(); S.caption = cine.map >= 0 && !SL.on ? (MAPNAME[S.map] || cp[1]) : cp[1]; S.capSub = cp[0] + '  /  ' + cp[2];
      if (mt > .15 && mt < 2.7) S.card = { type: 'title', a: sstep(.15, .5, mt) * sstep(2.7, 2.2, mt) };
      c = cinePose(RIDER.on ? KEYS_R : KEYS, mt);
    }
  }
  /* ease the camera toward the path so pose changes never snap */
  const k = cam.live ? 1 - Math.exp(-dt / .11) : 1; cam.live = true;
  cam.p.x += (c.p[0] - cam.p.x) * k; cam.p.y += (c.p[1] - cam.p.y) * k; cam.p.z += (c.p[2] - cam.p.z) * k;
  cam.t.x += (c.t[0] - cam.t.x) * k; cam.t.y += (c.t[1] - cam.t.y) * k; cam.t.z += (c.t[2] - cam.t.z) * k; cam.fov += (c.fov - cam.fov) * k;
}
function drawCard(g, W, H, k) {
  const cd = S.card; if (!cd || cd.a <= .01) return; if (cd.type === 'title') return; /* the centred opening title replaces the old corner card */
  const disp = s => `700 ${s}px "Barlow Condensed","Arial Narrow",sans-serif`, mono = s => `500 ${s}px "IBM Plex Mono",ui-monospace,monospace`, fs = Math.min(170 * k, W * .15);
  g.save(); g.globalAlpha = cd.a; g.textAlign = 'center'; g.textBaseline = 'alphabetic'; g.shadowColor = 'rgba(0,0,0,.85)'; g.shadowBlur = 18 * k;
  if (cd.type === 'prep') { g.shadowBlur = 0; g.fillStyle = '#05060a'; g.fillRect(0, 0, W, H); g.fillStyle = '#f1ece6'; g.font = disp(fs * .4); g.fillText('PREPARING THE CUT', W / 2, H * .47); const bw = Math.min(W * .5, 520 * k); g.fillStyle = 'rgba(241,236,230,.18)'; g.fillRect(W / 2 - bw / 2, H * .47 + fs * .2, bw, 5 * k); g.fillStyle = '#e0232b'; g.fillRect(W / 2 - bw / 2, H * .47 + fs * .2, bw * cd.k, 5 * k); g.restore(); return; }
  if (cd.type === 'end') { g.shadowBlur = 0; g.fillStyle = 'rgba(4,5,8,.72)'; g.fillRect(0, 0, W, H); g.fillStyle = '#f1ece6'; g.font = disp(fs * .52); g.fillText(`${partsLabel[1] || ''} PARTS. NO 3D SOFTWARE.`, W / 2, H * .4); g.fillStyle = '#e0232b'; g.fillText('EVERY ONE WRITTEN AS CODE.', W / 2, H * .4 + fs * .56); const L = $('fallogo'), lh = fs * .5, lw = L && L.naturalWidth ? lh * L.naturalWidth / L.naturalHeight : 0; g.fillStyle = 'rgba(241,236,230,.85)'; g.font = mono(fs * .12); g.fillText('BUILT WITH', W / 2, H * .4 + fs * 1.15); if (lw) g.drawImage(L, W / 2 - lw / 2, H * .4 + fs * 1.3, lw, lh); }
  else { /* lower third: sits above the telemetry, clear of the bike */
    const a = cd.type === 'tour' ? `${TOUR.length} MAPS, ` : 'AKIRA: ', b = cd.type === 'tour' ? 'ONE BIKE' : 'IGNITION', m = 44 * k, ls = Math.min(92 * k, W * .1), y = H - m - ((S.hud ? 150 : 0) + 30) * k, slide = (1 - cd.a) * 30 * k;
    g.textAlign = 'left'; g.font = disp(ls); const aw = g.measureText(a).width;
    g.fillStyle = '#e0232b'; g.fillRect(m - slide, y - ls * .8, 6 * k, ls * .92); g.fillStyle = '#f1ece6'; g.fillText(a, m + 22 * k - slide, y); g.fillStyle = '#e0232b'; g.fillText(b, m + 22 * k + aw - slide, y); }
  g.restore();
}

/* ---------- layout: full window normally, a fixed output frame in cinema ---------- */
const origResize = app.resize;
app.resize = (w, h) => { if (S.cinema || S.photo) { const [ow, oh] = fmt(); origResize(ow, oh); } else origResize(w, h); };
function layout() {
  const W = innerWidth, H = innerHeight;
  if (S.cinema || S.photo) {
    const [ow, oh] = fmt(), sc = Math.min(W / ow, H / oh), w = Math.floor(ow * sc), h = Math.floor(oh * sc);
    for (const el of [stageEl, overlay]) Object.assign(el.style, { left: ((W - w) >> 1) + 'px', top: ((H - h) >> 1) + 'px', width: w + 'px', height: h + 'px', right: 'auto', bottom: 'auto' });
    camera.clearViewOffset(); camera.aspect = ow / oh; camera.updateProjectionMatrix(); overlay.width = ow; overlay.height = oh;
  } else {
    for (const el of [stageEl, overlay]) el.style.cssText = '';
    overlay.width = Math.round(W * basePR); overlay.height = Math.round(H * basePR);
    if (GM.on) { camera.clearViewOffset(); camera.aspect = W / H; camera.updateProjectionMatrix(); }
  }
}
addEventListener('resize', layout);

/* ---------- clip HUD ---------- */
const hud = [];
function rrect(g, x, y, w, h, r) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); }
/* scrolling source in the corner of the clip: these are real lines from this page's own code */
const CODE = { lines: ['// loading source'], y: 0 };
fetch('fx.js').then(r => r.text()).then(tx => { const L = tx.split('\n').map(s => s.replace(/\s+$/, '')).filter(s => s.trim().length > 3 && s.length < 600 && !/base64|RIDER_B64/.test(s)); if (L.length > 50) CODE.lines = L; }).catch(() => {});
const codeCv = document.createElement('canvas'), codeG = codeCv.getContext('2d');
function drawCode(G, W, H, k) {
  if (!S.code || (S.card && S.card.type !== 'end' && S.card.type !== 'prep' && S.card.a > .03)) return; const m = 44 * k, pw = Math.round(Math.min(430 * k, W - m * 2 - 150 * k)); if (pw < 180 * k) return;
  const lh = 18.5 * k, n = 5, ph = Math.round(lh * n + 14 * k), X = m, Y = H - m - (S.hud ? 78 + 62 : 0) * k - ph, fs = 12.5 * k, cols = Math.floor((pw - 20 * k) / (fs * .6)), base = Math.floor(CODE.y), frac = CODE.y - base, g = codeG, x = 0, y = 0;
  if (codeCv.width !== pw || codeCv.height !== ph) { codeCv.width = pw; codeCv.height = ph; }
  g.setTransform(1, 0, 0, 1, 0, 0); g.globalCompositeOperation = 'source-over'; g.globalAlpha = 1; g.clearRect(0, 0, pw, ph); g.shadowColor = 'rgba(0,0,0,.9)'; g.shadowBlur = 5 * k;
  g.font = `400 ${fs}px "IBM Plex Mono",ui-monospace,monospace`; g.textAlign = 'left'; g.textBaseline = 'alphabetic';
  for (let i = 0; i <= n; i++) { const idx = (base + i) % CODE.lines.length, raw = CODE.lines[idx], ind = Math.min(8, raw.length - raw.trimStart().length), s = (' '.repeat(ind) + raw.trim()).slice(0, cols), yy = y + 6 * k + (i + 1 - frac) * lh, last = i >= n - 1;
    g.globalAlpha = last ? 1 : .85; g.fillStyle = /^\s*(\/\*|\/\/)/.test(s) ? '#8a8f98' : last ? '#f1ece6' : '#a8d8e8';
    const shown = i === n ? s.slice(0, Math.floor(frac * cols * 1.6)) : s; g.fillText(shown, x + 10 * k, yy);
    if (i === n) { g.fillStyle = '#e0232b'; g.fillRect(x + 10 * k + g.measureText(shown).width + 2 * k, yy - fs * .85, fs * .55, fs); } }
  /* feather every edge so the text melts into the picture */
  g.globalAlpha = 1; g.shadowBlur = 0; g.globalCompositeOperation = 'destination-in';
  const v = g.createLinearGradient(0, 0, 0, ph); v.addColorStop(0, 'rgba(0,0,0,0)'); v.addColorStop(.38, 'rgba(0,0,0,1)'); v.addColorStop(.9, 'rgba(0,0,0,1)'); v.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = v; g.fillRect(0, 0, pw, ph);
  const hz = g.createLinearGradient(0, 0, pw, 0); hz.addColorStop(0, 'rgba(0,0,0,0)'); hz.addColorStop(.04, 'rgba(0,0,0,1)'); hz.addColorStop(.62, 'rgba(0,0,0,1)'); hz.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = hz; g.fillRect(0, 0, pw, ph);
  g.globalCompositeOperation = 'source-over'; G.save(); G.shadowBlur = 0; G.globalAlpha = 1; G.drawImage(codeCv, X, Y); G.restore();
}
function drawSpeedo(g, W, H, k) {
  const m = 44 * k, R = W - m, B = H - m, kmh = (ctl.ride ? sim.s.v : 0) * 3.6, D = DASH, mono = s => `500 ${s * k}px "IBM Plex Mono",ui-monospace,monospace`, RH = 232 * k, yB = B - 118 * k, yT = yB - RH, xs = R - 13 * k, yOf = v => yB - clamp(v / 240, 0, 1) * RH;
  g.save(); g.shadowColor = 'rgba(0,0,0,.85)'; g.shadowBlur = 8 * k; g.textBaseline = 'alphabetic';
  /* scale: a tick every 20, a number every 40 */
  g.textAlign = 'right'; g.font = mono(10);
  for (let v = 0; v <= 240; v += 20) { const y = yOf(v), big = v % 40 === 0; g.fillStyle = v > 200 ? 'rgba(255,59,48,.95)' : 'rgba(246,239,228,.5)'; g.fillRect(xs - (big ? 15 : 8) * k, y - .75 * k, (big ? 15 : 8) * k, 1.5 * k); if (big) { g.fillStyle = 'rgba(241,236,230,.6)'; g.fillText(String(v), xs - 21 * k, y + 3.5 * k); } }
  /* speed rail, with the rev rail as a hairline beside it */
  g.shadowBlur = 0; g.fillStyle = 'rgba(241,236,230,.16)'; g.fillRect(xs, yT, 5 * k, RH); g.fillRect(R - 2.5 * k, yT, 2.5 * k, RH);
  const ys = yOf(kmh); g.fillStyle = kmh > 200 ? '#ff3b30' : '#ff8a14'; g.fillRect(xs, ys, 5 * k, yB - ys);
  const ry = yB - clamp(D.rpm / 12000, 0, 1) * RH; g.fillStyle = D.rpm > 9800 ? '#ff3b30' : '#5cf2a0'; g.fillRect(R - 2.5 * k, ry, 2.5 * k, yB - ry);
  g.fillStyle = '#f6efe4'; g.beginPath(); g.moveTo(xs - 3 * k, ys); g.lineTo(xs - 11 * k, ys - 5 * k); g.lineTo(xs - 11 * k, ys + 5 * k); g.closePath(); g.fill();
  /* readout, on the same clipped plate as every other panel */
  { const pw2 = 3 * 34 * k + 2 * 9 * k + 26 * k, ph2 = 118 * k; g.shadowBlur = 0; hudPlate(g, R - pw2 + 10 * k, B - ph2 + 10 * k, pw2, ph2, k); g.shadowBlur = 8 * k; }
  { /* seven-segment numerals, lit segments over ghosted ones */
    const SEG = [0x3f, 0x06, 0x5b, 0x4f, 0x66, 0x6d, 0x7d, 0x07, 0x7f, 0x6f], dw = 34 * k, dh = 62 * k, th = 7 * k, gap = 9 * k, str = String(Math.round(kmh)).padStart(3, ' '), x0 = R - 3 * dw - 2 * gap, y0 = B - 22 * k - dh;
    const seg = (x, y, i) => { const h = i === 0 || i === 3 || i === 6, sx = h ? x + th * .7 : (i === 1 || i === 2 ? x + dw - th : x), sy = i === 0 ? y : i === 6 ? y + dh / 2 - th / 2 : i === 3 ? y + dh - th : (i === 1 || i === 5 ? y + th * .7 : y + dh / 2 + th * .35), w = h ? dw - th * 1.4 : th, hh = h ? th : dh / 2 - th * 1.05; g.beginPath(); if (h) { g.moveTo(sx, sy + th / 2); g.lineTo(sx + th / 2, sy); g.lineTo(sx + w - th / 2, sy); g.lineTo(sx + w, sy + th / 2); g.lineTo(sx + w - th / 2, sy + th); g.lineTo(sx + th / 2, sy + th); } else { g.moveTo(sx + th / 2, sy); g.lineTo(sx + th, sy + th / 2); g.lineTo(sx + th, sy + hh - th / 2); g.lineTo(sx + th / 2, sy + hh); g.lineTo(sx, sy + hh - th / 2); g.lineTo(sx, sy + th / 2); } g.closePath(); g.fill(); };
    for (let n = 0; n < 3; n++) { const ch = str[n], bits = ch === ' ' ? 0 : SEG[+ch], x = x0 + n * (dw + gap); for (let i = 0; i < 7; i++) { const on = bits >> i & 1; g.shadowBlur = on ? 14 * k : 0; g.shadowColor = '#ff7a1a'; g.fillStyle = on ? '#ff8a14' : 'rgba(255,138,20,.1)'; seg(x, y0, i); } }
    g.shadowBlur = 0; g.fillStyle = 'rgba(255,138,20,.9)'; g.font = mono(8.5); g.textAlign = 'left'; g.fillText('S P E E D', x0, y0 - 9 * k); g.fillRect(x0 + 62 * k, y0 - 12 * k, 3 * dw + 2 * gap - 62 * k, k); g.textAlign = 'right'; g.shadowColor = 'rgba(0,0,0,.85)'; }
  g.font = mono(12); g.fillStyle = 'rgba(255,138,20,.9)'; g.fillText('KM/H', R, B - 92 * k); g.fillStyle = 'rgba(246,239,228,.6)'; g.fillText(`ODO ${D.odo.toFixed(1)}`, R, B);
  const gw = 26 * k, gx = R - 46 * k - gw; g.shadowBlur = 0; g.fillStyle = '#ff8a14'; g.fillRect(gx, B - 108 * k, gw, 22 * k); g.textAlign = 'center'; g.fillStyle = D.shift > 0 ? '#f6efe4' : '#050605'; g.font = `700 ${18 * k}px "Barlow Condensed","Arial Narrow",sans-serif`; g.fillText(D.gear ? String(D.gear) : 'N', gx + gw / 2, B - 91 * k);
  g.restore();
}
/* ---------- one console language for the film and the game: the same plate, the same telemetry strip, the same colours ---------- */
function hudPlate(g, x, y, w, h, k, col) { const c = 10 * k; g.beginPath(); g.moveTo(x, y); g.lineTo(x + w - c, y); g.lineTo(x + w, y + c); g.lineTo(x + w, y + h); g.lineTo(x + c, y + h); g.lineTo(x, y + h - c); g.closePath(); g.fillStyle = 'rgba(5,5,4,.72)'; g.fill(); g.strokeStyle = 'rgba(120,66,12,.85)'; g.lineWidth = Math.max(1, k); g.stroke(); g.fillStyle = col || '#ff8a14'; g.fillRect(x, y, 44 * k, 2 * k); g.fillStyle = 'rgba(255,138,20,.22)'; g.fillRect(x + 44 * k, y, w - 44 * k - c, 2 * k); }
function drawTele(g, W, H, k, m, game) {
  const AMB = '#ff8a14', GRN = '#5cf2a0', RED = '#ff3b30', INK = '#f6efe4', mono = s => `500 ${s * k}px "IBM Plex Mono",ui-monospace,monospace`, pad = 12 * k, th = 62 * k, tw = Math.min(290 * k, W - m * 2 - 330 * k), rw = th, ew = game ? 0 : th * 1.27; if (tw < 150 * k) return;
  const w = pad * 2 + tw + 8 * k + rw + (ew ? 8 * k + ew : 0), h = pad + 30 * k + 8 * k + th + pad, x = m, y = H - m - h, st = bike.state || {}, bs = document.querySelectorAll('#telemetry .read b'); g.save(); g.shadowBlur = 0; g.textBaseline = 'alphabetic'; hudPlate(g, x, y, w, h, k);
  /* readouts */
  { const cells = [['SPEED', String(Math.round((ctl.ride ? sim.s.v : 0) * 3.6)), null], ['FORK MM', ((st.frontTravel || 0) * 1e3).toFixed(0), RED], ['REAR MM', ((st.rearTravel || 0) * 1e3).toFixed(0), GRN], ['SHOCK MM', (bs[3] && bs[3].textContent) || '--', null], ['PITCH', (bs[4] && bs[4].textContent) || '--', null]], cw = (w - pad * 2) / cells.length; g.textAlign = 'left';
    cells.forEach((c, i) => { const cx = x + pad + i * cw; let lx = cx; if (c[2]) { g.fillStyle = c[2]; g.fillRect(cx, y + pad + 3 * k, 8 * k, 2 * k); lx += 12 * k; } g.font = mono(8.5); g.fillStyle = 'rgba(255,138,20,.95)'; g.fillText(c[0], lx, y + pad + 7 * k); g.font = mono(15); g.fillStyle = INK; g.fillText(c[1], cx, y + pad + 26 * k); }); }
  /* suspension trace */
  const tx = x + pad, ty = y + pad + 38 * k; g.fillStyle = 'rgba(2,6,4,.86)'; g.fillRect(tx, ty, tw, th); g.strokeStyle = 'rgba(92,242,160,.1)'; g.lineWidth = Math.max(1, k * .8); for (let i = 1; i < 8; i++) { g.beginPath(); g.moveTo(tx + tw * i / 8, ty); g.lineTo(tx + tw * i / 8, ty + th); g.stroke(); } g.beginPath(); g.moveTo(tx, ty + th / 2); g.lineTo(tx + tw, ty + th / 2); g.stroke(); g.strokeStyle = 'rgba(92,242,160,.4)'; g.lineWidth = Math.max(1, k); g.strokeRect(tx, ty, tw, th);
  if (hud.length > 1) { const t1 = hud[hud.length - 1].t, sc = (th / 2 - 5 * k) / .07; g.save(); g.beginPath(); g.rect(tx, ty, tw, th); g.clip(); for (const [key, c] of [['r', GRN], ['f', '#ff5a2e']]) { g.strokeStyle = c; g.lineWidth = 2 * k; g.lineJoin = 'round'; g.beginPath(); hud.forEach((s, i) => { const px = tx + tw - (t1 - s.t) / 4 * tw, py = ty + th / 2 - clamp(s[key], -.07, .07) * sc; i ? g.lineTo(px, py) : g.moveTo(px, py); }); g.stroke(); } g.restore(); }
  /* radar: the map's own scope in the film, a lane radar of the run in the game */
  const rx = tx + tw + 8 * k; g.fillStyle = 'rgba(2,6,4,.86)'; g.fillRect(rx, ty, rw, th);
  if (!game) { const rc = $('radar'), tc = $('terrain'); try { if (rc) g.drawImage(rc, rx, ty, rw, th); if (tc && ew) { g.fillRect(rx + rw + 8 * k, ty, ew, th); g.drawImage(tc, rx + rw + 8 * k, ty, ew, th); } } catch (e) {} if (ew) { g.strokeStyle = 'rgba(92,242,160,.4)'; g.strokeRect(rx + rw + 8 * k, ty, ew, th); } }
  else { g.save(); g.beginPath(); g.rect(rx, ty, rw, th); g.clip(); const cx = rx + rw / 2, by = ty + th - 7 * k, lane = rw * .27, RNG = 170, d = sim.s.dist, py = xx => by - clamp(xx / RNG, -.1, 1.1) * (th - 12 * k), pz = zz => cx + zz / GM.lw * lane;
    g.strokeStyle = 'rgba(92,242,160,.22)'; g.lineWidth = Math.max(1, k * .8); for (const s of [-1.5, -.5, .5, 1.5]) { g.beginPath(); g.moveTo(cx + s * lane, ty); g.lineTo(cx + s * lane, ty + th); g.stroke(); } for (const r of [50, 100, 150]) { g.beginPath(); g.moveTo(rx, py(r)); g.lineTo(rx + rw, py(r)); g.stroke(); }
    for (const rg of GM.rings || []) { if (!rg.live) continue; const xx = rg.wx - d; if (xx > 0 && xx < RNG) { g.fillStyle = '#19e3ff'; g.fillRect(pz(rg.z) - k, py(xx) - k, 2 * k, 2 * k); } }
    if (GM.trap) { const xx = GM.trap.x - d; if (xx > 0 && xx < RNG) { g.fillStyle = '#19e3ff'; g.fillRect(rx, py(xx), rw, 1.5 * k); } }
    { const ox = GM.ob ? GM.ob.x - d : GM.tank && GM.tank.fin ? GM.tank.x - d : null; if (ox != null && ox > 0 && ox < RNG) { g.fillStyle = (GM.t * 5 % 1) < .6 ? RED : 'rgba(255,59,48,.4)'; g.fillRect(rx, py(ox) - 1.5 * k, rw, 3 * k); } }
    if (GM.tank && !GM.tank.fin) { const xx = GM.tank.x - d; if (xx > -5 && xx < RNG) { g.fillStyle = AMB; g.fillRect(pz(GM.tank.s * GM.lw * .5) - lane, py(xx) - 3 * k, lane * 2, 6 * k); } }
    for (const c of GM.cars || []) { if (!c.live) continue; const xx = c.wx - d; if (xx < -12 || xx > RNG) continue; g.fillStyle = c.kind === 2 ? RED : c.kind === 1 ? '#f2c21c' : AMB; g.fillRect(pz(c.z) - 2 * k, py(xx) - 3 * k, 4 * k, 6 * k); }
    if (GM.rv) { const xx = GM.rv.wx - d; if (xx > -12 && xx < RNG) { g.fillStyle = '#d04cff'; g.beginPath(); g.arc(pz(GM.rv.z), py(xx), 3 * k, 0, 7); g.fill(); } }
    g.fillStyle = INK; const bx = pz(S.lat); g.beginPath(); g.moveTo(bx, by - 5 * k); g.lineTo(bx - 3.5 * k, by + 3 * k); g.lineTo(bx + 3.5 * k, by + 3 * k); g.closePath(); g.fill(); g.restore(); }
  g.strokeStyle = 'rgba(92,242,160,.4)'; g.lineWidth = Math.max(1, k); g.strokeRect(rx, ty, rw, th); g.restore();
}
function drawTitle(g, W, H, k) { if (!S.cinema || S.cut === 'tour' || cine.t > 2.7 || cine.looped) return; const tt = cine.t, a = 1 - sstep(.5, 2.1, tt), ta = sstep(.15, .6, tt) * (1 - sstep(1.9, 2.6, tt)); g.save(); g.shadowBlur = 0; g.fillStyle = `rgba(0,0,0,${a})`; g.fillRect(-10, -H, W + 20, H * 3); g.globalAlpha = ta; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = '#f6efe4'; g.font = `900 ${96 * k}px "Big Shoulders Display","Barlow Condensed","Arial Narrow",sans-serif`; const ls = 10 * k * (1 + tt * .12), s = 'AKIRA: IGNITION'; let wsum = 0; for (const c of s) wsum += g.measureText(c).width + ls; let x = W / 2 - (wsum - ls) / 2; g.textAlign = 'left'; for (const c of s) { g.fillText(c, x, H / 2 - 8 * k); x += g.measureText(c).width + ls; } g.textAlign = 'center'; g.fillStyle = '#ff8a14'; g.fillRect(W / 2 - 30 * k, H / 2 + 52 * k, 60 * k, 2 * k); g.font = `500 ${12 * k}px "IBM Plex Mono",ui-monospace,monospace`; g.fillStyle = 'rgba(246,239,228,.8)'; g.fillText('A  F I L M  W R I T T E N  I N  C O D E     /     @ h u b i e', W / 2, H / 2 + 78 * k); g.restore(); }
function drawHud(g, W, H, k) {
  drawCode(g, W, H, k); if (S.hud) drawSpeedo(g, W, H, k);
  const m = 44 * k, mono = s => `500 ${s * k}px "IBM Plex Mono",ui-monospace,monospace`, AMB = '#ff8a14';
  g.textBaseline = 'alphabetic'; g.textAlign = 'left'; g.shadowColor = 'rgba(0,0,0,.8)'; g.shadowBlur = 8 * k;
  /* caption: numbered tag, micro line, title, and a short rule under it */
  g.fillStyle = AMB; g.fillRect(m, m - 2 * k, 5 * k, 66 * k);
  { let sub = S.capSub || ''; const mt = sub.match(/^\s*(\d{1,2})\s*\/?\s*(.*)$/), num = mt ? mt[1].padStart(2, '0') : '', rest = mt ? mt[2] : sub; let lx = m + 18 * k; g.font = mono(13); if (num) { const bw0 = 26 * k; g.shadowBlur = 0; g.fillStyle = AMB; g.fillRect(lx, m - 1 * k, bw0, 18 * k); g.fillStyle = '#050605'; g.textAlign = 'center'; g.fillText(num, lx + bw0 / 2, m + 12 * k); g.textAlign = 'left'; lx += bw0 + 10 * k; g.shadowBlur = 8 * k; }
    let r2 = rest; const maxw = (W / H < 1.3 ? W * .5 : W * .4); while (r2.length > 4 && g.measureText(r2).width > maxw) r2 = r2.slice(0, -2); g.fillStyle = 'rgba(255,138,20,.95)'; g.fillText(r2, lx, m + 12 * k); }
  g.fillStyle = '#f6efe4'; g.font = `700 ${50 * k}px "Barlow Condensed","Arial Narrow",sans-serif`; g.fillText(S.caption, m + 17 * k, m + 60 * k);
  { g.shadowBlur = 0; g.fillStyle = AMB; g.fillRect(m + 18 * k, m + 70 * k, 60 * k, 2 * k); g.fillStyle = 'rgba(255,138,20,.3)'; g.fillRect(m + 78 * k, m + 70 * k, 150 * k, 2 * k); g.shadowBlur = 8 * k; }
  { const L = $('fallogo'), lh = 26 * k, lw = L && L.naturalWidth ? lh * L.naturalWidth / L.naturalHeight : 0; g.font = mono(13); g.fillStyle = 'rgba(255,138,20,.95)'; const tw0 = g.measureText('BUILT WITH').width, gap0 = 12 * k, x0 = W / H < 1.3 ? W - m - (tw0 + gap0 + lw) : W / 2 - (tw0 + gap0 + lw) / 2; g.textAlign = 'left'; g.fillText('BUILT WITH', x0, m + 12 * k); if (lw) g.drawImage(L, x0 + tw0 + gap0, m + 6 * k - lh / 2, lw, lh); }
  if (!S.hud) { g.shadowBlur = 0; drawTitle(g, W, H, k); return; }
  drawTele(g, W, H, k, m, false); g.shadowBlur = 0; drawTitle(g, W, H, k);
}
let overlayDirty = false, grainPat = null;
const grainCv = document.createElement('canvas'); grainCv.width = grainCv.height = 256; { const g = grainCv.getContext('2d'), d = g.createImageData(256, 256); for (let i = 0; i < d.data.length; i += 4) { const v = Math.random() * 255 | 0; d.data[i] = d.data[i + 1] = d.data[i + 2] = v; d.data[i + 3] = 255; } g.putImageData(d, 0, 0); }
function drawOverlay() {
  const W = overlay.width, H = overlay.height, need = S.cinema || S.mode === 'blueprint' || GM.on;
  if (!need && !overlayDirty) return;
  octx.setTransform(1, 0, 0, 1, 0, 0); octx.clearRect(0, 0, W, H); overlayDirty = need; if (!need) return;
  const k = S.cinema || S.photo ? W / 1920 * clamp((16 / 9) / (W / H), 1, 2.2) : basePR;
  if (S.mode === 'blueprint') drawCallouts(octx, W, H, k);
  if (GM.on) drawGame(octx, W, H, k);
  if (S.cinema) { const vg = octx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * .42, W / 2, H / 2, Math.hypot(W, H) * .56); vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(0,0,0,.5)'); octx.fillStyle = vg; octx.fillRect(0, 0, W, H); if (TRK.phase === 3) { for (let i = 0; i < 7; i++) { octx.fillStyle = `rgba(255,255,255,${.05 + Math.random() * .12})`; octx.fillRect(0, Math.random() * H, W, (3 + Math.random() * 20) * k); } octx.fillStyle = 'rgba(120,170,255,.06)'; octx.fillRect(0, 0, W, H); }
    if (S.flash > .02) { octx.fillStyle = `rgba(255,255,255,${Math.min(.6, S.flash * .5)})`; octx.fillRect(0, 0, W, H); } if (S.grain) { octx.globalAlpha = .075; octx.save(); octx.translate(-(Math.random() * 256 | 0), -(Math.random() * 256 | 0)); octx.fillStyle = grainPat || (grainPat = octx.createPattern(grainCv, 'repeat')); octx.fillRect(0, 0, W + 256, H + 256); octx.restore(); octx.globalAlpha = 1; } if (S.bars && W / H > 1.7) { const bh = (H - W / 2.39) / 2; octx.fillStyle = '#000'; octx.fillRect(0, 0, W, bh); octx.fillRect(0, H - bh, W, bh); octx.save(); octx.translate(0, bh * .55); drawHud(octx, W, H - bh * 1.1, k); octx.restore(); } else drawHud(octx, W, H, k); drawCard(octx, W, H, k); }
}

/* ---------- recorder ---------- */
const REC = { mr: null, chunks: [], blob: null, ext: 'mp4', canvas: null, ctx: null, t0: 0 };
const status = t => { $('fstatus').textContent = t; };
function pickMime(audio) {
  const a = audio ? ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4;codecs=avc1.42E01E,mp4a.40.2'] : ['video/mp4;codecs=avc1.640028', 'video/mp4;codecs=avc1.42E01E'];
  const list = a.concat(['video/mp4', audio ? 'video/webm;codecs=vp9,opus' : 'video/webm;codecs=vp9', 'video/webm']);
  return list.find(m => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || '';
}
function startRec() {
  if (REC.mr) return;
  if (!window.MediaRecorder || !HTMLCanvasElement.prototype.captureStream) { enterCinema(); status('This browser cannot record a canvas. Screen-record cinema mode.'); return; }
  enterCinema(); cineRestart();
  const [ow, oh] = fmt(); REC.canvas = document.createElement('canvas'); REC.canvas.width = ow; REC.canvas.height = oh; REC.ctx = REC.canvas.getContext('2d', { alpha: false });
  const stream = REC.canvas.captureStream(60), audio = A.on && A.dest;
  if (audio) A.dest.stream.getAudioTracks().forEach(t => stream.addTrack(t));
  const mime = pickMime(audio);
  try { REC.mr = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 16e6 } : { videoBitsPerSecond: 16e6 }); } catch (e) { REC.mr = null; status('Recording failed to start: ' + e.message); return; }
  REC.ext = (REC.mr.mimeType || mime).includes('mp4') ? 'mp4' : 'webm'; REC.chunks = []; REC.blob = null; $('save').hidden = true;
  REC.mr.ondataavailable = e => { if (e.data && e.data.size) REC.chunks.push(e.data); };
  REC.mr.onstop = () => {
    const keep = REC.keep; REC.mr = null; document.body.classList.remove('rec'); $('rec2').textContent = 'Record'; $('rec').textContent = 'Record clip';
    if (!keep || !REC.chunks.length) { status(''); return; }
    REC.blob = new Blob(REC.chunks, { type: REC.ext === 'mp4' ? 'video/mp4' : 'video/webm' });
    $('save').hidden = false; $('save').textContent = `Save clip (${(REC.blob.size / 1048576).toFixed(1)} MB .${REC.ext})`;
    status(REC.ext === 'mp4' ? 'Clip ready.' : 'Clip ready as WebM. X needs MP4, so convert it first or record in Safari or a current Chrome.');
  };
  REC.keep = true; REC.t0 = performance.now(); REC.pending = true; SFX.rec(); document.body.classList.add('rec'); $('rec2').textContent = 'Stop'; $('rec').textContent = 'Stop recording';
}
function stopRec(discard) { if (!REC.mr) return; REC.keep = !discard; if (REC.pending) { REC.pending = false; REC.mr = null; document.body.classList.remove('rec'); $('rec2').textContent = 'Record'; $('rec').textContent = 'Record clip'; status(''); return; } try { REC.mr.stop(); } catch (e) { REC.mr = null; } }
async function saveClip() { if (REC.blob) await saveBlob(`${stamp()}-akira-ignition-${S.cut}-${S.fmt}.${REC.ext}`, REC.blob, status); }

/* ---------- rider: an original figure that tucks with speed and leans with the bike ---------- */
const chassis = bike.nodes.chassis || bike.root;
const RIDER = { on: false, helmet: false, g: new T.Group(), parts: [], tuck: 0, hy: 0, hr: 0, u: { uHS: { value: new T.Vector2(0, 1) }, uHead: { value: new T.Vector3() }, uPiv: { value: new T.Vector3(-.25, 1.06, 0) }, uVisor: { value: 0 }, uHelm: { value: new T.Vector4(0, 9, 0, 1) }, uWind: { value: new T.Vector2() }, uTank: { value: 0 }, uOne: { value: 0 }, uRim: { value: 0 }, uSkin: { value: new T.Color(.42, .22, .14) }, uGain: { value: new T.Vector3(1, 1, 1) }, uPatch: { value: new T.Vector4(0, 0, 0, 0) }, uPatchZ: { value: new T.Vector2(0, 0) }, uPatchT: { value: 0 }, uSteerM: { value: new T.Matrix4() }, uLogo: { value: null } }, visor: false, head: 'goggles' };
{
  chassis.add(RIDER.g); RIDER.g.applyMatrix4(chassis.matrixWorld.clone().invert());
  const grainTex = ctex(256, 256, (g) => { const r = rng(77); g.fillStyle = '#808080'; g.fillRect(0, 0, 256, 256); for (let i = 0; i < 14000; i++) { const v = 118 + r() * 22 | 0; g.fillStyle = `rgb(${v},${v},${v})`; g.fillRect(r() * 256, r() * 256, 1.5, 1.5); } }, true);
  grainTex.colorSpace = T.NoColorSpace; grainTex.repeat.set(3, 3);
  const mk = (c, o) => new T.MeshStandardMaterial(Object.assign({ color: c, roughness: .7 }, o || {}));
  const M = { jacket: mk(0x470f1c, { roughness: .42, metalness: .1, bumpMap: grainTex, bumpScale: .5 }), pants: mk(0x2a303a, { roughness: .85, bumpMap: grainTex, bumpScale: .8 }), dark: mk(0x0b0b0d, { roughness: .4 }), pad: mk(0x1a1b1f, { roughness: .9 }), accent: mk(0xf2a51d, { roughness: .55 }), trim: mk(0x8a8d93, { roughness: .35, metalness: .8 }), skin: mk(0xb6746d, { roughness: .6 }), hair: mk(0x0a0a0c, { roughness: .5 }), helmet: new T.MeshPhysicalMaterial({ color: 0x121316, roughness: .25, metalness: .2, clearcoat: 1, clearcoatRoughness: .08 }), visor: mk(0xf2a51d, { roughness: .08, metalness: .85 }) };
  RIDER.clay = mk(0xb4b8bf, { roughness: .72 });
  const add = (m, u) => { m.userData = Object.assign({ own: m.material }, u); m.castShadow = true; RIDER.g.add(m); RIDER.parts.push(m); return m; };
  const limb = (mat, r0, r1, a, b, sx, sz) => add(new T.Mesh(new T.CylinderGeometry(r1, r0, 1, 18), M[mat]), { a, b, sx: sx || 1, sz: sz || 1 });
  const ball = (mat, r, a, s) => { const m = add(new T.Mesh(new T.SphereGeometry(r, 20, 14), M[mat]), { a }); if (s) m.scale.set(...s); return m; };
  /* torso: broad at the shoulders, narrower at the waist, flatter front to back */
  ball('pants', .15, 'hip', [.95, .8, 1.18]); limb('jacket', .135, .16, 'hip', 'chest', .82, 1.22); limb('dark', .14, .14, 'hem0', 'hem1', .84, 1.2); ball('jacket', .162, 'chest', [.8, .95, 1.3]); limb('jacket', .15, .075, 'chest', 'neck', .78, 1.35); limb('jacket', .078, .078, 'shL', 'shR'); limb('skin', .06, .056, 'neck', 'head');
  add(new T.Mesh(new T.TorusGeometry(.07, .014, 8, 22), M.jacket), { a: 'neck', ring: 1 });
  add(new T.Mesh(new T.BoxGeometry(.008, .3, .012), M.trim), { a: 'hip', b: 'neck', zip: 1 });
  /* helmet */
  { const h = new T.Group(), sh = new T.Mesh(new T.SphereGeometry(.152, 26, 18), M.helmet); sh.scale.set(1.14, 1.03, 1); const chin = new T.Mesh(new T.SphereGeometry(.112, 18, 12), M.helmet); chin.scale.set(1.05, .62, .96); chin.position.set(.075, -.075, 0);
    const vis = new T.Mesh(new T.SphereGeometry(.154, 24, 10, Math.PI - 1.0, 2.0, 1.12, .62), M.visor); vis.scale.set(1.15, 1.03, 1.0); const fin = new T.Mesh(new T.BoxGeometry(.12, .02, .16), M.helmet); fin.position.set(-.15, .06, 0); fin.rotation.z = .5;
    for (const m of [sh, chin, vis, fin]) { m.castShadow = true; m.userData.own = m.material; h.add(m); } h.userData = { a: 'head', head: 'helmet', kids: [sh, chin, vis, fin] }; RIDER.g.add(h); RIDER.parts.push(h); }
  /* bare head: sculpted so the photo's nose, brow, eyes and jaw sit on matching geometry, at the photo's own proportions */
  { const h = new T.Group(), fc = document.createElement('canvas'); fc.width = 256; fc.height = 300; const ftex = new T.CanvasTexture(fc); ftex.colorSpace = T.SRGBColorSpace;
    { const im = new Image(); im.onload = () => { const g = fc.getContext('2d'); g.drawImage(im, 0, 0); let r = 0, gg = 0, b = 0, n = 0; for (const [x, y] of [[52, 165], [176, 165], [100, 60]]) { const d = g.getImageData(x, y, 28, 28).data; for (let i = 0; i < d.length; i += 4) { r += d[i]; gg += d[i + 1]; b += d[i + 2]; n++; } } r /= n; gg /= n; b /= n;
      g.fillStyle = `rgb(${r | 0},${gg | 0},${b | 0})`; g.fillRect(0, 0, 256, 300); const mc = document.createElement('canvas'); mc.width = 256; mc.height = 300; const mg = mc.getContext('2d'); mg.drawImage(im, 0, 0); mg.globalCompositeOperation = 'destination-in'; mg.translate(128, 160); mg.scale(1, 1.6); const gr = mg.createRadialGradient(0, 0, 78, 0, 0, 106); gr.addColorStop(0, 'rgba(0,0,0,1)'); gr.addColorStop(1, 'rgba(0,0,0,0)'); mg.fillStyle = gr; mg.fillRect(-200, -200, 400, 400);
      g.drawImage(mc, 0, 0); ftex.needsUpdate = true; M.skin.color.setRGB(r / 255, gg / 255, b / 255, T.SRGBColorSpace); }; im.src = 'data:image/jpeg;base64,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'; }
    const RX = .096, RY = .1085, RZ = .084, PX = .0007, gs = (d, s) => Math.exp(-d * d / (2 * s * s));
    const fg = new T.SphereGeometry(1, 56, 44), fp = fg.attributes.position, fu = fg.attributes.uv;
    for (let i = 0; i < fp.count; i++) {
      let x = fp.getX(i) * RX, y = fp.getY(i) * RY, z = fp.getZ(i) * RZ;
      if (y < -.04) z *= 1 - .13 * sstep(0, 1, (-.04 - y) / .07);
      if (x > 0) {
        const f = sstep(0, .03, x), az = Math.abs(z);
        x += f * (.021 * gs(y + .034, .017) * gs(z, .011) + .009 * gs(z, .008) * sstep(-.04, -.02, y) * sstep(.03, .01, y) + .0045 * gs(y - .024, .007) * sstep(.052, .03, az) - .0075 * gs(y - .002, .011) * gs(az - .035, .013) + .0065 * gs(y + .077, .009) * gs(z, .021) + .007 * gs(y + .1, .016) * gs(z, .022) + .004 * gs(y + .03, .02) * gs(az - .05, .016));
        x -= f * .012 * sstep(.02, .08, y) * 0;
      }
      fp.setXYZ(i, x, y, z); fu.setXY(i, .5 - z / (256 * PX), .05 + (y + RY) / (300 * PX));
    }
    fg.computeVertexNormals();
    const face = new T.Mesh(fg, mk(0xffffff, { map: ftex, roughness: .62 })), hair = new T.Mesh(new T.SphereGeometry(1, 26, 18), M.hair), top = new T.Mesh(new T.SphereGeometry(1, 22, 14), M.hair), kids = [face, hair, top];
    hair.scale.set(.096, .1, .087); hair.position.set(-.024, .024, 0); top.scale.set(.1, .05, .074); top.position.set(-.004, .09, 0); top.rotation.z = -.12;
    for (const z of [-1, 1]) { const e = new T.Mesh(new T.SphereGeometry(.024, 12, 10), M.skin); e.scale.set(.55, 1, .26); e.position.set(-.014, -.01, z * .083); kids.push(e); }
    for (const m of kids) { m.castShadow = true; m.userData.own = m.material; h.add(m); } h.userData = { a: 'head', head: 'face', kids }; RIDER.g.add(h); RIDER.parts.push(h); }
  /* logo across the back of the jacket */
  { const c = document.createElement('canvas'); c.width = c.height = 1024; const lt = new T.CanvasTexture(c); lt.colorSpace = T.SRGBColorSpace; lt.anisotropy = QUAL.aniso; const img = $('fallogo'), draw = () => { const g = c.getContext('2d'), mw = img.naturalWidth * 0.3900, mh = img.naturalHeight, k = Math.min(1024 / mw, 1024 / mh) * .96; g.clearRect(0, 0, 1024, 1024); g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high'; g.drawImage(img, 0, 0, mw, mh, 512 - mw * k / 2, 512 - mh * k / 2, mw * k, mh * k);
      /* the source mark is small, so its edge is rebuilt hard: threshold the soft alpha, then let the mipmaps do the smoothing */
      const d = g.getImageData(0, 0, 1024, 1024), a = d.data; for (let i = 3; i < a.length; i += 4) { const v = a[i] / 255, e = v < .42 ? 0 : v > .58 ? 1 : (v - .42) / .16; a[i] = e * 255; a[i - 3] = a[i - 2] = a[i - 1] = 244; } g.putImageData(d, 0, 0); lt.needsUpdate = true; };
    if (img && img.complete && img.naturalWidth) draw(); else if (img) img.addEventListener('load', draw);
    const m = new T.Mesh(new T.PlaneGeometry(.15, .15), new T.MeshStandardMaterial({ map: lt, transparent: true, roughness: .7, polygonOffset: true, polygonOffsetFactor: -4, side: T.DoubleSide })); m.userData = { a: 'bk0', b: 'bk1', logo: 1, own: m.material }; RIDER.g.add(m); RIDER.parts.push(m); }
  for (const s of ['L', 'R']) {
    ball('jacket', .08, 'sh' + s); limb('jacket', .07, .058, 'sh' + s, 'el' + s); limb('accent', .066, .064, 'ua' + s, 'ub' + s); ball('jacket', .059, 'el' + s); limb('jacket', .058, .044, 'el' + s, 'wr' + s); limb('dark', .046, .05, 'wr' + s, 'ha' + s);
    ball('dark', .05, 'ha' + s, [1.15, .8, 1]); limb('dark', .03, .03, 'g0' + s, 'g1' + s);
    limb('pants', .088, .072, 'hp' + s, 'kn' + s); ball('pad', .078, 'kn' + s, [1.05, 1, .9]); limb('pants', .07, .054, 'kn' + s, 'bt' + s); limb('dark', .062, .056, 'bt' + s, 'an' + s); ball('dark', .058, 'an' + s);
    limb('dark', .056, .046, 'an' + s, 'to' + s, 1.2, 1); ball('dark', .047, 'to' + s, [1.2, .8, 1]); limb('pad', .044, .04, 'so0' + s, 'so1' + s, .45, 1.2);
  }
  const mix = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
  RIDER.pose = (tk, ln) => {
    const J = {}, L = (a, b) => lerp(a, b, tk), dz = ln * .13;
    J.hip = [-.33, .64, dz * .2]; J.chest = [L(-.2, -.1), L(1.0, .93), dz * .7]; J.neck = [L(-.15, -.01), L(1.16, 1.05), dz]; J.head = [L(-.105, .065), L(1.29, 1.165), dz * 1.15];
    J.hem0 = mix(J.hip, J.chest, .08); J.hem1 = mix(J.hip, J.chest, .2); J.bk0 = mix(J.hip, J.chest, .5); J.bk1 = J.neck.slice();
    for (const [s, z] of [['L', -1], ['R', 1]]) {
      const sh = J['sh' + s] = [J.neck[0] - .02, J.neck[1] - .085, z * .185 + dz], el = J['el' + s] = [L(-.01, .07), L(.95, .89), z * .3 + dz * .5], ha = J['ha' + s] = [.1, .925, z * .3];
      J['ua' + s] = mix(sh, el, .42); J['ub' + s] = mix(sh, el, .58); J['wr' + s] = mix(el, ha, .72); J['g0' + s] = [ha[0] + .03, ha[1] - .02, ha[2] - .045]; J['g1' + s] = [ha[0] + .03, ha[1] - .02, ha[2] + .045];
      const kn = J['kn' + s] = [.12, .7, z * .26], an = J['an' + s] = [.36, .37, z * .29]; J['hp' + s] = [-.3, .62, z * .11]; J['bt' + s] = mix(kn, an, .58); J['to' + s] = [.52, .335, z * .29]; J['so0' + s] = [.33, .305, z * .29]; J['so1' + s] = [.55, .295, z * .29];
    }
    return J;
  };
  const up = V(0, 1, 0), va = V(0, 0, 0), vb = V(0, 0, 0), vd = V(0, 0, 0), lm = new T.Matrix4();
  /* generated rider mesh: replaces the built figure once it has loaded */
  RIDER.load = () => { if (RIDER.loading) return; RIDER.loading = true; new Promise((res, rej) => { const s = document.createElement('script'); RIDER.loadingFile = RIDER.file || 'rider.js'; s.src = RIDER.loadingFile; s.onload = res; s.onerror = () => rej(new Error('rider file missing')); document.head.appendChild(s); }).then(() => { const bs = atob(window.RIDER_B64), u8 = new Uint8Array(bs.length); for (let i = 0; i < bs.length; i++) u8[i] = bs.charCodeAt(i); window.RIDER_B64 = null; return u8.buffer; }).then(buf => {
    const hl = new DataView(buf).getUint32(0, true), H = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, hl)).replace(/\0+$/, '')); let o = 4 + hl; const take = n => { const s = buf.slice(o, o + n); o += n; return s; };
    const pos = new Float32Array(take(H.len[0]), 0, H.v * 3), nor = new Int8Array(take(H.len[1]), 0, H.v * 3), uv = new Uint16Array(take(H.len[2]), 0, H.v * 2), idx = new Uint32Array(take(H.len[3]), 0, H.i), jpg = new Uint8Array(take(H.len[4]), 0, H.jpg), jk = H.len[5] ? new Uint8Array(take(H.len[5]), 0, H.v) : null, hw = H.len[6] ? new Uint8Array(take(H.len[6]), 0, H.v) : null;
    const geo = new T.BufferGeometry(); geo.setAttribute('position', new T.BufferAttribute(pos, 3)); geo.setAttribute('normal', new T.BufferAttribute(nor, 3, true)); geo.setAttribute('uv', new T.BufferAttribute(uv, 2, true)); geo.setIndex(new T.BufferAttribute(idx, 1));
    const tex = new T.Texture(), im = new Image(); im.onload = () => { tex.image = im; tex.needsUpdate = true; }; im.src = URL.createObjectURL(new Blob([jpg], { type: 'image/jpeg' })); tex.flipY = false; tex.colorSpace = T.SRGBColorSpace; tex.anisotropy = QUAL.aniso;
    const vs = H.len[7] ? new Uint8Array(take(H.len[7]), 0, H.v) : null, gl = H.len[8] ? new Uint8Array(take(H.len[8]), 0, H.v) : null;
    /* one shader hook for every rider part: head turn, jacket colour, red gauntlets, visor cut-out */
    const dress = (mat, key) => { mat.onBeforeCompile = function (sh) { T.Material.prototype.onBeforeCompile.call(this, sh); Object.assign(sh.uniforms, RIDER.u);
        sh.vertexShader = 'attribute float jk; attribute float hw; attribute float vs; attribute float gl; varying float vJk; varying float vHw; varying float vVs; varying float vGl; varying vec3 vLp; uniform vec3 uHead; uniform vec3 uPiv; uniform vec4 uHelm; uniform vec2 uWind; uniform mat4 uSteerM; uniform float uOne;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vLp = position - uHelm.xyz; vJk = jk; vHw = hw; vVs = vs; vGl = gl; { vec3 hp = transformed - uPiv; float a = uHead.x * hw, b = uHead.y * hw; float ca = cos(a), sa = sin(a), cb = cos(b), sb = sin(b); hp = vec3(ca * hp.x + sa * hp.z, hp.y, -sa * hp.x + ca * hp.z); hp = vec3(hp.x, cb * hp.y - sb * hp.z, sb * hp.y + cb * hp.z); { float c3 = cos(uHead.z * hw), s3 = sin(uHead.z * hw); hp = vec3(c3 * hp.x - s3 * hp.y, s3 * hp.x + c3 * hp.y, hp.z); } transformed = hp + uPiv; }\n if (uOne > .5 && gl > .004 && gl < .26) { float sw = clamp(gl / .24, 0., 1.); sw = sw * sw * (3. - 2. * sw); transformed = mix(transformed, (uSteerM * vec4(transformed, 1.)).xyz, sw); }\n if (vs < -1.5) { float hm = clamp(-2. - vs, 0., 1.), tw = uWind.y; transformed += hm * uWind.x * .45 * smoothstep(0., .1, position.y - uHelm.y) * vec3(-.011 + .006 * sin(tw * 23. + position.z * 70. + position.y * 50.), .007 * sin(tw * 31. + position.z * 90. + position.x * 40.) + .003, .008 * sin(tw * 27. + position.y * 80. + position.x * 60.)); }');
        sh.fragmentShader = 'varying float vJk; varying float vHw; varying float vVs; varying float vGl; varying vec3 vLp; uniform vec2 uHS; uniform float uVisor; uniform float uTank; uniform float uOne; uniform float uRim; uniform vec4 uHelm; uniform vec3 uSkin; uniform vec3 uGain; uniform vec4 uPatch; uniform vec2 uPatchZ; uniform float uPatchT; uniform sampler2D uLogo;\n' + sh.fragmentShader.replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n roughnessFactor = mix(mix(roughnessFactor, .3, smoothstep(.3, .6, vJk)), mix(.2, .62, step(1.5, uVisor)), smoothstep(.6, .95, vHw)); roughnessFactor = mix(roughnessFactor, .55, smoothstep(.27, .3, vGl)); roughnessFactor = mix(roughnessFactor, .78, clamp(-2. - vVs, 0., 1.));').replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n { float fr = pow(1. - clamp(dot(normalize(vViewPosition), normal), 0., 1.), 3.); totalEmissiveRadiance += fr * uRim * mix(vec3(.05, .26, .32), vec3(.34, .06, .14), smoothstep(-.1, .1, vLp.z)); }').replace('#include <map_fragment>', '#include <map_fragment>\n if (uVisor > 1.5 && vVs > .5) discard;\n if (uVisor > .5 && uVisor < 1.5 && vHw > .8 && vVs > -1.) { vec3 dd = normalize(vLp); float el = asin(clamp(dd.y, -1., 1.)) + .04, az = atan(dd.z, dd.x); if (length(vLp) > uHelm.w * .62 && pow(abs(az) / 1.05, 4.) + pow(abs(el) / .4, 4.) < 1.) discard; }\n { vec3 c = diffuseColor.rgb; float l = dot(c, vec3(.299, .587, .114)); vec3 d = c - l; float ch = cos(uHS.x), sn = sin(uHS.x); vec3 k = vec3(.57735); vec3 r = d * ch + cross(k, d) * sn + k * dot(k, d) * (1. - ch); float g = smoothstep(.676, .692, vGl), sk = smoothstep(.322, .336, vGl) * (1. - g) * (1. - uTank) * (1. - uOne), cuff = smoothstep(.27, .282, vGl) * (1. - smoothstep(.322, .336, vGl)) * (1. - uTank) * (1. - uOne), gc = smoothstep(.676, .692, vGl) * (1. - smoothstep(.73, .745, vGl)); c = mix(c, max(vec3(0.), l + r * uHS.y), smoothstep(.3, .6, vJk) * (1. - g) * (1. - sk) * (1. - uTank)); c *= mix(vec3(1.), uGain, uTank * smoothstep(.3, .6, vJk)); c *= 1. - .5 * cuff * (.6 + .4 * step(.5, fract(vGl * 260.))); c = mix(c, uSkin * (.9 + .2 * smoothstep(.34, .66, vGl)), sk); diffuseColor.rgb = mix(c, vec3(.62, .035, .04) * (.35 + l * 5.5) * (1. - .35 * gc), g); }\n if (uPatch.z > 0.) { vec3 rp = vLp + uHelm.xyz; float ct = cos(uPatchT), st = sin(uPatchT), ry = rp.y - uPatch.y, rz = rp.z - uPatchZ.x; vec2 q = vec2(rp.x - uPatch.x, ry * ct + rz * st); float dep = ry * st - rz * ct; float cr = cos(uPatch.w), sr = sin(uPatch.w); vec2 d = vec2(cr * q.x + sr * q.y, -sr * q.x + cr * q.y) / uPatch.z; if (abs(d.x) < 1. && abs(d.y) < 1. && dep > -.06 && dep < .07) { vec4 lg = texture2D(uLogo, vec2(.5 - d.x * .5, .5 + d.y * .5)); diffuseColor.rgb = mix(diffuseColor.rgb, lg.rgb, lg.a); } }'); };
      mat.customProgramCacheKey = () => 'rider-v40' + key; return mat; };
    const fill = (g2, n, hwv) => { for (const [nm, v] of [['jk', 0], ['hw', hwv], ['gl', 0]]) g2.setAttribute(nm, new T.BufferAttribute(new Uint8Array(n).fill(v), 1, true)); g2.setAttribute('vs', new T.BufferAttribute(new Float32Array(n).fill(-2), 1)); return g2; };
    const rmat = new T.MeshStandardMaterial({ map: tex, roughness: .66, metalness: 0, side: T.DoubleSide });
    if (jk && hw) { geo.setAttribute('jk', new T.BufferAttribute(jk, 1, true)); geo.setAttribute('hw', new T.BufferAttribute(hw, 1, true)); if (H.one && vs) { const fv = new Float32Array(H.v); for (let i = 0; i < H.v; i++) fv[i] = vs[i] > 8 ? -2 - vs[i] / 255 : 0; geo.setAttribute('vs', new T.BufferAttribute(fv, 1)); } else geo.setAttribute('vs', new T.BufferAttribute(vs || new Uint8Array(H.v), 1, true)); geo.setAttribute('gl', new T.BufferAttribute(gl || new Uint8Array(H.v), 1, true)); RIDER.u.uPiv.value.fromArray(H.piv || [-.25, 1.06, 0]); dress(rmat, 'a'); }
    /* behind the visor: the face, a dark liner, and the visor itself swung up over the brow */
    if (H.face && H.helm && H.len[12]) { const F = H.face, fp = new Float32Array(take(H.len[9]), 0, F.v * 3), fu = new Uint16Array(take(H.len[10]), 0, F.v * 2), fi = new Uint32Array(take(H.len[11]), 0, F.i), fj = new Uint8Array(take(H.len[12]), 0, F.jpg), fg = new T.BufferGeometry(); fg.setAttribute('position', new T.BufferAttribute(fp, 3)); fg.setAttribute('uv', new T.BufferAttribute(fu, 2, true)); fg.setIndex(new T.BufferAttribute(fi, 1)); fg.computeVertexNormals(); fill(fg, F.v, 255); if (H.len[13]) { const hm8 = new Uint8Array(take(H.len[13]), 0, F.v), va2 = fg.attributes.vs.array; for (let i = 0; i < F.v; i++) va2[i] = -2 - hm8[i] / 255; }
      const ft = new T.Texture(), fim = new Image(); fim.onload = () => { ft.image = fim; ft.needsUpdate = true; }; fim.src = URL.createObjectURL(new Blob([fj], { type: 'image/jpeg' })); ft.flipY = false; ft.colorSpace = T.SRGBColorSpace; ft.anisotropy = QUAL.aniso;
      RIDER.u.uHelm.value.set(H.helm[0], H.helm[1], 0, H.helm[3]); const hc = V(H.helm[0], H.helm[1], 0), R = H.helm[3], grp = RIDER.open = new T.Group(), face = new T.Mesh(fg, dress(new T.MeshStandardMaterial({ map: ft, roughness: .62 }), 'f'));
      const lg = fill(new T.SphereGeometry(R * .93, 24, 16), 0, 255); fill(lg, lg.attributes.position.count, 255); const liner = new T.Mesh(lg, dress(new T.MeshStandardMaterial({ color: 0x08080a, roughness: .9, side: T.BackSide }), 'l')); liner.position.copy(hc);
      const vg = new T.SphereGeometry(R * 1.035, 28, 10, Math.PI - 1.08, 2.16, 1.08, .8); fill(vg, vg.attributes.position.count, 255); vg.rotateZ(1.0); vg.translate(hc.x, hc.y, 0); const up2 = new T.Mesh(vg, dress(new T.MeshPhysicalMaterial({ color: 0x0a0c10, roughness: .08, metalness: .6, transparent: true, opacity: .72, side: T.DoubleSide }), 'v'));
      RIDER.shell = [liner, up2];
      /* what is under the collar: a dark inner layer across the shoulders and a neck, so nothing shows through from above */
      { const pv = H.piv || [hc.x, hc.y - R, 0], ig = new T.SphereGeometry(1, 20, 12); fill(ig, ig.attributes.position.count, 0); const inner = new T.Mesh(ig, dress(new T.MeshStandardMaterial({ color: H.tank && H.skin ? new T.Color().setRGB(H.skin[0], H.skin[1], H.skin[2], T.SRGBColorSpace) : new T.Color(0x121317), roughness: .85 }), 'in')); inner.scale.set(R * .82, R * .42, R * .95); inner.position.set(pv[0] - R * .02, pv[1] - R * .5, 0);
        const ng = new T.CylinderGeometry(R * .34, R * .44, R * .95, 16); fill(ng, ng.attributes.position.count, 120); const neck = new T.Mesh(ng, dress(new T.MeshStandardMaterial({ color: H.skin ? new T.Color().setRGB(H.skin[0], H.skin[1], H.skin[2], T.SRGBColorSpace) : new T.Color(0xa87862), roughness: .65 }), 'nk')); neck.position.set(pv[0] - R * .1, pv[1] - R * .25, 0); RIDER.under = H.tank || H.one ? [] : [inner]; if (!H.tank && !H.one) grp.add(inner);
        if (H.tank && !H.one) { /* a plain neck from the shoulders up to the jaw; it does not turn with the head */ const top = hc.y - R * .28, bot = pv[1] - R * .85, n2 = new T.CylinderGeometry(R * .43, R * .7, top - bot, 24, 6); { const q = n2.attributes.position, hh = top - bot; for (let i = 0; i < q.count; i++) { const v = q.getY(i) / hh + .5, k = 1 - .16 * Math.sin(v * Math.PI); q.setX(i, q.getX(i) * k * .92); q.setZ(i, q.getZ(i) * k * 1.08); } n2.computeVertexNormals(); } fill(n2, n2.attributes.position.count, 0); const nk2 = new T.Mesh(n2, neck.material); nk2.position.set((pv[0] + hc.x) / 2 - R * .16, (top + bot) / 2, 0); nk2.rotation.z = .1; RIDER.under = [nk2]; grp.add(nk2); } }
      /* head wrap for the second outfit: a cloth cap tied at the back, the two tails trailing in the wind */
      if (H.tank && H.gog && H.gog.wrap) { const W = H.gog.wrap, D2R = Math.PI / 180, wr = a => { const f = ((a % 360) + 360) % 360 / 6, i = Math.floor(f), g0 = W[i % 60], g1 = W[(i + 1) % 60]; return g0 + (g1 - g0) * (f - i); }, wg = RIDER.wrap = new T.Group(), cloth = dress(new T.MeshStandardMaterial({ color: 0xf1ede4, roughness: .9, side: T.DoubleSide }), 'wr');
        /* a flat band about 6 cm wide round the forehead, sitting on the measured outline of the head, a little lower at the back */
        const pos = [], idx = [], NA = 48, bw = H.one ? .4 : .36; for (let i = 0; i <= NA; i++) { const a = i / NA * 360, ca = Math.cos(a * D2R), yc2 = (H.gog.band || 0) + (H.one ? .03 : .1) * ca; for (const [k, dy] of [[0, -bw / 2], [1, bw / 2]]) { const r = (wr(a) + .015) * (k ? .96 : 1) * R; pos.push(hc.x + ca * r, hc.y + (yc2 + dy) * R, Math.sin(a * D2R) * r); } if (i) { const p0 = (i - 1) * 2; idx.push(p0, p0 + 2, p0 + 1, p0 + 1, p0 + 2, p0 + 3); } }
        const cg = new T.BufferGeometry(); cg.setAttribute('position', new T.Float32BufferAttribute(pos, 3)); cg.setIndex(idx); cg.computeVertexNormals(); fill(cg, pos.length / 3, 255); wg.add(new T.Mesh(cg, cloth));
        const kn = new T.SphereGeometry(R * .09, 10, 8); fill(kn, kn.attributes.position.count, 255); const knot = new T.Mesh(kn, cloth); knot.position.set(hc.x - (wr(180) + .04) * R, hc.y + ((H.gog.band || 0) - .1) * R, 0); wg.add(knot);
        for (const s2 of [-1, 1]) { const tg = new T.PlaneGeometry(R * .8, R * .2, 6, 1), tp = tg.attributes.position; fill(tg, tp.count, 255); const va2 = tg.attributes.vs.array; for (let i = 0; i < tp.count; i++) { const u = (R * .4 - tp.getX(i)) / (R * .8); va2[i] = -2 - u; tp.setXYZ(i, knot.position.x - u * R * .8, knot.position.y + tp.getY(i) - u * u * R * .4, s2 * (R * .05 + u * R * .14)); } tg.computeVertexNormals(); wg.add(new T.Mesh(tg, cloth)); }
        grp.add(wg); }
      /* riding goggles: a wraparound lens in a rubber frame on a strap, original in shape */
      { const gg = RIDER.gog = new T.Group(), hr0 = R * .8, seg = (rad, th0, thl, ph) => { const s = new T.SphereGeometry(rad, 28, 6, Math.PI - ph, ph * 2, th0, thl); s.scale(1.0, 1, .98); s.translate(hc.x + R * .06, hc.y - R * .02, 0); fill(s, s.attributes.position.count, 255); return s; };
        let frame, lens, strap;
        if (H.gog) { /* built on the head's own measured outline at eye and ear height, so the lens hugs the face and the strap lies on the temples and over the ears */
          const Q = H.gog, D2R = Math.PI / 180, lerpA = (arr, a0, st, a) => { const f = (a - a0) / st, i = Math.floor(f), n = arr.length; const g0 = arr[((i % n) + n) % n], g1 = arr[(((i + 1) % n) + n) % n]; return g0 + (g1 - g0) * (f - i); };
          const lensR = a => { let m = 0; for (let d = -12; d <= 12; d += 6) m = Math.max(m, lerpA(Q.lens, -66, 6, clamp(a + d, -66, 66))); return m; }, strapR = a => lerpA(Q.strap, 0, 6, (a + 360) % 360), sy = a => { const aa = Math.abs(((a + 180) % 360 + 360) % 360 - 180); return Q.ye + (Q.ear + .07 - Q.ye) * clamp((aa - 55) / 45, 0, 1); };
          const ribbon = (a0, a1, st, rf, yf, hf) => { const pos = [], idx = []; let n = 0; for (let a = a0; a <= a1 + 1e-6; a += st, n++) { const r = rf(a) * R, y = yf(a) * R, hh = hf(a) * R / 2, ca = Math.cos(a * D2R), sa = Math.sin(a * D2R); pos.push(hc.x + ca * r, hc.y + y + hh, sa * r, hc.x + ca * r, hc.y + y - hh, sa * r); if (n) { const k = n * 2; idx.push(k - 2, k - 1, k, k, k - 1, k + 1); } } const g2 = new T.BufferGeometry(); g2.setAttribute('position', new T.Float32BufferAttribute(pos, 3)); g2.setIndex(idx); g2.computeVertexNormals(); fill(g2, n * 2, 255); return g2; };
          const taper = a => 1 - .32 * Math.pow(Math.abs(a) / 62, 3);
          lens = new T.Mesh(ribbon(-60, 60, 3, a => lensR(a) + .055, () => Q.ye, a => .4 * taper(a)), dress(new T.MeshPhysicalMaterial({ color: 0xf2a51d, roughness: .08, metalness: .85, clearcoat: 1, side: T.DoubleSide }), 'g2'));
          frame = new T.Mesh(ribbon(-64, 64, 3, a => lensR(a) + .035, () => Q.ye, a => .5 * taper(a)), dress(new T.MeshStandardMaterial({ color: 0x101114, roughness: .6, side: T.DoubleSide }), 'g1'));
          strap = new T.Mesh(ribbon(58, 302, 4, a => strapR(a) + .035, sy, () => .11), dress(new T.MeshStandardMaterial({ color: 0x18191d, roughness: .8, side: T.DoubleSide }), 'g3'));
          /* side pieces carry the frame back to where the strap starts */
          for (const s2 of [-1, 1]) { const sp = new T.Mesh(ribbon(s2 > 0 ? 56 : -66, s2 > 0 ? 66 : -56, 2, a => lerp(lensR(clamp(a, -66, 66)) + .035, strapR(a) + .035, clamp((Math.abs(a) - 56) / 10, 0, 1)), sy, a => lerp(.5 * taper(62), .13, clamp((Math.abs(a) - 56) / 10, 0, 1))), frame.material); gg.add(sp); } }
        else {
        frame = new T.Mesh(seg(hr0 * 1.02, 1.67, .52, .98), dress(new T.MeshStandardMaterial({ color: 0x101114, roughness: .6, side: T.DoubleSide }), 'g1')); lens = new T.Mesh(seg(hr0 * 1.035, 1.715, .43, .9), dress(new T.MeshPhysicalMaterial({ color: 0xf2a51d, roughness: .08, metalness: .85, clearcoat: 1, side: T.DoubleSide }), 'g2'));
        const sg = new T.TorusGeometry(hr0 * .99, R * .045, 6, 44); sg.rotateX(Math.PI / 2); sg.scale(1.02, 1.6, .9); sg.rotateZ(-.05); sg.translate(hc.x, hc.y - R * .25, 0); fill(sg, sg.attributes.position.count, 255); strap = new T.Mesh(sg, dress(new T.MeshStandardMaterial({ color: 0x18191d, roughness: .8 }), 'g3')); }
        gg.add(strap, frame, lens); grp.add(gg); }
      /* goggles and headband are built upright, then tipped back with the head */
      { const tl = (H.gog && H.gog.tilt) || 0; if (tl) for (const holder of [RIDER.gog, RIDER.wrap]) if (holder) holder.traverse(o => { if (o.isMesh) { if (o.position.lengthSq() > 0) { o.geometry.translate(o.position.x, o.position.y, o.position.z); o.position.set(0, 0, 0); } o.geometry.translate(-hc.x, -hc.y, 0); o.geometry.rotateZ(tl); o.geometry.translate(hc.x, hc.y, 0); } }); }
      grp.add(face, liner, up2); grp.visible = false; RIDER.faceGrp = grp; RIDER.faceMesh = face; }
    const mesh = new T.Mesh(geo, rmat); mesh.castShadow = true;
    /* the back mark is a small grid laid on the sampled surface of the jacket, so it cannot float */
    if (H.bkg) { const B = H.bkg, n = B.n, lg = new T.PlaneGeometry(1, 1, n - 1, n - 1), lp = lg.attributes.position, old = RIDER.parts.find(m => m.userData.logo); for (let r = 0; r < n; r++) for (let c2 = 0; c2 < n; c2++) { const a = n - 1 - r; if (B.ax === 'z' && B.c) { const bb2 = n - 1 - c2, du = lerp(-B.hb, B.hb, bb2 / (n - 1)), dv = lerp(-B.hb, B.hb, a / (n - 1)), cr2 = Math.cos(B.rot), sr2 = Math.sin(B.rot); lp.setXYZ(r * n + c2, B.c[0] + du * cr2 - dv * sr2, B.c[1] + du * sr2 + dv * cr2, B.x[a * n + bb2] - .003); } else if (B.ax === 'z') lp.setXYZ(r * n + c2, lerp(B.z[1], B.z[0], c2 / (n - 1)), lerp(B.y[0], B.y[1], a / (n - 1)), B.x[a * n + (n - 1 - c2)] - .003); else lp.setXYZ(r * n + c2, B.x[a * n + c2] - .0035, lerp(B.y[0], B.y[1], a / (n - 1)), lerp(B.z[0], B.z[1], c2 / (n - 1))); } lg.computeVertexNormals();
      if (old) { /* the mark is printed into the jacket's own surface, so it follows every fold */ let z0 = 1e9, z1 = -1e9; for (const v of B.x) { z0 = Math.min(z0, v); z1 = Math.max(z1, v); } RIDER.u.uLogo.value = old.material.map; RIDER.u.uPatchZ.value.set(B.x[(B.n * B.n) >> 1], 0); RIDER.u.uPatchT.value = .65; RIDER.patch = B.c ? [B.c[0], B.c[1], B.hb, B.rot] : null; RIDER.logo2 = RIDER.patch ? {} : null; } }
    if (RIDER.faceGrp) mesh.add(RIDER.faceGrp); mesh.userData.own = mesh.material; RIDER.g.add(mesh); RIDER.mesh = mesh;
    for (const m of RIDER.parts) if (!m.userData.logo) m.visible = false; RIDER.u.uTank.value = H.tank ? 1 : 0; RIDER.one = !!H.one; RIDER.u.uOne.value = H.one ? 1 : 0; if (H.skin) { const fs2 = new T.Color().setRGB(H.skin[0], H.skin[1], H.skin[2], T.SRGBColorSpace), bs2 = new T.Color().setRGB(H.bskin[0], H.bskin[1], H.bskin[2], T.SRGBColorSpace); RIDER.u.uSkin.value.copy(fs2); RIDER.u.uGain.value.set(fs2.r / Math.max(bs2.r, .01), fs2.g / Math.max(bs2.g, .01), fs2.b / Math.max(bs2.b, .01)); } RIDER.tank = !!H.tank; RIDER.loaded = RIDER.loadingFile || RIDER.file || 'rider.js';
    /* seat the back mark on the mesh: find the rearmost point of the upper back */
    let bx = 1; for (let i = 0; i < H.v; i++) { const y = pos[i * 3 + 1]; if (y > .9 && y < .98 && Math.abs(pos[i * 3 + 2]) < .04) bx = Math.min(bx, pos[i * 3]); } RIDER.backX = H.bk ? H.bk[0] : bx;
  }).catch(e => console.warn(e)); };
  RIDER.update = (kmh, lean) => {
    const g = RIDER.g, show = RIDER.on && BL.a === 0 && S.explode === 0 && S.mode !== 'blueprint' && (!S.cinema || (cine.built && !(S.pov > .3) && !S.inBody)) && !app.meshes[0].userData.hideByBuild && !app.meshes[app.meshes.length - 1].userData.hideByBuild;
    if (RIDER.on && !RIDER.loading) RIDER.load();
    g.visible = show && !!RIDER.mesh; if (!g.visible) return;
    if (RIDER.mesh) { const mat = S.mode === 'chrome' ? chromeMat : S.mode === 'wire' ? wireMat : S.mode === 'clay' ? RIDER.clay : null; RIDER.mesh.material = mat || RIDER.mesh.userData.own; RIDER.mesh.rotation.x = lean * .12;
      for (const m of RIDER.parts) if (m.userData.logo) { m.visible = !mat && !RIDER.logo2; m.position.set(RIDER.backX - .004, .955, 0); m.scale.setScalar(.92); m.rotation.set(0, -Math.PI / 2, 0); m.rotateX(-.2); } { const pu = RIDER.u.uPatch.value; if (RIDER.patch && !RIDER.tank) pu.set(RIDER.patch[0], RIDER.patch[1], RIDER.patch[2], RIDER.patch[3]); else pu.set(0, 0, 0, 0); } { const bare = (RIDER.head === 'goggles' || RIDER.one) && !!RIDER.faceGrp, open = bare || (RIDER.visor && !!RIDER.faceGrp); if (RIDER.faceGrp) { RIDER.faceGrp.visible = open && !mat; if (RIDER.gog) RIDER.gog.visible = bare && !(RIDER.one && RIDER.head !== 'goggles') && !RIDER.tank && RIDER.who !== 'fem'; if (RIDER.one && RIDER.faceMesh) RIDER.faceMesh.visible = false; if (RIDER.wrap) RIDER.wrap.visible = bare; for (const q of RIDER.shell || []) q.visible = !bare; for (const q of RIDER.under || []) q.visible = bare; } RIDER.u.uVisor.value = bare ? 2 : open ? 1 : 0; RIDER.u.uWind.value.set(ctl.ride ? clamp(kmh / 110, 0, 1.25) : 0, S.now); RIDER.u.uRim.value = S.env === 'night' && !mat ? (S.map === 'night' ? .9 : .45) : .12; }
      /* head: looks into the turn and stays closer to level than the bike does, with a little idle drift */
      { const moving = ctl.ride && kmh > 8 ? 1 : 0, hy = clamp(-lean * 1.1 - BEND.value.x * 420 * moving, -.7, .7) + (.06 * Math.sin(S.now * .63) + .03 * Math.sin(S.now * 1.7 + 2)) * moving, hr = clamp(-lean * .7, -.36, .36) + .03 * Math.sin(S.now * .41 + 1) + .02 * moving * Math.sin(S.now * 2.3); const tn = S.now, glance = moving * .55 * Math.sign(Math.sin(tn * .17 + 1.7)) * sstep(.35, .8, Math.sin(tn * .47)) + (AUTO && AUTO.side ? -.3 * AUTO.side : 0), ax = ctl.ride ? sim.s.ax || 0 : 0, st2 = bike.state || {}, hp = clamp(-ax * .045, -.28, .32) + moving * (.035 * Math.sin(tn * 1.3) + .02 * Math.sin(tn * 3.1) + clamp(((st2.frontTravel || 0) + (st2.rearTravel || 0)) * 5, -.25, .25)) - .08 * sstep(90, 170, kmh);
        /* in a power slide he keeps his eyes down the road while the bike swings round under him */ const psa = (typeof PS !== 'undefined' && PS.a) || 0, psd = psa ? PS.dir : 0, hyT = lerp(clamp(hy + glance, -.5, .5), -psd * .62, psa), hrT = lerp(clamp(hr, -.2, .2), psd * .1, psa), hpT = lerp(hp, .1, psa * .8);
        RIDER.hy += (hyT - RIDER.hy) * .1; RIDER.hr += (hrT - RIDER.hr) * .1; RIDER.hp = (RIDER.hp || 0) + (hpT - (RIDER.hp || 0)) * .12;
        { const st = RIDER.steerG || (RIDER.steerG = (() => { let r = RIDER.g; while (r && r.parent) r = r.parent; return r ? r.getObjectByName('steer') : null; })()); if (st && RIDER.mesh) { st.updateMatrix(); RIDER.mesh.updateMatrixWorld(); const mi = RIDER._mi || (RIDER._mi = new T.Matrix4()), pm = RIDER._pm || (RIDER._pm = new T.Matrix4()); pm.copy(st.parent.matrixWorld); mi.copy(RIDER.mesh.matrixWorld).invert(); RIDER.u.uSteerM.value.copy(mi).multiply(pm).multiply(st.matrix).multiply(pm.invert()).multiply(RIDER.mesh.matrixWorld); } } RIDER.u.uHead.value.set(RIDER.hy, RIDER.hr, RIDER.hp); } return; }
    RIDER.tuck += ((ctl.ride ? sstep(50, 150, kmh) : 0) - RIDER.tuck) * .08;
    const tk = RIDER.tuck, J = RIDER.pose(tk, lean), mat = S.mode === 'chrome' ? chromeMat : S.mode === 'wire' ? wireMat : S.mode === 'clay' ? RIDER.clay : null;
    for (const m of RIDER.parts) {
      const u = m.userData; va.fromArray(J[u.a]);
      if (u.head) { m.visible = (u.head === 'helmet') === RIDER.helmet; m.position.copy(va); m.rotation.set(lean * .4, -lean * .25, .1 + tk * .22); for (const k of u.kids) k.material = mat || k.userData.own; continue; }
      if (u.logo || u.zip) { m.visible = !mat; vb.fromArray(J[u.b]); vd.subVectors(vb, va).normalize(); const sg = u.zip ? 1 : -1, nx = V(sg, 0, 0).addScaledVector(vd, -sg * vd.x).normalize(), xx = V(0, 0, 0).crossVectors(vd, nx).normalize(); lm.makeBasis(xx, vd, nx); m.quaternion.setFromRotationMatrix(lm); m.position.fromArray(J[u.a]).lerp(vb.fromArray(J[u.b]), u.zip ? .52 : .52).addScaledVector(nx, u.zip ? .128 : .132); continue; }
      m.material = mat || u.own;
      if (u.ring) { vb.fromArray(J.head); m.position.copy(va); m.quaternion.setFromUnitVectors(up, vd.subVectors(vb, va).normalize()); m.rotateX(Math.PI / 2); continue; }
      if (!u.b) { m.position.copy(va); continue; }
      vb.fromArray(J[u.b]); vd.subVectors(vb, va); const len = vd.length(); m.position.addVectors(va, vb).multiplyScalar(.5); m.quaternion.setFromUnitVectors(up, vd.normalize()); m.scale.set(u.sx, len, u.sz);
    }
  };
}

/* ---------- headlight: a spot on the road plus a visible beam ---------- */
const HL = { spot: new T.SpotLight(0xdfeaff, 0, 48, .36, .75, 1.5) };
{
  const inv = chassis.matrixWorld.clone().invert(); HL.spot.position.set(.98, .66, 0).applyMatrix4(inv); HL.spot.target.position.set(15, 0, 0).applyMatrix4(inv); chassis.add(HL.spot, HL.spot.target);
  const geo = new T.CylinderGeometry(.09, 2.5, 14, 28, 1, true); geo.translate(0, -7, 0);
  const tex = ctex(8, 128, (g) => { const gr = g.createLinearGradient(0, 0, 0, 128); gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(.25, 'rgba(255,255,255,.4)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.fillRect(0, 0, 8, 128); });
  HL.cone = new T.Mesh(geo, new T.MeshBasicMaterial({ map: tex, color: 0xcfe0ff, transparent: true, opacity: .045, blending: T.AdditiveBlending, depthWrite: false, side: T.DoubleSide, fog: false }));
  HL.cone.rotation.z = Math.PI / 2 - .05; HL.cone.position.set(.98, .66, 0); const h = new T.Group(); h.applyMatrix4(inv); h.add(HL.cone); chassis.add(h); HL.cone.renderOrder = 4;
}

/* ---------- bike lamps react: brake light, turn signals ---------- */
const LAMP = { tail: bike.M.tailRed, amber: bike.M.amber, t0: bike.M.tailRed ? bike.M.tailRed.emissiveIntensity : 1, a0: bike.M.amber ? bike.M.amber.emissiveIntensity : 1 };
function updLamps() { const blink = (S.now * 3 % 1) < .5; if (LAMP.tail) LAMP.tail.emissiveIntensity = LAMP.t0 * (ctl.brake > 0 && ctl.ride ? 4.5 : 1); if (LAMP.amber) LAMP.amber.emissiveIntensity = LAMP.a0 * (Math.abs(S.lean) > .12 ? (blink ? 5 : .3) : 1); }

/* ---------- lightning on the rainy maps ---------- */
const BOLT = { next: 8, t: 9 };
function updBolt(dt) {
  const M = MAPS[S.map], ok = S.env === 'night' && S.rain && M && M.rain && !M.snow && !S.freeze && S.mode !== 'blueprint' && S.mode !== 'chrome';
  BOLT.t += dt; if (ok && S.now > BOLT.next) { BOLT.t = 0; BOLT.next = S.now + 9 + Math.random() * 14; if (A.on) { const ac = A.ctx, t = ac.currentTime + .5, s = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain(); s.buffer = A.noise; s.loop = true; f.type = 'lowpass'; f.frequency.setValueAtTime(260, t); f.frequency.exponentialRampToValueAtTime(60, t + 2.6); g.gain.setValueAtTime(.0001, t); g.gain.exponentialRampToValueAtTime(.5, t + .08); g.gain.exponentialRampToValueAtTime(.001, t + 2.8); s.connect(f); f.connect(g); g.connect(A.master); s.start(t); s.stop(t + 3); } }
  if (!M || S.env !== 'night') return;
  const k = ok || BOLT.t < .5 ? Math.max(Math.exp(-BOLT.t * 16), .8 * Math.exp(-Math.abs(BOLT.t - .16) * 22), .5 * Math.exp(-Math.abs(BOLT.t - .3) * 26)) : 0;
  if (S.mode !== 'blueprint') { renderer.toneMappingExposure = (M.exposure || 1.3) * (1 + k * 1.1); if (hemi) hemi.intensity = ((M.hemi || [0, 0, DEF.hemiI])[2]) * HARSH * (1 + k * 7); }
}

/* ---------- road marks: wet wake, snow ruts, skid marks ---------- */
const PH = { steer: 0, own: false };
const isWet = () => { const M = MAPS[S.map]; return !!(M && S.env === 'night' && (M.spray === 2 || (M.spray === 1 && S.rain))); };
const KN = 150, kGeo = new T.BufferGeometry(), kPos = new Float32Array(KN * 6), kCol = new Float32Array(KN * 8), kIdx = [], kPts = [];
for (let i = 0; i < KN - 1; i++) { const a = i * 2; kIdx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
kGeo.setAttribute('position', new T.BufferAttribute(kPos, 3).setUsage(T.DynamicDrawUsage)); kGeo.setAttribute('color', new T.BufferAttribute(kCol, 4).setUsage(T.DynamicDrawUsage)); kGeo.setIndex(kIdx);
const tracks = new T.Mesh(kGeo, new T.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6 })); tracks.frustumCulled = false; tracks.renderOrder = 2; fxg.add(tracks);
function updTracks(v) {
  const d = sim.s.dist, M = MAPS[S.map], on = ctl.ride && v > 1.5; tracks.visible = kPts.length > 1;
  if (on && (!kPts.length || d - kPts[0].d > .26)) { const skid = (ctl.brake > 0 && v > 6) || (SL.on && v > 1), snow = M && M.snow, wet = isWet(), c = skid ? [.02, .02, .03, .55] : snow ? [.3, .36, .46, .42] : wet ? [.8, .9, 1, .15] : [0, 0, 0, 0]; const th = carrier.rotation.y; kPts.unshift({ d, z: S.lat - spec.rear.axle.x * Math.sin(th), xo: spec.rear.axle.x * Math.cos(th), c }); if (kPts.length > KN) kPts.pop(); }
  if (!on && kPts.length && d - kPts[kPts.length - 1].d > 60) kPts.length = 0;
  for (let i = 0; i < KN; i++) { const p = kPts[Math.min(i, kPts.length - 1)]; if (!p) break; const x = p.xo - (d - p.d), j = i * 6, q = i * 8, f = i >= kPts.length ? 0 : Math.min(1, (KN - i) / 30) * Math.min(1, i / 2); kPos[j] = kPos[j + 3] = x; kPos[j + 1] = kPos[j + 4] = .014; kPos[j + 2] = p.z - .11; kPos[j + 5] = p.z + .11; for (const o of [0, 4]) { kCol[q + o] = p.c[0]; kCol[q + o + 1] = p.c[1]; kCol[q + o + 2] = p.c[2]; kCol[q + o + 3] = p.c[3] * f; } }
  kGeo.attributes.position.needsUpdate = true; kGeo.attributes.color.needsUpdate = true;
}
/* rain rings on the road */
const RG = 46, ringTex = ctex(64, 64, (g) => { g.strokeStyle = '#fff'; g.lineWidth = 5; g.beginPath(); g.arc(32, 32, 24, 0, 7); g.stroke(); }), rings = new T.InstancedMesh(new T.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new T.MeshBasicMaterial({ map: ringTex, transparent: true, opacity: .16, blending: T.AdditiveBlending, depthWrite: false, color: 0xbfd8ff }), RG), ringS = [];
rings.frustumCulled = false; rings.renderOrder = 2; fxg.add(rings); for (let i = 0; i < RG; i++) ringS.push({ x: 0, z: 0, t: Math.random() });
function updRipples(dt, v) {
  const M = MAPS[S.map], on = S.env === 'night' && S.rain && M && M.rain && !M.snow; rings.visible = !!on; if (!on) return;
  for (let i = 0; i < RG; i++) { const r = ringS[i]; r.t += dt * 2.2; r.x -= v * dt; if (r.t >= 1 || r.x < -14) { r.t = 0; r.x = -8 + Math.random() * 30; r.z = (Math.random() - .5) * 14; } const s = .08 + r.t * .5; rings.setMatrixAt(i, mat4(r.x, .016, r.z, s * (1 - r.t * .0), 1, s)); }
  rings.instanceMatrix.needsUpdate = true; rings.material.opacity = .2;
}

/* wheels: past about 30 km/h real spin strobes against the display's frame rate and looks stalled or backwards, so the drawn spin eases to a ceiling */
{ const rig0 = sim.rig, W = { f: 0, r: 0, pf: sim.s.spinF, pr: sim.s.spinR, t: -1 }, soft = (w, c) => c * Math.tanh(w / c);
  sim.rig = function () { const o = rig0.call(sim), s = sim.s; if (S.now !== W.t) { const dt = Math.max(1e-3, Math.min(.1, S.now - W.t)); W.t = S.now; const df = s.spinF - W.pf, dr = s.spinR - W.pr; W.pf = s.spinF; W.pr = s.spinR; W.f += Math.sign(df) * soft(Math.abs(df) / dt, 21) * dt; W.r += Math.sign(dr) * soft(Math.abs(dr) / dt, 21) * dt; } o.frontSpin = W.f; o.rearSpin = W.r; return o; }; }

/* ---------- neon rims: glowing rings on both wheels, a chasing bright arc, and a pool of light on the road ---------- */
const RIM = { on: true, parts: [], mats: [], pools: [], next: 2 };
{
  const ring = new T.MeshBasicMaterial({ color: hot(0x1fe8e4, 1.13) }), arc = new T.MeshBasicMaterial({ color: hot(0xa8fbff, 1.1) }), pool = new T.MeshBasicMaterial({ map: glowTex, color: 0x1fe8e4, transparent: true, opacity: .05, blending: T.AdditiveBlending, depthWrite: false }); RIM.mats = [ring, arc, pool];
  bike.root.updateMatrixWorld(true);
  for (const [node, w] of [[bike.nodes.frontWheel, spec.front], [bike.nodes.rearWheel, spec.rear]]) {
    if (!node) continue; const g = new T.Group(), R = w.r * .79; g.position.set(w.axle.x, w.axle.y, 0).applyMatrix4(bike.root.matrixWorld); g.applyMatrix4(node.matrixWorld.clone().invert());
    for (const z of [-1, 1]) { const a = new T.Mesh(new T.TorusGeometry(R, .0045, 8, 64), ring); a.position.z = z * (w.tireW / 2 + .004); const b = new T.Mesh(new T.TorusGeometry(R, .0066, 8, 20, 1.15), arc); b.position.z = a.position.z; const c = new T.Mesh(new T.TorusGeometry(R, .0066, 8, 20, .6), arc); c.position.z = a.position.z; c.rotation.z = Math.PI; g.add(a, b, c); }
    node.add(g); RIM.parts.push(g);
    const p = new T.Mesh(new T.PlaneGeometry(1.1, .7), pool); p.rotation.x = -Math.PI / 2; p.position.set(w.axle.x, .018, 0); p.renderOrder = 3; carrier.add(p); RIM.pools.push(p);
  }
  RIM.light = new T.PointLight(0x1fe8e4, 0, 2.4, 2); RIM.light.position.set(0, .22, 0); carrier.add(RIM.light);
}
function updRim(dt, v) {
  const flat = S.mode === 'blueprint' || S.mode === 'chrome' || S.mode === 'wire' || S.mode === 'clay', show = RIM.on && !flat && BL.a === 0 && S.explode === 0 && !app.meshes[0].userData.hideByBuild && !app.meshes[app.meshes.length - 1].userData.hideByBuild && (!S.cinema || cine.built);
  for (const g of RIM.parts) g.visible = show; for (const p of RIM.pools) p.visible = show; RIM.light.intensity = show ? .36 + .08 * Math.sin(S.now * 6) : 0; if (!show) return;
  const k = 1 + .05 * Math.sin(S.now * 5.3) + .025 * Math.sin(S.now * 13.1) + S.shake * .15; RIM.mats[0].color.set(0x1fe8e4).multiplyScalar(1.13 * k); RIM.mats[2].opacity = .036 + .016 * k;
  /* loose sparks off the road every second or two while moving */
  if (ctl.ride && v > 8 && !S.freeze && S.speedFx) { RIM.next -= dt; if (RIM.next <= 0) { RIM.next = .5 + Math.random() * 2.2 * clamp(30 / v, .5, 2); const rear = Math.random() < .65; burst((rear ? spec.rear.axle.x : spec.front.axle.x) - .1, .03, S.lat + (Math.random() - .5) * .3, Math.random() < .3 ? 14 : 7, v); } }
}

/* ---------- fal roundel: the mark in a ring between two bars. It takes over the two front helmet-brand decals, so it follows the bodywork exactly ---------- */
const BADGE = { list: [] };
function badgeBuild() {
  const hosts = app.meshes.filter(m => /^decal_shoei/.test(m.name)); if (!hosts.length) return;
  const c = document.createElement('canvas'); c.width = 2304; c.height = 900; const old = hosts[0].userData.mat.map, tx = new T.CanvasTexture(c); tx.colorSpace = T.SRGBColorSpace; tx.anisotropy = QUAL.aniso; tx.generateMipmaps = true; tx.minFilter = T.LinearMipmapLinearFilter; if (old) { tx.flipY = old.flipY; tx.wrapS = old.wrapS; tx.wrapT = old.wrapT; }
  const paint = () => { const g = c.getContext('2d'), L = $('fallogo'); g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, 2304, 900); g.setTransform(3, 0, 0, 3, 0, 0); g.translate(384, 150); g.rotate(BADGE.rot == null ? 20 * Math.PI / 180 : BADGE.rot); g.scale(.78, .78); g.translate(-384, -150); g.imageSmoothingQuality = 'high'; g.fillStyle = '#f4f1ea'; for (const y of [86, 176]) g.fillRect(40, y, 688, 38); g.fillStyle = '#c8202a'; g.fillRect(40, 136, 688, 28); g.clearRect(246, 12, 276, 276);
    g.fillStyle = '#f4f1ea'; g.beginPath(); g.arc(384, 150, 159, 0, 7); g.fill(); g.fillStyle = '#12151c'; g.beginPath(); g.arc(384, 150, 136, 0, 7); g.fill();
    if (L && L.naturalWidth) { const mw = L.naturalWidth * .39, mh = L.naturalHeight, s = 196 / mh; g.drawImage(L, 0, 0, mw, mh, 384 - mw * s / 2, 150 - mh * s / 2, mw * s, mh * s); } tx.needsUpdate = true; };
  paint(); const L = $('fallogo'); if (L && !L.complete) L.addEventListener('load', paint);
  for (const m of hosts) { const mt = m.userData.mat; mt.map = tx; if (mt.emissiveMap) mt.emissiveMap = tx; mt.transparent = true; mt.alphaTest = 0; mt.depthWrite = false; mt.needsUpdate = true; BADGE.list.push(m); }
}
try { badgeBuild(); } catch (e) { console.warn('badge', e); }
/* trim the blank border of a sponsor plate: finds the plate and its lettering in the artwork, then clears a slice of the empty margin on the named sides */
function trimDecal(re, sides, frac) {
  const hosts = app.meshes.filter(m => re.test(m.name)); const done = new Map();
  for (const m of hosts) { const mt = m.userData.mat, src = mt && mt.map; if (!src || !src.image) continue; let tx = done.get(src);
    if (!tx) { const im = src.image, w = im.width, h = im.height, c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(im, 0, 0); const d = g.getImageData(0, 0, w, h).data, px = (x, y) => { const i = (y * w + x) * 4; return [d[i], d[i + 1], d[i + 2], d[i + 3]]; };
      let x0 = w, x1 = 0, y0 = h, y1 = 0; for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) if (px(x, y)[3] > 128) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } if (x1 <= x0) continue;
      const bg = px(Math.round(x0 + (x1 - x0) * .04), Math.round(y0 + (y1 - y0) * .5)); let tx0 = x1, tx1 = x0, ty0 = y1, ty1 = y0; for (let y = y0; y <= y1; y += 2) for (let x = x0; x <= x1; x += 2) { const q = px(x, y); if (q[3] > 128 && Math.abs(q[0] - bg[0]) + Math.abs(q[1] - bg[1]) + Math.abs(q[2] - bg[2]) > 150) { if (x < tx0) tx0 = x; if (x > tx1) tx1 = x; if (y < ty0) ty0 = y; if (y > ty1) ty1 = y; } }
      const pw = x1 - x0, ph = y1 - y0, cut = (margin, size) => Math.max(0, Math.min(size * frac, margin * .75));
      if (sides.includes('l')) g.clearRect(0, 0, x0 + cut(tx0 - x0, pw), h); if (sides.includes('r')) g.clearRect(x1 - cut(x1 - tx1, pw), 0, w, h); if (sides.includes('t')) g.clearRect(0, 0, w, y0 + cut(ty0 - y0, ph)); if (sides.includes('b')) g.clearRect(0, y1 - cut(y1 - ty1, ph), w, h);
      tx = new T.CanvasTexture(c); tx.colorSpace = src.colorSpace; tx.flipY = src.flipY; tx.wrapS = src.wrapS; tx.wrapT = src.wrapT; tx.anisotropy = QUAL.aniso; tx.repeat.copy(src.repeat); tx.offset.copy(src.offset); done.set(src, tx); console.log('trim', m.name, [x0, x1, y0, y1], [tx0, tx1, ty0, ty1], w, h); }
    mt.map = tx; if (mt.emissiveMap === src) mt.emissiveMap = tx; mt.transparent = true; mt.needsUpdate = true; }
  return hosts.length;
}
/* the helmet-brand decal on the cowl beside the screen is taken off; the one on the front wheel cover stays */
try { bike.root.updateMatrixWorld(true); const wp = V(0, 0, 0); for (const m of app.meshes.filter(q => /^decal_arai/.test(q.name))) { new T.Box3().setFromObject(m).getCenter(wp); if (wp.y > .7) { const eg = new T.BufferGeometry(); eg.setAttribute('position', new T.Float32BufferAttribute([0, 0, 0, 0, 0, 0, 0, 0, 0], 3)); m.geometry = eg; m.userData.removed = true; } } } catch (e) { console.warn('cowl decal', e); }
try { trimDecal(/^decal_canon/i, 'lrb', .1); trimDecal(/^decal_citizen/i, 'tb', .1); } catch (e) { console.warn('trim', e); }

/* ---------- tyre spray on wet ground ---------- */
const WN = 320, wPos = new Float32Array(WN * 3).fill(-50), wVel = new Float32Array(WN * 3), wLife = new Float32Array(WN), wGeo = new T.BufferGeometry(); let wNext = 0, wAcc = 0;
wGeo.setAttribute('position', new T.BufferAttribute(wPos, 3).setUsage(T.DynamicDrawUsage));
const spray = new T.Points(wGeo, new T.PointsMaterial({ size: .13, map: glowTex, color: 0xdfe8f4, transparent: true, opacity: .3, depthWrite: false })); spray.frustumCulled = false; fxg.add(spray);
function updSpray(dt, v) {
  const M = MAPS[S.map], wet = ctl.ride && v > 7 && M && S.env === 'night' && (M.spray === 2 || (M.spray === 1 && S.rain));
  if (wet) { wAcc += v * dt * 2.6; while (wAcc > 1) { wAcc--; const k = wNext++ % WN, fr = Math.random() < .25, j = k * 3; wPos[j] = (fr ? spec.front.axle.x : spec.rear.axle.x) - .25; wPos[j + 1] = .06; wPos[j + 2] = S.lat + (Math.random() - .5) * .16; wVel[j] = -v * .3 - Math.random() * 3; wVel[j + 1] = (fr ? .5 : 1.1) + Math.random() * (1 + v * .055); wVel[j + 2] = (Math.random() - .5) * (1 + v * .035); wLife[k] = .3 + Math.random() * .45; } }
  /* tyre smoke: hard launches and hard braking on dry ground */
  if (ctl.ride && !wet && ((sim.s.ax > 4.3 && v < 24) || (ctl.brake > 0 && v > 8)) && Math.random() < dt * 60) { const k = wNext++ % WN, j = k * 3; wPos[j] = spec.rear.axle.x - .2; wPos[j + 1] = .08; wPos[j + 2] = S.lat + (Math.random() - .5) * .2; wVel[j] = -v * .5 - Math.random(); wVel[j + 1] = 2.6 + Math.random() * 1.2; wVel[j + 2] = (Math.random() - .5) * .8; wLife[k] = .5 + Math.random() * .5; }
  for (let k = 0; k < WN; k++) { if (wLife[k] <= 0) continue; wLife[k] -= dt; const j = k * 3; if (wLife[k] <= 0) { wPos[j + 1] = -50; continue; } wVel[j + 1] -= 7 * dt; wPos[j] += wVel[j] * dt; wPos[j + 1] = Math.max(.02, wPos[j + 1] + wVel[j + 1] * dt); wPos[j + 2] += wVel[j + 2] * dt; }
  wGeo.attributes.position.needsUpdate = true;
}
MAPS.night.spray = MAPS.forest.spray = 1; MAPS.salt.spray = MAPS.snow.spray = 2;

/* ---------- speed blur: smears the frame away from the bike, more toward the edges ---------- */
const BLUR = { enabled: false, needsSwap: true, clear: false, renderToScreen: false, scene: new T.Scene(), cam: new T.Camera(), setSize() {}, dispose() {},
  mat: new T.ShaderMaterial({ depthTest: false, depthWrite: false, uniforms: { tDiffuse: { value: null }, c: { value: new T.Vector2(.5, .5) }, amt: { value: 0 }, asp: { value: 1.78 } }, vertexShader: 'varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.,1.);}', fragmentShader: 'precision highp float;uniform sampler2D tDiffuse;uniform vec2 c;uniform float amt,asp;varying vec2 vUv;void main(){vec2 d=vUv-c;float r=length(d*vec2(asp,1.));float w=amt*smoothstep(.22,.85,r);vec4 s=vec4(0.);for(int i=0;i<12;i++){float t=float(i)/11.-.5;s+=texture2D(tDiffuse,vUv-d*w*t*2.);}gl_FragColor=s/12.;}' }),
  render(r, wb, rb) { this.mat.uniforms.tDiffuse.value = rb.texture; r.setRenderTarget(this.renderToScreen ? null : wb); r.render(this.scene, this.cam); } };
{ const q = new T.Mesh(new T.PlaneGeometry(2, 2), BLUR.mat); q.frustumCulled = false; BLUR.scene.add(q); if (composer && composer.passes && composer.passes.length >= 2) composer.passes.splice(composer.passes.length - 1, 0, BLUR); }

/* ---------- scopes: a proximity radar that plots the real traffic round the bike, and a wireframe terrain of the road ahead that bends with it ---------- */
const SCP = { t: 0 };
{ const host = $('telemetry'), sc = $('scope'); if (host && sc) { const row = document.createElement('div'); row.id = 'scopes'; row.style.cssText = 'display:grid;grid-template-columns:1fr 1.25fr;gap:8px'; for (const id of ['radar', 'terrain']) { const c = document.createElement('canvas'); c.id = id; c.width = id === 'radar' ? 300 : 380; c.height = 300; c.style.cssText = 'width:100%;height:auto;display:block;background:#020604;border:1px solid #0d4a3a'; row.appendChild(c); SCP[id] = c.getContext('2d'); } sc.insertAdjacentElement('afterend', row); } }
function updScopes(dt) {
  if (!SCP.radar || S.photo || GM.on) return; SCP.t += dt; if (SCP.t < (small ? .1 : .05)) return; SCP.t = 0; const G1 = '#3dffb4', MG = '#d04cff', now = S.now;
  { const g = SCP.radar, W = 300, cx = 150, cy = 158, R = 124; g.fillStyle = 'rgba(2,6,4,.32)'; g.fillRect(0, 0, W, W); g.lineWidth = 1; g.strokeStyle = 'rgba(61,255,180,.35)'; for (const r of [.25, .5, .75, 1]) { g.beginPath(); g.arc(cx, cy, R * r, 0, 7); g.stroke(); } g.beginPath(); g.moveTo(cx - R, cy); g.lineTo(cx + R, cy); g.moveTo(cx, cy - R); g.lineTo(cx, cy + R); g.stroke(); g.strokeStyle = 'rgba(208,76,255,.5)'; for (const z of [-7.3, 7.3]) { g.beginPath(); g.moveTo(cx + z * R / 60 * 2.2, cy - R); g.lineTo(cx + z * R / 60 * 2.2, cy + R); g.stroke(); }
    const a = now * 2.4 % (Math.PI * 2); for (let i = 0; i < 26; i++) { g.strokeStyle = `rgba(61,255,180,${.5 * (1 - i / 26)})`; g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx + Math.cos(a - i * .03) * R, cy + Math.sin(a - i * .03) * R); g.stroke(); }
    const M = MAPS[S.map]; let near = 1e9, n = 0; if (M && M.cars) for (const c of M.cars) { if (!c.o.visible) continue; const dx = c.o.position.x, dz = c.o.position.z - S.lat, d = Math.hypot(dx, dz); if (Math.abs(dx) > 60) continue; n++; near = Math.min(near, d); const px = cx + dz * R / 60 * 2.2, py = cy - dx * R / 60, ba = Math.atan2(py - cy, px - cx), lag = ((a - ba) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2), k2 = Math.max(.25, 1 - lag / 5); g.fillStyle = c.kind === 'adbus' || c.kind === 'adtruck' ? `rgba(120,190,255,${k2})` : c.v < 0 ? `rgba(255,138,20,${k2})` : `rgba(61,255,180,${k2})`; g.fillRect(px - 3, py - (c.len || 4) * R / 120, 6, (c.len || 4) * R / 60); }
    g.fillStyle = '#ff4a26'; g.beginPath(); g.moveTo(cx, cy - 7); g.lineTo(cx - 4, cy + 5); g.lineTo(cx + 4, cy + 5); g.closePath(); g.fill();
    g.fillStyle = '#020604'; g.fillRect(0, 0, W, 22); g.fillStyle = G1; g.font = '500 11px "IBM Plex Mono",monospace'; g.textBaseline = 'middle'; g.textAlign = 'left'; g.fillText('PROXIMITY  60 M', 8, 12); g.textAlign = 'right'; g.fillStyle = near < 12 ? '#ff4a26' : G1; g.fillText(n ? `${n} CONTACT${n > 1 ? 'S' : ''}  ${near < 1e8 ? near.toFixed(0) + ' M' : ''}` : 'CLEAR', W - 8, 12); }
  { const g = SCP.terrain, W = 380, H = 300, d = sim.s.dist, b = BEND.value, hz = 96, f = 240; g.fillStyle = '#020604'; g.fillRect(0, 0, W, H); const pr = (x, z, y) => { const zz = z + b.x * x * x * 1.0 + b.y * x * x * x, s = 420 / (x + 10); return [W / 2 + zz * s * .3, 78 + (9 - y * 1.5) * s * .5]; }, hgt = (x, z) => { const e = Math.max(0, Math.abs(z) - 9); return e ? Math.min(11, e * .35) * (.55 + .45 * Math.sin((x + d) * .06 + z * .31) * Math.cos(z * .17 + (x + d) * .021)) + 1.2 : 0; };
    g.lineWidth = 1; for (let xi = 0; xi < 22; xi++) { const x = 6 + xi * 9 - (d % 9); if (x < 2) continue; g.strokeStyle = `rgba(61,255,180,${.75 * (1 - xi / 22)})`; g.beginPath(); for (let z = -42; z <= 42; z += 3) { const p = pr(x, z, hgt(x, z)); z === -42 ? g.moveTo(p[0], p[1]) : g.lineTo(p[0], p[1]); } g.stroke(); }
    for (let z = -42; z <= 42; z += 6) { g.strokeStyle = Math.abs(z) < 8 ? 'rgba(208,76,255,.55)' : 'rgba(61,255,180,.3)'; g.beginPath(); for (let x = 4; x <= 200; x += 8) { const p = pr(x, z, hgt(x, z)); x === 4 ? g.moveTo(p[0], p[1]) : g.lineTo(p[0], p[1]); } g.stroke(); }
    g.strokeStyle = '#ff8a14'; g.lineWidth = 2; g.beginPath(); for (let x = 4; x <= 200; x += 8) { const p = pr(x, 0, 0); x === 4 ? g.moveTo(p[0], p[1]) : g.lineTo(p[0], p[1]); } g.stroke();
    g.fillStyle = '#020604'; g.fillRect(0, 0, W, 22); g.fillStyle = G1; g.font = '500 11px "IBM Plex Mono",monospace'; g.textBaseline = 'middle'; g.textAlign = 'left'; g.fillText('ROUTE  200 M AHEAD', 8, 12); const turn = b.x * 1e4; g.textAlign = 'right'; g.fillStyle = Math.abs(turn) > 6 ? '#ff8a14' : G1; g.fillText(Math.abs(turn) < 1.5 ? 'STRAIGHT' : `${turn > 0 ? 'RIGHT' : 'LEFT'} ${Math.abs(turn).toFixed(0)}`, W - 8, 12);
    g.strokeStyle = 'rgba(61,255,180,.5)'; g.lineWidth = 1; for (const [x, y, sx, sy] of [[6, 28, 1, 1], [W - 6, 28, -1, 1], [6, H - 6, 1, -1], [W - 6, H - 6, -1, -1]]) { g.beginPath(); g.moveTo(x + 12 * sx, y); g.lineTo(x, y); g.lineTo(x, y + 12 * sy); g.stroke(); } }
}

/* ---------- finishing pass: a light unsharp mask for crisper edges, a touch of colour fringing toward the corners, a soft vignette ---------- */
const GRADE = { enabled: true, needsSwap: true, clear: false, renderToScreen: false, scene: new T.Scene(), cam: new T.Camera(), setSize() {}, dispose() {}, sz: new T.Vector2(),
  mat: new T.ShaderMaterial({ depthTest: false, depthWrite: false, uniforms: { tDiffuse: { value: null }, px: { value: new T.Vector2(1 / 1280, 1 / 720) }, k: { value: new T.Vector3(.45, 1, .2) }, g: { value: new T.Vector3(0, 0, 0) }, f: { value: new T.Vector4(0, 0, 0, 0) }, w: { value: new T.Vector3(0, 0, 1) }, cs: { value: new T.Vector3(.9, 1.02, 1.1) }, ch: { value: new T.Vector3(1.07, 1, .9) } }, vertexShader: 'varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.,1.);}', fragmentShader: 'precision highp float;uniform sampler2D tDiffuse;uniform vec2 px;uniform vec3 k;uniform vec3 g;uniform vec4 f;uniform vec3 w;uniform vec3 cs;uniform vec3 ch;varying vec2 vUv;void main(){vec2 uv=vUv+w.xy*px;vec2 d=uv-.5;float r2=dot(d,d);vec2 o=d*r2*.005*k.y;vec3 c=vec3(texture2D(tDiffuse,uv+o).r,texture2D(tDiffuse,uv).g,texture2D(tDiffuse,uv-o).b);vec3 n=(texture2D(tDiffuse,uv+vec2(px.x,0.)).rgb+texture2D(tDiffuse,uv-vec2(px.x,0.)).rgb+texture2D(tDiffuse,uv+vec2(0.,px.y)).rgb+texture2D(tDiffuse,uv-vec2(0.,px.y)).rgb)*.25;vec3 e=c-n;c+=clamp(e,-.25,.25)*k.x;c*=1.-k.z*smoothstep(.12,.5,r2);if(f.z>0.){vec3 b=(texture2D(tDiffuse,uv+vec2(px.x*3.,px.y*2.)).rgb+texture2D(tDiffuse,uv-vec2(px.x*3.,px.y*2.)).rgb+texture2D(tDiffuse,uv+vec2(-px.x*3.,px.y*2.)).rgb+texture2D(tDiffuse,uv+vec2(px.x*3.,-px.y*2.)).rgb)*.25;c=mix(c,b,f.z*smoothstep(.05,.3,r2));}if(f.x>0.){vec3 s=vec3(0.);for(int i=1;i<=14;i++){float o2=float(i)*px.x*7.;float wt=1.-float(i)/15.;vec3 a=texture2D(tDiffuse,uv+vec2(o2,0.)).rgb+texture2D(tDiffuse,uv-vec2(o2,0.)).rgb;s+=max(a-vec3(.82),0.)*wt;}c+=min(dot(s,vec3(.33)),6.)*vec3(.2,.5,1.)*f.x*.07;}if(f.y>0.){vec3 h=vec3(0.);for(int i=0;i<8;i++){float a=float(i)*.7854;h+=max(texture2D(tDiffuse,uv+vec2(cos(a)*px.x,sin(a)*px.y)*9.).rgb-vec3(.78),0.);}c+=min(dot(h,vec3(.0416)),1.5)*vec3(1.,.2,.07)*f.y;}c*=w.z;float lm=dot(c,vec3(.299,.587,.114));float sh=1.-smoothstep(0.,.45,lm),hi=smoothstep(.45,1.,lm);c*=mix(vec3(1.),cs,sh*g.x);c*=mix(vec3(1.),ch,hi*g.x);vec3 cc=clamp(c,0.,1.);c=mix(c,cc*cc*(3.-2.*cc)+max(c-1.,0.),g.y);c+=vec3(.5,.16,.02)*g.z*smoothstep(.1,.5,r2);gl_FragColor=vec4(max(c,0.),1.);}' }),
  render(r, wb, rb) { r.getDrawingBufferSize(this.sz); this.mat.uniforms.px.value.set(1 / this.sz.x, 1 / this.sz.y); const flat = S.mode === 'blueprint' || S.mode === 'chrome'; { const heat = GM.on && GM.heat && GM.state === 'run' ? .5 + .5 * Math.sin(GM.t * 13) : 0, cin = S.cinema ? 1 : 0, game = GM.on ? 1 : 0, nt = S.env === 'night' && !flat ? 1 : 0; this.mat.uniforms.k.value.set(flat ? 0 : .45, flat ? 0 : 1 + 1.6 * heat + .5 * cin, flat || S.env !== 'night' ? .06 : .2 + .1 * cin + .06 * game); this.mat.uniforms.g.value.set(nt * (.3 + .35 * cin + .15 * game), nt * (.1 + .16 * cin + .08 * game), heat * .16 + (GM.on && GM.heat ? .05 : 0));
      /* the film's lens: horizontal flares and red halation off the brightest lights, soft frame edges on the wide shots, a little gate weave and flicker, and a grade for each place */
      const lens = cin && nt && !small ? 1 : 0, tq = S.now, GT = { night: [.9, 1.02, 1.1, 1.07, 1, .9], tunnel: [.86, .98, 1.14, 1.0, 1.02, 1.04], snow: [.9, 1.0, 1.12, 1.0, 1.0, 1.03], coast: [.98, 1.0, 1.04, 1.1, 1.0, .86], salt: [.98, 1.0, 1.03, 1.09, 1.0, .88], lava: [1.02, .96, .98, 1.12, .98, .84], forest: [.9, 1.05, 1.0, 1.04, 1.03, .9], rainbow: [.94, .98, 1.12, 1.06, 1.0, .96], circuit: [.92, 1.0, 1.08, 1.06, 1.0, .92] }, q = (cin && GT[S.map]) || GT.night, U = this.mat.uniforms;
      U.f.value.set(lens * .9, lens * .45, lens * ((S.pov || 0) > .3 ? 0 : .4), 0); U.w.value.set(lens * (.55 * Math.sin(tq * 7.3) + .35 * Math.sin(tq * 13.1)), lens * .5 * Math.sin(tq * 9.1 + 1), lens ? 1 + .016 * Math.sin(tq * 23) + .011 * Math.sin(tq * 41.7) : 1); U.cs.value.set(q[0], q[1], q[2]); U.ch.value.set(q[3], q[4], q[5]); } this.mat.uniforms.tDiffuse.value = rb.texture; r.setRenderTarget(this.renderToScreen ? null : wb); r.render(this.scene, this.cam); } };
{ const q = new T.Mesh(new T.PlaneGeometry(2, 2), GRADE.mat); q.frustumCulled = false; GRADE.scene.add(q); if (composer && composer.passes && composer.passes.length >= 2) composer.passes.splice(composer.passes.length - 1, 0, GRADE); }

/* ---------- theme: an original jazz-hop piece at 88 BPM. Swung drums, electric piano, upright bass, flute, vibraphone answers, vinyl dust.
   The arrangement follows the cut: sparse over the build, full at launch, a breakdown in bullet time, extra percussion through the map orbit, a held final chord at the gate ---------- */
const MU = { on: true, step: -1, t0: 0, bus: null, ended: false };
const mf2 = m => 440 * Math.pow(2, (m - 69) / 12);
const SONG = {
  chords: [[53, 57, 60, 64, 67], [52, 55, 59, 62, 66], [50, 53, 57, 60, 64], [53, 59, 64, 69], [53, 57, 60, 64, 67], [52, 55, 59, 62, 66], [50, 53, 57, 60, 64], [52, 56, 62, 67]],
  bass: [41, 40, 38, 43, 41, 40, 38, 40],
  lead: [[0, 2, 76, 3], [0, 6, 79, 2], [0, 8, 81, 4], [0, 13, 79, 2], [1, 0, 78, 3], [1, 4, 74, 2], [1, 7, 71, 5], [2, 2, 69, 2], [2, 4, 72, 2], [2, 6, 76, 3], [2, 10, 74, 2], [2, 12, 72, 3], [3, 0, 71, 4], [3, 6, 69, 2], [3, 8, 76, 6],
    [4, 0, 84, 2], [4, 3, 81, 2], [4, 6, 79, 3], [4, 10, 76, 4], [5, 2, 74, 2], [5, 4, 78, 2], [5, 6, 79, 2], [5, 8, 83, 5], [6, 0, 81, 3], [6, 4, 77, 2], [6, 6, 76, 2], [6, 8, 74, 3], [6, 12, 72, 2], [6, 14, 74, 2], [7, 0, 76, 5], [7, 8, 80, 3], [7, 12, 83, 4]],
  vibes: [[0, 11, 88, 3], [0, 14, 91, 2], [1, 12, 86, 2], [1, 14, 83, 2], [2, 15, 84, 1], [3, 3, 88, 2], [3, 14, 91, 2], [4, 14, 88, 2], [5, 13, 90, 3], [6, 11, 84, 1], [6, 13, 86, 1], [7, 6, 88, 2]],
  last: [48, 55, 59, 62, 64, 71]
};
function arrangement(tm) {
  if (MU.solo) return Object.assign({ drums: 0, bass: 0, lead: 0, shaker: 0, vibes: 0, keys: 0 }, MU.solo);
  if (GM.on) { /* the band follows the run: it thins out when you are cold, fills in as the chain builds, holds its breath before a slide, and goes muffled when you are down */
    if (GOPT.music === 'full') return { drums: 1, bass: 1, lead: 1, shaker: 1, vibes: 1, keys: 1 };
    if (GM.state === 'crash' || GM.state === 'rewind') return { drums: 0, bass: 0, lead: 0, shaker: 0, vibes: 0, keys: .7, pad: 1 };
    if (GM.state === 'over') return { drums: GM.done ? 1 : 0, half: 1, bass: 1, lead: 0, shaker: 0, vibes: 1, keys: 1 };
    const m2 = GM.mult, tense = (GM.ob && GM.ob.x - sim.s.dist > 0 && GM.ob.x - sim.s.dist < 300) || (GM.tank && GM.tank.fin && GM.tank.x - sim.s.dist > 0);
    if (tense) return { drums: .6, half: 1, bass: 1, lead: 0, shaker: 1, vibes: 0, keys: .6, pad: 1 };
    return { drums: 1, bass: 1, keys: 1, shaker: m2 >= 2 || GM.heat ? 1 : 0, vibes: m2 >= 3 || GM.heat ? 1 : 0, lead: m2 >= 4.5 || GM.heat || (GM.rv && GM.rv.mode === 'lead' && GM.rv.wx - sim.s.dist < 50) ? 1 : 0 }; }
  if (!S.cinema || S.cut === 'tour') return { drums: 1, bass: 1, lead: 1, shaker: 0, vibes: S.cinema ? 1 : 0, keys: 1 };
  const bullet = TRK.phase === 2 || TRK.phase === 3 || S.freeze;
  if (bullet) return { drums: 0, bass: 0, lead: 0, shaker: 0, vibes: 0, keys: .7, pad: 1 };
  if (tm < LAUNCH - .1) return { drums: 0, rim: tm > BEAT * 4 ? 1 : 0, bass: tm > BEAT * 4 ? 1 : 0, lead: 0, shaker: 0, vibes: tm > BEAT * 4 ? 1 : 0, keys: 1 };
  if (SL.on) return { drums: .5, half: 1, bass: 1, lead: 0, shaker: 0, vibes: 1, keys: 1 };
  const orbit = tm > ORB0 && tm < ORB1;
  return { drums: 1, bass: 1, lead: tm > 12 ? 1 : 0, shaker: orbit ? 1 : 0, vibes: orbit || tm > 27 ? 1 : 0, keys: 1 };
}
/* two more original pieces on the same 88 BPM grid.
   'neon': slow detuned synth-brass pads with an opening filter, a sub drone, a gliding lead and distant booms.
   'air': a sparse drum-machine ballad, dark held pad, muted pulse, and a big gated tom fill every eighth bar. */
const ALT = {
  /* 'synth': a retro-future drive. Four on the floor, a sixteenth-note saw bass that jumps the octave, gated snare, a square arpeggio and a gliding saw lead over Am, F, C, G */
  synth: { chords: [[57, 60, 64, 69], [57, 60, 64, 69], [53, 57, 60, 65], [53, 57, 60, 65], [48, 52, 55, 60], [48, 52, 55, 60], [55, 59, 62, 67], [55, 59, 62, 66]], bass: [33, 33, 29, 29, 36, 36, 31, 31],
    lead: [[0, 0, 76, 6], [0, 8, 79, 4], [0, 12, 81, 4], [1, 0, 84, 10], [2, 0, 81, 6], [2, 8, 77, 6], [3, 0, 76, 8], [3, 10, 72, 4], [4, 0, 79, 6], [4, 8, 76, 4], [4, 12, 79, 4], [5, 0, 84, 10], [6, 0, 83, 6], [6, 8, 79, 6], [7, 0, 81, 12]] },
  neon: { chords: [[50, 57, 60, 64, 65], [50, 57, 60, 64, 65], [46, 53, 57, 60, 62], [46, 53, 57, 60, 62], [43, 50, 53, 57, 58], [43, 50, 53, 57, 58], [45, 52, 55, 59, 62], [45, 52, 56, 59, 64]], bass: [26, 26, 22, 22, 31, 31, 33, 33],
    lead: [[0, 4, 81, 10], [0, 14, 84, 2], [1, 0, 83, 6], [1, 8, 79, 8], [2, 2, 77, 6], [2, 10, 81, 6], [3, 0, 84, 12], [4, 4, 82, 4], [4, 8, 86, 8], [5, 0, 84, 4], [5, 6, 81, 10], [6, 4, 79, 4], [6, 8, 83, 8], [7, 0, 88, 6], [7, 8, 87, 8]] },
  air: { chords: [[45, 52, 57, 60, 64], [45, 52, 57, 60, 64], [41, 48, 57, 60, 65], [41, 48, 57, 60, 65], [43, 50, 59, 62, 67], [43, 50, 59, 62, 67], [40, 47, 59, 62, 64], [40, 47, 56, 59, 64]], bass: [33, 33, 29, 29, 31, 31, 28, 28],
    lead: [[1, 8, 76, 6], [1, 14, 79, 2], [2, 0, 77, 8], [3, 8, 72, 4], [3, 12, 76, 4], [4, 0, 74, 10], [5, 8, 79, 4], [5, 12, 83, 4], [6, 0, 76, 12], [7, 4, 80, 4], [7, 8, 76, 4]] }
};
function altNote(step, t0, K) {
  const ac = A.ctx, s16 = BEAT / 4, s = step % 16, barN = Math.floor(step / 16), bar = barN % 8, bus = MU.bus, t = t0, R = arrangement(step * s16), SG = ALT[K], hum = () => .88 + Math.random() * .24;
  const env = (node, g0, dur, a) => { const g = ac.createGain(); g.gain.setValueAtTime(.0001, t); g.gain.linearRampToValueAtTime(g0, t + (a || .004)); g.gain.exponentialRampToValueAtTime(.0006, t + dur); node.connect(g); return g; };
  const osc = (type, f, dur, det) => { const o = ac.createOscillator(); o.type = type; o.frequency.setValueAtTime(f, t); if (det) o.detune.setValueAtTime(det, t); o.start(t); o.stop(t + dur + .05); return o; };
  const nz = (type, f, q, dur) => { const src = ac.createBufferSource(), fl = ac.createBiquadFilter(); src.buffer = A.noise; fl.type = type; fl.frequency.value = f; fl.Q.value = q; src.connect(fl); src.start(t, Math.random() * 1.5); src.stop(t + dur + .05); return fl; };
  const pad = (notes, d, a, f0, f1) => { const fl = ac.createBiquadFilter(), g = ac.createGain(); fl.type = 'lowpass'; fl.Q.value = 1.2; fl.frequency.setValueAtTime(f0, t); fl.frequency.linearRampToValueAtTime(f1, t + d * .45); fl.frequency.linearRampToValueAtTime(f0 * 1.2, t + d); g.gain.value = .0001; g.gain.setValueAtTime(.0001, t); g.gain.linearRampToValueAtTime(a, t + d * .22); g.gain.setValueAtTime(a, t + d * .7); g.gain.linearRampToValueAtTime(.0001, t + d + .5); for (const m of small ? notes.slice(1, 4) : notes) for (const dt of small ? [0] : [-9, 8]) osc('sawtooth', mf2(m), d + .6, dt).connect(fl); fl.connect(g); g.connect(bus.lead); };
  const leadNote = (m, len, type, a, glide) => { const f = mf2(m), d = len * s16, o = osc(type, f, d + .5), fl = ac.createBiquadFilter(), vib = ac.createOscillator(), vg = ac.createGain(), g = ac.createGain(); if (glide && MU.lastF) { o.frequency.setValueAtTime(MU.lastF, t); o.frequency.exponentialRampToValueAtTime(f, t + .22); } MU.lastF = f; fl.type = 'lowpass'; fl.frequency.setValueAtTime(900, t); fl.frequency.linearRampToValueAtTime(3200, t + Math.min(.5, d)); vib.frequency.value = 4.6; vg.gain.setValueAtTime(0, t); vg.gain.linearRampToValueAtTime(11, t + Math.min(.6, d)); vib.connect(vg); vg.connect(o.detune); vib.start(t); vib.stop(t + d + .6); g.gain.setValueAtTime(.0001, t); g.gain.linearRampToValueAtTime(a, t + .08); g.gain.setValueAtTime(a, t + d * .75); g.gain.exponentialRampToValueAtTime(.0005, t + d + .45); o.connect(fl); fl.connect(g); g.connect(bus.lead); };
  if (S.cinema && S.cut !== 'tour' && GATE.g && GATE.g.visible && sim.s.v < .4) { if (!MU.ended) { MU.ended = true; pad(SG.chords[0], BEAT * 7, .05, 300, 1500); } return; }
  if (MU.ended) return;
  const full = R.drums >= 1 && !R.half, quiet = R.pad || !R.bass;
  if (K === 'synth') {
    const ch = SG.chords[bar], root = SG.bass[bar];
    if (s === 0 && bar % 2 === 0) pad(ch, BEAT * 7.6, quiet ? .03 : .042, 420, quiet ? 1100 : 2200);
    if (R.bass) { const o = osc('sawtooth', mf2(root + (s % 4 === 2 ? 12 : 0)), .14), fl = ac.createBiquadFilter(); fl.type = 'lowpass'; fl.Q.value = 5; fl.frequency.setValueAtTime(quiet ? 500 : 1500, t); fl.frequency.exponentialRampToValueAtTime(180, t + .13); o.connect(fl); env(fl, (s % 4 === 0 ? .22 : .17) * hum(), .14).connect(bus.dry); if (s % 4 === 0) env(osc('sine', mf2(root), .2), .14, .2).connect(bus.dry); }
    if (R.drums && (R.half ? s % 8 === 0 : s % 4 === 0)) { const o = osc('sine', 130, .26); o.frequency.exponentialRampToValueAtTime(44, t + .12); env(o, .5 * R.drums, .26).connect(bus.dry); env(nz('lowpass', 2400, .7, .02), .12 * R.drums, .02).connect(bus.dry); }
    if (full && (s === 4 || s === 12)) { env(nz('bandpass', 1900, .8, .24), .2 * hum(), .24, .002).connect(bus.lead); const o = osc('triangle', 190, .12); o.frequency.exponentialRampToValueAtTime(120, t + .1); env(o, .12, .12).connect(bus.dry); }
    if (R.drums && s % 4 === 2) env(nz('highpass', 9000, .6, .05), .05 * hum(), .05).connect(bus.dry); if (R.shaker && s % 2 === 1) env(nz('highpass', 10500, .6, .025), .022 * hum(), .025).connect(bus.dry);
    if (full && bar === 7 && s >= 12) { const o = osc('sine', 210 - (s - 12) * 32, .22); o.frequency.exponentialRampToValueAtTime(70, t + .2); env(o, .28, .22).connect(bus.lead); }
    if ((R.vibes || R.keys >= 1) && !quiet && s % 2 === 0) { const n = ch[(s / 2) % ch.length | 0] + 12 + (s >= 8 ? 12 : 0), o = osc('square', mf2(n), .16), fl = ac.createBiquadFilter(); fl.type = 'lowpass'; fl.frequency.value = R.vibes ? 3200 : 1700; o.connect(fl); env(fl, (R.vibes ? .045 : .028) * hum(), .16).connect(bus.lead); }
    if (R.lead) for (const [b2, st, m, len] of SG.lead) if (b2 === bar && st === s) leadNote(m, len, 'sawtooth', .058, true);
    return;
  }
  if (K === 'neon') {
    if (s === 0 && bar % 2 === 0) pad(SG.chords[bar], BEAT * 7.6, quiet ? .03 : .042, 260, quiet ? 900 : 2100);
    if (s === 0 && R.bass) { const o = osc('sine', mf2(SG.bass[bar] + 12), BEAT * 3.9), o2 = osc('triangle', mf2(SG.bass[bar] + 12) * 1.003, BEAT * 3.9); const g = env(o, .2, BEAT * 3.9, .25); env(o2, .07, BEAT * 3.9, .25).connect(bus.dry); g.connect(bus.dry); }
    if (R.drums && s === 0 && bar % 2 === 0) { const o = osc('sine', 82, 1.6); o.frequency.exponentialRampToValueAtTime(36, t + .5); env(o, .5 * R.drums, 1.6).connect(bus.in); env(nz('lowpass', 420, .6, 1.4), .16, 1.4, .01).connect(bus.lead); }
    if (full && s === 8 && bar % 2) { env(nz('bandpass', 1500, .7, .5), .12 * hum(), .5).connect(bus.lead); }
    if (full && (s === 4 || s === 12) && bar % 4 === 3) { const o = osc('sine', s === 4 ? 150 : 110, .5); o.frequency.exponentialRampToValueAtTime(s === 4 ? 90 : 62, t + .3); env(o, .26, .5).connect(bus.lead); }
    if (R.lead || R.vibes) for (const [b, st, m, len] of SG.lead) if (b === bar && st === s) leadNote(m, len, 'sawtooth', .05 * hum(), true);
    if (!small && s % 4 === 2 && Math.random() < .25) env(osc('sine', mf2(SG.chords[bar][2 + (Math.random() * 3 | 0)] + 24), .5), .018, .5, .003).connect(bus.lead);
  } else {
    if (s === 0 && bar % 2 === 0) pad(SG.chords[bar], BEAT * 7.7, quiet ? .022 : .03, 220, 950);
    /* drum machine: ticking hats, a soft kick, a rim on the back half */
    if (R.drums) { env(nz('highpass', 8800, .6, .03), (s % 4 === 0 ? .05 : s % 2 === 0 ? .03 : .016) * hum(), .028).connect(bus.dry);
      const fillBar = full && bar === 7 && s >= 8;
      if (fillBar && s % 2 === 0) { const f = [176, 150, 124, 98][(s - 8) / 2], o = osc('sine', f, .32); o.frequency.exponentialRampToValueAtTime(f * .62, t + .2); const g = ac.createGain(); g.gain.setValueAtTime(.55, t); g.gain.setValueAtTime(.5, t + .19); g.gain.linearRampToValueAtTime(.0001, t + .215); o.connect(g); g.connect(bus.in); const n = nz('lowpass', 2600, .5, .22), ng = ac.createGain(); ng.gain.setValueAtTime(.3, t); ng.gain.setValueAtTime(.26, t + .18); ng.gain.linearRampToValueAtTime(.0001, t + .2); n.connect(ng); ng.connect(bus.lead); }
      else if (!fillBar) { const kick = [1, 0, 0, 0, 0, 0, 0, .5, 0, 0, .8, 0, 0, 0, 0, 0][s] * (R.half && s ? 0 : 1); if (kick) { const o = osc('sine', 96, .28); o.frequency.exponentialRampToValueAtTime(44, t + .14); env(o, .5 * kick * R.drums, .28).connect(bus.dry); MU.kick = t; }
        if (s === 4 || s === 12) { env(nz('bandpass', 2300, 2.2, .05), .13 * R.drums, .05).connect(bus.in); env(osc('triangle', 640, .04), .05, .04).connect(bus.in); if (full && barN >= 8) { const n = nz('bandpass', 1300, .6, .2), ng = ac.createGain(); ng.gain.setValueAtTime(.24, t); ng.gain.setValueAtTime(.2, t + .15); ng.gain.linearRampToValueAtTime(.0001, t + .17); n.connect(ng); ng.connect(bus.lead); } } } }
    /* muted pulse on the root, eighths */
    if (R.bass && s % 2 === 0) { const f = mf2(SG.bass[bar] + 12), fl = ac.createBiquadFilter(); fl.type = 'lowpass'; fl.frequency.value = 520; osc('sawtooth', f, .16).connect(fl); osc('sine', f / 2, .16).connect(fl); env(fl, (s % 8 === 0 ? .2 : .12) * hum(), .16, .006).connect(bus.dry); }
    if (R.lead || R.vibes) for (const [b, st, m, len] of SG.lead) if (b === bar && st === s) leadNote(m, len, 'triangle', .07 * hum(), false);
    if (R.keys && s === 0 && bar % 2 && !quiet) for (const [i, m] of SG.chords[bar].slice(2).entries()) { const o = osc('sine', mf2(m + 12), 1.6); env(o, .03, 1.6, .01).connect(bus.keys); o.frequency.setValueAtTime(mf2(m + 12), t + i * .0); }
  }
}
function musicNote(step, t0) {
  if (MU.track && MU.track !== 'jazz') return altNote(step, t0, MU.track);
  const ac = A.ctx, s16 = BEAT / 4, s = step % 16, barN = Math.floor(step / 16), bar = barN % 8, cyc = Math.floor(barN / 8), bus = MU.bus, hum = () => .85 + Math.random() * .3, t = t0 + (s % 2 ? s16 * .2 : 0) + (Math.random() - .5) * .007, R = arrangement(step * s16);
  const env = (node, g0, dur, a) => { const g = ac.createGain(); g.gain.setValueAtTime(.0001, t); g.gain.linearRampToValueAtTime(g0, t + (a || .004)); g.gain.exponentialRampToValueAtTime(.0006, t + dur); node.connect(g); return g; };
  const osc = (type, f, dur, det, at) => { const o = ac.createOscillator(); o.type = type; o.frequency.setValueAtTime(f, t + (at || 0)); if (det) o.detune.setValueAtTime(det, t); o.start(t + (at || 0)); o.stop(t + (at || 0) + dur + .05); return o; };
  const nz = (type, f, q, dur) => { const src = ac.createBufferSource(), fl = ac.createBiquadFilter(); src.buffer = A.noise; fl.type = type; fl.frequency.value = f; fl.Q.value = q; src.connect(fl); src.start(t, Math.random() * 1.5); src.stop(t + dur + .05); return fl; };
  const chord = (notes, d, a, pad) => { for (const [i, m] of notes.entries()) { const f = mf2(m), aa = Math.max(1e-5, a * (i === 0 ? 1.2 : 1)), g = ac.createGain(), st = t + i * (pad ? .03 : .012); g.gain.value = .0001; g.gain.setValueAtTime(.0001, st); g.gain.linearRampToValueAtTime(aa, st + (pad ? .5 : .008)); g.gain.exponentialRampToValueAtTime(aa * (pad ? .8 : .35), t + (pad ? d * .7 : .35)); g.gain.exponentialRampToValueAtTime(.0005, t + d + .25);
    osc('sine', f, d + .3, (Math.random() - .5) * 9).connect(g); const o2 = osc('sine', f * 2, d + .3), g2 = ac.createGain(); g2.gain.value = pad ? .1 : .22; o2.connect(g2); g2.connect(g); if (!small) osc('triangle', f * 1.002, d + .3).connect(g); g.connect(bus.keys); } };
  /* the last chord, once, when the bike has stopped at the gate */
  if (S.cinema && S.cut !== 'tour' && GATE.g && GATE.g.visible && sim.s.v < .4) { if (!MU.ended) { MU.ended = true; chord(small ? SONG.last.slice(1) : SONG.last, BEAT * 7, .085, true); const o = osc('sine', mf2(76), BEAT * 6), g = ac.createGain(); g.gain.setValueAtTime(.0001, t); g.gain.linearRampToValueAtTime(.07, t + .3); g.gain.exponentialRampToValueAtTime(.0005, t + BEAT * 6); o.connect(g); g.connect(bus.lead); env(nz('highpass', 5000, .4, 2.2), .05, 2.2, .02).connect(bus.in); } return; }
  if (MU.ended) return;
  /* drums */
  const fill = bar === 7 && s >= 12;
  if (R.drums && fill && !R.half) { const o = osc('sine', [190, 160, 128, 104][s - 12], .2); o.frequency.exponentialRampToValueAtTime([190, 160, 128, 104][s - 12] * .7, t + .15); env(o, .3 * R.drums, .2).connect(bus.in); }
  else if (R.drums) {
    const kick = R.half ? (s === 0 ? 1 : 0) : bar % 2 ? [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, .5, 0, 0][s] : [1, 0, 0, 0, 0, 0, 0, .45, 0, 0, 1, 0, 0, 0, 0, 0][s];
    if (kick) { const o = osc('sine', 108, .3); o.frequency.exponentialRampToValueAtTime(43, t + .16); env(o, .6 * kick * R.drums, .3).connect(bus.dry); env(nz('lowpass', 2200, .5, .02), .12 * kick, .02).connect(bus.dry); if (small) { const o2 = osc('triangle', 230, .12); o2.frequency.exponentialRampToValueAtTime(110, t + .09); env(o2, .22 * kick, .12).connect(bus.dry); } MU.kick = t; }
    if ((s === 4 || s === 12) && !(R.half && s === 4)) { env(nz('bandpass', 1750, .6, .2), .28 * R.drums * hum(), .19).connect(bus.in); const o = osc('triangle', 192, .1); o.frequency.exponentialRampToValueAtTime(150, t + .08); env(o, .15 * R.drums, .1).connect(bus.in); }
    if (!R.half && (s === 15 || s === 7) && bar % 2) env(nz('bandpass', 1900, .8, .08), .05 * hum(), .07).connect(bus.in);
    if (s % 2 === 0) env(nz('highpass', 7600, .5, .05), (s % 4 === 2 ? .07 : .04) * hum() * R.drums, .045).connect(bus.dry); else if (!R.half && (s === 3 || s === 9 || s === 15) && bar % 2 === 0) env(nz('highpass', 8200, .5, .03), .026 * hum(), .03).connect(bus.dry);
    if (s === 14 && bar % 4 === 3) env(nz('highpass', 6500, .4, .3), .05, .28).connect(bus.in);
  }
  if (R.rim && (s === 4 || s === 12)) { env(nz('bandpass', 2600, 3, .03), .09, .03).connect(bus.in); env(osc('triangle', 820, .03), .04, .03).connect(bus.in); }
  if (R.shaker) env(nz('highpass', 9500, .5, .03), (s % 4 === 2 ? .26 : s % 2 ? .11 : .17) * hum(), .028, .006).connect(bus.dry);
  /* electric piano: a turned voicing on alternate passes; one held pad per bar in the breakdown */
  const ch0 = SONG.chords[bar], ch = cyc % 2 ? [...ch0.slice(1), ch0[0] + 12] : ch0, notes = small ? ch.slice(1) : ch;
  if (R.pad) { if (s === 0) chord(notes, BEAT * 3.8, .06, true); }
  else { const hit = s === 0 ? [BEAT * 1.7, 1] : s === 7 ? [BEAT * .45, .6] : s === 10 ? [BEAT * 1.2, .8] : (s === 14 && bar % 2) ? [BEAT * .4, .5] : null; if (hit) chord(notes, hit[0], .085 * hit[1] * R.keys * hum()); }
  /* bass: slides up into each downbeat */
  const root = SONG.bass[bar], nxt = SONG.bass[(bar + 1) % 8], bn = s === 0 ? [root, 1.4, 1] : s === 6 ? [root, .5, .7] : s === 8 ? [root + 7, .9, .8] : s === 11 ? [root + 12, .5, .65] : s === 14 ? [nxt + (nxt > root ? -1 : 1), .45, .75] : null;
  if (bn && R.bass && barN >= 1 && !(R.half && s !== 0 && s !== 8)) { const f = mf2(bn[0]), d = BEAT * bn[1], fl = ac.createBiquadFilter(); fl.type = 'lowpass'; fl.frequency.setValueAtTime(small ? 1500 : 700, t); fl.frequency.exponentialRampToValueAtTime(small ? 600 : 220, t + .18);
    for (const ty of small ? ['triangle', 'sine', 'sawtooth'] : ['triangle', 'sine']) { const o = osc(ty, f * (ty === 'sawtooth' ? 2 : 1), d); if (s === 0) { o.frequency.setValueAtTime(f * (ty === 'sawtooth' ? 2 : 1) * .94, t); o.frequency.exponentialRampToValueAtTime(f * (ty === 'sawtooth' ? 2 : 1), t + .05); } o.connect(fl); } env(fl, .25 * bn[2], d, .012).connect(bus.dry); }
  /* flute */
  if (R.lead && (cyc > 0 || bar >= 4 || S.cinema)) for (const [b, st, m, len] of SONG.lead) if (b === bar && st === s) { const f = mf2(m), d = len * s16 * .95, o = osc('sine', f, d + .15), o2 = osc('triangle', f * 2, d + .15), vib = ac.createOscillator(), vg = ac.createGain(); o.frequency.setValueAtTime(f * .97, t); o.frequency.exponentialRampToValueAtTime(f, t + .045); vib.frequency.value = 5.3; vg.gain.setValueAtTime(0, t); vg.gain.linearRampToValueAtTime(9, t + Math.min(.25, d)); vib.connect(vg); vg.connect(o.detune); vg.connect(o2.detune); vib.start(t); vib.stop(t + d + .2);
    const g = ac.createGain(), a = .125 * hum(); g.gain.setValueAtTime(.0001, t); g.gain.linearRampToValueAtTime(a, t + .05); g.gain.setValueAtTime(a, t + d * .8); g.gain.linearRampToValueAtTime(.0001, t + d + .1); o.connect(g); const g2 = ac.createGain(); g2.gain.value = .16; o2.connect(g2); g2.connect(g); const br = nz('bandpass', f * 2, 1.5, d + .1), bg = ac.createGain(); bg.gain.value = .035; br.connect(bg); bg.connect(g); g.connect(bus.lead); }
  /* vibraphone answers in the gaps the flute leaves */
  if (R.vibes) for (const [b, st, m, len] of SONG.vibes) if (b === bar && st === s) { const f = mf2(m), d = .5 + len * .22, g = env(osc('sine', f, d), .15 * hum(), d, .003); const o4 = osc('sine', f * 4, .12), g4 = env(o4, .022, .12, .002); g4.connect(bus.lead); g.connect(bus.lead); }
  /* dust */
  if (!small && Math.random() < .3) env(nz('highpass', 4200, .5, .006), .03 + Math.random() * .05, .006).connect(bus.dry);
}
function updMusic() {
  if (!A.on || !MU.on || S.photo) { MU.step = -1; return; }
  const ac = A.ctx, s16 = BEAT / 4;
  if (!MU.bus) { const b = MU.bus = {}, lp = ac.createBiquadFilter(), hp = ac.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 7200; hp.type = 'highpass'; hp.frequency.value = 38; lp.connect(hp); hp.connect(A.mus); b.dry = lp; const send = (dry, wet, cut) => { const g = ac.createGain(), w = ac.createGain(); g.gain.value = dry; w.gain.value = wet; let n = g; if (cut) { const f = ac.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = cut; g.connect(f); n = f; } n.connect(lp); g.connect(w); w.connect(A.rev); return g; }; b.in = send(1, .25); b.keys = send(1, .45, 2400); b.lead = send(1, .7, 5200);
    const src = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain(); src.buffer = A.noise; src.loop = true; f.type = 'bandpass'; f.frequency.value = 3200; f.Q.value = .3; g.gain.value = .006; src.connect(f); f.connect(g); g.connect(lp); src.start(); }
  if (MU.step < 0) { MU.ended = false; MU.t0 = S.cinema ? ac.currentTime - cine.t : ac.currentTime; MU.step = S.cinema ? Math.ceil(cine.t / s16) : 0; }
  let n = 0; while (MU.t0 + MU.step * s16 < ac.currentTime + (small ? .4 : .22) && n++ < 12) { const t = MU.t0 + MU.step * s16; if (t > ac.currentTime) musicNote(MU.step, t); MU.step++; }
}

/* ---------- decals, saving files, photo mode ---------- */
function setDecals(on) { app.meshes.forEach(m => { if (isDecal(m)) m.layers.set(on ? 0 : 31); }); }
async function saveBlob(name, blob, say) {
  let dl = null; try { dl = window.claude && window.claude.use ? await window.claude.use('downloads') : null; } catch (e) { dl = null; }
  if (dl) { try { await dl.save({ filename: name, data: blob }); say('Saved ' + name); } catch (e) { say(e && e.code === 'declined' ? 'Save cancelled.' : 'Save failed here (' + ((e && e.code) || 'unavailable') + ').'); } return; }
  try { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); say('Saved ' + name); } catch (e) { say('Saving is blocked in this view.'); }
}
const stamp = () => { const d = new Date(); return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`; };
function photo(on) {
  if (on === S.photo) return; if (on && GM.on) gameExit(); if (on && S.cinema) exitCinema();
  S.photo = on; document.body.classList.toggle('photo', on); $('photo').setAttribute('aria-pressed', on ? 'true' : 'false'); $('pstatus').textContent = '';
  renderer.setPixelRatio(on ? S.ss : (S.pr || basePR)); if (composer) composer.setPixelRatio(on ? S.ss : (S.pr || basePR)); dispatchEvent(new Event('resize'));
}
async function saveStill() {
  if (!S.photo) return; const [ow, oh] = fmt(), k = small ? 1 : 2; $('pstatus').textContent = 'Rendering...';
  renderer.setPixelRatio(1); if (composer) composer.setPixelRatio(1); origResize(ow * k, oh * k); camera.aspect = ow / oh; camera.updateProjectionMatrix(); app.render();
  const blob = await new Promise(r => stageEl.toBlob(r, 'image/png'));
  renderer.setPixelRatio(S.ss); if (composer) composer.setPixelRatio(S.ss); origResize(ow, oh); camera.aspect = ow / oh; camera.updateProjectionMatrix();
  SFX.shutter();
  if (!blob) { $('pstatus').textContent = 'Could not read the frame.'; return; }
  await saveBlob(`${stamp()}-akira-ignition-still-${ow * k}x${oh * k}.png`, blob, t => { $('pstatus').textContent = t; });
}

/* ---------- tanker crash: impact, fireball, frozen debris, rewind, second take ---------- */
const TRK = { g: new T.Group(), phase: 0, X: 0, tau: 0, tau0: 0, R: 1, back: 0, rw: 0, rel: 0, dodge: false, fire: [], smoke: [], light: new T.PointLight(0xff8a30, 0, 80, 1.5) };
{ TRK.g.visible = false; fxg.add(TRK.g); const fb = TRK.fb = new T.Group(); fxg.add(fb); fb.add(TRK.light); const r = rng(61);
  for (let i = 0; i < 26; i++) { const f = i < 6 ? .15 + r() * .2 : .35 + r() * .65, d = V(r() - .5, r() * .9 - .15, r() - .5).normalize(), c = f < .4 ? hot(0xfff2b8, 1.5) : f < .72 ? hot(0xff8a20, 1.15) : hot(0xd0301a, .8), s = new T.Sprite(new T.SpriteMaterial({ map: glowTex, color: c, blending: T.AdditiveBlending, depthWrite: false, transparent: true })); fb.add(s); TRK.fire.push({ s, d, f, sz: 1 + r() * 1.3 }); }
  for (let i = 0; i < 12; i++) { const d = V(r() - .5, .5 + r() * .8, r() - .5).normalize(), s = new T.Sprite(new T.SpriteMaterial({ map: glowTex, color: 0x14100e, depthWrite: false, transparent: true, opacity: .6 })); s.renderOrder = -1; fb.add(s); TRK.smoke.push({ s, d, f: .9 + r() * .6, sz: 1.6 + r() * 1.6 }); }
  fb.visible = false; }
function truckBuild() {
  if (TRK.built) return; TRK.built = true; const c = makeCar('truck', 0xd8d4cc), K = carKit(); c.children.forEach(m => { if (m.isMesh && m.scale.x > 5 && m.scale.y > 2) m.visible = false; });
  const steel = TRK.steel = new T.MeshStandardMaterial({ color: 0xc4c8d0, metalness: .9, roughness: .22 }), dark = new T.MeshStandardMaterial({ color: 0x17181c, roughness: .7, metalness: .3 }), chrome = new T.MeshStandardMaterial({ color: 0xe8eaee, metalness: 1, roughness: .12 }), amber = new T.MeshBasicMaterial({ color: hot(0xffa030, 1.6) }), red = new T.MeshBasicMaterial({ color: hot(0xff2a18, 1.5) });
  const add = (geo, mat, x, y, z, to) => { const m = new T.Mesh(geo, mat); m.position.set(x, y, z); (to || c).add(m); return m; }, box = (mat, sx, sy, sz, x, y, z, to) => add(new T.BoxGeometry(sx, sy, sz), mat, x, y, z, to);
  /* the tank: an oval shell with domed ends, weld seams, a catwalk, manholes, a ladder and a wrapped livery band */
  const tank = TRK.tank = new T.Group(); tank.position.set(-1.2, 2.02, 0); tank.scale.y = .93; c.add(tank);
  const shell = add(new T.CylinderGeometry(1.12, 1.12, 5.5, 40, 1, true), steel, 0, 0, 0, tank); shell.rotation.z = Math.PI / 2;
  for (const s of [-1, 1]) { const cap = add(new T.SphereGeometry(1.12, 32, 16, 0, Math.PI * 2, 0, Math.PI / 2), steel, s * 2.75, 0, 0, tank); cap.rotation.z = -s * Math.PI / 2; cap.scale.y = .34; if (s < 0) TRK.cap = cap; }
  for (const x of [-2.72, -1.36, 0, 1.36, 2.72]) { const r = add(new T.TorusGeometry(1.125, .022, 6, 48), steel, x, 0, 0, tank); r.rotation.y = Math.PI / 2; }
  const band = ctex(2048, 256, (g, w, h) => { g.fillStyle = '#1b3f8c'; g.fillRect(0, 0, w, h); g.fillStyle = '#e8eaee'; g.fillRect(0, 0, w, 14); g.fillRect(0, h - 14, w, 14); g.fillStyle = '#f4f4f0'; g.font = '700 150px "Barlow Condensed","Arial Narrow",sans-serif'; g.textBaseline = 'middle'; g.fillText('FLAMMABLE LIQUID', 60, h / 2 + 8); g.textAlign = 'right'; g.font = '700 84px "Barlow Condensed","Arial Narrow",sans-serif'; g.fillText('NO SMOKING  /  UN 1203', w - 60, h / 2 + 8); });
  for (const s of [-1, 1]) { const b = add(new T.CylinderGeometry(1.128, 1.128, 5.1, 24, 1, true, s > 0 ? Math.PI / 2 - .28 : -Math.PI / 2 - .28, .56), new T.MeshStandardMaterial({ map: band, roughness: .45, metalness: .3, side: T.DoubleSide }), 0, 0, 0, tank); b.rotation.z = Math.PI / 2; b.rotation.x = s > 0 ? 0 : 0; }
  box(dark, 5.1, .05, .55, 0, 1.14, 0, tank); for (const x of [-1.7, 0, 1.7]) { add(new T.CylinderGeometry(.27, .27, .16, 20), steel, x, 1.2, 0, tank); const lid = add(new T.CylinderGeometry(.29, .29, .05, 20), dark, x, 1.3, 0, tank); (TRK.lids = TRK.lids || []).push(lid); }
  for (const z of [-.27, .27]) { box(chrome, 5.1, .03, .03, 0, 1.5, z, tank); for (const x of [-2.5, -1.25, 0, 1.25, 2.5]) box(chrome, .03, .36, .03, x, 1.32, z, tank); }
  const hazard = ctex(256, 256, (g) => { g.translate(128, 128); g.rotate(Math.PI / 4); g.fillStyle = '#d8202a'; g.fillRect(-84, -84, 168, 168); g.strokeStyle = '#fff'; g.lineWidth = 8; g.strokeRect(-74, -74, 148, 148); g.rotate(-Math.PI / 4); g.fillStyle = '#fff'; g.beginPath(); g.moveTo(0, -62); g.bezierCurveTo(40, -14, 30, 26, 0, 26); g.bezierCurveTo(-30, 26, -40, -14, 0, -62); g.fill(); g.font = '700 54px sans-serif'; g.textAlign = 'center'; g.fillText('3', 0, 88); });
  const pm = new T.MeshBasicMaterial({ map: hazard, transparent: true, side: T.DoubleSide }); for (const z of [-1.15, 1.15]) add(new T.PlaneGeometry(.8, .8), pm, 2.1, -.05, z, tank); const rp = add(new T.PlaneGeometry(.8, .8), pm, -3.14, 0, 0, tank); rp.rotation.y = -Math.PI / 2;
  /* running gear: saddles, a valve cabinet with hoses, fenders, mud flaps, a ladder, a chevron bumper */
  for (const x of [-3.2, -1.2, .8]) box(dark, .3, .34, 1.5, x, .93, 0);
  box(dark, 1.3, .55, .5, -.6, .68, -1.12); for (const y of [.5, .64]) { const h = add(new T.CylinderGeometry(.06, .06, 3.2, 10), dark, -1.9, y, 1.14); h.rotation.z = Math.PI / 2; }
  for (const z of [-1.02, 1.02]) { const f = add(new T.CylinderGeometry(.62, .62, .5, 20, 1, true, 0, Math.PI), dark, -2.75, .5, z); f.rotation.set(Math.PI / 2, 0, 0); f.rotation.z = Math.PI / 2; f.material.side = T.DoubleSide; box(dark, .04, .5, .46, -3.62, .42, z); box(new T.MeshBasicMaterial({ color: 0xdadada }), .045, .08, .4, -3.63, .3, z); }
  for (const z of [-.2, .2]) box(chrome, .04, 1.9, .04, -4.02, 1.6, z); for (let i = 0; i < 6; i++) box(chrome, .03, .03, .4, -4.02, .8 + i * .32, 0);
  const chev = ctex(256, 32, (g) => { g.fillStyle = '#f4f4f0'; g.fillRect(0, 0, 256, 32); g.fillStyle = '#d8202a'; for (let x = -32; x < 256; x += 40) { g.beginPath(); g.moveTo(x, 32); g.lineTo(x + 18, 32); g.lineTo(x + 42, 0); g.lineTo(x + 24, 0); g.fill(); } });
  box(new T.MeshStandardMaterial({ map: chev, roughness: .5 }), .1, .22, 2.3, -3.92, .58, 0); for (const z of [-.95, .95]) box(red, .06, .14, .3, -3.98, .82, z);
  /* tractor dressing: stacks, mirrors, roof markers, a chrome bumper and grille bars */
  for (const z of [-.98, .98]) { add(new T.CylinderGeometry(.075, .075, 1.9, 12), chrome, 1.42, 2.0, z); box(dark, .5, .05, .05, 3.2, 1.9, z * 1.2); box(dark, .06, .42, .22, 3.3, 1.86, z * 1.38); }
  for (let i = -2; i <= 2; i++) box(amber, .08, .06, .12, 2.6, 2.34, i * .42);
  box(chrome, .14, .26, 2.36, 3.84, .46, 0); for (let i = 0; i < 5; i++) box(chrome, .04, .04, 1.3, 3.83, .78 + i * .09, 0);
  /* a scorch mark and a rupture glow that only show once it has been hit */
  const scorch = ctex(128, 128, (g) => { const r = g.createRadialGradient(64, 64, 6, 64, 64, 62); r.addColorStop(0, 'rgba(0,0,0,1)'); r.addColorStop(.55, 'rgba(10,8,6,.85)'); r.addColorStop(1, 'rgba(10,8,6,0)'); g.fillStyle = r; g.fillRect(0, 0, 128, 128); });
  TRK.scorch = add(new T.PlaneGeometry(2.6, 2.2), new T.MeshBasicMaterial({ map: scorch, transparent: true, depthWrite: false, opacity: 0, side: T.DoubleSide, polygonOffset: true, polygonOffsetFactor: -4 }), -1.9, -.1, -1.16, tank);
  /* debris: shell plates, the rear dome, manhole lids, a wheel and the ladder. Each flies on its own path */
  const D = TRK.deb = new T.Group(); D.visible = false; fxg.add(D); TRK.bits = []; const r = rng(88), bit = (mesh, p, v, spin) => { mesh.castShadow = true; D.add(mesh); TRK.bits.push({ m: mesh, p, v, ax: V(r() - .5, r() - .5, r() - .5).normalize(), sp: spin }); };
  for (let i = 0; i < 9; i++) { const g = new T.CylinderGeometry(1.12, 1.12, .5 + r() * .7, 6, 1, true, r() * 6, .5 + r() * .5); const m = new T.Mesh(g, new T.MeshStandardMaterial({ color: 0x8c8f96, metalness: .8, roughness: .4, side: T.DoubleSide })); m.rotation.z = Math.PI / 2; bit(m, V(-2.6 + r() * 1.6, 2, -.6 + r() * .4), V(-3 + r() * 9, 3 + r() * 9, -9 + r() * 6), 6 + r() * 14); }
  bit(new T.Mesh(new T.SphereGeometry(1.1, 20, 10, 0, 6.3, 0, 1.2), steel), V(-4.0, 2, 0), V(-11, 4, -2), 5);
  for (let i = 0; i < 3; i++) bit(new T.Mesh(new T.CylinderGeometry(.29, .29, .05, 16), dark), V(-2.9 + i * 1.7, 3.3, 0), V((r() - .5) * 3, 13 + r() * 5, (r() - .5) * 3), 16);
  { const w = new T.Mesh(K.wheel, K.rubber); w.scale.set(.46, .24, .46); bit(w, V(-3.1, .5, -1.05), V(2, 5, -12), 12); }
  { const l = new T.Group(); for (const z of [-.2, .2]) { const a = new T.Mesh(new T.BoxGeometry(.04, 1.9, .04), chrome); a.position.z = z; l.add(a); } bit(l, V(-4.1, 1.6, 0), V(-9, 7, 3), 9); }
  /* burning fuel on the road, and a pressure ring that runs along the ground */
  TRK.pool = new T.Mesh(new T.PlaneGeometry(1, 1), new T.MeshBasicMaterial({ map: glowTex, color: hot(0xff7a18, 1.4), transparent: true, opacity: 0, blending: T.AdditiveBlending, depthWrite: false })); TRK.pool.rotation.x = -Math.PI / 2; TRK.pool.renderOrder = 3; fxg.add(TRK.pool);
  TRK.wave = new T.Mesh(new T.RingGeometry(.9, 1, 64), new T.MeshBasicMaterial({ color: 0xfff0d8, transparent: true, opacity: 0, blending: T.AdditiveBlending, depthWrite: false, side: T.DoubleSide })); TRK.wave.rotation.x = -Math.PI / 2; TRK.wave.renderOrder = 3; fxg.add(TRK.wave);
  TRK.g.add(c); TRK.car = c; TRK.yaw0 = 1.12; TRK.g.rotation.y = 1.12; TRK.g.position.z = 3;
}
/* everything the tanker does after a hit is a function of time since impact, so the rewind can run it backward */
function truckReact() {
  const tau = TRK.tau, on = tau > 0, g = TRK.g, c = TRK.car, e = 1 - Math.exp(-tau * 14), bloom = Math.min(1, tau * 16), R = TRK.R = on ? 1 + 4.4 * (1 - Math.exp(-tau * 9)) : 1, bx = g.position.x, bz = g.position.z;
  /* the rig is shoved along the road, slewed round, rocked on its springs and lifted */
  g.position.x = bx + 1.7 * e; g.position.z = bz + .45 * e; g.rotation.y = TRK.yaw0 + .24 * e;
  c.rotation.x = -.2 * e + .09 * Math.sin(tau * 32) * Math.exp(-tau * 7); c.rotation.z = .05 * e; c.position.y = on ? .34 * Math.sin(Math.min(tau * 9, 2.2)) : 0;
  TRK.steel.color.setHex(0xc4c8d0).lerp(cc.setHex(0x3a3634), bloom * .55); TRK.scorch.material.opacity = bloom * .95; TRK.cap.visible = !on || tau < .01; for (const l of TRK.lids) l.visible = !on || tau < .02;
  /* fire */
  TRK.fb.visible = on; TRK.light.intensity = on ? 380 * bloom * (1 - .25 * Math.sin(S.now * 23) * S.ts) : 0;
  if (on) { TRK.fb.position.set(bx - 1.2, 2.1, bz - 2.2); for (const f of TRK.fire) { f.s.position.copy(f.d).multiplyScalar(f.f * R * .85); f.s.scale.setScalar(f.sz * R * (.78 - f.f * .38)); f.s.material.opacity = bloom * (f.f < .4 ? .26 : .12); } for (const f of TRK.smoke) { f.s.position.copy(f.d).multiplyScalar(f.f * R * 1.05); f.s.position.y += R * .35; f.s.scale.setScalar(f.sz * R * .8); f.s.material.opacity = .62 * Math.min(1, tau * 6); } S.shake = Math.max(S.shake, .5 * S.ts); }
  /* debris, the fuel fire on the road, and the ground ring */
  const D = TRK.deb; D.visible = on && tau > .006; if (D.visible) { D.position.set(bx, 0, bz); D.rotation.y = TRK.yaw0; for (const b of TRK.bits) { const m = b.m; m.position.set(b.p.x + b.v.x * tau, Math.max(.08, b.p.y + b.v.y * tau - 4.9 * tau * tau), b.p.z + b.v.z * tau); m.setRotationFromAxisAngle(b.ax, b.sp * tau); } }
  const ps = on ? 1.5 + 9 * (1 - Math.exp(-tau * 6)) : 0; TRK.pool.visible = on; TRK.pool.position.set(bx - .6, .03, bz - 1.4); TRK.pool.scale.set(ps * 1.3, ps * .8, 1); TRK.pool.material.opacity = .34 * bloom;
  const ws = 1 + tau * 110; TRK.wave.visible = on && tau < .2; TRK.wave.position.set(bx - .6, .04, bz - 1.4); TRK.wave.scale.set(ws, ws, 1); TRK.wave.material.opacity = Math.max(0, .5 * (1 - tau / .2));
}
function truck(what) {
  const d = sim.s.dist;
  if (what === 'spawn') { truckBuild(); TRK.phase = 1; TRK.tau = 0; TRK.dodge = false; TRK.g.visible = true; TRK.yaw0 = 1.12; TRK.g.rotation.y = 1.12; TRK.g.position.z = 3; }
  else if (what === 'boom' && TRK.phase === 1) { TRK.phase = 2; TRK.X = d + 2.4; TRK.tau = .0001; S.flash = 1.1; }
  else if (what === 'rewind' && TRK.phase === 2) { TRK.phase = 3; TRK.tau0 = TRK.tau; TRK.rw = 0; TRK.back = 0; hist.length = 0; kPts.length = 0; }
  else if (what === 'second' && TRK.phase === 3) { TRK.phase = 4; TRK.tau = 0; TRK.dodge = true; }
  else if (what === 'off') { TRK.phase = 0; TRK.tau = 0; TRK.dodge = false; if (TRK.built) truckReact(); TRK.g.visible = false; TRK.fb.visible = false; TRK.light.intensity = 0; }
}
function updTruck(dt) {
  if (!TRK.phase) return; const s = sim.s, T0 = qb(20.5), mt = cine.t - HOOK;
  if (TRK.phase === 5) { if (!GM.on || !GM.tank) { TRK.phase = 0; TRK.tau = 0; truckReact(); return; } if (GM.state === 'crash' || GM.state === 'over') TRK.tau += dt * (S.ts + .022); else if (GM.state === 'rewind') TRK.tau = TRK.tau0 * (1 - sstep(0, 1, GM.rw)); else TRK.tau = 0; if (GM.state !== 'rewind') TRK.tau0 = TRK.tau; truckReact(); return; }
  if (TRK.phase === 3) { /* run the world backward */
    const u0 = TRK.rw; TRK.rw = Math.min(1, TRK.rw + dt / 1.35); const e = x => x * x * (3 - 2 * x), step = 58 * (e(TRK.rw) - e(u0)); s.dist -= step; TRK.back += step; TRK.tau = TRK.tau0 * (1 - e(TRK.rw));
    const M = MAPS[S.map]; if (M && M.cars) for (const c of M.cars) c.wx -= (c.cur == null ? c.v : c.cur) * dt * 1.2; }
  else if (TRK.phase === 2) TRK.tau += dt * (S.ts + .022);
  const rel = TRK.phase === 1 ? Math.max(2.4, s.v * (T0 - mt) + 2.4) : TRK.X - s.dist; TRK.rel = rel; TRK.g.position.x = rel; TRK.g.position.z = 3;
  if (TRK.phase === 4 && rel < -50) return truck('off');
  truckReact();
}

/* ---------- the gate: a sealed checkpoint across the road, with the end card on its screen ---------- */
const GATE = { g: null, stop: 0, rel: 999, lamps: [] };
function gateBuild() {
  if (GATE.g) return; const g = GATE.g = new T.Group(); g.visible = false; fxg.add(g);
  const steel = new T.MeshStandardMaterial({ color: 0x15171d, roughness: .6, metalness: .5 }), rib = new T.MeshStandardMaterial({ color: 0x0c0d11, roughness: .8 });
  const wall = new T.Mesh(new T.BoxGeometry(2.4, 15, 17.4), steel); wall.position.set(1.2, 7.5, 0); g.add(wall);
  for (const z of [-8.9, 8.9]) { const tw = new T.Mesh(new T.BoxGeometry(3.4, 19, 1.6), rib); tw.position.set(1.2, 9.5, z); g.add(tw); }
  for (let i = -3; i <= 3; i++) { const r = new T.Mesh(new T.BoxGeometry(.3, 15, .3), rib); r.position.set(-.1, 7.5, i * 2.45); g.add(r); }
  const cap = new T.Mesh(new T.BoxGeometry(3, 1.2, 19.4), rib); cap.position.set(1.2, 15.4, 0); g.add(cap);
  const chev = ctex(256, 64, (c) => { c.fillStyle = '#15151a'; c.fillRect(0, 0, 256, 64); c.fillStyle = '#f2b21d'; for (let x = -64; x < 256; x += 64) { c.beginPath(); c.moveTo(x, 64); c.lineTo(x + 32, 64); c.lineTo(x + 96, 0); c.lineTo(x + 64, 0); c.fill(); } }, true); chev.repeat.set(9, 1);
  const band = new T.Mesh(new T.PlaneGeometry(17.4, 1.5), new T.MeshStandardMaterial({ map: chev, roughness: .6 })); band.rotation.y = -Math.PI / 2; band.position.set(-.03, .78, 0); g.add(band);
  const label = ctex(1024, 64, (c) => { c.fillStyle = '#0c0d11'; c.fillRect(0, 0, 1024, 64); c.fillStyle = '#f2b21d'; c.font = '700 36px "Barlow Condensed","Arial Narrow",sans-serif'; c.textBaseline = 'middle'; c.fillText('SECTOR GATE 07', 24, 34, 300); c.textAlign = 'right'; c.fillText('ROAD CLOSED  //  NO THROUGH TRAFFIC', 1000, 34, 600); });
  const lb = new T.Mesh(new T.PlaneGeometry(17.4, 1.05), new T.MeshBasicMaterial({ map: label, color: hot(0xffffff, 1.1) })); lb.rotation.y = -Math.PI / 2; lb.position.set(-.04, 2.15, 0); g.add(lb);
  /* the screen */
  const sc = document.createElement('canvas'); sc.width = 1280; sc.height = 672; const st = new T.CanvasTexture(sc); st.colorSpace = T.SRGBColorSpace; st.anisotropy = 8;
  const paint = () => { const c = sc.getContext('2d'), L = $('fallogo'), disp = z => `700 ${z}px "Barlow Condensed","Arial Narrow",sans-serif`; c.fillStyle = '#04050a'; c.fillRect(0, 0, 1280, 672); c.textAlign = 'center'; c.textBaseline = 'alphabetic';
    const l1 = 'RIDERS + CARS: GPT IMAGE 2.6 > MESHY 7.1', l2 = 'GENERATED ON FAL. BIKE WRITTEN AS CODE.'; let fz = 92; c.font = disp(fz); const mw = Math.max(c.measureText(l1).width, c.measureText(l2).width); if (mw > 1130) { fz *= 1130 / mw; c.font = disp(fz); } c.fillStyle = '#f1ece6'; c.fillText(l1, 640, 118); c.fillStyle = '#ff2a35'; c.fillText(l2, 640, 118 + fz * 1.08);
    c.fillStyle = 'rgba(241,236,230,.25)'; c.fillRect(90, 282, 1100, 3);
    /* the sign-off, as large as the screen allows */
    const lh = 200, lw = L && L.naturalWidth ? lh * L.naturalWidth / L.naturalHeight : 0; let bz = 120; c.font = disp(bz); let tw = c.measureText('BUILT WITH').width; const room = 904 - lw - 44; if (tw > room) { bz *= room / tw; c.font = disp(bz); tw = c.measureText('BUILT WITH').width; }
    const x0 = 640 - (tw + 44 + lw) / 2; c.textAlign = 'left'; c.fillStyle = '#f1ece6'; c.fillText('BUILT WITH', x0, 470 + bz * .36); if (lw) c.drawImage(L, x0 + tw + 44, 370, lw, lh);
    c.fillStyle = 'rgba(0,0,0,.16)'; for (let y = 0; y < 672; y += 6) c.fillRect(0, y, 1280, 2); st.needsUpdate = true; };
  paint(); if (document.fonts && document.fonts.ready) document.fonts.ready.then(paint);
  const screen = new T.Mesh(new T.PlaneGeometry(16.4, 8.6), new T.MeshBasicMaterial({ map: st, color: hot(0xffffff, 1.25), fog: false })); screen.rotation.y = -Math.PI / 2; screen.position.set(-.3, 8.9, 0); g.add(screen);
  const fr = new T.Mesh(new T.BoxGeometry(.3, 9.1, 16.9), rib); fr.position.set(-.1, 8.9, 0); g.add(fr);
  const glow = new T.PointLight(0xdfe6ff, 220, 40, 1.6); glow.position.set(-5, 8, 0); g.add(glow);
  /* barriers and warning lamps in front */
  const bar = ctex(128, 32, (c) => { c.fillStyle = '#e8e8e8'; c.fillRect(0, 0, 128, 32); c.fillStyle = '#d8202a'; for (let x = -32; x < 128; x += 48) { c.beginPath(); c.moveTo(x, 32); c.lineTo(x + 20, 32); c.lineTo(x + 44, 0); c.lineTo(x + 24, 0); c.fill(); } }), bm = new T.MeshStandardMaterial({ map: bar, roughness: .6 }), lampM = new T.MeshBasicMaterial({ color: hot(0xffa020, 2.2) });
  for (let i = -3; i <= 3; i++) { const b = new T.Mesh(new T.BoxGeometry(.12, .28, 2), bm); b.position.set(-4.2, .95, i * 2.3); const l1 = new T.Mesh(new T.BoxGeometry(.1, .9, .1), rib), l2 = l1.clone(); l1.position.set(-4.2, .45, i * 2.3 - .8); l2.position.set(-4.2, .45, i * 2.3 + .8); const lp = new T.Mesh(new T.SphereGeometry(.09, 10, 8), lampM); lp.position.set(-4.2, 1.22, i * 2.3); g.add(b, l1, l2, lp); GATE.lamps.push(lp); }
  for (const z of [-8.9, 8.9]) { const lp = new T.Mesh(new T.SphereGeometry(.3, 10, 8), new T.MeshBasicMaterial({ color: hot(0xff2020, 2.2) })); lp.position.set(1.2, 19.3, z); g.add(lp); GATE.lamps.push(lp); }
}
function updGate() { { /* nothing may stand between the camera and the end wall: in the film every overpass goes, in a run any overpass from just behind you to just past the wall */ const gv = !!(GATE.g && GATE.g.visible), rel0 = gv ? GATE.stop + 15 - sim.s.dist : 0; for (const o of window.__overs || []) o.visible = !(gv && (S.cinema || (GM.on && o.position.x > -40 && o.position.x < rel0 + 90))); } if (!GATE.g || !GATE.g.visible) { GATE.rel = 999; return; } GATE.rel = GATE.stop + 15 - sim.s.dist; GATE.g.position.x = GATE.rel; GATE.lamps.forEach((l, i) => l.visible = (S.now * 2.2 + i * .5) % 1 < .55); }

/* ---------- slide stop: the bike swings broadside and skids to a halt ---------- */
const SL = { on: false, a: 0 };
function slide(on) {
  if (on === SL.on) return; SL.on = on;
  if (on && S.cinema && S.env === 'night') { gateBuild(); GATE.stop = sim.s.dist + sim.s.v * sim.s.v / (2 * 8.2); GATE.g.visible = true; } else if (!on && GATE.g) GATE.g.visible = false;
  if (on) { ctl.brake = 7; uiSpeed(0); S.shake = 1; if (A.on) { const ac = A.ctx, t0 = ac.currentTime, s = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain(); s.buffer = A.noise; s.loop = true; f.type = 'bandpass'; f.frequency.setValueAtTime(2100, t0); f.frequency.exponentialRampToValueAtTime(900, t0 + 2.4); f.Q.value = 5; g.gain.setValueAtTime(.0001, t0); g.gain.exponentialRampToValueAtTime(.4, t0 + .12); g.gain.exponentialRampToValueAtTime(.001, t0 + 2.6); s.connect(f); f.connect(g); g.connect(A.master); s.start(t0); s.stop(t0 + 2.7); } }
  else { ctl.brake = 0; SL.a = 0; }
}
/* ---------- power slide: kick the tail out, scrub speed, straighten, and let the bike pull back up to pace ---------- */
const PS = { t: -1, a: 0, dir: 1, v0: 0 };
function powerSlide() { if (GM.on && GM.state === 'run' && PS.t < 0 && (GM.slideCd || 0) <= 0 && sim.s.v >= 8) { GM.slideCd = 3.2; GM.slides = (GM.slides || 0) + 1; const ox = GM.ob && !GM.ob.passed ? GM.ob.x - sim.s.dist : GM.tank && GM.tank.fin && !GM.tank.passed ? GM.tank.x - sim.s.dist : null, forced = ox != null && ox > -5 && ox < 220; /* a slide you have to make keeps your multiplier and your heat */ if (forced) gPop('SLIDE', '#19e3ff'); else if (GM.mult > 1) { const pts = gAdd(320 * (GM.mult - 1) * (sim.s.v * 3.6 / 100)); GM.banked = (GM.banked || 0) + pts; gPop(`BANKED  x${GM.mult % 1 ? GM.mult.toFixed(1) : GM.mult}  +${pts}`, '#19e3ff', true); SFX.best && SFX.beep(1320, .1); GM.mult = 1; GM.combo = 0; } else gPop('POWER SLIDE', '#19e3ff'); PS.t = 0; PS.dir = S.lat > .3 ? 1 : S.lat < -.3 ? -1 : (Math.random() < .5 ? 1 : -1); PS.v0 = sim.s.v; S.shake = Math.max(S.shake, .5); sNoise('bandpass', 2100, 1100, 1.5, .1, { q: 5, attack: .04, rev: .25 }); return; }
  if (PS.t >= 0 || S.cinema || GM.on || SL.on || !ctl.ride || sim.s.v < 8 || BL.a > 0) return; PS.t = 0; PS.dir = S.lat > .3 ? 1 : S.lat < -.3 ? -1 : (Math.random() < .5 ? 1 : -1); PS.v0 = sim.s.v; S.shake = Math.max(S.shake, .5); sNoise('bandpass', 2100, 1100, 1.5, .1, { q: 5, attack: .04, rev: .25 }); sNoise('highpass', 3200, 0, 1.3, .035, { attack: .05 }); toast && toast('Power slide'); }
function updPower(dt, sdt) {
  if (PS.t < 0) { if (SL.on && S.cinema) { /* the film ends on a power slide: tail out while it scrubs speed, straight again as it stops */ const vv = sim.s.v, on2 = vv > 4; PS.dir = 1; PS.a += ((on2 ? 1 : 0) - PS.a) * (1 - Math.exp(-dt * (on2 ? 6 : 2.6))); } else PS.a += (0 - PS.a) * Math.min(1, dt * 8); return; } PS.t += sdt; /* a slide started on the way in to something low is held until you are out the other side */ const under = GM.on && GM.state === 'run' ? (GM.ob && !GM.ob.passed ? GM.ob.x - sim.s.dist : GM.tank && GM.tank.fin && !GM.tank.passed ? GM.tank.x - sim.s.dist : null) : null, hold = under != null && under < 150 && under > -5; if (hold && PS.t > 1.2) PS.t = 1.2; const T1 = 1.55, T2 = 2.25, on = PS.t < T1, s = sim.s;
  PS.a += ((on ? 1 : 0) - PS.a) * (1 - Math.exp(-dt * (on ? 7 : 4.5)));
  if (on && s.v > PS.v0 * .38) { ctl.brake = 7; PS.braking = true; } else if (PS.braking) { ctl.brake = 0; PS.braking = false; }
  if (on) { S.lat = clamp(S.lat - PS.dir * 1.1 * dt * clamp(s.v / 25, 0, 1), -1.9, 1.9); S.shake = Math.max(S.shake, .3 * clamp(s.v / 25, 0, 1));
    const th = carrier.rotation.y, c = Math.cos(th), sn = Math.sin(th); for (let n = 0; n < 3; n++) { const k = wNext++ % WN, j = k * 3, ax = spec.rear.axle.x; wPos[j] = ax * c; wPos[j + 1] = .08; wPos[j + 2] = S.lat - ax * sn + (Math.random() - .5) * .3; wVel[j] = -s.v * .2 + (Math.random() - .5) * 2; wVel[j + 1] = 1.4 + Math.random() * 1.8; wVel[j + 2] = PS.dir * 1.5 + (Math.random() - .5) * 1.5; wLife[k] = .5 + Math.random() * .7; }
    if (S.speedFx && Math.random() < dt * 26) burst(spec.rear.axle.x * c, .05, S.lat - spec.rear.axle.x * sn, 4, s.v); }
  if (PS.t > T2) { PS.t = -1; if (PS.braking) { ctl.brake = 0; PS.braking = false; } }
}
function updSlide(dt, sdt) {
  SL.a += ((SL.on ? 1 : 0) - SL.a) * (1 - Math.exp(-dt * (SL.on ? 4.2 : 12))); if (!SL.on) return;
  const s = sim.s, v = s.v; if (GATE.g && GATE.g.visible) ctl.brake = clamp(v * v / (2 * Math.max(.3, GATE.stop - s.dist)), 2.5, 9); else if (v > .2) s.v = Math.max(0, v - 3.4 * sdt);
  if (v > .2) { S.lat = Math.max(-1.9, S.lat - .8 * dt * clamp(v / 20, 0, 1)); S.shake = Math.max(S.shake, .35 * clamp(v / 20, 0, 1)); }
  if (v > 2) { const th = carrier.rotation.y, c = Math.cos(th), sn = Math.sin(th);
    for (const ax of [spec.rear.axle.x, spec.front.axle.x]) for (let n = 0; n < 2; n++) { const k = wNext++ % WN, j = k * 3; wPos[j] = ax * c; wPos[j + 1] = .08; wPos[j + 2] = S.lat - ax * sn + (Math.random() - .5) * .3; wVel[j] = -v * .25 + (Math.random() - .5) * 2; wVel[j + 1] = 1.4 + Math.random() * 1.6; wVel[j + 2] = (Math.random() - .5) * 1.5; wLife[k] = .5 + Math.random() * .6; }
    if (S.speedFx && Math.random() < dt * 30) burst(-.2 * c, .05, S.lat + .2 * sn, 3, v); }
}

/* ---------- traffic sense: the bike picks the open side to pass, cars behind it hold back ---------- */
const AUTO = { side: 0, last: 1, tgt: 0, car: null };
function autopilot(v) {
  const M = MAPS[S.map], cars = M && M.built && S.env === 'night' ? M.cars : null;
  if (TRK.dodge && TRK.rel > -7) { AUTO.side = -1; AUTO.tgt = -2.05; AUTO.car = null; }
  else if (!cars || !ctl.ride || v < 16) { AUTO.side = 0; AUTO.tgt = 0; AUTO.car = null; }
  else {
    /* commit to one car at a time: move over once, hold the line until it is well behind, then ease back */
    if (AUTO.car) { const x = AUTO.car.o.position.x; if (x < -7 || x > 90) AUTO.car = null; }
    if (!AUTO.car) { let best = null; for (const c of cars) { if (c.v <= 0) continue; const x = c.o.position.x, close = v - (c.cur == null ? c.v : c.cur); if (Math.abs(c.o.position.z - S.lat) < 1.55 && x > 3 && close > 2 && x < clamp(close * 2.6, 14, 75) && (!best || x < best.o.position.x)) best = c; }
      if (best) { const bz = best.o.position.z, busy = s => cars.some(c => c !== best && c.v > 0 && (c.o.position.z - bz) * s > 2.5 && (c.o.position.z - bz) * s < 7 && c.o.position.x > -9 && c.o.position.x < best.o.position.x + 14), L = busy(-1), R = busy(1); AUTO.car = best; AUTO.side = L && !R ? 1 : R && !L ? -1 : S.lat - bz > .25 ? 1 : S.lat - bz < -.25 ? -1 : -AUTO.last; AUTO.last = AUTO.side; AUTO.tgt = clamp(bz + AUTO.side * 1.95, -2.05, 2.05); } }
    if (!AUTO.car) { AUTO.side = 0; AUTO.tgt = 0; }
  }
  const err = AUTO.tgt - S.lat, k = AUTO.side ? 1.05 : .45; if (!AUTO.side && Math.abs(err) < .06 && Math.abs(S.latV) < .15) return 0;
  return clamp(err * k - S.latV * .46, -1, 1);
}
function carAhead(dist, n) { const M = MAPS[S.map]; if (!M || !M.cars) return; const mid = M.cars.filter(c => c.v > 0 && Math.abs(c.o.position.z) < 1.7); if (mid[n || 0]) mid[n || 0].wx = sim.s.dist + dist; }

/* ---------- Near Miss: free-ride game. Pass traffic close to score, one rewind per run, stop at the gate ---------- */
const GM = { on: false, state: 'idle', cars: [], pops: [], score: 0, mult: 1, best: 0, LEN: 4080 };
try { GM.best = +localStorage.getItem('ignition-best') || 0; } catch (e) {}
const gPop = (txt, col, big) => { GM.pops.push({ txt, col: col || '#f1ece6', t: 0, big }); if (GM.pops.length > 5) GM.pops.shift(); };
const gAdd = p => { p = Math.round(p * .92 * (GM.dbl > 0 ? 2 : 1) * (GM.heat ? 2 : 1) * (GM.dsc || 1)); GM.score += p; return p; };
const RK = { ring: [0x1fe8e4, ''], x2: [0xf2a51d, 'x2'], shield: [0x6aa8ff, 'SHIELD'], nitro: [0xff3a2e, 'NITRO'], rewind: [0xf1ece6, '+1 REWIND'] };
let blinkMat = null;
function gDress(c, type) {
  const D = CARS[type], lz = D.W / 2 - .12; c.bus = type === 'adbus'; c.hl = c.bus ? D.L / 2 - .8 : 2.2; c.hw = .9; /* only the bus is bigger than a car; everything else keeps the forgiving box */ blinkMat = blinkMat || new T.SpriteMaterial({ map: glowTex, color: hot(0xffa018, 2.6), blending: T.AdditiveBlending, depthWrite: false });
  c.bl = { '-1': [], '1': [] };
  for (const s of [-1, 1]) for (const x of [-D.L / 2 - .05, D.L / 2 + .05]) { const sp = new T.Sprite(blinkMat); sp.scale.setScalar(1.05); sp.position.set(x, .8, s * lz); sp.visible = false; c.o.add(sp); c.bl[s].push(sp); }
  c.ug = new T.Mesh(carKit().flat, new T.MeshBasicMaterial({ map: glowTex, color: 0xff2a20, transparent: true, opacity: .6, blending: T.AdditiveBlending, depthWrite: false })); c.ug.rotation.x = -Math.PI / 2; c.ug.scale.set(D.L * 1.8, D.W * 2.6, 1); c.ug.position.y = .03; c.ug.renderOrder = 3; c.ug.visible = false; c.o.add(c.ug);
  return c;
}
function ringsBuild() {
  if (GM.rings) return; GM.rings = []; const geo = new T.TorusGeometry(.92, .075, 8, 36), geo2 = new T.TorusGeometry(1.1, .028, 6, 40);
  for (const k in RK) if (RK[k][1]) RK[k].tex = ctex(256, 96, g => { g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.font = `700 ${RK[k][1].length > 6 ? 40 : RK[k][1].length > 2 ? 54 : 78}px "Barlow Condensed","Arial Narrow",sans-serif`; g.fillText(RK[k][1], 128, 50); });
  for (let i = 0; i < 32; i++) { const o = new T.Group(), mat = new T.MeshBasicMaterial({ color: 0xffffff }), tor = new T.Mesh(geo, mat), out = new T.Mesh(geo2, mat), lab = new T.Sprite(new T.SpriteMaterial({ color: 0xffffff, transparent: true, depthWrite: false })), halo = new T.Sprite(new T.SpriteMaterial({ map: glowTex, color: 0xffffff, transparent: true, opacity: .22, blending: T.AdditiveBlending, depthWrite: false }));
    tor.rotation.y = out.rotation.y = Math.PI / 2; tor.position.y = out.position.y = lab.position.y = halo.position.y = 1.08; lab.scale.set(1.5, .56, 1); halo.scale.setScalar(3.4); o.add(tor, out, lab, halo); o.visible = false; fxg.add(o); GM.rings.push({ o, tor, out, lab, halo, mat, live: false }); }
  GM.sh = new T.Mesh(new T.RingGeometry(1.42, 1.56, 56), new T.MeshBasicMaterial({ color: hot(0x6aa8ff, 1.8), transparent: true, opacity: .8, blending: T.AdditiveBlending, depthWrite: false, side: T.DoubleSide })); GM.sh.rotation.x = -Math.PI / 2; GM.sh.position.y = .05; GM.sh.renderOrder = 4; GM.sh.visible = false; fxg.add(GM.sh);
}
function gRingLine() {
  const base = GM.d0 + GM.nextRing; GM.nextRing += 125 + Math.random() * 95; if (base > GM.d0 + GM.LEN - 380) return;
  const n = 4 + (Math.random() * 3 | 0), a = (Math.random() * 3 | 0) - 1, b = (Math.random() * 3 | 0) - 1, id = ++GM.lineId, pw = id % 3 !== 1, L = GM.lines[id] = { n: 0, got: 0 };
  for (let i = 0; i < n; i++) { const r = GM.rings.find(q => !q.live); if (!r) break; L.n++;
    let kind = 'ring'; if (pw && i === n - 1) { const pool = ['x2', 'nitro']; if ((GM.shield | 0) < (GM.dms || 2)) pool.push('shield', 'shield'); if (GM.rewinds < 3) pool.push('rewind'); kind = GM.rewinds < 1 && Math.random() < .45 ? 'rewind' : pool[Math.random() * pool.length | 0]; }
    r.kind = kind; r.line = id; r.live = true; r.px = 1; r.wx = base + i * 13; r.z = lerp(a, b, sstep(0, 1, i / (n - 1))) * GM.lw; const big = kind !== 'ring';
    r.mat.color.copy(hot(RK[kind][0], big ? 1.9 : 1.5)); r.halo.material.color.set(RK[kind][0]); r.out.visible = big; r.lab.visible = big; if (big) { r.lab.material.map = RK[kind].tex; r.lab.material.needsUpdate = true; } r.o.scale.setScalar(big ? 1.22 : 1); }
}
function gPower(kind) {
  if (kind === 'x2') { GM.dbl = 8; gPop('DOUBLE SCORE  8 S', '#f2a51d', true); } else if (kind === 'shield') { GM.shield = Math.min(GM.dms || 2, (GM.shield | 0) + 1); gPop(GM.shield > 1 ? 'SHIELD x2' : 'SHIELD UP', '#8fc0ff', true); } else if (kind === 'nitro') { GM.nitro = 5; S.flash = .3; gPop('NITRO', '#ff5a4a', true); } else if (kind === 'rewind') { GM.rewinds = Math.min(3, GM.rewinds + 1); gPop(`+1 REWIND  (${GM.rewinds} HELD)`, '#f1ece6', true); }
  sTone('sawtooth', 220, 880, .35, .05, { rev: .5 }); sTone('triangle', 660, 1320, .5, .06, { rev: .7, at: .05 });
}
function updRings(dt) {
  const d = sim.s.dist, run = d - GM.d0; if (GM.state === 'run' && run > GM.nextRing - 320) gRingLine();
  for (const r of GM.rings) { if (!r.live) continue; const T2 = GM.tank; if (T2 && Math.abs(r.wx - T2.x) < 34 && r.z * T2.s > -GM.lw * .5) r.z = -T2.s * GM.lw;
    const x = r.wx - d; r.o.position.set(x, 0, r.z); r.o.visible = x < 300 && x > -2; r.out.rotation.x += dt * 2.4; const pu = 1 + .06 * Math.sin(GM.t * 7 + r.wx); r.tor.scale.setScalar(pu);
    if (GM.state === 'run' && r.px > 0 && x <= 0) { const L = GM.lines[r.line] || { n: 99, got: 0 };
      if (Math.abs(r.z - S.lat) < 1.3) { GM.chain++; GM.ringN++; L.got++; if (GM.chain > 1) GM.mult = Math.min(8, Math.round((GM.mult + .1) * 10) / 10); /* each ring taken in order nudges the multiplier */ const pts = gAdd(25 * Math.min(GM.chain, 8) * GM.mult); GM.combo = Math.max(GM.combo, 3); SFX.ring(GM.chain - 1); r.live = false; r.o.visible = false;
        if (r.kind !== 'ring') gPower(r.kind); else if (GM.chain % 4 === 0 || L.got === L.n) gPop(`RING x${GM.chain}  +${pts}   MULT x${GM.mult.toFixed(1)}`, '#7ff3ef');
        if (L.got === L.n) { const b = gAdd(250 * GM.mult); GM.mult = Math.min(8, GM.mult + 1); GM.combo = 4.5; gPop(`CLEAN LINE  +${b}`, '#1fe8e4', true); } }
      else { if (GM.chain > 3) SFX.down(); GM.chain = 0; } }
    r.px = x; if (x < -3) { r.live = false; r.o.visible = false; } }
  if (GM.state === 'run' && S.brakeKey && +$('speed').value > sim.s.v * 3.6 + 6) uiSpeed(Math.max(100, Math.round(sim.s.v * 3.6))); /* W raises your cruising speed and it stays there; S brings it back down, to no less than 100 */
  if (GM.state === 'run') { GM.dbl = Math.max(0, GM.dbl - dt); GM.nitro = Math.max(0, GM.nitro - dt); if (GM.nitro > 0 && sim.s.v < 57) sim.s.v += 7 * dt; }
  GM.nk += ((GM.nitro > 0 && GM.state === 'run' ? 1 : 0) - GM.nk) * Math.min(1, dt * 3.5);
  GM.sh.visible = !!GM.shield && (GM.state === 'run' || GM.state === 'rewind'); if (GM.sh.visible) { GM.sh.position.z = S.lat; GM.sh.rotation.z += dt * 1.5; GM.sh.material.opacity = .55 + .25 * Math.sin(GM.t * 5); GM.sh.scale.setScalar(1 + .04 * Math.sin(GM.t * 5)); }
}
/* stretches kept clear of traffic: round each slide-under, built or still to come */
function gZone(x) { const zs = [GM.d0 + GM.LEN - 520]; if (GM.ob) zs.push(GM.ob.x); if (GM.obList && GM.obList[0]) zs.push(GM.d0 + GM.obList[0].at); return zs.some(o => x - o > -125 && x - o < 165); }
function gSpawn(c, first) { c.row = false; c.rw = null;
  const ahead = sim.s.dist + (first ? 50 + Math.random() * 230 : 150 + Math.random() * 130); let x = ahead, lane = (Math.random() * 3 | 0) - 1;
  for (let tries = 0; tries < 6; tries++) { const near = GM.cars.filter(o => o !== c && o.live && Math.abs(o.wx - x) < 16); if (near.some(o => o.lane === lane) || near.length >= 2) { x += 18; lane = (Math.random() * 3 | 0) - 1; } else break; }
  if (GM.tank && Math.abs(x - GM.tank.x) < 70) x = GM.tank.x + 80 + Math.random() * 40;
  { const run = x - GM.d0, r = Math.random(); c.kind = first || run < 300 ? 0 : r < (run > 900 ? .18 : 0) ? 2 : r < .2 + Math.min(.4, .1 + run / 6000) ? 1 : 0; }
  if (c.bus) { c.kind = 0; if (c.o.userData.recolor) c.o.userData.recolor(); }
  c.z = lane * GM.lw; c.next = lane; c.sig = 0; c.sw = (1 + Math.random() * 2) * 5.5; c.fl = null; c.o.rotation.set(0, 0, 0); c.o.position.y = 0; c.ug.visible = c.kind > 0; c.ug.material.color.set(c.kind === 2 ? 0xff1a14 : 0xf2a51d); for (const s of [-1, 1]) for (const b of c.bl[s]) b.visible = false;
  c.wx = x; c.lane = lane; c.v = c.bus ? 13 + Math.random() * 4 : c.kind === 2 ? 15 + Math.random() * 6 : 11 + Math.random() * 15; c.live = x < GM.d0 + GM.LEN - 90 && !gZone(x); c.px = 1; c.o.position.z = lane * GM.lw; c.o.visible = c.live;
}
function gameStart() {
  if (S.cinema) exitCinema(); if (S.photo) photo(false); if (S.env !== 'night') envClick('night');
  if (!GM.on) { GM.saved = { speed: +$('speed').value, ride: ctl.ride, pos: camera.position.clone(), tgt: controls ? controls.target.clone() : null }; }
  blowSnap(); uiExplode(0); uiMode('paint'); S.freeze = false; truck('off');
  if (!GM.cars.length) for (let i = 0; i < 72; i++) { const TY = ['sedan', 'race1', 'wedge', 'kaido', 'van', 'race2', 'coupe', 'rally', 'lift', 'race3', 'hatch', 'kei'], ty = i === 2 ? 'adbus' : TY[i % TY.length], spc = ({ kei: [0x7fe0c0, 0xffc21a], rally: [0x2458e6, 0xe02a30], kaido: [0x8a4cff, 0xff6e1c] })[ty], o = makeCar(ty, spc ? spc[(i / TY.length | 0) % 2] : PAINTS[(i * 3 + 1) % PAINTS.length]); fxg.add(o); GM.cars.push(gDress({ o }, ty)); }
  ringsBuild(); GM.rings.forEach(r => { r.live = false; r.o.visible = false; });
  GM.lw = ({ coast: 4.1, forest: 3, rainbow: 3.4, salt: 4.2 })[S.map] || 4.7;
  Object.assign(GM, { on: true, state: 'run', score: 0, mult: 1, combo: 0, near: 0, rewinds: 1, t: 0, d0: sim.s.dist, pops: [], tank: null, nextTank: 1000, safe: 0, newBest: false, bonus: 0, gap: 0, why: '', chain: 0, ringN: 0, dbl: 0, nitro: 0, nk: 0, shield: false, vmax: 0, bestMult: 1, banked: 0, slides: 0, flips: 0, slideCd: 0, trace: [], trT: 0, prevBest: GM.best, drAcc: 0, drTot: 0, drT: 0, drGap: 0, draft: 0, drNow: false, heat: false, heatC: 0, heatT: 0, rv: null, rvDone: false, rival: '', lastPass: null, splits: 0, sec: 0, secScore: 0, grades: [], finDone: false, slidUnder: false, unlocked: '', ob: null, obList: [{ at: 620, kind: 'gantry' }, { at: 1560, kind: 'container' }, { at: 2640, kind: 'gantry' }], slidN: 0, trap: null, trapList: [360, 1290, 2380, 3300], trapN: 0, trapBest: 0, duelOn: false, duel: '', finishKmh: 0, ft: 0, fwide: 0, rows: null, field: 0, nextRing: 170, lineId: 0, lines: {} });
  { const D = DF(); GM.diff = GOPT.diff; GM.dsc = D.score; GM.dcar = D.cars; GM.dhw = D.hw; GM.dms = D.maxShield; GM.rewinds = D.rewinds; GM.shield = D.shield; try { gPop(`${D.label.toUpperCase()}  /  POINTS x${D.score}`, GOPT.diff === 'hard' ? '#e0232b' : GOPT.diff === 'easy' ? '#5cf2a0' : '#f1ece6', true); } catch (e) {} }
  GM.cars.forEach((c, i) => { c.live = false; c.o.visible = false; if (i < 4) gSpawn(c, true); });
  gateBuild(); GATE.stop = GM.d0 + GM.LEN + 122; GATE.g.visible = false;
  ctl.autoBumps = false; ctl.brake = 0; uiSpeed(120); uiRide(true); sim.s.v = Math.max(sim.s.v, 22); S.lat = 0;
  if (controls) { controls.enabled = false; camera.position.set(-6.4, 2.9, 0); controls.target.set(6, .7, 0); }
  SFX.go(); GM.gb = 4; S.forceSlow = false; if (RIVAL.g) { RIVAL.g.visible = false; RIVAL.g.rotation.set(0, 0, 0); RIVAL.g.position.y = 0; } if (controls) { camera.position.set(-6.4, 2.9, 0); controls.target.set(6, .7, 0); camera.lookAt(6, .7, 0); } if (TRAP.g) TRAP.g.visible = false; for (const k2 in OBS.g) OBS.g[k2].visible = false; if (TRK.g) TRK.g.scale.setScalar(1); if ((GM.streak || 0) >= 3) { GM.streak = 0; GM.mult = 2; GM.combo = 6; setTimeout(() => gPop('STREAK BONUS  /  START AT x2', '#f2c21c', true), 400); }
  document.body.classList.add('game'); $('game').setAttribute('aria-pressed', 'true'); dispatchEvent(new Event('resize'));
}
function gameExit() {
  if (!GM.on) return; GM.on = false; GM.state = 'idle'; S.freeze = false; S.forceSlow = false; if (TRK.g) TRK.g.scale.setScalar(1); for (const k2 in OBS.g) OBS.g[k2].visible = false; GM.ob = null; if (TRAP.g) TRAP.g.visible = false; GM.trap = null; if (FINL.g) FINL.g.visible = false; if (RIVAL.g) RIVAL.g.visible = false; GM.rv = null; GM.heat = false; blowSnap(); GM.cars.forEach(c => { c.live = false; c.o.visible = false; }); if (GM.rings) { GM.rings.forEach(r => { r.live = false; r.o.visible = false; }); GM.sh.visible = false; } GM.nk = 0; if (TRK.g) { TRK.phase = 0; TRK.tau = 0; if (TRK.built) truckReact(); TRK.g.visible = false; TRK.g.position.z = 3; TRK.g.rotation.y = 1.12; TRK.yaw0 = 1.12; } if (GATE.g) GATE.g.visible = false; ctl.brake = 0;
  const s = GM.saved; uiSpeed(s.speed); uiRide(s.ride); ctl.autoBumps = false; if (controls) { controls.enabled = true; camera.position.copy(s.pos); if (s.tgt) controls.target.copy(s.tgt); }
  document.body.classList.remove('game'); $('game').setAttribute('aria-pressed', 'false'); dispatchEvent(new Event('resize'));
}
function gameCrash(why, big) {
  if (GM.state !== 'run' || GM.safe > 0) return; GM.state = 'crash'; GM.why = why; GM.ct = 0; GM.keep = { mult: GM.mult, heat: GM.heat, heatC: GM.heatC, chain: GM.chain, score: GM.score }; GM.mult = 1; GM.heat = false; GM.heatC = 0; S.freeze = true; items.forEach(i => i.o.position.copy(i.rest)); blowPrep(true); BL.target = 1; S.shake = 1.4; S.flash = 1; blowBurst(); if (big) SFX.boom(); else SFX.burst();
  if (why === 'gate') GM.rewinds = 0; if (why === 'tanker') { TRK.phase = 5; TRK.tau = .0001; TRK.tau0 = 0; }
}
function gameRewind() { if (GM.state !== 'crash' || GM.rewinds < 1) return; GM.rewinds--; GM.state = 'rewind'; GM.rw = 0; BL.target = 0; SFX.rewind(1.2); hist.length = 0; kPts.length = 0; }
function gradeSection(len, quiet) { const pts = (GM.score - GM.secScore) / (len / 1000), gr = pts >= 150000 ? 'S' : pts >= 60000 ? 'A' : pts >= 20000 ? 'B' : 'C'; GM.grades.push(gr); GM.secScore = GM.score; if (!quiet) { gPop(`KM ${GM.grades.length}  /  GRADE ${gr}`, gr === 'S' ? '#f2c21c' : gr === 'A' ? '#5cf2a0' : '#f1ece6', gr === 'S'); sTone('triangle', gr === 'S' ? 1320 : gr === 'A' ? 990 : 660, 0, .18, .06, { rev: .5 }); } }
function gameOver(done) { GM.state = 'over'; GM.done = done; GM.heat = false; if (!done) uiSpeed(0); { const part = (sim.s.dist - GM.d0) - GM.grades.length * 1000; if (part > 300) gradeSection(part, true); } GM.streak = done ? (GM.streak || 0) + 1 : 0; try { const tier = medalTier(GM.score); if (tier > (+localStorage.getItem('ignition-tier') || 0)) { localStorage.setItem('ignition-tier', String(tier)); GM.unlocked = tier >= 4 ? 'PEARL LIVERY UNLOCKED' : tier >= 3 ? 'MIDNIGHT GOLD LIVERY UNLOCKED' : ''; } else GM.unlocked = ''; } catch (e) {} if (done) SFX.fanfare(); else SFX.fail(); if (GM.score > GM.best) SFX.best(); if (GM.score > GM.best) { GM.best = Math.round(GM.score); GM.newBest = true; try { localStorage.setItem('ignition-best', String(GM.best)); } catch (e) {} } }
/* ---------- the rival: one other rider, met a kilometre in, who weaves across your line. Getting past is the biggest single score in a run ---------- */
const RIVAL = { g: null, name: 'KAGE' };
function rivalBuild() { if (RIVAL.g) return; const g = RIVAL.g = new T.Group(), dark = new T.MeshStandardMaterial({ color: 0x15121f, roughness: .35, metalness: .7 }), body = new T.MeshPhysicalMaterial({ color: 0x2a1466, roughness: .3, metalness: .6, clearcoat: 1 }), glow = new T.MeshBasicMaterial({ color: hot(0xd04cff, 2.4) }), tyre = new T.MeshStandardMaterial({ color: 0x0b0b0d, roughness: .85 });
  const add = (geo, mat, x, y, z, rx, ry, rz) => { const m = new T.Mesh(geo, mat); m.position.set(x, y, z || 0); m.rotation.set(rx || 0, ry || 0, rz || 0); g.add(m); return m; };
  for (const x of [-.78, .8]) { add(new T.TorusGeometry(.3, .1, 10, 28), tyre, x, .4, 0); add(new T.TorusGeometry(.2, .018, 6, 28), glow, x, .4, .1); add(new T.TorusGeometry(.2, .018, 6, 28), glow, x, .4, -.1); add(new T.CylinderGeometry(.19, .19, .16, 20), dark, x, .4, 0, Math.PI / 2); }
  add(new T.BoxGeometry(1.25, .3, .36), body, 0, .66, 0, 0, 0, .05); add(new T.BoxGeometry(.62, .34, .4), body, .62, .78, 0, 0, 0, -.5); add(new T.BoxGeometry(.6, .18, .3), body, -.62, .86, 0, 0, 0, .28); add(new T.BoxGeometry(.7, .26, .3), dark, -.05, .46, 0); add(new T.BoxGeometry(.5, .2, .02), new T.MeshPhysicalMaterial({ color: 0x1a1030, roughness: .1, transmission: .5, transparent: true, opacity: .6 }), .78, 1.0, 0, 0, 0, -1.0);
  /* rider: tucked torso, helmet with a lit visor band, arms to the bars */
  add(new T.CapsuleGeometry(.17, .42, 6, 12), dark, -.12, 1.08, 0, 0, 0, -1.05); add(new T.SphereGeometry(.15, 18, 14), dark, .22, 1.3, 0); add(new T.BoxGeometry(.05, .05, .24), glow, .35, 1.31, 0); for (const z of [-.2, .2]) { add(new T.CapsuleGeometry(.05, .4, 4, 8), dark, .22, 1.02, z, 0, 0, -1.25); add(new T.CapsuleGeometry(.065, .38, 4, 8), dark, -.2, .72, z * 1.1, 0, 0, -.5); }
  add(new T.BoxGeometry(.04, .07, .26), glow, -.93, .9, 0); add(new T.BoxGeometry(.06, .06, .14), new T.MeshBasicMaterial({ color: hot(0xffffff, 2.2) }), .98, .8, 0);
  /* light trail and a pool of colour on the road */
  { const tm = new T.Mesh(new T.PlaneGeometry(9, .34), new T.MeshBasicMaterial({ map: ctex(128, 8, (q, w, h) => { const gr = q.createLinearGradient(0, 0, w, 0); gr.addColorStop(0, 'rgba(208,76,255,0)'); gr.addColorStop(1, 'rgba(208,76,255,1)'); q.fillStyle = gr; q.fillRect(0, 0, w, h); }), color: hot(0xffffff, 1.6), transparent: true, blending: T.AdditiveBlending, depthWrite: false, side: T.DoubleSide })); tm.position.set(-5.4, .86, 0); g.add(tm); const pool = new T.Mesh(new T.PlaneGeometry(4.4, 2.6), new T.MeshBasicMaterial({ map: glowTex, color: 0xd04cff, transparent: true, opacity: .4, blending: T.AdditiveBlending, depthWrite: false })); pool.rotation.x = -Math.PI / 2; pool.position.y = .03; g.add(pool); }
  g.traverse(o => { if (o.isMesh) o.castShadow = false; }); g.visible = false; fxg.add(g); BENDS.dirty = true; }
function updRival(dt, sdt, d, v, run, left) {
  if (GM.state === 'run' && !GM.rv && !GM.rvDone && run > 1000 && left > 900) { rivalBuild(); const ln = (Math.random() * 3 | 0) - 1; GM.rv = { wx: d + 120, lane: ln, z: ln * GM.lw, v: Math.max(18, v - 9), sw: 1.4, px: 120, mode: 'lead', roll: 0 }; gPop(`RIVAL AHEAD  /  ${RIVAL.name}`, '#d04cff', true); sTone('sawtooth', 110, 330, .5, .06, { rev: .5 }); sTone('square', 880, 0, .08, .03, { at: .1 }); sTone('square', 880, 0, .08, .03, { at: .25 }); }
  const R2 = GM.rv; if (!R2) return; if (GM.state === 'crash' || GM.state === 'over') R2.wx = d + (R2.hold == null ? (R2.hold = R2.wx - d) : R2.hold); else R2.hold = null; const rel = R2.wx - d;
  if (R2.mode === 'ko') { R2.ko += dt; R2.v = Math.max(0, R2.v - 26 * sdt); R2.wx += R2.v * sdt; R2.z += R2.kz * 6 * sdt * Math.max(0, 1 - R2.ko); RIVAL.g.visible = R2.wx - d > -40; RIVAL.g.position.set(R2.wx - d, 0, R2.z); RIVAL.g.rotation.y += 10 * sdt * R2.kz * Math.max(.15, 1 - R2.ko * .6); RIVAL.g.rotation.x = 1.35 * Math.min(1, R2.ko * 2.2) * R2.kz; if (Math.random() < sdt * 30) sNoise('highpass', 5000 + Math.random() * 3000, 0, .012, .04, { pan: clamp((R2.z - S.lat) / 5, -1, 1) }); if (R2.ko > 2.2 || R2.wx - d < -40) { GM.rv = null; GM.rvDone = true; RIVAL.g.visible = false; RIVAL.g.rotation.set(0, 0, 0); } return; }
  if (GM.state === 'run' && PS.a > .5 && (R2.mode === 'lead' || R2.mode === 'duel') && Math.abs(rel) < 3.2 && Math.abs(R2.z - S.lat) < 2.0) { /* a power slide into him takes him out */ const pts = gAdd(6000); GM.mult = Math.min(8, GM.mult + 2); GM.combo = 4.5; GM.rival = 'knocked out'; if (R2.mode === 'duel') GM.duel = 'won'; R2.mode = 'ko'; R2.ko = 0; R2.kz = Math.sign(R2.z - S.lat) || -(PS.dir || 1); S.flash = .7; S.shake = 1.1; gPop(`${RIVAL.name} KNOCKED OUT  +${pts}`, '#d04cff', true); SFX.burst && SFX.burst(); sTone('sine', 150, 40, .4, .3, { raw: true }); SFX.best && SFX.best(); return; }
  if (GM.state === 'run') {
    if (R2.mode === 'duel' && GM.rows) { const row = GM.rows.find(q => q.c && q.c.live && q.c.rw === q && q.c.wx > R2.wx - 4); if (row && R2.lane !== row.gap) R2.lane = row.gap; }
    if (R2.bumpT > 0) R2.bumpT -= dt;
    let vT; if (R2.mode === 'duel') vT = 40.5 + 1.5 * Math.sin(GM.t * 1.7); /* a steady 150 km/h: flat out you reel him in over the sprint, at cruise he is gone */ else if (R2.mode === 'lead') { vT = rel > 45 ? v - 9 : rel > 14 ? v - 3.6 : v - 1.7; if (left < 400) { R2.mode = 'flee'; GM.rival = 'escaped'; gPop(`${RIVAL.name} GOT AWAY`, '#d04cff'); } } else if (R2.mode === 'flee') vT = v + 22; else vT = v - 16;
    R2.v += (Math.max(16, vT) - R2.v) * Math.min(1, sdt * 2.2); R2.wx += R2.v * sdt;
    /* weaving: mostly onto your line, never into a car, a tanker or the same lane twice in a row */
    R2.sw -= sdt; const busy = ln => GM.cars.some(c => c.live && !c.fl && (c.lane === ln || c.next === ln) && c.wx - R2.wx > -7 && c.wx - R2.wx < 22) || (GM.tank && !GM.tank.fin && GM.tank.x - R2.wx > -12 && GM.tank.x - R2.wx < 170 && ln * GM.tank.s >= 0);
    /* a tanker ahead: straight to the open lane, across two if he has to, and stay there until he is by */
    if (GM.tank && !GM.tank.fin && R2.mode !== 'gone') { const tg = GM.tank.x - R2.wx; if (tg > -12 && tg < 170) { const free = -GM.tank.s; if (R2.lane !== free) { R2.lane = free; sTone('square', 1700, 0, .04, .012); } R2.sw = Math.max(R2.sw, .8); R2.dodge = true; } else R2.dodge = false; } else R2.dodge = false;
    if (R2.mode === 'lead' && !R2.dodge && (R2.sw <= 0 || busy(R2.lane))) { const pl = clamp(Math.round(S.lat / GM.lw), -1, 1), opts = [-1, 0, 1].filter(ln => ln !== R2.lane && Math.abs(ln - R2.lane) === 1 && !busy(ln)); let nl = R2.lane; if (opts.length) nl = rel < 70 && Math.random() < .65 && opts.includes(R2.lane + Math.sign(pl - R2.lane)) ? R2.lane + Math.sign(pl - R2.lane) : opts[Math.random() * opts.length | 0]; if (nl !== R2.lane) { R2.lane = nl; sTone('square', 1700, 0, .04, .012); } R2.sw = (rel < 22 ? 1.5 : 1.0) + Math.random() * .9; }
    { const ox = GM.ob ? GM.ob.x : GM.tank && GM.tank.fin ? GM.tank.x : null, gp = ox == null ? 99 : ox - R2.wx, want = gp < 42 && gp > -8 ? 1 : 0; R2.sl = (R2.sl || 0) + (want - (R2.sl || 0)) * (1 - Math.exp(-sdt * (want ? 9 : 5))); if (want && !R2.slOn) { R2.slOn = true; R2.slDir = Math.random() < .5 ? 1 : -1; if (Math.abs(rel) < 90) sNoise('bandpass', 2300, 1100, .9, .05, { q: 5, pan: clamp((R2.z - S.lat) / 5, -1, 1) }); } else if (!want) R2.slOn = false; if (want) R2.sw = Math.max(R2.sw, .6); }
    const z0 = R2.z; R2.z += (R2.lane * GM.lw - R2.z) * (1 - Math.exp(-sdt * (R2.dodge ? 4.6 : 2.8))); R2.roll += (clamp((R2.z - z0) / Math.max(sdt, 1e-3) * .09, -.5, .5) - R2.roll) * Math.min(1, sdt * 8);
    if (R2.mode === 'duel' && Math.abs(rel) < 1.9 && Math.abs(R2.z - S.lat) < .8) { /* in the sprint you share one open lane: contact is a shove, not a crash */ if (!(R2.bumpT > 0)) { S.shake = Math.max(S.shake, .6); gPop('TRADING PAINT', '#d04cff'); sNoise('bandpass', 1800, 700, .18, .12, { q: 3 }); } R2.bumpT = .8; } else if (Math.abs(rel) < 1.4 && Math.abs(R2.z - S.lat) < .6 && R2.mode !== 'gone' && R2.mode !== 'duel') { if (GM.shield) { GM.shield = Math.max(0, (GM.shield | 0) - 1); GM.safe = 1.2; R2.wx += 6; S.shake = .9; S.flash = .5; SFX.burst(); gPop('SHIELD BROKEN', '#8fc0ff', true); } else gameCrash('rival', true); }
    else if (R2.mode === 'lead' && R2.px > 0 && rel <= 0) { const pts = gAdd(5000); GM.mult = Math.min(8, GM.mult + 2); GM.combo = 4.5; GM.rival = 'passed'; R2.mode = 'gone'; S.flash = .5; gPop(`${RIVAL.name} PASSED  +${pts}`, '#d04cff', true); SFX.best && SFX.best(); }
    R2.px = rel; if ((R2.mode === 'gone' && rel < -40) || (R2.mode === 'flee' && rel > 170)) { GM.rv = null; GM.rvDone = true; RIVAL.g.visible = false; return; } }
  RIVAL.g.visible = rel < 320 && rel > -42; RIVAL.g.position.set(rel, 0, R2.z); RIVAL.g.rotation.x = R2.roll + (R2.sl || 0) * .5 * (R2.slDir || 1); RIVAL.g.rotation.y = -R2.roll * .3 + (R2.sl || 0) * .95 * (R2.slDir || 1); RIVAL.g.position.y = -(R2.sl || 0) * .12;
}
/* ---------- heat: hold a x5 chain for three seconds and everything pays double, with more traffic to thread. Drop under x4 or crash and it is gone ---------- */
function updHeat(dt) {
  if (GM.state !== 'run') return; GM.heatC = GM.mult >= 4 ? Math.min(2, GM.heatC + dt) : Math.max(0, GM.heatC - dt * 2);
  if (!GM.heat && GM.heatC >= 2) { GM.heat = true; S.flash = .45; gPop('HEAT  /  ALL SCORE x2', '#ff8a14', true); sTone('sawtooth', 220, 1320, .7, .06, { rev: .6 }); sTone('triangle', 660, 1980, .6, .05, { rev: .7, at: .1 }); }
  else if (GM.heat && GM.mult < 3) { GM.heat = false; GM.heatC = 0; gPop('HEAT LOST', 'rgba(255,138,20,.8)'); SFX.down && SFX.down(); }
  if (GM.heat) { GM.heatT += dt; S.shake = Math.max(S.shake, .1 + .06 * Math.max(0, Math.sin(GM.t * 13))); }
}
const medalTier = s => s >= 750000 ? 4 : s >= 400000 ? 3 : s >= 150000 ? 2 : s >= 40000 ? 1 : 0;
/* liveries: earned by medals, kept between visits, shown on the bike everywhere */
const LIV = { list: [['CRIMSON', 0xb30a10, 0x8e0a10, 0, ''], ['MIDNIGHT GOLD', 0x15161b, 0x0b0b0e, 3, 'GOLD'], ['PEARL', 0xe2e7ee, 0xb4bcc8, 4, 'PLATINUM']], i: 0 };
function liveryTier() { try { return +localStorage.getItem('ignition-tier') || 0; } catch (e) { return 0; } }
function setLivery(i, save) { const L2 = LIV.list[i]; if (!L2 || liveryTier() < L2[3]) return false; LIV.i = i; const seen = new Set(); for (const m of app.meshes) { const mt = m.userData.mat || m.material; if (!mt || seen.has(mt)) continue; seen.add(mt); if (mt.name === 'paint') mt.color.setHex(L2[1]); else if (mt.name === 'paintDark') mt.color.setHex(L2[2]); } if (save) try { localStorage.setItem('ignition-livery', String(i)); } catch (e) {} return true; }
try { const li = +localStorage.getItem('ignition-livery') || 0; if (li) setTimeout(() => setLivery(li), 300); } catch (e) {}
const medalOf = s => s >= 750000 ? ['PLATINUM', '#9ff3ff'] : s >= 400000 ? ['GOLD', '#f2c21c'] : s >= 150000 ? ['SILVER', '#cfd6dc'] : s >= 40000 ? ['BRONZE', '#d08a4a'] : null;
/* ---------- low obstacles: two more things across every lane that can only be passed sliding. A sign gantry that has come down, and a container hanging off a crane ---------- */
const OBS = { g: {}, name: { gantry: 'FALLEN GANTRY', container: 'CRANE LOAD' } };
function obsBuild(kind) { if (OBS.g[kind]) return OBS.g[kind]; const g = OBS.g[kind] = new T.Group(), steel = new T.MeshStandardMaterial({ color: 0x23262c, roughness: .55, metalness: .7 }), add = (geo, mat, x, y, z, rx, ry, rz) => { const m = new T.Mesh(geo, mat); m.position.set(x, y, z); m.rotation.set(rx || 0, ry || 0, rz || 0); g.add(m); return m; };
  const stripe = ctex(512, 64, (q, w, h) => { q.fillStyle = '#f2b21c'; q.fillRect(0, 0, w, h); q.fillStyle = '#0a0a0a'; for (let x = -h; x < w; x += 64) { q.beginPath(); q.moveTo(x, h); q.lineTo(x + 32, 0); q.lineTo(x + 64, 0); q.lineTo(x + 32, h); q.closePath(); q.fill(); } }), hz = new T.MeshBasicMaterial({ map: stripe, color: hot(0xffffff, 1.25) });
  if (kind === 'gantry') { /* the beam lies across the road on its bent legs, its sign still half lit */
    const beam = new T.Group(); beam.position.y = 2.15; beam.rotation.x = .05; g.add(beam); const ba = (geo, mat, x, y, z, ry) => { const m = new T.Mesh(geo, mat); m.position.set(x, y, z); if (ry) m.rotation.y = ry; beam.add(m); return m; };
    ba(new T.BoxGeometry(.55, 1.0, 17.4), steel, 0, 0, 0); for (let z = -8; z <= 8; z += 2) ba(new T.BoxGeometry(.6, 1.04, .09), steel, 0, 0, z);
    const sign = ctex(2048, 160, (q, w, h) => { q.fillStyle = '#0a2a18'; q.fillRect(0, 0, w, h); q.strokeStyle = '#d8ffe8'; q.lineWidth = 6; q.strokeRect(8, 8, w - 16, h - 16); q.fillStyle = '#eafff2'; q.textBaseline = 'middle'; q.font = '700 96px "Hiragino Sans","Yu Gothic","Noto Sans CJK JP","Noto Sans JP",sans-serif'; q.fillText('湾岸線  出口 14', 60, h / 2 + 4); q.font = '700 84px "Barlow Condensed","Arial Narrow",sans-serif'; q.textAlign = 'right'; q.fillText('BAYSHORE  /  CENTRAL LOOP  2 KM', w - 60, h / 2 + 6); q.fillStyle = 'rgba(0,0,0,.72)'; q.fillRect(w * .52, 0, w * .2, h); });
    OBS.sign = ba(new T.PlaneGeometry(13.6, 1.06), new T.MeshBasicMaterial({ map: sign, color: hot(0xffffff, 1.3) }), -.29, .1, 0, -Math.PI / 2); ba(new T.PlaneGeometry(17.4, .22), hz, -.285, -.48, 0, -Math.PI / 2);
    OBS.tube = ba(new T.BoxGeometry(.06, .06, 16.6), new T.MeshBasicMaterial({ color: hot(0xff2d6f, 2.2) }), -.3, -.62, 0);
    for (const s of [-1, 1]) { add(new T.BoxGeometry(.4, 2.6, .4), steel, .3, 1.2, s * 8.6, 0, 0, s * .22); add(new T.BoxGeometry(.9, .2, .9), steel, .1, .1, s * 8.9); const lamp = add(new T.SphereGeometry(.16, 10, 8), new T.MeshBasicMaterial({ color: hot(0xff8a14, 2.4) }), -.3, 2.9, s * 7.4); (OBS.lamps = OBS.lamps || []).push(lamp); } }
  else { /* a forty-foot box on four cables, swinging a little, lit along its lower edge */
    const box = OBS.box = new T.Group(); box.position.y = 3.0; g.add(box); const tx = ctex(1024, 256, (q, w, h) => { q.fillStyle = '#1c6f86'; q.fillRect(0, 0, w, h); for (let x = 0; x < w; x += 22) { q.fillStyle = 'rgba(0,0,0,.2)'; q.fillRect(x, 0, 9, h); q.fillStyle = 'rgba(255,255,255,.07)'; q.fillRect(x + 9, 0, 3, h); } q.fillStyle = 'rgba(233,244,246,.8)'; q.font = '700 96px "Barlow Condensed","Arial Narrow",sans-serif'; q.textBaseline = 'middle'; q.fillText('NTK', 56, h / 2 + 6); q.textAlign = 'right'; q.font = '500 30px "IBM Plex Mono",monospace'; q.fillStyle = 'rgba(233,244,246,.6)'; q.fillText('884 201 7', w - 50, h / 2 - 16); q.fillText('45G1', w - 50, h / 2 + 24); }) /* one short mark and a small serial, nothing that fights the warning text */, side = new T.MeshStandardMaterial({ map: tx, roughness: .6, metalness: .35 }), cm = new T.MeshStandardMaterial({ color: 0x17566a, roughness: .6, metalness: .35 });
    const body = new T.Mesh(new T.BoxGeometry(2.5, 2.6, 12.2), [side, side, cm, cm, cm, cm]); box.add(body); for (const s of [-1, 1]) { const st2 = new T.Mesh(new T.PlaneGeometry(12.2, .2), hz); st2.rotation.y = -Math.PI / 2; st2.position.set(-1.26, -1.18, 0); box.add(st2); const ug = new T.Mesh(new T.BoxGeometry(.05, .05, 11.8), new T.MeshBasicMaterial({ color: hot(0x19e3ff, 2.2) })); ug.position.set(s * 1.2, -1.33, 0); box.add(ug); for (const z of [-5.7, 5.7]) { const cab = new T.Mesh(new T.CylinderGeometry(.03, .03, 12, 5), steel); cab.position.set(s * 1.1, 7.3, z * .96); cab.rotation.z = s * .03; box.add(cab); const bc = new T.Mesh(new T.SphereGeometry(.14, 8, 6), new T.MeshBasicMaterial({ color: hot(0xff8a14, 2.4) })); bc.position.set(s * 1.25, -1.2, z); box.add(bc); (OBS.lamps2 = OBS.lamps2 || []).push(bc); } }
    const pool = new T.Mesh(new T.PlaneGeometry(7, 15), new T.MeshBasicMaterial({ map: glowTex, color: 0x19e3ff, transparent: true, opacity: .32, blending: T.AdditiveBlending, depthWrite: false })); pool.rotation.x = -Math.PI / 2; pool.position.y = .03; g.add(pool); }
  g.visible = false; fxg.add(g); BENDS.dirty = true; return g; }
function updObs(dt, d, run) {
  if (GM.state === 'run' && !GM.ob && GM.obList.length && run > GM.obList[0].at - 330) { const o = GM.obList.shift(); obsBuild(o.kind); GM.ob = { x: GM.d0 + o.at, kind: o.kind, passed: false, cd: false }; SFX.beep && SFX.beep(660, .12); }
  const O = GM.ob; if (!O) return; const g = OBS.g[O.kind], rel = O.x - d; g.visible = rel < 330 && rel > -40; g.position.set(rel, 0, 0);
  if (O.kind === 'container' && OBS.box) { OBS.box.rotation.x = .035 * Math.sin(GM.t * 1.3); OBS.box.position.z = .25 * Math.sin(GM.t * 1.3); for (const l of OBS.lamps2 || []) l.visible = (GM.t * 2.4 % 1) < .5; } else if (O.kind === 'gantry') { if (OBS.tube) OBS.tube.visible = Math.sin(GM.t * 31) + Math.sin(GM.t * 7.3) > -.6; for (const l of OBS.lamps || []) l.visible = (GM.t * 2.4 % 1) < .5; }
  if (rel < 140 && rel > 0 && !O.cd) { O.cd = true; GM.slideCd = 0; }
  if (GM.state === 'run' && Math.abs(rel) < 1.6 && PS.a < .2) { if (GM.shield) { GM.shield = Math.max(0, (GM.shield | 0) - 1); GM.safe = 1.2; S.shake = .9; S.flash = .5; SFX.burst(); gPop('SHIELD BROKEN', '#8fc0ff', true); O.passed = true; } else gameCrash('obstacle', true); }
  if (!O.passed && rel < -3 && GM.state === 'run') { O.passed = true; const pts = gAdd(2000); GM.slidN = (GM.slidN || 0) + 1; S.flash = .5; S.shake = Math.max(S.shake, .6); gPop(`SLID UNDER  +${pts}`, '#19e3ff', true); sTone('triangle', 660, 1980, .4, .07, { rev: .6 }); }
  if (rel < -40) { g.visible = false; GM.ob = null; }
}
/* ---------- game sound: options, the cues that tell you things before you see them, and a band that reacts ---------- */
const GOPT = { music: 'adaptive', set: 'arcade', sets: { arcade: { k: 1.3, kn: 1.15, cut: 0, rev: 0, soft: false, label: 'Arcade' }, cinematic: { k: 1.05, kn: 1.2, cut: 2600, rev: .35, soft: true, label: 'Cinematic' }, minimal: { k: .5, kn: .6, cut: 3400, rev: .1, soft: true, label: 'Minimal' } }, musics: { adaptive: 'Adaptive', full: 'Full band', off: 'Off' } };
/* three difficulty levels: traffic density, how wide a car's hit box is, what you start with, and what your points are worth */
const DIFF = { easy: { label: 'Easy', cars: .6, hw: .72, rewinds: 2, shield: 1, score: .7, maxShield: 2 }, normal: { label: 'Normal', cars: 1, hw: .9, rewinds: 1, shield: 0, score: 1, maxShield: 2 }, hard: { label: 'Hard', cars: 1.45, hw: 1.02, rewinds: 0, shield: 0, score: 1.5, maxShield: 1 } }; GOPT.diff = 'normal'; const DF = () => DIFF[GOPT.diff] || DIFF.normal;
try { const d0 = localStorage.getItem('ignition-diff'); if (d0 && DIFF[d0]) GOPT.diff = d0; } catch (e) {}
try { const s0 = localStorage.getItem('ignition-sndset'), m0 = localStorage.getItem('ignition-gmusic'); if (s0 && GOPT.sets[s0]) GOPT.set = s0; if (m0 && GOPT.musics[m0]) GOPT.music = m0; } catch (e) {}
GSET = { on: () => GM.on, get k() { return GOPT.sets[GOPT.set].k; }, get kn() { return GOPT.sets[GOPT.set].kn; }, get cut() { return GOPT.sets[GOPT.set].cut; }, get rev() { return GOPT.sets[GOPT.set].rev; }, get soft() { return GOPT.sets[GOPT.set].soft; } };
const GS = { lastMult: 1, obKey: '', heatT: 0, rvT: 0, was: '' };
/* a pentatonic ladder, so every reward lands in the key of the music */
const gNote = n => 220 * Math.pow(2, [0, 3, 5, 7, 10, 12, 15, 17, 19, 22, 24][clamp(n | 0, 0, 10)] / 12);
function updGameSound(dt) {
  if (!GM.on || !A.on) return; const v = sim.s.v, d = sim.s.dist;
  /* the chain climbing a whole step is heard as a rising pair of notes */
  { const mi = Math.floor(GM.mult); if (GM.state === 'run' && mi > GS.lastMult) { sTone('triangle', gNote(mi), 0, .16, .07, { rev: .4 }); sTone('triangle', gNote(mi + 2), 0, .22, .06, { rev: .5, at: .09 }); } GS.lastMult = mi; }
  /* a slide ahead: a riser timed to arrive when you do, a heartbeat under it, then air and a drop as you go through */
  { const tgt = GM.state !== 'run' ? null : GM.ob && !GM.ob.passed ? GM.ob : GM.tank && GM.tank.fin && !GM.tank.passed ? GM.tank : null, key = tgt ? String(tgt.x) : '';
    if (tgt && key !== GS.obKey && tgt.x - d < 320 && tgt.x - d > 40) { GS.obKey = key; const dur = clamp((tgt.x - d) / Math.max(v, 12), 1.2, 9); sTone('sawtooth', 70, 520, dur, .05, { cut: 1100, rev: .5, attack: dur * .5 }); sNoise('bandpass', 400, 5200, dur, .035, { q: 3, attack: dur * .7, rev: .3 }); for (let b = 0; b * .52 < dur; b++) { sTone('sine', 62, 40, .16, .16, { at: b * .52, raw: true }); sTone('sine', 58, 38, .14, .1, { at: b * .52 + .17, raw: true }); } }
    if (GS.passN !== (GM.slidN || 0)) { if ((GM.slidN || 0) > (GS.passN || 0)) { sNoise('bandpass', 5200, 260, .55, .16, { q: 1.4, rev: .5 }); sTone('sine', 190, 42, .5, .22, { raw: true }); sTone('triangle', gNote(5), 0, .3, .06, { at: .12, rev: .6 }); sTone('triangle', gNote(8), 0, .45, .06, { at: .22, rev: .7 }); } GS.passN = GM.slidN || 0; } }
  /* heat has a pulse of its own: bright sixteenths, left and right */
  if (GM.heat && GM.state === 'run') { GS.heatT -= dt; if (GS.heatT <= 0) { GS.heatT = .17; GS.hp = !GS.hp; sNoise('highpass', 8200, 0, .035, .03, { pan: GS.hp ? .6 : -.6 }); if (Math.random() < .25) sTone('sine', gNote(8 + (Math.random() * 3 | 0)), 0, .09, .018, { pan: GS.hp ? -.5 : .5, rev: .6 }); } }
  /* the rival is heard before he is close: a thin two-stroke buzz, panned to his lane, louder and higher as the gap shuts */
  if (GM.rv && GM.state === 'run') { const rel = GM.rv.wx - d; GS.rvT -= dt; if (GS.rvT <= 0 && rel < 70 && rel > -25) { const near = 1 - clamp(Math.abs(rel) / 70, 0, 1); GS.rvT = .11; sTone('sawtooth', 150 + 130 * near + (GM.rv.mode === 'flee' ? 90 : 0), 0, .1, .012 + .03 * near, { cut: 1500 + 1500 * near, pan: clamp((GM.rv.z - S.lat) / 5, -1, 1) }); } }
  /* the end of a run: one phrase per medal class, longer and higher the better you did */
  if (GM.state === 'over' && GS.was !== 'over') { const tier = medalTier(GM.score); for (let i = 0; i <= tier + 1; i++) sTone('triangle', gNote(2 + i * 2 - (GM.done ? 0 : 1)), 0, .5, .06, { at: .5 + i * .14, rev: .7 }); if (tier >= 3) sTone('sine', gNote(10) * 2, 0, .9, .035, { at: .6 + (tier + 2) * .14, rev: .9 }); }
  GS.was = GM.state;
}
/* ---------- speed traps: three camera gantries a run. They pay on how fast you cross, which is the one good reason to hold the throttle open in traffic ---------- */
const TRAP = { g: null };
function trapBuild() { if (TRAP.g) return; const g = TRAP.g = new T.Group(), steel = new T.MeshStandardMaterial({ color: 0x1c1f24, roughness: .5, metalness: .7 }), add = (geo, mat, x, y, z) => { const m = new T.Mesh(geo, mat); m.position.set(x, y, z); g.add(m); return m; };
  add(new T.BoxGeometry(.3, .3, 16.4), steel, 0, 5.6, 0); for (const s of [-1, 1]) { add(new T.BoxGeometry(.3, 5.6, .3), steel, 0, 2.8, s * 8.1); TRAP['cam' + s] = add(new T.BoxGeometry(.5, .3, .34), steel, -.2, 5.2, s * 3.2); (TRAP.strobes = TRAP.strobes || []).push(add(new T.SphereGeometry(.2, 10, 8), new T.MeshBasicMaterial({ color: hot(0xffffff, 3) }), -.5, 5.2, s * 3.2)); }
  const tx = ctex(1024, 128, (q, w, h) => { q.fillStyle = '#04080c'; q.fillRect(0, 0, w, h); q.fillStyle = '#19e3ff'; q.textBaseline = 'middle'; q.font = '700 78px "Hiragino Sans","Yu Gothic","Noto Sans CJK JP","Noto Sans JP",sans-serif'; q.fillText('速度測定', 30, h / 2 + 4); q.textAlign = 'right'; q.font = '700 84px "Barlow Condensed","Arial Narrow",sans-serif'; q.fillText('SPEED TRAP', w - 30, h / 2 + 6); });
  const sg = add(new T.PlaneGeometry(7.4, .92), new T.MeshBasicMaterial({ map: tx, color: hot(0xffffff, 1.4) }), -.17, 5.6, 0); sg.rotation.y = -Math.PI / 2;
  for (const y of [.14]) add(new T.BoxGeometry(.05, .05, 15.4), new T.MeshBasicMaterial({ color: hot(0x19e3ff, 2.4) }), 0, y, 0); const pool = new T.Mesh(new T.PlaneGeometry(2.4, 15.4), new T.MeshBasicMaterial({ map: glowTex, color: 0x19e3ff, transparent: true, opacity: .5, blending: T.AdditiveBlending, depthWrite: false })); pool.rotation.x = -Math.PI / 2; pool.position.y = .04; g.add(pool);
  g.visible = false; fxg.add(g); BENDS.dirty = true; }
function updTraps(dt, d, run, kmh) {
  if (GM.state === 'run' && !GM.trap && GM.trapList.length && run > GM.trapList[0] - 300) { trapBuild(); GM.trap = { x: GM.d0 + GM.trapList.shift(), px: 1 }; gPop('SPEED TRAP AHEAD  /  FASTER PAYS MORE', '#19e3ff'); }
  const Tp = GM.trap; if (!Tp) return; const rel = Tp.x - d; TRAP.g.visible = rel < 320 && rel > -30; TRAP.g.position.set(rel, 0, 0); for (const s of TRAP.strobes || []) s.visible = (Tp.fl || 0) > 0; if (Tp.fl > 0) Tp.fl -= dt;
  if (GM.state === 'run' && Tp.px > 0 && rel <= 0) { const sp = Math.round(kmh), pts = gAdd(Math.max(0, sp - 90) * 14); GM.trapN = (GM.trapN || 0) + 1; GM.trapBest = Math.max(GM.trapBest || 0, sp); Tp.fl = .18; S.flash = Math.max(S.flash, .3); gPop(`SPEED TRAP  ${sp} KM/H  +${pts}`, sp >= 180 ? '#f2c21c' : '#19e3ff', sp >= 180); SFX.shutter && SFX.shutter(); sTone('triangle', 440 + sp * 3, 0, .2, .06, { rev: .5 }); }
  Tp.px = rel; if (rel < -30) { TRAP.g.visible = false; GM.trap = null; }
}
/* ---------- the ending: a last sprint against the rival, a line you cross flat out, and a slide to a stop in front of the camera ---------- */
const FINL = { g: null };
function finishBuild() { if (FINL.g) return; const g = FINL.g = new T.Group(), steel = new T.MeshStandardMaterial({ color: 0x1c1f24, roughness: .5, metalness: .7 }), add = (geo, mat, x, y, z) => { const m = new T.Mesh(geo, mat); m.position.set(x, y, z); g.add(m); return m; };
  add(new T.BoxGeometry(.45, .7, 17), steel, 0, 6.1, 0); for (const s of [-1, 1]) { add(new T.BoxGeometry(.45, 6.4, .45), steel, 0, 3.2, s * 8.3); for (let i = 0; i < 4; i++) (FINL.strobes = FINL.strobes || []).push(add(new T.SphereGeometry(.24, 10, 8), new T.MeshBasicMaterial({ color: hot(i % 2 ? 0xffffff : 0xf2c21c, 3) }), -.4, 5.4, s * (1.4 + i * 1.8))); }
  const tx = ctex(2048, 192, (q, w, h) => { q.fillStyle = '#080604'; q.fillRect(0, 0, w, h); const c = 32; for (let x = 0; x < w; x += c) for (let y = 0; y < 2; y++) { q.fillStyle = (x / c + y) % 2 ? '#f6efe4' : '#080604'; q.fillRect(x, y ? h - c : 0, c, c); } q.fillStyle = '#f2c21c'; q.textBaseline = 'middle'; q.textAlign = 'center'; q.font = '700 104px "Barlow Condensed","Arial Narrow",sans-serif'; q.fillText('FINISH', w * .3, h / 2 + 6); q.font = '700 92px "Hiragino Sans","Yu Gothic","Noto Sans CJK JP","Noto Sans JP",sans-serif'; q.fillText('ゴール', w * .7, h / 2 + 4); });
  const sg = add(new T.PlaneGeometry(13.6, 1.28), new T.MeshBasicMaterial({ map: tx, color: hot(0xffffff, 1.5) }), -.25, 6.1, 0); sg.rotation.y = -Math.PI / 2;
  const cq = ctex(256, 64, (q, w, h) => { const c = 32; for (let x = 0; x < w; x += c) for (let y = 0; y < h; y += c) { q.fillStyle = (x / c + y / c) % 2 ? '#f6efe4' : '#101010'; q.fillRect(x, y, c, c); } }); cq.wrapS = cq.wrapT = T.RepeatWrapping; cq.repeat.set(6, 1); const line = new T.Mesh(new T.PlaneGeometry(2.4, 15.4), new T.MeshBasicMaterial({ map: cq, transparent: true, opacity: .8, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })); line.rotation.x = -Math.PI / 2; line.rotation.z = Math.PI / 2; line.scale.set(15.4 / 2.4, 2.4 / 15.4, 1); line.position.y = .03; g.add(line);
  add(new T.BoxGeometry(.05, .05, 15.4), new T.MeshBasicMaterial({ color: hot(0xf2c21c, 2.6) }), 0, .14, 0); g.visible = false; fxg.add(g); BENDS.dirty = true; }
function crossFinish(kmh) { if (GM.state !== 'run') return; const sp = Math.round(kmh), b = Math.round(Math.max(0, sp - 90) * 24); GM.state = 'finish'; GM.ft = 0; GM.done = true; GM.finishKmh = sp; GM.bonus = b; GM.gap = 0; GM.score += b; GM.heat = false;
  const R2 = GM.rv; if (R2 && R2.mode === 'duel') { const won = R2.wx - sim.s.dist <= 0; GM.duel = won ? 'won' : 'lost'; if (won) { GM.score += 4000; gPop('BEAT KAGE TO THE LINE  +4000', '#f2c21c', true); } else gPop(`${RIVAL.name} TOOK THE LINE`, '#d04cff', true); R2.mode = 'flee'; }
  gPop(`FINISH  ${sp} KM/H  +${b}`, '#f6efe4', true); S.flash = .9; S.shake = 1.2; FINL.fl = 1.6; uiSpeed(0); PS.t = 0; PS.dir = S.lat > 0 ? 1 : -1; PS.v0 = sim.s.v;
  SFX.shutter && SFX.shutter(); sNoise('bandpass', 2100, 900, 1.8, .14, { q: 5, attack: .04, rev: .3, raw: true }); sTone('sine', 160, 38, .7, .3, { raw: true }); for (let i = 0; i < 5; i++) sTone('triangle', gNote(4 + i * 1.5), 0, .5, .07, { at: .05 + i * .07, rev: .7 }); }
function updFinish(dt, sdt, d, v, left) {
  /* the sprint: with 470 m to go the road is cleared and the rival lines up just ahead. Hold the throttle or he walks away */
  if (GM.state === 'run' && !GM.duelOn && left < 470 && left > 200 && !(GM.tank && GM.tank.fin && !GM.tank.passed)) { GM.duelOn = true; rivalBuild(); const pl = clamp(Math.round(S.lat / GM.lw), -1, 1), ln = pl >= 1 ? 0 : pl + 1; GM.rv = { wx: d + 22, lane: ln, z: ln * GM.lw, v: v + 5, sw: 99, px: 22, mode: 'duel', roll: 0 }; GM.rvDone = false; for (const c of GM.cars) if (c.live && c.wx - d > 30) { c.live = false; c.o.visible = false; }
    /* the last stretch is a wall of slow traffic: rows of two cars every 20 m with one lane left open, and the open lane moves over every third row */
    GM.rows = []; GM.rowX = d + 70; GM.rowK = 0; GM.rowGap = clamp(Math.round(S.lat / GM.lw), -1, 1);
    gPop('FINAL SPRINT  /  HOLD W', '#f2c21c', true); sTone('sawtooth', 110, 440, .6, .07, { rev: .5 }); sTone('sawtooth', 70, 600, clamp(left / Math.max(v, 30), 2, 10), .045, { cut: 1200, rev: .5, attack: 2 }); }
  /* the wall is fed as you ride: rows packed nose to tail, cars you have passed go back in at the far end */
  if (GM.duelOn && GM.rows && GM.rowX != null) { GM.rowX += 13 * sdt; if (GM.state === 'run') { for (const c of GM.cars) if (c.live && c.row && c.rw && c.wx < d - 18) { c.live = false; c.o.visible = false; }
    const pool = GM.cars.filter(c => !c.live && !c.bus); while (pool.length >= 2 && GM.rowX - d < 300 && GM.rowX < GM.d0 + GM.LEN + 50) { if (GM.rowK && GM.rowK % 14 === 0) { GM.rowGap = GM.rowGap === 0 ? (Math.random() < .5 ? -1 : 1) : 0; GM.rowX += 42; } let lead = null; for (const ln of [-1, 0, 1]) { if (ln === GM.rowGap) continue; const c = pool.pop(); c.live = true; c.row = true; c.rw = 1; c.kind = 0; c.sig = 0; c.sw = 999; c.fl = null; c.lane = c.next = ln; c.z = ln * GM.lw; c.v = 13; c.wx = GM.rowX + (Math.random() - .5); c.px = 1; c.o.rotation.set(0, 0, 0); c.o.position.y = 0; c.o.position.z = c.z; c.o.visible = true; c.ug.visible = false; for (const s2 of [-1, 1]) for (const b of c.bl[s2]) b.visible = false; lead = c; } { const rw = { c: lead, gap: GM.rowGap }; lead.rw = rw; GM.rows.push(rw); } GM.rowK++; GM.rowX += 6.4; } } }
  finishBuild(); const rel = GM.d0 + GM.LEN - d; FINL.g.visible = GM.on && rel < 420 && rel > -60; FINL.g.position.set(rel, 0, 0); FINL.fl = Math.max(0, (FINL.fl || 0) - dt); for (const [i, s] of (FINL.strobes || []).entries()) s.visible = FINL.fl > 0 ? Math.sin(GM.t * 40 + i * 1.7) > 0 : (GM.t * 2 + i * .25) % 1 < .5;
  if (GM.state !== 'finish') { if (GM.state !== 'over' && S.forceSlow && GM.on) S.forceSlow = false; return; } GM.ft += dt;
  /* beat one: the slide, in slow motion, coming at a low camera. Beat two: a hard cut to the wide shot, bike at rest under the sign */
  const stopAt = GM.d0 + GM.LEN + 100, rem = Math.max(0, stopAt - d), cap = Math.sqrt(2 * 17 * rem); if (sim.s.v > cap) sim.s.v = cap; ctl.brake = 5; if (PS.t > 1.2 && sim.s.v > 3) PS.t = 1.2; S.forceSlow = GM.ft > .12 && GM.ft < 3.4 && sim.s.v > 9;
  /* the rival slides to a stop too, a lane over and a few metres off, so both bikes come to rest under the sign */
  { const R2 = GM.rv; if (R2 && R2.mode !== 'ko') { if (R2.stopX == null) { R2.stopX = stopAt + (R2.wx >= d ? 6.5 : -6.5); R2.slDir = -(PS.dir || 1); R2.sz = clamp((S.lat || 0) + (R2.z >= (S.lat || 0) ? 1 : -1) * 3.4, -GM.lw, GM.lw); if (Math.abs(R2.sz - (S.lat || 0)) < 2.2) R2.sz = (S.lat || 0) > 0 ? -GM.lw : GM.lw; } const rem2 = Math.max(0, R2.stopX - R2.wx); R2.v = Math.min(R2.v, Math.sqrt(2 * 17 * rem2)); R2.wx += R2.v * sdt; R2.z += (R2.sz - R2.z) * (1 - Math.exp(-sdt * 2.2)); R2.sl = (R2.sl || 0) + ((R2.v > 3 ? 1 : 0) - (R2.sl || 0)) * (1 - Math.exp(-sdt * (R2.v > 3 ? 8 : 4))); R2.roll = 0; R2.mode = 'rest'; } }
  const sd = PS.dir || 1, wide = sim.s.v <= 9 || GM.ft >= 5.6; if (wide && !GM.fwide) { GM.fwide = GM.ft; S.flash = Math.max(S.flash, .35); }
  if (!wide) { const u = clamp(GM.ft / 3, 0, 1), z0 = (S.lat || 0); camera.position.set(lerp(5.6, 3.9, u), lerp(.5, .85, u), z0 - sd * lerp(1.5, 2.9, u)); if (controls) controls.target.set(0, .75, z0); camera.lookAt(0, .75, z0); }
  else { const u = sstep(0, 1, clamp((GM.ft - GM.fwide) / 1.6, 0, 1)), z0 = (S.lat || 0); const sgn = z0 > .2 ? 1 : -1; camera.position.set(lerp(-5.6, -6.6, u), lerp(2.5, 2.8, u), z0 + sgn * lerp(1.2, 1.7, u)); const tx2 = 8, ty2 = lerp(1.5, 1.95, u), tz2 = z0 + sgn * 1.7; if (controls) controls.target.set(tx2, ty2, tz2); camera.lookAt(tx2, ty2, tz2); } /* high three-quarter rear: the bike low on one side, the wall and its sign filling the top */
  if (wide && sim.s.v < .5 && GM.ft - GM.fwide > 1.1) { S.forceSlow = false; gameOver(true); }
}
function updGame(dt, sdt) {
  if (!GM.on) return; const d = sim.s.dist, v = sim.s.v, kmh = v * 3.6, run = d - GM.d0, left = GM.LEN - run; GM.t += dt; GM.safe = Math.max(0, GM.safe - dt); GM.slideCd = Math.max(0, (GM.slideCd || 0) - dt); if (GM.state === 'run') { GM.vmax = Math.max(GM.vmax || 0, kmh); GM.bestMult = Math.max(GM.bestMult || 1, GM.mult); GM.trT = (GM.trT || 0) + dt; if (GM.trT > .4 && GM.trace && GM.trace.length < 400) { GM.trT = 0; GM.trace.push([kmh, GM.mult]); } }
  for (const p of GM.pops) p.t += dt; while (GM.pops.length && GM.pops[0].t > 1.6) GM.pops.shift();
  if (GM.state === 'crash') { GM.ct += dt; if (GM.ct > (GM.rewinds ? 4 : 1.1)) gameOver(false); }
  if (GM.state === 'rewind') { const u0 = GM.rw; GM.rw = Math.min(1, GM.rw + dt / 1.2); sim.s.dist -= 48 * (sstep(0, 1, GM.rw) - sstep(0, 1, u0)); if (GM.rw >= 1) { blowSnap(); S.freeze = false; GM.state = 'run'; if (GM.keep) { /* a rewind undoes the crash: your multiplier, heat, ring streak and score come back with you */ GM.mult = GM.keep.mult; GM.heat = GM.keep.heat; GM.heatC = GM.keep.heatC; GM.chain = GM.keep.chain; GM.score = Math.max(GM.score, GM.keep.score); GM.combo = 4.5; GM.keep = null; } GM.safe = 1.4; S.flash = .5; SFX.snap(); sim.s.v = Math.max(sim.s.v, 20); } }
  /* traffic */
  const want = left < 520 || (GM.tank && GM.tank.fin) ? 0 : Math.min(GM.dcar > 1 ? 60 : 46, Math.round((4 + Math.floor(run / 260)) * 1.5 * (GM.dcar || 1) * (GM.heat ? 2 : 1) * Math.pow(1.7, (GM.obMax = Math.max(GM.obMax || 0, GM.obList.length)) - GM.obList.length - (GM.ob && !GM.ob.passed ? 1 : 0))));
  GM.cars.forEach((c, i) => {
    if (!c.live) { if (i < want && GM.state === 'run') gSpawn(c); return; }
    c.wx += (GM.state === 'over' || GM.state === 'crash' ? sim.s.v : c.v) * sdt; const x = c.wx - sim.s.dist; if (GM.duelOn && (c.wx > GM.d0 + GM.LEN + 55 || (GM.state !== 'run' && GM.state !== 'crash' && GM.state !== 'rewind' && c.wx > GM.d0 + GM.LEN + 3))) { c.live = false; c.o.visible = false; return; } /* after a crash the traffic holds its place beside you */
    if (c.fl) { c.fl.t += sdt; c.z += c.fl.vz * sdt; c.o.rotation.y += c.fl.w * sdt; c.o.rotation.x += 2.2 * sdt; c.o.position.set(x, Math.max(0, 5.5 * c.fl.t - 7 * c.fl.t * c.fl.t), c.z); if (c.fl.t > 1.3) { c.live = false; c.o.visible = false; } return; }
    if (GM.state === 'run' && !c.sig && !(c.row && GM.duelOn)) { /* a tanker blocks its lanes for traffic too, and cars steer round rings where there is room, always round a power-up */
      let puNear = false, puAny = false; const T3 = GM.tank && !GM.tank.fin ? GM.tank : null, tg = T3 ? T3.x - c.wx : 999, blockedBy = ln => T3 && tg > -14 && tg < 130 && ln * T3.s >= 0, ringIn = ln => { let near = 999; for (const r of GM.rings || []) { if (!r.live) continue; const g2 = r.wx - c.wx, pu = r.kind !== 'ring'; if (g2 > -6 && g2 < (pu ? 90 : 60) && Math.abs(r.z - ln * GM.lw) < GM.lw * .5) { near = Math.min(near, pu ? Math.min(g2, 5) : g2); if (pu) { puAny = true; if (g2 < 34) puNear = true; } } } return near; };
      /* each lane is scored by how far off its next ring is (a power-up counts as right in front); the car takes the lane with the most room */
      const mustT = blockedBy(c.lane), own0 = mustT ? 999 : ringIn(c.lane), force = puNear, own = !mustT && !puAny && x < 140 ? 999 : own0; /* plain rings are only dodged well ahead of you; close by, cars hold their lane */ /* with a power-up this close the car goes whether or not the next lane is clear */
      if (mustT || own < 999) { const open = ln => !blockedBy(ln) && (force || !GM.cars.some(o => o !== c && o.live && (o.lane === ln || o.next === ln) && Math.abs(o.wx - c.wx) < 8)); let nl = null, best = force ? 5.5 : own + 6; if (mustT) nl = -T3.s; else for (const ln of [c.lane - 1, c.lane + 1]) { if (ln < -1 || ln > 1 || !open(ln)) continue; const r2 = ringIn(ln); if (r2 > best) { best = r2; nl = ln; } } if (nl != null && nl !== c.lane) { if (c.bus) { c.next = nl; c.sig = Math.sign(nl - c.lane); c.bw = 1.9; } else { c.lane = c.next = nl; c.sw = Math.max(c.sw, 1.2); } } if (mustT && tg < 26 && tg > 0 && Math.abs(c.z - c.lane * GM.lw) > 1.2) c.v = Math.max(4, c.v - 40 * sdt); } }
    if (c.bus && c.sig && GM.state === 'run') { c.bw -= sdt; if (c.bw <= 0) { c.lane = c.next; c.sig = 0; } }
    if (c.kind && GM.state === 'run') { c.sw -= sdt;
      if (c.sig && c.sw <= 0) { c.lane = c.next; c.sig = 0; c.sw = (c.kind === 2 ? 1.3 + Math.random() : 2 + Math.random() * 2.5) * 5.5; /* 40% fewer lane changes */ }
      else if (!c.sig && c.sw <= .9 && x > 32 && x < 170) { const pl = clamp(Math.round(S.lat / GM.lw), -1, 1), nl = c.kind === 2 ? c.lane + Math.sign(pl - c.lane) : c.lane === 0 ? (Math.random() < .5 ? -1 : 1) : 0;
        const busy = GM.cars.some(o => o !== c && o.live && (o.lane === nl || o.next === nl) && Math.abs(o.wx - c.wx) < 14) || (GM.tank && Math.abs(GM.tank.x - c.wx) < 70) || (GM.rings || []).some(r => r.live && Math.abs(r.z - nl * GM.lw) < GM.lw * .6 && (r.kind !== 'ring' ? r.wx - c.wx > -45 && r.wx - c.wx < 90 : r.wx - c.wx > -6 && r.wx - c.wx < 45)); /* never into the lane of a power-up, ahead of it or just behind */
        if (nl !== c.lane && !busy) { c.next = nl; c.sig = Math.sign(nl - c.lane); c.sw = .9; if (x < 90) sTone('square', 1400, 0, .05, .012, { pan: clamp((c.z - S.lat) / 5, -1, 1) }); } else c.sw = (.7 + Math.random() * .6) * 5.5; } }
    { const z0 = c.z; c.z += (c.lane * GM.lw - c.z) * (1 - Math.exp(-sdt * (c.bus ? 1.3 : 3.4))); c.o.rotation.y = -clamp((c.z - z0) / Math.max(sdt, 1e-3) * .04, -.22, .22); c.o.position.z = c.z; const on = (GM.t * 5 % 1) < .55; for (const s of [-1, 1]) for (const b of c.bl[s]) b.visible = c.sig === s && on; if (c.kind === 2) c.ug.material.opacity = .45 + .3 * Math.sin(GM.t * 9); }
    const dz = c.z - S.lat; c.o.position.x = x; c.o.visible = x < 320 && x > -4.4;
    if (GM.state === 'run') {
      /* slipstream: sit in a car's wake, in its lane, and points tick up. Twice as fast inside 7 m */
      if (x > (c.hl || 2.7) + .3 && x < (c.hl || 2.7) + 12 && Math.abs(dz) < 1.05 && kmh > 70 && !c.fl) { GM.drNow = true; GM.drAcc = (GM.drAcc || 0) + 60 * sdt * (kmh / 100) * GM.mult * (x < (c.hl || 2.7) + 4 ? 2 : 1); GM.drTight = x < (c.hl || 2.7) + 4; }
      if (PS.a > .3 && GM.state === 'run' && Math.abs(x) < (c.hl || 2.2) + .8 && Math.abs(dz) < 1.75) { /* mid-slide the bike goes through traffic: whatever it touches is thrown */ c.fl = { t: 0, vz: (dz >= 0 ? 1 : -1) * 8, w: (dz >= 0 ? -1 : 1) * 7 }; c.v += 10; GM.flips = (GM.flips || 0) + 1; const pts = gAdd(600); S.shake = Math.max(S.shake, .7); S.flash = Math.max(S.flash, .3); SFX.burst(); gPop(`FLIPPED  +${pts}`, '#19e3ff', true); }
      else if (Math.abs(x) < (c.hl || 2.2) && Math.abs(dz) < (GM.dhw || c.hw || .9)) { if (GM.shield) { GM.shield = Math.max(0, (GM.shield | 0) - 1); GM.safe = 1.2; c.fl = { t: 0, vz: (dz >= 0 ? 1 : -1) * 7, w: (dz >= 0 ? -1 : 1) * 6 }; c.v += 9; S.shake = .9; S.flash = .5; SFX.burst(); gPop('SHIELD BROKEN', '#8fc0ff', true); } else gameCrash('car'); }
      else if (c.px > 0 && x <= 0) { const gap = Math.abs(dz) - 1.22, rel = v - c.v; SFX.pass(clamp(dz / 5, -1, 1), clamp(rel / 30, .3, 1.2));
        /* lane split: two cars passed within a quarter second, one tight on each side */
        { const lp = GM.lastPass, sd = Math.sign(dz) || 1; if (lp && GM.t - lp.t < .25 && lp.side !== sd && lp.gap < 1.7 && gap < 1.7 && rel > 4) { const pts = gAdd(900 * GM.mult); GM.mult = Math.min(8, GM.mult + 1); GM.combo = 4.5; GM.splits = (GM.splits || 0) + 1; S.flash = .35; gPop(`LANE SPLIT  +${pts}`, '#ff5ad0', true); sTone('triangle', 880, 1760, .3, .08, { rev: .5 }); GM.lastPass = null; } else GM.lastPass = { t: GM.t, side: sd, gap }; }
        if (gap < 1.7 && rel > 4) { const tier = gap < .65 ? ['PAINT SWAP', '#e0232b', 300] : gap < 1.1 ? ['NEAR MISS', '#f2a51d', 150] : ['CLOSE', '#f1ece6', 60], pts = gAdd(tier[2] * (c.kind ? 1.5 : 1) * (kmh / 100) * GM.mult); GM.near++; GM.mult = Math.min(8, GM.mult + (gap < .35 ? 1 : .5)); GM.combo = 4.5; gPop(`${c.kind === 2 ? 'HUNTER ' : c.kind === 1 ? 'WEAVER ' : ''}${tier[0]}  +${pts}`, tier[1], gap < .35); sTone('triangle', 520 * Math.pow(1.122, Math.min(12, (GM.mult - 1) * 2)), 0, .16, .09, { rev: .4 }); if (Math.random() < .5) SFX.honk(clamp(dz / 5, -1, 1), false, .045); } }
    }
    c.px = x; if (x < -30) c.live = false;
  });
  if (GM.state === 'run') { if (GM.drNow) { GM.drT = (GM.drT || 0) + dt; GM.drGap = 0; GM.combo = Math.max(GM.combo, 2); GM.draft = (GM.draft || 0) + dt; if (GM.drT >= .6) { GM.drT = 0; const pts = gAdd(GM.drAcc || 0); GM.drAcc = 0; GM.drTot = (GM.drTot || 0) + pts; gPop(`${GM.drTight ? 'TIGHT ' : ''}SLIPSTREAM  +${GM.drTot}`, GM.drTight ? '#f2a51d' : '#7ff3ef'); sTone('sine', 300 + Math.min(600, GM.drTot * .4), 0, .08, .035); } } else { GM.drGap = (GM.drGap || 0) + dt; if (GM.drGap > .7) { GM.drTot = 0; GM.drT = 0; } } GM.drNow = false; }
  { const ox = GM.ob ? GM.ob.x : GM.tank && GM.tank.fin ? GM.tank.x : null; if (ox != null && GM.state === 'run' && ox - d < 330 && ox - d > -70) for (const c of GM.cars) { if (!c.live || c.fl) continue; const gap = c.wx - ox, ahead = c.wx - d; if (gap > -110 && gap < 150 && ahead > -2) { if (ahead > 80) { c.live = false; c.o.visible = false; } else { c.v = Math.max(c.v, Math.max(v, 30) + 26); c.kind = 0; c.sig = 0; c.sw = 99; } } } } /* far traffic is taken off the stretch; anything already close pulls well clear before you come out */
  updRival(dt, sdt, d, v, run, left); updHeat(dt); updObs(dt, d, run); updTraps(dt, d, run, kmh); updGameSound(dt);
  /* the tanker, every kilometre: it blocks two lanes */
  if (GM.state === 'run' && !GM.tank && !GM.finDone && left < 520 + 330 && left > 520) { /* the finale: one outsize tanker jack-knifed across every lane. The only way through is under it, sliding */ truckBuild(); GM.finDone = true; GM.tank = { x: GM.d0 + GM.LEN - 520, s: 0, fin: true, warned: false, passed: false }; TRK.yaw0 = Math.PI / 2; TRK.g.rotation.y = Math.PI / 2; TRK.g.scale.setScalar(1.55); TRK.tau = 0; TRK.phase = 0; GM.slideCd = 0; for (const c of GM.cars) if (c.live) { if (c.wx - sim.s.dist > 60) { c.live = false; c.o.visible = false; } else { c.v = Math.min(c.v, 9); c.kind = 0; c.sig = 0; c.sw = 99; } } /* the road ahead empties: far traffic is gone, near traffic is braking and will be behind you well before the tanker */ }
  if (GM.state === 'run' && !GM.tank && !GM.finDone && run > GM.nextTank - 300 && left > 1150) { truckBuild(); const s = Math.random() < .5 ? 1 : -1; GM.tank = { x: GM.d0 + GM.nextTank, s, warned: false, passed: false }; GM.nextTank += 1000; TRK.yaw0 = 1.15; TRK.g.rotation.y = 1.15; TRK.tau = 0; TRK.phase = 0; }
  if (GM.tank) { const T2 = GM.tank, rel = T2.x - sim.s.dist; TRK.g.visible = rel < 320 && rel > -45; TRK.g.position.set(rel, 0, T2.s * GM.lw * .5); TRK.rel = rel; if (T2.fin && rel < 140 && rel > 0 && !T2.cd) { T2.cd = true; GM.slideCd = 0; }
    if (!T2.warned && rel < 240) { T2.warned = true; SFX.honk(T2.s * .4, true, -.03); }
    if (GM.state === 'run' && Math.abs(rel) < 1.8 && PS.a < .2 && (T2.fin || S.lat * -T2.s < GM.lw * .24)) gameCrash('tanker', true);
    if (!T2.passed && rel < -3 && GM.state === 'run') { T2.passed = true; if (T2.fin) { const pts = gAdd(4000); GM.slidUnder = true; GM.slidN = (GM.slidN || 0) + 1; S.flash = .6; S.shake = Math.max(S.shake, .8); gPop(`SLID UNDER  +${pts}`, '#19e3ff', true); SFX.best && SFX.best(); } else { const pts = gAdd(500 * GM.mult); gPop(`TANKER CLEARED  +${pts}`, '#f2a51d', true); } }
    if (rel < -45) { TRK.g.visible = false; if (T2.fin) TRK.g.scale.setScalar(1); GM.tank = null; } }
  updRings(dt);
  /* scoring */
  if (GM.state === 'run') { { const km = Math.floor(run / 1000); if (km > GM.sec) { gradeSection(1000); GM.sec = km; } }
    GM.score += v * sdt * .092 * (kmh > 60 ? 1 : .2); GM.combo -= dt; if (kmh < 80) GM.combo -= dt * 2; if (GM.combo <= 0 && GM.mult > 1) { GM.mult = Math.max(1, GM.mult - .5); GM.combo = 1.2; SFX.down(); }
    /* the gate */
    { const gb = Math.ceil(left / 100); if (left < 400 && gb < GM.gb) { GM.gb = gb; SFX.beep(880, .12); } if (GM.tank) { const rel = GM.tank.x - sim.s.dist; if (rel > 0 && rel < 240 && GM.t - (GM.tb || 0) > .45) { GM.tb = GM.t; SFX.beep(660, .07); } } }
    GATE.g.visible = left < 330; if (left <= 0) crossFinish(kmh); }
  updFinish(dt, sdt, d, v, left);
  if (GM.state === 'over') { ctl.brake = 7; if (sim.s.v > .2) sim.s.v = Math.max(0, sim.s.v - (GM.done ? 12 : 30) * dt); }
}
function drawGame(g, W, H, k) {
  const m = 30 * k, mono = s => `500 ${s * k}px "IBM Plex Mono",ui-monospace,monospace`, disp = s => `700 ${s * k}px "Barlow Condensed","Arial Narrow",sans-serif`, left = Math.max(0, GM.LEN - (sim.s.dist - GM.d0)), narrow = W < 620 * k;
  g.save(); g.textBaseline = 'alphabetic'; g.shadowColor = 'rgba(0,0,0,.85)'; g.shadowBlur = 8 * k;
  { /* score block in the console language: tag, big figure, an eight-step chain meter with the heat line marked, the chain timer, and whether the slide is ready */
    const AMB = '#ff8a14', GRN = '#5cf2a0', hot2 = GM.heat; g.fillStyle = hot2 ? '#ff3b30' : AMB; g.fillRect(m, m, 5 * k, 96 * k); g.textAlign = 'left'; g.font = mono(11); g.fillStyle = AMB; g.fillText('RUN', m + 16 * k, m + 11 * k); g.fillStyle = 'rgba(241,236,230,.75)'; g.fillText(`FINISH ${(left / 1000).toFixed(2)} KM`, m + 50 * k, m + 11 * k);
    g.fillStyle = '#f6efe4'; g.font = disp(64); const sc = Math.round(GM.score).toLocaleString('en-US'); g.fillText(sc, m + 15 * k, m + 70 * k); const sw = g.measureText(sc).width;
    g.fillStyle = hot2 ? '#ff3b30' : GM.mult > 1 ? AMB : 'rgba(241,236,230,.45)'; g.font = disp(32); g.fillText('x' + GM.mult.toFixed(1), m + 26 * k + sw, m + 70 * k);
    g.shadowBlur = 0; const sx0 = m + 16 * k, sy0 = m + 80 * k, sw2 = 17 * k, sg = 3 * k; for (let i = 0; i < 8; i++) { const f = clamp(GM.mult - 1 - i * .875, 0, .875) / .875, x0 = sx0 + i * (sw2 + sg); g.fillStyle = 'rgba(241,236,230,.16)'; g.fillRect(x0, sy0, sw2, 7 * k); if (f > 0) { g.fillStyle = i >= 3 ? '#ff3b30' : AMB; g.fillRect(x0, sy0, sw2 * f, 7 * k); } }
    { const hx = sx0 + 3.43 * (sw2 + sg) - sg / 2; g.fillStyle = hot2 ? '#ff3b30' : 'rgba(241,236,230,.6)'; g.fillRect(hx, sy0 - 3 * k, 1.5 * k, 13 * k); g.font = mono(8); g.fillText('HEAT', hx + 4 * k, sy0 - 2 * k); }
    if (GM.mult > 1) { g.fillStyle = 'rgba(241,236,230,.14)'; g.fillRect(sx0, sy0 + 10 * k, 8 * (sw2 + sg) - sg, 2 * k); g.fillStyle = GM.combo < 1.2 ? '#ff3b30' : GRN; g.fillRect(sx0, sy0 + 10 * k, (8 * (sw2 + sg) - sg) * clamp(GM.combo / 4.5, 0, 1), 2 * k); }
    { const rdy = (GM.slideCd || 0) <= 0 && PS.t < 0, x1 = sx0 + 8 * (sw2 + sg) + 10 * k; g.font = mono(10); g.fillStyle = rdy ? GRN : 'rgba(241,236,230,.4)'; g.fillText(rdy ? 'SLIDE READY' : 'SLIDE', x1, sy0 + 7 * k); if (!rdy) { g.fillStyle = 'rgba(241,236,230,.2)'; g.fillRect(x1, sy0 + 10 * k, 56 * k, 2 * k); g.fillStyle = AMB; g.fillRect(x1, sy0 + 10 * k, 56 * k * clamp(1 - (GM.slideCd || 0) / 3.2, 0, 1), 2 * k); } }
    g.shadowBlur = 8 * k; }
  if (!narrow) { /* the route: what is coming, in order, with you and the rival on it */
    const rw = Math.min(560 * k, W * .42), rx = W / 2 - rw / 2, ry = 13 * k, px = dd => rx + rw * clamp(dd / GM.LEN, 0, 1), run2 = sim.s.dist - GM.d0; g.shadowBlur = 0; g.fillStyle = 'rgba(241,236,230,.22)'; g.fillRect(rx, ry, rw, 2 * k); g.fillStyle = '#ff8a14'; g.fillRect(rx, ry, rw * clamp(run2 / GM.LEN, 0, 1), 2 * k);
    for (const [dd, kind] of [[360, 't'], [620, 's'], [1000, 'k'], [1290, 't'], [1560, 's'], [2000, 'k'], [2380, 't'], [GM.LEN - 520, 's']]) { const x0 = px(dd), done = run2 > dd + 4; g.fillStyle = done ? 'rgba(241,236,230,.25)' : kind === 's' ? '#ff3b30' : kind === 't' ? '#19e3ff' : '#f2a51d'; if (kind === 's') { g.beginPath(); g.moveTo(x0 - 4 * k, ry - 7 * k); g.lineTo(x0 + 4 * k, ry - 7 * k); g.lineTo(x0, ry - 1 * k); g.closePath(); g.fill(); } else if (kind === 't') { g.beginPath(); g.moveTo(x0, ry - 8 * k); g.lineTo(x0 + 3.5 * k, ry - 4.5 * k); g.lineTo(x0, ry - 1 * k); g.lineTo(x0 - 3.5 * k, ry - 4.5 * k); g.closePath(); g.fill(); } else g.fillRect(x0 - 3 * k, ry - 7 * k, 6 * k, 6 * k); }
    g.fillStyle = '#f6efe4'; g.fillRect(px(GM.LEN) - 1 * k, ry - 8 * k, 2 * k, 12 * k); if (GM.rv) { g.fillStyle = '#d04cff'; g.beginPath(); g.arc(px(GM.rv.wx - GM.d0), ry + 1 * k, 3.5 * k, 0, 7); g.fill(); } { const x0 = px(run2); g.fillStyle = '#f6efe4'; g.beginPath(); g.moveTo(x0, ry + 2 * k); g.lineTo(x0 - 5 * k, ry + 10 * k); g.lineTo(x0 + 5 * k, ry + 10 * k); g.closePath(); g.fill(); } g.shadowBlur = 8 * k; }
  g.textAlign = 'right'; g.font = mono(12); g.fillStyle = 'rgba(241,236,230,.7)'; g.fillText('BEST', W - m, m + 12 * k); { const beat = GM.score > GM.best && GM.best > 0; g.font = disp(40); g.fillStyle = beat ? '#5cf2a0' : '#f2a51d'; g.fillText(Number(Math.max(GM.best, beat ? Math.round(GM.score) : 0)).toLocaleString('en-US'), W - m, m + 50 * k); g.font = mono(12); g.fillStyle = beat ? '#5cf2a0' : 'rgba(241,236,230,.7)'; g.fillText(beat ? 'NEW BEST' : GM.best > 0 ? `${Math.max(0, GM.best - Math.round(GM.score)).toLocaleString('en-US')} TO BEAT` : '', W - m, m + 68 * k); g.fillStyle = 'rgba(241,236,230,.7)'; g.fillText(`REWIND ${GM.rewinds}`, W - m, m + 86 * k); }
  { const chips = []; if (GM.heat) chips.push(['HEAT x2', '#ff8a14', 1]); else if (GM.heatC > 0) chips.push(['HEAT', '#ff8a14', GM.heatC / 2]); if (GM.dbl > 0) chips.push(['x2 SCORE', '#f2a51d', GM.dbl / 8]); if (GM.nitro > 0) chips.push(['NITRO', '#ff5a4a', GM.nitro / 5]); if (GM.shield) chips.push([GM.shield > 1 ? 'SHIELD x2' : 'SHIELD', '#8fc0ff', 1]); if (GM.chain > 1) chips.push([`RINGS x${GM.chain}`, '#7ff3ef', 0]);
    let cx = m + 16 * k; const cy = m + 106 * k; g.font = mono(11); g.textAlign = 'left'; g.shadowBlur = 0;
    for (const [txt, col, f] of chips) { const tw = g.measureText(txt).width + 14 * k; g.fillStyle = 'rgba(12,13,16,.6)'; g.fillRect(cx, cy, tw, 20 * k); g.fillStyle = col; g.fillText(txt, cx + 7 * k, cy + 14 * k); if (f) g.fillRect(cx, cy + 20 * k, tw * clamp(f, 0, 1), 2 * k); cx += tw + 6 * k; } g.shadowBlur = 8 * k; }
  drawSpeedo(g, W, H - (narrow ? 150 * k : 0), k);
  if (!narrow) drawTele(g, W, H, k, m, true);
  g.textAlign = 'center';
  { /* callouts: the newest three only, smaller and lower while a slide warning is on screen, so nothing stacks into it */ const so2 = GM.state === 'run' && (GM.ob && GM.ob.x - sim.s.dist > 0 && GM.ob.x - sim.s.dist < 330 || GM.tank && GM.tank.fin && GM.tank.x - sim.s.dist > 0), shown = GM.pops.slice(so2 ? -2 : -3), base = H * (so2 ? .46 : .36), step = (so2 ? 32 : 40) * k; g.textAlign = 'center'; shown.forEach((p, i) => { const a = clamp(1.6 - p.t, 0, 1) * clamp(p.t * 8, 0, 1); g.globalAlpha = a * (so2 ? .85 : 1); g.fillStyle = p.col; g.font = disp(so2 ? (p.big ? 30 : 24) : (p.big ? 44 : 32)); g.fillText(p.txt, W / 2, base - p.t * (so2 ? 12 : 30) * k - (shown.length - 1 - i) * step, W - 40 * k); }); } g.globalAlpha = 1;
  if (GM.state === 'run' && GM.t < 4.5) { g.globalAlpha = clamp(4.5 - GM.t, 0, 1); g.textAlign = 'center'; g.font = mono(narrow ? 10 : 12); const l1 = narrow ? 'LEAN TO STEER   PASS CLOSE TO SCORE' : 'A / D  STEER     W  FASTER     S  SLOWER     Q  POWER SLIDE', l2 = narrow ? 'SLIDE UNDER WHAT BLOCKS THE ROAD' : 'PASS CLOSE AND TAIL CARS TO SCORE     SLIDE UNDER WHAT BLOCKS THE ROAD', hw = Math.max(g.measureText(l1).width, g.measureText(l2).width) + 30 * k, hy = H * .7; g.shadowBlur = 0; g.fillStyle = 'rgba(5,5,4,.7)'; g.fillRect(W / 2 - hw / 2, hy - 18 * k, hw, 48 * k); g.fillStyle = '#ff8a14'; g.fillRect(W / 2 - hw / 2, hy - 18 * k, 44 * k, 2 * k); g.fillStyle = '#f6efe4'; g.fillText(l1, W / 2, hy); g.fillStyle = 'rgba(255,138,20,.95)'; g.fillText(l2, W / 2, hy + 20 * k); g.shadowBlur = 8 * k; g.globalAlpha = 1; }
  if (GM.tank && !GM.tank.fin && GM.state === 'run') { const rel = GM.tank.x - sim.s.dist; if (rel > 0 && rel < 240) { const txt = `TANKER ${Math.round(rel)} M  /  KEEP ${GM.tank.s > 0 ? 'LEFT' : 'RIGHT'}`; g.font = disp(narrow ? 26 : 34); const tw = g.measureText(txt).width; g.shadowBlur = 0; g.fillStyle = (GM.t * 4 % 1) < .5 ? '#f2a51d' : '#c8860c'; g.fillRect(W / 2 - tw / 2 - 16 * k, H * .2 - 34 * k, tw + 32 * k, 46 * k); g.fillStyle = '#15151a'; g.fillText(txt, W / 2, H * .2); g.shadowBlur = 8 * k; } }
  if (GM.state === 'run' && left < 420) { g.fillStyle = '#f2a51d'; g.font = disp(narrow ? 24 : 32); g.fillText(`FINISH ${Math.round(left)} M  /  CROSS IT FLAT OUT`, W / 2, H * .13); }
  if (GM.heat && GM.state === 'run') { const pu = .5 + .5 * Math.sin(GM.t * 13), e = 90 * k; g.save(); g.shadowBlur = 0; g.globalCompositeOperation = 'lighter'; for (const [x0, y0, x1, y1, rx, ry, rw, rh] of [[0, 0, e, 0, 0, 0, e, H], [W, 0, W - e, 0, W - e, 0, e, H], [0, 0, 0, e * .7, 0, 0, W, e * .7], [0, H, 0, H - e * .7, 0, H - e * .7, W, e * .7]]) { const gr = g.createLinearGradient(x0, y0, x1, y1); gr.addColorStop(0, `rgba(255,120,20,${.22 + .16 * pu})`); gr.addColorStop(1, 'rgba(255,120,20,0)'); g.fillStyle = gr; g.fillRect(rx, ry, rw, rh); } g.restore(); }
  { const so = GM.state !== 'run' ? null : GM.ob && GM.ob.x - sim.s.dist > 0 ? [GM.ob.x - sim.s.dist, OBS.name[GM.ob.kind]] : GM.tank && GM.tank.fin ? [GM.tank.x - sim.s.dist, 'TANKER ACROSS THE ROAD'] : null; if (so) { const rel = so[0], oname = so[1]; if (rel > 0 && rel < 330) { const now = rel < 110, on = now ? (GM.t * 7 % 1) < .65 : (GM.t * 3 % 1) < .6, txt = now ? `SLIDE NOW  /  Q   ${Math.round(rel)} M` : `${oname}   ${Math.round(rel)} M   SLIDE UNDER`; g.textAlign = 'center'; if (now) { g.font = disp(narrow ? 30 : 44); const tw = g.measureText(txt).width + 40 * k, ty = H * .2; g.shadowBlur = 0; g.fillStyle = on ? '#ff3b30' : 'rgba(255,59,48,.35)'; g.fillRect(W / 2 - tw / 2, ty - 34 * k, tw, 50 * k); g.fillStyle = '#050605'; g.fillText(txt, W / 2, ty + 2 * k, W - 60 * k); } else { g.font = mono(12); const tw = g.measureText(txt).width + 26 * k, ty = m + 30 * k; g.shadowBlur = 0; g.fillStyle = 'rgba(18,6,5,.8)'; g.fillRect(W / 2 - tw / 2, ty, tw, 24 * k); g.fillStyle = '#ff3b30'; g.fillRect(W / 2 - tw / 2, ty, 4 * k, 24 * k); g.fillRect(W / 2 - tw / 2, ty + 24 * k, tw * clamp(1 - (rel - 110) / 220, 0, 1), 2 * k); g.fillStyle = on ? '#ff6a5e' : 'rgba(255,106,94,.6)'; g.fillText(txt, W / 2 + 2 * k, ty + 16 * k); } g.shadowBlur = 8 * k; } } }
  if (GM.rv && GM.state === 'run') { const rel = GM.rv.wx - sim.s.dist, txt = GM.rv.mode === 'rest' ? `${RIVAL.name}` : GM.rv.mode === 'ko' ? `${RIVAL.name}  DOWN` : GM.rv.mode === 'duel' ? (rel > 0 ? `FINAL SPRINT   ${RIVAL.name} AHEAD ${Math.round(rel)} M` : `FINAL SPRINT   YOU LEAD ${Math.round(-rel)} M`) : GM.rv.mode === 'lead' ? `RIVAL  ${RIVAL.name}   ${Math.max(0, Math.round(rel))} M` : GM.rv.mode === 'gone' ? `${RIVAL.name}  BEHIND YOU` : `${RIVAL.name}  PULLING AWAY`; g.font = mono(12); g.textAlign = 'center'; const tw = g.measureText(txt).width + 26 * k, tx = W / 2 - tw / 2, ty = m; g.shadowBlur = 0; g.fillStyle = 'rgba(12,8,18,.78)'; g.fillRect(tx, ty, tw, 24 * k); g.fillStyle = '#d04cff'; g.fillRect(tx, ty, 4 * k, 24 * k); g.fillRect(tx, ty + 24 * k, tw * clamp(1 - rel / 120, 0, 1), 2 * k); g.fillText(txt, W / 2 + 2 * k, ty + 16 * k); g.shadowBlur = 8 * k; }
  if (GM.state === 'crash') { g.fillStyle = '#e0232b'; g.font = disp(72); g.fillText(GM.rewinds ? 'CRASHED' : 'GAME OVER', W / 2, H * .42); g.fillStyle = '#f1ece6'; g.font = mono(15); if (GM.rewinds) { g.fillText('SPACE OR TAP TO REWIND', W / 2, H * .42 + 34 * k); g.shadowBlur = 0; g.fillStyle = 'rgba(241,236,230,.25)'; g.fillRect(W / 2 - 90 * k, H * .42 + 48 * k, 180 * k, 3 * k); g.fillStyle = '#f1ece6'; g.fillRect(W / 2 - 90 * k, H * .42 + 48 * k, 180 * k * clamp(1 - GM.ct / 4, 0, 1), 3 * k); } }
  if (GM.state === 'rewind') { for (let i = 0; i < 6; i++) { g.shadowBlur = 0; g.fillStyle = `rgba(255,255,255,${.05 + Math.random() * .1})`; g.fillRect(0, Math.random() * H, W, (3 + Math.random() * 18) * k); } g.fillStyle = '#f1ece6'; g.font = disp(48); g.fillText('REWIND', W / 2, H * .42); }
  if (GM.state === 'over') { /* debrief console: clipped plate, hazard strip, numbered tag, readout cells */
    const AMB = '#ff8a14', GRN = '#5cf2a0', RED = '#ff3b30', dock = W > 900 * k, pw = Math.min((dock ? 400 : 600) * k, W - m * 2), ph = Math.min((dock ? 304 : 428) * k, H - 110 * k), x = dock ? m : W / 2 - pw / 2, y = dock ? H * .5 - ph / 2 - 30 * k : H / 2 - ph / 2 - 10 * k, cc = 16 * k, ok = GM.done, sx = pw / (600 * k), u = k * Math.min(1, Math.max(.62, sx));
    const plate = () => { g.beginPath(); g.moveTo(x + cc, y); g.lineTo(x + pw, y); g.lineTo(x + pw, y + ph - cc); g.lineTo(x + pw - cc, y + ph); g.lineTo(x, y + ph); g.lineTo(x, y + cc); g.closePath(); };
    g.shadowBlur = 0; plate(); g.fillStyle = 'rgba(5,6,5,.93)'; g.fill(); g.save(); plate(); g.clip();
    /* faint hex field */
    g.strokeStyle = 'rgba(255,138,20,.07)'; g.lineWidth = Math.max(1, k * .8); { const r = 13 * k, hx = r * 1.732, hy = r * 1.5; for (let ry = 0, yy = y - r; yy < y + ph + r; yy += hy, ry++) for (let xx = x - hx + (ry % 2 ? hx / 2 : 0); xx < x + pw + hx; xx += hx) { g.beginPath(); for (let q = 0; q < 6; q++) { const a = Math.PI / 3 * q + Math.PI / 6; g[q ? 'lineTo' : 'moveTo'](xx + r * Math.cos(a), yy + r * Math.sin(a)); } g.closePath(); g.stroke(); } }
    /* hazard strip */
    { const hh = 9 * k; g.fillStyle = ok ? AMB : RED; g.fillRect(x, y, pw, hh); g.fillStyle = '#050605'; for (let xx = x - hh; xx < x + pw; xx += hh * 2.2) { g.beginPath(); g.moveTo(xx, y + hh); g.lineTo(xx + hh, y); g.lineTo(xx + hh * 2, y); g.lineTo(xx + hh, y + hh); g.closePath(); g.fill(); } }
    g.restore(); plate(); g.strokeStyle = ok ? AMB : RED; g.lineWidth = Math.max(1, 1.4 * k); g.stroke();
    const L = x + 22 * u, R = x + pw - 22 * u; let yy = y + 40 * u;
    /* header */
    g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillStyle = ok ? AMB : RED; g.fillRect(L, yy - 11 * u, 30 * u, 22 * u); g.fillStyle = '#050605'; g.font = mono(13 * u / k); g.textAlign = 'center'; g.fillText(ok ? '07' : '09', L + 15 * u, yy + 1); g.textAlign = 'left'; g.fillStyle = ok ? AMB : RED; g.font = disp(27 * u / k); g.fillText(ok ? 'RUN COMPLETE' : 'GAME OVER', L + 40 * u, yy + 1); { const md = medalOf(GM.score); if (md) { const tx0 = L + 40 * u + g.measureText(ok ? 'RUN COMPLETE' : 'GAME OVER').width + 14 * u; g.font = mono(11 * u / k); const tw = g.measureText(md[0] + ' CLASS').width + 16 * u; g.strokeStyle = md[1]; g.lineWidth = Math.max(1, 1.2 * k); g.strokeRect(tx0, yy - 10 * u, tw, 20 * u); g.fillStyle = md[1]; g.fillText(md[0] + ' CLASS', tx0 + 8 * u, yy + 1); } }
    g.textAlign = 'right'; g.font = mono(11 * u / k); g.fillStyle = (GM.t * 2 % 1) < .6 ? (ok ? GRN : RED) : 'rgba(255,255,255,.18)'; g.fillText(ok ? 'STATUS  NOMINAL' : `CAUSE  ${GM.why === 'gate' ? 'BARRIER' : GM.why === 'tanker' ? 'TANKER' : GM.why === 'rival' ? 'RIVAL' : GM.why === 'obstacle' ? 'LOW OBSTACLE' : 'TRAFFIC'}`, R, yy + 1);
    yy += 22 * u; g.strokeStyle = 'rgba(255,138,20,.45)'; g.lineWidth = Math.max(1, k); g.beginPath(); g.moveTo(L, yy); g.lineTo(R, yy); g.stroke();
    /* score */
    yy += 72 * u; g.textAlign = 'left'; g.font = mono(11 * u / k); g.fillStyle = AMB; g.fillText('SCORE', L, yy - 50 * u); g.fillStyle = '#f6efe4'; g.shadowColor = AMB; g.shadowBlur = 18 * k; { const sc = Math.round(GM.score).toLocaleString('en-US'); let fz = 96 * u / k; g.font = disp(fz); const mw = (R - L) * .6, w0 = g.measureText(sc).width; if (w0 > mw) { fz *= mw / w0; g.font = disp(fz); } g.fillText(sc, L - 2 * u, yy + 8 * u); } g.shadowBlur = 0;
    g.textAlign = 'right'; g.font = mono(11 * u / k); g.fillStyle = AMB; g.fillText(GM.newBest ? 'NEW RECORD' : 'RECORD', R, yy - 38 * u); g.font = disp(40 * u / k); g.fillStyle = GM.newBest ? GRN : 'rgba(246,239,228,.75)'; { const bs = Number(GM.best).toLocaleString('en-US'); let fz = 36 * u / k; g.font = disp(fz); const mw = (R - L) * .34, w0 = g.measureText(bs).width; if (w0 > mw) g.font = disp(fz * mw / w0); g.fillText(bs, R, yy - 6 * u); }
    /* the run in one line, on its own row under the score */ yy += 74 * u; g.fillStyle = 'rgba(255,138,20,.1)'; g.fillRect(L, yy - 13 * u, R - L, 26 * u); g.textAlign = 'left'; { const bits = ok ? [['FINISH', `${GM.finishKmh || 0} KM/H`], ['BONUS', '+' + Number(GM.bonus || 0).toLocaleString('en-US')]] : [['OUT AT', `${((sim.s.dist - GM.d0) / 1000).toFixed(2)} KM`]]; if (ok && GM.duel === 'won') bits.push(['KAGE', 'BEATEN']); if (GM.flips) bits.push(['FLIPS', String(GM.flips)]); if (GM.grades.length) bits.push(['GRADES', GM.grades.join(' ')]); if (GM.unlocked) bits.unshift(['NEW', GM.unlocked.replace(' UNLOCKED', '')]); let bx = L + 10 * u; for (const [a2, b2] of bits) { g.font = mono(10.5 * u / k); g.fillStyle = 'rgba(255,138,20,.95)'; g.fillText(a2, bx, yy + 1); bx += g.measureText(a2).width + (a2 ? 7 * u : 0); g.font = mono(13 * u / k); g.fillStyle = '#f6efe4'; g.fillText(b2, bx, yy + 1); bx += g.measureText(b2).width + 18 * u; } }
    /* readout cells */
    yy += 24 * u; const cells = [['DIST KM', ((sim.s.dist - GM.d0) / 1000).toFixed(2)], ['CLOSE PASSES', String(GM.near)], ['RINGS', String(GM.ringN)], ['TOP KM/H', String(Math.round(GM.vmax || 0))], ['BEST CHAIN', 'x' + (GM.bestMult || 1)], ['BANKED', String(GM.banked || 0)]], cw = (R - L - 16 * u) / 3, ch = 50 * u;
    cells.forEach((c, i) => { const cx = L + (i % 3) * (cw + 8 * u), cy = yy + Math.floor(i / 3) * (ch + 8 * u); g.fillStyle = 'rgba(2,6,4,.85)'; g.fillRect(cx, cy, cw, ch); g.strokeStyle = 'rgba(92,242,160,.4)'; g.lineWidth = Math.max(1, k); g.strokeRect(cx, cy, cw, ch); g.fillStyle = AMB; g.fillRect(cx, cy, 3 * u, ch); g.textAlign = 'left'; g.font = mono(10 * u / k); g.fillStyle = 'rgba(255,138,20,.9)'; g.fillText(c[0], cx + 12 * u, cy + 14 * u); g.font = disp(27 * u / k); g.fillStyle = GRN; g.fillText(c[1], cx + 12 * u, cy + 34 * u); });
    /* footer keys */
    yy += ch * 2 + 8 * u + 28 * u; g.textAlign = 'left'; g.font = mono(11.5 * u / k); let fx2 = L; for (const [key, lab] of [['ENTER', 'RIDE AGAIN'], ['X', 'POST ON X'], ['S', 'SAVE CARD'], ['ESC', 'EXIT']]) { const kw = g.measureText(key).width + 12 * u; g.strokeStyle = AMB; g.strokeRect(fx2, yy - 10 * u, kw, 20 * u); g.fillStyle = AMB; g.fillText(key, fx2 + 6 * u, yy + 1); g.fillStyle = 'rgba(246,239,228,.8)'; g.fillText(lab, fx2 + kw + 7 * u, yy + 1); fx2 += kw + g.measureText(lab).width + 24 * u; }
    g.textAlign = 'center'; g.textBaseline = 'alphabetic'; }
  g.restore();
}
stageEl.addEventListener('pointerdown', () => { if (!GM.on) return; if (GM.state === 'crash') gameRewind(); else if (GM.state === 'over') gameStart(); });

/* ---------- per-frame hooks ---------- */
let prevF = 0, prevR = 0;
const origTick = app.tick, origRender = app.render;
app.tick = dt => {
  if (S.photo) return;
  dt = Math.min(dt, .05); S.now += dt; S.flash *= Math.exp(-dt * 9);
  updCinema(dt);
  if (!S.cinema) {
    if (S.gas && !(GM.on && GM.state !== 'run')) { if (BL.target || BL.a > 0) blow(false); else { if (!ctl.ride) { sim.s.v = 0; uiRide(true); } if (+$('speed').value !== 222) uiSpeed(222); } }
    else if (S.brakeKey && ctl.ride) { const kv = Math.round(sim.s.v * 3.6); if (kv < +$('speed').value) uiSpeed(kv); }
  }
  const v0 = ctl.ride ? sim.s.v : 0;
  /* lean and lane position */
  const manual = S.cinema ? 0 : clamp(S.leanKey + S.leanBtn, -1, 1), auto = S.freeze || SL.on || GM.on ? 0 : autopilot(v0), input = manual || auto, tgt = SL.on ? -SL.a * (.1 + .44 * clamp(v0 / 9, 0, 1)) : ctl.ride ? input * .58 * clamp(v0 / 12, 0, 1) : 0;
  const lean0 = S.lean; S.lean += (tgt - S.lean) * Math.min(1, dt * (manual ? 14.3 : 3.6));
  /* wind buffet at speed, countersteer into each lean, wheelspin shimmy on wet ground under power */
  const wetNow = isWet(), spin = 0, buf = ctl.ride && v0 > 30 ? Math.pow(Math.min(v0, 46) / 44, 2) * .004 * (Math.sin(S.now * 5.3) + Math.sin(S.now * 8.9 + 1)) : 0;
  ctl.lean = Math.abs(S.lean) < 1e-4 && !buf ? 0 : S.lean + buf;
  if (ctl.ride) { PH.steer += ((SL.on && !S.cinema ? -.2 * SL.a : PS.a > .03 ? -.2 * PS.a * PS.dir + .02 * Math.sin(S.now * 9) * PS.a : clamp(-(S.lean - lean0) / Math.max(dt, 1e-3) * .1 + S.lean * .14, -.2, .2)) - PH.steer) * Math.min(1, dt * 12); ctl.steer = PH.steer; PH.own = true; } else if (PH.own) { PH.own = false; PH.steer = 0; ctl.steer = +$('steer').value * Math.PI / 180; }
  if (spin > .15) DASH.tc = Math.max(DASH.tc, .15);
  S.latV = SL.on ? 0 : S.lean * (manual ? 17.5 + 4 * clamp((v0 - 30) / 30, 0, 1) : 6.2) * clamp(v0 / 14, 0, 1); S.lat += S.latV * dt * S.ts; if (!manual && !AUTO.side && Math.abs(S.lat) < .05) S.lat *= .9;
  { const lim = GM.on ? GM.lw + 2.35 : 2.05; /* in a run there is a shoulder outside each outer lane, wide enough to pass a car on */ if (Math.abs(S.lat) > lim) { S.lat = Math.sign(S.lat) * lim; S.latV = 0; } }
  carrier.position.z = S.lat; carrier.rotation.y = -Math.atan2(S.latV, Math.max(v0, 6)) * .8 * (1 - SL.a) + Math.sin(S.now * 13) * .022 * spin + (S.cinema ? 0 : SL.a * 1.36) + PS.a * .95 * PS.dir; carrier.rotation.z = 0; carrier.updateMatrixWorld();
  /* slow motion around a bump */
  let slow = false;
  if ((S.slowmo || S.forceSlow) && ctl.ride) { const lead = spec.front.axle.x + Math.max(.9, v0 * .035); for (const b of sim.bumps) { const rel = b.x - sim.s.dist; if (rel < lead && rel > spec.rear.axle.x - 1.2) slow = true; } }
  const finSlow = GM.on && GM.state === 'finish' && S.forceSlow; if (finSlow) slow = true;
  S.ts += ((S.freeze ? 0 : finSlow ? .3 : slow ? .14 : 1) - S.ts) * Math.min(1, dt * (S.freeze ? 4.5 : slow ? 14 : S.ts < .6 && BL.pieces && BL.a > 0 ? 1.6 : 6));
  const sdt = dt * S.ts;
  if (!S.cinema && !(GM.on && GM.state !== 'run') && ctl.ride && (BL.a > 0 || BL.target)) { uiRide(false); BL.rideAfter = true; blow(false); }
  /* flat out, the speed wanders between 160 and 170: it climbs on the straights and eases off through each weave */
  if (ctl.ride && !SL.on && +$('speed').value >= 221) { const n = (Math.sin(S.now * .83) + Math.sin(S.now * 2.1 + 1.3) + Math.sin(S.now * .37 + 2.2)) / 3; ctl.speed = (205 + 17 * clamp(.58 + .62 * n - .9 * Math.abs(S.lean) / .58, 0, 1)) / 3.6; if ($('speedV').textContent !== '205-222 km/h') $('speedV').textContent = '205-222 km/h'; }
  { const base = +$('speed').value; if (ctl.ride && !SL.on && base >= 8 && base < 221) { const q = S.now, n = (Math.sin(q * .71 + 1) + Math.sin(q * 1.9 + 2.4) + Math.sin(q * .29) + .5 * Math.sin(q * 4.3)) / 3.5; ctl.speed = Math.max(1, base + Math.max(1.8, base * .045) * n - 2.5 * Math.abs(S.lean) / .58) / 3.6; S.wand = true; } else if (S.wand && base < 221) { S.wand = false; ctl.speed = base / 3.6; } }
  if (GM.on && GM.state === 'run' && GM.nitro > 0) ctl.speed = 205 / 3.6;
  if (bloom && S.env === 'night' && MAPS[S.map]) { const bk = S.cinema && S.cut !== 'tour' ? 1 - .92 * sstep(49.4, 51.3, cine.t - HOOK) : 1; if (bk < 1 || bk !== S.bk) { S.bk = bk; bloom.strength = MAPS[S.map].bloom[0] * S.bloomK * bk; } }
  updBend(dt); updMasts(); updScopes(dt); updPower(dt, sdt);
  updSlide(dt, sdt);
  origTick(Math.max(sdt, 1e-4));
  /* drive feel: acceleration tapers with drag, each gear change cuts drive for a moment, a lean loads the suspension */
  if (ctl.ride) { const s = sim.s; if (s.ax > 0) s.v -= Math.min(s.ax, .0009 * s.v * s.v * (s.ax / 5) + (DASH.shift > 0 ? s.ax * .85 : 0)) * sdt; s.vz -= 9.8 * (1 / Math.cos(Math.min(.7, Math.abs(S.lean))) - 1) * sdt; }
  /* a zero-length frame makes the suspension sim divide by zero and the bike vanishes: reset it if that ever happens */
  { const s = sim.s; if (![s.z, s.th, s.vz, s.vth, s.tf, s.tr, s.v, s.dist, s.spinF, s.spinR].every(Number.isFinite)) { Object.assign(s, { z: 0, th: 0, vz: 0, vth: 0, df: 0, dr: 0, tf: 0, tr: 0, ax: 0 }); if (!Number.isFinite(s.v)) s.v = ctl.speed; if (!Number.isFinite(s.dist)) s.dist = 0; if (!Number.isFinite(s.spinF) || !Number.isFinite(s.spinR)) s.spinF = s.spinR = 0; }
    if (![S.lean, S.lat, S.ts, S.shake].every(Number.isFinite)) { S.lean = S.lat = S.latV = S.shake = 0; S.ts = 1; } }
  updGame(dt, sdt); updTruck(dt); updGate();
  if (ctl.ride && S.explode > 0) uiExplode(0);
  updExplode(); updBlow(dt);
  const v = ctl.ride ? sim.s.v : 0, d = sim.s.dist;
  /* hits */
  const f = bike.state.frontTravel, r = bike.state.rearTravel, TH = .02;
  if (ctl.ride) {
    if (f > TH && prevF <= TH) { S.shake = Math.max(S.shake, .5); thump(.8); if (S.speedFx) burst(spec.front.axle.x, .03, S.lat, 22, v); }
    if (r > TH && prevR <= TH) { S.shake = Math.max(S.shake, 1); thump(1); if (S.speedFx) burst(spec.rear.axle.x, .03, S.lat, 30, v); }
    if (S.speedFx && Math.abs(S.lean) > .5 && Math.random() < dt * 40) burst(-.1, .04, S.lat + Math.sign(S.lean) * .34, 2, v);
  }
  prevF = f; prevR = r; S.shake *= Math.exp(-dt * 7);
  /* world */
  if (S.env === 'night' && S.mode !== 'blueprint') {
    if (S.map === 'night') {
      for (const s of scroll) s.o.position.x = wrapX(s.x, d);
      for (const m of rails) m.offset.x = (d / 3) % 1;
      for (const fl of flick) { const n = Math.sin(S.now * fl.sp + fl.ph) + Math.sin(S.now * fl.sp * 2.7 + fl.ph * 2); fl.m.color.setScalar(n > 1.2 ? .2 : 1.5); }
      for (const b of beacons) b.o.visible = (S.now + b.ph) % 2.2 < 1.1;
      for (const b of bigSigns) b.t.offset.x = (Math.floor(S.now * b.sp + b.ph) % 2) * .5;
      for (const x of screens) x.offset.y = (S.now * .07) % 1; for (const x of streams) x.t.offset.x = (d / 80 + S.now * x.sp) % 1;
      for (const x of steam) { const u = (S.now * .32 + x.ph) % 1; x.s.position.y = .3 + u * 5.5; x.s.scale.setScalar(1.2 + u * 4.2); x.s.material.opacity = .13 * Math.sin(u * Math.PI); }
    }
    { const M = MAPS[S.map]; if (M && M.built) { for (const s of M.scroll) s.o.position.x = wrapX(s.x, d); for (const x of M.tex) x.t.offset[x.ax] = x.sign * ((d / x.len) % 1); /* only one fal vehicle is on the road at a time: when the current one is well out of view, pick again (bus three times in four) and bring the pick in far ahead */
      { const fv = M.cars.filter(c => c.kind === 'adbus' || c.kind === 'adtruck'); if (fv.length === 2) { const cur = fv.find(c => !c.off) || fv[0], rx = cur.o.position.x; M.falT = (M.falT || 0) + sdt; if (M.falT > 14 && (rx < -70 || rx > 112) && !S.cinema) { M.falT = 0; const pick = Math.random() < .25 ? fv.find(c => c.kind === 'adtruck') : fv.find(c => c.kind === 'adbus'); for (const c of fv) c.off = c !== pick; if (pick.o.userData.recolor) pick.o.userData.recolor(); if (pick !== cur) { pick.wx = d + 112; pick.cur = pick.v; } } } }
      for (const c of M.cars) { if (c.off) { c.o.visible = false; continue; } let want = c.v; if (c.v > 0 && Math.abs(c.o.position.z - S.lat) < 1.5) { const rx = c.o.position.x; if (rx < -2.5 && rx > -16) want = Math.min(c.v, Math.max(0, v - (rx > -9 ? 3 : 0))); }
      /* keep a gap to the vehicle ahead in the same lane, and pull out to pass when stuck */
      { const dir = Math.sign(c.v) || 1, cz = c.o.position.z; let lead = null, lg = 1e9; for (const o of M.cars) { if (o === c || o.off || o.v * c.v <= 0 || Math.abs(o.o.position.z - cz) > 1.7) continue; let gp = (o.wx - c.wx) * dir; gp = ((gp % G) + G) % G; if (gp < lg) { lg = gp; lead = o; } }
        c.hard = 0; if (lead) { const body = ((c.len || 4.6) + (lead.len || 4.6)) / 2, need = body + 2.5 + Math.abs(c.cur == null ? c.v : c.cur) * .45, oc = Math.abs(lead.cur == null ? lead.v : lead.cur); if (lg < need) { want = dir * Math.min(Math.abs(want), oc * (lg < body + 2 ? .8 : 1)); c.blk = (c.blk || 0) + sdt; if (lg < body + .9) c.hard = oc * .75 + .01; } else c.blk = 0; } else c.blk = 0;
        if (c.tz == null) c.tz = cz;
        if (c.v > 0 && c.blk > 1.1 && S.map === 'night' && !TRK.phase && !SL.on && !S.freeze && !GM.on) { for (const cand of [c.tz - 4.7, c.tz + 4.7]) { if (Math.abs(cand) > 4.8) continue; const rx = c.o.position.x; if (Math.abs(S.lat - cand) < 2.3 && rx > -14 && rx < 28) continue; let free = true; for (const o of M.cars) { if (o === c || o.off || o.v <= 0 || Math.abs((o.tz == null ? o.o.position.z : o.tz) - cand) > 1.7) continue; let gp = (o.wx - c.wx); gp = ((gp + G / 2) % G + G) % G - G / 2; if (gp > -13 && gp < 17) { free = false; break; } } if (free) { c.tz = cand; c.blk = 0; break; } } }
        if (c.v > 0) { const dzz = (c.tz - cz) * Math.min(1, sdt * 1.5); c.o.position.z = cz + dzz; c.o.rotation.y = -clamp(dzz / Math.max(sdt, 1e-3) * .035, -.14, .14); } }
      c.cur = c.cur == null ? c.v : c.cur + (want - c.cur) * Math.min(1, sdt * 2.5); if (c.hard) c.cur = Math.sign(c.v) * Math.min(Math.abs(c.cur), c.hard); if (SL.on && c.v > 0) c.cur = v;
      /* nothing shares space with the bike: a car coming up behind holds back, a car just ahead is not run into, and the bike is eased off anything alongside */
      if (c.v > 0 && !GM.on && ctl.ride) { const rx = c.o.position.x, half = (c.len || 4.6) * .56, dz = c.o.position.z - S.lat, adz = Math.abs(dz); if (adz < 1.75) { if (rx <= 0 && rx > -(half + 7)) c.cur = Math.min(c.cur, v - (rx > -(half + 2.6) ? 1.5 : 0)); else if (rx > 0 && rx < half + 7 && (S.cinema || !(S.leanKey || S.leanBtn))) { c.cur = Math.max(c.cur, v + (rx < half + 3 ? 1.5 : 0)); c.push = 2; } } if (Math.abs(rx) < half + 1.4 && adz < 1.65 && !SL.on) S.lat -= Math.sign(dz || 1) * Math.min(1.65 - adz, 4 * sdt); }
      c.wx += c.cur * sdt; c.o.position.x = wrapX(c.wx, d); c.o.visible = !(SL.on && c.v > 0 && c.o.position.x > GATE.rel - 9 && c.o.position.x < GATE.rel + 12) && !(GM.on && c.v > 0); }
      /* last word on spacing: no two vehicles in a lane may overlap, whatever their speeds. The one behind is held off the one ahead, unless it is being shoved along by the bike, in which case the one ahead is moved on too */
      for (let pass = 0; pass < 3; pass++) for (const c of M.cars) { if (c.off) continue; const dir = Math.sign(c.v) || 1, cz = c.o.position.z; for (const o of M.cars) { if (o === c || o.off || o.v * c.v <= 0 || Math.abs(o.o.position.z - cz) > 1.9) continue; let gp = (o.wx - c.wx) * dir; gp = ((gp % G) + G) % G; const min = ((c.len || 4.6) + (o.len || 4.6)) * .56 + .8; if (gp < min) { const fix = min - gp; if (c.push > 0) { o.wx += fix * dir; o.cur = dir * Math.max(Math.abs(o.cur || o.v), Math.abs(c.cur || c.v)); o.push = 2; } else { c.wx -= fix * dir; c.cur = dir * Math.min(Math.abs(c.cur == null ? c.v : c.cur), Math.abs(o.cur == null ? o.v : o.cur)); } c.o.position.x = wrapX(c.wx, d); o.o.position.x = wrapX(o.wx, d); } } }
      for (const c of M.cars) if (c.push > 0) c.push -= sdt * 4; } }
    updRain(sdt, v);
  }
  RIDER.update(v * 3.6, S.lean); updRim(dt, v); updSpray(sdt, v); updTracks(v); updRipples(sdt, v); updMusic(); updLamps(); updBolt(dt);
  { const dark = S.env === 'night' && !['salt', 'coast', 'circuit'].includes(S.map), flat = S.mode === 'blueprint' || S.mode === 'chrome'; HL.spot.intensity = dark && !flat ? 260 : 0; HL.cone.visible = dark && !flat && BL.a === 0; }
  updDash(dt, sdt); updStreaks(sdt, v); updTrail(v); updSparks(Math.max(sdt, dt * .1)); updAudio(v);
  CODE.y += dt * (2.5 + (ctl.ride ? sim.s.v * .22 : 0)) * Math.max(.08, Math.min(1, S.ts));
  skyMat.uniforms.time.value = S.now;
  hud.push({ t: S.now, f, r }); while (hud.length && S.now - hud[0].t > 4) hud.shift();
};
const sp0 = V(0, 0, 0), sq0 = new T.Quaternion(), look = V(0, 0, 0);
const PERF = { last: 0, sum: 0, n: 0, cs: 0, cn: 0 };
app.render = () => {
  /* the film is shown at 24 pictures a second: the world still moves every tick, but a new picture is only drawn every 1/24 s */
  if (S.cinema && S.f24 && !(cine.prep && cine.prep.length)) { const n24 = performance.now(); if (S.t24 && n24 - S.t24 < 1000 / 24 - 3) return; S.t24 = S.t24 && n24 - S.t24 < 90 ? S.t24 + 1000 / 24 : n24; }
  { const now = performance.now(); if (PERF.last && S.cinema && S.ss > 1 && !(cine.prep && cine.prep.length)) { PERF.cs = (PERF.cs || 0) + Math.min(100, now - PERF.last); if (++PERF.cn >= 90) { if (PERF.cs / PERF.cn > 26) { S.ss = 1; renderer.setPixelRatio(1); if (composer) composer.setPixelRatio(1); dispatchEvent(new Event('resize')); } PERF.cs = 0; PERF.cn = 0; } } else if (!S.cinema) { PERF.cs = 0; PERF.cn = 0; }
    if (PERF.last && !S.cinema && !S.photo && !(window.REEL && window.REEL.on && window.REEL.hq)) { PERF.sum += Math.min(100, now - PERF.last); if (++PERF.n >= 90) { const avg = PERF.sum / PERF.n, pr = renderer.getPixelRatio(); PERF.sum = PERF.n = 0; const lo = small ? 1.5 : 1, hi = small ? Math.min(window.devicePixelRatio || 1, 2.5) : basePR, np = avg > 30 && pr > lo ? Math.max(lo, pr - .25) : avg < 14 && pr < hi ? Math.min(hi, pr + .25) : pr; if (np !== pr) { S.pr = np; renderer.setPixelRatio(np); if (composer) composer.setPixelRatio(np); dispatchEvent(new Event('resize')); } } } PERF.last = now; }
  const flat = S.mode === 'blueprint' || S.mode === 'chrome';
  fxg.visible = !flat; if (flat) bumpMeshes.forEach(b => b.visible = false);
  sp0.copy(camera.position); sq0.copy(camera.quaternion); const fov0 = camera.fov; let fov = fov0;
  if (S.cinema) {
    { const lc = S.lastCam || (S.lastCam = { x: cam.p.x, y: cam.p.y, z: cam.p.z }), dj = Math.hypot(cam.p.x - lc.x, cam.p.y - lc.y, cam.p.z - lc.z); if (dj > 2.4 && cine.built && S.now - (S.cutT || 0) > .5) { S.cutT = S.now; sTone('sine', 84, 33, .55, .2, { raw: true }); sNoise('lowpass', 260, 0, .22, .09, { raw: true }); } lc.x = cam.p.x; lc.y = cam.p.y; lc.z = cam.p.z; }
    const pw = 1 - sstep(.12, .75, Math.hypot(cam.p.x + .22, cam.p.y - 1.29, cam.p.z)), z = S.lat * lerp(.55, 1, pw); S.pov = pw; S.inBody = Math.abs(cam.p.x + .2) < .5 && cam.p.y > .45 && cam.p.y < 1.6 && Math.abs(cam.p.z) < .55;
    const ht = S.now, hk = (S.freeze ? .4 : 1) * (1 - pw * .7); camera.position.set(cam.p.x + .014 * hk * Math.sin(ht * 1.3) * Math.sin(ht * .7 + 1), cam.p.y + .011 * hk * Math.sin(ht * 1.7 + 2), cam.p.z + z + .014 * hk * Math.sin(ht * 1.1 + 4)); look.set(cam.t.x + .01 * Math.sin(ht * .9 + 3), cam.t.y + .008 * Math.sin(ht * 1.4), cam.t.z + z); camera.lookAt(look); if (pw > .01) camera.rotateZ(-S.lean * .75 * pw);
    fov = cam.fov * Math.pow(Math.max(1, (16 / 9) / camera.aspect), lerp(.75, .25, pw));
  }
  if (!S.cinema && camera.aspect < 1.2) fov = fov0 * Math.pow(1.2 / camera.aspect, .62);
  if (GM.on) { if (!(GM.fwide && (GM.state === 'finish' || GM.state === 'over'))) camera.position.z += S.lat * .85; fov = GM.fwide && (GM.state === 'finish' || GM.state === 'over') ? (camera.aspect < 1 ? 70 : 50) : (camera.aspect < 1 ? 70 : 52) + 9 * (GM.nk || 0); }
  if (S.speedFx && ctl.ride && !flat) {
    const kmh = sim.s.v * 3.6, amp = .0035 * Math.pow(Math.min(kmh, 170) / 160, 2) + S.shake * .012, t = S.now;
    fov += 8 * sstep(70, 165, kmh);
    camera.position.x += amp * (Math.sin(t * 61) + Math.sin(t * 37.7)); camera.position.y += amp * (Math.sin(t * 53.3) + Math.sin(t * 29.1)) * 1.3;
  }
  if (window.REEL && window.REEL.on) { const f2 = window.REEL.cam(camera, fov); if (f2) fov = f2; }
  /* wrecked: the bike hangs in pieces and the camera walks a slow circle round it */
  if (GM.on && !S.cinema && (GM.state === 'crash' || (GM.state === 'over' && !GM.done))) { { const np = performance.now(); GM.orb = (GM.orb || 0) + (GM.orbP ? Math.min(.05, (np - GM.orbP) / 1000) : 0) * .32; GM.orbP = np; } const e = sstep(0, 1.2, GM.orb / .32), a = Math.PI + GM.orb, r = lerp(7.5, 5.4, e), cx = Math.cos(a) * r, cz = S.lat + Math.sin(a) * r, cy = lerp(camera.position.y, 1.75 + .5 * Math.sin(GM.orb * .7), e); camera.position.set(lerp(camera.position.x, cx, e), cy, lerp(camera.position.z, cz, e)); look.set(0, .85, S.lat); camera.lookAt(look); if (camera.aspect > 1.3) camera.rotateY(.2 * e); fov = lerp(fov, 46, e); } else if (GM.orb || GM.orbP) GM.orb = GM.orbP = 0;
  if (fov !== camera.fov) { camera.fov = fov; camera.updateProjectionMatrix(); }
  camera.updateMatrixWorld();
  { const kmh = sim.s.v * 3.6, amt = S.speedFx && ctl.ride && !S.photo ? .05 * sstep(60, 170, kmh) * Math.min(1, S.ts) * (1 - (S.cinema ? (S.pov || 0) * .65 : 0)) : 0; BLUR.enabled = amt > .004; if (BLUR.enabled) { look.set(0, .55, S.lat).project(camera); BLUR.mat.uniforms.c.value.set(look.x * .5 + .5, look.y * .5 + .5); BLUR.mat.uniforms.amt.value = amt; BLUR.mat.uniforms.asp.value = camera.aspect; } }
  if (S.mode === 'chrome') renderChrome();
  else if (composer && S.mode !== 'blueprint') composer.render();
  else renderer.render(scene, camera);
  if (window.REEL && window.REEL.on && window.REEL.post) window.REEL.post(() => { if (composer && S.mode !== 'blueprint') composer.render(); else renderer.render(scene, camera); });
  drawOverlay();
  if (REC.mr && REC.pending && !(cine.prep && cine.prep.length)) { REC.pending = false; cineRestart(); try { REC.mr.start(500); } catch (e) {} }
  if (REC.mr && REC.ctx && !REC.pending) {
    REC.ctx.drawImage(stageEl, 0, 0, REC.canvas.width, REC.canvas.height); REC.ctx.drawImage(overlay, 0, 0, REC.canvas.width, REC.canvas.height);
    status(`REC ${cine.t.toFixed(1)} / ${total().toFixed(1)} s`);
  }
  camera.position.copy(sp0); camera.quaternion.copy(sq0);
  if (camera.fov !== fov0) { camera.fov = fov0; camera.updateProjectionMatrix(); }
};

/* ---------- controls ---------- */
seg('fmt', v => { S.fmt = v; if (S.cinema || S.photo) { if (REC.mr) stopRec(true); dispatchEvent(new Event('resize')); } });
seg('cut', v => { S.cut = v; if (S.cinema) { if (REC.mr) stopRec(true); exitCinema(); enterCinema(); } });
const setRider = on => { RIDER.on = on; const b = $('riderOn'); b.setAttribute('aria-pressed', on ? 'true' : 'false'); b.textContent = on ? 'Rider on bike' : 'Rider off'; };
$('riderOn').addEventListener('click', () => { RIDER.userSet = true; setRider(!RIDER.on); }); setTimeout(() => { if (!RIDER.userSet && !RIDER.on) setRider(true); }, 1200);
const setOutfit = k => { RIDER.file = k === 'fem' ? 'rider3.js' : k === 'tank' ? 'rider2.js' : 'rider.js'; RIDER.outfit = k; RIDER.who = k === 'fem' ? 'fem' : 'hubie'; try { localStorage.setItem('ignition-rider', k); } catch (e) {} const b = $('outfit'); if (b) b.textContent = k === 'fem' ? 'Rider: Rin' : k === 'tank' ? 'Outfit: Tank + wrap' : 'Outfit: Puffer'; if (RIDER.loaded && RIDER.loaded !== RIDER.file && !(RIDER.loading && !RIDER.mesh)) { if (RIDER.mesh) { RIDER.g.remove(RIDER.mesh); RIDER.mesh.geometry.dispose(); } RIDER.mesh = RIDER.faceGrp = RIDER.logo2 = RIDER.gog = RIDER.wrap = null; RIDER.shell = RIDER.under = null; RIDER.loading = false; window.RIDER_B64 = null; } if (!RIDER.on) setRider(true); }; if ($('outfit')) $('outfit').addEventListener('click', () => { nextRider(); SFX.zip(); });
/* a rider picked while another was still loading is swapped in as soon as that load lands */
setInterval(() => { if (RIDER.mesh && RIDER.loaded && RIDER.outfit && RIDER.loaded !== (RIDER.file || 'rider.js')) setOutfit(RIDER.outfit); }, 600);
const nextRider = () => setOutfit(({ puffer: 'tank', tank: 'fem', fem: 'puffer' })[RIDER.outfit || 'puffer']);
const HEADS = [['goggles', 'Goggles'], ['helmet', 'No goggles'], ['visor', 'No goggles']]; const setHead = k => { RIDER.head = k === 'visor' ? 'helmet' : k; RIDER.visor = k === 'visor'; RIDER.headKey = k; const b = $('visor'); if (b) b.textContent = HEADS.find(h => h[0] === k)[1]; }; setHead('goggles'); if ($('visor')) $('visor').addEventListener('click', () => { const i = HEADS.findIndex(h => h[0] === RIDER.headKey); setHead(HEADS[(i + 1) % 3][0]); if (!RIDER.on) setRider(true); SFX.zip(); });
{ const jh = $('jHue'), js = $('jSat'), upd = () => { RIDER.u.uHS.value.set(+jh.value * Math.PI / 180, +js.value / 100); $('jHueV').textContent = jh.value + '°'; $('jSatV').textContent = js.value + '%'; }; if (jh && js) { jh.addEventListener('input', upd); js.addEventListener('input', upd); } }
$('decals').addEventListener('change', e => setDecals(e.target.checked));
$('music').addEventListener('change', e => { MU.on = e.target.checked; MU.step = -1; });
addEventListener('keydown', e => { const tg = e.target && e.target.tagName; if (e.key && e.key.toLowerCase() === 'q' && !e.repeat && !e.metaKey && !e.ctrlKey && tg !== 'INPUT' && tg !== 'TEXTAREA') powerSlide(); }); if ($('pslide')) $('pslide').addEventListener('click', powerSlide);
{ const dl = document.querySelector('#keys dl'); if (dl) { const a = document.createElement('dt'), b = document.createElement('dd'); a.textContent = 'Q'; b.textContent = 'Power slide'; dl.append(a, b); } }
for (const [id, key] of [['volM', 'volM'], ['volS', 'volS']]) { const e = $(id); if (e) e.addEventListener('input', () => { S[key] = Math.pow(+e.value / 100, 1.6) * 1.25; $(id + 'V').textContent = e.value + '%'; }); }
{ const TR = [['synth', 'Track: Synth drive'], ['jazz', 'Track: Jazz-hop'], ['neon', 'Track: Neon rain'], ['air', 'Track: Night drums']], b = $('track'); MU.track = 'synth'; if (b) b.textContent = TR[0][1]; if (b) b.addEventListener('click', () => { const i = TR.findIndex(q => q[0] === MU.track), n = TR[(i + 1) % TR.length]; MU.track = n[0]; b.textContent = n[1]; MU.step = -1; MU.lastF = 0; if (!MU.on) { $('music').checked = true; MU.on = true; } }); }
$('photo').addEventListener('click', () => photo(!S.photo));
$('pexit').addEventListener('click', () => photo(false));
$('psave').addEventListener('click', saveStill);
$('game').addEventListener('click', () => GM.on ? gameExit() : gameStart()); $('gexit').addEventListener('click', gameExit); $('tPlay').addEventListener('click', () => GM.on ? gameExit() : gameStart());
$('cine').addEventListener('click', () => S.cinema ? exitCinema() : enterCinema());
$('rec').addEventListener('click', () => REC.mr ? stopRec(false) : startRec());
$('rec2').addEventListener('click', () => REC.mr ? stopRec(false) : startRec());
$('exit').addEventListener('click', exitCinema);
$('save').addEventListener('click', saveClip);
$('snd').addEventListener('change', e => setSound(e.target.checked));
$('hudOn').addEventListener('change', e => S.hud = e.target.checked);
$('rain').addEventListener('change', e => S.rain = e.target.checked);
$('slow').addEventListener('change', e => S.slowmo = e.target.checked);
$('sfx').addEventListener('change', e => S.speedFx = e.target.checked);
$('sfx').checked = S.speedFx;
$('explode').addEventListener('input', e => { S.explode = +e.target.value / 100; $('explodeV').textContent = e.target.value + '%'; if (S.explode > 0) uiRide(false); });
$('assemble').addEventListener('click', () => { blowSnap(); uiExplode(0); });
$('blow').addEventListener('click', () => blow(!BL.target));
for (const [id, s] of [['leanL', -1], ['leanR', 1]]) {
  const b = $(id); b.addEventListener('pointerdown', () => { S.leanBtn = s; if (!ctl.ride) uiRide(true); });
  for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) b.addEventListener(ev, () => { if (S.leanBtn === s) S.leanBtn = 0; });
}
const keys = new Set();
addEventListener('keydown', e => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const k = e.key.toLowerCase(), tag = e.target && e.target.tagName, field = tag === 'INPUT' || tag === 'BUTTON';
  if (GM.on) { if (k === 'escape') return gameExit(); if ((k === ' ' || k === 'r') && GM.state === 'crash') { e.preventDefault(); return gameRewind(); } if (k === 'enter' && (GM.state === 'over' || GM.state === 'crash')) return gameStart(); if (k === 's' && GM.state === 'over') return shareCard(); if (k === 'x' && GM.state === 'over') return window.__postX && window.__postX(); if (['c', 'p', 'x', 'enter', 'r', 'b', 'h'].includes(k)) return; }
  else if (k === 'g' && !e.repeat && !S.cinema && !S.photo) return gameStart();
  if (k === 'escape' && S.cinema) return exitCinema();
  if (k === 'escape' && S.photo) return photo(false);
  if (k === 'p' && !e.repeat) return photo(!S.photo);
  if (k === 'a' || k === 'd' || (!field && (k === 'arrowleft' || k === 'arrowright'))) { keys.add(k === 'a' || k === 'arrowleft' ? 'L' : 'R'); S.leanKey = (keys.has('R') ? 1 : 0) - (keys.has('L') ? 1 : 0); if (!field) e.preventDefault(); return; }
  if (!field && (k === 'w' || k === 'arrowup')) { S.gas = true; e.preventDefault(); return; }
  if (!field && (k === 's' || k === 'arrowdown')) { ctl.brake = 7; S.brakeKey = true; e.preventDefault(); return; }
  if (e.repeat) return;
  if (k === 'enter' && !field) { if (!S.cinema) $('ride').click(); }
  else if (k === 'c') S.cinema ? exitCinema() : enterCinema();
  else if (k === 'r') REC.mr ? stopRec(false) : startRec();
  else if (k === 'b') $('bump').click();
  else if (k === 'm') setSound(!A.on);
  else if (k === 'x') blow(!BL.target);
  else if (k === 'h') setRider(!RIDER.on);
  else if (k === ' ' && !field) { ctl.brake = 7; S.brakeKey = true; e.preventDefault(); }
});
addEventListener('keyup', e => {
  const k = e.key.toLowerCase();
  if (k === 'a' || k === 'arrowleft') keys.delete('L'); if (k === 'd' || k === 'arrowright') keys.delete('R');
  S.leanKey = (keys.has('R') ? 1 : 0) - (keys.has('L') ? 1 : 0);
  if ((k === 'w' || k === 'arrowup') && S.gas) { S.gas = false; if (!S.cinema && ctl.ride) uiSpeed(Math.round(sim.s.v * 3.6)); }
  if ((k === ' ' || k === 's' || k === 'arrowdown') && S.brakeKey) { ctl.brake = 0; S.brakeKey = false; }
});
addEventListener('blur', () => { keys.clear(); S.leanKey = 0; S.gas = false; if (S.brakeKey) { ctl.brake = 0; S.brakeKey = false; } });

/* ---------- panel: collapsible groups, shortcut sheet, toasts ---------- */
{ let saved = {}; try { saved = JSON.parse(localStorage.getItem('bench-groups') || '{}'); } catch (e) {}
  document.querySelectorAll('#controls .group').forEach(g => { const l = g.querySelector('.label'); if (!l) return; const key = l.textContent.trim(); l.classList.add('fold'); l.setAttribute('role', 'button'); l.tabIndex = 0;
    const set = c => { g.classList.toggle('closed', c); l.setAttribute('aria-expanded', c ? 'false' : 'true'); }; set(key in saved ? saved[key] : /^(Camera|Bench)/.test(key));
    const tog = () => { const c = !g.classList.contains('closed'); set(c); saved[key] = c; try { localStorage.setItem('bench-groups', JSON.stringify(saved)); } catch (e) {} };
    l.addEventListener('click', tog); l.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); tog(); } }); }); }
let toastT = 0; const toast = t => { const el = $('toast'); el.textContent = t; el.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => el.classList.remove('on'), 1400); };
$('env').addEventListener('click', e => { const b = e.target.closest('button'); if (b && !S.cinema) toast(b.textContent); });
$('mode').addEventListener('click', e => { const b = e.target.closest('button'); if (b && !S.cinema) toast(b.textContent); });
const keysUI = on => { $('keys').hidden = !on; $('keysBtn').setAttribute('aria-expanded', on ? 'true' : 'false'); };
$('keysBtn').addEventListener('click', () => keysUI($('keys').hidden)); $('keysClose').addEventListener('click', () => keysUI(false));
addEventListener('keydown', e => { if (e.key === '?' || (e.key === '/' && e.shiftKey)) keysUI($('keys').hidden); else if (e.key === 'Escape') keysUI(false); });
$('helmet').addEventListener('change', e => RIDER.helmet = e.target.checked);
$('grain').addEventListener('change', e => S.grain = e.target.checked);
$('codeOn').addEventListener('change', e => S.code = e.target.checked);
$('rimOn').addEventListener('change', e => RIM.on = e.target.checked);
$('bloomK').addEventListener('input', e => { S.bloomK = +e.target.value / 100; $('bloomV').textContent = e.target.value + '%'; app.setEnv(S.map); });
$('bars').addEventListener('change', e => S.bars = e.target.checked); { const b0 = $('bars'); b0.checked = true; S.bars = true; S.f24 = true; const lb = document.createElement('label'); lb.className = 'check'; lb.htmlFor = 'f24'; lb.innerHTML = '<input type="checkbox" id="f24" checked>24 fps'; b0.closest('label').after(lb); lb.querySelector('input').addEventListener('change', e => { S.f24 = e.target.checked; }); }

/* ---------- phones: cheaper reflections, touch bar ---------- */
if (small && stage.mirror && stage.mirror.onBeforeRender) { const mm = stage.mirror, ob = mm.onBeforeRender; let n = 0; mm.onBeforeRender = function () { if (n++ % 2 === 0 || REC.mr) ob.apply(this, arguments); }; }
{ const hold = (id, down, upFn) => { const b = $(id); b.addEventListener('pointerdown', e => { e.preventDefault(); down(); }); for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) b.addEventListener(ev, upFn); b.addEventListener('contextmenu', e => e.preventDefault()); };
  hold('tGas', () => { S.gas = true; }, () => { if (S.gas) { S.gas = false; if (!S.cinema && ctl.ride) uiSpeed(Math.round(sim.s.v * 3.6)); } });
  hold('tBrake', () => { ctl.brake = 7; S.brakeKey = true; }, () => { if (S.brakeKey) { ctl.brake = 0; S.brakeKey = false; } });
  hold('tL', () => { S.leanBtn = -1; if (!ctl.ride) uiRide(true); }, () => { if (S.leanBtn === -1) S.leanBtn = 0; });
  hold('tR', () => { S.leanBtn = 1; if (!ctl.ride) uiRide(true); }, () => { if (S.leanBtn === 1) S.leanBtn = 0; });
  $('tCine').addEventListener('click', () => S.cinema ? exitCinema() : enterCinema()); }

document.addEventListener('input', e => { if (A.on && e.target.type === 'range' && A.ctx.currentTime - (A.p.sl || 0) > .04) { A.p.sl = A.ctx.currentTime; const r = (e.target.value - e.target.min) / (e.target.max - e.target.min || 1); SFX.tick2(700 + r * 1500); } }, true);
$('riderOn').addEventListener('click', () => SFX.zip());
document.addEventListener('click', e => { if (A.on && e.target.closest && e.target.closest('button, input[type=checkbox]') && !e.target.closest('#mode, #env')) SFX.tick(); }, true);

if (small) { S.pr = Math.min(window.devicePixelRatio || 1, 2); renderer.setPixelRatio(S.pr); if (composer) composer.setPixelRatio(S.pr); }
/* every decal: sharpest filtering the GPU has */
app.meshes.forEach(m => { const mp = m.userData.mat && m.userData.mat.map; if (mp && isDecal(m)) { mp.anisotropy = QUAL.aniso; mp.needsUpdate = true; const mt = m.userData.mat; if (mt.alphaTest > 0) { mt.alphaToCoverage = true; mt.needsUpdate = true; } } });

/* ---------- boot ---------- */
const fontsReady = document.fonts && document.fonts.load ? Promise.race([Promise.all([document.fonts.load('700 40px "Barlow Condensed"'), document.fonts.load('500 20px "IBM Plex Mono"')]), new Promise(r => setTimeout(r, 1500))]).catch(() => {}) : Promise.resolve();
fontsReady.then(() => { try { buildCity(); } catch (e) { console.error('city', e); } BENDS.dirty = true; });
app.setEnv(stage.kind);
layout();
TRK.react = truckReact; TRK.build = truckBuild; try { cockpitBuild(); } catch (e) { console.error('cockpit', e); }
/* ---------- front door and share card: one button into a run, and a picture of the result worth posting ---------- */
async function shareCard() {
  if (!GM.on || GM.state !== 'over') return; try { await Promise.race([Promise.all(['900 100px "Big Shoulders Display"', '800 60px "Big Shoulders Display"', '700 40px "Chakra Petch"', '600 15px "Chakra Petch"'].map(f => document.fonts.load(f))), new Promise(r => setTimeout(r, 2500))]); } catch (e) {}
  const W = 1600, H = 900, cv = document.createElement('canvas'); cv.width = W; cv.height = H; const g = cv.getContext('2d'), AMB = '#ff8a14', GRN = '#5cf2a0', RED = '#ff3b30', ok = GM.done;
  /* hero frame: put the bike back together and look at it from the front quarter, pushed to the right of the picture */
  try { if (BL.a > 0 || BL.target > 0) { BL.target = 0; blowSnap(); } const cp = camera.position.clone(), cq = camera.quaternion.clone(), cf = camera.fov, z = S.lat || 0, sw = stageEl.width, sh = stageEl.height;
    camera.position.set(3.3, 1.25, z + (z < -1.5 ? 3.4 : -3.4)); camera.lookAt(0, .68, z); /* always shoot from the road side, never from behind the barrier */ camera.fov = 23; camera.setViewOffset(sw, sh, -sw * .27, -sh * .02, sw, sh); camera.updateProjectionMatrix(); app.render();
    const sc = Math.max(W / sw, H / sh); g.drawImage(stageEl, (W - sw * sc) / 2, (H - sh * sc) / 2, sw * sc, sh * sc);
    camera.clearViewOffset(); camera.position.copy(cp); camera.quaternion.copy(cq); camera.fov = cf; camera.updateProjectionMatrix(); app.render(); } catch (e) { g.fillStyle = '#0a0b10'; g.fillRect(0, 0, W, H); }
  const D = s => `700 ${s}px "Barlow Condensed","Arial Narrow",sans-serif`, M = s => `500 ${s}px "IBM Plex Mono",ui-monospace,monospace`; g.textBaseline = 'middle';
  { const gr = g.createLinearGradient(0, 0, W, 0); gr.addColorStop(0, 'rgba(4,5,4,.9)'); gr.addColorStop(.5, 'rgba(4,5,4,.5)'); gr.addColorStop(.72, 'rgba(4,5,4,0)'); g.fillStyle = gr; g.fillRect(0, 0, W, H); g.fillStyle = 'rgba(0,0,0,.14)'; for (let y = 0; y < H; y += 4) g.fillRect(0, y, W, 1); }
  /* plate: a run report sheet. Big figures in a tall industrial face, everything else small, measured and labelled */
  const BS = (s, w) => `${w || 800} ${s}px "Big Shoulders Display","Barlow Condensed","Arial Narrow",sans-serif`, CP = (s, w) => `${w || 600} ${s}px "Chakra Petch","Barlow Condensed",sans-serif`, JP = s => `600 ${s}px "Hiragino Sans","Yu Gothic","Noto Sans CJK JP","Noto Sans JP",sans-serif`;
  const x = 64, y = 64, pw = 800, ph = H - 128, cc = 26, plate = () => { g.beginPath(); g.moveTo(x + cc, y); g.lineTo(x + pw, y); g.lineTo(x + pw, y + ph - cc); g.lineTo(x + pw - cc, y + ph); g.lineTo(x, y + ph); g.lineTo(x, y + cc); g.closePath(); };
  plate(); g.fillStyle = 'rgba(5,6,5,.92)'; g.fill(); g.save(); plate(); g.clip(); g.strokeStyle = 'rgba(255,138,20,.06)'; g.lineWidth = 1.2; { const r = 22, hx = r * 1.732, hy = r * 1.5; for (let ry = 0, yy = y - r; yy < y + ph + r; yy += hy, ry++) for (let xx = x - hx + (ry % 2 ? hx / 2 : 0); xx < x + pw + hx; xx += hx) { g.beginPath(); for (let q = 0; q < 6; q++) { const a = Math.PI / 3 * q + Math.PI / 6; g[q ? 'lineTo' : 'moveTo'](xx + r * Math.cos(a), yy + r * Math.sin(a)); } g.closePath(); g.stroke(); } }
  { const hh = 14; g.fillStyle = AMB; g.fillRect(x, y, pw, hh); g.fillStyle = '#050605'; for (let xx = x - hh; xx < x + pw; xx += hh * 2.2) { g.beginPath(); g.moveTo(xx, y + hh); g.lineTo(xx + hh, y); g.lineTo(xx + hh * 2, y); g.lineTo(xx + hh, y + hh); g.closePath(); g.fill(); } } g.restore(); plate(); g.strokeStyle = AMB; g.lineWidth = 2.5; g.stroke();
  const L = x + 40, R = x + pw - 40, dist = (sim.s.dist - GM.d0) / 1000, runKm = GM.LEN / 1000, tr = GM.trace || [];
  const cross = (cx2, cy2, s2, col) => { g.strokeStyle = col || 'rgba(255,138,20,.8)'; g.lineWidth = 1.5; g.beginPath(); g.moveTo(cx2 - s2, cy2); g.lineTo(cx2 + s2, cy2); g.moveTo(cx2, cy2 - s2); g.lineTo(cx2, cy2 + s2); g.stroke(); };
  /* side rail of ticks and a serial strip down the left edge */
  { g.fillStyle = 'rgba(255,138,20,.55)'; for (let i2 = 0; i2 < 58; i2++) g.fillRect(x + 12, y + 44 + i2 * 12, i2 % 5 ? 6 : 12, 1.5); g.save(); g.translate(x + pw - 14, y + ph - 60); g.rotate(-Math.PI / 2); g.font = M(11); g.textAlign = 'left'; g.fillStyle = 'rgba(246,239,228,.38)'; g.fillText(`RUN LOG  ${stamp()}  /  NEAR MISS  /  SHEET 07`, 0, 0); g.restore(); cross(x + pw - 22, y + 40, 7); cross(x + 22, y + ph - 22, 7); }
  /* header */
  let yy = y + 62; g.fillStyle = AMB; g.fillRect(L, yy - 19, 50, 38); g.fillStyle = '#050605'; g.font = M(21); g.textAlign = 'center'; g.fillText('07', L + 25, yy + 1); g.textAlign = 'left'; g.fillStyle = AMB; g.font = CP(34, 700); g.fillText('RUN REPORT', L + 66, yy + 2); const hw3 = g.measureText('RUN REPORT').width; g.font = JP(17); g.fillStyle = 'rgba(255,138,20,.6)'; g.fillText('走行記録', L + 80 + hw3, yy + 2);
  { g.font = M(15); const st = ok ? 'COMPLETE' : 'TERMINATED', tw = g.measureText(st).width + 28; g.strokeStyle = ok ? GRN : RED; g.lineWidth = 1.5; g.strokeRect(R - tw, yy - 15, tw, 30); g.fillStyle = ok ? GRN : RED; g.fillRect(R - tw, yy - 15, 6, 30); g.textAlign = 'right'; g.fillText(st, R - 10, yy + 1); g.font = M(11); g.fillStyle = 'rgba(246,239,228,.45)'; g.fillText('STATUS', R - tw - 10, yy + 1); }
  yy += 34; g.strokeStyle = 'rgba(255,138,20,.55)'; g.lineWidth = 1.5; g.beginPath(); g.moveTo(L, yy); g.lineTo(R, yy); g.stroke(); g.fillStyle = AMB; g.fillRect(L, yy - 2, 70, 4);
  yy += 20; g.textAlign = 'left'; g.font = M(11.5); g.fillStyle = 'rgba(246,239,228,.5)'; g.fillText(`AKIRA: IGNITION   ///   NIGHT EXPRESSWAY   ///   ${runKm.toFixed(2)} KM   ///   TRAFFIC LIVE`, L, yy); g.textAlign = 'right'; g.fillText(ok ? 'CAUSE  --' : `CAUSE  ${GM.why === 'gate' ? 'BARRIER' : GM.why === 'tanker' ? 'TANKER' : GM.why === 'rival' ? 'RIVAL' : GM.why === 'obstacle' ? 'LOW OBSTACLE' : 'TRAFFIC'}`, R, yy);
  /* score */
  yy += 34; g.textAlign = 'left'; g.font = CP(15, 600); g.fillStyle = AMB; g.fillText(GM.newBest ? 'SCORE  ▲ NEW RECORD' : 'SCORE', L, yy); g.font = JP(13); g.fillStyle = 'rgba(255,138,20,.55)'; g.fillText('得点', L + (GM.newBest ? 196 : 66), yy); g.textAlign = 'right'; g.font = M(11.5); g.fillStyle = 'rgba(246,239,228,.5)'; g.fillText(`PREV BEST  ${String(GM.newBest ? (GM.prevBest || 0) : GM.best).padStart(6, '0')}`, R, yy);
  yy += 132; { const s6 = String(Math.round(GM.score)).padStart(6, '0'), lead = s6.match(/^0*/)[0].length; g.font = BS(236, 900); g.textAlign = 'left'; let cx2 = L - 6; const cwd = Math.min(g.measureText('0').width + 6, (R - L - 70) / 6); for (let i2 = 0; i2 < 6; i2++) { const dim = i2 < lead && i2 < 5; g.fillStyle = dim ? 'rgba(246,239,228,.13)' : '#f6efe4'; g.shadowColor = AMB; g.shadowBlur = dim ? 0 : 30; g.textAlign = 'center'; g.fillText(s6[i2], cx2 + cwd / 2, yy, cwd); cx2 += cwd; } g.shadowBlur = 0; g.textAlign = 'left'; g.font = CP(20, 700); g.fillStyle = AMB; g.fillText('PTS', cx2 + 10, yy + 72); g.font = M(10.5); g.fillStyle = 'rgba(246,239,228,.4)'; g.fillText('x' + (GM.bestMult || 1), cx2 + 10, yy - 78); g.fillText('PEAK', cx2 + 10, yy - 92); }
  /* distance rule: where the run ended on the 3 km */
  yy += 124; { const bx2 = L, bw2 = R - L, f = clamp(dist / runKm, 0, 1); g.fillStyle = 'rgba(246,239,228,.2)'; g.fillRect(bx2, yy, bw2, 2); g.fillStyle = ok ? GRN : AMB; g.fillRect(bx2, yy - 2, bw2 * f, 6); for (let i2 = 0; i2 <= 30; i2++) { g.fillStyle = 'rgba(246,239,228,.45)'; g.fillRect(bx2 + bw2 * i2 / 30, yy + 8, 1.5, i2 % 5 ? 5 : 10); } g.font = M(10.5); g.textAlign = 'left'; g.fillStyle = 'rgba(246,239,228,.5)'; g.fillText('0', bx2, yy + 28); g.textAlign = 'right'; g.fillText(runKm.toFixed(2) + ' KM  FINISH', bx2 + bw2, yy + 28); const mx2 = bx2 + bw2 * f; g.fillStyle = ok ? GRN : RED; g.beginPath(); g.moveTo(mx2, yy - 6); g.lineTo(mx2 - 7, yy - 18); g.lineTo(mx2 + 7, yy - 18); g.closePath(); g.fill(); g.textAlign = f > .8 ? 'right' : 'left'; g.font = M(11.5); g.fillText(`${ok ? 'FINISHED' : 'OUT'}  ${dist.toFixed(2)} KM`, mx2 + (f > .8 ? -14 : 14), yy - 13); }
  /* speed trace across the run */
  yy += 44; { const bx2 = L, bw2 = R - L, bh2 = 78; g.fillStyle = 'rgba(2,6,4,.9)'; g.fillRect(bx2, yy, bw2, bh2); g.strokeStyle = 'rgba(92,242,160,.35)'; g.lineWidth = 1.5; g.strokeRect(bx2, yy, bw2, bh2); g.strokeStyle = 'rgba(92,242,160,.12)'; g.lineWidth = 1; for (let i2 = 1; i2 < 12; i2++) { g.beginPath(); g.moveTo(bx2 + bw2 * i2 / 12, yy); g.lineTo(bx2 + bw2 * i2 / 12, yy + bh2); g.stroke(); } for (let i2 = 1; i2 < 3; i2++) { g.beginPath(); g.moveTo(bx2, yy + bh2 * i2 / 3); g.lineTo(bx2 + bw2, yy + bh2 * i2 / 3); g.stroke(); }
    if (tr.length > 2) { const vm = 240, n2 = tr.length, px = i2 => bx2 + 6 + (bw2 - 12) * i2 / (n2 - 1), py = v2 => yy + bh2 - 6 - (bh2 - 12) * clamp(v2 / vm, 0, 1); g.beginPath(); for (let i2 = 0; i2 < n2; i2++) g[i2 ? 'lineTo' : 'moveTo'](px(i2), py(tr[i2][0])); g.lineTo(px(n2 - 1), yy + bh2 - 2); g.lineTo(px(0), yy + bh2 - 2); g.closePath(); g.fillStyle = 'rgba(92,242,160,.12)'; g.fill(); g.beginPath(); for (let i2 = 0; i2 < n2; i2++) g[i2 ? 'lineTo' : 'moveTo'](px(i2), py(tr[i2][0])); g.strokeStyle = GRN; g.lineWidth = 2.5; g.shadowColor = GRN; g.shadowBlur = 8; g.stroke(); g.shadowBlur = 0; g.fillStyle = AMB; for (let i2 = 0; i2 < n2; i2++) if (tr[i2][1] > 1) g.fillRect(px(i2) - 1, yy + bh2 - 2 - 3 * tr[i2][1], 2.5, 3 * tr[i2][1]); let pk = 0; for (let i2 = 1; i2 < n2; i2++) if (tr[i2][0] > tr[pk][0]) pk = i2; cross(px(pk), py(tr[pk][0]), 6, '#f6efe4'); }
    g.font = M(10.5); g.textAlign = 'left'; g.fillStyle = 'rgba(92,242,160,.8)'; g.fillText('SPEED TRACE  KM/H', bx2 + 10, yy + 13); g.fillStyle = 'rgba(255,138,20,.9)'; g.fillText('▮ CHAIN', bx2 + 170, yy + 13); g.textAlign = 'right'; g.fillStyle = 'rgba(246,239,228,.5)'; g.fillText(`${GM.t ? GM.t.toFixed(1) : '0.0'} S`, bx2 + bw2 - 10, yy + 13); yy += bh2; }
  /* readout cells, each with its own little gauge */
  yy += 14; const cells = [['TOP KM/H', '最高速', String(Math.round(GM.vmax || 0)), (GM.vmax || 0) / 240], ['BEST CHAIN', '連鎖', 'x' + (GM.bestMult || 1), ((GM.bestMult || 1) - 1) / 7], ['CLOSE PASSES', '接近', String(GM.near || 0), (GM.near || 0) / 30], ['POWER SLIDES', '滑走', String(GM.slides || 0), (GM.slides || 0) / 10]], cw = (R - L - 36) / 4, ch = 96;
  cells.forEach((c, i) => { const cx = L + i * (cw + 12), cy = yy; g.fillStyle = 'rgba(2,6,4,.9)'; g.fillRect(cx, cy, cw, ch); g.strokeStyle = 'rgba(92,242,160,.4)'; g.lineWidth = 1.5; g.strokeRect(cx, cy, cw, ch); g.fillStyle = AMB; g.fillRect(cx, cy, 5, ch); g.textAlign = 'left'; g.font = M(11.5); g.fillStyle = 'rgba(255,138,20,.95)'; g.fillText(c[0], cx + 16, cy + 17); g.textAlign = 'right'; g.font = JP(11); g.fillStyle = 'rgba(255,138,20,.5)'; g.fillText(c[1], cx + cw - 10, cy + 17); g.textAlign = 'left'; g.font = BS(60, 800); g.fillStyle = GRN; g.fillText(c[2], cx + 15, cy + 55, cw - 28); const segs = 12, on = Math.round(clamp(c[3], 0, 1) * segs), sw2 = (cw - 30) / segs; for (let s2 = 0; s2 < segs; s2++) { g.fillStyle = s2 < on ? (s2 > 9 ? RED : GRN) : 'rgba(92,242,160,.16)'; g.fillRect(cx + 16 + s2 * sw2, cy + ch - 13, sw2 - 3, 5); } });
  /* sign-off */
  yy += ch + 44; g.textAlign = 'left'; g.font = BS(46, 900); { const tw = g.measureText('BEAT THIS.').width; g.fillStyle = '#f2d21c'; g.beginPath(); g.moveTo(L, yy - 31); g.lineTo(L + tw + 44, yy - 31); g.lineTo(L + tw + 30, yy + 31); g.lineTo(L, yy + 31); g.closePath(); g.fill(); g.fillStyle = '#050605'; g.fillText('BEAT THIS.', L + 16, yy + 3); g.fillStyle = 'rgba(246,239,228,.35)'; for (let b2 = 0, bx3 = L + tw + 62; b2 < 22; b2++) { const w2 = [2, 1, 3, 1, 2, 4, 1, 2][b2 % 8]; g.fillRect(bx3, yy - 22, w2, 44); bx3 += w2 + 3; } }
  g.textAlign = 'right'; g.font = CP(42, 700); const hw2 = g.measureText('@hubie').width; g.fillStyle = '#19e3ff'; g.fillText('@hubie', R, yy - 4); g.font = M(11.5); g.fillStyle = 'rgba(246,239,228,.6)'; g.fillText('BUILT BY', R - hw2 - 14, yy - 12); g.fillText('ON X', R - hw2 - 14, yy + 6); g.fillStyle = 'rgba(25,227,255,.6)'; g.fillRect(R - hw2, yy + 24, hw2, 2);
  /* subject brackets round the bike, and the fal credit */
  { const bx = 930, by = 150, bw = 606, bh = 560, n = 46; g.strokeStyle = AMB; g.lineWidth = 3; for (const [px, py, sx, sy] of [[bx, by, 1, 1], [bx + bw, by, -1, 1], [bx, by + bh, 1, -1], [bx + bw, by + bh, -1, -1]]) { g.beginPath(); g.moveTo(px + sx * n, py); g.lineTo(px, py); g.lineTo(px, py + sy * n); g.stroke(); } g.textAlign = 'left'; g.font = M(15); g.fillStyle = AMB; g.fillText('SUBJECT  /  PROTOTYPE BIKE', bx + 14, by - 18); g.textAlign = 'right'; g.fillStyle = GRN; g.fillText(`${Math.round(GM.vmax || 0)} KM/H PEAK`, bx + bw - 14, by - 18); g.strokeStyle = 'rgba(92,242,160,.5)'; g.lineWidth = 1.5; for (let i2 = 0; i2 <= 10; i2++) { g.beginPath(); g.moveTo(bx + bw + 14, by + bh * i2 / 10); g.lineTo(bx + bw + (i2 % 5 ? 22 : 32), by + bh * i2 / 10); g.stroke(); } }
  { const md = medalOf(GM.score), mx = 1010, my = 772, col = md ? md[1] : 'rgba(246,239,228,.35)', hexp = (r2) => { g.beginPath(); for (let q = 0; q < 6; q++) { const a = Math.PI / 3 * q + Math.PI / 6; g[q ? 'lineTo' : 'moveTo'](mx + r2 * Math.cos(a), my + r2 * Math.sin(a)); } g.closePath(); };
    hexp(62); g.fillStyle = 'rgba(5,6,5,.82)'; g.fill(); g.strokeStyle = col; g.lineWidth = 3; g.stroke(); hexp(52); g.lineWidth = 1.2; g.stroke(); g.textAlign = 'center'; g.fillStyle = col; g.font = BS(md ? (md[0].length > 6 ? 21 : 27) : 20, 900); g.fillText(md ? md[0] : 'UNRANKED', mx, my + 1, 92); g.font = M(10); g.fillText('CLASS', mx, my - 26); g.fillText(md ? '★' : '--', mx, my + 28);
    g.textAlign = 'left'; g.font = M(12); g.fillStyle = 'rgba(246,239,228,.6)'; const notes = []; if (GM.rival === 'knocked out') notes.push(`RIVAL ${RIVAL.name} KNOCKED OUT`); else if (GM.rival === 'passed') notes.push(`RIVAL ${RIVAL.name} PASSED`); else if (GM.rival === 'escaped') notes.push(`RIVAL ${RIVAL.name} ESCAPED`); if (GM.grades && GM.grades.length) notes.unshift(`GRADES  ${GM.grades.join(' / ')}`); if (GM.duel) notes.push(GM.duel === 'won' ? `BEAT ${RIVAL.name} TO THE LINE` : `${RIVAL.name} TOOK THE LINE`); if (GM.slidN) notes.push(`SLID UNDER  ${GM.slidN} OF 3`); if (GM.trapBest) notes.push(`SPEED TRAP  ${GM.trapBest} KM/H`); if (GM.splits) notes.push(`LANE SPLITS  ${GM.splits}`); if (LIV.i) notes.push(`LIVERY  ${LIV.list[LIV.i][0]}`); if (GM.heatT > 0) notes.push(`HEAT  ${GM.heatT.toFixed(1)} S`); if (GM.draft > 0) notes.push(`SLIPSTREAM  ${GM.draft.toFixed(1)} S`); notes.slice(0, 6).forEach((n2, i2, arr) => g.fillText(n2, mx + 82, my - (arr.length - 1) * 9 + i2 * 18)); }
  g.textAlign = 'right'; g.font = M(18); g.fillStyle = 'rgba(246,239,228,.8)'; const lg = $('fallogo'); if (lg && lg.naturalWidth) { const k2 = 46 / lg.naturalHeight, lw = lg.naturalWidth * k2; try { g.drawImage(lg, W - 70 - lw, H - 122, lw, 46); } catch (e) {} g.fillText('BUILT WITH', W - 86 - lw, H - 98); } else { g.font = D(46); g.fillStyle = '#f1ece6'; g.fillText('fal', W - 70, H - 98); g.font = M(18); g.fillStyle = 'rgba(246,239,228,.8)'; g.fillText('BUILT WITH', W - 130, H - 98); }
  const blob = await new Promise(r => cv.toBlob(r, 'image/png')); if (!blob) return; SFX.shutter && SFX.shutter(); await saveBlob(`${stamp()}-akira-ignition-run-${Math.round(GM.score)}.png`, blob, t2 => { gPop(String(t2).toUpperCase().slice(0, 40), '#19e3ff'); });
}
{ const fl = document.createElement('link'); fl.rel = 'stylesheet'; fl.href = 'https://fonts.googleapis.com/css2?family=Big+Shoulders+Display:wght@800;900&family=Chakra+Petch:wght@600;700&display=swap'; document.head.appendChild(fl); }
{ const css = 'font:700 15px "Barlow Condensed","Arial Narrow",sans-serif;letter-spacing:.12em;text-transform:uppercase;border:1px solid rgba(241,236,230,.35);background:rgba(12,13,16,.82);color:#f1ece6;padding:12px 18px;cursor:pointer;border-radius:2px;';
  /* in-run buttons: slide for touch, and the card once the run is over */
  const bs = document.createElement('button'); bs.type = 'button'; bs.id = 'gslide'; bs.textContent = 'Slide'; bs.style.cssText = css + 'position:fixed;left:14px;bottom:176px;z-index:30;display:none;border-color:#19e3ff;color:#19e3ff;'; bs.addEventListener('pointerdown', e => { e.stopPropagation(); e.preventDefault(); powerSlide(); }); document.body.appendChild(bs);
  /* post on X: a real link, so the browser treats it as the viewer's own click. X cannot take an image through a link, so the card is saved at the same moment for attaching */
  const SHARE_URL = /claude\.ai|claudeusercontent|localhost|^$/.test(location.hostname) ? 'https://claude.ai/artifact/UJesduK6o5wppSRs6eApRp' : location.origin + location.pathname   /* hosted anywhere else (GitHub Pages), share that address */, postText = () => `${Math.round(GM.score).toLocaleString('en-US')} points on AKIRA: IGNITION, built by @hubie with fal. Top speed ${Math.round(GM.vmax || 0)} km/h, best chain x${GM.bestMult || 1}. Beat this.`, postHref = () => 'https://x.com/intent/post?text=' + encodeURIComponent(postText()) + '&url=' + encodeURIComponent(SHARE_URL);
  const bx = document.createElement('a'); bx.id = 'gpost'; bx.textContent = 'Post on X'; bx.target = '_blank'; bx.rel = 'noopener'; bx.href = postHref(); bx.style.cssText = css + 'position:fixed;left:50%;transform:translateX(-104%);bottom:9%;z-index:30;display:none;text-decoration:none;background:#f1ece6;color:#050605;border-color:#f1ece6;'; bx.addEventListener('pointerdown', e => { e.stopPropagation(); bx.href = postHref(); }); bx.addEventListener('click', () => { bx.href = postHref(); try { navigator.clipboard && navigator.clipboard.writeText(postText() + ' ' + SHARE_URL); } catch (e) {} gPop('CARD SAVED. ATTACH IT TO THE POST.', '#19e3ff', true); setTimeout(shareCard, 60); }); document.body.appendChild(bx);
  window.__postX = () => bx.click();
  const bc = document.createElement('button'); bc.type = 'button'; bc.id = 'gcard'; bc.textContent = 'Save card'; bc.style.cssText = css + 'position:fixed;left:50%;transform:translateX(4%);bottom:9%;z-index:30;display:none;border-color:#f2d21c;color:#f2d21c;'; bc.addEventListener('pointerdown', e => { e.stopPropagation(); e.preventDefault(); shareCard(); }); document.body.appendChild(bc);
  setInterval(() => { const touch = matchMedia('(pointer: coarse)').matches; bs.style.display = GM.on && GM.state === 'run' && touch ? 'block' : 'none'; bs.style.opacity = (GM.slideCd || 0) > 0 ? .35 : 1; const ov = GM.on && GM.state === 'over'; bc.style.display = bx.style.display = ov ? 'block' : 'none'; { const lf = innerWidth > 900 ? '205px' : '50%', bt = innerWidth > 900 ? '21%' : ''; if (bx.style.left !== lf) { bx.style.left = bc.style.left = lf; bx.style.bottom = bc.style.bottom = bt; } } if (ov) { const h = postHref(); if (bx.href !== h) bx.href = h; } }, 150);
  /* the front door: shown once per visit, never while a film or run is already going */
  const door = document.createElement('div'); door.id = 'door'; door.style.cssText = 'position:fixed;inset:0;z-index:9999;display:flex;align-items:flex-end;justify-content:flex-start;background:linear-gradient(90deg,rgba(6,7,10,.93),rgba(6,7,10,.72) 45%,rgba(6,7,10,.18) 78%,rgba(6,7,10,0));padding:clamp(22px,6vw,76px);';
  { const ds = document.createElement('style'); ds.textContent = `body.dooropen .rail, body.dooropen #touchbar, body.dooropen #toggle, body.dooropen #builton, body.dooropen #toast, body.dooropen #doorOpen { visibility: hidden !important; }
#door .dbtn { all: unset; box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center; height: 54px; padding: 0 24px; font: 700 17px "Barlow Condensed","Arial Narrow",sans-serif; letter-spacing: .14em; text-transform: uppercase; color: #f1ece6; border: 1px solid rgba(241,236,230,.32); background: rgba(12,13,16,.6); cursor: pointer; transition: background .15s, border-color .15s; }
#door .dbtn:hover, #door .dbtn:focus-visible { border-color: #f1ece6; background: rgba(241,236,230,.1); }
#door .dbtn.go { background: #e0232b; border-color: #e0232b; color: #fff; font-size: 24px; padding: 0 46px; }
#door .dbtn.go:hover, #door .dbtn.go:focus-visible { background: #f0343c; border-color: #f0343c; }
#door .keys { display: flex; flex-wrap: wrap; gap: 6px 22px; margin: 0 0 26px; font: 500 12px "IBM Plex Mono",ui-monospace,monospace; letter-spacing: .06em; text-transform: uppercase; color: rgba(241,236,230,.6); }
#door .keys b { font-weight: 500; color: #19e3ff; margin-right: 8px; }
#door .dopts { display: flex; flex-wrap: wrap; gap: 6px 8px; margin-top: 14px; max-width: 520px; }
#door .dopt { all: unset; box-sizing: border-box; cursor: pointer; font: 500 11px "IBM Plex Mono",ui-monospace,monospace; letter-spacing: .08em; text-transform: uppercase; color: rgba(241,236,230,.75); border: 1px solid rgba(241,236,230,.22); padding: 7px 10px; background: rgba(12,13,16,.5); }
#door .dopt:hover, #door .dopt:focus-visible { border-color: #19e3ff; color: #19e3ff; }
#door .dopt b { font-weight: 500; color: #19e3ff; }
@media (max-width: 560px) { #door .dbtn { height: 48px; padding: 0 16px; font-size: 15px; } #door .dbtn.go { flex: 1 1 100%; font-size: 22px; } }`; document.head.appendChild(ds); }
  door.innerHTML = '<div style="max-width:560px;color:#f1ece6"><div style="width:44px;height:5px;background:#e0232b;margin-bottom:18px"></div><div style="font:700 clamp(44px,7.4vw,92px)/.92 \'Barlow Condensed\',\'Arial Narrow\',sans-serif;letter-spacing:.01em">AKIRA: IGNITION</div><div style="font:400 clamp(15px,1.5vw,18px)/1.5 \'Barlow Condensed\',\'Arial Narrow\',sans-serif;letter-spacing:.03em;color:rgba(241,236,230,.82);margin:16px 0 14px;max-width:440px">4 km of night traffic. Pass close to build a multiplier, tail a car for slipstream points, power slide to bank it, to get under what blocks the road, and to knock the rival out. Crash and it is gone.</div><div class="keys"><span><b>A / D</b>lean</span><span><b>Q</b>power slide</span><span><b>Enter</b>restart</span></div><div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center"><button type="button" class="dbtn go" id="doorPlay">Play</button><button type="button" class="dbtn" id="doorFilm">Watch the film</button><button type="button" class="dbtn" id="doorGarage">Garage</button></div><div class="dopts"><button type="button" class="dopt" id="doorDiff"></button><button type="button" class="dopt" id="doorRider"></button><button type="button" class="dopt" id="doorLivery"></button><button type="button" class="dopt" id="doorSet"></button><button type="button" class="dopt" id="doorMusic"></button><button type="button" class="dopt" id="doorTrack"></button></div><div id="doorBest" style="font:500 12px \'IBM Plex Mono\',ui-monospace,monospace;letter-spacing:.08em;color:rgba(241,236,230,.55);margin-top:18px;min-height:14px"></div></div>';
  const doorOpts = () => { const q = id => door.querySelector(id), tb = $('track'); if (q('#doorLivery')) q('#doorLivery').innerHTML = 'Livery <b>' + LIV.list[LIV.i][0] + '</b>'; if (q('#doorDiff')) { const D = DF(); q('#doorDiff').innerHTML = 'Difficulty <b>' + D.label + '</b> <span style="opacity:.6">x' + D.score + ' pts</span>'; q('#doorDiff').style.setProperty('border-color', GOPT.diff === 'hard' ? '#e0232b' : GOPT.diff === 'easy' ? '#5cf2a0' : ''); } if (q('#doorSet')) q('#doorSet').innerHTML = 'Sound <b>' + GOPT.sets[GOPT.set].label + '</b>'; if (q('#doorMusic')) q('#doorMusic').innerHTML = 'Game music <b>' + GOPT.musics[GOPT.music] + '</b>'; if (q('#doorTrack')) q('#doorTrack').innerHTML = 'Track <b>' + (tb ? tb.textContent.replace(/^Track:\s*/i, '') : 'Jazz-hop') + '</b>'; if (q('#doorRider')) q('#doorRider').innerHTML = 'Rider <b>' + (RIDER.who === 'fem' ? 'Rin' : RIDER.outfit === 'tank' ? 'Hubie, tank' : 'Hubie, puffer') + '</b>'; };
  const cyc = (o, cur) => { const ks = Object.keys(o); return ks[(ks.indexOf(cur) + 1) % ks.length]; };
  const shut = () => { door.remove(); document.body.classList.remove('dooropen'); };
  /* a way back: the menu button stays on the bench whenever the door is closed */
  const mb = document.createElement('button'); mb.type = 'button'; mb.id = 'doorOpen'; mb.textContent = 'Play / Menu'; mb.style.cssText = css + 'position:fixed;left:16px;top:88px;z-index:40;display:none;padding:9px 14px;font-size:13px;'; document.body.appendChild(mb); for (const [k2, v2] of [['background', '#e0232b'], ['border-color', '#e0232b'], ['color', '#fff']]) mb.style.setProperty(k2, v2, 'important'); mb.addEventListener('click', () => { if (!door.isConnected) arm(true); });
  setInterval(() => { mb.style.display = !door.isConnected && !GM.on && !S.cinema && !document.body.classList.contains('photo') ? 'block' : 'none'; }, 200);
  let wired = false; const arm = () => { if (S.cinema || GM.on || document.body.classList.contains('photo')) return; document.body.appendChild(door); document.body.classList.add('dooropen'); { const be = door.querySelector('#doorBest'); if (be) be.innerHTML = (GM.best ? 'YOUR BEST &nbsp;<span style="color:#f2a51d">' + Number(GM.best).toLocaleString('en-US') + '</span>' : '') + ((GM.streak || 0) > 0 ? ' &nbsp;&nbsp; STREAK &nbsp;<span style="color:#f2c21c">' + Math.min(3, GM.streak) + ' / 3</span>' + (GM.streak >= 3 ? ' &nbsp;NEXT RUN STARTS AT x2' : '') : ''); doorOpts(); } if (wired) return; wired = true; { const pb = door.querySelector('#doorPlay'); pb.addEventListener('click', () => { if (!A.on && $('snd')) $('snd').click(); shut(); gameStart(); }); } door.querySelector('#doorFilm').addEventListener('click', () => { shut(); enterCinema(); }); door.querySelector('#doorDiff').addEventListener('click', () => { GOPT.diff = cyc(DIFF, GOPT.diff); try { localStorage.setItem('ignition-diff', GOPT.diff); } catch (e) {} doorOpts(); }); door.querySelector('#doorSet').addEventListener('click', () => { GOPT.set = cyc(GOPT.sets, GOPT.set); try { localStorage.setItem('ignition-sndset', GOPT.set); } catch (e) {} doorOpts(); if (!A.on && $('snd')) $('snd').click(); const k0 = GOPT.sets[GOPT.set]; sTone(k0.soft ? 'triangle' : 'square', 660, 0, .12, .07 * k0.k, { cut: k0.cut || undefined, rev: .3 + k0.rev, raw: true }); sTone(k0.soft ? 'triangle' : 'square', 990, 0, .16, .06 * k0.k, { at: .1, cut: k0.cut || undefined, rev: .3 + k0.rev, raw: true }); }); door.querySelector('#doorMusic').addEventListener('click', () => { GOPT.music = cyc(GOPT.musics, GOPT.music); try { localStorage.setItem('ignition-gmusic', GOPT.music); } catch (e) {} doorOpts(); }); door.querySelector('#doorTrack').addEventListener('click', () => { const tb = $('track'); if (tb) tb.click(); doorOpts(); }); door.querySelector('#doorRider').addEventListener('click', () => { nextRider(); doorOpts(); }); door.querySelector('#doorLivery').addEventListener('click', e => { const lb = e.currentTarget; let n = LIV.i; for (let q = 0; q < LIV.list.length; q++) { n = (n + 1) % LIV.list.length; if (setLivery(n, true)) break; } const nx = LIV.list.find(L2 => liveryTier() < L2[3]); doorOpts(); const be = door.querySelector('#doorBest'); if (be && nx) be.innerHTML = nx[0] + ' LIVERY NEEDS A <span style="color:#f2c21c">' + nx[4] + '</span> MEDAL'; }); door.querySelector('#doorGarage').addEventListener('click', () => { shut(); toast && toast('Garage: tune the bike here. Play / Menu brings the menu back.'); }); addEventListener('keydown', function kd(e) { if (!door.isConnected) return; if (e.key === 'Enter') { e.preventDefault(); e.stopImmediatePropagation(); shut(); gameStart(); } else if (e.key === 'Escape') shut(); }, true); };
  if (!/[?&#]bench\b/.test(location.href)) setTimeout(arm, 600); }
/* ---------- layout at narrower and shorter windows: the scopes fold away, the ride buttons sit on top of the telemetry panel whatever its height ---------- */
{ const st = document.createElement('style'); st.textContent = `
@media (max-width: 860px) { #scopes { display: none !important; } #telemetry { padding: 8px 10px !important; width: auto !important; max-width: none !important; } #doorOpen { top: 96px !important; left: 10px !important; padding: 8px 12px !important; font-size: 13px !important; } #touchbar button { clip-path: none !important; padding: 11px 2px !important; font-size: 12px !important; } #gcard, #gpost { bottom: 12% !important; } }
@media (max-width: 520px) { #touchbar { grid-template-columns: repeat(3, 1fr) !important; } body.game #touchbar { grid-template-columns: repeat(5, 1fr) !important; } }
@media (max-height: 620px) and (min-width: 861px) { #scopes { display: none !important; } }`; document.head.appendChild(st);
  const tb = $('touchbar'), tel = $('telemetry'); if (tb && tel) { const place = () => { if (document.body.classList.contains('game')) { tb.style.bottom = ''; return; } const r = tel.getBoundingClientRect(), shown = r.height > 0 && getComputedStyle(tel).display !== 'none'; tb.style.bottom = (shown ? Math.round(innerHeight - r.top + 8) : 14) + 'px'; }; try { new ResizeObserver(place).observe(tel); } catch (e) {} addEventListener('resize', place); setInterval(place, 700); place(); } }
/* the two handlebar halves lose their place after some crash and reassembly sequences. Their home is recorded once and put back whenever the bike is whole */
{ const BARS = []; scene.traverse(n => { if (n.name === 'barLeft' || n.name === 'barRight') BARS.push({ o: n, p: n.position.clone(), q: n.quaternion.clone(), s: n.scale.clone() }); }); setInterval(() => { if (BL.a !== 0 || BL.target !== 0 || S.explode !== 0 || (GM.on && (GM.state === 'crash' || GM.state === 'rewind'))) return; for (const b of BARS) if (b.o.position.distanceToSquared(b.p) > 1e-8) { b.o.position.copy(b.p); b.o.quaternion.copy(b.q); b.o.scale.copy(b.s); } }, 250); }
window.fx = { blow, BL, DET, T, renderer, composer, scene, camera, carrier, fxg, night, scroll, wrapX, sim, uiRide, uiSpeed, makeCar, ctl, exitGame: () => gameExit(), FINL, crossFinish, TRAP, gameRewind, setOutfit, nextRider, GOPT, DIFF, GM, OBS, LIV, setLivery, RIVAL, medalOf, shareCard, PS, powerSlide, GRADE, MUS: MU, BEND, BENDS, BADGE, badgeBuild, GM, gameStart, gameExit, S, MAPS, BL, RIDER, DASH, SL, slide, TRK, GATE, A, MU, SFX, blow, photo, saveStill, enterCinema, exitCinema, startRec, stopRec, REC, cine, total };
{ const rs = document.createElement('script'); rs.src = 'reel.js'; document.head.appendChild(rs); }
})();
