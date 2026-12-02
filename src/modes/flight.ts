import { HEROES } from './heroes.ts';
import type * as THREE from 'three';
import type { Config } from '../config.ts';
import type { Simulation } from '../physics/sim.ts';
import type { Input } from '../physics/input.ts';
import type { Hook } from '../physics/hook.ts';
import type { Mode } from './mode.ts';

// Свободный полёт: направь руку и жми курок — летишь туда. Обе руки — тяга складывается.
// A — форсаж, хват — тормоз. Без тяги плавно зависаешь в воздухе. Хват у стены — прилипнуть и ползти.
export class FlightMode implements Mode {

	name: 'flight';
	label: string;
	c: Config[ 'flight' ];
	hooks: Hook[];
	thrust: number;
	allowJump: boolean;
	airControlScale: number;
	canCrawl: boolean;

	constructor( cfg: Config ) {

		this.name = 'flight';
		this.label = HEROES.flight.name;
		this.c = cfg.flight;
		this.hooks = [];
		this.thrust = 0;
		this.allowJump = false;
		this.airControlScale = 3;
		this.canCrawl = true;

	}

	enter() {}

	exit() {}

	gravityScale( sim: Simulation ) {

		return sim.player.grounded && this.thrust < 0.05 ? 1 : 0;

	}

	update( sim: Simulation, input: Input ) {

		// курок на стене — отрываемся и летим
		if ( sim.crawl.active && ( input.hands[ 0 ].trigger > 0.3 || input.hands[ 1 ].trigger > 0.3 ) ) sim.crawl.stop( sim, 'fly' );

	}

	forces( sim: Simulation, input: Input, h: number, acc: THREE.Vector3 ) {

		const c = this.c, p = sim.player;
		const boost = input.a ? c.boost : 1;
		let t = 0;
		for ( const hand of input.hands ) {

			if ( hand.trigger > 0.05 ) {

				acc.addScaledVector( hand.aim, hand.trigger * c.thrust * boost );
				t += hand.trigger;

			}

		}

		this.thrust = t;
		const v = p.vel.length();
		acc.addScaledVector( p.vel, - ( c.linDrag + c.quadDrag * v ) / ( input.a ? 2.5 : 1 ) );
		if ( t < 0.05 ) acc.addScaledVector( p.vel, - c.idleDamp );
		if ( input.hands[ 0 ].grip > 0.5 || input.hands[ 1 ].grip > 0.5 ) acc.addScaledVector( p.vel, - c.brakeDamp );
		return true;

	}

	constraints() {}

	status( sim: Simulation ) {

		if ( sim.crawl.active ) return { state: 'НА СТЕНЕ' };
		return { state: this.thrust > 0.05 ? ( sim.player.vel.length() > 60 ? 'ФОРСАЖ' : 'ТЯГА' ) : 'ЗАВИС' };

	}

}
