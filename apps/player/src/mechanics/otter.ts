import type {MechanicCtx,MechanicHandle} from './types';
import {overlayHolds} from '../overlays';
import {setAuthoredText} from '../authored-text';
import {applyRuby,type PinyinAnnotation} from '../ruby-text';
import {pack} from '../pack';
import {lang} from '../i18n';
import {speechPref,requestExitToShelf} from '../settings';
import {matchesExitIntent} from '../exit-intent';
import {soundEffectsOn} from '../sfx';
import {stopSpeech,playSpeechCues} from '../speech';
import { mountGameNarration } from '../game-narration';
import {captureStoryState,storyVariables,resolveStoryText} from '../story-state';
import {mountNameAsr} from './otter/name-asr';
import {requestStoryReply,generationError} from '../generation-client';
import type {InputLanguage} from '../input-language';
import {Stage} from './otter/runtime/stage.mjs';
import type {SpeechCue} from '../speech-cues';
import './otter/style.css';
const API_BASE: string = import.meta.env.VITE_API_BASE || '';
interface Decl {type:string;kind:string;dataFile:string;mapFile:string;assetBase:string;next:string;achievement?:string;choices?:{text:string;next:string;pinyin?:PinyinAnnotation}[];freeInputNext?:string;}
export function mountOtter(ctx:MechanicCtx):MechanicHandle{
 const state=captureStoryState();
 const decl=ctx.decl as unknown as Decl,en=lang==='en',lifetime=new AbortController();
 const annotate=ctx.surface==='portrait'&&!en;
 let disposed=false,away=document.hidden,game:Stage|undefined,asr:ReturnType<typeof mountNameAsr>|undefined,saveAt=0;
 let generation=0,pending:AbortController|null=null,activeName=false,nameTimer:ReturnType<typeof setInterval>|undefined;
 const daisyHistory:{child:string;daisy:string}[]=[];
 let daisyDeclined=state.read().daisyRecordDeclined===true;
 const active=()=>!disposed&&!away&&!overlayHolds.active&&ctx.spread.isConnected&&
  ![...document.querySelectorAll<HTMLElement>('.codex-overlay,#settings-overlay,.pm-overlay,.archive-overlay')].some(el=>el.getClientRects().length>0);
 const shell=ctx.game;
 const scoped=shell?.root??ctx.spread;
 document.body.classList.add('otter-active');scoped.classList.add('otter-mode');ctx.host.classList.add('otter-canvas-host');
 const right=document.createElement('div');right.className='page-text otter-panel';
 if(shell)shell.slot('task').replaceChildren(right);else ctx.spread.append(right);
 const title=document.createElement('h2');title.textContent=en?'Together, in the sea':'一起，在海里';
 const line=document.createElement('p');line.className='otter-caption';
 const controls=document.createElement('div');controls.className='otter-controls';
 const actions=document.createElement('div');actions.className='otter-actions';
 const status=document.createElement('p');status.className='otter-status';status.setAttribute('role','status');
 right.append(title,line,controls,actions,status);
 const hint=(text:string)=>{status.textContent=text;};
 function button(text:string,fn:()=>void,parent:HTMLElement=controls,id='',primary=parent===actions){
  const b=document.createElement('button');b.type='button';b.className='game-button';b.textContent=text;if(primary)b.dataset.variant='primary';if(id)b.dataset.testid=id;b.onclick=()=>{if(active())fn();};parent.append(b);return b;
 }
 function nav(){if(disposed)return;game?.stop();ctx.nav(decl.next,en?'Continue':'继续');}
 function persistMaze(){if(game?.mode==='maze'&&game.m.phase!=='done')state.patch({maze:game.snapshot().maze,mazeVisited:[...game.m.visited]});}
 const cleanup=()=>{if(disposed)return;persistMaze();disposed=true;generation++;pending?.abort();lifetime.abort();clearInterval(nameTimer);asr?.destroy();game?.cleanup();stopSpeech();scoped.classList.remove('otter-mode','otter-maze-mode','otter-lamp-mode');right.remove();document.body.classList.remove('otter-active');};
 ctx.signal.addEventListener('abort',cleanup,{once:true});
 window.addEventListener('blur',()=>{away=true;game?.stop();stopSpeech();asr?.cancel();persistMaze();},{signal:lifetime.signal});
 window.addEventListener('focus',()=>{away=document.hidden;},{signal:lifetime.signal});
 document.addEventListener('visibilitychange',()=>{away=document.hidden;if(away){game?.stop();stopSpeech();asr?.cancel();persistMaze();}},{signal:lifetime.signal});
 window.addEventListener('pagehide',persistMaze,{signal:lifetime.signal});
 void (async()=>{
  try{
   const [data,map]=await Promise.all([decl.dataFile,decl.mapFile].map(async path=>{const r=await fetch(pack().baseUrl+path,{signal:lifetime.signal});if(!r.ok)throw Error('data');return r.json();}));
   if(disposed)return;
   const cues=(key:string):SpeechCue[]=>(data.speechCues?.[key]||[]).map((cue:SpeechCue)=>cue.kind==='static'?{...cue,file:pack().baseUrl+cue.file}:cue);
   const say=(key:string)=>playSpeechCues(cues(key),storyVariables());
   const narrate=(text:string,key:string)=>{
    if(!shell){line.textContent=text;return say(key).then(()=>{});}
    const player=mountGameNarration(shell,{text} as typeof ctx.scene,ctx.sceneKey,{cues:cues(key),auto:false});
    return player.show(0,true);
   };
   const speakDaisy=(text:string,responseLang?:InputLanguage)=>{if(active())void playSpeechCues([{id:'daisy-reply',kind:'tts',who:'daisy',template:text.replace(/^Daisy[：:]\s*/,''),atomic:true}],storyVariables(),undefined,false,undefined,responseLang);};
   let takingSpeech:Promise<unknown>|undefined;
   const naming=decl.type==='otter-naming',kind=decl.kind;
   if(naming){
    const game=ctx.game;
    const image=document.createElement('img');image.className='otter-naming-actor';image.src=pack().baseUrl+decl.assetBase+'otter.svg';image.alt=en?'Little Otter':'小海獭';ctx.host.append(image);
    setAuthoredText(title,data.naming,'title',en?'A name for the little otter':'给小海獭起个名字',annotate);
    const input=document.createElement('input');input.id='otter-name';input.maxLength=24;input.autocomplete='off';input.placeholder=en?'A name for the little otter':'小海獭的新名字';input.setAttribute('aria-label',input.placeholder);controls.append(input);
    const confirm=button(data.naming.confirm||(en?'Confirm name':'确认名字'),()=>void accept(),controls,'confirm-name',true);
    const skip=button(data.naming.skip||(en?"Let's call you Tata":'先叫塔塔吧'),()=>useDefault(),controls,'skip-name');
    setAuthoredText(confirm,data.naming,'confirm',confirm.textContent||'',annotate);setAuthoredText(skip,data.naming,'skip',skip.textContent||'',annotate);
    const mic=document.createElement('button');mic.type='button';mic.className='game-button';mic.id='asrButton';mic.innerHTML='<span id="asrLabel">说出名字</span><span id="asrClock" hidden></span>';
    const cancel=document.createElement('button');cancel.type='button';cancel.className='game-button';cancel.id='cancelAsr';cancel.textContent='取消录音';cancel.hidden=true;
    const note=document.createElement('small');note.id='asrNote';note.textContent=en?'Check the spelling before confirming.':'语音识别先填字，确认后才命名。';
    controls.append(mic,cancel,note);status.id='otter-name-status';
    if(game){
     right.remove();
     const namingLabel=data.naming.title||(en?'Name the little otter':'给小海獭起个名字');
     game.setTask(namingLabel);
     game.slot('status').append(status);
     const form=document.createElement('div');form.className='otter-naming-form';
     const label=document.createElement('label');label.htmlFor=input.id;label.textContent=en?'Name':'名字';
     const entry=document.createElement('div');entry.className='otter-name-entry';entry.append(input,mic,cancel);
     const feedback=document.createElement('div');feedback.className='otter-name-feedback';feedback.append(note,status);
     const buttons=document.createElement('div');buttons.className='otter-name-actions';buttons.append(confirm,skip);
     input.setAttribute('aria-describedby','asrNote otter-name-status');
     form.append(label,entry,feedback,buttons);
     const openNaming=()=>{if(!disposed){feedback.append(status);game.openDrawer(form,{label:namingLabel,tone:'naming',onClose:()=>{asr?.cancel();game.slot('status').append(status);}});}};
     button(en?'Name the little otter':'给小海獭起个名字',openNaming,game.slot('actions'),'reopen-naming',true);
     openNaming();
    }
    const saved=state.read();input.value=typeof saved.otterName==='string'?saved.otterName:'';
    const resetIdle=()=>{idleAt=performance.now();};let idleAt=performance.now();
    function busy(){confirm.disabled=activeName||!!asr?.active||!input.value.trim();skip.disabled=activeName;confirm.setAttribute('aria-busy',String(activeName));}
    if(!en)asr=mountNameAsr(mic,cancel,{beforeStart:()=>stopSpeech(),onState:()=>{resetIdle();busy();},onStatus:hint,onResult:text=>{input.value=text;hint('看看字对不对，再确认名字。');busy();}});else{mic.hidden=true;}
    busy();
    input.oninput=()=>{generation++;pending?.abort();activeName=false;asr?.cancel();resetIdle();busy();};
    function done(text:string,custom:boolean,feedback=''){
     clearInterval(nameTimer);asr?.destroy();asr=undefined;controls.replaceChildren();const plain=resolveStoryText(text);line.textContent=plain;actions.replaceChildren();
     if(!custom&&annotate&&plain===data.naming.defaultReply){
      applyRuby(line,data.naming.defaultReply,data.naming.defaultReplyPinyin,'otter-default-name');
     }
     const host=game?.slot('actions')??actions;
     /* 旁白只吃纯文本：line 此刻可能已注音，textContent 会把 <rt> 拼音混进正文，
        旁白层再拿原 pinyin 数组对这串混排文本注一次 = 双重注音乱码（2026-11-12 走查实测）。 */
     if(game){game.closeDrawer();game.slot('actions').querySelector('[data-testid="reopen-naming"]')?.remove();game.setTask('');mountGameNarration(game,{text:plain} as typeof ctx.scene,ctx.sceneKey,{annotation:custom?undefined:data.naming.defaultReplyPinyin,cues:custom?[...cues(feedback),data.naming.cues[0]]:cues('naming-default')});game.slot('narrative').classList.add('otter-caption');}
     button(en?'Continue →':'继续 →',nav,host,'naming-next',true);
     if(custom&&decl.achievement)ctx.unlockAchievement(decl.achievement);
     if(!game){if(custom){const cue=data.naming.cues[0];void playSpeechCues([...cues(feedback),cue],storyVariables());}else say('naming-default');}
    }
    function useDefault(){state.patch({otterName:data.naming.defaultName,nameSource:'default'});done(data.naming.defaultReply||'塔卡：那……我叫你塔塔吧？我们都有一个“塔”字。\n小海獭：塔塔！转一个！',false);}
    async function accept(){
     if(activeName||asr?.active||!input.value.trim())return;activeName=true;busy();const mine=++generation,controller=new AbortController();pending=controller;hint(en?'Signing in…':'正在登记…');
     const unavailable=en?'Naming is temporarily unavailable. Please try again.':'暂时没能登记名字，再试一次吧。';
     const timeout=setTimeout(()=>controller.abort(),15000);let rejected=false;
     try{const r=await fetch(API_BASE+'/api/naming/prepare',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:input.value.trim(),lang}),signal:controller.signal});const body=await r.json().catch(()=>null);if(disposed||mine!==generation)return;
      if(!r.ok){rejected=r.status===422;throw Error(rejected&&typeof body?.detail==='string'?body.detail:unavailable);}
      if(typeof body?.name!=='string'||!body.name.trim())throw Error(unavailable);
      state.patch({otterName:body.name,nameSource:'child-input'});hint(body.easterEgg||'');done(data.naming.validReply,true,body.easterEgg?(data.naming.feedbackNames[body.name.toLowerCase()]||''):'');
     }catch(error){if(!disposed&&mine===generation){hint(rejected&&error instanceof Error?error.message:unavailable);if(rejected)say(data.naming.feedbackNames[input.value.trim().toLowerCase()]||'naming-rejected');}}
     finally{clearTimeout(timeout);if(!disposed&&mine===generation){activeName=false;pending=null;busy();}}
    }
    nameTimer=setInterval(()=>{if(!active()||activeName||asr?.active){resetIdle();return;}if(!input.value.trim()&&performance.now()-idleAt>=60000)useDefault();},500);
    return;
   }
   const canvas=document.createElement('canvas');canvas.tabIndex=0;canvas.setAttribute('aria-label',en?'Story activity':'故事互动');ctx.host.append(canvas);
   const maze=data.maze;
   game=new Stage(canvas,{map,script:maze,assetBase:pack().baseUrl+decl.assetBase,soundAssets:{laugh:data.soundAssets?.laugh?pack().baseUrl+data.soundAssets.laugh:undefined},hint,event:event,isActive:active,lang});
   Object.defineProperty(canvas,'takaSnapshot',{get:()=>disposed?null:game?.snapshot()});
   game.otterName=state.read().otterName|| (en?'Tata':'塔塔');game.set(kind,ctx.sceneKey);
   const labels:Record<string,string>={lamp:en?'Turn up the light':'调亮探照灯',maze:en?'Listen for the shell':'听音寻路找贝壳',material:en?'Tap and listen':'敲一敲，听一听',g:en?'One little spin':'水上超级大旋转',h:en?'We can do it too!':'我们也会！',ripple:en?'Ripples on the water':'水面涟漪'};
   title.textContent=labels[kind];
   /* UX-04：g 场景「继续」从进入起就可点，完成前不做 primary 高亮（不强迫划圈）。 */
   const next=button(en?'Continue →':'继续 →',nav,actions,'activity-next',kind!=='g');
   let invitation:HTMLElement|undefined;
   if(kind==='lamp'){
    game.small.registration=true;
    scoped.classList.add('otter-lamp-mode');
    line.textContent=en?'Drag the light upward':'向上拖动灯光';
    if(shell&&ctx.scene.speechCue)mountGameNarration(shell,{...ctx.scene,text:resolveStoryText(ctx.scene.text)},ctx.sceneKey,{cues:[{id:'registration',kind:'tts',...ctx.scene.speechCue}]});
    else if(ctx.scene.speechCue)void playSpeechCues([{id:'registration',kind:'tts',...ctx.scene.speechCue}],storyVariables());
    next.disabled=true;
    canvas.setAttribute('aria-label',en?'Slide the searchlight up to brighten it':'向上拖动塔卡的探照灯，让管道亮起来');
    canvas.addEventListener('keydown',event=>{if(event.key==='ArrowUp'&&active()){event.preventDefault();game?.action('lamp',Math.min(1,game.small.lamp.target+.3));}},{signal:lifetime.signal});
   }else if(kind==='maze'){
    scoped.classList.add('otter-maze-mode');
    const hud=document.createElement('div');hud.className='page-text otter-panel otter-maze-hud';
    (shell?.slot('task')??ctx.spread).append(hud);hud.append(title,line,controls,actions,status);right.remove();
    line.textContent=en?'Drag TAKA to find the shell':'拖动塔卡，找到贝壳';next.hidden=true;
    const mapButton=button(en?'3-second map':'三秒地图',()=>game?.action('map'),controls,'maze-map');
    const helpButton=button(en?'Ask Daisy':'问 Daisy',help,controls,'maze-help');
    setAuthoredText(mapButton,maze,'mapLabel',mapButton.textContent||'',annotate);
    setAuthoredText(helpButton,maze,'helpLabel',helpButton.textContent||'',annotate);
    document.addEventListener('keydown',e=>{if(e.target instanceof HTMLInputElement||!active())return;const dirs:Record<string,number[]>={ArrowUp:[0,-1],ArrowDown:[0,1],ArrowLeft:[-1,0],ArrowRight:[1,0]};if(dirs[e.key]){e.preventDefault();if(!e.repeat)game?.action('dir',dirs[e.key]);}},{signal:lifetime.signal});
    const checkpoint=state.read();const m=checkpoint.maze as {point?:number[];phase?:string}|undefined;
    if(m?.point&&game.maze.canOccupy(m.point)){game.m.point=m.point;game.m.visited=new Set(Array.isArray(checkpoint.mazeVisited)?checkpoint.mazeVisited:[]);if(['found','taking','done'].includes(m.phase||'')){game.m.phase='found';event('found');}}
   }else if(kind==='material'){line.textContent=data.material.instruction||data.material.sourceRaw;}
   else if(kind==='g'){line.textContent=data.otterSpin.instruction||'用手指绕小海獭划圈加速，轻点它停下来。';}
   else if(kind==='h'){
    line.textContent=en?'Tap the picture to begin, then tap with the light. Missing a beat is fine.':'点一下画面开始，再跟着光点点。漏拍也没关系。';
    next.disabled=true;
    /* UX-03：一行指令型玩法——紧凑 dock（隐藏 ‹ ▶ › /全文/页码，画布按紧凑预留重排）。
       game-shell fit() 读同一标记重算 containRect，画布不按原画比例钳高。 */
    if(shell)shell.root.dataset.activityCompact='true';
    button(data.robotSpin.auto||(en?'Let them spin':'让它们自己转'),()=>game?.action('rhythm',true),controls,'auto-rhythm');
    /* 动作按钮不注入 <rt>（拼音标签会挤压按钮文案）；作者文案与 fallback 一致，去掉注音调用不改标签。 */
   }
   else if(kind==='ripple'){
    line.textContent=data.ripples.instruction||'轻轻碰一下水面，看看涟漪慢慢散开。';
    if(decl.choices){
     actions.replaceChildren();
     const host=shell?shell.slot('actions'):actions;
     for(const c of decl.choices){
      const choice=button(c.text,()=>ctx.nav(c.next,c.text),host);
      if(annotate)applyRuby(choice,c.text,c.pinyin,'otter-ripple-choice');
     }
     const inputRow=document.createElement('div');inputRow.className='fi-row otter-ripple-input';
     const input=document.createElement('input');input.maxLength=300;input.placeholder=en?'What would you like to say?':'还想说些什么？';inputRow.append(input);
     const send=button(en?'Say it':'说好了',()=>void submit(),inputRow,'ripple-send',true);
     input.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();void submit();}},{signal:lifetime.signal});
     if(shell){
      const form=document.createElement('div');form.className='otter-ripple-form';form.append(inputRow);
      const statusHost=status.parentElement!;
      const openAsk=()=>{if(!disposed){form.append(status);shell.openDrawer(form,{label:en?'Say something':'说点什么',tone:'ai',onClose:()=>statusHost.append(status)});}};
      button(en?'Say something':'说点什么',openAsk,host,'ripple-ask');
     }else host.append(inputRow);
     async function submit(){
      const text=input.value.trim();if(!text||!decl.freeInputNext||send.disabled)return;
      // P0-1：玩法内的明显退出表达同语音/文本一致——本地拦截，不进生成、不断点（阻塞-1 对齐）
      if(matchesExitIntent(text)){requestExitToShelf();return;}
      input.disabled=send.disabled=true;hint(en?'Daisy is listening…':'Daisy 正在听…');
      try{
       const reply=await requestStoryReply(decl.freeInputNext,ctx.scene.text,text,ctx.sceneKey,undefined,undefined,{pcm:false});
       if(disposed||!inputRow.isConnected)return;
       // 阻塞-1：服务端统一决定动作。stay（含 ask/feel/care）留当前场景重给选项；exit 回书架；
       // advance 目标信服务端 next（本包真实场景键才接受，否则回退声明值）。
       if(reply.action==='exit'){requestExitToShelf();return;}
       if(reply.type==='stay'){hint(reply.text);speakDaisy(reply.text,reply.lang);}
       else{
        const target=(typeof reply.next==='string'&&reply.next&&pack().scenes[reply.next])?reply.next:decl.freeInputNext;
        ctx.nav(target,text,reply.type==='advance'?reply.text:undefined,reply.lang);
       }
      }catch(error){if(!disposed&&inputRow.isConnected)hint(generationError(error));}
      finally{if(!disposed)input.disabled=send.disabled=false;}
     }
    }
   }
   setAuthoredText(title,decl,'title',title.textContent||'',annotate);
   if(kind!=='maze'&&kind!=='lamp')setAuthoredText(line,decl,'instruction',line.textContent||'',annotate);
   /* 动作按钮（activity-next）不注 <rt>：拼音标签挤压按钮文案（UX-03）；正文与选项拼音不变。 */
   // HUD 槽位内容刚就位，画幅需要按新的 HUD 高度重算 contain（game-shell 在 resize 时 fit）。
   window.dispatchEvent(new Event('resize'));
   function syncEffects(){game?.mute(soundEffectsOn());}
   syncEffects();document.addEventListener('taka-sfx-change',syncEffects,{signal:lifetime.signal});
   document.addEventListener('taka-volume-change',()=>{game!.config.volume=speechPref.volume;game!.mazeConfig.volume=speechPref.volume;},{signal:lifetime.signal});
   function help(){
    const existing=scoped.querySelector('.otter-copilot');if(existing){if(shell)shell.closeDrawer();else existing.remove();return;}
    const panel=document.createElement('div');panel.className='otter-copilot';
    if(!shell)ctx.spread.append(panel);
    const close=button(en?'Close Daisy':'收起 Daisy',()=>{if(shell)shell.closeDrawer();else panel.remove();},panel);
    button(en?'Next small hint':'告诉我下一段',()=>game?.action('hint'),panel);
    const input=document.createElement('input');input.maxLength=300;input.placeholder=en?'Ask Daisy…':'想问 Daisy 什么？';panel.append(input);
    const send=button(en?'Ask':'问一问',()=>void submit(),panel,'daisy-send',true);
    input.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();void submit();}},{signal:lifetime.signal});
    if(shell){
     const statusHost=status.parentElement!;panel.append(status,close);
     shell.openDrawer(panel,{label:en?'Ask Daisy':'问 Daisy',tone:'ai',onClose:()=>statusHost.append(status)});
    }
    async function submit(){
     const text=input.value.trim();if(!text||send.disabled||!game)return;
     // P0-1：迷宫内明显退出表达本地拦截（不进生成、不断点）；服务端 exit 动作同样处理
     if(matchesExitIntent(text)){requestExitToShelf();return;}
     const position=game.snapshot().maze?.point as [number,number]|undefined;
     input.disabled=send.disabled=true;hint(en?'Daisy is listening…':'Daisy 正在听…');
     try{
      const reply=await requestStoryReply(ctx.sceneKey,ctx.scene.text,text,ctx.sceneKey,{position,history:daisyHistory.slice(-6),record_declined:daisyDeclined},undefined,{pcm:false});
      if(disposed||!panel.isConnected)return;
      if(reply.action==='exit'){requestExitToShelf();return;}
      if(reply.type==='ignore'){hint('');return;}
      hint(reply.text);speakDaisy(reply.text,reply.lang);
      if(reply.type==='advance'){
       daisyHistory.push({child:text,daisy:reply.text});if(daisyHistory.length>6)daisyHistory.shift();input.value='';
       if(/不(?:入档|记录|留档)|won['’]t (?:record|archive)/i.test(reply.text)){daisyDeclined=true;state.patch({daisyRecordDeclined:true});}
      }
     }catch(error){if(!disposed&&panel.isConnected)hint(generationError(error));}
     finally{if(!disposed)input.disabled=send.disabled=false;}
    }
   }
   function event(name:string,arg?:{count:number;required:number;key?:string}){
    if(disposed)return;
    if(name==='speech'&&arg?.key)say(arg.key);
    if(name==='lamp'){next.disabled=false;next.dataset.variant='primary';hint(en?'The light is on':'灯亮了');}
    if(name==='rhythm'){next.disabled=false;line.textContent=data.robotSpin.fall||'塔卡的履带/机械脚一滑，直接绊到了礁石，“啪嗒！哐当！”两个机器人像高楼积木一样重重地摔倒成一团！';hint(en?'Eight beats, they fell!':'八拍打满，摔成一团！');}
    if(name==='spin-done'){
     line.textContent=en?'Whee—so dizzy!':'呜呼——转晕啦！';hint('');
     next.dataset.variant='primary'; // 完成才高亮「继续」并轻弹一次（reduced-motion 由 CSS 关掉动画）
     next.classList.add('spin-celebrate');
    }
    if(name==='invite'){
     say('maze-invite');invitation=document.createElement('div');invitation.className='otter-invite';invitation.textContent=maze.invite;controls.append(invitation);button(maze.helpYes||(en?'Yes':'要'),()=>{game?.action('hint');invitation?.remove();},invitation);button(maze.helpNo||(en?'No':'不要'),()=>{hint(maze.decline);say('maze-decline');invitation?.remove();},invitation);
    }
    if(name==='found'){
     if(scoped.querySelector('.otter-copilot')){if(shell)shell.closeDrawer();else scoped.querySelector('.otter-copilot')!.remove();}
     invitation?.remove();line.textContent=en?'Take out the shell':'取出贝壳';controls.replaceChildren();actions.replaceChildren();game!.pickupEnabled=false;
     const take=button(maze.take||(en?'Take out the shell':'取出贝壳'),()=>game?.action('take'),actions,'take-shell');take.disabled=true;
     void narrate(maze.found+'\n'+resolveStoryText(maze.otterFound),'maze-found').then(()=>{if(!disposed&&game?.m.phase==='found'){game.pickupEnabled=true;take.disabled=false;}});persistMaze();
    }
    if(name==='taking'){
     line.textContent='';
     takingSpeech=narrate(maze.taking,'maze-taking');actions.replaceChildren();
    }
    if(name==='taken'){void Promise.resolve(takingSpeech).then(()=>{if(disposed)return;state.patch({maze:null,mazeVisited:[]});nav();});}
   }
   const frame=()=>{if(disposed)return;if(performance.now()-saveAt>700){persistMaze();saveAt=performance.now();}requestAnimationFrame(frame);};requestAnimationFrame(frame);
   // Match native sound preference; effects stay usable when narration is disabled.
   if(shell){
    title.remove();right.remove();
    shell.slot('task').replaceChildren(line);
    shell.slot('status').replaceChildren(status);
    shell.slot('actions').append(controls,actions);
   }
   game.config.volume=speechPref.volume;game.mazeConfig.volume=speechPref.volume;
  }catch(error){
   if(disposed)return;
   game?.cleanup();game=undefined;
   title.textContent=en?'Keep telling the story':'故事继续';
   line.textContent=resolveStoryText(ctx.scene.text);
   controls.replaceChildren();actions.replaceChildren();
   hint(en?'The activity could not load. You can continue the story.':'互动暂时没载入，可以继续故事。');
   button(en?'Continue →':'继续 →',nav,actions,'activity-fallback');
   console.warn('[otter] activity load failed',error);
  }
 })();
 return {cleanup};
}
