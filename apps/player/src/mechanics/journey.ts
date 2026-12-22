import {bindGesture} from '../gestures';
import {createDragMotion} from '../drag-motion';
import {stageCameraFor} from '../stage-camera';
import {overlayHolds} from '../overlays';
import {lang} from '../i18n';
import {figure,loadActor,cloneFigureSvg} from '../scene-host';
import {captureStoryState} from '../story-state';
import {applyRuby,type PinyinAnnotation} from '../ruby-text';
import {InteractionAudio} from './interaction-audio';
import {LAYOUT_VERSION} from '../game-geometry';
import type {MechanicCtx,MechanicHandle} from './types';
import './journey.css';
/* 定稿文案字段随声明入包（schema 通配 <field>Pinyin）——缺省回退 kind 内置文案（ch02 whale-ride 等旧包零改动） */
interface JourneyDecl{type:'journey';kind:'ascent'|'whale-ride';next:string;
 title?:string;titlePinyin?:PinyinAnnotation;
 instruction?:string;instructionPinyin?:PinyinAnnotation;
 continue?:string;continuePinyin?:PinyinAnnotation;
 circle?:string;circlePinyin?:PinyinAnnotation;
 status?:string;statusPinyin?:PinyinAnnotation;
 progressLabel?:string;progressLabelPinyin?:PinyinAnnotation;}
export function mountJourney(ctx:MechanicCtx):MechanicHandle{
 const state=captureStoryState();
 const decl=ctx.decl as JourneyDecl,en=lang==='en',ascent=decl.kind==='ascent',life=new AbortController();let disposed=false,away=document.hidden,frame=0,auto=false,ending=false,pointer:number|null=null,travel=0,last=[0,0],at=performance.now(),lastWater=0,lastSave=0,spinUntil=0,turns=0,breachRemaining=0,transitioned=false,lastAngle:number|null=null,arcTotal=0,gestureCentre=[50,60];
 const portrait=ctx.surface==='portrait';
 /* spec §8.2：journey 进全屏 Game Mode（ctx.game 存在）时 mode/breach 类挂在 shell 根上；
    阅读器直挂（fail-soft）时 scoped === ctx.spread，行为与旧实现一致。 */
 const game=ctx.game,scoped=game?.root??ctx.spread;
 ctx.signal.addEventListener('abort',()=>life.abort(),{once:true});
 const stored=state.read().journeys as Record<string,{progress?:number;x?:number;y?:number;layoutVersion?:number}>||{};
 /* layoutVersion（spec §7.6）：本地几何的版本号。版本不符时丢弃 x/y（画幅比例已变），
    progress 是语义进度，保留。 */
 const rawOld=stored[ctx.sceneKey],old=rawOld?.layoutVersion===LAYOUT_VERSION?rawOld??{}:{progress:rawOld?.progress};
 let progress=Math.min(.98,Math.max(0,old.progress||0)),x=old.x||50,y=ascent?84-progress*72:old.y||60,target=[x,y];
 const active=()=>!disposed&&!away&&!overlayHolds.active&&ctx.spread.isConnected&&![...document.querySelectorAll<HTMLElement>('#settings-overlay,.codex-overlay,.pm-overlay')].some(e=>e.getClientRects().length);
 const sound=new InteractionAudio(active);scoped.classList.add('journey-mode');document.body.classList.add('journey-active');document.body.classList.toggle('journey-surface-book',!portrait);document.body.classList.toggle('journey-surface-portrait',portrait);ctx.host.classList.add('journey-canvas','journey-'+decl.kind);
 /* portrait：host 是舞台常驻的 .portrait-art——定位归舞台所有，这里只兜底 static（world inset:0 依赖已定位宿主），清理时还原 */
 let hostPositionFixed=false;
 if(portrait&&getComputedStyle(ctx.host).position==='static'){ctx.host.style.position='relative';hostPositionFixed=true;}
 /* portrait：舞台里的常驻立绘让位给泳者克隆（book 面由 CSS 藏 #stage>#taka-figure）——
    用 display:none 摘出 flex 流（visibility 会留 200px 幽灵占位压扁全屏画布），清理时还原 */
 let figureDisplay='';
 if(portrait){const f=figure() as HTMLElement|null;if(f){figureDisplay=f.style.display;f.style.display='none';}}
 /* 定稿孩子文案：声明值优先 + 已审核拼音（en 走内置译文、不配拼音；动态百分比不注音） */
 const say=(el:HTMLElement,field:'title'|'instruction'|'continue'|'status'|'progressLabel',fallZh:string,fallEn:string)=>{const text=en?fallEn:decl[field]??fallZh;el.textContent=text;if(!en)applyRuby(el,text,decl[`${field}Pinyin` as `${typeof field}Pinyin`],`journey-${field}`);};
 const panel=document.createElement('section');panel.className='page-text journey-panel';
 const title=document.createElement('h2');say(title,'title',ascent?'循声上浮':'鲸背大旅行',ascent?'Follow the sound up':'A ride on a whale');
 const instruction=document.createElement('p');say(instruction,'instruction',ascent?'向上拖动塔卡，或点上方水域。靠近水面，呼呼声会更清楚。':'点一处水域游过去，划一个圈一起转。想看彩虹时，就上浮吧。',ascent?'Drag TAKA up, or tap the water above. The wind grows clearer near the surface.':'Tap the water to swim. Draw a circle to turn together. Surface whenever you like.');
 const footer=document.createElement('div');footer.className='journey-actions';const go=document.createElement('button');go.className='journey-next';go.dataset.testid='journey-next';say(go,'continue',ascent?'继续上浮':'上浮',ascent?'Keep going up':'Surface');footer.append(go);
 /* 进度行 = 静态 label（say() 带审核拼音）+ 动态 value（tick 只写百分比，不清 ruby）。
    无声明且非 ascent（ch02 whale-ride）保持旧行为：status 为空且 :empty 隐藏——
    拆 span 后 p 恒非 :empty，用 hidden 属性接管（CSS 无 display 覆盖，[hidden] 生效）。 */
 const status=document.createElement('p');status.className='journey-status';status.setAttribute('role','status');
 const statusLabel=document.createElement('span'),statusValue=document.createElement('span');
 if(ascent||decl.progressLabel){say(statusLabel,'progressLabel','风声越来越近','Closer to the wind');statusValue.textContent=` · ${Math.round(progress*100)}%`;}
 status.append(statusLabel,statusValue);if(!status.textContent)status.hidden=true;
 panel.append(title,instruction,status,footer);
 /* 面板 = 任务行动的唯一落点：Game Mode 进 game-actions（无永久右栏），fail-soft 留在 spread。 */
 (game?game.slot('actions'):ctx.spread).append(panel);
 if(game){game.slot('progress').append(status);game.slot('actions').append(footer);panel.remove();game.setTask(ascent?(en?'Drag TAKA upward':'向上拖动塔卡'):(en?'Tap the water to swim':'点一处水域游过去'));}
 const world=document.createElement('div');world.className='journey-world';ctx.host.append(world);
 const glow=document.createElement('div');glow.className='journey-surface-light';world.append(glow);
 const actor=document.createElement('button');actor.className='journey-swimmer st-standby';actor.setAttribute('aria-label',decl.kind==='ascent'?(en?'Move TAKA':'移动塔卡'):(en?'Move the whale':'移动鲸鱼'));actor.dataset.testid='journey-actor';world.append(actor);
 const dragMotion=createDragMotion(actor,{camera:stageCameraFor(ctx.host),follow:true});
 const taka=cloneFigureSvg();
 if(decl.kind==='ascent')actor.append(taka);
 else{
  actor.classList.add('journey-whale');const body=document.createElement('span');body.className='journey-whale-body';actor.append(body);void loadActor('whale').then(svg=>{if(!disposed&&svg)body.innerHTML=svg;});
  const rider=document.createElement('span');rider.className='journey-rider journey-taka';rider.append(taka);actor.append(rider);
  const r757=document.createElement('span');r757.className='journey-rider journey-757';actor.append(r757);void loadActor('r757').then(svg=>{if(!disposed&&svg)r757.innerHTML=svg;});
  const circle=document.createElement('button');circle.className='journey-circle';circle.textContent=en?'One little turn':decl.circle??'转一圈';if(!en)applyRuby(circle,circle.textContent,decl.circlePinyin,'journey-circle');circle.dataset.testid='journey-circle';world.append(circle);circle.onclick=e=>{e.stopPropagation();turn();};
 }
 const save=()=>state.patch({journeys:{...(state.read().journeys as Record<string,unknown>||{}),[ctx.sceneKey]:{progress,x,y,layoutVersion:LAYOUT_VERSION}}});
 const bubbles=document.createElement('span');bubbles.className='journey-bubbles';bubbles.innerHTML='<i></i><i></i><i></i>';actor.append(bubbles);
 const moveActor=()=>{actor.style.left=x+'%';actor.style.top=y+'%';world.style.setProperty('--journey-depth',String(progress));};moveActor();
 function turn(){if(!active()||ending)return;spinUntil=performance.now()+2400;turns++;actor.classList.toggle('journey-flip',turns%2===0);actor.classList.remove('journey-turn');void actor.offsetWidth;actor.classList.add('journey-turn');sound.play('water');sound.play('whale');}
 function finish(){if(ending||disposed)return;ending=true;breachRemaining=.85;progress=1;save();scoped.classList.add('journey-breach');sound.play('splash');}
 const position=(e:PointerEvent)=>{const r=ctx.host.getBoundingClientRect();return [Math.max(8,Math.min(92,(e.clientX-r.left)/r.width*100)),Math.max(8,Math.min(88,(e.clientY-r.top)/r.height*100))];};
 /* 与【上浮】按钮完全相同的收尾序列：抽出共用，按钮点击和「拖到水面」两条入口不分叉。
    fromY（拖拽触发时传入）先把 progress 对齐到当前水深，鲸鱼已在顶部就直接破水，
    不会再先游回 84% 深处再升上来。 */
 const surface=(fromY?:number)=>{if(!active()||ending)return;if(fromY!==undefined)progress=Math.max(progress,Math.min(1,(84-fromY)/72));auto=true;sound.play('propeller');say(statusLabel,'status','一起上浮。','Up we go.');status.hidden=false;};
 /* 拖到水面 = 上浮：whale-ride 的自由游动里，孩子把鲸鱼推进顶部水带（与 finish 门槛 y<16
    同一视觉区）就触发上浮——第一章 ascent 拖到哪升到哪，这里手势预期相同，只顶到 top 没
    反应会被当成坏了（2026-11-17 走查反馈）。 */
 const SURFACE_BAND=18;
 const steer=(p:number[])=>{target=p;if(decl.kind==='ascent'){progress=Math.max(progress,Math.min(1,(84-p[1])/72));target[1]=84-progress*72;}else if(!auto&&!ending&&p[1]<SURFACE_BAND)surface(p[1]);if(performance.now()-lastWater>280){sound.play('propeller');if(decl.kind==='ascent')sound.play('wind',0,.2+progress*.8);lastWater=performance.now();}};
 /* 手势仲裁：同一时间只跟一个 pointerId；第二根手指不得重置第一根手指的起点，
    pointercancel / 丢捕获 / 页面隐藏一律按取消处理（不误判完成），捕获失败退化为事件冒泡跟踪。 */
 const releaseGesture=()=>{pointer=null;};
 bindGesture(world,{signal:life.signal,active:()=>active()&&!ending,
 start(e){if((e.target as Element).closest('.journey-circle'))return false;pointer=e.pointerId;travel=0;last=position(e);lastAngle=null;arcTotal=0;gestureCentre=[x,y];dragMotion.start(e.clientX,e.clientY,e.timeStamp,ctx.host.getBoundingClientRect());steer(last);},
 move(_,e){const p=position(e);dragMotion.move(e.clientX,e.clientY,e.timeStamp);travel+=Math.hypot(p[0]-last[0],p[1]-last[1]);last=p;if(decl.kind==='whale-ride'){const angle=Math.atan2(p[1]-gestureCentre[1],p[0]-gestureCentre[0]);if(lastAngle!==null){const arc=Math.abs(Math.atan2(Math.sin(angle-lastAngle),Math.cos(angle-lastAngle)));if(arc<1.05)arcTotal+=arc;}lastAngle=angle;if(arcTotal>4.5){turn();arcTotal=0;}}steer(p);},
 end(){dragMotion.end();releaseGesture();save();},cancel(){dragMotion.end();releaseGesture();save();sound.stop();}});
 actor.addEventListener('keydown',e=>{if(!active()||ending)return;const dirs:Record<string,number[]>={ArrowUp:[0,-12],ArrowDown:[0,12],ArrowLeft:[-12,0],ArrowRight:[12,0]};if(dirs[e.key]){e.preventDefault();steer([Math.max(8,Math.min(92,x+dirs[e.key][0])),Math.max(8,Math.min(88,y+dirs[e.key][1]))]);}else if(e.key==='Enter'||e.key===' '){e.preventDefault();if(decl.kind==='whale-ride')turn();else auto=true;}},{signal:life.signal});
 go.onclick=()=>surface();
 const tick=(now:number)=>{const dt=Math.min(.05,(now-at)/1000);at=now;if(active()&&ending&&!transitioned){breachRemaining-=dt;if(breachRemaining<=0){transitioned=true;ctx.nav(decl.next,'');}}if(active()&&!ending){
  if(auto){progress=Math.min(1,progress+dt/(decl.kind==='ascent'?7:2.2));target=[50,84-progress*72];}
  x+=(target[0]-x)*(1-Math.exp(-dt*5));y+=(target[1]-y)*(1-Math.exp(-dt*5));
  if(decl.kind==='ascent'){statusValue.textContent=` · ${Math.round(progress*100)}%`;if(game)game.setProgress(statusValue.textContent.trim(),progress);if(progress>.99&&y<16)finish();}
  else if(auto&&progress>=1&&y<16)finish();
  if(now>spinUntil)actor.classList.remove('journey-turn');
  if((auto||pointer!==null)&&now-lastWater>600){sound.play('water');if(decl.kind==='ascent')sound.play('wind',0,.2+progress*.8);lastWater=now;}
  if(now-lastSave>1000){save();lastSave=now;}moveActor();
 }frame=requestAnimationFrame(tick);};frame=requestAnimationFrame(tick);
 window.addEventListener('blur',()=>{away=true;releaseGesture();sound.stop();},{signal:life.signal});window.addEventListener('focus',()=>{away=document.hidden;},{signal:life.signal});document.addEventListener('visibilitychange',()=>{away=document.hidden;if(away){releaseGesture();sound.stop();}},{signal:life.signal});
 if(import.meta.env.DEV)Object.defineProperty(world,'journeySnapshot',{get:()=>({kind:decl.kind,progress,x,y,auto,ending,sounds:sound.events})});
 return {cleanup(){if(disposed)return;save();disposed=true;life.abort();cancelAnimationFrame(frame);dragMotion.dispose();sound.cleanup();world.remove();panel.remove();scoped.classList.remove('journey-mode','journey-breach');document.body.classList.remove('journey-active','journey-surface-book','journey-surface-portrait');if(hostPositionFixed)ctx.host.style.position='';if(portrait){const f=figure() as HTMLElement|null;if(f)f.style.display=figureDisplay;}}};
}
