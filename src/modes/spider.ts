import * as THREE from 'three';
import { HEROES } from './heroes.ts';
import { Hook, ropeConstraint, reelForce, aimAssistRaycast } from '../physics/hook.ts';
import type { Config } from '../config.ts';
import type { Simulation } from '../physics/sim.ts';
import type { Input } from '../physics/input.ts';
import type { Mode } from './mode.ts';

const _d = new THREE.Vector3();
const _v = new THREE.Vector3();

// Паутина: курок — выстрел паутины (с автодоводкой), отпустил — отцепился с бонусом скорости.
// Хват — «зип»: подтянуться по паутине. A — прыжок. Хват у стены свободной рукой — ползти по стене.
export class SpiderMode implements Mode {

	name: 'spider';
	label: string;
	c: Config[ 'spider' ];
	hooks: Hook[];
	zipping: boolean[];
	yank: number[];
	allowJump: boolean;
	jumpSpeed: number;
	airControlScale: number;
	canCrawl: boolean;
	range: number;
	maxLen: number;

	constructor( cfg: Config ) {

		this.name = 'spider';
		this.label = HEROES.spider.name;
		this.c = cfg.spider;
		this.hooks = [ new Hook(), new Hook() ];
		this.zipping = [ false, false ];
		this.yank = [ 0, 0 ];
		this.allowJump = true;
		this.jumpSpeed = 8;
		this.airControlScale = 1.3;
		this.canCrawl = true; // хват у стены — прилип и ползёшь (рука на паутине тянет её, а не стену)
		// настраиваются в меню: дальность выстрела и наибольшая длина нити (длиннее — подтягивает до неё)
		this.range = this.c.range;
		this.maxLen = this.c.maxLen ?? Infinity;

	}

	// За стену держится только рука без натянутой паутины
	crawlGrip( input: Input, i: number ) {

		return ! this.hooks[ i ].attached;

	}

	enter() {}

	exit() {

		for ( const h of this.hooks ) h.release();

	}

	gravityScale( sim: Simulation ) {

		return sim.player.grounded ? 1 : this.c.gravityScale;

	}

	update( sim: Simulation, input: Input, dt: number ) {

		const c = this.c, p = sim.player;
		for ( let i = 0; i < 2; i ++ ) {

			const hand = input.hands[ i ], hook = this.hooks[ i ];
			if ( hand.triggerDown ) {

				// со стены — выстрел паутиной отрывает от стены
				if ( sim.crawl.active ) {

					sim.crawl.stop( sim, 'web' );
					sim.crawl.cooldown = 0.6; // не прилипнуть обратно рукой, что ещё держит стену

				}

				const hit = aimAssistRaycast( sim.world, hand.aimOrigin, hand.aim, this.range, c.assistAngles );
				if ( hit ) {

					hook.fire( p.pos, hit );
					sim.emit( 'fire', { hand: i, kind: 'web' } );

				} else {

					hook.miss( p.pos, hand.aim, this.range * 0.6 );
					sim.emit( 'miss', { hand: i } );

				}

			}

			if ( hand.triggerUp && ( hook.state === 'attached' || hook.state === 'flying' ) ) {

				if ( hook.attached ) {

					const speed = p.vel.length();
					if ( speed > 6 ) {

						p.vel.addScaledVector( _v.copy( p.vel ).divideScalar( speed ), c.releaseBoost );
						p.vel.y += c.releaseUp;

					}

				}

				hook.release();
				sim.emit( 'release', { hand: i } );

			}

			if ( hook.update( dt, c.webSpeed, p.pos ) === 'attach' ) {

				this.yank[ i ] = c.yankTime;
				sim.emit( 'attach', { hand: i, point: hook.anchor } );

			}

			this.yank[ i ] = hook.attached ? Math.max( 0, this.yank[ i ] - dt ) : 0;

		}

	}

	forces( sim: Simulation, input: Input, h: number, acc: THREE.Vector3 ) {

		const c = this.c, p = sim.player;
		for ( let i = 0; i < 2; i ++ ) {

			const hook = this.hooks[ i ];
			this.zipping[ i ] = hook.attached && input.hands[ i ].grip > 0.3;
			if ( ! hook.attached ) continue;

			if ( this.zipping[ i ] ) {

				reelForce( p, hook.anchor, c.zipAccel, c.zipMax, 1, acc );
				continue;

			}

			// нить длиннее заданной — сама сокращается до неё (подтягивает к якорю)
			if ( hook.length > this.maxLen + 0.5 ) reelForce( p, hook.anchor, c.zipAccel, c.zipMax, 1, acc );
			else if ( this.yank[ i ] > 0 ) reelForce( p, hook.anchor, c.yankAccel, c.zipMax, 1, acc );

			// Подкачка: в нижней части дуги, когда нить натянута, слегка разгоняем вдоль скорости
			_d.subVectors( p.pos, hook.anchor );
			const dist = _d.length();
			const speed = p.vel.length();
			if ( dist >= hook.length * 0.98 && p.pos.y < hook.anchor.y - 1 && speed > 3 ) {

				const below = THREE.MathUtils.clamp( ( hook.anchor.y - p.pos.y ) / dist, 0, 1 );
				acc.addScaledVector( p.vel, ( c.swingAssist * below ) / speed );

			}

		}

		return false;

	}

	constraints( sim: Simulation ) {

		const p = sim.player;
		for ( let i = 0; i < 2; i ++ ) {

			const hook = this.hooks[ i ];
			if ( ! hook.attached ) continue;
			if ( this.zipping[ i ] || this.yank[ i ] > 0 || hook.length > this.maxLen ) {

				const floor = this.zipping[ i ] || this.yank[ i ] > 0 ? 1.5 : this.maxLen;
				hook.length = Math.max( floor, Math.min( hook.length, p.pos.distanceTo( hook.anchor ) ) );

			}
			ropeConstraint( p, hook.anchor, hook.length );

		}

	}

	status( sim?: Simulation ) {

		if ( sim?.crawl.active ) return { state: 'НА СТЕНЕ' };
		return { state: this.zipping[ 0 ] || this.zipping[ 1 ] ? 'ЗИП' : '' };

	}

}
