import { HEROES } from '../../modes/heroes.ts';
import { BatMode } from '../../modes/bat.ts';
import type { HeroDef } from '../../content/types.ts';

export const batHero: HeroDef = {
	id: 'bat',
	...HEROES.bat,
	hints: {
		vr: 'Хват у правого бедра — взять крюк · Курок — выстрел · Оба хвата или руки в стороны — плащ',
		pc: 'ЛКМ — крюк · Shift в воздухе — плащ, у стены — лазать · A/D — крен',
	},
	look: { glove: 0x1b1b20, cuff: 0x34343c, gadget: 'bat' },
	cable: { color: 0x111114, tipColor: 0x55555c, radius: 0.012 },
	create: ( cfg ) => new BatMode( cfg ),
	prepare( mode, vr ) {

		( mode as BatMode ).autoDraw = ! vr; // в шлеме крюкомёт берём с пояса, на ПК он всегда в руке

	},
	cables( mode ) {

		const m = mode as BatMode;
		return [ { hook: m.hook, hand: m.hookHand } ];

	},
	gear( f, g ) {

		// Ночной страж: крюкомёт в руке или на поясе
		const m = f.mode as BatMode;
		g.belt = 'bat';
		g.gunHand = m.gunHand;
		g.holsterGun = m.gunHand < 0;
		g.holsterGlow = m.handNearHolster;
		g.cape = m.gliding;

	},
};
