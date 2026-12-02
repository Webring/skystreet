import * as THREE from 'three';
import type { Input } from '../physics/input.ts';

const _up = new THREE.Vector3( 0, 1, 0 );

const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const dz = ( v: number, d = 0.15 ) => ( Math.abs( v ) < d ? 0 : ( v - Math.sign( v ) * d ) / ( 1 - d ) );

// Контроллеры Quest (профиль xr-standard): 0 курок, 1 хват, 3 клик стика, 4 A/X, 5 B/Y, 6 подставка под палец;
// оси 2,3 — стик. Кнопка «≡» на левом контроллере в Quest Browser обычно занята самим браузером,
// поэтому меню открывается на Y; если браузер всё же отдаст лишнюю кнопку (индекс 7+), она тоже откроет меню.
export class XRInput {

	renderer: THREE.WebGLRenderer;
	rig: THREE.Object3D;
	camera: THREE.Camera;
	controllers: THREE.XRTargetRaySpace[];
	grips: THREE.XRGripSpace[];
	prevLocal: THREE.Vector3[];
	hasPrev: boolean[];
	onConnect?: ( i: number, handedness: XRHandedness ) => void;

	constructor( renderer: THREE.WebGLRenderer, rig: THREE.Object3D, camera: THREE.Camera ) {

		this.renderer = renderer;
		this.rig = rig;
		this.camera = camera;
		this.controllers = [ 0, 1 ].map( ( i ) => {

			const c = renderer.xr.getController( i );
			c.addEventListener( 'connected', ( e ) => {

				c.userData.src = e.data;
				this.onConnect?.( i, e.data.handedness );

			} );
			c.addEventListener( 'disconnected', () => {

				c.userData.src = null;

			} );
			rig.add( c );
			return c;

		} );
		this.grips = [ 0, 1 ].map( ( i ) => {

			const g = renderer.xr.getControllerGrip( i );
			rig.add( g );
			return g;

		} );
		// положение рук в пространстве комнаты (для скорости рук)
		this.prevLocal = [ new THREE.Vector3(), new THREE.Vector3() ];
		this.hasPrev = [ false, false ];

	}

	sideIndex( i: number ) {

		const src = this.controllers[ i ].userData.src;
		if ( ! src || ! src.gamepad ) return - 1;
		return src.handedness === 'left' ? 0 : 1;

	}

	gripFor( side: number ) {

		for ( let i = 0; i < 2; i ++ ) if ( this.sideIndex( i ) === side ) return this.grips[ i ];
		return null;

	}

	controllerFor( side: number ) {

		for ( let i = 0; i < 2; i ++ ) if ( this.sideIndex( i ) === side ) return this.controllers[ i ];
		return null;

	}

	read( input: Input, dt: number ) {

		for ( const h of input.hands ) {

			h.connected = false;
			h.trigger = 0;
			h.grip = 0;
			h.pull = 0;
			h.thumbTouch = h.indexTouch = false;

		}

		input.move.set( 0, 0 );
		input.look.set( 0, 0 );
		input.a = input.b = input.x = input.y = false;
		input.l3 = input.r3 = input.menu = false;
		input.sprint = false;

		const seen = [ false, false ];
		for ( let i = 0; i < 2; i ++ ) {

			const side = this.sideIndex( i );
			if ( side < 0 ) continue;
			seen[ side ] = true;
			const c = this.controllers[ i ], g = this.grips[ i ];
			const gp = c.userData.src.gamepad;
			const btn = gp.buttons;
			const h = input.hands[ side ];
			h.connected = true;
			g.getWorldPosition( h.pos );
			c.getWorldPosition( h.aimOrigin );
			h.aim.set( 0, 0, - 1 ).applyQuaternion( c.getWorldQuaternion( _q ) ).normalize();
			h.trigger = btn[ 0 ]?.value ?? 0;
			h.grip = btn[ 1 ]?.value ?? 0;
			h.indexTouch = !! ( btn[ 0 ]?.touched || h.trigger > 0.05 );
			h.thumbTouch = !! ( btn[ 3 ]?.touched || btn[ 4 ]?.touched || btn[ 5 ]?.touched || btn[ 6 ]?.touched );

			// Скорость руки относительно головы: смещение в комнате, повёрнутое как rig
			_v.copy( g.position ).sub( this.camera.position ).applyQuaternion( this.rig.quaternion );
			if ( this.hasPrev[ side ] && dt > 0 ) {

				const k = Math.min( 1, dt / 0.04 ); // сглаживание ~40 мс
				const vx = ( _v.x - this.prevLocal[ side ].x ) / dt;
				const vy = ( _v.y - this.prevLocal[ side ].y ) / dt;
				const vz = ( _v.z - this.prevLocal[ side ].z ) / dt;
				h.vel.x += ( vx - h.vel.x ) * k;
				h.vel.y += ( vy - h.vel.y ) * k;
				h.vel.z += ( vz - h.vel.z ) * k;

			}

			this.prevLocal[ side ].copy( _v );
			this.hasPrev[ side ] = true;

			const sx = dz( gp.axes[ 2 ] ?? 0 ), sy = dz( gp.axes[ 3 ] ?? 0 );
			if ( side === 0 ) {

				input.move.set( sx, - sy );
				input.l3 = !! btn[ 3 ]?.pressed;
				input.sprint = input.l3;
				input.x = !! btn[ 4 ]?.pressed;
				input.y = !! btn[ 5 ]?.pressed;
				for ( let k = 7; k < btn.length; k ++ ) if ( btn[ k ]?.pressed ) input.menu = true;

			} else {

				input.look.set( sx, - sy );
				input.r3 = !! btn[ 3 ]?.pressed;
				input.a = !! btn[ 4 ]?.pressed;
				input.b = !! btn[ 5 ]?.pressed;

			}

		}

		for ( let s = 0; s < 2; s ++ ) if ( ! seen[ s ] ) {

			this.hasPrev[ s ] = false;
			input.hands[ s ].vel.set( 0, 0, 0 );

		}

		const L = input.hands[ 0 ], R = input.hands[ 1 ];
		input.bank = L.connected && R.connected ? THREE.MathUtils.clamp( ( L.pos.y - R.pos.y ) / 0.45, - 1, 1 ) : 0;

	}

	// Вид повернули плавно (обогнули угол на стене) — поворачиваем и историю рук, чтобы не было ложного рывка
	rotateMotion( dyaw: number ) {

		for ( const p of this.prevLocal ) p.applyAxisAngle( _up, dyaw );

	}

	// Сбросить историю (после телепорта rig: вход/выход из транспорта)
	resetMotion() {

		this.hasPrev[ 0 ] = this.hasPrev[ 1 ] = false;

	}

	haptic( side: number, intensity: number, ms: number ) {

		for ( let i = 0; i < 2; i ++ ) {

			if ( this.sideIndex( i ) !== side ) continue;
			const act = this.controllers[ i ].userData.src?.gamepad?.hapticActuators?.[ 0 ];
			try {

				act?.pulse?.( intensity, ms );

			} catch ( e ) { /* нет вибро */ }

		}

	}

}
