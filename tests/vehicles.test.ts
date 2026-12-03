import { test } from 'bun:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { CollisionWorld } from '../src/physics/collision.ts';
import { HeightField } from '../src/physics/heightfield.ts';
import { CarPhysics, ManualCarPhysics, HeliPhysics, UfoPhysics, type VehicleControls } from '../src/vehicles/physics.ts';
import { WheelControl, ShifterControl } from '../src/vehicles/controls.ts';
import { VehicleManager } from '../src/vehicles/manager.ts';

const DT = 1 / 72;

// Плоская земля + стена на севере (z от -40 до -60, 120 м)
function makeWorld() {

	const world = new CollisionWorld();
	world.ground = HeightField.flat( 0 );
	const box = new THREE.BoxGeometry( 200, 120, 20 );
	box.translate( 0, 60, - 50 );
	world.addStaticGeometry( box );
	return world;

}

type Body = { pos: THREE.Vector3; step( world: CollisionWorld, ctl: VehicleControls, dt: number ): void };

function run( world: CollisionWorld, body: Body, ctl: VehicleControls, seconds: number, each: ( t: number ) => void = () => {} ) {

	for ( let i = 0, n = Math.round( seconds / DT ); i < n; i ++ ) {

		each( i * DT );
		body.step( world, ctl, DT );
		assert.ok( Number.isFinite( body.pos.x + body.pos.y + body.pos.z ), 'без NaN' );

	}

}

test( 'Машина: стоит на колёсах, газ — едет вперёд, руль вправо — поворачивает направо', () => {

	const world = makeWorld();
	const car = new CarPhysics();
	car.place( new THREE.Vector3( 0, 1.5, 200 ), 0 );
	run( world, car, {}, 2 );
	assert.ok( Math.abs( car.pos.y - car.c.rideHeight ) < 0.1, `стоит на подвеске, y=${car.pos.y.toFixed( 2 )}` );
	assert.ok( car.grounded );

	run( world, car, { throttle: 1 }, 4 );
	assert.ok( car.vel.z < - 15, `разгон на север, vz=${car.vel.z.toFixed( 1 )}` );
	const kmh = car.speed * 3.6;
	assert.ok( kmh > 60 && kmh < 140, `скорость за 4 с: ${kmh.toFixed( 0 )} км/ч` );

	run( world, car, { throttle: 0.5, steer: 1 }, 1.5 );
	assert.ok( car.vel.x > 3, `ушли направо (на восток), vx=${car.vel.x.toFixed( 1 )}` );

	run( world, car, { throttle: 0.5 }, 2 ); // выровнялись
	const vBefore = car.speed;
	let vMin = Infinity;
	run( world, car, { brake: 1 }, 4, () => {

		vMin = Math.min( vMin, car.speed );

	} );
	assert.ok( vMin < 0.5, `тормоз остановил (было ${vBefore.toFixed( 1 )} м/с)` );
	assert.ok( car.fwdSpeed < - 3, `держишь тормоз — поехали задом, vf=${car.fwdSpeed.toFixed( 1 )}` );

} );

test( 'Машина: в стену не проезжает', () => {

	const world = makeWorld();
	const car = new CarPhysics();
	car.place( new THREE.Vector3( 0, 1, 0 ), 0 );
	run( world, car, { throttle: 1 }, 6 );
	assert.ok( car.pos.z > - 40, `перед стеной, z=${car.pos.z.toFixed( 2 )}` );

} );

test( 'Вертолёт: раскрутка, взлёт шагом, висение, полёт вперёд ручкой от себя', () => {

	const world = makeWorld();
	const heli = new HeliPhysics();
	heli.place( new THREE.Vector3( 0, 3, 300 ), 0 );
	run( world, heli, { collective: 0 }, 1 );
	assert.ok( heli.grounded, 'стоит на полозьях' );

	heli.engineOn = true;
	run( world, heli, { collective: 0.7 }, 8 );
	assert.ok( heli.rotor > 0.99, 'раскрутился' );
	assert.ok( heli.pos.y > 20, `взлетел, y=${heli.pos.y.toFixed( 1 )}` );

	run( world, heli, { collective: 0.5 }, 3 );
	const vyHover = heli.vel.y;
	assert.ok( Math.abs( vyHover ) < 1.5, `шаг 50% — почти висим, vy=${vyHover.toFixed( 2 )}` );

	const z0 = heli.pos.z;
	run( world, heli, { collective: 0.5, cyclicY: 1 }, 6 );
	assert.ok( heli.pos.z < z0 - 60, `полетели вперёд: ${( z0 - heli.pos.z ).toFixed( 0 )} м` );
	assert.ok( heli.speed * 3.6 > 80, `скорость ${( heli.speed * 3.6 ).toFixed( 0 )} км/ч` );

	run( world, heli, { collective: 0.5, pedals: 1 }, 1 );
	assert.ok( heli.yaw < - 0.5, `педаль вправо — разворот вправо, yaw=${heli.yaw.toFixed( 2 )}` );

} );

test( 'НЛО: висит, летит по стику, набирает высоту, не проходит сквозь стену', () => {

	const world = makeWorld();
	const ufo = new UfoPhysics();
	ufo.place( new THREE.Vector3( 0, 10, 100 ), 0 );
	run( world, ufo, {}, 2 );
	assert.ok( Math.abs( ufo.pos.y - 10 ) < 0.01, 'висит на месте' );

	run( world, ufo, { y: 1 }, 2 );
	assert.ok( ufo.pos.y > 40, `вверх, y=${ufo.pos.y.toFixed( 1 )}` );

	run( world, ufo, { z: 1, boost: true }, 5 );
	assert.ok( ufo.pos.z > - 40 + 1.5, `упёрлись в стену, z=${ufo.pos.z.toFixed( 1 )}` );
	assert.ok( ufo.pos.z < - 30, 'долетели до стены' );

	run( world, ufo, { yaw: 1 }, 1 );
	assert.ok( ufo.yaw < - 1, 'поворот вправо' );

} );

import { AeroPhysics, FlyCarPhysics } from '../src/vehicles/physics.ts';

function bigWorld() {

	const world = new CollisionWorld();
	world.ground = HeightField.flat( 0 );
	return world;

}

test( 'Самолёт (как Cessna 172): летит ровно, штурвал на себя — набор, крен вправо — поворот вправо', () => {

	const world = bigWorld();
	const pl = new AeroPhysics();
	pl.place( new THREE.Vector3( 0, 300, 0 ), 0, true, 45 );
	run( world, pl, { throttle: 0.75 }, 10 );
	const v = pl.speed;
	assert.ok( v > 35 && v < 70, `скорость ${v.toFixed( 1 )} м/с` );
	assert.ok( Math.abs( pl.vel.y ) < 3, `почти горизонтально, vy=${pl.vel.y.toFixed( 1 )}` );
	assert.ok( pl.pos.y > 280, `не упал, y=${pl.pos.y.toFixed( 0 )}` );

	const y0 = pl.pos.y;
	run( world, pl, { throttle: 1, pitch: - 0.3 }, 2 );
	run( world, pl, { throttle: 1 }, 2 );
	assert.ok( pl.pos.y > y0 + 8, `набор: +${( pl.pos.y - y0 ).toFixed( 0 )} м` );

	run( world, pl, { throttle: 0.75 }, 4 );
	assert.ok( ! pl.stall && pl.speed > 28, `автомат не дал потерять скорость: ${pl.speed.toFixed( 1 )} м/с` );
	const vx0 = pl.vel.x;
	run( world, pl, { throttle: 0.75, roll: 0.5 }, 0.8 );
	run( world, pl, { throttle: 0.75 }, 4 );
	assert.ok( pl.vel.x > vx0 + 8, `в крене ушли вправо (на восток), vx=${pl.vel.x.toFixed( 1 )}` );

} );

test( 'Самолёт: без газа и на себя — сваливание, нос опускается', () => {

	const world = bigWorld();
	const pl = new AeroPhysics();
	pl.place( new THREE.Vector3( 0, 500, 0 ), 0, true, 30 );
	let stalled = false;
	run( world, pl, { throttle: 0, pitch: - 1 }, 8, () => {

		if ( pl.stall ) stalled = true;

	} );
	assert.ok( stalled, 'было сваливание' );
	assert.ok( pl.pos.y < 500, 'теряем высоту' );

} );

test( 'Самолёт: разбег по земле и взлёт', () => {

	const world = bigWorld();
	const pl = new AeroPhysics();
	pl.place( new THREE.Vector3( 0, pl.c.gearH + 0.02, 0 ), 0 );
	run( world, pl, {}, 1 );
	assert.ok( pl.grounded, 'стоит на шасси' );
	assert.ok( Math.abs( pl.pos.y - pl.c.gearH ) < 0.15, `на колёсах, y=${pl.pos.y.toFixed( 2 )}` );
	let liftoff: number | null = null;
	run( world, pl, { throttle: 1 }, 30, () => {

		( pl as AeroPhysics & { __ctlPitch?: number } ).__ctlPitch = pl.speed > 26 ? - 0.6 : 0;
		if ( ! pl.grounded && pl.pos.y > 5 && liftoff === null ) liftoff = - pl.pos.z;

	} );
	// второй прогон — с ручкой на себя после разгона
	const p2 = new AeroPhysics();
	p2.place( new THREE.Vector3( 0, p2.c.gearH + 0.02, 0 ), 0 );
	let lift2 = null;
	for ( let i = 0; i < 72 * 40; i ++ ) {

		p2.step( world, { throttle: 1, pitch: p2.speed > 26 ? - 0.6 : 0 }, DT );
		if ( p2.pos.y > 10 && lift2 === null ) lift2 = - p2.pos.z;

	}

	assert.ok( lift2 !== null && lift2 < 330, `оторвались через ${lift2?.toFixed( 0 )} м разбега` );

} );

test( 'Самолёт: разбег с закрылками 10°, взлёт и штурвал отпущен — летит дальше, не сваливается', () => {

	const world = bigWorld();
	const pl = new AeroPhysics();
	pl.place( new THREE.Vector3( 0, pl.c.gearH + 0.02, 0 ), 0 );
	let roll = null;
	for ( let i = 0; i < 72 * 40; i ++ ) {

		const airborne = pl.pos.y > 6;
		if ( airborne && roll === null ) roll = - pl.pos.z;
		pl.step( world, { throttle: 1, flaps: 1 / 3, pitch: ! airborne && pl.speed > 26 ? - 0.5 : 0 }, DT );

	}

	assert.ok( roll !== null && roll < 300, `от старта до 5 м высоты — ${roll?.toFixed( 0 )} м` );
	assert.ok( pl.pos.y > 40, `набрал высоту: ${pl.pos.y.toFixed( 0 )} м` );
	assert.ok( pl.speed > 27 && ! pl.stall, `скорость ${pl.speed.toFixed( 1 )} м/с, без сваливания` );
	assert.ok( pl.rpm > 2200, `обороты на взлётном ${pl.rpm.toFixed( 0 )}` );

} );

test( 'Летающая машина: едет, выпускает крылья и взлетает', () => {

	const world = bigWorld();
	const fc = new FlyCarPhysics();
	fc.place( new THREE.Vector3( 0, 0.8, 0 ), 0 );
	run( world, fc, { throttle: 1 }, 5 );
	assert.equal( fc.mode, 'drive' );
	assert.ok( fc.speed > 20, `разогнались ${fc.speed.toFixed( 1 )} м/с` );
	run( world, fc, { throttle: 1, wings: true }, 1.5 );
	assert.equal( fc.mode, 'fly', 'крылья раскрыты — летный режим' );
	let maxY = 0;
	for ( let i = 0; i < 72 * 15; i ++ ) {

		fc.step( world, { throttle: 1, pitch: fc.speed > 30 ? - 0.5 : 0 }, DT );
		maxY = Math.max( maxY, fc.pos.y );

	}

	assert.ok( maxY > 30, `взлетели на ${maxY.toFixed( 0 )} м` );
	run( world, fc, { wings: false }, 0.5 );
	assert.equal( fc.mode, 'drive', 'сложили крылья — снова машина' );

} );

test( 'Руль: провернул дальше упора - руль стоит на упоре, а не перескакивает в другую сторону', () => {

	const wheel = new WheelControl( { center: new THREE.Vector3(), tilt: 0, radius: 0.18, maxAngle: 2.4 } );
	const at = ( a: number ) => new THREE.Vector3( Math.cos( a ) * 0.18, Math.sin( a ) * 0.18, 0 );
	wheel.grab( 0, at( 0 ) );
	let prev = wheel.value;
	let stopped = false;
	for ( let a = 0; a > - 4.5; a -= 0.1 ) {

		wheel.drag( 0, at( a ) );
		wheel.update( DT );
		assert.ok( wheel.value >= prev - 1e-9, `руль не крутится назад: ${prev.toFixed( 2 )} → ${wheel.value.toFixed( 2 )} на ${a.toFixed( 1 )} рад` );
		prev = wheel.value;
		stopped ||= wheel.atStop( 0 );

	}

	assert.equal( wheel.value, 1, 'до упора вправо' );
	assert.ok( stopped, 'рука давит в упор - atStop' );
	wheel.drag( 0, at( - 4.2 ) );
	wheel.update( DT );
	assert.ok( wheel.value < 0.95, `повёл назад - руль сразу пошёл от упора, ${wheel.value.toFixed( 2 )}` );
	assert.ok( ! wheel.atStop( 0 ) );

} );

test( 'Кулиса механики: передачи по схеме 1 3 5 / 2 4 R, без перескоков через паз', () => {

	const sh = new ShifterControl( { pivot: new THREE.Vector3(), length: 0.2, maxAngle: 0.3 } );
	const hand = ( x: number, y: number ) => new THREE.Vector3( Math.tan( x * 0.3 ) * 0.21, 0.21, - Math.tan( y * 0.3 ) * 0.21 );
	const path = ( from: number[], to: number[] ) => {

		for ( let i = 1; i <= 20; i ++ ) sh.drag( 0, hand( from[ 0 ] + ( to[ 0 ] - from[ 0 ] ) * i / 20, from[ 1 ] + ( to[ 1 ] - from[ 1 ] ) * i / 20 ) );

	};

	sh.grab( 0, hand( 0, 0 ) );
	path( [ 0, 0 ], [ - 1, 0 ] );
	assert.equal( sh.gear, 0, 'по нейтрали - нейтраль' );
	path( [ - 1, 0 ], [ - 1, 1 ] );
	assert.equal( sh.gear, 1 );
	path( [ - 1, 1 ], [ 0, 1 ] );
	assert.equal( sh.gear, 1, 'вбок из паза не выйти' );
	path( [ 0, 1 ], [ - 1, 1 ] );
	path( [ - 1, 1 ], [ - 1, - 1 ] );
	assert.equal( sh.gear, 2, 'прямо назад - вторая' );
	path( [ - 1, - 1 ], [ - 1, 0 ] );
	path( [ - 1, 0 ], [ 0, 0 ] );
	path( [ 0, 0 ], [ 0, 1 ] );
	assert.equal( sh.gear, 3 );
	path( [ 0, 1 ], [ 0, 0 ] );
	path( [ 0, 0 ], [ 1, 0 ] );
	path( [ 1, 0 ], [ 1, - 1 ] );
	assert.equal( sh.gear, - 1, 'справа внизу - задняя' );
	sh.release();
	for ( let i = 0; i < 72; i ++ ) sh.update( DT );
	assert.equal( sh.gear, - 1, 'отпустил - передача осталась' );

	sh.shiftTo( 0 );
	for ( let i = 0; i < 72; i ++ ) sh.update( DT );
	assert.equal( sh.gear, 0 );
	assert.ok( Math.abs( sh.x ) < 1e-6 && Math.abs( sh.y ) < 1e-6, 'нейтраль - рычаг по центру' );
	const seen: number[] = [];
	for ( let k = 0; k < 6; k ++ ) {

		sh.shiftBy( 1 );
		for ( let i = 0; i < 72; i ++ ) sh.update( DT );
		seen.push( sh.gear );

	}

	assert.deepEqual( seen, [ 1, 2, 3, 4, 5, 5 ], 'стиком вверх - по порядку до пятой' );
	sh.shiftBy( - 1 );
	sh.shiftBy( - 1 );
	for ( let i = 0; i < 144; i ++ ) sh.update( DT );
	assert.equal( sh.gear, 3, 'два щелчка вниз подряд - на две передачи' );

} );

test( 'Механика: в нейтрали не едет, на передачах разгоняется, перекрут тормозит, задняя - назад', () => {

	const world = bigWorld();
	const car = new ManualCarPhysics();
	car.place( new THREE.Vector3( 0, 0.8, 0 ), 0 );
	run( world, car, {}, 1 );
	assert.equal( car.gear, 0 );
	run( world, car, { throttle: 1 }, 2 );
	assert.ok( car.speed < 0.2, `нейтраль - стоим, v=${car.speed.toFixed( 2 )}` );
	assert.ok( car.rpm > car.c.redline, `нейтраль, газ в пол - мотор на отсечке, ${car.rpm.toFixed( 0 )} об/мин` );

	let gear = 1;
	for ( let i = 0; i < 72 * 12; i ++ ) {

		if ( car.gear === gear && car.fwdSpeed > 3 && car.rpm > 6200 && gear < 4 ) gear ++;
		car.step( world, { throttle: 1, gear }, DT );

	}

	const kmh = car.fwdSpeed * 3.6;
	assert.ok( kmh > 90 && kmh < 140, `разгон по передачам: ${kmh.toFixed( 0 )} км/ч на ${gear}-й` );
	assert.ok( ! car.overRev );

	const v0 = car.fwdSpeed;
	run( world, car, { gear: 1 }, 0.5 );
	assert.ok( car.overRev, `первая на ${( v0 * 3.6 ).toFixed( 0 )} км/ч - перекрут` );
	assert.ok( v0 - car.fwdSpeed > 3, `мотор тормозит: ${( v0 * 3.6 ).toFixed( 0 )} → ${( car.fwdSpeed * 3.6 ).toFixed( 0 )} км/ч` );

	run( world, car, { brake: 1, gear: 0 }, 6 );
	assert.ok( Math.abs( car.fwdSpeed ) < 0.3, `тормоз остановил и назад не тянет, vf=${car.fwdSpeed.toFixed( 2 )}` );
	run( world, car, { throttle: 0.6, gear: - 1 }, 3 );
	assert.ok( car.fwdSpeed < - 3, `задняя - едем назад, vf=${car.fwdSpeed.toFixed( 1 )}` );

} );

test( 'Автомат: передачи переключаются сами, обороты в рабочем диапазоне', () => {

	const world = bigWorld();
	const car = new CarPhysics();
	car.place( new THREE.Vector3( 0, 0.8, 0 ), 0 );
	run( world, car, {}, 1 );
	const gears = new Set<number>();
	run( world, car, { throttle: 1 }, 15, () => {

		gears.add( car.gear );
		assert.ok( car.rpm < car.c.limiter + 1, `не выше отсечки: ${car.rpm.toFixed( 0 )}` );

	} );
	assert.deepEqual( [ ...gears ].sort(), [ 1, 2, 3, 4, 5 ] );
	run( world, car, { brake: 1 }, 6 );
	assert.equal( car.gear, - 1, 'держишь тормоз - задний ход' );

} );

test( 'VehicleManager.findRunway ограничивается загруженным радиусом коллизии loadedRadius', () => {

	const world = bigWorld();
	world.loadedRadius = 400;
	const mgr = new VehicleManager( new THREE.Group(), world, undefined, [
		{ x: 0, z: 300, dx: 0, dz: 1 }, // далеко (d=300 >= 400 - 230) — выходит за loadedRadius
		{ x: 0, z: 50, dx: 0, dz: 1 },  // близко (d=50), доступная длина до границы 400 - 50 = 350 м
	] );
	const feet = new THREE.Vector3( 0, 0, 0 );
	const rw = mgr.findRunway( feet, 230 );
	assert.ok( rw );
	assert.equal( rw.z, 50 );
	assert.ok( rw.len <= 350.01, `длина луча ограничена loadedRadius - d = 350: len=${rw.len}` );
	assert.equal( mgr.findRunway( feet, 360 ), null, 'не выбирает полосу длиннее загруженной зоны' );

} );
