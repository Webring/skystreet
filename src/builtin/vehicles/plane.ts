import * as THREE from 'three';
import { CFG, type Config } from '../../config.ts';
import { AeroPhysics } from '../../vehicles/physics.ts';
import type { LinearLever, WheelControl } from '../../vehicles/controls.ts';
import { buildPlane } from '../../vehicles/planeModel.ts';
import { Vehicle, type EngineState } from '../../vehicles/vehicles.ts';
import type { VehicleManager } from '../../vehicles/manager.ts';
import type { Input } from '../../physics/input.ts';
import type { Runway } from '../../world/world.ts';
import type { VehicleDef } from '../../content/types.ts';

const _down = new THREE.Vector3( 0, - 1, 0 );
const _o = new THREE.Vector3();

export class PlaneVehicle extends Vehicle {

	prop: THREE.Group;
	propDisc: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
	yoke: WheelControl;
	throttle: LinearLever;
	flaps: LinearLever;

	constructor( cfg: Config = CFG ) {

		const parts = buildPlane();
		super( new AeroPhysics( cfg ), parts, cfg );
		this.prop = parts.prop;
		this.propDisc = parts.propDisc;
		this.yoke = parts.yoke;
		this.throttle = parts.throttle;
		this.flaps = parts.flaps;
		this.spawnDist = 30;

	}

	get ap() {

		return this.phys as AeroPhysics;

	}

	override placed( airborne: boolean ) {

		this.throttle.value = airborne ? 0.75 : 0;
		this.flaps.value = 0;
		this.throttle.update( 0 );
		this.flaps.update( 0 );

	}

	override enterBanner( hint: string ): [ string, string, number ] {

		if ( this.runway ) return [ `${this.label}: впереди ${Math.round( this.runway )} м прямой`, 'РУД (чёрная тяга) от себя до упора · на 50 узлах штурвал плавно на себя · закрылки 10° — X', 7 ];
		return super.enterBanner( hint );

	}

	override readControls( input: Input, dt: number, keys: Set<string> | null ) {

		const key = ( c: string ) => ( keys?.has( c ) ? 1 : 0 );
		const axis = ( a: string, b: string ) => key( b ) - key( a );
		const L = input.hands[ 0 ], R = input.hands[ 1 ];
		const ctl = this.ctl;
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

	}

	flapsMoved( f: number ) {

		this.fx?.banner( `Закрылки ${Math.round( f * 30 )}°`, f ? 'Взлёт — 10°, посадка — 20–30°' : 'Убраны', 1.5 );
		this.fx?.click( 500, 0.12, 0.25 );
		this.fx?.both( 0.2 );

	}

	// Закрылки самолёта: 0°, 10°, 20°, 30° — рычажок встаёт в ближайшую защёлку, когда отпустишь
	cycleFlaps() {

		const k = Math.round( this.flaps.value * 3 );
		this.flaps.value = ( ( k + 1 ) % 4 ) / 3;
		this.flapsMoved( this.flapValue() );

	}

	updateFlaps( dt: number ) {

		if ( this.flaps.held < 0 ) {

			const target = Math.round( this.flaps.value * 3 ) / 3;
			if ( Math.abs( target - this.flaps.value ) > 1e-3 ) {

				this.flaps.value = target;
				this.flapsMoved( target );

			}

		}

		this.flaps.update( dt );

	}

	flapValue() {

		return Math.round( this.flaps.value * 3 ) / 3;

	}

	override idleControls( dt: number ) {

		this.ctl = { throttle: 0, brake: 1, flaps: this.flapValue() };
		this.yoke.update( dt );
		this.throttle.value = 0;
		this.throttle.update( dt );

	}

	override animate( _dt: number ) {

		const p = this.ap;
		this.prop.rotation.z = p.propAngle;
		this.propDisc.material.opacity = Math.min( 0.22, p.rpm / 9000 );
		this.prop.visible = p.rpm < 1600; // на оборотах видно только диск

	}

	override gaugeRpm() {

		return this.ap.rpm;

	}

	override rumble() {

		const a = this.ap;
		let v = 0.04 + 0.12 * Math.min( 1, a.rpm / 2700 );
		if ( a.grounded ) v += 0.08 * Math.min( 1, a.speed / 30 );
		else if ( a.stall && a.speed > 5 ) v = Math.max( v, 0.55 * ( Math.floor( this.time * 16 ) % 2 ) );
		return v;

	}

	override handRumble( side: number ) {

		return this.yoke.atStop( side ) ? 0.3 : 0;

	}

	override engine(): EngineState {

		return { sound: 'plane', rpm: this.ap.rpm / 2750, load: this.ctl.throttle || 0 };

	}

	override treeRadius() {

		return 5;

	}

	override screenLines( vario: string ) {

		const p = this.ap;
		return [
			`РУД ${Math.round( p.throttle * 100 )}% · закр. ${Math.round( this.flapValue() * 30 )}°`,
			p.stall ? 'СВАЛИВАНИЕ!' : `${Math.round( p.speed * 1.94384 )} уз · ${vario}`,
		];

	}

}

// Самолёт появляется в воздухе с разгоном: взлетать с улиц тесно (но сесть и взлететь можно)
function placeInAir( m: VehicleManager, v: Vehicle, feet: THREE.Vector3, yaw: number ) {

	const fx = - Math.sin( yaw ), fz = - Math.cos( yaw );
	const x = feet.x + fx * v.spawnDist, z = feet.z + fz * v.spawnDist;
	_o.set( x, feet.y + 3000, z );
	const hit = m.world.raycast( _o, _down, 6000 );
	const top = hit ? hit.point.y : feet.y;
	const ground = m.world.ground ? m.world.ground.at( x, z ) : 0;
	let y = Math.max( top + 60, feet.y + 40, ground + 120 );
	if ( m.world.bounds?.maxY ) y = Math.min( y, m.world.bounds.maxY - 50 );
	v.place( new THREE.Vector3( x, y, z ), yaw, true, 40 );

}

// Самолёт стоит в начале свободной прямой, носом вдоль неё
function placeOnRunway( m: VehicleManager, v: Vehicle, rw: Runway & { len: number } ) {

	const g = m.world.ground ? m.world.ground.at( rw.x, rw.z ) : 0;
	const yaw = Math.atan2( - rw.dx, - rw.dz );
	v.place( new THREE.Vector3( rw.x, g + m.cfg.plane.gearH + 0.05, rw.z ), yaw, false );
	v.runway = rw.len;
	v.sync( 0 );

}

export const planeVehicle: VehicleDef = {
	id: 'plane',
	label: 'Самолёт',
	icon: 'flight_takeoff',
	hints: {
		vr: 'Штурвал (хват за рог): на себя — нос вверх, поворот — крен · РУД — чёрная тяга на пульте, от себя — газ · закрылки — белый рычажок или X · левый стик: вперёд — газ, вбок — педали · курки — тормоз',
		pc: 'Shift/C — РУД · S/W — штурвал на себя/от себя · A/D — крен · Q/E — педали · F — закрылки · Пробел — тормоз · R — выйти',
	},
	spawns: [
		{ id: 'plane', label: 'Самолёт: взлёт', icon: 'flight_takeoff' },
		{ id: 'plane-air', label: 'Самолёт: в небе', icon: 'flight' },
	],
	create: ( cfg ) => new PlaneVehicle( cfg ),
	spawn( m, v, feet, yaw, variant ) {

		const rw = variant === 'plane-air' ? null : m.findRunway( feet );
		if ( rw ) placeOnRunway( m, v, rw );
		else placeInAir( m, v, feet, yaw );

	},
};
