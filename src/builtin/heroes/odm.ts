import * as THREE from 'three';
import { HEROES } from '../../modes/heroes.ts';
import { ODMMode } from '../../modes/odm.ts';
import type { HeroDef } from '../../content/types.ts';

const _yAxis = new THREE.Vector3( 0, 1, 0 );
const _bladeA = new THREE.Vector3(), _bladeB = new THREE.Vector3(), _bladeV = new THREE.Vector3();

export const odmHero: HeroDef = {
	id: 'odm',
	...HEROES.odm,
	hints: {
		vr: 'Хват — гарпун · рывок руки на себя — бросок · стик — газ · клик стика — рывок',
		pc: 'ЛКМ/ПКМ — гарпуны · Shift — тянуть тросы · WASD — газ · C — рывок',
	},
	look: { glove: 0x5b4632, cuff: 0x6d737b, gadget: 'odm' },
	cable: { color: 0x2b2b2b, tipColor: 0xc0c6cc, radius: 0.012 },
	desktop: 'odm',
	create: ( cfg ) => new ODMMode( cfg ),
	turnLocked: ( mode ) => mode.hooks.some( ( h ) => h.attached ),
	cableOrigin( f, i, out ) {

		// Разведчик: тросы выходят из лебёдок на поясе; паутина и крюк — из дула гаджета в руке
		if ( f.belt.group.visible ) return f.belt.launcher( i, out );
		const p = f.sim.player.pos;
		return out.set( i === 0 ? - 0.2 : 0.2, - 0.2, 0 ).applyAxisAngle( _yAxis, f.input.head.yaw ).add( p );

	},
	gear( f, g ) {

		const m = f.mode as ODMMode;
		g.belt = 'odm';
		g.gas = m.thrusting || m.reeling.some( Boolean ) || m.converge;
		g.leftLed = f.sim.player.gas > 0.25 ? 0x46e07a : 0xffa040;

	},
	frame( f ) {

		const trees = f.world.trees;
		if ( ! f.vr || ! trees ) return;
		// Разведчик: взмах клинком по стволу (скорость клинка = рука + полёт)
		for ( let s = 0; s < 2; s ++ ) {

			if ( ! f.hands[ s ].root.visible || ! f.hands[ s ].bladeSegment( _bladeA, _bladeB ) ) continue;
			_bladeV.copy( f.input.hands[ s ].vel ).add( f.sim.player.vel );
			if ( trees.slash( _bladeA, _bladeB, _bladeV ) ) f.haptic( s, 1, 80 );

		}

	},
};
