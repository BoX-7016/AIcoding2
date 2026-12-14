/* 联调工具：以命令行方式观察一个房间的完整状态流（SSE）。
 * 用法：node test/probe.js [roomCode]
 *   不带参数：自动建房（昵称 探针），带参数：加入该房间（昵称 探针N）。
 *   Ctrl+C 退出。每收到状态帧打印一次（限速：同一状态最多每 500ms 打印一次）。
 */
'use strict';
const http = require('http');

const PORT = parseInt(process.env.PORT || 3456, 10);
const roomArg = process.argv[2] || null;
const nick = '探针' + Math.floor(Math.random() * 900 + 100);

function post(path, body) {
  return new Promise((resolve) => {
    const data = JSON.stringify(body || {});
    const req = http.request({
      host: '127.0.0.1', port: PORT, path, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) },
    }, (res) => {
      let b = '';
      res.on('data', (d) => { b += d; });
      res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { resolve({ raw: b }); } });
    });
    req.on('error', (e) => { console.error('HTTP ERROR', e.message); process.exit(1); });
    req.write(data); req.end();
  });
}

(async () => {
  let cred;
  if (roomArg) {
    cred = await post('/api/join', { room: roomArg, nickname: nick });
  } else {
    cred = await post('/api/create', { nickname: nick });
  }
  if (!cred.ok) { console.error('无法进入房间:', cred.error); process.exit(1); }
  const { room, seat, token } = cred.data;
  console.log(`已进入房间 ${room}，座位 ${seat}，昵称 ${nick}`);
  console.log('监听状态流……');

  let lastPrint = 0;
  http.get({ host: '127.0.0.1', port: PORT, path: `/api/stream?room=${room}&token=${token}` }, (res) => {
    let buf = '';
    res.on('data', (d) => {
      buf += d.toString('utf8');
      let idx;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        for (const line of chunk.split('\n')) {
          if (!line.startsWith('data: ')) continue;
          const now = Date.now();
          if (now - lastPrint < 500) continue;
          lastPrint = now;
          const msg = JSON.parse(line.slice(6));
          const st = msg.state;
          const g = st.game;
          console.log('-------------------------------------------');
          console.log(`房间 ${st.room} | phase=${st.phase}`, g ? `| 局phase=${g.phase} clock=${Math.round(g.clock)}` : '');
          if (g) {
            console.log(`苞米(已公布)=${g.corn} 击杀=${g.kills} 开会=${g.meetingsHeld} 胜利=${g.win} ${g.winReason || ''}`);
            console.log(`轮次=${g.round.n} 本轮已掰=${g.round.pressed.join(',')}`);
          }
          console.log('座位:', st.seats.map((s) => `${s.seat}:${s.nickname || '空'}${s.alive ? '' : '☠'}${s.hat >= 0 ? `(${s.hat},${s.prop})` : ''}`).join('  '));
          const p = msg.priv;
          console.log('私密:', `seat=${p.seat} role=${p.role}`, p.code ? `暗号=${p.code.join('→')}` : '', p.target ? `目标=${p.target.nickname}(${p.target.hat},${p.target.prop})` : '', p.bullets != null ? `子弹=${p.bullets}` : '', p.canPetition ? '可发起会议' : '', p.canRespond ? '可响应会议' : '');
          if (g && g.logs.length) console.log('最新日志:', JSON.stringify(g.logs[g.logs.length - 1]));
          if (st.phase === 'ended' || st.phase === 'aborted') {
            console.log('======= 终局 =======');
            console.log('身份:', g.identities.map((x) => `${x.nickname}:${x.role}`).join('  '));
            console.log('目标:', JSON.stringify(g.targets));
            console.log('每枪:', JSON.stringify(g.shots));
            console.log('投票:', JSON.stringify(g.voteLog));
          }
        }
      }
    });
  }).on('error', (e) => { console.error('SSE ERROR', e.message); process.exit(1); });
})();
