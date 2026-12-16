// Automated multiplayer test (two simulated remote users, relay path).
// Run: node tests/multiplayer.test.cjs [--delay ms] [--jitter ms] [--duplicate 0..1] [--seed n]
// See tests/README.md.
// tennis online relay, finto Firebase semantica RTDB vera, diretto off.
// Due match Quick completi (2 giochi, vincitore alternato) + rivincita
// doppio consenso (ospite accetta per primo, primo servizio scambiato:
// ospite serve per primo nel match 2) giocata fino in fondo.
// Perdente parcheggiato al bordo tenendo premuta una freccia (mai a
// portata), vincitore senza tasti: corsa assistita + colpo automatico,
// serve con Space. Al join, prima di ogni input, si campiona la
// posizione del giocatore ospite sull'host (tx:null dell'input ospite
// viene eliminato da RTDB).
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), http = require('http');
const root = path.join(__dirname, '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]); if (p === '/') p = '/index.html';
  fs.readFile(path.join(root, p), (e, d) => { if (e) { res.writeHead(404); res.end(); } else { res.writeHead(200, { 'Content-Type': types[path.extname(p)] || 'text/plain' }); res.end(d); } });
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
const logs = [];
let errCount = 0;
function logErr(s) { errCount++; if (logs.length < 25) logs.push(s); }

(async () => {
  await new Promise(r => server.listen(0, r));
  const url = 'http://127.0.0.1:' + server.address().port + '/index.html';
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 760 }, reducedMotion: 'reduce' });
  const fake = fs.readFileSync(path.join(__dirname, 'fake-firebase.js'), 'utf8');
  await ctx.addInitScript(() => { delete window.RTCPeerConnection; });
  const __arg=(n,d)=>{const i=process.argv.indexOf('--'+n);return i>=0?+process.argv[i+1]:d;};
  await ctx.addInitScript(o=>{window.__FAKE_FB__=o;},{delay:__arg('delay',0),jitter:__arg('jitter',0),duplicate:__arg('duplicate',0),seed:__arg('seed',12345)});
  await ctx.route('https://www.gstatic.com/firebasejs/**', r => r.fulfill({ status: 200, contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': '*' }, body: fake }));
  async function mkPage(name) {
    const p = await ctx.newPage();
    p.on('console', m => { if ((m.type() === 'error' || m.type() === 'warning') && !/AudioContext/.test(m.text())) logErr(name + ' console.' + m.type() + ': ' + m.text()); });
    p.on('pageerror', e => logErr(name + ' PAGEERROR: ' + e.message + (e.stack ? ' | ' + e.stack.split('\n').slice(0, 3).join(' ') : '')));
    await p.goto(url);
    return p;
  }
  const host = await mkPage('HOST'), guest = await mkPage('GUEST');
  await sleep(500);
  await host.click('#btn-online');
  await host.waitForSelector('.ppl-btn.primary', { timeout: 20000 });
  await host.click('.ppl-btn.primary');
  await host.waitForSelector('.ppl-code', { timeout: 30000 });
  const code = (await host.$eval('.ppl-code', e => e.textContent)).trim();
  console.log('CODE', code);
  await guest.click('#btn-online');
  await guest.waitForSelector('.ppl-box .ppl-btn', { timeout: 20000 });
  const btns = await guest.$$('.ppl-box .ppl-btn');
  await btns[1].click();
  await guest.fill('.ppl-input', code);
  await guest.keyboard.press('Enter');

  const dom = p => p.evaluate(() => ({
    overlay: !document.getElementById('overlay').classList.contains('hidden'),
    eyebrow: document.getElementById('ov-title').textContent,
    name: document.getElementById('ov-name').textContent,
    text: document.getElementById('ov-text').textContent,
    primary: document.getElementById('ov-primary').textContent,
    hud: document.getElementById('scoreboard').getAttribute('aria-label'),
    stats: window.__pewplayNetStats ? window.__pewplayNetStats() : null,
    p0: window.__pewplayNetProbes && window.__pewplayNetProbes.p0 ? window.__pewplayNetProbes.p0() : null,
    p1: window.__pewplayNetProbes && window.__pewplayNetProbes.p1 ? window.__pewplayNetProbes.p1() : null,
    t: window.__tennis ? window.__tennis.state() : null,
  }));

  let joinH = null, joinG = null;
  for (let i = 0; i < 100; i++) {
    const [h, g] = await Promise.all([dom(host), dom(guest)]);
    if (h.t && g.t && h.t.online && g.t.online && h.stats && g.stats &&
        h.t.online.host && !g.t.online.host && h.t.online.mid === g.t.online.mid) { joinH = h; joinG = g; break; }
    await sleep(150);
  }
  console.log('join HOST mid', joinH && joinH.t.online.mid, 'phase', joinH && joinH.t.phase, 'server', joinH && joinH.t.server, 'hud', joinH && joinH.hud,
    'GUEST mid', joinG && joinG.t.online.mid, 'phase', joinG && joinG.t.phase, 'server', joinG && joinG.t.server, 'hud', joinG && joinG.hud, 'errors', errCount);
  // riposo senza input: la posizione ospite sull'host deve restare finita
  await sleep(1200);
  const idleH = await dom(host), idleG = await dom(guest);
  const idleFinite = !!(idleH.t && idleG.t &&
    idleH.t.players.every(pl => Number.isFinite(pl.x)) &&
    idleG.t.players.every(pl => Number.isFinite(pl.x)));
  console.log('idle HOST players', JSON.stringify(idleH.t && idleH.t.players.map(pl => pl.x)),
    'GUEST players', JSON.stringify(idleG.t && idleG.t.players.map(pl => pl.x)),
    'idleFinite', idleFinite, 'errors', errCount);
  logs.slice(0, 5).forEach(l => console.log(l));
  for (const p of [host, guest]) await p.evaluate(() => { if (document.activeElement) document.activeElement.blur(); });

  async function playMatch(label, winner) {
    const t0 = Date.now();
    const losePage = winner === 'host' ? guest : host;
    // perdente parcheggiato al bordo: host ArrowRight (court +x),
    // ospite ArrowLeft (vista specchiata -> court +x)
    const parkKey = winner === 'host' ? 'ArrowLeft' : 'ArrowRight';
    await losePage.keyboard.down(parkKey);
    let serves = 0, lastServeAt = 0, nanSeen = false, maxGuestErr = 0;
    try {
      for (let i = 0; i < 500; i++) {
        const [h, g] = await Promise.all([dom(host), dom(guest)]);
        if (h.t && h.t.players.some(pl => !Number.isFinite(pl.x))) nanSeen = true;
        if (h.t && g.t && Number.isFinite(h.t.players[1].x) && Number.isFinite(g.t.players[1].x))
          maxGuestErr = Math.max(maxGuestErr, Math.abs(h.t.players[1].x - g.t.players[1].x));
        if (h.overlay && g.overlay && h.primary === 'Rematch' && g.primary === 'Rematch' &&
            /win the match|takes the match/.test(h.name) && /win the match|takes the match/.test(g.name)) {
          console.log(label, 'finished in', ((Date.now() - t0) / 1000).toFixed(1), 's serves', serves,
            'nanSeen', nanSeen, 'maxGuestErr', maxGuestErr.toFixed(2),
            'HOST', h.name, '|', h.text, ' GUEST', g.name, '|', g.text, 'errors', errCount);
          return { h, g, serves, nanSeen, maxGuestErr };
        }
        // chi serve preme Space (host o ospite, evento serve in relay)
        if (h.t && h.t.phase === 'serve' && Date.now() - lastServeAt > 700) {
          const serverPage = h.t.server === 0 ? host : guest;
          await serverPage.keyboard.press('Space');
          serves++; lastServeAt = Date.now();
        }
        await sleep(120);
      }
    } finally {
      await losePage.keyboard.up(parkKey).catch(() => {});
    }
    const [h, g] = await Promise.all([dom(host), dom(guest)]);
    console.log(label, 'TIMEOUT serves', serves, 'nanSeen', nanSeen,
      'HOST phase', h.t && h.t.phase, 'games', JSON.stringify(h.t && h.t.games), 'pts', JSON.stringify(h.t && h.t.pts),
      'players', JSON.stringify(h.t && h.t.players.map(pl => pl.x)), 'ball', JSON.stringify(h.t && h.t.ball),
      'GUEST phase', g.t && g.t.phase, 'games', JSON.stringify(g.t && g.t.games),
      'players', JSON.stringify(g.t && g.t.players.map(pl => pl.x)));
    return null;
  }

  const end1 = await playMatch('match1', 'host');

  let rematchStarted = false, end2 = null, rematchServer = null;
  if (end1) {
    await guest.click('#ov-primary');
    await sleep(900);
    const gWait = await dom(guest);
    console.log('rematch guest waiting:', gWait.overlay, '|', gWait.primary, 'errors', errCount);
    await host.click('#ov-primary');
    for (const p of [host, guest]) await p.evaluate(() => { if (document.activeElement) document.activeElement.blur(); });
    for (let i = 0; i < 100 && !rematchStarted; i++) {
      const [h, g] = await Promise.all([dom(host), dom(guest)]);
      if (!h.overlay && !g.overlay && h.t && g.t && h.t.online.mid === g.t.online.mid &&
          h.t.online.mid > end1.h.t.online.mid &&
          h.t.games[0] === 0 && h.t.games[1] === 0 && g.t.games[0] === 0 && g.t.games[1] === 0) {
        rematchStarted = true;
        rematchServer = h.t.server;
        console.log('rematch mid', h.t.online.mid, 'server', h.t.server, '/', g.t.server, 'hud HOST', h.hud, 'GUEST', g.hud);
      } else await sleep(150);
    }
    console.log('rematch started:', rematchStarted, 'errors', errCount);
    if (rematchStarted) end2 = await playMatch('match2', 'guest');
  }

  const mirrored = (e, winner) => {
    if (!e || e.nanSeen) return false;
    const mh = e.h.text.match(/^Games (\d+)–(\d+) · Longest rally (\d+) shots · Aces (\d+)\.$/);
    const mg = e.g.text.match(/^Games (\d+)–(\d+) · Longest rally (\d+) shots · Aces (\d+)\.$/);
    if (!mh || !mg) return false;
    const scoreOk = mh[1] === mg[2] && mh[2] === mg[1] && mh[3] === mg[3] && mh[4] === mg[4];
    const winOk = winner === 'host'
      ? (e.h.name === 'You win the match!' && e.g.name === 'Rival takes the match' && mh[1] === '2' && mh[2] === '0')
      : (e.h.name === 'Rival takes the match' && e.g.name === 'You win the match!' && mh[1] === '0' && mh[2] === '2');
    const gamesOk = e.h.t.games.join() === e.g.t.games.join();
    return scoreOk && winOk && gamesOk;
  };
  const statsH = (await dom(host)).stats, statsG = (await dom(guest)).stats;
  console.log('stats HOST', JSON.stringify(statsH), 'GUEST', JSON.stringify(statsG));
  const ok = !!(joinH && joinG && idleFinite && end1 && end2 && rematchStarted && rematchServer === 1
    && mirrored(end1, 'host') && mirrored(end2, 'guest')
    && statsH && statsG && statsH.direct === false && statsG.direct === false);
  console.log('complete:', ok, 'idleFinite', idleFinite, 'mirrored1', mirrored(end1, 'host'), 'mirrored2', mirrored(end2, 'guest'));
  console.log('ERRORS', errCount);
  logs.slice(0, 20).forEach(l => console.log(l));
  await browser.close();
  server.close();
  process.exit(ok && errCount === 0 ? 0 : 1);
})().catch(e => { console.error('FATAL', e); logs.slice(0, 20).forEach(l => console.log(l)); process.exit(2); });
