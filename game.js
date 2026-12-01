// ================================================================
//  TENNIS — PewPlay
//  @bg #0f1d2e
//  @accent #c8f04a
//  @files art.js
//  Tennis arcade in prospettiva da dietro il giocatore. Ci si sposta
//  trascinando; il colpo parte da solo quando la palla è a portata e
//  va dalla parte verso cui ti stai muovendo. Punteggio vero
//  (15-30-40, vantaggi), set brevi o completi contro la CPU.
// ================================================================
(function () {
  'use strict';
  const { clamp, sfx, store, lerp, rand } = PP;
  const A = PP.art;
  const GAME_ID = 'tennis';

  const HX = 4.115, DX = 5.485, L = 23.77, NET = L / 2, NH = 0.914, SVC = 6.40, GRAV = 9.8;
  const SETS = [{ label: 'Quick', games: 2 }, { label: 'Short set', games: 4 }, { label: 'Full set', games: 6 }];
  const LEVELS = [{ label: 'Easy', speed: 4.6, err: 0.16, pace: 0.85 }, { label: 'Medium', speed: 5.6, err: 0.09, pace: 1 }, { label: 'Hard', speed: 6.6, err: 0.04, pace: 1.12 }];

  let setIdx = 0, level = 1, auto = false, frozen = false;
  let G = null, geo = {};

  function newMatch() {
    G = {
      pts: [0, 0], games: [0, 0], server: 0, tiebreak: false,
      me: { x: 0, z: -0.8, vx: 0, tx: 0, swing: 0, run: 0, side: 1 },
      cpu: { x: 0, z: L + 0.8, vx: 0, tx: 0, swing: 0, run: 0, side: -1 },
      ball: null, state: 'serve', lastHit: -1, bounces: 0, bounceSide: -1, msg: '', msgT: 0, msgCol: '#fff',
      waitT: 0, rally: 0, longest: 0, aces: 0, trail: [], serveT: 0, over: false, marks: [],
    };
    resetPoint();
  }
  function prep() { newMatch(); }
  function start() { prep(); store.set('played', store.get('played', 0) + 1); }
  function say(t, c = '#fff', d = 1.4) { G.msg = t; G.msgT = d; G.msgCol = c; }

  // ── PUNTEGGIO ───────────────────────────────────
  const NAMES = ['0', '15', '30', '40'];
  function pointText() {
    const [a, b] = G.pts;
    if (G.tiebreak) return [`${a}`, `${b}`];
    if (a >= 3 && b >= 3) { if (a === b) return ['40', '40']; return a > b ? ['AD', '40'] : ['40', 'AD']; }
    return [NAMES[Math.min(3, a)], NAMES[Math.min(3, b)]];
  }
  function callText() {
    const [a, b] = G.pts;
    if (G.tiebreak) return `${a}–${b}`;
    if (a >= 3 && b >= 3) return a === b ? 'Deuce' : `Advantage ${a > b ? 'you' : 'CPU'}`;
    const s = G.server, ps = [NAMES[Math.min(3, G.pts[s])], NAMES[Math.min(3, G.pts[1 - s])]];
    return ps[0] === ps[1] ? `${ps[0] === '0' ? 'Love' : ps[0]}-all` : `${ps[0] === '0' ? 'Love' : ps[0]}–${ps[1] === '0' ? 'love' : ps[1]}`;
  }
  function winPoint(w, why) {
    G.state = 'dead'; G.waitT = 1.6;
    G.longest = Math.max(G.longest, G.rally);
    G.pts[w]++;
    const [a, b] = G.pts, need = G.tiebreak ? 7 : 4;
    w === 0 ? sfx.tone(880, 0.12, 'triangle', 0.12) : sfx.tone(260, 0.15, 'sawtooth', 0.06);
    if ((a >= need || b >= need) && Math.abs(a - b) >= 2) {
      G.games[w]++; G.pts = [0, 0];
      const target = SETS[setIdx].games, [ga, gb] = G.games;
      const done = G.tiebreak || ((ga >= target || gb >= target) && Math.abs(ga - gb) >= 2);
      G.tiebreak = false;
      if (done) { say(w === 0 ? 'Game, set and match!' : 'CPU wins the match', w === 0 ? '#c8f04a' : '#ff8a7a', 2); G.over = true; G.waitT = 1.8; return; }
      if (ga === target && gb === target) G.tiebreak = true;
      G.server = 1 - G.server;
      say(`${why ? why + ' · ' : ''}Game ${w === 0 ? 'you' : 'CPU'}`, w === 0 ? '#c8f04a' : '#ff8a7a', 1.6);
    } else say(`${why ? why + ' · ' : ''}${callText()}`, w === 0 ? '#c8f04a' : '#ffb3a8', 1.5);
  }
  function finish() {
    G.state = 'done';
    const won = G.games[0] > G.games[1];
    if (won) store.set('wins', store.get('wins', 0) + 1);
    const best = store.get('rally', 0), rec = G.longest > best; if (rec) store.set('rally', G.longest);
    won ? sfx.win() : sfx.lose();
    PP.game.overDelay = 400;
    PP.result({ title: won ? 'You win the match!' : 'The CPU takes the match', score: `${G.games[0]}–${G.games[1]}`, label: 'games', record: false,
      stats: [{ label: 'Longest rally', value: `${G.longest} shots${rec && best ? ' ★' : ''}` }, { label: 'Aces', value: G.aces }] });
  }

  // ── PUNTO E FISICA ──────────────────────────────
  function resetPoint() {
    const tot = G.pts[0] + G.pts[1], deuceSide = tot % 2 === 0 ? 1 : -1;
    G.me.x = G.server === 0 ? deuceSide * 0.8 : deuceSide * 2.2; G.me.tx = G.me.x;
    G.cpu.x = G.server === 1 ? -deuceSide * 0.8 : -deuceSide * 2.2; G.cpu.tx = G.cpu.x;
    G.serveSide = deuceSide; G.ball = null; G.state = 'serve'; G.bounces = 0; G.lastHit = -1; G.rally = 0; G.serveT = G.server === 1 ? 1.1 : 0; G.trail = []; G.marks = [];
  }
  function launch(from, tx, tz, T, who) {
    const b = { x: from.x, y: from.y, z: from.z, vx: 0, vy: 0, vz: 0, spin: 0 };
    // allunga il volo finché la palla non passa sopra la rete
    for (let k = 0; k < 12; k++) {
      b.vx = (tx - b.x) / T; b.vz = (tz - b.z) / T; b.vy = (0.033 - b.y + 0.5 * GRAV * T * T) / T;
      const tn = (NET - b.z) / b.vz;
      if (tn > 0 && tn < T) { const yn = b.y + b.vy * tn - 0.5 * GRAV * tn * tn; if (yn > NH + 0.25) break; }
      else break;
      T *= 1.08;
    }
    G.ball = b; G.lastHit = who; G.bounces = 0; G.rally++;
    sfx.noise(0.05, 0.12, 2500); sfx.tone(520, 0.03, 'square', 0.05);
  }
  function serve(who) {
    const p = who === 0 ? G.me : G.cpu, dir = who === 0 ? 1 : -1, side = who === 0 ? G.serveSide : -G.serveSide;
    const tx = -side * rand(0.6, HX - 0.4) * (who === 0 && !auto ? 1 : 1), tz = who === 0 ? NET + rand(3.5, SVC - 0.4) : NET - rand(3.5, SVC - 0.4);
    p.swing = 1;
    launch({ x: p.x, y: 2.6, z: p.z + dir * 0.3 }, tx, tz, who === 1 ? 0.75 / LEVELS[auto ? 2 : level].pace : 0.72, who);
    G.ball.serve = true; G.state = 'play';
    sfx.noise(0.06, 0.2, 1800);
  }
  function hit(who) {
    const p = who === 0 ? G.me : G.cpu, b = G.ball, dir = who === 0 ? 1 : -1;
    let tx, tz, T;
    if (who === 0 && !auto) {
      // il colpo va dalla parte verso cui ti muovi; fermo = verso il centro, con l'angolo del contatto
      const lean = clamp(p.vx / 4, -1, 1), off = clamp((b.x - p.x) / 1.4, -1, 1);
      tx = clamp(lean * 3.4 - off * 1.2 + rand(-0.4, 0.4), -HX + 0.3, HX - 0.3);
      tz = L - rand(1.2, 4.5); T = rand(0.95, 1.15) - Math.abs(lean) * 0.08;
    } else {
      const lv = LEVELS[auto ? 1 : level];
      tx = rand(-HX + 0.4, HX - 0.4); tz = who === 1 ? rand(1.2, 5.5) : L - rand(1.2, 5);
      T = rand(1.0, 1.25) / lv.pace;
      if (Math.random() < lv.err && !auto) { if (Math.random() < 0.5) tx = Math.sign(tx || 1) * (HX + rand(0.3, 1.2)); else tz = who === 1 ? -rand(0.3, 1.5) : L + rand(0.3, 1.5); }
    }
    p.swing = 1;
    launch({ x: b.x, y: Math.max(0.5, b.y), z: b.z + dir * 0.2 }, tx, tz, T, who);
  }
  function inCourt(x, z, serveCheck) {
    if (serveCheck) {
      const box = G.lastHit === 0 ? z > NET && z < NET + SVC : z < NET && z > NET - SVC;
      const side = G.lastHit === 0 ? -G.serveSide : G.serveSide;
      return box && Math.abs(x) <= HX + 0.03 && Math.sign(x || side) === side;
    }
    return Math.abs(x) <= HX + 0.03 && z >= -0.03 && z <= L + 0.03;
  }
  function update(dt) {
    if (!G) return;
    G.msgT -= dt;
    if (frozen) return;
    dt = Math.min(dt, 1 / 30);
    for (const p of [G.me, G.cpu]) p.swing = Math.max(0, p.swing - dt * 3.2);
    if (G.state === 'dead') { G.waitT -= dt; ballStep(dt, true); if (G.waitT <= 0) { if (G.over) return finish(); resetPoint(); } moveAI(G.cpu, dt, true); return; }
    if (G.state === 'done') return;
    // movimento del giocatore verso il bersaglio
    if (!auto && !G.dragging && !G.keyed && G.state === 'play' && G.ball && G.lastHit === 1) { const px = predictX(G.me); if (px !== null) G.me.tx = px + 0.3; }
    if (auto) moveAI(G.me, dt); else {
      const want = clamp(G.me.tx - G.me.x, -1, 1) * 7.2, prev = G.me.x;
      G.me.x = clamp(G.me.x + clamp(G.me.tx - G.me.x, -7.2 * dt, 7.2 * dt), -DX - 1.2, DX + 1.2);
      G.me.vx = lerp(G.me.vx, (G.me.x - prev) / dt, 0.4); G.me.run += Math.abs(G.me.x - prev) * 2; void want;
    }
    moveAI(G.cpu, dt);
    if (G.state === 'serve') {
      G.serveT += dt;
      if (G.server === 1 && G.serveT > 1.5) serve(1);
      if (G.server === 0 && auto && G.serveT > 0.8) serve(0);
      return;
    }
    ballStep(dt, false);
  }
  function ballStep(dt, dead) {
    const b = G.ball; if (!b) return;
    const n = 4;
    for (let i = 0; i < n; i++) {
      const h = dt / n;
      b.vy -= GRAV * h; b.x += b.vx * h; b.y += b.vy * h; b.z += b.vz * h;
      b.vx *= 1 - 0.08 * h; b.vz *= 1 - 0.08 * h;
      // rete
      if (!dead && ((b.z - b.vz * h - NET) * (b.z - NET) <= 0) && b.y < NH && Math.abs(b.x) < DX + 0.9) {
        b.z = NET - Math.sign(b.vz) * 0.05; b.vz *= -0.15; b.vx *= 0.3; sfx.noise(0.15, 0.08, 300);
        winPoint(1 - G.lastHit, 'Net'); return;
      }
      if (b.y <= 0.033 && b.vy < 0) {
        b.y = 0.033; b.vy = -b.vy * 0.72; b.vx *= 0.85; b.vz *= 0.85;
        if (dead) continue;
        sfx.tone(180, 0.03, 'sine', 0.12);
        G.marks.push({ x: b.x, z: b.z, t: 1.2 });
        const side = b.z > NET ? 1 : 0;
        if (G.bounces === 0) {
          const ok = inCourt(b.x, b.z, b.serve) && side !== G.lastHit;
          if (!ok) { winPoint(1 - G.lastHit, 'Out'); return; }
          G.bounces = 1; G.bounceSide = side;
        } else { if (b.serve && G.rally === 1) { G.aces += G.lastHit === 0 ? 1 : 0; winPoint(G.lastHit, 'Ace!'); } else winPoint(G.lastHit, ''); return; }
      }
    }
    if (dead) return;
    G.trail.push({ x: b.x, y: b.y, z: b.z }); if (G.trail.length > 7) G.trail.shift();
    // colpi automatici
    for (const [who, p] of [[0, G.me], [1, G.cpu]]) {
      if (G.lastHit === who) continue;
      const towards = who === 0 ? b.vz < 0 : b.vz > 0, dz = who === 0 ? b.z - p.z : p.z - b.z;
      const canVolley = G.bounces === 1 || Math.abs(b.z - NET) > 3;
      if (towards && dz < 1.2 && dz > -0.6 && Math.abs(b.x - p.x) < 1.45 && b.y < 2.7 && canVolley && !(b.serve && G.bounces === 0)) { hit(who); return; }
    }
    if (b.z < -6 || b.z > L + 6 || Math.abs(b.x) > 12) { winPoint(G.bounces ? G.lastHit : 1 - G.lastHit, G.bounces ? '' : 'Out'); }
  }
  // previsione: dove sarà la palla quando arriva alla profondità del giocatore
  function predictX(p) {
    const b = G.ball; if (!b) return null;
    let s = { ...b }, bounced = G.bounces;
    for (let i = 0; i < 400; i++) {
      const h = 1 / 120; s.vy -= GRAV * h; s.x += s.vx * h; s.y += s.vy * h; s.z += s.vz * h;
      if (s.y <= 0.033 && s.vy < 0) { s.vy = -s.vy * 0.72; s.vx *= 0.85; s.vz *= 0.85; bounced++; }
      const dz = p.side === 1 ? s.z - p.z : p.z - s.z;
      if (dz < 0.6 && bounced >= 1) return s.x;
    }
    return s.x;
  }
  function moveAI(p, dt, idle) {
    const who = p === G.me ? 0 : 1, lv = LEVELS[auto ? 2 : level];
    let target = who === 1 ? 0 : 0;
    if (!idle && G.ball && G.lastHit !== who && G.state === 'play') { const px = predictX(p); if (px !== null) target = px + (who === 1 ? -0.35 : 0.35); }
    else if (G.state === 'serve') target = p.x;
    const sp = who === 1 ? lv.speed : 7, prev = p.x;
    p.x += clamp(target - p.x, -sp * dt, sp * dt); p.vx = (p.x - prev) / Math.max(dt, 1e-3); p.run += Math.abs(p.x - prev) * 2;
  }

  // ── PROSPETTIVA ─────────────────────────────────
  function layout() {
    const W = PP.W, H = PP.H, port = H > W;
    const camZ = port ? -6 : -8.5, camH = port ? 7 : 4.6;
    const halfW = port ? HX - 0.2 : DX + 1.4, dNear = -1.2 - camZ;
    let f = (W / 2) / halfW * dNear;
    const span = camH * f * (1 / dNear - 1 / (L + 2 - camZ));
    if (span > H * 0.7) f *= H * 0.7 / span;
    const horizon = H * (port ? 0.9 : 0.94) - camH * f / dNear;
    geo = { W, H, camZ, camH, f, horizon, cx: W / 2 };
  }
  function proj(x, y, z) { const d = Math.max(0.5, z - geo.camZ), s = geo.f / d; return { x: geo.cx + x * s, y: geo.horizon + (geo.camH - y) * s, s }; }

  function stadium(ctx) {
    const { W, H } = geo;
    // tribune con il pubblico
    A.drawSprite(ctx, 'crowd', 0, 0, W, Math.max(40, proj(0, 0, L + 6).y + 10), (c, w, h) => {
      const g = c.createLinearGradient(0, 0, 0, h); g.addColorStop(0, '#0a1422'); g.addColorStop(1, '#1d2b40'); c.fillStyle = g; c.fillRect(0, 0, w, h);
      const r = A.rng(4), cols = ['#e8e1d0', '#c94a3a', '#2f6fb5', '#f2c94c', '#3b3b3b', '#8a5a3a', '#ffffff', '#5a8a4a'];
      for (let y = h * 0.12; y < h - 6; y += 5) for (let x = 0; x < w; x += 4) { if (r() < 0.12) continue; c.fillStyle = cols[Math.floor(r() * cols.length)]; c.globalAlpha = 0.35 + (y / h) * 0.5; c.fillRect(x + r() * 2, y + r() * 2, 2.4, 3); }
      c.globalAlpha = 1;
      for (let x = 0; x < w; x += w / 8) { const lg = c.createRadialGradient(x + w / 16, 0, 0, x + w / 16, 0, h * 0.6); lg.addColorStop(0, 'rgba(255,255,240,.18)'); lg.addColorStop(1, 'rgba(255,255,240,0)'); c.fillStyle = lg; c.fillRect(0, 0, w, h); }
    });
    // pannelli pubblicitari dietro il fondo campo lontano
    const by = proj(0, 0, L + 6.4).y, bh = proj(0, 1.0, L + 6.4).y;
    const g = ctx.createLinearGradient(0, bh, 0, by); g.addColorStop(0, '#0c3b66'); g.addColorStop(1, '#082a4a');
    ctx.fillStyle = g; ctx.fillRect(0, bh, W, by - bh);
    ctx.globalAlpha = 0.55; for (let i = -3; i <= 3; i++) PP.text('PEWPLAY OPEN', W / 2 + i * W / 4.2, (by + bh) / 2, Math.max(9, (by - bh) * 0.55), '#cfe6ff', 'center', 900); ctx.globalAlpha = 1;
    // superficie esterna (verde) e campo (blu), con texture
    quad(ctx, [-60, 0, -4], [60, 0, -4], [60, 0, L + 6.4], [-60, 0, L + 6.4], '#2f7a52', 'grain'); { const q = proj(0, 0, -4); ctx.fillStyle = '#2f7a52'; ctx.fillRect(0, q.y - 1, geo.W, geo.H - q.y + 1); }
    quad(ctx, [-DX - 0.3, 0, -0.3], [DX + 0.3, 0, -0.3], [DX + 0.3, 0, L + 0.3], [-DX - 0.3, 0, L + 0.3], '#2a5a9a', 'grain');
    // luce del sole sul campo
    const c0 = proj(0, 0, NET); const lg = ctx.createRadialGradient(c0.x, c0.y, 0, c0.x, c0.y, W * 0.7); lg.addColorStop(0, 'rgba(255,255,255,.08)'); lg.addColorStop(1, 'rgba(0,0,0,.18)'); ctx.fillStyle = lg; ctx.fillRect(0, bh, W, H - bh);
    // linee
    ctx.strokeStyle = 'rgba(255,255,255,.92)';
    const line = (x0, z0, x1, z1, w = 0.05) => { const a = proj(x0, 0, z0), b = proj(x1, 0, z1); ctx.lineWidth = Math.max(1, w * (a.s + b.s) / 2); ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); };
    line(-DX, 0, DX, 0, 0.08); line(-DX, L, DX, L, 0.08); line(-DX, 0, -DX, L); line(DX, 0, DX, L); line(-HX, 0, -HX, L); line(HX, 0, HX, L);
    line(-HX, NET - SVC, HX, NET - SVC); line(-HX, NET + SVC, HX, NET + SVC); line(0, NET - SVC, 0, NET + SVC); line(0, 0, 0, 0.15); line(0, L, 0, L - 0.15);
  }
  function quad(ctx, a, b, c, d, col, tex) {
    const p = [a, b, c, d].map(v => proj(...v));
    ctx.beginPath(); p.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y))); ctx.closePath();
    ctx.fillStyle = col; ctx.fill();
    if (tex) { ctx.save(); ctx.clip(); ctx.fillStyle = A.pat(ctx, tex, { color: col, scale: 0.6 }); ctx.globalAlpha = 0.6; ctx.fillRect(0, 0, geo.W, geo.H); ctx.restore(); }
  }
  function net(ctx) {
    const l = proj(-DX - 0.9, 0, NET), r = proj(DX + 0.9, 0, NET), lt = proj(-DX - 0.9, 1.07, NET), rt = proj(DX + 0.9, 1.07, NET), ct = proj(0, NH, NET);
    ctx.save(); ctx.beginPath(); ctx.moveTo(l.x, l.y); ctx.lineTo(lt.x, lt.y); ctx.quadraticCurveTo(ct.x, ct.y + (ct.y - (lt.y + rt.y) / 2) * 0.6, rt.x, rt.y); ctx.lineTo(r.x, r.y); ctx.closePath();
    ctx.fillStyle = 'rgba(10,14,20,.35)'; ctx.fill(); ctx.clip();
    ctx.strokeStyle = 'rgba(20,24,30,.55)'; ctx.lineWidth = 1;
    const s = l.s, step = Math.max(3, 0.08 * s);
    for (let x = l.x; x < r.x; x += step) { ctx.beginPath(); ctx.moveTo(x, lt.y - 20); ctx.lineTo(x, l.y); ctx.stroke(); }
    for (let y = lt.y - 20; y < l.y; y += step) { ctx.beginPath(); ctx.moveTo(l.x, y); ctx.lineTo(r.x, y); ctx.stroke(); }
    ctx.restore();
    ctx.strokeStyle = '#f4f4f2'; ctx.lineWidth = Math.max(2, 0.06 * s); ctx.beginPath(); ctx.moveTo(lt.x, lt.y); ctx.quadraticCurveTo(ct.x, ct.y + (ct.y - (lt.y + rt.y) / 2) * 0.6, rt.x, rt.y); ctx.stroke();
    for (const [p, q] of [[l, lt], [r, rt]]) { ctx.fillStyle = '#1e2a22'; ctx.fillRect(p.x - 0.05 * s, q.y, 0.1 * s, p.y - q.y); }
  }
  function player(ctx, p, shirt, shorts, back) {
    const g = proj(p.x, 0, p.z), s = g.s, h = 1.85 * s;
    A.shadow(ctx, g.x, g.y, 0.45 * s, 0.13 * s, 0.4);
    const run = Math.sin(p.run * 3), sw = p.swing;
    const skin = back ? '#c98d64' : '#b97a52';
    ctx.save(); ctx.translate(g.x, g.y);
    // gambe
    ctx.fillStyle = skin;
    for (const sd of [-1, 1]) { ctx.save(); ctx.translate(sd * 0.1 * s, -0.95 * s); ctx.rotate(run * 0.35 * sd); ctx.fillRect(-0.055 * s, 0, 0.11 * s, 0.9 * s); ctx.fillStyle = '#f4f4f4'; ctx.fillRect(-0.075 * s, 0.82 * s, 0.15 * s, 0.11 * s); ctx.restore(); }
    // pantaloncini e maglia
    ctx.fillStyle = shorts; ctx.beginPath(); ctx.roundRect(-0.19 * s, -1.08 * s, 0.38 * s, 0.26 * s, 0.04 * s); ctx.fill();
    const tg = ctx.createLinearGradient(-0.22 * s, 0, 0.22 * s, 0); tg.addColorStop(0, A.shade(shirt, -0.2)); tg.addColorStop(0.5, A.shade(shirt, 0.1)); tg.addColorStop(1, A.shade(shirt, -0.3));
    ctx.fillStyle = tg; ctx.beginPath(); ctx.moveTo(-0.2 * s, -1.05 * s); ctx.lineTo(-0.23 * s, -1.5 * s); ctx.quadraticCurveTo(0, -1.6 * s, 0.23 * s, -1.5 * s); ctx.lineTo(0.2 * s, -1.05 * s); ctx.closePath(); ctx.fill();
    // testa
    ctx.fillStyle = skin; ctx.beginPath(); ctx.arc(0, -1.68 * s, 0.11 * s, 0, 7); ctx.fill();
    ctx.fillStyle = back ? '#3a2616' : '#1a1410'; ctx.beginPath(); ctx.arc(0, -1.7 * s, 0.11 * s, Math.PI * (back ? 0.85 : 1.05), Math.PI * (back ? 2.15 : 1.95)); ctx.fill();
    ctx.fillStyle = '#ffffff'; ctx.fillRect(-0.11 * s, -1.73 * s, 0.22 * s, 0.03 * s); // fascia
    // braccio con racchetta: oscilla durante il colpo
    const ang = -0.6 + Math.sin(sw * Math.PI) * 2.4 * (p.vx >= 0 ? 1 : 1);
    ctx.save(); ctx.translate(0.2 * s, -1.45 * s); ctx.rotate(ang);
    ctx.fillStyle = skin; ctx.fillRect(-0.04 * s, 0, 0.08 * s, 0.55 * s);
    ctx.fillStyle = '#222'; ctx.fillRect(-0.02 * s, 0.5 * s, 0.04 * s, 0.25 * s);
    ctx.strokeStyle = '#d8d8d8'; ctx.lineWidth = Math.max(1.5, 0.03 * s); ctx.beginPath(); ctx.ellipse(0, 0.92 * s, 0.13 * s, 0.17 * s, 0, 0, 7); ctx.stroke();
    ctx.strokeStyle = 'rgba(230,230,230,.4)'; ctx.lineWidth = 1; for (let i = -2; i <= 2; i++) { ctx.beginPath(); ctx.moveTo(i * 0.05 * s, 0.77 * s); ctx.lineTo(i * 0.05 * s, 1.07 * s); ctx.stroke(); ctx.beginPath(); ctx.moveTo(-0.12 * s, 0.92 * s + i * 0.06 * s); ctx.lineTo(0.12 * s, 0.92 * s + i * 0.06 * s); ctx.stroke(); }
    ctx.restore();
    // altro braccio
    ctx.save(); ctx.translate(-0.2 * s, -1.45 * s); ctx.rotate(0.3 - run * 0.2); ctx.fillStyle = skin; ctx.fillRect(-0.04 * s, 0, 0.08 * s, 0.5 * s); ctx.restore();
    ctx.restore();
    void h;
  }
  function ball(ctx) {
    const b = G.ball; if (!b) return;
    const sh = proj(b.x, 0, b.z); A.shadow(ctx, sh.x, sh.y, 0.08 * sh.s + 1, 0.03 * sh.s + 1, 0.45);
    G.trail.forEach((t, i) => { const q = proj(t.x, t.y, t.z); ctx.globalAlpha = i / G.trail.length * 0.3; ctx.fillStyle = '#e8ff8a'; ctx.beginPath(); ctx.arc(q.x, q.y, Math.max(1.5, 0.033 * q.s), 0, 7); ctx.fill(); });
    ctx.globalAlpha = 1;
    const q = proj(b.x, b.y, b.z), r = Math.max(2.5, 0.05 * q.s);
    A.ball(ctx, q.x, q.y, r, '#d4ef3a', { light: 0.4 });
  }
  function scoreboard(ctx) {
    const pt = pointText(), x = 12, y = 10, w = 210, rh = 24;
    ctx.fillStyle = 'rgba(8,18,32,.88)'; ctx.beginPath(); ctx.roundRect(x, y, w, rh * 2 + 6, 8); ctx.fill();
    ['YOU', 'CPU'].forEach((n, i) => {
      const yy = y + 3 + rh * i + rh / 2;
      if (G.server === i) { ctx.fillStyle = '#d4ef3a'; ctx.beginPath(); ctx.arc(x + 12, yy, 4, 0, 7); ctx.fill(); }
      PP.text(n, x + 24, yy, 13, '#fff', 'left', 850);
      PP.text(`${G.games[i]}`, x + w - 62, yy, 15, '#fff', 'center', 900);
      ctx.fillStyle = i === 0 ? '#2a5a9a' : '#5a2a3a'; ctx.fillRect(x + w - 44, yy - rh / 2 + 2, 40, rh - 4);
      PP.text(pt[i], x + w - 24, yy, 14, '#d4ef3a', 'center', 900);
    });
    if (G.tiebreak) PP.text('TIEBREAK', x + w / 2, y + rh * 2 + 16, 10, '#d4ef3a', 'center', 900);
  }
  function draw(ctx, W, H) {
    if (!G) prep();
    layout(); stadium(ctx);
    for (const m of G.marks) { const q = proj(m.x, 0, m.z); ctx.fillStyle = 'rgba(255,255,255,.25)'; ctx.beginPath(); ctx.ellipse(q.x, q.y, 0.06 * q.s, 0.025 * q.s, 0, 0, 7); ctx.fill(); }
    const b = G.ball, bz = b ? b.z : NET;
    // ordine di disegno: lontano → vicino
    player(ctx, G.cpu, '#c23a3a', '#1a1a1a', false);
    if (b && bz > NET) ball(ctx);
    net(ctx);
    if (b && bz <= NET && bz > G.me.z) ball(ctx);
    player(ctx, G.me, '#f4f4f4', '#1f3f7a', true);
    if (b && bz <= G.me.z) ball(ctx);
    if (G.state === 'serve' && !G.ball) {
      const p = G.server === 0 ? G.me : G.cpu, q = proj(p.x + 0.25, 1.6 + Math.abs(Math.sin(G.serveT * 3)) * 0.6, p.z);
      A.ball(ctx, q.x, q.y, Math.max(2.5, 0.05 * q.s), '#d4ef3a', { light: 0.4 });
    }
    scoreboard(ctx);
    PP.drawFx();
    if (G.msgT > 0) { ctx.globalAlpha = clamp(G.msgT * 2, 0, 1); const y = H * 0.3; A.panel(ctx, W / 2 - 170, y - 24, 340, 48, 12, '#0b1626', { depth: 3 }); PP.text(G.msg, W / 2, y, 19, G.msgCol, 'center', 850); ctx.globalAlpha = 1; }
    if (G.state === 'serve' && G.server === 0 && !auto && PP.state === 'playing' && !frozen) PP.text('Tap to serve', W / 2, H - 22, 15, '#fff', 'center', 850);
    else if (G.games[0] + G.games[1] === 0 && G.pts[0] + G.pts[1] === 0 && G.state === 'play' && !auto) PP.text('Drag to move · the ball goes the way you are moving', W / 2, H - 22, 13, 'rgba(255,255,255,.85)', 'center', 750);
  }

  // ── INPUT ───────────────────────────────────────
  function toCourtX(px) { const q = proj(0, 0, G.me.z); return (px - geo.cx) / q.s; }
  function pointerDown(p) { if (!G || frozen) return; if (G.state === 'serve' && G.server === 0 && !auto) { serve(0); return; } G.dragging = true; G.me.tx = toCourtX(p.x); }
  function pointerMove(p) { if (G && G.dragging) G.me.tx = toCourtX(p.x); }
  function pointerUp() { if (G) G.dragging = false; }
  function keyDown(code) {
    if (!G) return;
    if ((code === 'Space' || code === 'Enter') && G.state === 'serve' && G.server === 0) serve(0);
  }
  function keyPoll() {
    if (!G || auto) return;
    if (PP.keys.ArrowLeft || PP.keys.KeyA) G.me.tx = G.me.x - 1.2; else if (PP.keys.ArrowRight || PP.keys.KeyD) G.me.tx = G.me.x + 1.2;
    else if (!G.dragging && (G.keyed)) G.me.tx = G.me.x;
    G.keyed = PP.keys.ArrowLeft || PP.keys.ArrowRight || PP.keys.KeyA || PP.keys.KeyD;
  }
  const _update = update;

  function demo(n) {
    start(); auto = true; frozen = false;
    if (n === 1) {
      G.games = [2, 1]; G.pts = [2, 1]; G.state = 'play'; G.server = 0; G.rally = 4;
      G.me.x = -1.2; G.cpu.x = 1.6;
      launch({ x: 1.4, y: 1, z: L - 0.6 }, -1.6, 4, 1.05, 1); G.rally = 5;
      for (let i = 0; i < 30; i++) ballStep(1 / 60, false);
      frozen = true;
    } else if (n === 2) {
      G.games = [3, 3]; G.pts = [3, 3]; G.server = 1; resetPoint(); G.serveT = 0.2; frozen = true;
      G.marks = [{ x: 1.9, z: 6.2, t: 1 }];
    } else if (n === 3) {
      G.games = [4, 2]; G.pts = [3, 1]; G.state = 'play'; G.server = 0; G.me.x = 2.4; G.cpu.x = -2.5; G.me.swing = 0.45;
      launch({ x: 2.2, y: 1.1, z: 0.4 }, 3.6, L - 2, 0.95, 0);
      for (let i = 0; i < 26; i++) ballStep(1 / 60, false);
      say('40–15', '#c8f04a', 99); frozen = true;
    }
  }

  function icon(c, S) {
    const saved = geo, g2 = G;
    c.fillStyle = '#2a5a9a'; c.fillRect(0, 0, S, S); c.fillStyle = A.pat(c, 'grain', { color: '#2a5a9a', scale: 0.6 }); c.fillRect(0, 0, S, S);
    c.strokeStyle = '#fff'; c.lineWidth = S * 0.03; c.beginPath(); c.moveTo(0, S * 0.8); c.lineTo(S, S * 0.8); c.moveTo(S * 0.5, S * 0.8); c.lineTo(S * 0.5, S); c.stroke();
    A.shadow(c, S * 0.58, S * 0.86, S * 0.2, S * 0.05, 0.45);
    A.ball(c, S * 0.5, S * 0.45, S * 0.3, '#d4ef3a', { light: 0.45 });
    c.strokeStyle = 'rgba(255,255,255,.9)'; c.lineWidth = S * 0.035; c.beginPath(); c.arc(S * 0.15, S * 0.45, S * 0.3, -0.9, 0.9); c.stroke(); c.beginPath(); c.arc(S * 0.85, S * 0.45, S * 0.3, Math.PI - 0.9, Math.PI + 0.9); c.stroke();
    geo = saved; G = g2;
  }

  PP.run({
    id: GAME_ID,
    title: 'Tennis',
    intro: 'Rally from the baseline against a CPU opponent under the stadium lights.\nDrag to run: your shot goes the way you are moving.',
    stats: () => [{ label: 'Wins', value: store.get('wins', 0), hi: true }, { label: 'Longest rally', value: store.get('rally', 0) }, { label: 'Matches', value: store.get('played', 0) }],
    choices: () => [
      { label: 'Match', style: 'cards', value: setIdx, onChange: i => { setIdx = i; PP.showMain(); },
        options: [{ label: 'Quick', desc: 'First to 2 games' }, { label: 'Short set', desc: 'First to 4 games, win by two' }, { label: 'Full set', desc: 'Six games with a tiebreak' }] },
      { label: 'Opponent', options: LEVELS.map(l => l.label), value: level, onChange: i => { level = i; PP.showMain(); }, descs: ['Slow and makes errors', 'A steady club player', 'Fast, deep and accurate'] },
    ],
    playLabel: 'Play',
    pauseText: () => `Games ${G.games[0]}–${G.games[1]} · ${callText()}`,
    init() { setIdx = store.get('set', 0); level = store.get('level', 1); },
    start() { auto = false; frozen = false; store.set('set', setIdx); store.set('level', level); start(); },
    update(dt) { keyPoll(); _update(dt); }, draw, pointerDown, pointerMove, pointerUp, keyDown, demo, icon,
  });
})();
