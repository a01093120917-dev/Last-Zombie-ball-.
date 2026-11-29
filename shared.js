// 서버/클라이언트 공용 설정 + 맵 생성 (같은 seed → 같은 맵)
(function (root) {
  const C = {
    MAX_PLAYERS: 10,
    ROUND_TIME: 180,        // 라운드 시간(초)
    COUNTDOWN: 4,
    ROULETTE_TIME: 7,       // 전원 같은 팀이 되면 돌리는 룰렛 시간(초)           // 시작 카운트다운(초)
    CD_PER_MEMBER: 5,       // 공 쿨타임 = 5초 × 내 팀 인원수
    HALF: 50,               // 맵 반크기 (100x100)
    PLAYER_R: 0.5, HIT_R: 1.0,
    BALL_SPEED: 20, BALL_SPEED_MIN: 12, BALL_SPEED_MAX: 26,   // 충전 25%~100% → 공 속도 15.5~26
    GRAV: 5, AIM_BIAS: 0.07, GUN_SPEED: 42,
    WALK: 4.5, RUN: 8,
    SCORE: { CIT_SEC: 2, ZOM_SEC: 1, HIT: 30, WIN: 100 },
    // 크레딧(게임 돈) 설정
    COIN_VALUE: 10, COIN_COUNT: 30, COIN_RESPAWN: 12, COIN_R: 1.5,
    RANK_REWARD: [100, 60, 40], RANK_DEFAULT: 20, START_CREDITS: 500,
    // 스킨 목록 (id: h=시민, z=좀비). price 0 = 기본 제공
    SKINS: [
      { id: 'h0', team: 'citizen', name: '기본 시민', price: 0 },
      { id: 'h1', team: 'citizen', name: '경찰관', price: 250 },
      { id: 'h2', team: 'citizen', name: '코인 부자', price: 350 },
      { id: 'h3', team: 'citizen', name: '음식점 직원', price: 400 },
      { id: 'h4', team: 'citizen', name: '치킨맨', price: 600 },
      { id: 'h5', team: 'citizen', name: '산타 할아버지', price: 800 },
      { id: 'z0', team: 'zombie', name: '기본 좀비', price: 0 },
      { id: 'z1', team: 'zombie', name: '개구리 좀비', price: 300 },
      { id: 'z2', team: 'zombie', name: '물고기 좀비', price: 400 },
      { id: 'z3', team: 'zombie', name: '악마', price: 600 },
      { id: 'z4', team: 'zombie', name: '유령 해골', price: 700 },
      { id: 'z5', team: 'zombie', name: '괴수', price: 800 },
      { id: 'z6', team: 'zombie', name: '미믹', price: 900 }
    ],
    // 공 스킨 (b12 = 권총: 총을 들고 있다가 발사하면 총알이 직선으로 날아감)
    BALLS: [
      { id: 'b0', team: 'ball', name: '클래식 볼', price: 0 },
      { id: 'b1', team: 'ball', name: '테니스공', price: 150 },
      { id: 'b2', team: 'ball', name: '골프공', price: 150 },
      { id: 'b3', team: 'ball', name: '농구공', price: 200 },
      { id: 'b4', team: 'ball', name: '비치볼', price: 250 },
      { id: 'b5', team: 'ball', name: '8번 당구공', price: 300 },
      { id: 'b6', team: 'ball', name: '레드 캡슐볼', price: 350 },
      { id: 'b7', team: 'ball', name: '행성', price: 400 },
      { id: 'b8', team: 'ball', name: '링 볼', price: 450 },
      { id: 'b9', team: 'ball', name: '가시공', price: 500 },
      { id: 'b10', team: 'ball', name: '카타나', price: 600 },
      { id: 'b11', team: 'ball', name: '총검', price: 650 },
      { id: 'b12', team: 'ball', name: '권총', price: 900 }
    ]
  };
  function rng(seed) {
    let s = seed >>> 0;
    return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }
  function genMap(seed) {
    const r = rng(seed), items = [], H = C.HALF - 2;
    const add = (cat, n, hMin, hMax, col, keepClear) => {
      for (let i = 0; i < n; i++) {
        const x = (r() * 2 - 1) * H, z = (r() * 2 - 1) * H;
        const pick = r(), rot = r() * 6.283, h = hMin + r() * (hMax - hMin);
        if (keepClear && Math.hypot(x, z) < 5) continue;
        items.push({ cat, pick, x, z, rot, h, r: col });
      }
    };
    add('tree', 75, 5, 9, 0.7, true);
    add('rock', 30, 0.9, 1.8, 0.8, true);
    add('grave', 28, 0.9, 1.5, 0.75, true);
    add('bush', 50, 1.0, 1.6, 0, false);
    add('deco', 220, 0.4, 0.9, 0, false);
    return items;
  }
  function resolve(o, cols) {
    for (const c of cols) {
      const dx = o.x - c.x, dz = o.z - c.z, d = Math.hypot(dx, dz), m = c.r + C.PLAYER_R;
      if (d < m && d > 1e-4) { o.x = c.x + dx / d * m; o.z = c.z + dz / d * m; }
    }
    const L = C.HALF - 1;
    o.x = Math.max(-L, Math.min(L, o.x)); o.z = Math.max(-L, Math.min(L, o.z));
  }
  const api = Object.assign(C, { genMap, resolve });
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.LZB = api;
})(typeof window !== 'undefined' ? window : globalThis);
