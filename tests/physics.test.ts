import { test } from 'bun:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { CollisionWorld } from '../src/physics/collision.ts';
import { HeightField } from '../src/physics/heightfield.ts';
import { Simulation } from '../src/physics/sim.ts';
import { makeInput, makeEdgeState, updateEdges, setHeadFromYawPitch, type Hand } from '../src/physics/input.ts';
import { BUILTIN_HEROES } from '../src/builtin/index.ts';
import type { ODMMode } from '../src/modes/odm.ts';
import type { SpiderMode } from '../src/modes/spider.ts';
import type { FlightMode } from '../src/modes/flight.ts';
import type { BatMode } from '../src/modes/bat.ts';

const DT = 1 / 72;
const modes = ( sim: Simulation ) => sim.modes as unknown as { odm: ODMMode; spider: SpiderMode; flight: FlightMode; bat: BatMode };

// Мир: плоская земля + стена-небоскрёб на севере (z от -40 до -60, высота 120 м)
function makeWorld() {

	const world = new CollisionWorld();
	world.ground = HeightField.flat( 0 );
	const box = new THREE.BoxGeometry( 200, 120, 20 );
	box.translate( 0, 60, - 50 );
	world.addStaticGeometry( box );
	return world;

}

function makeSim( mode: string ) {

	const sim = new Simulation( makeWorld(), undefined, BUILTIN_HEROES );
	sim.setMode( mode );
	sim.setSpawn( new THREE.Vector3( 0, 0, 0 ) );
	sim.respawn();
	const input = makeInput();
	const edges = makeEdgeState();
	setHeadFromYawPitch( input.head, 0, 0 );
	return { sim, input, edges };

}

type Ctx = ReturnType<typeof makeSim>;

function run( ctx: Ctx, seconds: number, frame: ( t: number ) => void = () => {} ) {

	const n = Math.round( seconds / DT );
	for ( let i = 0; i < n; i ++ ) {

		frame( i * DT );
		updateEdges( ctx.input, ctx.edges );
		const p = ctx.sim.player.pos;
		ctx.input.head.pos.copy( p );
		for ( const h of ctx.input.hands ) {

			h.pos.copy( p );
			h.aimOrigin.copy( p );

		}

		ctx.sim.step( ctx.input, DT );
		assert.ok( Number.isFinite( p.x + p.y + p.z ), 'позиция не NaN' );

	}

}

function aimAt( hand: Hand, from: THREE.Vector3, target: THREE.Vector3 ) {

	hand.aim.subVectors( target, from ).normalize();

}

test( 'стоим на земле и не проваливаемся', () => {

	const ctx = makeSim( 'odm' );
	ctx.sim.player.pos.y = 10;
	run( ctx, 4 );
	const feet = ctx.sim.player.pos.y - 0.9;
	assert.ok( Math.abs( feet ) < 0.05, `ступни на земле, y=${feet}` );
	assert.ok( ctx.sim.player.grounded );

} );

test( 'на 60 м/с в стену — не пролетаем насквозь', () => {

	const ctx = makeSim( 'flight' );
	ctx.sim.player.pos.set( 0, 30, 0 );
	ctx.sim.player.vel.set( 0, 0, - 60 );
	run( ctx, 2 );
	assert.ok( ctx.sim.player.pos.z > - 40, `остались перед стеной, z=${ctx.sim.player.pos.z.toFixed( 2 )}` );

} );

test( 'Разведчик: хват — гарпун, рывки руки на себя затягивают к стене', () => {

	const ctx = makeSim( 'odm' );
	const target = new THREE.Vector3( 0, 50, - 40 );
	let maxSpeed = 0;
	run( ctx, 3, ( t ) => {

		const r = ctx.input.hands[ 1 ];
		aimAt( r, ctx.sim.player.pos, target );
		r.grip = 1;
		// каждые 0.4 с — рывок руки к себе (от якоря) со скоростью 1.4 м/с
		const toAnchor = target.clone().sub( ctx.sim.player.pos ).normalize();
		r.vel.copy( toAnchor ).multiplyScalar( t % 0.4 < 0.15 ? - 1.4 : 0 );
		maxSpeed = Math.max( maxSpeed, ctx.sim.player.vel.length() );

	} );
	const p = ctx.sim.player.pos;
	const hook = modes( ctx.sim ).odm.hooks[ 1 ];
	assert.equal( hook.state, 'attached' );
	assert.ok( p.distanceTo( target ) < 4, `долетели до точки, d=${p.distanceTo( target ).toFixed( 2 )}` );
	assert.ok( maxSpeed > 20 && maxSpeed < 55, `скорость подтяга ${maxSpeed.toFixed( 1 )} м/с` );
	assert.ok( ctx.sim.player.gas < 1, 'газ тратится' );

} );

test( 'Разведчик: без рывка трос не тянет, отпустил хват — отцеп', () => {

	const ctx = makeSim( 'odm' );
	const p = ctx.sim.player;
	p.pos.set( 0, 30, 0 );
	const target = new THREE.Vector3( 0, 60, - 40 );
	const r = ctx.input.hands[ 1 ];
	aimAt( r, p.pos, target );
	r.grip = 1;
	run( ctx, 1.5 );
	assert.equal( modes( ctx.sim ).odm.hooks[ 1 ].state, 'attached' );
	assert.ok( ! modes( ctx.sim ).odm.reeling[ 1 ], 'лебёдка не крутит без рывка' );
	r.grip = 0;
	run( ctx, 0.1 );
	assert.equal( modes( ctx.sim ).odm.hooks[ 1 ].state, 'idle' );

} );

test( 'Разведчик: резкий рывок даёт толчок к якорю', () => {

	const ctx = makeSim( 'odm' );
	const p = ctx.sim.player;
	p.pos.set( 0, 30, 0 );
	const target = new THREE.Vector3( 0, 60, - 40 );
	const r = ctx.input.hands[ 1 ];
	aimAt( r, p.pos, target );
	r.grip = 1;
	run( ctx, 0.4 );
	let yanked = 0;
	ctx.sim.on( ( type ) => {

		if ( type === 'yank' ) yanked ++;

	} );
	const toAnchor = target.clone().sub( p.pos ).normalize();
	const v0 = p.vel.dot( toAnchor );
	r.vel.copy( toAnchor ).multiplyScalar( - 3 );
	run( ctx, 1 / 72 );
	assert.equal( yanked, 1 );
	assert.ok( p.vel.dot( toAnchor ) > v0 + 5, `толчок ${( p.vel.dot( toAnchor ) - v0 ).toFixed( 1 )} м/с` );

} );

test( 'Разведчик: две руки вместе — летим в точку между гарпунами', () => {

	const ctx = makeSim( 'odm' );
	const p = ctx.sim.player;
	p.pos.set( 0, 20, 30 );
	const a = new THREE.Vector3( - 15, 60, - 40 ), b = new THREE.Vector3( 15, 60, - 40 );
	run( ctx, 1, () => {

		aimAt( ctx.input.hands[ 0 ], p.pos, a );
		aimAt( ctx.input.hands[ 1 ], p.pos, b );
		ctx.input.hands[ 0 ].grip = ctx.input.hands[ 1 ].grip = 1;

	} );
	assert.ok( modes( ctx.sim ).odm.hooks.every( ( h ) => h.attached ), 'оба гарпуна держат' );
	// руки сведены (run кладёт обе руки в центр тела)
	run( ctx, 2.5 );
	const mid = a.clone().add( b ).multiplyScalar( 0.5 );
	assert.ok( p.pos.distanceTo( mid ) < 4, `у точки между якорями, d=${p.pos.distanceTo( mid ).toFixed( 1 )}` );

} );

test( 'Разведчик: стик в воздухе — газ, стик вбок на тросе — облёт', () => {

	const ctx = makeSim( 'odm' );
	const p = ctx.sim.player;
	p.pos.y = 50;
	setHeadFromYawPitch( ctx.input.head, Math.PI / 2, 0 ); // смотрим на запад (-x)
	ctx.input.move.set( 0, 1 );
	run( ctx, 1 );
	assert.ok( p.vel.x < - 7, `газ по взгляду, vx=${p.vel.x.toFixed( 1 )}` );

	const o = makeSim( 'odm' );
	o.sim.player.pos.set( 0, 40, 0 );
	setHeadFromYawPitch( o.input.head, 0, 0 ); // смотрим на север, на стену
	const anchor = new THREE.Vector3( 0, 60, - 40 );
	run( o, 1, () => {

		aimAt( o.input.hands[ 1 ], o.sim.player.pos, anchor );
		o.input.hands[ 1 ].grip = 1;

	} );
	o.input.move.set( 1, 0 );
	run( o, 1.2 );
	assert.ok( o.sim.player.vel.x > 6, `облёт вправо (на восток), vx=${o.sim.player.vel.x.toFixed( 1 )}` );
	assert.ok( modes( o.sim ).odm.hooks[ 1 ].attached );

} );

test( 'Паутина: маятник — пролетаем под точкой и поднимаемся с другой стороны', () => {

	const ctx = makeSim( 'spider' );
	const p = ctx.sim.player;
	// стартуем в воздухе южнее стены, бежим на север
	p.pos.set( 0, 40, 30 );
	p.vel.set( 0, 0, - 15 );
	const anchor = new THREE.Vector3( 0, 90, - 40 );
	let minY = Infinity, maxSpeed = 0;
	run( ctx, 2.2, ( t ) => {

		const r = ctx.input.hands[ 1 ];
		aimAt( r, p.pos, anchor );
		r.trigger = 1;
		minY = Math.min( minY, p.pos.y );
		maxSpeed = Math.max( maxSpeed, p.vel.length() );

	} );
	assert.equal( modes( ctx.sim ).spider.hooks[ 1 ].state, 'attached' );
	assert.ok( minY > 1, `не чиркаем по земле, minY=${minY.toFixed( 1 )}` );
	assert.ok( maxSpeed > 25, `разгон на дуге ${maxSpeed.toFixed( 1 )} м/с` );
	// длина нити не превышена
	const hook = modes( ctx.sim ).spider.hooks[ 1 ];
	assert.ok( p.pos.distanceTo( hook.anchor ) <= hook.length + 0.05 );

} );

test( 'Паутина: автодоводка находит стену, если прицел чуть мимо', () => {

	const ctx = makeSim( 'spider' );
	const p = ctx.sim.player;
	p.pos.set( 0, 20, 0 );
	// целимся выше крыши (120 м) — прямо мимо, но в конусе есть стена
	const r = ctx.input.hands[ 1 ];
	r.aim.set( 0, 2.3, - 1 ).normalize();
	r.trigger = 1;
	run( ctx, 0.6 );
	assert.notEqual( modes( ctx.sim ).spider.hooks[ 1 ].state, 'missed' );

} );

test( 'Алый плащ: курок разгоняет, отпустил — зависаем на высоте', () => {

	const ctx = makeSim( 'flight' );
	const p = ctx.sim.player;
	p.pos.set( 0, 30, 200 );
	const r = ctx.input.hands[ 1 ];
	r.aim.set( 0, 0, 1 );
	r.trigger = 1;
	run( ctx, 4 );
	const v1 = p.vel.length();
	assert.ok( v1 > 30, `тяга ${v1.toFixed( 1 )} м/с` );
	r.trigger = 0;
	run( ctx, 6 );
	assert.ok( p.vel.length() < 1, 'остановились' );
	assert.ok( Math.abs( p.pos.y - 30 ) < 1, `висим на 30 м, y=${p.pos.y.toFixed( 2 )}` );

} );

test( 'Ночной страж: планирование — аэродинамическое качество 5–10 (большой плащ), скорость 18–45 м/с', () => {

	const ctx = makeSim( 'bat' );
	const p = ctx.sim.player;
	p.pos.set( 0, 600, 3000 );
	p.vel.set( 0, 0, - 25 );
	ctx.sim.world.bounds = null;
	ctx.input.hands[ 0 ].grip = 1;
	ctx.input.hands[ 1 ].grip = 1;
	setHeadFromYawPitch( ctx.input.head, 0, 0 ); // смотрим на горизонт
	run( ctx, 8 ); // установившийся режим
	const y0 = p.pos.y, z0 = p.pos.z;
	run( ctx, 10 );
	const ratio = ( z0 - p.pos.z ) / ( y0 - p.pos.y );
	const v = p.vel.length();
	assert.ok( modes( ctx.sim ).bat.gliding );
	assert.ok( ratio > 5 && ratio < 10, `качество ${ratio.toFixed( 2 )}` );
	assert.ok( v > 18 && v < 45, `скорость ${v.toFixed( 1 )}` );

	// Пикирование: смотрим вниз — разгон
	setHeadFromYawPitch( ctx.input.head, 0, THREE.MathUtils.degToRad( - 50 ) );
	run( ctx, 4 );
	const vDive = p.vel.length();
	assert.ok( vDive > v + 10, `пике ${vDive.toFixed( 1 )} > ${v.toFixed( 1 )}` );

	// Выход из пике: смотрим вверх — набираем высоту за счёт скорости
	const yBefore = p.pos.y;
	setHeadFromYawPitch( ctx.input.head, 0, THREE.MathUtils.degToRad( 15 ) );
	run( ctx, 2.5 );
	assert.ok( p.vel.y > 0 || p.pos.y > yBefore, `горка: vy=${p.vel.y.toFixed( 1 )}` );

	// Крен — поворот
	setHeadFromYawPitch( ctx.input.head, 0, 0 );
	ctx.input.bank = 1;
	run( ctx, 3 );
	assert.ok( p.vel.x > 3, `крен вправо уводит на восток, vx=${p.vel.x.toFixed( 1 )}` );

} );

test( 'Ночной страж: крюк притягивает и подбрасывает у цели', () => {

	const ctx = makeSim( 'bat' );
	const p = ctx.sim.player;
	const target = new THREE.Vector3( 0, 50, - 40 ); // стена в 64 м
	let launched = false;
	ctx.sim.on( ( type ) => {

		if ( type === 'launch' ) launched = true;

	} );
	const r = ctx.input.hands[ 1 ];
	aimAt( r, p.pos, target );
	r.trigger = 1;
	run( ctx, 0.05 );
	r.trigger = 0;
	run( ctx, 5 );
	assert.ok( launched, 'долетели и подбросило' );

} );

test( 'Ночной страж: держал курок — отпустил и отцепился; короткое нажатие — тянет сам, повторное — отцеп', () => {

	const ctx = makeSim( 'bat' );
	const p = ctx.sim.player;
	const bat = modes( ctx.sim ).bat;
	const target = new THREE.Vector3( 0, 50, - 40 );
	const r = ctx.input.hands[ 1 ];
	aimAt( r, p.pos, target );
	r.trigger = 1;
	run( ctx, 1 );
	assert.equal( bat.hook.state, 'attached' );
	r.trigger = 0;
	run( ctx, 0.05 );
	assert.equal( bat.hook.state, 'idle', 'отпустил курок — отцеп' );
	assert.ok( p.vel.length() > 5, 'скорость сохранилась' );

	// короткое нажатие
	const c2 = makeSim( 'bat' );
	const r2 = c2.input.hands[ 1 ];
	aimAt( r2, c2.sim.player.pos, target );
	r2.trigger = 1;
	run( c2, 0.1 );
	r2.trigger = 0;
	run( c2, 0.8 );
	assert.equal( modes( c2.sim ).bat.hook.state, 'attached', 'после тапа тянет сам' );
	r2.trigger = 1;
	run( c2, 0.05 );
	assert.equal( modes( c2.sim ).bat.hook.state, 'idle', 'повторное нажатие отцепляет' );

} );

// Мир для лазания: дом 12 м высотой (z от -10 до -30)
function crawlSim( mode: string ) {

	const world = new CollisionWorld();
	world.ground = HeightField.flat( 0 );
	const box = new THREE.BoxGeometry( 40, 12, 20 );
	box.translate( 0, 6, - 20 );
	world.addStaticGeometry( box );
	const sim = new Simulation( world, undefined, BUILTIN_HEROES );
	sim.setMode( mode );
	sim.setSpawn( new THREE.Vector3( 0, 0, - 9.2 ) ); // вплотную к стене
	sim.respawn();
	const input = makeInput();
	setHeadFromYawPitch( input.head, 0, 0 );
	return { sim, input, edges: makeEdgeState() };

}

for ( const mode of [ 'bat', 'flight', 'spider' ] ) {

	test( `${mode}: хват у стены — прилип, стик вверх — через край на крышу и ползём по ней, отпустил — встал`, () => {

		const ctx = crawlSim( mode );
		const p = ctx.sim.player;
		run( ctx, 0.3 );
		ctx.input.hands[ 1 ].grip = 1;
		run( ctx, 0.1 );
		assert.ok( ctx.sim.crawl.active, 'прилип к стене' );
		ctx.input.move.set( 0, 1 );
		// глаза (центр тела + сдвиг вида) не должны прыгать вверх ни на одном кадре
		let eye = p.pos.y + p.viewDrop, maxJump = 0, maxY = - Infinity;
		run( ctx, 6, () => {

			const e = p.pos.y + p.viewDrop;
			maxJump = Math.max( maxJump, e - eye );
			maxY = Math.max( maxY, p.pos.y );
			eye = e;

		} );
		assert.ok( ctx.sim.crawl.active, 'на крыше всё ещё держимся' );
		assert.ok( ctx.sim.crawl.onFloor, 'ползём по крыше' );
		assert.ok( Math.abs( p.pos.y - 12.4 ) < 0.1, `лежим на крыше: y=${p.pos.y.toFixed( 2 )}` );
		assert.ok( p.pos.z < - 13, `уползли от края по крыше: z=${p.pos.z.toFixed( 2 )}` );
		assert.ok( maxY < 12.5, `не подбрасывает над крышей: max y=${maxY.toFixed( 2 )}` );
		assert.ok( maxJump < 0.06, `вид не прыгает: ${maxJump.toFixed( 3 )} м за кадр` );
		ctx.input.move.set( 0, 0 );
		ctx.input.hands[ 1 ].grip = 0;
		maxJump = 0;
		eye = p.pos.y + p.viewDrop;
		run( ctx, 1, () => {

			const e = p.pos.y + p.viewDrop;
			maxJump = Math.max( maxJump, e - eye );
			eye = e;

		} );
		assert.ok( ! ctx.sim.crawl.active, 'отпустили крышу' );
		const feet = p.pos.y - 0.9;
		assert.ok( Math.abs( feet - 12 ) < 0.1, `стоим на крыше, ступни y=${feet.toFixed( 2 )}` );
		assert.ok( Math.abs( p.viewDrop ) < 0.01, 'вид догнал тело' );
		assert.ok( maxJump < 0.06, `встаём плавно: ${maxJump.toFixed( 3 )} м за кадр` );

	} );

}

test( 'Лазание: с крыши через край со стиком вперёд — вниз по стене до земли', () => {

	const ctx = crawlSim( 'spider' );
	const p = ctx.sim.player;
	p.pos.set( 0, 12.4, - 12 ); // лежим на крыше в 2 м от южного края, смотрим на юг (+z)
	setHeadFromYawPitch( ctx.input.head, Math.PI, - 0.3 );
	ctx.sim.crawl.active = true;
	ctx.sim.crawl.normal.set( 0, 1, 0 );
	ctx.sim.crawl.onFloor = ctx.sim.crawl.wasFloor = true;
	ctx.input.hands[ 0 ].grip = 1;
	ctx.input.move.set( 0, 1 );
	run( ctx, 2 );
	assert.ok( ctx.sim.crawl.active, 'держимся' );
	assert.ok( p.pos.z > - 10 && p.pos.y < 11, `перевалили и ползём вниз по стене: y=${p.pos.y.toFixed( 2 )} z=${p.pos.z.toFixed( 2 )}` );
	run( ctx, 5 );
	assert.ok( ! ctx.sim.crawl.active, 'у земли слезли' );
	assert.ok( p.pos.y - 0.9 < 0.2, `стоим на земле: ступни y=${( p.pos.y - 0.9 ).toFixed( 2 )}` );

} );

test( 'Лазание: висим без гравитации, рука тянет тело, A — оттолкнуться', () => {

	const ctx = crawlSim( 'bat' );
	const p = ctx.sim.player;
	p.pos.y += 4;
	ctx.input.hands[ 0 ].grip = 1;
	run( ctx, 0.1 );
	assert.ok( ctx.sim.crawl.active );
	const y0 = p.pos.y;
	run( ctx, 1 );
	assert.ok( Math.abs( p.pos.y - y0 ) < 0.05, 'висим на месте' );
	// рука идёт вниз 1 м/с — тело вверх
	ctx.input.hands[ 0 ].vel.set( 0, - 1, 0 );
	run( ctx, 1 );
	ctx.input.hands[ 0 ].vel.set( 0, 0, 0 );
	assert.ok( p.pos.y > y0 + 0.8, `подтянулись рукой: +${( p.pos.y - y0 ).toFixed( 2 )} м` );
	ctx.input.a = true;
	run( ctx, 1 / 72 );
	ctx.input.a = false;
	assert.ok( ! ctx.sim.crawl.active, 'оттолкнулись' );
	assert.ok( p.vel.z > 5, `летим от стены, vz=${p.vel.z.toFixed( 1 )}` );

} );

test( 'Ночной страж в VR: крюкомёт берём с пояса, без него курок не стреляет, отпустил хват — крюк убран', async () => {

	const { BELT, beltPoint } = await import( '../src/physics/bodyPose.ts' );
	const ctx = makeSim( 'bat' );
	const bat = modes( ctx.sim ).bat;
	bat.autoDraw = false;
	const p = ctx.sim.player;
	const r = ctx.input.hands[ 1 ];
	r.connected = ctx.input.hands[ 0 ].connected = true;
	const target = new THREE.Vector3( 0, 50, - 40 );
	// пустая рука: курок не стреляет
	aimAt( r, p.pos, target );
	r.trigger = 1;
	run( ctx, 0.2 );
	assert.equal( bat.hook.state, 'idle', 'без крюкомёта не стреляем' );
	r.trigger = 0;
	run( ctx, 0.1 );

	// рука к правому бедру + хват — взяли
	const head = ctx.input.head.pos;
	const holster = () => beltPoint( head, ctx.input.head.yaw, BELT.holster[ 0 ], BELT.holster[ 1 ], BELT.holster[ 2 ], new THREE.Vector3() );
	const steps = Math.round( 0.1 / DT );
	for ( let i = 0; i < steps; i ++ ) {

		updateEdges( ctx.input, ctx.edges );
		ctx.input.head.pos.copy( p.pos ).y += 0.75;
		r.pos.copy( holster() );
		r.grip = 1;
		ctx.sim.step( ctx.input, DT );

	}

	assert.equal( bat.gunHand, 1, 'крюкомёт в правой руке' );
	// стреляем (рука уже не у бедра — run кладёт руки в центр тела)
	r.trigger = 1;
	run( ctx, 0.6, () => aimAt( r, p.pos, target ) );
	assert.notEqual( bat.hook.state, 'idle', 'выстрелили' );
	r.grip = 0;
	run( ctx, 0.05 );
	assert.equal( bat.gunHand, - 1, 'отпустил хват — крюкомёт на поясе' );
	assert.equal( bat.hook.state, 'idle', 'и крюк отцепился' );

} );

test( 'Стенолаз: хват у стены — прилип и ползёт; курок — паутина отрывает от стены', () => {

	const ctx = crawlSim( 'spider' );
	const p = ctx.sim.player;
	run( ctx, 0.3 );
	ctx.input.hands[ 0 ].grip = 1;
	run( ctx, 0.1 );
	assert.ok( ctx.sim.crawl.active, 'Стенолаз прилип к стене' );
	ctx.input.move.set( 0, 1 );
	run( ctx, 1 );
	assert.ok( p.pos.y > 2.5, `ползёт вверх, y=${p.pos.y.toFixed( 1 )}` );
	ctx.input.move.set( 0, 0 );
	aimAt( ctx.input.hands[ 1 ], p.pos, new THREE.Vector3( 0, 11, - 10 ) );
	ctx.input.hands[ 1 ].trigger = 1;
	run( ctx, 0.05 );
	assert.ok( ! ctx.sim.crawl.active, 'выстрел паутиной отрывает от стены' );

} );

test( 'Лазание: у края крыши рывок руками вниз — перелезаем на крышу', () => {

	const ctx = crawlSim( 'bat' );
	const p = ctx.sim.player;
	p.pos.y = 11.2; // голова почти у края (крыша на 12 м)
	ctx.input.hands[ 1 ].grip = 1;
	run( ctx, 0.1 );
	assert.ok( ctx.sim.crawl.active );
	ctx.input.hands[ 1 ].vel.set( 0, - 1.5, 0.3 ); // тянем руку вниз и к себе
	run( ctx, 0.15 );
	ctx.input.hands[ 1 ].vel.set( 0, 0, 0 );
	run( ctx, 0.7 );
	assert.ok( ctx.sim.crawl.active && ctx.sim.crawl.onFloor, 'перелезли и держимся за крышу' );
	assert.ok( p.pos.y < 12.5, `лежим на крыше, а не подброшены: y=${p.pos.y.toFixed( 2 )}` );
	ctx.input.hands[ 1 ].grip = 0;
	run( ctx, 1 );
	assert.ok( ! ctx.sim.crawl.active, 'встали' );
	assert.ok( Math.abs( p.pos.y - 0.9 - 12 ) < 0.15 && p.pos.z < - 10.2, `стоим на крыше: y=${( p.pos.y - 0.9 ).toFixed( 2 )} z=${p.pos.z.toFixed( 2 )}` );

} );

test( 'Лазание: стик вбок — обходим угол дома, вид поворачивается вместе со стеной', () => {

	const ctx = crawlSim( 'flight' );
	const p = ctx.sim.player;
	p.pos.set( 18.5, 4, - 9.6 ); // у южной стены, в 1.5 м от восточного угла (x = 20)
	ctx.input.hands[ 0 ].grip = 1;
	run( ctx, 0.1 );
	assert.ok( ctx.sim.crawl.active );
	let turned = 0;
	ctx.input.move.set( 1, 0 );
	run( ctx, 2.5, () => {

		turned += ctx.sim.crawl.takeTurn();
		// голова поворачивается вместе со стеной, как в игре
		setHeadFromYawPitch( ctx.input.head, turned, 0 );

	} );
	assert.ok( ctx.sim.crawl.active, 'всё ещё на стене' );
	assert.ok( p.pos.x > 20.2 && p.pos.z < - 11, `за углом, на восточной стене: x=${p.pos.x.toFixed( 2 )} z=${p.pos.z.toFixed( 2 )}` );
	assert.ok( Math.abs( Math.abs( turned ) - Math.PI / 2 ) < 0.2, `повернулись на ~90°: ${( turned * 57.3 ).toFixed( 0 )}°` );

} );

test( 'Ночной страж: шагнул с крыши и раскрыл плащ — через 2 с уже планируем, а не падаем', () => {

	const ctx = makeSim( 'bat' );
	const p = ctx.sim.player;
	p.pos.set( 0, 100, 0 );
	p.vel.set( 0, 0, - 3 );
	ctx.sim.world.bounds = null;
	setHeadFromYawPitch( ctx.input.head, 0, 0 );
	run( ctx, 0.4 );
	ctx.input.hands[ 0 ].grip = ctx.input.hands[ 1 ].grip = 1;
	run( ctx, 2 );
	assert.ok( modes( ctx.sim ).bat.gliding );
	assert.ok( p.vel.y > - 6, `снижение ${p.vel.y.toFixed( 1 )} м/с` );
	assert.ok( Math.hypot( p.vel.x, p.vel.z ) > 10, `летим вперёд ${Math.hypot( p.vel.x, p.vel.z ).toFixed( 1 )} м/с` );
	assert.ok( p.pos.y > 85, `потеряли мало высоты: y=${p.pos.y.toFixed( 1 )}` );

} );

test( 'Ночной страж: руки широко в стороны (без хватов) — тоже раскрывают плащ', () => {

	const ctx = makeSim( 'bat' );
	const p = ctx.sim.player;
	p.pos.set( 0, 100, 0 );
	p.vel.set( 0, 0, - 15 );
	ctx.sim.world.bounds = null;
	const L = ctx.input.hands[ 0 ], R = ctx.input.hands[ 1 ];
	L.connected = R.connected = true;
	const steps = Math.round( 0.3 / DT );
	for ( let i = 0; i < steps; i ++ ) {

		updateEdges( ctx.input, ctx.edges );
		ctx.input.head.pos.copy( p.pos );
		L.pos.copy( p.pos ).x -= 0.65;
		R.pos.copy( p.pos ).x += 0.65;
		ctx.sim.step( ctx.input, DT );

	}

	assert.ok( modes( ctx.sim ).bat.gliding, 'плащ раскрыт' );

} );

test( 'Паутина: длина нити из настроек — длиннее сама сокращается, дальность — дальше не стреляет', () => {

	// стена-небоскрёб на z = -40; целимся высоко — якорь далеко
	const ctx = makeSim( 'spider' );
	const spider = modes( ctx.sim ).spider;
	spider.maxLen = 20;
	const p = ctx.sim.player;
	p.pos.set( 0, 30, 0 );
	ctx.sim.world.bounds = null;
	const R = ctx.input.hands[ 1 ];
	const target = new THREE.Vector3( 0, 60, - 40 );
	R.trigger = 1;
	run( ctx, 2, () => aimAt( R, p.pos, target ) );
	assert.equal( spider.hooks[ 1 ].state, 'attached' );
	const d = p.pos.distanceTo( spider.hooks[ 1 ].anchor );
	assert.ok( d < 21.5, `нить подтянула до ~20 м: ${d.toFixed( 1 )}` );
	assert.ok( spider.hooks[ 1 ].length <= 20.01, `длина нити ${spider.hooks[ 1 ].length.toFixed( 1 )}` );

	// дальность 30 м: до стены 40 м — промах
	const c2 = makeSim( 'spider' );
	modes( c2.sim ).spider.range = 30;
	const R2 = c2.input.hands[ 1 ];
	R2.trigger = 1;
	run( c2, 0.6, () => aimAt( R2, c2.sim.player.pos, new THREE.Vector3( 0, 20, - 40 ) ) );
	assert.notEqual( modes( c2.sim ).spider.hooks[ 1 ].state, 'attached', 'дальше дальности не цепляется' );

} );
