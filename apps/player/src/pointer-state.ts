export interface PointerSample { id: number; x: number; y: number; dx: number; dy: number; dragged: boolean }
/** Geometry is always CSS pixels, independent of canvas backing resolution. */
export class PointerState {
    private pointer: {id:number;x:number;y:number} | null = null;
    private travelled = false;
    constructor(private threshold = 8) {}
    get owner(): number | null { return this.pointer?.id ?? null; }
    start(id:number,x:number,y:number): boolean {
        if(this.pointer)return false;
        this.pointer={id,x,y};this.travelled=false;return true;
    }
    move(id:number,x:number,y:number): PointerSample | null {
        if(this.pointer?.id!==id)return null;
        const dx=x-this.pointer.x,dy=y-this.pointer.y;
        this.travelled ||= Math.hypot(dx,dy)>this.threshold;
        return {id,x,y,dx,dy,dragged:this.travelled};
    }
    end(id:number,x:number,y:number): PointerSample | null {
        const sample=this.move(id,x,y);if(sample)this.pointer=null;return sample;
    }
    cancel(id=this.owner): boolean {
        if(this.pointer===null||id!==this.pointer.id)return false;
        this.pointer=null;return true;
    }
}

/** A normalized mask survives resizing; only cells touched by the brush clear. */
export class WipeCoverage {
    readonly columns=24;
    readonly rows=20;
    private cleared=new Set<number>();
    constructor(cells:readonly number[]=[]){for(const n of cells)if(Number.isInteger(n)&&n>=0&&n<this.columns*this.rows)this.cleared.add(n);}
    get fraction():number{return this.cleared.size/(this.columns*this.rows);}
    get cells():number[]{return [...this.cleared];}
    wipe(x:number,y:number,rx:number,ry:number):void{
        for(let row=0;row<this.rows;row++)for(let col=0;col<this.columns;col++){
            if((((col+.5)/this.columns-x)/rx)**2+(((row+.5)/this.rows-y)/ry)**2<=1)this.cleared.add(row*this.columns+col);
        }
    }
    finish():void{for(let i=0;i<this.columns*this.rows;i++)this.cleared.add(i);}
}
