import * as THREE from 'three';
import { CFG, type Config } from '../../config.ts';
import { FlyCarPhysics, type VehicleControls } from '../../vehicles/physics.ts';
import { LinearLever, PokeButton } from '../../vehicles/controls.ts';
import { lam, TRIM, box } from '../../vehicles/parts.ts';
import { makePanel } from '../../vehicles/instruments.ts';
import type { Input } from '../../physics/input.ts';
import type { VehicleDef } from '../../content/types.ts';
import { RoadVehicle, carBody, randomPaint } from './road.ts';
import type { EngineState } from '../../vehicles/vehicles.ts';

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

export class FlyCarVehicle extends RoadVehicle {

	flyWings: { pivot: THREE.Group; side: number }[];
	flame: THREE.Mesh;
	nozzle: THREE.Group;
	fin: THREE.Group;
	wingsButton: PokeButton;
	throttle: LinearLever;
	wingsWanted: boolean;

	constructor( cfg: Config = CFG ) {

		const parts = buildFlyCar();
		super( new FlyCarPhysics( cfg ), parts, cfg );
		this.flyWings = parts.flyWings;
		this.flame = parts.flame;
		this.nozzle = parts.nozzle;
		this.fin = parts.fin;
		this.wingsButton = parts.wingsButton;
		this.throttle = parts.throttle;
		this.wingsWanted = false;
		this.horn = 'x';
		this.reach = 1.2;

	}

	get fp() {

		return this.phys as FlyCarPhysics;

	}

	override get car() {

		return this.fp.car;

	}

	override get flying() {

		return this.fp.mode === 'fly';

	}

	override press( b: PokeButton ) {

		if ( b === this.wingsButton ) this.toggleWings();

	}

	toggleWings() {

		this.wingsWanted = ! this.wingsWanted;
		const on = this.wingsWanted;
		this.fx?.banner( on ? 'Крылья выпущены' : 'Крылья сложены', on ? 'Разгоняйся и тяни штурвал на себя' : 'Снова машина', 2 );
		this.fx?.burst( { freq: 300, dur: 0.6, gain: 0.3, type: 'lowpass' } );

	}

	override readControls( input: Input, dt: number, keys: Set<string> | null ) {

		if ( keys ? input.xDown : input.aDown ) this.toggleWings(); // A в шлеме, F на ПК
		super.readControls( input, dt, keys );
		this.ctl.wings = this.wingsWanted;

	}

	override pedals( ctl: VehicleControls, input: Input, dt: number, keys: Set<string> | null, flying: boolean ) {

		// РУД держит газ сам: рукой, правым стиком (в шлеме) или Shift/C (на ПК). Курок/W — поверх.
		const rate = keys ? ( ( keys.has( 'ShiftLeft' ) ? 1 : 0 ) - ( keys.has( 'KeyC' ) ? 1 : 0 ) ) * 0.6 : ( this.throttle.held < 0 ? input.look.y * 0.6 : 0 );
		this.throttle.update( dt, rate );
		if ( ! flying && ctl.brake! > 0.3 && this.throttle.held < 0 ) this.throttle.value = 0; // тормоз сбрасывает круиз
		const pedal = keys ? ( keys.has( 'KeyW' ) ? 1 : 0 ) : input.hands[ 1 ].trigger;
		ctl.throttle = Math.max( this.throttle.value, pedal );

	}

	override idleControls( dt: number ) {

		super.idleControls( dt );
		this.ctl.wings = this.wingsWanted;
		this.throttle.value = 0;
		this.throttle.update( dt );

	}

	override animate( dt: number ) {

		super.animate( dt );
		// крылья выезжают из-под порогов, киль — из багажника, сопло — из бампера
		const p = this.fp;
		const e = p.wings * p.wings * ( 3 - 2 * p.wings );
		for ( const w of this.flyWings ) {

			w.pivot.scale.set( Math.max( 1e-3, e ), 1, 1 );
			w.pivot.visible = e > 0.01;

		}

		this.fin.scale.y = Math.max( 1e-3, e );
		this.fin.visible = e > 0.01;
		this.nozzle.scale.z = Math.max( 1e-3, e );
		this.nozzle.visible = e > 0.01;
		const t = p.mode === 'fly' ? p.air.throttle : 0;
		this.flame.visible = t > 0.05;
		this.flame.scale.set( 1, 1, 0.4 + t + 0.15 * Math.sin( this.time * 40 ) );
		this.wingsButton.setLit( this.wingsWanted );

	}

	override gaugeBody() {

		return this.fp.body;

	}

	override gaugeRpm() {

		return this.flying ? 900 + 5600 * this.fp.air.throttle : this.fp.car.rpm;

	}

	override rumble() {

		const p = this.fp;
		let v: number;
		if ( ! this.flying ) v = super.rumble();
		else {

			const a = p.air;
			v = 0.04 + 0.1 * a.throttle;
			if ( a.grounded ) v += 0.08 * Math.min( 1, a.speed / 30 );
			else if ( a.stall && a.speed > 5 ) v = Math.max( v, 0.55 * ( Math.floor( this.time * 16 ) % 2 ) );

		}

		if ( p.wings > 0 && p.wings < 1 ) v += 0.15;
		return v;

	}

	override engine(): EngineState {

		if ( ! this.flying ) return super.engine();
		return { sound: 'plane', rpm: 0.3 + 0.7 * this.fp.air.throttle, load: this.ctl.throttle || 0 };

	}

	override treeRadius() {

		return this.flying ? 3.4 : 1.3;

	}

	override screenLines( vario: string ) {

		const p = this.fp;
		return [
			p.mode === 'fly' ? `ПОЛЁТ · РУД ${Math.round( this.throttle.value * 100 )}%` : p.wings > 0.02 ? 'КРЫЛЬЯ…' : `ДОРОГА · круиз ${Math.round( this.throttle.value * 100 )}%`,
			p.mode === 'fly' && p.air.stall ? 'СВАЛИВАНИЕ!' : `${Math.round( p.speed * 1.94384 )} узлов · ${vario}`,
		];

	}

}

export const flycarVehicle: VehicleDef = {
	id: 'flycar',
	label: 'Аэромобиль',
	icon: 'flight_takeoff',
	hints: {
		vr: 'Как машина · A или оранжевая кнопка — крылья · РУД между креслами держит газ сам (правый стик — тоже) · В воздухе руль — крен, на себя — нос вверх',
		pc: 'Как машина · F — крылья · Shift/C — РУД (держит газ сам) · в воздухе: W/S — нос, A/D — крен · R — выйти',
	},
	create: ( cfg ) => new FlyCarVehicle( cfg ),
};
