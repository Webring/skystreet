import { CFG, type Config } from '../../config.ts';
import { CarPhysics } from '../../vehicles/physics.ts';
import type { VehicleDef } from '../../content/types.ts';
import * as THREE from 'three';
import { RoadVehicle, carBody, randomPaint, type RoadParts } from './road.ts';

export function buildCar(): RoadParts {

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

export class CarVehicle extends RoadVehicle {

	constructor( cfg: Config = CFG, phys: CarPhysics = new CarPhysics( cfg ), parts: RoadParts = buildCar() ) {

		super( phys, parts, cfg );

	}

	override get car() {

		return this.phys as CarPhysics;

	}

	override screenLines() {

		const p = this.phys as CarPhysics;
		const lines = [ `Газ ${Math.round( ( this.ctl.throttle || 0 ) * 100 )}%` ];
		if ( this.ctl.handbrake ) lines.push( 'РУЧНИК' );
		else if ( p.fwdSpeed < - 0.5 ) lines.push( 'ЗАДНИЙ ХОД' );
		return lines;

	}

}

export const carVehicle: VehicleDef = {
	id: 'car',
	label: 'Машина',
	icon: 'directions_car',
	hints: {
		vr: 'Хват на руле — рулить (или левый стик) · Правый курок — газ · Левый — тормоз/назад · X — ручник · B — выйти',
		pc: 'W — газ · S — тормоз/назад · A/D — руль · Пробел — ручник · H — гудок · R — выйти',
	},
	create: ( cfg ) => new CarVehicle( cfg ),
};
