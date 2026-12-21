// Search for a sandbar that gives a coast a wave: try the first feature (it must be the bar) at
// a grid of places, depths and angles, surf each with the autopilot, and list the longest rides.
//   node scripts/barsearch.js hare
// Columns: ride seconds, barrel seconds, stars, swell ft, swell direction, bar x, bar y, depth,
// angle, then where the best peak ended up, which way it peels, and its face in feet.
// Edit the loops for the coast in hand. It keeps only peaks with |x| < 50 and y < 245, which was
// "inside the cove" at Hare Creek: change that too.
const S=require('../model.js');
const base=JSON.parse(JSON.stringify(S.PRESETS[process.argv[2] || 'hare']));
const out=[];
for(const ft of [3.5,4.5]) for(const dir of [-14,0]) for(const by of [165,180,195]) for(const bx of [-10,5,20]) for(const dep of [1.0,1.4]) for(const ang of [-20,0,20]){
  const inp=JSON.parse(JSON.stringify(base)); inp.dirDeg=dir; inp.swellFt=ft; Object.assign(inp.features[0],{x:bx,y:by,depth:dep,ang});
  const sim=S.buildSim(inp); const c=S.bestSpot(sim); if(!c||Math.abs(c.x)>50||c.y>245) continue;
  out.push([c.ride.secs.toFixed(1),(c.ride.tube||0).toFixed(1),c.rating,ft,dir,bx,by,dep,ang,Math.round(c.x),Math.round(c.y),c.peelSign,c.faceFt.toFixed(1)].join(' '));
}
out.sort((a,b)=>parseFloat(b)-parseFloat(a)); console.log(out.slice(0,12).join('\n'));
