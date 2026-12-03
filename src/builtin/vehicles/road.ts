import * as THREE from 'three';
import { CFG, type Config } from '../../config.ts';
import { WheelControl } from '../../vehicles/controls.ts';
import { lam, GLASS, DARK, TRIM, SEAT, TYRE, box, strut, seat, makeScreen } from '../../vehicles/parts.ts';
import { makePanel } from '../../vehicles/instruments.ts';
import { Vehicle, type VehicleParts, type VehiclePhysics, type Spot, type EngineState } from '../../vehicles/vehicles.ts';
import type { VehicleControls } from '../../vehicles/physics.ts';
import type { Input } from '../../physics/input.ts';

// Колесо машины: узел (поворачивается у передних) и обод (крутится)
export interface CarWheel { node: THREE.Group; spin: THREE.Group; front: boolean }

const _side = new THREE.Vector3();

const CAR_COLORS = [
	0x2f6fb3, 0xc9ccd1, 0xb33a2f, 0x2f8f5a, 0xe0b23a, 0x6a4fa3, 0xf2f2f0, 0x1b1c1f,
	0x5a5e66, 0x1f3a6b, 0x7a1f2b, 0x6b7440, 0xe0702a, 0x1f8a8a, 0xcbb592, 0x7fb6dc,
];
let lastPaint = - 1;

export function randomPaint() {

	let i = lastPaint;
	while ( i === lastPaint ) i = Math.floor( Math.random() * CAR_COLORS.length );
	lastPaint = i;
	const color = new THREE.Color( CAR_COLORS[ i ] ).offsetHSL( ( Math.random() - 0.5 ) * 0.03, ( Math.random() - 0.5 ) * 0.1, ( Math.random() - 0.5 ) * 0.08 );
	return lam( color.getHex() );

}

// Кузов хэтчбека с салоном (общий для обычной и летающей машины).
// travel — ход руля на себя/от себя (штурвал): только у летающей машины, у обычной руль только крутится.
export function carBody( g: THREE.Group, paint: THREE.Material, { travel = 0 } = {} ) {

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

export type RoadParts = VehicleParts & { wheels: CarWheel[]; wheel: WheelControl };

export class RoadVehicle extends Vehicle {

	wheels: CarWheel[];
	wheel: WheelControl;
	dashKey: string;

	constructor( phys: VehiclePhysics, parts: RoadParts, cfg: Config = CFG ) {

		super( phys, parts, cfg );
		this.wheels = parts.wheels;
		this.wheel = parts.wheel;
		this.dashKey = '';
		this.horn = 'a';
		this.reach = 0;
		this.spawnDist = 4.5;
		this.groundFirst = true;

	}

	override restHeight( spot: Spot ) {

		return { y: spot.top + this.cfg.car.rideHeight + 0.15, airborne: false };

	}

	override readControls( input: Input, dt: number, keys: Set<string> | null ) {

		const key = ( c: string ) => ( keys?.has( c ) ? 1 : 0 );
		const axis = ( a: string, b: string ) => key( b ) - key( a );
		const L = input.hands[ 0 ];
		const ctl = this.ctl;
		const flying = this.flying;
		const steerFallback = keys ? ( flying ? 0 : axis( 'KeyA', 'KeyD' ) ) : input.move.x;
		// штурвал: к себе — нос вверх; без рук — левый стик (от себя — нос вниз)
		this.wheel.update( dt, steerFallback, keys ? 0 : ( flying ? - input.move.y : 0 ) );
		ctl.steer = this.wheel.value;
		ctl.brake = keys ? ( flying ? 0 : key( 'KeyS' ) ) : L.trigger;
		this.pedals( ctl, input, dt, keys, flying );
		this.gearbox( ctl, input, dt, keys );
		ctl.handbrake = keys ? ( ! flying && !! key( 'Space' ) ) : input.x;
		ctl.roll = keys && flying ? axis( 'KeyA', 'KeyD' ) : this.wheel.value;
		ctl.pitch = keys && flying ? axis( 'KeyS', 'KeyW' ) : - this.wheel.push;
		ctl.yaw = 0;

	}

	pedals( ctl: VehicleControls, input: Input, _dt: number, keys: Set<string> | null, _flying: boolean ) {

		ctl.throttle = keys ? ( keys.has( 'KeyW' ) ? 1 : 0 ) : input.hands[ 1 ].trigger;

	}

	gearbox( _ctl: VehicleControls, _input: Input, _dt: number, _keys: Set<string> | null ) {}

	override idleControls( dt: number ) {

		this.ctl = { handbrake: true, brake: 0.3, throttle: 0 };
		this.wheel.update( dt, 0 );

	}

	override animate( _dt: number ) {

		const car = this.car!;
		for ( const w of this.wheels ) {

			w.spin.rotation.x = - car.wheelSpin;
			if ( w.front ) w.node.rotation.y = - car.steer;

		}

	}

	gearLabel() {

		const car = this.car;
		if ( ! car || this.flying ) return '–';
		if ( car.gear < 0 ) return 'R';
		if ( ! car.gear ) return 'N';
		return car.manual ? `${car.gear}` : 'D';

	}

	override drawDash() {

		const car = this.car!;
		const blink = Math.floor( this.time * 4 ) % 2 === 0;
		const shift = car.manual && car.gear > 0 && car.gear < car.c.gears.length && car.rpm > car.c.redline - 400;
		const brake = !! this.ctl.handbrake;
		const key = `${this.gearLabel()}|${brake}|${shift}|${car.overRev && blink}`;
		if ( key === this.dashKey ) return;
		this.dashKey = key;
		const { ctx: c, canvas, tex } = this.dash!;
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

	override rumble() {

		const car = this.car!;
		let v = 0.05 + 0.1 * Math.min( 1.2, car.rpm / car.c.redline ) * ( 0.4 + 0.6 * ( this.ctl.throttle || 0 ) );
		if ( car.grounded ) {

			v += 0.06 * Math.min( 1, car.speed / 30 );
			const slide = Math.abs( car.vel.dot( _side.set( 1, 0, 0 ).applyQuaternion( car.quat ) ) );
			v += 0.2 * THREE.MathUtils.clamp( ( slide - 2.5 ) / 5, 0, 1 );

		}

		if ( car.revCut ) v += 0.2 * ( Math.floor( this.time / 0.06 ) % 2 );
		if ( car.overRev ) v += 0.5;
		return v;

	}

	override handRumble( side: number ) {

		return this.wheel.atStop( side ) ? 0.3 : 0;

	}

	override engine(): EngineState {

		const car = this.car!;
		return { sound: 'car', rpm: Math.min( 1.25, car.rpm / car.c.redline ), load: this.ctl.throttle || 0 };

	}

	override treeRadius() {

		return 1.3;

	}

}
