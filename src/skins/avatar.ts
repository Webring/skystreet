import * as THREE from 'three';
import { HELMETS, SUITS, knownPart, skinColors, type SkinSpec } from './skins.ts';
import { colors as m3, font, shape } from '../ui/m3.ts';

let shared: ReturnType<typeof makeGeometries> | null = null;

function makeGeometries() {

	const s = ( w: number, h: number ) => new THREE.SphereGeometry( 1, w, h );
	const band = ( phi: number, theta0: number, theta: number ) => new THREE.SphereGeometry( 1, 20, 8, Math.PI * 1.5 - phi / 2, phi, theta0, theta );
	const limb = new THREE.CylinderGeometry( 1, 1, 1, 8, 1 ).translate( 0, 0.5, 0 );
	const geos = {
		sphere: s( 20, 14 ),
		sphereLow: s( 12, 8 ),
		visorBand: band( 1.9, Math.PI / 2 - 0.28, 0.5 ),
		visorFull: band( 2.3, Math.PI / 2 - 0.5, 1.05 ),
		maskLower: band( 2.2, Math.PI / 2 + 0.12, 0.62 ),
		capTop: new THREE.SphereGeometry( 1, 20, 8, 0, Math.PI * 2, 0, Math.PI / 2 - 0.05 ),
		hoodFace: band( 1.5, Math.PI / 2 - 0.55, 1.15 ),
		box: new THREE.BoxGeometry( 1, 1, 1 ),
		cyl: new THREE.CylinderGeometry( 1, 1, 1, 18 ),
		torso: new THREE.CapsuleGeometry( 0.16, 0.3, 4, 14 ),
		hips: new THREE.CapsuleGeometry( 0.135, 0.06, 4, 12 ).rotateZ( Math.PI / 2 ),
		leg: new THREE.CapsuleGeometry( 0.072, 0.62, 4, 10 ),
		limb,
		joint: s( 10, 8 ),
	};
	for ( const g of Object.values( geos ) ) g.userData.shared = true;
	return geos;

}

function geometries() {

	shared ??= makeGeometries();
	return shared;

}

interface Mats {
	main: THREE.MeshLambertMaterial;
	accent: THREE.MeshLambertMaterial;
	visor: THREE.MeshLambertMaterial;
	dark: THREE.MeshLambertMaterial;
}

function part( parent: THREE.Object3D, geo: THREE.BufferGeometry, mat: THREE.Material, pos: [ number, number, number ], scale: [ number, number, number ] | number = 1, rot: [ number, number, number ] = [ 0, 0, 0 ] ) {

	const mesh = new THREE.Mesh( geo, mat );
	mesh.position.set( ...pos );
	if ( typeof scale === 'number' ) mesh.scale.setScalar( scale );
	else mesh.scale.set( ...scale );
	mesh.rotation.set( ...rot );
	parent.add( mesh );
	return mesh;

}

function buildHelmet( style: string, mats: Mats ) {

	const G = geometries();
	const g = new THREE.Group();
	const R = 0.13;
	switch ( knownPart( HELMETS, style ) ) {

		case 'visor':
			part( g, G.sphere, mats.main, [ 0, 0, 0 ], R );
			part( g, G.visorFull, mats.visor, [ 0, 0, 0 ], R * 1.05 );
			part( g, G.box, mats.accent, [ 0, R * 0.98, 0.01 ], [ 0.05, 0.02, 0.22 ] );
			break;
		case 'crest':
			part( g, G.sphere, mats.main, [ 0, 0, 0 ], R );
			part( g, G.visorBand, mats.visor, [ 0, 0, 0 ], R * 1.04 );
			part( g, G.box, mats.accent, [ 0, R * 0.95, 0.02 ], [ 0.022, 0.08, 0.27 ] );
			part( g, G.box, mats.accent, [ 0, R * 0.62, R * 0.85 ], [ 0.022, 0.09, 0.07 ], [ 0.5, 0, 0 ] );
			break;
		case 'mask':
			part( g, G.sphere, mats.main, [ 0, 0, 0 ], R * 0.98 );
			part( g, G.maskLower, mats.accent, [ 0, 0, 0 ], R * 1.03 );
			for ( const x of [ - 0.045, 0.045 ] ) {

				part( g, G.cyl, mats.dark, [ x, 0.02, - R * 0.86 ], [ 0.036, 0.04, 0.036 ], [ Math.PI / 2, 0, 0 ] );
				part( g, G.cyl, mats.visor, [ x, 0.02, - R * 0.86 - 0.021 ], [ 0.03, 0.004, 0.03 ], [ Math.PI / 2, 0, 0 ] );

			}

			part( g, G.box, mats.dark, [ 0, 0.02, - 0.02 ], [ R * 2.02, 0.018, R * 1.7 ] );
			break;
		case 'hood':
			part( g, G.sphere, mats.main, [ 0, 0.01, 0.02 ], [ R * 1.06, R * 1.1, R * 1.18 ] );
			part( g, G.hoodFace, mats.visor, [ 0, - 0.005, - 0.018 ], [ R * 0.96, R * 1.0, R * 0.98 ] );
			part( g, G.box, mats.accent, [ 0, - R * 0.95, 0.03 ], [ 0.2, 0.035, 0.16 ] );
			break;
		case 'cap':
			part( g, G.sphere, mats.main, [ 0, 0, 0 ], R * 0.97 );
			part( g, G.capTop, mats.accent, [ 0, 0.012, 0 ], R * 1.03 );
			part( g, G.box, mats.accent, [ 0, 0.03, - R * 1.12 ], [ 0.17, 0.012, 0.1 ], [ - 0.12, 0, 0 ] );
			part( g, G.visorBand, mats.visor, [ 0, - 0.012, 0 ], [ R * 1.02, R * 0.8, R * 1.02 ] );
			break;
		default:
			part( g, G.sphere, mats.main, [ 0, 0, 0 ], R );
			part( g, G.visorBand, mats.visor, [ 0, 0, 0 ], R * 1.04 );
			part( g, G.box, mats.accent, [ 0, R * 0.55, - R * 0.55 ], [ 0.12, 0.02, 0.05 ], [ 0.8, 0, 0 ] );

	}

	return g;

}

function buildSuit( style: string, mats: Mats, torso: THREE.Object3D ) {

	const G = geometries();
	const g = new THREE.Group();
	switch ( knownPart( SUITS, style ) ) {

		case 'stripe':
			part( g, G.box, mats.accent, [ 0, - 0.3, - 0.155 ], [ 0.06, 0.46, 0.02 ] );
			part( g, G.box, mats.accent, [ 0, - 0.3, 0.155 ], [ 0.06, 0.46, 0.02 ] );
			break;
		case 'chevron':
			part( g, G.box, mats.accent, [ - 0.055, - 0.2, - 0.155 ], [ 0.045, 0.2, 0.02 ], [ 0, 0, 0.7 ] );
			part( g, G.box, mats.accent, [ 0.055, - 0.2, - 0.155 ], [ 0.045, 0.2, 0.02 ], [ 0, 0, - 0.7 ] );
			part( g, G.box, mats.accent, [ - 0.055, - 0.31, - 0.155 ], [ 0.045, 0.2, 0.02 ], [ 0, 0, 0.7 ] );
			part( g, G.box, mats.accent, [ 0.055, - 0.31, - 0.155 ], [ 0.045, 0.2, 0.02 ], [ 0, 0, - 0.7 ] );
			break;
		case 'split':
			part( g, G.cyl, mats.accent, [ 0, - 0.17, 0 ], [ 0.166, 0.15, 0.166 ] );
			part( g, G.cyl, mats.accent, [ 0, - 0.53, 0 ], [ 0.166, 0.05, 0.166 ] );
			break;
		case 'belt':
			part( g, G.cyl, mats.accent, [ 0, - 0.5, 0 ], [ 0.168, 0.055, 0.168 ] );
			part( g, G.box, mats.accent, [ 0, - 0.3, - 0.155 ], [ 0.05, 0.5, 0.02 ], [ 0, 0, 0.55 ] );
			part( g, G.box, mats.dark, [ 0, - 0.5, - 0.168 ], [ 0.07, 0.05, 0.015 ] );
			break;
		default:
			break;

	}

	torso.add( g );
	return g;

}

export interface AvatarPose {
	head: THREE.Vector3;
	headQ: THREE.Quaternion;
	vel: THREE.Vector3;
	seated: boolean;
	seatUp?: THREE.Vector3;
	hands: { visible: boolean; pos: THREE.Vector3; quat: THREE.Quaternion }[];
}

const _up = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _back = new THREE.Vector3();
const _right = new THREE.Vector3();
const _target = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _d = new THREE.Vector3();
const _n = new THREE.Vector3();
const _elbow = new THREE.Vector3();
const _hand = new THREE.Vector3();
const _Y = new THREE.Vector3( 0, 1, 0 );
const UPPER = 0.3, FORE = 0.3;

export class Avatar {

	root: THREE.Group;
	head: THREE.Group;
	body: THREE.Group;
	legs: THREE.Group;
	torso: THREE.Group;
	arms: { upper: THREE.Mesh; fore: THREE.Mesh; elbow: THREE.Mesh; fist: THREE.Mesh }[];
	mats: Mats;
	helmet: THREE.Group | null;
	suit: THREE.Group | null;
	spec: SkinSpec | null;
	down: THREE.Vector3;
	facing: THREE.Vector3;
	ready: boolean;

	constructor( spec: SkinSpec ) {

		const G = geometries();
		this.root = new THREE.Group();
		this.mats = {
			main: new THREE.MeshLambertMaterial(),
			accent: new THREE.MeshLambertMaterial(),
			visor: new THREE.MeshLambertMaterial(),
			dark: new THREE.MeshLambertMaterial( { color: 0x1b1d22 } ),
		};
		this.head = new THREE.Group();
		this.body = new THREE.Group();
		this.torso = new THREE.Group();
		this.legs = new THREE.Group();
		this.root.add( this.head, this.body );
		this.body.add( this.torso, this.legs );
		part( this.body, G.cyl, this.mats.dark, [ 0, 0.02, 0 ], [ 0.05, 0.1, 0.05 ] );
		part( this.torso, G.torso, this.mats.main, [ 0, - 0.32, 0 ] );
		part( this.torso, G.box, this.mats.accent, [ 0, - 0.27, 0.19 ], [ 0.25, 0.3, 0.09 ] );
		for ( const x of [ - 0.2, 0.2 ] ) part( this.torso, G.joint, this.mats.main, [ x, - 0.1, 0 ], 0.075 );
		part( this.legs, G.hips, this.mats.main, [ 0, - 0.62, 0 ] );
		for ( const x of [ - 0.09, 0.09 ] ) {

			part( this.legs, G.leg, this.mats.main, [ x, - 1.03, 0 ] );
			part( this.legs, G.box, this.mats.accent, [ x, - 1.42, - 0.03 ], [ 0.11, 0.09, 0.22 ] );

		}

		this.arms = [ 0, 1 ].map( () => {

			const upper = part( this.root, G.limb, this.mats.main, [ 0, 0, 0 ], [ 0.048, UPPER, 0.048 ] );
			const fore = part( this.root, G.limb, this.mats.main, [ 0, 0, 0 ], [ 0.042, FORE, 0.042 ] );
			const elbow = part( this.root, G.joint, this.mats.main, [ 0, 0, 0 ], 0.05 );
			const fist = part( this.root, G.joint, this.mats.dark, [ 0, 0, 0 ], [ 0.05, 0.05, 0.065 ] );
			return { upper, fore, elbow, fist };

		} );
		this.helmet = null;
		this.suit = null;
		this.spec = null;
		this.down = new THREE.Vector3( 0, - 1, 0 );
		this.facing = new THREE.Vector3( 0, 0, - 1 );
		this.ready = false;
		this.setSkin( spec );

	}

	setSkin( spec: SkinSpec ) {

		const [ main, accent, visor ] = skinColors( spec );
		this.mats.main.color.set( main );
		this.mats.accent.color.set( accent );
		this.mats.visor.color.set( visor );
		this.mats.visor.emissive.set( visor ).multiplyScalar( 0.35 );
		if ( this.spec?.helmet !== spec.helmet || ! this.helmet ) {

			if ( this.helmet ) this.head.remove( this.helmet );
			this.helmet = buildHelmet( spec.helmet, this.mats );
			this.helmet.position.set( 0, 0, 0.06 );
			this.head.add( this.helmet );

		}

		if ( this.spec?.suit !== spec.suit || ! this.suit ) {

			if ( this.suit ) this.torso.remove( this.suit );
			this.suit = buildSuit( spec.suit, this.mats, this.torso );

		}

		this.spec = { ...spec, colors: [ ...spec.colors ] };

	}

	pose( p: AvatarPose, dt: number ) {

		this.head.position.copy( p.head );
		this.head.quaternion.copy( p.headQ );

		if ( p.seated && p.seatUp ) _target.copy( p.seatUp ).negate();
		else {

			_target.set( - p.vel.x * 0.35, - 7, - p.vel.z * 0.35 ).normalize();

		}

		const k = this.ready ? 1 - Math.exp( - dt * 6 ) : 1;
		this.down.lerp( _target, k ).normalize();
		_up.copy( this.down ).negate();
		_fwd.set( 0, 0, - 1 ).applyQuaternion( p.headQ );
		_fwd.addScaledVector( _up, - _fwd.dot( _up ) );
		if ( _fwd.lengthSq() < 1e-4 ) _fwd.copy( this.facing );
		_fwd.normalize();
		this.facing.lerp( _fwd, this.ready ? 1 - Math.exp( - dt * 8 ) : 1 );
		this.facing.addScaledVector( _up, - this.facing.dot( _up ) ).normalize();
		_back.copy( this.facing ).negate();
		_right.crossVectors( _up, _back ).normalize();
		_back.crossVectors( _right, _up );
		_m.makeBasis( _right, _up, _back );
		this.body.quaternion.setFromRotationMatrix( _m );
		_a.set( 0, 0, 0.07 ).applyQuaternion( p.headQ );
		this.body.position.copy( p.head ).add( _a ).addScaledVector( _up, - 0.15 );
		this.legs.visible = ! p.seated;
		this.body.updateMatrix();
		this.ready = true;

		for ( let s = 0; s < 2; s ++ ) {

			const arm = this.arms[ s ];
			const side = s === 0 ? - 1 : 1;
			const shoulder = _a.set( side * 0.2, - 0.1, 0 ).applyMatrix4( this.body.matrix );
			const h = p.hands[ s ];
			const wrist = _b;
			if ( h?.visible ) wrist.set( 0, 0, 0.07 ).applyQuaternion( h.quat ).add( h.pos );
			else wrist.copy( shoulder ).addScaledVector( _up, - 0.55 ).addScaledVector( _right, side * 0.08 ).addScaledVector( this.facing, 0.05 );
			const dir = _c.subVectors( wrist, shoulder );
			let len = dir.length();
			if ( len > UPPER + FORE - 0.005 ) {

				dir.multiplyScalar( ( UPPER + FORE - 0.005 ) / len );
				len = UPPER + FORE - 0.005;

			}

			if ( len < 1e-3 ) dir.copy( _up ).multiplyScalar( - 0.1 );
			const reach = Math.max( len, 1e-3 );
			const a = ( UPPER * UPPER - FORE * FORE + reach * reach ) / ( 2 * reach );
			const bend = Math.sqrt( Math.max( 0, UPPER * UPPER - a * a ) );
			const n = _n.copy( dir ).normalize();
			const hint = _d.copy( _up ).multiplyScalar( - 0.7 ).addScaledVector( _right, side * 0.5 ).addScaledVector( this.facing, - 0.2 );
			hint.addScaledVector( n, - hint.dot( n ) );
			if ( hint.lengthSq() < 1e-6 ) hint.copy( _right ).multiplyScalar( side );
			hint.normalize();
			const elbow = _elbow.copy( shoulder ).addScaledVector( n, a ).addScaledVector( hint, bend );
			const hand = _hand.copy( shoulder ).add( dir );
			this.limb( arm.upper, shoulder, elbow );
			this.limb( arm.fore, elbow, hand );
			arm.elbow.position.copy( elbow );
			arm.fist.position.copy( hand );
			arm.fist.quaternion.copy( arm.fore.quaternion );

		}

	}

	private limb( mesh: THREE.Mesh, from: THREE.Vector3, to: THREE.Vector3 ) {

		const d = _target.subVectors( to, from );
		const len = d.length();
		mesh.position.copy( from );
		if ( len > 1e-5 ) mesh.quaternion.setFromUnitVectors( _Y, d.divideScalar( len ) );
		mesh.scale.y = Math.max( len, 1e-3 );

	}

	showFists( left: boolean, right: boolean ) {

		this.arms[ 0 ].fist.visible = left;
		this.arms[ 1 ].fist.visible = right;

	}

	dispose() {

		for ( const mat of Object.values( this.mats ) ) mat.dispose();

	}

}

export class NameTag {

	sprite: THREE.Sprite;
	canvas: HTMLCanvasElement;
	tex: THREE.CanvasTexture;
	key: string;

	constructor() {

		this.canvas = document.createElement( 'canvas' );
		this.canvas.width = 512;
		this.canvas.height = 112;
		this.tex = new THREE.CanvasTexture( this.canvas );
		this.tex.colorSpace = THREE.SRGBColorSpace;
		this.sprite = new THREE.Sprite( new THREE.SpriteMaterial( { map: this.tex, depthTest: false, depthWrite: false, fog: false, transparent: true } ) );
		this.sprite.renderOrder = 14;
		this.sprite.scale.set( 1.5, 0.328, 1 );
		this.key = '';

	}

	set( name: string, accent: string, detail = '' ) {

		const key = `${name}|${accent}|${detail}`;
		if ( key === this.key ) return;
		this.key = key;
		const c = this.canvas.getContext( '2d' );
		if ( ! c ) return;
		const m = m3();
		c.clearRect( 0, 0, 512, 112 );
		font( c, 44, 700 );
		const nameW = Math.min( c.measureText( name ).width, 360 );
		font( c, 30, 500 );
		const detailW = detail ? Math.min( c.measureText( detail ).width, 160 ) + 18 : 0;
		const w = Math.min( 504, nameW + detailW + 96 );
		const x0 = ( 512 - w ) / 2;
		c.fillStyle = 'rgba(17,19,26,0.78)';
		shape( c, x0, 8, w, 96, 48 );
		c.fill();
		c.fillStyle = accent;
		c.beginPath();
		c.arc( x0 + 44, 56, 16, 0, Math.PI * 2 );
		c.fill();
		c.textBaseline = 'middle';
		c.textAlign = 'left';
		font( c, 44, 700 );
		c.fillStyle = m.onSurface;
		c.fillText( name, x0 + 74, 58, 360 );
		if ( detail ) {

			font( c, 30, 500 );
			c.fillStyle = m.onSurfaceVariant;
			c.fillText( detail, x0 + 74 + nameW + 18, 60, 160 );

		}

		this.tex.needsUpdate = true;

	}

	dispose() {

		this.tex.dispose();
		this.sprite.material.dispose();

	}

}
