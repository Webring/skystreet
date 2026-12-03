import * as THREE from 'three';
import { CFG, type Config } from '../../config.ts';
import { HeliPhysics } from '../../vehicles/physics.ts';
import { StickControl, LinearLever } from '../../vehicles/controls.ts';
import { lam, GLASS, DARK, TRIM, box, strut, seat, makeScreen } from '../../vehicles/parts.ts';
import { Vehicle, type Spot, type EngineState } from '../../vehicles/vehicles.ts';
import type { Input } from '../../physics/input.ts';
import type { VehicleDef } from '../../content/types.ts';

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

export class HeliVehicle extends Vehicle {

	rotor: THREE.Group;
	disc: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
	tailRotor: THREE.Group;
	cyclic: StickControl;
	collective: LinearLever;

	constructor( cfg: Config = CFG ) {

		const parts = buildHeli();
		super( new HeliPhysics( cfg ), parts, cfg );
		this.rotor = parts.rotor;
		this.disc = parts.disc;
		this.tailRotor = parts.tailRotor;
		this.cyclic = parts.cyclic;
		this.collective = parts.collective;

	}

	get hp() {

		return this.phys as HeliPhysics;

	}

	override placed( airborne: boolean ) {

		if ( airborne ) this.collective.value = 0.5;

	}

	override restHeight( spot: Spot, drop: number, feet: THREE.Vector3 ) {

		if ( drop < 4 ) return { y: spot.top + this.cfg.heli.skidHeight + 0.05, airborne: false };
		// стоим на крыше или в воздухе — вертолёт висит рядом на нашей высоте
		return { y: feet.y + 1.5, airborne: true };

	}

	override entered() {

		this.hp.engineOn = true;

	}

	override exited() {

		this.hp.engineOn = false;

	}

	override readControls( input: Input, dt: number, keys: Set<string> | null ) {

		const key = ( c: string ) => ( keys?.has( c ) ? 1 : 0 );
		const axis = ( a: string, b: string ) => key( b ) - key( a );
		const ctl = this.ctl;
		const p = this.hp;
		this.cyclic.update( dt, keys ? axis( 'KeyA', 'KeyD' ) : input.look.x, keys ? axis( 'KeyS', 'KeyW' ) : input.look.y );
		if ( this.collective.held < 0 ) {

			// рычаг не держат: автомат держит вертикальную скорость (стик вверх — подъём, отпустил — висим)
			const up = keys ? axis( 'KeyC', 'Space' ) : input.move.y;
			const hold = p.rotor > 0.3;
			const vyT = up * 6;
			const g = p.c.maxThrust * Math.max( 0.3, p.rotor * p.rotor );
			let want = ( 1 + vyT * p.c.inflowDamp / 9.81 ) / g + ( vyT - p.vel.y ) * 0.05;
			if ( p.grounded && up < 0.1 ) want = 0.25;
			if ( ! hold ) want = 0;
			this.collective.value += ( THREE.MathUtils.clamp( want, 0, 1 ) - this.collective.value ) * Math.min( 1, dt * 4 );

		}

		this.collective.update( dt );
		ctl.cyclicX = this.cyclic.value.x;
		ctl.cyclicY = this.cyclic.value.y;
		ctl.collective = this.collective.value;
		ctl.pedals = keys ? axis( 'KeyQ', 'KeyE' ) : input.move.x;

	}

	override idleControls( dt: number ) {

		this.ctl = { collective: this.collective.value };
		this.cyclic.update( dt );
		this.collective.update( dt );

	}

	override animate( _dt: number ) {

		const p = this.hp;
		this.rotor.rotation.y = p.rotorAngle;
		this.tailRotor.rotation.x = p.rotorAngle * 4.3;
		this.disc.material.opacity = Math.max( 0, p.rotor - 0.4 ) * 0.25;

	}

	override rumble() {

		const h = this.hp;
		return 0.04 + 0.14 * h.rotor * ( 0.7 + 0.3 * Math.abs( Math.sin( h.rotorAngle * 2 ) ) );

	}

	override engine(): EngineState {

		return { sound: 'heli', rpm: this.hp.rotor, load: this.ctl.collective || 0 };

	}

	override treeRadius() {

		return 3.5;

	}

	override screenLines( vario: string ) {

		return [
			`Шаг ${Math.round( this.collective.value * 100 )}%  Обороты ${Math.round( this.hp.rotor * 100 )}%`,
			`Вариометр ${vario}`,
		];

	}

}

export const heliVehicle: VehicleDef = {
	id: 'heli',
	label: 'Вертолёт',
	icon: 'toys_fan',
	hints: {
		vr: 'Правая рука — ручка (наклон) · левая — рычаг шага у бедра (вверх — подъём) · без рычага: левый стик — вверх/вниз и педали',
		pc: 'Пробел/C — вверх/вниз · W/S/A/D — наклон · Q/E — педали · R — выйти',
	},
	create: ( cfg ) => new HeliVehicle( cfg ),
};
