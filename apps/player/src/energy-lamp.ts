// 塔卡眼灯黑色外圈电量弧：纯映射、开关与一次性颤抖判定。
// 不持有剧情状态；电量结算继续由 engine.ts 拥有。
import type { EyeState, TakaRig } from "./story";

export type EnergyTier = "depleted" | "low" | "mid" | "high";
export type EnergyEyeState = EyeState | "st-speaking";
export type RingToken = "energy-depleted" | "energy-low" | "energy-mid" | "energy-high";
export type LampToken = "off" | "warn" | "amber" | "warm";
export type EnergyMotion = "off" | "pulse" | "pulse-tremor" | "slow-breathe" | "breathe";

export interface EnergyFrame {
  tier: EnergyTier;
  eyeState: EnergyEyeState;
  lampToken: LampToken;
  ringToken: RingToken;
  batteryRatio: number; // 0..1，HUD 与立绘唯一弧长来源
  motion: EnergyMotion;
}

/** 开关读取：URL 同名参数优先，0/1 写入 localStorage；异常时默认开启。
 *  必须写成 !== "0"，不能是 === "1"（默认关的写法）。 */
export function energyLampEnabled(): boolean {
  try {
    const param = new URLSearchParams(globalThis.location.search).get("taka_energy_lamp");
    if (param === "0") { localStorage.setItem("taka_energy_lamp", "0"); return false; }
    if (param === "1") { localStorage.setItem("taka_energy_lamp", "1"); return true; }
    return localStorage.getItem("taka_energy_lamp") !== "0";
  } catch {
    return true;
  }
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

/** 统一计算电量档、眼灯状态、颜色 token 与弧长。
 *  先 clamp battery 到 0..100；非法/缺失 rig 使用 eyeRing + 29/70 + pulse-tremor。 */
export function resolveEnergy(
  battery: number,
  declaredEye?: EnergyEyeState,
  rig?: TakaRig["energyLamp"],
  reducedMotion?: boolean,
): EnergyFrame {
  const clamped = clamp(battery, 0, 100);

  // 阈值：非法/缺失 rig 回退到 29/70，并保证 low < mid。
  const rawLow = rig?.tiers?.low;
  const rawMid = rig?.tiers?.mid;
  const lowValid = typeof rawLow === "number" && Number.isFinite(rawLow) && rawLow >= 0 && rawLow < 100;
  const midValid = typeof rawMid === "number" && Number.isFinite(rawMid) && rawMid > 0 && rawMid <= 100;
  const rigValid = lowValid && midValid && rawLow! < rawMid!;
  const lowThreshold = Math.round(rigValid ? clamp(rawLow!, 0, 99) : 29);
  const midThreshold = Math.round(rigValid ? Math.max(lowThreshold + 1, clamp(rawMid!, 0, 100)) : 70);

  let tier: EnergyTier;
  if (clamped === 0) tier = "depleted";
  else if (clamped <= lowThreshold) tier = "low";
  else if (clamped <= midThreshold) tier = "mid";
  else tier = "high";

  // 眼灯优先级：0 → st-off；显式非 standby 保持；低电 standby/缺省 → st-low；其余 declared/standby。
  let eyeState: EnergyEyeState;
  if (tier === "depleted") eyeState = "st-off";
  else if (declaredEye && declaredEye !== "st-standby") eyeState = declaredEye;
  else if (tier === "low") eyeState = "st-low";
  else eyeState = declaredEye ?? "st-standby";

  const ringToken: RingToken = tier === "depleted" ? "energy-depleted"
    : tier === "low" ? "energy-low"
    : tier === "mid" ? "energy-mid"
    : "energy-high";

  const lampToken: LampToken = tier === "depleted" ? "off"
    : tier === "low" ? "warn"
    : tier === "mid" ? "amber"
    : "warm";

  // 动态：reduced-motion 下低电退为无颤抖的静态 pulse。
  let motion: EnergyMotion;
  if (tier === "depleted") motion = "off";
  else if (tier === "low") motion = reducedMotion ? "pulse" : (rig?.lowMotion ?? "pulse-tremor");
  else if (tier === "mid") motion = "slow-breathe";
  else motion = "breathe";

  return {
    tier,
    eyeState,
    lampToken,
    ringToken,
    batteryRatio: clamped / 100,
    motion,
  };
}

/** 仅在首次进入 low 档且 motion 为 pulse-tremor 时返回 true；持续 low / reduced-motion 不重复。 */
export function shouldTremor(previous: EnergyTier | null, next: EnergyFrame): boolean {
  return previous !== "low" && next.tier === "low" && next.motion === "pulse-tremor";
}

/** 读屏文案：只给分档描述，不读百分比；精确数字留在设置抽屉。 */
export function energyAriaLabel(battery: number, lang: "zh" | "en"): string {
  const clamped = clamp(battery, 0, 100);
  if (clamped === 0) return lang === "zh" ? "塔卡能源耗尽" : "TAKA's energy is gone";
  if (clamped <= 29) return lang === "zh" ? "塔卡还剩一点能量" : "TAKA has a little energy left";
  if (clamped <= 70) return lang === "zh" ? "塔卡还剩一些能量" : "TAKA has some energy left";
  return lang === "zh" ? "塔卡能量充足" : "TAKA has plenty of energy";
}
