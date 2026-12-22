# story-schema — 故事包格式契约与作者指南

故事 = `content/stories/<故事id>/` 一个目录。**内容即数据**：加新故事不需要改任何代码。

```
content/stories/ch01-wind/
├── story.json          # 全部叙事内容（唯一事实源）
├── cover.jpg           # 书架封面（可选，建议 960px 宽 jpg）
└── audio/              # 语音包（tts-pipeline 生成）
    ├── manifest.json
    ├── 风声.mp3         # isSpecialListen 场景的环境音（可选）
    └── <场景key>/
        ├── 01_narrator.mp3
        ├── 02_taka.mp3
        └── choices.mp3  # 选项朗读
```

## Reaction 共享预设契约

`reaction-presets.json` 是前后端共用的 Reaction 预设注册表，供 `apps/api/app/reaction_presets.py` 与 `apps/player/src/reaction-presets.ts` 直接读取。它不属于故事包，但属于 `story-schema` 共享契约。

- `version` 当前为 `2`。每个预设由 `animationId`、`tier`、`takaEmotion`、`vfx`、`durationMs`、`cue` 与 `steps` 组成；旧预设保留单段 `steps`，反差萌组合使用两段。
- 每个 step 固定字段：`atMs`、`durMs`、`eyeColor`、`eyePattern`、`motion`、`sfx`。`atMs` 必须从 0 开始且单调不减；每段 `durMs` 为 100–1200ms；预设总时长 `durationMs` 必须等于最后一段结束时间，且 ≤1600ms。
- 允许的眼灯形态：`single_pulse`、`double_pulse`、`soft_static`、`flicker_fast`、`warm_ring`、`crescent`；身体姿态：`lean_back`、`lean_in`、`bob`、`shake`、`nod`、`hop`、`tilt_head`；颜色仍为 `#RRGGBB`。
- 每个预设的 `cue` 是英文使用场景提示，非敏感、允许公开并进入前端 bundle，用于拼装 DeepSeek `trigger_taka_reaction` 工具描述（Daisy 通道）以及服务端旁路分类器的系统提示词（`apps/api/app/reaction_sidecar.py`）。
- `cue` **不得**进入 `/api/generate` 的 Reaction payload，也不进入前端 `resolveReactionPreset()` 的返回值；网络只传输 `presetId` 与 `source`。
- 后端加载器会校验版本、预设标识、字段集合/值域、`tier` 与 `animationId` 后缀、steps 时序与总时长、`cue` 长度与禁用词；非法配置抛 `ReactionPresetError`，不使用半张表。

## 导入新故事：5 步

```bash
# 1. 建目录写 story.json（可复制 ch01-wind 改）
mkdir content/stories/ch02-xxx

# 2. 结构校验（分支闭合 / 可达性 / 音频覆盖 / 封面存在）
python3 packages/story-schema/validate_story.py content/stories/ch02-xxx

# 3. 渲染语音包（增量；--list 先看要渲哪些）
python3 -m tts_pipeline content/stories/ch02-xxx          # 需 .venv 或 Docker

# 4. 放封面 cover.jpg（story.json 里 cover 字段指过去）

# 5. 同步进播放器 + 重新构建
cd apps/player && node scripts/sync-content.mjs   # 自动重新生成书架 index.json
VITE_API_BASE=http://localhost:8000 VITE_TTS_ENDPOINT=http://localhost:8000/api/tts npm run build
```

书架自动出现新卡片。**排序 = 目录名字典序**（ch01-wind < ch02-xxx），播放器启动包 = index.json 第一个故事。

## story.json 根字段

| 字段 | 必填 | 说明 |
|------|------|------|
| `id` | ✓ | 故事 id，**与目录名一致**（进度/成就/会话的存储 key 都用它） |
| `title` | ✓ | 标题，书架卡片与页面标题展示 |
| `version` | ✓ | 整数，**内容修订号**（改文案/音频/分页递增）；与 `formatVersion` 独立 |
| `formatVersion` | | 整数，**数据协议版本**（缺省=1）；出现 `takaRig` / `actorTweens` / `actorPoses` / `camera` / `vfx` / `lightPulse` / `codexSpots` 等 v2 字段时必须 ≥2 |
| `startScene` | ✓ | 首次进入的场景 key（通常是 prologue） |
| `restartScene` | ✓ | 「重新开始」目标场景；**进入时电量回满、路径清空、计一次新会话** |
| `depletedScene` | ✓ | 非结局场景电量耗尽时强制跳转的被动结局 |
| `speakers` | ✓ | 台词归属表：`{"塔卡": "taka", "海鸥": "seagull", ...}`，值为声线 id |
| `achievements` | ✓ | 成就数组，可为空 `[]` |
| `scenes` | ✓ | 场景表：key → 场景对象 |
| `cover` | | 书架封面图（相对包根，如 `"cover.jpg"`） |
| `summary` | | 书架一句话简介 |
| `ttsAliases` | | 读音别名：`{"757": "七五七"}`——显示文本不动，只改喂给 TTS 的文案（管线 + 播放器统一生效） |
| `characters` | | 绘本模式角色 SVG 注册表：`{"seagull": "characters/seagull.svg"}`（相对包根）。hotspot 的 `actor` 引用这里的键 |
| `mechanics` | | 玩法声明表（2026-10-03）：`{"farm-collect": {"type": "collect", ...}}`——每章独特玩法独立组件，场景用 `mechanic` 字段引用；详见下方「玩法系统」章 |
| `presentation` | | 可选呈现协议：`portrait` 为竖屏导演轨，`landscape` 复用同构场景/页面覆盖横屏坐标与演出；详见下方「竖屏段落绘本」章 |
| `takaRig` | | v2 塔卡机体 rig 声明（如电量灯 `energyLamp`）；不含文案，**译文包无需复制** |

## v1/v2 兼容规则

- `formatVersion` 缺省为 `1`。v1 包不得出现任何 v2 字段；校验器会报错，而不是静默忽略。
- v2（`formatVersion >= 2`）包新增字段全部可选，位于 `presentation.portrait` / `presentation.landscape`、`scene.book.camera` 或 `takaRig`，不改变叙事引擎的 `version` 断点语义。
- `formatVersion > 2` 被视为未来版本：Python 校验器对已知 v2 字段仍按本协议检查，未知字段未知版本不单独报错；播放器仅在 `DEV` 模式 `console.warn`，生产不阻断。
- 真实包入口：`python3 packages/story-schema/validate_story.py content/stories/<包>`（零依赖，stdlib only）。

## 绘本模式（横屏书页布局，2026-08-31）

视口宽度 ≥768px 自动进入（设置面板可强制开关）。场景不写 `book` 字段也能玩：左页 = `background` 图 + 塔卡默认位，选项退化为右页气泡按钮。`book` 字段只是构图微调，**全部可选**：

```jsonc
"book": {
  "art": "backgrounds/xxx.jpg",   // 左页画面；缺省 = scene.background
  "artFade": true,               // 可选，默认 false；仅游戏舞台原画四边渐隐，不影响阅读页
  "taka": { "x": 14, "y": 34, "rotate": 0 },  // 塔卡在左页的位置（%）与旋转
  "decor": ["waves", "sun"],      // 氛围件：waves 波纹 / sun 太阳 / bubbles 气泡
  "hotspots": [                    // 选项物化：长在画面里的发光可点物
    { "choice": 0, "actor": "seagull", "x": 70, "y": 20, "size": 15 }
  ]
}
```

- `hotspot.choice` 对齐 `choices` 下标；`actor` 用 `characters` 注册名或内置件 `light`（光斑）/ `coral` / `deep`（回海底）/ `shell` / `sun` / `waves`
- **叙事自洽红线**：hotspot 物化对象必须在该场景「在场」（例：海底场景不得出现海鸥）
- 未物化的选项自动在右页出气泡按钮兑底；自由输入（选项 C）在右页为虚线气泡，两种布局行为一致
- 译文包（story.en.json）的 `book` / `characters` 与中文包**深一致**（校验器强制——构图无文案，原样复制）

## 场景字段

| 字段 | 默认 | 说明 |
|------|------|------|
| `text` | **必填** | 展示文本。台词用引号包裹（`「」`/`""`/`『』`均可），管线按 speakers 表归属声线 |
| `choices` | 无 | `[{text, next}]`，打字机完 + 眼睛闪三下后浮出；`next` 必须是存在的场景 key |
| `cost` | 10 | 进入本场景耗的电量 |
| `sun` | 无 | 太阳事件回电量（先扣后回；救不了已耗尽的电量） |
| `setBattery` | 无 | **结局标记**：进入时强制电量值。有此字段 = 结局场景 → 会话收尾、进度归位、出现「回到书架」按钮 |
| `eyeState` | standby | 场景灯光：`st-standby / st-thinking / st-listening / st-low / st-off`（低电量会自动把 standby 压成挣扎闪） |
| `endState` | 同 eyeState | 打字机结束后的灯光（如结局 B 关机 `st-off`） |
| `ending` | false | 结局标记（不动电量版）：会话收尾 + 出现「回到书架」；`setBattery` 场景天然是结局 |
| `voiceOverrides` | 无 | 场景级声线覆盖：`{"小钉": "rivet-calm"}`——显示文本不动，只改该场景该角色的朗读者（结局声音转变） |
| `mode` | land | `swim` = 收腿悬浮（水下）/ `land` = 伸腿站立 |
| `freeInput` | false | 本场景开放**选项 C**（自由输入，服务端 LLM 承接） |
| `beats` | 无 | **选项 C 必填**：该场景的叙事节拍数组，服务端用它组 prompt + 软命中审计。无 beats 的场景请求生成会 400 |
| `isSpecialListen` | false | 聆听条场景：风声 BGM 起、人声 duck 到 0.55、4 秒聆听条 |
| `listenLabel` | 「睁开眼睛，太阳升起来了」 | 聆听条结束按钮文案（**写管线会渲成 choices.mp3**，不写则静默回退浏览器 TTS） |
| `next` | 无 | 聆听条场景的跳转目标 |
| `mechanic` | 无 | 玩法声明引用（2026-10-03）：指向包级 `mechanics` 表的声明 id（如 `"farm-collect"`）。带此字段的场景由玩法组件接管整页，**不应有 `choices`**；声明缺失/类型未注册时引擎退化普通书页（fail-soft） |
| `ai` | — | ⚠️ 历史遗留字段，**无任何代码读取**，新故事不要写 |

## 玩法系统（mechanics，2026-10-03）

每章的独特玩法（如第四章海底隧道收集）是**可声明的组件**，与叙事引擎解耦：story.json 声明用什么玩法、配什么参数，播放器按 `type` 分发到对应组件。**新玩法 = 加一条 JSON 声明 + 注册一个组件**，引擎与旧章节零改动。

```jsonc
// story.json 顶层（与 codex 同构：场景引用 → 包级声明表）
"mechanics": {
  "farm-collect": {                        // 声明 id（场景引用它）
    "type": "collect",                     // 组件注册名（apps/player/src/mechanics/registry.ts）
    "items": [ /* 收集物：{id, actor, x, y, size?, label?, observe?, facts?, tags?, codexId?} */ ],
    "required": 3,                         // 集满多少触发成就/继续
    "achievement": "ch04_remember",        // 录满时解锁的成就 id（须在 achievements 表）
    "next": "j-vortex",                    // 集满后跳转场景
    "takaSkin": "pixel-taka",              // 塔卡换装件（可选；包 characters 注册 > 引擎内置件两级解析）
    "bounds": { "cx": 50, "cy": 90, "rx": 45, "ry": 70 },  // 禁入区椭圆（拱门/玻璃罩同源，页 %）
    "bypass": [[15,10], [50,4], [85,10]],  // 长途游动绕行点（路径不穿禁入区）
    "glass": true                          // 禁入区玻璃罩光学处理
  }
}
// 场景侧：一行引用（原 collect 内联数据整体迁入声明）
"collect": { "text": "...", "background": "...", "book": { "...": "..." }, "mechanic": "farm-collect" }
```

- 带 `mechanic` 的场景由组件接管整页（横屏），`text` 只作 UI 提示：不朗读、不入对话流
- 引擎认不得声明或类型未注册时**退化普通书页**（fail-soft，不白屏）——内容正确性由校验器把守
- 译文包 parity（校验器强制）：机制/几何字段（`required/next/achievement/takaSkin/bounds/bypass/glass` + 物品 id/坐标/actor/codexId）两包必须一致；`label/observe/facts/tags` 文案各归各语言，条数与声线序列一致

**新玩法接入三步**：

1. **写组件**：`apps/player/src/mechanics/<type>.ts` 导出 `mountXxx(ctx): MechanicHandle`——ctx 给画布（`host` 左页/`spread` 整页）、导航 `nav`、成就 `unlockAchievement`、收尾 `onDone`；返回 cleanup 句柄（还原立绘/卸监听）。注册在 `registry.ts` **显式**完成（import 组件 + `registerMechanic("<type>", mountXxx)` 两行）——⚠️ 不要在组件侧 import 回注册表「自注册」，会成模块环 TDZ 崩溃（boot 白屏的实 crash 教训，2026-10-03）
2. **写数据**：story.json 顶层 `mechanics` 加声明 + 宿主场景加 `"mechanic": "<id>"`；中英双包同步
3. **补校验**：`validate_story.py` 的 `KNOWN_MECHANIC_TYPES` 加类型名 + 该类型结构检查分支；schema.json 补字段描述

## 成就

```json
{ "id": "listen_to_wind", "name": "且听风吟", "icon": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" ...>…</svg>", "desc": "什么都不做，只听。", "unlockScene": "just_listen" }
```

- `icon`：**内联 SVG 字符串**（2026-10-03 起换自绘图标；`stroke=currentColor` 继承文字色，**不要写 width/height 属性**——播放器按 1.3em 约束渲染，写了也会被盖）。单个 emoji 仍兼容
- `unlockScene`：进入该场景即解锁（含电量耗尽被动跳入）
- id 全库唯一（多故事共存时建议带故事前缀，如 `ch02_xxx`）
- 书架卡片自动显示「🏅 已解锁/总数」

## 文本与声线规范（tts-pipeline）

- 正文按**空行分段**，每段一句或短句组；管线逐段渲染 `01_<声线>.mp3`
- 台词归属：**先解析引号归属，再清理引号**（"值了" bug 的教训）；无引号段落归 narrator
- **中文归属窗口**：`角色名 + ≤8 字引语 + 冒号 + 引号台词` 才认（如 `757："…"`、`塔卡小声说："…"`）。引语超过 8 字（如 `757 沉默了三秒，才说："…"`）整段掉回 narrator——**长引语请拆两行**：叙述一行（`757 沉默了三秒。`）+ 台词一行（`757："…"`），节奏也更好
- **插话式台词（中英均支持，2026-09-07）**：`757："而且，"757 的声音变得很轻，"我会看着你……"` 一行内「台词+叙述插条+续台词」会自动拆三段，续台词归同一说话人。注意引号必须成对；插条里不要再出现「名+冒号+引号」
- **英文归属**：必须名字锚定（`757 said: "…"` / `757: "…"`），**代词不认**（`Then it said:` 会掉回 narrator）；长引语同样建议拆行
- 声线 id 定义在 `packages/tts-pipeline/tts_pipeline/voices.py`（narrator / taka / seagull / oldmachine……新角色在那里登记）
- 声线可带 `fx` 后期链（ffmpeg 滤镜，如小钉的机械感：7bit 压碎 + 窄带 + 颤音）——管线与服务器动态 TTS 走同一条链，Docker 镜像已装 ffmpeg
- 选项朗读：`choices.mp3` 由场景 `choices[].text` 顺序拼接生成；聆听条场景由 `listenLabel` 生成

## 校验器检查项（validate_story.py）

1. JSON Schema 字段形状
2. cover 声明了就必须在包内
3. **分支闭合**：所有 `choices[].next` / `next` / `startScene` / `restartScene` / `depletedScene` 指向存在的场景
4. **可达性**：从 startScene 出发所有场景可达（死场景报错）
5. **音频覆盖**：每个场景 manifest 有条目、文本段与 mp3 段数一致（防"值了"式漏句）
6. **玩法声明（mechanics，2026-10-03）**：类型已注册（`KNOWN_MECHANIC_TYPES`，与播放器 registry 对齐）、场景 `mechanic` 引用闭合、collect 物品/几何/闭环字段合法、双包 parity
7. **竖屏与拼音（2026-10-31）**：`verticalPages` 拼接=原文、拼音长度/汉字覆盖、`dwellMs` 范围、`PinyinAnnotation` 形状（choices/listenLabel/mechanic 兄弟键）、`presentation.portrait` 场景与页面引用、show 子集、actor 注册、位姿范围（详见「竖屏段落绘本」章）

（更多检查——记忆库词条/绘本构图/成就 icon 格式等——见 validate_story.py 源内分节注释）

## 内容红线（私有）

写作约束不在本包——见 `packages/prompts/redlines.json`（**私有库，永不公开**）：禁牺牲叙事/性别刻板/听话教育/天选之人/宗教词汇。作者定稿制：内置 A/B 路径永远是定稿文本，LLM 只在选项 C 介入。

## 可选图片互动与声音提示

场景可配置 `interactions: [{id, kind, x, y, actor?}]`；坐标为左页百分比。支持 `clean / wave / recording / seaweed / call / mist / room / replay / magnet / bell / boat / torch / arms / wire`。它们不占用 `choices`、不阻塞剧情，也不额外扣电；译文包声明与中文相同。

场景 `sounds: [{id, kind, match}]` 在已有音频 manifest 的片段开始播放时触发一次；`match` 使用该语言的片段文本，`id/kind` 中英一致。音效服从全局音效开关与音量，旁白开关和语速独立。

主玩法声明示例：`mechanics: {"sound-ascent": {"type":"journey","kind":"ascent","next":"surface","title":"循声上浮","instruction":"向上拖动塔卡……","continue":"继续上浮","progressLabel":"一起上浮。"}}`——journey 可带定稿孩子文案字段（title/instruction/continue/status/progressLabel），并按「竖屏段落绘本」章的兄弟键约定配 `<field>Pinyin` 已审核注音。场景引用 `mechanic: "sound-ascent"`，并显式声明 `cost: 0`；另一种 kind 为 `whale-ride`。纯玩法桥接场景无需预渲染音频，不用于放置新的故事对白。collect 声明可加 `station: true`，展示观察/录入两类进度，保持现有闭环。journey 的译文 parity 只比机制字段（kind/next），文案与拼音各归各语言。

## 竖屏段落绘本（2026-10-31 定稿，全包可选接入）

窄屏竖屏阅读由四块可选数据组成：`verticalPages`（分页与音频）、页面 `dwellMs`（尾停）、拼音标注（`PinyinAnnotation`）、包级 `presentation.portrait`（演出）。**不写这些字段的包完全走原有路径**——能力是通用的，第一章只是第一个接入者。

### 序章前奏 preSequence（2026-12-07，阶段 1 可选）

`scenes.<id>.preSequence` 可选。缺席等于今天的序章：直接进入现有分页和旁白。它只描述几何（三点坐标和四格序号），不含文案。第一章序章中英各写同一份几何，校验器深比较整段数组。其余章还没有这个字段。播放器开关 `taka_pre_sequence` 默认关。

页面可选 `presentation.portrait.scenes.<场景>.pages.<页 id>.stageCue`。缺席等于今天的页。`camera` 只允许 `zoom_in_soft`，`allowedActs` 只允许 `nod`、`blink_warm`、`prop_wiggle`。它不进入 v2 字段门，也不改 `/api/generate` 的工具 schema。

### verticalPages：分页即数据

```jsonc
"verticalPages": [
  { "id": "p001",                  // 稳定页 id（断点续玩/演出引用都用完整 id，不要解析其中数字）
    "text": "这是塔卡。\n\n",       // 原文中的连续片段，含空白与换行
    "pinyin": ["zhè", "shì", "tǎ", "kǎ", null, null, null],  // 与 text 逐 Unicode 码点对齐，标点 null
    "reviewed": true,              // 未审核的拼音绝不展示
    "cues": [ /* {id, kind:"static", file, who, text}：本页按序朗读的 mp3 */ ],
    "dwellMs": 2000                // 可选：本页尾停毫秒（0..10000）；风声/沉默等特殊页配，缺省用全局值
  }
]
```

**硬约束（校验器强制）**：所有页的 `text` 按顺序拼接必须与 `scene.text` 完全相同（逐字含空白换行）——分页只是展示重排，不动叙事正典。合并页时 `text`/`pinyin`/`cues` 均按原顺序拼接；改分页请递增包 `version`，旧页级断点会安全回退到场景开头。

### 拼音标注 PinyinAnnotation：任何定稿孩子文案都可带

```jsonc
{ "pinyin": ["xún", "shēng", null, null], "reviewed": true }   // null = 该字符不注音
```

- 分页正文：`verticalPages[].pinyin` + `reviewed`（如上）
- 选项：`choices[].pinyin`（对 `choices[].text`）
- 聆听按钮：场景 `listenLabelPinyin`（对 `listenLabel`）
- 玩法声明：任意定稿文案字段的**兄弟键** `<field>Pinyin`（如 journey 的 `title` → `titlePinyin`、`instruction` → `instructionPinyin`）；collect 收集物为 `items[].labelPinyin`（对 `label`）

渲染走共享的 `apps/player/src/ruby-text.ts`：**不复制正文、不自动猜拼音**——只有 `reviewed:true` 且长度/原文校验全部通过才包 `<ruby>`，任何一道闸不过就整页只显正文（开发模式告警注明原因）。英文不注音；英文分页只保留与原文等长的全 `null` 数组和 `reviewed:false`，满足共用分页协议。

审核工具：`python3 scripts/vertical-reader/prepare_pages.py content/stories/ch01-wind/story.json <新输出文件>` 生成候选（不覆盖现有文件，候选默认未审核；macOS 加 `--macos-pinyin` 出自动拼音）。多音字、长句、注音与实际音频读法须逐项人工复核（例如「睡不着」的「着」不能信自动结果）。

### 收音机 Stream-Scroll（2026-11-02）

中文竖屏的文本窗固定为 **80px**，显示当前朗读句和下一句预读，不出现系统滚动条。汉字与审核拼音一起高亮（已读 `#FFB703`，复用眼灯 `--accent-warm`，未读 `#5C5248`）；长句随媒体进度在行内平移。句末由真实音频 `ended` 触发 0.4 秒向上淡出/由下淡入，暂停、切后台、遮罩或播放失败时不按钟表时间盲翻。静音页与关闭语音时等待手动操作；该模式不消费旧段落页的 `dwellMs`。

`verticalPages[].stream` 可选，为每句声明 `{end, cues}` 或 `{end, silent:true}`；`end` 是原段落内 Unicode 码点累计偏移，严格递增且末项覆盖全文。文本与拼音从父页切片，不再复制维护。每句可有多条说话人 cue，必须全部自然结束后才换句；没有 `stream` 的页保持一个原子播放单元，不猜测 MP3 内部的句界。第一章的 84 个句单元复用了 Git `bcb655e` 中已审核的逐句音频，放在 `audio/stream/`，原段落音频保留。恢复脚本为 `scripts/vertical-reader/prepare_stream_cues.py`（依赖私有主库历史）。

AI 动态回复按原有说话人解析后逐句请求 TTS，使用相同窗口；没有审核拼音时不生成注音。现有 MP3 不携带逐字时间戳，句内高亮按音频 `currentTime/duration` **估算**，不是音素级强制对齐。语速变化、暂停和 seek 均直接读取媒体位置；换句仍严格使用自然结束事件。断点继续使用原段落页 ID，与现有云端进度兼容。

英文五章也使用同一协议和 80px 窗口。`audio-en/manifest.json` 确定说话人和原始顺序：完整单句优先复用原录音，多句录音只为缺少的单句补 `audio-en/stream/` 文件，不按估算时间截音频。明确听审过的短表演保持原子播放（例如 “Then zoom! It shoots straight up.”），保留已修复的发音。带玩法或互动的场景继续使用各自的交互呈现。

重新准备英文分页时，先保留听审修订，再生成缺少的音频；发布脚本逐文件解码检查，校验原文未变，分页变化时递增英文包版本。原录音和中文包不改动。

```sh
python3 scripts/vertical-reader/prepare_english.py --output output/english-stream/plans --preserve-reviewed test/review/english-two-line-fix-20261109.json
packages/tts-pipeline/.venv/bin/python scripts/vertical-reader/render_english.py output/english-stream/plans --publish
packages/tts-pipeline/.venv/bin/python -m unittest discover -s test -p 'test_english_stream.py'
```

`verify_english.py` 可使用本地 Whisper 模型做补充转写核对；机器差异不是已确认的朗读错误，也不等于人工听审。首次转换的素材哈希、复用数量与待听审差异见 `test/review/english-stream-20261109.json`。

### presentation.portrait：竖屏演出数据化

塔卡位姿、页面演出、场景常驻角色全部进包，替代代码里的包特判：

```jsonc
"presentation": { "portrait": { "scenes": {
  "dream": {
    "actors": [ { "actor": "coral", "x": 16, "y": 65, "size": 34 } ],   // 本场景角色池（BookActor 结构）
    "pages": {                                     // 按完整 page id 覆盖；未声明的页用缺省语义
      "p003": {
        "taka": [48, 64, 18],                      // 缺省 [50,55,0]：[x, y, tilt]（% 坐标 + 旋转角，-180..180）
        "takaSize": 76,                            // 缺省 38：塔卡宽度占画布 %（(0,100]）。近景页推大镜头用，高度上限等比放宽
        "effect": "greeting",                      // 缺省无；"sleeping" | "cleaning"（常驻姿态）| "greeting"（一次性登场）
        "show": ["coral"]                          // 缺省 []：本页可见的 actor 名，必须是本场景 actors 声明过的
      }
    }
  }
}}}
```

- 页 `id` 必须真实存在于该场景 `verticalPages`；`actors[].actor` 须在 `characters` 注册或为引擎内置件；坐标 x/y 0..100、`takaSize` (0,100]（校验器全查）
- `effect: "greeting"` 只控制本页角色近景、歪头与眼灯快门；翻页恢复默认尺寸/动作。暂停冻结、`prefers-reduced-motion` 关闭动作。
- `Scene.environment` 可选 `"underwater"` / `"surface"`，随场景键解析，独立于页号和 `greeting`。水下使用 `brightness(.78) saturate(1.04)`、柔光与底部珊瑚；水面保留天空/海平线插画并显示同一环境光效层。场景未声明时继承包级 `environment`，包也未声明时为 neutral；中英包须保持此字段一致。
- 竖屏角色坐标使用安全层中心百分比：`top:100px`、`bottom:220px`，面板超过保留高度时继续避让。尺寸是期望宽度，渲染器包含旋转/漂浮余量拟合完整角色轮廓；背景/触点保持全屏坐标。`#reader-sheet` 外壳和共享正文节点跨场景常驻。
- 协议不含文案，**译文包无需复制也不做 parity**；无 `presentation` 的包不受任何影响

### presentation.landscape：横屏坐标与演出覆写

`landscape.scenes` 复用上述 `portraitScene` 结构。横屏以 `scene.book` 为静态基准；声明 `landscape` 场景后，角色池按「portrait actors（缺省回退 book.actors）+ landscape 同名序号覆写」合并，页面再合并 portrait 导演指令与 landscape 的 `taka` / `takaSize` / `actorTweens.from` 等坐标。未声明 `landscape` 时不改写静态坐标，只应用 `show`、`effect`、`camera` 与 `lightPulse`。横竖屏共用 `actorTweens` 首次入场补间、Camera Rig 和眼灯脉冲，并遵循 `taka_stage_motion=0` 与 `prefers-reduced-motion`。页级 `actorPoses` 可用 `{name: {x?, y?, rotate?}}` 或 `name#index` 覆写当前页配角位姿；x/y 取 0..100、rotate 取 -180..180，不改变首次补间 `to` 必须与场景 actor 终态一致的规则。

### 其他包接入清单

1. 写 `verticalPages`（拼接=原文）→ 2. 补拼音并人工审核后置 `reviewed:true` → 3. 需要的页配 `dwellMs`、需要的场景写 `presentation.portrait` → 4. `python3 packages/story-schema/validate_story.py content/stories/<包>` 通过 → 5. 递增 `version`。全程不改引擎代码。
