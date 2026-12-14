/* 《笨蛋杀手》客户端逻辑（原生 JS，零依赖） */
'use strict';

/* ================= 基础工具 ================= */
const $ = (id) => document.getElementById(id);
const HAT_COLORS = ['#e5484d', '#f5a623', '#4a90d9', '#3a9d5d'];
const HAT_NAMES = ['红帽', '黄帽', '蓝帽', '绿帽'];
const PROP_EMOJIS = ['🔔', '☂️'];
const ACTION_EMOJIS = { 拍手: '👏', 转圈: '🔄', 挥手: '👋', 鞠躬: '🙇', 跳舞: '💃', 蹲下: '🧎' };

let state = null;      // 公开状态
let priv = null;       // 私人信息
let cred = null;       // {room, seat, token}
let gotFrame = false;
let frameAt = 0;
let frameMclock = 0;
let feedRendered = 0;
let feedGameRef = null;
let lastMeetingN = 0;
let curPhase = null;
let toastTimer = null;
let selectedMode = 'normal';
let lastShotsFired = -1;
let lastTargetSeat = -1;
let confettiDone = false;
let roomMode = 'normal';

function showToast(text) {
  const t = $('toast');
  t.textContent = text;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), 2600);
}

function fmtTime(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

async function api(path, body) {
  try {
    const r = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
    });
    const j = await r.json();
    if (!j.ok) showToast(j.error || '操作失败');
    return j;
  } catch (e) {
    showToast('网络错误，请重试');
    return { ok: false, error: '网络错误' };
  }
}

/* ================= 时钟（本地插值） ================= */
function nowClock() {
  if (!state || !state.clockAnchor) return 0;
  const a = state.clockAnchor;
  return a.clock + (a.running ? (Date.now() - a.wall) * (a.scale || 1) : 0);
}
function nowMclock() {
  if (!state || !state.game) return 0;
  const g = state.game;
  if (g.phase !== 'meetingDiscuss' && g.phase !== 'meetingVote') return g.mclock || 0;
  const a = state.clockAnchor;
  return frameMclock + (Date.now() - frameAt) * ((a && a.scale) || 1);
}
function actionLeft() {
  if (!state || !state.game) return 0;
  return Math.max(0, state.game.cfg.actionTime - nowClock());
}
function meetingLeft() {
  const g = state.game;
  if (!g || !g.meeting) return 0;
  const m = nowMclock();
  if (g.phase === 'meetingDiscuss') return Math.max(0, g.cfg.discuss - m);
  if (g.phase === 'meetingVote') return Math.max(0, g.cfg.discuss + g.cfg.vote - m);
  return 0;
}

/* ================= 主题皮肤（默认/新春/万圣节） ================= */
const THEMES = ['default', 'spring', 'halloween'];
const THEME_NAMES = { default: '🌽 田园', spring: '🧧 新春', halloween: '🎃 万圣' };
let theme = (() => { try { return localStorage.getItem('dbk_theme') || 'default'; } catch (e) { return 'default'; } })();
function applyTheme() {
  document.body.classList.toggle('theme-spring', theme === 'spring');
  document.body.classList.toggle('theme-halloween', theme === 'halloween');
  try { localStorage.setItem('dbk_theme', theme); } catch (e) {}
}
function cycleTheme() {
  theme = THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length];
  applyTheme();
  showToast(`主题：${THEME_NAMES[theme]}`);
}

/* ================= 即时成就弹幕 ================= */
let achieveTimer = null;
function showAchieve(text) {
  const el = $('achieve');
  el.textContent = text;
  el.classList.remove('hidden');
  el.classList.remove('achieve-pop');
  void el.offsetWidth;
  el.classList.add('achieve-pop');
  clearTimeout(achieveTimer);
  achieveTimer = setTimeout(() => el.classList.add('hidden'), 2200);
}
let achievedFlags = {};
function checkAchievements() {
  if (!state || !state.game) return;
  const g = state.game;
  if (state.phase !== 'playing') { achievedFlags = {}; return; }
  for (const sh of g.shots) {
    const key = sh.at + ':' + sh.shooter + ':' + sh.facing;
    if (achievedFlags[key]) continue;
    achievedFlags[key] = true;
    if (sh.hit && g.shots.filter((x) => x.hit).length === 1) showAchieve('🩸 一血！' + (state.seats[sh.shooter] ? state.seats[sh.shooter].nickname : '') + ' 命中目标');
    else if (!sh.hit && g.shots.filter((x) => !x.hit).length === 1) showAchieve('💨 放空炮！第一枪打偏了');
  }
  if (g.meetingsHeld > (achievedFlags._meet || 0)) {
    achievedFlags._meet = g.meetingsHeld;
    showAchieve('📢 第 ' + g.meetingsHeld + ' 次会议召开');
  }
  if (g.corn > 0 && !achievedFlags._corn10 && g.corn >= 10) { achievedFlags._corn10 = true; showAchieve('🌽 苞米上两位数啦！'); }
  if (g.kills > 0 && !achievedFlags._kill) { achievedFlags._kill = true; showAchieve('💀 有玩家出局了'); }
}

/* ================= 开局倒计时仪式 ================= */
let countdownDone = false;
function playCountdown() {
  if (countdownDone) return;
  countdownDone = true;
  const ov = $('countdown-overlay');
  const num = $('countdown-num');
  ov.classList.remove('hidden');
  let n = 3;
  num.textContent = '3';
  sfx('tick');
  const iv = setInterval(() => {
    n--;
    if (n <= 0) { clearInterval(iv); ov.classList.add('hidden'); return; }
    num.textContent = String(n);
    sfx('tick');
  }, 600);
}

/* ================= 屏幕切换 ================= */
function showScreen(name) {
  for (const s of ['screen-home', 'screen-lobby', 'screen-reveal', 'screen-game', 'screen-end']) {
    $(s).classList.toggle('hidden', s !== name);
  }
  curPhase = name;
}

/* ================= SSE 连接 ================= */
let es = null;
let resumeTimer = null;

function connectStream() {
  if (!cred) return;
  if (es) { try { es.close(); } catch (e) {} }
  gotFrame = false;
  es = new EventSource(`/api/stream?room=${encodeURIComponent(cred.room)}&token=${encodeURIComponent(cred.token)}`);
  es.onmessage = (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch (e) { return; }
    gotFrame = true;
    state = msg.state;
    priv = msg.priv;
    frameAt = Date.now();
    frameMclock = (state.game && state.game.mclock) || 0;
    $('conn-banner').classList.add('hidden');
    clearTimeout(resumeTimer);
    onStateEvents();
    render();
  };
  es.onerror = () => {
    if (!cred) { $('conn-banner').classList.add('hidden'); return; }
    $('conn-banner').classList.remove('hidden');
    try { es.close(); } catch (e) {}
    es = null;
    setTimeout(() => { if (cred) connectStream(); }, 2000);
  };
  resumeTimer = setTimeout(() => {
    if (!gotFrame) {
      try { es.close(); } catch (e) {}
      es = null;
      clearCred();
      state = null; priv = null;
      showToast('身份已失效，请重新加入房间');
      render();
    }
  }, 4000);
}

function clearCred() {
  cred = null;
  try { localStorage.removeItem('dbk_session'); } catch (e) {}
}

/* ================= 渲染入口 ================= */
let prevRoomPhase = null;
function render() {
  if (!state) { showScreen('screen-home'); return; }
  if (state.phase !== prevRoomPhase) {
    if (state.phase === 'reveal') revealConfirming = false;
    if (state.phase === 'lobby') revealConfirming = false;
    if (state.phase === 'ended' || state.phase === 'aborted') confettiDone = false;
    if (state.phase === 'playing') {
      lastShotsFired = -1; lastTargetSeat = -1; lastDanceRoundSfx = -1; lastPhaseForSfx = null;
      achievedFlags = {};
      playCountdown();
      // 首次进入对局弹新手引导
      try {
        const done = localStorage.getItem('dbk_tutorial_done') === '1';
        if (!done && $('tutorial-modal').classList.contains('hidden')) openTutorial(true);
      } catch (e) {}
    }
    prevRoomPhase = state.phase;
  }
  if (roomMode !== state.mode) {
    roomMode = state.mode;
    document.body.classList.toggle('mode-disco', state.mode === 'disco');
  }
  switch (state.phase) {
    case 'lobby': renderLobby(); break;
    case 'reveal': renderReveal(); break;
    case 'playing': renderGame(); break;
    case 'ended':
    case 'aborted': renderEnd(); break;
    default: showScreen('screen-home');
  }
}

/* ================= 大厅 ================= */
function renderLobby() {
  showScreen('screen-lobby');
  $('lobby-room').textContent = state.room;
  $('lobby-mode').textContent = state.mode === 'disco' ? '🪩 蹦迪' : '🌽 普通';
  const grid = $('lobby-seats');
  grid.innerHTML = '';
  for (const s of state.seats) {
    const div = document.createElement('div');
    div.className = 'lobby-seat' + (s.nickname ? ' taken' : '') + (s.seat === priv.seat ? ' me' : '');
    div.dataset.seat = s.seat;
    if (s.nickname) {
      const host = s.seat === state.hostSeat ? ' 👑' : '';
      const bot = s.bot ? ' 🤖' : '';
      div.innerHTML = `<div class="who">${esc(s.nickname)}${host}${bot}</div><div class="cap">${s.seat + 1} 号位${s.connected ? '' : ' 📵'}</div>`;
    } else {
      div.innerHTML = `<div>➕ 空位</div>`;
    }
    grid.appendChild(div);
  }
  const isHost = !!priv.host;
  $('lobby-start-wrap').classList.toggle('hidden', !isHost);
  $('lobby-waiting').classList.toggle('hidden', isHost);
  $('btn-settings').classList.toggle('hidden', !isHost);
  const humans = state.seats.filter((s) => s.nickname && !s.bot).length;
  $('btn-start').disabled = humans < 1;
  // 连续局积分
  const scores = state.lobbyScores || [];
  for (const sc of scores) {
    const seatEl = grid.querySelector(`.lobby-seat[data-seat="${sc.seat}"]`);
    if (seatEl && sc.pts > 0) {
      const tag = document.createElement('div');
      tag.className = 'pts-tag';
      tag.textContent = `⭐ ${sc.pts}`;
      seatEl.appendChild(tag);
    }
  }
  // 房主踢人（点真人座位）
  if (priv.host) {
    for (const s of state.seats) {
      if (!s.nickname || s.bot || s.seat === priv.seat) continue;
      const seatEl = grid.querySelector(`.lobby-seat[data-seat="${s.seat}"]`);
      if (!seatEl || seatEl.dataset.kickHooked) continue;
      seatEl.dataset.kickHooked = '1';
      const k = document.createElement('div');
      k.className = 'kick-btn';
      k.textContent = '✕';
      k.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        if (confirm(`把「${s.nickname}」请出房间？`)) {
          await api('/api/kick', { room: cred.room, token: cred.token, target: s.seat });
        }
      });
      seatEl.appendChild(k);
    }
  }
}

/* ================= 身份卡 ================= */
let revealConfirming = false;
function renderReveal() {
  showScreen('screen-reveal');
  const card = $('reveal-card');
  card.classList.add('blurred');
  const role = priv.role;
  const me = state.seats[priv.seat];
  const outfit = me ? `${HAT_NAMES[me.hat]} + ${PROP_EMOJIS[me.prop]}` : '';
  let emoji = '🧑‍🌾', roleName = '好人', desc = '', extra = '';
  if (role === 'boss') {
    emoji = '🕵️'; roleName = '老板';
    desc = '你是老板。找到杀手，把目标的帽色和道具图标发到公屏。别暴露自己！';
    const t = priv.target;
    extra = `<b>接头暗号</b>：①${priv.code[0]} ②${priv.code[1]}<br><b>当前目标</b>：${t ? `${t.avatar} ${esc(t.nickname)}（${HAT_NAMES[t.hat]}＋${PROP_EMOJIS[t.prop]}）` : '—'}`;
  } else if (role === 'killer') {
    emoji = '🔫'; roleName = '杀手';
    desc = '你是杀手。盯住做暗号的人，认他发的线索图标，喊「XX，走你！」完成 3 次击杀。';
    extra = `<b>接头暗号</b>：①${priv.code[0]} ②${priv.code[1]}<br><b>子弹</b>：${priv.bullets} 发（打错也扣！）`;
  } else if (role === 'messenger') {
    emoji = '🕊️'; roleName = '信使';
    desc = '你是信使（好人阵营）。你发的图标对全场<b>匿名</b>——正好搅乱老板的线索！';
    extra = `你的装扮：${outfit}<br>别暴露自己，看准时机发图标带节奏。`;
  } else if (role === 'guard') {
    emoji = '🛡️'; roleName = '保安';
    desc = '你是保安（好人阵营）。一局一次，可以悄悄保护一名玩家——杀手命中他时会被拦下！';
    extra = `你的装扮：${outfit}<br>猜猜老板把谁定成了目标，提前布防。`;
  } else if (role === 'mole') {
    emoji = '🕶️'; roleName = '卧底';
    desc = '你是卧底。表面是好人，但老板和杀手获胜时你跟着得分——投票时帮老板说话！';
    extra = `你的装扮：${outfit}<br>别被看穿，演技就是生命。`;
  } else {
    desc = '你是好人。和同伴掰满 48 根苞米，或在会议上投票指认老板。';
    extra = `你的装扮：${outfit}<br>别人只能用「帽色＋道具」在公屏上形容你。`;
  }
  $('reveal-emoji').textContent = emoji;
  $('reveal-role-name').textContent = roleName;
  $('reveal-desc').textContent = desc;
  $('reveal-extra').innerHTML = extra;
  $('reveal-card').style.borderColor = role === 'boss' ? '#d9a53a' : role === 'killer' ? '#e5484d' : '#4f9d3a';
  // 进度（动态部分只更新文本，避免打断长按）
  const humans = state.seats.filter((s) => s.nickname && !s.bot).length;
  const readyCount = state.seats.filter((s) => s.nickname && !s.bot && s.revealReady).length;
  if (revealConfirming) {
    $('btn-reveal-ready').classList.add('hidden');
  } else {
    $('btn-reveal-ready').classList.remove('hidden');
  }
  updateRevealProgress(humans, readyCount);
}

function updateRevealProgress(humans, readyCount) {
  let text = revealConfirming
    ? `已确认 ${readyCount}/${humans}，等待其他玩家…`
    : `已确认 ${readyCount}/${humans}`;
  if (priv && priv.revealDeadline) {
    const left = Math.max(0, priv.revealDeadline - Date.now());
    text += ` · ${Math.ceil(left / 1000)}s 后自动开始`;
  }
  $('reveal-progress').textContent = text;
}

/* ================= 主界面 ================= */
const ACTION_KEYS = ['拍手', '转圈', '挥手', '鞠躬', '跳舞', '蹲下'];

function inAction() {
  if (!state || !state.game) return false;
  const g = state.game;
  return state.phase === 'playing' && (g.phase === 'action' || g.phase === 'petition');
}

function renderGame() {
  showScreen('screen-game');
  const g = state.game;
  const cfg = g.cfg;
  $('g-room').textContent = state.room;
  $('g-goal').textContent = cfg.cornGoal;
  $('g-corn').textContent = g.corn;
  $('g-cornbar-fill').style.width = `${Math.min(100, (g.corn / cfg.cornGoal) * 100)}%`;
  $('g-meet-dots').textContent = '●'.repeat(Math.max(0, cfg.maxMeetings - g.meetingsHeld)) + '○'.repeat(Math.min(cfg.maxMeetings, g.meetingsHeld));
  const phaseTags = { action: '行动中', petition: '会议申请中', meetingDiscuss: '会议讨论', meetingVote: '投票中', over: '已结束' };
  $('g-phase-tag').textContent = phaseTags[g.phase] || g.phase;

  // 身份任务提示条
  const hint = $('role-hint');
  if (priv.role === 'boss') {
    hint.classList.remove('hidden');
    hint.innerHTML = `<span class="rh-tag boss">🕵️ 老板</span>暗号：<b>①${priv.code ? priv.code[0] : '?'} ②${priv.code ? priv.code[1] : '?'}</b> · 把目标的 <b>帽色+道具</b> 图标发到公屏`;
  } else if (priv.role === 'killer') {
    hint.classList.remove('hidden');
    hint.innerHTML = `<span class="rh-tag killer">🔫 杀手</span>暗号：<b>①${priv.code ? priv.code[0] : '?'} ②${priv.code ? priv.code[1] : '?'}</b> · 剩 <b>${priv.bullets}</b> 发子弹，完成 <b>${cfg.killsNeeded}</b> 杀`;
  } else if (priv.role === 'messenger') {
    hint.classList.remove('hidden');
    hint.innerHTML = `<span class="rh-tag messenger">🕊️ 信使</span>你发的图标<b>匿名</b> · 和好人一起掰满 <b>${cfg.cornGoal}</b> 根，或会议指认老板`;
  } else if (priv.role === 'guard') {
    hint.classList.remove('hidden');
    hint.innerHTML = `<span class="rh-tag guard">🛡️ 保安</span>一局一次<b>布防</b>保护队友 · 掰满 <b>${cfg.cornGoal}</b> 根或指认老板`;
  } else if (priv.role === 'mole') {
    hint.classList.remove('hidden');
    hint.innerHTML = `<span class="rh-tag mole">🕶️ 卧底</span>老板杀手赢你加分 · 投票时<b>掩护老板</b>，演技别穿帮`;
  } else {
    hint.classList.remove('hidden');
    hint.innerHTML = `<span class="rh-tag good">🧑‍🌾 好人</span>掰满 <b>${cfg.cornGoal}</b> 根苞米，或在会议上指认老板`;
  }

  // 保安布防面板
  const gp = $('guard-panel');
  if (priv.role === 'guard') {
    gp.classList.remove('hidden');
    if (priv.guardLeft > 0) {
      gp.innerHTML = `<span>🛡️ 布防机会 ×1</span><button id="btn-guard" class="btn danger small" ${inAction() && !priv.spectator ? '' : 'disabled'}>选择保护对象</button>`;
      const bg = $('btn-guard');
      bg.addEventListener('click', openGuardPicker);
    } else {
      const guarded = priv.guardedSeat != null && state.seats[priv.guardedSeat] ? state.seats[priv.guardedSeat].nickname : '某人';
      gp.innerHTML = `<span>🛡️ 正在保护：<b>${esc(guarded)}</b>（挡下一枪后失效）</span>`;
    }
  } else gp.classList.add('hidden');

  // 旁观席竞猜面板
  const guessP = $('guess-panel');
  if (priv.spectator && state.phase === 'playing' && g.phase !== 'over') {
    guessP.classList.remove('hidden');
    if (priv.myGuess != null && state.seats[priv.myGuess]) {
      guessP.innerHTML = `<span>👁️ 已竞猜老板：<b>${esc(state.seats[priv.myGuess].nickname)}</b>（结算揭晓）</span>`;
    } else {
      guessP.innerHTML = `<span>👁️ 闲着也是闲着——竞猜谁是老板（猜对 +1 分）</span><button id="btn-guess" class="btn small">竞猜</button>`;
      $('btn-guess').addEventListener('click', openGuessPicker);
    }
  } else guessP.classList.add('hidden');

  // 老板目标卡
  const bossCard = $('boss-card');
  if (priv.role === 'boss' && priv.target) {
    const t = priv.target;
    bossCard.classList.remove('hidden');
    if (lastTargetSeat !== t.seat) {
      if (lastTargetSeat >= 0) {
        bossCard.classList.remove('target-new');
        void bossCard.offsetWidth;
        bossCard.classList.add('target-new');
      }
      lastTargetSeat = t.seat;
    }
    bossCard.innerHTML = `<span class="t-emoji">${t.avatar}</span><span>当前目标：<b>${esc(t.nickname)}</b><br><span class="hat h${t.hat}"></span> ${HAT_NAMES[t.hat]} ＋ ${PROP_EMOJIS[t.prop]}</span><span class="shot-tip">把这两条线索发到公屏</span>`;
  } else { bossCard.classList.add('hidden'); lastTargetSeat = -1; }

  // 杀手面板
  const kp = $('killer-panel');
  if (priv.role === 'killer') {
    kp.classList.remove('hidden');
    const cdLeft = Math.max(0, (priv.shotCdUntil || 0) - nowClock());
    const canShoot = inAction() && priv.bullets > 0 && cdLeft <= 0 && !priv.spectator;
    kp.innerHTML = `
      <span>🔫 子弹</span>
      <span class="bullets">${'🔸'.repeat(Math.max(0, priv.bullets || 0))}${'⬜'.repeat(Math.max(0, cfg.bullets - (priv.bullets || 0)))}</span>
      <span class="cd">${cdLeft > 0 ? `冷却 ${Math.ceil(cdLeft / 1000)}s` : ''}</span>
      <button id="btn-open-shot" class="btn danger small" ${canShoot ? '' : 'disabled'}>🔫 开枪</button>`;
    const btn = $('btn-open-shot');
    btn.addEventListener('click', openShotModal);
  } else kp.classList.add('hidden');

  // 舞台
  const stage = $('stage');
  stage.innerHTML = '';
  const now = nowClock();
  const dancing = state.mode === 'disco' && g.dance && g.dance.active;
  for (const s of state.seats) {
    const card = document.createElement('div');
    const isTarget = priv.role === 'boss' && priv.target && priv.target.seat === s.seat;
    card.className = 'player-card' + (s.alive ? '' : ' dead') + (isTarget ? ' target-ring' : '') + (dancing && s.alive ? ' dancing' : '');
    const flags = [];
    if (s.bot) flags.push('🤖');
    if (s.seat === state.hostSeat) flags.push('👑');
    if (!s.connected) flags.push('📵');
    if (!s.alive) flags.push('☠️ 旁观');
    if (s.pressed) flags.push('🌽');
    let bubble = '';
    if (s.lastAction && now - s.lastAction.at < 3000) {
      bubble = `<div class="bubble" data-at="${s.lastAction.at}">${ACTION_EMOJIS[s.lastAction.a] || ''} ${s.lastAction.a}</div>`;
    } else if (s.lastIcon && now - s.lastIcon.at < 3000) {
      const ic = s.lastIcon.i;
      const label = ic[0] === 'h' ? HAT_NAMES[+ic[1]] : PROP_EMOJIS[+ic[1]];
      bubble = `<div class="bubble" data-at="${s.lastIcon.at}">🏷️ ${label}</div>`;
    } else if (s.lastSay && now - s.lastSay.at < 3500) {
      bubble = `<div class="bubble say-bubble" data-at="${s.lastSay.at}">💬 ${esc(s.lastSay.t)}</div>`;
    }
    card.innerHTML = `
      ${bubble}
      <div class="p-emoji">${s.avatar}</div>
      <div class="p-name">${esc(s.nickname || '')}</div>
      <div class="p-outfit"><span class="hat h${s.hat}"></span><span>${PROP_EMOJIS[s.prop] || ''}</span></div>
      <div class="p-flags">${flags.join(' ')}</div>`;
    card.dataset.seat = s.seat;
    stage.appendChild(card);
  }

  // 动作 / 图标按钮
  const actRow = $('act-row');
  actRow.innerHTML = '';
  const canAct = inAction() && !priv.spectator;
  for (const a of cfg.actions) {
    const b = document.createElement('button');
    b.className = 'act-btn';
    b.innerHTML = `<span class="e">${ACTION_EMOJIS[a] || '🎭'}</span>${a}`;
    b.disabled = !canAct;
    b.addEventListener('click', async () => {
      b.disabled = true;
      const r = await api('/api/act', { room: cred.room, token: cred.token, act: a });
      if (r.ok) setTimeout(() => { if (inAction()) b.disabled = false; }, 1300);
      else b.disabled = canAct;
    });
    actRow.appendChild(b);
  }
  const iconRow = $('icon-row');
  iconRow.innerHTML = '';
  const icons = [
    { id: 'h0', label: '红帽', cls: 'hat-h0', mark: '🔴' },
    { id: 'h1', label: '黄帽', cls: 'hat-h1', mark: '🟡' },
    { id: 'h2', label: '蓝帽', cls: 'hat-h2', mark: '🔵' },
    { id: 'h3', label: '绿帽', cls: 'hat-h3', mark: '🟢' },
    { id: 'p0', label: '铃铛', cls: '', mark: '🔔' },
    { id: 'p1', label: '雨伞', cls: '', mark: '☂️' },
  ];
  for (const ic of icons) {
    const b = document.createElement('button');
    b.className = `icon-btn ${ic.cls}`;
    b.innerHTML = `<span class="e">${ic.mark}</span>${ic.label}`;
    b.disabled = !canAct;
    b.addEventListener('click', async () => {
      b.disabled = true;
      const r = await api('/api/icon', { room: cred.room, token: cred.token, icon: ic.id });
      if (r.ok) setTimeout(() => { if (inAction()) b.disabled = false; }, 2600);
      else b.disabled = canAct;
    });
    iconRow.appendChild(b);
  }
  // 快捷语气泡
  const sayRow = $('say-row');
  sayRow.innerHTML = '';
  for (const say of cfg.says) {
    const b = document.createElement('button');
    b.className = 'icon-btn say-btn';
    b.textContent = say;
    b.disabled = !canAct;
    b.addEventListener('click', async () => {
      b.disabled = true;
      const r = await api('/api/say', { room: cred.room, token: cred.token, text: say });
      if (r.ok) { sfx('say'); setTimeout(() => { if (inAction()) b.disabled = false; }, 2600); }
      else b.disabled = canAct;
    });
    sayRow.appendChild(b);
  }

  // 会议申请条 / 按钮
  const meetBtn = $('btn-meeting');
  if (g.petition) {
    $('petition-bar').classList.remove('hidden');
    const p = g.petition;
    const init = state.seats[p.seat];
    const left = Math.max(0, (p.ends - now) / 1000);
    const canResp = priv.canRespond;
    $('petition-bar').innerHTML = `
      <span>📢 ${esc(init ? init.nickname : '?')} 申请开会（${Math.ceil(left)}s）已响应 ${p.responders.length}/${cfg.petitionNeed}</span>
      <button id="btn-respond" class="btn small" ${canResp ? '' : 'disabled'}>👍 响应</button>`;
    const rb = $('btn-respond');
    if (canResp) rb.addEventListener('click', () => api('/api/petitionRespond', { room: cred.room, token: cred.token }));
    meetBtn.disabled = true;
    meetBtn.textContent = '🗳️ 申请进行中';
  } else {
    $('petition-bar').classList.add('hidden');
    meetBtn.disabled = !priv.canPetition;
    meetBtn.textContent = '🗳️ 发起会议';
  }

  // 齐舞横幅 + 开枪特效
  const danceOn = state.mode === 'disco' && g.dance && g.dance.active;
  $('dance-banner').classList.toggle('hidden', !danceOn);
  if (danceOn && g.dance.action) {
    $('dance-banner').textContent = `🪩 齐舞：全场一起${g.dance.action}！`;
  }
  if (lastShotsFired >= 0 && g.shotsFired > lastShotsFired) {
    const shots = g.shots.slice(lastShotsFired);
    for (const sh of shots) {
      triggerShotFlash(sh.hit);
      const card = document.querySelector(`.player-card[data-seat="${sh.facing}"]`);
      if (card) { card.style.animation = 'none'; void card.offsetWidth; card.style.animation = ''; }
    }
  }
  lastShotsFired = g.shotsFired;

  // 采收
  renderHarvest();

  // 事件流
  renderFeed();

  // 会议遮罩
  renderMeeting();
}

function renderHarvest() {
  const g = state.game;
  const cfg = g.cfg;
  const btn = $('btn-harvest');
  const sw = $('sweep-wrap');
  const me = state.seats[priv.seat];
  const rr = nowClock() - g.round.start;
  const sweepOn = rr >= cfg.sweepAt && rr < cfg.sweepAt + cfg.sweepDur;
  const inMeeting = g.phase === 'meetingDiscuss' || g.phase === 'meetingVote';

  if (!inAction() || inMeeting || priv.spectator) {
    sw.classList.add('hidden');
    btn.disabled = true;
    btn.textContent = priv.spectator ? '🌽 旁观中' : '🌽 会议中';
    return;
  }
  if (me.pressed) {
    sw.classList.add('hidden');
    btn.disabled = true;
    btn.textContent = '🌽 本轮已掰';
    return;
  }
  if (sweepOn) {
    sw.classList.remove('hidden');
    const pct = ((rr - cfg.sweepAt) / cfg.sweepDur) * 100;
    $('sweep-fill').style.width = `${Math.min(100, Math.max(0, pct))}%`;
    btn.disabled = false;
    btn.textContent = '🌽 掰！';
  } else {
    sw.classList.add('hidden');
    btn.disabled = true;
    const wait = Math.max(0, cfg.sweepAt - rr);
    btn.textContent = `🌽 等下轮 ${Math.ceil(wait / 1000)}s`;
  }
  if (!btn._hooked) {
    btn._hooked = true;
    btn.addEventListener('click', async () => {
      const r = await api('/api/harvest', { room: cred.room, token: cred.token });
      if (r.ok) {
        const success = r.data && r.data.success;
        sfx(success ? 'corn' : 'cornfail');
        const t = $('harvest-toast');
        t.textContent = success ? '🎉 掰到一根苞米！' : '💔 掰断了，苞米跑了';
        t.classList.remove('hidden');
        setTimeout(() => t.classList.add('hidden'), 1600);
      }
    });
  }
}

function renderFeed() {
  const g = state.game;
  if (!g) return;
  if (feedGameRef !== g) { feedGameRef = g; feedRendered = 0; }
  const feed = $('feed');
  const kindEmoji = { act: '💬', icon: '🏷️', shot: '🔫', harvest: '🌽', meet: '📢', vote: '🗳️', sys: 'ℹ️' };
  const logs = g.logs;
  if (feedRendered === 0) feed.innerHTML = '';
  if (logs.length < feedRendered) { feed.innerHTML = ''; feedRendered = 0; }
  for (let i = feedRendered; i < logs.length; i++) {
    const l = logs[i];
    const div = document.createElement('div');
    div.className = 'feed-item kind-' + l.kind + (l.kind === 'shot' && /命中/.test(l.text) ? ' hit' : '');
    div.textContent = `${kindEmoji[l.kind] || ''} ${l.text}`;
    feed.appendChild(div);
    while (feed.children.length > 80) feed.removeChild(feed.firstChild);
  }
  feedRendered = logs.length;
  if (logs.length) feed.scrollTop = feed.scrollHeight;
}

/* ================= 开枪面板 ================= */
let shotFacing = null;
function openShotModal() {
  shotFacing = null;
  const g = state.game;
  const modal = $('shot-modal');
  modal.classList.remove('hidden');
  modal.querySelector('.modal-card h3').textContent = '🔫 开枪';
  document.querySelectorAll('#shot-modal .shot-step, #shot-modal .shot-picks, #shot-modal .shot-tip').forEach((el) => el.classList.remove('hidden'));
  $('btn-shot-fire').classList.remove('hidden');
  const grid = $('shot-targets');
  grid.innerHTML = '';
  for (const s of state.seats) {
    const c = document.createElement('div');
    c.className = 'mini-card' + (s.alive && s.seat !== priv.seat ? '' : ' disabled');
    c.innerHTML = `<div class="m-emoji">${s.avatar}</div><div class="m-name">${esc(s.nickname)}</div>`;
    if (s.alive && s.seat !== priv.seat) {
      c.addEventListener('click', () => {
        shotFacing = s.seat;
        for (const el of grid.children) el.classList.remove('sel');
        c.classList.add('sel');
        fillNameSelect(s.nickname);
      });
    }
    grid.appendChild(c);
  }
  fillNameSelect('');
  const wordSel = $('shot-word');
  wordSel.innerHTML = g.cfg.words.map((w) => `<option ${w === '走你' ? 'selected' : ''}>${w}</option>`).join('');
  $('btn-shot-fire').onclick = async () => {
    if (shotFacing === null) return showToast('先选择要面对的人');
    const r = await api('/api/shot', {
      room: cred.room, token: cred.token,
      facing: shotFacing,
      name: $('shot-name').value,
      word: $('shot-word').value,
    });
    if (r.ok) modal.classList.add('hidden');
  };
  $('btn-shot-close').onclick = () => modal.classList.add('hidden');
}
function fillNameSelect(preselect) {
  const sel = $('shot-name');
  sel.innerHTML = state.seats.filter((s) => s.nickname).map((s) => `<option ${s.nickname === preselect ? 'selected' : ''}>${esc(s.nickname)}</option>`).join('');
}

function triggerShotFlash(hit) {
  const f = $('shot-flash');
  f.classList.remove('hidden');
  f.classList.remove('hit', 'miss');
  void f.offsetWidth;
  f.classList.add(hit ? 'hit' : 'miss');
  setTimeout(() => f.classList.add('hidden'), 520);
}

/* ================= 保安布防 / 旁观竞猜选择器 ================= */
function openGuardPicker() {
  pickerModal('🛡️ 选择要保护的人', (s) => s.alive && s.seat !== priv.seat, (seat) => {
    api('/api/guard', { room: cred.room, token: cred.token, target: seat });
  });
}
function openGuessPicker() {
  pickerModal('👁️ 竞猜谁是老板', (s) => s.alive && s.seat !== priv.seat, (seat) => {
    api('/api/guess', { room: cred.room, token: cred.token, target: seat });
  });
}
let pickerCallback = null;
function pickerModal(title, filter, cb) {
  pickerCallback = cb;
  const modal = $('shot-modal');
  modal.classList.remove('hidden');
  const card = modal.querySelector('.modal-card');
  card.querySelector('h3').textContent = title;
  const grid = $('shot-targets');
  grid.innerHTML = '';
  for (const s of state.seats) {
    const c = document.createElement('div');
    c.className = 'mini-card' + (filter(s) ? '' : ' disabled');
    c.innerHTML = `<div class="m-emoji">${s.avatar}</div><div class="m-name">${esc(s.nickname)}</div>`;
    if (filter(s)) {
      c.addEventListener('click', () => {
        modal.classList.add('hidden');
        pickerCallback(s.seat);
      });
    }
    grid.appendChild(c);
  }
  document.querySelectorAll('#shot-modal .shot-step, #shot-modal .shot-picks, #shot-modal .shot-tip').forEach((el) => el.classList.add('hidden'));
  $('btn-shot-fire').classList.add('hidden');
  $('btn-shot-close').onclick = () => {
    modal.classList.add('hidden');
    document.querySelectorAll('#shot-modal .shot-step, #shot-modal .shot-picks, #shot-modal .shot-tip').forEach((el) => el.classList.remove('hidden'));
    $('btn-shot-fire').classList.remove('hidden');
  };
}

/* ================= 会议 ================= */
let mtSelected = null;
function renderMeeting() {
  const g = state.game;
  const modal = $('meeting-modal');
  const inMeeting = g && g.meeting && (g.phase === 'meetingDiscuss' || g.phase === 'meetingVote');
  if (!inMeeting) { lastMeetingN = 0; modal.classList.add('hidden'); return; }
  if (g.meeting.n !== lastMeetingN) { lastMeetingN = g.meeting.n; mtSelected = null; }
  modal.classList.remove('hidden');
  const m = g.meeting;
  $('mt-title').textContent = `第 ${m.n} 次会议`;
  const left = meetingLeft();
  $('mt-timer').textContent = g.phase === 'meetingDiscuss'
    ? `💬 讨论 ${Math.ceil(left / 1000)}s`
    : `🗳️ 投票 ${Math.ceil(left / 1000)}s`;

  const discuss = $('mt-discuss');
  const vote = $('mt-vote');
  if (g.phase === 'meetingDiscuss') {
    discuss.classList.remove('hidden');
    vote.classList.add('hidden');
    // 时间线标签切换
    const showTimeline = discuss.dataset.tab === 'timeline';
    $('mt-chat').classList.toggle('hidden', showTimeline);
    $('mt-timeline').classList.toggle('hidden', !showTimeline);
    $('mt-tab-chat').classList.toggle('sel', !showTimeline);
    $('mt-tab-chat').classList.toggle('ghost', showTimeline);
    $('mt-tab-timeline').classList.toggle('sel', showTimeline);
    $('mt-tab-timeline').classList.toggle('ghost', !showTimeline);
    if (showTimeline) renderMeetingTimeline();
    const chat = $('mt-chat');
    if (chat._count !== m.chat.length) {
      chat._count = m.chat.length;
      chat.innerHTML = '';
      for (const line of m.chat) {
        const s = state.seats[line.seat];
        const div = document.createElement('div');
        div.className = 'mt-line' + (line.seat === priv.seat ? ' me' : '');
        div.innerHTML = `<span class="who">${esc(s ? s.nickname : '?')}</span><br>${esc(line.text)}`;
        chat.appendChild(div);
      }
      chat.scrollTop = chat.scrollHeight;
    }
    const input = $('mt-chat-input');
    const canChat = !priv.spectator;
    input.disabled = !canChat;
    $('btn-mt-send').disabled = !canChat;
  } else {
    discuss.classList.add('hidden');
    vote.classList.remove('hidden');
    const grid = $('mt-vote-grid');
    const myVoteDone = state.seats[priv.seat].voted;
    grid.innerHTML = '';
    for (const s of state.seats) {
      if (!s.alive) continue;
      const c = document.createElement('div');
      c.className = 'mini-card' + (mtSelected === s.seat ? ' sel' : '') + (myVoteDone ? ' disabled' : '');
      const myChoice = myVoteDone && priv.myVote === s.seat;
      c.innerHTML = `<div class="m-emoji">${s.avatar}</div><div class="m-name">${esc(s.nickname)}${myChoice ? ' ✓' : ''}</div>`;
      if (!myVoteDone) c.addEventListener('click', () => { mtSelected = s.seat; renderMeeting(); });
      grid.appendChild(c);
    }
    $('mt-vote-status').textContent = myVoteDone
      ? `已投票 ${m.votesCount}/${m.aliveCount}${priv.myVote == null || priv.myVote < 0 ? '（你弃权了）' : ''}`
      : `已投票 ${m.votesCount}/${m.aliveCount}`;
    $('btn-mt-confirm').disabled = myVoteDone || mtSelected === null;
    $('btn-mt-abstain').disabled = myVoteDone;
  }
  if (!modal._hooked) {
    modal._hooked = true;
    $('btn-mt-send').addEventListener('click', sendChat);
    $('mt-chat-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') sendChat(); });
    $('btn-mt-confirm').addEventListener('click', () => {
      if (mtSelected !== null) api('/api/vote', { room: cred.room, token: cred.token, choice: mtSelected });
    });
    $('btn-mt-abstain').addEventListener('click', () => api('/api/vote', { room: cred.room, token: cred.token, choice: null }));
    const presets = ['刚才谁在发图标？', '杀手已暴露，找老板！', '我怀疑发图标的人', '这轮先弃权看看'];
    const pw = $('mt-presets');
    pw.innerHTML = presets.map((p) => `<button class="btn small preset" data-t="${esc(p)}">${esc(p)}</button>`).join('');
    pw.querySelectorAll('.preset').forEach((b) => b.addEventListener('click', () => {
      api('/api/chat', { room: cred.room, token: cred.token, text: b.dataset.t });
    }));
  }
}
function renderMeetingTimeline() {
  const tl = $('mt-timeline');
  const events = (state.game.meeting && state.game.meeting.events) || [];
  const kindEmoji = { act: '💬', icon: '🏷️', say: '💬' };
  if (tl._count === events.length) return;
  tl._count = events.length;
  tl.innerHTML = '';
  for (const e of events) {
    const div = document.createElement('div');
    div.className = 'replay-item';
    div.innerHTML = `<span class="r-time">${fmtTime(e.at)}</span>${kindEmoji[e.kind] || ''} ${esc(e.text)}`;
    tl.appendChild(div);
  }
  tl.scrollTop = tl.scrollHeight;
}
function sendChat() {
  const input = $('mt-chat-input');
  const text = input.value.trim();
  if (!text) return;
  input.value = '';
  api('/api/chat', { room: cred.room, token: cred.token, text });
}

/* ================= 结算 ================= */
function renderEnd() {
  showScreen('screen-end');
  const g = state.game;
  const banner = $('end-banner');
  if (state.phase === 'aborted') {
    banner.textContent = '⚠️ 本局流局';
    banner.className = 'end-banner aborted';
  } else if (g.win === 'killers') {
    banner.textContent = '💀 老板与杀手获胜！';
    banner.className = 'end-banner killers';
  } else if (g.win === 'good') {
    banner.textContent = '🎉 好人获胜！';
    banner.className = 'end-banner good';
  } else {
    banner.textContent = '对局结束';
    banner.className = 'end-banner';
  }
  $('end-reason').textContent = g.winReason || '';
  if (!confettiDone && state.phase === 'ended' && g.win !== 'aborted' && g.win) {
    confettiDone = true;
    spawnConfetti();
  }
  // 称号
  const awards = g.awards || [];
  $('end-awards').innerHTML = awards.length
    ? awards.map((a) => `<span class="award-chip">🏅 ${esc(state.seats[a.seat].nickname)} · ${esc(a.title)}</span>`).join('')
    : '';
  // 积分
  const scores = g.scores || [];
  if (scores.length) {
    const rows = scores.slice().sort((x, y) => y.pts - x.pts)
      .map((s) => `<tr><td>${esc(s.nickname)}</td><td>⭐ ${s.pts}</td></tr>`).join('');
    const el = document.createElement('div');
    el.className = 'end-section';
    el.innerHTML = `<h4>🏆 本房累计积分</h4><table class="recap-table"><tr><th>玩家</th><th>积分</th></tr>${rows}</table>`;
    $('end-awards').appendChild(el);
  }
  const body = $('end-body');
  body.innerHTML = '';

  const section = (title, inner) => {
    const d = document.createElement('div');
    d.className = 'end-section';
    d.innerHTML = `<h4>${title}</h4>${inner}`;
    body.appendChild(d);
  };

  if (g.identities) {
    const roleNameMap = { good: '好人', boss: '老板', killer: '杀手', messenger: '信使', guard: '保安', mole: '卧底' };
    let rows = g.identities.map((id) => {
      const s = state.seats[id.seat];
      const roleName = roleNameMap[id.role] || id.role;
      return `<tr><td>${s.avatar}</td><td>${esc(id.nickname)}${id.bot ? ' 🤖' : ''}</td>
        <td><span class="hat h${s.hat}"></span>${HAT_NAMES[s.hat]}</td><td>${PROP_EMOJIS[s.prop]}</td>
        <td><span class="role-tag ${id.role}">${roleName}</span></td></tr>`;
    }).join('');
    section('🃏 身份公开', `<table class="recap-table"><tr><th></th><th>昵称</th><th>帽色</th><th>道具</th><th>身份</th></tr>${rows}</table>`);
  }
  if (g.guesses && g.guesses.length) {
    let rows = g.guesses.map((gs) => `<tr><td>${esc(gs.nickname)}</td><td>${esc(gs.guessed)}</td><td>${gs.right ? '✅ 猜对 +1 分' : '❌ 猜错'}</td></tr>`).join('');
    section('👁️ 旁观席竞猜', `<table class="recap-table"><tr><th>竞猜者</th><th>猜的是</th><th>结果</th></tr>${rows}</table>`);
  }
  if (g.targets && g.targets.length) {
    let rows = g.targets.map((t) => `<tr><td>第 ${t.n} 目标</td><td>${esc(t.nickname)}</td><td><span class="hat h${t.hat}"></span>${HAT_NAMES[t.hat]}</td><td>${PROP_EMOJIS[t.prop]}</td><td>${t.hit ? '💥 被击杀' : '存活到终局'}</td></tr>`).join('');
    section('🎯 历次目标', `<table class="recap-table"><tr><th>序号</th><th>昵称</th><th>帽色</th><th>道具</th><th>结果</th></tr>${rows}</table>`);
  }
  if (g.shots && g.shots.length) {
    let rows = g.shots.map((sh) => {
      const shooter = state.seats[sh.shooter];
      const facing = state.seats[sh.facing];
      return `<tr><td>${fmtTime(sh.at)}</td><td>${esc(shooter.nickname)}</td><td>${esc(facing.nickname)}</td><td>「${esc(sh.name)}，${esc(sh.word)}！」</td><td>${sh.hit ? '💥 命中' : '未命中'}</td></tr>`;
    }).join('');
    section('🔫 每枪结果', `<table class="recap-table"><tr><th>时间</th><th>开枪者</th><th>面对</th><th>喊话</th><th>结果</th></tr>${rows}</table>`);
  }
  if (g.harvestLog && g.harvestLog.length) {
    let rows = g.harvestLog.map((h) => `<tr><td>第 ${h.n} 轮</td><td>+${h.gain}</td><td>${h.total}/${g.cfg.cornGoal}</td></tr>`).join('');
    section('🌽 苞米记录', `<table class="recap-table"><tr><th>轮次</th><th>本轮收获</th><th>累计</th></tr>${rows}</table>`);
  }
  if (g.voteLog && g.voteLog.length) {
    let inner = g.voteLog.map((v) => {
      const votes = Object.keys(v.votes).map((name) => `<tr><td>${esc(name)}</td><td>${esc(v.votes[name])}</td></tr>`).join('');
      return `<p style="font-weight:700;margin:6px 0">第 ${v.n} 次会议：${esc(v.result)}</p><table class="recap-table"><tr><th>投票人</th><th>投给</th></tr>${votes}</table>`;
    }).join('');
    section('🗳️ 投票记录', inner);
  }

  const actions = $('end-actions');
  const reportBtn = `<button id="btn-report" class="btn">📸 生成战报图</button>`;
  if (priv.host) {
    actions.innerHTML = `${reportBtn}<button id="btn-again" class="btn primary big">🔄 再来一局</button>`;
    $('btn-again').addEventListener('click', () => api('/api/again', { room: cred.room, token: cred.token }));
  } else {
    actions.innerHTML = `${reportBtn}<p class="waiting">等待房主重开…</p><button id="btn-leave2" class="btn ghost">🚪 离开房间</button>`;
    $('btn-leave2').addEventListener('click', leaveRoom);
  }
  $('btn-report').addEventListener('click', makeBattleReport);
  // 高光回放
  buildReplay();
}

/* ================= 每秒动态刷新 ================= */
setInterval(() => {
  if (curPhase === 'screen-game') {
    if (state && state.game) {
      const g = state.game;
      $('g-time').textContent = (g.phase === 'meetingDiscuss' || g.phase === 'meetingVote')
        ? fmtTime(meetingLeft()) : fmtTime(actionLeft());
      renderHarvest();
      const kp = $('killer-panel');
      if (!kp.classList.contains('hidden') && priv && priv.role === 'killer') {
        const cdLeft = Math.max(0, (priv.shotCdUntil || 0) - nowClock());
        const cdEl = kp.querySelector('.cd');
        if (cdEl) cdEl.textContent = cdLeft > 0 ? `冷却 ${Math.ceil(cdLeft / 1000)}s` : '';
      }
      if (g.petition && !$('petition-bar').classList.contains('hidden')) {
        const left = Math.max(0, (g.petition.ends - nowClock()) / 1000);
        const first = $('petition-bar').querySelector('span');
        if (first) first.textContent = first.textContent.replace(/（\d+s）/g, `（${Math.ceil(left)}s）`);
      }
      renderMeeting();
      renderFeed();
      // 舞台气泡过期自动移除
      const now = nowClock();
      document.querySelectorAll('.player-card .bubble').forEach((b) => {
        if (now - (+b.dataset.at || 0) >= 3000) b.remove();
      });
      // 齐舞横幅与卡片舞蹈动画（本地推算，帧间平滑）
      const gg = state.game;
      const dancing = state.mode === 'disco' && gg && !gg.win &&
        gg.phase !== 'meetingDiscuss' && gg.phase !== 'meetingVote' &&
        (now - gg.round.start) >= 0 && (now - gg.round.start) < (gg.cfg.danceDur || 3000);
      $('dance-banner').classList.toggle('hidden', !dancing);
      if (dancing && gg.dance && gg.dance.action) {
        $('dance-banner').textContent = `🪩 齐舞：全场一起${gg.dance.action}！`;
      }
      document.querySelectorAll('.player-card').forEach((card) => {
        const seat = state.seats[+card.dataset.seat];
        if (seat) card.classList.toggle('dancing', dancing && seat.alive);
      });
    }
  } else if (curPhase === 'screen-reveal' && state) {
    const humans = state.seats.filter((s) => s.nickname && !s.bot).length;
    const readyCount = state.seats.filter((s) => s.nickname && !s.bot && s.revealReady).length;
    updateRevealProgress(humans, readyCount);
  }
}, 200);

function spawnConfetti() {
  const wrap = $('confetti');
  wrap.innerHTML = '';
  const colors = ['#f0a32a', '#e5484d', '#4f9d3a', '#4a90d9', '#b388ff', '#ff5fc2', '#ffd24a'];
  for (let i = 0; i < 90; i++) {
    const p = document.createElement('div');
    p.className = 'confetti-piece';
    p.style.left = Math.random() * 100 + '%';
    p.style.background = colors[i % colors.length];
    p.style.animationDuration = (2.2 + Math.random() * 2.4) + 's';
    p.style.animationDelay = (Math.random() * 1.4) + 's';
    p.style.transform = `rotate(${Math.random() * 360}deg)`;
    wrap.appendChild(p);
  }
  setTimeout(() => { wrap.innerHTML = ''; }, 6500);
}

/* ================= 音效与震动（WebAudio 合成，零素材） ================= */
let audioCtx = null;
let muted = (() => { try { return localStorage.getItem('dbk_muted') === '1'; } catch (e) { return false; } })();

function ensureAudio() {
  if (!audioCtx) { try { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) {} }
  if (audioCtx && audioCtx.state === 'suspended') { try { audioCtx.resume(); } catch (e) {} }
}

function tone(freq, dur, type, vol, delay, slideTo) {
  if (muted || !audioCtx) return;
  const t0 = audioCtx.currentTime + (delay || 0);
  const osc = audioCtx.createOscillator();
  const gain = audioCtx.createGain();
  osc.type = type || 'sine';
  osc.frequency.setValueAtTime(freq, t0);
  if (slideTo) osc.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), t0 + dur);
  gain.gain.setValueAtTime(vol || 0.2, t0);
  gain.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
  osc.connect(gain).connect(audioCtx.destination);
  osc.start(t0); osc.stop(t0 + dur + 0.02);
}

function noiseBurst(dur, vol, delay) {
  if (muted || !audioCtx) return;
  const t0 = audioCtx.currentTime + (delay || 0);
  const len = Math.floor(audioCtx.sampleRate * dur);
  const buf = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const src = audioCtx.createBufferSource();
  src.buffer = buf;
  const gain = audioCtx.createGain();
  gain.gain.setValueAtTime(vol || 0.3, t0);
  gain.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
  src.connect(gain).connect(audioCtx.destination);
  src.start(t0);
}

function sfx(name) {
  if (muted) return;
  ensureAudio();
  switch (name) {
    case 'shot': noiseBurst(0.18, 0.5); tone(150, 0.22, 'square', 0.22, 0, 55); break;
    case 'hit': tone(880, 0.15, 'triangle', 0.3); tone(1318, 0.22, 'triangle', 0.25, 0.08); tone(1760, 0.3, 'triangle', 0.2, 0.16); break;
    case 'miss': noiseBurst(0.25, 0.3); tone(90, 0.3, 'sawtooth', 0.15, 0, 45); break;
    case 'corn': tone(660, 0.12, 'triangle', 0.25); tone(990, 0.14, 'triangle', 0.22, 0.09); break;
    case 'cornfail': tone(200, 0.18, 'sawtooth', 0.12, 0, 120); break;
    case 'bell': tone(523, 0.4, 'sine', 0.25); tone(784, 0.5, 'sine', 0.2, 0.12); break;
    case 'vote': tone(440, 0.08, 'square', 0.12); break;
    case 'say': tone(1200, 0.06, 'sine', 0.1); break;
    case 'win': [523, 659, 784, 1046].forEach((f, i) => tone(f, 0.22, 'triangle', 0.22, i * 0.12)); break;
    case 'lose': [392, 330, 262, 196].forEach((f, i) => tone(f, 0.3, 'sawtooth', 0.15, i * 0.18)); break;
    case 'dance': for (let i = 0; i < 12; i++) { tone(90 + (i % 4 === 0 ? 40 : 0), 0.09, 'sine', 0.3, i * 0.25); tone(i % 2 ? 330 : 440, 0.07, 'square', 0.08, i * 0.25 + 0.06); } break;
    case 'tick': tone(1000, 0.04, 'square', 0.08); break;
  }
}

function vibrate(ms) {
  try { if (navigator.vibrate) navigator.vibrate(ms); } catch (e) {}
}

function toggleMute() {
  muted = !muted;
  try { localStorage.setItem('dbk_muted', muted ? '1' : '0'); } catch (e) {}
  $('btn-mute').textContent = muted ? '🔇' : '🔊';
  if (!muted) { ensureAudio(); sfx('vote'); }
}

/* ================= 新手引导 ================= */
const TUTORIAL_STEPS = [
  { t: '🌽 这是什么游戏？', b: '8 人局里有 <b>6 好人、1 老板、1 杀手</b>。老板和杀手开局互不认识，要靠暗号在所有人眼皮底下接头。' },
  { t: '🕵️ 老板要做什么', b: '老板先做<b>两步接头暗号</b>（如先拍手再转圈）让杀手认出自己，再把目标的两条线索——<b>帽色图标 + 道具图标</b>——发到公屏。别发名字！' },
  { t: '🔫 杀手要做什么', b: '杀手盯住做暗号的人，采信他发的线索锁定目标，然后喊「<b>XX，走你！</b>」完成 3 次击杀。打错也扣子弹，15 秒冷却。' },
  { t: '🧑‍🌾 好人要做什么', b: '好人<b>掰苞米</b>：每 20 秒一轮，进度条进绿色区时点「掰！」。收满 48 根就赢；也可以在<b>会议</b>上投票指认老板（存活半数以上）。' },
  { t: '🗳️ 会议与胜负', b: '全局最多 2 次会议：30 秒行动后可发起，凑 2 人响应即开。指中老板好人立即获胜；杀手完成 3 杀则老板杀手获胜。' },
];
let tutStep = 0;
function openTutorial(first) {
  tutStep = 0;
  $('tutorial-modal').classList.remove('hidden');
  renderTutStep();
  if (first) $('btn-tut-close').textContent = '跳过';
  else $('btn-tut-close').textContent = '关闭';
}
function renderTutStep() {
  const s = TUTORIAL_STEPS[tutStep];
  $('tut-title').textContent = s.t;
  $('tut-body').innerHTML = s.b;
  $('tut-dots').textContent = TUTORIAL_STEPS.map((_, i) => (i === tutStep ? '●' : '○')).join(' ');
  $('btn-tut-prev').disabled = tutStep === 0;
  $('btn-tut-next').textContent = tutStep === TUTORIAL_STEPS.length - 1 ? '开玩！' : '下一步';
}
function tutNext() {
  if (tutStep < TUTORIAL_STEPS.length - 1) { tutStep++; renderTutStep(); }
  else closeTutorial(true);
}
function closeTutorial(done) {
  $('tutorial-modal').classList.add('hidden');
  if (done) { try { localStorage.setItem('dbk_tutorial_done', '1'); } catch (e) {} }
}

/* ================= 房间设置面板 ================= */
const SCALE_TABLE = { 6: [2, 3, 32], 7: [3, 4, 40], 8: [3, 4, 48], 9: [3, 5, 56], 10: [3, 5, 64] };
function openSettings() {
  if (!state || !state.settings) return;
  const st = state.settings;
  $('set-seats').value = String(st.seats);
  $('set-time').value = String(Math.round(st.actionTime / 1000));
  $('set-meetings').value = String(st.maxMeetings);
  $('set-botlevel').value = st.botLevel;
  $('set-roles').value = st.rolesMode || 'classic';
  $('set-password').value = '';
  $('set-password').placeholder = st.hasPassword ? '已设密码（留空则保留）' : '4 位数字（留空不加锁）';
  updateSettingsSummary();
  $('settings-modal').classList.remove('hidden');
}
function updateSettingsSummary() {
  const n = +$('set-seats').value;
  const [k, b, c] = SCALE_TABLE[n];
  const roles = $('set-roles').value === 'advanced' ? ' · 扩展身份包' : '';
  $('set-summary').textContent = `按 ${n} 人自动缩放：击杀 ${k} · 子弹 ${b} · 苞米目标 ${c}${roles}`;
}
async function saveSettings() {
  const r = await api('/api/settings', {
    room: cred.room, token: cred.token,
    seats: +$('set-seats').value,
    actionTime: +$('set-time').value * 1000,
    maxMeetings: +$('set-meetings').value,
    botLevel: $('set-botlevel').value,
    rolesMode: $('set-roles').value,
    password: $('set-password').value.trim(),
  });
  if (r.ok) $('settings-modal').classList.add('hidden');
}

/* ================= 音效 / 状态联动 ================= */
let lastPhaseForSfx = null;
let lastShotCountSfx = -1;
let lastTargetForSfx = -1;
let lastDanceRoundSfx = -1;
function onStateEvents() {
  if (!state || !state.game) return;
  const g = state.game;
  checkAchievements();
  if (state.phase !== lastPhaseForSfx) {
    if (state.phase === 'playing' && g.phase === 'meetingDiscuss') { sfx('bell'); vibrate(300); }
    if (state.phase === 'ended') { g.win === 'good' ? sfx('win') : g.win === 'killers' ? sfx('lose') : sfx('lose'); vibrate(200); }
    lastPhaseForSfx = state.phase;
  }
  if (g.shotsFired > lastShotCountSfx) {
    const newShots = g.shots.slice(lastShotCountSfx);
    for (const sh of newShots) { sfx('shot'); if (sh.hit) { sfx('hit'); vibrate(180); } else sfx('miss'); }
    lastShotCountSfx = g.shotsFired;
  }
  if (state.mode === 'disco' && g.dance && g.dance.round !== lastDanceRoundSfx && g.dance.round >= 1 && g.dance.active) {
    lastDanceRoundSfx = g.dance.round;
    sfx('dance');
  }
}
/* ================= 高光回放 ================= */
let replayTimer = null;
let replaySpeed = 2;
let replayIndex = -1;
function buildReplay() {
  stopReplay();
  const tl = $('replay-timeline');
  tl.innerHTML = '';
  const events = (state.game && state.game.timeline) || [];
  const kindEmoji = { act: '💬', icon: '🏷️', shot: '🔫', harvest: '🌽', meet: '📢', vote: '🗳️', sys: 'ℹ️', say: '💬' };
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    const div = document.createElement('div');
    div.className = 'replay-item' + (e.kind === 'shot' ? ' r-shot' : '');
    div.dataset.idx = i;
    div.innerHTML = `<span class="r-time">${fmtTime(e.at)}</span>${kindEmoji[e.kind] || ''} ${esc(e.text)}`;
    tl.appendChild(div);
  }
  replayIndex = -1;
  $('btn-replay').textContent = '▶ 播放';
}
function stopReplay() {
  if (replayTimer) { clearInterval(replayTimer); replayTimer = null; }
  document.querySelectorAll('.replay-item.on').forEach((el) => el.classList.remove('on'));
}
function startReplay() {
  const tl = $('replay-timeline');
  const items = tl.querySelectorAll('.replay-item');
  if (!items.length) return showToast('本局没有可回放的事件');
  if (replayTimer) { stopReplay(); $('btn-replay').textContent = '▶ 播放'; return; }
  replayIndex = -1;
  $('btn-replay').textContent = '⏸ 暂停';
  replayTimer = setInterval(() => {
    if (replayIndex >= 0) items[replayIndex].classList.remove('on');
    replayIndex++;
    if (replayIndex >= items.length) {
      stopReplay();
      $('btn-replay').textContent = '▶ 重播';
      return;
    }
    const el = items[replayIndex];
    el.classList.add('on');
    el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, 350 / replaySpeed);
}
function toggleReplaySpeed() {
  replaySpeed = replaySpeed === 1 ? 2 : replaySpeed === 2 ? 4 : 1;
  $('btn-replay-speed').textContent = replaySpeed + '×';
  if (replayTimer) { stopReplay(); replayIndex = -1; startReplay(); }
}

/* ================= 战报图（canvas 生成） ================= */
function makeBattleReport() {
  const g = state.game;
  if (!g) return;
  const cv = document.createElement('canvas');
  cv.width = 640; cv.height = 900;
  const ctx = cv.getContext('2d');
  const grad = ctx.createLinearGradient(0, 0, 0, 900);
  grad.addColorStop(0, '#ffc14d'); grad.addColorStop(1, '#f0a32a');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 640, 900);
  ctx.fillStyle = 'rgba(255,255,255,.88)';
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(24, 24, 592, 852, 26);
  else ctx.rect(24, 24, 592, 852);
  ctx.fill();
  ctx.fillStyle = '#5c3513';
  ctx.textAlign = 'center';
  ctx.font = '900 44px sans-serif';
  ctx.fillText('🌽 笨蛋杀手', 320, 96);
  const winText = state.phase === 'aborted' ? '本局流局' : g.win === 'good' ? '🎉 好人获胜' : '💀 老板与杀手获胜';
  ctx.fillStyle = state.phase === 'aborted' ? '#666' : g.win === 'good' ? '#3f8c2b' : '#a31b22';
  ctx.font = '900 34px sans-serif';
  ctx.fillText(winText, 320, 158);
  ctx.fillStyle = '#7a4a1e';
  ctx.font = '600 20px sans-serif';
  ctx.fillText(g.winReason || '', 320, 192);
  let y = 240;
  const drawSection = (title, rows) => {
    ctx.textAlign = 'left';
    ctx.fillStyle = '#5c3513';
    ctx.font = '900 22px sans-serif';
    ctx.fillText(title, 56, y);
    y += 16;
    ctx.font = '600 18px sans-serif';
    ctx.fillStyle = '#7a4a1e';
    for (const line of rows) {
      const wrapped = wrapText(ctx, line, 500, 2);
      for (const w of wrapped) { ctx.fillText(w, 56, y + 24); y += 27; }
    }
    y += 20;
  };
  if (g.awards && g.awards.length) {
    drawSection('🏅 称号', g.awards.map((a) => `${state.seats[a.seat].nickname}：${a.title}`));
  }
  if (g.identities) {
    drawSection('🃏 身份', g.identities.map((id) => `${id.nickname}：${{ good: '好人', boss: '老板', killer: '杀手' }[id.role]}${id.bot ? '（机器人）' : ''}`));
  }
  if (g.shots && g.shots.length) {
    drawSection('🔫 每枪结果', g.shots.map((sh) => `${state.seats[sh.shooter].nickname} → ${state.seats[sh.facing].nickname}「${sh.name}，${sh.word}！」${sh.hit ? ' 💥命中' : ' 未命中'}`));
  }
  ctx.textAlign = 'center';
  ctx.fillStyle = '#a8895a';
  ctx.font = '600 16px sans-serif';
  ctx.fillText(`房间 ${state.room} · ${new Date().toLocaleString('zh-CN')} · 再来一局，笨蛋杀手！`, 320, 858);
  const a = document.createElement('a');
  a.download = `笨蛋杀手战报_${state.room}.png`;
  a.href = cv.toDataURL('image/png');
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  showToast('战报图已生成并下载');
}
function wrapText(ctx, text, maxW, maxLines) {
  const out = [];
  let cur = '';
  for (const ch of text) {
    if (ctx.measureText(cur + ch).width > maxW) { out.push(cur); cur = ch; if (out.length >= maxLines) break; }
    else cur += ch;
  }
  if (cur && out.length < maxLines) out.push(cur);
  if (out.length < maxLines && out.join('').length < text.length) out[out.length - 1] += '…';
  return out;
}

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function saveSession() {
  try { localStorage.setItem('dbk_session', JSON.stringify(cred)); } catch (e) {}
}

async function createRoom() {
  const nick = $('nick-input').value.trim();
  if (!nick) return showToast('先输入昵称');
  const r = await api('/api/create', { nickname: nick, mode: selectedMode });
  if (r.ok) { cred = r.data; saveSession(); connectStream(); }
}

async function joinRoom() {
  const nick = $('nick-input').value.trim();
  const room = $('room-input').value.trim();
  const password = $('pwd-input').value.trim();
  if (!nick) return showToast('先输入昵称');
  if (!room) return showToast('输入 4 位房间码');
  const r = await api('/api/join', { room, nickname: nick, password });
  if (r.ok) { cred = r.data; saveSession(); connectStream(); }
}

async function leaveRoom() {
  if (cred) await api('/api/leave', { room: cred.room, token: cred.token });
  clearCred();
  state = null; priv = null;
  showScreen('screen-home');
}

function copyInvite() {
  const url = `${location.origin}/?room=${state.room}`;
  const done = () => showToast('邀请链接已复制，发给好友吧！');
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(url).then(done).catch(() => fallbackCopy(url, done));
  } else fallbackCopy(url, done);
}
function fallbackCopy(text, done) {
  const ta = document.createElement('textarea');
  ta.value = text;
  document.body.appendChild(ta);
  ta.select();
  try { document.execCommand('copy'); done(); } catch (e) { showToast('复制失败：' + text); }
  document.body.removeChild(ta);
}

function initEvents() {
  $('btn-create').addEventListener('click', createRoom);
  $('btn-join').addEventListener('click', joinRoom);
  document.querySelectorAll('#mode-select .mode-card').forEach((el) => {
    el.addEventListener('click', () => {
      selectedMode = el.dataset.mode;
      document.querySelectorAll('#mode-select .mode-card').forEach((x) => x.classList.toggle('sel', x === el));
    });
  });
  // 音效与引导
  $('btn-mute').textContent = muted ? '🔇' : '🔊';
  $('btn-mute').addEventListener('click', toggleMute);
  $('btn-help').addEventListener('click', () => openTutorial(false));
  document.addEventListener('pointerdown', () => ensureAudio(), { once: true });
  // 设置面板
  $('btn-settings').addEventListener('click', openSettings);
  $('btn-settings-save').addEventListener('click', saveSettings);
  $('btn-settings-close').addEventListener('click', () => $('settings-modal').classList.add('hidden'));
  $('set-seats').addEventListener('change', updateSettingsSummary);
  // 快捷语
  $('btn-say-toggle').addEventListener('click', () => $('say-row').classList.toggle('hidden'));
  // 新手引导
  $('btn-tut-next').addEventListener('click', tutNext);
  $('btn-tut-prev').addEventListener('click', () => { if (tutStep > 0) { tutStep--; renderTutStep(); } });
  $('btn-tut-close').addEventListener('click', () => closeTutorial(true));
  // 回放
  $('btn-replay').addEventListener('click', startReplay);
  $('btn-replay-speed').addEventListener('click', toggleReplaySpeed);
  // 主题 / 二维码 / 会议时间线
  $('btn-theme').addEventListener('click', cycleTheme);
  $('btn-qr').addEventListener('click', openQR);
  $('btn-qr-close').addEventListener('click', () => $('qr-modal').classList.add('hidden'));
  $('mt-tab-chat').addEventListener('click', () => { $('mt-discuss').dataset.tab = 'chat'; renderMeeting(); });
  $('mt-tab-timeline').addEventListener('click', () => { $('mt-discuss').dataset.tab = 'timeline'; renderMeeting(); });
  $('set-roles').addEventListener('change', updateSettingsSummary);
  $('room-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') joinRoom(); });
  $('nick-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') createRoom(); });
  $('btn-start').addEventListener('click', () => api('/api/start', { room: cred.room, token: cred.token }));
  $('btn-leave').addEventListener('click', leaveRoom);
  $('btn-copy').addEventListener('click', copyInvite);
  $('btn-meeting').addEventListener('click', () => api('/api/petition', { room: cred.room, token: cred.token }));
  $('btn-reveal-ready').addEventListener('click', async () => {
    const r = await api('/api/revealReady', { room: cred.room, token: cred.token });
    if (r.ok) revealConfirming = true;
  });
  // 身份卡：长按查看
  const card = $('reveal-card');
  const show = () => card.classList.remove('blurred');
  const hide = () => card.classList.add('blurred');
  card.addEventListener('pointerdown', show);
  card.addEventListener('pointerup', hide);
  card.addEventListener('pointerleave', hide);
  card.addEventListener('contextmenu', (e) => e.preventDefault());
}

function openQR() {
  const url = `${location.origin}/?room=${state.room}`;
  $('qr-url').textContent = url;
  $('qr-modal').classList.remove('hidden');
  try {
    drawQR(url, $('qr-canvas'));
  } catch (e) {
    showToast('二维码生成失败');
  }
}

/* ================= 启动 ================= */
initEvents();
applyTheme();
showScreen('screen-home');
// PWA：Service Worker（仅 localhost / HTTPS 安全上下文生效，局域网 http 会自动跳过）
try {
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname))) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
} catch (e) {}
try {
  const saved = JSON.parse(localStorage.getItem('dbk_session') || 'null');
  if (saved && saved.room && saved.token) {
    cred = saved;
    connectStream();
  }
} catch (e) {}
// 预填房间码
const urlRoom = new URLSearchParams(location.search).get('room');
if (urlRoom) $('room-input').value = urlRoom;
