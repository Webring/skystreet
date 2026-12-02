import * as THREE from 'three';
import { HEROES } from './heroes.ts';
import { Hook, ropeConstraint, reelForce, aimAssistRaycast } from '../physics/hook.ts';
import { BELT, beltPoint } from '../physics/bodyPose.ts';
import type { Config } from '../config.ts';
import type { Player, Simulation } from '../physics/sim.ts';
import type { Input } from '../physics/input.ts';
import type { Mode } from './mode.ts';

const _e = new THREE.Euler();
const _q = new THREE.Quaternion();
const _F = new THREE.Vector3();
const _U = new THREE.Vector3();
const _R = new THREE.Vector3();
const _vhat = new THREE.Vector3();
const _lift = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _hol = new THREE.Vector3();

// Крюк-кошка + планирование на плаще + лазание по стенам.
// Крюкомёт висит на поясе (правое бедро): хват у бедра — взял, отпустил хват — убрал обратно.
// Курок руки с крюкомётом — выстрел крюка, он сам подтягивает и подбрасывает вверх у цели.
// Отцепиться: держал курок — отпусти; нажал коротко — нажми ещё раз; или раскрой плащ (оба хвата).
// Оба хвата в воздухе (или руки широко в стороны) — раскрыть плащ. Летишь туда, куда смотришь: вниз — пике и разгон,
// вверх — горка за счёт скорости. Разница высоты рук — крен (левая выше = вправо). A — прыжок.
// Хват у стены — прилипнуть и ползти (см. WallCrawl).
export class BatMode implements Mode {

	name: 'bat';
	label: string;
	c: Config[ 'bat' ];
	hook: Hook;
	hooks: Hook[];
	hookHand: number;
	gunHand: number;
	autoDraw: boolean;
	handNearHolster: boolean;
	fireTime: number;
	held: boolean;
	canCrawl: boolean;
	startPos: THREE.Vector3;
	gliding: boolean;
	spread: boolean;
	allowJump: boolean;
	airControlScale: number;
	alpha: number;
	debug: { alpha: number; cl: number; speed?: number };

	constructor( cfg: Config ) {

		this.name = 'bat';
		this.label = HEROES.bat.name;
		this.c = cfg.bat;
		this.hook = new Hook();
		this.hooks = [ this.hook ];
		this.hookHand = 1;
		this.gunHand = - 1; // в какой руке крюкомёт (-1 — на поясе)
		this.autoDraw = true; // ПК и тесты: крюкомёт всегда в правой руке
		this.handNearHolster = false;
		this.fireTime = 0;
		this.held = false; // крюк держится, пока держим курок
		this.canCrawl = true;
		this.startPos = new THREE.Vector3();
		this.gliding = false;
		this.spread = false;
		this.allowJump = true;
		this.airControlScale = 1;
		this.alpha = 0.2;
		this.debug = { alpha: 0, cl: 0 };

	}

	enter() {

		this.gliding = false;

	}

	exit() {

		this.hook.release();
		this.gliding = false;

	}

	gravityScale() {

		return this.hook.attached ? this.c.reelGravityScale : 1;

	}

	update( sim: Simulation, input: Input, dt: number ) {

		const c = this.c, p = sim.player, hook = this.hook;
		if ( sim.crawl.active && hook.visible ) hook.release(); // прилипли к стене — крюк убираем
		this.updateHolster( sim, input );
		const busy = hook.state === 'flying' || hook.attached;
		this.fireTime += dt;
		for ( let i = 0; i < 2; i ++ ) {

			const hand = input.hands[ i ];
			if ( i !== this.gunHand ) continue; // стреляет только рука с крюкомётом
			if ( hand.triggerUp && i === this.hookHand && busy && this.fireTime > c.holdTime ) {

				// держали курок — отпустили: отцеп с сохранением скорости
				hook.release();
				sim.emit( 'release', { hand: i } );
				continue;

			}

			if ( ! hand.triggerDown ) continue;
			if ( busy && i === this.hookHand ) {

				// короткое нажатие запустило автоподтяг — повторное нажатие отцепляет
				hook.release();
				sim.emit( 'release', { hand: i } );
				continue;

			}

			const hit = aimAssistRaycast( sim.world, hand.aimOrigin, hand.aim, c.range, [ 3, 6 ] );
			sim.crawl.stop( sim, 'hook' );
			this.hookHand = i;
			this.fireTime = 0;
			if ( hit ) {

				hook.fire( p.pos, hit );
				sim.emit( 'fire', { hand: i, kind: 'grapple' } );

			} else {

				hook.miss( p.pos, hand.aim, c.range * 0.6 );
				sim.emit( 'miss', { hand: i } );

			}

		}

		if ( hook.update( dt, c.hookSpeed, p.pos ) === 'attach' ) {

			this.startPos.copy( p.pos );
			sim.emit( 'attach', { hand: this.hookHand, point: hook.anchor } );

		}

		if ( hook.attached ) {

			const d = p.pos.distanceTo( hook.anchor );
			if ( d < c.arriveDist || hook.attachTime > 4 ) {

				// Подброс у цели — как запрыгнуть на карниз
				_dir.subVectors( hook.anchor, this.startPos ).setY( 0 );
				if ( _dir.lengthSq() > 1e-4 ) _dir.normalize();
				p.vel.multiplyScalar( 0.25 );
				p.vel.y = Math.max( p.vel.y, 0 ) + c.launchUp;
				p.vel.addScaledVector( _dir, c.launchFwd );
				hook.release();
				sim.emit( 'launch', { hand: this.hookHand } );

			}

		}

		const wasGliding = this.gliding;
		const L = input.hands[ 0 ], R = input.hands[ 1 ];
		// руки в стороны (в шлеме) — тоже плащ
		const span = L.connected && R.connected ? Math.hypot( L.pos.x - R.pos.x, L.pos.z - R.pos.z ) : 0;
		this.spread = span > ( this.spread ? c.spreadKeep : c.spreadOpen );
		const grips = ( L.grip > 0.5 && R.grip > 0.5 ) || this.spread;
		if ( grips && ( input.hands[ 0 ].gripDown || input.hands[ 1 ].gripDown ) && hook.attached && ! sim.crawl.active ) {

			// раскрыл плащ на тросе — отцеп и сразу планируем
			hook.release();
			sim.emit( 'release', { hand: this.hookHand } );

		}

		this.gliding = grips && ! p.grounded && ! hook.attached && hook.state !== 'flying' && ! sim.crawl.active;
		if ( this.gliding !== wasGliding ) {

			this.alpha = c.alphaTrim;
			if ( this.gliding ) this.catchAir( p, input );
			sim.emit( this.gliding ? 'glide-start' : 'glide-end', { speed: p.vel.length() } );

		}

	}

	// Плащ раскрылся в падении: поток подхватывает — скорость поворачивает вперёд, по взгляду
	catchAir( p: Player, input: Input ) {

		const c = this.c;
		const speed = p.vel.length();
		if ( p.vel.y > - 1 || speed < 2 ) return;
		_dir.set( input.head.fwd.x, 0, input.head.fwd.z );
		if ( _dir.lengthSq() < 1e-4 ) _dir.set( p.vel.x, 0, p.vel.z );
		if ( _dir.lengthSq() < 1e-4 ) return;
		_dir.normalize();
		_dir.y = - Math.tan( THREE.MathUtils.degToRad( c.glidePathOffsetDeg + 6 ) );
		_dir.normalize().multiplyScalar( speed * c.catchKeep );
		p.vel.lerp( _dir, c.catchBlend );

	}

	holsterPos( input: Input, out: THREE.Vector3 ) {

		const [ x, y, z ] = BELT.holster;
		return beltPoint( input.head.pos, input.head.yaw, x, y, z, out );

	}

	// Взять крюкомёт с пояса / убрать обратно
	updateHolster( sim: Simulation, input: Input ) {

		if ( this.autoDraw ) {

			this.gunHand = 1;
			return;

		}

		this.holsterPos( input, _hol );
		this.handNearHolster = false;
		if ( this.gunHand < 0 ) {

			for ( let i = 0; i < 2; i ++ ) {

				const h = input.hands[ i ];
				const near = h.connected && h.pos.distanceTo( _hol ) < this.c.drawRadius;
				if ( near ) this.handNearHolster = true;
				if ( near && h.gripDown ) {

					this.gunHand = i;
					this.hookHand = i;
					sim.emit( 'draw', { hand: i } );
					break;

				}

			}

		} else if ( input.hands[ this.gunHand ].grip < 0.35 ) {

			if ( this.hook.visible ) {

				this.hook.release();
				sim.emit( 'release', { hand: this.gunHand } );

			}

			sim.emit( 'holster', { hand: this.gunHand } );
			this.gunHand = - 1;

		}

	}

	// Можно ли этой рукой прилипнуть к стене (рука с крюкомётом и рука у кобуры — нет)
	crawlGrip( input: Input, i: number ) {

		if ( this.autoDraw ) return true;
		if ( i === this.gunHand ) return false;
		return input.hands[ i ].pos.distanceTo( this.holsterPos( input, _hol ) ) > this.c.drawRadius;

	}

	forces( sim: Simulation, input: Input, h: number, acc: THREE.Vector3 ) {

		const c = this.c, p = sim.player;
		if ( this.hook.attached ) reelForce( p, this.hook.anchor, c.reelAccel, c.reelMax, 1, acc );
		if ( this.gliding ) return this.glide( p, input, acc, h );
		return false;

	}

	// Аэродинамика крыла: подъёмная сила ⟂ скорости, сопротивление (профильное + индуктивное), крен.
	// Угол атаки выставляет «автомат» (как fly-by-wire): держит траекторию туда, куда смотришь.
	// Силы при этом честные: если скорости мало — подъёмной силы не хватит и начнёшь проваливаться.
	glide( p: Player, input: Input, acc: THREE.Vector3, h: number ) {

		const c = this.c;
		const speed = p.vel.length();
		if ( speed < 0.5 ) return false;
		_vhat.copy( p.vel ).divideScalar( speed );

		// Угол траектории сейчас и желаемый
		const gamma = Math.asin( THREE.MathUtils.clamp( _vhat.y, - 1, 1 ) );
		const gammaTarget = THREE.MathUtils.clamp( input.head.pitch - THREE.MathUtils.degToRad( c.glidePathOffsetDeg ), - 1.4, 1.0 );
		const alphaCmd = THREE.MathUtils.clamp( c.alphaTrim + c.alphaKp * ( gammaTarget - gamma ), c.clMin / c.clSlope, c.maxAlpha );
		this.alpha += ( alphaCmd - this.alpha ) * Math.min( 1, h / c.alphaTau );

		const cl = THREE.MathUtils.clamp( c.clSlope * this.alpha, c.clMin, c.clMax );
		const cd = c.cd0 + c.inducedK * cl * cl;
		const qSm = ( 0.5 * c.rho * speed * speed * c.wingArea ) / c.mass;

		// «Верх» крыла: мировая вертикаль, ортогонализованная к скорости и повёрнутая на крен
		_U.set( 0, 1, 0 ).addScaledVector( _vhat, - _vhat.y );
		if ( _U.lengthSq() < 1e-4 ) _U.copy( input.head.fwd ).multiplyScalar( - 1 ).addScaledVector( _vhat, input.head.fwd.dot( _vhat ) );
		_U.normalize();
		_R.crossVectors( _vhat, _U ).normalize();
		const bank = THREE.MathUtils.clamp( input.bank, - 1, 1 ) * THREE.MathUtils.degToRad( c.maxBankDeg );
		_lift.copy( _U ).multiplyScalar( Math.cos( bank ) ).addScaledVector( _R, Math.sin( bank ) );

		acc.addScaledVector( _lift, qSm * cl );
		acc.addScaledVector( _vhat, - qSm * cd );

		// Плащ держит: не даём проваливаться, пока не пикируешь (взгляд вниз снимает ограничение)
		const lim = c.sinkLimit + c.diveSinkGain * Math.max( 0, Math.sin( - input.head.pitch - 0.15 ) );
		if ( p.vel.y < - lim ) acc.y += Math.min( c.capeBrake * ( - lim - p.vel.y ), 2 * 9.81 );
		const hsp = Math.hypot( p.vel.x, p.vel.z );
		if ( hsp < c.minGlideSpeed ) {

			_F.set( input.head.fwd.x, 0, input.head.fwd.z );
			if ( _F.lengthSq() > 1e-4 ) acc.addScaledVector( _F.normalize(), c.capePush * ( 1 - hsp / c.minGlideSpeed ) );

		}

		// Мягкий доворот к направлению головы (боковая сила, как от киля)
		_F.set( input.head.fwd.x, 0, input.head.fwd.z );
		const hs = Math.hypot( p.vel.x, p.vel.z );
		if ( _F.lengthSq() > 1e-4 && hs > 1 ) {

			_F.normalize();
			const cross = ( p.vel.x * _F.z - p.vel.z * _F.x ) / hs; // sin угла между курсом и взглядом
			const dot = ( p.vel.x * _F.x + p.vel.z * _F.z ) / hs;
			const err = Math.atan2( cross, dot );
			// поперечное ускорение в горизонтальной плоскости
			const k = THREE.MathUtils.clamp( err, - 0.8, 0.8 ) * c.headingAssist * hs;
			acc.x += ( - p.vel.z / hs ) * k;
			acc.z += ( p.vel.x / hs ) * k;

		}

		this.debug.alpha = this.alpha;
		this.debug.cl = cl;
		this.debug.speed = speed;
		return true;

	}

	constraints( sim: Simulation ) {

		const p = sim.player, hook = this.hook;
		if ( ! hook.attached ) return;
		hook.length = Math.max( 1, Math.min( hook.length, p.pos.distanceTo( hook.anchor ) ) );
		ropeConstraint( p, hook.anchor, hook.length );

	}

	status( sim?: Simulation ) {

		if ( sim?.crawl.active ) return { state: 'НА СТЕНЕ' };
		if ( this.hook.attached ) return { state: 'КРЮК' };
		if ( this.gliding ) {

			const slow = this.debug.speed! < this.c.minGlideSpeed;
			return { state: slow ? 'МАЛО СКОРОСТИ — ПИКИРУЙ' : 'ПЛАНИРОВАНИЕ' };

		}

		return { state: '' };

	}

}
