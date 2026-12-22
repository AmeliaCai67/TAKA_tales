import { mountArmTouch, type ArmContact } from './arms';
import { gameNarration } from '../game-narration';
import type { GameShell } from '../game-shell';
import {pack} from '../pack';
import {lang} from '../i18n';
import {figure,loadActor} from '../scene-host';
import {captureStoryState} from '../story-state';
import {playSceneAudio,speakStory,stopSpeech} from '../speech';
import {InteractionAudio,type InteractionSound} from './interaction-audio';
import {bindGesture} from '../gestures';
import {createDampedPosition,createDragMotion} from '../drag-motion';
import {stageCameraFor} from '../stage-camera';
import {overlayHolds} from '../overlays';
import {mountWipe} from './wipe';
import {LAYOUT_VERSION} from '../game-geometry';
import type {Scene} from '../story';
import { markAgeGuideUsed } from '../age-guide';
import './journey.css';
export type TouchKind='taka'|'clean'|'wave'|'recording'|'seaweed'|'call'|'mist'|'room'|'replay'|'magnet'|'bell'|'boat'|'torch'|'arms'|'wire';
export interface SceneTouch {armContact?:ArmContact;id:string;kind:TouchKind;x?:number;y?:number;actor?:string;far?:boolean;
 target?:`actor:${string}`;gesture?:'tap'|'drag'|'wipe';advance?:'explore'|'task';completion?:{coverage?:number;radius?:number};}
const words:Record<Exclude<TouchKind,'taka'>,[string,string]>={clean:['轻轻清理珊瑚','Gently clean the coral'],wave:['摸摸海面','Touch the water'],recording:['再听一段风声','Replay the wind'],seaweed:['把海草轻轻敷好','Gently place the seaweed'],call:['听听鲸群回应','Listen to the whales'],mist:['拨开水雾看彩虹','Clear the mist to see the rainbow'],room:['拖动光圈，听听看','Move the light and listen'],replay:['再听一次','Play it again'],magnet:['把画吸在墙上','Put the drawing on the wall'],bell:['拨一拨铃铛','Ring the bell'],boat:['推小船漂一会','Give the little boat a push'],torch:['照亮深海','Light up the deep sea'],arms:['轻轻碰一碰机械臂','Gently touch the robot arms'],wire:['接好那根线','Connect the wire']};
export const touchLabel=(kind:TouchKind)=>kind==='taka'?(lang==='en'?'Gently tap TAKA':'轻轻碰一碰塔卡'):words[kind][lang==='en'?1:0];
const art:Partial<Record<TouchKind,string>>={
 bell:'<path d="M20 34q3-8 3-15a13 13 0 0 1 26 0q0 7 4 15l5 9H15z" fill="#b2a080" stroke="#506c78" stroke-width="3"/><path d="M11 44h51M32 49q5 10 10 0M36 3V0" fill="none" stroke="#cfba8b" stroke-width="3"/>',
 magnet:'<rect x="8" y="6" width="56" height="50" rx="2" fill="#d4ccb0"/><path d="M16 45l16-23 22 23M22 45h27M18 15h8" fill="none" stroke="#7c9c9f" stroke-width="3"/><path d="M29 3v8h15V3" fill="none" stroke="#ad806a" stroke-width="5"/>',
 boat:'<path d="M4 33h65L56 52H20z" fill="#8196a0" stroke="#405f70" stroke-width="3"/><path d="M35 12v21M37 13l21 17H37" stroke="#b3b8aa" fill="#8ba2a1" stroke-width="3"/><path d="M3 58q12-7 24 0t25 0t20 0" fill="none" stroke="#80b3bc" stroke-width="2"/>',
 seaweed:'<path d="M32 58q-18-16-9-30T17 3M35 58q20-20 10-32T51 3M33 57V15" fill="none" stroke="#72977d" stroke-width="7" stroke-linecap="round"/>',
 recording:'<rect x="8" y="10" width="57" height="43" rx="7" fill="#5d7784" stroke="#afc0c4" stroke-width="2"/><circle cx="25" cy="27" r="9" fill="#243b49"/><circle cx="49" cy="27" r="9" fill="#243b49"/><path d="M25 36h24M18 45h37" stroke="#b7b69e" stroke-width="2"/><path d="M33 19l10 7-10 7" fill="#d3c18b"/>',
 wire:'<path d="M4 38q13-19 24-5t21 0" fill="none" stroke="#8ca5b0" stroke-width="5"/><rect x="44" y="24" width="15" height="17" rx="3" fill="#aabbbf"/><path d="M59 27h7M59 36h7" stroke="#d3c28e" stroke-width="4"/>',
 arms:'<path d="M3 37l17-10 13 10M70 37L53 27 40 37" fill="none" stroke="#97abb4" stroke-width="8" stroke-linecap="round"/><circle cx="33" cy="37" r="6" fill="#617d8a"/><circle cx="40" cy="37" r="6" fill="#617d8a"/>',
};
const svg=(body:string)=>`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 74 64" aria-hidden="true">${body}</svg>`;
/* 拖拽落点（image 空间 %）：wire 的 target 圈、吸附判定、act() 收尾共用这一份坐标——
   同一魔法数出现多处时只改这里（敷伤可见性改造引入，别再复制）。
   seaweed 的落点已改为实测定位（seaDrop，见 mountSceneTouches 内），此处保留它的兜底值：
   宿主没画鲸鱼（窄屏 VN 只有背景）时退回这里。 */
const dropPoint:Partial<Record<TouchKind,[number,number]>>={wire:[77,76],seaweed:[79,54]};
export function mountSceneTouches(scene:Scene,sceneKey:string,host:HTMLElement,shell?:GameShell){
 const state=captureStoryState();
 const items=scene.interactions||[];
 if(shell){
  /* UX-09（P2-7）：场景有作者选项时任务行留空——触点标签不再写进任务行与「你想问它什么」竞争；
     无选项的纯触点场景保留自身指导（含 boat 图标）。 */
  if(!(scene.choices||[]).length){
   shell.setTask(items.map(it=>touchLabel(it.kind))[0]??(lang==='en'?'Choose what to try':'选择你想试的'));
   if(items[0]?.kind==='boat'){
    const icon=document.createElement('span');icon.className='game-task-icon';icon.setAttribute('aria-hidden','true');icon.innerHTML=svg(art.boat!);shell.slot('task').prepend(icon);
   }
  } else shell.setTask('');
 }
 let disposed=false;const life=new AbortController(),layer=document.createElement('div');layer.className='scene-touches';host.classList.add('has-touches');host.append(layer);
 layer.addEventListener('pointerdown',()=>markAgeGuideUsed(),{signal:life.signal});
 const active=()=>!disposed&&!document.hidden&&!overlayHolds.active&&host.isConnected&&![...document.querySelectorAll<HTMLElement>('#settings-overlay,.codex-overlay,.cf-overlay')].some(el=>el.getClientRects().length);
 const sound=new InteractionAudio(active);const status=document.createElement('span');status.className='touch-feedback';status.setAttribute('role','status');layer.append(status);
 const armHandles:ReturnType<typeof mountArmTouch>[]=[];
 const timers=new Set<ReturnType<typeof setTimeout>>();const later=(fn:()=>void,ms:number)=>{const t=setTimeout(()=>{timers.delete(t);if(!disposed)fn();},ms);timers.add(t);};
 type TouchState={x?:number;y?:number;done?:boolean;cells?:number[];layoutVersion?:number};
 const raw=()=>state.read().touches as Record<string,TouchState>||{};
 /* layoutVersion 是本地交互几何的版本号（spec §7.6）：版本不符时画幅比例/坐标解释已变，
    保存的 x/y 与擦除 cells 不再可信，丢弃并回声明默认值；done 等语义进度保留。 */
 const current=(value:TouchState):TouchState=>value.layoutVersion===LAYOUT_VERSION?value:{...value,x:undefined,y:undefined,cells:undefined};
 const saved=()=>Object.fromEntries(Object.entries(raw()).map(([key,value])=>[key,current(value)]));
 const pending=new Set(items.filter(it=>it.advance==='task'&&!saved()[sceneKey+':'+it.id]?.done).map(it=>it.id));
 const assistance:(()=>void)[]=[];let resolveTasks=()=>{};const whenComplete=new Promise<void>(resolve=>{resolveTasks=resolve;});if(!pending.size)resolveTasks();
 const taskDone=(it:SceneTouch)=>{pending.delete(it.id);if(!pending.size)resolveTasks();};
 const persist=(it:SceneTouch,data:TouchState)=>state.patch({touches:{...saved(),[sceneKey+':'+it.id]:{...saved()[sceneKey+':'+it.id],...data,layoutVersion:LAYOUT_VERSION}}});
 let source:HTMLElement|undefined;
 /* 距离按画幅像素算：image 空间 u/v 各轴归一化，百分比欧氏距离在 16:9 下两轴不等距（spec §7.1）。
    阈值 = 画幅短边 × 0.16（起步常数，由「左上角不亮 / 绿灯中心亮」两个 e2e 断言定住，不按场景写死）。 */
 const illuminate=(x:number,y:number)=>{
  host.style.setProperty('--touch-light-x',x+'%');host.style.setProperty('--touch-light-y',y+'%');
  const r=host.getBoundingClientRect();const near=Math.min(r.width,r.height)*0.16;
  const choices=[...host.querySelectorAll<HTMLElement>('.hotspot')].map(h=>({h,d:Math.hypot((parseFloat(h.dataset.soundX??h.style.left)-x)/100*r.width,(parseFloat(h.dataset.soundY??h.style.top)-y)/100*r.height)})).sort((a,b)=>a.d-b.d);
  const nearest=choices[0]?.d<near?choices[0].h:undefined;
  for(const {h} of choices)h.classList.toggle('touch-near',h===nearest);
  if(nearest&&nearest!==source)sound.play(nearest.dataset.actor==='green'?'recorder':nearest.dataset.actor==='screen'?'screen':'door');source=nearest;
 };
 const note=(text:string)=>{if(shell)shell.setStatus(text);else status.textContent=text;};
 const ripple=(x:number,y:number)=>{const ring=document.createElement('i');ring.className='touch-ripple';ring.style.left=x+'%';ring.style.top=y+'%';layer.append(ring);later(()=>ring.remove(),1800);};
 function coords(e:PointerEvent){const r=host.getBoundingClientRect();return [Math.max(4,Math.min(96,(e.clientX-r.left)/r.width*100)),Math.max(7,Math.min(93,(e.clientY-r.top)/r.height*100))];}
 /* seaweed 落点 = whale.svg .wh-wound 的实测位置：游戏画布/绘本左页两种宿主、任意画幅比例下
    都贴在真正的伤口上（伤口画在尾柄腹侧，host-% 随画幅变化，写死会偏）。svg 异步加载，
    量不到（或窄屏 VN 根本没画鲸鱼）时退回 dropPoint 兜底。 */
 const woundPoint=():[number,number]|null=>{
  const hr=host.getBoundingClientRect();
  if(!hr.width||!hr.height)return null;
  // 不要扫描整个文档：翻页/切场时旧画面可能仍在 DOM 中。
  const scope=host.closest('.portrait-art,.page-scene')??host;
  for(const g of scope.querySelectorAll<SVGGElement>('.wh-wound')){
   const actor=g.closest('.portrait-actor,.scene-actor')??g;
   const check=(actor as Element as {checkVisibility?:()=>boolean}).checkVisibility;
   if(typeof check==='function'&&!check.call(actor))continue;
   const r=g.getBoundingClientRect();
   if(!r.width||r.right<hr.left||r.left>hr.right||r.bottom<hr.top||r.top>hr.bottom)continue;
   return [Math.max(2,Math.min(98,(r.left+r.width/2-hr.left)/hr.width*100)),Math.max(2,Math.min(96,(r.top+r.height/2-hr.top)/hr.height*100))];
  }
  return null;
 };
 const seaDrop=():[number,number]=>woundPoint()??dropPoint.seaweed!;
 for(const source of items){
  const it={...source,target:source.target??(source.kind==='taka'?'actor:taka':undefined)};
  const kind=it.kind;
  if(kind==='wave'||kind==='mist'){
   const canvas=document.createElement('canvas');canvas.className='touch-water '+(kind==='mist'?'touch-mist':'');canvas.setAttribute('aria-hidden','true');layer.prepend(canvas);
   const c=canvas.getContext('2d')!;let lastX=0,lastY=0,cw=1,ch=1;
   /* Backing store 按设备像素比放大（高 DPI 不让擦除掩膜发虚），ctx 逻辑坐标仍是 CSS px——
      擦除半径与手指经过位置和显示坐标一致；旋转/尺寸变化重置掩膜并整体重铺，不错位。 */
   const touch=(e:PointerEvent)=>{if(!active())return;const [x,y]=coords(e);if(e.type==='pointermove'&&Math.hypot(x-lastX,y-lastY)<2)return;lastX=x;lastY=y;
    ripple(x,y);sound.play('water');if(kind==='mist'){c.globalCompositeOperation='destination-out';c.fillStyle='#000';c.beginPath();c.arc(x/100*cw,y/100*ch,Math.max(28,cw*.11),0,Math.PI*2);c.fill();}}
   /* 画幅重铺（旋转/HUD 展开）时掩膜整体重来：上一轮的 destination-out 必须复位，
      且取消进行中的手势——旧 capture 的坐标系已经失效。 */
   let disposeGesture=()=>{};
   const size=()=>{const r=host.getBoundingClientRect();const dpr=Math.min(window.devicePixelRatio||1,3);cw=Math.max(1,r.width);ch=Math.max(1,r.height);canvas.width=Math.round(cw*dpr);canvas.height=Math.round(ch*dpr);c.setTransform(dpr,0,0,dpr,0,0);if(kind==='mist'){c.globalCompositeOperation='source-over';c.fillStyle='rgba(191,216,217,.46)';c.fillRect(0,0,cw,ch);}
    disposeGesture();disposeGesture=bindGesture(canvas,{active,signal:life.signal,start(e){touch(e);},move(_,e){touch(e);}});};
   const resize=new ResizeObserver(size);resize.observe(host);size();
   life.signal.addEventListener('abort',()=>{resize.disconnect();disposeGesture();},{once:true});
   const help=document.createElement('span');help.className='touch-instruction';help.textContent=touchLabel(kind);layer.append(help);continue;
  }
  const button=document.createElement('button');button.type='button';button.className='scene-touch touch-'+kind;button.dataset.touch=it.id;button.setAttribute('aria-label',touchLabel(kind));button.title=touchLabel(kind);
  const old=saved()[sceneKey+':'+it.id];button.style.left=(old?.x??it.x??50)+'%';button.style.top=(old?.y??it.y??76)+'%';
  const picture=document.createElement('span');picture.className='touch-art';button.append(picture);
  if(kind==='arms'&&it.armContact)picture.hidden=true;
  else if(art[kind])picture.innerHTML=svg(art[kind]!);else void loadActor(it.actor||(kind==='clean'?'coral-cluster':kind==='call'?'whale':kind==='replay'?'green':'light')).then(value=>{if(!disposed&&value)picture.insertAdjacentHTML('afterbegin',value);});
  const label=document.createElement('span');label.className='touch-label';label.textContent=touchLabel(kind);button.append(label);layer.append(button);
  /* ch02 敷伤可见性（用户反馈「伤口看不见，不知道敷在哪里」）：seaweed 场景在按钮之下垫一块
     旧伤斑，与落点同源——落点实测自 whale.svg 的 .wh-wound（伤口在尾柄腹侧，见 seaDrop），
     敷好后转绿淡出（healed，600ms 过渡在 journey.css），重进场景在 old?.done 分支同步恢复。
     done 的海草位置也钉回实测伤口：旧存档里的坐标是上一个鲸鱼布局的，不沿用。 */
  let wound:HTMLElement|undefined;let seaTarget:HTMLElement|undefined;
  const placeSea=()=>{if(kind!=='seaweed')return;const [px,py]=seaDrop();if(wound){wound.style.left=px+'%';wound.style.top=py+'%';}if(seaTarget){seaTarget.style.left=px+'%';seaTarget.style.top=py+'%';}if(button.classList.contains('touch-done')){button.style.left=px+'%';button.style.top=py+'%';}};
  if(kind==='seaweed'){
   wound=document.createElement('i');wound.className='touch-wound';wound.style.pointerEvents='none';wound.setAttribute('aria-hidden','true');layer.append(wound);
   placeSea();
   /* 伤口随 SVG 摇摆、异步加载和画幅重排移动，不能首次量到后停止跟踪。
      完成态读取实时 class，不捕获挂载时 old.done；否则本次敷好后旋转会掉回旧坐标。 */
   let seaRAF=0;
   const track=()=>{if(!document.hidden)placeSea();seaRAF=requestAnimationFrame(track);};
   seaRAF=requestAnimationFrame(track);
   const seaRO=new ResizeObserver(placeSea);seaRO.observe(host);
   life.signal.addEventListener('abort',()=>{cancelAnimationFrame(seaRAF);seaRO.disconnect();},{once:true});
  }
  if(old?.done){button.classList.add('touch-done');if(wound)wound.classList.add('healed');}
  let replaying=false;let origin:[number,number]=[0,0];
  const onceSound=(cue:InteractionSound)=>{sound.play(cue,it.far ? .65 : 0,it.far ? .65 : 1);button.classList.remove('touch-react');void button.offsetWidth;button.classList.add('touch-react');};
  const complete=(cue:InteractionSound)=>{onceSound(cue);button.classList.add('touch-done');if(wound)wound.classList.add('healed');persist(it,{x:parseFloat(button.style.left),y:parseFloat(button.style.top),done:true});taskDone(it);};
  if(kind==='arms'&&it.armContact&&shell){
   picture.hidden=true;label.classList.add('vh-text');button.classList.add('actor-touch');
   const player=gameNarration(shell),contact=it.armContact;
   const arm=mountArmTouch({button,host,source:()=>figure().querySelector('svg')!,contact,active,
    onPhase(phase){if(phase==='approach')player?.stop();},
    /* UX-09：轻响移到 pointerdown（≤100ms 的即时反馈）；contact 只记录完成，不再重复发声 */
    onPress(){onceSound('arm');},
    onContact(){button.classList.add('touch-done');if(!saved()[sceneKey+':'+it.id]?.done)persist(it,{done:true});taskDone(it);},
    async respond(){await player?.show(contact.response,true);},
    onRest(){shell.slot('actions').querySelectorAll<HTMLElement>('.choice-btn').forEach(b=>b.dataset.variant='primary');}
   });armHandles.push(arm);continue;
  }
  const act=(e?:PointerEvent|MouseEvent)=>{
   if(!active())return;
   if(kind==='recording'){replaying=!replaying;button.classList.toggle('touch-playing',replaying);if(replaying){sound.replay(pack().baseUrl+'audio/'+encodeURIComponent('风声')+'.mp3');note(lang==='en'?'A little wind, once more.':'再听一小段风声。');later(()=>{replaying=false;button.classList.remove('touch-playing');},4200);}else sound.stop();}
   else if(kind==='replay'){
    /* 再听一遍（2026-11-08 产品决定）：点击=（重）播放——不再做「再点一下=停止」的开关。
       旧实现纯布尔翻转：音频自然播完后灯还亮着，孩子再点一次（想再听）只会把它关掉。
       正在播（含场景旁白）也先停再从头重播；播完/失败/被打断由下面的完成事件灭灯；
       manifest 缺失或静音偏好回落 TTS（speakStory 同一完成事件），两条路都不可用则不亮灯。 */
    if(shell){shell.root.dispatchEvent(new Event('game-narrative-replay'));return;}
    stopSpeech();
    if(playSceneAudio(sceneKey)||speakStory(scene.text,undefined,undefined,sceneKey))button.classList.add('touch-playing');
    else button.classList.remove('touch-playing');
   }
   else if(kind==='taka'){onceSound('metal');const target=targetActor();if(target){target.classList.add('actor-touched');later(()=>target.classList.remove('actor-touched'),450);}}
   else if(kind==='bell'){onceSound('bell');}
   else if(kind==='magnet'){complete('magnet');}
   else if(kind==='wire'){complete('connect');note(lang==='en'?'Connected. The light is on.':'接好了。灯亮了。');}
   else if(kind==='clean'){wipe?.brush();}
   else if(kind==='seaweed'){placeSea();const [tx,ty]=seaDrop();button.style.left=tx+'%';button.style.top=ty+'%';complete('water');note(lang==='en'?'Softly placed.':'轻轻敷好了。');}
   else if(kind==='call'){onceSound('whale');ripple(it.x??50,it.y??50);}
   else if(kind==='boat'){button.style.left=Math.min(85,Math.max(15,parseFloat(button.style.left)+18))+'%';onceSound('water');}
   else {/* torch / room：UX-09 单点把点击坐标传给 illuminate（拖动逻辑不变）；事件缺失退回按钮中心 */
    onceSound('scan');const center=[parseFloat(button.style.left),parseFloat(button.style.top)];
    const [x,y]=(e instanceof PointerEvent)?coords(e):center;
    if(kind==='torch'||kind==='room')illuminate(x,y);
    ripple(x,y);}
  };
  if(kind==='replay'){
   /* 播完灭灯：taka-scene-audio-ended 由 speech.ts 播放链在自然播完/失败/被打断时真实发出
      （detail.scene 过滤本场景），e2e 用同一真实事件模拟播完（2026-11-08 replay 语义修复）。 */
   document.addEventListener('taka-scene-audio-ended',(e=>{if((e as CustomEvent).detail?.scene===sceneKey)button.classList.remove('touch-playing');}) as EventListener,{signal:life.signal});
  }
  const targetActor=()=>{
   if(it.target==='actor:taka')return figure();if(!it.target)return null;
   const surface=host.closest('.portrait-art,.page-scene')??host;
   const name=CSS.escape(it.target.slice(6));
   return surface.querySelector<HTMLElement>(`.portrait-actor[data-actor="${name}"],.scene-actor[data-actor="${name}"]`);
  };
  if(it.target){
   picture.hidden=true;label.classList.add('vh-text');button.classList.add('actor-touch');
   const fit=()=>{if(disposed)return;const target=targetActor(),r=target?.getBoundingClientRect(),h=host.getBoundingClientRect();
    button.hidden=!r?.width||!r?.height||getComputedStyle(target!).visibility==='hidden';
    if(r){button.style.left=(r.left-h.left+r.width/2)+'px';button.style.top=(r.top-h.top+r.height/2)+'px';button.style.width=Math.max(44,r.width)+'px';button.style.height=Math.max(44,r.height)+'px';}
    frame=requestAnimationFrame(fit);};let frame=requestAnimationFrame(fit);life.signal.addEventListener('abort',()=>cancelAnimationFrame(frame),{once:true});
  }
  const wipe=kind==='clean'?mountWipe(picture,{threshold:it.completion?.coverage,radius:it.completion?.radius,cells:old?.cells,done:old?.done,
   save:(cells,done)=>persist(it,{cells,done}),complete:()=>complete('wipe'),signal:life.signal}):null;
  if(wipe)assistance.push(()=>wipe.finish());
  else if(it.advance==='task')assistance.push(()=>complete('scan'));
  const movable=(it.gesture??(['magnet','seaweed','boat','torch','room','wire'].includes(kind)?'drag':'tap'))==='drag';
  const actorDraggable=it.target==='actor:taka'&&movable;
  const dragMotion=createDragMotion(button,{
   camera:actorDraggable?stageCameraFor(host):undefined,
   follow:actorDraggable,
   translateTarget:actorDraggable?targetActor()??undefined:undefined,
  });
  const position=createDampedPosition((x,y)=>{
   const bounds=host.getBoundingClientRect();
   button.style.left=x/bounds.width*100+'%';button.style.top=y/bounds.height*100+'%';
   if(kind==='torch'||kind==='room')illuminate(x/bounds.width*100,y/bounds.height*100);
  });
  life.signal.addEventListener('abort',()=>{dragMotion.dispose();position.dispose();},{once:true});
  /* 落点与 act() 里的吸附位置都是 image 空间百分比（与声明 x/y 同空间，无任何 0.58/0.66 换算）。
     seaweed 的圈随实测伤口走（seaDrop），wire 仍用 dropPoint 声明值。 */
  if(kind==='wire'||kind==='seaweed'){const [tx,ty]=kind==='seaweed'?seaDrop():dropPoint[kind]!;const target=document.createElement('i');target.className='touch-target';target.style.left=tx+'%';target.style.top=ty+'%';target.style.pointerEvents='none';target.setAttribute('aria-hidden','true');layer.append(target);if(kind==='seaweed'){seaTarget=target;placeSea();}}
  bindGesture(button,{active,signal:life.signal,
   start(e){origin=[button.offsetLeft,button.offsetTop];position.snap(...origin);if(movable)dragMotion.start(e.clientX,e.clientY,e.timeStamp,host.getBoundingClientRect());if(kind==='seaweed')placeSea();if(wipe){wipe.release();wipe.brush(e);sound.play('wipe');}},
   move(sample,e){
    if(wipe){wipe.brush(e);sound.play('wipe');return;}
    if(!movable||!sample.dragged||(it.target&&!actorDraggable))return;
    dragMotion.move(e.clientX,e.clientY,e.timeStamp);
    if(actorDraggable)return;
    const bounds=host.getBoundingClientRect(),halfW=button.offsetWidth/2,halfH=button.offsetHeight/2;
    const x=Math.max(halfW,Math.min(bounds.width-halfW,origin[0]+sample.dx));
    const y=Math.max(halfH,Math.min(bounds.height-halfH,origin[1]+sample.dy));
    button.style.transition='none';position.setTarget(x,y);
    sound.play(kind==='boat'?'water':'propeller');
   },
   end(sample){button.style.transition='';dragMotion.end();wipe?.release();if(!sample.dragged||wipe||actorDraggable)return;position.settle();
    if(kind==='wire'||kind==='seaweed'){const x=parseFloat(button.style.left),y=parseFloat(button.style.top);const [tx,ty]=kind==='seaweed'?seaDrop():dropPoint[kind]!;
     const bounds=host.getBoundingClientRect();
     const snap=kind==='wire'
      ? Math.hypot((x-tx)/100*bounds.width,(y-ty)/100*bounds.height) < Math.min(bounds.width,bounds.height)*0.18
      : Math.hypot(x-tx,y-ty) < 18;
     if(snap){button.style.left=tx+'%';button.style.top=ty+'%';complete(kind==='wire'?'connect':'water');}else note(lang==='en'?'Try moving a little closer. You can also tap.':'再靠近一点，也可以轻点完成。');}
    else if(kind==='magnet')complete('magnet');
    else persist(it,{x:parseFloat(button.style.left),y:parseFloat(button.style.top)});
   },tap(e){if(wipe){wipe.brush(e.detail===0?undefined:e);wipe.release();}else act(e);},cancel(){button.style.transition='';dragMotion.end();wipe?.release();}});
  if(kind==='room'||kind==='torch'){
   host.classList.add('touch-lit');const beam=document.createElement('div');beam.className='touch-beam';
   /* 通用规则 #game-shell .game-canvas .scene-touches>*{pointer-events:auto} 会盖掉 journey.css 里的
      .touch-beam{pointer-events:none}（ID+类选择器优先级更高），inline 声明压住，光束不得抢热点点击。 */
   beam.style.pointerEvents='none';
   layer.prepend(beam);
   const focus=(e:PointerEvent)=>{if(!active()||e.target instanceof Element&&e.target.closest('.scene-touch'))return;const [x,y]=coords(e);host.style.setProperty('--touch-light-x',x+'%');host.style.setProperty('--touch-light-y',y+'%');
    if(kind==='room')illuminate(x,y);};
   host.addEventListener('pointerdown',focus,{signal:life.signal});host.addEventListener('pointermove',focus,{signal:life.signal});
  }
 }
 if(import.meta.env.DEV)Object.defineProperty(layer,'touchSnapshot',{get:()=>({sceneKey,sounds:sound.events})});
 return {whenComplete,pending:()=>pending.size>0,offerAssistance(box:HTMLElement){if(!pending.size||box.querySelector('.interaction-assist'))return;const button=document.createElement('button');button.className='choice-btn interaction-assist';button.textContent=lang==='en'?'Let’s do it together':'我们一起试试';button.onclick=e=>{e.stopPropagation();for(const assist of assistance)assist();button.remove();};box.append(button);},cleanup(){if(disposed)return;resolveTasks();disposed=true;life.abort();for(const arm of armHandles)arm.cleanup();for(const t of timers)clearTimeout(t);sound.cleanup();layer.remove();host.classList.remove('has-touches','touch-lit');host.style.removeProperty('--touch-light-x');host.style.removeProperty('--touch-light-y');}};
}
