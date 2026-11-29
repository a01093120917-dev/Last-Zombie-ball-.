import * as THREE from 'three';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import * as SU from 'three/addons/utils/SkeletonUtils.js';

const C = window.LZB;
const $ = id => document.getElementById(id);
const CHAR_H = 1.8;            // 캐릭터 키(미터). 모델이 너무 크거나 작으면 이 값을 조절
const CITIZEN_COLOR = '#5ea0ff', ZOMBIE_COLOR = '#7dff5c';

/* ───────── 저장 데이터 (크레딧 / 보유 스킨 / 장착 스킨) ───────── */
const SAVE = (() => {
  let d = null; try { d = JSON.parse(localStorage.getItem('lzb_save') || 'null'); } catch (e) {}
  if (!d) d = { credits: C.START_CREDITS, owned: ['h0', 'z0'], eq: { citizen: 'h0', zombie: 'z0' } };
  d.owned = [...new Set([...(d.owned || []), 'h0', 'z0', 'b0'])]; d.eq = Object.assign({ citizen: 'h0', zombie: 'z0', ball: 'b0' }, d.eq || {});
  for (const t of ['citizen', 'zombie', 'ball']) if (!d.owned.includes(d.eq[t])) d.eq[t] = t === 'zombie' ? 'z0' : t === 'ball' ? 'b0' : 'h0';
  return d;
})();
const saveData = () => { try { localStorage.setItem('lzb_save', JSON.stringify(SAVE)); } catch (e) {} if (typeof send === 'function' && typeof ws !== 'undefined' && ws && ws.readyState === 1) send({ type: 'credits', credits: SAVE.credits }); };
function refreshWallet() { document.querySelectorAll('.walletN').forEach(e => { e.textContent = SAVE.credits; }); }

/* ───────── 화면 전환 / 토스트 ───────── */
let screen = 'menu';
function show(id) {
  screen = id;
  document.querySelectorAll('.screen').forEach(s => s.classList.toggle('on', s.id === id));
  document.body.classList.toggle('ingame', id === 'game');
  audio.setMode(id === 'game' ? 'game' : 'lobby');
  refreshWallet(); if (typeof syncStage === 'function') syncStage();
  if (id === 'mode' || id === 'lobby') ensureProfile();
}
let toastT;
function toast(msg) { const t = $('toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 2200); }
document.querySelectorAll('[data-go]').forEach(b => b.onclick = () => show(b.dataset.go));

/* ───────── 에셋 / 스킨 로딩 ───────── */
const fbxLoader = new FBXLoader();
const BIG = ['GenericMale.fbx', 'Zombie_Basic.fbx', 'grave_A_destroyed.fbx'];
async function getAsset(name) {
  if (window.LZB_ASSETS) {                       // 단일 HTML 버전: 내장 에셋(gzip+base64)
    const b64 = window.LZB_ASSETS[name]; if (!b64) throw new Error('에셋 없음: ' + name);
    const bin = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
    const st = new Blob([bin]).stream().pipeThrough(new DecompressionStream('gzip'));
    return await new Response(st).arrayBuffer();
  }
  let url;
  if (/^(skin_|fx_|ui_|ball_)/.test(name)) url = 'assets/skins/' + name;
  else if (name.endsWith('.fbx') && !BIG.includes(name)) url = 'assets/FBX/' + name;
  else url = 'assets/' + name;
  return await (await fetch(url)).arrayBuffer();
}
const loadFBX = async u => fbxLoader.parse(await getAsset(u.split('/').pop()), '');
async function loadTex(name) {
  const url = URL.createObjectURL(new Blob([await getAsset(name)], { type: 'image/png' }));
  const t = await new Promise((res, rej) => new THREE.TextureLoader().load(url, res, undefined, rej));
  t.colorSpace = THREE.SRGBColorSpace; t.magFilter = THREE.NearestFilter; t.minFilter = THREE.NearestFilter; t.generateMipmaps = false;
  return t;
}
const models = {}, loading = {}; const DBG = {};
let ballProto = null;
const tail = n => n.split('|').pop().toLowerCase();
const SKIN_BY_ID = Object.fromEntries([...C.SKINS, ...C.BALLS].map(k => [k.id, k]));
const teamOf = id => id[0] === 'z' ? 'zombie' : 'citizen';
// 스킨별 파일/크기 설정 (h=목표 키(m), hover=공중 띄우기, proc=뼈대 없는 모델은 코드로 움직임)
const SK = {
  h0: { file: 'GenericMale.fbx', tex: 'citizen_tex.png', h: 1.8 },
  h1: { file: 'skin_h1.fbx', tex: 'skin_h1.png', h: 1.8 }, h2: { file: 'skin_h2.fbx', tex: 'skin_h2.png', h: 1.8 },
  h3: { file: 'skin_h3.fbx', tex: 'skin_h3.png', h: 1.8 }, h4: { file: 'skin_h4.fbx', tex: 'skin_h4.png', h: 1.8 }, h5: { file: 'skin_h5.fbx', tex: 'skin_h5.png', h: 1.8 },
  z0: { file: 'Zombie_Basic.fbx', tex: 'zombie_tex.png', h: 1.8 },
  z1: { file: 'skin_z1.fbx', h: 1.7 }, z2: { file: 'skin_z2.fbx', h: 1.7 },
  z3: { file: 'skin_z3.fbx', h: 1.9, hover: 0.35 }, z4: { file: 'skin_z4.fbx', h: 1.6, hover: 0.45 },
  z5: { obj: 'skin_z5.obj', h: 2.0, proc: true, flip: true }, z6: { file: 'skin_z6.fbx', tex: 'skin_z6.png', h: 1.8, proc: true }
};
const KAI = { mat14: 0xff2a10, mat23: 0x060606, mat21: 0xffffff, mat8: 0xe0201a };   // kaijyu 재질 색 (materials.mtl 값)

function loadModel(id) {
  if (models[id]) return Promise.resolve(models[id]);
  if (loading[id]) return loading[id];
  const d = SK[id];
  return (loading[id] = (async () => {
    let o;
    if (d.obj) {
      o = new OBJLoader().parse(new TextDecoder().decode(await getAsset(d.obj)));
      const mk = nm => new THREE.MeshStandardMaterial({ color: KAI[nm] != null ? KAI[nm] : 0x888888, roughness: 0.65, side: THREE.DoubleSide });
      o.traverse(c => { if (c.isMesh) c.material = Array.isArray(c.material) ? c.material.map(m => mk(m.name)) : mk(c.material.name); });
    } else {
      o = await loadFBX(d.file);
      if (d.tex) {
        const tex = await loadTex(d.tex);
        o.traverse(c => { if (c.isMesh) c.material = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.85, metalness: 0, side: THREE.DoubleSide }); });
      } else {
        const cv = mt => new THREE.MeshStandardMaterial({ color: mt.color ? mt.color.clone() : new THREE.Color(0x888888), roughness: 0.8, side: THREE.DoubleSide });
        o.traverse(c => { if (c.isMesh) c.material = Array.isArray(c.material) ? c.material.map(cv) : cv(c.material); });
      }
    }
    o.traverse(c => { if (c.isMesh) c.frustumCulled = false; });
    o.updateMatrixWorld(true);
    o.traverse(c => { if (c.isSkinnedMesh && c.skeleton) c.skeleton.update(); });
    const boxS = new THREE.Box3().setFromObject(o, false);
    let box = new THREE.Box3().setFromObject(o, true);
    const hS = boxS.max.y - boxS.min.y, hP = box.max.y - box.min.y;
    if (!isFinite(hP) || hP < 1e-4 || (isFinite(hS) && hS > 1e-4 && (hP / hS > 2 || hP / hS < 0.5))) box = boxS;
    let h = box.max.y - box.min.y; if (!isFinite(h) || h < 1e-4) h = d.h;
    DBG[id] = `${id}: ${hP.toFixed(2)}/${hS.toFixed(2)}`;
    const ok = v => isFinite(v) ? v : 0;
    return (models[id] = { obj: o, k: d.h / h, minY: ok(box.min.y), cx: ok((box.min.x + box.max.x) / 2), cz: ok((box.min.z + box.max.z) / 2), clips: o.animations || [], tint: null, d });
  })());
}
/* ───────── 공 스킨 (상점) ───────── */
const BSK = {
  b1: { obj: 'ball_tennis.obj', tex: 'ball_tennis.png', size: 0.62, rough: 0.9 },
  b2: { obj: 'ball_golf.obj', color: 0xffffff, size: 0.5, rough: 0.35 },
  b3: { obj: 'ball_basket.obj', color: 0xe8782f, size: 0.78, rough: 0.8, lines: true },
  b4: { obj: 'ball_beach.obj', mats: { mat21: 0xffffff, mat12: 0xffd40a, mat8: 0xe80d08, mat5: 0x0057c9 }, size: 0.85, rough: 0.5 },
  b5: { obj: 'ball_eight.obj', tex: 'ball_eight.png', size: 0.66, rough: 0.2 },
  b6: { obj: 'ball_poke.obj', mats: { mat8: 0xe80d08, mat21: 0xffffff, mat23: 0x0a0a0a }, size: 0.7, rough: 0.3 },
  b7: { file: 'ball_planet.fbx', tex: 'ball_planet.png', size: 0.8, rough: 0.8 },
  b8: { obj: 'ball_ring.obj', color: 0x14161c, metal: 0.85, rough: 0.3, emi: 0x0aa0ff, size: 0.8 },
  b9: { file: 'ball_spiky.fbx', size: 0.85, rough: 0.6 },
  b10: { obj: 'ball_katana.obj', tex: 'ball_katana.png', size: 1.5, kind: 'blade', rough: 0.4, metal: 0.3 },
  b11: { file: 'ball_bayonet.fbx', size: 1.05, kind: 'blade', rough: 0.35, metal: 0.5 },
  b12: { obj: 'ball_pistol.obj', mats: { Black_Pistol02: 0x2a2a2e, Gray_Pistol02: 0x6a6a72, White_Pistol02: 0xd8d8dc }, metal: 0.55, rough: 0.35, size: 0.6, kind: 'gun' }
};
const BALLP = {}, ballLoading = {};
function loadBallSkin(id) {
  if (id === 'b0' || !BSK[id]) return Promise.resolve(null);
  if (BALLP[id]) return Promise.resolve(BALLP[id]);
  if (ballLoading[id]) return ballLoading[id];
  const d = BSK[id];
  return (ballLoading[id] = (async () => {
    let tex = null; if (d.tex) { tex = await loadTex(d.tex); tex.magFilter = tex.minFilter = THREE.LinearFilter; }
    const colorOf = mt => { const n = (mt && mt.name) || ''; if (d.mats && d.mats[n] != null) return d.mats[n]; if (d.color != null) return d.color; if (mt && mt.color && !tex) return mt.color.getHex(); return 0xffffff; };
    const mk = mt => new THREE.MeshStandardMaterial({ color: tex ? 0xffffff : colorOf(mt), map: tex, roughness: d.rough != null ? d.rough : 0.6, metalness: d.metal || 0.05, emissive: d.emi || 0, emissiveIntensity: d.emi ? 0.35 : 0, side: THREE.DoubleSide });
    let o;
    if (d.obj) o = new OBJLoader().parse(new TextDecoder().decode(await getAsset(d.obj)));
    else o = await loadFBX('assets/skins/' + d.file);
    o.traverse(c => { if (c.isMesh) { c.frustumCulled = false; c.material = Array.isArray(c.material) ? c.material.map(mk) : mk(c.material); } });
    o.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(o), sz = box.getSize(new THREE.Vector3()), ctr = box.getCenter(new THREE.Vector3());
    const mx = Math.max(sz.x, sz.y, sz.z); if (!isFinite(mx) || mx < 1e-6) throw new Error('빈 모델 ' + id);
    o.position.sub(ctr);
    const g = new THREE.Group(), fix = new THREE.Group(); fix.add(o); g.add(fix);
    if (d.kind === 'blade') { if (sz.x === mx) fix.rotation.z = Math.PI / 2; else if (sz.z === mx) fix.rotation.x = Math.PI / 2; }   // 긴 축을 Y로 맞춤
    if (d.lines) {   // 농구공 선
      const lm = new THREE.MeshStandardMaterial({ color: 0x15100c, roughness: 0.9 });
      const ring = (rx, ry) => { const t = new THREE.Mesh(new THREE.TorusGeometry(0.5, 0.011, 6, 56), lm); t.rotation.x = rx; t.rotation.y = ry; g.add(t); };
      ring(Math.PI / 2, 0); ring(0, 0); ring(0, Math.PI / 2);
      for (const sx of [-1, 1]) { const t = new THREE.Mesh(new THREE.TorusGeometry(0.62, 0.011, 6, 40, 1.3), lm); t.position.set(sx * 0.34, 0, 0); t.rotation.set(0, Math.PI / 2, sx * 1.1 + Math.PI / 2 - 0.65); t.visible = false; g.add(t); }
    }
    g.scale.setScalar(d.size / mx);
    return (BALLP[id] = { obj: g, kind: d.kind || 'ball', d });
  })());
}
function ballMesh(sk, zom) {     // 날아가는 공/무기/총알의 모습 (팀 색을 살짝 입힘)
  const tc = zom ? { dark: 0x1fae2a, light: 0xd8ffc8, em: 0x0f6a14 } : { dark: 0x1f6bff, light: 0xcfe4ff, em: 0x0a2f8a };
  if (sk === 'b12') {
    const g = new THREE.Group(), m = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.9, 8), new THREE.MeshBasicMaterial({ color: 0xfff2a0 }));
    g.add(m); const t = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.01, 0.6, 8), new THREE.MeshBasicMaterial({ color: zom ? 0x66ff44 : 0x55aaff, transparent: true, opacity: 0.45 })); t.position.y = -0.55; g.add(t);
    return { mesh: g, kind: 'gun' };
  }
  const P = BALLP[sk];
  if (P) {
    const o = P.obj.clone(true); o.traverse(c => { if (c.isMesh) { const f = mt => { const n = mt.clone(); n.emissive = new THREE.Color(tc.em); n.emissiveIntensity = Math.max(n.emissiveIntensity, 0.45); return n; }; c.material = Array.isArray(c.material) ? c.material.map(f) : f(c.material); } });
    return { mesh: o, kind: P.kind };
  }
  const mesh = ballProto.clone(true);
  const tint = mt => new THREE.MeshStandardMaterial({ color: mt.color.getHex() < 0x808080 ? tc.dark : tc.light, emissive: tc.em, emissiveIntensity: 0.8, roughness: 0.4 });
  mesh.traverse(mm => { if (mm.isMesh) mm.material = Array.isArray(mm.material) ? mm.material.map(tint) : tint(mm.material); });
  return { mesh, kind: 'ball' };
}
async function loadBall() {
  try {
    const txt = new TextDecoder().decode(await getAsset('ball.obj'));
    const o = new OBJLoader().parse(txt);
    const mk = mt => new THREE.MeshStandardMaterial({ color: (mt.name || '').includes('black') ? 0x303030 : 0xf5f5f5, roughness: 0.45, emissive: 0x333333 });
    o.traverse(m => { if (m.isMesh) m.material = Array.isArray(m.material) ? m.material.map(mk) : mk(m.material); });
    const box = new THREE.Box3().setFromObject(o), size = box.getSize(new THREE.Vector3()), ctr = box.getCenter(new THREE.Vector3());
    const mx = Math.max(size.x, size.y, size.z);
    if (!isFinite(mx) || mx < 1e-6) throw new Error('empty ball');
    o.position.sub(ctr);
    const g = new THREE.Group(); g.add(o); g.scale.setScalar(0.7 / mx);
    ballProto = g; DBG.ball = '공 OK';
  } catch (e) {
    console.warn('ball load failed', e); DBG.ball = '공 대체(구)';
    ballProto = new THREE.Mesh(new THREE.SphereGeometry(0.35, 20, 14), new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0x444444 }));
  }
}

const ROLES = { idle: ['idle', 'flying_idle'], walk: ['walk', 'fast_flying'], run: ['sprint', 'run', 'fast_flying'], crawl: ['crawl'] };
function modelFor(team, skinId) {
  const id = skinId || (team === 'zombie' ? 'z0' : 'h0');
  let m = models[id];
  if (id === 'h0' && models.citizen) m = models.citizen;
  if (id === 'z0' && models.zombie) m = models.zombie;
  return m || (team === 'zombie' ? models.zombie : models.citizen);
}
function makeChar(team, skinId) {
  const m = modelFor(team, skinId);
  const inner = SU.clone(m.obj);
  inner.scale.multiplyScalar(m.k);
  const baseY = -m.minY * m.k + ((m.d && m.d.hover) || 0);
  inner.position.set(-m.cx * m.k, baseY, -m.cz * m.k);
  if (m.tint) inner.traverse(c => { if (c.isMesh) { c.material = c.material.clone(); c.material.color.setHex(m.tint); } });
  const group = new THREE.Group();
  if (m.d && m.d.flip) { const pv0 = new THREE.Group(); pv0.rotation.y = Math.PI; pv0.add(inner); group.add(pv0); } else group.add(inner);
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.55, 0.75, 32), new THREE.MeshBasicMaterial({ color: team === 'zombie' ? 0x66ff44 : 0x55aaff, side: THREE.DoubleSide, transparent: true, opacity: 0.85 }));
  ring.rotation.x = -Math.PI / 2; ring.position.y = 0.04; group.add(ring);
  group.traverse(c => { if (c.isMesh) c.frustumCulled = false; });
  group.rotation.order = 'YXZ';
  const act = {}; let mixer, ch;
  if (m.clips.length) {
    mixer = new THREE.AnimationMixer(inner);
    for (const [k, names] of Object.entries(ROLES)) { for (const n of names) { const c = m.clips.find(c => tail(c.name) === n); if (c) { act[k] = mixer.clipAction(c); break; } } }
    ch = { group, mixer, act, cur: null, inner, setTS(ts) { if (this.cur) this.cur.timeScale = ts; }, play(name) {
      const a = act[name] || act.walk && name === 'crawl' && act.walk || act.idle; if (!a || this.cur === a) return;
      if (this.cur) this.cur.fadeOut(0.28);
      a.reset().fadeIn(0.28).play(); this.cur = a;
    } };
    ch.play('idle'); mixer.update(0.0001);
  } else {                                           // 뼈대/애니메이션이 없는 모델: 코드로 통통 튀며 움직임
    const pm = { state: 'idle', t: Math.random() * 5,
      apply(t, st) { const sp = st === 'run' ? 12 : st === 'walk' ? 8 : 0; inner.position.y = baseY + (sp ? Math.abs(Math.sin(t * sp)) * 0.28 : Math.sin(t * 2) * 0.02); inner.rotation.z = sp ? Math.sin(t * sp) * 0.14 : 0; inner.rotation.x = sp ? 0.08 : 0; },
      rate: 1, update(dt) { this.t += dt * this.rate; this.apply(this.t, this.state); }, setTime(t) { this.t = t; this.apply(t, 'run'); } };
    ch = { group, mixer: pm, act, cur: null, inner, setTS(ts) { pm.rate = ts; }, play(name) { pm.state = name === 'crawl' ? 'walk' : name; } };
  }
  group.updateMatrixWorld(true);
  return ch;
}

/* 실제로 화면에 그려지는지 GPU로 검사 (안 그려지면 자동 보정/대체) */
function probeChar(team) {
  const r = pv.r; if (!r) return 1;
  const ch = makeChar(team); ch.group.children.forEach(c => { if (c.geometry && c.geometry.type === 'RingGeometry') c.visible = false; });
  const sc = new THREE.Scene(); sc.add(new THREE.AmbientLight(0xffffff, 2)); sc.add(ch.group);
  const cam = new THREE.PerspectiveCamera(30, 1, 0.1, 50); cam.position.set(0, 1.0, 5); cam.lookAt(0, 0.9, 0);
  const rt = new THREE.WebGLRenderTarget(64, 64); const old = r.getRenderTarget(); const oc = new THREE.Color(); r.getClearColor(oc); const oa = r.getClearAlpha();
  r.setRenderTarget(rt); r.setClearColor(0x000000, 0); r.clear(); r.render(sc, cam);
  const px = new Uint8Array(64 * 64 * 4); r.readRenderTargetPixels(rt, 0, 0, 64, 64, px);
  r.setRenderTarget(old); r.setClearColor(oc, oa); rt.dispose();
  let n = 0; for (let i = 3; i < px.length; i += 4) if (px[i] > 20) n++;
  return n / (64 * 64);
}
function verifyChars() {
  try {
    const z = probeChar('zombie'), c0 = probeChar('citizen');
    let msg = `좀비 화면점유 ${(z * 100).toFixed(1)}% / 시민 ${(c0 * 100).toFixed(1)}%`;
    if (c0 < 0.01) {
      // 시민이 안 그려짐 → 좀비 모델을 파란 톤으로 대체
      models.citizen = Object.assign({}, models.zombie, { tint: 0x8fb4ff });
      msg += ' → 시민 모델 대체(좀비 몸체+파란색)';
    }
    DBG.probe = msg;
  } catch (e) { DBG.probe = '검사 실패: ' + e.message; console.warn(e); }
}



/* ───────── 환호하며 점프하는 시민/좀비 + 아이콘 + 상점 썸네일 ───────── */
const CHEER = { r: null, cache: {} }, ICON = {}, THUMB = {};
const nb = n => n.replace(/[._]/g, '').toLowerCase();
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _q1 = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _q3 = new THREE.Quaternion();
function aimBone(bone, child, dir) {
  bone.updateWorldMatrix(true, false); child.updateWorldMatrix(true, false);
  _v1.setFromMatrixPosition(bone.matrixWorld); _v2.setFromMatrixPosition(child.matrixWorld); _v2.sub(_v1).normalize();
  _q1.setFromUnitVectors(_v2, dir.clone().normalize());
  bone.getWorldQuaternion(_q2); _q1.multiply(_q2);
  bone.parent.getWorldQuaternion(_q3); bone.quaternion.copy(_q3.invert().multiply(_q1));
  bone.updateMatrixWorld(true);
}
function cheerArms(ch) {
  if (!ch.bm) { ch.bm = {}; ch.inner.traverse(o => { if (o.isBone) ch.bm[nb(o.name)] = o; }); }
  const b = ch.bm, head = b.head; if (!head) return;
  ch.group.updateMatrixWorld(true);
  const hw = head.getWorldPosition(new THREE.Vector3());
  for (const s of ['l', 'r']) {
    if (b['upperarm' + s] && b['lowerarm' + s]) {            // 팔이 있는 모델(좀비): 팔을 번쩍 들기
      const up = b['upperarm' + s], lo = b['lowerarm' + s], fin = b['middle1' + s] || b['index1' + s] || b['pinky1' + s];
      const side = Math.sign(up.getWorldPosition(new THREE.Vector3()).x - hw.x) || (s === 'l' ? 1 : -1);
      aimBone(up, lo, new THREE.Vector3(side * 0.45, 1, 0.1));
      if (fin) aimBone(lo, fin, new THREE.Vector3(side * 0.2, 1, 0.05));
    } else if (b['hand' + s]) {                              // 손만 떠 있는 모델(시민): 손을 머리 위로
      const h = b['hand' + s], side = Math.sign(h.getWorldPosition(new THREE.Vector3()).x - hw.x) || (s === 'l' ? 1 : -1);
      const tgt = hw.clone().add(new THREE.Vector3(side * 0.5, 0.5, 0.08)); h.position.copy(h.parent.worldToLocal(tgt)); h.updateMatrixWorld(true);
    }
  }
}

function getCheer(id) {
  if (CHEER.cache[id]) return CHEER.cache[id];
  if (!models[id] && !(id === 'h0' && models.citizen) && !(id === 'z0' && models.zombie)) { loadModel(id).catch(() => {}); return null; }
  const team = teamOf(id);
  const sc = new THREE.Scene(); sc.add(new THREE.HemisphereLight(0xffffff, 0x8a7a70, 2.0)); const dl = new THREE.DirectionalLight(0xffffff, 1.6); dl.position.set(2, 4, 4); sc.add(dl);
  const ch = makeChar(team, id); ch.group.children.forEach(c => { if (c.geometry && c.geometry.type === 'RingGeometry') c.visible = false; }); sc.add(ch.group);
  const cam = new THREE.PerspectiveCamera(30, 200 / 260, 0.1, 50); cam.position.set(0, 1.35, 6.2); cam.lookAt(0, 1.2, 0);
  return (CHEER.cache[id] = { sc, ch, cam });
}
function initCheer() {
  CHEER.r = new THREE.WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true });
  CHEER.r.setPixelRatio(1); CHEER.r.setSize(200, 260, false); CHEER.r.setClearColor(0x000000, 0);
  for (const id of ['h0', 'z0']) { renderCheer(id, Math.PI / 2 / 5.5); ICON[teamOf(id)] = CHEER.r.domElement.toDataURL('image/png'); }
  fillIcons();
}
function fillIcons() { document.querySelectorAll('[data-ic]').forEach(el => { el.innerHTML = ic(el.dataset.ic); }); }
function renderCheer(id, t) {
  const c = getCheer(id); if (!c) return false;
  c.ch.mixer.setTime(t * 0.6);
  c.ch.group.position.y = Math.abs(Math.sin(t * 5.5)) * 0.6; c.ch.group.rotation.y = Math.sin(t * 2.4) * 0.4;
  cheerArms(c.ch); CHEER.r.render(c.sc, c.cam); return true;
}
function drawCheer(cv) {
  if (!CHEER.r) return;
  const t = performance.now() / 1000 + parseFloat(cv.dataset.ph || 0);
  const want = cv.dataset.skin || (cv.dataset.team === 'zombie' ? 'z0' : 'h0');
  if (!renderCheer(want, t)) renderCheer(want[0] === 'z' ? 'z0' : 'h0', t);
  const x = cv._ctx || (cv._ctx = cv.getContext('2d')); x.clearRect(0, 0, cv.width, cv.height); x.drawImage(CHEER.r.domElement, 0, 0, cv.width, cv.height);
}
function makeThumb(id) {      // 상점 카드용 정지 사진
  const c = getCheer(id); if (!c) return null;
  c.ch.mixer.setTime(0.2); c.ch.group.position.y = 0; c.ch.group.rotation.y = 0.45; CHEER.r.render(c.sc, c.cam);
  return (THUMB[id] = CHEER.r.domElement.toDataURL('image/png'));
}
const ic = team => ICON[team] ? `<img class="ic" src="${ICON[team]}" alt="">` : '';

/* ───────── 크레딧(돈) 모델 / 핏자국 모델 ───────── */
let coinProto = null; const bloodProtos = [];
async function loadFx() {
  try {
    const o = await loadFBX('fx_credit.fbx'), tex = await loadTex('fx_credit.png');
    o.traverse(c => { if (c.isMesh) { c.material = new THREE.MeshStandardMaterial({ map: tex, side: THREE.DoubleSide, roughness: 0.6, emissive: 0x2a5a1a, emissiveIntensity: 0.55 }); c.frustumCulled = false; } });
    o.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(o), s = box.getSize(new THREE.Vector3()), ctr = box.getCenter(new THREE.Vector3());
    o.position.sub(ctr);
    const g = new THREE.Group(); g.add(o);
    if (s.y <= s.x && s.y <= s.z) g.rotation.x = Math.PI / 2; else if (s.x <= s.y && s.x <= s.z) g.rotation.y = Math.PI / 2;   // 지폐가 세워지도록
    g.scale.setScalar(0.95 / Math.max(s.x, s.y, s.z));
    const holder = new THREE.Group(); holder.add(g); coinProto = holder;
  } catch (e) { console.warn('credit model', e); }
  for (let i = 1; i <= 3; i++) {
    try {
      const o = await loadFBX(`fx_blood${i}.fbx`), tex = await loadTex(`fx_blood${i}.png`);
      o.traverse(c => { if (c.isMesh) { c.material = new THREE.MeshLambertMaterial({ map: tex, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2 }); c.frustumCulled = false; } });
      o.updateMatrixWorld(true); const b = new THREE.Box3().setFromObject(o), s = b.getSize(new THREE.Vector3()), ctr = b.getCenter(new THREE.Vector3());
      o.position.set(-ctr.x, -b.min.y, -ctr.z); const g = new THREE.Group(); g.add(o); g.userData.size = Math.max(s.x, s.z) || 3; bloodProtos.push(g);
    } catch (e) { console.warn('blood model', i, e); }
  }
  // 크레딧 아이콘(작은 이미지)
  try {
    const r = new THREE.WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true }); r.setSize(128, 128, false); r.setClearColor(0, 0);
    const sc = new THREE.Scene(); sc.add(new THREE.HemisphereLight(0xffffff, 0x778877, 2.2)); const dl = new THREE.DirectionalLight(0xffffff, 1.5); dl.position.set(1, 2, 3); sc.add(dl);
    const c = coinProto.clone(true); c.rotation.y = 0.5; sc.add(c); const cam = new THREE.PerspectiveCamera(30, 1, 0.1, 20); cam.position.set(0, 0.1, 2.6); cam.lookAt(0, 0, 0);
    r.render(sc, cam); ICON.credit = r.domElement.toDataURL('image/png'); r.dispose();
  } catch (e) { console.warn('credit icon', e); }
  fillIcons();
}

/* ───────── 네트워크 ───────── */
let ws = null, myId = null, roomInfoCur = null, myName = '';
function connect() {
  return new Promise((res, rej) => {
    ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host);
    ws.onopen = res; ws.onerror = () => rej(new Error('연결 실패'));
    ws.onmessage = e => onMsg(JSON.parse(e.data));
    ws.onclose = () => { if (ws && screen !== 'menu' && screen !== 'mode' && screen !== 'friend') { toast('서버와 연결이 끊어졌어요'); toMenu(); } };
  });
}
const send = o => ws && ws.readyState === 1 && ws.send(JSON.stringify(o));
function disconnect() { if (ws) { ws.onclose = null; try { ws.close(); } catch (e) {} ws = null; } }
function toMenu() { disconnect(); stopGame(); myId = null; roomInfoCur = null; if (document.pointerLockElement) document.exitPointerLock(); show('menu'); }
function getName() { myName = ($('nameInput').value || '').trim() || 'Player' + (Math.random() * 900 + 100 | 0); localStorage.setItem('lzb_name', myName); return myName; }
async function go(msg) { try { if (!ws || ws.readyState !== 1) await connect(); syncProfile(); send({ ...msg, name: getName(), sc: SAVE.eq.citizen, sz: SAVE.eq.zombie, sb: SAVE.eq.ball }); } catch (e) { toast('서버에 연결할 수 없어요'); } }

$('nameInput').value = localStorage.getItem('lzb_name') || '';
const myKey = (() => { let k = localStorage.getItem('lzb_key'); if (!k) { k = 'p' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36); try { localStorage.setItem('lzb_key', k); } catch (e) {} } return k; })();
function syncProfile() { send({ type: 'profile', key: myKey, name: ($('nameInput').value || '').trim() || 'Player', credits: SAVE.credits }); }
async function ensureProfile() { try { if (!ws || ws.readyState !== 1) await connect(); syncProfile(); send({ type: 'lb' }); } catch (e) {} }

/* ───────── 랭킹 (보유 돈 / 누적 맞추기 / 전체) ───────── */
const LB = { tab: 'credits', data: null };
const LB_TABS = [['credits', '보유 돈'], ['hits', '누적 맞추기'], ['score', '전체']];
function renderRank() {
  document.querySelectorAll('.rankbox').forEach(box => {
    const rows = LB.data ? LB.data.rows[LB.tab] : null, my = LB.data ? LB.data.my[LB.tab] : 0;
    box.innerHTML = '<div class="rk-title">🏆 랭킹</div><div class="rk-tabs"></div><ol class="rk-list"></ol><div class="rk-me"></div>';
    const tabs = box.querySelector('.rk-tabs');
    for (const [k, label] of LB_TABS) { const b = document.createElement('button'); b.textContent = label; b.className = k === LB.tab ? 'on' : ''; b.onclick = () => { LB.tab = k; renderRank(); }; tabs.appendChild(b); }
    const ol = box.querySelector('.rk-list');
    if (!rows) ol.innerHTML = '<li class="rk-empty">불러오는 중...</li>';
    else if (!rows.length) ol.innerHTML = '<li class="rk-empty">아직 기록이 없어요</li>';
    else rows.forEach((r, i) => { const li = document.createElement('li'); if (r.me) li.className = 'me'; li.innerHTML = '<span class="n"></span><span class="v"></span>'; li.querySelector('.n').textContent = `${i + 1}. ${r.name}${r.bot ? ' (봇)' : ''}`; li.querySelector('.v').textContent = r.v; ol.appendChild(li); });
    box.querySelector('.rk-me').textContent = my ? `내 순위: ${my}위` : '내 순위: 기록 없음';
  });
}
$('btnPlay').onclick = () => { if (!SAVE.tutDone) startIntro(() => startTutorial()); else show('mode'); };
$('btnTut').onclick = () => startTutorial();
$('btnIntro').onclick = () => startIntro(() => show('mode'));
$('btnShop').onclick = () => openShop();
$('btnFriend').onclick = () => show('friend');
$('btnSolo').onclick = () => go({ type: 'create', solo: true });
$('btnCreate').onclick = () => go({ type: 'create' });
$('btnJoin').onclick = () => { const c = $('codeInput').value.trim(); if (c.length < 4) return toast('코드 4자리를 입력하세요'); go({ type: 'join', code: c }); };
$('btnLeave').onclick = () => toMenu();
$('btnReady').onclick = () => send({ type: 'ready' });
$('btnStart').onclick = () => send({ type: 'start' });
$('chatForm').onsubmit = e => { e.preventDefault(); const t = $('chatInput').value.trim(); if (t) send({ type: 'chat', text: t }); $('chatInput').value = ''; };
document.querySelectorAll('.chips button').forEach(b => b.onclick = () => send({ type: 'chat', text: b.textContent }));

function onMsg(m) {
  switch (m.type) {
    case 'joined': myId = m.id; break;
    case 'error': toast(m.msg); if (screen === 'friend') disconnect(); break;
    case 'room': roomInfoCur = m; if (!m.solo && m.state === 'lobby') { if (screen !== 'lobby') { stopGame(); clearChat(); show('lobby'); } renderLobby(m); } break;
    case 'chat': addChat(m.name, m.text); break;
    case 'start': startGame(m); break;
    case 'snap': onSnap(m); break;
    case 'hit': onHit(m); break;
    case 'roulette': startRoulette(m); break;
    case 'roulette_end': endRoulette(m); break;
    case 'end': onEnd(m); break;
    case 'coin': onCoin(m); break;
    case 'lb': LB.data = m; renderRank(); break;
    case 'coin_new': G.coinData.set(m.c[0], m.c); addCoinMesh(m.c); break;
  }
}

/* ───────── 로비 ───────── */
const pvCanvas = document.createElement('canvas');
const pv = { r: null, scene: null, cam: null, char: null, costume: null, rotY: 0.35, clock: new THREE.Clock() };
function initPreview() {
  pv.r = new THREE.WebGLRenderer({ canvas: pvCanvas, alpha: true, antialias: true });
  pv.r.setPixelRatio(Math.min(devicePixelRatio, 2)); pv.r.setSize(240, 320, false);
  pv.scene = new THREE.Scene();
  pv.scene.add(new THREE.HemisphereLight(0xffffff, 0x886644, 1.6));
  const d = new THREE.DirectionalLight(0xffffff, 1.4); d.position.set(2, 4, 3); pv.scene.add(d);
  pv.cam = new THREE.PerspectiveCamera(30, 240 / 320, 0.1, 50); pv.cam.position.set(0, 1.05, 4.6); pv.cam.lookAt(0, 0.9, 0);
  let down = false, moved = 0, lx = 0;
  pvCanvas.addEventListener('pointerdown', e => { down = true; moved = 0; lx = e.clientX; pvCanvas.setPointerCapture(e.pointerId); });
  pvCanvas.addEventListener('pointermove', e => { if (!down) return; const dx = e.clientX - lx; lx = e.clientX; moved += Math.abs(dx); pv.rotY += dx * 0.012; if (pv.char) pv.char.group.rotation.y = pv.rotY; });
  pvCanvas.addEventListener('pointerup', () => { if (!down) return; down = false; if (moved < 5) send({ type: 'costume', costume: pv.costume === 'zombie' ? 'citizen' : 'zombie' }); });
}
function setPreviewCostume(c) {
  if (pv.costume === c) return; pv.costume = c;
  if (pv.char) pv.scene.remove(pv.char.group);
  pv.char = makeChar(c, SAVE.eq[c === 'zombie' ? 'zombie' : 'citizen']); pv.char.group.rotation.y = pv.rotY; pv.scene.add(pv.char.group);
}
function renderLobby(info) {
  const ps = info.players, me = ps.find(p => p.id === myId);
  const isHost = info.hostId === myId;
  $('roomCode').textContent = info.code; $('roomCount').textContent = `방 · ${ps.length}/${info.max}`;
  const others = ps.filter(p => p.id !== myId);
  const list = me ? [me, ...others] : others;
  const slots = $('slots'); slots.innerHTML = '';
  for (let i = 0; i < info.max; i++) {
    const p = list[i], d = document.createElement('div');
    if (!p) { d.className = 'slot empty'; d.innerHTML = `<span class="num">${i + 1}</span><div>⚪</div><b>빈자리</b><span>친구를 초대해</span>`; }
    else if (p.id === myId) {
      d.className = 'slot me'; setPreviewCostume(p.costume);
      d.innerHTML = `<span class="badge l">${isHost ? '👑 ' : ''}나</span><div class="hint">드래그: 회전 · 클릭: 코스튬</div>`;
      d.appendChild(pvCanvas);
      d.insertAdjacentHTML('beforeend', `<div class="nm"></div><div class="rd ${p.ready ? '' : 'no'}">${p.ready ? '✔ 준비됨' : '대기 중'}</div>`);
      d.querySelector('.nm').textContent = p.name;
    } else {
      d.className = 'slot has';
      d.innerHTML = `<span class="badge l">${p.id === info.hostId ? '👑 ' : ''}${i + 1}</span><canvas class="cheer" width="160" height="208" data-team="${p.costume === 'zombie' ? 'zombie' : 'citizen'}" data-skin="${p.costume === 'zombie' ? (p.sz || 'z0') : (p.sc || 'h0')}" data-ph="${(i * 0.37).toFixed(2)}"></canvas><div class="nm"></div><div class="rd ${p.ready ? '' : 'no'}">${p.ready ? '✔ 준비됨' : '대기 중'}</div>`;
      d.querySelector('.nm').textContent = p.name;
    }
    slots.appendChild(d);
  }
  $('btnReady').style.display = isHost ? 'none' : '';
  $('btnReady').textContent = me && me.ready ? '준비 취소' : '준비';
  $('btnStart').style.display = isHost ? '' : 'none';
  $('btnStart').disabled = !(ps.length >= 2 && ps.every(p => p.ready));
}
function clearChat() { $('chatLog').innerHTML = '<div class="chat-empty">팀에게 인사하세요. 메시지는 게임이 시작되면 삭제됩니다.</div>'; }
function addChat(name, text) {
  const l = $('chatLog'); const e = l.querySelector('.chat-empty'); if (e) e.remove();
  const d = document.createElement('div'); const b = document.createElement('b'); b.textContent = name + ': '; d.appendChild(b); d.appendChild(document.createTextNode(text));
  l.appendChild(d); l.scrollTop = l.scrollHeight;
}

/* ───────── 게임 ───────── */
const canvas = $('gameCanvas');
const G = { renderer: null, scene: null, cam: null, players: new Map(), balls: new Map(), names: new Map(), ready: false, running: false,
  me: { x: 0, z: 0, yaw: 0, pitch: 0.15 }, left: 0, count: 0, cdLeft: 0, cdMax: 1, colliders: [], lastSend: 0, over: false, mapGroup: null };
const keys = {}; let shiftHeld = false;

function nameSprite(text, color) {
  const c = document.createElement('canvas'); c.width = 256; c.height = 64; const g = c.getContext('2d');
  g.font = 'bold 34px sans-serif'; g.textAlign = 'center'; g.lineWidth = 6; g.strokeStyle = 'rgba(0,0,0,.8)'; g.strokeText(text, 128, 44); g.fillStyle = color; g.fillText(text, 128, 44);
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false, transparent: true }));
  s.scale.set(2.4, 0.6, 1); s.position.y = 2.3; s.renderOrder = 10; return s;
}
function haloTex() {
  const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d');
  const gr = g.createRadialGradient(32, 32, 2, 32, 32, 32); gr.addColorStop(0, 'rgba(255,255,255,.9)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64); return new THREE.CanvasTexture(c);
}
let haloT = null;

function ensureRenderer() {
  if (G.renderer) return;
  G.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  G.renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75));
  addEventListener('resize', onResize); onResize();
}
function onResize() { if (!G.renderer) return; G.renderer.setSize(innerWidth, innerHeight, false); if (G.cam) { G.cam.aspect = innerWidth / innerHeight; G.cam.updateProjectionMatrix(); } }

const protoCache = new Map();
async function loadProto(file) {
  if (protoCache.has(file)) return protoCache.get(file);
  const p = loadFBX('assets/FBX/' + file).then(o => {
    o.updateMatrixWorld(true); try { colorize(file, o); } catch (e) { console.warn('colorize', file, e); }
    const box = new THREE.Box3().setFromObject(o), s = box.getSize(new THREE.Vector3());
    return { obj: o, size: s, minY: box.min.y, ctrX: (box.min.x + box.max.x) / 2, ctrZ: (box.min.z + box.max.z) / 2 };
  }).catch(() => null);
  protoCache.set(file, p); return p;
}
function colorize(file, o) {
  const n = file.replace('.fbx', '');
  const treeLeaf = { BirchTree: 0x6c8a4c, MapleTree: 0x9a4e22, NormalTree: 0x33683a, PineTree: 0x1f4c3a, PalmTree: 0x41703b };
  const flowerCols = [0xff7aa8, 0xffd84a, 0xf4f4f4, 0xb07aff, 0xff5a4a, 0x5ab4ff];
  const num = parseInt((n.match(/(\d+)/) || [0, 1])[1]);
  o.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(o), H = (box.max.y - box.min.y) || 1, v = new THREE.Vector3(), col = new THREE.Color();
  const pre = Object.keys(treeLeaf).find(p => n.startsWith(p));
  o.traverse(m => {
    if (!m.isMesh) return;
    const pos = m.geometry.attributes.position, arr = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld);
      const f = (v.y - box.min.y) / H; let hex;
      if (pre) hex = f < 0.3 ? 0x4a3322 : treeLeaf[pre];
      else if (n.startsWith('DeadTree')) hex = 0x45392f;
      else if (n.startsWith('Bush')) hex = 0x2f3a25;
      else if (n.startsWith('Plant')) hex = 0x2c3a28;
      else if (n.startsWith('Rock')) hex = 0x585962;
      else if (n.startsWith('Grass')) hex = 0x1f3a1c;
      else if (n.startsWith('Flower')) hex = f > 0.5 ? flowerCols[num % flowerCols.length] : 0x4ea84a;
      else if (n.startsWith('Petals')) hex = 0xff9ec7;
      else hex = 0x9a9a9a;
      col.setHex(hex); const s = 0.82 + 0.25 * Math.min(1, Math.max(0, f)) + 0.06 * Math.sin(i * 12.9898);
      arr[i * 3] = col.r * s; arr[i * 3 + 1] = col.g * s; arr[i * 3 + 2] = col.b * s;
    }
    m.geometry.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    m.material = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  });
}
const CAT_PREFIX = { tree: ['DeadTree'], bush: ['Bush', 'Plant'], rock: ['Rock'], deco: ['Grass', 'Flower', 'Petals'] };

async function buildWorld(seed) {
  const scene = G.scene;
  scene.background = new THREE.Color(0x05060b); scene.fog = new THREE.FogExp2(0x07080f, 0.048);
  scene.add(G.cam);
  scene.add(new THREE.HemisphereLight(0x3a4a7a, 0x120d10, 0.9));
  const moonL = new THREE.DirectionalLight(0x7f95d8, 0.8); moonL.position.set(-40, 60, -60); scene.add(moonL);
  // 손전등(내 시점 방향)
  const fl = new THREE.SpotLight(0xfff0cf, 260, 55, 0.55, 0.55, 1.5); fl.position.set(0.35, -0.25, 0); G.cam.add(fl);
  const flT = new THREE.Object3D(); flT.position.set(0, 0, -12); G.cam.add(flT); fl.target = flT;
  // 핏빛 달 + 별
  const moon = new THREE.Mesh(new THREE.SphereGeometry(9, 32, 24), new THREE.MeshBasicMaterial({ color: 0xffb9a8, fog: false }));
  moon.position.set(-90, 70, -140); scene.add(moon);
  const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: haloTex(), color: 0xff6a55, transparent: true, opacity: 0.45, fog: false, depthWrite: false })); halo.scale.set(60, 60, 1); halo.position.copy(moon.position); scene.add(halo);
  const sp = new Float32Array(600 * 3); for (let i = 0; i < 600; i++) { const a2 = Math.random() * 6.283, e = 0.15 + Math.random() * 1.2, r = 220; sp[i * 3] = Math.cos(a2) * Math.cos(e) * r; sp[i * 3 + 1] = Math.sin(e) * r; sp[i * 3 + 2] = Math.sin(a2) * Math.cos(e) * r; }
  const sg = new THREE.BufferGeometry(); sg.setAttribute('position', new THREE.BufferAttribute(sp, 3));
  scene.add(new THREE.Points(sg, new THREE.PointsMaterial({ color: 0xffffff, size: 1.6, sizeAttenuation: false, fog: false })));
  // 바닥: 어두운 풀 + 핏자국
  const tc = document.createElement('canvas'); tc.width = tc.height = 128; const g = tc.getContext('2d');
  g.fillStyle = '#18230f'; g.fillRect(0, 0, 128, 128);
  for (let i = 0; i < 500; i++) { g.fillStyle = `hsl(${80 + Math.random() * 30},24%,${6 + Math.random() * 9}%)`; g.fillRect(Math.random() * 128, Math.random() * 128, 3, 3); }
  const tex = new THREE.CanvasTexture(tc); tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.repeat.set(60, 60); tex.colorSpace = THREE.SRGBColorSpace;
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), new THREE.MeshLambertMaterial({ map: tex }));
  ground.rotation.x = -Math.PI / 2; scene.add(ground);
  const bloodMat = new THREE.MeshBasicMaterial({ color: 0x4a0608, transparent: true, opacity: 0.85 });
  for (let i = 0; i < (bloodProtos.length ? 0 : 26); i++) { const bm = new THREE.Mesh(new THREE.CircleGeometry(0.5 + Math.random() * 1.6, 12), bloodMat); bm.rotation.x = -Math.PI / 2; bm.position.set((Math.random() * 2 - 1) * 45, 0.02, (Math.random() * 2 - 1) * 45); bm.scale.set(1 + Math.random(), 1, 1); scene.add(bm); }
  // 경계 표시
  const L = C.HALF; const wallMat = new THREE.MeshBasicMaterial({ color: 0x8a0f1a, transparent: true, opacity: 0.22, side: THREE.DoubleSide });
  for (const [x, z, ry] of [[0, -L, 0], [0, L, 0], [-L, 0, Math.PI / 2], [L, 0, Math.PI / 2]]) { const w = new THREE.Mesh(new THREE.PlaneGeometry(L * 2, 8), wallMat); w.position.set(x, 4, z); w.rotation.y = ry; scene.add(w); }
  // 나무/바위 등
  let files = []; try { files = await (await fetch('/api/assets')).json(); } catch (e) {}
  const byCat = {}; for (const [cat, pre] of Object.entries(CAT_PREFIX)) byCat[cat] = files.filter(f => pre.some(p => f.startsWith(p)));
  const items = C.genMap(seed);
  G.colliders = items.filter(i => i.r > 0);
  const pick = i => { const l = byCat[i.cat]; return l && l.length ? l[Math.floor(i.pick * l.length)] : null; };
  await Promise.all([...new Set(items.map(pick).filter(Boolean))].map(loadProto));
  const grp = new THREE.Group();
  for (const it of items) {
    const f = pick(it); if (!f) continue; const p = await protoCache.get(f); if (!p) continue;
    const base = (it.cat === 'tree' || it.cat === 'bush') ? p.size.y : Math.max(p.size.x, p.size.y, p.size.z);
    const k = it.h / (base || 1);
    const o = p.obj.clone(true); o.scale.multiplyScalar(k);
    const holder = new THREE.Group(); holder.add(o); o.position.set(-p.ctrX * k, -p.minY * k, -p.ctrZ * k);
    holder.position.set(it.x, 0, it.z); holder.rotation.y = it.rot; grp.add(holder);
  }
  G.lamps = [];
  let gproto = null;
  try {
    const go = await loadFBX('assets/grave_A_destroyed.fbx');
    const gt = await loadTex('citizen_tex.png'); go.traverse(c => { if (c.isMesh) c.material = new THREE.MeshStandardMaterial({ map: gt, roughness: 0.95, metalness: 0, side: THREE.DoubleSide, color: 0xb8b8b8 }); });
    go.updateMatrixWorld(true); const gb = new THREE.Box3().setFromObject(go), gs0 = gb.getSize(new THREE.Vector3());
    gproto = { obj: go, size: gs0, minY: gb.min.y, cx: (gb.min.x + gb.max.x) / 2, cz: (gb.min.z + gb.max.z) / 2 }; G.gproto = gproto;
  } catch (e) { showErr('무덤 모델 오류: ' + e.message); }
  let lampN = 0;
  for (const it of items) {
    if (it.cat !== 'grave') continue;
    if (gproto) {
      const k = (it.h * 1.15) / (gproto.size.y || 1), o = gproto.obj.clone(true); o.scale.multiplyScalar(k);
      const holder = new THREE.Group(); holder.add(o); o.position.set(-gproto.cx * k, -gproto.minY * k, -gproto.cz * k);
      holder.position.set(it.x, 0, it.z); holder.rotation.y = it.rot; grp.add(holder);
    }
    if (lampN < 5 && it.pick > 0.55) { lampN++;
      const l = new THREE.PointLight(0xff7a2a, 30, 20, 1.6); l.position.set(it.x + 1.2, 1.4, it.z); scene.add(l);
      const lantern = new THREE.Mesh(new THREE.SphereGeometry(0.12, 8, 8), new THREE.MeshBasicMaterial({ color: 0xffa040 })); lantern.position.copy(l.position); scene.add(lantern);
      G.lamps.push({ l, base: 30, ph: Math.random() * 10 });
    }
  }
  scene.add(grp); G.mapGroup = grp;
}

function addPlayer(id, name) {
  const sk = (G.skins && G.skins.get(id)) || {};
  const p = { id, name, team: 'citizen', char: null, x: 0, z: 0, tx: 0, tz: 0, yaw: 0, tyaw: 0, mv: 0, run: 0, tag: null, sc: sk.sc || 'h0', sz: sk.sz || 'z0', sb: sk.sb || 'b0' };
  p.char = makeChar('citizen', p.sc); G.scene.add(p.char.group); syncGun(p);
  if (id !== myId) { p.tag = nameSprite(name, CITIZEN_COLOR); p.char.group.add(p.tag); }
  G.players.set(id, p); return p;
}
function syncGun(p) {
  const P = BALLP.b12; if (p.sb !== 'b12' || !P || p.gun) return;
  const h = new THREE.Group(), o = P.obj.clone(true); o.scale.multiplyScalar(0.62); h.add(o);
  const fl = new THREE.Sprite(new THREE.SpriteMaterial({ map: haloT || haloTex(), color: 0xffd060, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending })); fl.scale.set(0.5, 0.5, 1); fl.position.set(0, 0.03, 0.27); fl.visible = false; h.add(fl);
  h.position.set(-0.3, 1.02, 0.4); p.char.group.add(h); p.gun = h; p.gunFl = fl;
}
function setTeam(p, team) {
  if (p.team === team && p.char) return; p.team = team;
  const old = p.char.group; G.scene.remove(old);
  p.char = makeChar(team, team === 'zombie' ? p.sz : p.sc); p.char.group.position.copy(old.position); p.char.group.rotation.copy(old.rotation); G.scene.add(p.char.group); p.gun = null; syncGun(p);
  if (p.tag) { p.tag.material.map.dispose(); p.tag.material.dispose(); p.tag = nameSprite(p.name, team === 'zombie' ? ZOMBIE_COLOR : CITIZEN_COLOR); p.char.group.add(p.tag); }
}

async function startGame(m) {
  try { await startGame2(m); } catch (e) { showErr('게임 시작 오류: ' + (e && e.message || e)); console.error(e); hideLoading(); }
}
function showErr(t) { const p = $('err'); p.style.display = 'block'; p.textContent += t + '\n'; }
window.addEventListener('error', e => showErr(e.message)); window.addEventListener('unhandledrejection', e => showErr(String(e.reason && e.reason.message || e.reason)));
async function startGame2(m) {
  stopGame(); ensureRenderer(); show('game'); clearChat(); showLoading('차를 수리하는 중... 맵을 불러오고 있어요');
  $('countdown').style.display = 'none';
  G.scene = new THREE.Scene(); G.cam = new THREE.PerspectiveCamera(70, innerWidth / innerHeight, 0.1, 300);
  G.stam = 1; G.stamLock = false; G.stamIdle = 0; G.over = false; G.fx = []; G.coinMeshes = new Map(); G.coinData = new Map(); G.decals = []; G.freeze = 0; RL.on = false; $('roulette').classList.remove('on'); G.dbgDone = false; G.ready = false; G.running = true; G.left = C.ROUND_TIME; G.count = C.COUNTDOWN; G.cdLeft = 0; G.cdMax = 1;
  G.names = new Map(m.players.map(p => [p.id, p.name]));
  G.skins = new Map(m.players.map(p => [p.id, { sc: p.sc || 'h0', sz: p.sz || 'z0', sb: p.sb || 'b0' }]));
  G.coinData = new Map((m.coins || []).map(c => [c[0], c])); G.coinMeshes = new Map(); G.decals = []; G.myCoins = 0; G.paid = false;
  $('hudRole').textContent = '맵 불러오는 중...';
  haloT = haloTex();
  const need = new Set(['h0', 'z0']); if (m.tutorial) need.add('h1'); for (const p of m.players) { need.add(p.sc || 'h0'); need.add(p.sz || 'z0'); }
  await Promise.all([...need].map(id => loadModel(id).catch(e => showErr('스킨 로딩 실패 ' + id + ': ' + e.message))));
  await Promise.all([...new Set(m.players.map(p => p.sb || 'b0'))].map(id => loadBallSkin(id).catch(e => console.warn('공 스킨', id, e))));
  await buildWorld(m.seed);
  if (!G.running) return;
  for (const c of G.coinData.values()) addCoinMesh(c);
  for (let i = 0; i < 22 && bloodProtos.length; i++) spawnDecal((Math.random() * 2 - 1) * 46, (Math.random() * 2 - 1) * 46, 1.6 + Math.random() * 2.2);
  for (const p of m.players) { try { addPlayer(p.id, p.name); } catch (e) { showErr('캐릭터 생성 오류: ' + e.message); } }
  G.ready = true; G.me.yaw = 0; G.me.pitch = 0.15; hideLoading();
  if (!m.tutorial) TUT.on = false; else spawnOfficer();
  const spawn = G.pendingSnap; G.pendingSnap = null; if (spawn) onSnap(spawn);
  $('lockHint').style.display = 'block'; lock();
}
function stopGame() {
  G.running = false; G.ready = false;
  if (G.scene) { G.scene.traverse(o => { if (o.isMesh && o.material && o.material.map && o.material.map.isCanvasTexture) o.material.map.dispose(); }); }
  G.scene = null; G.players.clear(); G.balls.clear(); G.mapGroup = null; G.pendingSnap = null;
}

/* ───────── 바닥 크레딧(돈) / 핏자국 ───────── */
function addCoinMesh(c) {
  if (!G.scene || !coinProto || !G.coinMeshes || G.coinMeshes.has(c[0])) return;
  const grp = new THREE.Group(); const body = coinProto.clone(true); grp.add(body);
  const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: haloT, color: 0x9bff7a, transparent: true, opacity: 0.55, depthWrite: false })); halo.scale.set(2.2, 2.2, 1); halo.position.y = 0.1; grp.add(halo);
  grp.position.set(c[1], 1.0, c[2]); G.scene.add(grp); G.coinMeshes.set(c[0], { grp, body, ph: Math.random() * 6 });
}
function onCoin(m) {
  if (G.coinData) G.coinData.delete(m.id);
  const cm = G.coinMeshes && G.coinMeshes.get(m.id); if (cm) { G.scene.remove(cm.grp); G.coinMeshes.delete(m.id); }
  if (m.by === myId) { G.myCoins = m.n; audio.ding(); }
}
function spawnDecal(x, z, size) {
  if (!G.scene || !bloodProtos.length) return;
  const proto = bloodProtos[Math.random() * bloodProtos.length | 0], g = proto.clone(true);
  g.scale.setScalar(size / proto.userData.size); g.position.set(x, 0.03 + Math.random() * 0.01, z); g.rotation.y = Math.random() * 6.28; G.scene.add(g); G.decals.push(g);
  while (G.decals.length > 60) { const o = G.decals.shift(); G.scene.remove(o); }
}
function onSnap(m) {
  if (!G.ready) { G.pendingSnap = m; return; }
  G.left = m.left; G.count = m.count; G.freeze = m.freeze || 0;
  const seen = new Set();
  for (const e of m.p) {
    const [id, x, z, yaw, zom, mv, run, cd, cdMax] = e;
    const p = G.players.get(id) || addPlayer(id, G.names.get(id) || '?');
    if (!p.init && zom && m.count > 0) p.rise = { t0: null, dur: 5.2 };
    setTeam(p, zom ? 'zombie' : 'citizen');
    if (id === myId) {
      if (!p.init) { G.me.x = x; G.me.z = z; G.me.yaw = yaw; G.me.face = yaw; G.me.vx = 0; G.me.vz = 0; G.camHead = null; p.init = true; }
      G.cdLeft = cd; G.cdMax = cdMax || 1;
    } else {
      if (!p.init) { p.x = x; p.z = z; p.yaw = yaw; p.init = true; }
      p.tx = x; p.tz = z; p.tyaw = yaw; p.mv = mv; p.run = run;
    }
  }
  const ids = new Set(m.p.map(e => e[0]));
  for (const [id, p] of G.players) if (!ids.has(id)) { G.scene.remove(p.char.group); G.players.delete(id); }
  for (const e of m.b) {
    seen.add(e[0]);
    let b = G.balls.get(e[0]);
    if (!b) {
      const sk = e[5] || 'b0', bm = ballMesh(sk, !!e[4]), mesh = bm.mesh;
      const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: haloT, color: e[4] ? 0x66ff44 : 0x55aaff, transparent: true, opacity: 0.7, depthWrite: false, fog: false }));
      halo.scale.set(2.2, 2.2, 1);
      const grp = new THREE.Group(); grp.add(mesh); grp.add(halo); G.scene.add(grp);
      b = { grp, mesh, kind: bm.kind }; G.balls.set(e[0], b); grp.position.set(e[1], e[2], e[3]);
      if (sk === 'b12') { audio.shot(); const op = G.players.get(e[6]); if (op) op.gunT = performance.now(); }
    }
    b.tx = e[1]; b.ty = e[2]; b.tz = e[3];
  }
  for (const [id, b] of G.balls) if (!seen.has(id)) { G.scene.remove(b.grp); G.balls.delete(id); }
  updateHud();
}
function updateHud() {
  let c = 0, z = 0; for (const p of G.players.values()) p.team === 'zombie' ? z++ : c++;
  $('hudCounts').innerHTML = `${ic('citizen')} 시민 ${c}<br>${ic('zombie')} 좀비 ${z}`;
  $('hudCoins').innerHTML = `${ic('credit')} 줍은 돈 <b>${G.myCoins || 0}</b>개`;
  const mm = Math.floor(G.left / 60), ss = Math.floor(G.left % 60);
  $('hudTimer').textContent = `${mm}:${String(ss).padStart(2, '0')}`;
  const me = G.players.get(myId), zom = me && me.team === 'zombie';
  $('hudRole').innerHTML = zom ? '<span style="color:' + ZOMBIE_COLOR + '">' + ic('zombie') + ' 좀비</span><br>시민을 맞춰 감염시켜!' : '<span style="color:' + CITIZEN_COLOR + '">' + ic('citizen') + ' 시민</span><br>좀비를 맞춰 구해내!';
  const cd = $('countdown');
  if (G.count > 0) { cd.style.display = 'flex'; cd.innerHTML = `<small>당신은 ${ic(zom ? 'zombie' : 'citizen')} ${zom ? '좀비' : '시민'}!</small>${Math.ceil(G.count)}`; } else cd.style.display = 'none';
}
function onHit(m) {
  if (m.fromId === myId || m.toId === myId) TUT.hit = true;
  if (m.x !== undefined) spawnDecal(m.x, m.z, 1.4 + Math.random() * 1.2);
  const d = document.createElement('div'); d.innerHTML = ic(m.team === 'zombie' ? 'zombie' : 'citizen'); d.appendChild(document.createTextNode(` ${m.from} → ${m.to} ${m.team === 'zombie' ? '감염!' : '구조!'}`));
  $('hitFeed').appendChild(d); setTimeout(() => d.remove(), 4000);
  if (m.toId !== myId) audio.scream(0.28, true);
  if (m.toId === myId) { jumpScare(G.players.get(m.fromId)); const f = $('flash'); f.classList.add('on'); setTimeout(() => f.classList.remove('on'), 80); toast(m.team === 'zombie' ? '감염됐다! 이제 좀비!' : '구조됐다! 이제 시민!'); }
}
function onEnd(m) {
  G.over = true; if (document.pointerLockElement) document.exitPointerLock();
  const mine = m.results.find(r => r.id === myId);
  const wt = m.winner === 'zombie' ? 'zombie' : 'citizen';
  $('resTitle').innerHTML = `<canvas class="cheer big" width="200" height="260" data-team="${wt}" data-skin="${SAVE.eq[wt]}" data-ph="0"></canvas><span class="t"></span><canvas class="cheer big" width="200" height="260" data-team="${wt}" data-skin="${SAVE.eq[wt]}" data-ph="1.4"></canvas>`;
  $('resTitle').querySelector('.t').textContent = wt === 'zombie' ? '좀비 승리!' : '시민 승리!';
  $('resTitle').style.color = m.winner === 'zombie' ? ZOMBIE_COLOR : CITIZEN_COLOR;
  $('resSub').textContent = mine ? (mine.win ? '🎉 우리 팀이 이겼어요!' : '😢 우리 팀이 졌어요') : '';
  const t = $('resTable');
  t.innerHTML = '<tr><th>순위</th><th>닉네임</th><th>시민 시간</th><th>좀비 시간</th><th>맞춘 수</th><th>승리</th><th>점수</th><th>줍은 돈</th><th>크레딧</th></tr>';
  m.results.forEach((r, i) => {
    const tr = document.createElement('tr'); if (r.mvp) tr.className = 'mvp'; if (r.id === myId) tr.classList.add('me');
    const cells = [i + 1, (r.mvp ? '👑 MVP ' : '') + r.name, r.citSec + '초', r.zomSec + '초', r.hits + '명', r.win ? '승' : '패', r.score, r.coins + '개', '+' + r.credits];
    cells.forEach(v => { const td = document.createElement('td'); td.textContent = v; tr.appendChild(td); });
    t.appendChild(tr);
  });
  if (mine && !G.paid) { G.paid = true; SAVE.credits += mine.credits; saveData(); }
  $('resCredits').innerHTML = mine ? `${ic('credit')} 크레딧 <b>+${mine.credits}</b> 획득! <small>(돈 ${mine.coins}개 × ${C.COIN_VALUE} + ${mine.rank}위 보너스 ${mine.rankBonus})</small> · 보유 ${SAVE.credits}` : '';
  const b = $('resBtns'); b.innerHTML = '';
  const mk = (txt, fn, cls = '') => { const x = document.createElement('button'); x.className = 'btn ' + cls; x.textContent = txt; x.onclick = fn; b.appendChild(x); };
  if (roomInfoCur && roomInfoCur.solo) { mk('🔁 다시 하기', () => { toMenu(); go({ type: 'create', solo: true }); }, 'green'); mk('메인으로', toMenu, 'ghost'); }
  else {
    if (roomInfoCur && roomInfoCur.hostId === myId) mk('로비로', () => send({ type: 'toLobby' }), 'green');
    else { const s = document.createElement('span'); s.textContent = '방장이 로비로 이동시킬 때까지 기다려주세요...'; b.appendChild(s); }
    mk('나가기', toMenu, 'ghost');
  }
  setTimeout(() => { if (G.over) show('result'); }, 1200);
}
// 방장이 로비로 → 서버가 room(lobby) 전송 → 로비 표시 (onMsg room 처리)

/* ───────── 사운드 / 음악 (WebAudio로 코드에서 직접 생성) ───────── */
const audio = {
  ctx: null, nextBeat: 0, want: 'lobby', mode: null, step: 0, nextT: 0,
  mtof: m => 440 * Math.pow(2, (m - 69) / 12),
  init() {
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return; }
    try {
      const c = this.ctx = new (window.AudioContext || window.webkitAudioContext)();
      this.master = c.createGain(); this.master.gain.value = 0.7; this.master.connect(c.destination);
      this.sfx = c.createGain(); this.sfx.connect(this.master);
      this.mus = c.createGain(); this.mus.gain.value = 0.5; this.mus.connect(this.master);
      this.amb = c.createGain(); this.amb.gain.value = 0; this.amb.connect(this.master);
      // 잔잔한 음악용 에코
      this.fx = c.createGain(); const dl = c.createDelay(1); dl.delayTime.value = 0.43; const fb = c.createGain(); fb.gain.value = 0.4;
      const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2200; this.fx.connect(dl); dl.connect(lp); lp.connect(fb); fb.connect(dl); lp.connect(this.mus);
      // 노이즈 버퍼 (바람/타악기/비명 숨소리)
      const nb = this.noiseBuf = c.createBuffer(1, c.sampleRate * 2, c.sampleRate), d = nb.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      // 분위기(드론 + 바람)
      for (const f of [41, 43.3, 82.6]) { const o = c.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f; const lp2 = c.createBiquadFilter(); lp2.type = 'lowpass'; lp2.frequency.value = 160; const gn = c.createGain(); gn.gain.value = 0.05; o.connect(lp2); lp2.connect(gn); gn.connect(this.amb); o.start(); }
      const n = c.createBufferSource(); n.buffer = nb; n.loop = true; const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 500; bp.Q.value = 0.7;
      const lfo = c.createOscillator(); lfo.frequency.value = 0.13; const lg = c.createGain(); lg.gain.value = 300; lfo.connect(lg); lg.connect(bp.frequency); lfo.start();
      const wg = c.createGain(); wg.gain.value = 0.2; n.connect(bp); bp.connect(wg); wg.connect(this.amb); n.start();
      setInterval(() => this.sched(), 50);
      const w = this.want; this.mode = null; this.setMode(w);
    } catch (e) { console.warn('audio', e); }
  },
  setMode(mode) {
    this.want = mode; if (!this.ctx || this.mode === mode) return; this.mode = mode; this.step = 0; this.nextT = this.ctx.currentTime + 0.15;
    const t = this.ctx.currentTime;
    this.amb.gain.cancelScheduledValues(t); this.amb.gain.linearRampToValueAtTime(mode === 'game' ? 0.45 : 0.1, t + 1.5);
    this.mus.gain.cancelScheduledValues(t); this.mus.gain.linearRampToValueAtTime(mode === 'game' ? 0.42 : 0.55, t + 0.8);
  },
  sched() {
    const c = this.ctx; if (!c || !this.mode) return;
    const dur = this.mode === 'lobby' ? 60 / 140 / 2 : 0.5;
    if (this.nextT < c.currentTime - 0.5) this.nextT = c.currentTime;
    while (this.nextT < c.currentTime + 0.25) { this.mode === 'lobby' ? this.lobbyStep(this.step, this.nextT) : this.gameStep(this.step, this.nextT); this.step++; this.nextT += dur; }
  },
  note(m, t, dur, type, vol, dest, dest2) {
    const c = this.ctx, o = c.createOscillator(), g = c.createGain(); o.type = type; o.frequency.value = this.mtof(m);
    g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(vol, t + 0.012); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(dest || this.mus); if (dest2) g.connect(dest2); o.start(t); o.stop(t + dur + 0.05);
  },
  hit(t, dur, vol, hp) {
    const c = this.ctx, s = c.createBufferSource(); s.buffer = this.noiseBuf; const f = c.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = hp; const g = c.createGain();
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur); s.connect(f); f.connect(g); g.connect(this.mus); s.start(t, Math.random()); s.stop(t + dur + 0.02);
  },
  kick(t) { const c = this.ctx, o = c.createOscillator(), g = c.createGain(); o.frequency.setValueAtTime(140, t); o.frequency.exponentialRampToValueAtTime(40, t + 0.12); g.gain.setValueAtTime(0.5, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16); o.connect(g); g.connect(this.mus); o.start(t); o.stop(t + 0.2); },
  // 로비: 무섭지만 통통 튀는 유쾌한 멜로디 (A 하모닉 마이너, 140BPM)
  lobbyStep(i, t) {
    const MEL = [69,0,72,0,76,0,72,0, 69,0,72,0,76,0,74,72, 71,0,74,0,77,0,74,0, 68,0,71,0,76,0,0,0];
    const BAS = [45,0,52,0,45,0,52,0, 45,0,52,0,45,0,52,0, 40,0,47,0,40,0,47,0, 40,0,47,0,40,0,47,0];
    const k = i % 32, m = MEL[k], b = BAS[k];
    if (m) { this.note(m, t, 0.2, 'triangle', 0.15); this.note(m + 24, t, 0.12, 'sine', 0.035); }
    if (b) this.note(b, t, 0.17, 'triangle', 0.2);
    if (k % 8 === 0 || k % 8 === 4) this.kick(t);
    if (k % 2 === 1) this.hit(t, 0.05, 0.05, 6500);
    if (k === 30) { this.note(81, t, 0.25, 'sine', 0.07); this.note(80, t + 0.21, 0.25, 'sine', 0.07); this.note(76, t + 0.43, 0.4, 'sine', 0.08); }
    if (k === 15 && (i >> 5) % 2 === 1) this.note(93, t, 0.3, 'sine', 0.05);       // 가끔 으스스한 종소리
  },
  // 플레이 중: 잔잔한 아르페지오 (Am - F - Dm - E)
  gameStep(i, t) {
    const CH = [[57,60,64,69], [53,57,60,65], [50,53,57,62], [52,56,59,64]], PAT = [0,1,2,3,2,1,2,1];
    const ch = CH[(i >> 3) % 4], k = i % 8;
    this.note(ch[PAT[k]], t, 1.6, 'sine', 0.11, this.mus, this.fx);
    if (k === 0) this.note(ch[0] - 12, t, 4, 'triangle', 0.07);
    if (i % 16 === 6) this.note(ch[3] + 12, t, 2.2, 'sine', 0.06, this.mus, this.fx);
  },
  beep(freq, dur, vol, type = 'sine', slide = 0) {
    if (!this.ctx) return; const c = this.ctx, t = c.currentTime, o = c.createOscillator(), g2 = c.createGain();
    o.type = type; o.frequency.setValueAtTime(freq, t); if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(20, freq + slide), t + dur);
    g2.gain.setValueAtTime(vol, t); g2.gain.exponentialRampToValueAtTime(0.0001, t + dur); o.connect(g2); g2.connect(this.sfx); o.start(t); o.stop(t + dur + 0.02);
  },
  heart(dist, t) {
    if (!this.ctx || dist > 16 || t < this.nextBeat) return;
    const k = Math.max(0, Math.min(1, 1 - dist / 16)); this.nextBeat = t + 1.0 - 0.55 * k;
    this.beep(58, 0.16, 0.5 * (0.3 + k), 'sine', -20); setTimeout(() => this.beep(52, 0.18, 0.4 * (0.3 + k), 'sine', -18), 170);
  },
  // 여자 비명 (성대음 + 포먼트 필터로 합성). 진짜 목소리 파일을 쓰려면 scream() 안을 교체하면 됨
  scream(vol = 1, far = false) {
    if (!this.ctx) return; const c = this.ctx, t = c.currentTime, dur = far ? 0.9 : 1.5, base = far ? 1.15 : 1;
    const out = c.createGain(); out.gain.setValueAtTime(0, t); out.gain.linearRampToValueAtTime(vol, t + 0.03); out.gain.setValueAtTime(vol, t + dur * 0.55); out.gain.exponentialRampToValueAtTime(0.001, t + dur); out.connect(this.sfx);
    const shaper = c.createWaveShaper(), cv = new Float32Array(256); for (let i = 0; i < 256; i++) { const x = i / 128 - 1; cv[i] = Math.tanh(x * 3); } shaper.curve = cv;
    for (const det of [1, 1.012]) {
      const o = c.createOscillator(); o.type = 'sawtooth'; const f = o.frequency;
      f.setValueAtTime(620 * base * det, t); f.exponentialRampToValueAtTime(1350 * base * det, t + 0.16); f.linearRampToValueAtTime(1180 * base * det, t + dur * 0.6); f.exponentialRampToValueAtTime(760 * base * det, t + dur);
      const vib = c.createOscillator(); vib.frequency.value = 6.5; const vg = c.createGain(); vg.gain.value = 38; vib.connect(vg); vg.connect(f); vib.start(t); vib.stop(t + dur + 0.1);
      o.connect(shaper); o.start(t); o.stop(t + dur + 0.1);
    }
    for (const [fr, q, gn] of [[900, 6, 1], [1700, 8, 0.7], [2900, 10, 0.45], [3800, 8, 0.2]]) {
      const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = fr * (far ? 1.05 : 1); bp.Q.value = q; const g = c.createGain(); g.gain.value = gn; shaper.connect(bp); bp.connect(g); g.connect(out);
    }
    const ns = c.createBufferSource(); ns.buffer = this.noiseBuf; const nf = c.createBiquadFilter(); nf.type = 'bandpass'; nf.frequency.value = 3500; nf.Q.value = 1; const ng = c.createGain(); ng.gain.value = 0.35; ns.connect(nf); nf.connect(ng); ng.connect(out); ns.start(t); ns.stop(t + dur);
  },
  shot() {
    if (!this.ctx) return; const c = this.ctx, t = c.currentTime;
    const ns = c.createBufferSource(); ns.buffer = this.noiseBuf; const nf = c.createBiquadFilter(); nf.type = 'bandpass'; nf.frequency.value = 1900; nf.Q.value = 0.7; const ng = c.createGain(); ng.gain.setValueAtTime(1.0, t); ng.gain.exponentialRampToValueAtTime(0.001, t + 0.16); ns.connect(nf); nf.connect(ng); ng.connect(this.sfx); ns.start(t); ns.stop(t + 0.2);
    const o = c.createOscillator(); o.type = 'triangle'; o.frequency.setValueAtTime(260, t); o.frequency.exponentialRampToValueAtTime(55, t + 0.14); const og = c.createGain(); og.gain.setValueAtTime(0.8, t); og.gain.exponentialRampToValueAtTime(0.001, t + 0.18); o.connect(og); og.connect(this.sfx); o.start(t); o.stop(t + 0.2);
  },
  thump() {
    if (!this.ctx) return; const c = this.ctx, t = c.currentTime;
    const o = c.createOscillator(); o.type = 'sine'; o.frequency.setValueAtTime(140, t); o.frequency.exponentialRampToValueAtTime(30, t + 0.4);
    const og = c.createGain(); og.gain.setValueAtTime(1, t); og.gain.exponentialRampToValueAtTime(0.001, t + 0.5); o.connect(og); og.connect(this.sfx); o.start(t); o.stop(t + 0.55);
    const ns = c.createBufferSource(); ns.buffer = this.noiseBuf; const nf = c.createBiquadFilter(); nf.type = 'bandpass'; nf.frequency.value = 700; const ng = c.createGain(); ng.gain.setValueAtTime(0.8, t); ng.gain.exponentialRampToValueAtTime(0.001, t + 0.4); ns.connect(nf); nf.connect(ng); ng.connect(this.sfx); ns.start(t); ns.stop(t + 0.45);
  },
  rumble() {
    if (!this.ctx) return; const c = this.ctx, t = c.currentTime;
    const ns = c.createBufferSource(); ns.buffer = this.noiseBuf; ns.loop = true; const nf = c.createBiquadFilter(); nf.type = 'lowpass'; nf.frequency.value = 160; const ng = c.createGain();
    ng.gain.setValueAtTime(0, t); ng.gain.linearRampToValueAtTime(0.9, t + 0.8); ng.gain.linearRampToValueAtTime(0, t + 1.2); ns.connect(nf); nf.connect(ng); ng.connect(this.sfx); ns.start(t); ns.stop(t + 1.3);
  },
  groan() {
    if (!this.ctx) return; const c = this.ctx, t = c.currentTime, dur = 2.6;
    const out = c.createGain(); out.gain.setValueAtTime(0, t); out.gain.linearRampToValueAtTime(0.9, t + 0.5); out.gain.setValueAtTime(0.9, t + 1.4); out.gain.exponentialRampToValueAtTime(0.001, t + dur); out.connect(this.sfx);
    const o = c.createOscillator(); o.type = 'sawtooth'; o.frequency.setValueAtTime(95, t); o.frequency.linearRampToValueAtTime(62, t + 1.4); o.frequency.linearRampToValueAtTime(48, t + dur);
    const vib = c.createOscillator(); vib.frequency.value = 5; const vg = c.createGain(); vg.gain.value = 5; vib.connect(vg); vg.connect(o.frequency); vib.start(t); vib.stop(t + dur);
    for (const [fr, q, gn] of [[320, 5, 1], [760, 6, 0.7], [2100, 8, 0.25]]) { const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.setValueAtTime(fr, t); bp.frequency.linearRampToValueAtTime(fr * 1.5, t + 1.2); bp.Q.value = q; const g = c.createGain(); g.gain.value = gn; o.connect(bp); bp.connect(g); g.connect(out); }
    o.start(t); o.stop(t + dur);
    const ns = c.createBufferSource(); ns.buffer = this.noiseBuf; const nf = c.createBiquadFilter(); nf.type = 'lowpass'; nf.frequency.value = 500; const ng = c.createGain(); ng.gain.setValueAtTime(0.5, t); ng.gain.exponentialRampToValueAtTime(0.001, t + dur); ns.connect(nf); nf.connect(ng); ng.connect(this.sfx); ns.start(t); ns.stop(t + dur);
  },
  engine(v, on) {
    if (!this.ctx) return; const c = this.ctx;
    if (!on) { if (this.eng) { try { this.eng.o.stop(); } catch (e) {} this.eng = null; } return; }
    if (!this.eng) { const o = c.createOscillator(); o.type = 'sawtooth'; const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 260; const g2 = c.createGain(); g2.gain.value = 0; o.connect(lp); lp.connect(g2); g2.connect(this.sfx); o.start(); this.eng = { o, g: g2 }; }
    this.eng.o.frequency.setTargetAtTime(38 + v * 3.2, c.currentTime, 0.05); this.eng.g.gain.setTargetAtTime(v > 0.2 ? 0.16 : 0.05 * (0.5 + Math.random()), c.currentTime, 0.05);
  },
  bang() {
    if (!this.ctx) return; const c = this.ctx, t = c.currentTime; this.beep(70, 0.9, 0.9, 'sine', -40);
    const ns = c.createBufferSource(); ns.buffer = this.noiseBuf; const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 1800; const g2 = c.createGain(); g2.gain.setValueAtTime(0.9, t); g2.gain.exponentialRampToValueAtTime(0.001, t + 0.7); ns.connect(f); f.connect(g2); g2.connect(this.sfx); ns.start(t); ns.stop(t + 0.8);
  },
  howl() { this.beep(420, 1.8, 0.22, 'sine', -250); setTimeout(() => this.beep(330, 1.6, 0.18, 'sine', -200), 500); },
  ding() { this.beep(1320, 0.12, 0.25, 'triangle'); setTimeout(() => this.beep(1760, 0.2, 0.22, 'triangle'), 70); },
  stinger() { this.beep(90, 0.7, 0.9, 'sawtooth', -60); this.beep(45, 0.9, 0.9, 'sine', -15); },
  tick() { this.beep(950, 0.04, 0.1, 'square'); },
  gong() { this.beep(196, 1.6, 0.4, 'sine'); this.beep(293, 1.4, 0.25, 'sine'); this.beep(98, 1.8, 0.4, 'triangle'); }
};
addEventListener('pointerdown', () => audio.init());
addEventListener('keydown', () => audio.init());

/* ───────── 룰렛 (전원 같은 팀이 되면 새 시민/좀비 1명 추첨) ───────── */
const RL = { on: false, t0: 0, dur: 0, final: 0, names: [], win: 0, toTeam: '', lastIdx: -1, done: false };
function startRoulette(m) {
  RL.on = true; RL.names = m.names; RL.win = m.names.findIndex(n => n.id === m.winnerId); RL.toTeam = m.toTeam; RL.t0 = performance.now(); RL.done = false; RL.lastIdx = -1;
  RL.dur = (m.dur - 2) * 1000;
  const s = Math.PI * 2 / RL.names.length; RL.final = Math.PI * 2 * 6 - (RL.win + 0.5) * s;
  $('rlTitle').innerHTML = m.toTeam === 'citizen' ? ic('zombie') + ' 좀비만 남았다!<br>룰렛으로 새 <span style="color:' + CITIZEN_COLOR + '">시민</span> 1명을 뽑아요' : ic('citizen') + ' 좀비가 사라졌다!<br>룰렛으로 새 <span style="color:' + ZOMBIE_COLOR + '">좀비</span> 1명이 나와요';
  $('rlResult').textContent = ''; $('roulette').classList.add('on');
  if (document.pointerLockElement) document.exitPointerLock();
}
function drawWheel(rot) {
  const cv = $('rlCanvas'), x = cv.getContext('2d'), R = 210, n = RL.names.length, s = Math.PI * 2 / n;
  x.clearRect(0, 0, 440, 440); x.save(); x.translate(220, 220);
  for (let i = 0; i < n; i++) {
    const a0 = -Math.PI / 2 + rot + i * s;
    x.beginPath(); x.moveTo(0, 0); x.arc(0, 0, R, a0, a0 + s); x.closePath();
    x.fillStyle = i % 2 ? '#7a1020' : '#2b1450'; x.fill(); x.strokeStyle = '#ffe066'; x.lineWidth = 3; x.stroke();
    x.save(); x.rotate(a0 + s / 2); x.textAlign = 'right'; x.fillStyle = '#fff'; x.font = 'bold 22px sans-serif'; x.fillText(RL.names[i].name.slice(0, 8), R - 14, 8); x.restore();
  }
  x.beginPath(); x.arc(0, 0, 26, 0, 7); x.fillStyle = '#ffe066'; x.fill(); x.restore();
}
function tickRoulette() {
  if (!RL.on) return;
  const e = Math.min(1, (performance.now() - RL.t0) / RL.dur), ease = 1 - Math.pow(1 - e, 3), rot = RL.final * ease;
  drawWheel(rot);
  const s = Math.PI * 2 / RL.names.length, idx = Math.floor((((-rot) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2) / s);
  if (idx !== RL.lastIdx && e < 1) { RL.lastIdx = idx; audio.tick(); }
  if (e >= 1 && !RL.done) {
    RL.done = true; audio.gong();
    $('rlResult').innerHTML = ic(RL.toTeam === 'zombie' ? 'zombie' : 'citizen') + ` <b style="color:${RL.toTeam === 'zombie' ? ZOMBIE_COLOR : CITIZEN_COLOR}"></b>`;
    $('rlResult').querySelector('b').textContent = RL.names[RL.win].name + (RL.toTeam === 'zombie' ? ' 님이 좀비!' : ' 님이 시민!');
  }
}
function endRoulette(m) {
  RL.on = false; $('roulette').classList.remove('on'); if (screen === 'game' && !G.over) lock();
  if (m && m.id) {
    if (m.id === myId) { G.me.x = m.x; G.me.z = m.z; G.me.yaw = m.yaw; G.me.face = m.yaw; G.me.vx = 0; G.me.vz = 0; G.camHead = null; }
    const p = G.players.get(m.id); if (p) { p.x = p.tx = m.x; p.z = p.tz = m.z; p.yaw = p.tyaw = m.yaw; if (m.team === 'zombie') p.rise = { t0: null, dur: 5.2 }; }
  }
}

/* ───────── 점프스케어 (나를 맞춘 사람의 얼굴이 갑자기 튀어나옴) ───────── */
const SC = { r: null, last: 0 };
function jumpScare(p) {
  if (!p || !p.char) return; const now = performance.now(); if (now - SC.last < 3000) return; SC.last = now;
  const cv = $('scareCanvas'), root = $('scare');
  try {
    if (!SC.r) SC.r = new THREE.WebGLRenderer({ canvas: cv, antialias: true });
    SC.r.setPixelRatio(1); SC.r.setSize(innerWidth, innerHeight, false);
    const sc = new THREE.Scene(), cam = new THREE.PerspectiveCamera(52, innerWidth / innerHeight, 0.05, 30);
    const ch = makeChar(p.team, p.team === 'zombie' ? p.sz : p.sc); ch.group.children.forEach(c => { if (c.geometry && c.geometry.type === 'RingGeometry') c.visible = false; }); sc.add(ch.group);
    sc.add(new THREE.AmbientLight(0xffffff, 0.8)); const red = new THREE.PointLight(0xff2a1a, 25, 8, 1.4); sc.add(red);
    const up = new THREE.DirectionalLight(0xffffff, 1.6); up.position.set(0, -0.6, 1); sc.add(up);
    root.classList.add('on'); audio.stinger(); audio.scream(1.0);
    const t0 = performance.now();
    const loop = () => {
      const t = (performance.now() - t0) / 1000; if (t > 1.25) { root.classList.remove('on'); return; }
      const z = t < 0.18 ? 2.3 - (2.3 - 0.62) * (t / 0.18) : 0.62 - 0.05 * Math.min(1, (t - 0.18));
      cam.position.set((Math.random() - 0.5) * 0.04, 1.63 + (Math.random() - 0.5) * 0.04, z); cam.lookAt(0, 1.6, 0); red.position.set(0.3, 1.9, z + 0.3);
      sc.background = new THREE.Color(Math.floor(t * 14) % 2 ? 0x300000 : 0x000000);
      ch.mixer.update(0.016); SC.r.render(sc, cam); requestAnimationFrame(loop);
    };
    loop();
  } catch (e) { console.warn('scare', e); root.classList.remove('on'); }
}


/* ───────── 좀비가 무덤에서 기어 나오는 연출 ───────── */
const _imgCache = new Map();
function texPixels(tex) {
  const img = tex && tex.image; if (!img) return null;
  if (_imgCache.has(tex)) return _imgCache.get(tex);
  let r = null; try { const w = img.width || img.videoWidth, h = img.height || img.videoHeight, cv = document.createElement('canvas'); cv.width = w; cv.height = h; const x = cv.getContext('2d', { willReadFrequently: true }); x.drawImage(img, 0, 0); r = { w, h, d: x.getImageData(0, 0, w, h).data }; } catch (e) {}
  _imgCache.set(tex, r); return r;
}
function sampleColors(obj, pred) {    // pred(boneName) 가 true 인 본에 붙은 정점들의 색 중 가장 많은 색
  const cnt = new Map();
  obj.traverse(c => {
    if (!c.isMesh || !c.geometry) return;
    const geo = c.geometry, uv = geo.attributes.uv, si = geo.attributes.skinIndex, sw = geo.attributes.skinWeight, n = geo.attributes.position.count;
    const mats = Array.isArray(c.material) ? c.material : [c.material], vm = new Uint8Array(n);
    if (Array.isArray(c.material) && geo.groups.length) for (const gr of geo.groups) for (let i = gr.start; i < gr.start + gr.count; i++) { const vi = geo.index ? geo.index.getX(i) : i; if (vi < n) vm[vi] = gr.materialIndex; }
    const bones = c.skeleton ? c.skeleton.bones : null;
    for (let v = 0; v < n; v++) {
      if (pred) {
        if (!si || !bones) return;
        let bi = 0, bw = -1; for (let k = 0; k < 4; k++) { const w = sw.getComponent(v, k); if (w > bw) { bw = w; bi = si.getComponent(v, k); } }
        if (!bones[bi] || !pred(bones[bi].name || '')) continue;
      }
      const mt = mats[vm[v]] || mats[0]; let r, gg, b;
      if (mt.map && uv) { const px = texPixels(mt.map); if (!px) continue; const x = Math.min(px.w - 1, Math.max(0, Math.floor(uv.getX(v) * px.w))), y = Math.min(px.h - 1, Math.max(0, Math.floor((1 - uv.getY(v)) * px.h))), o = (y * px.w + x) * 4; if (px.d[o + 3] < 128) continue; r = px.d[o]; gg = px.d[o + 1]; b = px.d[o + 2]; }
      else if (mt.color) { r = Math.round(mt.color.r * 255); gg = Math.round(mt.color.g * 255); b = Math.round(mt.color.b * 255); } else continue;
      const key = (r >> 4) << 8 | (gg >> 4) << 4 | (b >> 4), e = cnt.get(key) || { n: 0, r: 0, g: 0, b: 0 }; e.n++; e.r += r; e.g += gg; e.b += b; cnt.set(key, e);
    }
  });
  let best = null; for (const e of cnt.values()) if (!best || e.n > best.n) best = e;
  return best ? new THREE.Color().setRGB(best.r / best.n / 255, best.g / best.n / 255, best.b / best.n / 255, THREE.SRGBColorSpace) : null;
}
function armColors(zid) {
  const m = models[zid]; if (!m) return { skin: new THREE.Color(0x86a86e), sleeve: new THREE.Color(0x4a3030) };
  if (m.armC) return m.armC;
  let skin = null, sleeve = null;
  try {
    skin = sampleColors(m.obj, n => /(lowerarm|forearm|fist|hand|wrist)/i.test(n));
    sleeve = sampleColors(m.obj, n => /upperarm|shoulder/i.test(n));
    if (!skin) skin = sampleColors(m.obj, n => /arm/i.test(n)) || sampleColors(m.obj, null);
  } catch (e) { console.warn('armColors', e); }
  return (m.armC = { skin: skin || new THREE.Color(0x86a86e), sleeve: sleeve || skin || new THREE.Color(0x4a3030) });
}
function makeZombieArm(cols) {
  const skin = new THREE.MeshStandardMaterial({ color: cols.skin, roughness: 0.9 }), dark = new THREE.MeshStandardMaterial({ color: cols.sleeve, roughness: 1 }), nail = new THREE.MeshStandardMaterial({ color: 0x2a2418, roughness: 1 });
  const cyl = (r0, r1, h, m, y) => { const c = new THREE.Mesh(new THREE.CylinderGeometry(r1, r0, h, 8), m); c.position.y = y; c.frustumCulled = false; return c; };
  const root = new THREE.Group(); root.rotation.order = 'YXZ';
  root.add(cyl(0.085, 0.07, 0.7, skin, 0.35)); root.add(cyl(0.1, 0.095, 0.34, dark, 0.2));
  const fore = new THREE.Group(); fore.position.y = 0.7; root.add(fore);
  const el = new THREE.Mesh(new THREE.SphereGeometry(0.075, 8, 6), skin); fore.add(el);
  fore.add(cyl(0.07, 0.055, 0.6, skin, 0.3));
  const hand = new THREE.Group(); hand.position.y = 0.6; fore.add(hand);
  const palm = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.1, 0.045), skin); palm.position.y = 0.05; hand.add(palm);
  const fingers = [];
  for (let i = 0; i < 4; i++) {
    const f1 = new THREE.Group(); f1.position.set(-0.048 + i * 0.032, 0.1, 0); hand.add(f1);
    const L = i === 1 || i === 2 ? 0.075 : 0.065; f1.add(cyl(0.015, 0.013, L, skin, L / 2));
    const f2 = new THREE.Group(); f2.position.y = L; f1.add(f2); f2.add(cyl(0.013, 0.01, L * 0.9, skin, L * 0.45)); const tip = new THREE.Mesh(new THREE.SphereGeometry(0.011, 6, 4), nail); tip.position.y = L * 0.9; f2.add(tip);
    fingers.push([f1, f2]);
  }
  const th = new THREE.Group(); th.position.set(0.07, 0.03, 0); th.rotation.z = -0.9; hand.add(th); th.add(cyl(0.016, 0.013, 0.07, skin, 0.035)); fingers.push([th, null]);
  return { root, fore, hand, fingers };
}
function spawnGraveFx(p) {
  if (!G.scene) return;
  const me = p.id === myId, x = me ? G.me.x : p.x, z = me ? G.me.z : p.z, yaw = me ? (G.me.face != null ? G.me.face : G.me.yaw) : p.yaw;
  const fx = { t0: performance.now(), objs: [], parts: [], x, z, yaw, arms: [], pops: [], burst: false };
  if (G.gproto) {
    const gp = G.gproto, k = 1.5 / (gp.size.y || 1), o = gp.obj.clone(true); o.scale.multiplyScalar(k);
    const holder = new THREE.Group(); holder.add(o); o.position.set(-gp.cx * k, -gp.minY * k, -gp.cz * k);
    holder.position.set(x - Math.sin(yaw) * 1.1, 0, z - Math.cos(yaw) * 1.1); holder.rotation.y = yaw + Math.PI; G.scene.add(holder); fx.objs.push(holder); fx.stone = holder; fx.stoneY = holder.rotation.y;
  }
  const crack = new THREE.Mesh(new THREE.CircleGeometry(1.2, 20), new THREE.MeshBasicMaterial({ color: 0x120a06, transparent: true, opacity: 0.9 })); crack.rotation.x = -Math.PI / 2; crack.position.set(x, 0.03, z); G.scene.add(crack); fx.objs.push(crack);
  const mound = new THREE.Mesh(new THREE.SphereGeometry(0.95, 14, 8), new THREE.MeshLambertMaterial({ color: 0x3a2a1c })); mound.scale.y = 0.22; mound.position.set(x, 0, z); G.scene.add(mound); fx.objs.push(mound); fx.mound = mound;
  const dm = new THREE.MeshLambertMaterial({ color: 0x4a3524 });
  const addPart = (vx, vy, vz, delay, sc) => { const s = (0.06 + Math.random() * 0.12) * (sc || 1), m = new THREE.Mesh(new THREE.BoxGeometry(s, s, s), dm); m.position.set(x + (Math.random() - 0.5) * 0.9, 0.1, z + (Math.random() - 0.5) * 0.9); G.scene.add(m); m.visible = false; fx.parts.push({ m, vx, vy, vz, delay }); };
  for (let i = 0; i < 26; i++) addPart((Math.random() - 0.5) * 1.2, 0.8 + Math.random() * 1.6, (Math.random() - 0.5) * 1.2, Math.random() * 0.9);          // 진동하며 튀는 흙
  for (let i = 0; i < 80; i++) { const a = Math.random() * 6.28, sp = 1.5 + Math.random() * 3.5; addPart(Math.cos(a) * sp, 4 + Math.random() * 5, Math.sin(a) * sp, 0.9 + Math.random() * 0.12, 1.2); }   // 팍! 폭발
  // 먼지 구름
  for (let i = 0; i < 14; i++) { const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: haloT, color: 0x8a7a68, transparent: true, opacity: 0, depthWrite: false })); s.visible = false; G.scene.add(s); fx.pops.push({ s, a: Math.random() * 6.28, sp: 0.8 + Math.random() * 1.6, delay: 0.9 + Math.random() * 0.1 }); }
  // 좀비 팔 두 개
  const R = [[0.34, 0.9, 1], [-0.34, 0.9, -1]], cols = armColors(p.sz);   // 좌우 대칭(미러), 좀비 몸 색과 같은 색
  for (const [off, start, sgn] of R) {
    const arm = makeZombieArm(cols); arm.start = start; arm.sgn = sgn; arm.root.visible = false; arm.root.scale.x = sgn;
    arm.root.position.set(x + Math.cos(yaw) * off, -2, z - Math.sin(yaw) * off); arm.root.rotation.y = yaw; arm.bx = arm.root.position.x; arm.bz = arm.root.position.z;
    G.scene.add(arm.root); fx.objs.push(arm.root); fx.arms.push(arm);
  }
  G.fx.push(fx); audio.rumble(); audio.groan(); setTimeout(() => audio.thump(), 900);
  toast(`${p.name} 님이 무덤에서 깨어났다!`);
}
const easeOutBack = u => { const c1 = 1.9, c3 = c1 + 1; return 1 + c3 * Math.pow(u - 1, 3) + c1 * Math.pow(u - 1, 2); };
function updateFx(dt) {
  const now = performance.now(), cl = v => Math.max(0, Math.min(1, v));
  for (const fx of G.fx) {
    const t = (now - fx.t0) / 1000;
    // 진동하는 무덤/봉분
    if (fx.mound) { const pre = cl(t / 0.9); fx.mound.scale.y = t < 0.9 ? 0.22 + 0.3 * pre + Math.sin(t * 55) * 0.03 * pre : 0.22 + 0.3 * Math.max(0, 1 - (t - 0.9) / 0.5); fx.mound.scale.x = fx.mound.scale.z = t < 0.9 ? 1 : 1 + 0.3 * Math.max(0, 1 - (t - 0.9) / 0.5); }
    if (fx.stone) { const sh = t < 1.6 ? (t < 0.9 ? 0.015 + 0.03 * t : 0.06 * (1 - (t - 0.9) / 0.7)) : 0; fx.stone.rotation.z = Math.sin(t * 48) * sh; fx.stone.rotation.x = Math.cos(t * 41) * sh * 0.6; }
    for (const a of fx.arms) {
      const r = a.root, s = a.start, u = cl((t - s) / 0.3); r.visible = t >= s && t < 3.8;
      if (!r.visible) continue;
      const claw = cl((t - s - 0.3) / 0.4), pl = cl((t - 2.0) / 0.7), sk = cl((t - 3.1) / 0.6), e = pl * pl * (3 - 2 * pl);
      r.position.y = -1.95 + 1.8 * easeOutBack(u) + (-0.4 * e) - 1.8 * sk * sk;
      r.rotation.x = 0.12 * (1 - claw) + Math.sin(t * 7) * 0.05 * claw; r.rotation.z = a.sgn * (0.3 * (1 - u) + Math.sin(t * 9) * 0.06 * claw * (1 - e));
      a.fore.rotation.x = -0.25 * claw + Math.sin(t * 6) * 0.12 * claw * (1 - e) + 1.5 * e;
      const cu = (0.35 + 0.55 * Math.sin((t - s) * 10) * 0.5 + 0.3) * (1 - 0.5 * e); a.hand.rotation.x = 0.2 * (1 - e);
      for (let i = 0; i < a.fingers.length; i++) { const [f1, f2] = a.fingers[i], c = cu + (i % 2) * 0.12 + Math.sin(t * 13 + i * 1.7) * 0.12; if (f2) { f1.rotation.x = c * 0.9; f2.rotation.x = c * 1.1; } else f1.rotation.x = c * 0.4; }
    }
    if (t >= 0.9 && !fx.burst) { fx.burst = true; fx.flash = t; }
    for (const q of fx.pops) {
      if (t < q.delay) continue; const k = (t - q.delay) / 1.8; if (k > 1) { q.s.visible = false; continue; }
      q.s.visible = true; q.s.position.set(fx.x + Math.cos(q.a) * q.sp * k * 1.6, 0.4 + k * 1.2, fx.z + Math.sin(q.a) * q.sp * k * 1.6); q.s.scale.setScalar(0.8 + k * 3.2); q.s.material.opacity = 0.55 * (1 - k);
    }
    for (const q of fx.parts) {
      if (t < q.delay) continue; q.m.visible = true;
      if (q.m.position.y > 0.06 || q.vy > 0) { q.vy -= 9.8 * dt; q.m.position.x += q.vx * dt; q.m.position.y += q.vy * dt; q.m.position.z += q.vz * dt; q.m.rotation.x += dt * 6; q.m.rotation.z += dt * 5; if (q.m.position.y < 0.06) { q.m.position.y = 0.06; q.vy = 0; q.vx = q.vz = 0; } }
    }
    if (t > 12 && !fx.done) { fx.done = true; for (const o of fx.objs) G.scene.remove(o); for (const q of fx.parts) G.scene.remove(q.m); for (const q of fx.pops) G.scene.remove(q.s); }
  }
  G.fx = G.fx.filter(f => !f.done);
}
function applyRise(p, now) {
  const rs = p.rise; if (!rs) return;
  if (p.team !== 'zombie') return;
  if (rs.t0 == null) { rs.t0 = now; spawnGraveFx(p); }
  const t = (now - rs.t0) / 1000, grp = p.char.group, yaw = p.id === myId ? (G.me.face != null ? G.me.face : G.me.yaw) : p.yaw;
  if (t >= rs.dur) { p.rise = null; grp.position.y = 0; grp.rotation.x = 0; grp.rotation.z = 0; return; }
  const crawl = !!(p.char.act && p.char.act.crawl);
  if (t < 1.8) { grp.position.y = -4; grp.rotation.x = 0; grp.rotation.z = 0; p.char.play('idle'); return; }
  const k = Math.min(1, Math.max(0, (t - 1.8) / (rs.dur - 2.5))), e = k * k * (3 - 2 * k);
  if (crawl) {
    // 무덤 속에서 기어 나와(Crawl) 앞으로 나아온 뒤 일어섬
    grp.position.y = -1.35 * (1 - e) + Math.sin(t * 22) * 0.02 * (1 - e);
    grp.position.x -= Math.sin(yaw) * 1.2 * (1 - e); grp.position.z -= Math.cos(yaw) * 1.2 * (1 - e);
    grp.rotation.x = 0; grp.rotation.z = Math.sin(t * 15) * 0.05 * (1 - e);
    p.char.play(t < rs.dur * 0.72 ? 'crawl' : 'idle');
  } else {
    grp.position.y = -1.95 * (1 - e) + Math.sin(t * 22) * 0.025 * (1 - e);
    grp.rotation.x = 0.95 * (1 - e); grp.rotation.z = Math.sin(t * 17) * 0.09 * (1 - e);
    p.char.play('walk');
  }
}

/* ───────── 튜토리얼 (경찰관과 함께) ───────── */
const TUT = { on: false, step: -1, t0: 0, moved: 0, turned: 0, ran: 0, shift: false, threw: false, hit: false, last: null, officer: null };
const TUT_STEPS = [
  { say: '안녕! 나는 경찰관이야. 이 산속에서 살아남는 방법을 같이 연습해 보자!', auto: 5 },
  { say: 'W A S D 키로 걸어서 움직여 봐.', cond: () => TUT.moved > 6 },
  { say: '마우스를 움직여 주변을 둘러봐. (안 되면 화면을 클릭하거나 방향키를 써도 돼!)', cond: () => TUT.turned > 1.2 },
  { say: 'Shift 키를 누른 채로 움직이면 달릴 수 있어. 한번 달려봐!', cond: () => TUT.ran > 1.2 },
  { say: 'Ctrl 키를 누르고 있으면 마우스 커서가 보여. 눌러봐!', cond: () => TUT.shift },
  { say: '바닥에 떠 있는 초록색 지폐가 크레딧이야. 가서 주워봐! 상점에서 스킨을 살 수 있어.', cond: () => (G.myCoins || 0) >= 1 },
  { say: '마우스 왼쪽 버튼을 꾹 누르면 게이지가 25%씩 차올라. 원하는 만큼 채운 뒤 놓으면 공이 날아가! 많이 채울수록 멀리 가.', cond: () => TUT.threw },
  { say: '공에 맞으면 상대 팀으로 바뀌어! 쿨타임은 우리 팀 인원 × 5초야.', auto: 6 },
  { say: '이제 좀비가 움직일 거야. 공으로 맞춰서 시민으로 만들어 봐! (맞아도 괜찮아, 연습이니까)', cond: () => TUT.hit, timeout: 45, enter: () => send({ type: 'tut', go: true }) },
  { say: '잘했어! 좀비나 시민이 한 팀만 남으면 룰렛이 돌아서 새 좀비가 무덤에서 깨어나. 이제 진짜 게임으로 가자!', auto: 6, end: true }
];
function startTutorial() {
  Object.assign(TUT, { on: true, step: -1, moved: 0, turned: 0, ran: 0, shift: false, threw: false, hit: false, last: null, officer: null });
  go({ type: 'create', solo: true, tutorial: true });
}
function tutGo(i) {
  TUT.step = i; TUT.t0 = performance.now(); const s = TUT_STEPS[i]; if (!s) return finishTutorial(true);
  $('tutSay').textContent = s.say; $('tutDots').textContent = TUT_STEPS.map((_, k) => k < i ? '●' : k === i ? '◉' : '○').join(' ');
  if (s.enter) s.enter();
}
function finishTutorial(reward) {
  if (!TUT.on) return; TUT.on = false; $('tutBox').style.display = 'none';
  if (!SAVE.tutDone && reward) { SAVE.credits += 100; toast('튜토리얼 완료! 크레딧 +100'); }
  SAVE.tutDone = true; saveData(); toMenu(); show('mode');
}
function tutTick(dt, m, moving, run) {
  if (!TUT.on) { $('tutBox').style.display = 'none'; return; }
  const box = $('tutBox'); box.style.display = (G.count > 0 || G.freeze > 0) ? 'none' : 'flex';
  if (TUT.step < 0 && G.count <= 0) tutGo(0);
  if (TUT.step < 0) return;
  if (TUT.last) { TUT.moved += Math.hypot(m.x - TUT.last.x, m.z - TUT.last.z); TUT.turned += Math.abs(m.yaw - TUT.last.yaw); if (run && moving) TUT.ran += dt; }
  TUT.last = { x: m.x, z: m.z, yaw: m.yaw };
  const s = TUT_STEPS[TUT.step], el = (performance.now() - TUT.t0) / 1000;
  if (s && ((s.auto && el > s.auto) || (s.cond && s.cond()) || (s.timeout && el > s.timeout))) { if (s.end) finishTutorial(true); else tutGo(TUT.step + 1); }
  // 경찰관 NPC: 플레이어 곁을 따라다님
  const o = TUT.officer; if (o) {
    const tx = m.x + Math.cos(m.yaw) * 1.9 - Math.sin(m.yaw) * 1.4, tz = m.z - Math.sin(m.yaw) * 1.9 - Math.cos(m.yaw) * 1.4;
    const dx = tx - o.x, dz = tz - o.z, d = Math.hypot(dx, dz), sp = Math.min(d, (d > 4 ? 9 : 4.5) * dt);
    if (d > 0.15) { o.x += dx / d * sp; o.z += dz / d * sp; o.ch.play(d > 4 ? 'run' : 'walk'); } else o.ch.play('idle');
    o.yaw = Math.atan2(m.x - o.x, m.z - o.z); o.ch.group.position.set(o.x, 0, o.z); o.ch.group.rotation.y = o.yaw; o.ch.mixer.update(dt);
  }
}
function spawnOfficer() {
  if (!TUT.on || !G.scene) return; const ch = makeChar('citizen', 'h1'); G.scene.add(ch.group);
  const tag = nameSprite('경찰관', '#ffd84a'); ch.group.add(tag);
  TUT.officer = { ch, x: G.me.x + 2, z: G.me.z + 2, yaw: 0 };
}
$('tutSkip').onclick = () => finishTutorial(false);
/* ───────── 입력 ───────── */
addEventListener('keydown', e => {
  if (screen !== 'game') return;
  keys[e.code] = true;
  if (e.code === 'ControlLeft' || e.code === 'ControlRight') { TUT.shift = true; shiftHeld = true; document.body.classList.add('showcursor'); if (document.pointerLockElement) document.exitPointerLock(); }
  if (['Space', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'ShiftLeft', 'ShiftRight', 'KeyW', 'KeyA', 'KeyS', 'KeyD'].includes(e.code)) e.preventDefault();
});
addEventListener('keyup', e => {
  keys[e.code] = false;
  if (screen !== 'game') return;
  if (e.code === 'ControlLeft' || e.code === 'ControlRight') { shiftHeld = false; document.body.classList.remove('showcursor'); lock(); }
});
addEventListener('blur', () => { for (const k in keys) keys[k] = false; });
function lock() { if (G.over) return; try { const p = canvas.requestPointerLock(); if (p && p.catch) p.catch(() => {}); } catch (e) {} }
document.addEventListener('pointerlockchange', () => { $('lockHint').style.display = (screen === 'game' && !document.pointerLockElement && !G.over) ? 'block' : 'none'; if (document.pointerLockElement) document.body.classList.remove('showcursor'); });
canvas.addEventListener('contextmenu', e => e.preventDefault());
addEventListener('mousemove', e => {
  if (screen === 'game' && document.pointerLockElement !== canvas && (e.buttons & 2)) { G.me.yaw -= e.movementX * 0.0035; G.me.pitch = Math.max(-0.6, Math.min(1.1, G.me.pitch - e.movementY * 0.0035)); return; }
  if (document.pointerLockElement !== canvas) return;
  G.me.yaw -= e.movementX * 0.0024; G.me.pitch = Math.max(-0.6, Math.min(1.1, G.me.pitch - e.movementY * 0.0024));
});
const CHG_IMG = [];
(async () => { for (let i = 1; i <= 4; i++) { try { CHG_IMG[i - 1] = URL.createObjectURL(new Blob([await getAsset('ui_energy_' + i + '.png')], { type: 'image/png' })); } catch (e) {} } })();
const CHG = { on: false, t0: 0, lvl: 1 };      // 던지기 충전 (25%씩)
function chargeCancel() { CHG.on = false; renderCharge(); }
function renderCharge() {
  const el = $('charge'); el.style.display = CHG.on ? 'flex' : 'none'; if (!CHG.on) return;
  const im = $('chgImg'); if (CHG_IMG[CHG.lvl - 1] && im.dataset.l != CHG.lvl) { im.src = CHG_IMG[CHG.lvl - 1]; im.dataset.l = CHG.lvl; } $('chargeTxt').textContent = CHG.lvl * 25 + '%';
}
canvas.addEventListener('mousedown', e => {
  if (e.button !== 0 || G.over) return;
  if (document.pointerLockElement !== canvas) { if (!shiftHeld) lock(); return; }
  if (G.count > 0 || G.freeze > 0) return;
  if (G.cdLeft > 0.05) { toast(`쿨타임 ${Math.ceil(G.cdLeft)}초`); return; }
  const gs = G.skins && G.skins.get(myId);
  if (gs && gs.sb === 'b12') {        // 권총: 쿨타임이 차 있으면 클릭 즉시 한 발
    send({ type: 'throw', yaw: G.me.yaw, pitch: G.me.pitch, power: 4 }); G.cdLeft = 0.5; TUT.threw = true; G.faceUntil = performance.now() + 600; return;
  }
  CHG.on = true; CHG.t0 = performance.now(); CHG.lvl = 1; audio.beep(520, 0.08, 0.18, 'triangle'); renderCharge();
});
addEventListener('mouseup', e => {
  if (e.button !== 0 || !CHG.on) return;
  const lvl = CHG.lvl; CHG.on = false; renderCharge();
  if (G.over || G.count > 0 || G.freeze > 0 || G.cdLeft > 0.05 || document.pointerLockElement !== canvas) return;
  send({ type: 'throw', yaw: G.me.yaw, pitch: G.me.pitch, power: lvl }); G.cdLeft = 0.5; TUT.threw = true; G.faceUntil = performance.now() + 600;
  audio.beep(260 + lvl * 40, 0.18, 0.25, 'triangle', -180);
});

/* ───────── 메인 루프 ───────── */
const clock = new THREE.Clock();
const lerpAng = (a, b, t) => { let d = ((b - a + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI; return a + d * t; };
function frame() {
  requestAnimationFrame(frame);
  const dt = Math.min(clock.getDelta(), 0.1);
  stageTick(dt);
  if (screen === 'menu') { const mn = $('menu'); mn.style.backgroundPosition = `${50 - ST.smx * 2.5}% ${50 - ST.smy * 2}%`; ST.smx += (ST.mx - ST.smx) * Math.min(1, dt * 3); ST.smy += (ST.my - ST.smy) * Math.min(1, dt * 3); }
  if ((screen === 'lobby' || screen === 'result' || (screen === 'game' && TUT.on)) && CHEER.r) document.querySelectorAll('canvas.cheer').forEach(drawCheer);
  if (screen === 'shop') shopFrame(dt);
  if (screen === 'lobby' && pv.r && pv.char) { pv.char.mixer.update(dt); pv.r.render(pv.scene, pv.cam); }
  if ((screen === 'game' || screen === 'result') && G.ready && G.scene) updateGame(dt);
}
function updateGame(dt) {
  const me = G.players.get(myId), m = G.me;
  let moving = false, run = false;
  if (m.vx === undefined) { m.vx = 0; m.vz = 0; m.face = m.yaw; }
  let tvx = 0, tvz = 0, wantMove = false;
  if (!G.over && G.count <= 0 && !(G.freeze > 0) && me) {
    const f = (keys.KeyW ? 1 : 0) - (keys.KeyS ? 1 : 0), r = (keys.KeyD ? 1 : 0) - (keys.KeyA ? 1 : 0);
    if (f || r) {
      const fx = Math.sin(m.yaw), fz = Math.cos(m.yaw), rx = -Math.cos(m.yaw), rz = Math.sin(m.yaw);
      let vx = fx * f + rx * r, vz = fz * f + rz * r; const l = Math.hypot(vx, vz) || 1; vx /= l; vz /= l;
      run = !!(keys.ShiftLeft || keys.ShiftRight) && !G.stamLock && (G.stam === undefined || G.stam > 0); const sp = run ? C.RUN : C.WALK;
      tvx = vx * sp; tvz = vz * sp; wantMove = true;
    }
  }
  const ac = 1 - Math.exp(-dt * (wantMove ? 10 : 13));          // 부드러운 가속/감속
  m.vx += (tvx - m.vx) * ac; m.vz += (tvz - m.vz) * ac;
  if (!wantMove && Math.hypot(m.vx, m.vz) < 0.2) { m.vx = 0; m.vz = 0; }
  if (m.vx || m.vz) { m.x += m.vx * dt; m.z += m.vz * dt; C.resolve(m, G.colliders); }
  const spd = Math.hypot(m.vx, m.vz); moving = spd > 0.35; run = run && moving;
  if (G.stam === undefined) G.stam = 1;
  if (run) { G.stam = Math.max(0, G.stam - dt / 5); G.stamIdle = 0.7; if (G.stam <= 0) G.stamLock = true; }
  else { G.stamIdle = Math.max(0, (G.stamIdle || 0) - dt); if (G.stamIdle <= 0) G.stam = Math.min(1, G.stam + dt / 6); if (G.stamLock && G.stam >= 0.25) G.stamLock = false; }
  { const sw = $('stamWrap'); if (sw) { sw.style.opacity = G.stam >= 0.999 ? 0 : 1; $('stamFill').style.width = (G.stam * 100).toFixed(1) + '%'; sw.classList.toggle('low', !!G.stamLock || G.stam < 0.25); } }
  if (CHG.on || performance.now() < (G.faceUntil || 0)) m.face = lerpAng(m.face, m.yaw, 1 - Math.exp(-dt * 14));   // 던질 때는 조준 방향을 봄
  else if (spd > 0.8) m.face = lerpAng(m.face, Math.atan2(m.vx, m.vz), 1 - Math.exp(-dt * 11));                    // 걸을 때는 가는 방향으로 몸을 돌림
  if (me && !G.dbgDone && G.cam) {
    G.dbgDone = true; const b = new THREE.Box3().setFromObject(me.char.group, true), s = b.getSize(new THREE.Vector3());
    $('dbg').textContent = Object.values(DBG).join(' | ') + ` | 내 모델 실제크기 ${s.x.toFixed(2)}x${s.y.toFixed(2)}x${s.z.toFixed(2)} (${me.team})`;
  }
  tutTick(dt, m, moving, run);
  const now = performance.now();
  if (me && now - G.lastSend > 50 && !G.over) { G.lastSend = now; send({ type: 'st', x: m.x, z: m.z, yaw: m.face, mv: moving, run }); }
  G.cdLeft = Math.max(0, G.cdLeft - dt);
  for (const p of G.players.values()) {
    let st, sps;
    if (p.id === myId) {
      p.char.group.position.set(m.x, 0, m.z); p.char.group.rotation.y = m.face; sps = spd;
    } else {
      const k = 1 - Math.exp(-dt * 13), ox = p.x, oz = p.z;
      p.x += (p.tx - p.x) * k; p.z += (p.tz - p.z) * k; p.yaw = lerpAng(p.yaw, p.tyaw, k);
      const inst = Math.hypot(p.x - ox, p.z - oz) / Math.max(dt, 0.001); p.spd = (p.spd || 0) + (inst - (p.spd || 0)) * (1 - Math.exp(-dt * 9)); sps = p.spd;
      p.char.group.position.set(p.x, 0, p.z); p.char.group.rotation.y = p.yaw;
    }
    st = sps < 0.5 ? 'idle' : sps < (C.WALK + C.RUN) / 2 ? 'walk' : 'run';       // 실제 속도로 걷기/달리기 판단
    p.char.play(st); p.char.setTS(st === 'idle' ? 1 : Math.max(0.55, Math.min(1.5, sps / (st === 'run' ? C.RUN : C.WALK))));
    p.lean = (p.lean || 0) + ((st === 'run' ? 0.14 : st === 'walk' ? 0.05 : 0) - (p.lean || 0)) * (1 - Math.exp(-dt * 8));
    if (!p.rise) p.char.group.rotation.x = p.lean;
    if (p.rise) applyRise(p, performance.now());
    if (p.gun) { const gt = (performance.now() - (p.gunT || -1e9)) / 1000, kk = Math.exp(-gt * 7); p.gun.rotation.x = -0.1 - 0.75 * kk; p.gun.position.z = 0.4 - 0.12 * kk; p.gunFl.visible = gt < 0.07; }
    p.char.mixer.update(dt);
  }
  updateFx(dt);
  for (const b of G.balls.values()) {
    const gp = b.grp.position, k = Math.min(1, dt * (b.kind === 'gun' ? 30 : 18)), ox = gp.x, oy = gp.y, oz = gp.z;
    gp.x += (b.tx - ox) * k; gp.y += (b.ty - oy) * k; gp.z += (b.tz - oz) * k;
    const vx = gp.x - ox, vy = gp.y - oy, vz = gp.z - oz;
    if (b.kind === 'gun') { const l = Math.hypot(vx, vy, vz); if (l > 1e-4) b.mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(vx / l, vy / l, vz / l)); }
    else if (b.kind === 'blade') { if (Math.hypot(vx, vz) > 1e-4) b.grp.rotation.y = Math.atan2(vx, vz); b.mesh.rotation.x += dt * 16; }
    else b.mesh.rotation.x += dt * 8;
  }
  if (G.coinMeshes) for (const c of G.coinMeshes.values()) { c.grp.rotation.y += dt * 2.2; c.grp.position.y = 1.0 + Math.sin(performance.now() / 400 + c.ph) * 0.15; }
  // 좀비가 무덤에서 깨어나는 동안: 카메라를 좀비 정면에 두고 보여줌
  let cin = null; for (const q of G.players.values()) if (q.rise && q.rise.t0 != null && q.team === 'zombie') { cin = q; break; }
  if (cin) {
    G.camHead = null; const yawc = cin.id === myId ? m.face : cin.yaw, bx = cin.id === myId ? m.x : cin.x, bz = cin.id === myId ? m.z : cin.z;
    const tt0 = (performance.now() - cin.rise.t0) / 1000, d = 5.0 - 1.9 * Math.min(1, tt0 / cin.rise.dur);
    const sh = tt0 < 0.9 ? 0.012 + 0.035 * tt0 : tt0 < 1.6 ? 0.2 * (1 - (tt0 - 0.9) / 0.7) : 0, r1 = () => (Math.random() - 0.5) * sh;
    G.cam.position.set(bx + Math.sin(yawc) * d + r1(), 0.95 + Math.sin(tt0 * 1.3) * 0.06 + (tt0 > 2.2 ? Math.min(0.3, (tt0 - 2.2) * 0.25) : 0) + r1(), bz + Math.cos(yawc) * d + r1()); G.cam.lookAt(bx, 0.85 + (tt0 > 2.2 ? Math.min(0.3, (tt0 - 2.2) * 0.3) : 0), bz);
  } else {
  // 카메라 (어깨 너머 3인칭)
  const cp = Math.cos(m.pitch), dir = new THREE.Vector3(Math.sin(m.yaw) * cp, Math.sin(m.pitch), Math.cos(m.yaw) * cp);
  const right = new THREE.Vector3(-Math.cos(m.yaw), 0, Math.sin(m.yaw));
  const tgtHead = new THREE.Vector3(m.x, 1.55, m.z); if (!G.camHead) G.camHead = tgtHead.clone(); G.camHead.lerp(tgtHead, 1 - Math.exp(-dt * 16)); const head = G.camHead;
  const camPos = head.clone().addScaledVector(dir, -4.6).addScaledVector(right, 0.7); camPos.y = Math.max(0.4, camPos.y + 0.3);
  G.cam.position.copy(camPos); G.cam.lookAt(head.clone().addScaledVector(dir, 12).addScaledVector(right, 0.2));
  const tf = spd > 6.2 ? 76 : 70; if (Math.abs(G.cam.fov - tf) > 0.02) { G.cam.fov += (tf - G.cam.fov) * (1 - Math.exp(-dt * 5)); G.cam.updateProjectionMatrix(); }
  }
  const tt = performance.now() / 1000;
  if (G.lamps) for (const L2 of G.lamps) L2.l.intensity = L2.base * (0.65 + 0.25 * Math.sin(tt * 9 + L2.ph) + 0.15 * Math.random());
  if (me && me.team === 'citizen') { let nd = 1e9; for (const p of G.players.values()) if (p.team === 'zombie') nd = Math.min(nd, Math.hypot(p.x - m.x, p.z - m.z)); audio.heart(nd, tt); }
  // HUD 쿨타임
  const ready = G.cdLeft <= 0.05, fill = $('cdFill');
  fill.style.width = (ready ? 100 : (1 - G.cdLeft / G.cdMax) * 100) + '%'; fill.classList.toggle('ready', ready);
  $('cdText').textContent = ready ? (G.skins && G.skins.get(myId) && G.skins.get(myId).sb === 'b12') ? '발사 가능!  (클릭하면 한 발)' : '공 던지기 가능!  (꾹 눌러 충전 · 놓으면 발사)' : `쿨타임 ${Math.ceil(G.cdLeft)}초`;
  if (CHG.on) {
    if (!document.pointerLockElement || G.count > 0 || G.freeze > 0 || G.over || G.cdLeft > 0.05) chargeCancel();
    else { const lv = Math.min(4, 1 + Math.floor((performance.now() - CHG.t0) / 380)); if (lv !== CHG.lvl) { CHG.lvl = lv; audio.beep(420 + lv * 130, 0.09, 0.2, 'triangle'); renderCharge(); } }
  }
  if (keys.ArrowLeft) m.yaw += 2 * dt; if (keys.ArrowRight) m.yaw -= 2 * dt;
  if (keys.ArrowUp) m.pitch = Math.min(1.1, m.pitch + 1.5 * dt); if (keys.ArrowDown) m.pitch = Math.max(-0.6, m.pitch - 1.5 * dt);
  if (G.count > 0) G.count = Math.max(0, G.count - dt);
  if (!(G.freeze > 0)) G.left = Math.max(0, G.left - dt); updateHud(); tickRoulette();
  G.renderer.render(G.scene, G.cam);
}

/* ───────── 상점 ───────── */
const SH = { tab: 'citizen', sel: 'h0', r: null, scene: null, cam: null, char: null, rotY: 0.4, token: 0, down: false };
function initShop() {
  const cv = $('shopCanvas');
  SH.r = new THREE.WebGLRenderer({ canvas: cv, alpha: true, antialias: true }); SH.r.setPixelRatio(Math.min(devicePixelRatio, 2)); SH.r.setSize(480, 560, false);
  SH.scene = new THREE.Scene(); SH.scene.add(new THREE.HemisphereLight(0xffffff, 0x88aacc, 1.8)); const d = new THREE.DirectionalLight(0xffffff, 1.6); d.position.set(2, 4, 4); SH.scene.add(d);
  SH.cam = new THREE.PerspectiveCamera(28, 480 / 560, 0.1, 50); SH.cam.position.set(0, 1.2, 6.4); SH.cam.lookAt(0, 1.0, 0);
  let lx = 0; cv.addEventListener('pointerdown', e => { SH.down = true; lx = e.clientX; cv.setPointerCapture(e.pointerId); });
  cv.addEventListener('pointermove', e => { if (!SH.down) return; SH.rotY += (e.clientX - lx) * 0.012; lx = e.clientX; });
  cv.addEventListener('pointerup', () => { SH.down = false; });
  $('shopBack').onclick = () => show('menu');
  $('tabCit').onclick = () => setShopTab('citizen'); $('tabZom').onclick = () => setShopTab('zombie'); $('tabBall').onclick = () => setShopTab('ball');
}
function openShop() { show('shop'); setShopTab(SH.tab); loadThumbs(); }
function setShopTab(t) {
  SH.tab = t; $('tabCit').classList.toggle('on', t === 'citizen'); $('tabZom').classList.toggle('on', t === 'zombie'); $('tabBall').classList.toggle('on', t === 'ball');
  selectSkin(SAVE.eq[t]);
}
function renderShopGrid() {
  const grid = $('shopGrid'); grid.innerHTML = '';
  for (const k of (SH.tab === 'ball' ? C.BALLS : C.SKINS.filter(s => s.team === SH.tab))) {
    const owned = SAVE.owned.includes(k.id), eq = SAVE.eq[k.team] === k.id;
    const d = document.createElement('div'); d.className = 'card' + (SH.sel === k.id ? ' sel' : '') + (eq ? ' eq' : '') + (owned ? '' : ' lock');
    d.innerHTML = (eq ? '<span class="chk">✔</span>' : '') + `<img class="th" src="${THUMB[k.id] || ''}" alt=""><div class="cn"></div><div class="cp">${owned ? (eq ? '장착 중' : '보유') : ic('credit') + ' ' + k.price}</div>`;
    d.querySelector('.cn').textContent = k.name; d.onclick = () => selectSkin(k.id); grid.appendChild(d);
  }
}
async function selectSkin(id) {
  SH.sel = id; renderShopGrid(); updateShopPanel();
  const my = ++SH.token; $('shopName').textContent = SKIN_BY_ID[id].name + ' (불러오는 중...)';
  if (SKIN_BY_ID[id].team === 'ball') {
    try { await loadBallSkin(id); } catch (e) { showErr('공 스킨 로딩 실패: ' + e.message); return; }
    if (my !== SH.token) return;
    if (SH.char) SH.scene.remove(SH.char.group);
    const grp = new THREE.Group(), hold = new THREE.Group(), src = id === 'b0' ? ballProto : BALLP[id].obj; hold.add(src.clone(true)); hold.position.y = 1.0; hold.scale.setScalar(id === 'b0' ? 3.2 : (BSK[id].kind === 'blade' ? 1.9 : BSK[id].kind === 'gun' ? 3.6 : 3.0)); grp.add(hold);
    SH.char = { group: grp, mixer: { update() { hold.rotation.x += 0.012; } } }; SH.scene.add(grp);
    updateShopPanel(); if (!THUMB[id]) { makeBallThumb(id); renderShopGrid(); } return;
  }
  try { await loadModel(id); } catch (e) { showErr('스킨 로딩 실패: ' + e.message); return; }
  if (my !== SH.token) return;
  if (SH.char) SH.scene.remove(SH.char.group);
  SH.char = makeChar(teamOf(id), id); SH.char.group.children.forEach(c => { if (c.geometry && c.geometry.type === 'RingGeometry') c.visible = false; }); SH.scene.add(SH.char.group);
  updateShopPanel(); if (!THUMB[id]) { makeThumb(id); renderShopGrid(); }
}
function updateShopPanel() {
  refreshWallet(); const k = SKIN_BY_ID[SH.sel]; if (!k) return;
  const owned = SAVE.owned.includes(k.id), eq = SAVE.eq[k.team] === k.id, a = $('shopAction');
  $('shopName').textContent = k.name; a.innerHTML = '';
  if (eq) { a.innerHTML = '<div class="selected">✔ 선택됨</div>'; }
  else if (owned) { const b = document.createElement('button'); b.className = 'btn green big'; b.textContent = '장착하기'; b.onclick = () => equipSkin(k.id); a.appendChild(b); }
  else {
    const b = document.createElement('button'); b.className = 'btn big' + (SAVE.credits < k.price ? ' no' : ''); b.innerHTML = `${ic('credit')} ${k.price} 크레딧으로 구매`; b.onclick = () => buySkin(k.id); a.appendChild(b);
    if (SAVE.credits < k.price) a.insertAdjacentHTML('beforeend', `<div class="need">크레딧이 ${k.price - SAVE.credits} 부족해요</div>`);
  }
}
function equipSkin(id) { const k = SKIN_BY_ID[id]; SAVE.eq[k.team] = id; saveData(); pv.costume = null; send({ type: 'skin', sc: SAVE.eq.citizen, sz: SAVE.eq.zombie, sb: SAVE.eq.ball }); renderShopGrid(); updateShopPanel(); audio.ding(); }
function buySkin(id) {
  const k = SKIN_BY_ID[id]; if (SAVE.credits < k.price) { toast('크레딧이 부족해요'); return; }
  SAVE.credits -= k.price; SAVE.owned.push(id); SAVE.eq[k.team] = id; saveData(); pv.costume = null; audio.ding(); setTimeout(() => audio.ding(), 140);
  toast(`${k.name} 구매 완료!`); renderShopGrid(); updateShopPanel();
}
const BT = { r: null };
function makeBallThumb(id) {
  const src = id === 'b0' ? ballProto : (BALLP[id] && BALLP[id].obj); if (!src) return null;
  if (!BT.r) { BT.r = new THREE.WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true }); BT.r.setSize(160, 160, false); BT.sc = new THREE.Scene(); BT.sc.add(new THREE.HemisphereLight(0xffffff, 0x8899bb, 1.9)); const d = new THREE.DirectionalLight(0xffffff, 1.7); d.position.set(2, 3, 4); BT.sc.add(d); BT.cam = new THREE.PerspectiveCamera(30, 1, 0.1, 20); BT.cam.position.set(0, 0.2, 3.2); BT.cam.lookAt(0, 0, 0); }
  const kind = id === 'b0' ? 'ball' : BALLP[id].kind, o = src.clone(true), hold = new THREE.Group(); hold.add(o);
  hold.scale.setScalar(id === 'b0' ? 2.4 : kind === 'blade' ? 1.45 : kind === 'gun' ? 2.5 : 2.2);
  if (kind === 'blade') hold.rotation.z = 0.7; else if (kind === 'gun') hold.rotation.y = -0.6; else hold.rotation.set(0.4, 0.5, 0);
  BT.sc.add(hold); BT.r.render(BT.sc, BT.cam); THUMB[id] = BT.r.domElement.toDataURL('image/png'); BT.sc.remove(hold); return THUMB[id];
}
async function loadThumbs() {
  const order = SH.tab === 'ball' ? [...C.BALLS, ...C.SKINS] : [...C.SKINS.filter(s => s.team === SH.tab), ...C.SKINS.filter(s => s.team !== SH.tab), ...C.BALLS];
  for (const k of order) {
    if (THUMB[k.id]) continue;
    if (k.team === 'ball') { try { await loadBallSkin(k.id); makeBallThumb(k.id); if (screen === 'shop') renderShopGrid(); } catch (e) { console.warn('ball thumb', k.id, e); } continue; }
    try { await loadModel(k.id); makeThumb(k.id); if (screen === 'shop') renderShopGrid(); } catch (e) { console.warn('thumb', k.id, e); }
  }
}
function shopFrame(dt) {
  if (!SH.r || !SH.char) return;
  if (!SH.down) SH.rotY += dt * 0.6;
  const t = performance.now() / 1000;
  SH.char.group.rotation.y = SH.rotY; SH.char.group.position.y = Math.abs(Math.sin(t * 3)) * 0.12;
  SH.char.mixer.update(dt); SH.r.render(SH.scene, SH.cam);
}


/* ───────── 3D 무대: 로딩(차 수리) / 로비 배경(캠프) / 인트로 ───────── */
const ST = { r: null, canvas: null, cur: null, want: null, scenes: {}, mx: 0, my: 0, smx: 0, smy: 0, t: 0 };
const BG_SCREENS = ['mode', 'friend', 'lobby'];
let LOADING_ON = true;
function stageInit() {
  if (ST.r) return;
  ST.canvas = document.createElement('canvas'); ST.canvas.className = 'stagecv';
  ST.r = new THREE.WebGLRenderer({ canvas: ST.canvas, antialias: true }); ST.r.setPixelRatio(Math.min(devicePixelRatio, 1.5));
  addEventListener('resize', stageResize);
  addEventListener('mousemove', e => { ST.mx = e.clientX / innerWidth * 2 - 1; ST.my = e.clientY / innerHeight * 2 - 1; });
}
const stageHost = n => n === 'repair' ? $('loadStage') : n === 'intro' ? $('introStage') : $('bgStage');
function stageResize() {
  if (!ST.r || !ST.cur) return; const p = ST.canvas.parentElement; if (!p) return;
  const w = p.clientWidth || innerWidth, h = p.clientHeight || innerHeight;
  ST.r.setSize(w, h, false); ST.cur.cam.aspect = w / h; ST.cur.cam.updateProjectionMatrix();
}
function syncStage() {
  ST.want = LOADING_ON ? 'repair' : screen === 'intro' ? 'intro' : BG_SCREENS.includes(screen) ? 'camp' : null;
  $('bgStage').style.display = (!LOADING_ON && BG_SCREENS.includes(screen)) ? 'block' : 'none';
}
function stageTick(dt) {
  if (!ST.r) return;
  const sc = ST.want && ST.scenes[ST.want];
  if (!sc) { ST.cur = null; return; }
  if (ST.cur !== sc) { ST.cur = sc; stageHost(ST.want).appendChild(ST.canvas); stageResize(); }
  ST.t += dt; const k = Math.min(1, dt * 3); ST.smx += (ST.mx - ST.smx) * k; ST.smy += (ST.my - ST.smy) * k;
  sc.update(dt, ST.t); ST.r.render(sc.scene, sc.cam);
}
function setProgress(p, text) { $('loadBar').style.width = p + '%'; if (text) $('loadText').textContent = text; }
function showLoading(text) { LOADING_ON = true; $('loading').classList.remove('hide'); setProgress(60, text); syncStage(); }
function hideLoading() { LOADING_ON = false; $('loading').classList.add('hide'); syncStage(); }

/* ── 무대용 도우미 ── */
function groundTex(rep) {
  const tc = document.createElement('canvas'); tc.width = tc.height = 128; const g = tc.getContext('2d');
  g.fillStyle = '#18230f'; g.fillRect(0, 0, 128, 128);
  for (let i = 0; i < 500; i++) { g.fillStyle = `hsl(${80 + Math.random() * 30},24%,${6 + Math.random() * 9}%)`; g.fillRect(Math.random() * 128, Math.random() * 128, 3, 3); }
  const t = new THREE.CanvasTexture(tc); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(rep, rep); t.colorSpace = THREE.SRGBColorSpace; return t;
}
let truckProto = null;
async function loadTruck() {
  if (truckProto) return truckProto;
  const o = await loadFBX('assets/skins/skin_truck.fbx'), atlas = await loadTex('skin_truck.png');
  o.updateMatrixWorld(true);
  const conv = m => {
    const n = (m.name || '').toLowerCase();
    if (n.includes('atlas')) return new THREE.MeshStandardMaterial({ map: atlas, roughness: 0.7, metalness: 0.25, side: THREE.DoubleSide });
    const lit = n.includes('light');
    return new THREE.MeshStandardMaterial({ color: m.color ? m.color.clone() : 0x888888, roughness: 0.5, metalness: 0.2, emissive: lit ? (m.color ? m.color.clone() : 0xffffff) : 0x000000, emissiveIntensity: lit ? 0.9 : 0, side: THREE.DoubleSide });
  };
  const meshes = []; o.traverse(c => { if (c.isMesh) { c.frustumCulled = false; c.material = Array.isArray(c.material) ? c.material.map(conv) : conv(c.material); meshes.push(c); } });
  const box = new THREE.Box3().setFromObject(o), sz = box.getSize(new THREE.Vector3());
  const bx = m => new THREE.Box3().setFromObject(m).getCenter(new THREE.Vector3());
  const front = meshes.filter(m => /front/i.test(m.name)), back = meshes.filter(m => /back/i.test(m.name));
  const lenX = sz.x >= sz.z, ctr = box.getCenter(new THREE.Vector3());
  let dir = 1;                                   // 앞바퀴가 있는 쪽이 앞
  if (front.length && back.length) {
    const f = front.reduce((s, m) => s.add(bx(m)), new THREE.Vector3()).multiplyScalar(1 / front.length), k = back.reduce((s, m) => s.add(bx(m)), new THREE.Vector3()).multiplyScalar(1 / back.length);
    dir = lenX ? Math.sign(f.x - k.x) || 1 : Math.sign(f.z - k.z) || 1;
  }
  const rotY = lenX ? (dir > 0 ? 0 : Math.PI) : (dir > 0 ? Math.PI / 2 : -Math.PI / 2);
  const L = lenX ? sz.x : sz.z, k = 4.9 / L;
  const holder = new THREE.Group(), inner = new THREE.Group(); holder.add(inner); inner.add(o);
  o.position.set(-ctr.x, -box.min.y, -ctr.z); inner.rotation.y = rotY; inner.scale.setScalar(k);
  // 바퀴: 중심에 피벗을 만들어 굴러가게 함
  const wheels = []; holder.updateMatrixWorld(true);
  for (const m of meshes) if (/wheel/i.test(m.name)) {
    const c = bx(m); const piv = new THREE.Group(); holder.add(piv); piv.position.copy(holder.worldToLocal(c.clone()));
    holder.updateMatrixWorld(true); piv.attach(m); wheels.push({ piv, r: Math.max(0.2, new THREE.Box3().setFromObject(m).getSize(new THREE.Vector3()).y / 2) });
  }
  const hb = new THREE.Box3().setFromObject(holder), hs = hb.getSize(new THREE.Vector3());
  truckProto = { holder, wheels: wheels.map(w => w.piv), wr: wheels.length ? wheels[0].r : 0.6, size: hs, front: hb.max.x };
  return truckProto;
}
async function makeCar() {
  const p = await loadTruck(), g = new THREE.Group(), clone = SU.clone(p.holder);
  g.add(clone);
  const wheels = []; clone.traverse(o => { if (o.parent === clone && o.children.length && o !== clone) { const m = o.children[0]; if (m && m.isMesh && /wheel/i.test(m.name)) wheels.push(o); } });
  const wr = p.wr || 0.6;
  const hood = new THREE.Group(); hood.position.set(p.front - 1.0, p.size.y * 0.6, 0); g.add(hood);
  // 바퀴가 달리는 속도(rotation.z) 에 맞게 반지름 보정: 기존 코드는 /0.45 로 나눔 → 비율 래퍼
  const eng = new THREE.Vector3(p.front - 1.0, p.size.y * 0.62, 0);
  return { group: g, hood, wheels, eng, wr };
}
function makeSmoke(scene, tex) {
  const pool = []; for (let i = 0; i < 26; i++) { const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, color: 0x9a9a9a, transparent: true, opacity: 0, depthWrite: false })); s.visible = false; scene.add(s); pool.push({ s, life: 0, max: 3, vx: 0, vz: 0 }); }
  let acc = 0;
  return { rate: 8, update(dt, origin) {
    acc += dt * this.rate; while (acc > 1) { acc--; const p = pool.find(q => q.life <= 0); if (p) { p.life = p.max = 2.4 + Math.random(); p.s.position.copy(origin).add(new THREE.Vector3((Math.random() - 0.5) * 0.5, 0, (Math.random() - 0.5) * 0.5)); p.vx = (Math.random() - 0.3) * 0.4; p.vz = (Math.random() - 0.5) * 0.4; p.s.visible = true; } }
    for (const p of pool) { if (p.life <= 0) continue; p.life -= dt; const k = 1 - p.life / p.max; p.s.position.x += p.vx * dt; p.s.position.y += (0.9 + k) * dt; p.s.position.z += p.vz * dt; p.s.scale.setScalar(0.8 + k * 2.6); p.s.material.opacity = 0.5 * (1 - k); if (p.life <= 0) p.s.visible = false; }
  } };
}
function makeFire(scene, x, z) {
  const g = new THREE.Group(); g.position.set(x, 0, z); scene.add(g);
  const log = new THREE.MeshStandardMaterial({ color: 0x4a2f1a, roughness: 1 });
  for (let i = 0; i < 4; i++) { const l = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 1.3, 8), log); l.rotation.z = Math.PI / 2; l.rotation.y = i * 0.8; l.position.y = 0.12; g.add(l); }
  const fl = [[0xff4a10, 0.5, 1.2], [0xffa020, 0.38, 1.0], [0xffe070, 0.25, 0.75]].map(([c, r, h]) => { const m = new THREE.Mesh(new THREE.ConeGeometry(r, h, 10), new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: 0.9 })); m.position.y = 0.2 + h / 2; g.add(m); return { m, h }; });
  const light = new THREE.PointLight(0xff8a30, 90, 30, 1.6); light.position.set(0, 1.1, 0); g.add(light);
  return { group: g, update(t) { fl.forEach((f, i) => { const k = 1 + Math.sin(t * (9 + i * 3) + i) * 0.16; f.m.scale.set(1 / k * 0.95, k, 1 / k * 0.95); f.m.rotation.y = t * (2 + i); }); light.intensity = 80 + Math.sin(t * 13) * 14 + Math.random() * 10; } };
}
function boneMap(ch) { if (!ch.bm) { ch.bm = {}; ch.inner.traverse(o => { if (o.isBone) ch.bm[nb(o.name)] = o; }); } return ch.bm; }
function handLocal(ch, side, x, y, z) {      // 캐릭터 기준 좌표(앞 +z, 오른쪽 -x)로 손을 옮김. 시민 모델은 손이 따로 떠 있는 구조
  const h = boneMap(ch)['hand' + side]; if (!h) return null;
  const w = ch.group.localToWorld(new THREE.Vector3(x, y, z));
  h.position.copy(h.parent.worldToLocal(w.clone())); h.updateMatrixWorld(true); return w;
}
function stageChar(scene, id, x, z, fx, fz, pose, extra) {
  const ch = makeChar(teamOf(id), id); ch.group.children.forEach(c => { if (c.geometry && c.geometry.type === 'RingGeometry') c.visible = false; });
  ch.group.position.set(x, 0, z); ch.group.rotation.y = Math.atan2(fx - x, fz - z); scene.add(ch.group);
  return Object.assign({ ch, pose, ph: Math.random() * 6, id }, extra || {});
}
function stageStep(c, dt, t) { c.ch.mixer.update(dt); c.ch.group.updateMatrixWorld(true); if (c.pose) c.pose(c, t); }
const POSE = {
  scratch(c, t) { handLocal(c.ch, 'r', -0.27, 1.88 + Math.sin(t * 10 + c.ph) * 0.05, 0.12); c.ch.group.rotation.z = Math.sin(t * 1.7 + c.ph) * 0.06; if (c.q) { c.q.position.y = 2.5 + Math.sin(t * 3 + c.ph) * 0.1; } },
  roast(c, t) { const w = handLocal(c.ch, 'r', -0.3, 1.1, 0.7); handLocal(c.ch, 'l', 0.12, 1.0, 0.55); if (w && c.stick) { c.stick.position.copy(w); c.stick.lookAt(c.target); c.stick.children[2].material.color.setHSL(0.1 - 0.05 * (0.5 + 0.5 * Math.sin(t * 0.6 + c.ph)), 0.5, 0.75); } },
  hammer(c, t) { const w = handLocal(c.ch, 'r', -0.3, 1.2 + Math.sin(t * 8 + c.ph) * 0.3, 0.75); handLocal(c.ch, 'l', 0.25, 1.1, 0.6); if (w && c.tool) { c.tool.position.copy(w); c.tool.rotation.z = Math.sin(t * 8 + c.ph) * 0.9; } c.ch.group.rotation.x = 0.18; },
  push(c, t) { handLocal(c.ch, 'r', -0.3, 1.1, 0.75); handLocal(c.ch, 'l', 0.3, 1.1, 0.75); c.ch.group.rotation.x = 0.3 + Math.sin(t * 4 + c.ph) * 0.06; }
};
function makeStick() {
  const g = new THREE.Group(); const stick = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 1.3, 6), new THREE.MeshStandardMaterial({ color: 0x6b4a2a })); stick.rotation.x = Math.PI / 2; stick.position.z = 0.65; g.add(stick);
  const hold = new THREE.Object3D(); g.add(hold);
  const mm = new THREE.Mesh(new THREE.SphereGeometry(0.1, 10, 8), new THREE.MeshStandardMaterial({ color: 0xfff2e0, emissive: 0x552200, emissiveIntensity: 0.5 })); mm.scale.set(1, 1, 1.4); mm.position.z = 1.3; g.add(mm);
  return g;
}
function makeTool() {
  const g = new THREE.Group(); const h = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.5, 6), new THREE.MeshStandardMaterial({ color: 0x7a5a30 })); h.position.y = 0.2; g.add(h);
  const hd = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.12, 0.12), new THREE.MeshStandardMaterial({ color: 0x9aa0aa, metalness: 0.8, roughness: 0.3 })); hd.position.y = 0.46; g.add(hd); return g;
}
async function stageTrees(scene, spots) {
  const files = [...new Set(spots.map(s => s[3]))];
  await Promise.all(files.map(f => loadProto(f)));
  const out = [];
  for (const [x, z, h, f] of spots) {
    const p = await protoCache.get(f); if (!p) continue;
    const k = h / (p.size.y || 1), o = p.obj.clone(true); o.scale.multiplyScalar(k);
    const holder = new THREE.Group(); holder.add(o); o.position.set(-p.ctrX * k, -p.minY * k, -p.ctrZ * k);
    holder.position.set(x, 0, z); holder.rotation.y = x * 7.1 + z; scene.add(holder); out.push(holder);
  }
  return out;
}
const qSprite = (txt, col) => { const s = nameSprite(txt, col); s.scale.set(1.2, 0.6, 1); s.position.y = 2.5; return s; };

/* ── 로비 배경: 고장난 차, 머리 긁는 6명, 공 1개, 모닥불에서 마시멜로 굽는 5명, 차 뒤로 다가오는 좀비 6마리 ── */
async function buildCampScene() {
  const ids = ['h0', 'h1', 'h2', 'h3', 'h4', 'h5', 'z0', 'z1', 'z2', 'z3', 'z5', 'z6'];
  await Promise.all(ids.map(id => loadModel(id)));
  const scene = new THREE.Scene(); scene.background = new THREE.Color(0x05060d); scene.fog = new THREE.FogExp2(0x070812, 0.03);
  scene.add(new THREE.HemisphereLight(0x3a4a7a, 0x16101a, 0.9));
  const moon = new THREE.DirectionalLight(0x8aa0e0, 0.75); moon.position.set(-20, 30, -10); scene.add(moon);
  const gr = new THREE.Mesh(new THREE.PlaneGeometry(260, 260), new THREE.MeshLambertMaterial({ map: groundTex(50) })); gr.rotation.x = -Math.PI / 2; scene.add(gr);
  const car = await makeCar(); car.group.position.set(-1.5, 0, -2); car.group.rotation.y = -0.55; car.hood.rotation.z = 1.05; scene.add(car.group); car.group.updateMatrixWorld(true);
  const HT = haloTex(), smoke = makeSmoke(scene, HT), eng = car.group.localToWorld(car.eng.clone());
  const fx = 5.5, fz = 2.6, fire = makeFire(scene, fx, fz), ftarget = new THREE.Vector3(fx, 0.55, fz);
  const roasters = [], scratchers = [], walkers = [];
  ['h1', 'h2', 'h3', 'h4', 'h5'].forEach((id, i) => {
    const a = 3.4 + i * 1.05, x = fx + Math.cos(a) * 2.6, z = fz + Math.sin(a) * 2.6;
    const c = stageChar(scene, id, x, z, fx, fz, POSE.roast, { target: ftarget, stick: makeStick() }); scene.add(c.stick); roasters.push(c);
  });
  ['h0', 'h1', 'h2', 'h3', 'h4', 'h5'].forEach((id, i) => {
    const x = -7.2 + (i % 3) * 1.45, z = 3.2 + Math.floor(i / 3) * 1.6, c = stageChar(scene, id, x, z, -1.5, -2, POSE.scratch, { q: qSprite(i % 2 ? '?' : '??', '#ffe066') }); c.ch.group.add(c.q); scratchers.push(c);
  });
  if (ballProto) { const b = ballProto.clone(true); b.scale.multiplyScalar(1.3); b.position.set(-3.6, 0.45, 5.6); scene.add(b); scene._ball = b; }
  ['z0', 'z1', 'z2', 'z3', 'z5', 'z6'].forEach((id, i) => {
    const x = -7 + i * 2.8 + Math.sin(i * 3) * 0.8, z = -12 - i * 4.5, c = stageChar(scene, id, x, z, x, z + 5, null, { sp: 0.85 + (i % 3) * 0.18, x0: x }); c.ch.play('walk'); walkers.push(c);
  });
  const spots = []; for (let i = 0; i < 18; i++) { const a = i / 18 * Math.PI * 2 + 0.3, r = 17 + (i % 4) * 5; const x = Math.cos(a) * r - 1, z = Math.sin(a) * r * 0.9 - 6; if (z > 6 && Math.abs(x) < 16) continue; spots.push([x, z, 6 + (i % 5), i % 4 === 3 ? 'PineTree_1.fbx' : `DeadTree_${1 + (i % 10)}.fbx`]); }
  try { await stageTrees(scene, spots); } catch (e) { console.warn('camp trees', e); }
  const cam = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 0.1, 200);
  return { scene, cam, update(dt, t) {
    cam.position.set(1.0 + ST.smx * 3.4, 4.7 - ST.smy * 1.2, 13.8); cam.lookAt(ST.smx * 0.9, 1.3 - ST.smy * 0.25, 0);
    fire.update(t); smoke.update(dt, eng);
    for (const c of roasters) stageStep(c, dt, t); for (const c of scratchers) stageStep(c, dt, t);
    for (const c of walkers) {
      c.ch.group.position.z += c.sp * dt; if (c.ch.group.position.z > -5.2) c.ch.group.position.z = -40;
      c.ch.group.position.x = c.x0 + Math.sin(t * 0.7 + c.ph) * 0.5; c.ch.group.rotation.y = Math.sin(t * 0.9 + c.ph) * 0.25; c.ch.mixer.update(dt);
    }
    if (scene._ball) scene._ball.rotation.y = t * 0.2;
  } };
}

/* ── 로딩 화면: 6명이 차를 수리하는 장면 ── */
async function buildRepairScene() {
  const scene = new THREE.Scene(); scene.background = new THREE.Color(0x0b0d18); scene.fog = new THREE.FogExp2(0x0b0d18, 0.04);
  scene.add(new THREE.HemisphereLight(0x5a6aa0, 0x1a1420, 1.1));
  const lamp = new THREE.PointLight(0xffb060, 120, 30, 1.5); lamp.position.set(0, 4.2, 3); scene.add(lamp);
  const gr = new THREE.Mesh(new THREE.PlaneGeometry(120, 120), new THREE.MeshLambertMaterial({ map: groundTex(30) })); gr.rotation.x = -Math.PI / 2; scene.add(gr);
  const car = await makeCar(); car.group.rotation.y = 0.3; car.hood.rotation.z = 1.0; scene.add(car.group); car.group.updateMatrixWorld(true);
  const HT = haloTex(), smoke = makeSmoke(scene, HT); smoke.rate = 5; const eng = car.group.localToWorld(car.eng.clone());
  const W = (x, y, z) => car.group.localToWorld(new THREE.Vector3(x, y, z)), cs = [];
  const spec = [['h0', 2.9, -0.7, 1.5, 0, 'hammer'], ['h1', 2.9, 0.8, 1.5, 0, 'hammer'], ['h2', 1.0, 2.3, 0.7, 0.2, 'hammer'], ['h3', -1.0, -2.3, 0.7, 0.2, 'hammer'], ['h4', -3.0, 0, -1, 0, 'push'], ['h5', 1.2, -2.3, 1.2, 0.6, 'hammer']];
  for (const [id, lx, lz, tx, tz, pose] of spec) {
    const p = W(lx, 0, lz), t = W(tx, 0, tz), c = stageChar(scene, id, p.x, p.z, t.x, t.z, POSE[pose], pose === 'hammer' ? { tool: makeTool() } : {}); if (c.tool) scene.add(c.tool); cs.push(c);
  }
  const cam = new THREE.PerspectiveCamera(45, innerWidth / innerHeight, 0.1, 100);
  return { scene, cam, update(dt, t) {
    const a = 0.5 + Math.sin(t * 0.25) * 0.5; cam.position.set(Math.sin(a) * 10.5, 4.6, Math.cos(a) * 10.5); cam.lookAt(0.5, 1.3, 0);
    smoke.update(dt, eng); for (const c of cs) stageStep(c, dt, t);
  } };
}

/* ── 인트로: 6명의 친구가 산으로 여행 → 차 고장 → 조난 ── */
async function buildIntroScene(done) {
  const ids = ['h0', 'h1', 'h2', 'h3', 'h4', 'h5', 'z0', 'z1', 'z2', 'z3'];
  await Promise.all(ids.map(id => loadModel(id)));
  const scene = new THREE.Scene(); const DUSK = new THREE.Color(0x8a5a6a), NIGHT = new THREE.Color(0x05060d);
  scene.background = DUSK.clone(); scene.fog = new THREE.Fog(0x8a5a6a, 20, 80);
  const hemi = new THREE.HemisphereLight(0xffd0b0, 0x2a2030, 1.3); scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xffa070, 1.6); sun.position.set(-30, 14, -20); scene.add(sun);
  const road = new THREE.Mesh(new THREE.PlaneGeometry(400, 7), new THREE.MeshLambertMaterial({ color: 0x25252b })); road.rotation.x = -Math.PI / 2; road.position.set(0, 0.01, -1.5); scene.add(road);
  const grd = new THREE.Mesh(new THREE.PlaneGeometry(400, 120), new THREE.MeshLambertMaterial({ map: groundTex(80) })); grd.rotation.x = -Math.PI / 2; grd.position.set(0, 0, -1.5); scene.add(grd);
  const marks = []; for (let i = 0; i < 24; i++) { const m = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.02, 0.22), new THREE.MeshBasicMaterial({ color: 0xe8d890 })); m.position.set(-50 + i * 4.5, 0.03, -1.5); scene.add(m); marks.push(m); }
  const mt = new THREE.MeshLambertMaterial({ color: 0x2a2038 }); for (let i = 0; i < 9; i++) { const c = new THREE.Mesh(new THREE.ConeGeometry(14 + (i % 3) * 5, 22 + (i % 4) * 6, 5), mt); c.position.set(-70 + i * 18, 9, -48 - (i % 2) * 10); scene.add(c); }
  const sunBall = new THREE.Mesh(new THREE.SphereGeometry(5, 20, 14), new THREE.MeshBasicMaterial({ color: 0xff9a50, fog: false })); sunBall.position.set(-40, 10, -60); scene.add(sunBall);
  const spots = []; for (let i = 0; i < 16; i++) { const side = i % 2 ? 1 : -1; spots.push([-60 + i * 8, side > 0 ? 6.5 + (i % 3) * 3 : -9.5 - (i % 3) * 3, 6 + (i % 4), i % 4 === 3 ? 'PineTree_2.fbx' : `DeadTree_${1 + (i % 10)}.fbx`]); }
  let trees = []; try { trees = await stageTrees(scene, spots); } catch (e) { console.warn('intro trees', e); }
  const car = await makeCar(); car.group.position.set(0, 0, -1.5); scene.add(car.group);
  const HT = haloTex(), smoke = makeSmoke(scene, HT); smoke.rate = 0;
  const seats = [[0.2, -0.55], [0.2, 0], [0.2, 0.55], [-1.2, -0.55], [-1.2, 0], [-1.2, 0.55]];
  const ground = [[3.2, 1.8], [4.0, 0.2], [3.3, -2.4], [1.8, 2.8], [-0.5, 3.0], [-1.6, 2.2]];
  const cs = ['h0', 'h1', 'h2', 'h3', 'h4', 'h5'].map((id, i) => { const c = stageChar(scene, id, 0, 0, 100, 0, null, { seat: seats[i], gnd: ground[i], out: 0 }); c.ch.group.rotation.y = Math.PI / 2; c.q = qSprite('?', '#ffe066'); c.q.visible = false; c.ch.group.add(c.q); return c; });
  const zs = ['z0', 'z1', 'z2', 'z3', 'z0', 'z1'].map((id, i) => { const c = stageChar(scene, id, -45 - i * 5, -3 - (i % 3) * 1.2, 100, 0, null, { sp: 1.6 + (i % 3) * 0.2 }); c.ch.group.rotation.y = Math.PI / 2; c.ch.play('walk'); c.ch.group.visible = false; return c; });
  const cam = new THREE.PerspectiveCamera(48, innerWidth / innerHeight, 0.1, 300);
  const SUBS = [[0, '6명의 친구들이 산으로 여행을 떠납니다.'], [4, '“와, 경치 진짜 좋다!”'], [7.2, '…어? 차 소리가 이상한데?'], [9.9, '“펑!”  차가 멈춰 섰다!'], [12, '“시동이 안 걸려…! 여긴 산속인데!”'], [15.5, '…그때, 어둠 속에서 무언가 다가오기 시작했다.'], [19, '']];
  const st = { T: 0, bang: false, ended: false, sub: -1 };
  const lerp = (a, b, k) => a + (b - a) * k, cl = x => Math.max(0, Math.min(1, x));
  return { scene, cam, st, update(dt) {
    const T = st.T += dt;
    const v = T < 7 ? 14 : T < 9.8 ? 14 * Math.pow(1 - (T - 7) / 2.8, 1.6) * (0.75 + 0.25 * Math.sin(T * 25)) : 0;
    for (const m of marks) { m.position.x -= v * dt; if (m.position.x < -50) m.position.x += 108; }
    for (const t of trees) { t.position.x -= v * dt; if (t.position.x < -62) t.position.x += 128; }
    for (const w of car.wheels) w.rotation.z -= v * dt / car.wr;
    const shake = (T > 7 && T < 10) ? 1 : 0; car.group.position.y = shake * Math.abs(Math.sin(T * 30)) * 0.05; car.group.rotation.z = shake * Math.sin(T * 41) * 0.012;
    if (T > 9.8 && !st.bang) { st.bang = true; const f = $('introFlash'); f.style.opacity = 1; setTimeout(() => { f.style.opacity = 0; }, 160); audio.bang(); }
    car.hood.rotation.z = st.bang ? lerp(car.hood.rotation.z, 1.05, Math.min(1, dt * 6)) : (T > 7 ? Math.sin(T * 30) * 0.02 : 0);
    smoke.rate = T < 7.2 ? 0 : st.bang ? 22 : 7; smoke.update(dt, car.group.localToWorld(car.eng.clone()));
    audio.engine(v, T < 10.2);
    const out = cl((T - 10.6) / 1.6);
    cs.forEach((c, i) => {
      const s = new THREE.Vector3(c.seat[0], 0.25, c.seat[1]); car.group.localToWorld(s);
      const g = new THREE.Vector3(c.gnd[0], 0, c.gnd[1] - 1.5), e = out * out * (3 - 2 * out);
      c.ch.group.position.set(lerp(s.x, g.x, e), lerp(s.y, g.y, e) + Math.sin(out * Math.PI) * 0.9 + (out === 0 ? Math.sin(T * 6 + i) * (v > 1 ? 0.05 : 0.01) : 0), lerp(s.z, g.z, e));
      if (out > 0.95) { c.ch.group.rotation.y = Math.atan2(car.group.position.x - g.x + 1.0, car.group.position.z - g.z); c.pose = POSE.scratch; c.q.visible = T > 12.4; c.ch.play('idle'); }
      else { c.ch.play(out > 0 ? 'run' : 'idle'); }
      stageStep(c, dt, T);
    });
    const night = cl((T - 11) / 6); scene.background.copy(DUSK).lerp(NIGHT, night); scene.fog.color.copy(scene.background); scene.fog.far = lerp(80, 38, night);
    hemi.intensity = lerp(1.3, 0.55, night); sun.intensity = lerp(1.6, 0.25, night); sun.color.setHex(night > 0.5 ? 0x8aa0e0 : 0xffa070); sunBall.visible = night < 0.8; sunBall.position.y = lerp(10, -4, night);
    for (const z of zs) { if (T > 13.5) { z.ch.group.visible = true; z.ch.group.position.x += z.sp * 0.5 * dt; z.ch.mixer.update(dt); } }
    const k = cl((T - 10.4) / 3.2);
    cam.position.set(lerp(1.0, 5.5, k) + Math.sin(T * 0.5) * 0.3, lerp(2.2, 3.9, k), lerp(8.6, 12.5, k)); cam.lookAt(lerp(0, 0.5, k), lerp(1.3, 1.2, k), -1.5);
    let si = 0; SUBS.forEach((s, i) => { if (T >= s[0]) si = i; }); if (si !== st.sub) { st.sub = si; $('introSub').textContent = SUBS[si][1]; if (si === 5) audio.howl(); }
    $('introFade').style.opacity = cl((T - 18.2) / 1.2);
    if (T > 19.6 && !st.ended) { st.ended = true; audio.engine(0, false); done(); }
  } };
}
async function startIntro(done) {
  try {
    show('intro'); $('introSub').textContent = ''; $('introFade').style.opacity = 0;
    let fin = false; const end = () => { if (fin) return; fin = true; audio.engine(0, false); delete ST.scenes.intro; done(); };
    $('introSkip').onclick = end;
    ST.scenes.intro = await buildIntroScene(end);
  } catch (e) { showErr('인트로 오류: ' + e.message); console.error(e); done(); }
}

/* ───────── 시작 ───────── */
(async () => {
  try {
    stageInit(); setProgress(8, '캐릭터를 불러오는 중...');
    await Promise.all(['h0', 'h1', 'h2', 'h3', 'h4', 'h5'].map(loadModel)); models.citizen = models.h0;
    try { ST.scenes.repair = await buildRepairScene(); syncStage(); } catch (e) { console.warn('repair scene', e); }
    frame();
    setProgress(35, '좀비를 불러오는 중...');
    await Promise.all([loadModel('z0'), loadBall()]); models.zombie = models.z0;
    setProgress(60, '스킨을 불러오는 중...');
    await Promise.all([SAVE.eq.citizen, SAVE.eq.zombie].map(id => loadModel(id).catch(() => {})));
    initPreview(); verifyChars(); initCheer(); initShop(); refreshWallet();
    setProgress(80, '효과를 불러오는 중...');
    await loadFx(); renderRank();
    setProgress(100, '준비 완료!');
    await new Promise(r => setTimeout(r, 500));
    hideLoading();
    // 로비 배경(고장난 차 + 캠프)은 뒤에서 천천히 준비
    (async () => { try { ST.scenes.camp = await buildCampScene(); } catch (e) { console.warn('camp scene', e); showErr('로비 배경 오류: ' + e.message); } })();
  } catch (e) {
    console.error(e); $('loadText').textContent = '에셋 로딩 실패: ' + (e.message || e) + ' (F12 콘솔 확인)'; showErr(e.message || String(e));
  }
})();
