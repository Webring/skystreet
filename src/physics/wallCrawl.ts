import * as THREE from 'three';
import type { Config } from '../config.ts';
import type { Simulation } from './sim.ts';
import type { CollisionWorld } from './collision.ts';
import type { Input } from './input.ts';

const _up = new THREE.Vector3( 0, 1, 0 );
const _u = new THREE.Vector3();
const _r = new THREE.Vector3();
const _f = new THREE.Vector3();
const _n = new THREE.Vector3();
const _hr = new THREE.Vector3();
const _wish = new THREE.Vector3();
const _pull = new THREE.Vector3();
const _hit = { point: new THREE.Vector3(), distance: 0 };
const _o = new THREE.Vector3();
const _hd = new THREE.Vector3();
const _down = new THREE.Vector3( 0, - 1, 0 );

const smooth = ( a: number, b: number, x: number ) => {

	const t = THREE.MathUtils.clamp( ( x - a ) / ( b - a ), 0, 1 );
	return t * t * ( 3 - 2 * t );

};

// Лазание по стенам: держи хват у стены — прилип. Левый стик ползёт вдоль стены,
// рука с зажатым хватом тянет тело (как на скалодроме), A — оттолкнуться. Отпустил оба хвата — отцепился.
// Наверху стены переваливаешь через край и ползёшь дальше по крыше (держишься за «пол»);
// отпустил хваты на крыше — встаёшь. С крыши через край — снова на стену, вниз головой.
export class WallCrawl {

	cfg: Config;
	c: Config[ 'crawl' ];
	active: boolean;
	normal: THREE.Vector3;
	vel: THREE.Vector3;
	cooldown: number;
	turn: number;
	mantle: { from: THREE.Vector3; to: THREE.Vector3; t: number; dur: number } | null;
	onFloor: boolean;
	wasFloor: boolean;
	dir: number;

	constructor( cfg: Config ) {

		this.cfg = cfg;
		this.c = cfg.crawl;
		this.active = false;
		this.normal = new THREE.Vector3();
		this.vel = new THREE.Vector3();
		this.cooldown = 0;
		this.turn = 0; // накопленный поворот стены вокруг вертикали (рад): на углах вид поворачивается вместе со стеной
		this.mantle = null; // подтягиваемся через край на крышу: { from, to, t, dur }
		this.onFloor = false; // ползём по крыше/полу
		this.wasFloor = false;
		this.dir = 1; // «стик вверх» на стене: 1 — вверх, −1 — вниз (перевалили с крыши, пока стик не отпущен)

	}

	// Забрать накопленный поворот (main.ts поворачивает вид)
	takeTurn() {

		const t = this.turn;
		this.turn = 0;
		return t;

	}

	// Край крыши рядом? Ищем горизонтальную поверхность за стеной на уровне груди–макушки.
	// Возвращает точку, где тело ляжет на крышу (ползком), или null.
	findLedge( sim: Simulation ) {

		const c = this.c, p = sim.player, cfg = this.cfg, n = this.normal;
		_hd.set( - n.x, 0, - n.z );
		if ( _hd.lengthSq() < 0.09 ) return null;
		_hd.normalize();
		const feet = p.pos.y - cfg.feetBelowCenter;
		// над головой у стены не должно быть продолжения стены
		_o.copy( p.pos ).addScaledVector( _up, c.mantleReach );
		if ( sim.world.raycast( _o, _hd, cfg.bodyR + c.gap + 0.6 ) ) return null;
		_o.addScaledVector( _hd, cfg.bodyR + c.gap + 0.45 );
		const hit = sim.world.raycast( _o, _down, c.mantleReach + cfg.feetBelowCenter + 0.4 );
		if ( ! hit || hit.normal.y < 0.7 ) return null;
		if ( hit.point.y < feet - 0.3 || hit.point.y > p.pos.y + c.mantleReach - 0.05 ) return null;
		// на крыше есть место
		_o.copy( hit.point ).addScaledVector( _up, 0.05 );
		if ( sim.world.raycast( _o, _up, cfg.feetBelowCenter + cfg.bodyR + 0.3 ) ) return null;
		return hit.point.clone().addScaledVector( _up, cfg.bodyR + c.gap );

	}

	stop( sim: Simulation, reason = 'release' ) {

		if ( ! this.active ) return;
		this.active = false;
		this.mantle = null;
		if ( reason !== 'respawn' && ( this.onFloor || this.normal.y > this.c.ledgeNormalY ) ) this.standUp( sim );
		this.onFloor = this.wasFloor = false;
		this.dir = 1;
		sim.emit( 'crawl-end', { reason } );

	}

	// Лежали на крыше — поднимаемся в рост. Тело встаёт сразу, а вид догоняет плавно (player.viewDrop).
	standUp( sim: Simulation ) {

		const p = sim.player, cfg = this.cfg;
		const g = sim.world.raycast( p.pos, _down, cfg.feetBelowCenter + 0.3 );
		if ( ! g || g.normal.y < 0.6 ) return;
		const need = g.point.y + cfg.feetBelowCenter + 0.01 - p.pos.y;
		if ( need <= 0 ) return;
		p.pos.y += need;
		p.viewDrop -= need;

	}

	// Поиск стены рядом с телом. Возвращает нормаль (от стены к игроку) или null.
	probe( world: CollisionWorld, pos: THREE.Vector3, reach: number ) {

		const hit = world.closestPoint( pos, reach, _hit );
		if ( ! hit || hit.distance < 1e-4 ) return null;
		_n.subVectors( pos, hit.point ).divideScalar( hit.distance );
		return _n;

	}

	// Вызывается раз в кадр из Simulation.step, если режим умеет лазать.
	update( sim: Simulation, input: Input, dt: number ) {

		const c = this.c, p = sim.player;
		this.cooldown = Math.max( 0, this.cooldown - dt );
		const L = input.hands[ 0 ], R = input.hands[ 1 ];
		// руки, занятые гаджетом (крюкомёт у Ночного стража), за стену не держатся
		const ok = ( i: number ) => sim.mode.crawlGrip ? sim.mode.crawlGrip( input, i ) : true;
		const gripHeld = ( L.grip > 0.5 && ok( 0 ) ) || ( R.grip > 0.5 && ok( 1 ) );
		const gripPressed = ( L.gripDown && ok( 0 ) ) || ( R.gripDown && ok( 1 ) );

		if ( ! this.active ) {

			if ( this.cooldown > 0 || ! gripHeld ) return false;
			// с земли — только по нажатию (чтобы не липнуть, проходя мимо с зажатым хватом)
			if ( p.grounded && ! gripPressed ) return false;
			const n = this.probe( sim.world, p.pos, this.cfg.bodyR + c.reach );
			if ( ! n || n.y > c.maxNormalY || n.y < c.minNormalY ) return false;
			this.active = true;
			this.normal.copy( n );
			this.vel.set( 0, 0, 0 );
			this.onFloor = this.wasFloor = false;
			this.dir = 1;
			const impact = Math.max( 0, - p.vel.dot( n ) );
			p.vel.set( 0, 0, 0 );
			sim.emit( 'crawl-start', { speed: impact } );
			return true;

		}

		if ( this.mantle ) return true; // уже перелезаем — руки можно отпускать

		if ( ! gripHeld ) {

			this.stop( sim );
			return false;

		}

		const n = this.normal;
		const floor = n.y > c.maxNormalY;
		// «куда смотришь» вдоль поверхности
		_f.copy( input.head.fwd ).addScaledVector( n, - input.head.fwd.dot( n ) );
		if ( _f.lengthSq() < 0.04 ) {

			_f.set( - Math.sin( input.head.yaw ), 0, - Math.cos( input.head.yaw ) );
			_f.addScaledVector( n, - _f.dot( n ) );

		}

		_f.normalize();

		if ( input.aDown ) {

			// Оттолкнуться: от стены — от неё, вверх и туда, куда смотришь; с крыши — просто прыжок
			_wish.copy( input.head.fwd ).addScaledVector( n, - input.head.fwd.dot( n ) );
			if ( floor ) p.vel.set( _f.x * c.jumpAlong, c.jumpUp, _f.z * c.jumpAlong );
			else p.vel.copy( n ).multiplyScalar( c.jumpOut ).addScaledVector( _up, c.jumpUp ).addScaledVector( _wish, c.jumpAlong );
			this.cooldown = 0.4;
			this.stop( sim, 'jump' );
			sim.emit( 'jump' );
			return false;

		}

		// Базис: на стене «стик вверх» — вверх по стене, на крыше — куда смотришь
		const stick = Math.hypot( input.move.x, input.move.y ) > 0.2;
		if ( ! stick ) this.dir = 1;
		if ( floor ) _u.copy( _f );
		else {

			_u.copy( _up ).addScaledVector( n, - n.y );
			if ( _u.lengthSq() < 1e-4 ) _u.copy( _f );
			_u.normalize();
			// с крыши через край со стиком вперёд — продолжаем вниз, а не назад на крышу
			if ( this.wasFloor && stick ) this.dir = this.vel.dot( _u ) < - 0.05 ? - 1 : 1;
			_u.multiplyScalar( this.dir );

		}

		this.wasFloor = floor;
		_hr.set( Math.cos( input.head.yaw ), 0, - Math.sin( input.head.yaw ) );
		_r.copy( _hr ).addScaledVector( n, - _hr.dot( n ) );
		if ( _r.lengthSq() < 0.04 ) _r.crossVectors( _u, n );
		_r.addScaledVector( _u, - _r.dot( _u ) ).normalize();

		const speed = input.sprint ? c.sprintSpeed : c.speed;
		_wish.set( 0, 0, 0 ).addScaledVector( _u, input.move.y ).addScaledVector( _r, input.move.x );
		if ( _wish.lengthSq() > 1 ) _wish.normalize();
		this.vel.copy( _wish ).multiplyScalar( speed );

		// Рука с зажатым хватом «держится» за стену: тело едет в обратную сторону
		let held = 0;
		_pull.set( 0, 0, 0 );
		for ( let i = 0; i < 2; i ++ ) {

			const h = input.hands[ i ];
			if ( h.grip <= 0.5 || ! ok( i ) ) continue;
			_pull.sub( h.vel );
			held ++;

		}

		let pullUp = 0;
		if ( held ) {

			_pull.divideScalar( held ).multiplyScalar( c.handPullGain );
			pullUp = _pull.y;
			_pull.addScaledVector( n, - _pull.dot( n ) );
			if ( _pull.length() > c.handPullMax ) _pull.setLength( c.handPullMax );
			this.vel.add( _pull );

		}

		// Подтянуться на крышу: рывок руками вниз или рука уже закинута за край.
		// Стиком через край переваливаешь и так — по дуге, не отрываясь.
		if ( n.y < c.ledgeNormalY ) {

			let reachOver = false;
			for ( let i = 0; i < 2; i ++ ) {

				const h = input.hands[ i ];
				if ( h.connected && h.grip > 0.5 && ok( i ) && h.pos.y > p.pos.y + 0.35 ) reachOver = true;

			}

			if ( pullUp > 0.6 || reachOver ) {

				const to = this.findLedge( sim );
				if ( to ) {

					this.mantle = { from: p.pos.clone(), to, t: 0, dur: c.mantleTime };
					sim.emit( 'mantle' );

				}

			}

		}

		return true;

	}

	// Шаг физики, пока висим на стене: двигаемся вдоль поверхности и снова «прилипаем».
	substep( sim: Simulation, h: number ) {

		const c = this.c, p = sim.player, cfg = this.cfg;
		if ( this.mantle ) {

			// сначала вверх, потом вперёд на крышу — и остаёмся лежать на ней, держась руками
			const m = this.mantle;
			m.t = Math.min( 1, m.t + h / m.dur );
			const ty = smooth( 0, 0.6, m.t ), tx = smooth( 0.45, 1, m.t );
			p.pos.set( m.from.x + ( m.to.x - m.from.x ) * tx, m.from.y + ( m.to.y - m.from.y ) * ty, m.from.z + ( m.to.z - m.from.z ) * tx );
			p.vel.set( 0, 0, 0 );
			if ( m.t >= 1 ) {

				this.mantle = null;
				this.normal.set( 0, 1, 0 );
				this.onFloor = this.wasFloor = true;
				this.vel.set( 0, 0, 0 );

			}

			return;

		}

		p.vel.copy( this.vel );
		p.pos.addScaledVector( this.vel, h );

		const n = this.probe( sim.world, p.pos, cfg.bodyR + c.holdReach );
		if ( ! n ) {

			this.stop( sim, 'lost' );
			return;

		}

		if ( n.y < c.minNormalY ) {

			this.stop( sim, 'ceiling' );
			return;

		}

		// Обогнули угол дома — поворачиваемся вместе со стеной (по вертикальной оси)
		const ho = Math.hypot( this.normal.x, this.normal.z ), hn = Math.hypot( n.x, n.z );
		if ( ho > 0.3 && hn > 0.3 ) {

			const d = Math.atan2( this.normal.z * n.x - this.normal.x * n.z, this.normal.x * n.x + this.normal.z * n.z );
			this.turn += d;

		}

		this.normal.copy( n );
		this.onFloor = n.y > c.maxNormalY;
		p.pos.copy( _hit.point ).addScaledVector( n, cfg.bodyR + c.gap );
		// только тело: ноги на стене и на крыше не выталкивают вверх
		sim.collideBody();

		// сползли по стене до земли — встаём на ноги
		if ( ! this.onFloor && this.vel.y < - 0.05 ) {

			const g = sim.world.raycast( p.pos, _down, cfg.feetBelowCenter );
			if ( g && g.normal.y > 0.6 ) this.stop( sim, 'ground' );

		}

	}

}
