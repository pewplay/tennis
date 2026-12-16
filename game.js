/* Tennis by PewPlay — original PewPlay game, revised.
 * Mechanics kept from the original: stadium hard court seen from behind
 * your player, real 3D ball with shadow/net tape/bounce marks, drag to
 * run along the baseline, automatic swing when the ball is in reach and
 * the shot goes the way you are moving (stand still for a safe shot to
 * the middle), tap to serve into the diagonal box, real scoring
 * (15-30-40, deuce, advantage, tiebreak), Quick/Short/Full matches,
 * Easy/Medium/Hard computer (same speeds, errors and pace), old save
 * keys (set/level/played/wins/rally/muted under "tennis:").
 * Added: common pp-start/pp-panel shell, light/dark themes, 2 players
 * on one screen (Player 1 low, Player 2 high) and Online quick matches.
 * Zero-bar HUD in hard-court colours: mode panel top-left, big
 * games/points scoreboard top-centre (ball dot = server), red
 * fullscreen top-right, mini ping bottom-left online only. Touch:
 * floating horizontal joystick to run + round SERVE button on your
 * serve, ghost-faint at rest; no HIT button, the swing is automatic.
 * Mouse drag and keyboard keep the original run/serve inputs. In 2-player
 * and online games the first server swaps on a rematch; wins/played/
 * rally records still count vs Computer only, as before.
 *
 * Online is real time and follows the latency rule
 * (multiplayer/README.md): the host runs the authoritative fixed-step
 * simulation (120 steps/s) and streams state through pewplay-net.js
 * (60/s direct, 30/s relay) with the true message age. Each player
 * sees the court from behind their own baseline (the guest view is
 * mirrored). Your own player answers in the same frame as the input:
 * the host moves it directly, the guest predicts it locally with the
 * same run physics (including the run-to-the-ball assist when you are
 * not dragging) and predicts its serve at once (reliable event,
 * payload with k: type); the host state then reconciles the prediction
 * (small errors glide out over 80 ms, big ones snap). The ball is
 * predicted locally with the same flight/bounce physics, advanced by
 * the true age of the host message; the rival is drawn extrapolated
 * by velocity x message age (cap 100 ms). No fixed-constant chases
 * anywhere. Probes p0/p1/ball report player and ball positions in
 * court metres (x, z) on both screens for lag-test.cjs; there is no
 * pointer-follow piece (dragging sets a run target at the original
 * 7.2 m/s), so no meScreen probe: the same-frame answer is measured
 * in the headless tests.
 */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var HX = 4.115, DX = 5.485, L = 23.77, NET = L / 2, NH = 0.914, SVC = 6.40, GRAV = 9.8;
  var STEP = 1 / 120;
  var SETS = [{ label: 'Quick', games: 2 }, { label: 'Short set', games: 4 }, { label: 'Full set', games: 6 }];
  var LEVELS = [
    { label: 'Easy', speed: 4.6, err: 0.16, pace: 0.85 },
    { label: 'Medium', speed: 5.6, err: 0.09, pace: 1 },
    { label: 'Hard', speed: 6.6, err: 0.04, pace: 1.12 }
  ];
  var GLYPH = ['●', '■']; // round badge / square badge, never colour alone

  /* storage: old keys, same formats */
  var store = {
    get: function (k, fb) {
      try { var v = localStorage.getItem('tennis:' + k); return v === null ? fb : JSON.parse(v); }
      catch (e) { return fb; }
    },
    set: function (k, v) { try { localStorage.setItem('tennis:' + k, JSON.stringify(v)); } catch (e) {} }
  };
  var setIdx = Math.min(2, Math.max(0, store.get('set', 0) | 0));
  var level = Math.min(2, Math.max(0, store.get('level', 1) | 0));
  var muted = !!store.get('muted', false);
  var reduced = false;
  try { reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) {}

  /* audio: tiny WebAudio bleeps and noise, from code */
  var AC = null;
  function audio() {
    if (muted || mode === 'sim') return null;
    try {
      AC = AC || new (window.AudioContext || window.webkitAudioContext)();
      if (AC.state === 'suspended') AC.resume();
      return AC;
    } catch (e) { return null; }
  }
  function beep(freq, dur, type, vol, slide) {
    var ac = audio(); if (!ac) return;
    var o = ac.createOscillator(), g = ac.createGain(), t = ac.currentTime;
    o.type = type || 'square'; o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, slide), t + dur);
    g.gain.setValueAtTime(vol || 0.05, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(ac.destination); o.start(t); o.stop(t + dur);
  }
  function noise(dur, vol, freq) {
    var ac = audio(); if (!ac) return;
    var n = Math.max(1, Math.floor(ac.sampleRate * dur));
    var buf = ac.createBuffer(1, n, ac.sampleRate), d = buf.getChannelData(0);
    for (var i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n);
    var src = ac.createBufferSource(); src.buffer = buf;
    var f = ac.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = freq || 900;
    var g = ac.createGain(); g.gain.value = vol || 0.12;
    src.connect(f); f.connect(g); g.connect(ac.destination); src.start();
  }
  function sndHit() { noise(0.05, 0.12, 2500); beep(520, 0.03, 'square', 0.05); }
  function sndServe() { noise(0.06, 0.2, 1800); }
  function sndBounce() { beep(180, 0.03, 'sine', 0.12); }
  function sndNet() { noise(0.15, 0.08, 300); }
  function sndPoint(won) { if (won) beep(880, 0.12, 'triangle', 0.12); else beep(260, 0.15, 'sawtooth', 0.06); }
  function sndEnd(won) {
    if (won) { beep(784, 0.16, 'triangle', 0.06); setTimeout(function () { beep(1047, 0.22, 'triangle', 0.06); }, 140); }
    else { beep(330, 0.16, 'triangle', 0.06); setTimeout(function () { beep(262, 0.22, 'triangle', 0.06); }, 140); }
  }

  /* rng: Math.random in play, seeded in calibration sims */
  var rng = Math.random;
  function seeded(seed) {
    var a = seed >>> 0;
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      var t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  function rand(a, b) { return a + rng() * (b - a); }
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function r3(v) { return Math.round(v * 1000) / 1000; }

  /* ---------- state ---------- */
  var mode = null;             // 'cpu' | 'duo' | 'online' | 'sim'
  var kinds = ['human', 'cpu'];
  var simLevels = [1, 1];
  var targetGames = 2, firstServer = 0, mid = 0;
  var G = null, geo = {}, acc = 0, paused = false, frozen = false;
  var inputs = [freshInput(), freshInput()];
  var drags = {};              // pointerId -> player index
  var keys = {};
  function freshInput() { return { tx: null, key: 0, drag: false }; }
  function isGuest() { return mode === 'online' && room && !room.isHost; }
  function myIdx() { return isGuest() ? 1 : 0; }
  function nearIdx() { return isGuest() ? 1 : 0; }
  function names() {
    if (mode === 'duo') return ['Player 1', 'Player 2'];
    if (mode === 'online') return isGuest() ? ['Rival', 'You'] : ['You', 'Rival'];
    return ['You', 'CPU'];
  }
  function shortNames() {
    if (mode === 'duo') return ['P1', 'P2'];
    if (mode === 'online') return isGuest() ? ['RIVAL', 'YOU'] : ['YOU', 'RIVAL'];
    return ['YOU', 'CPU'];
  }

  function newMatch(first) {
    firstServer = first || 0;
    G = {
      pts: [0, 0], games: [0, 0], server: firstServer, tiebreak: false,
      P: [
        { x: 0, z: -0.8, vx: 0, swing: 0, run: 0 },
        { x: 0, z: L + 0.8, vx: 0, swing: 0, run: 0 }
      ],
      ball: null, state: 'serve', lastHit: -1, bounces: 0, bounceSide: -1,
      msgKey: '', msgWhy: '', msgW: -1, msgT: 0,
      waitT: 0, rally: 0, longest: 0, aces: 0, trail: [], serveT: 0,
      over: false, marks: [], serveSide: 1, counted: false
    };
    inputs = [freshInput(), freshInput()];
    resetPoint();
  }
  function resetPoint() {
    var tot = G.pts[0] + G.pts[1], deuceSide = tot % 2 === 0 ? 1 : -1;
    G.P[0].x = G.server === 0 ? deuceSide * 0.8 : deuceSide * 2.2;
    G.P[1].x = G.server === 1 ? -deuceSide * 0.8 : -deuceSide * 2.2;
    G.P[0].vx = G.P[1].vx = 0;
    G.serveSide = deuceSide; G.ball = null; G.state = 'serve';
    G.bounces = 0; G.lastHit = -1; G.rally = 0; G.serveT = 0;
    G.trail = []; G.marks = [];
    inputs[0].tx = inputs[1].tx = null;
  }

  /* ---------- scoring (original rules) ---------- */
  var NAMES = ['0', '15', '30', '40'];
  function pointText() {
    var a = G.pts[0], b = G.pts[1];
    if (G.tiebreak) return [String(a), String(b)];
    if (a >= 3 && b >= 3) {
      if (a === b) return ['40', '40'];
      return a > b ? ['AD', '40'] : ['40', 'AD'];
    }
    return [NAMES[Math.min(3, a)], NAMES[Math.min(3, b)]];
  }
  function callText() {
    var a = G.pts[0], b = G.pts[1];
    if (G.tiebreak) return a + '–' + b;
    if (a >= 3 && b >= 3) return a === b ? 'Deuce' : 'Advantage ' + names()[a > b ? 0 : 1];
    var s = G.server;
    var ps = [NAMES[Math.min(3, G.pts[s])], NAMES[Math.min(3, G.pts[1 - s])]];
    return ps[0] === ps[1]
      ? (ps[0] === '0' ? 'Love' : ps[0]) + '-all'
      : (ps[0] === '0' ? 'Love' : ps[0]) + '–' + (ps[1] === '0' ? 'love' : ps[1]);
  }
  function msgText() {
    if (!G || G.msgT <= 0 || !G.msgKey) return '';
    var why = G.msgWhy ? G.msgWhy + ' · ' : '';
    if (G.msgKey === 'match') {
      return mode !== 'duo' && G.msgW === nearIdx() ? 'Game, set and match!' : names()[G.msgW] + ' wins the match';
    }
    if (G.msgKey === 'game') return why + 'Game ' + names()[G.msgW] + (G.tiebreak ? ' · Tiebreak' : '');
    return why + callText();
  }
  function winPoint(w, why) {
    G.state = 'dead'; G.waitT = 1.6;
    G.longest = Math.max(G.longest, G.rally);
    G.pts[w]++;
    var a = G.pts[0], b = G.pts[1], need = G.tiebreak ? 7 : 4;
    if (mode !== 'sim') sndPoint(mode === 'duo' ? true : w === nearIdx());
    G.msgWhy = why || ''; G.msgW = w;
    if ((a >= need || b >= need) && Math.abs(a - b) >= 2) {
      G.games[w]++; G.pts = [0, 0];
      var ga = G.games[0], gb = G.games[1];
      var done = G.tiebreak || ((ga >= targetGames || gb >= targetGames) && Math.abs(ga - gb) >= 2);
      G.tiebreak = false;
      if (done) { G.msgKey = 'match'; G.msgT = 2; G.over = true; G.waitT = 1.8; updateHud(); return; }
      if (ga === targetGames && gb === targetGames) G.tiebreak = true;
      G.server = 1 - G.server;
      G.msgKey = 'game'; G.msgT = 1.6;
    } else { G.msgKey = 'point'; G.msgT = 1.5; }
    updateHud();
  }
  function finish() {
    if (G.state === 'done') return;
    G.state = 'done';
    if (mode === 'sim') return;
    var w = G.games[0] > G.games[1] ? 0 : 1;
    var near = nearIdx(), wonNear = w === near;
    var rec = false, best = store.get('rally', 0);
    if (mode === 'cpu' && !G.counted) {
      G.counted = true;
      if (w === 0) store.set('wins', store.get('wins', 0) + 1);
      if (G.longest > best) { rec = true; store.set('rally', G.longest); }
    }
    sndEnd(mode === 'duo' ? true : wonNear);
    var title = mode === 'duo' ? names()[w] + ' wins the match!'
      : wonNear ? 'You win the match!' : names()[w] + ' takes the match';
    var text = 'Games ' + G.games[near] + '–' + G.games[1 - near] +
      ' · Longest rally ' + G.longest + ' shots' + (rec && best ? ' ★' : '') +
      ' · Aces ' + G.aces + '.';
    if (mode === 'online') {
      againMe = againPeer = false;
      showOverlay('Online match', title, text, 'Rematch', function () {
        againMe = true;
        ovPrimary.textContent = againPeer ? 'Starting…' : 'Waiting for rival…';
        if (net) net.event('again', { k: 'again' });
        if (room && room.isHost && againPeer) hostRematch();
      });
    } else {
      showOverlay(mode === 'duo' ? '2 players' : 'vs Computer · ' + LEVELS[level].label, title, text, 'Play again', function () {
        hideOverlay();
        startMatch(mode, mode === 'duo' ? 1 - firstServer : 0);
      });
    }
    updateRecord();
  }

  /* ---------- shots and ball physics (original numbers) ---------- */
  function launch(from, tx, tz, T, who) {
    var b = { x: from.x, y: from.y, z: from.z, vx: 0, vy: 0, vz: 0, serve: false };
    for (var k = 0; k < 12; k++) {
      b.vx = (tx - b.x) / T; b.vz = (tz - b.z) / T;
      b.vy = (0.033 - b.y + 0.5 * GRAV * T * T) / T;
      var tn = (NET - b.z) / b.vz;
      if (tn > 0 && tn < T) {
        var yn = b.y + b.vy * tn - 0.5 * GRAV * tn * tn;
        if (yn > NH + 0.25) break;
      } else break;
      T *= 1.08;
    }
    G.ball = b; G.lastHit = who; G.bounces = 0; G.rally++;
    if (mode !== 'sim') sndHit();
  }
  function cpuLevel(i) { return LEVELS[mode === 'sim' ? simLevels[i] : level]; }
  function serve(who) {
    var p = G.P[who], dir = who === 0 ? 1 : -1;
    var side = who === 0 ? G.serveSide : -G.serveSide;
    var tx = -side * rand(0.6, HX - 0.4);
    var tz = who === 0 ? NET + rand(3.5, SVC - 0.4) : NET - rand(3.5, SVC - 0.4);
    p.swing = 1;
    var T = kinds[who] === 'cpu' ? 0.75 / cpuLevel(who).pace : 0.72;
    launch({ x: p.x, y: 2.6, z: p.z + dir * 0.3 }, tx, tz, T, who);
    G.ball.serve = true; G.state = 'play';
    if (mode !== 'sim') sndServe();
  }
  function hit(who) {
    var p = G.P[who], b = G.ball, dir = who === 0 ? 1 : -1;
    var tx, tz, T;
    if (kinds[who] === 'human') {
      /* the shot goes the way you are moving; still = towards the middle */
      var lean = clamp(p.vx / 4, -1, 1), off = clamp((b.x - p.x) / 1.4, -1, 1);
      tx = clamp(lean * 3.4 - off * 1.2 + rand(-0.4, 0.4), -HX + 0.3, HX - 0.3);
      tz = dir > 0 ? L - rand(1.2, 4.5) : rand(1.2, 4.5);
      T = rand(0.95, 1.15) - Math.abs(lean) * 0.08;
    } else {
      var lv = cpuLevel(who);
      tx = rand(-HX + 0.4, HX - 0.4);
      tz = who === 1 ? rand(1.2, 5.5) : L - rand(1.2, 5);
      T = rand(1.0, 1.25) / lv.pace;
      if (rng() < lv.err) {
        if (rng() < 0.5) tx = Math.sign(tx || 1) * (HX + rand(0.3, 1.2));
        else tz = who === 1 ? -rand(0.3, 1.5) : L + rand(0.3, 1.5);
      }
    }
    p.swing = 1;
    launch({ x: b.x, y: Math.max(0.5, b.y), z: b.z + dir * 0.2 }, tx, tz, T, who);
  }
  function inCourt(x, z, serveCheck) {
    if (serveCheck) {
      var box = G.lastHit === 0 ? z > NET && z < NET + SVC : z < NET && z > NET - SVC;
      var side = G.lastHit === 0 ? -G.serveSide : G.serveSide;
      return box && Math.abs(x) <= HX + 0.03 && Math.sign(x || side) === side;
    }
    return Math.abs(x) <= HX + 0.03 && z >= -0.03 && z <= L + 0.03;
  }
  function ballIntegrate(b, dt) {
    b.vy -= GRAV * dt; b.x += b.vx * dt; b.y += b.vy * dt; b.z += b.vz * dt;
    b.vx *= 1 - 0.08 * dt; b.vz *= 1 - 0.08 * dt;
  }
  function ballStep(dt, dead) {
    var b = G.ball; if (!b) return;
    var prevZ = b.z;
    ballIntegrate(b, dt);
    if (!dead && (prevZ - NET) * (b.z - NET) <= 0 && prevZ !== b.z &&
        b.y < NH && Math.abs(b.x) < DX + 0.9) {
      b.z = NET - Math.sign(b.vz) * 0.05; b.vz *= -0.15; b.vx *= 0.3;
      if (mode !== 'sim') sndNet();
      winPoint(1 - G.lastHit, 'Net'); return;
    }
    if (b.y <= 0.033 && b.vy < 0) {
      b.y = 0.033; b.vy = -b.vy * 0.72; b.vx *= 0.85; b.vz *= 0.85;
      if (!dead) {
        if (mode !== 'sim') sndBounce();
        G.marks.push({ x: b.x, z: b.z, t: 1.2 });
        var side = b.z > NET ? 1 : 0;
        if (G.bounces === 0) {
          var ok = inCourt(b.x, b.z, b.serve) && side !== G.lastHit;
          if (!ok) { winPoint(1 - G.lastHit, 'Out'); return; }
          G.bounces = 1; G.bounceSide = side;
        } else {
          if (b.serve && G.rally === 1) {
            if (G.lastHit === 0) G.aces++;
            winPoint(G.lastHit, 'Ace!');
          } else winPoint(G.lastHit, '');
          return;
        }
      }
    }
    if (dead) return;
    G.trail.push({ x: b.x, y: b.y, z: b.z });
    if (G.trail.length > 14) G.trail.shift();
    for (var who = 0; who < 2; who++) {
      if (G.lastHit === who) continue;
      var p = G.P[who];
      var towards = who === 0 ? b.vz < 0 : b.vz > 0;
      var dz = who === 0 ? b.z - p.z : p.z - b.z;
      var canVolley = G.bounces === 1 || Math.abs(b.z - NET) > 3;
      if (towards && dz < 1.2 && dz > -0.6 && Math.abs(b.x - p.x) < 1.45 &&
          b.y < 2.7 && canVolley && !(b.serve && G.bounces === 0)) {
        hit(who); return;
      }
    }
    if (b.z < -6 || b.z > L + 6 || Math.abs(b.x) > 12) {
      winPoint(G.bounces ? G.lastHit : 1 - G.lastHit, G.bounces ? '' : 'Out');
    }
  }
  /* where the ball will be when it reaches player i's depth */
  function predictX(i) {
    var b = G.ball; if (!b) return null;
    var p = G.P[i];
    var s = { x: b.x, y: b.y, z: b.z, vx: b.vx, vy: b.vy, vz: b.vz };
    var bounced = G.bounces;
    for (var n = 0; n < 400; n++) {
      var h = 1 / 120;
      ballIntegrate(s, h);
      if (s.y <= 0.033 && s.vy < 0) { s.vy = -s.vy * 0.72; s.vx *= 0.85; s.vz *= 0.85; bounced++; }
      var dz = i === 0 ? s.z - p.z : p.z - s.z;
      if (dz < 0.6 && bounced >= 1) return s.x;
    }
    return s.x;
  }
  function moveTowards(p, tx, speed, dt) {
    var prev = p.x;
    p.x = clamp(p.x + clamp(tx - p.x, -speed * dt, speed * dt), -DX - 1.2, DX + 1.2);
    var inst = (p.x - prev) / Math.max(dt, 1e-3);
    p.vx += (inst - p.vx) * (1 - Math.exp(-dt * 30));
    p.run += Math.abs(p.x - prev) * 2;
  }
  function humanMove(i, dt) {
    var p = G.P[i], inp = inputs[i], tx;
    if (inp.key) tx = p.x + inp.key * 1.2;
    else if (!inp.drag && G.state === 'play' && G.ball && G.lastHit !== i) {
      var px = predictX(i);
      tx = px === null ? p.x : px + (i === 0 ? 0.3 : -0.3);
    } else tx = inp.tx == null ? p.x : inp.tx;
    moveTowards(p, tx, 7.2, dt);
  }
  function cpuMove(i, dt, idle) {
    var p = G.P[i], lv = cpuLevel(i), target = 0;
    if (!idle && G.ball && G.lastHit !== i && G.state === 'play') {
      var px = predictX(i);
      if (px !== null) target = px + (i === 1 ? -0.35 : 0.35);
    } else if (G.state === 'serve') target = p.x;
    var prev = p.x;
    p.x += clamp(target - p.x, -lv.speed * dt, lv.speed * dt);
    p.vx = (p.x - prev) / Math.max(dt, 1e-3);
    p.run += Math.abs(p.x - prev) * 2;
  }

  /* ---------- simulation step (fixed 120/s) ---------- */
  function step(dt) {
    if (!G) return;
    G.msgT = Math.max(0, G.msgT - dt);
    for (var i = 0; i < 2; i++) {
      G.P[i].swing = Math.max(0, G.P[i].swing - dt * 3.2);
    }
    G.marks = G.marks.filter(function (m) { return (m.t -= dt) > 0; });
    if (G.state === 'done') return;
    if (G.state === 'dead') {
      G.waitT -= dt;
      ballStep(dt, true);
      for (i = 0; i < 2; i++) {
        if (kinds[i] === 'cpu') cpuMove(i, dt, true); else humanMove(i, dt);
      }
      if (G.waitT <= 0) { if (G.over) finish(); else resetPoint(); }
      return;
    }
    for (i = 0; i < 2; i++) {
      if (kinds[i] === 'cpu') cpuMove(i, dt, false); else humanMove(i, dt);
    }
    if (G.state === 'serve') {
      G.serveT += dt;
      var sv = G.server;
      if (kinds[sv] === 'cpu') {
        if (G.serveT > (sv === 1 ? 0.4 : 0.8)) serve(sv);
      } else if (mode === 'online' && G.serveT > 10) {
        serve(sv); /* online only: no stalling forever on serve */
      }
      return;
    }
    ballStep(dt, false);
  }

  /* calibration: computer vs computer with the real brain/physics */
  function simMatch(l0, l1, seed) {
    var saved = {
      mode: mode, kinds: kinds, G: G, inputs: inputs, rng: rng,
      targetGames: targetGames, simLevels: simLevels, firstServer: firstServer
    };
    mode = 'sim'; kinds = ['cpu', 'cpu']; simLevels = [l0, l1];
    targetGames = SETS[0].games; rng = seeded(seed);
    newMatch(0);
    var t = 0;
    while (G.state !== 'done' && t < 900) { step(STEP); t += STEP; }
    var out = {
      winner: G.games[0] > G.games[1] ? 0 : 1,
      games: G.games.slice(), longest: G.longest, seconds: Math.round(t)
    };
    mode = saved.mode; kinds = saved.kinds; G = saved.G; inputs = saved.inputs;
    rng = saved.rng; targetGames = saved.targetGames;
    simLevels = saved.simLevels; firstServer = saved.firstServer;
    return out;
  }

  /* ---------- online ---------- */
  var room = null, net = null;
  var againMe = false, againPeer = false, waitShown = false;
  var auth0 = null;            // guest: last authoritative rival + arrival
  var corr = { x: 0, t: 0 };  // guest: own-player correction glide
  var guestInp = null;         // host: latest guest input sample
  var predSwingRally = -1;
  function hostState() {
    return {
      mid: mid, first: firstServer, ph: G.state,
      pts: G.pts.slice(), games: G.games.slice(), server: G.server,
      tb: G.tiebreak ? 1 : 0, serveSide: G.serveSide, over: G.over ? 1 : 0,
      lastHit: G.lastHit, bounces: G.bounces, rally: G.rally,
      longest: G.longest, aces: G.aces,
      msgKey: G.msgKey, msgWhy: G.msgWhy, msgW: G.msgW, msgT: r3(G.msgT),
      P: G.P.map(function (p) { return [r3(p.x), r3(p.vx), r3(p.swing), r3(p.run)]; }),
      ball: G.ball ? [r3(G.ball.x), r3(G.ball.y), r3(G.ball.z),
        r3(G.ball.vx), r3(G.ball.vy), r3(G.ball.vz), G.ball.serve ? 1 : 0] : null,
      marks: G.marks.map(function (m) { return [r3(m.x), r3(m.z)]; })
    };
  }
  function guestInputSample() {
    var inp = inputs[1];
    return { inp: { tx: inp.tx === null ? null : r3(inp.tx), key: inp.key, drag: inp.drag ? 1 : 0 } };
  }
  function ballVisualStep(dt) {
    var b = G.ball; if (!b) return;
    var prevZ = b.z;
    ballIntegrate(b, dt);
    if ((prevZ - NET) * (b.z - NET) <= 0 && prevZ !== b.z && b.y < NH && Math.abs(b.x) < DX + 0.9) {
      b.z = NET - Math.sign(b.vz) * 0.05; b.vz *= -0.15; b.vx *= 0.3;
    }
    if (b.y <= 0.033 && b.vy < 0) {
      b.y = 0.033; b.vy = -b.vy * 0.72; b.vx *= 0.85; b.vz *= 0.85;
    }
    G.trail.push({ x: b.x, y: b.y, z: b.z });
    if (G.trail.length > 14) G.trail.shift();
  }
  function guestApplyState(p, age) {
    if (!p || mode !== 'online' || !room || room.isHost || !p.P) return;
    if (waitShown) { waitShown = false; hideOverlay(); }
    if (p.mid !== mid) {
      mid = p.mid;
      startMatch('online', p.first || 0);
    }
    G.pts = p.pts.slice(); G.games = p.games.slice(); G.server = p.server;
    G.tiebreak = !!p.tb; G.serveSide = p.serveSide; G.over = !!p.over;
    G.lastHit = p.lastHit; G.bounces = p.bounces; G.rally = p.rally;
    G.longest = p.longest; G.aces = p.aces;
    G.msgKey = p.msgKey; G.msgWhy = p.msgWhy; G.msgW = p.msgW;
    G.msgT = Math.max(0, p.msgT - age / 1000);
    G.marks = (p.marks || []).map(function (m) { return { x: m[0], z: m[1], t: 1 }; });
    var ageS = Math.min(age, 250) / 1000;
    /* rival: authoritative + velocity, extrapolated when drawn */
    auth0 = { x: p.P[0][0], vx: p.P[0][1], at: performance.now() - age };
    G.P[0].vx = p.P[0][1]; G.P[0].swing = p.P[0][2]; G.P[0].run = p.P[0][3];
    /* my player: reconcile prediction with the authoritative position */
    var me = G.P[1];
    var ax = p.P[1][0] + p.P[1][1] * ageS;
    var err = Math.abs(ax - me.x);
    if (err > 0.6) { me.x = ax; corr = { x: 0, t: 0 }; }
    else if (err > 0.02) corr = { x: ax - me.x, t: 80 };
    me.run = p.P[1][3];
    if (p.P[1][2] > me.swing) me.swing = p.P[1][2];
    /* ball: authoritative, advanced by the true age, then predicted */
    if (p.ball) {
      G.ball = {
        x: p.ball[0], y: p.ball[1], z: p.ball[2],
        vx: p.ball[3], vy: p.ball[4], vz: p.ball[5], serve: !!p.ball[6]
      };
      G.trail = [];
      var adv = ageS;
      while (adv > 0) { var h = Math.min(adv, STEP); ballVisualStep(h); adv -= h; }
    } else if (p.ph === 'serve') {
      G.ball = null; G.trail = [];
    }
    if (p.ph === 'done') { if (G.state !== 'done') finish(); }
    else G.state = p.ph;
    updateHud();
  }
  function drawX(i) {
    var p = G.P[i];
    if (isGuest()) {
      if (i === 0 && auth0) {
        var ext = Math.min(100, Math.max(0, performance.now() - auth0.at)) / 1000;
        return auth0.x + auth0.vx * ext;
      }
      if (i === 1 && corr.t > 0) return p.x + corr.x * (corr.t / 80);
    }
    return p.x;
  }
  function guestStep(dt) {
    G.msgT = Math.max(0, G.msgT - dt);
    for (var i = 0; i < 2; i++) G.P[i].swing = Math.max(0, G.P[i].swing - dt * 3.2);
    G.marks = G.marks.filter(function (m) { return (m.t -= dt) > 0; });
    if (G.state === 'done') return;
    humanMove(1, dt); /* my player predicted with the same run physics */
    if (G.state === 'play' && G.ball) {
      ballVisualStep(dt);
      /* predicted swing when the ball reaches me (host arbitrates) */
      var b = G.ball, me = G.P[1];
      if (G.lastHit === 0 && predSwingRally !== G.rally && b.vz > 0 &&
          me.z - b.z < 1.2 && me.z - b.z > -0.6 && Math.abs(b.x - me.x) < 1.45 && b.y < 2.7) {
        me.swing = 1; predSwingRally = G.rally;
      }
    }
  }
  function serveTap(i) {
    if (!G || G.state !== 'serve' || G.server !== i || kinds[i] !== 'human') return;
    if (isGuest()) {
      if (i !== 1) return;
      serve(1); /* predicted at once; the host state reconciles the ball */
      if (net) net.event('serve', { k: 'serve', mid: mid });
    } else {
      serve(i);
    }
  }
  function onNetEvent(type, d) {
    if (mode !== 'online' || !room) return;
    if (type === 'serve' && room.isHost) {
      if (d && d.mid === mid && G.state === 'serve' && G.server === 1) serve(1);
    } else if (type === 'setup' && !room.isHost) {
      againMe = againPeer = false;
      mid = d.mid;
      startMatch('online', d.first || 0);
      hideOverlay();
    } else if (type === 'again') {
      againPeer = true;
      if (room.isHost && againMe) hostRematch();
      else if (G && G.state === 'done') ovPrimary.textContent = 'Rematch — rival is ready!';
    }
  }
  function hostRematch() {
    againMe = againPeer = false;
    mid++;
    hideOverlay();
    startMatch('online', 1 - firstServer);
    if (net) net.event('setup', { k: 'setup', mid: mid, first: firstServer });
  }
  function leaveOnline() {
    if (net) { try { net.destroy(); } catch (e) {} net = null; }
    if (room) { try { room.leave(); } catch (e) {} room = null; }
    guestInp = null; auth0 = null;
    $('ping').classList.add('hidden');
  }
  function startOnline(r) {
    room = r;
    againMe = againPeer = false; waitShown = false; guestInp = null; mid = 0;
    startMatch('online', 0);
    net = window.PewPlayNet.create(room, {
      getState: function () { return room.isHost ? hostState() : guestInputSample(); },
      onState: function (p, age) {
        if (room.isHost) {
          if (p && p.inp) {
            guestInp = p.inp;
            /* RTDB relay deletes tx:null (guest not dragging): absent -> null */
            inputs[1] = {
              tx: (typeof p.inp.tx === 'number' && isFinite(p.inp.tx)) ? p.inp.tx : null,
              key: p.inp.key | 0, drag: !!p.inp.drag
            };
          }
        } else guestApplyState(p, age);
      },
      onEvent: onNetEvent
    });
    net.probe('p0', function () { return [drawX(0), G.P[0].z]; });
    net.probe('p1', function () { return [drawX(1), G.P[1].z]; });
    net.probe('ball', function () {
      return G.ball ? [G.ball.x, G.ball.z] : [drawX(1), G.P[1].z];
    });
    room.on('player-left', function () {
      if (mode === 'online' && G && G.state !== 'done') {
        G.state = 'done';
        showOverlay('Online match', 'Your rival left', 'The match ended early. Head back and find a new rival!', 'Main menu', openMenu);
      }
    });
    room.on('closed', function () {
      if (mode === 'online' && G && G.state !== 'done') {
        G.state = 'done';
        showOverlay('Online match', 'Match closed', 'The host closed the match.', 'Main menu', openMenu);
      }
    });
    if (room.isHost) net.event('setup', { k: 'setup', mid: mid, first: firstServer });
  }

  /* ---------- drawing ---------- */
  var canvas = $('game'), ctx = canvas.getContext('2d');
  var W = 800, H = 500;
  function resize() {
    var r = canvas.getBoundingClientRect();
    if (r.width < 10) return;
    W = r.width; H = r.height;
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  window.addEventListener('resize', resize);
  function isDark() { return document.documentElement.dataset.theme === 'dark'; }
  function layout() {
    var port = H > W;
    /* higher camera than the old barred stage: the court fills the
       full-bleed screen instead of leaving a wall of crowd on top */
    var camZ = port ? -5 : -8, camH = port ? 8.5 : 5.6;
    var halfW = port ? HX - 0.2 : DX + 1.4, dNear = -1.2 - camZ;
    var f = (W / 2) / halfW * dNear;
    var span = camH * f * (1 / dNear - 1 / (L + 2 - camZ));
    if (span > H * 0.7) f *= H * 0.7 / span;
    var horizon = H * (port ? 0.9 : 0.94) - camH * f / dNear;
    geo = { camZ: camZ, camH: camH, f: f, horizon: horizon, cx: W / 2 };
  }
  function proj(x, y, z) {
    if (isGuest()) { x = -x; z = L - z; } /* guest sees own baseline near */
    var d = Math.max(0.5, z - geo.camZ), s = geo.f / d;
    return { x: geo.cx + x * s, y: geo.horizon + (geo.camH - y) * s, s: s };
  }
  function text(str, x, y, size, col, align, weight) {
    ctx.fillStyle = col;
    ctx.font = (weight || 800) + ' ' + size + 'px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
    ctx.textAlign = align || 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(str, x, y);
  }
  function shadow(x, y, rx, ry, alpha) {
    ctx.save(); ctx.globalAlpha = alpha; ctx.fillStyle = '#04101e';
    ctx.beginPath(); ctx.ellipse(x, y, rx, ry, 0, 0, 7); ctx.fill(); ctx.restore();
  }
  function shade(hex, amt) {
    var n = parseInt(hex.slice(1), 16);
    var r = clamp(((n >> 16) & 255) * (1 + amt), 0, 255) | 0;
    var g = clamp(((n >> 8) & 255) * (1 + amt), 0, 255) | 0;
    var b = clamp((n & 255) * (1 + amt), 0, 255) | 0;
    return 'rgb(' + r + ',' + g + ',' + b + ')';
  }
  function ballSprite(x, y, r) {
    var g = ctx.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.15, x, y, r);
    g.addColorStop(0, '#f4ffb0'); g.addColorStop(0.55, '#d4ef3a'); g.addColorStop(1, '#9db81e');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.lineWidth = Math.max(1, r * 0.16);
    ctx.beginPath(); ctx.arc(x - r * 1.25, y, r * 1.05, -0.85, 0.85); ctx.stroke();
    ctx.beginPath(); ctx.arc(x + r * 1.25, y, r * 1.05, Math.PI - 0.85, Math.PI + 0.85); ctx.stroke();
  }
  var crowdCache = { key: '', cv: null };
  function crowd(h) {
    var dark = isDark();
    var key = Math.round(W) + 'x' + Math.round(h) + (dark ? 'd' : 'l');
    if (crowdCache.key !== key) {
      var cv = document.createElement('canvas');
      cv.width = Math.max(2, Math.round(W)); cv.height = Math.max(2, Math.round(h));
      var c = cv.getContext('2d');
      var g = c.createLinearGradient(0, 0, 0, h);
      if (dark) { g.addColorStop(0, '#0a1422'); g.addColorStop(1, '#1d2b40'); }
      else { g.addColorStop(0, '#9fc2e4'); g.addColorStop(1, '#6f9cc4'); }
      c.fillStyle = g; c.fillRect(0, 0, cv.width, h);
      var a = 4;
      var rngC = function () { a = a * 16807 % 2147483647; return a / 2147483647; };
      var cols = ['#e8e1d0', '#c94a3a', '#2f6fb5', '#f2c94c', '#3b3b3b', '#8a5a3a', '#ffffff', '#5a8a4a'];
      for (var y = h * 0.12; y < h - 6; y += 5) {
        for (var x = 0; x < cv.width; x += 4) {
          if (rngC() < 0.12) continue;
          c.fillStyle = cols[Math.floor(rngC() * cols.length)];
          c.globalAlpha = (dark ? 0.35 : 0.2) + (y / h) * (dark ? 0.5 : 0.32);
          c.fillRect(x + rngC() * 2, y + rngC() * 2, 2.4, 3);
        }
      }
      /* stadium structure over the crowd: roof fascia, tier bands, aisles */
      c.globalAlpha = 1;
      c.fillStyle = dark ? '#0c2c4e' : '#155a96';
      c.fillRect(0, 0, cv.width, Math.max(8, h * 0.045));
      c.fillStyle = dark ? 'rgba(212,239,58,.85)' : 'rgba(255,255,255,.9)';
      c.fillRect(0, Math.max(8, h * 0.045), cv.width, 3);
      c.fillStyle = dark ? 'rgba(8,20,36,.55)' : 'rgba(21,60,100,.4)';
      [0.38, 0.68].forEach(function (t) { c.fillRect(0, h * t, cv.width, Math.max(5, h * 0.03)); });
      c.fillStyle = dark ? 'rgba(8,20,36,.45)' : 'rgba(21,60,100,.32)';
      for (var ax = cv.width / 8; ax < cv.width; ax += cv.width / 8) {
        c.beginPath();
        c.moveTo(ax - 4, h * 0.06); c.lineTo(ax + 4, h * 0.06);
        c.lineTo(ax + 11, h); c.lineTo(ax - 11, h);
        c.closePath(); c.fill();
      }
      crowdCache = { key: key, cv: cv };
    }
    ctx.drawImage(crowdCache.cv, 0, 0, W, h);
  }
  function quad(a, b, c, d, col) {
    var p = [a, b, c, d].map(function (v) { return proj(v[0], v[1], v[2]); });
    ctx.beginPath();
    p.forEach(function (q, i) { if (i) ctx.lineTo(q.x, q.y); else ctx.moveTo(q.x, q.y); });
    ctx.closePath(); ctx.fillStyle = col; ctx.fill();
  }
  function stadium() {
    var dark = isDark();
    crowd(Math.max(40, proj(0, 0, L + 6).y + 10));
    var by = proj(0, 0, L + 6.4).y, bh = proj(0, 1.0, L + 6.4).y;
    var g = ctx.createLinearGradient(0, bh, 0, by);
    g.addColorStop(0, dark ? '#0c3b66' : '#155a96'); g.addColorStop(1, dark ? '#082a4a' : '#0e4472');
    ctx.fillStyle = g; ctx.fillRect(0, bh, W, by - bh);
    ctx.globalAlpha = 0.55;
    for (var i = -3; i <= 3; i++) {
      text('PEWPLAY OPEN', W / 2 + i * W / 4.2, (by + bh) / 2, Math.max(9, (by - bh) * 0.55), '#cfe6ff', 'center', 900);
    }
    ctx.globalAlpha = 1;
    var surround = dark ? '#2f7a52' : '#3d995f';
    var court = dark ? '#2a5a9a' : '#3570b8';
    quad([-60, 0, -4], [60, 0, -4], [60, 0, L + 6.4], [-60, 0, L + 6.4], surround);
    var q = proj(0, 0, -4);
    ctx.fillStyle = surround; ctx.fillRect(0, q.y - 1, W, H - q.y + 1);
    quad([-DX - 0.3, 0, -0.3], [DX + 0.3, 0, -0.3], [DX + 0.3, 0, L + 0.3], [-DX - 0.3, 0, L + 0.3], court);
    var c0 = proj(0, 0, NET);
    var lg = ctx.createRadialGradient(c0.x, c0.y, 0, c0.x, c0.y, W * 0.7);
    lg.addColorStop(0, 'rgba(255,255,255,.08)'); lg.addColorStop(1, 'rgba(0,0,0,.18)');
    ctx.fillStyle = lg; ctx.fillRect(0, bh, W, H - bh);
    ctx.strokeStyle = 'rgba(255,255,255,.92)';
    var line = function (x0, z0, x1, z1, w) {
      var a2 = proj(x0, 0, z0), b2 = proj(x1, 0, z1);
      ctx.lineWidth = Math.max(1, (w || 0.05) * (a2.s + b2.s) / 2);
      ctx.beginPath(); ctx.moveTo(a2.x, a2.y); ctx.lineTo(b2.x, b2.y); ctx.stroke();
    };
    line(-DX, 0, DX, 0, 0.08); line(-DX, L, DX, L, 0.08);
    line(-DX, 0, -DX, L); line(DX, 0, DX, L);
    line(-HX, 0, -HX, L); line(HX, 0, HX, L);
    line(-HX, NET - SVC, HX, NET - SVC); line(-HX, NET + SVC, HX, NET + SVC);
    line(0, NET - SVC, 0, NET + SVC);
    line(0, 0, 0, 0.15); line(0, L, 0, L - 0.15);
  }
  function netDraw() {
    var l = proj(-DX - 0.9, 0, NET), r = proj(DX + 0.9, 0, NET);
    var lt = proj(-DX - 0.9, 1.07, NET), rt = proj(DX + 0.9, 1.07, NET);
    var ct = proj(0, NH, NET);
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(l.x, l.y); ctx.lineTo(lt.x, lt.y);
    ctx.quadraticCurveTo(ct.x, ct.y + (ct.y - (lt.y + rt.y) / 2) * 0.6, rt.x, rt.y);
    ctx.lineTo(r.x, r.y); ctx.closePath();
    ctx.fillStyle = 'rgba(10,14,20,.35)'; ctx.fill(); ctx.clip();
    ctx.strokeStyle = 'rgba(20,24,30,.55)'; ctx.lineWidth = 1;
    var s = l.s, step = Math.max(3, 0.08 * s), x, y;
    for (x = l.x; x < r.x; x += step) { ctx.beginPath(); ctx.moveTo(x, lt.y - 20); ctx.lineTo(x, l.y); ctx.stroke(); }
    for (y = lt.y - 20; y < l.y; y += step) { ctx.beginPath(); ctx.moveTo(l.x, y); ctx.lineTo(r.x, y); ctx.stroke(); }
    ctx.restore();
    ctx.strokeStyle = '#f4f4f2'; ctx.lineWidth = Math.max(2, 0.06 * s);
    ctx.beginPath(); ctx.moveTo(lt.x, lt.y);
    ctx.quadraticCurveTo(ct.x, ct.y + (ct.y - (lt.y + rt.y) / 2) * 0.6, rt.x, rt.y);
    ctx.stroke();
    [[l, lt], [r, rt]].forEach(function (pr) {
      ctx.fillStyle = '#1e2a22';
      ctx.fillRect(pr[0].x - 0.05 * s, pr[1].y, 0.1 * s, pr[0].y - pr[1].y);
    });
  }
  function playerDraw(i) {
    var p = G.P[i], near = i === nearIdx();
    var shirt = i === 0 ? '#f4f4f4' : '#c23a3a';
    var shorts = i === 0 ? '#1f3f7a' : '#1a1a1a';
    var g = proj(drawX(i), 0, p.z), s = g.s;
    shadow(g.x, g.y, 0.45 * s, 0.13 * s, 0.4);
    var run = Math.sin(p.run * 3), sw = p.swing;
    var skin = near ? '#c98d64' : '#b97a52';
    ctx.save(); ctx.translate(g.x, g.y);
    ctx.fillStyle = skin;
    [-1, 1].forEach(function (sd) {
      ctx.save(); ctx.translate(sd * 0.1 * s, -0.95 * s); ctx.rotate(run * 0.35 * sd);
      ctx.fillRect(-0.055 * s, 0, 0.11 * s, 0.9 * s);
      ctx.fillStyle = '#f4f4f4'; ctx.fillRect(-0.075 * s, 0.82 * s, 0.15 * s, 0.11 * s);
      ctx.restore(); ctx.fillStyle = skin;
    });
    ctx.fillStyle = shorts;
    ctx.beginPath(); ctx.roundRect(-0.19 * s, -1.08 * s, 0.38 * s, 0.26 * s, 0.04 * s); ctx.fill();
    var tg = ctx.createLinearGradient(-0.22 * s, 0, 0.22 * s, 0);
    tg.addColorStop(0, shade(shirt, -0.2)); tg.addColorStop(0.5, shade(shirt, 0.1)); tg.addColorStop(1, shade(shirt, -0.3));
    ctx.fillStyle = tg;
    ctx.beginPath();
    ctx.moveTo(-0.2 * s, -1.05 * s); ctx.lineTo(-0.23 * s, -1.5 * s);
    ctx.quadraticCurveTo(0, -1.6 * s, 0.23 * s, -1.5 * s);
    ctx.lineTo(0.2 * s, -1.05 * s); ctx.closePath(); ctx.fill();
    /* badge shape on the shirt: round / square, never colour alone */
    ctx.fillStyle = i === 0 ? '#1f3f7a' : '#ffffff';
    if (i === 0) { ctx.beginPath(); ctx.arc(0, -1.28 * s, 0.07 * s, 0, 7); ctx.fill(); }
    else ctx.fillRect(-0.065 * s, -1.345 * s, 0.13 * s, 0.13 * s);
    ctx.fillStyle = skin;
    ctx.beginPath(); ctx.arc(0, -1.68 * s, 0.11 * s, 0, 7); ctx.fill();
    ctx.fillStyle = near ? '#3a2616' : '#1a1410';
    ctx.beginPath();
    ctx.arc(0, -1.7 * s, 0.11 * s, Math.PI * (near ? 0.85 : 1.05), Math.PI * (near ? 2.15 : 1.95));
    ctx.fill();
    ctx.fillStyle = '#ffffff'; ctx.fillRect(-0.11 * s, -1.73 * s, 0.22 * s, 0.03 * s);
    var ang = -0.6 + Math.sin(sw * Math.PI) * 2.4;
    ctx.save(); ctx.translate(0.2 * s, -1.45 * s); ctx.rotate(ang);
    ctx.fillStyle = skin; ctx.fillRect(-0.04 * s, 0, 0.08 * s, 0.55 * s);
    ctx.fillStyle = '#222'; ctx.fillRect(-0.02 * s, 0.5 * s, 0.04 * s, 0.25 * s);
    ctx.strokeStyle = '#d8d8d8'; ctx.lineWidth = Math.max(1.5, 0.03 * s);
    ctx.beginPath(); ctx.ellipse(0, 0.92 * s, 0.13 * s, 0.17 * s, 0, 0, 7); ctx.stroke();
    ctx.strokeStyle = 'rgba(230,230,230,.4)'; ctx.lineWidth = 1;
    for (var k = -2; k <= 2; k++) {
      ctx.beginPath(); ctx.moveTo(k * 0.05 * s, 0.77 * s); ctx.lineTo(k * 0.05 * s, 1.07 * s); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(-0.12 * s, 0.92 * s + k * 0.06 * s); ctx.lineTo(0.12 * s, 0.92 * s + k * 0.06 * s); ctx.stroke();
    }
    ctx.restore();
    ctx.save(); ctx.translate(-0.2 * s, -1.45 * s); ctx.rotate(0.3 - run * 0.2);
    ctx.fillStyle = skin; ctx.fillRect(-0.04 * s, 0, 0.08 * s, 0.5 * s);
    ctx.restore();
    ctx.restore();
  }
  function ballDraw() {
    var b = G.ball; if (!b) return;
    var sh = proj(b.x, 0, b.z);
    shadow(sh.x, sh.y, 0.08 * sh.s + 1, 0.03 * sh.s + 1, 0.45);
    if (!reduced) {
      G.trail.forEach(function (t, i) {
        var q = proj(t.x, t.y, t.z);
        ctx.globalAlpha = i / Math.max(1, G.trail.length) * 0.3;
        ctx.fillStyle = '#e8ff8a';
        ctx.beginPath(); ctx.arc(q.x, q.y, Math.max(1.5, 0.033 * q.s), 0, 7); ctx.fill();
      });
      ctx.globalAlpha = 1;
    }
    var q2 = proj(b.x, b.y, b.z);
    ballSprite(q2.x, q2.y, Math.max(2.5, 0.05 * q2.s));
  }
  function draw() {
    if (!G) return;
    layout();
    stadium();
    G.marks.forEach(function (m) {
      var q = proj(m.x, 0, m.z);
      ctx.fillStyle = 'rgba(255,255,255,.25)';
      ctx.beginPath(); ctx.ellipse(q.x, q.y, 0.06 * q.s, 0.025 * q.s, 0, 0, 7); ctx.fill();
    });
    var near = nearIdx(), far = 1 - near;
    var b = G.ball;
    var bzView = b ? (isGuest() ? L - b.z : b.z) : NET;
    playerDraw(far);
    if (b && bzView > NET) ballDraw();
    netDraw();
    if (b && bzView <= NET && bzView > -0.8) ballDraw();
    playerDraw(near);
    if (b && bzView <= -0.8) ballDraw();
    if (G.state === 'serve' && !G.ball) {
      var sv = G.server;
      var q2 = proj(drawX(sv) + 0.25, 1.6 + Math.abs(Math.sin(G.serveT * 3)) * 0.6, G.P[sv].z);
      ballSprite(q2.x, q2.y, Math.max(2.5, 0.05 * q2.s));
    }
    var mt = msgText();
    if (mt) {
      ctx.globalAlpha = clamp(G.msgT * 2, 0, 1);
      var yy = H * 0.3;
      ctx.font = '850 19px system-ui, sans-serif';
      var mw = Math.min(W - 32, ctx.measureText(mt).width + 48);
      ctx.fillStyle = isDark() ? 'rgba(13,30,48,.94)' : 'rgba(255,253,246,.95)';
      ctx.beginPath(); ctx.roundRect(W / 2 - mw / 2, yy - 24, mw, 48, 8); ctx.fill();
      ctx.strokeStyle = G.msgW === near || mode === 'duo' ? '#3d995f' : '#c23a3a';
      ctx.lineWidth = 2; ctx.stroke();
      text(mt, W / 2, yy, 19, isDark() ? '#f2f7fa' : '#14283e', 'center', 850);
      ctx.globalAlpha = 1;
    }
    if (!paused && G.state === 'serve' && kinds[G.server] === 'human' &&
        (mode === 'duo' || G.server === myIdx())) {
      text(showTouch ? 'Tap SERVE' :
        mode === 'duo' ? names()[G.server] + ': tap your half to serve' : 'Tap to serve',
        W / 2, H - 22, 15, '#fff', 'center', 850);
    } else if (!paused && G.games[0] + G.games[1] === 0 && G.pts[0] + G.pts[1] === 0 &&
        G.state === 'play' && mode !== 'duo') {
      text(showTouch ? 'Drag the joystick · the ball goes the way you run' :
        W < 480 ? 'Drag to move' : 'Drag to move · the ball goes the way you are moving', W / 2, H - 22, 13, 'rgba(255,255,255,.9)', 'center', 750);
    }
  }

  /* ---------- main loop: fixed-step simulation ---------- */
  var lastFrame = performance.now();
  function frame(now) {
    requestAnimationFrame(frame);
    syncPing(now);
    syncTouch();
    var dt = Math.min(0.1, (now - lastFrame) / 1000);
    lastFrame = now;
    if (net && mode === 'online') net.frame(dt);
    if (!mode || !G) return;
    if (corr.t > 0) corr.t = Math.max(0, corr.t - dt * 1000);
    if (!paused && !frozen) {
      acc += dt;
      var guard = 0;
      while (acc >= STEP && guard++ < 24) {
        acc -= STEP;
        if (isGuest()) guestStep(STEP); else step(STEP);
        if (G.state === 'done') { acc = 0; break; }
      }
      if (acc > STEP * 8) acc = 0;
      if (isGuest() && G.state === 'serve') G.serveT += dt;
    }
    if (mode === 'online' && net && G.state !== 'done') {
      var silence = net.silence();
      if (silence > 15000) {
        G.state = 'done';
        showOverlay('Online match', 'Connection lost', 'No word from your rival for 15 seconds, so the match ended.', 'Main menu', openMenu);
      } else if (silence > 4000 && !waitShown) {
        waitShown = true;
        showOverlay('Online match', 'Waiting for your rival…', 'The connection went quiet. The match keeps running.', 'Keep waiting', function () {
          waitShown = false; hideOverlay();
        });
      }
    }
    draw();
  }
  requestAnimationFrame(frame);

  /* ---------- shell / HUD / overlay ---------- */
  var startEl = $('start'), hudModeEl = $('hud-mode'), scoreEl = $('scoreboard');
  var pingEl = $('ping'), pingMs = $('ping-ms'), touchEl = $('touch-controls');
  var overlay = $('overlay'), ovTitle = $('ov-title'), ovName = $('ov-name'), ovText = $('ov-text');
  var ovPrimary = $('ov-primary'), ovSecondary = $('ov-secondary');
  var primaryFn = null;
  function showOverlay(eyebrow, title, textStr, primaryLabel, fn) {
    ovTitle.textContent = eyebrow;
    ovName.textContent = title;
    ovText.textContent = textStr;
    ovPrimary.textContent = primaryLabel;
    primaryFn = fn;
    overlay.classList.remove('hidden');
    ovPrimary.focus();
  }
  function hideOverlay() { overlay.classList.add('hidden'); }
  ovPrimary.addEventListener('click', function () { ovPrimary.blur(); if (primaryFn) primaryFn(); });
  ovSecondary.addEventListener('click', function () { ovSecondary.blur(); openMenu(); });
  function scoreLine() {
    if (!G) return '';
    var near = nearIdx(), far = 1 - near, pt = pointText(), nm = names();
    return GLYPH[near] + ' ' + nm[near] + ' ' + G.games[near] + '–' + G.games[far] + ' ' +
      GLYPH[far] + ' ' + nm[far] + ' · ' + pt[near] + '–' + pt[far] +
      (G.tiebreak ? ' · Tiebreak' : '');
  }
  var hudCache = '';
  function updateHud() {
    if (!G || !mode) return;
    var near = nearIdx(), far = 1 - near, pt = pointText(), nm = names();
    var modeName = mode === 'cpu' ? 'vs Computer' : mode === 'duo' ? '2 Players' : 'Online';
    var modeSub = mode === 'cpu' ? LEVELS[level].label + ' · ' + SETS[setIdx].label
      : mode === 'duo' ? 'Quick match · first to 2 games' : 'Quick match · first to 2 games';
    var rule = G.tiebreak ? 'TIEBREAK · FIRST TO 7 POINTS'
      : 'POINTS · FIRST TO ' + targetGames + (targetGames === 1 ? ' GAME' : ' GAMES');
    var call = G.tiebreak ? 'Tiebreak'
      : (G.pts[0] >= 3 && G.pts[1] >= 3) ? callText()
      : '● serve: ' + nm[G.server];
    var key = [modeName, modeSub, nm[near], nm[far], G.games[near], G.games[far],
      pt[near], pt[far], G.server, rule, call].join('|');
    if (key === hudCache) return;
    hudCache = key;
    $('hud-mode-name').textContent = modeName;
    $('hud-mode-sub').textContent = modeSub;
    $('sb-name-l').textContent = GLYPH[near] + ' ' + nm[near];
    $('sb-name-r').textContent = nm[far] + ' ' + GLYPH[far];
    $('sb-games-l').textContent = G.games[near];
    $('sb-games-r').textContent = G.games[far];
    $('sb-points').textContent = pt[near] + ' – ' + pt[far];
    $('sb-rule').textContent = rule;
    $('sb-call').textContent = call;
    $('sb-serve-l').className = 'sb-serve-dot' + (G.server === near ? ' on' : '');
    $('sb-serve-r').className = 'sb-serve-dot' + (G.server === far ? ' on' : '');
    scoreEl.setAttribute('aria-label', scoreLine());
  }
  function showStage() {
    startEl.classList.add('hidden');
    hudModeEl.classList.remove('hidden');
    scoreEl.classList.remove('hidden');
    $('btn-pause').classList.remove('hidden');
    hudCache = '';
    resize();
    syncTouch();
  }
  function startMatch(m, first) {
    mode = m;
    kinds = m === 'cpu' ? ['human', 'cpu'] : ['human', 'human'];
    targetGames = m === 'cpu' ? SETS[setIdx].games : SETS[0].games;
    paused = false; frozen = false; acc = 0;
    drags = {}; keys = {}; resetTouch(); touchCache = '';
    newMatch(first || 0);
    if (m === 'cpu') {
      store.set('set', setIdx); store.set('level', level);
      store.set('played', store.get('played', 0) + 1);
    }
    showStage();
    updateHud();
  }
  function openMenu() {
    leaveOnline();
    mode = null; G = null; paused = false; frozen = false;
    keys = {}; drags = {};
    hideOverlay();
    hudModeEl.classList.add('hidden');
    scoreEl.classList.add('hidden');
    pingEl.classList.add('hidden');
    touchEl.classList.add('hidden');
    startEl.classList.remove('hidden');
    $('btn-pause').classList.add('hidden');
    updateRecord();
  }
  function updateRecord() {
    var played = store.get('played', 0), wins = store.get('wins', 0), rally = store.get('rally', 0);
    $('record').textContent = played
      ? 'Matches vs computer: ' + wins + ' won of ' + played + ' played · longest rally ' + rally + ' shots.'
      : 'Run left and right: your shot goes the way you are moving.';
  }
  function togglePause() {
    if (!mode || !G || G.state === 'done') return;
    if (mode === 'online') {
      showOverlay('Online match', 'Paused view', 'The match keeps running online — your rival is still playing!', 'Back to the court', hideOverlay);
      return;
    }
    if (paused) { paused = false; hideOverlay(); return; }
    paused = true;
    showOverlay('Paused', 'Take a breath', 'Score — ' + scoreLine() + '. Resume when you are ready.', 'Resume', function () {
      paused = false; hideOverlay();
    });
  }
  $('btn-pause').addEventListener('click', function () { this.blur(); togglePause(); });
  var hiddenAt = 0;
  document.addEventListener('visibilitychange', function () {
    if (document.hidden && mode && mode !== 'online' && G && G.state !== 'done' && !paused) togglePause();
    if (document.hidden) hiddenAt = performance.now();
    else if (hiddenAt && performance.now() - hiddenAt > 15000 && room) openMenu();
    if (!document.hidden) hiddenAt = 0;
  });
  window.addEventListener('pagehide', function () { if (room) { try { room.leave(); } catch (e) {} } });

  /* ---------- input ---------- */
  function refreshKeys() {
    if (!mode || !G) return;
    if (mode === 'duo') {
      inputs[0].key = (keys.KeyD ? 1 : 0) - (keys.KeyA ? 1 : 0);
      inputs[1].key = (keys.ArrowRight ? 1 : 0) - (keys.ArrowLeft ? 1 : 0);
    } else {
      var view = ((keys.ArrowRight || keys.KeyD) ? 1 : 0) - ((keys.ArrowLeft || keys.KeyA) ? 1 : 0);
      inputs[myIdx()].key = isGuest() ? -view : view;
    }
  }
  document.addEventListener('keydown', function (e) {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.code === 'Escape' || e.code === 'KeyP') {
      if (e.code === 'Escape' && fsElement()) return;   /* Esc leaves fullscreen, no pause */
      if (mode && G) { e.preventDefault(); togglePause(); }
      return;
    }
    if (e.code === 'KeyM') { toggleSound(); return; }
    if (/^(Arrow|Space)/.test(e.code)) e.preventDefault();
    keys[e.code] = true;
    refreshKeys();
    if (!e.repeat && mode && G && !paused) {
      if (mode === 'duo') {
        if (e.code === 'Space') serveTap(0);
        else if (e.code === 'Enter') serveTap(1);
      } else if (e.code === 'Space' || e.code === 'Enter') {
        serveTap(myIdx());
      }
    }
  });
  document.addEventListener('keyup', function (e) { keys[e.code] = false; refreshKeys(); });
  window.addEventListener('blur', function () { keys = {}; refreshKeys(); });
  function pointerCourtX(e, i) {
    var r = canvas.getBoundingClientRect();
    var px = e.clientX - r.left;
    var q = proj(0, 0, G.P[i].z);
    var viewX = (px - geo.cx) / q.s;
    return isGuest() ? -viewX : viewX;
  }
  canvas.addEventListener('pointerdown', function (e) {
    if (e.pointerType !== 'mouse' && !showTouch) { showTouch = true; syncTouch(); }
    if (!mode || !G || paused || G.state === 'done') return;
    e.preventDefault();
    layout();
    var i;
    if (mode === 'duo') {
      var r = canvas.getBoundingClientRect();
      i = (e.clientY - r.top) < r.height / 2 ? 1 : 0;
    } else i = myIdx();
    if (G.state === 'serve' && G.server === i) { serveTap(i); return; }
    drags[e.pointerId] = i;
    inputs[i].drag = true;
    inputs[i].tx = pointerCourtX(e, i);
    try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
  });
  canvas.addEventListener('pointermove', function (e) {
    var i = drags[e.pointerId];
    if (i === undefined || !G) return;
    layout();
    inputs[i].tx = pointerCourtX(e, i);
  });
  function endDrag(e) {
    var i = drags[e.pointerId];
    if (i === undefined) return;
    delete drags[e.pointerId];
    if (inputs[i]) inputs[i].drag = false;
  }
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);

  /* ---------- touch: floating joystick + SERVE, poco invasivi ----------
   * The stick is born where the finger lands in the player's half and
   * dragging left/right sets the same run target (inputs[i].tx) the
   * mouse drag sets, relative to where the player stood at grab time,
   * so run speed, shot direction and online input samples are unchanged.
   * SERVE appears only on that player's serve. Desktop: no controls. */
  var showTouch = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
  var tcSets = Array.prototype.map.call(touchEl.querySelectorAll('.tc-set'), function (el) {
    return {
      el: el, zone: el.querySelector('.tc-zone'), stick: el.querySelector('.tc-stick'),
      knob: el.querySelector('.tc-knob'), serveBtn: el.querySelector('.tc-serve'),
      pointerId: null, cx: 0, cy: 0, startCourtX: 0, startPlayerX: 0, moved: 0, downAt: 0
    };
  });
  function tcPlayer(set) { return mode === 'duo' ? tcSets.indexOf(set) : myIdx(); }
  function restStick(set) {
    var i = tcSets.indexOf(set);
    var x = 84;
    var y = i === 0 ? H - 92 : 150;
    if (mode !== 'duo') y = H - 92;
    set.stick.style.left = x + 'px';
    set.stick.style.top = y + 'px';
    set.knob.style.transform = 'translate(-50%,-50%)';
  }
  function resetTouch() {
    tcSets.forEach(function (set) {
      set.pointerId = null;
      set.stick.classList.remove('active');
      set.serveBtn.classList.remove('on');
    });
  }
  var touchCache = '';
  function syncTouch() {
    var inGame = !!mode && !!G;
    var show = inGame && showTouch;
    var key = [show, mode, G && G.state, G && G.server, paused].join('|');
    if (key === touchCache) {
      if (show) tcSets.forEach(function (set) { if (set.pointerId === null) restStick(set); });
      return;
    }
    touchCache = key;
    touchEl.classList.toggle('hidden', !show);
    touchEl.classList.toggle('duo', mode === 'duo');
    touchEl.classList.toggle('solo', mode !== 'duo');
    tcSets.forEach(function (set) {
      var i = tcPlayer(set);
      var canServe = show && !paused && G && G.state === 'serve' && G.server === i && kinds[i] === 'human';
      set.serveBtn.classList.toggle('hidden', !canServe);
      if (set.pointerId === null) restStick(set);
    });
  }
  tcSets.forEach(function (set) {
    set.zone.addEventListener('pointerdown', function (e) {
      if (e.pointerType !== 'mouse' && !showTouch) showTouch = true;
      if (!mode || !G || paused || G.state === 'done' || set.pointerId !== null) return;
      e.preventDefault();
      layout();
      var i = tcPlayer(set);
      try { set.zone.setPointerCapture(e.pointerId); } catch (err) {}
      set.pointerId = e.pointerId;
      set.moved = 0; set.downAt = performance.now();
      var R = 48;
      set.cx = clamp(e.clientX, R + 6, W - R - 6);
      set.cy = clamp(e.clientY, R + 6, H - R - 6);
      set.stick.style.left = set.cx + 'px';
      set.stick.style.top = set.cy + 'px';
      set.stick.classList.add('active');
      set.knob.style.transform = 'translate(-50%,-50%)';
      set.startCourtX = pointerCourtX(e, i);
      set.startPlayerX = G.P[i].x;
      drags[e.pointerId] = i;
      inputs[i].drag = true;
      inputs[i].tx = set.startPlayerX;
    });
    set.zone.addEventListener('pointermove', function (e) {
      if (e.pointerId !== set.pointerId || !G) return;
      layout();
      var i = tcPlayer(set);
      var dx = clamp(e.clientX - set.cx, -38, 38);
      set.moved = Math.max(set.moved, Math.abs(e.clientX - set.cx));
      set.knob.style.transform = 'translate(calc(-50% + ' + dx + 'px),-50%)';
      /* ~4.5 cm of court per pixel: a thumb sweep crosses the baseline;
         the guest view is mirrored, so the sign flips online */
      inputs[i].tx = clamp(set.startPlayerX + (isGuest() ? -1 : 1) * (e.clientX - set.cx) * 0.045,
        -DX - 1.2, DX + 1.2);
    });
    function endStick(e) {
      if (e.pointerId !== set.pointerId) return;
      var i = tcPlayer(set);
      var wasTap = set.moved < 8 && performance.now() - set.downAt < 350;
      set.pointerId = null;
      delete drags[e.pointerId];
      if (inputs[i]) inputs[i].drag = false;
      set.stick.classList.remove('active');
      restStick(set);
      if (wasTap && G && G.state === 'serve' && G.server === i) serveTap(i);
    }
    set.zone.addEventListener('pointerup', endStick);
    set.zone.addEventListener('pointercancel', endStick);
    set.serveBtn.addEventListener('pointerdown', function (e) {
      if (e.pointerType !== 'mouse' && !showTouch) showTouch = true;
      e.preventDefault();
      try { set.serveBtn.setPointerCapture(e.pointerId); } catch (err) {}
      set.serveBtn.classList.add('on');
      serveTap(tcPlayer(set));
    });
    ['pointerup', 'pointercancel'].forEach(function (t) {
      set.serveBtn.addEventListener(t, function () { set.serveBtn.classList.remove('on'); });
    });
    set.serveBtn.addEventListener('contextmenu', function (e) { e.preventDefault(); });
  });

  /* fullscreen: red button inside the game, also in the menu.
     iPhone Safari has no element fullscreen: button hidden.
     If the request is refused (iframe without allowfullscreen) it hides. */
  var btnFs = $('btn-fullscreen');
  function fsElement() { return document.fullscreenElement || document.webkitFullscreenElement || null; }
  function fsSupported() {
    var el = document.documentElement;
    return !!((document.fullscreenEnabled || document.webkitFullscreenEnabled) &&
              (el.requestFullscreen || el.webkitRequestFullscreen));
  }
  function syncFs() { btnFs.setAttribute('aria-label', fsElement() ? 'Exit fullscreen' : 'Enter fullscreen'); }
  if (!fsSupported()) btnFs.classList.add('hidden');
  document.addEventListener('fullscreenchange', syncFs);
  document.addEventListener('webkitfullscreenchange', syncFs);
  btnFs.addEventListener('click', function (e) {
    e.currentTarget.blur();
    try {
      var pr;
      if (fsElement()) pr = document.exitFullscreen ? document.exitFullscreen() : document.webkitExitFullscreen();
      else {
        var el = document.documentElement;
        pr = el.requestFullscreen ? el.requestFullscreen() : el.webkitRequestFullscreen();
      }
      if (pr && pr.catch) pr.catch(function () { btnFs.classList.add('hidden'); });
    } catch (err) { btnFs.classList.add('hidden'); }
  });

  /* mini ping bottom-left, online only; short, never intercepts touches */
  var pingAt = 0;
  function syncPing(now) {
    if (!mode || mode !== 'online' || !net) { pingEl.classList.add('hidden'); return; }
    pingEl.classList.remove('hidden');
    if (now - pingAt < 1000) return;
    pingAt = now;
    var st = net.stats();
    if (st && st.rtt) {
      pingMs.textContent = st.rtt + ' ms';
      pingEl.className = st.rtt <= 100 ? '' : st.rtt <= 200 ? 'warn' : 'bad';
    } else {
      pingMs.textContent = 'relay';
      pingEl.className = 'warn';
    }
  }

  /* ---------- start screen wiring ---------- */
  function syncSegs() {
    document.querySelectorAll('.seg-btn.lvl').forEach(function (b) {
      b.setAttribute('aria-pressed', String(+b.dataset.level === level));
    });
    document.querySelectorAll('.seg-btn.set').forEach(function (b) {
      b.setAttribute('aria-pressed', String(+b.dataset.set === setIdx));
    });
  }
  document.querySelectorAll('.seg-btn.lvl').forEach(function (b) {
    b.addEventListener('click', function () {
      level = +b.dataset.level; store.set('level', level); syncSegs(); b.blur();
    });
  });
  document.querySelectorAll('.seg-btn.set').forEach(function (b) {
    b.addEventListener('click', function () {
      setIdx = +b.dataset.set; store.set('set', setIdx); syncSegs(); b.blur();
    });
  });
  $('btn-cpu').addEventListener('click', function () { this.blur(); startMatch('cpu', 0); });
  $('btn-duo').addEventListener('click', function () { this.blur(); startMatch('duo', 0); });
  $('btn-online').addEventListener('click', function () {
    this.blur();
    if (!window.PewPlayLobby) return;
    window.PewPlayLobby.open({
      game: 'tennis', max: 2, title: 'Play online', gameTitle: 'Tennis',
      onReady: startOnline, onCancel: openMenu
    });
  });
  var soundBtn = $('btn-sound');
  function syncSound() {
    soundBtn.setAttribute('aria-pressed', String(!muted));
    soundBtn.setAttribute('aria-label', muted ? 'Sound off' : 'Sound on');
  }
  function toggleSound() {
    muted = !muted; store.set('muted', muted); syncSound();
    if (!muted) beep(660, 0.06, 'triangle', 0.04);
  }
  soundBtn.addEventListener('click', function () { toggleSound(); this.blur(); });

  /* scene arrangement for screenshots + state for headless tests */
  function arrange(n) {
    if (n === 1) startMatch('duo', 0);
    else { if (n === 2) level = 2; startMatch('cpu', 0); }
    if (n === 0) {
      G.games = [2, 1]; G.pts = [2, 1]; G.server = 0; G.rally = 4; G.state = 'play';
      G.P[0].x = -1.2; G.P[1].x = 1.6;
      launch({ x: 1.4, y: 1, z: L - 0.6 }, -1.6, 4, 1.05, 1);
      G.rally = 5;
      for (var i = 0; i < 44; i++) ballStep(1 / 60, false);
    } else if (n === 1) {
      G.games = [1, 1]; G.pts = [3, 3]; G.server = 1; resetPoint();
      G.games = [1, 1]; G.pts = [3, 3];
      G.P[0].x = 1.8; G.P[1].x = -0.8; G.P[0].swing = 0.4; G.state = 'play';
      launch({ x: 1.6, y: 1.1, z: 0.4 }, -2.8, L - 2.5, 1.0, 0);
      for (var j = 0; j < 15; j++) ballStep(1 / 60, false);
      G.msgKey = 'point'; G.msgWhy = ''; G.msgW = 0; G.msgT = 99;
    } else {
      G.games = [4, 2]; G.pts = [3, 1]; G.server = 0; G.state = 'play';
      G.P[0].x = 2.4; G.P[1].x = -2.5; G.P[0].swing = 0.45;
      launch({ x: 2.2, y: 1.1, z: 0.4 }, 3.6, L - 2, 0.95, 0);
      for (var k = 0; k < 16; k++) ballStep(1 / 60, false);
      G.msgKey = 'point'; G.msgWhy = ''; G.msgW = 0; G.msgT = 99;
    }
    frozen = true;
    showStage(); updateHud(); draw();
  }
  window.__tennis = {
    state: function () {
      return {
        mode: mode, phase: G ? G.state : 'menu', paused: paused,
        level: level, setIdx: setIdx, targetGames: targetGames,
        games: G ? G.games.slice() : null, pts: G ? G.pts.slice() : null,
        server: G ? G.server : null, tiebreak: G ? G.tiebreak : null,
        rally: G ? G.rally : 0, longest: G ? G.longest : 0, aces: G ? G.aces : 0,
        players: G ? G.P.map(function (p, i) {
          return { x: p.x, dx: drawX(i), z: p.z, vx: p.vx, swing: p.swing };
        }) : [],
        ball: G && G.ball ? { x: G.ball.x, y: G.ball.y, z: G.ball.z, vx: G.ball.vx, vy: G.ball.vy, vz: G.ball.vz } : null,
        lastHit: G ? G.lastHit : -1, bounces: G ? G.bounces : 0,
        msg: msgText(),
        online: mode === 'online' ? { host: !!(room && room.isHost), mid: mid } : null
      };
    },
    arrange: arrange,
    sim: simMatch,
    /* test hooks: set a score, serve, award a point (headless tests) */
    test: {
      setScore: function (games, pts, server) {
        G.games = games.slice(); G.pts = pts.slice(); G.server = server;
        G.tiebreak = false; G.over = false; resetPoint(); updateHud();
      },
      serve: function (i) { serveTap(i); },
      point: function (w) { if (G.state !== 'dead') { G.state = 'play'; winPoint(w, ''); } }
    }
  };

  $('btn-pause').classList.add('hidden');
  syncSegs();
  syncSound();
  updateRecord();
  resize();
})();
