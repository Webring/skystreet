import { HEROES } from '../../modes/heroes.ts';
import { FlightMode } from '../../modes/flight.ts';
import type { HeroDef } from '../../content/types.ts';

export const flightHero: HeroDef = {
	id: 'flight',
	...HEROES.flight,
	hints: {
		vr: 'Курок — лететь, куда указывает рука · A — форсаж · Хват у стены — лазать',
		pc: 'ЛКМ — лететь по прицелу · Пробел — форсаж · Shift у стены — лазать',
	},
	look: { glove: 0x2b4fa0, cuff: 0xb8c0cc, gadget: 'flight' },
	cable: { color: 0x000000, tipColor: 0x000000, radius: 0.01 },
	create: ( cfg ) => new FlightMode( cfg ),
};
