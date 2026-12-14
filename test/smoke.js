/* 冒烟测试：启动服务器 → 建房 → 开局 → 检查状态机基本流程 */
'use strict';
const { server, rooms } = require('../server.js');

const post = (port, path, body) => new Promise((resolve) => {
  const data = JSON.stringify(body || {});
  const req = require('http').request({
    host: '127.0.0.1', port, path, method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) },
  }, (res) => {
    let b = '';
    res.on('data', (d) => { b += d; });
    res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { resolve({ raw: b }); } });
  });
  req.on('error', (e) => { console.error('HTTP ERROR', e.message); resolve(null); });
  req.write(data);
  req.end();
});

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  console.log('server on', port);

  const created = await post(port, '/api/create', { nickname: '测试员' });
  console.log('create:', JSON.stringify(created));
  if (!created.ok) { console.error('FAIL: create'); process.exit(1); }
  const { room: code, token, seat } = created.data;

  const started = await post(port, '/api/start', { room: code, token });
  console.log('start:', JSON.stringify(started));

  const act = await post(port, '/api/act', { room: code, token, act: '拍手' });
  console.log('act during reveal (expect fail):', JSON.stringify(act));

  const room = rooms.get(code);
  if (!room || room.phase !== 'reveal') { console.error('FAIL: phase not reveal'); process.exit(1); }
  const roles = room.seats.filter((s) => s.name).map((s) => s.role);
  const boss = roles.filter((r) => r === 'boss').length;
  const killer = roles.filter((r) => r === 'killer').length;
  const good = roles.filter((r) => r === 'good').length;
  console.log('roles:', { boss, killer, good });
  if (boss !== 1 || killer !== 1 || good !== 6) { console.error('FAIL: role count'); process.exit(1); }

  const outfits = room.seats.map((s) => s.hat + ',' + s.prop);
  if (new Set(outfits).size !== 8) { console.error('FAIL: outfits not unique', outfits); process.exit(1); }
  console.log('outfits unique OK:', outfits.join(' | '));

  const ready = await post(port, '/api/revealReady', { room: code, token });
  console.log('revealReady:', JSON.stringify(ready));
  console.log('phase after ready:', room.phase, 'game clock:', room.game && room.game.clock);

  const shot = await post(port, '/api/shot', { room: code, token, facing: 1, name: 'x', word: '走你' });
  console.log('shot as non-killer (expect fail):', JSON.stringify(shot));

  console.log('SMOKE OK');
  process.exit(0);
})();
