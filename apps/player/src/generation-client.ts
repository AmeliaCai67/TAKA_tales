// All story input entries share account/guest identity and API configuration.
import {api, ApiError, type DialogueContext, type TakaReaction} from './api';
import type { StoryAct } from './engine-types';
import {ensureAnonId} from './anon';
import {session, generationChildId} from './session';
import {pack, registerSpeakers} from './pack';
import {storyState} from './story-state';
import {lang, t} from './i18n';
import {detectInputLanguage, type InputLanguage} from './input-language';
import {speechPref} from './settings';
import {storyAudioDisabled} from './audio-policy';
import {openPcmPreconnect, pcmStreamEnabled, type PcmPreconnect} from './tts-transport';
import {currentAgeBand} from './age-band';

export interface StoryReply {
    type: "advance" | "stay" | "ignore";
    text: string;
    retried: boolean;
    /** 阻塞-1（2026-11-14）：服务端统一决定的剧情动作与目标。
     *  action=exit → 回书架（P0-1 链路）；advance 的 next 是服务端解析后的目标场景，
     *  旧服务端/未知场景时客户端回退本地计算的 nextKey。 */
    input_type?: string;
    intent?: string | null;
    action?: "advance" | "stay" | "exit";
    next?: string | null;
    /** A4：本条输入判定的语言——回应正文与其动态 TTS 都用它；不落全局状态 */
    lang: InputLanguage;
    /** 输出语言故事包的台词归属表（2026-11-28）：英文包装中文回复时用中文台名解析角色，
     *  否则「塔卡：」匹配不上、整段塌 narrator。缺省 = 旧服务端，回退当前包。 */
    speakers?: Record<string, string>;
    reaction?: TakaReaction;
    /** PCM 首 chunk 的生成期预连接（2026-11-28）。与 /api/generate 并行发起、不阻塞 LLM；
     *  只被第一条叙事 chunk 消费一次。null/缺省 = 未启用或无身份。用不掉的必须 close。 */
    pcm?: PcmPreconnect | null;
    /** 主路字幕锚点演出（2026-12-06）：随 generated 文本一起呈现，按真实朗读字幕触发。 */
    acts?: StoryAct[];
}

type ReplyPayload = Omit<StoryReply, "lang">;

export async function requestStoryReply(nextKey:string, previous:string, input:string,
                                        sceneKey:string, context?:DialogueContext, signal?:AbortSignal,
                                        opts?:{pcm?:boolean}):Promise<StoryReply> {
    // 2026-11-18：登录态必须落在真实存在的档案上。localStorage 的 taka_child_id 只是上一位
    // 玩家的选择——档案被彻底删除、进了回收站、或换了账号后它就是脏值。直接发给服务端会
    // 404「孩子档案不存在」，界面上表现成「自由输入挂了」（选项、旁白、语音全都照常，极难看出）。
    const childId=generationChildId();
    // 登录但档案不可用：不带 Authorization 走游客通道，别把无效 child_id 发给服务端。
    const asGuest=!!session.token&&!childId;
    const anonId=childId?undefined:(await ensureAnonId())||undefined;
    const name=storyState().otterName;
    const dialogue=pack().id==='ch05-lost-otter'
        ? {...context,otter_name:typeof name==='string'?name:lang==='en'?'Tata':'塔塔'}:undefined;
    // A4（spec §2.1）：生成请求语言 = 本条输入的字符判定结果，不再回退界面语言；
    // Daisy 与普通生成共用同一条通道（后端已有 lang 分支，不新增接口）。
    const inputLang=detectInputLanguage(input);
    // 输出语言角色表按「请求时的故事 id」登记：响应回来时若已切包，也不能串到别的章。
    const storyId=pack().id;
    // PCM 首 chunk 预连接：与 LLM 生成并行，不等它、也不因它失败而影响生成。
    // 身份与生成同源（token 优先；游客用同一 anon id，避免并发注册出两个设备号）。
    // opts.pcm=false：调用方（Daisy 问答）的回复不走阅读面 PCM，别白占服务端会话位。
    const pcm=opts?.pcm!==false&&speechPref.on&&!storyAudioDisabled()&&pcmStreamEnabled()
        ?openPcmPreconnect({token:asGuest?'':session.token,anonId},signal)
        :null;
    // 一次请求（含 404 重试）只采样一次年龄，避免重试时读到已经换掉的档案。
    const ageBand=currentAgeBand();
    const send=(id:number|null,guest:boolean)=>api.generate(id,storyId,nextKey,previous.slice(-500),input,sceneKey,
        guest||!id?anonId:undefined,inputLang,dialogue,signal,guest,ageBand);
    let payload:ReplyPayload;
    try {
        payload=await send(childId,asGuest);
    } catch (error) {
        // 冷启动竞态：/api/auth/me 还没回来就提交了，children 为空 → 上面沿用了 localStorage
        // 里可能已失效的 id，服务端认不出档案就 404。这种情况退成游客重试一次。
        if (error instanceof ApiError&&error.status===404&&session.token&&!asGuest) {
            try {
                payload=await send(null,true);
            } catch (retryError) {
                pcm?.close(); // 生成失败：预连接不能串到下一次 reply
                throw retryError;
            }
        } else {
            pcm?.close();
            throw error;
        }
    }
    // 输出语言角色表随响应回来：跨语言回复靠它解析角色，切包时 pack 的缓存已清。
    registerSpeakers(storyId,inputLang,payload.speakers);
    return {...payload,lang:inputLang,pcm};
}

export function generationError(error:unknown):string {
    const status=error instanceof ApiError?error.status:0;
    return t(status===401?'engine.err_401':status===429?'engine.err_429':status===503?'engine.err_503':'engine.err_network');
}
