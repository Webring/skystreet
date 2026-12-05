import * as THREE from 'three';
import type { Input } from '../physics/input.ts';

const _v = new THREE.Vector3();

// Режим без шлема: мышь + клавиатура. Обе «руки» целятся в перекрестие.
// ЛКМ — правая рука, ПКМ — левая. Shift — оба хвата, Пробел — A, C/Ctrl — клик стика, Tab — меню, M — карта, Z — масштаб радара, F — X.
// Профиль 'odm': кнопки мыши — хваты (гарпуны), Shift — рывок тросов на себя.
export class DesktopInput {

	dom: HTMLElement;
	keys: Set<string>;
	buttons: Set<number>;
	yaw: number;
	pitch: number;
	sens: number;
	locked: boolean;
	profile: string;
	onLockChange?: ( locked: boolean ) => void;
	onKey?: ( code: string ) => boolean | void;

	constructor( dom: HTMLElement ) {

		this.dom = dom;
		this.keys = new Set();
		this.buttons = new Set();
		this.yaw = 0;
		this.pitch = 0;
		this.sens = 0.0022;
		this.locked = false;
		this.profile = 'default';

		dom.addEventListener( 'contextmenu', ( e ) => e.preventDefault() );
		document.addEventListener( 'pointerlockchange', () => {

			this.locked = document.pointerLockElement === dom;
			if ( ! this.locked ) {

				this.keys.clear();
				this.buttons.clear();

			}

			this.onLockChange?.( this.locked );

		} );
		document.addEventListener( 'mousemove', ( e ) => {

			if ( ! this.locked ) return;
			this.yaw -= e.movementX * this.sens;
			this.pitch = THREE.MathUtils.clamp( this.pitch - e.movementY * this.sens, - 1.55, 1.55 );

		} );
		dom.addEventListener( 'mousedown', ( e ) => {

			if ( this.locked ) this.buttons.add( e.button );

		} );
		document.addEventListener( 'mouseup', ( e ) => this.buttons.delete( e.button ) );
		document.addEventListener( 'keydown', ( e ) => {

			if ( ! this.locked ) return;
			this.keys.add( e.code );
			if ( e.code === 'Tab' || e.code === 'Space' ) e.preventDefault();
			if ( e.repeat ) return;
			if ( this.onKey?.( e.code ) === true ) {

				e.preventDefault();
				e.stopPropagation();

			}

		} );
		document.addEventListener( 'keyup', ( e ) => this.keys.delete( e.code ) );

	}

	lock() {

		this.dom.requestPointerLock?.();

	}

	axis( neg: string, pos: string ) {

		return ( this.keys.has( pos ) ? 1 : 0 ) - ( this.keys.has( neg ) ? 1 : 0 );

	}

	read( input: Input, camera: THREE.Camera ) {

		const k = this.keys;
		input.move.set( this.axis( 'KeyA', 'KeyD' ), this.axis( 'KeyS', 'KeyW' ) );
		input.look.set( this.axis( 'ArrowLeft', 'ArrowRight' ), this.axis( 'ArrowDown', 'ArrowUp' ) );
		input.l3 = k.has( 'ControlLeft' ) || k.has( 'KeyC' );
		input.r3 = false;
		input.sprint = input.l3;
		input.a = k.has( 'Space' );
		input.b = k.has( 'KeyR' );
		input.x = k.has( 'KeyF' );
		input.y = false;
		input.menu = k.has( 'Tab' );
		input.bank = this.axis( 'KeyA', 'KeyD' );
		const shift = k.has( 'ShiftLeft' ) || k.has( 'ShiftRight' );

		camera.getWorldPosition( input.head.pos );
		camera.getWorldDirection( _v );
		input.head.fwd.copy( _v );
		input.head.yaw = Math.atan2( - _v.x, - _v.z );
		input.head.pitch = Math.asin( THREE.MathUtils.clamp( _v.y, - 1, 1 ) );

		const odm = this.profile === 'odm';
		const sides = [ { btn: 2, grip: 'KeyQ', ox: - 0.28 }, { btn: 0, grip: 'KeyE', ox: 0.28 } ];
		sides.forEach( ( s, i ) => {

			const h = input.hands[ i ];
			const mouse = this.buttons.has( s.btn ) ? 1 : 0;
			h.connected = true;
			h.trigger = odm ? 0 : mouse;
			h.grip = odm ? mouse : ( shift || k.has( s.grip ) ? 1 : 0 );
			h.pull = odm && shift ? 1.5 : 0;
			h.vel.set( 0, 0, 0 );
			h.thumbTouch = true;
			h.indexTouch = h.trigger > 0;
			h.aimOrigin.copy( input.head.pos );
			h.aim.copy( input.head.fwd );
			h.pos.set( s.ox, - 0.35, - 0.3 ).applyMatrix4( camera.matrixWorld );

		} );

	}

}
