// 塔卡外观数据模型（阶段 1B）：色板、校验、存储、SVG 应用、坐标过滤。
// 不持有入口/UI 状态；点击「开始故事」后由调用方显式 save + apply。
import { session } from "./session";
import { resolveTakaVoice, DEFAULT_TAKA_VOICE_ID, type TakaVoiceId } from "./taka-voices";
import { voicePickerEnabled } from "./voice-picker";
import { findSvgPart } from "./scene-host";

export type ShellColor = "original" | "sun" | "sky" | "coral" | "mint";
export type SprayColor = Exclude<ShellColor, "original">;
export type SprayShape = "dot" | "star" | "dash";

export interface TakaMark {
  color: SprayColor;
  shape: SprayShape;
  x: number;        // 外壳归一化 0..1
  y: number;        // 外壳归一化 0..1
  rotation: number; // -180..180
}

export interface TakaLook {
  version: 1;
  shellColor: ShellColor;
  marks: TakaMark[];
  voiceId: TakaVoiceId;
}

export const MAX_MARK_GROUPS = 24;

export interface ShellPaletteEntry {
  top: string;
  mid: string;
  bottom: string;
  spray: string;
}

export const SHELL_PALETTE: Record<ShellColor, ShellPaletteEntry | null> = {
  original: null,
  // 明快温润油画棒原色板（鹅黄/赭黄、天蓝/钴蓝、珊瑚橘红、通透海藻绿）
  sun: { top: "#FFF199", mid: "#FFD046", bottom: "#E59824", spray: "#FF6B4A" },
  sky: { top: "#A8E6FF", mid: "#45B6F2", bottom: "#2678C4", spray: "#FFE066" },
  coral: { top: "#FFC0AA", mid: "#FF765E", bottom: "#D94646", spray: "#FFF3B8" },
  mint: { top: "#B2F2D4", mid: "#42C994", bottom: "#1F916C", spray: "#78D8FF" },
};

const SHELL_COLORS: ShellColor[] = ["original", "sun", "sky", "coral", "mint"];
const SPRAY_COLORS: SprayColor[] = ["sun", "sky", "coral", "mint"];
const SPRAY_SHAPES: SprayShape[] = ["dot", "star", "dash"];

const GUEST_VOICE_KEY = "taka_guest_voice_id";
const SHELL_RECT = { x: 60, y: 45, w: 100, h: 102 };
const GLASS_CIRCLE = { cx: 110, cy: 88, r: 30 };
const STATUS_LAMP_RECT = { x: 88, y: 132, w: 44, h: 9 };

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function isFiniteNumber(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n);
}

function isValidShellColor(c: unknown): c is ShellColor {
  return typeof c === "string" && (SHELL_COLORS as string[]).includes(c);
}

function isValidSprayColor(c: unknown): c is SprayColor {
  return typeof c === "string" && (SPRAY_COLORS as string[]).includes(c);
}

function isValidSprayShape(s: unknown): s is SprayShape {
  return typeof s === "string" && (SPRAY_SHAPES as string[]).includes(s);
}

function normalizeMark(m: unknown): TakaMark | null {
  if (!m || typeof m !== "object" || Array.isArray(m)) return null;
  const v = m as Record<string, unknown>;
  if (!isValidSprayColor(v.color)) return null;
  if (!isValidSprayShape(v.shape)) return null;
  const x = isFiniteNumber(v.x) ? clamp(v.x, 0, 1) : NaN;
  const y = isFiniteNumber(v.y) ? clamp(v.y, 0, 1) : NaN;
  const rotation = isFiniteNumber(v.rotation) ? clamp(v.rotation, -180, 180) : NaN;
  if (Number.isNaN(x) || Number.isNaN(y) || Number.isNaN(rotation)) return null;
  return { color: v.color, shape: v.shape, x, y, rotation };
}

export function defaultTakaLook(): TakaLook {
  return { version: 1, shellColor: "original", marks: [], voiceId: DEFAULT_TAKA_VOICE_ID };
}

export function sanitizeTakaLook(value: unknown): TakaLook {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return defaultTakaLook();
  }
  const v = value as Record<string, unknown>;
  if (v.version !== 1) return defaultTakaLook();

  const shellColor = isValidShellColor(v.shellColor) ? v.shellColor : "original";
  const voiceId = resolveTakaVoice(v.voiceId).id;
  const rawMarks = Array.isArray(v.marks) ? v.marks : [];
  const marks: TakaMark[] = [];
  for (const m of rawMarks) {
    const nm = normalizeMark(m);
    if (nm) {
      marks.push(nm);
      if (marks.length >= MAX_MARK_GROUPS) break;
    }
  }
  return { version: 1, shellColor, marks, voiceId };
}

export function lookStorageKey(storyId: string, childId: number | null): string {
  return `taka_look_v1_${storyId}_${childId ?? "guest"}`;
}

function readLocalLook(storyId: string, childId: number | null): TakaLook {
  try {
    const raw = localStorage.getItem(lookStorageKey(storyId, childId));
    if (!raw) return defaultTakaLook();
    return sanitizeTakaLook(JSON.parse(raw) as unknown);
  } catch {
    return defaultTakaLook();
  }
}

/** 云端声线优先于本地缓存；缺失/非法云端值不覆盖本地。 */
function mergeCloudVoice(look: TakaLook, childId: number | null): TakaLook {
  const child = session.children.find(c => c.id === childId);
  const cloudVoice = child?.prefs?.taka_voice_id;
  if (typeof cloudVoice !== "string") return look;
  // resolveTakaVoice 会把未知字符串收成 classic_bot。只有原值本身就在清单里，才允许覆盖本地。
  const resolved = resolveTakaVoice(cloudVoice);
  if (resolved.id !== cloudVoice) return look;
  if (resolved.id === look.voiceId) return look;
  return { ...look, voiceId: resolved.id };
}

/** 游客声线是跨章全局偏好。未知值不覆盖本章已经保存的声线。 */
function readGuestVoice(): TakaVoiceId | null {
  try {
    const raw = localStorage.getItem(GUEST_VOICE_KEY);
    if (typeof raw !== "string" || !raw) return null;
    const resolved = resolveTakaVoice(raw);
    return resolved.id === raw ? resolved.id : null;
  } catch {
    return null;
  }
}

function withGuestVoice(look: TakaLook): TakaLook {
  const guestVoice = readGuestVoice();
  if (!guestVoice || guestVoice === look.voiceId) return look;
  return { ...look, voiceId: guestVoice };
}

export function loadTakaLook(storyId: string, childId?: number | null): TakaLook {
  const cid = childId === undefined ? session.childId : childId;
  const local = readLocalLook(storyId, cid);
  // 登录孩子以云端声线为准；游客声线是全局偏好，外壳和涂鸦仍按章节存。
  if (cid != null) return mergeCloudVoice(local, cid);
  return withGuestVoice(local);
}

export function currentTakaVoiceId(storyId: string): TakaVoiceId {
  // 声线选择未开放时一律用默认经典声线：存过的选择保留在本地，等开关打开再恢复。
  if (!voicePickerEnabled()) return DEFAULT_TAKA_VOICE_ID;
  return loadTakaLook(storyId).voiceId;
}

export function saveTakaLook(
  storyId: string,
  childId: number | null | undefined,
  look: TakaLook,
): void {
  const cid = childId === undefined ? session.childId : childId;
  const clean = sanitizeTakaLook(look);
  try {
    localStorage.setItem(lookStorageKey(storyId, cid), JSON.stringify(clean));
    // 游客声线单独落一条全局键：清掉本章涂鸦（clearTakaLook）不会把声线一起清掉，
    // 换章时也读得到，不必等该章自己有一份外观记录。
    if (cid == null) localStorage.setItem(GUEST_VOICE_KEY, clean.voiceId);
  } catch {
    // 存储失败只保留内存外观，不阻断开播。
  }
}

export function clearTakaLook(storyId: string, childId?: number | null): void {
  const cid = childId === undefined ? session.childId : childId;
  try {
    localStorage.removeItem(lookStorageKey(storyId, cid));
  } catch {
    // 存储失败不阻断重置语义。
  }
}

function setShellColorVars(target: Element, color: ShellColor): void {
  if (!(target as HTMLElement).style) return;
  const style = (target as HTMLElement).style;
  if (color === "original") {
    style.removeProperty("--taka-shell-top");
    style.removeProperty("--taka-shell-mid");
    style.removeProperty("--taka-shell-bottom");
    style.removeProperty("--taka-shell-spray");
    return;
  }
  const p = SHELL_PALETTE[color];
  if (!p) return;
  style.setProperty("--taka-shell-top", p.top);
  style.setProperty("--taka-shell-mid", p.mid);
  style.setProperty("--taka-shell-bottom", p.bottom);
  style.setProperty("--taka-shell-spray", p.spray);
}

function createMarkNode(mark: TakaMark): Element {
  const ns = "http://www.w3.org/2000/svg";
  const g = document.createElementNS(ns, "g");
  const cx = SHELL_RECT.x + mark.x * SHELL_RECT.w;
  const cy = SHELL_RECT.y + mark.y * SHELL_RECT.h;
  g.setAttribute("transform", `translate(${cx.toFixed(2)}, ${cy.toFixed(2)}) rotate(${mark.rotation.toFixed(1)})`);
  g.setAttribute("class", `taka-mark taka-mark-${mark.shape}`);

  let seed = (Math.round(mark.x * 10000 + mark.y * 20000 + mark.rotation * 100) >>> 0) || 1;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < 4; i++) {
    const ox = (random() - 0.5) * 6;
    const oy = (random() - 0.5) * 6;
    const radius = 1.5 + random() * 2.5;
    const opacity = 0.65 + random() * 0.3;
    let child: Element;
    switch (mark.shape) {
      case "dot":
        child = document.createElementNS(ns, "circle");
        child.setAttribute("r", radius.toFixed(2));
        break;
      case "star": {
        child = document.createElementNS(ns, "polygon");
        const pts: string[] = [];
        for (let point = 0; point < 10; point++) {
          const angle = (Math.PI / 5) * point - Math.PI / 2;
          const r = point % 2 === 0 ? radius * 1.4 : radius * 0.7;
          pts.push(`${(Math.cos(angle) * r).toFixed(2)},${(Math.sin(angle) * r).toFixed(2)}`);
        }
        child.setAttribute("points", pts.join(" "));
        break;
      }
      case "dash":
        child = document.createElementNS(ns, "rect");
        child.setAttribute("x", (-radius * 1.4).toFixed(2));
        child.setAttribute("y", (-radius / 2).toFixed(2));
        child.setAttribute("width", (radius * 2.8).toFixed(2));
        child.setAttribute("height", radius.toFixed(2));
        child.setAttribute("rx", (radius / 2).toFixed(2));
        break;
    }
    child.setAttribute("transform", `translate(${ox.toFixed(2)}, ${oy.toFixed(2)})`);
    child.setAttribute("opacity", opacity.toFixed(2));
    child.setAttribute("fill", SHELL_PALETTE[mark.color]?.spray ?? "#ffffff");
    g.appendChild(child);
  }
  return g;
}

function applyToShell(shellGroup: Element, look: TakaLook): void {
  const svg = shellGroup.closest("svg");
  if (!svg) return;
  setShellColorVars(svg, look.shellColor);

  let marksGroup = shellGroup.querySelector(".taka-paint-marks");
  if (!marksGroup) {
    marksGroup = document.createElementNS("http://www.w3.org/2000/svg", "g");
    marksGroup.setAttribute("class", "taka-paint-marks");
    const shellId = shellGroup.id || shellGroup.getAttribute("id") || "";
    const cover = shellId === "tk-shell-cover";
    const namespace = shellId.match(/^(story-svg-\d+-)tk-shell$/)?.[1] ?? "";
    const suffix = cover ? "-cover" : "";
    marksGroup.setAttribute("clip-path", `url(#${namespace}tk-shell-clip${suffix})`);
    marksGroup.setAttribute("filter", `url(#${namespace}tk-paint-grain${suffix})`);
    marksGroup.setAttribute("aria-hidden", "true");
    shellGroup.insertBefore(marksGroup, shellGroup.children[1] ?? null);
  }
  marksGroup.textContent = "";

  for (const mark of look.marks.slice(0, MAX_MARK_GROUPS)) {
    marksGroup.appendChild(createMarkNode(mark));
  }
}

export function applyTakaLook(look: TakaLook): void {
  if (typeof document === "undefined") return;
  const shells = new Set<Element>();
  const mainShell = findSvgPart(document, "tk-shell");
  const coverShell = findSvgPart(document, "tk-shell-cover");
  if (mainShell) shells.add(mainShell);
  if (coverShell) shells.add(coverShell);
  if (typeof document.querySelectorAll === "function") {
    for (const shell of document.querySelectorAll('[id$="-tk-shell"]')) shells.add(shell);
  }
  for (const shell of shells) applyToShell(shell, look);
  if (typeof CustomEvent === "function" && typeof document.dispatchEvent === "function") {
    document.dispatchEvent(new CustomEvent("taka-look-change", { detail: look }));
  }
}

export function toShellMarkPoint(svgX: number, svgY: number): { x: number; y: number } | null {
  if (!isFiniteNumber(svgX) || !isFiniteNumber(svgY)) return null;

  const nx = (svgX - SHELL_RECT.x) / SHELL_RECT.w;
  const ny = (svgY - SHELL_RECT.y) / SHELL_RECT.h;
  if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return null;

  const dx = svgX - GLASS_CIRCLE.cx;
  const dy = svgY - GLASS_CIRCLE.cy;
  if (dx * dx + dy * dy <= GLASS_CIRCLE.r * GLASS_CIRCLE.r) return null;

  if (
    svgX >= STATUS_LAMP_RECT.x &&
    svgX <= STATUS_LAMP_RECT.x + STATUS_LAMP_RECT.w &&
    svgY >= STATUS_LAMP_RECT.y &&
    svgY <= STATUS_LAMP_RECT.y + STATUS_LAMP_RECT.h
  ) {
    return null;
  }

  return { x: nx, y: ny };
}
