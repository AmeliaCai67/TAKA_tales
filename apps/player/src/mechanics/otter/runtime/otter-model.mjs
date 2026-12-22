// Shared product/MV mesh. Every facial feature is geometry; no face image/decal.
const TAU=Math.PI*2;
const smooth=x=>{x=Math.max(0,Math.min(1,x));return x*x*(3-2*x);};
const rgb=hex=>hex.match(/[\da-f]{2}/gi).map(v=>parseInt(v,16));

export function buildOtterMesh({ellipsoid,rod,surface}, {closedEyes=false}={}){
 const m=[];
 const ball=(c,r,color,s=20,n=12)=>ellipsoid(m,c,r,color,s,n);
 const curve=(points,r,color)=>{
  for(let i=1;i<points.length;i++)rod(m,points[i-1],points[i],r,color);
 };
 // Low ears, broad muzzle, short tapering tail and flippers keep the otter silhouette.
 ball([13,66,-27],[15,8,33],'#786952');
 ball([0,23,0],[38,50,29],'#8d7962',32,22);
 ball([0,26,23],[28,39,9],'#b3a184',28,18);
 for(const sign of [-1,1]){
  ball([sign*25,73,7],[17,7,13],'#82725c',18,10);
  ball([sign*38,-61,-1],[8.5,9,7],'#928067',18,12);
  ball([sign*39,-61,4.5],[4.8,5.5,2.7],'#c5b495',16,10);
 }
 const headStart=m.length;
 ball([0,-42,0],[45,36,34],'#a39175',44,28);
 // Cream fur is a smooth colour region ON the curved head, not another oval panel.
 const fur=rgb('#a39175'),cream=rgb('#e1d4b8');
 for(const face of m.slice(headStart)){
  const p=[0,1,2].map(axis=>face.points.reduce((sum,v)=>sum+v[axis],0)/face.points.length);
  const d=Math.hypot(p[0]/37,(p[1]+41)/29);
  const weight=smooth((1.08-d)/.2)*smooth((p[2]-7)/10);
  face.paint=fur.map((v,i)=>v+(cream[i]-v)*weight);
 }
 // Muzzle pads, nose and eyes have depth and disappear behind the head on a turn.
 for(const sign of [-1,1]){
  ball([sign*9,-26,33],[12,8.5,8],'#e8ddc5',22,14);
  if(closedEyes){
   const points=Array.from({length:9},(_,i)=>{
    const u=i/8;return [sign*(12+10*u),-45-4*Math.sin(u*Math.PI),33.5];
   });
   curve(points,1.1,'#374039');
  }else{
   ball([sign*17,-46,31.4],[3.2,4.1,2.6],'#303b33',16,12);
   ball([sign*17-.8,-47.4,33.6],[.85,1.05,.55],'#fff5de',10,8);
  }
  // Fine three-dimensional whiskers follow the cheek, with no floating face plane.
  for(let j=0;j<3;j++){
   const points=Array.from({length:7},(_,i)=>{
    const u=i/6;return [sign*(15+28*u),-27+j*3+(j-1)*5*u,38-10*u*u];
   });
   curve(points,.42,'#726854');
  }
 }
 ball([0,-31,41],[6.8,4.4,4.6],'#34403a',22,14);
 ball([-1.4,-32.8,44.4],[2.6,.75,.6],'#85958a',12,8);
 curve([[0,-27,44],[0,-24,42.5]],.65,'#665d4c');
 for(const sign of [-1,1])curve([[0,-24,42.5],[sign*3,-21.6,42],[sign*7,-21.8,41],[sign*10,-24,40]],.65,'#665d4c');
 // Continuous forearms hold the shell against the belly.
 for(const sign of [-1,1]){
  ball([sign*30,18,21],[10,21,13],'#8d7962',20,14);
  ball([sign*24,31,35],[10,13,11],'#8d7962',20,14);
  ball([sign*21,35,44],[8,10,6.5],'#998369',20,14);
  for(let i=0;i<3;i++)curve([[sign*(18+i*2.5),32,49.2],[sign*(17+i*2.5),36,49.5]],.45,'#6d6251');
 }
 // A gently domed, scalloped shell, including its rim/back and pearly colour bands.
 const segments=28,rings=7;
 const point=(i,j,back=false)=>{
  const theta=-1.13+2.26*i/segments,u=j/rings;
  const radius=43+1.5*Math.cos(theta/2.26*TAU*7);
  return [Math.sin(theta)*radius*u*.66,43-Math.cos(theta)*radius*u,39+6*Math.sin(u*Math.PI*.85)-(back?3:0)];
 };
 const palette=['#acbfb8','#c6cec0','#d9c9ba','#d1bfc6','#b9c2cf','#a5bdbb'];
 for(let j=0;j<rings;j++)for(let i=0;i<segments;i++){
  const front=j===0?[point(i,0),point(i+1,1),point(i,1)]:[point(i,j),point(i+1,j),point(i+1,j+1),point(i,j+1)];
  surface(m,front,palette[Math.min(5,Math.floor(i/segments*6))],[0,25,0]);
  surface(m,front.map(p=>[p[0],p[1],p[2]-3]),'#9fae9d',[0,25,90]);
 }
 for(let i=0;i<segments;i++)surface(m,[point(i,rings),point(i+1,rings),point(i+1,rings,true),point(i,rings,true)],'#b3bbab',[0,23,41]);
 for(const i of [3,7,11,14,17,21,25]){
  const points=Array.from({length:8},(_,j)=>{const p=point(i,j);return [p[0],p[1],p[2]+.55];});
  curve(points,.55,'#e7e4cf');
 }
 return m;
}
