// Scripted riders who leave the wave on purpose, to check that it costs speed and not the ride.
//   node scripts/offwave.js
// auto: the ordinary autopilot. front: runs straight out in front for 2.5 s, then stalls.
// back: pops over the top and turns straight back. backstay: goes over and stays.
// shoulder: never stalls for nine seconds, so it runs out ahead of the pocket.
const S=require('../model.js');
for(const name of ['mendo','hare','arena']){
  const sim=S.buildSim(JSON.parse(JSON.stringify(S.PRESETS[name])));const c=S.bestSpot(sim);
  for(const mode of ['auto','front','back','backstay','shoulder']){
    let tt=30,p;for(;tt<600;tt+=0.05){p=S.popUp(sim,c.x,c.y,tt,S.PADDLE_MAX);if(p.ok&&p.u>(p.lo+p.hi)/2)break;}
    let a=1;const rand=()=>(a=(a*1664525+1013904223)>>>0)/4294967296;
    const r=S.createRideWorld(sim,p.n,c.x,c.y,tt,rand,p.u);const dt=1/60;let minU=9,maxU=-9,tOff=0,log='';
    for(let t=tt;!r.over&&r.t<120;t+=dt){
      let inp=S.autopilot(r,0.6);
      if(mode==='front'&&r.t>2&&r.t<4.5) inp={up:false,down:true,stall:false};       // straight down and away for 2.5 s
      if(mode==='front'&&r.t>=4.5&&r.u<0.1) inp={up:true,down:false,stall:true};     // then stall and wait
      if(mode==='back'&&r.t>2&&r.u<1.2&&!r.wentOver) inp={up:true,down:false,stall:false};
      if(mode==='back'&&r.u>=1.2) r.wentOver=true;
      if(mode==='shoulder') inp=Object.assign(S.autopilot(r,0.6,r.t<9?999:14),{});
      if(r.ahead) r.aheadT=(r.aheadT||0)+dt;
      if(mode==='backstay'&&r.t>2) inp={up:true,down:false,stall:false};
      S.stepRideWorld(r,dt,inp,rand,t);
      minU=Math.min(minU,r.u);maxU=Math.max(maxU,r.u);if(r.u<0||r.u>1)tOff+=dt;
    }
    console.log(name.padEnd(6),mode.padEnd(9),'ended',String(r.over).padEnd(9),'after',r.t.toFixed(1).padStart(5),'s  lowest u',minU.toFixed(2),' highest u',maxU.toFixed(2),' off the face',tOff.toFixed(1),'s  ahead of pocket',(r.aheadT||0).toFixed(1),'s');
  }
}
