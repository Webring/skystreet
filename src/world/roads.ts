import * as THREE from 'three';
import type { HeightField } from '../physics/heightfield.ts';
import type { XZ } from './buildings.ts';
import type { WorldRoad } from './flymap/format.ts';
import { attachCraterCutout, type CraterUniforms } from './crater.ts';

// Дороги из OSM (scripts/build-osm-map.ts → data.roads): ленты точно по треугольникам рельефа,
// разметка, «зебры» на переходах и трамвайные рельсы. Только картинка: ездим по рельефу.
// Ленты рисуются без записи глубины поверх земли (polygonOffset), порядок — от дорожек к магистралям,
// поэтому на перекрёстках ничего не мерцает.

const STEP_NEAR = 7; // м — шаг разбиения, чтобы лента повторяла рельеф (ячейка рельефа ~22 м)
const STEP_MID = 20;
const KIND_COLOR = [ 0x4b4e53, 0x55585c, 0x5f6164, 0x9c978d, 0x7e7c78 ];
const KIND_DY = [ 0.1, 0.09, 0.08, 0.06, 0.095 ];
const DRAW_ORDER = [ 3, 2, 1, 4, 0 ]; // дорожки → проезды → улицы → трамвай → магистрали

function noiseTexture( base: number, spread: number, size = 256, tiles = 0 ) {

	const c = document.createElement( 'canvas' );
	c.width = c.height = size;
	const ctx = c.getContext( '2d' )!;
	const img = ctx.createImageData( size, size );
	let seed = 7;
	const rnd = () => ( seed = ( seed * 16807 ) % 2147483647 ) / 2147483647;
	for ( let i = 0; i < size * size; i ++ ) {

		const v = base + ( rnd() - 0.5 ) * spread;
		img.data[ i * 4 ] = img.data[ i * 4 + 1 ] = img.data[ i * 4 + 2 ] = v;
		img.data[ i * 4 + 3 ] = 255;

	}

	ctx.putImageData( img, 0, 0 );
	if ( tiles ) {

		// плитка для тротуаров
		ctx.strokeStyle = 'rgba(60,60,60,0.35)';
		ctx.lineWidth = 2;
		const s = size / tiles;
		for ( let k = 0; k <= tiles; k ++ ) {

			ctx.beginPath();
			ctx.moveTo( 0, k * s );
			ctx.lineTo( size, k * s );
			ctx.moveTo( k * s, 0 );
			ctx.lineTo( k * s, size );
			ctx.stroke();

		}

	} else {

		// пятна и заплатки на асфальте
		for ( let k = 0; k < 14; k ++ ) {

			ctx.fillStyle = `rgba(${rnd() < 0.5 ? '20,20,20' : '120,120,120'},${0.05 + rnd() * 0.07})`;
			ctx.beginPath();
			ctx.ellipse( rnd() * size, rnd() * size, 10 + rnd() * 40, 6 + rnd() * 20, rnd() * 3, 0, Math.PI * 2 );
			ctx.fill();

		}

	}

	const tex = new THREE.CanvasTexture( c );
	tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
	tex.colorSpace = THREE.SRGBColorSpace;
	return tex;

}

class Builder {

	pos: number[];
	uv: number[];
	col: number[];
	idx: number[];

	constructor() {

		this.pos = [];
		this.uv = [];
		this.col = [];
		this.idx = [];

	}

	get count() {

		return this.pos.length / 3;

	}

	geometry() {

		const g = new THREE.BufferGeometry();
		g.setAttribute( 'position', new THREE.Float32BufferAttribute( this.pos, 3 ) );
		g.setAttribute( 'uv', new THREE.Float32BufferAttribute( this.uv, 2 ) );
		if ( this.col.length ) g.setAttribute( 'color', new THREE.Float32BufferAttribute( this.col, 3 ) );
		g.setIndex( this.idx );
		g.computeVertexNormals();
		g.computeBoundingSphere();
		return g;

	}

}

// Разбить полилинию на точки через ≤ step метров
function resample( pts: XZ[], step: number ) {

	const out = [ pts[ 0 ] ];
	for ( let i = 1; i < pts.length; i ++ ) {

		const [ x0, z0 ] = pts[ i - 1 ], [ x1, z1 ] = pts[ i ];
		const n = Math.max( 1, Math.ceil( Math.hypot( x1 - x0, z1 - z0 ) / step ) );
		for ( let k = 1; k <= n; k ++ ) out.push( [ x0 + ( x1 - x0 ) * k / n, z0 + ( z1 - z0 ) * k / n ] );

	}

	return out;

}

// Нормали (влево от направления) и множители «митры» в каждой точке
function normals( pts: XZ[] ) {

	const N: XZ[] = [];
	for ( let i = 0; i < pts.length; i ++ ) {

		const a = pts[ Math.max( 0, i - 1 ) ], b = pts[ Math.min( pts.length - 1, i + 1 ) ];
		let tx = b[ 0 ] - a[ 0 ], tz = b[ 1 ] - a[ 1 ];
		const l = Math.hypot( tx, tz ) || 1;
		tx /= l;
		tz /= l;
		let scale = 1;
		if ( i > 0 && i < pts.length - 1 ) {

			const p = pts[ i - 1 ], c = pts[ i ];
			const sx = c[ 0 ] - p[ 0 ], sz = c[ 1 ] - p[ 1 ], sl = Math.hypot( sx, sz ) || 1;
			const dot = ( - tz ) * ( - sz / sl ) + tx * ( sx / sl );
			scale = Math.min( 2, 1 / Math.max( 0.5, dot ) );

		}

		N.push( [ - tz * scale, tx * scale ] );

	}

	return N;

}

function ribbon( B: Builder, pts: XZ[], w: number, dy: number, color: number, hf: HeightField, { extend = 0, uScale = 0.25, vScale = 0.25, step = STEP_NEAR } = {} ) {

	if ( pts.length < 2 ) return;
	pts = pts.map( ( p ): XZ => [ p[ 0 ], p[ 1 ] ] );
	if ( extend > 0 ) {

		// продлеваем концы, чтобы на стыках не было щелей
		for ( const [ i, j ] of [ [ 0, 1 ], [ pts.length - 1, pts.length - 2 ] ] ) {

			const dx = pts[ i ][ 0 ] - pts[ j ][ 0 ], dz = pts[ i ][ 1 ] - pts[ j ][ 1 ], l = Math.hypot( dx, dz ) || 1;
			pts[ i ][ 0 ] += dx / l * extend;
			pts[ i ][ 1 ] += dz / l * extend;

		}

	}

	const P = resample( pts, step );
	const N = normals( P );
	const c = new THREE.Color( color );
	const base = B.count;
	let s = 0;
	for ( let i = 0; i < P.length; i ++ ) {

		if ( i > 0 ) s += Math.hypot( P[ i ][ 0 ] - P[ i - 1 ][ 0 ], P[ i ][ 1 ] - P[ i - 1 ][ 1 ] );
		for ( const side of [ 1, - 1 ] ) {

			const x = P[ i ][ 0 ] + N[ i ][ 0 ] * w / 2 * side, z = P[ i ][ 1 ] + N[ i ][ 1 ] * w / 2 * side;
			B.pos.push( x, hf.at( x, z ) + dy, z );
			B.uv.push( side > 0 ? 0 : w * uScale, s * vScale );
			B.col.push( c.r, c.g, c.b );

		}

		if ( i > 0 ) {

			const a = base + ( i - 1 ) * 2;
			B.idx.push( a, a + 2, a + 1, a + 1, a + 2, a + 3 );

		}

	}

}

// Сетка перекрёстков: возле них разметку не рисуем
function junctionIndex( flat: number[] ) {

	const cell = 16, map = new Map<string, number[]>();
	for ( let i = 0; i < flat.length; i += 2 ) {

		const k = Math.floor( flat[ i ] / cell ) + ',' + Math.floor( flat[ i + 1 ] / cell );
		if ( ! map.has( k ) ) map.set( k, [] );
		map.get( k )!.push( flat[ i ], flat[ i + 1 ] );

	}

	return ( x: number, z: number, r: number ) => {

		const cx = Math.floor( x / cell ), cz = Math.floor( z / cell );
		for ( let i = - 1; i <= 1; i ++ ) for ( let j = - 1; j <= 1; j ++ ) {

			const list = map.get( ( cx + i ) + ',' + ( cz + j ) );
			if ( ! list ) continue;
			for ( let k = 0; k < list.length; k += 2 ) if ( Math.hypot( list[ k ] - x, list[ k + 1 ] - z ) < r ) return true;

		}

		return false;

	};

}

// Линия разметки со смещением off от оси; keep(s, x, z) — рисовать ли в этой точке
function markLine( B: Builder, P: XZ[], N: XZ[], off: number, width: number, dy: number, hf: HeightField, keep: ( s: number, x: number, z: number ) => boolean ) {

	let run: XZ[] = [];
	let s = 0;
	const flush = () => {

		if ( run.length >= 2 ) ribbon( B, run, width, dy, 0xffffff, hf, { uScale: 0, vScale: 0 } );
		run = [];

	};

	for ( let i = 0; i < P.length; i ++ ) {

		if ( i > 0 ) s += Math.hypot( P[ i ][ 0 ] - P[ i - 1 ][ 0 ], P[ i ][ 1 ] - P[ i - 1 ][ 1 ] );
		const x = P[ i ][ 0 ] + N[ i ][ 0 ] * off, z = P[ i ][ 1 ] + N[ i ][ 1 ] * off;
		if ( keep( s, x, z ) ) run.push( [ x, z ] );
		else flush();

	}

	flush();

}

// Сетка отрезков дорог: разметка одной дороги не должна залезать на асфальт другой
// (съезды, слияния, параллельные куски одной улицы)
function roadSegmentIndex( roads: WorldRoad[] ) {

	const cell = 24, map = new Map<string, number[][]>();
	roads.forEach( ( r, ri ) => {

		if ( r.k > 2 ) return;
		const hw = r.w / 2;
		for ( let i = 2; i < r.p.length; i += 2 ) {

			const s = [ r.p[ i - 2 ], r.p[ i - 1 ], r.p[ i ], r.p[ i + 1 ], hw, ri ];
			const x0 = Math.floor( ( Math.min( s[ 0 ], s[ 2 ] ) - hw ) / cell ), x1 = Math.floor( ( Math.max( s[ 0 ], s[ 2 ] ) + hw ) / cell );
			const z0 = Math.floor( ( Math.min( s[ 1 ], s[ 3 ] ) - hw ) / cell ), z1 = Math.floor( ( Math.max( s[ 1 ], s[ 3 ] ) + hw ) / cell );
			for ( let a = x0; a <= x1; a ++ ) for ( let b = z0; b <= z1; b ++ ) {

				const k = a + ',' + b;
				if ( ! map.has( k ) ) map.set( k, [] );
				map.get( k )!.push( s );

			}

		}

	} );
	return ( x: number, z: number, self: number ) => {

		const list = map.get( Math.floor( x / cell ) + ',' + Math.floor( z / cell ) );
		if ( ! list ) return false;
		for ( const [ ax, az, bx, bz, hw, ri ] of list ) {

			if ( ri === self ) continue;
			const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1;
			const t = Math.max( 0, Math.min( 1, ( ( x - ax ) * dx + ( z - az ) * dz ) / l2 ) );
			if ( Math.hypot( ax + dx * t - x, az + dz * t - z ) < hw - 0.2 ) return true;

		}

		return false;

	};

}

export interface RoadMaterials {
	pavers: THREE.MeshLambertMaterial;
	asphalt: THREE.MeshLambertMaterial;
	rails: THREE.MeshLambertMaterial;
	marks: THREE.MeshLambertMaterial;
	dispose(): void;
}

export function createRoadMaterials( anisotropy = 8, craters?: CraterUniforms ): RoadMaterials {

	const init = ( mat: THREE.MeshLambertMaterial ) => {

		mat.depthWrite = false;
		mat.polygonOffset = true;
		mat.polygonOffsetFactor = - 2;
		mat.userData.shared = true;
		if ( craters ) attachCraterCutout( mat, craters );
		return mat;

	};

	const aTex = noiseTexture( 228, 40 );
	aTex.anisotropy = anisotropy;
	const pTex = noiseTexture( 236, 22, 256, 4 );
	pTex.anisotropy = anisotropy;
	const pavers = init( new THREE.MeshLambertMaterial( { map: pTex, vertexColors: true } ) );
	pavers.polygonOffsetUnits = - 4;
	const asphalt = init( new THREE.MeshLambertMaterial( { map: aTex, vertexColors: true } ) );
	asphalt.polygonOffsetUnits = - 6;
	const rails = init( new THREE.MeshLambertMaterial( { color: 0x4a4b4f } ) );
	rails.polygonOffsetUnits = - 8;
	const marks = init( new THREE.MeshLambertMaterial( { color: 0xe9e9e4 } ) );
	marks.polygonOffsetUnits = - 8;

	return {
		pavers,
		asphalt,
		rails,
		marks,
		dispose() {

			aTex.dispose();
			pTex.dispose();
			pavers.dispose();
			asphalt.dispose();
			rails.dispose();
			marks.dispose();

		},
	};

}

export interface RoadChunkItem {
	road: WorldRoad;
	id: number;
}

export type NearJunctionFn = ( x: number, z: number, r: number ) => boolean;
export type OnOtherRoadFn = ( x: number, z: number, self: number ) => boolean;

export function buildRoadChunk(
	items: RoadChunkItem[],
	crossings: number[],
	nearJ: NearJunctionFn,
	onOther: OnOtherRoadFn,
	hf: HeightField,
	mats: RoadMaterials,
	near: boolean,
): THREE.Mesh[] {

	const step = near ? STEP_NEAR : STEP_MID;
	const asphalt = new Builder(), pavers = new Builder(), marks = new Builder(), rails = new Builder();

	for ( const k of DRAW_ORDER ) {

		if ( ! near && k !== 0 && k !== 1 && k !== 4 ) continue;
		for ( const item of items ) {

			const r = item.road;
			if ( r.k !== k ) continue;
			const pts: XZ[] = [];
			for ( let i = 0; i < r.p.length; i += 2 ) pts.push( [ r.p[ i ], r.p[ i + 1 ] ] );
			const B = k === 3 ? pavers : asphalt;
			ribbon( B, pts, r.w, KIND_DY[ k ], KIND_COLOR[ k ], hf, { extend: Math.min( r.w * 0.5, 3 ), step } );
			if ( near && k === 4 ) {

				const P = resample( pts, STEP_NEAR ), N = normals( P );
				for ( const off of [ - 0.762, 0.762 ] ) markLine( rails, P, N, off, 0.08, 0.12, hf, () => true );

			}

		}

	}

	if ( near ) {

		for ( const item of items ) {

			const r = item.road;
			if ( r.k !== 0 || ! r.m ) continue;
			const pts: XZ[] = [];
			for ( let i = 0; i < r.p.length; i += 2 ) pts.push( [ r.p[ i ], r.p[ i + 1 ] ] );
			const P = resample( pts, 1 ), N = normals( P );
			const P3 = resample( pts, 3 ), N3 = normals( P3 );
			const clear = r.w * 0.6 + 3;
			const solid = ( s: number, x: number, z: number ) => ! nearJ( x, z, clear ) && ! onOther( x, z, item.id );
			const dashed = ( s: number, x: number, z: number ) => s % 9 < 3 && solid( s, x, z );
			const edge = r.w / 2 - 0.35;
			markLine( marks, P3, N3, edge, 0.12, 0.13, hf, solid );
			markLine( marks, P3, N3, - edge, 0.12, 0.13, hf, solid );
			if ( r.m === 1 ) markLine( marks, P, N, 0, 0.14, 0.13, hf, dashed );
			else if ( r.m === 2 ) {

				markLine( marks, P3, N3, 0.12, 0.12, 0.13, hf, solid );
				markLine( marks, P3, N3, - 0.12, 0.12, 0.13, hf, solid );

			} else if ( r.m === 3 ) {

				const lanes = Math.max( 2, r.l );
				for ( let k = 1; k < lanes; k ++ ) markLine( marks, P, N, - r.w / 2 + ( r.w * k ) / lanes, 0.12, 0.13, hf, dashed );

			}

		}

		const placed = new Map<string, number[][]>();
		const STRIPE_GAP = 1.6;
		for ( let i = 0; i < crossings.length; i += 4 ) {

			const [ x, z, a, w ] = [ crossings[ i ], crossings[ i + 1 ], crossings[ i + 2 ], crossings[ i + 3 ] ];
			const dx = Math.cos( a ), dz = Math.sin( a ), nx = - dz, nz = dx;
			const n = Math.max( 2, Math.floor( ( w - 0.6 ) / 1.0 ) );
			for ( let k = 0; k < n; k ++ ) {

				const off = - ( n - 1 ) / 2 + k;
				const cx = x + nx * off, cz = z + nz * off;
				const gx = Math.floor( cx / STRIPE_GAP ), gz = Math.floor( cz / STRIPE_GAP );
				let busy = false;
				for ( let u = - 1; u <= 1 && ! busy; u ++ ) for ( let v = - 1; v <= 1 && ! busy; v ++ ) {

					busy = ( placed.get( `${gx + u},${gz + v}` ) ?? [] ).some( ( p ) => p[ 2 ] !== i && Math.hypot( p[ 0 ] - cx, p[ 1 ] - cz ) < STRIPE_GAP );

				}

				if ( busy ) continue;
				const cell = `${gx},${gz}`;
				if ( ! placed.has( cell ) ) placed.set( cell, [] );
				placed.get( cell )!.push( [ cx, cz, i ] );
				ribbon( marks, [ [ cx - dx * 1.5, cz - dz * 1.5 ], [ cx + dx * 1.5, cz + dz * 1.5 ] ], 0.5, 0.135, 0xffffff, hf, { uScale: 0, vScale: 0 } );

			}

		}

	}

	const meshes: THREE.Mesh[] = [];
	const emit = ( B: Builder, mat: THREE.MeshLambertMaterial, order: number ) => {

		if ( ! B.count ) return;
		const m = new THREE.Mesh( B.geometry(), mat );
		m.renderOrder = order;
		m.frustumCulled = true;
		meshes.push( m );

	};

	emit( pavers, mats.pavers, 1 );
	emit( asphalt, mats.asphalt, 2 );
	emit( rails, mats.rails, 3 );
	emit( marks, mats.marks, 3 );
	return meshes;

}

export function buildRoads( data: { roads?: WorldRoad[]; junctions?: number[]; crossings?: number[] }, hf: HeightField, { anisotropy = 8, craters }: { anisotropy?: number; craters?: CraterUniforms } = {} ) {

	const group = new THREE.Group();
	group.name = 'roads';
	const roads = data.roads || [];
	if ( ! roads.length ) return { group, count: 0 };

	const mats = createRoadMaterials( anisotropy, craters );
	const items = roads.map( ( road, id ) => ( { road, id } ) );
	const nearJ = junctionIndex( data.junctions || [] );
	const onOther = roadSegmentIndex( roads );
	const meshes = buildRoadChunk( items, data.crossings || [], nearJ, onOther, hf, mats, true );
	for ( const m of meshes ) {

		m.frustumCulled = false;
		group.add( m );

	}

	return { group, count: roads.length };

}
