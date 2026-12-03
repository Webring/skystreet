import { HEROES } from '../../modes/heroes.ts';
import { SpiderMode } from '../../modes/spider.ts';
import type { HeroDef } from '../../content/types.ts';

export const spiderHero: HeroDef = {
	id: 'spider',
	...HEROES.spider,
	hints: {
		vr: 'Курок — паутина · Хват — подтянуться · Хват у стены — ползти · A — прыжок',
		pc: 'ЛКМ/ПКМ — паутина · Shift — подтянуться, у стены — ползти · Пробел — прыжок',
	},
	look: { glove: 0xb3202b, cuff: 0x7a1219, gadget: 'spider' },
	cable: { color: 0xf4f4f4, tipColor: 0xffffff, radius: 0.02 },
	create: ( cfg ) => new SpiderMode( cfg ),
	settings( mode, s ) {

		const m = mode as SpiderMode;
		m.range = s.web.range;
		m.maxLen = s.web.len;

	},
};
