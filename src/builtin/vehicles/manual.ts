import * as THREE from 'three';
import { CFG, type Config } from '../../config.ts';
import { ManualCarPhysics, type CarPhysics, type VehicleControls } from '../../vehicles/physics.ts';
import { ShifterControl } from '../../vehicles/controls.ts';
import { lam, TRIM, box } from '../../vehicles/parts.ts';
import type { Input } from '../../physics/input.ts';
import type { VehicleDef } from '../../content/types.ts';
import { carBody, randomPaint, type RoadParts } from './road.ts';
import { CarVehicle } from './car.ts';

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

function buildManualCar(): RoadParts & { shifter: ShifterControl } {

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

export class ManualVehicle extends CarVehicle {

	shifter: ShifterControl;
	flick: number;
	lastGear: number;

	constructor( cfg: Config = CFG ) {

		const parts = buildManualCar();
		super( cfg, new ManualCarPhysics( cfg ), parts );
		this.shifter = parts.shifter;
		this.flick = 0;
		this.lastGear = 0;

	}

	override gearbox( ctl: VehicleControls, input: Input, dt: number, keys: Set<string> | null ) {

		const stick = input.look.y;
		const flick = keys ? ( keys.has( 'KeyE' ) ? 1 : 0 ) - ( keys.has( 'KeyQ' ) ? 1 : 0 ) : Math.abs( stick ) > 0.7 ? Math.sign( stick ) : Math.abs( stick ) < 0.3 ? 0 : this.flick;
		if ( flick && flick !== this.flick && this.shifter.held < 0 ) this.shifter.shiftBy( flick );
		this.flick = flick;
		this.shifter.update( dt );
		const gear = this.shifter.gear;
		if ( gear !== this.lastGear && gear ) {

			this.fx?.click( 140, 0.06, 0.3 );
			this.fx?.kick( this.shifter.held >= 0 ? this.shifter.held : 1, 0.45 );

		}

		this.lastGear = gear;
		ctl.gear = gear;

	}

	override idleControls( dt: number ) {

		super.idleControls( dt );
		this.shifter.update( dt );
		this.ctl.gear = this.lastGear = this.shifter.gear;

	}

	override screenLines() {

		const car = this.phys as CarPhysics;
		const lines = [ `Передача ${this.gearLabel()} · ${Math.round( car.rpm / 100 ) * 100} об/мин` ];
		if ( car.overRev ) lines.push( 'ПЕРЕКРУТ!' );
		else if ( this.ctl.handbrake ) lines.push( 'РУЧНИК' );
		else if ( ! car.gear ) lines.push( 'Включи передачу' );
		return lines;

	}

}

export const manualVehicle: VehicleDef = {
	id: 'manual',
	label: 'Механика',
	icon: 'directions_car',
	hints: {
		vr: 'Хват за рычаг КПП: 1 3 5 от себя, 2 4 R на себя, сцепление само · или правый стик вверх/вниз · Правый курок - газ · Левый - тормоз · X - ручник · B - выйти',
		pc: 'W - газ · S - тормоз · A/D - руль · E/Q - передача выше/ниже · Пробел - ручник · H - гудок · R - выйти',
	},
	create: ( cfg ) => new ManualVehicle( cfg ),
};
