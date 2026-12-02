import * as THREE from 'three';
import { lam, GLASS, DARK, TRIM, TYRE, box, strut, seat, makeScreen, loft, planform, profile } from './parts.ts';
import { LinearLever, WheelControl } from './controls.ts';
import { makePanel } from './instruments.ts';

// Лёгкий четырёхместный верхнеплан по образцу Cessna 172: крыло на подкосах, неубирающееся шасси
// с обтекателями, стреловидный киль. В кабине: штурвал, РУД-тяга «от себя — газ», рычажок закрылков,
// «шестёрка» стрелочных приборов и тахометр.
// Начало координат — центр масс; земля под колёсами на y = −1.35; глаза пилота (левое кресло) — seatEye.

const V = ( x: number, y: number, z: number ) => new THREE.Vector3( x, y, z );
const CONSOLE_FACE = - 0.42; // задний торец пульта (z)
const THROTTLE_X = 0.0, THROTTLE_Y = 0.01, MIX_X = 0.058, FLAP_X = 0.118;
const YOKE_Y = - 0.03; // колонки штурвалов — под нижним рядом приборов

export function buildPlane() {

	const g = new THREE.Group();
	const white = lam( 0xf3f4f6 ), blue = lam( 0x22407a ), gold = lam( 0xc89b3c ), grey = lam( 0x3b3e44 ), interior = lam( 0x8c8a84 );

	// --- Капот и кок винта
	g.add( loft( [
		{ z: - 2.36, cy: - 0.12, hw: 0.2, hh: 0.2 },
		{ z: - 2.28, cy: - 0.12, hw: 0.36, hh: 0.33 },
		{ z: - 2.0, cy: - 0.1, hw: 0.46, hh: 0.41 },
		{ z: - 1.6, cy: - 0.1, hw: 0.53, hh: 0.46 },
		{ z: - 1.24, cy: - 0.1, hw: 0.56, hh: 0.48 },
	], white, { capEnd: false } ) );
	const spinner = new THREE.Mesh( new THREE.ConeGeometry( 0.17, 0.26, 16 ).rotateX( - Math.PI / 2 ), white );
	spinner.position.set( 0, - 0.12, - 2.49 );
	g.add( spinner );
	const prop = new THREE.Group();
	prop.position.set( 0, - 0.12, - 2.42 );
	for ( const s of [ - 1, 1 ] ) {

		const blade = box( prop, 0.09, 0.92, 0.025, DARK, 0, s * 0.5, 0 );
		blade.rotation.y = s * 0.25;
		box( prop, 0.09, 0.08, 0.026, lam( 0xe0e0e0 ), 0, s * 0.92, 0.001 ); // светлые законцовки

	}

	g.add( prop );
	const propDisc = new THREE.Mesh( new THREE.CircleGeometry( 0.96, 28 ), new THREE.MeshBasicMaterial( { color: 0x333333, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide } ) );
	propDisc.position.copy( prop.position );
	g.add( propDisc );

	// --- Кабина: пол, борта до окон, стойки, стёкла
	box( g, 1.12, 0.12, 2.25, white, 0, - 0.6, - 0.12, 0.04 );
	for ( const s of [ - 1, 1 ] ) {

		box( g, 0.04, 0.62, 2.25, white, s * 0.56, - 0.28, - 0.12 ); // двери снаружи
		box( g, 0.02, 0.58, 2.2, interior, s * 0.53, - 0.28, - 0.12 ); // обшивка внутри
		box( g, 0.045, 0.06, 2.26, blue, s * 0.562, - 0.08, - 0.12 ); // полоса
		box( g, 0.046, 0.025, 2.26, gold, s * 0.563, - 0.13, - 0.12 );
		strut( g, V( s * 0.53, 0.34, - 1.22 ), V( s * 0.5, 0.62, - 0.74 ), 0.03, white ); // передняя стойка
		strut( g, V( s * 0.55, 0.02, 0.18 ), V( s * 0.55, 0.62, 0.18 ), 0.03, white ); // средняя
		strut( g, V( s * 0.55, 0.02, 0.98 ), V( s * 0.5, 0.62, 0.92 ), 0.035, white ); // задняя
		box( g, 0.04, 0.05, 2.25, white, s * 0.555, 0.03, - 0.12 ); // подоконник
		const sw = new THREE.Mesh( new THREE.PlaneGeometry( 1.7, 0.6 ), GLASS );
		sw.position.set( s * 0.556, 0.32, 0.1 );
		sw.rotation.y = Math.PI / 2;
		g.add( sw );

	}

	const ws = new THREE.Mesh( new THREE.PlaneGeometry( 1.04, 0.56 ), GLASS );
	ws.position.set( 0, 0.49, - 0.98 );
	ws.rotation.x = 1.1;
	g.add( ws );
	box( g, 1.12, 0.55, 0.04, interior, 0, - 0.28, 1.0 ); // задняя переборка
	const rw = new THREE.Mesh( new THREE.PlaneGeometry( 0.9, 0.5 ), GLASS );
	rw.position.set( 0, 0.34, 1.05 );
	rw.rotation.x = - 0.25;
	g.add( rw );
	box( g, 1.12, 0.94, 0.04, grey, 0, - 0.12, - 1.24 ); // моторный щит (за приборкой)

	// --- Хвост
	g.add( loft( [
		{ z: 0.98, cy: 0.0, hw: 0.56, hh: 0.62 },
		{ z: 2.0, cy: 0.1, hw: 0.43, hh: 0.44 },
		{ z: 3.4, cy: 0.2, hw: 0.25, hh: 0.27 },
		{ z: 4.6, cy: 0.25, hw: 0.11, hh: 0.14 },
		{ z: 4.98, cy: 0.26, hw: 0.05, hh: 0.07 },
	], white, { capStart: false } ) );
	for ( const s of [ - 1, 1 ] ) {

		// полоса продолжается по хвосту
		const st = new THREE.Mesh( new THREE.PlaneGeometry( 3.3, 0.07 ), blue );
		st.position.set( s * 0.37, - 0.02, 2.55 );
		st.rotation.y = s * ( Math.PI / 2 - 0.1 );
		st.rotation.z = s * 0.06;
		g.add( st );

	}

	g.add( planform( [ [ - 1.7, 4.25 ], [ 1.7, 4.25 ], [ 1.7, 4.95 ], [ - 1.7, 4.95 ] ], 0.06, 0.2, white ) ); // стабилизатор
	g.add( planform( [ [ - 1.7, 4.95 ], [ 1.7, 4.95 ], [ 1.68, 5.18 ], [ - 1.68, 5.18 ] ], 0.05, 0.205, blue ) ); // руль высоты
	g.add( profile( [ [ 3.75, 0.36 ], [ 4.95, 0.36 ], [ 5.05, 1.58 ], [ 4.6, 1.58 ] ], 0.06, white ) ); // киль, стреловидный
	g.add( profile( [ [ 4.95, 0.36 ], [ 5.25, 0.42 ], [ 5.22, 1.5 ], [ 5.05, 1.58 ] ], 0.05, blue ) ); // руль направления

	// --- Крыло на подкосах (размах 11 м)
	g.add( planform( [ [ - 5.5, - 0.5 ], [ 5.5, - 0.5 ], [ 5.5, 0.6 ], [ 2.6, 1.05 ], [ - 2.6, 1.05 ], [ - 5.5, 0.6 ] ], 0.14, 0.62, white ) );
	for ( const s of [ - 1, 1 ] ) {

		box( g, 0.05, 0.15, 1.12, blue, s * 5.52, 0.69, 0.05 ); // законцовки
		strut( g, V( s * 0.56, - 0.45, - 0.08 ), V( s * 2.65, 0.62, - 0.02 ), 0.035, white );
		const light = new THREE.Mesh( new THREE.SphereGeometry( 0.05, 8, 6 ), new THREE.MeshBasicMaterial( { color: s < 0 ? 0xff3030 : 0x30ff60 } ) );
		light.position.set( s * 5.55, 0.69, - 0.45 );
		g.add( light );

	}

	// --- Шасси: рессорные стойки, колёса в обтекателях, носовая стойка
	const pantGeo = new THREE.SphereGeometry( 1, 14, 10 );
	const wheel = ( x: number, z: number ) => {

		const w = new THREE.Mesh( new THREE.CylinderGeometry( 0.25, 0.25, 0.13, 16 ).rotateZ( Math.PI / 2 ), TYRE );
		w.position.set( x, - 1.1, z );
		g.add( w );
		const pant = new THREE.Mesh( pantGeo, white );
		pant.scale.set( 0.13, 0.22, 0.5 );
		pant.position.set( x, - 1.02, z - 0.04 );
		g.add( pant );

	};

	for ( const s of [ - 1, 1 ] ) {

		strut( g, V( s * 0.45, - 0.6, 0.48 ), V( s * 1.2, - 1.08, 0.5 ), 0.035, TRIM );
		wheel( s * 1.25, 0.5 );

	}

	strut( g, V( 0, - 0.5, - 1.72 ), V( 0, - 1.05, - 1.8 ), 0.04, TRIM );
	wheel( 0, - 1.8 );

	// --- Салон: кресла, приборная доска, козырёк, пульт между креслами, педали
	seat( g, - 0.27, - 0.32, 0.25, 0.46 );
	seat( g, 0.27, - 0.32, 0.25, 0.46 );
	box( g, 1.0, 0.12, 0.48, lam( 0x3b3631 ), 0, - 0.3, 0.82, 0.04 ); // задний диван
	const panel = box( g, 1.06, 0.48, 0.06, grey, 0, 0.12, - 0.74, 0.02 );
	panel.rotation.x = - 0.06;
	box( g, 1.08, 0.04, 0.2, DARK, 0, 0.37, - 0.67, 0.015 ); // козырёк
	// Пульт по центру: выступ нижней части приборки к пилоту (дотянуться сидя). На его заднем торце —
	// РУД-тяга, красная ручка смеси и рычажок закрылков в прорези; от пульта до пола — стойка.
	const CON = { x: 0.04, w: 0.22, y: - 0.01, h: 0.17, z0: - 0.71, z1: CONSOLE_FACE };
	box( g, CON.w, CON.h, CON.z1 - CON.z0, grey, CON.x, CON.y, ( CON.z0 + CON.z1 ) / 2, 0.015 );
	box( g, CON.w - 0.04, 0.5, 0.2, grey, CON.x, - 0.33, - 0.6, 0.02 ); // стойка до пола
	const faceZ = CON.z1 + 0.001;
	const slot = box( g, 0.012, 0.13, 0.004, DARK, FLAP_X, - 0.01, faceZ ); // прорезь закрылков
	slot.renderOrder = 1;
	for ( let k = 0; k < 4; k ++ ) box( g, 0.014, 0.003, 0.004, lam( 0xe8e8e8 ), FLAP_X + 0.016, 0.05 - k * 0.04, faceZ ); // риски 0–10–20–30°
	box( g, 0.06, 0.06, 0.004, DARK, THROTTLE_X, THROTTLE_Y, faceZ ); // фланец тяги
	const mixRod = new THREE.Mesh( new THREE.CylinderGeometry( 0.005, 0.005, 0.03, 8 ).rotateX( Math.PI / 2 ), TRIM );
	mixRod.position.set( MIX_X, THROTTLE_Y, CON.z1 + 0.015 );
	g.add( mixRod );
	const mixture = new THREE.Mesh( new THREE.CylinderGeometry( 0.017, 0.015, 0.022, 12 ).rotateX( Math.PI / 2 ), lam( 0xc0261e ) );
	mixture.position.set( MIX_X, THROTTLE_Y, CON.z1 + 0.035 );
	g.add( mixture );
	// втулки, из которых выходят колонки штурвалов
	for ( const x of [ - 0.27, 0.27 ] ) {

		const col = new THREE.Mesh( new THREE.CylinderGeometry( 0.03, 0.034, 0.03, 14 ).rotateX( Math.PI / 2 ), DARK );
		col.position.set( x, YOKE_Y, - 0.7 );
		g.add( col );

	}

	for ( const x of [ - 0.37, - 0.17, 0.17, 0.37 ] ) {

		const pedal = box( g, 0.08, 0.16, 0.025, DARK, x, - 0.46, - 0.92 );
		pedal.rotation.x = 0.5;

	}

	// Приборы — перед левым креслом
	const gauges = makePanel( [
		{ type: 'asi', x: - 0.115, y: 0.058 },
		{ type: 'attitude', x: 0, y: 0.058 },
		{ type: 'altimeter', x: 0.115, y: 0.058 },
		{ type: 'turn', x: - 0.115, y: - 0.058 },
		{ type: 'heading', x: 0, y: - 0.058 },
		{ type: 'vsi', x: 0.115, y: - 0.058 },
		{ type: 'tach', x: 0.232, y: 0.058, r: 0.043 },
	], { r: 0.051 } );
	gauges.node.position.set( - 0.27, 0.15, - 0.705 );
	gauges.node.rotation.x = - 0.06;
	g.add( gauges.node );
	const screen = makeScreen( 0.26, 0.1 );
	screen.mesh.position.set( 0.27, 0.12, - 0.703 );
	screen.mesh.rotation.x = - 0.06;
	g.add( screen.mesh );

	// Органы управления: штурвал на колонке под приборами (не закрывает их), РУД-тяга «от себя — газ»
	// из торца пульта, закрылки — рычажок в прорези: вверху 0°, внизу 30°
	const yoke = new WheelControl( { center: V( - 0.27, YOKE_Y, - 0.32 ), tilt: 0, radius: 0.16, maxAngle: 1.4, style: 'yoke', column: 0.4, travel: 0.08, color: 0x2a2a2e } );
	const throttle = new LinearLever( { start: V( THROTTLE_X, THROTTLE_Y, CONSOLE_FACE + 0.15 ), end: V( THROTTLE_X, THROTTLE_Y, CONSOLE_FACE + 0.03 ), hinge: V( THROTTLE_X, THROTTLE_Y, CONSOLE_FACE ), color: 0x111111, knob: 'push' } );
	const flaps = new LinearLever( { start: V( FLAP_X, 0.05, CONSOLE_FACE + 0.04 ), end: V( FLAP_X, - 0.07, CONSOLE_FACE + 0.04 ), hinge: V( FLAP_X, - 0.01, CONSOLE_FACE - 0.08 ), color: 0xe8e8e8, knob: 'flap' } );
	// штурвал правого кресла — копия, ходит вместе с левым
	yoke.twin = new WheelControl( { center: V( 0.27, YOKE_Y, - 0.32 ), tilt: 0, radius: 0.16, style: 'yoke', column: 0.4, color: 0x2a2a2e } );
	g.add( yoke.node, yoke.twin.node, throttle.node, flaps.node );

	return {
		group: g, prop, propDisc, yoke, throttle, flaps, screen, gauges, controls: [ yoke, throttle, flaps ],
		seatEye: V( - 0.27, 0.45, 0.12 ),
		exitPoint: V( - 2.0, - 1.0, 0.3 ),
		entry: V( - 0.9, - 0.9, 0.2 ),
		labelY: 2.4,
	};

}
