import * as THREE from 'three';
import { HEROES } from './heroes.ts';
import { Hook, ropeConstraint, reelForce, aimAssistRaycast } from '../physics/hook.ts';
import type { Config } from '../config.ts';
import type { Simulation } from '../physics/sim.ts';
import type { Input, Hand } from '../physics/input.ts';
import type { Mode } from './mode.ts';

const _d = new THREE.Vector3();
const _t = new THREE.Vector3();
const _mid = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _right = new THREE.Vector3();

// Разведчик: два гарпуна, лебёдки, газ и клинки.
// Хват — выстрелить гарпуном той руки туда, куда она указывает; держишь — висишь, отпустил — отцеп.
// Рывок руки на себя — лебёдка тянет к якорю (резкий рывок — ещё и толчок). Обе руки вместе
// при двух гарпунах — летишь в точку между ними. Стик в воздухе — газовые сопла (направление),
// стик влево/вправо на тросе — облёт точки, клик стика — короткий рывок газом (со стиком — уклонение).
// Руки за спину на земле — бег «ниндзя». Газ ограничен и медленно восполняется (быстрее на земле).
export class ODMMode implements Mode {

	name: 'odm';
	label: string;
	c: Config[ 'odm' ];
	hooks: Hook[];
	reelTimer: number[];
	reelPower: number[];
	yankCd: number[];
	reeling: boolean[];
	converge: boolean;
	jets: boolean;
	orbit: number;
	boostCd: number;
	thrusting: boolean;
	ninja: boolean;
	allowJump: boolean;
	airControlScale: number;
	jetDir: THREE.Vector3;

	constructor( cfg: Config ) {

		this.name = 'odm';
		this.label = HEROES.odm.name;
		this.c = cfg.odm;
		this.hooks = [ new Hook(), new Hook() ];
		this.reelTimer = [ 0, 0 ];
		this.reelPower = [ 0, 0 ];
		this.yankCd = [ 0, 0 ];
		this.reeling = [ false, false ];
		this.converge = false;
		this.jets = false;
		this.orbit = 0;
		this.boostCd = 0;
		this.thrusting = false; // для звука газа
		this.ninja = false;
		this.allowJump = true;
		this.airControlScale = 0; // в воздухе рулим только газом
		this.jetDir = new THREE.Vector3();

	}

	enter() {}

	exit() {

		for ( const h of this.hooks ) h.release();
		this.reelTimer = [ 0, 0 ];
		this.converge = this.jets = false;
		this.thrusting = false;

	}

	gravityScale( sim: Simulation ) {

		return sim.player.grounded ? 1 : this.c.airGravityScale;

	}

	update( sim: Simulation, input: Input, dt: number ) {

		const c = this.c, p = sim.player;
		for ( let i = 0; i < 2; i ++ ) {

			const hand = input.hands[ i ], hook = this.hooks[ i ];
			this.yankCd[ i ] = Math.max( 0, this.yankCd[ i ] - dt );
			this.reelTimer[ i ] = Math.max( 0, this.reelTimer[ i ] - dt );

			if ( hand.gripDown ) {

				const hit = aimAssistRaycast( sim.world, hand.aimOrigin, hand.aim, c.range, c.assistAngles );
				if ( hit ) {

					hook.fire( p.pos, hit );
					sim.emit( 'fire', { hand: i, kind: 'odm' } );

				} else {

					hook.miss( p.pos, hand.aim, c.range * 0.7 );
					sim.emit( 'miss', { hand: i } );

				}

				this.reelTimer[ i ] = 0;

			}

			if ( hand.gripUp && ( hook.attached || hook.state === 'flying' ) ) {

				// отцеп на скорости — небольшой бонус вперёд и вверх, чтобы цепочки качелей неслись
				const sp = p.vel.length();
				if ( hook.attached && sp > 12 && ! p.grounded ) {

					p.vel.multiplyScalar( 1 + c.releaseBoost / sp );
					p.vel.y += c.releaseUp;

				}

				hook.release();
				this.reelTimer[ i ] = 0;
				sim.emit( 'release', { hand: i } );

			}

			if ( hook.update( dt, c.hookSpeed, p.pos ) === 'attach' ) sim.emit( 'attach', { hand: i, point: hook.anchor } );

			// Рывок «на себя»: рука движется от якоря к телу — швыряет к якорю и включает лебёдку
			if ( hook.attached ) {

				_d.subVectors( hook.anchor, p.pos );
				const dist = _d.length();
				if ( dist > 1e-3 ) _d.divideScalar( dist );
				const pull = Math.max( - hand.vel.dot( _d ), hand.pull || 0 );
				if ( pull > c.pullMin && p.gas > 0.002 ) {

					this.reelTimer[ i ] = c.reelHold;
					this.reelPower[ i ] = THREE.MathUtils.clamp( ( pull - 0.2 ) / 1.2, 0.5, 1 );
					if ( this.yankCd[ i ] <= 0 && p.gas > c.gasYank ) {

						// чем резче рывок, тем сильнее бросок (на ПК — средний)
						const dv = THREE.MathUtils.clamp( ( pull - 0.2 ) * c.launchGain, c.launchMin, c.launchMax );
						const vin = p.vel.dot( _d );
						p.vel.addScaledVector( _d, Math.max( 0, Math.min( dv, c.reelMax - vin ) ) );
						p.gas -= c.gasYank;
						this.yankCd[ i ] = c.launchCooldown;
						sim.emit( 'yank', { hand: i, power: dv / c.launchMax } );

					}

				}

			}

		}

		const [ h0, h1 ] = this.hooks;
		const L = input.hands[ 0 ], R = input.hands[ 1 ];
		this.converge = h0.attached && h1.attached && L.grip > 0.5 && R.grip > 0.5 &&
			L.pos.distanceTo( R.pos ) < c.convergeDist && p.gas > 0.002;

		const hooked = h0.attached || h1.attached;
		_fwd.copy( input.head.fwd );
		_right.set( Math.cos( input.head.yaw ), 0, - Math.sin( input.head.yaw ) );

		// Облёт на тросе: стик (любой) влево/вправо
		const sx = Math.abs( input.move.x ) > Math.abs( input.look.x ) ? input.move.x : input.look.x;
		this.orbit = hooked && Math.abs( sx ) > 0.3 && p.gas > 0.002 ? sx : 0;

		// Газовые сопла: стик в воздухе (на тросе — только вперёд/назад, вбок занят облётом)
		this.jetDir.set( 0, 0, 0 );
		if ( ! p.grounded && p.gas > 0.002 ) {

			this.jetDir.addScaledVector( _fwd, input.move.y );
			if ( ! hooked ) this.jetDir.addScaledVector( _right, input.move.x );

		}

		this.jets = this.jetDir.lengthSq() > 0.02;
		if ( this.jets && this.jetDir.lengthSq() > 1 ) this.jetDir.normalize();

		// Клик стика — короткий рывок газом: по стику (уклонение) или по взгляду
		this.boostCd = Math.max( 0, this.boostCd - dt );
		if ( ( input.l3Down || input.r3Down ) && ! p.grounded && this.boostCd <= 0 && p.gas > c.boostGas ) {

			_t.set( 0, 0, 0 ).addScaledVector( _right, input.move.x ).addScaledVector( _fwd, input.move.y );
			if ( _t.lengthSq() < 0.05 ) _t.copy( _fwd );
			_t.normalize();
			p.vel.addScaledVector( _t, c.boostImpulse );
			p.gas -= c.boostGas;
			this.boostCd = c.boostCooldown;
			sim.emit( 'boost' );

		}

		// Бег «ниндзя»: обе руки отведены за спину
		this.ninja = false;
		if ( p.grounded && L.connected && R.connected ) {

			const fx = - Math.sin( input.head.yaw ), fz = - Math.cos( input.head.yaw );
			const behind = ( h: Hand ) => ( h.pos.x - input.head.pos.x ) * fx + ( h.pos.z - input.head.pos.z ) * fz < - 0.12 &&
				h.pos.y < input.head.pos.y - 0.3;
			this.ninja = behind( L ) && behind( R );
			if ( this.ninja ) input.sprint = true;

		}

		this.thrusting = this.jets || this.orbit !== 0 || this.boostCd > c.boostCooldown - 0.2;
		p.gas = Math.min( 1, Math.max( 0, p.gas ) + ( p.grounded ? c.gasRegenGround : c.gasRegenAir ) * dt );

	}

	forces( sim: Simulation, input: Input, h: number, acc: THREE.Vector3 ) {

		const c = this.c, p = sim.player;
		const noGas = p.gas <= 0.002;
		for ( let i = 0; i < 2; i ++ ) {

			const hook = this.hooks[ i ];
			this.reeling[ i ] = hook.attached && this.reelTimer[ i ] > 0 && ! noGas;
			if ( this.reeling[ i ] ) {

				reelForce( p, hook.anchor, c.reelAccel, c.reelMax, this.reelPower[ i ], acc );
				p.gas -= c.gasReelUse * h;

			}

		}

		if ( this.converge && ! noGas ) {

			_mid.addVectors( this.hooks[ 0 ].anchor, this.hooks[ 1 ].anchor ).multiplyScalar( 0.5 );
			reelForce( p, _mid, c.convergeAccel, c.convergeMax, 1, acc );
			p.gas -= c.gasReelUse * h;

		}

		if ( this.jets && ! noGas ) {

			acc.addScaledVector( this.jetDir, c.jetAccel );
			p.gas -= c.gasJetUse * this.jetDir.length() * h;

		}

		if ( this.orbit !== 0 && ! noGas ) {

			// касательная к тросу в горизонтальной плоскости, в сторону стика (относительно взгляда)
			const hook = this.hooks[ 0 ].attached ? this.hooks[ 0 ] : this.hooks[ 1 ];
			_d.subVectors( hook.anchor, p.pos ).normalize();
			_t.copy( _right ).addScaledVector( _d, - _right.dot( _d ) );
			if ( _t.lengthSq() > 1e-4 ) {

				_t.normalize();
				acc.addScaledVector( _t, c.orbitAccel * this.orbit );
				p.gas -= c.gasOrbitUse * Math.abs( this.orbit ) * h;

			}

		}

		p.gas = Math.max( 0, p.gas );
		return false;

	}

	constraints( sim: Simulation ) {

		const p = sim.player;
		for ( let i = 0; i < 2; i ++ ) {

			const hook = this.hooks[ i ];
			if ( ! hook.attached ) continue;
			// трос только укорачивается, пока его тянет лебёдка (трещотка)
			if ( this.reeling[ i ] || this.converge ) hook.length = Math.max( 1.2, Math.min( hook.length, p.pos.distanceTo( hook.anchor ) ) );
			ropeConstraint( p, hook.anchor, hook.length );

		}

	}

	status( sim: Simulation ) {

		const st: string[] = [];
		if ( this.converge ) st.push( 'В ТОЧКУ' );
		else if ( this.reeling[ 0 ] || this.reeling[ 1 ] ) st.push( 'ЛЕБЁДКА' );
		if ( this.orbit ) st.push( 'ОБЛЁТ' );
		else if ( this.jets ) st.push( 'ГАЗ' );
		if ( this.ninja ) st.push( 'БЕГ' );
		if ( sim.player.gas < 0.01 ) st.push( 'НЕТ ГАЗА' );
		return { gas: sim.player.gas, state: st.join( ' + ' ) };

	}

}
