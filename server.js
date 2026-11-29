const http = require('http'), fs = require('fs'), path = require('path');
const { WebSocketServer } = require('ws');
const C = require('./public/shared.js');

const PORT = process.env.PORT || 3000;
const PUB = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.jpg': 'image/jpeg', '.png': 'image/png', '.json': 'application/json' };

const server = http.createServer((req, res) => {
  const u = decodeURIComponent(req.url.split('?')[0]);
  if (u === '/api/assets') {
    let l = []; try { l = fs.readdirSync(path.join(PUB, 'assets', 'FBX')).filter(f => f.toLowerCase().endsWith('.fbx')); } catch (e) {}
    res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(l));
  }
  const f = path.normalize(path.join(PUB, u === '/' ? 'index.html' : u));
  if (!f.startsWith(PUB)) { res.writeHead(403); return res.end(); }
  fs.readFile(f, (e, d) => {
    if (e) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f).toLowerCase()] || 'application/octet-stream' }); res.end(d);
  });
});

const wss = new WebSocketServer({ server });
const rooms = new Map();
// ── 랭킹 저장소: node 서버는 leaderboard.json, 단일 HTML 버전은 브라우저 localStorage에 저장
const LB_FILE = (typeof window === 'undefined') ? require('path').join(__dirname, 'leaderboard.json') : null;
const RECORD_BOTS = (typeof window !== 'undefined');   // 단일 HTML(혼자 하기)에서는 봇도 랭킹에 올려 순위표가 비지 않게 함
const LB = {
  data: {},
  load() { try { this.data = JSON.parse(LB_FILE ? require('fs').readFileSync(LB_FILE, 'utf8') : (localStorage.getItem('lzb_lb') || '{}')); } catch (e) { this.data = {}; } },
  save() { try { const j = JSON.stringify(this.data); if (LB_FILE) require('fs').writeFileSync(LB_FILE, j); else localStorage.setItem('lzb_lb', j); } catch (e) {} }
};
LB.load();
function lbEntry(key, name, bot) { const e = LB.data[key] || (LB.data[key] = { name, credits: 0, hits: 0, score: 0, games: 0, bot: !!bot }); e.name = name; return e; }
function lbRows(kind, myKey) {
  const arr = Object.entries(LB.data).map(([k, e]) => ({ k, name: e.name, v: e[kind] || 0, bot: !!e.bot })).filter(r => r.v > 0).sort((a, b) => b.v - a.v);
  const rank = arr.findIndex(r => r.k === myKey) + 1;
  return { rows: arr.slice(0, 10).map(r => ({ name: r.name, v: r.v, bot: r.bot, me: r.k === myKey })), rank };
}
let nid = 1;
const SK_OK = (id, team) => C.SKINS.some(k => k.id === id && k.team === team);
function applySkins(p, m) { if (SK_OK(m.sc, 'citizen')) p.sc = m.sc; if (SK_OK(m.sz, 'zombie')) p.sz = m.sz; if (C.BALLS.some(k => k.id === m.sb)) p.sb = m.sb; }
const pickBallBot = () => { const l = C.BALLS.filter(k => k.id !== 'b12'); return l[Math.random() * l.length | 0].id; };
const pickSkin = team => { const l = C.SKINS.filter(k => k.team === team); return l[Math.random() * l.length | 0].id; };
const clean = s => String(s || '').replace(/[<>]/g, '').trim().slice(0, 12) || 'Player';
const BOT_NAMES = ['봇 철수', '봇 영희', '봇 민수', '봇 지은', '봇 하준', '봇 서연', '봇 도윤', '봇 지우', '봇 예준'];

function mkCode() {
  const a = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; let c;
  do { c = ''; for (let i = 0; i < 4; i++) c += a[Math.random() * a.length | 0]; } while (rooms.has(c));
  return c;
}
function newPlayer(name, ws, bot) {
  return { id: nid++, name, ws, bot: !!bot, sc: 'h0', sz: 'z0', sb: 'b0', coins: 0, costume: 'citizen', ready: !!bot, team: 'citizen', x: 0, z: 0, yaw: 0, mv: false, run: false, nextThrow: 0, cdMax: 0, citSec: 0, zomSec: 0, hits: 0, bt: 0, bdx: 0, bdz: 0 };
}
function mkRoom(solo) {
  const room = { code: mkCode(), players: new Map(), hostId: 0, state: 'lobby', solo: !!solo, balls: [], clock: 0, left: 0, count: 0, tickN: 0, timer: null };
  rooms.set(room.code, room); return room;
}
const humans = room => [...room.players.values()].filter(p => !p.bot);
function bc(room, o) { const s = JSON.stringify(o); for (const p of humans(room)) if (p.ws.readyState === 1) p.ws.send(s); }
function roomInfo(room) {
  return { type: 'room', code: room.code, hostId: room.hostId, state: room.state, solo: room.solo, max: C.MAX_PLAYERS,
    players: [...room.players.values()].map(p => ({ id: p.id, name: p.name, costume: p.costume, ready: p.ready, bot: p.bot, sc: p.sc, sz: p.sz, sb: p.sb })) };
}

function newCoin(room) { const a = C.HALF - 5; return { id: room.coinId++, x: (Math.random() * 2 - 1) * a, z: (Math.random() * 2 - 1) * a }; }
function startGame(room) {
  room.state = 'playing'; room.seed = (Math.random() * 1e9) | 0;
  room.colliders = C.genMap(room.seed).filter(i => i.r > 0);
  room.balls = []; room.ballId = 1; room.left = room.tutorial ? 99999 : C.ROUND_TIME; room.count = C.COUNTDOWN; room.clock = 0; room.freeze = 0; room.pending = null; room.tutGo = false; room.coins = []; room.coinId = 1; room.coinQ = [];
  for (let i = 0; i < C.COIN_COUNT; i++) room.coins.push(newCoin(room));
  const ps = [...room.players.values()];
  const zc = room.tutorial ? ps.filter(p => p.bot) : ps; const z = zc[Math.random() * zc.length | 0];
  for (const p of ps) {
    p.team = p === z ? 'zombie' : 'citizen';
    p.citSec = p.zomSec = p.hits = 0; p.nextThrow = 0; p.cdMax = 0; p.mv = p.run = false;
    const a = Math.random() * 6.283, r = 8 + Math.random() * 14;
    p.x = Math.cos(a) * r; p.z = Math.sin(a) * r; p.yaw = Math.atan2(-p.x, -p.z);
  }
  for (const p of ps) p.coins = 0;
  if (room.tutorial) {   // 튜토리얼: 플레이어 근처에 크레딧을 몇 개 놓아줌
    const h = ps.find(p => !p.bot); let i = 0;
    for (const c of room.coins.slice(0, 5)) { const a = i++ * 1.25 + 0.5, d = 5 + i * 1.6; c.x = Math.max(-45, Math.min(45, h.x + Math.cos(a) * d)); c.z = Math.max(-45, Math.min(45, h.z + Math.sin(a) * d)); }
  }
  bc(room, { type: 'start', tutorial: !!room.tutorial, seed: room.seed, players: ps.map(p => ({ id: p.id, name: p.name, sc: p.sc, sz: p.sz, sb: p.sb })), coins: room.coins.map(c => [c.id, c.x, c.z]) });
}

function doThrow(room, p, dx, dy, dz, speed) {
  const gun = p.sb === 'b12' && !p.bot;
  speed = gun ? C.GUN_SPEED : (speed || C.BALL_SPEED);
  if (room.state !== 'playing' || room.count > 0 || room.freeze > 0 || room.clock < p.nextThrow) return;
  const l = Math.hypot(dx, dy, dz) || 1; dx /= l; dy /= l; dz /= l;
  const size = [...room.players.values()].filter(q => q.team === p.team).length;
  p.cdMax = C.CD_PER_MEMBER * size; p.nextThrow = room.clock + p.cdMax;
  room.balls.push({ id: room.ballId++, owner: p.id, team: p.team, x: p.x + dx * 0.7, y: 1.4 + dy * 0.7, z: p.z + dz * 0.7,
    vx: dx * speed, vy: dy * speed, vz: dz * speed, life: gun ? 2.2 : 6, gun, sk: p.sb || 'b0' });
}

function botAI(room, b, dt, ps) {
  let tgt = null, bd = 1e9;
  for (const e of ps) if (e.team !== b.team) { const d = Math.hypot(e.x - b.x, e.z - b.z); if (d < bd) { bd = d; tgt = e; } }
  const zom = b.team === 'zombie'; let dx = 0, dz = 0, sp = C.WALK * 0.6;
  b.bt -= dt;
  if (zom) { if (tgt) { dx = tgt.x - b.x; dz = tgt.z - b.z; } sp = C.WALK * 1.1; }
  else if (tgt && bd < 18) { dx = b.x - tgt.x; dz = b.z - tgt.z; sp = C.RUN * 0.9; }
  else if (room.coins && room.coins.length && (() => { let c = null, cd = 28; for (const k of room.coins) { const d = Math.hypot(k.x - b.x, k.z - b.z); if (d < cd) { cd = d; c = k; } } if (c) { dx = c.x - b.x; dz = c.z - b.z; sp = C.WALK * 0.9; return true; } return false; })()) { /* 가까운 크레딧으로 이동 */ }
  else { if (b.bt <= 0) { const a = Math.random() * 6.283; b.bdx = Math.cos(a); b.bdz = Math.sin(a); b.bt = 2 + Math.random() * 3; } dx = b.bdx; dz = b.bdz; }
  if (Math.hypot(b.x, b.z) > C.HALF - 6 && !zom) { dx = -b.x; dz = -b.z; }
  const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
  b.x += dx * sp * dt; b.z += dz * sp * dt; C.resolve(b, room.colliders);
  b.yaw = Math.atan2(dx, dz); b.mv = true; b.run = sp > C.WALK + 0.1;
  if (tgt && bd < (zom ? 18 : 15) && room.clock >= b.nextThrow && Math.random() < 0.15) {
    const vh = C.BALL_SPEED * 0.97, t = bd / vh, vy = (1.0 - 1.4 + 0.5 * C.GRAV * t * t) / t;
    const ang = Math.atan2(tgt.x - b.x, tgt.z - b.z) + (Math.random() - 0.5) * 0.18;
    b.yaw = ang;
    doThrow(room, b, Math.sin(ang) * vh, vy, Math.cos(ang) * vh);
  }
}

function endGame(room, winner) {
  room.state = 'result';
  const ps = [...room.players.values()];
  const res = ps.map(p => {
    const win = p.team === winner;
    const score = Math.round(p.citSec * C.SCORE.CIT_SEC + p.zomSec * C.SCORE.ZOM_SEC + p.hits * C.SCORE.HIT + (win ? C.SCORE.WIN : 0));
    return { id: p.id, name: p.name, team: p.team, citSec: Math.round(p.citSec), zomSec: Math.round(p.zomSec), hits: p.hits, win, score, mvp: false };
  }).sort((a, b) => b.score - a.score);
  if (res.length) res[0].mvp = true;
  res.forEach((r, i) => { r.rank = i + 1; r.coins = (room.players.get(r.id) || {}).coins | 0; r.rankBonus = i < C.RANK_REWARD.length ? C.RANK_REWARD[i] : C.RANK_DEFAULT; r.credits = r.coins * C.COIN_VALUE + r.rankBonus; });
  for (const r of res) {
    const p = room.players.get(r.id); if (!p) continue;
    if (p.bot) { if (RECORD_BOTS) { const e = lbEntry('bot:' + p.name, p.name, true); e.hits += r.hits; e.score += r.score; e.credits += r.credits; e.games++; } }
    else if (p.key) { const e = lbEntry(p.key, p.name, false); e.hits += r.hits; e.score += r.score; e.games++; }
  }
  LB.save();
  bc(room, { type: 'end', winner, results: res });
  room.timer = setTimeout(() => toLobby(room), 40000);
}
function toLobby(room) {
  if (room.state !== 'result' || room.solo) return;
  clearTimeout(room.timer); room.state = 'lobby';
  for (const p of room.players.values()) p.ready = p.bot || p.id === room.hostId;
  bc(room, roomInfo(room));
}

function startRoulette(room, toTeam, ps) {
  const w = ps[Math.random() * ps.length | 0];
  room.pending = { id: w.id, team: toTeam }; room.freeze = C.ROULETTE_TIME; room.balls = [];
  for (const p of ps) { p.mv = false; p.run = false; p.nextThrow = 0; }
  bc(room, { type: 'roulette', names: ps.map(p => ({ id: p.id, name: p.name })), winnerId: w.id, toTeam, dur: C.ROULETTE_TIME });
}

function tickRoom(room, dt) {
  if (room.state !== 'playing') return;
  const ps = [...room.players.values()];
  if (room.freeze > 0) {
    // 룰렛이 도는 동안 게임 시간/이동/공 모두 정지
    room.freeze -= dt;
    if (room.freeze <= 0) {
      room.freeze = 0;
      const p = room.pending && room.players.get(room.pending.id);
      if (p) {
        p.team = room.pending.team;
        // 뽑힌 사람은 다른 사람들에게서 가장 먼 곳으로 이동 + 3초 준비 시간
        let best = null, bd = -1;
        for (let i = 0; i < 24; i++) {
          const x = (Math.random() * 2 - 1) * (C.HALF - 6), z = (Math.random() * 2 - 1) * (C.HALF - 6);
          let md = 1e9; for (const q of ps) if (q !== p) md = Math.min(md, Math.hypot(q.x - x, q.z - z));
          if (md > bd) { bd = md; best = { x, z }; }
        }
        p.x = best.x; p.z = best.z; p.yaw = Math.atan2(-p.x, -p.z); room.count = 3;
      }
      const pend = room.pending; room.pending = null;
      bc(room, { type: 'roulette_end', id: pend ? pend.id : 0, team: pend ? pend.team : '', x: p ? +p.x.toFixed(2) : 0, z: p ? +p.z.toFixed(2) : 0, yaw: p ? +p.yaw.toFixed(2) : 0 });
    }
  } else {
    room.clock += dt;
    if (room.count > 0) {
      room.count -= dt;
      for (const p of ps) if (p.bot) p.mv = false;
    } else {
      room.left -= dt;
      // 바닥 크레딧 줍기 + 리스폰
      for (const p of ps) {
        for (let i = room.coins.length - 1; i >= 0; i--) {
          const k = room.coins[i];
          if (Math.hypot(p.x - k.x, p.z - k.z) < C.COIN_R) { room.coins.splice(i, 1); p.coins++; room.coinQ.push(room.clock + C.COIN_RESPAWN); bc(room, { type: 'coin', id: k.id, by: p.id, n: p.coins }); }
        }
      }
      while (room.coinQ.length && room.coinQ[0] <= room.clock) { room.coinQ.shift(); const nc = newCoin(room); room.coins.push(nc); bc(room, { type: 'coin_new', c: [nc.id, nc.x, nc.z] }); }
      for (const p of ps) { if (p.team === 'citizen') p.citSec += dt; else p.zomSec += dt; if (p.bot) { if (room.tutorial && !room.tutGo) p.mv = false; else botAI(room, p, dt, ps); } }
      for (const b of room.balls) {
        const NS = b.gun ? 6 : 3;
        for (let s = 0; s < NS && !b.dead; s++) {
          const h = dt / NS; if (!b.gun) b.vy -= C.GRAV * h; b.x += b.vx * h; b.y += b.vy * h; b.z += b.vz * h;
          if (b.y < 0.25 || Math.abs(b.x) > C.HALF + 5 || Math.abs(b.z) > C.HALF + 5) { b.dead = true; break; }
          for (const p of ps) {
            if (p.team === b.team || b.y > 2.0) continue;
            if (Math.hypot(p.x - b.x, p.z - b.z) < C.HIT_R) {
              const o = room.players.get(b.owner); if (o) o.hits++;
              p.team = b.team; b.dead = true;
              bc(room, { type: 'hit', from: o ? o.name : '?', fromId: b.owner, to: p.name, toId: p.id, team: b.team, x: +p.x.toFixed(2), z: +p.z.toFixed(2) });
              break;
            }
          }
        }
        b.life -= dt; if (b.life <= 0) b.dead = true;
      }
      room.balls = room.balls.filter(b => !b.dead);
      const cit = ps.filter(p => p.team === 'citizen').length, zom = ps.length - cit;
      if (room.left <= 0 && !room.tutorial) endGame(room, cit > zom ? 'citizen' : zom > cit ? 'zombie' : 'citizen');   // 시간 종료: 인원이 더 많은 팀 승리
      else if (ps.length < 2 && !room.tutorial) endGame(room, ps[0] ? ps[0].team : 'citizen');
      else if (cit === 0) startRoulette(room, 'citizen', ps);   // 전원 좀비 → 룰렛으로 새 시민 1명
      else if (zom === 0) startRoulette(room, 'zombie', ps);    // 전원 시민 → 룰렛으로 새 좀비 1명
    }
  }
  if (++room.tickN % 2 === 0 && room.state === 'playing') {
    const f = n => +n.toFixed(2);
    bc(room, { type: 'snap', left: Math.max(0, room.left), count: Math.max(0, room.count), freeze: Math.max(0, room.freeze),
      p: ps.map(p => [p.id, f(p.x), f(p.z), f(p.yaw), p.team === 'zombie' ? 1 : 0, p.mv ? 1 : 0, p.run ? 1 : 0, f(Math.max(0, p.nextThrow - room.clock)), p.cdMax]),
      b: room.balls.map(b => [b.id, f(b.x), f(b.y), f(b.z), b.team === 'zombie' ? 1 : 0, b.sk || 'b0', b.owner]) });
  }
}
setInterval(() => { for (const r of rooms.values()) tickRoom(r, 1 / 30); }, 33);

function removePlayer(room, me) {
  room.players.delete(me.id);
  if (!humans(room).length) { clearTimeout(room.timer); rooms.delete(room.code); return; }
  if (room.hostId === me.id) { room.hostId = humans(room)[0].id; const h = room.players.get(room.hostId); h.ready = true; }
  if (room.state === 'lobby') bc(room, roomInfo(room));
}

wss.on('connection', ws => {
  let room = null, me = null, prof = { key: '', name: 'Player', credits: 0 };
  const err = msg => ws.send(JSON.stringify({ type: 'error', msg }));
  const enter = (r, p) => { room = r; me = p; r.players.set(p.id, p); ws.send(JSON.stringify({ type: 'joined', id: p.id })); };
  ws.on('message', raw => {
    let m; try { m = JSON.parse(raw); } catch (e) { return; }
    switch (m.type) {
      case 'profile': case 'credits': {
        if (m.type === 'profile') { prof.key = String(m.key || '').replace(/[^\w-]/g, '').slice(0, 40); if (m.name) prof.name = clean(m.name); }
        prof.credits = Math.max(0, Math.min(1e7, +m.credits || 0));
        if (prof.key) { const e = lbEntry(prof.key, prof.name, false); e.credits = prof.credits; LB.save(); if (me) me.key = prof.key; }
        break;
      }
      case 'lb': {
        const out = { type: 'lb', rows: {}, my: {} };
        for (const k of ['credits', 'hits', 'score']) { const r = lbRows(k, prof.key); out.rows[k] = r.rows; out.my[k] = r.rank; }
        ws.send(JSON.stringify(out)); break;
      }
      case 'tut': if (room && room.tutorial) room.tutGo = !!m.go; break;
      case 'create': {
        if (room) return;
        const r = mkRoom(m.solo), p = newPlayer(clean(m.name), ws, false); r.tutorial = !!(m.solo && m.tutorial); p.key = prof.key; applySkins(p, m); r.hostId = p.id; p.ready = true; enter(r, p);
        if (m.solo) { for (let i = 0; i < (r.tutorial ? 2 : 5); i++) { const b = newPlayer(BOT_NAMES[i], null, true); b.sc = pickSkin('citizen'); b.sz = pickSkin('zombie'); b.sb = pickBallBot(); r.players.set(b.id, b); b.costume = Math.random() < 0.5 ? 'citizen' : 'zombie'; } startGame(r); }
        else bc(r, roomInfo(r));
        break;
      }
      case 'join': {
        if (room) return;
        const r = rooms.get(String(m.code || '').toUpperCase().trim());
        if (!r || r.solo) return err('방을 찾을 수 없어요');
        if (r.state !== 'lobby') return err('이미 게임이 진행 중이에요');
        if (r.players.size >= C.MAX_PLAYERS) return err('방이 가득 찼어요 (최대 10명)');
        { const np = newPlayer(clean(m.name), ws, false); np.key = prof.key; applySkins(np, m); enter(r, np); } bc(r, roomInfo(r)); break;
      }
      case 'skin': if (room && me && room.state === 'lobby') { applySkins(me, m); bc(room, roomInfo(room)); } break;
      case 'costume': if (room && me && room.state === 'lobby') { me.costume = m.costume === 'zombie' ? 'zombie' : 'citizen'; bc(room, roomInfo(room)); } break;
      case 'ready': if (room && me && room.state === 'lobby' && me.id !== room.hostId) { me.ready = !me.ready; bc(room, roomInfo(room)); } break;
      case 'chat': if (room && me && room.state === 'lobby') bc(room, { type: 'chat', name: me.name, text: String(m.text || '').slice(0, 60) }); break;
      case 'start': {
        if (!room || !me || room.state !== 'lobby' || me.id !== room.hostId) return;
        const ps = [...room.players.values()];
        if (ps.length < 2) return err('최소 2명이 필요해요');
        if (!ps.every(p => p.ready)) return err('아직 준비하지 않은 사람이 있어요');
        startGame(room); break;
      }
      case 'toLobby': if (room && me && me.id === room.hostId) toLobby(room); break;
      case 'st': {
        if (!room || !me || room.state !== 'playing' || room.count > 0 || room.freeze > 0) return;
        me.x = Math.max(-C.HALF, Math.min(C.HALF, +m.x || 0)); me.z = Math.max(-C.HALF, Math.min(C.HALF, +m.z || 0));
        me.yaw = +m.yaw || 0; me.mv = !!m.mv; me.run = !!m.run; break;
      }
      case 'throw': {
        if (!room || !me) return;
        const yaw = +m.yaw || 0, pitch = Math.max(-1, Math.min(1.3, (+m.pitch || 0) + (me.sb === 'b12' ? 0 : C.AIM_BIAS)));
        const lvl = Math.max(1, Math.min(4, ((+m.power) | 0) || 1)), spd = C.BALL_SPEED_MIN + (C.BALL_SPEED_MAX - C.BALL_SPEED_MIN) * lvl / 4;
        doThrow(room, me, Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch), spd); break;
      }
      case 'leave': if (room && me) { removePlayer(room, me); room = me = null; } break;
    }
  });
  ws.on('close', () => { if (room && me) removePlayer(room, me); });
});

server.listen(PORT, () => console.log(`Last Zombie Ball → http://localhost:${PORT}`));
