import type {SceneSound} from './mechanics/scene-sounds';
import type {SceneTouch} from './mechanics/scene-touches';
// 故事包类型契约（与 packages/story-schema/schema.json 对应）+ 加载器
import type { MechanicDecl } from "./mechanics/types";
import type { PinyinAnnotation } from "./ruby-text";
import type { AgeBand } from "./age-band";

export interface ChoiceAgeVariant {
    label: string;
    spokenText?: string;
    icon?: string;
}

export interface Choice {
    text: string;
    next: string;
    aliases?: string[]; // 自由输入预设分支的同义匹配词；仅 choiceRouting=true 时使用
    pinyin?: PinyinAnnotation; // 选项文案的已审核注音（与 text 逐码点对齐；渲染接线在竖屏互动任务）
    ageVariants?: Partial<Record<"3-4" | "4-5", ChoiceAgeVariant>>;
}

interface CodexLink {
    word: string;   // 场景文本里高亮的关键词
    entry: string;  // → codex.entries[].id
}

export interface CodexEntry {
    audioDisabledLanguages?: string[];
    id: string;
    name: string;
    image: string;          // 相对故事包根（卡片渲染时拼 baseUrl；index.json 里是完整路径）
    imageCaption?: string;
    imageFit?: 'contain';
    science: string[];      // 科学介绍（定稿，不走 LLM）
    sciencePinyin?: PinyinAnnotation[]; // 与 science 逐条一一对应的已审核注音（可选）
    takaSays: string[];     // 塔卡口吻（定稿）
    source: { title: string; author: string; license: string; url: string; url2?: string; licenseUrl?: string }; // 图片许可四元组；url2 = 合成图第二来源页
}

export interface VerticalPage {
    id: string;
    text: string; // 原文中的连续片段，包括换行与空格
    pinyin: (string | null)[]; // 按 Unicode 字符逐个对齐
    reviewed: boolean; // 须经人工校对后才能公开展示注音
    cues?: { id: string; kind: "static"; file: string; who: string; text: string }[];
    silent?: boolean;
    stream?: { end: number; cues?: NonNullable<VerticalPage['cues']>; silent?: boolean }[]; // reviewed sentence endpoints in Unicode code points
    dwellMs?: number; // 本页尾停毫秒（0..10000，缺省用阅读器全局值）；风声/沉默等特殊页用
}

/* ===== 包级可选呈现协议：portrait 为竖屏导演轨，landscape 复用页面结构覆盖横屏坐标与演出。
   无 presentation 的包完全走原路径；本协议不含任何本地化文案，译文包无需复制。 ===== */

export type VfxAt = { cue: string };
export type ActorTween = {
    from: [number, number, number];
    to?: [number, number, number];
    ease: 'glide' | 'ease-out' | 'soft-bounce';
    durationMs: number;
};
export type ActorPoseOverride = { x?: number; y?: number; rotate?: number };
export type CameraDirection = {
    zoom?: number;
    pan?: [number, number];
    shake?: { strength: 'small'; times: number };
    durationMs: number;
};
export type StageVfx = {
    kind: 'wind-streaks' | 'bubbles' | 'splash-drops' | 'spark-low';
    at?: VfxAt;
    durationMs: number;
    density: 'low' | 'mid';
};
export type LightPulse = {
    target: 'eye';
    count: number;
    intervalMs: number;
    color: 'warm' | 'amber' | 'warn';
    at?: VfxAt;
};
export type CodexSpot = {
    entry: string;
    actor: string | { x: number; y: number; size: number };
    pages?: string[];
};
export type TakaRig = {
    energyLamp: {
        part: 'eyeRing';
        tiers?: { mid: number; low: number };
        lowMotion?: 'pulse' | 'pulse-tremor';
    };
};

/** 页面演出覆盖：按完整 page id 查找。缺省语义：show=[]、taka=[50,55,0]、takaSize=38、无 effect */
export interface PortraitPagePresentation {
    taka?: [number, number, number]; // 塔卡位姿 [x, y, tilt]：画布 % 坐标（左上为原点的坐标系）+ 旋转角（度）
    takaSize?: number; // 塔卡宽度占画布 %（(0,100]，缺省 38）；近景登场页用它推近镜头
    effect?: 'sleeping' | 'cleaning' | 'greeting'; // 页面演出态：greeting = 近景柔光 + 歪头/眨眼，玻璃月牙同步
    show?: string[]; // 本页可见的 actor 名（必须是该场景 actors 里声明过的名字）
    actorTweens?: Record<string, ActorTween>; // v2 页面 actor 位移动画
    actorPoses?: Record<string, ActorPoseOverride>; // v2 页面 actor 位姿覆写
    camera?: CameraDirection; // v2 页面镜头指令
    vfx?: StageVfx[]; // v2 页面粒子/氛围特效
    lightPulse?: LightPulse; // v2 页面光源脉冲
    stageCue?: StageCue; // 可选拼贴演出；缺席等于今天的页，不进 v2 字段门
}

export type StageCueAct = "nod" | "blink_warm" | "prop_wiggle";
export interface StageCue {
    bgPreset?: "undersea_collage_v1";
    activeProps?: string[];
    camera?: "zoom_in_soft";
    allowedActs?: StageCueAct[];
}

export interface PortraitScenePresentation {
    actors?: BookActor[]; // 本场景可选的常驻角色池；页面用 show 从中挑选可见者
    pages?: Record<string, PortraitPagePresentation>; // 完整 page id → 演出覆盖
    codexSpots?: CodexSpot[]; // v2 场景级记忆库高亮热点
}

export interface Presentation {
    portrait?: { scenes: Record<string, PortraitScenePresentation> };
    landscape?: { scenes: Record<string, PortraitScenePresentation> };
}

/** 意图路由声明（阻塞-1，2026-11-14）：go 必须是本包场景键；stay/back 只能是哨兵值。
 *  未声明的意图走默认规则：stay/ask/feel/care/other=@stay，back=@exit，go=原默认目标。 */
export interface IntentNext {
    stay?: "@stay";
    go?: string;
    back?: "@exit";
}

export type PreSequenceAct = "shrink" | "bubbles" | "peek";
export interface PreSequenceTarget { id: string; x: number; y: number; act: PreSequenceAct }
export type PreSequenceStep =
  | { type: "interactive_light_up"; preset: "undersea_dark_v1"; targets: PreSequenceTarget[] }
  | { type: "comic_panels"; sequence: "cg_stars_and_old_bot"; count: 4 };

export interface Scene {
    mode?: "swim" | "land";
    text: string;
    background?: string; // 场景背景图（相对故事包根）；缺省保持上一场景
    book?: BookLayout;   // 横屏绘本模式构图（缺省：background 作左页 + 塔卡默认位 + 选项全退化气泡按钮）
    cost?: number;
    sun?: number;
    setBattery?: number;
    eyeState?: EyeState;
    endState?: EyeState;
    ai?: boolean;
    beats?: string[];
    environment?: "underwater" | "surface"; // 场景覆盖；缺省继承包级 environment，未声明则为 neutral。
    whaleHealed?: boolean; // ch02：敷伤之后（ride 及后续场景）隐藏 whale.svg 的 .wh-wound 划痕；缺省显示
    verticalPages?: VerticalPage[];
    freeInput?: boolean;
    present_characters?: string[]; // 本幕允许出现或发言的角色白名单；其他角色一律不得出现
    primarySpeaker?: string; // 自由对话的主回应角色；该角色先开口并主导回应，塔卡仅作简短动作呼应
    choiceRouting?: boolean; // 多分支自由输入按孩子原话精确匹配预设选项推进；stay/back 仍优先
    freeInputNext?: string; // 自由输入（选项 C）生成后的跳转目标；优先于 choices[0].next / scene.next（第四章「自由输入统跳 E」）
    intentNext?: IntentNext; // 按孩子意图路由自由输入（阻塞-1）：go 目标场景；stay/back 用哨兵值，缺省走默认规则
    freeInputMaxLength?: number; // 该场景自由输入字数上限（默认 300；个别场景可收紧）
    isSpecialListen?: boolean;
    listenLabel?: string; // isSpecialListen 场景聆听条结束按钮文案（不含省略号，展示时引擎补）
    listenLabelPinyin?: PinyinAnnotation; // listenLabel 的已审核注音（同 listenLabel 逐码点对齐）
    ending?: boolean; // 结局标记（不动电量版）：会话收尾 + 「回到书架」。setBattery 场景天然是结局
    restPoint?: boolean; // 低龄自然停点：超过参考时长后到达此场景提议继续/明天再来（5-6 不启用）
    voiceOverrides?: Record<string, string>; // 场景级声线覆盖：{角色名: 声线id}，只改朗读者不改显示文本
    next?: string;
    choices?: Choice[];
    codex?: CodexLink[]; // 记忆库：本场景可点的关键词（打字机播完后高亮）
    speechCue?: {who:string;template:string;atomic:true};
    freeInputAchievement?: string;
    sounds?: SceneSound[];
    interactions?: SceneTouch[]; // Optional picture gestures; never alter story choices or narration.
    mechanic?: string; // 玩法声明引用（2026-10-03 组件化）：指向包级 mechanics 表的声明 id（如第四章收集 "farm-collect"）
    preSequence?: PreSequenceStep[]; // 可选序章前奏。缺席等于没有前奏；播放器只在竖屏且开关打开时读取
}

export type EyeState = "st-standby" | "st-thinking" | "st-pondering" | "st-listening" | "st-low" | "st-off";

/* ===== 横屏绘本模式（2026-08-31，plan: docs/superpowers/plans/2026-08-31-landscape-book-mode.md） ===== */
interface BookHotspot {
    /** Actual object region in the original art; x/y remain the sound anchor. */
    artTarget?: { x: number; y: number; width: number; height: number };
    choice: number;      // 对齐 choices 下标
    actor: string;       // pack.characters 注册的角色，或引擎内置件（public/characters/）
    x: number;           // 左页内位置 %（左上原点）
    y: number;
    size?: number;       // 宽度占左页 %（缺省 14）
    flip?: boolean;      // 水平镜像（与 BookActor.flip 同义，如让朝右的海鸥回头看我方）
}

/* 场景常驻角色（2026-09-03 演出效果）：非交互，随场景渲染即在画面里；与 hotspot 的区别是不绑选项、不可点 */
export interface BookActor {
    actor: string;       // pack.characters 注册的角色，或引擎内置件（public/characters/）
    x: number;           // 左页内位置 %（左上原点）
    y: number;
    size?: number;       // 宽度占左页 %（缺省 20）
    flip?: boolean;      // 水平镜像（如让朝右的海鸥回头看我方）
    rotate?: number;     // 旋转角（度，如鲸鱼下沉俯角）
}

interface BookLayout {
    art?: string;        // 左页画面（缺省 = scene.background）
    artFade?: boolean;   // 游戏舞台原画四边渐隐，露出模糊延展；默认关闭
    taka?: { x?: number; y?: number; size?: number; rotate?: number }; // 缺省 14/34/46%/0；显式 size 放大 1.35 倍并 clamp
    decor?: ("waves" | "sun" | "bubbles")[];
    actors?: BookActor[]; // 常驻角色（非交互）
    hotspots?: BookHotspot[];
    camera?: CameraDirection; // 横屏场景镜头；缺省映射 presentation.portrait 当前页或轻推镜
}

export interface AchievementMeta {
    /** 给孩子看的一句话短句（不超过 16 字，具象、温暖） */
    childLine?: string;
    /** 给家长看的教育/发展锚点，格式：具体观察到的行为 + 一句话 3-6 岁发展意义 */
    parentAnchor?: string;
    /** 关联的图鉴/科普 ID（可选） */
    codexIds?: string[];
    /** 关联的 1-2 个低龄英文词（可选） */
    keywords?: string[];
    /** 真实徽章/贴纸图片路径（可选；缺省回退光晕占位画框） */
    iconUrl?: string;
    /** 典藏卡稀有度预留（缺省 normal） */
    rarity?: "normal" | "rare";
}

export interface AchievementDef extends AchievementMeta {
    id: string;
    name: string;
    icon: string;
    desc: string;
    unlockScene: string | null;
    unlockEvent?: "naming-success" | "free-input-success";
}

export interface StoryPack {
    id: string;
    title: string;
    version: number;
    formatVersion?: number; // 数据协议版本；缺省=1，v2 字段存在时必须 ≥2
    environment?: "underwater" | "surface"; // 场景未显式声明时的默认环境
    cover?: string;   // 书架封面（相对故事包根）
    summary?: string; // 书架一句话简介
    ttsAliases?: Record<string, string>; // 读音别名：显示文本不动，只改喂给 TTS 的文案（757 → 七五七）
    characters?: Record<string, string>; // 绘本模式角色 SVG 注册表：actor 名 → 相对故事包根路径
    startScene: string;    // 首次进入（通常是 prologue）
    restartScene: string;  // 「重新开始」目标；进入时电量回满
    depletedScene: string; // 非结局场景电量耗尽时的被动结局
    speakers: Record<string, string>; // 台词归属表：角色中文名 → 声线 id
    achievements: AchievementDef[];
    codex?: { entries: CodexEntry[] }; // 记忆库词条表（2026-08-25）
    audioPolicy?: {disabledLanguages:string[]};
    textFormat?: 'speaker-lines';
    speechAssets?: string[]; // Sidecar declarations for fixed mechanic speech; consumed by TTS pipeline.
    sceneAliases?: Record<string,string>; // Redirect saved checkpoints after a scene is merged.
    mechanics?: Record<string, MechanicDecl>; // 玩法声明表（2026-10-03 组件化）：声明 id → { type: 组件注册名, ...参数 }；场景用 mechanic 字段引用
    presentation?: Presentation; // portrait 竖屏导演轨 + landscape 横屏坐标/演出覆写；缺省走原路径
    narrativeAgeBands?: AgeBand[]; // 声明完整低龄旁白节奏已重写（story-schema 校验连续纯旁白 ≤2）
    takaRig?: TakaRig; // v2 塔卡机体 rig 声明（不含文案，译文包无需复制）
    scenes: Record<string, Scene>;
    baseUrl: string; // 故事包根路径（音频等资产相对它解析），加载时注入
    langs?: string[]; // 可用语言（由 sync-content 探测 story.<lang>.json 写入 index.json；包本体不带）
}

/** 加载故事包。baseUrl 必须以 / 结尾，如 "stories/ch01-wind/"
 *  lang=en 时优先 story.en.json（缺失回退中文包）；id 永远归一为目录名（语言无关，
 *  进度/成就/记忆库/书的存储键不含语言——2026-08-28 i18n spec §3） */
export async function loadStoryPack(baseUrl: string, lang = "zh"): Promise<StoryPack> {
    let pack: StoryPack | null = null;
    if (lang !== "zh") {
        const res = await fetch(`${baseUrl}story.${lang}.json?v=` + Date.now()).catch(() => null);
        if (res && res.ok) pack = (await res.json()) as StoryPack;
    }
    if (!pack) {
        const res = await fetch(baseUrl + "story.json?v=" + Date.now()); // 创作期防缓存
        if (!res.ok) throw new Error("story.json 加载失败: HTTP " + res.status);
        pack = (await res.json()) as StoryPack;
    }
    pack.baseUrl = baseUrl;
    pack.id = baseUrl.split("/").filter(Boolean).pop()!; // id 归一：译文包的 "-en" 后缀不进存储键
    if (import.meta.env.DEV && typeof pack.formatVersion === 'number' && pack.formatVersion > 2) {
        console.warn(`[TAKA] 故事包 ${pack.id} 使用未来格式版本 formatVersion=${pack.formatVersion}，播放器可能无法识别部分字段`);
    }
    return pack;
}

/** 书架索引条目（apps/player/public/stories/index.json，由 sync-content.mjs 生成） */
export interface StoryMeta {
    id: string;
    title: string;
    summary: string;
    cover: string;    // 完整相对路径 stories/<id>/<cover>，无封面为空串
    achIds: string[]; // 本故事的成就 id 表（书架计数用）
    achievements?: (AchievementMeta & { id: string; name: string; icon: string; desc: string })[]; // 成就墙用内联定义
    codexEntries?: CodexEntry[]; // 记忆库面板用内联词条（image 已拼完整路径）
    langs?: string[]; // 可用语言（sync-content 探测 story.<lang>.json）
    alt?: Record<string, { title: string; summary: string;
        achievements?: (AchievementMeta & { id: string; name: string; icon: string; desc: string })[];
        codexEntries?: CodexEntry[] }>; // 各语言的展示文案（书架/成就墙/记忆库切换用）
}

/** 书架索引：书架页列出全部故事 */
export async function loadStoriesIndex(): Promise<StoryMeta[]> {
    try {
        const res = await fetch("stories/index.json?v=" + Date.now());
        if (!res.ok) return [];
        return ((await res.json()).stories || []) as StoryMeta[];
    } catch { return []; }
}
