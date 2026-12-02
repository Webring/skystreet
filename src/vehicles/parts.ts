import * as THREE from 'three';
import { colors, font, shape } from '../ui/m3.ts';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

// Общие детали процедурных моделей транспорта.
const _v = new THREE.Vector3();

export const lam = ( color: number, extra: THREE.MeshLambertMaterialParameters = {} ) => new THREE.MeshLambertMaterial( { color, ...extra } );
export const GLASS = new THREE.MeshLambertMaterial( { color: 0xa9cfe0, transparent: true, opacity: 0.22, depthWrite: false, side: THREE.DoubleSide } );
export const DARK = lam( 0x24262b );
export const TRIM = lam( 0x3a3d44 );
export const SEAT = lam( 0x3b3631 );
export const TYRE = lam( 0x1c1c1e );

export function box( parent: THREE.Object3D, w: number, h: number, d: number, m: THREE.Material, x = 0, y = 0, z = 0, round = 0 ) {

	const geo = round ? new RoundedBoxGeometry( w, h, d, 2, round ) : new THREE.BoxGeometry( w, h, d );
	const mesh = new THREE.Mesh( geo, m );
	mesh.position.set( x, y, z );
	parent.add( mesh );
	return mesh;

}

// Стойка/балка между двумя точками
export function strut( parent: THREE.Object3D, a: THREE.Vector3, b: THREE.Vector3, r: number, m: THREE.Material ) {

	const d = _v.subVectors( b, a );
	const len = d.length();
	const mesh = new THREE.Mesh( new THREE.CylinderGeometry( r, r, len, 6 ), m );
	mesh.position.copy( a ).addScaledVector( d, 0.5 );
	mesh.quaternion.setFromUnitVectors( new THREE.Vector3( 0, 1, 0 ), d.normalize() );
	parent.add( mesh );
	return mesh;

}

export function seat( parent: THREE.Object3D, x: number, y: number, z: number, w = 0.5 ) {

	box( parent, w, 0.12, 0.5, SEAT, x, y, z, 0.04 );
	const back = box( parent, w, 0.62, 0.12, SEAT, x, y + 0.34, z + 0.27, 0.04 );
	back.rotation.x = 0.18;

}

// Экран приборов (canvas)
// Экран-canvas на плоскости w × h метров
export interface Screen { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D; tex: THREE.CanvasTexture; mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial> }

export function makeScreen( w: number, h: number ): Screen {

	const canvas = document.createElement( 'canvas' );
	canvas.width = 512;
	canvas.height = Math.round( 512 * h / w );
	const tex = new THREE.CanvasTexture( canvas );
	tex.colorSpace = THREE.SRGBColorSpace;
	const mesh = new THREE.Mesh( new THREE.PlaneGeometry( w, h ), new THREE.MeshBasicMaterial( { map: tex, fog: false } ) );
	return { canvas, ctx: canvas.getContext( '2d' )!, tex, mesh };

}

export function makeLabel( text: string ) {

	const canvas = document.createElement( 'canvas' );
	canvas.width = 512;
	canvas.height = 128;
	const c = canvas.getContext( '2d' )!;
	const m = colors();
	c.fillStyle = m.surfaceContainerHigh;
	shape( c, 4, 4, 504, 120, 60 );
	c.fill();
	font( c, 54, 700 );
	c.fillStyle = m.onSurface;
	c.textAlign = 'center';
	c.textBaseline = 'middle';
	c.fillText( text, 256, 66, 460 );
	const tex = new THREE.CanvasTexture( canvas );
	tex.colorSpace = THREE.SRGBColorSpace;
	const sprite = new THREE.Sprite( new THREE.SpriteMaterial( { map: tex, depthTest: false, fog: false } ) );
	sprite.scale.set( 1.6, 0.4, 1 );
	sprite.renderOrder = 15;
	sprite.visible = false;
	return sprite;

}

// Фюзеляж «лофтом»: сечения-суперэллипсы { z, cy, hw, hh } по оси Z. Торцы закрываются.
export function loft( sections: { z: number; cy: number; hw: number; hh: number }[], mat: THREE.Material, { n = 20, p = 2.6, capStart = true, capEnd = true } = {} ) {

	const pos: number[] = [];
	const idx: number[] = [];
	const e = 2 / p;
	for ( const sct of sections ) {

		for ( let i = 0; i < n; i ++ ) {

			const a = ( i / n ) * Math.PI * 2;
			const c = Math.cos( a ), s = Math.sin( a );
			pos.push( Math.sign( c ) * Math.abs( c ) ** e * sct.hw, sct.cy + Math.sign( s ) * Math.abs( s ) ** e * sct.hh, sct.z );

		}

	}

	for ( let k = 0; k < sections.length - 1; k ++ ) for ( let i = 0; i < n; i ++ ) {

		const a = k * n + i, b = k * n + ( i + 1 ) % n, c = a + n, d = b + n;
		// обход так, чтобы нормали смотрели наружу (сечения идут вдоль +Z)
		idx.push( a, b, c, b, d, c );

	}

	const capAt = ( k: number, flip: boolean ) => {

		const center = pos.length / 3;
		const sct = sections[ k ];
		pos.push( 0, sct.cy, sct.z );
		for ( let i = 0; i < n; i ++ ) {

			const a = k * n + i, b = k * n + ( i + 1 ) % n;
			if ( flip ) idx.push( center, a, b );
			else idx.push( center, b, a );

		}

	};

	if ( capStart ) capAt( 0, false );
	if ( capEnd ) capAt( sections.length - 1, true );
	const g = new THREE.BufferGeometry();
	g.setAttribute( 'position', new THREE.Float32BufferAttribute( pos, 3 ) );
	g.setIndex( idx );
	g.computeVertexNormals();
	return new THREE.Mesh( g, mat );

}

// Плоская деталь по контуру в плане (x, z) толщиной t вверх от y0: крыло, стабилизатор
export function planform( points: number[][], t: number, y0: number, mat: THREE.Material ) {

	const shape = new THREE.Shape( points.map( ( [ x, z ] ) => new THREE.Vector2( x, - z ) ) );
	const g = new THREE.ExtrudeGeometry( shape, { depth: t, bevelEnabled: false } );
	g.rotateX( - Math.PI / 2 );
	g.translate( 0, y0, 0 );
	g.computeVertexNormals();
	return new THREE.Mesh( g, mat );

}

// Плоская деталь по контуру в боковой проекции (z, y) толщиной t по X: киль
export function profile( points: number[][], t: number, mat: THREE.Material ) {

	const shape = new THREE.Shape( points.map( ( [ z, y ] ) => new THREE.Vector2( - z, y ) ) );
	const g = new THREE.ExtrudeGeometry( shape, { depth: t, bevelEnabled: false } );
	g.rotateY( Math.PI / 2 );
	g.translate( - t / 2, 0, 0 );
	g.computeVertexNormals();
	return new THREE.Mesh( g, mat );

}
