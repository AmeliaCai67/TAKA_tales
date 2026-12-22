// 28 枚花边邮票风彩色贴纸的唯一映射表（玩家端弹窗/卡册/成就墙与家长后台共用）。
// 纯 SVG ?url 映射，不依赖 story.ts / age-band 等玩家端运行期模块，方便跨端安全引用。
// node --test 原生模式解析不了 .svg?url，测试请走 test/helpers/load-player-module.mjs（esbuild）。
import coralUrl from "./assets/achievements/badge-coral.svg?url";
import whaleUrl from "./assets/achievements/badge-whale.svg?url";
import shellUrl from "./assets/achievements/badge-shell.svg?url";
import inceptionUrl from "./assets/achievements/badge-inception.svg?url";
import bondUrl from "./assets/achievements/badge-bond.svg?url";
import homecomingUrl from "./assets/achievements/badge-homecoming.svg?url";
import listenToWindUrl from "./assets/achievements/badge-listen_to_wind.svg?url";
import meet757Url from "./assets/achievements/badge-meet-757.svg?url";
import deepInsistUrl from "./assets/achievements/badge-deep-insist.svg?url";
import firstRainbowUrl from "./assets/achievements/badge-first-rainbow.svg?url";
import curiousQUrl from "./assets/achievements/badge-curious-q.svg?url";
import dingdingUrl from "./assets/achievements/badge-dingding.svg?url";
import memoryMenderUrl from "./assets/achievements/badge-memory-mender.svg?url";
import missionCompleteUrl from "./assets/achievements/badge-mission-complete.svg?url";
import sailAwayUrl from "./assets/achievements/badge-sail-away.svg?url";
import ch04WantChangeUrl from "./assets/achievements/badge-ch04_want_change.svg?url";
import ch04MyHeartEternalUrl from "./assets/achievements/badge-ch04_my_heart_eternal.svg?url";
import ch04MomUrl from "./assets/achievements/badge-ch04_mom.svg?url";
import ch04SlowUrl from "./assets/achievements/badge-ch04_slow.svg?url";
import ch04LoveDeathUrl from "./assets/achievements/badge-ch04_love_death.svg?url";
import ch04DandelionUrl from "./assets/achievements/badge-ch04_dandelion.svg?url";
import ch04RememberUrl from "./assets/achievements/badge-ch04_remember.svg?url";
import ch04NeverForgetUrl from "./assets/achievements/badge-ch04_never_forget.svg?url";
import ch05RoundAndRoundUrl from "./assets/achievements/badge-ch05_round_and_round.svg?url";
import ch05GreatDaisyUrl from "./assets/achievements/badge-ch05_great_daisy.svg?url";
import ch05YourNameUrl from "./assets/achievements/badge-ch05_your_name.svg?url";
import ch05DaisyBellUrl from "./assets/achievements/badge-ch05_daisy_bell.svg?url";
import ch05FoodFirstUrl from "./assets/achievements/badge-ch05_food_first.svg?url";
/** 成就 id → 贴纸 URL；id 必须是故事包里真实存在的成就 */
export const ACHIEVEMENT_STICKER_URLS: Readonly<Record<string, string>> = {
    coral_cleaner: coralUrl,
    inception: inceptionUrl,
    bond: bondUrl,
    homecoming: homecomingUrl,
    listen_to_wind: listenToWindUrl,
    "meet-757": meet757Url,
    "deep-insist": deepInsistUrl,
    "whale-healed": whaleUrl,
    "first-rainbow": firstRainbowUrl,
    "curious-q": curiousQUrl,
    dingding: dingdingUrl,
    "memory-mender": memoryMenderUrl,
    "mission-complete": missionCompleteUrl,
    "sail-away": sailAwayUrl,
    ch04_want_change: ch04WantChangeUrl,
    ch04_my_heart_eternal: ch04MyHeartEternalUrl,
    ch04_mom: ch04MomUrl,
    ch04_slow: ch04SlowUrl,
    ch04_love_death: ch04LoveDeathUrl,
    ch04_dandelion: ch04DandelionUrl,
    ch04_remember: ch04RememberUrl,
    ch04_never_forget: ch04NeverForgetUrl,
    ch05_round_and_round: ch05RoundAndRoundUrl,
    ch05_great_daisy: ch05GreatDaisyUrl,
    ch05_shell_found: shellUrl,
    ch05_your_name: ch05YourNameUrl,
    ch05_daisy_bell: ch05DaisyBellUrl,
    ch05_food_first: ch05FoodFirstUrl,
};


export function achievementStickerUrl(id: string): string | null {
    return ACHIEVEMENT_STICKER_URLS[id] ?? null;
}
