// Разбег и взлёт самолёта без браузера: node tools/trace-plane.mjs [закрылки 0..1]
import * as THREE from 'three';
import { CollisionWorld } from '../src/physics/collision.js';
import { HeightField } from '../src/physics/heightfield.js';
import { AeroPhysics } from '../src/vehicles/physics.js';
const world = new CollisionWorld(); world.ground = HeightField.flat(0);
const DT = 1/72;
const pl = new AeroPhysics();
pl.place(new THREE.Vector3(0, pl.c.gearH + 0.02, 0), 0);
for (let i = 0; i < 72*30; i++) {
  pl.step(world, { throttle: 1, pitch: pl.speed > 26 ? -0.6 : 0, flaps: +(process.argv[2]||0) }, DT);
  if (i % 72 === 0) console.log(`t=${(i/72).toFixed(0)} u=${pl.speed.toFixed(1)} (${(pl.speed*1.944).toFixed(0)}kt) y=${pl.pos.y.toFixed(1)} dist=${(-pl.pos.z).toFixed(0)} gr=${pl.grounded} a=${(pl.alpha*57.3).toFixed(1)} rpm=${pl.rpm.toFixed(0)} pitch=${(new THREE.Euler().setFromQuaternion(pl.quat,'YXZ').x*57.3).toFixed(1)}`);
}
