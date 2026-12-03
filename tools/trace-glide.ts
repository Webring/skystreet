// Трассировка планирования (Ночной страж) без браузера: как меняются скорость, угол траектории и угол атаки.
//   bun tools/trace-glide.ts        — смотришь на горизонт → пикируешь → выходишь в горку
//   bun tools/trace-glide.ts drop   — шагнул с крыши почти без скорости и раскрыл плащ
import * as THREE from 'three';
import { CollisionWorld } from '../src/physics/collision.ts';
import { HeightField } from '../src/physics/heightfield.ts';
import { Simulation } from '../src/physics/sim.ts';
import { BUILTIN_HEROES } from '../src/builtin/index.ts';
import type { BatMode } from '../src/modes/bat.ts';
import { makeInput, makeEdgeState, updateEdges, setHeadFromYawPitch } from '../src/physics/input.ts';
const world = new CollisionWorld(); world.ground = HeightField.flat(0);
const sim = new Simulation(world, undefined, BUILTIN_HEROES); sim.setMode('bat'); sim.respawn();
const input = makeInput(), edges = makeEdgeState();
const p = sim.player;
const DT=1/72; let t=0;
const log = () => { const v=p.vel.length(); const g=THREE.MathUtils.radToDeg(Math.asin(p.vel.y/Math.max(v,1e-6)));
	console.log(`t=${t.toFixed(2)} v=${v.toFixed(1)} vy=${p.vel.y.toFixed(1)} gamma=${g.toFixed(1)} alpha=${THREE.MathUtils.radToDeg((sim.modes.bat as BatMode).alpha).toFixed(1)} y=${p.pos.y.toFixed(1)} glide=${(sim.modes.bat as BatMode).gliding}`); };
if (process.argv[2] === 'drop') {
	p.pos.set(0,100,0); p.vel.set(0,0,-4);
	setHeadFromYawPitch(input.head, 0, THREE.MathUtils.degToRad(-5));
	for (let i=0;i<72*8;i++){ if (t>0.5){ input.hands[0].grip=1; input.hands[1].grip=1; }
		updateEdges(input,edges); sim.step(input,DT); t+=DT; if (i%36==0) log(); }
} else {
	p.pos.set(0,800,3000); p.vel.set(0,0,-25);
	input.hands[0].grip=1; input.hands[1].grip=1;
	for (const [pitch,dur] of [[0,8],[-50,4],[15,3],[0,4]]){ setHeadFromYawPitch(input.head,0,THREE.MathUtils.degToRad(pitch));
		for(let i=0;i<dur/DT;i++){ updateEdges(input,edges); sim.step(input,DT); t+=DT; if (i%18==0) log(); } }
}
