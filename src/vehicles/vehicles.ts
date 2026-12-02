import * as THREE from 'three';
import { CFG, type Config } from '../config.ts';
import { CarPhysics, ManualCarPhysics, HeliPhysics, UfoPhysics, AeroPhysics, FlyCarPhysics, type VehicleControls } from './physics.ts';
import { StickControl, LinearLever, WheelControl, ShifterControl, PokeButton, GRAB, type GrabControl } from './controls.ts';
import { lam, GLASS, DARK, TRIM, SEAT, TYRE, box, strut, seat, makeScreen, makeLabel, type Screen } from './parts.ts';
import { buildPlane } from './planeModel.ts';
import { makePanel, FlightState } from './instruments.ts';
import type { CollisionWorld } from '../physics/collision.ts';
import type { Input } from '../physics/input.ts';

export type VehicleKind = 'car' | 'manual' | 'flycar' | 'heli' | 'plane' | 'ufo';
export type VehiclePhysics = CarPhysics | FlyCarPhysics | HeliPhysics | AeroPhysics | UfoPhysics;
// Колесо машины: узел (поворачивается у передних) и обод (крутится)
interface CarWheel { node: THREE.Group; spin: THREE.Group; front: boolean }

// Транспорт целиком: физика + модель с кабиной + органы управления + приборы.
// Модели процедурные, гражданские: хэтчбек, летающая машина с выдвижными крыльями,
// лёгкий вертолёт, лёгкий самолёт, прогулочная «тарелка».

const _hand = new THREE.Vector3();
const _side = new THREE.Vector3();

const CAR_COLORS = [
	0x2f6fb3, 0xc9ccd1, 0xb33a2f, 0x2f8f5a, 0xe0b23a, 0x6a4fa3, 0xf2f2f0, 0x1b1c1f,
	0x5a5e66, 0x1f3a6b, 0x7a1f2b, 0x6b7440, 0xe0702a, 0x1f8a8a, 0xcbb592, 0x7fb6dc,
];
let lastPaint = - 1;

function randomPaint() {

	let i = lastPaint;
	while ( i === lastPaint ) i = Math.floor( Math.random() * CAR_COLORS.length );
	lastPaint = i;
	const color = new THREE.Color( CAR_COLORS[ i ] ).offsetHSL( ( Math.random() - 0.5 ) * 0.03, ( Math.random() - 0.5 ) * 0.1, ( Math.random() - 0.5 ) * 0.08 );
	return lam( color.getHex() );

}

function shiftPattern() {

	const canvas = document.createElement( 'canvas' );
	canvas.width = canvas.height = 128;
	const c = canvas.getContext( '2d' )!;
	c.fillStyle = '#1d1d20';
	c.fillRect( 0, 0, 128, 128 );
	c.strokeStyle = c.fillStyle = '#e8e8e8';
	c.lineWidth = 5;
	c.beginPath();
	for ( const x of [ 34, 64, 94 ] ) {

		c.moveTo( x, 40 );
		c.lineTo( x, 88 );

	}

	c.moveTo( 34, 64 );
	c.lineTo( 94, 64 );
	c.stroke();
	c.font = 'bold 26px sans-serif';
	c.textAlign = 'center';
	c.textBaseline = 'middle';
	[ '1', '3', '5' ].forEach( ( t, i ) => c.fillText( t, 34 + i * 30, 24 ) );
	[ '2', '4', 'R' ].forEach( ( t, i ) => c.fillText( t, 34 + i * 30, 105 ) );
	const tex = new THREE.CanvasTexture( canvas );
	tex.colorSpace = THREE.SRGBColorSpace;
	return tex;

}

// ---------- Модели ----------
function buildCar() {

	const g = new THREE.Group();
	const paint = randomPaint();
	const parts = carBody( g, paint );
	return {
		group: g, ...parts, controls: [ parts.wheel ],
		seatEye: new THREE.Vector3( - 0.38, 0.6, 0.2 ),
		exitPoint: new THREE.Vector3( - 1.7, 0, 0.1 ),
		entry: new THREE.Vector3( - 0.38, 0, 0 ),
		labelY: 1.6,
	};

}

// Кузов хэтчбека с салоном (общий для обычной и летающей машины).
// travel — ход руля на себя/от себя (штурвал): только у летающей машины, у обычной руль только крутится.
function carBody( g: THREE.Group, paint: THREE.Material, { travel = 0 } = {} ) {

	// Кузов: днище, пороги/двери, капот, корма, бамперы
	box( g, 1.7, 0.12, 4.0, DARK, 0, - 0.33, 0 );
	box( g, 0.1, 0.6, 2.9, paint, - 0.85, - 0.02, 0.15, 0.03 );
	box( g, 0.1, 0.6, 2.9, paint, 0.85, - 0.02, 0.15, 0.03 );
	box( g, 1.78, 0.5, 1.2, paint, 0, - 0.04, - 1.5, 0.08 );
	box( g, 1.78, 0.6, 0.6, paint, 0, 0.0, 1.8, 0.08 );
	box( g, 1.82, 0.24, 0.2, TRIM, 0, - 0.2, - 2.08, 0.06 );
	box( g, 1.82, 0.24, 0.2, TRIM, 0, - 0.2, 2.1, 0.06 );
	// Крыша и стойки
	box( g, 1.5, 0.06, 1.55, paint, 0, 0.87, 0.5, 0.02 );
	for ( const s of [ - 1, 1 ] ) {

		strut( g, new THREE.Vector3( s * 0.82, 0.2, - 0.95 ), new THREE.Vector3( s * 0.73, 0.86, - 0.28 ), 0.035, paint );
		strut( g, new THREE.Vector3( s * 0.8, 0.27, 0.38 ), new THREE.Vector3( s * 0.75, 0.86, 0.38 ), 0.04, paint );
		strut( g, new THREE.Vector3( s * 0.82, 0.3, 1.55 ), new THREE.Vector3( s * 0.73, 0.86, 1.25 ), 0.05, paint );

	}

	// Стёкла
	const ws = new THREE.Mesh( new THREE.PlaneGeometry( 1.5, 0.9 ), GLASS );
	ws.position.set( 0, 0.54, - 0.62 );
	ws.rotation.x = 0.82;
	g.add( ws );
	const rw = new THREE.Mesh( new THREE.PlaneGeometry( 1.45, 0.62 ), GLASS );
	rw.position.set( 0, 0.58, 1.4 );
	rw.rotation.x = - 0.6;
	g.add( rw );
	for ( const s of [ - 1, 1 ] ) {

		const sw = new THREE.Mesh( new THREE.PlaneGeometry( 2.25, 0.56 ), GLASS );
		sw.position.set( s * 0.8, 0.57, 0.35 );
		sw.rotation.y = Math.PI / 2;
		g.add( sw );

	}

	// Фары
	const head = new THREE.MeshBasicMaterial( { color: 0xfff6d8 } );
	const tail = new THREE.MeshBasicMaterial( { color: 0xd0261e } );
	for ( const s of [ - 1, 1 ] ) {

		box( g, 0.36, 0.12, 0.04, head, s * 0.6, 0.06, - 2.11 );
		box( g, 0.3, 0.1, 0.04, tail, s * 0.65, 0.12, 2.11 );

	}

	// Салон: торпедо, сиденья
	box( g, 1.62, 0.2, 0.42, TRIM, 0, 0.12, - 0.8, 0.04 );
	seat( g, - 0.38, - 0.14, 0.15 );
	seat( g, 0.38, - 0.14, 0.15 );
	box( g, 1.5, 0.12, 0.5, SEAT, 0, - 0.12, 1.05, 0.04 );

	// Колёса
	const wheels: CarWheel[] = [];
	for ( const [ x, z ] of CFG.car.wheels ) {

		const w = new THREE.Group();
		w.position.set( x * 1.02, - 0.28, z );
		const spin = new THREE.Group();
		const tyre = new THREE.Mesh( new THREE.CylinderGeometry( 0.34, 0.34, 0.22, 18 ).rotateZ( Math.PI / 2 ), TYRE );
		const rim = new THREE.Mesh( new THREE.CylinderGeometry( 0.2, 0.2, 0.23, 10 ).rotateZ( Math.PI / 2 ), lam( 0xb8bcc2 ) );
		spin.add( tyre, rim );
		w.add( spin );
		g.add( w );
		wheels.push( { node: w, spin, front: z < 0 } );

	}

	const wheel = new WheelControl( { center: new THREE.Vector3( - 0.38, 0.28, - 0.36 ), travel } ); // руль ближе — дотянуться сидя
	strut( g, new THREE.Vector3( - 0.38, 0.14, - 0.68 ), new THREE.Vector3( - 0.38, 0.26, - 0.38 ), 0.025, DARK ); // рулевая колонка
	g.add( wheel.node );
	const screen = makeScreen( 0.3, 0.13 );
	screen.mesh.position.set( 0.02, 0.235, - 0.63 ); // по центру торпедо — руль не закрывает
	screen.mesh.rotation.x = - 0.75;
	g.add( screen.mesh );
	const cluster = makePanel( [
		{ type: 'speedo', x: - 0.075, y: 0 },
		{ type: 'revs', x: 0.075, y: 0 },
	], { r: 0.05 } );
	cluster.node.position.set( - 0.38, 0.31, - 0.64 );
	cluster.node.rotation.x = - 0.33;
	g.add( cluster.node );
	const dash = makeScreen( 0.044, 0.05 );
	dash.mesh.position.set( - 0.38, 0.31, - 0.6385 );
	dash.mesh.rotation.x = - 0.33;
	g.add( dash.mesh );
	box( g, 0.34, 0.15, 0.04, DARK, - 0.38, 0.303, - 0.661, 0.01 ).rotation.x = - 0.33;
	box( g, 0.36, 0.02, 0.08, TRIM, - 0.38, 0.402, - 0.64, 0.008 ).rotation.x = - 0.33;
	return { wheels, wheel, screen, cluster, dash };

}

function buildManualCar() {

	const g = new THREE.Group();
	const paint = randomPaint();
	const parts = carBody( g, paint );
	const stripe = lam( paint.color.getHSL( { h: 0, s: 0, l: 0 } ).l > 0.55 ? 0x1b1c1f : 0xf2f2f0 );
	for ( const x of [ - 0.17, 0.17 ] ) {

		box( g, 0.14, 0.012, 1.16, stripe, x, 0.212, - 1.5 );
		box( g, 0.14, 0.012, 1.5, stripe, x, 0.906, 0.5 );
		box( g, 0.14, 0.012, 0.56, stripe, x, 0.306, 1.8 );

	}

	box( g, 0.16, 0.24, 0.5, TRIM, 0, - 0.11, - 0.28, 0.03 );
	const shifter = new ShifterControl( { pivot: new THREE.Vector3( 0, 0.01, - 0.36 ) } );
	shifter.cap.material.map = shiftPattern();
	g.add( shifter.node );
	return {
		group: g, ...parts, shifter, controls: [ parts.wheel, shifter ],
		seatEye: new THREE.Vector3( - 0.38, 0.6, 0.2 ),
		exitPoint: new THREE.Vector3( - 1.7, 0, 0.1 ),
		entry: new THREE.Vector3( - 0.38, 0, 0 ),
		labelY: 1.6,
	};

}

// Летающая машина: снаружи — обычный хэтчбек. Кнопкой крылья выезжают из-под порогов,
// из багажника поднимается киль, из бампера — сопло. В салоне РУД между креслами (держит газ сам)
// и стрелочные приборы: скорость в км/ч и узлах, авиагоризонт, высота, вариометр, курс.
function buildFlyCar() {

	const g = new THREE.Group();
	const paint = randomPaint(), accent = lam( 0xe07a24 );
	const parts = carBody( g, paint, { travel: 0.08 } );
	// сопло: прячется в задний бампер
	const nozzle = new THREE.Group();
	nozzle.position.set( 0, 0.0, 2.05 );
	const can = new THREE.Mesh( new THREE.CylinderGeometry( 0.2, 0.26, 0.5, 14 ).rotateX( Math.PI / 2 ).translate( 0, 0, 0.25 ), lam( 0x3a3d44 ) );
	nozzle.add( can );
	const flame = new THREE.Mesh( new THREE.ConeGeometry( 0.18, 1.4, 12 ).rotateX( - Math.PI / 2 ).translate( 0, 0, 1.2 ), new THREE.MeshBasicMaterial( { color: 0x8fd8ff, transparent: true, opacity: 0.7, depthWrite: false } ) );
	nozzle.add( flame );
	g.add( nozzle );
	// крылья: телескопом из-под порогов (сложены — внутри кузова, не видно)
	const wings: { pivot: THREE.Group; side: number }[] = [];
	for ( const s of [ - 1, 1 ] ) {

		const pivot = new THREE.Group();
		pivot.position.set( s * 0.82, - 0.22, - 0.2 );
		const wing = box( pivot, 3.3, 0.07, 1.25, paint, s * 1.65, 0, 0.3, 0.03 );
		box( wing, 0.4, 0.08, 1.26, accent, s * 1.45, 0, 0 );
		const tipLight = new THREE.Mesh( new THREE.SphereGeometry( 0.06, 8, 6 ), new THREE.MeshBasicMaterial( { color: s < 0 ? 0xff3030 : 0x30ff60 } ) );
		tipLight.position.set( s * 1.65, 0, 0 );
		wing.add( tipLight );
		g.add( pivot );
		wings.push( { pivot, side: s } );

	}

	// киль поднимается из багажника
	const fin = new THREE.Group();
	fin.position.set( 0, 0.55, 1.75 );
	box( fin, 0.06, 0.7, 0.55, paint, 0, 0.35, 0, 0.02 );
	box( fin, 0.065, 0.16, 0.56, accent, 0, 0.62, 0 );
	g.add( fin );

	const wingsButton = new PokeButton( { pos: new THREE.Vector3( - 0.12, 0.17, - 0.52 ), size: 0.06, color: 0xe07a24 } );
	box( g, 0.09, 0.05, 0.12, TRIM, - 0.12, 0.14, - 0.545, 0.015 );
	g.add( wingsButton.node );
	// РУД между креслами: от себя — больше тяги, остаётся где оставил (на дороге — круиз, тормоз сбрасывает)
	const throttle = new LinearLever( {
		start: new THREE.Vector3( 0.0, 0.12, - 0.15 ), end: new THREE.Vector3( 0.0, 0.12, - 0.38 ),
		hinge: new THREE.Vector3( 0.0, - 0.02, - 0.26 ), color: 0xe07a24, knob: 'ball',
	} );
	box( g, 0.16, 0.24, 0.5, TRIM, 0, - 0.11, - 0.28, 0.03 ); // тоннель между креслами
	g.add( throttle.node );
	// приборы над центром торпедо
	const gauges = makePanel( [
		{ type: 'asi', x: - 0.09, y: 0, maxKt: 300, arcs: false, stepKt: 50 },
		{ type: 'attitude', x: 0, y: 0 },
		{ type: 'altimeter', x: 0.09, y: 0 },
		{ type: 'vsi', x: 0.18, y: 0, r: 0.034 },
		{ type: 'heading', x: 0.255, y: 0, r: 0.034 },
	], { r: 0.04 } );
	gauges.node.position.set( 0.06, 0.36, - 0.74 );
	gauges.node.rotation.x = - 0.35;
	g.add( gauges.node );
	box( g, 0.46, 0.1, 0.05, TRIM, 0.13, 0.355, - 0.76, 0.02 ).rotation.x = - 0.35; // козырёк приборов
	return {
		group: g, ...parts, flyWings: wings, flame, nozzle, fin, wingsButton, throttle, gauges,
		controls: [ parts.wheel, throttle ], buttons: [ wingsButton ],
		seatEye: new THREE.Vector3( - 0.38, 0.6, 0.2 ),
		exitPoint: new THREE.Vector3( - 1.7, 0, 0.1 ),
		entry: new THREE.Vector3( - 0.38, 0, 0 ),
		labelY: 1.6,
	};

}

function buildHeli() {

	const g = new THREE.Group();
	const white = lam( 0xeef0f2 ), stripe = lam( 0xc23a2a );
	const sx = 0.95, sy = 0.85, sz = 1.2;
	const lower = new THREE.Mesh( new THREE.SphereGeometry( 1.15, 24, 12, 0, Math.PI * 2, Math.PI * 0.56, Math.PI * 0.44 ), white );
	lower.scale.set( sx, sy, sz );
	g.add( lower );
	const bubble = new THREE.Mesh( new THREE.SphereGeometry( 1.15, 24, 14, 0, Math.PI * 2, 0, Math.PI * 0.56 ), GLASS );
	bubble.scale.set( sx, sy, sz );
	g.add( bubble );
	const band = new THREE.Mesh( new THREE.TorusGeometry( 1.02, 0.025, 6, 32 ).rotateX( Math.PI / 2 ), stripe );
	band.scale.set( sx, 1, sz );
	band.position.y = - 0.42;
	g.add( band );
	box( g, 1.4, 1.0, 0.7, white, 0, 0.15, 1.05, 0.1 ); // перегородка/двигатель
	box( g, 0.9, 0.35, 1.2, TRIM, 0, 0.75, 0.9, 0.08 ); // капот двигателя
	const boom = new THREE.Mesh( new THREE.CylinderGeometry( 0.09, 0.17, 4.3, 10 ).rotateX( Math.PI / 2 ), white );
	boom.position.set( 0, 0.45, 3.45 );
	g.add( boom );
	box( g, 0.05, 0.95, 0.55, stripe, 0, 0.85, 5.45 );
	box( g, 1.0, 0.04, 0.32, white, 0, 0.45, 4.9 );
	strut( g, new THREE.Vector3( 0, 0.85, 0.3 ), new THREE.Vector3( 0, 1.42, 0.15 ), 0.06, DARK );

	// Несущий винт
	const rotor = new THREE.Group();
	rotor.position.set( 0, 1.44, 0.15 );
	box( rotor, 8.6, 0.035, 0.26, DARK );
	box( rotor, 0.3, 0.12, 0.3, TRIM );
	const disc = new THREE.Mesh( new THREE.CircleGeometry( 4.3, 40 ).rotateX( - Math.PI / 2 ), new THREE.MeshBasicMaterial( { color: 0x222222, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide } ) );
	g.add( rotor );
	disc.position.copy( rotor.position );
	g.add( disc );
	// Рулевой винт
	const tailRotor = new THREE.Group();
	tailRotor.position.set( 0.12, 0.85, 5.5 );
	box( tailRotor, 0.03, 1.1, 0.09, DARK );
	g.add( tailRotor );

	// Полозья
	for ( const s of [ - 1, 1 ] ) {

		strut( g, new THREE.Vector3( s * 0.85, - 1.02, - 1.1 ), new THREE.Vector3( s * 0.85, - 1.02, 1.5 ), 0.045, TRIM );
		strut( g, new THREE.Vector3( s * 0.85, - 1.02, - 1.1 ), new THREE.Vector3( s * 0.85, - 0.85, - 1.45 ), 0.045, TRIM );
		strut( g, new THREE.Vector3( s * 0.45, - 0.6, - 0.55 ), new THREE.Vector3( s * 0.85, - 1.02, - 0.55 ), 0.04, TRIM );
		strut( g, new THREE.Vector3( s * 0.45, - 0.6, 0.85 ), new THREE.Vector3( s * 0.85, - 1.02, 0.85 ), 0.04, TRIM );

	}

	// Кабина: кресла, приборная доска, ручки
	seat( g, - 0.32, - 0.38, 0.35, 0.48 );
	seat( g, 0.32, - 0.38, 0.35, 0.48 );
	box( g, 1.1, 0.3, 0.2, TRIM, 0, - 0.3, - 0.82, 0.05 );
	box( g, 0.22, 0.05, 0.12, DARK, - 0.44, - 0.82, - 0.72 );
	box( g, 0.22, 0.05, 0.12, DARK, - 0.2, - 0.82, - 0.72 );
	const cyclic = new StickControl( { pivot: new THREE.Vector3( - 0.32, - 0.6, - 0.05 ), length: 0.48, maxAngle: 0.3 } );
	// Шаг-газ: рычаг слева от кресла, шарнир сзади, ручку тянешь вверх — вертолёт идёт вверх
	const collective = new LinearLever( {
		start: new THREE.Vector3( - 0.6, - 0.36, 0.02 ), end: new THREE.Vector3( - 0.6, - 0.08, - 0.06 ),
		hinge: new THREE.Vector3( - 0.6, - 0.45, 0.5 ), color: 0x3a3a40,
	} );
	g.add( cyclic.node, collective.node );
	const screen = makeScreen( 0.42, 0.2 );
	screen.mesh.position.set( 0, - 0.08, - 0.74 );
	screen.mesh.rotation.x = - 0.45;
	g.add( screen.mesh );

	return {
		group: g, rotor, disc, tailRotor, cyclic, collective, screen, controls: [ cyclic, collective ],
		seatEye: new THREE.Vector3( - 0.32, 0.42, 0.32 ),
		exitPoint: new THREE.Vector3( - 2.0, - 0.3, 0.2 ),
		entry: new THREE.Vector3( - 0.4, - 0.5, 0 ),
		labelY: 2.2,
	};

}

function buildUfo() {

	const g = new THREE.Group();
	const hull = lam( 0xcfd6de );
	const profile = [ [ 0.01, - 0.92 ], [ 1.2, - 0.86 ], [ 2.6, - 0.46 ], [ 3.3, - 0.06 ], [ 3.36, 0.05 ], [ 2.85, 0.24 ], [ 1.62, 0.36 ] ]
		.map( ( [ x, y ] ) => new THREE.Vector2( x, y ) );
	g.add( new THREE.Mesh( new THREE.LatheGeometry( profile, 40 ), hull ) );
	const floor = new THREE.Mesh( new THREE.CircleGeometry( 1.62, 32 ).rotateX( - Math.PI / 2 ), lam( 0x30343c ) );
	floor.position.y = 0.36;
	g.add( floor );
	const dome = new THREE.Mesh( new THREE.SphereGeometry( 1.62, 28, 14, 0, Math.PI * 2, 0, Math.PI / 2 ), GLASS );
	dome.scale.y = 0.85;
	dome.position.y = 0.36;
	g.add( dome );
	const ring = new THREE.Mesh( new THREE.TorusGeometry( 1.63, 0.05, 6, 40 ).rotateX( Math.PI / 2 ), lam( 0x8a96a6 ) );
	ring.position.y = 0.37;
	g.add( ring );
	// Огни по кромке и свечение снизу
	const lights: THREE.Mesh[] = [];
	const lightMat = new THREE.MeshBasicMaterial( { color: 0x7fe8ff } );
	for ( let i = 0; i < 16; i ++ ) {

		const a = ( i / 16 ) * Math.PI * 2;
		const m = new THREE.Mesh( new THREE.SphereGeometry( 0.09, 8, 6 ), i % 2 ? lightMat : new THREE.MeshBasicMaterial( { color: 0xffd36b } ) );
		m.position.set( Math.cos( a ) * 3.34, 0.0, Math.sin( a ) * 3.34 );
		g.add( m );
		lights.push( m );

	}

	const glow = new THREE.Mesh( new THREE.CircleGeometry( 1.15, 32 ).rotateX( Math.PI / 2 ), new THREE.MeshBasicMaterial( { color: 0x9fefff, transparent: true, opacity: 0.85 } ) );
	glow.position.y = - 0.93;
	g.add( glow );

	// Кабина: кресло, пульт, ручки
	seat( g, 0, 0.5, 0.35 );
	const console = box( g, 1.3, 0.12, 0.42, TRIM, 0, 0.78, - 0.78, 0.05 );
	console.rotation.x = 0.35;
	box( g, 0.4, 0.4, 0.3, TRIM, 0, 0.55, - 0.8, 0.05 );
	// Правая ручка — куда лететь, левая — поворот (влево/вправо) и высота (от себя — вверх)
	const stick = new StickControl( { pivot: new THREE.Vector3( 0.36, 0.62, - 0.06 ), length: 0.26, maxAngle: 0.4, color: 0x1f6f8f } );
	const lever = new StickControl( { pivot: new THREE.Vector3( - 0.36, 0.62, - 0.06 ), length: 0.26, maxAngle: 0.4, color: 0x8f6f1f } );
	box( g, 0.14, 0.22, 0.14, TRIM, 0.36, 0.52, - 0.06 );
	box( g, 0.14, 0.22, 0.14, TRIM, - 0.36, 0.52, - 0.06 );
	g.add( stick.node, lever.node );
	const screen = makeScreen( 0.5, 0.2 );
	screen.mesh.position.set( 0, 0.88, - 0.74 );
	screen.mesh.rotation.x = - 0.6;
	g.add( screen.mesh );

	return {
		group: g, lights, glow, stick, lever, screen, controls: [ stick, lever ],
		seatEye: new THREE.Vector3( 0, 1.3, 0.3 ),
		exitPoint: new THREE.Vector3( - 4.2, - 0.5, 0 ),
		entry: new THREE.Vector3( 0, - 0.6, 0 ),
		labelY: 2.4,
	};

}

const KINDS: Record<VehicleKind, { label: string; Phys: new ( cfg: Config ) => VehiclePhysics; build: () => object }> = {
	car: { label: 'Машина', Phys: CarPhysics, build: buildCar },
	manual: { label: 'Механика', Phys: ManualCarPhysics, build: buildManualCar },
	flycar: { label: 'Аэромобиль', Phys: FlyCarPhysics, build: buildFlyCar },
	heli: { label: 'Вертолёт', Phys: HeliPhysics, build: buildHeli },
	plane: { label: 'Самолёт', Phys: AeroPhysics, build: buildPlane },
	ufo: { label: 'НЛО', Phys: UfoPhysics, build: buildUfo },
};
export const VEHICLE_KINDS = Object.keys( KINDS ) as VehicleKind[];

export const VEHICLE_HINTS: Record<'vr' | 'pc', Record<VehicleKind, string>> = {
	vr: {
		car: 'Хват на руле — рулить (или левый стик) · Правый курок — газ · Левый — тормоз/назад · X — ручник · B — выйти',
		manual: 'Хват за рычаг КПП: 1 3 5 от себя, 2 4 R на себя, сцепление само · или правый стик вверх/вниз · Правый курок - газ · Левый - тормоз · X - ручник · B - выйти',
		flycar: 'Как машина · A или оранжевая кнопка — крылья · РУД между креслами держит газ сам (правый стик — тоже) · В воздухе руль — крен, на себя — нос вверх',
		heli: 'Правая рука — ручка (наклон) · левая — рычаг шага у бедра (вверх — подъём) · без рычага: левый стик — вверх/вниз и педали',
		plane: 'Штурвал (хват за рог): на себя — нос вверх, поворот — крен · РУД — чёрная тяга на пульте, от себя — газ · закрылки — белый рычажок или X · левый стик: вперёд — газ, вбок — педали · курки — тормоз',
		ufo: 'Правая ручка — куда лететь · левая ручка: влево/вправо — поворот, от себя/к себе — вверх/вниз · A — форсаж',
	},
	pc: {
		car: 'W — газ · S — тормоз/назад · A/D — руль · Пробел — ручник · H — гудок · R — выйти',
		manual: 'W - газ · S - тормоз · A/D - руль · E/Q - передача выше/ниже · Пробел - ручник · H - гудок · R - выйти',
		flycar: 'Как машина · F — крылья · Shift/C — РУД (держит газ сам) · в воздухе: W/S — нос, A/D — крен · R — выйти',
		heli: 'Пробел/C — вверх/вниз · W/S/A/D — наклон · Q/E — педали · R — выйти',
		plane: 'Shift/C — РУД · S/W — штурвал на себя/от себя · A/D — крен · Q/E — педали · F — закрылки · Пробел — тормоз · R — выйти',
		ufo: 'W/S/A/D — лететь · Пробел/C — вверх/вниз · Q/E — поворот · Shift — форсаж · R — выйти',
	},
};

export class Vehicle {

	kind: VehicleKind;
	label: string;
	phys: VehiclePhysics;
	buttons: PokeButton[];
	occupied: boolean;
	held: ( GrabControl | null )[];
	ctl: VehicleControls;
	prompt: THREE.Sprite;
	screenTimer: number;
	time: number;
	wingsWanted: boolean;
	flight: FlightState;
	kbThrottle?: number;
	altM?: number; // высота над землёй (считает VehicleManager)
	runway?: number; // самолёт на земле: сколько метров свободно для разбега
	// события для звука и подсказок (подключает VehicleManager)
	onGrab?: ( side: number ) => void;
	onButton?: ( b: PokeButton ) => void;
	onWings?: ( on: boolean ) => void;
	onFlaps?: ( v: number ) => void;
	onShift?: ( gear: number ) => void;
	flick: number;
	lastGear: number;
	dashKey: string;

	// Части модели — из build*() через Object.assign. Общие есть у всех, остальные — только у своего вида.
	group!: THREE.Group;
	controls!: GrabControl[];
	screen!: Screen;
	seatEye!: THREE.Vector3;
	exitPoint!: THREE.Vector3;
	entry!: THREE.Vector3;
	labelY!: number;
	gauges?: ReturnType<typeof makePanel>;
	wheels!: CarWheel[]; // машина, аэромобиль
	wheel!: WheelControl;
	cluster!: ReturnType<typeof makePanel>;
	dash!: Screen;
	shifter!: ShifterControl;
	flyWings!: { pivot: THREE.Group; side: number }[]; // аэромобиль
	flame!: THREE.Mesh;
	nozzle!: THREE.Group;
	fin!: THREE.Group;
	wingsButton!: PokeButton;
	throttle!: LinearLever; // аэромобиль, самолёт
	rotor!: THREE.Group; // вертолёт
	disc!: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
	tailRotor!: THREE.Group;
	cyclic!: StickControl;
	collective!: LinearLever;
	prop!: THREE.Group; // самолёт
	propDisc!: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
	yoke!: WheelControl;
	flaps!: LinearLever;
	lights!: THREE.Mesh[]; // НЛО
	glow!: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
	stick!: StickControl;
	lever!: StickControl;

	constructor( kind: VehicleKind, cfg: Config = CFG ) {

		const K = KINDS[ kind ];
		this.kind = kind;
		this.label = K.label;
		this.phys = new K.Phys( cfg );
		this.buttons = [];
		Object.assign( this, K.build() );
		this.group.matrixAutoUpdate = true;
		this.occupied = false;
		this.held = [ null, null ];
		this.ctl = {};
		this.prompt = makeLabel( 'B — сесть' );
		this.prompt.position.y = this.labelY;
		this.group.add( this.prompt );
		this.screenTimer = 0;
		this.time = 0;
		this.wingsWanted = false;
		this.flight = new FlightState(); // для стрелочных приборов
		this.flick = 0;
		this.lastGear = 0;
		this.dashKey = '';

	}

	get car() {

		if ( this.kind === 'car' || this.kind === 'manual' ) return this.phys as CarPhysics;
		if ( this.kind === 'flycar' ) return ( this.phys as FlyCarPhysics ).car;
		return null;

	}

	place( pos: THREE.Vector3, yaw: number, airborne = false, speed = 0 ) {

		( this.phys as AeroPhysics ).place( pos, yaw, airborne, speed ); // машине и НЛО лишние аргументы не нужны
		if ( this.kind === 'heli' && airborne ) this.collective.value = 0.5;
		if ( this.kind === 'plane' ) {

			this.throttle.value = airborne ? 0.75 : 0;
			this.flaps.value = 0;
			this.throttle.update( 0 );
			this.flaps.update( 0 );

		}
		this.sync( 0 );

	}

	// Точки в мире
	worldPoint( local: THREE.Vector3, out: THREE.Vector3 ) {

		return out.copy( local ).applyMatrix4( this.group.matrixWorld );

	}

	enter() {

		this.occupied = true;
		this.prompt.visible = false;
		if ( this.kind === 'heli' ) ( this.phys as HeliPhysics ).engineOn = true;

	}

	exit() {

		this.occupied = false;
		for ( let s = 0; s < 2; s ++ ) this.releaseHand( s );
		if ( this.kind === 'heli' ) ( this.phys as HeliPhysics ).engineOn = false;
		this.ctl = {};

	}

	releaseHand( side: number ) {

		const c = this.held[ side ];
		if ( ! c ) return;
		c.release( side );
		this.held[ side ] = null;

	}

	// Хватаемся за ручки в кабине (только VR)
	updateGrabs( input: Input ) {

		for ( let s = 0; s < 2; s ++ ) {

			const h = input.hands[ s ];
			if ( ! h.connected ) {

				this.releaseHand( s );
				continue;

			}

			this.group.worldToLocal( _hand.copy( h.pos ) );
			if ( this.held[ s ] ) {

				if ( h.grip < 0.35 ) this.releaseHand( s );
				else this.held[ s ]!.drag( s, _hand );

			} else if ( h.gripDown ) {

				let best: GrabControl | null = null, bestD = GRAB.radius;
				for ( const c of this.controls ) {

					const d = c.distance( _hand );
					if ( d < bestD ) {

						bestD = d;
						best = c;

					}

				}

				if ( best ) {

					best.grab( s, _hand );
					this.held[ s ] = best;
					this.onGrab?.( s );

				}

			}

		}

	}

	// Кнопки в кабине нажимаем кончиком пальца (tips — мировые позиции кончиков указательных)
	updatePokes( tips: ( THREE.Vector3 | null )[], dt: number ) {

		for ( const b of this.buttons ) {

			let pressed = false;
			for ( const t of tips ) {

				if ( ! t ) continue;
				this.group.worldToLocal( _hand.copy( t ) );
				if ( b.poke( _hand, dt ) ) pressed = true;

			}

			if ( pressed ) this.onButton?.( b );

		}

	}

	toggleWings() {

		if ( this.kind !== 'flycar' ) return;
		this.wingsWanted = ! this.wingsWanted;
		this.onWings?.( this.wingsWanted );

	}

	// Собрать управление: руки на ручках (VR) → стики контроллеров → клавиатура.
	// keys — нажатые клавиши (на ПК), в шлеме — null
	readControls( input: Input, dt: number, keys: Set<string> | null ) {

		const key = ( c: string ) => ( keys?.has( c ) ? 1 : 0 );
		const axis = ( a: string, b: string ) => key( b ) - key( a );
		const L = input.hands[ 0 ], R = input.hands[ 1 ];
		const ctl = this.ctl;
		const p = this.phys;
		if ( this.car ) {

			const flying = this.kind === 'flycar' && ( p as FlyCarPhysics ).mode === 'fly';
			if ( this.kind === 'flycar' && ( keys ? input.xDown : input.aDown ) ) this.toggleWings(); // A в шлеме, F на ПК
			const steerFallback = keys ? ( flying ? 0 : axis( 'KeyA', 'KeyD' ) ) : input.move.x;
			// штурвал: к себе — нос вверх; без рук — левый стик (от себя — нос вниз)
			this.wheel.update( dt, steerFallback, keys ? 0 : ( flying ? - input.move.y : 0 ) );
			ctl.steer = this.wheel.value;
			ctl.brake = keys ? ( flying ? 0 : key( 'KeyS' ) ) : L.trigger;
			if ( this.kind === 'flycar' ) {

				// РУД держит газ сам: рукой, правым стиком (в шлеме) или Shift/C (на ПК). Курок/W — поверх.
				const rate = keys ? axis( 'KeyC', 'ShiftLeft' ) * 0.6 : ( this.throttle.held < 0 ? input.look.y * 0.6 : 0 );
				this.throttle.update( dt, rate );
				if ( ! flying && ctl.brake! > 0.3 && this.throttle.held < 0 ) this.throttle.value = 0; // тормоз сбрасывает круиз
				const pedal = keys ? key( 'KeyW' ) : R.trigger;
				ctl.throttle = Math.max( this.throttle.value, pedal );

			} else ctl.throttle = keys ? key( 'KeyW' ) : R.trigger;

			if ( this.kind === 'manual' ) {

				const stick = input.look.y;
				const flick = keys ? key( 'KeyE' ) - key( 'KeyQ' ) : Math.abs( stick ) > 0.7 ? Math.sign( stick ) : Math.abs( stick ) < 0.3 ? 0 : this.flick;
				if ( flick && flick !== this.flick && this.shifter.held < 0 ) this.shifter.shiftBy( flick );
				this.flick = flick;
				this.shifter.update( dt );
				const gear = this.shifter.gear;
				if ( gear !== this.lastGear && gear ) this.onShift?.( gear );
				this.lastGear = gear;
				ctl.gear = gear;

			}

			ctl.handbrake = keys ? ( ! flying && !! key( 'Space' ) ) : input.x;
			ctl.roll = keys && flying ? axis( 'KeyA', 'KeyD' ) : this.wheel.value;
			ctl.pitch = keys && flying ? axis( 'KeyS', 'KeyW' ) : - this.wheel.push;
			ctl.yaw = 0;
			if ( this.kind === 'flycar' ) ctl.wings = this.wingsWanted;

		} else if ( this.kind === 'heli' ) {

			this.cyclic.update( dt, keys ? axis( 'KeyA', 'KeyD' ) : input.look.x, keys ? axis( 'KeyS', 'KeyW' ) : input.look.y );
			if ( this.collective.held < 0 ) {

				// рычаг не держат: автомат держит вертикальную скорость (стик вверх — подъём, отпустил — висим)
				const up = keys ? axis( 'KeyC', 'Space' ) : input.move.y;
				const hold = ( p as HeliPhysics ).rotor > 0.3;
				const vyT = up * 6;
				const g = ( p as HeliPhysics ).c.maxThrust * Math.max( 0.3, ( p as HeliPhysics ).rotor * ( p as HeliPhysics ).rotor );
				let want = ( 1 + vyT * ( p as HeliPhysics ).c.inflowDamp / 9.81 ) / g + ( vyT - p.vel.y ) * 0.05;
				if ( ( p as HeliPhysics ).grounded && up < 0.1 ) want = 0.25;
				if ( ! hold ) want = 0;
				this.collective.value += ( THREE.MathUtils.clamp( want, 0, 1 ) - this.collective.value ) * Math.min( 1, dt * 4 );

			}

			this.collective.update( dt );
			ctl.cyclicX = this.cyclic.value.x;
			ctl.cyclicY = this.cyclic.value.y;
			ctl.collective = this.collective.value;
			ctl.pedals = keys ? axis( 'KeyQ', 'KeyE' ) : input.move.x;

		} else if ( this.kind === 'plane' ) {

			// Штурвал: рукой за рог, иначе правый стик (вперёд — от себя, нос вниз) или W/S, A/D на ПК
			if ( input.xDown ) this.cycleFlaps(); // X в шлеме, F на ПК
			this.yoke.update( dt, keys ? axis( 'KeyA', 'KeyD' ) : input.look.x, keys ? - axis( 'KeyS', 'KeyW' ) : - input.look.y );
			const rate = keys ? axis( 'KeyC', 'ShiftLeft' ) * 0.5 : ( this.throttle.held < 0 ? input.move.y * 0.5 : 0 );
			this.throttle.update( dt, rate );
			this.updateFlaps( dt );
			ctl.pitch = - this.yoke.push;
			ctl.roll = this.yoke.value;
			ctl.yaw = keys ? axis( 'KeyQ', 'KeyE' ) : input.move.x;
			ctl.throttle = this.throttle.value;
			ctl.flaps = this.flapValue();
			ctl.brake = keys ? key( 'Space' ) : Math.max( L.trigger, R.trigger );

		} else {

			// НЛО: правая ручка — скорость, левая — поворот и высота
			const grabbedStick = this.stick.held >= 0;
			this.stick.update( dt, keys ? axis( 'KeyA', 'KeyD' ) : ( grabbedStick ? 0 : input.move.x ), keys ? axis( 'KeyS', 'KeyW' ) : ( grabbedStick ? 0 : input.move.y ) );
			this.lever.update( dt, keys ? axis( 'KeyQ', 'KeyE' ) : input.look.x, keys ? axis( 'KeyC', 'Space' ) : input.look.y );
			ctl.x = this.stick.value.x;
			ctl.z = this.stick.value.y;
			ctl.y = this.lever.value.y;
			ctl.yaw = this.lever.value.x;
			ctl.boost = keys ? !! ( key( 'ShiftLeft' ) || key( 'ShiftRight' ) ) : input.a;

		}

	}

	// Закрылки самолёта: 0°, 10°, 20°, 30° — рычажок встаёт в ближайшую защёлку, когда отпустишь
	cycleFlaps() {

		const k = Math.round( this.flaps.value * 3 );
		this.flaps.value = ( ( k + 1 ) % 4 ) / 3;
		this.onFlaps?.( this.flapValue() );

	}

	updateFlaps( dt: number ) {

		if ( this.flaps.held < 0 ) {

			const target = Math.round( this.flaps.value * 3 ) / 3;
			if ( Math.abs( target - this.flaps.value ) > 1e-3 ) {

				this.flaps.value = target;
				this.onFlaps?.( target );

			}

		}

		this.flaps.update( dt );

	}

	flapValue() {

		return Math.round( this.flaps.value * 3 ) / 3;

	}

	// РУД с клавиатуры: Shift — прибавить, C/Ctrl — убавить
	keyThrottle( keys: Set<string>, dt: number ) {

		const d = ( keys.has( 'ShiftLeft' ) ? 1 : 0 ) - ( keys.has( 'KeyC' ) || keys.has( 'ControlLeft' ) ? 1 : 0 );
		this.kbThrottle = THREE.MathUtils.clamp( ( this.kbThrottle ?? 0.6 ) + d * 0.6 * dt, 0, 1 );
		return this.kbThrottle;

	}

	idleControls( dt: number ) {

		if ( this.car ) {

			this.ctl = { handbrake: true, brake: 0.3, wings: this.wingsWanted, throttle: 0 };
			this.wheel.update( dt, 0 );
			if ( this.kind === 'manual' ) {

				this.shifter.update( dt );
				this.ctl.gear = this.lastGear = this.shifter.gear;

			}

			if ( this.kind === 'flycar' ) {

				this.throttle.value = 0;
				this.throttle.update( dt );

			}

		} else if ( this.kind === 'heli' ) {

			this.ctl = { collective: this.collective.value };
			this.cyclic.update( dt );
			this.collective.update( dt );

		} else if ( this.kind === 'plane' ) {

			this.ctl = { throttle: 0, brake: 1, flaps: this.flapValue() };
			this.yoke.update( dt );
			this.throttle.value = 0;
			this.throttle.update( dt );

		} else {

			this.ctl = {};
			this.stick.update( dt );
			this.lever.update( dt );

		}

	}

	step( world: CollisionWorld, dt: number ) {

		this.phys.step( world, this.ctl, dt );

	}

	sync( dt: number ) {

		const p = this.phys;
		this.time += dt;
		this.group.position.copy( p.pos );
		this.group.quaternion.copy( p.quat );
		if ( this.car ) {

			const car = this.car;
			for ( const w of this.wheels ) {

				w.spin.rotation.x = - car.wheelSpin;
				if ( w.front ) w.node.rotation.y = - car.steer;

			}

			if ( this.kind === 'flycar' ) {

				// крылья выезжают из-под порогов, киль — из багажника, сопло — из бампера
				const e = ( p as FlyCarPhysics ).wings * ( p as FlyCarPhysics ).wings * ( 3 - 2 * ( p as FlyCarPhysics ).wings );
				for ( const w of this.flyWings ) {

					w.pivot.scale.set( Math.max( 1e-3, e ), 1, 1 );
					w.pivot.visible = e > 0.01;

				}

				this.fin.scale.y = Math.max( 1e-3, e );
				this.fin.visible = e > 0.01;
				this.nozzle.scale.z = Math.max( 1e-3, e );
				this.nozzle.visible = e > 0.01;
				const t = ( p as FlyCarPhysics ).mode === 'fly' ? ( p as FlyCarPhysics ).air.throttle : 0;
				this.flame.visible = t > 0.05;
				this.flame.scale.set( 1, 1, 0.4 + t + 0.15 * Math.sin( this.time * 40 ) );
				this.wingsButton.setLit( this.wingsWanted );

			}

		} else if ( this.kind === 'heli' ) {

			this.rotor.rotation.y = ( p as HeliPhysics ).rotorAngle;
			this.tailRotor.rotation.x = ( p as HeliPhysics ).rotorAngle * 4.3;
			this.disc.material.opacity = Math.max( 0, ( p as HeliPhysics ).rotor - 0.4 ) * 0.25;

		} else if ( this.kind === 'plane' ) {

			this.prop.rotation.z = ( p as AeroPhysics ).propAngle;
			this.propDisc.material.opacity = Math.min( 0.22, ( p as AeroPhysics ).rpm / 9000 );
			this.prop.visible = ( p as AeroPhysics ).rpm < 1600; // на оборотах видно только диск

		} else {

			const t = this.time;
			this.lights.forEach( ( m, i ) => m.scale.setScalar( 0.7 + 0.5 * ( 0.5 + 0.5 * Math.sin( t * 6 - i * 0.8 ) ) ) );
			this.glow.material.opacity = 0.6 + 0.3 * Math.sin( t * 3 );

		}

		// стрелочные приборы — каждый кадр (двигаются только стрелки)
		if ( ( this.gauges || this.cluster ) && this.occupied ) {

			const body = this.kind === 'flycar' ? ( p as FlyCarPhysics ).body : p;
			const rpm = this.kind === 'plane' ? ( p as AeroPhysics ).rpm : this.flying ? 900 + 5600 * ( p as FlyCarPhysics ).air.throttle : this.car?.rpm ?? 0;
			const state = this.flight.read( body, this.altM ?? 0, dt, rpm );
			this.gauges?.update( state );
			this.cluster?.update( state );
			if ( this.dash ) this.drawDash();

		}

		this.group.updateMatrixWorld( true );
		this.screenTimer -= dt;
		if ( this.screenTimer <= 0 && this.occupied ) {

			this.screenTimer = 0.1;
			this.drawScreen();

		}

	}

	get flying() {

		return this.kind === 'flycar' && ( this.phys as FlyCarPhysics ).mode === 'fly';

	}

	gearLabel() {

		const car = this.car;
		if ( ! car || this.flying ) return '–';
		if ( car.gear < 0 ) return 'R';
		if ( ! car.gear ) return 'N';
		return car.manual ? `${car.gear}` : 'D';

	}

	drawDash() {

		const car = this.car!;
		const blink = Math.floor( this.time * 4 ) % 2 === 0;
		const shift = car.manual && car.gear > 0 && car.gear < car.c.gears.length && car.rpm > car.c.redline - 400;
		const brake = !! this.ctl.handbrake;
		const key = `${this.gearLabel()}|${brake}|${shift}|${car.overRev && blink}`;
		if ( key === this.dashKey ) return;
		this.dashKey = key;
		const { ctx: c, canvas, tex } = this.dash;
		const W = canvas.width, H = canvas.height;
		c.fillStyle = '#0b0d10';
		c.fillRect( 0, 0, W, H );
		c.textAlign = 'center';
		c.textBaseline = 'middle';
		c.fillStyle = car.overRev && blink ? '#ff4a3a' : '#ffd36b';
		c.font = `bold ${Math.round( H * 0.5 )}px sans-serif`;
		c.fillText( this.gearLabel(), W / 2, H * 0.37 );
		if ( brake ) {

			c.fillStyle = '#ff4a3a';
			c.font = `bold ${Math.round( H * 0.16 )}px sans-serif`;
			c.fillText( '(P)', W * 0.3, H * 0.82 );

		}

		if ( shift ) {

			c.fillStyle = '#46e07a';
			c.beginPath();
			c.moveTo( W * 0.7, H * 0.72 );
			c.lineTo( W * 0.82, H * 0.9 );
			c.lineTo( W * 0.58, H * 0.9 );
			c.closePath();
			c.fill();

		}

		tex.needsUpdate = true;

	}

	rumble() {

		const p = this.phys;
		const car = this.car;
		if ( car && ! this.flying ) {

			let v = 0.05 + 0.1 * Math.min( 1.2, car.rpm / car.c.redline ) * ( 0.4 + 0.6 * ( this.ctl.throttle || 0 ) );
			if ( car.grounded ) {

				v += 0.06 * Math.min( 1, car.speed / 30 );
				const slide = Math.abs( car.vel.dot( _side.set( 1, 0, 0 ).applyQuaternion( car.quat ) ) );
				v += 0.2 * THREE.MathUtils.clamp( ( slide - 2.5 ) / 5, 0, 1 );

			}

			if ( car.revCut ) v += 0.2 * ( Math.floor( this.time / 0.06 ) % 2 );
			if ( car.overRev ) v += 0.5;
			if ( this.kind === 'flycar' ) {

				const w = ( p as FlyCarPhysics ).wings;
				if ( w > 0 && w < 1 ) v += 0.15;

			}

			return v;

		}

		if ( this.kind === 'plane' || this.kind === 'flycar' ) {

			const a = this.kind === 'plane' ? p as AeroPhysics : ( p as FlyCarPhysics ).air;
			let v = this.kind === 'plane' ? 0.04 + 0.12 * Math.min( 1, a.rpm / 2700 ) : 0.04 + 0.1 * a.throttle;
			if ( a.grounded ) v += 0.08 * Math.min( 1, a.speed / 30 );
			else if ( a.stall && a.speed > 5 ) v = Math.max( v, 0.55 * ( Math.floor( this.time * 16 ) % 2 ) );
			if ( this.kind === 'flycar' ) {

				const w = ( p as FlyCarPhysics ).wings;
				if ( w > 0 && w < 1 ) v += 0.15;

			}

			return v;

		}

		if ( this.kind === 'heli' ) {

			const h = p as HeliPhysics;
			return 0.04 + 0.14 * h.rotor * ( 0.7 + 0.3 * Math.abs( Math.sin( h.rotorAngle * 2 ) ) );

		}

		return 0.02 + ( this.ctl.boost ? 0.12 : 0 );

	}

	handRumble( side: number ) {

		const w = this.wheel || this.yoke;
		return w?.atStop( side ) ? 0.3 : 0;

	}

	altitude( world: CollisionWorld ) {

		const g = world.ground ? world.ground.at( this.phys.pos.x, this.phys.pos.z ) : 0;
		return this.phys.pos.y - g;

	}

	drawScreen() {

		const { ctx: c, canvas, tex } = this.screen;
		const W = canvas.width, H = canvas.height, p = this.phys;
		c.fillStyle = '#0b1016';
		c.fillRect( 0, 0, W, H );
		c.fillStyle = '#7fdcff';
		c.font = 'bold 30px sans-serif';
		c.textBaseline = 'top';
		c.fillText( this.label.toUpperCase(), 18, 12 );
		c.fillStyle = '#ffffff';
		c.font = 'bold 74px sans-serif';
		const kmh = Math.round( p.speed * 3.6 );
		const kw = c.measureText( `${kmh}` ).width;
		c.fillText( `${kmh}`, 18, 52 );
		c.font = '28px sans-serif';
		c.fillStyle = '#b8c4d0';
		c.fillText( 'км/ч', 26 + kw, 92 );
		const lines: string[] = [];
		const vario = `${p.vel.y >= 0 ? '+' : ''}${p.vel.y.toFixed( 1 )} м/с`;
		if ( this.kind === 'manual' ) {

			const car = p as CarPhysics;
			lines.push( `Передача ${this.gearLabel()} · ${Math.round( car.rpm / 100 ) * 100} об/мин` );
			if ( car.overRev ) lines.push( 'ПЕРЕКРУТ!' );
			else if ( this.ctl.handbrake ) lines.push( 'РУЧНИК' );
			else if ( ! car.gear ) lines.push( 'Включи передачу' );

		} else if ( this.kind === 'car' ) {

			lines.push( `Газ ${Math.round( ( this.ctl.throttle || 0 ) * 100 )}%` );
			if ( this.ctl.handbrake ) lines.push( 'РУЧНИК' );
			else if ( ( p as CarPhysics ).fwdSpeed < - 0.5 ) lines.push( 'ЗАДНИЙ ХОД' );

		} else if ( this.kind === 'flycar' ) {

			lines.push( ( p as FlyCarPhysics ).mode === 'fly' ? `ПОЛЁТ · РУД ${Math.round( this.throttle.value * 100 )}%` : ( p as FlyCarPhysics ).wings > 0.02 ? 'КРЫЛЬЯ…' : `ДОРОГА · круиз ${Math.round( this.throttle.value * 100 )}%` );
			lines.push( ( p as FlyCarPhysics ).mode === 'fly' && ( p as FlyCarPhysics ).air.stall ? 'СВАЛИВАНИЕ!' : `${Math.round( p.speed * 1.94384 )} узлов · ${vario}` );

		} else if ( this.kind === 'heli' ) {

			lines.push( `Шаг ${Math.round( this.collective.value * 100 )}%  Обороты ${Math.round( ( p as HeliPhysics ).rotor * 100 )}%` );
			lines.push( `Вариометр ${vario}` );

		} else if ( this.kind === 'plane' ) {

			lines.push( `РУД ${Math.round( ( p as AeroPhysics ).throttle * 100 )}% · закр. ${Math.round( this.flapValue() * 30 )}°` );
			lines.push( ( p as AeroPhysics ).stall ? 'СВАЛИВАНИЕ!' : `${Math.round( p.speed * 1.94384 )} уз · ${vario}` );

		} else {

			lines.push( this.ctl.boost ? 'ФОРСАЖ' : 'АНТИГРАВ' );
			lines.push( `Подъём ${vario}` );

		}

		c.font = '28px sans-serif';
		c.fillStyle = lines.some( ( l ) => l.includes( '!' ) ) ? '#ff6b5a' : '#ffd36b';
		lines.forEach( ( l, i ) => c.fillText( l, 250, 22 + i * 40, W - 260 ) );
		c.fillStyle = '#ffffff';
		c.font = 'bold 34px sans-serif';
		c.fillText( `↑ ${Math.round( this.altM ?? 0 )} м`, 250, H - 50 );
		tex.needsUpdate = true;

	}

}
