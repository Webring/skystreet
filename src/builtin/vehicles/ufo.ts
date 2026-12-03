import * as THREE from 'three';
import { CFG, type Config } from '../../config.ts';
import { UfoPhysics } from '../../vehicles/physics.ts';
import { StickControl } from '../../vehicles/controls.ts';
import { lam, GLASS, TRIM, box, seat, makeScreen } from '../../vehicles/parts.ts';
import { Vehicle, type EngineState } from '../../vehicles/vehicles.ts';
import type { Input } from '../../physics/input.ts';
import type { VehicleDef } from '../../content/types.ts';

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

export class UfoVehicle extends Vehicle {

	lights: THREE.Mesh[];
	glow: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
	stick: StickControl;
	lever: StickControl;

	constructor( cfg: Config = CFG ) {

		const parts = buildUfo();
		super( new UfoPhysics( cfg ), parts, cfg );
		this.lights = parts.lights;
		this.glow = parts.glow;
		this.stick = parts.stick;
		this.lever = parts.lever;

	}

	override readControls( input: Input, dt: number, keys: Set<string> | null ) {

		const key = ( c: string ) => ( keys?.has( c ) ? 1 : 0 );
		const axis = ( a: string, b: string ) => key( b ) - key( a );
		const ctl = this.ctl;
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

	override idleControls( dt: number ) {

		this.ctl = {};
		this.stick.update( dt );
		this.lever.update( dt );

	}

	override animate( _dt: number ) {

		const t = this.time;
		this.lights.forEach( ( m, i ) => m.scale.setScalar( 0.7 + 0.5 * ( 0.5 + 0.5 * Math.sin( t * 6 - i * 0.8 ) ) ) );
		this.glow.material.opacity = 0.6 + 0.3 * Math.sin( t * 3 );

	}

	override rumble() {

		return 0.02 + ( this.ctl.boost ? 0.12 : 0 );

	}

	override engine(): EngineState {

		return { sound: 'ufo', rpm: Math.min( 1, this.phys.speed / 60 ), load: this.ctl.boost ? 1 : 0.3 };

	}

	override treeRadius() {

		return 3.4;

	}

	override screenLines( vario: string ) {

		return [ this.ctl.boost ? 'ФОРСАЖ' : 'АНТИГРАВ', `Подъём ${vario}` ];

	}

}

export const ufoVehicle: VehicleDef = {
	id: 'ufo',
	label: 'НЛО',
	icon: 'public',
	hints: {
		vr: 'Правая ручка — куда лететь · левая ручка: влево/вправо — поворот, от себя/к себе — вверх/вниз · A — форсаж',
		pc: 'W/S/A/D — лететь · Пробел/C — вверх/вниз · Q/E — поворот · Shift — форсаж · R — выйти',
	},
	create: ( cfg ) => new UfoVehicle( cfg ),
};
