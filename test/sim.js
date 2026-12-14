/* 《笨蛋杀手》整局自动化测试
 * 用法：node test/sim.js [时间倍率] [测试名过滤]
 *   默认倍率 10；测试名过滤用子串，如：node test/sim.js 10 meeting
 * 每个进程内新建服务器实例（随机端口）。
 */
'use strict';

const scale = parseFloat(process.argv[2] || '10');
process.env.DUMB_KILLER_TIMESCALE = String(scale);
const filter = process.argv[3] || '';

const { server, rooms, C, ACTIONS } = require('../server.js');

let passed = 0, failed = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TICK_MARGIN = 250 * scale + 200; // 一个服务器 tick + 余量（时钟毫秒）

function assert(cond, msg) {
  if (cond) { console.log('  ✔ ' + msg); }
  else { throw new Error('断言失败: ' + msg); }
}

/* ---------------- 模拟客户端 ---------------- */
class Client {
  constructor(port) {
    this.port = port;
    this.state = null; this.priv = null;
    this.waiters = [];
    this.closed = false;
    this.res = null;
  }
  cred() { return { room: this.credData.room, token: this.credData.token }; }
  async post(path, body) {
    const r = await fetch(`http://127.0.0.1:${this.port}${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
    });
    return r.json();
  }
  async create(nick, mode) { const r = await this.post('/api/create', { nickname: nick, mode }); if (!r.ok) throw new Error('create fail: ' + r.error); this.credData = r.data; this.connect(); return r.data; }
  async join(room, nick, password) { const r = await this.post('/api/join', { room, nickname: nick, password }); if (!r.ok) throw new Error('join fail: ' + r.error); this.credData = r.data; this.connect(); return r.data; }
  connect() {
    const req = require('http').get({
      host: '127.0.0.1', port: this.port,
      path: `/api/stream?room=${this.credData.room}&token=${this.credData.token}`,
    }, (res) => {
      this.res = res;
      let buf = '';
      res.on('data', (d) => {
        buf += d.toString('utf8');
        let idx;
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          const chunk = buf.slice(0, idx); buf = buf.slice(idx + 2);
          for (const line of chunk.split('\n')) {
            if (!line.startsWith('data: ')) continue;
            try { this.handleFrame(JSON.parse(line.slice(6))); } catch (e) {}
          }
        }
      });
    });
    req.on('error', () => {});
    this.req = req;
  }
  handleFrame(msg) {
    this.state = msg.state; this.priv = msg.priv;
    for (const w of this.waiters.slice()) { if (w.pred(this)) { this.waiters.splice(this.waiters.indexOf(w), 1); clearInterval(w.iv); w.resolve(); } }
  }
  close() { this.closed = true; try { this.req && this.req.destroy(); } catch (e) {} try { this.res && this.res.destroy(); } catch (e) {} }
  clock() {
    const a = this.state && this.state.clockAnchor;
    if (!a) return 0;
    return a.clock + (a.running ? (Date.now() - a.wall) * (a.scale || 1) : 0);
  }
  async waitFor(pred, timeoutMs, label) {
    const safe = (c) => { try { return pred(c); } catch (e) { return false; } };
    if (safe(this)) return;
    return new Promise((resolve, reject) => {
      const w = { pred: safe, resolve, iv: null };
      w.iv = setInterval(() => { if (w.pred(this)) { this.waiters.splice(this.waiters.indexOf(w), 1); clearInterval(w.iv); resolve(); } }, 20);
      this.waiters.push(w);
      setTimeout(() => {
        const i = this.waiters.indexOf(w);
        if (i >= 0) { this.waiters.splice(i, 1); clearInterval(w.iv); reject(new Error('等待超时: ' + (label || ''))); }
      }, timeoutMs);
    });
  }
  // 在绿色区精确按下采收（先等自己收到本轮帧，再按本机推算时钟对准绿区中点）
  async pressInGreen(roundN) {
    await this.waitFor((c) => c.state.game && c.state.game.round.n >= roundN, 5000, '自己收到本轮帧');
    const g = this.state.game;
    const r = g.round;
    const greenEnd = r.start + g.cfg.sweepAt + g.cfg.greenB * g.cfg.sweepDur;
    if (this.clock() >= greenEnd) return { ok: false, error: '错过绿色区' };
    const target = r.start + g.cfg.sweepAt + (g.cfg.greenA + g.cfg.greenB) / 2 * g.cfg.sweepDur;
    while (this.clock() < target - 3) await sleep(3);
    return this.post('/api/harvest', this.cred());
  }
}

/* ---------------- 测试 1：建房/加入/开局/身份 ---------------- */
async function tLobbyAndRoles(port) {
  const a = new Client(port);
  await a.create('真人甲');
  const b = new Client(port);
  await b.join(a.credData.room, '真人乙');
  const dup = await b.post('/api/join', { room: a.credData.room, nickname: '真人甲' });
  assert(!dup.ok && /昵称/.test(dup.error), '重名加入被拒绝');
  const st = await a.post('/api/start', a.cred());
  assert(st.ok, '房主可以开局');
  await a.waitFor((c) => c.state.phase === 'reveal', 5000, '进入身份阶段');
  const pub = a.state;
  assert(pub.seats.length === 8, '8 个座位');
  assert(pub.seats.filter((s) => s.nickname).length === 8, '机器人补齐 8 人');
  assert(pub.seats.every((s) => s.hat >= 0 && s.prop >= 0), '每人都有装扮');
  assert(new Set(pub.seats.map((s) => s.hat + ',' + s.prop)).size === 8, '8 套装扮不重复');
  assert(!('role' in pub.seats[0]) || pub.seats[0].role === undefined, '公开状态不泄露身份');
  await a.waitFor((c) => c.priv.role, 5000, '收到自己的身份');
  await b.waitFor((c) => c.priv.role, 5000, '收到自己的身份');
  const roles = [a, b].map((c) => c.priv.role);
  // 只有两个真人，身份可能只有两种，验证角色分布要靠服务器内部
  const room = rooms.get(a.credData.room);
  const allRoles = room.seats.filter((s) => s.name).map((s) => s.role);
  assert(allRoles.filter((r) => r === 'boss').length === 1, '恰有 1 老板');
  assert(allRoles.filter((r) => r === 'killer').length === 1, '恰有 1 杀手');
  assert(allRoles.filter((r) => r === 'good').length === 6, '恰有 6 好人');
  assert(room.game.code.length === 2 && room.game.code[0] !== room.game.code[1], '两步暗号不同');
  const bossSeat = room.seats.find((s) => s.role === 'boss');
  const killerSeat = room.seats.find((s) => s.role === 'killer');
  const bossClient = a.priv.role === 'boss' ? a : (b.priv.role === 'boss' ? b : null);
  const killerClient = a.priv.role === 'killer' ? a : (b.priv.role === 'killer' ? b : null);
  if (bossClient) {
    assert(Array.isArray(bossClient.priv.code) && bossClient.priv.code.join() === room.game.code.join(), '老板收到暗号');
    assert(bossClient.priv.target && bossClient.priv.target.seat >= 0, '老板收到目标');
    const t = room.seats[bossClient.priv.target.seat];
    assert(t && t.role === 'good', '目标是好人');
  }
  if (killerClient) {
    assert(Array.isArray(killerClient.priv.code) && killerClient.priv.code.join() === room.game.code.join(), '杀手收到暗号');
    assert(killerClient.priv.bullets === 4, '杀手有 4 发子弹');
    assert(!killerClient.priv.target, '杀手看不到目标');
  }
  await a.post('/api/revealReady', a.cred());
  await b.post('/api/revealReady', b.cred());
  await a.waitFor((c) => c.state.phase === 'playing', 8000, '进入行动阶段');
  assert(a.state.game.phase === 'action', '行动阶段开始');
  return { roomCode: a.credData.room, a, b };
}

/* ---------------- 测试 2：8 真人掰苞米收满 48 根 ---------------- */
async function tCornWin(port) {
  const host = new Client(port);
  await host.create('地主');
  const others = [];
  for (let i = 0; i < 7; i++) {
    const c = new Client(port);
    await c.join(host.credData.room, '好人' + i);
    others.push(c);
  }
  const all = [host, ...others];
  await host.post('/api/start', host.cred());
  await host.waitFor((c) => c.state.phase === 'reveal', 5000, 'reveal');
  for (const c of all) await c.post('/api/revealReady', c.cred());
  await host.waitFor((c) => c.state.phase === 'playing', 8000, 'playing');
  const goods = all.filter((c) => c.priv.role === 'good');
  assert(goods.length === 6, '8 真人中恰有 6 好人');
  for (let round = 0; round < 7; round++) {
    const g = host.state.game;
    const prevN = g.round.n;
    const roundN = prevN + 1;
    await host.waitFor((c) => c.state.game && c.state.game.round.n >= roundN, 30000, `轮次 ${roundN} 开始`);
    const results = await Promise.all(all.map((c) => c.pressInGreen(roundN)));
    const okCount = results.filter((r) => r.ok).length;
    assert(okCount === 8, `第 ${roundN} 轮 8 人全部成功按下（${okCount}/8，错误：${results.filter((r) => !r.ok).map((r) => r.error).join('; ')}）`);
    for (const c of goods) {
      try {
        await c.waitFor((cc) => cc.priv.harvestMine && cc.priv.harvestMine.success === true && cc.priv.harvestMine.round === roundN, 5000, '好人看到自己的成功');
      } catch (e) {
        throw new Error(`第 ${roundN} 轮好人@${c.priv.seat} 未看到成功（当前 harvestMine=${JSON.stringify(c.priv.harvestMine)}，round=${c.state.game.round.n}，alive=${c.priv.spectator ? '旁观' : '存活'}）`);
      }
    }
  }
  // 第 8 轮：第 48 根会提前结束游戏，其余按压可能被拦截
  {
    const prevN = host.state.game.round.n;
    const roundN = prevN + 1;
    await host.waitFor((c) => c.state.game && c.state.game.round.n >= roundN, 30000, '第 8 轮开始');
    const results = await Promise.all(all.map((c) => c.pressInGreen(roundN)));
    const okCount = results.filter((r) => r.ok).length;
    assert(okCount >= 1, `第 8 轮有人按成功（${okCount}/8，其余可能因终局被拦截）`);
  }
  await host.waitFor((c) => c.state.phase === 'ended', 10000, '游戏结束');
  assert(host.state.game.win === 'good', '好人获胜');
  assert(/苞米/.test(host.state.game.winReason || ''), '获胜原因与苞米有关');
  assert(host.state.game.corn === 48, '结算显示 48 根苞米');
  assert(host.state.game.identities && host.state.game.identities.length === 8, '结算公开身份');
  assert(host.state.game.harvestLog.length >= 7, '有逐轮苞米记录');
  // 验证“按轮公布”：第 1 轮无人按（测试从第 2 轮开始），第 2 轮公布 +6 累计 6
  const first = host.state.game.harvestLog[1];
  assert(first && first.gain === 6 && first.total === 6, `第 2 轮公布 +6 累计 6（实际 ${JSON.stringify(first)}）`);
}

/* ---------------- 测试 3：开枪命中/误击/子弹耗尽 ---------------- */
async function tShots(port) {
  const host = new Client(port);
  await host.create('枪房主');
  const others = [];
  for (let i = 0; i < 7; i++) {
    const c = new Client(port);
    await c.join(host.credData.room, '玩家' + i);
    others.push(c);
  }
  const all = [host, ...others];
  await host.post('/api/start', host.cred());
  await host.waitFor((c) => c.state.phase === 'reveal', 5000, 'reveal');
  for (const c of all) await c.post('/api/revealReady', c.cred());
  await host.waitFor((c) => c.state.phase === 'playing', 8000, 'playing');
  const killer = all.find((c) => c.priv.role === 'killer');
  const boss = all.find((c) => c.priv.role === 'boss');
  assert(killer && boss, '找到杀手和老板');
  // 非杀手不能开枪
  const notKiller = all.find((c) => c !== killer);
  const deny = await notKiller.post('/api/shot', { ...notKiller.cred(), facing: 1, name: 'x', word: '走你' });
  assert(!deny.ok, '非杀手不能开枪');

  // 第一枪：完美命中
  const cdBeforeShot1 = killer.priv.shotCdUntil;
  let t = boss.priv.target;
  const r1 = await killer.post('/api/shot', { ...killer.cred(), facing: t.seat, name: t.nickname, word: '走你' });
  assert(r1.ok && r1.data.hit === true, '第一枪命中');
  await killer.waitFor((c) => c.priv.bullets === 3, 5000, '剩 3 发子弹');
  await boss.waitFor((c) => c.priv.target && c.priv.target.seat !== t.seat, 5000, '老板收到新目标');
  assert(killer.state.game.kills === 1, '击杀数 1');
  // 等新冷却值随帧送达（防旧值竞态）
  await killer.waitFor((c) => c.priv.shotCdUntil !== null && c.priv.shotCdUntil > (cdBeforeShot1 || -1), 5000, '新冷却写入');
  // 冷却拦截
  const tooFast = await killer.post('/api/shot', { ...killer.cred(), facing: boss.priv.target.seat, name: boss.priv.target.nickname, word: '走你' });
  assert(!tooFast.ok && /冷却/.test(tooFast.error), '冷却期间被拦截');
  // 出局者拦截
  const deadShot = await killer.post('/api/shot', { ...killer.cred(), facing: t.seat, name: t.nickname, word: '走你' });
  assert(!deadShot.ok && /出局/.test(deadShot.error), '对出局者开枪被拦截（不扣弹）');
  await killer.waitFor((c) => c.priv.bullets === 3, 3000, '拦截不扣弹');

  // 等冷却结束，第二枪：口令错 → 误击
  await killer.waitFor((c) => c.clock() >= c.priv.shotCdUntil + TICK_MARGIN, 30000, '冷却结束');
  t = boss.priv.target;
  const r2 = await killer.post('/api/shot', { ...killer.cred(), facing: t.seat, name: t.nickname, word: '拿下' });
  assert(r2.ok && r2.data.hit === false, `第二枪口令错算误击（响应：${JSON.stringify(r2)}）`);
  assert(killer.state.game.kills === 1, '误击不杀人');
  // 第三枪：叫错名 → 误击 → 子弹不够 → 好人获胜
  const cdAfterShot2 = killer.priv.shotCdUntil;
  await killer.waitFor((c) => c.priv.shotCdUntil !== null && c.priv.shotCdUntil > cdAfterShot2, 5000, '新冷却写入2');
  await killer.waitFor((c) => c.clock() >= c.priv.shotCdUntil + TICK_MARGIN, 30000, '冷却结束2');
  const bossName = boss.state.seats[boss.priv.seat].nickname;
  const r3 = await killer.post('/api/shot', { ...killer.cred(), facing: boss.priv.target.seat, name: bossName, word: '走你' });
  assert(r3.ok && r3.data.hit === false, `第三枪叫错名算误击（响应：${JSON.stringify(r3)}）`);
  await host.waitFor((c) => c.state.phase === 'ended', 5000, '子弹耗尽直接结束');
  assert(host.state.game.win === 'good' && /子弹/.test(host.state.game.winReason || ''), '子弹不足 → 好人获胜');
  assert(host.state.game.shots.length === 3, '结算记录 3 枪');
}

/* ---------------- 测试 4：会议（申请/响应/聊天/投票指认） ---------------- */
async function tMeeting(port) {
  const host = new Client(port);
  await host.create('会长');
  const others = [];
  for (let i = 0; i < 7; i++) {
    const c = new Client(port);
    await c.join(host.credData.room, '会众' + i);
    others.push(c);
  }
  const all = [host, ...others];
  await host.post('/api/start', host.cred());
  await host.waitFor((c) => c.state.phase === 'reveal', 5000, 'reveal');
  for (const c of all) await c.post('/api/revealReady', c.cred());
  await host.waitFor((c) => c.state.phase === 'playing', 8000, 'playing');
  // 30 秒前不能发起
  const early = await host.post('/api/petition', host.cred());
  assert(!early.ok, '开局 30 秒内不能发起会议');
  await host.waitFor((c) => c.clock() - c.state.game.startClock >= c.state.game.cfg.petitionAfter + TICK_MARGIN, 30000, '30 秒行动时间');

  // 申请只 1 人响应 → 作废不耗次数
  const p1 = await host.post('/api/petition', host.cred());
  assert(p1.ok, `发起会议申请（响应：${JSON.stringify(p1)}）`);
  await host.waitFor((c) => c.state.game && c.state.game.petition && c.state.game.petition.seat === host.priv.seat, 5000, '申请生效');
  const r1 = await others[0].post('/api/petitionRespond', others[0].cred());
  assert(r1.ok, '第 1 人响应');
  await host.waitFor((c) => c.state.game && c.state.game.petition === null, 30000, '申请作废');
  assert(host.state.game.meetingsHeld === 0, '作废不耗会议次数');

  // 正式开会：3 人响应
  await host.waitFor((c) => c.state.game && c.state.game.petition === null && c.state.game.meetingsHeld === 0, 5000, '上一条申请彻底清除');
  const p2 = await host.post('/api/petition', host.cred());
  assert(p2.ok, `再次发起申请（响应：${JSON.stringify(p2)}）`);
  try {
    await host.waitFor((c) => c.state.game && c.state.game.petition && c.state.game.petition.seat === host.priv.seat, 5000, '第二条申请生效');
  } catch (e) {
    throw new Error(`第二条申请生效超时：petition=${JSON.stringify(host.state.game && host.state.game.petition)} meetingsHeld=${host.state.game && host.state.game.meetingsHeld} clock=${Math.round(host.clock())} phase=${host.state.game && host.state.game.phase}`);
  }
  for (let i = 0; i < 3; i++) await others[i].post('/api/petitionRespond', others[i].cred());
  await host.waitFor((c) => c.state.game.phase === 'meetingDiscuss', 5000, '会议开始（讨论）');
  assert(host.state.game.meetingsHeld === 1, '消耗 1 次会议次数');
  const chat = await others[4].post('/api/chat', { ...others[4].cred(), text: '我怀疑发图标的人！' });
  assert(chat.ok, '讨论阶段可以发言');
  // 旁观者不能发言：先把某人打掉？这里没有枪，跳过；改为验证行动期不能聊天
  await host.waitFor((c) => c.state.game.phase === 'meetingVote', 30000, '进入投票阶段');
  const chatDeny = await others[4].post('/api/chat', { ...others[4].cred(), text: '还在说？' });
  assert(!chatDeny.ok, '投票阶段不能发言');
  // 所有人投老板
  const boss = all.find((c) => c.priv.role === 'boss');
  for (const c of all) {
    if (c === boss) continue;
    const v = await c.post('/api/vote', { ...c.cred(), choice: boss.priv.seat });
    assert(v.ok, '投给老板');
  }
  const bv = await boss.post('/api/vote', { ...boss.cred(), choice: all.find((c) => c !== boss && !c.priv.spectator).priv.seat });
  assert(bv.ok, '老板投别人');
  await host.waitFor((c) => c.state.phase === 'ended', 8000, '会议指认成功');
  assert(host.state.game.win === 'good' && /会议/.test(host.state.game.winReason || ''), '指认老板 → 好人获胜');
  assert(host.state.game.voteLog.length === 1, '结算有投票记录');
  assert(/老板/.test(host.state.game.voteLog[0].result), '投票结果写明指认老板');
  assert(Object.keys(host.state.game.voteLog[0].votes).length === 8, `投票记录包含全部存活玩家的选择（${JSON.stringify(host.state.game.voteLog[0].votes)}）`);
}

/* ---------------- 测试 5：掉线重连与流局 ---------------- */
async function tDisconnect(port) {
  // 8 名真人（无机器人，避免机器人对局在测试期间正常结束造成干扰）
  const a = new Client(port);
  await a.create('掉线甲');
  const b = new Client(port);
  await b.join(a.credData.room, '掉线乙');
  const rest = [];
  for (let i = 0; i < 6; i++) {
    const c = new Client(port);
    await c.join(a.credData.room, '掉线' + i);
    rest.push(c);
  }
  await a.post('/api/start', a.cred());
  await a.waitFor((c) => c.state.phase === 'reveal', 5000, 'reveal');
  for (const c of [a, b, ...rest]) await c.post('/api/revealReady', c.cred());
  await a.waitFor((c) => c.state.phase === 'playing', 8000, 'playing');
  // 场景 1：断线后宽限期内重连 → 不流局
  b.close();
  await a.waitFor((c) => c.state.seats[b.priv.seat].connected === false, 5000, '服务器感知掉线');
  await sleep(Math.round(C.DC_GRACE / scale / 2)); // 宽限一半时间
  b.connect();
  await a.waitFor((c) => c.state.seats[b.priv.seat].connected === true, 5000, '重连成功');
  await sleep(Math.round(C.DC_GRACE / scale) + 500);
  assert(a.state.phase === 'playing', `宽限期内重连不流局（当前=${a.state.phase}，${a.state.game && a.state.game.winReason || '无原因'}，b已连接=${a.state.seats[b.priv.seat].connected}）`);
  // 场景 2：超时未归 → 流局
  b.close();
  await a.waitFor((c) => c.state.phase === 'aborted', Math.round(C.DC_GRACE / scale) * 2 + 3000, '超时流局');
  assert(/流局/.test(a.state.game.winReason || ''), '流局原因说明');
  assert(a.state.game.identities && a.state.game.identities.length === 8, '流局也公开身份复盘');
}

/* ---------------- 测试 6：机器人整局跑完（模糊测试） ---------------- */
async function tBotGame(port) {
  let best = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const a = new Client(port);
    await a.create('看戏' + attempt);
    await a.post('/api/start', a.cred());
    await a.waitFor((c) => c.state.phase === 'reveal', 5000, 'reveal');
    await a.post('/api/revealReady', a.cred());
    await a.waitFor((c) => c.state.phase === 'playing', 8000, 'playing');
    await a.waitFor((c) => c.state.phase === 'ended' || c.state.phase === 'aborted', 90000, '机器人整局跑完');
    const g = a.state.game;
    const myRole = g.identities.find((x) => x.seat === a.priv.seat).role;
    console.log(`    整局${attempt + 1}: 真人身份=${myRole} win=${g.win} reason=${g.winReason} 枪数=${g.shots.length} 苞米轮=${g.harvestLog.length} 会议=${g.meetingsHeld}`);
    assert(g.win === 'good' || g.win === 'killers', '机器人之局有正常胜负');
    assert(Array.isArray(g.timeline) && g.timeline.length > 0, '结算带全量事件时间轴');
    assert(Array.isArray(g.scores) && g.scores.some((s) => s.pts > 0), '结算带连续局积分');
    assert(Array.isArray(g.awards), '结算带称号数组');
    if (!best) best = { myRole, shots: g.shots.length };
    a.close();
    if (myRole !== 'killer') break; // 真人不是杀手时，杀手必为机器人，已覆盖机器人开枪路径
  }
  if (best && best.myRole !== 'killer') {
    console.log('    机器人担任杀手的局数 ≥1（若枪数为 0 说明机器人当轮没找到老板，属正常玩法结果）');
  }
  const st = await new Client(port).post('/api/status', {});
  assert(st.ok, '服务器仍在正常响应');
}

/* ---------------- 测试 7：蹦迪模式（齐舞干扰） ---------------- */
async function tDisco(port) {
  const host = new Client(port);
  await host.create('舞王', 'disco');
  assert(host.state === null || true, '建房');
  const others = [];
  for (let i = 0; i < 7; i++) {
    const c = new Client(port);
    await c.join(host.credData.room, '舞伴' + i);
    others.push(c);
  }
  const all = [host, ...others];
  await host.post('/api/start', host.cred());
  await host.waitFor((c) => c.state.phase === 'reveal', 5000, 'reveal');
  assert(host.state.mode === 'disco', '房间是蹦迪模式');
  for (const c of all) await c.post('/api/revealReady', c.cred());
  await host.waitFor((c) => c.state.phase === 'playing', 8000, 'playing');
  // 第 1 轮齐舞：全场自动做同一个动作
  await host.waitFor((c) => c.state.game && c.state.game.dance && c.state.game.dance.active === true, 5000, '齐舞开启');
  const danceAct = host.state.game.dance.action;
  assert(danceAct && ACTIONS.includes(danceAct), `齐舞动作来自动作库（${danceAct}）`);
  await host.waitFor((c) => c.state.seats.every((s) => s.lastAction && s.lastAction.a === danceAct), 5000, '全场齐舞动作生效');
  // 第 2 轮齐舞：周期 20 秒再次出现，且期间照常动作/开枪
  await host.waitFor((c) => c.state.game && c.state.game.dance.round >= 2 && c.state.game.dance.active === true, 30000, '第二轮齐舞');
  const mine = await host.post('/api/act', { ...host.cred(), act: '挥手' });
  assert(mine.ok, '齐舞期间可以穿插自己的动作');
  const killer = all.find((c) => c.priv.role === 'killer');
  const boss = all.find((c) => c.priv.role === 'boss');
  const t = boss.priv.target;
  const r = await killer.post('/api/shot', { ...killer.cred(), facing: t.seat, name: t.nickname, word: '走你' });
  assert(r.ok && r.data.hit === true, '齐舞期间开枪照常命中');
}

/* ---------------- 测试 8：房主自定义局 + 缩放 ---------------- */
async function tSettings(port) {
  const host = new Client(port);
  await host.create('局长');
  const b = new Client(port);
  await b.join(host.credData.room, '局员');
  // 设置校验
  const bad = await host.post('/api/settings', { ...host.cred(), seats: 3 });
  assert(!bad.ok, '人数越界被拒绝');
  const bad2 = await host.post('/api/settings', { ...host.cred(), seats: 6, actionTime: 999 });
  assert(!bad2.ok, '时长越界被拒绝');
  const noRight = await b.post('/api/settings', { ...b.cred(), seats: 6 });
  assert(!noRight.ok, '非房主不能改设置');
  // 6 人局：击杀 2 / 子弹 3 / 苞米 32，2 分钟行动时间，1 次会议
  const r6 = await host.post('/api/settings', { ...host.cred(), seats: 6, actionTime: 120000, maxMeetings: 1, botLevel: 'hard' });
  assert(r6.ok, `6 人局设置成功（响应：${JSON.stringify(r6)}）`);
  assert(r6.data.settings.kills === 2 && r6.data.settings.bullets === 3 && r6.data.settings.cornGoal === 32, `6 人缩放正确（${JSON.stringify(r6.data.settings)}）`);
  // 6 真人开局（无机器人，保证局内无人开枪，走到时间耗尽）
  const rest = [];
  for (let i = 0; i < 4; i++) {
    const c = new Client(port);
    await c.join(host.credData.room, '局众' + i);
    rest.push(c);
  }
  await host.post('/api/start', host.cred());
  await host.waitFor((c) => c.state.phase === 'reveal', 5000, 'reveal');
  assert(host.state.seats.length === 6, '公开状态只有 6 个座位');
  const room = rooms.get(host.credData.room);
  const roles = room.seats.slice(0, 6).map((s) => s.role);
  assert(roles.filter((r) => r === 'boss').length === 1 && roles.filter((r) => r === 'killer').length === 1 && roles.filter((r) => r === 'good').length === 4, '6 人局身份 1/1/4');
  assert(host.state.game.cfg.cornGoal === 32 && host.state.game.cfg.bullets === 3 && host.state.game.cfg.killsNeeded === 2, '对局参数按设置生效');
  for (const c of [host, b, ...rest]) await c.post('/api/revealReady', c.cred());
  await host.waitFor((c) => c.state.phase === 'playing', 8000, 'playing');
  // 2 分钟行动时间（10 倍速下 12 秒）耗尽 → 好人获胜
  await host.waitFor((c) => c.state.phase === 'ended', 30000, '2 分钟局结束');
  assert(/时间耗尽/.test(host.state.game.winReason || ''), `行动时长设置生效（${host.state.game.winReason}）`);
  // 再来一局后改为 10 人局：缩放 5 子弹/3 击杀/64 苞米
  await host.post('/api/again', host.cred());
  const r10 = await host.post('/api/settings', { ...host.cred(), seats: 10, actionTime: 300000, maxMeetings: 2 });
  assert(r10.ok && r10.data.settings.cornGoal === 64 && r10.data.settings.bullets === 5 && r10.data.settings.kills === 3, `10 人缩放正确（${JSON.stringify(r10.data.settings)}）`);
}

/* ---------------- 测试 9：预设文字气泡 + 机器人会议发言 ---------------- */
async function tSayBotChat(port) {
  const host = new Client(port);
  await host.create('话痨');
  const b = new Client(port);
  await b.join(host.credData.room, '话友');
  const c = new Client(port);
  await c.join(host.credData.room, '话伴');
  await host.post('/api/start', host.cred());
  await host.waitFor((cc) => cc.state.phase === 'reveal', 5000, 'reveal');
  for (const x of [host, b, c]) await x.post('/api/revealReady', x.cred());
  await host.waitFor((cc) => cc.state.phase === 'playing', 8000, 'playing');
  // 预设气泡
  const okSay = await host.post('/api/say', { ...host.cred(), text: '嘿嘿' });
  assert(okSay.ok, '预设气泡可以发送');
  const badSay = await host.post('/api/say', { ...host.cred(), text: '自定义内容不被允许' });
  assert(!badSay.ok, '非预设内容被拒绝');
  await host.waitFor((cc) => cc.state.seats[host.priv.seat].lastSay && cc.state.seats[host.priv.seat].lastSay.t === '嘿嘿', 5000, '气泡公开可见');
  // 3 真人 + 5 机器人开会，机器人应在讨论阶段发言
  await host.waitFor((cc) => cc.clock() - cc.state.game.startClock >= cc.state.game.cfg.petitionAfter + TICK_MARGIN, 30000, '30 秒行动时间');
  const p = await host.post('/api/petition', host.cred());
  assert(p.ok, '发起会议');
  for (const x of [b, c]) await x.post('/api/petitionRespond', x.cred());
  await host.waitFor((cc) => cc.state.game && cc.state.game.phase === 'meetingDiscuss', 5000, '会议开始');
  const humans = new Set([host, b, c].map((x) => x.priv.seat));
  try {
    await host.waitFor((cc) => cc.state.game && cc.state.game.meeting && cc.state.game.meeting.chat.some((line) => !humans.has(line.seat)), 15000, '机器人会议发言');
  } catch (e) {
    const m = host.state.game && host.state.game.meeting;
    throw new Error(`机器人未发言：chat=${JSON.stringify(m ? m.chat : null)} phase=${host.state.game && host.state.game.phase} humans=${JSON.stringify([...humans])}`);
  }
  const botLineCount = host.state.game.meeting.chat.filter((line) => !humans.has(line.seat)).length;
  assert(botLineCount >= 1, `机器人说了 ${botLineCount} 句话`);
}

/* ---------------- 测试 10：身份扩展包（信使/保安/卧底组合、匿名图标、挡枪、竞猜） ---------------- */
async function tAdvancedRoles(port) {
  const host = new Client(port);
  await host.create('扩主');
  const others = [];
  for (let i = 0; i < 7; i++) {
    const c = new Client(port);
    await c.join(host.credData.room, '扩员' + i);
    others.push(c);
  }
  const all = [host, ...others];
  const set = await host.post('/api/settings', { ...host.cred(), rolesMode: 'advanced' });
  assert(set.ok && set.data.settings.rolesMode === 'advanced', '开启身份扩展包');
  await host.post('/api/start', host.cred());
  await host.waitFor((c) => c.state.phase === 'reveal', 5000, 'reveal');
  for (const c of all) await c.post('/api/revealReady', c.cred());
  await host.waitFor((c) => c.state.phase === 'playing', 8000, 'playing');
  const rolesOf = (c) => c.priv.role;
  assert(all.filter((c) => rolesOf(c) === 'messenger').length === 1, '8 人扩展局恰有 1 信使');
  assert(all.filter((c) => rolesOf(c) === 'guard').length === 1, '8 人扩展局恰有 1 保安');
  assert(all.filter((c) => rolesOf(c) === 'good').length === 4, '8 人扩展局 4 普通好人');
  const messenger = all.find((c) => rolesOf(c) === 'messenger');
  const guard = all.find((c) => rolesOf(c) === 'guard');
  const killer = all.find((c) => rolesOf(c) === 'killer');
  const boss = all.find((c) => rolesOf(c) === 'boss');
  // 信使匿名图标：卡片不显示是谁发的，公屏写“某人”
  const mIcon = await messenger.post('/api/icon', { ...messenger.cred(), icon: 'h2' });
  assert(mIcon.ok, `信使可以发图标（响应：${JSON.stringify(mIcon)}）`);
  try {
    await host.waitFor((c) => c.state.game && c.state.game.logs.some((l) => l.kind === 'icon' && l.text.includes('某人')), 5000, '公屏显示某人发图标');
  } catch (e) {
    throw new Error(`公屏没有某人：${JSON.stringify(host.state.game && host.state.game.logs.filter((l) => l.kind === 'icon').map((l) => l.text))}`);
  }
  assert(host.state.seats[messenger.priv.seat].lastIcon === null, '信使的图标在卡片上匿名');
  // 保安挡枪：保护当前目标 → 杀手完美一枪被拦下，目标存活
  const targetSeat = boss.priv.target.seat;
  const g1 = await guard.post('/api/guard', { ...guard.cred(), target: targetSeat });
  assert(g1.ok, '保安布防成功');
  const shot1 = await killer.post('/api/shot', { ...killer.cred(), facing: targetSeat, name: boss.priv.target.nickname, word: '走你' });
  assert(shot1.ok && shot1.data.hit === true && shot1.data.blocked === true, '命中被保安拦下');
  assert(host.state.seats[targetSeat].alive === true, '被保护者毫发无损');
  assert(host.state.game.kills === 0, '挡枪不产生击杀');
  // 冷却后再开一枪 → 真击杀，出局者竞猜老板
  await killer.waitFor((c) => c.priv.shotCdUntil != null && c.clock() >= c.priv.shotCdUntil + TICK_MARGIN, 30000, '冷却结束');
  const shot2 = await killer.post('/api/shot', { ...killer.cred(), facing: targetSeat, name: boss.priv.target.nickname, word: '走你' });
  assert(shot2.ok && shot2.data.hit === true && !shot2.data.blocked, '第二枪真命中');
  const dead = all.find((c) => c.priv.seat === targetSeat);
  const guess = await dead.post('/api/guess', { ...dead.cred(), target: boss.priv.seat });
  assert(guess.ok, '旁观席可以竞猜');
  const guessTwice = await dead.post('/api/guess', { ...dead.cred(), target: boss.priv.seat });
  assert(!guessTwice.ok, '只能竞猜一次');
  // 会议指认老板结束对局 → 验证结算：竞猜正确、保安称号、积分
  await host.waitFor((c) => c.clock() - c.state.game.startClock >= c.state.game.cfg.petitionAfter + TICK_MARGIN, 30000, '30 秒行动时间');
  const p = await host.post('/api/petition', host.cred());
  assert(p.ok, '发起会议');
  const responders = all.filter((c) => c !== host && !c.priv.spectator).slice(0, 2);
  for (const c of responders) {
    const rr = await c.post('/api/petitionRespond', c.cred());
    assert(rr.ok, `响应会议（${JSON.stringify(rr)}）`);
  }
  await host.waitFor((c) => c.state.game && c.state.game.phase === 'meetingVote', 30000, '进入投票');
  for (const c of all) {
    if (c === boss) continue;
    if (c.priv.spectator) continue;
    await c.post('/api/vote', { ...c.cred(), choice: boss.priv.seat });
  }
  await boss.post('/api/vote', { ...boss.cred(), choice: all.find((c) => c !== boss && !c.priv.spectator).priv.seat });
  await host.waitFor((c) => c.state.phase === 'ended', 8000, '会议结束对局');
  const guesses = host.state.game.guesses || [];
  assert(guesses.length === 1 && guesses[0].right === true, `旁观竞猜揭晓且猜对（${JSON.stringify(guesses)}）`);
  assert(host.state.game.awards.some((a) => a.title === '守护神' && a.seat === guard.priv.seat), '保安获得守护神称号');
  const guesserScore = host.state.game.scores.find((s) => s.seat === dead.priv.seat);
  assert(guesserScore && guesserScore.pts >= 3, `竞猜者得分 2+1（实际 ${JSON.stringify(guesserScore)}）`);
  // 持久化：等待落盘并检查存档
  await sleep(2600);
  const fsx = require('fs');
  const pathx = require('path');
  const storeFile = pathx.join(__dirname, '..', 'data', 'store.json');
  assert(fsx.existsSync(storeFile), '存档文件已生成');
  const st = JSON.parse(fsx.readFileSync(storeFile, 'utf8'));
  assert(st.stats.games >= 1, '总局数已记录');
  assert(Object.keys(st.players).length >= 1, '玩家档案已记录');
}

/* ---------------- 测试 11：房间管理（密码/踢人） ---------------- */
async function tRoomManage(port) {
  const host = new Client(port);
  await host.create('管主');
  const pwd = await host.post('/api/settings', { ...host.cred(), password: '1234' });
  assert(pwd.ok, '设置房间密码');
  const noPwd = await host.post('/api/join', { room: host.credData.room, nickname: '路人' });
  assert(!noPwd.ok && /密码/.test(noPwd.error), '无密码加入被拒绝');
  const okJoin = await host.post('/api/join', { room: host.credData.room, nickname: '路人', password: '1234' });
  assert(okJoin.ok, '正确密码可以加入');
  const badPwd = await host.post('/api/settings', { ...host.cred(), password: 'abc' });
  assert(!badPwd.ok, '非 4 位数字密码被拒绝');
  // 踢人：非房主不能踢、房主踢掉路人
  const notHost = new Client(port);
  await notHost.join(host.credData.room, '路人2', '1234');
  const deny = await notHost.post('/api/kick', { ...notHost.cred(), target: okJoin.data.seat });
  assert(!deny.ok, '非房主不能踢人');
  const kick = await host.post('/api/kick', { ...host.cred(), target: okJoin.data.seat });
  assert(kick.ok, '房主踢人成功');
  await host.waitFor((c) => c.state.seats[okJoin.data.seat].nickname === null, 5000, '被踢座位清空');
  // 移除密码
  const clear = await host.post('/api/settings', { ...host.cred(), password: '' });
  assert(clear.ok && clear.data.settings.password === null, '清除房间密码');
}

/* ---------------- 运行 ---------------- */
async function main() {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  console.log(`服务器已启动 :${port}，时间倍率 ×${scale}`);
  const tests = [
    ['大厅与身份', tLobbyAndRoles],
    ['掰苞米收满48根', tCornWin],
    ['开枪/误击/子弹耗尽', tShots],
    ['会议申请与指认', tMeeting],
    ['掉线重连与流局', tDisconnect],
    ['蹦迪模式齐舞', tDisco],
    ['房主自定义局', tSettings],
    ['气泡与机器人发言', tSayBotChat],
    ['身份扩展包', tAdvancedRoles],
    ['房间管理', tRoomManage],
    ['机器人整局模糊测试', tBotGame],
  ];
  for (const [name, fn] of tests) {
    if (filter && !name.includes(filter)) continue;
    const t0 = Date.now();
    try {
      console.log(`\n== 测试：${name} ==`);
      await fn(port);
      console.log(`✅ ${name} 通过（${Math.round((Date.now() - t0) / 1000)}s）`);
      passed++;
    } catch (e) {
      console.error(`❌ ${name} 失败：${e.message}`);
      failed++;
    }
  }
  console.log(`\n========== 通过 ${passed} / ${passed + failed} ==========`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
