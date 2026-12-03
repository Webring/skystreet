// Бинарный кодек карты .flymap v2 (браузерный: только TypedArray, DataView, TextEncoder/TextDecoder).
// Формат world.bin: SoA-колонки + пространственная сортировка Мортона + дельты + ZigZag Varint.
// Формат terrain.q16: 16-битное квантование высот с 2D-предиктором и int16-дельтами.

import type { Bounds, WorldArea, WorldBarrier, WorldBuilding, WorldData, WorldRoad } from './format.ts';
import { BandedRing } from '../bandedRing.ts';

const MAGIC = 0x57594c46; // 'FLYW' в little-endian (0x46, 0x4c, 0x59, 0x57)
const BIN_VERSION = 1;
const FLAG_PROCEDURAL_TREES = 1;
const FLAG_COMPUTED_JUNCTIONS = 2;

const te = new TextEncoder();
const td = new TextDecoder();

// ---------- Буфер чтения/записи и ZigZag Varint ----------

class ByteWriter {

	buf: Uint8Array<ArrayBuffer>;
	len: number;

	constructor( initial = 4096 ) {

		this.buf = new Uint8Array( new ArrayBuffer( initial ) );
		this.len = 0;

	}

	ensure( extra: number ) {

		if ( this.len + extra <= this.buf.length ) return;
		let cap = this.buf.length;
		while ( cap < this.len + extra ) cap *= 2;
		const next = new Uint8Array( new ArrayBuffer( cap ) );
		next.set( this.buf.subarray( 0, this.len ) );
		this.buf = next;

	}

	writeU8( v: number ) {

		this.ensure( 1 );
		this.buf[ this.len ++ ] = v & 0xff;

	}

	writeU16LE( v: number ) {

		this.ensure( 2 );
		this.buf[ this.len ++ ] = v & 0xff;
		this.buf[ this.len ++ ] = ( v >>> 8 ) & 0xff;

	}

	writeU32LE( v: number ) {

		this.ensure( 4 );
		this.buf[ this.len ++ ] = v & 0xff;
		this.buf[ this.len ++ ] = ( v >>> 8 ) & 0xff;
		this.buf[ this.len ++ ] = ( v >>> 16 ) & 0xff;
		this.buf[ this.len ++ ] = ( v >>> 24 ) & 0xff;

	}

	writeUVarint( v: number ) {

		let n = Math.max( 0, Math.round( v ) );
		this.ensure( 8 );
		while ( n >= 0x80 ) {

			this.buf[ this.len ++ ] = ( n & 0x7f ) | 0x80;
			n = Math.floor( n / 128 );

		}

		this.buf[ this.len ++ ] = n;

	}

	writeSVarint( v: number ) {

		const n = Math.round( v );
		this.writeUVarint( n >= 0 ? n * 2 : - n * 2 - 1 );

	}

	writeBytes( src: Uint8Array ) {

		this.ensure( src.byteLength );
		this.buf.set( src, this.len );
		this.len += src.byteLength;

	}

	finish(): Uint8Array<ArrayBuffer> {

		const out = new Uint8Array( new ArrayBuffer( this.len ) );
		out.set( this.buf.subarray( 0, this.len ) );
		return out;

	}

}

class ByteReader {

	bytes: Uint8Array;
	dv: DataView;
	pos: number;

	constructor( bytes: Uint8Array ) {

		this.bytes = bytes;
		this.dv = new DataView( bytes.buffer, bytes.byteOffset, bytes.byteLength );
		this.pos = 0;

	}

	get remaining() {

		return this.bytes.byteLength - this.pos;

	}

	need( n: number ) {

		if ( ! Number.isSafeInteger( n ) || n < 0 || n > this.bytes.byteLength - this.pos ) throw new Error( 'world.bin: неожиданный конец данных' );

	}

	readU8() {

		this.need( 1 );
		return this.bytes[ this.pos ++ ];

	}

	readU16LE() {

		this.need( 2 );
		const v = this.dv.getUint16( this.pos, true );
		this.pos += 2;
		return v;

	}

	readU32LE() {

		this.need( 4 );
		const v = this.dv.getUint32( this.pos, true );
		this.pos += 4;
		return v;

	}

	readUVarint() {

		let res = 0, mult = 1;
		while ( true ) {

			this.need( 1 );
			const b = this.bytes[ this.pos ++ ];
			const add = ( b & 0x7f ) * mult;
			if ( add > Number.MAX_SAFE_INTEGER - res ) throw new Error( 'world.bin: повреждённый varint (переполнение)' );
			res += add;
			if ( ( b & 0x80 ) === 0 ) return res;
			mult *= 128;
			if ( mult > Number.MAX_SAFE_INTEGER ) throw new Error( 'world.bin: повреждённый varint (переполнение)' );

		}

	}

	readSVarint() {

		const u = this.readUVarint();
		return ( u % 2 === 1 ) ? - ( ( u + 1 ) / 2 ) : u / 2;

	}

	readBytes( len: number ) {

		this.need( len );
		const sub = this.bytes.subarray( this.pos, this.pos + len );
		this.pos += len;
		return sub;

	}

}

// ---------- Код Мортона (Z-order) для пространственной сортировки ----------

function part1By1( n: number ) {

	n &= 0xffff;
	n = ( n ^ ( n << 8 ) ) & 0x00ff00ff;
	n = ( n ^ ( n << 4 ) ) & 0x0f0f0f0f;
	n = ( n ^ ( n << 2 ) ) & 0x33333333;
	n = ( n ^ ( n << 1 ) ) & 0x55555555;
	return n >>> 0;

}

function mortonOrder<T>( items: T[], getXZ: ( item: T ) => [ number, number ] ): T[] {

	if ( items.length <= 1 ) return items.slice();
	let minX = Infinity, maxX = - Infinity, minZ = Infinity, maxZ = - Infinity;
	const coords = items.map( getXZ );
	for ( const [ x, z ] of coords ) {

		if ( x < minX ) minX = x;
		if ( x > maxX ) maxX = x;
		if ( z < minZ ) minZ = z;
		if ( z > maxZ ) maxZ = z;

	}

	const span = Math.max( maxX - minX, maxZ - minZ, 1 );
	const idx = items.map( ( _, i ) => i );
	const codes = coords.map( ( [ x, z ] ) => {

		const ix = Math.max( 0, Math.min( 65535, Math.round( ( ( x - minX ) / span ) * 65535 ) ) );
		const iz = Math.max( 0, Math.min( 65535, Math.round( ( ( z - minZ ) / span ) * 65535 ) ) );
		return ( part1By1( ix ) | ( part1By1( iz ) << 1 ) ) >>> 0;

	} );
	idx.sort( ( a, b ) => codes[ a ] - codes[ b ] );
	return idx.map( ( i ) => items[ i ] );

}

// ---------- Упрощение контуров и полилиний (Douglas-Peucker) ----------

type XZ = [ number, number ];

function toPairs( flat: number[] ): XZ[] {

	const out: XZ[] = [];
	for ( let i = 0; i + 1 < flat.length; i += 2 ) out.push( [ flat[ i ], flat[ i + 1 ] ] );
	return out;

}

function fromPairs( pts: XZ[], quant = 10 ): number[] {

	const out: number[] = [];
	for ( const [ x, z ] of pts ) out.push( Math.round( x * quant ) / quant, Math.round( z * quant ) / quant );
	return out;

}

function perpDist( p: XZ, a: XZ, b: XZ ) {

	const dx = b[ 0 ] - a[ 0 ], dz = b[ 1 ] - a[ 1 ];
	const len = Math.hypot( dx, dz );
	if ( len < 1e-9 ) return Math.hypot( p[ 0 ] - a[ 0 ], p[ 1 ] - a[ 1 ] );
	return Math.abs( ( p[ 0 ] - a[ 0 ] ) * dz - ( p[ 1 ] - a[ 1 ] ) * dx ) / len;

}

// Открытый DP с поддержкой закреплённых индексов; возвращает отсортированные исходные индексы
function dpIndices( pts: XZ[], eps: number, pinned?: Set<number> ): number[] {

	const n = pts.length;
	if ( n <= 2 ) return n === 2 ? [ 0, 1 ] : n === 1 ? [ 0 ] : [];
	const keep = new Uint8Array( n );
	keep[ 0 ] = 1;
	keep[ n - 1 ] = 1;
	if ( pinned ) for ( const i of pinned ) if ( i >= 0 && i < n ) keep[ i ] = 1;

	const stack: [ number, number ][] = [];
	// Разбиваем по закреплённым точкам, чтобы они гарантированно остались
	let prev = 0;
	for ( let i = 1; i < n; i ++ ) {

		if ( keep[ i ] ) {

			if ( i - prev > 1 ) stack.push( [ prev, i ] );
			prev = i;

		}

	}

	while ( stack.length ) {

		const [ a, b ] = stack.pop()!;
		let maxD = - 1, maxI = - 1;
		for ( let i = a + 1; i < b; i ++ ) {

			const d = perpDist( pts[ i ], pts[ a ], pts[ b ] );
			if ( d > maxD ) {

				maxD = d;
				maxI = i;

			}

		}

		if ( maxD > eps && maxI > a && maxI < b ) {

			keep[ maxI ] = 1;
			if ( maxI - a > 1 ) stack.push( [ a, maxI ] );
			if ( b - maxI > 1 ) stack.push( [ maxI, b ] );

		}

	}

	const out: number[] = [];
	for ( let i = 0; i < n; i ++ ) if ( keep[ i ] ) out.push( i );
	return out;

}

// DP для замкнутого кольца (минимум 3 вершины)
function simplifyRing( flat: number[], eps: number ): XZ[] {

	const pts = toPairs( flat );
	if ( pts.length > 3 ) {

		const first = pts[ 0 ], last = pts[ pts.length - 1 ];
		if ( Math.abs( first[ 0 ] - last[ 0 ] ) < 1e-6 && Math.abs( first[ 1 ] - last[ 1 ] ) < 1e-6 ) pts.pop();

	}

	const n = pts.length;
	if ( n <= 3 ) return pts;

	// Находим две противоположные экстремальные вершины кольца
	let a = 0, bestD = - 1;
	for ( let i = 1; i < n; i ++ ) {

		const d = Math.hypot( pts[ i ][ 0 ] - pts[ 0 ][ 0 ], pts[ i ][ 1 ] - pts[ 0 ][ 1 ] );
		if ( d > bestD ) {

			bestD = d;
			a = i;

		}

	}

	let b = a;
	bestD = - 1;
	for ( let i = 0; i < n; i ++ ) {

		const d = Math.hypot( pts[ i ][ 0 ] - pts[ a ][ 0 ], pts[ i ][ 1 ] - pts[ a ][ 1 ] );
		if ( d > bestD ) {

			bestD = d;
			b = i;

		}

	}

	// Поворачиваем так, чтобы b был в начале
	const rot = pts.slice( b ).concat( pts.slice( 0, b ) );
	const split = ( a - b + n ) % n;
	if ( split === 0 || split === n ) return pts.slice( 0, 3 );

	const leftIdx = dpIndices( rot.slice( 0, split + 1 ), eps );
	const rightChain = rot.slice( split ).concat( [ rot[ 0 ] ] );
	const rightIdx = dpIndices( rightChain, eps );

	const keep = new Uint8Array( n );
	for ( const i of leftIdx ) keep[ i ] = 1;
	for ( const i of rightIdx ) keep[ ( split + i ) % n ] = 1;

	let count = 0;
	for ( let i = 0; i < n; i ++ ) if ( keep[ i ] ) count ++;
	// Гарантируем ≥ 3 вершины даже для очень узких полигонов
	if ( count < 3 ) {

		let maxD = - 1, best = - 1;
		for ( let i = 0; i < n; i ++ ) {

			if ( keep[ i ] ) continue;
			const d = perpDist( rot[ i ], rot[ 0 ], rot[ split ] );
			if ( d > maxD ) {

				maxD = d;
				best = i;

			}

		}

		if ( best >= 0 ) keep[ best ] = 1;

	}

	// Восстанавливаем в исходном порядке вершин кольца
	const out: XZ[] = [];
	for ( let i = 0; i < n; i ++ ) if ( keep[ ( i - b + n ) % n ] ) out.push( pts[ i ] );
	return out.length >= 3 ? out : pts.slice( 0, 3 );

}

// ---------- Вспомогательные функции: здания (прямоугольники vs полигоны) ----------

interface RectBuilding {
	cx: number;
	cz: number;
	w: number;
	d: number;
	qAngle: number;
	t: number;
	b: number;
	l: number;
	s: number;
	colorIdx: number;
	name?: string;
}

interface PolyBuilding {
	rings: XZ[][];
	t: number;
	b: number;
	l: number;
	s: number;
	colorIdx: number;
	name?: string;
}

function tryAsRect( outer: XZ[] ): { cx: number; cz: number; w: number; d: number; qAngle: number } | null {

	if ( outer.length !== 4 ) return null;
	for ( let i = 0; i < 4; i ++ ) {

		const prev = outer[ ( i + 3 ) % 4 ], curr = outer[ i ], next = outer[ ( i + 1 ) % 4 ];
		const v1x = prev[ 0 ] - curr[ 0 ], v1z = prev[ 1 ] - curr[ 1 ];
		const v2x = next[ 0 ] - curr[ 0 ], v2z = next[ 1 ] - curr[ 1 ];
		const l1 = Math.hypot( v1x, v1z ), l2 = Math.hypot( v2x, v2z );
		if ( l1 < 0.05 || l2 < 0.05 ) return null;
		const dot = ( v1x * v2x + v1z * v2z ) / ( l1 * l2 );
		if ( Math.abs( dot ) > 0.03 ) return null;

	}

	const cx = ( outer[ 0 ][ 0 ] + outer[ 1 ][ 0 ] + outer[ 2 ][ 0 ] + outer[ 3 ][ 0 ] ) / 4;
	const cz = ( outer[ 0 ][ 1 ] + outer[ 1 ][ 1 ] + outer[ 2 ][ 1 ] + outer[ 3 ][ 1 ] ) / 4;
	const l0 = Math.hypot( outer[ 1 ][ 0 ] - outer[ 0 ][ 0 ], outer[ 1 ][ 1 ] - outer[ 0 ][ 1 ] );
	const l1 = Math.hypot( outer[ 2 ][ 0 ] - outer[ 1 ][ 0 ], outer[ 2 ][ 1 ] - outer[ 1 ][ 1 ] );
	const l2 = Math.hypot( outer[ 3 ][ 0 ] - outer[ 2 ][ 0 ], outer[ 3 ][ 1 ] - outer[ 2 ][ 1 ] );
	const l3 = Math.hypot( outer[ 0 ][ 0 ] - outer[ 3 ][ 0 ], outer[ 0 ][ 1 ] - outer[ 3 ][ 1 ] );
	const w0 = ( l0 + l2 ) / 2, d0 = ( l1 + l3 ) / 2;
	const theta = Math.atan2( outer[ 1 ][ 1 ] - outer[ 0 ][ 1 ], outer[ 1 ][ 0 ] - outer[ 0 ][ 0 ] );
	const halfPi = Math.PI / 2;
	const k = Math.floor( theta / halfPi );
	const alpha = theta - k * halfPi;
	let rw = ( k & 1 ) === 0 ? w0 : d0;
	let rd = ( k & 1 ) === 0 ? d0 : w0;
	let qAngle = Math.round( ( alpha / halfPi ) * 256 );
	if ( qAngle >= 256 ) {

		qAngle = 0;
		[ rw, rd ] = [ rd, rw ];

	}

	return { cx, cz, w: rw, d: rd, qAngle };

}

// ---------- Дороги: склейка, пининг перекрёстков и вычисление перекрёстков ----------

const key5 = ( x: number, z: number ) => `${Math.round( x * 5 )}_${Math.round( z * 5 )}`;
const numKey5 = ( x: number, z: number ) => ( Math.round( x * 5 ) + 10_000_000 ) * 20_000_000 + ( Math.round( z * 5 ) + 10_000_000 );

function mergeAdjacentRoads( roads: WorldRoad[] ): WorldRoad[] {

	interface Seg { pts: XZ[]; w: number; k: number; m: number; l: number; alive: boolean }
	const segs: Seg[] = [];
	const degree = new Map<string, number>();
	const endpoints = new Map<string, number[]>();

	const incDeg = ( key: string ) => degree.set( key, ( degree.get( key ) || 0 ) + 1 );
	const addEnd = ( key: string, si: number ) => {

		let list = endpoints.get( key );
		if ( ! list ) endpoints.set( key, list = [] );
		list.push( si );

	};

	for ( const r of roads ) {

		const pts = toPairs( r.p );
		if ( pts.length < 2 ) continue;
		const si = segs.length;
		segs.push( { pts, w: Math.round( r.w * 10 ) / 10, k: r.k, m: r.m, l: r.l, alive: true } );
		for ( let i = 1; i < pts.length; i ++ ) {

			incDeg( key5( pts[ i - 1 ][ 0 ], pts[ i - 1 ][ 1 ] ) );
			incDeg( key5( pts[ i ][ 0 ], pts[ i ][ 1 ] ) );

		}

		addEnd( key5( pts[ 0 ][ 0 ], pts[ 0 ][ 1 ] ), si );
		addEnd( key5( pts[ pts.length - 1 ][ 0 ], pts[ pts.length - 1 ][ 1 ] ), si );

	}

	for ( const [ key, deg ] of degree ) {

		if ( deg !== 2 ) continue;
		const list = endpoints.get( key );
		if ( ! list || list.length !== 2 ) continue;
		const [ i1, i2 ] = list;
		if ( i1 === i2 ) continue;
		const a = segs[ i1 ], b = segs[ i2 ];
		if ( ! a.alive || ! b.alive ) continue;
		if ( a.k !== b.k || a.w !== b.w || a.m !== b.m || a.l !== b.l ) continue;

		const aStart = key5( a.pts[ 0 ][ 0 ], a.pts[ 0 ][ 1 ] );
		const aEnd = key5( a.pts[ a.pts.length - 1 ][ 0 ], a.pts[ a.pts.length - 1 ][ 1 ] );
		const bStart = key5( b.pts[ 0 ][ 0 ], b.pts[ 0 ][ 1 ] );
		const bEnd = key5( b.pts[ b.pts.length - 1 ][ 0 ], b.pts[ b.pts.length - 1 ][ 1 ] );

		let merged: XZ[] | null = null;
		if ( aEnd === key && bStart === key ) merged = a.pts.concat( b.pts.slice( 1 ) );
		else if ( bEnd === key && aStart === key ) merged = b.pts.concat( a.pts.slice( 1 ) );
		else if ( a.m !== 3 ) {

			if ( aEnd === key && bEnd === key ) merged = a.pts.concat( b.pts.slice( 0, - 1 ).reverse() );
			else if ( aStart === key && bStart === key ) merged = b.pts.slice( 1 ).reverse().concat( a.pts );

		}

		if ( ! merged ) continue;
		a.pts = merged;
		b.alive = false;
		// Обновляем ссылки концов, если поглотили конец сегмента b
		const newStart = key5( a.pts[ 0 ][ 0 ], a.pts[ 0 ][ 1 ] );
		const newEnd = key5( a.pts[ a.pts.length - 1 ][ 0 ], a.pts[ a.pts.length - 1 ][ 1 ] );
		for ( const ek of [ newStart, newEnd ] ) {

			const el = endpoints.get( ek );
			if ( ! el ) continue;
			for ( let j = 0; j < el.length; j ++ ) if ( el[ j ] === i2 ) el[ j ] = i1;

		}

	}

	return segs.filter( ( s ) => s.alive ).map( ( s ) => ( { p: fromPairs( s.pts, 5 ), w: s.w, k: s.k, m: s.m, l: s.l } ) );

}

export function computeJunctions( roads: WorldRoad[] ): number[] {

	const state = new Map<number, number>();
	const firstXZ: number[] = [];
	const seen = new Set<number>();
	const out: number[] = [];
	for ( const r of roads ) {

		if ( r.k > 2 ) continue;
		seen.clear();
		for ( let i = 0; i + 1 < r.p.length; i += 2 ) {

			const x = r.p[ i ], z = r.p[ i + 1 ];
			const key = numKey5( x, z );
			if ( seen.has( key ) ) continue;
			seen.add( key );
			const s = state.get( key );
			if ( s === undefined ) {

				state.set( key, - ( firstXZ.length + 1 ) );
				firstXZ.push( x, z );

			} else if ( s < 0 ) {

				const idx = - s - 1;
				out.push( firstXZ[ idx ], firstXZ[ idx + 1 ] );
				state.set( key, 1 );

			}

		}

	}

	return out;

}

// ---------- Процедурная рассадка деревьев из areas ----------

function pointInFlatRing( x: number, z: number, ring: number[] ) {

	let inside = false;
	const n = ring.length;
	for ( let i = 0, j = n - 2; i < n; j = i, i += 2 ) {

		const xi = ring[ i ], zi = ring[ i + 1 ];
		const xj = ring[ j ], zj = ring[ j + 1 ];
		if ( ( zi > z ) !== ( zj > z ) && x < ( ( xj - xi ) * ( z - zi ) ) / ( zj - zi ) + xi ) inside = ! inside;

	}

	return inside;

}

function treeScaleHash( x: number, z: number ) {

	const ix = Math.round( x * 2 ), iz = Math.round( z * 2 );
	let h = ( Math.imul( ix, 374761393 ) + Math.imul( iz, 668265263 ) ) >>> 0;
	h = Math.imul( h ^ ( h >>> 13 ), 1274126177 ) >>> 0;
	h ^= h >>> 16;
	const u = ( h >>> 0 ) / 4294967296;
	return Math.round( ( 0.7 + u * 0.6 ) * 100 ) / 100;

}

export function scatterTrees(
	areas: WorldArea[],
	buildings: WorldBuilding[],
	bounds: Bounds,
	existingTrees: number[] = [],
	limit = 15000,
): number[] {

	const out: number[] = [];
	const maxLen = limit * 3;
	for ( let i = 0; i + 2 < existingTrees.length && out.length < maxLen; i += 3 ) {

		out.push( existingTrees[ i ], existingTrees[ i + 1 ], existingTrees[ i + 2 ] );

	}

	if ( out.length >= maxLen ) return out;

	const CELL = 50;
	const bGrid = new Map<string, WorldBuilding[]>();
	for ( const b of buildings ) {

		const o = b.o;
		if ( o.length < 6 ) continue;
		let minBx = Infinity, maxBx = - Infinity, minBz = Infinity, maxBz = - Infinity;
		for ( let i = 0; i + 1 < o.length; i += 2 ) {

			const x = o[ i ], z = o[ i + 1 ];
			if ( x < minBx ) minBx = x;
			if ( x > maxBx ) maxBx = x;
			if ( z < minBz ) minBz = z;
			if ( z > maxBz ) maxBz = z;

		}

		const gx0 = Math.floor( minBx / CELL ), gx1 = Math.floor( maxBx / CELL );
		const gz0 = Math.floor( minBz / CELL ), gz1 = Math.floor( maxBz / CELL );
		for ( let gx = gx0; gx <= gx1; gx ++ ) for ( let gz = gz0; gz <= gz1; gz ++ ) {

			const k = gx + ',' + gz;
			let list = bGrid.get( k );
			if ( ! list ) bGrid.set( k, list = [] );
			list.push( b );

		}

	}

	const inBuilding = ( x: number, z: number ) => {

		const list = bGrid.get( Math.floor( x / CELL ) + ',' + Math.floor( z / CELL ) );
		if ( ! list ) return false;
		for ( const b of list ) {

			if ( ! pointInFlatRing( x, z, b.o ) ) continue;
			if ( b.h && b.h.some( ( h ) => pointInFlatRing( x, z, h ) ) ) continue;
			return true;

		}

		return false;

	};

	const maxX = bounds.minX + bounds.size, maxZ = bounds.minZ + bounds.size;
	const inBounds = ( x: number, z: number ) => x > bounds.minX && x < maxX && z > bounds.minZ && z < maxZ;

	let seed = 1;
	const rnd = () => ( seed = ( seed * 16807 ) % 2147483647 ) / 2147483647;

	// Подготавливаем полигоны с bbox внутри bounds: сначала парки (k=6) и кустарник (k=7),
	// затем леса (k=4), внутри каждой группы — от центра карты к краям, чтобы окраинный лес
	// не съел лимит деревьев раньше городских парков.
	const cxMap = bounds.minX + bounds.size / 2, czMap = bounds.minZ + bounds.size / 2;
	interface TreePoly { a: WorldArea; baseSpacing: number; ax0: number; ax1: number; az0: number; az1: number; dist2: number; clipArea: number }
	const parks: TreePoly[] = [];
	const woods: TreePoly[] = [];

	for ( const a of areas ) {

		const baseSpacing = a.k === 4 ? 7 : a.k === 7 ? 11 : a.k === 6 ? 16 : 0;
		if ( ! baseSpacing ) continue;
		const outer = a.o;
		if ( outer.length < 6 ) continue;
		let ax0 = Infinity, ax1 = - Infinity, az0 = Infinity, az1 = - Infinity;
		let area2 = 0;
		const n = outer.length;
		for ( let i = 0; i + 1 < n; i += 2 ) {

			const x = outer[ i ], z = outer[ i + 1 ];
			if ( x < ax0 ) ax0 = x;
			if ( x > ax1 ) ax1 = x;
			if ( z < az0 ) az0 = z;
			if ( z > az1 ) az1 = z;
			const j = ( i + 2 ) % n;
			area2 += x * outer[ j + 1 ] - outer[ j ] * z;

		}

		if ( ! Number.isFinite( ax0 ) || ! Number.isFinite( ax1 ) || ! Number.isFinite( az0 ) || ! Number.isFinite( az1 ) ) continue;
		if ( ax1 < bounds.minX || ax0 > maxX || az1 < bounds.minZ || az0 > maxZ ) continue;
		const cX = Math.max( bounds.minX, Math.min( maxX, ( ax0 + ax1 ) / 2 ) );
		const cZ = Math.max( bounds.minZ, Math.min( maxZ, ( az0 + az1 ) / 2 ) );
		const dist2 = ( cX - cxMap ) ** 2 + ( cZ - czMap ) ** 2;
		const clipW = Math.max( 0, Math.min( ax1, maxX ) - Math.max( ax0, bounds.minX ) );
		const clipH = Math.max( 0, Math.min( az1, maxZ ) - Math.max( az0, bounds.minZ ) );
		const clipArea = Math.min( Math.abs( area2 ) / 2, clipW * clipH );
		const item: TreePoly = { a, baseSpacing, ax0, ax1, az0, az1, dist2, clipArea };
		if ( a.k === 4 ) woods.push( item );
		else parks.push( item );

	}

	parks.sort( ( p, q ) => ( p.a.k !== q.a.k ? ( p.a.k === 6 ? - 1 : 1 ) : p.dist2 - q.dist2 ) );
	woods.sort( ( p, q ) => p.dist2 - q.dist2 );

	const fillPoly = ( item: TreePoly, spacing: number ) => {

		const outer = new BandedRing( item.a.o );
		const holes = ( item.a.h || [] ).map( ( h ) => new BandedRing( h ) );
		const minLoopX = bounds.minX - spacing, maxLoopX = maxX + spacing;
		const minLoopZ = bounds.minZ - spacing, maxLoopZ = maxZ + spacing;
		const x0 = item.ax0 < minLoopX ? item.ax0 + Math.ceil( ( minLoopX - item.ax0 ) / spacing ) * spacing : item.ax0;
		const x1 = Math.min( item.ax1, maxLoopX );
		const z0 = item.az0 < minLoopZ ? item.az0 + Math.ceil( ( minLoopZ - item.az0 ) / spacing ) * spacing : item.az0;
		const z1 = Math.min( item.az1, maxLoopZ );

		for ( let x = x0; x < x1; x += spacing ) for ( let z = z0; z < z1; z += spacing ) {

			const jx = x + ( rnd() - 0.5 ) * spacing * 0.8, jz = z + ( rnd() - 0.5 ) * spacing * 0.8;
			if ( ! inBounds( jx, jz ) ) continue;
			if ( ! outer.contains( jx, jz ) || holes.some( ( h ) => h.contains( jx, jz ) ) ) continue;
			if ( inBuilding( jx, jz ) ) continue;
			out.push( Math.round( jx * 10 ) / 10, Math.round( jz * 10 ) / 10, Math.round( ( 0.7 + rnd() * 0.6 ) * 100 ) / 100 );
			if ( out.length >= maxLen ) return true;

		}

		return false;

	};

	for ( const p of parks ) if ( fillPoly( p, p.baseSpacing ) ) return out;

	// Если лесов слишком много для оставшегося бюджета деревьев — равномерно увеличиваем шаг,
	// чтобы не оставлять «лысых» участков леса на другой стороне карты.
	const remTrees = Math.floor( ( maxLen - out.length ) / 3 );
	if ( remTrees <= 0 || ! woods.length ) return out;
	let totalWoodArea = 0;
	for ( const w of woods ) totalWoodArea += w.clipArea;
	const woodSpacing = totalWoodArea > remTrees * 49 ? Math.sqrt( totalWoodArea / remTrees ) : 7;

	for ( const w of woods ) if ( fillPoly( w, woodSpacing ) ) return out;

	return out;

}

// ---------- Кодирование world.bin ----------

export function encodeWorld(
	data: WorldData,
	opts: { proceduralTrees?: boolean; computedJunctions?: boolean; spawnBuilding?: number } = {},
): { bytes: Uint8Array<ArrayBuffer>; spawnBuilding?: number } {

	const proceduralTrees = !! opts.proceduralTrees;
	const computedJunctions = !! opts.computedJunctions;
	const w = new ByteWriter( 16384 );

	// Заголовок (6 байт)
	w.writeU32LE( MAGIC );
	w.writeU8( BIN_VERSION );
	w.writeU8( ( proceduralTrees ? FLAG_PROCEDURAL_TREES : 0 ) | ( computedJunctions ? FLAG_COMPUTED_JUNCTIONS : 0 ) );

	// 1. Здания: DP (eps = 0.12) → Мортон → rects + polys → палитра цветов → имена
	const rawBuildings = data.buildings || [];
	interface PreparedBuilding {
		origIdx: number;
		outer: XZ[];
		holes: XZ[][];
		t: number;
		b: number;
		l: number;
		s: number;
		c: number;
		n?: string;
		rect: ReturnType<typeof tryAsRect>;
	}

	const prepared: PreparedBuilding[] = [];
	for ( let i = 0; i < rawBuildings.length; i ++ ) {

		const src = rawBuildings[ i ];
		const outer = simplifyRing( src.o, 0.12 );
		if ( outer.length < 3 ) continue;
		const holes = ( src.h || [] ).map( ( h ) => simplifyRing( h, 0.12 ) ).filter( ( h ) => h.length >= 3 );
		const rect = holes.length === 0 ? tryAsRect( outer ) : null;
		prepared.push( {
			origIdx: i,
			outer,
			holes,
			t: src.t,
			b: src.b || 0,
			l: src.l,
			s: src.s,
			c: src.c & 0xffffff,
			n: src.n,
			rect,
		} );

	}

	const sortedBuildings = mortonOrder( prepared, ( item ) => item.outer[ 0 ] );
	const palette: number[] = [];
	const colorMap = new Map<number, number>();
	const colorId = ( c: number ) => {

		let id = colorMap.get( c );
		if ( id === undefined ) {

			id = palette.length;
			palette.push( c );
			colorMap.set( c, id );

		}

		return id;

	};

	const rects: RectBuilding[] = [];
	const polys: PolyBuilding[] = [];
	const rectOrig: number[] = [];
	const polyOrig: number[] = [];
	for ( const item of sortedBuildings ) {

		const cIdx = colorId( item.c );
		if ( item.rect ) {

			rects.push( { ...item.rect, t: item.t, b: item.b, l: item.l, s: item.s, colorIdx: cIdx, name: item.n } );
			rectOrig.push( item.origIdx );

		} else {

			polys.push( { rings: [ item.outer, ...item.holes ], t: item.t, b: item.b, l: item.l, s: item.s, colorIdx: cIdx, name: item.n } );
			polyOrig.push( item.origIdx );

		}

	}

	let newSpawnBuilding = opts.spawnBuilding;
	if ( opts.spawnBuilding !== undefined && opts.spawnBuilding >= 0 ) {

		const allOrig = rectOrig.concat( polyOrig );
		newSpawnBuilding = allOrig.indexOf( opts.spawnBuilding );

	}

	// Палитра цветов
	w.writeUVarint( palette.length );
	for ( const c of palette ) {

		w.writeU8( ( c >> 16 ) & 0xff );
		w.writeU8( ( c >> 8 ) & 0xff );
		w.writeU8( c & 0xff );

	}

	// Прямоугольники (колоночно)
	w.writeUVarint( rects.length );
	{

		let px = 0;
		for ( const r of rects ) {

			const qx = Math.round( r.cx * 10 );
			w.writeSVarint( qx - px );
			px = qx;

		}

		let pz = 0;
		for ( const r of rects ) {

			const qz = Math.round( r.cz * 10 );
			w.writeSVarint( qz - pz );
			pz = qz;

		}

		for ( const r of rects ) w.writeUVarint( Math.max( 1, Math.round( r.w * 10 ) ) );
		for ( const r of rects ) w.writeUVarint( Math.max( 1, Math.round( r.d * 10 ) ) );
		for ( const r of rects ) w.writeU8( r.qAngle );
		for ( const r of rects ) w.writeUVarint( Math.max( 0, Math.round( r.t * 10 ) ) );
		for ( const r of rects ) w.writeUVarint( Math.max( 0, Math.round( r.b * 10 ) ) );
		for ( const r of rects ) w.writeUVarint( Math.max( 0, Math.round( r.l ) ) );
		for ( const r of rects ) w.writeU8( r.s & 0xff );
		for ( const r of rects ) w.writeUVarint( r.colorIdx );

	}

	// Полигоны (колоночно)
	w.writeUVarint( polys.length );
	{

		for ( const p of polys ) w.writeUVarint( p.rings.length );
		for ( const p of polys ) for ( const ring of p.rings ) w.writeUVarint( ring.length );

		const dxs: number[] = [], dzs: number[] = [];
		let prevFirstX = 0, prevFirstZ = 0;
		for ( const p of polys ) {

			let curX = 0, curZ = 0;
			for ( let ri = 0; ri < p.rings.length; ri ++ ) {

				const ring = p.rings[ ri ];
				for ( let vi = 0; vi < ring.length; vi ++ ) {

					const qx = Math.round( ring[ vi ][ 0 ] * 10 ), qz = Math.round( ring[ vi ][ 1 ] * 10 );
					if ( ri === 0 && vi === 0 ) {

						dxs.push( qx - prevFirstX );
						dzs.push( qz - prevFirstZ );
						prevFirstX = qx;
						prevFirstZ = qz;

					} else {

						dxs.push( qx - curX );
						dzs.push( qz - curZ );

					}

					curX = qx;
					curZ = qz;

				}

			}

		}

		for ( const v of dxs ) w.writeSVarint( v );
		for ( const v of dzs ) w.writeSVarint( v );
		for ( const p of polys ) w.writeUVarint( Math.max( 0, Math.round( p.t * 10 ) ) );
		for ( const p of polys ) w.writeUVarint( Math.max( 0, Math.round( p.b * 10 ) ) );
		for ( const p of polys ) w.writeUVarint( Math.max( 0, Math.round( p.l ) ) );
		for ( const p of polys ) w.writeU8( p.s & 0xff );
		for ( const p of polys ) w.writeUVarint( p.colorIdx );

	}

	// Имена зданий (разрежённая таблица UTF-8)
	const named: { idx: number; name: string }[] = [];
	for ( let i = 0; i < rects.length; i ++ ) if ( rects[ i ].name ) named.push( { idx: i, name: rects[ i ].name! } );
	for ( let i = 0; i < polys.length; i ++ ) if ( polys[ i ].name ) named.push( { idx: rects.length + i, name: polys[ i ].name! } );
	w.writeUVarint( named.length );
	let prevNameIdx = 0;
	for ( const { idx, name } of named ) {

		w.writeUVarint( idx - prevNameIdx );
		prevNameIdx = idx;
		const nb = te.encode( name );
		w.writeUVarint( nb.byteLength );
		w.writeBytes( nb );

	}

	// 2. Дороги: склейка → закрепление вершин перекрёстков (k <= 2) → DP (eps = 0.25) → Мортон
	const mergedRoads = mergeAdjacentRoads( data.roads || [] );
	const roadKeyCount = new Map<string, number>();
	for ( const r of mergedRoads ) {

		if ( r.k > 2 ) continue;
		const seen = new Set<string>();
		for ( let i = 0; i + 1 < r.p.length; i += 2 ) {

			const k = key5( r.p[ i ], r.p[ i + 1 ] );
			if ( seen.has( k ) ) continue;
			seen.add( k );
			roadKeyCount.set( k, ( roadKeyCount.get( k ) || 0 ) + 1 );

		}

	}

	const simplifiedRoads: { pts: XZ[]; w: number; k: number; m: number; l: number }[] = [];
	for ( const r of mergedRoads ) {

		const pts = toPairs( r.p );
		if ( pts.length < 2 ) continue;
		const pinned = new Set<number>();
		// Закрепляем вершины с ≥ 2 дорогами и точки самопересечения одной дороги
		const selfCounts = new Map<string, number>();
		for ( let i = 0; i < pts.length; i ++ ) {

			const k = key5( pts[ i ][ 0 ], pts[ i ][ 1 ] );
			selfCounts.set( k, ( selfCounts.get( k ) || 0 ) + 1 );
			if ( r.k <= 2 && ( roadKeyCount.get( k ) || 0 ) >= 2 ) pinned.add( i );

		}

		for ( let i = 0; i < pts.length; i ++ ) {

			if ( ( selfCounts.get( key5( pts[ i ][ 0 ], pts[ i ][ 1 ] ) ) || 0 ) >= 2 ) pinned.add( i );

		}

		// Если замкнутая петля (первая == последняя), закрепим самую дальнюю вершину, чтобы DP не схлопнул кольцо
		const firstK = key5( pts[ 0 ][ 0 ], pts[ 0 ][ 1 ] );
		const lastK = key5( pts[ pts.length - 1 ][ 0 ], pts[ pts.length - 1 ][ 1 ] );
		if ( firstK === lastK && pts.length >= 3 ) {

			let far = 1, bestD = - 1;
			for ( let i = 1; i < pts.length - 1; i ++ ) {

				const d = Math.hypot( pts[ i ][ 0 ] - pts[ 0 ][ 0 ], pts[ i ][ 1 ] - pts[ 0 ][ 1 ] );
				if ( d > bestD ) {

					bestD = d;
					far = i;

				}

			}

			pinned.add( far );

		}

		const kept = dpIndices( pts, 0.25, pinned ).map( ( i ) => pts[ i ] );
		if ( kept.length >= 2 ) simplifiedRoads.push( { pts: kept, w: r.w, k: r.k, m: r.m, l: r.l } );

	}

	const sortedRoads = mortonOrder( simplifiedRoads, ( r ) => r.pts[ 0 ] );
	w.writeUVarint( sortedRoads.length );
	for ( const r of sortedRoads ) w.writeUVarint( r.pts.length );
	for ( const r of sortedRoads ) w.writeUVarint( Math.max( 0, Math.round( r.w * 10 ) ) );
	for ( const r of sortedRoads ) w.writeU8( r.k & 0xff );
	for ( const r of sortedRoads ) w.writeU8( r.m & 0xff );
	for ( const r of sortedRoads ) w.writeU8( r.l & 0xff );
	{

		const dxs: number[] = [], dzs: number[] = [];
		let prevFirstX = 0, prevFirstZ = 0;
		for ( const r of sortedRoads ) {

			let curX = 0, curZ = 0;
			for ( let i = 0; i < r.pts.length; i ++ ) {

				const qx = Math.round( r.pts[ i ][ 0 ] * 5 ), qz = Math.round( r.pts[ i ][ 1 ] * 5 );
				if ( i === 0 ) {

					dxs.push( qx - prevFirstX );
					dzs.push( qz - prevFirstZ );
					prevFirstX = qx;
					prevFirstZ = qz;

				} else {

					dxs.push( qx - curX );
					dzs.push( qz - curZ );

				}

				curX = qx;
				curZ = qz;

			}

		}

		for ( const v of dxs ) w.writeSVarint( v );
		for ( const v of dzs ) w.writeSVarint( v );

	}

	// 3. Перекрёстки (если не computedJunctions)
	if ( ! computedJunctions ) {

		const rawJ = data.junctions || [];
		const jPts = mortonOrder( toPairs( rawJ ), ( p ) => p );
		w.writeUVarint( jPts.length );
		let px = 0;
		for ( const [ x ] of jPts ) {

			const qx = Math.round( x * 5 );
			w.writeSVarint( qx - px );
			px = qx;

		}

		let pz = 0;
		for ( const [ , z ] of jPts ) {

			const qz = Math.round( z * 5 );
			w.writeSVarint( qz - pz );
			pz = qz;

		}

	}

	// 4. Переходы (crossings)
	{

		const rawC = data.crossings || [];
		const cItems: { x: number; z: number; a: number; w: number }[] = [];
		for ( let i = 0; i + 3 < rawC.length; i += 4 ) cItems.push( { x: rawC[ i ], z: rawC[ i + 1 ], a: rawC[ i + 2 ], w: rawC[ i + 3 ] } );
		const sortedC = mortonOrder( cItems, ( c ) => [ c.x, c.z ] );
		w.writeUVarint( sortedC.length );
		let px = 0;
		for ( const c of sortedC ) {

			const qx = Math.round( c.x * 5 );
			w.writeSVarint( qx - px );
			px = qx;

		}

		let pz = 0;
		for ( const c of sortedC ) {

			const qz = Math.round( c.z * 5 );
			w.writeSVarint( qz - pz );
			pz = qz;

		}

		for ( const c of sortedC ) {

			let a = c.a;
			while ( a < - Math.PI ) a += Math.PI * 2;
			while ( a > Math.PI ) a -= Math.PI * 2;
			w.writeU16LE( Math.max( 0, Math.min( 65535, Math.round( ( ( a + Math.PI ) / ( 2 * Math.PI ) ) * 65535 ) ) ) );

		}

		for ( const c of sortedC ) w.writeUVarint( Math.max( 0, Math.round( c.w * 10 ) ) );

	}

	// 5. Заборы (barriers): закрепление ворот, DP (eps = 0.20), ремап индексов ворот
	{

		interface PrepBarrier { pts: XZ[]; t: number; h: number; gates: number[] }
		const prepB: PrepBarrier[] = [];
		for ( const b of data.barriers || [] ) {

			const pts = toPairs( b.p );
			if ( pts.length < 2 ) continue;
			const pinned = new Set<number>();
			const rawG = b.g || [];
			for ( let i = 0; i + 1 < rawG.length; i += 2 ) pinned.add( rawG[ i ] );
			const keptIdx = dpIndices( pts, 0.20, pinned );
			const remap = new Map<number, number>();
			keptIdx.forEach( ( oldI, newI ) => remap.set( oldI, newI ) );
			const gates: number[] = [];
			for ( let i = 0; i + 1 < rawG.length; i += 2 ) {

				const ni = remap.get( rawG[ i ] );
				if ( ni !== undefined ) gates.push( ni, rawG[ i + 1 ] );

			}

			prepB.push( { pts: keptIdx.map( ( i ) => pts[ i ] ), t: b.t, h: b.h || 0, gates } );

		}

		const sortedB = mortonOrder( prepB, ( b ) => b.pts[ 0 ] );
		w.writeUVarint( sortedB.length );
		for ( const b of sortedB ) w.writeUVarint( b.pts.length );
		for ( const b of sortedB ) w.writeU8( b.t & 0xff );
		for ( const b of sortedB ) w.writeUVarint( Math.max( 0, Math.round( b.h * 10 ) ) );
		for ( const b of sortedB ) w.writeUVarint( b.gates.length / 2 );
		for ( const b of sortedB ) for ( let i = 0; i < b.gates.length; i += 2 ) w.writeUVarint( b.gates[ i ] );
		for ( const b of sortedB ) for ( let i = 1; i < b.gates.length; i += 2 ) w.writeUVarint( Math.max( 0, Math.round( b.gates[ i ] * 10 ) ) );

		const dxs: number[] = [], dzs: number[] = [];
		let prevFirstX = 0, prevFirstZ = 0;
		for ( const b of sortedB ) {

			let curX = 0, curZ = 0;
			for ( let i = 0; i < b.pts.length; i ++ ) {

				const qx = Math.round( b.pts[ i ][ 0 ] * 5 ), qz = Math.round( b.pts[ i ][ 1 ] * 5 );
				if ( i === 0 ) {

					dxs.push( qx - prevFirstX );
					dzs.push( qz - prevFirstZ );
					prevFirstX = qx;
					prevFirstZ = qz;

				} else {

					dxs.push( qx - curX );
					dzs.push( qz - curZ );

				}

				curX = qx;
				curZ = qz;

			}

		}

		for ( const v of dxs ) w.writeSVarint( v );
		for ( const v of dzs ) w.writeSVarint( v );

	}

	// 6. Участки (areas): DP (eps = 0.25, ≥ 3 вершин) → Мортон
	{

		interface PrepArea { rings: XZ[][]; k: number; s: number }
		const prepA: PrepArea[] = [];
		for ( const a of data.areas || [] ) {

			const outer = simplifyRing( a.o, 0.25 );
			if ( outer.length < 3 ) continue;
			const holes = ( a.h || [] ).map( ( h ) => simplifyRing( h, 0.25 ) ).filter( ( h ) => h.length >= 3 );
			prepA.push( { rings: [ outer, ...holes ], k: a.k, s: a.s || 0 } );

		}

		const sortedA = mortonOrder( prepA, ( a ) => a.rings[ 0 ][ 0 ] );
		w.writeUVarint( sortedA.length );
		for ( const a of sortedA ) w.writeUVarint( a.rings.length );
		for ( const a of sortedA ) for ( const ring of a.rings ) w.writeUVarint( ring.length );
		for ( const a of sortedA ) w.writeU8( ( a.k & 0x0f ) | ( ( a.s & 0x0f ) << 4 ) );

		const dxs: number[] = [], dzs: number[] = [];
		let prevFirstX = 0, prevFirstZ = 0;
		for ( const a of sortedA ) {

			let curX = 0, curZ = 0;
			for ( let ri = 0; ri < a.rings.length; ri ++ ) {

				const ring = a.rings[ ri ];
				for ( let vi = 0; vi < ring.length; vi ++ ) {

					const qx = Math.round( ring[ vi ][ 0 ] * 5 ), qz = Math.round( ring[ vi ][ 1 ] * 5 );
					if ( ri === 0 && vi === 0 ) {

						dxs.push( qx - prevFirstX );
						dzs.push( qz - prevFirstZ );
						prevFirstX = qx;
						prevFirstZ = qz;

					} else {

						dxs.push( qx - curX );
						dzs.push( qz - curZ );

					}

					curX = qx;
					curZ = qz;

				}

			}

		}

		for ( const v of dxs ) w.writeSVarint( v );
		for ( const v of dzs ) w.writeSVarint( v );

	}

	// 7. Деревья (trees): Мортон-сортировка, ×2 = 0.5 м
	{

		const rawT = data.trees || [];
		const tPts: XZ[] = [];
		for ( let i = 0; i + 2 < rawT.length; i += 3 ) tPts.push( [ rawT[ i ], rawT[ i + 1 ] ] );
		const sortedT = mortonOrder( tPts, ( p ) => p );
		w.writeUVarint( sortedT.length );
		let px = 0;
		for ( const [ x ] of sortedT ) {

			const qx = Math.round( x * 2 );
			w.writeSVarint( qx - px );
			px = qx;

		}

		let pz = 0;
		for ( const [ , z ] of sortedT ) {

			const qz = Math.round( z * 2 );
			w.writeSVarint( qz - pz );
			pz = qz;

		}

	}

	return { bytes: w.finish(), spawnBuilding: newSpawnBuilding };

}

// ---------- Декодирование world.bin ----------

function checkCount( count: number, minBytesPerItem: number, r: ByteReader, label: string ) {

	if ( ! Number.isSafeInteger( count ) || count < 0 || count > 0xffffffff ) {

		throw new Error( `world.bin: некорректное количество (${label}: ${count})` );

	}

	if ( count * minBytesPerItem > r.remaining ) {

		throw new Error( `world.bin: повреждённый или усечённый файл (${label}: ${count}, осталось ${r.remaining} байт)` );

	}

}

function readU32Min( r: ByteReader, min: number, errMsg: string ) {

	const v = r.readUVarint();
	if ( ! Number.isSafeInteger( v ) || v < min || v > 0xffffffff ) throw new Error( errMsg );
	return v;

}

export function decodeWorld( bytes: Uint8Array ): { data: WorldData; proceduralTrees: boolean; computedJunctions: boolean } {

	const r = new ByteReader( bytes );
	if ( bytes.byteLength < 6 ) throw new Error( 'world.bin: файл слишком маленький (ожидается заголовок FLYW)' );
	const magic = r.readU32LE();
	if ( magic !== MAGIC ) throw new Error( 'world.bin: неверный заголовок (ожидается FLYW)' );
	const version = r.readU8();
	if ( version !== BIN_VERSION ) throw new Error( `world.bin: неподдерживаемая версия ${version} (ожидается ${BIN_VERSION})` );
	const flags = r.readU8();
	const proceduralTrees = ( flags & FLAG_PROCEDURAL_TREES ) !== 0;
	const computedJunctions = ( flags & FLAG_COMPUTED_JUNCTIONS ) !== 0;

	// Палитра цветов
	const paletteCount = r.readUVarint();
	checkCount( paletteCount, 3, r, 'цвета палитры' );
	const palette = new Uint32Array( paletteCount );
	for ( let i = 0; i < paletteCount; i ++ ) palette[ i ] = ( r.readU8() << 16 ) | ( r.readU8() << 8 ) | r.readU8();

	const buildings: WorldBuilding[] = [];

	// Прямоугольные здания
	const rectCount = r.readUVarint();
	checkCount( rectCount, 10, r, 'прямоугольные здания' );
	if ( rectCount > 0 ) {

		const cx = new Float64Array( rectCount );
		const cz = new Float64Array( rectCount );
		const rw = new Float64Array( rectCount );
		const rd = new Float64Array( rectCount );
		const qAngle = new Uint8Array( rectCount );
		const rt = new Float64Array( rectCount );
		const rb = new Float64Array( rectCount );
		const rl = new Int32Array( rectCount );
		const rs = new Uint8Array( rectCount );
		const rc = new Uint32Array( rectCount );

		let px = 0;
		for ( let i = 0; i < rectCount; i ++ ) cx[ i ] = ( px += r.readSVarint() ) / 10;
		let pz = 0;
		for ( let i = 0; i < rectCount; i ++ ) cz[ i ] = ( pz += r.readSVarint() ) / 10;
		for ( let i = 0; i < rectCount; i ++ ) rw[ i ] = r.readUVarint() / 10;
		for ( let i = 0; i < rectCount; i ++ ) rd[ i ] = r.readUVarint() / 10;
		for ( let i = 0; i < rectCount; i ++ ) qAngle[ i ] = r.readU8();
		for ( let i = 0; i < rectCount; i ++ ) rt[ i ] = r.readUVarint() / 10;
		for ( let i = 0; i < rectCount; i ++ ) rb[ i ] = r.readUVarint() / 10;
		for ( let i = 0; i < rectCount; i ++ ) rl[ i ] = r.readUVarint();
		for ( let i = 0; i < rectCount; i ++ ) rs[ i ] = r.readU8();
		for ( let i = 0; i < rectCount; i ++ ) rc[ i ] = r.readUVarint();

		const halfPi = Math.PI / 2;
		for ( let i = 0; i < rectCount; i ++ ) {

			const a = ( qAngle[ i ] / 256 ) * halfPi;
			const ux = Math.cos( a ), uz = Math.sin( a );
			const vx = - uz, vz = ux;
			const hw = rw[ i ] / 2, hd = rd[ i ] / 2;
			const x = cx[ i ], z = cz[ i ];
			const bld: WorldBuilding = {
				o: [
					x - hw * ux - hd * vx, z - hw * uz - hd * vz,
					x + hw * ux - hd * vx, z + hw * uz - hd * vz,
					x + hw * ux + hd * vx, z + hw * uz + hd * vz,
					x - hw * ux + hd * vx, z - hw * uz + hd * vz,
				],
				t: rt[ i ],
				l: rl[ i ],
				s: rs[ i ],
				c: palette[ rc[ i ] ] ?? 0xdddddd,
			};
			if ( rb[ i ] > 0 ) bld.b = rb[ i ];
			buildings.push( bld );

		}

	}

	// Полигональные здания
	const polyCount = r.readUVarint();
	checkCount( polyCount, 6, r, 'полигональные здания' );
	if ( polyCount > 0 ) {

		const ringCounts = new Uint32Array( polyCount );
		let totalRings = 0;
		for ( let i = 0; i < polyCount; i ++ ) {

			const rc = readU32Min( r, 1, 'world.bin: у полигона здания должно быть ≥ 1 контура' );
			ringCounts[ i ] = rc;
			totalRings += rc;
			checkCount( totalRings, 1, r, 'контуры зданий' );

		}

		const vertCounts = new Uint32Array( totalRings );
		let totalVerts = 0;
		for ( let i = 0; i < totalRings; i ++ ) {

			const vc = readU32Min( r, 3, 'world.bin: контур здания должен содержать ≥ 3 вершин' );
			vertCounts[ i ] = vc;
			totalVerts += vc;
			checkCount( totalVerts, 2, r, 'вершины зданий' );

		}

		const dxs = new Int32Array( totalVerts );
		const dzs = new Int32Array( totalVerts );
		for ( let i = 0; i < totalVerts; i ++ ) dxs[ i ] = r.readSVarint();
		for ( let i = 0; i < totalVerts; i ++ ) dzs[ i ] = r.readSVarint();

		const pt = new Float64Array( polyCount );
		const pb = new Float64Array( polyCount );
		const pl = new Int32Array( polyCount );
		const ps = new Uint8Array( polyCount );
		const pc = new Uint32Array( polyCount );
		for ( let i = 0; i < polyCount; i ++ ) pt[ i ] = r.readUVarint() / 10;
		for ( let i = 0; i < polyCount; i ++ ) pb[ i ] = r.readUVarint() / 10;
		for ( let i = 0; i < polyCount; i ++ ) pl[ i ] = r.readUVarint();
		for ( let i = 0; i < polyCount; i ++ ) ps[ i ] = r.readU8();
		for ( let i = 0; i < polyCount; i ++ ) pc[ i ] = r.readUVarint();

		let rPtr = 0, vPtr = 0, prevFirstX = 0, prevFirstZ = 0;
		for ( let i = 0; i < polyCount; i ++ ) {

			const rc = ringCounts[ i ];
			let curX = 0, curZ = 0;
			let outer: number[] = [];
			const holes: number[][] = [];
			for ( let ri = 0; ri < rc; ri ++ ) {

				const vc = vertCounts[ rPtr ++ ];
				const flat: number[] = [];
				for ( let vi = 0; vi < vc; vi ++ ) {

					if ( ri === 0 && vi === 0 ) {

						curX = prevFirstX + dxs[ vPtr ];
						curZ = prevFirstZ + dzs[ vPtr ];
						prevFirstX = curX;
						prevFirstZ = curZ;

					} else {

						curX += dxs[ vPtr ];
						curZ += dzs[ vPtr ];

					}

					vPtr ++;
					flat.push( curX / 10, curZ / 10 );

				}

				if ( ri === 0 ) outer = flat;
				else holes.push( flat );

			}

			const bld: WorldBuilding = { o: outer, t: pt[ i ], l: pl[ i ], s: ps[ i ], c: palette[ pc[ i ] ] ?? 0xdddddd };
			if ( holes.length ) bld.h = holes;
			if ( pb[ i ] > 0 ) bld.b = pb[ i ];
			buildings.push( bld );

		}

	}

	// Имена зданий
	const namedCount = r.readUVarint();
	checkCount( namedCount, 2, r, 'имена зданий' );
	let prevNameIdx = 0;
	for ( let i = 0; i < namedCount; i ++ ) {

		const idx = prevNameIdx + r.readUVarint();
		prevNameIdx = idx;
		const byteLen = r.readUVarint();
		const name = td.decode( r.readBytes( byteLen ) );
		if ( buildings[ idx ] ) buildings[ idx ].n = name;

	}

	// Дороги
	const roadCount = r.readUVarint();
	checkCount( roadCount, 5, r, 'дороги' );
	const roads: WorldRoad[] = [];
	if ( roadCount > 0 ) {

		const vertCounts = new Uint32Array( roadCount );
		let totalVerts = 0;
		for ( let i = 0; i < roadCount; i ++ ) {

			const vc = readU32Min( r, 2, 'world.bin: дорога должна содержать ≥ 2 вершин' );
			vertCounts[ i ] = vc;
			totalVerts += vc;
			checkCount( totalVerts, 2, r, 'вершины дорог' );

		}

		const rw = new Float64Array( roadCount );
		const rk = new Uint8Array( roadCount );
		const rm = new Uint8Array( roadCount );
		const rl = new Uint8Array( roadCount );
		for ( let i = 0; i < roadCount; i ++ ) rw[ i ] = r.readUVarint() / 10;
		for ( let i = 0; i < roadCount; i ++ ) rk[ i ] = r.readU8();
		for ( let i = 0; i < roadCount; i ++ ) rm[ i ] = r.readU8();
		for ( let i = 0; i < roadCount; i ++ ) rl[ i ] = r.readU8();
		checkCount( totalVerts, 2, r, 'вершины дорог' );
		const dxs = new Int32Array( totalVerts );
		const dzs = new Int32Array( totalVerts );
		for ( let i = 0; i < totalVerts; i ++ ) dxs[ i ] = r.readSVarint();
		for ( let i = 0; i < totalVerts; i ++ ) dzs[ i ] = r.readSVarint();

		let vPtr = 0, prevFirstX = 0, prevFirstZ = 0;
		for ( let i = 0; i < roadCount; i ++ ) {

			const vc = vertCounts[ i ];
			const p: number[] = [];
			let curX = 0, curZ = 0;
			for ( let vi = 0; vi < vc; vi ++ ) {

				if ( vi === 0 ) {

					curX = prevFirstX + dxs[ vPtr ];
					curZ = prevFirstZ + dzs[ vPtr ];
					prevFirstX = curX;
					prevFirstZ = curZ;

				} else {

					curX += dxs[ vPtr ];
					curZ += dzs[ vPtr ];

				}

				vPtr ++;
				p.push( curX / 5, curZ / 5 );

			}

			roads.push( { p, w: rw[ i ], k: rk[ i ], m: rm[ i ], l: rl[ i ] } );

		}

	}

	// Перекрёстки
	let junctions: number[] = [];
	if ( computedJunctions ) {

		junctions = computeJunctions( roads );

	} else {

		const jCount = r.readUVarint();
		checkCount( jCount, 2, r, 'перекрёстки' );
		if ( jCount > 0 ) {

			const jx = new Int32Array( jCount );
			let px = 0;
			for ( let i = 0; i < jCount; i ++ ) jx[ i ] = ( px += r.readSVarint() );
			let pz = 0;
			for ( let i = 0; i < jCount; i ++ ) junctions.push( jx[ i ] / 5, ( pz += r.readSVarint() ) / 5 );

		}

	}

	// Переходы
	const crossings: number[] = [];
	const cCount = r.readUVarint();
	checkCount( cCount, 5, r, 'переходы' );
	if ( cCount > 0 ) {

		const cx = new Int32Array( cCount );
		const cz = new Int32Array( cCount );
		const ca = new Float64Array( cCount );
		let px = 0, pz = 0;
		for ( let i = 0; i < cCount; i ++ ) cx[ i ] = ( px += r.readSVarint() );
		for ( let i = 0; i < cCount; i ++ ) cz[ i ] = ( pz += r.readSVarint() );
		for ( let i = 0; i < cCount; i ++ ) ca[ i ] = ( r.readU16LE() / 65535 ) * ( 2 * Math.PI ) - Math.PI;
		for ( let i = 0; i < cCount; i ++ ) crossings.push( cx[ i ] / 5, cz[ i ] / 5, Math.round( ca[ i ] * 1000 ) / 1000, r.readUVarint() / 10 );

	}

	// Заборы
	const barriers: WorldBarrier[] = [];
	const bCount = r.readUVarint();
	checkCount( bCount, 4, r, 'заборы' );
	if ( bCount > 0 ) {

		const vertCounts = new Uint32Array( bCount );
		let totalVerts = 0;
		for ( let i = 0; i < bCount; i ++ ) {

			const vc = readU32Min( r, 2, 'world.bin: забор должен содержать ≥ 2 вершин' );
			vertCounts[ i ] = vc;
			totalVerts += vc;
			checkCount( totalVerts, 2, r, 'вершины заборов' );

		}

		const bt = new Uint8Array( bCount );
		const bh = new Float64Array( bCount );
		const gateCounts = new Uint32Array( bCount );
		let totalGates = 0;
		for ( let i = 0; i < bCount; i ++ ) bt[ i ] = r.readU8();
		for ( let i = 0; i < bCount; i ++ ) bh[ i ] = r.readUVarint() / 10;
		for ( let i = 0; i < bCount; i ++ ) {

			const gc = readU32Min( r, 0, 'world.bin: некорректное количество ворот забора' );
			gateCounts[ i ] = gc;
			totalGates += gc;
			checkCount( totalGates, 2, r, 'ворота заборов' );

		}

		const gateIdx = new Uint32Array( totalGates );
		const gateW = new Float64Array( totalGates );
		for ( let i = 0; i < totalGates; i ++ ) gateIdx[ i ] = readU32Min( r, 0, 'world.bin: некорректный индекс ворот забора' );
		for ( let i = 0; i < totalGates; i ++ ) gateW[ i ] = r.readUVarint() / 10;
		checkCount( totalVerts, 2, r, 'вершины заборов' );
		const dxs = new Int32Array( totalVerts );
		const dzs = new Int32Array( totalVerts );
		for ( let i = 0; i < totalVerts; i ++ ) dxs[ i ] = r.readSVarint();
		for ( let i = 0; i < totalVerts; i ++ ) dzs[ i ] = r.readSVarint();

		let vPtr = 0, gPtr = 0, prevFirstX = 0, prevFirstZ = 0;
		for ( let i = 0; i < bCount; i ++ ) {

			const vc = vertCounts[ i ];
			const p: number[] = [];
			let curX = 0, curZ = 0;
			for ( let vi = 0; vi < vc; vi ++ ) {

				if ( vi === 0 ) {

					curX = prevFirstX + dxs[ vPtr ];
					curZ = prevFirstZ + dzs[ vPtr ];
					prevFirstX = curX;
					prevFirstZ = curZ;

				} else {

					curX += dxs[ vPtr ];
					curZ += dzs[ vPtr ];

				}

				vPtr ++;
				p.push( curX / 5, curZ / 5 );

			}

			const bar: WorldBarrier = { p, t: bt[ i ] };
			if ( bh[ i ] > 0 ) bar.h = bh[ i ];
			const gc = gateCounts[ i ];
			if ( gc > 0 ) {

				const g: number[] = [];
				for ( let gi = 0; gi < gc; gi ++ ) {

					const idx = gateIdx[ gPtr ];
					if ( idx >= vc ) throw new Error( `world.bin: индекс ворот забора (${idx}) вне диапазона вершин (${vc})` );
					g.push( idx, gateW[ gPtr ] );
					gPtr ++;

				}

				bar.g = g;

			}

			barriers.push( bar );

		}

	}

	// Участки (areas)
	const areas: WorldArea[] = [];
	const aCount = r.readUVarint();
	checkCount( aCount, 2, r, 'участки' );
	if ( aCount > 0 ) {

		const ringCounts = new Uint32Array( aCount );
		let totalRings = 0;
		for ( let i = 0; i < aCount; i ++ ) {

			const rc = readU32Min( r, 1, 'world.bin: у участка должно быть ≥ 1 контура' );
			ringCounts[ i ] = rc;
			totalRings += rc;
			checkCount( totalRings, 1, r, 'контуры участков' );

		}

		const vertCounts = new Uint32Array( totalRings );
		let totalVerts = 0;
		for ( let i = 0; i < totalRings; i ++ ) {

			const vc = readU32Min( r, 3, 'world.bin: контур участка должен содержать ≥ 3 вершин' );
			vertCounts[ i ] = vc;
			totalVerts += vc;
			checkCount( totalVerts, 2, r, 'вершины участков' );

		}

		const kindStyle = new Uint8Array( aCount );
		for ( let i = 0; i < aCount; i ++ ) kindStyle[ i ] = r.readU8();
		checkCount( totalVerts, 2, r, 'вершины участков' );
		const dxs = new Int32Array( totalVerts );
		const dzs = new Int32Array( totalVerts );
		for ( let i = 0; i < totalVerts; i ++ ) dxs[ i ] = r.readSVarint();
		for ( let i = 0; i < totalVerts; i ++ ) dzs[ i ] = r.readSVarint();

		let rPtr = 0, vPtr = 0, prevFirstX = 0, prevFirstZ = 0;
		for ( let i = 0; i < aCount; i ++ ) {

			const rc = ringCounts[ i ];
			let curX = 0, curZ = 0;
			let outer: number[] = [];
			const holes: number[][] = [];
			for ( let ri = 0; ri < rc; ri ++ ) {

				const vc = vertCounts[ rPtr ++ ];
				const flat: number[] = [];
				for ( let vi = 0; vi < vc; vi ++ ) {

					if ( ri === 0 && vi === 0 ) {

						curX = prevFirstX + dxs[ vPtr ];
						curZ = prevFirstZ + dzs[ vPtr ];
						prevFirstX = curX;
						prevFirstZ = curZ;

					} else {

						curX += dxs[ vPtr ];
						curZ += dzs[ vPtr ];

					}

					vPtr ++;
					flat.push( curX / 5, curZ / 5 );

				}

				if ( ri === 0 ) outer = flat;
				else holes.push( flat );

			}

			const ks = kindStyle[ i ];
			const area: WorldArea = { o: outer, k: ks & 0x0f };
			if ( holes.length ) area.h = holes;
			const s = ( ks >> 4 ) & 0x0f;
			if ( s > 0 ) area.s = s;
			areas.push( area );

		}

	}

	// Деревья
	const trees: number[] = [];
	const tCount = r.readUVarint();
	checkCount( tCount, 2, r, 'деревья' );
	if ( tCount > 0 ) {

		const tx = new Int32Array( tCount );
		let px = 0;
		for ( let i = 0; i < tCount; i ++ ) tx[ i ] = ( px += r.readSVarint() );
		let pz = 0;
		for ( let i = 0; i < tCount; i ++ ) {

			const x = tx[ i ] / 2, z = ( pz += r.readSVarint() ) / 2;
			trees.push( x, z, treeScaleHash( x, z ) );

		}

	}

	return {
		data: { buildings, roads, junctions, crossings, barriers, areas, trees },
		proceduralTrees,
		computedJunctions,
	};

}

// ---------- Кодирование/декодирование рельефа terrain.q16 (encoding: 'q16d') ----------

export function encodeTerrainQ16( heights: ArrayLike<number>, res: number ): Uint8Array<ArrayBuffer> {

	if ( ! Number.isInteger( res ) || res < 2 ) {

		throw new Error( `terrain.q16: некорректное разрешение сетки ${res} (ожидается целое ≥ 2)` );

	}

	const n = res * res;
	if ( heights.length !== n ) {

		throw new Error( `terrain.q16: получено ${heights.length} высот, а для сетки ${res}×${res} нужно ${n}` );

	}

	let min = Infinity, max = - Infinity;
	for ( let k = 0; k < n; k ++ ) {

		const h = heights[ k ];
		if ( ! Number.isFinite( h ) ) {

			throw new Error( `terrain.q16: некорректная высота в узле ${k}: ${h}` );

		}

		if ( h < min ) min = h;
		if ( h > max ) max = h;

	}

	const rawScale = max > min ? Math.max( 0.01, ( max - min ) / 65535 ) : 0.01;
	const out = new ArrayBuffer( 8 + n * 2 );
	const dv = new DataView( out );
	dv.setFloat32( 0, min, true );
	dv.setFloat32( 4, rawScale, true );
	const minF = dv.getFloat32( 0, true );
	const scaleF = dv.getFloat32( 4, true );

	const qs = new Uint16Array( n );
	for ( let j = 0; j < res; j ++ ) {

		for ( let i = 0; i < res; i ++ ) {

			const idx = j * res + i;
			const q = Math.max( 0, Math.min( 65535, Math.round( ( heights[ idx ] - minF ) / scaleF ) ) );
			qs[ idx ] = q;
			const left = i > 0 ? qs[ idx - 1 ] : 0;
			const up = j > 0 ? qs[ idx - res ] : 0;
			const diag = ( i > 0 && j > 0 ) ? qs[ idx - res - 1 ] : 0;
			const pred = ( i > 0 && j > 0 ) ? ( left + up - diag ) : ( i > 0 ? left : ( j > 0 ? up : 0 ) );
			const delta = ( ( q - pred ) << 16 ) >> 16;
			dv.setInt16( 8 + idx * 2, delta, true );

		}

	}

	return new Uint8Array( out );

}

export function decodeTerrainQ16( bytes: Uint8Array, res: number ): Float32Array<ArrayBuffer> {

	if ( ! Number.isInteger( res ) || res < 2 ) {

		throw new Error( `terrain.q16: некорректное разрешение сетки ${res} (ожидается целое ≥ 2)` );

	}

	const n = res * res;
	const need = 8 + n * 2;
	if ( bytes.byteLength !== need ) {

		throw new Error( `terrain.q16: ${bytes.byteLength} байт, а для сетки ${res}×${res} нужно ${need}` );

	}

	const dv = new DataView( bytes.buffer, bytes.byteOffset, bytes.byteLength );
	const min = dv.getFloat32( 0, true );
	const scale = dv.getFloat32( 4, true );
	if ( ! Number.isFinite( min ) || ! Number.isFinite( scale ) || scale <= 0 ) {

		throw new Error( `terrain.q16: некорректный заголовок (min=${min}, scale=${scale})` );

	}

	const qs = new Uint16Array( n );
	const heights = new Float32Array( new ArrayBuffer( n * 4 ) );
	for ( let j = 0; j < res; j ++ ) {

		for ( let i = 0; i < res; i ++ ) {

			const idx = j * res + i;
			const left = i > 0 ? qs[ idx - 1 ] : 0;
			const up = j > 0 ? qs[ idx - res ] : 0;
			const diag = ( i > 0 && j > 0 ) ? qs[ idx - res - 1 ] : 0;
			const pred = ( i > 0 && j > 0 ) ? ( left + up - diag ) : ( i > 0 ? left : ( j > 0 ? up : 0 ) );
			const delta = dv.getInt16( 8 + idx * 2, true );
			const q = ( pred + delta ) & 0xffff;
			qs[ idx ] = q;
			heights[ idx ] = min + q * scale;

		}

	}

	return heights;

}
