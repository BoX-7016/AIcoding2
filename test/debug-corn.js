/* 聚焦诊断：8 真人按绿色区采收，打印每次按压的全部时序信息 */
'use strict';
process.env.DUMB_KILLER_TIMESCALE = process.env.DUMB_KILLER_TIMESCALE || '10';
const { server } = require('../server.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Client {
  constructor(port) { this.port = port; this.state = null; this.priv = null; }
  cred() { return { room: this.credData.room, token: this.credData.token }; }
  async post(path, body) {
    const r = await fetch(`http://127.0.0.1:${this.port}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
    return r.json();
  }
  async create(nick) { const r = await this.post('/api/create', { nickname: nick }); this.credData = r.data; this.connect(); }
  async join(room, nick) { const r = await this.post('/api/join', { room, nickname: nick }); this.credData = r.data; this.connect(); }
  connect() {
    require('http').get({ host: '127.0.0.1', port: this.port, path: `/api/stream?room=${this.credData.room}&token=${this.credData.token}` }, (res) => {
      let buf = '';
      res.on('data', (d) => {
        buf += d.toString('utf8');
        let idx;
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          const chunk = buf.slice(0, idx); buf = buf.slice(idx + 2);
          for (const line of chunk.split('\n')) {
            if (!line.startsWith('data: ')) continue;
            try { const m = JSON.parse(line.slice(6)); this.state = m.state; this.priv = m.priv; } catch (e) {}
          }
        }
      });
    });
  }
  clock() { const a = this.state && this.state.clockAnchor; if (!a) return 0; return a.clock + (a.running ? (Date.now() - a.wall) * (a.scale || 1) : 0); }
}

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const host = new Client(port);
  await host.create('诊断主');
  const all = [host];
  for (let i = 0; i < 7; i++) { const c = new Client(port); await c.join(host.credData.room, '诊断' + i); all.push(c); }
  await host.post('/api/start', host.cred());
  while (!(host.state && host.state.phase === 'reveal')) await sleep(20);
  for (const c of all) await c.post('/api/revealReady', c.cred());
  while (!(host.state && host.state.phase === 'playing')) await sleep(20);

  for (let round = 0; round < 2; round++) {
    const prevN = host.state.game.round.n;
    const roundN = prevN + 1;
    console.log(`\n===== 等待第 ${roundN} 轮帧 =====`);
    while (!(host.state && host.state.game && host.state.game.round.n >= roundN)) await sleep(20);
    const hostFrame = host.state.game;
    console.log(`host 看到: n=${hostFrame.round.n} start=${hostFrame.round.start} clock锚=${host.state.clockAnchor.clock} wall=${host.state.clockAnchor.wall} now=${Date.now()} 推算clock=${Math.round(host.clock())}`);
    for (const c of all) {
      await sleep(30);
      const g = c.state.game;
      const a = c.state.clockAnchor;
      const r = g.round;
      console.log(`  client@${c.priv.seat}: 帧n=${r.n} start=${r.start} 锚clock=${a.clock} 锚wall=${a.wall} 帧龄=${Date.now() - a.wall}ms 推算clock=${Math.round(c.clock())}`);
      const greenEnd = r.start + g.cfg.sweepAt + g.cfg.greenB * g.cfg.sweepDur;
      const target = r.start + g.cfg.sweepAt + (g.cfg.greenA + g.cfg.greenB) / 2 * g.cfg.sweepDur;
      const entryClock = c.clock();
      console.log(`    目标=${target} 绿区结束=${greenEnd} 进入时clock=${Math.round(entryClock)} ${entryClock >= greenEnd ? '→ 已过绿区！' : ''}`);
      let guard = 0;
      while (c.clock() < target - 3 && guard++ < 4000) await sleep(3);
      const exitClock = c.clock();
      const res = await c.post('/api/harvest', c.cred());
      console.log(`    按压: 退出时clock=${Math.round(exitClock)} 等了${guard * 3}ms →`, JSON.stringify(res));
    }
    await sleep(100);
    console.log(`按压后服务器 clock=${Math.round(host.state.game.clock)}（新帧 n=${host.state.game.round.n}）`);
  }
  process.exit(0);
})();
