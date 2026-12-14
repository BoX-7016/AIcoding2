# 《笨蛋杀手》客户端契约 v1（UI 开发规格）

本文件是 `public/index.html + style.css + game.js` 的完整开发契约。**服务器已经写好并可用**，
你只负责客户端。任何不确定都以此文件为准，不要再改服务器（server.js）。

## 0. 总览

- 8 人好友房社交推理网页游戏，局域网真多人 + AI 机器人补位，普通模式。
- 零依赖：**禁止任何 CDN、外部字体、外部库、外部图片**。全部内联，离线可玩。
- 界面语言：简体中文。移动端优先，桌面端居中限宽（约 900px）。
- 视觉：扁平卡通 + Emoji，玉米地暖色调（奶油黄/橙/绿），圆角卡片，柔和阴影。
- 文件：`public/index.html`（所有屏幕的 DOM）、`public/style.css`、`public/game.js`（全部逻辑）。
- 通信：SSE 收状态（GET /api/stream），POST JSON 发操作。**没有 WebSocket。**

## 1. 运行服务器做联调

```powershell
cd dumb-killer
node server.js                # 端口 3456，可用 $env:PORT=3457; node server.js 换端口
```

测试加速（可选）：`$env:DUMB_KILLER_TIMESCALE=20; node server.js` 会让整局时间快 20 倍。
`$env:DUMB_KILLER_DEBUG=1` 会让公开状态里的 game.debugRoles 带上每个座位的身份（调试用，不要在生产 UI 里展示它）。

## 2. API 一览

所有 POST 的请求体为 JSON，返回 `{ok:true, data:{...}}` 或 `{ok:false, error:"中文错误信息"}`。

| 接口 | 请求体 | 说明 |
|---|---|---|
| POST /api/create | {nickname, mode?} | 建房，mode ∈ normal/disco（默认 normal），data={room, seat, token} |
| POST /api/join | {room, nickname} | 加入，data={room, seat, token}；房间满/重名会报错 |
| POST /api/start | {room, token} | 仅房主，data={} |
| POST /api/revealReady | {room, token} | 身份卡确认，全部真人确认后开局 |
| POST /api/act | {room, token, act} | act ∈ 拍手/转圈/挥手/鞠躬/跳舞/蹲下 |
| POST /api/icon | {room, token, icon} | icon ∈ h0..h3（红黄蓝绿帽）、p0（铃铛）、p1（雨伞） |
| POST /api/say | {room, token, text} | 预设快捷气泡，text 必须来自 cfg.says（服务端校验） |
| POST /api/settings | {room, token, seats?, actionTime?, maxMeetings?, botLevel?, rolesMode?, password?} | 仅房主、仅大厅：seats 6-10、actionTime 2-10 分钟、maxMeetings 1-4、botLevel normal/hard、rolesMode classic/advanced、password 4 位数字或空；返回缩放后的 kills/bullets/cornGoal |
| POST /api/guard | {room, token, target} | 仅保安、一局一次：保护一名存活玩家，命中他的枪会被拦下 |
| POST /api/guess | {room, token, target} | 仅旁观席、一局一次：竞猜老板，结算揭晓，猜对 +1 分 |
| POST /api/kick | {room, token, target} | 仅房主、仅大厅：踢出真人玩家 |
| POST /api/harvest | {room, token} | 在扫条绿色区按才成功 |
| POST /api/shot | {room, token, facing, name, word} | facing=座位号，name=喊出的名字字符串，word ∈ 走你/拿下/拜拜/闭嘴 |
| POST /api/petition | {room, token} | 发起会议申请 |
| POST /api/petitionRespond | {room, token} | 响应会议申请 |
| POST /api/chat | {room, token, text} | 仅会议讨论阶段，≤60 字 |
| POST /api/vote | {room, token, choice} | choice=座位号 或 null（弃权） |
| POST /api/leave | {room, token} | 离开 |
| POST /api/again | {room, token} | 仅房主，终局后回大厅重开 |
| GET /api/stream?room=CODE&token=TOK | — | SSE 状态流 |

错误一律 `alert` 或顶部 toast 显示 `error` 字符串。

## 3. SSE 状态流

连接后立即收到一帧，之后状态变化时推帧（≤4 帧/秒），每 3 秒还有一次时钟校准帧。
帧格式：`data: {"type":"state","state":{...},"priv":{...}}\n\n`，还有注释心跳行 `:hb` 可以忽略。
客户端必须**重连**：连接断开后 2 秒重连同一 URL。恢复后收到的 state 就是完整当前状态，直接全量渲染。

### 3.1 state（公开，所有人相同）

```jsonc
{
  "type": "state",
  "room": "1618",              // 房间码
  "mode": "normal",            // normal | disco（蹦迪模式）
  "phase": "lobby|reveal|playing|ended|aborted",
  "hostSeat": 0,
  "seats": [{
    "seat": 0, "nickname": "小满", "bot": false, "avatar": "🐮",
    "hat": 2, "prop": 1,       // -1 表示尚未分配（大厅阶段）；hat 0红1黄2蓝3绿；prop 0铃铛1雨伞
    "alive": true, "connected": true,
    "ready": false, "revealReady": false, "voted": false,
    "lastAction": {"a":"拍手","at":12345} | null,   // at 为游戏时钟 ms
    "lastIcon": {"i":"h0","at":12345} | null,
    "lastSay": {"t":"嘿嘿","at":12345} | null,
    "pressed": false           // 本轮是否已掰过苞米
  }],
  "game": null | {
    "cfg": { "actionTime":300000, "round":20000, "sweepAt":5000, "sweepDur":4000,
             "greenA":0.55, "greenB":0.8, "cornGoal":48, "maxMeetings":2, "bullets":4,
             "killsNeeded":3, "shotCd":15000, "petitionAfter":30000, "petitionWin":10000,
             "petitionNeed":2, "discuss":20000, "vote":10000, "meetingGap":30000, "danceDur":3000,
             "seats":8, "botLevel":"normal",
             "actions":["拍手",...], "words":["走你",...], "hats":["红帽",...], "props":["铃铛","雨伞"],
             "says":["嘿嘿","???","收到","嘘🤫","就这？","老板急了","有内鬼","稳了"] },
    "clock": 12345, "startClock": 0, "mclock": 0,
    "running": true,           // 行动时钟是否在走（会议/终局时为 false）
    "phase": "action|petition|meetingDiscuss|meetingVote|over",
    "petition": {"seat":1,"responders":[2,3],"ends":22000} | null,
    "meeting": null | { "n":1, "discuss":true, "mclock":0,
                        "chat":[{"seat":2,"text":"我怀疑2号","at":5000}],
                        "votesCount":2, "aliveCount":8 },
    "meetingsHeld": 0, "meetingCdUntil": 0,
    "round": {"n":1, "start":0, "pressed":[0,2,5]},
    "corn": 0,                  // 已公布总数（每轮结束才更新）
    "kills": 0, "shotsFired": 0,
    "shots": [{"at":9000,"shooter":3,"facing":5,"name":"小满","word":"走你","hit":true}],
    "harvestLog": [{"n":1,"gain":5,"total":5}],
    "logs": [{"at":100,"text":"小明 拍手了","kind":"act|icon|shot|harvest|meet|vote|sys"}],
    "dance": {"round":-1,"action":null,"active":false,"at":[]},   // 蹦迪模式：每轮开头 3 秒齐舞
    "win": null | "good" | "killers", "winReason": null,
    "revealDeadline": 1234567890 | null,
    // 仅在 phase 为 ended/aborted 时存在：
    "targets": [{"n":1,"seat":5,"nickname":"小满","hat":2,"prop":1,"hit":true}],
    "voteLog": [{"n":1,"votes":{"小明":"小红","小红":"弃权"},"result":"...","at":0}],
    "identities": [{"seat":0,"nickname":"小明","role":"good","bot":false}],
    "timeline": [{"at":100,"text":"小明 拍手了","kind":"act"}],   // 全量事件，高光回放用
    "awards": [{"seat":0,"title":"神枪手"}],
    "scores": [{"seat":0,"nickname":"小明","pts":5}]
  },
  "settings": {"seats":8,"actionTime":300000,"maxMeetings":2,"botLevel":"normal"},   // 大厅时房主可改
  "lobbyScores": [{"seat":0,"nickname":"小明","pts":5}],
  "clockAnchor": {"wall":1730000000000,"clock":12345,"running":true,"scale":1} | null
}
```

### 3.2 priv（只有自己这帧里有）

```jsonc
{
  "seat": 0, "host": false,
  "role": null | "good" | "boss" | "killer",   // lobby 阶段为 null
  "code": null | ["拍手","转圈"],               // 老板/杀手才有
  "target": null | {"seat":5,"nickname":"小满","avatar":"🐔","hat":2,"prop":1},  // 仅老板
  "bullets": null | 3, "shotCdUntil": null | 15000,   // 仅杀手（clock 域）
  "harvestMine": null | {"round":1,"attempted":true,"success":true},
  "myVote": null | 3,                          // 自己投的座位号，null=已弃权，无会议时为 null
  "canPetition": false, "canRespond": false,
  "revealDeadline": null | 1234567890,         // 仅 reveal 阶段（墙钟 ms）
  "spectator": false
}
```

### 3.3 时钟与倒计时（重要）

服务器时钟在「行动/申请」阶段走、在会议和终局停。客户端渲染倒计时必须本地插值：
`当前时钟 = clockAnchor.clock + (Date.now() - clockAnchor.wall) * clockAnchor.scale`，
仅当 `clockAnchor.running` 为 true，否则就是 `clockAnchor.clock`。`scale` 字段是服务器时间倍率
（正常为 1，测试加速时更大——**必须乘**）。用 requestAnimationFrame 或 100ms 定时器刷新。

由此推算：
- 行动剩余 = cfg.actionTime - 当前时钟（≤0 显示 0:00）
- 采收轮进度 rr = 当前时钟 - round.start；扫条在 rr∈[sweepAt, sweepAt+sweepDur] 内活动，
  绿色区 = rr∈[sweepAt+greenA*sweepDur, sweepAt+greenB*sweepDur]
- 开枪冷却剩余 = shotCdUntil - 当前时钟
- 会议讨论剩余 = cfg.discuss - mclock；投票剩余 = cfg.discuss + cfg.vote - mclock（mclock 只在会议时走）
- 会议申请剩余 = petition.ends - 当前时钟
- 开局 30 秒内不能发起会议：当前时钟 - startClock < petitionAfter

## 4. 屏幕与流程

### 4.1 入口/大厅（phase=lobby）
- 未在房间时：昵称输入（1-8 字）+「创建房间」按钮 + 房间码输入 +「加入房间」按钮。
  URL 带 `?room=1234` 时自动填入房间码。
- 进房后（拿到 token）：8 个座位卡（空位显示「等待加入…」，机器人暂无显示——机器人是开局才补齐的）、
  自己的座位高亮、房主座位显示 👑 徽章、房主可见「开始游戏」按钮（≥1 名真人即可开始，空位自动补机器人）、
  普通玩家显示「等待房主开始」。显示房间码大字号 +「复制邀请链接」按钮
  （复制 `http://<当前host>/?room=<房间码>`，用 navigator.clipboard 并回退到手动选中）。
  可选：每人有「准备」勾选，纯社交信号。
- 大厅页也要连 SSE（拿最新座位表）。

### 4.2 身份卡（phase=reveal）
- 全屏遮罩，中央一张身份卡，**默认模糊/遮挡**，长按（pointerdown）或点击「长按查看」才显示内容，
  松手恢复遮挡（防偷看，屏气仪式感）。卡片内容按 priv.role：
  - 好人 🧑‍🌾：「你是好人。和同伴掰满 48 根苞米，或在会议上指认老板。」显示自己的称呼、帽色、道具。
  - 老板 🕵️：「你是老板。接头暗号：①拍手 ②转圈。当前目标：小满（红帽+铃铛）。把帽色和道具图标发到公屏，
    让杀手认出目标。别暴露自己！」目标卡高亮显示头像+名字+帽+道具。
  - 杀手 🔫：「你是杀手。接头暗号：①拍手 ②转圈。你有 4 发子弹，要完成 3 次击杀。
    盯住做暗号的人，再认他的图标线索，喊『XX，走你！』」
- 「确认，开始游戏」按钮 → POST revealReady。显示「X/Y 已确认」和 revealDeadline 倒计时（墙钟）。
- 确认后如果别人还没确认，显示等待画面（转圈动画）。

### 4.3 主界面（phase=playing）
布局自上而下：
1. **顶栏**：房间码 | 行动倒计时 mm:ss | 🌽 已公布苞米 X/48（进度条）| 会议剩余 ●●（maxMeetings 个圆点）| 阶段标签（行动中/会议申请/会议讨论/投票中）。
2. **目标卡（仅老板）**：常驻小卡片「当前目标：🐔 小满（蓝帽+铃铛）」，命中换新目标时更新。
3. **子弹/冷却（仅杀手）**：🔫 子弹 ×N（图标格），冷却剩余秒数，≥0 且无会议才可开枪。
4. **舞台**：8 张玩家卡 2 行×4 列（手机窄屏 2 列 4 行自适应）。卡片内容：
   - 动物头像 emoji（大）、昵称、🤖 角标（bot）、👑（房主）；
   - 帽：CSS 画的帽子图形（按 hat 索引 4 色：红#e5484d 黄#f5a623 蓝#4a90d9 绿#3a9d5d）；
   - 道具 emoji：🔔 或 ☂️；
   - 状态：出局者置灰 + 「旁观」标签；掉线显示 📵；
   - 最近动作气泡：lastAction 后 3 秒内在卡片上飘出动作 emoji+文字（👏拍手 等）；
   - 最近图标气泡：lastIcon 后 3 秒内飘出图标（帽色圆点/🔔/☂️）；
   - 采收状态：pressed 时卡片显示 🌽 小标记。
   - **目标标记（仅老板）**：priv.target 座位卡上画一圈金色虚线框。
5. **操作栏**（固定底部，行动阶段可用，会议时禁用）：
   - 动作行：6 个动作按钮，emoji+文字：👏拍手 🔄转圈 👋挥手 🙇鞠躬 💃跳舞 🧎蹲下。
   - 图标行：4 个帽色按钮（红帽🟥/黄帽🟨/蓝帽🟦/绿帽🟩 圆角方块）+ 🔔铃铛 + ☂️雨伞。
   - 采收按钮：🌽大按钮。扫条出现时（rr 在扫条窗口内）按钮上方显示进度条：白色填充从左到右 4 秒走完，
     绿色区画在 55%~80% 处；点「掰！」按钮时若进度在绿区内=成功。点完本轮回调灰显示「本轮已掰」，
     harvestMine 返回成功显示 🎉「掰到一根！」失败显示 💔「掰断了」的小弹层。扫条结束后按钮灰显「等下轮」。
   - 会议按钮：🗳️「发起会议」+（有申请时）「响应申请」按钮 + 10 秒倒计时和「X/2 人已响应」。
     按钮 disabled 条件：priv.canPetition 为 false；canRespond 为 false 时不可响应。
   - 杀手专属「🔫 开枪」按钮：点击弹出手枪面板（见 4.4）。
6. **事件流（feed）**：占底栏上方一块，最新在底，自动滚动。按 kind 前缀：💬 动作、🏷️ 图标、🔫 开枪、
   🌽 采收、📢 会议、🗳️ 投票、ℹ️ 系统。开枪记录用醒目色（命中红/未命中灰）。

### 4.4 开枪面板（杀手，弹层）
- 第一步「面对谁」：网格列出所有**存活且非自己**的玩家（头像+昵称），选中高亮；出局者灰显不可选。
- 第二步「喊什么」：名字下拉（全员昵称列表）+ 口令下拉（cfg.words）。默认口令「走你」，名字默认=面对的人。
- 「🔫 喊出！」按钮：POST shot。响应 error 直接显示（如「枪管还在冷却」）。
- 每次开枪后冷却 15 秒，按钮显示冷却倒计时。
- 展示规则提示：「命中 = 面对的人正好是当前目标 + 名字一致 + 口令是走你。打错也扣子弹！」

### 4.5 会议（phase=meetingDiscuss / meetingVote）
全屏遮罩：
- 顶部标题「第 N 次会议」，讨论阶段倒计时 20s，投票阶段 10s。
- 讨论区：聊天消息列表（meeting.chat：昵称+内容，自己的消息靠右高亮）+ 输入框（≤60 字，出局者/旁观者只读）
  + 快捷语按钮（3-4 条预设如「刚才谁在发图标？」「杀手已暴露，找老板！」「我怀疑发图标的人」「我先看看」）。
- 投票区（meetingVote）：存活玩家网格，点击选人，再点「投 TA」确认（或点击已选中取消）；
  「弃权」按钮；显示「已投票 X/aliveCount」。自己选的人显示 ✓。投完锁住。
- 结束瞬间由服务器日志公布结果，会议遮罩关闭回到主界面（结果也在 feed 里）。
- 会议期间所有操作按钮禁用（服务器会拦截，前端也禁用）。会议暂停行动倒计时与采收轮（running=false 自动处理）。

### 4.6 结算页（phase=ended / aborted）
- 大横幅：🎉「好人获胜」/ 💀「老板与杀手获胜」/ ⚠️「本局流局」+ winReason。
- 复盘卡片：
  1. 身份表：8 行（头像、昵称、帽、道具、身份标签：好人/老板/杀手，🤖 标注）。
  2. 历次目标：targets 列表（第 N 目标：昵称+装扮，命中 ✓ / 未解决）。
  3. 每枪结果：shots 列表（时间、谁朝谁、喊了什么、命中？）。
  4. 苞米记录：harvestLog（轮次 +N 累计）。
  5. 投票记录：voteLog（会议 N、每人投谁、结果）。
- 「再来一局」（仅房主）→ POST again，回到大厅。其他人显示「等待房主重开」。

### 4.7 掉线/重连
- SSE 断线：显示小横幅「连接中断，重连中…」，自动 2 秒后重试。重连成功恢复。
- 本地存储 `dbk_session = {room, token}`；页面加载时若存在，先尝试 resume（直接连 SSE，看是否能进房），
  失败（无帧或 401 感）则清除并回大厅。大厅「离开」按钮 POST leave 并清存储。

## 5. 视觉规范

- 背景：玉米地渐变（#ffe9b8 → #ffd98a），桌面端四周留白。
- 主色：橙 #f0a32a、深棕 #7a4a1e、卡片白 #fffdf6、绿 #4f9d3a。
- 玩家卡：白底圆角 16px，阴影 0 2px 8px rgba(122,74,30,.15)，头像 40px emoji。
- 按钮：大圆角胶囊，按压反馈（transform scale .95），禁用态灰。
- 身份卡：深色卡（#2b2b33）+ 金色描边，老板金色 🕵️、杀手暗红 🔫、好人绿色 🧑🌾。
- 会议遮罩：深色半透明背景 + 中央白色面板。
- 全部 emoji 系统字体渲染，无需图片资源。
- 动画：动作气泡 fade+上浮 1.5s；扫条平滑移动；开枪面板淡入。
- 无声音需求（静音可玩），可选加极简 WebAudio 音效但非必需。

## 6. 硬性要求

- 三个文件：index.html / style.css / game.js，逻辑全在 game.js（原生 JS，可用 fetch + EventSource）。
- 不支持 WebSocket；SSE 事件名默认 'message'，`e.data` 以 `data: ` 开头需自行去掉（解析标准 SSE 格式）。
- 不在游戏进行中展示 game.debugRoles（那是调试字段）。
- 名称冲突、房间不存在等错误展示服务器 error 文案。
- 手机 360px 宽可用；桌面 >720px 居中限宽 900px。
- 自测：用 node server.js 起服 + 至少两个浏览器标签页（一个建房一个加入）+ 浏览器手动过一遍流程；
  可用 TIMESCALE=20 加速会议/采收验证，也可直接开 8 个标签页各控一个座位。
