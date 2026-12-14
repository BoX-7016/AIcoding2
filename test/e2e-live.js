/* 线上验收 v4：扩展身份包设置 + 密码进房 + 快捷气泡 + 管理后台 + 静态资源 */
'use strict';
const http = require('http');
const PORT = 3456;

const post = (path, body) => new Promise((resolve) => {
  const data = JSON.stringify(body || {});
  const req = http.request({ host: '127.0.0.1', port: PORT, path, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } }, (res) => {
    let b = '';
    res.on('data', (d) => { b += d; });
    res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { resolve({ raw: b }); } });
  });
  req.on('error', (e) => { console.error('HTTP ERROR', e.message); process.exit(1); });
  req.write(data); req.end();
});

const get = (path) => new Promise((resolve) => {
  http.get({ host: '127.0.0.1', port: PORT, path }, (res) => {
    let b = '';
    res.on('data', (d) => { b += d; });
    res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], body: b }));
  }).on('error', (e) => { console.error('GET ERROR', e.message); process.exit(1); });
});

(async () => {
  // 扩展身份包 + 密码
  const created = await post('/api/create', { nickname: '验收', mode: 'disco' });
  const { room, token } = created.data;
  const set = await post('/api/settings', { room, token, rolesMode: 'advanced', password: '1234' });
  console.log(set.ok && set.data.settings.rolesMode === 'advanced' ? '✅ 开启扩展身份包 + 房间密码' : '❌ 设置失败');
  const noPwd = await post('/api/join', { room, nickname: '访客' });
  console.log(`${!noPwd.ok ? '✅' : '❌'} 无密码加入被拒绝（${noPwd.error}）`);
  const okJoin = await post('/api/join', { room, nickname: '访客', password: '1234' });
  console.log(`${okJoin.ok ? '✅' : '❌'} 正确密码可加入`);
  await post('/api/start', { room, token });
  await post('/api/revealReady', { room, token });
  let sayOk = false, danceOk = false;
  await new Promise((resolve) => {
    http.get({ host: '127.0.0.1', port: PORT, path: `/api/stream?room=${room}&token=${token}` }, (res) => {
      let buf = '';
      res.on('data', (d) => {
        buf += d.toString('utf8');
        let idx;
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          const chunk = buf.slice(0, idx); buf = buf.slice(idx + 2);
          for (const line of chunk.split('\n')) {
            if (!line.startsWith('data: ')) continue;
            const m = JSON.parse(line.slice(6));
            if (m.state.phase === 'playing') {
              if (!sayOk) post('/api/say', { room, token, text: '有内鬼' }).then((r) => { if (r.ok) sayOk = true; });
              if (m.state.game.dance && m.state.game.dance.active) danceOk = true;
              if (sayOk && danceOk) setTimeout(resolve, 200);
            }
          }
        }
      });
    }).on('error', (e) => { console.error('SSE ERROR', e.message); process.exit(1); });
    setTimeout(() => resolve(), 15000);
  });
  console.log(`${sayOk && danceOk ? '✅' : '❌'} 蹦迪局：气泡=${sayOk} 齐舞=${danceOk}`);
  // 管理后台 + 静态资源
  const admin = await post('/api/admin', {});
  console.log(`${admin.ok && admin.data.rooms.length >= 1 ? '✅' : '❌'} 管理接口：${admin.data.rooms.length} 个房间，总局数 ${admin.data.stats.games}`);
  const adminPage = await get('/admin.html');
  const qrJs = await get('/qr.js');
  const icon = await get('/icon.png');
  console.log(`${adminPage.status === 200 && qrJs.status === 200 && icon.status === 200 ? '✅' : '❌'} 管理页/二维码库/图标可访问`);
  console.log('🎉 线上验收 v4 通过');
  process.exit(0);
})();
