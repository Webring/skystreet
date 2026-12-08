import type { HeroDef, VehicleDef } from '../content/types.ts';
import { BUILTIN_SKINS } from '../skins/skins.ts';
import type { BuiltinMod } from '../mods/api.ts';
import { odmHero } from './heroes/odm.ts';
import { spiderHero } from './heroes/spider.ts';
import { flightHero } from './heroes/flight.ts';
import { batHero } from './heroes/bat.ts';
import { carVehicle } from './vehicles/car.ts';
import { manualVehicle } from './vehicles/manual.ts';
import { flycarVehicle } from './vehicles/flycar.ts';
import { heliVehicle } from './vehicles/heli.ts';
import { planeVehicle } from './vehicles/plane.ts';
import { ufoVehicle } from './vehicles/ufo.ts';

export const BUILTIN_HEROES: HeroDef[] = [ odmHero, spiderHero, flightHero, batHero ];
export const BUILTIN_VEHICLES: VehicleDef[] = [ carVehicle, manualVehicle, flycarVehicle, heliVehicle, planeVehicle, ufoVehicle ];

export const BUILTIN_MODS: BuiltinMod[] = [
	...BUILTIN_HEROES.map( ( h ): BuiltinMod => ( {
		id: `builtin-${h.id}`,
		title: h.name,
		description: `Герой: ${h.tagline}`,
		icon: h.icon,
		activate( api ) {

			api.registerHero( h );

		},
	} ) ),
	...BUILTIN_VEHICLES.map( ( v ): BuiltinMod => ( {
		id: `builtin-${v.id}`,
		title: v.label,
		description: 'Транспорт',
		icon: v.icon,
		activate( api ) {

			api.registerVehicle( v );

		},
	} ) ),
	{
		id: 'builtin-skins',
		title: 'Скины',
		description: `Внешний вид в мультиплеере: ${BUILTIN_SKINS.length} готовых`,
		icon: 'checkroom',
		activate( api ) {

			for ( const s of BUILTIN_SKINS ) api.registerSkin( s );

		},
	},
];
