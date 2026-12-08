import * as THREE from 'three';
import { Avatar } from './avatar.ts';
import type { SkinSpec } from './skins.ts';

const _head = new THREE.Vector3( 0, 1.62, 0 );
const _q = new THREE.Quaternion();
const _y = new THREE.Vector3( 0, 1, 0 );
const _zero = new THREE.Vector3();
const NO_HANDS = [
	{ visible: false, pos: new THREE.Vector3(), quat: new THREE.Quaternion() },
	{ visible: false, pos: new THREE.Vector3(), quat: new THREE.Quaternion() },
];

export class SkinPreview {

	canvas: HTMLCanvasElement;
	renderer: THREE.WebGLRenderer | null;
	scene: THREE.Scene;
	camera: THREE.PerspectiveCamera;
	avatar: Avatar;
	angle: number;
	inView: boolean;
	dirty: boolean;
	wait: number;
	failed: string | null;

	constructor( canvas: HTMLCanvasElement, spec: SkinSpec ) {

		this.canvas = canvas;
		this.renderer = null;
		this.scene = new THREE.Scene();
		this.scene.add( new THREE.HemisphereLight( 0xdfeeff, 0x4b4640, 1.6 ) );
		const sun = new THREE.DirectionalLight( 0xfff1dc, 2.2 );
		sun.position.set( 1.5, 3, 2.5 );
		this.scene.add( sun );
		this.camera = new THREE.PerspectiveCamera( 30, 3 / 4, 0.1, 20 );
		this.camera.position.set( 0, 1.05, 3.9 );
		this.camera.lookAt( 0, 0.86, 0 );
		this.avatar = new Avatar( spec );
		this.scene.add( this.avatar.root );
		this.angle = Math.PI - 0.6;
		this.inView = false;
		this.dirty = true;
		this.wait = 0;
		this.failed = null;
		if ( typeof IntersectionObserver !== 'undefined' ) {

			new IntersectionObserver( ( entries ) => {

				this.inView = entries.some( ( e ) => e.isIntersecting );

			} ).observe( canvas );

		} else this.inView = true;

	}

	set( spec: SkinSpec ) {

		this.avatar.setSkin( spec );
		this.dirty = true;

	}

	private ensureRenderer() {

		if ( this.renderer || this.failed ) return this.renderer;
		try {

			this.renderer = new THREE.WebGLRenderer( { canvas: this.canvas, antialias: true, alpha: true } );

		} catch ( e ) {

			this.failed = ( e as Error ).message;
			console.warn( 'превью скина не запустилось:', e );
			this.canvas.replaceWith( Object.assign( document.createElement( 'p' ), { className: 'skin-preview-off', textContent: 'Превью недоступно в этом браузере' } ) );
			return null;

		}

		this.renderer.setPixelRatio( Math.min( window.devicePixelRatio, 2 ) );
		return this.renderer;

	}

	update( dt: number, active: boolean ) {

		if ( ! active || ! this.inView ) return;
		this.wait -= dt;
		if ( this.wait > 0 && ! this.dirty ) return;
		const step = Math.max( dt, 1 / 30 - this.wait );
		this.wait = 1 / 30;
		this.dirty = false;
		const r = this.ensureRenderer();
		if ( ! r ) return;
		const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
		if ( w && h && ( this.canvas.width !== Math.round( w * r.getPixelRatio() ) || this.canvas.height !== Math.round( h * r.getPixelRatio() ) ) ) {

			r.setSize( w, h, false );
			this.camera.aspect = w / h;
			this.camera.updateProjectionMatrix();

		}

		this.angle += step * 0.5;
		_q.setFromAxisAngle( _y, this.angle );
		this.avatar.pose( { head: _head, headQ: _q, vel: _zero, seated: false, hands: NO_HANDS }, 1 );
		r.render( this.scene, this.camera );

	}

}
