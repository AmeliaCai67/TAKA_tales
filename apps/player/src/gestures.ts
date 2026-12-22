import { PointerState, type PointerSample } from './pointer-state';
import { overlayHolds } from './overlays';
interface GestureHooks {
    active?:()=>boolean;
    signal?:AbortSignal;
    start?:(event:PointerEvent)=>boolean|void;
    move?:(sample:PointerSample,event:PointerEvent)=>void;
    end?:(sample:PointerSample,event:PointerEvent)=>void;
    tap?:(event:PointerEvent|MouseEvent)=>void;
    cancel?:(reason?:string)=>void;
}
/** Shared ownership/capture/visibility arbitration for Tap, Drag, Wipe and Hold. */
export function bindGesture(el:HTMLElement,hooks:GestureHooks):()=>void {
    const state=new PointerState(),life=new AbortController();let ignoreClick=false;
    const active=()=>!life.signal.aborted&&!document.hidden&&!overlayHolds.active&&(hooks.active?.()??true);
    const release=(id:number)=>{try{if(el.hasPointerCapture(id))el.releasePointerCapture(id);}catch{}};
    const cancel=(reason?:string)=>{const id=state.owner;if(id===null)return;state.cancel();el.classList.remove('gesture-pressed');release(id);hooks.cancel?.(reason);};
    const inactiveReason=()=>document.hidden?'hidden':(overlayHolds.active?'overlay':undefined);
    el.addEventListener('pointerdown',event=>{
        if(event.button!==0||!active()||!state.start(event.pointerId,event.clientX,event.clientY))return;
        if(hooks.start?.(event)===false){state.cancel();return;}
        ignoreClick=false;el.classList.add('gesture-pressed');
        try{el.setPointerCapture(event.pointerId);}catch{/* release/cancel still works without capture */}
        event.stopPropagation();event.preventDefault();
    },{signal:life.signal});
    el.addEventListener('pointermove',event=>{
        if(!active()){cancel(inactiveReason());return;}const sample=state.move(event.pointerId,event.clientX,event.clientY);
        if(sample){hooks.move?.(sample,event);event.stopPropagation();}
    },{signal:life.signal});
    el.addEventListener('pointerup',event=>{
        if(!active()){cancel(inactiveReason());return;}const sample=state.end(event.pointerId,event.clientX,event.clientY);if(!sample)return;
        el.classList.remove('gesture-pressed');release(event.pointerId);ignoreClick=true;
        hooks.end?.(sample,event);if(!sample.dragged)hooks.tap?.(event);event.stopPropagation();
    },{signal:life.signal});
    for(const name of ['pointercancel','lostpointercapture'])el.addEventListener(name,event=>{if((event as PointerEvent).pointerId===state.owner)cancel(name==='pointercancel'?'pointer-cancel':'capture-lost');},{signal:life.signal});
    el.addEventListener('click',event=>{
        event.stopPropagation();if(ignoreClick&&event.detail!==0){ignoreClick=false;return;}
        if(active())hooks.tap?.(event);
    },{signal:life.signal});
    document.addEventListener('visibilitychange',()=>{if(document.hidden)cancel('hidden');},{signal:life.signal});
    window.addEventListener('blur',()=>cancel('blur'),{signal:life.signal});
    window.addEventListener('pointerup',event=>{if(state.owner===event.pointerId&&!el.contains(event.target as Node))cancel('slide-out');},{signal:life.signal});
    const unsubscribe=overlayHolds.subscribe(held=>{if(held)cancel('overlay');});
    const dispose=()=>{cancel();life.abort();unsubscribe();hooks.signal?.removeEventListener('abort',dispose);};
    if(hooks.signal?.aborted)dispose();else hooks.signal?.addEventListener('abort',dispose,{once:true});
    return dispose;
}
