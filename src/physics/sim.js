import * as THREE from 'three';
import { CFG } from '../config.js';
import { ODMMode } from '../modes/odm.js';
import { SpiderMode } from '../modes/spider.js';
import { FlightMode } from '../modes/flight.js';
import { BatMode } from '../modes/bat.js';
import { WallCrawl } from './wallCrawl.js';

export class Player {

	constructor() {

		this.pos = new THREE.Vector3(); // центр тела; ступни на cfg.feetBelowCenter ниже
		this.vel = new THREE.Vector3();
		this.grounded = false;
		this.groundNormal = new THREE.Vector3( 0, 1, 0 );
		this.gas = 1;
		this.lastAcc = new THREE.Vector3();
		this.viewDrop = 0; // вид ниже тела (м): встали с четверенек — камера догоняет плавно

	}

}

export const MODE_ORDER = [ 'odm', 'spider', 'flight', 'bat' ];

const _acc = new THREE.Vector3();
const _wish = new THREE.Vector3();
const _feet = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _right = new THREE.Vector3();
const _prevVel = new THREE.Vector3();

export class Simulation {

	constructor( world, cfg = CFG ) {

		this.world = world;
		this.cfg = cfg;
		this.player = new Player();
		this.modes = {
			odm: new ODMMode( cfg ),
			spider: new SpiderMode( cfg ),
			flight: new FlightMode( cfg ),
			bat: new BatMode( cfg ),
		};
		this.modeName = 'odm';
		this.mode = this.modes.odm;
		this.spawn = new THREE.Vector3(); // точка появления (ступни)
		this.listeners = [];
		this.time = 0;
		this.substeps = 1;
		this.crawl = new WallCrawl( cfg );

		this._onContact = ( n ) => {

			const p = this.player;
			const vn = p.vel.dot( n );
			if ( vn < 0 ) {

				p.vel.addScaledVector( n, - vn );
				if ( - vn > 8 ) this.emit( 'impact', { speed: - vn } );

			}

			if ( n.y > 0.6 ) {

				p.grounded = true;
				p.groundNormal.copy( n );

			}

		};

	}

	on( fn ) {

		this.listeners.push( fn );

	}

	emit( type, data = {} ) {

		for ( const fn of this.listeners ) fn( type, data );

	}

	setMode( name ) {

		if ( ! this.modes[ name ] || name === this.modeName ) return;
		this.crawl.stop( this, 'mode' );
		this.mode.exit( this );
		this.modeName = name;
		this.mode = this.modes[ name ];
		this.mode.enter( this );
		this.emit( 'mode', { name } );

	}

	nextMode() {

		const i = MODE_ORDER.indexOf( this.modeName );
		this.setMode( MODE_ORDER[ ( i + 1 ) % MODE_ORDER.length ] );

	}

	setSpawn( feetPos ) {

		this.spawn.copy( feetPos );

	}

	respawn() {

		const p = this.player;
		p.pos.copy( this.spawn );
		p.pos.y += this.cfg.feetBelowCenter + 0.05;
		p.vel.set( 0, 0, 0 );
		p.gas = 1;
		p.viewDrop = 0;
		this.crawl.stop( this, 'respawn' );
		this.mode.exit( this );
		this.mode.enter( this );
		this.emit( 'respawn' );

	}

	feetPosition( out ) {

		return out.copy( this.player.pos ).setY( this.player.pos.y - this.cfg.feetBelowCenter );

	}

	step( input, dt ) {

		dt = Math.min( dt, 1 / 30 );
		this.time += dt;
		const p = this.player;
		_prevVel.copy( p.vel );

		// Лазание по стенам (Ночной страж, Алый плащ, Стенолаз): пока висим, физику ведёт WallCrawl
		if ( this.mode.canCrawl ) this.crawl.update( this, input, dt );
		else this.crawl.stop( this, 'mode' );

		this.mode.update( this, input, dt );

		if ( this.mode.allowJump && input.aDown && p.grounded && ! this.crawl.active ) {

			p.vel.y = this.mode.jumpSpeed ?? this.cfg.jumpSpeed;
			p.grounded = false;
			this.emit( 'jump' );

		}

		const speed = p.vel.length();
		const n = THREE.MathUtils.clamp( Math.ceil( Math.max( ( speed * dt ) / 0.2, dt * 240 ) ), 1, 24 );
		this.substeps = n;
		const h = dt / n;
		for ( let i = 0; i < n; i ++ ) this.substep( input, h );

		p.lastAcc.subVectors( p.vel, _prevVel ).divideScalar( dt );
		p.viewDrop = Math.abs( p.viewDrop ) < 1e-3 ? 0 : p.viewDrop * Math.exp( - dt * 8 );

	}

	substep( input, h ) {

		const p = this.player;
		const cfg = this.cfg;
		if ( this.crawl.active ) {

			this.crawl.substep( this, h );
			return;

		}

		_acc.set( 0, - cfg.gravity * this.mode.gravityScale( this, input ), 0 );
		const customDrag = this.mode.forces( this, input, h, _acc );
		if ( ! customDrag ) {

			const v = p.vel.length();
			_acc.addScaledVector( p.vel, - cfg.airDrag * v );

		}

		// Ходьба по земле / управление в воздухе (левый стик)
		const yaw = input.head.yaw;
		_fwd.set( - Math.sin( yaw ), 0, - Math.cos( yaw ) );
		_right.set( Math.cos( yaw ), 0, - Math.sin( yaw ) );
		_wish.set( 0, 0, 0 ).addScaledVector( _right, input.move.x ).addScaledVector( _fwd, input.move.y );
		const wishLen = Math.min( 1, _wish.length() );
		if ( wishLen > 0.001 ) _wish.normalize();

		if ( p.grounded && this.mode.allowWalk !== false ) {

			const target = ( input.sprint ? cfg.sprintSpeed : cfg.walkSpeed ) * wishLen;
			const tvx = _wish.x * target, tvz = _wish.z * target;
			const dvx = tvx - p.vel.x, dvz = tvz - p.vel.z;
			const dl = Math.hypot( dvx, dvz );
			const maxDv = cfg.groundAccel * h * ( wishLen > 0.001 ? 1 : 1.5 );
			const k = dl > maxDv ? maxDv / dl : 1;
			// на большой скорости после приземления — скольжение, а не мгновенная остановка
			if ( Math.hypot( p.vel.x, p.vel.z ) < 15 || wishLen > 0.001 ) {

				p.vel.x += dvx * k;
				p.vel.z += dvz * k;

			} else {

				p.vel.x *= Math.exp( - 2.5 * h );
				p.vel.z *= Math.exp( - 2.5 * h );

			}

		} else if ( wishLen > 0.001 ) {

			_acc.addScaledVector( _wish, cfg.airControl * wishLen * ( this.mode.airControlScale ?? 1 ) );

		}

		p.vel.addScaledVector( _acc, h );
		p.pos.addScaledVector( p.vel, h );

		this.mode.constraints( this, input, h );
		this.collide();

	}

	// Только тело (без ног) — пока ползём по стене/крыше
	collideBody() {

		const p = this.player;
		p.grounded = false;
		this.world.collideSphere( p.pos, this.cfg.bodyR, this._onContact );

	}

	collide() {

		const p = this.player;
		const cfg = this.cfg;
		const world = this.world;
		p.grounded = false;

		world.collideSphere( p.pos, cfg.bodyR, this._onContact );
		_feet.copy( p.pos );
		_feet.y -= cfg.feetOffset;
		world.collideSphere( _feet, cfg.feetR, this._onContact );
		p.pos.copy( _feet );
		p.pos.y += cfg.feetOffset;

		const b = world.bounds;
		if ( b ) {

			if ( p.pos.x < b.minX ) { p.pos.x = b.minX; p.vel.x = Math.max( 0, p.vel.x ); }
			if ( p.pos.x > b.maxX ) { p.pos.x = b.maxX; p.vel.x = Math.min( 0, p.vel.x ); }
			if ( p.pos.z < b.minZ ) { p.pos.z = b.minZ; p.vel.z = Math.max( 0, p.vel.z ); }
			if ( p.pos.z > b.maxZ ) { p.pos.z = b.maxZ; p.vel.z = Math.min( 0, p.vel.z ); }
			if ( b.maxY !== undefined && p.pos.y > b.maxY ) { p.pos.y = b.maxY; p.vel.y = Math.min( 0, p.vel.y ); }

		}

	}

}
