import { WipeCoverage } from '../pointer-state';

/** Dust lives on the actual interactive asset. The normalized grid is both the
 * persisted progress and the visual mask, so completion matches the visible wipe. */
export function mountWipe(picture:HTMLElement,options:{cells?:number[];done?:boolean;threshold?:number;radius?:number;
    save:(cells:number[],done:boolean)=>void;complete:()=>void;signal:AbortSignal}) {
    const grid=new WipeCoverage(options.cells),canvas=document.createElement('canvas');
    canvas.className='touch-dust';canvas.setAttribute('aria-hidden','true');picture.append(canvas);
    let done=!!options.done,last:[number,number]|null=null;
    if(done)grid.finish();
    function paint(){
        if(options.signal.aborted)return;
        const rect=picture.getBoundingClientRect(),dpr=Math.min(devicePixelRatio||1,3);
        canvas.width=Math.max(1,Math.round(rect.width*dpr));canvas.height=Math.max(1,Math.round(rect.height*dpr));
        const c=canvas.getContext('2d');if(!c)return;c.setTransform(dpr,0,0,dpr,0,0);
        c.fillStyle='rgba(210,205,174,.82)';c.fillRect(0,0,rect.width,rect.height);
        for(const cell of grid.cells)c.clearRect(cell%grid.columns*rect.width/grid.columns,Math.floor(cell/grid.columns)*rect.height/grid.rows,rect.width/grid.columns+.5,rect.height/grid.rows+.5);
        const svg=picture.querySelector('svg');
        canvas.style.maskImage=svg?`url("data:image/svg+xml,${encodeURIComponent(new XMLSerializer().serializeToString(svg))}")`:'none';
        canvas.hidden=!svg;canvas.classList.toggle('wipe-complete',done);
    }
    function save(){options.save(grid.cells,done);}
    function finish(){if(done)return;done=true;grid.finish();paint();save();options.complete();}
    function brush(event?:{clientX:number;clientY:number}){
        if(done)return;const r=picture.getBoundingClientRect();if(!r.width||!r.height)return;
        const x=event?event.clientX-r.left:r.width/2,y=event?event.clientY-r.top:r.height/2;
        const radius=options.radius??22,from=last??[x,y],steps=Math.max(1,Math.ceil(Math.hypot(x-from[0],y-from[1])/(radius/2)));
        for(let i=1;i<=steps;i++)grid.wipe((from[0]+(x-from[0])*i/steps)/r.width,(from[1]+(y-from[1])*i/steps)/r.height,radius/r.width,radius/r.height);
        last=[x,y];if(grid.fraction>=(options.threshold??.65))finish();else{paint();save();}
    }
    const resize=new ResizeObserver(paint);resize.observe(picture);
    const art=new MutationObserver(paint);art.observe(picture,{childList:true});
    options.signal.addEventListener('abort',()=>{resize.disconnect();art.disconnect();canvas.remove();},{once:true});
    paint();return {brush,finish,release(){last=null;},coverage:()=>grid.fraction};
}
