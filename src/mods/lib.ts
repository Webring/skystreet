import { Vehicle } from '../vehicles/vehicles.ts';
import * as physics from '../vehicles/physics.ts';
import * as controls from '../vehicles/controls.ts';
import * as parts from '../vehicles/parts.ts';
import { makePanel, FlightState } from '../vehicles/instruments.ts';
import { ODMMode } from '../modes/odm.ts';
import { SpiderMode } from '../modes/spider.ts';
import { FlightMode } from '../modes/flight.ts';
import { BatMode } from '../modes/bat.ts';
import { Hook } from '../physics/hook.ts';
import { RoadVehicle, carBody, randomPaint } from '../builtin/vehicles/road.ts';
import { CarVehicle } from '../builtin/vehicles/car.ts';
import { ManualVehicle } from '../builtin/vehicles/manual.ts';
import { FlyCarVehicle } from '../builtin/vehicles/flycar.ts';
import { HeliVehicle } from '../builtin/vehicles/heli.ts';
import { PlaneVehicle } from '../builtin/vehicles/plane.ts';
import { UfoVehicle } from '../builtin/vehicles/ufo.ts';
import { BUILTIN_HEROES, BUILTIN_VEHICLES } from '../builtin/index.ts';

export const MOD_LIB = {
	Vehicle,
	RoadVehicle,
	CarVehicle,
	ManualVehicle,
	FlyCarVehicle,
	HeliVehicle,
	PlaneVehicle,
	UfoVehicle,
	carBody,
	randomPaint,
	physics,
	controls,
	parts,
	makePanel,
	FlightState,
	Hook,
	modes: { ODMMode, SpiderMode, FlightMode, BatMode },
	heroes: Object.fromEntries( BUILTIN_HEROES.map( ( h ) => [ h.id, h ] ) ),
	vehicles: Object.fromEntries( BUILTIN_VEHICLES.map( ( v ) => [ v.id, v ] ) ),
};

export type ModLib = typeof MOD_LIB;
