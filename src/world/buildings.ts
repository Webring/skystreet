import * as THREE from 'three';
import { TEX_BAYS, TEX_FLOORS, BAY_WIDTH } from '../render/textures.ts';

export const STYLE_COUNT = 6;

// Здания → геометрия: стены по стилям (с UV под окна), крыши, геометрия столкновений.
// building: { outer: [[x,z]..], holes: [[[x,z]..]], base: y низа стен, ground: y земли (отсчёт этажей),
//             top: y крыши, floorH, style, color }

export type XZ = [ x: number, z: number ];
export interface BuildingSpec {
	outer: XZ[];
	holes?: XZ[][];
	base: number;
	ground: number;
	top: number;
	floorH?: number;
	style: number;
	color: number;
	roofColor?: number;
	hanging?: boolean; // навес, переход: снизу тоже нужна «крыша»
	name?: string;
}
export type BuildingGeometry = ReturnType<typeof buildBuildingGeometry>;

class Acc {

	pos: number[];
	norm: number[];
	uv: number[] | null;
	col: number[] | null;

	constructor( withUV = true, withColor = true ) {

		this.pos = []; this.norm = []; this.uv = withUV ? [] : null; this.col = withColor ? [] : null;

	}

	push( x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number, r: number, g: number, b: number ) {

		this.pos.push( x, y, z );
		this.norm.push( nx, ny, nz );
		if ( this.uv ) this.uv.push( u, v );
		if ( this.col ) this.col.push( r, g, b );

	}

	geometry() {

		if ( ! this.pos.length ) return null;
		const g = new THREE.BufferGeometry();
		g.setAttribute( 'position', new THREE.Float32BufferAttribute( this.pos, 3 ) );
		g.setAttribute( 'normal', new THREE.Float32BufferAttribute( this.norm, 3 ) );
		if ( this.uv ) g.setAttribute( 'uv', new THREE.Float32BufferAttribute( this.uv, 2 ) );
		if ( this.col ) g.setAttribute( 'color', new THREE.Float32BufferAttribute( this.col, 3 ) );
		g.computeBoundingSphere();
		return g;

	}

}

const ringArea = ( r: XZ[] ) => {

	let a = 0;
	for ( let i = 0, n = r.length; i < n; i ++ ) {

		const p = r[ i ], q = r[ ( i + 1 ) % n ];
		a += p[ 0 ] * q[ 1 ] - q[ 0 ] * p[ 1 ];

	}

	return a / 2;

};

export type BuildingDetail = 'near' | 'far';
export interface BuildBuildingOptions {
	detail?: BuildingDetail;
	spawnPoint?: XZ | null;
	visual?: boolean;
	collision?: boolean;
	merged?: boolean;
}

const _c = new THREE.Color();
const _va = new THREE.Vector3();
const _vb = new THREE.Vector3();
const _vc = new THREE.Vector3();
const _vn = new THREE.Vector3();

function pointInRing( x: number, z: number, r: XZ[] ) {

	let inside = false;
	for ( let i = 0, j = r.length - 1; i < r.length; j = i ++ ) {

		const [ xi, zi ] = r[ i ], [ xj, zj ] = r[ j ];
		if ( ( zi > z ) !== ( zj > z ) && x < ( ( xj - xi ) * ( z - zi ) ) / ( zj - zi ) + xi ) inside = ! inside;

	}

	return inside;

}

function pointInPoly( x: number, z: number, outer: XZ[], holes?: XZ[][] ) {

	if ( ! pointInRing( x, z, outer ) ) return false;
	if ( holes ) for ( const h of holes ) if ( pointInRing( x, z, h ) ) return false;
	return true;

}

function buildingHash( b: BuildingSpec ) {

	const p = b.outer[ 0 ];
	const ix = Math.round( p[ 0 ] * 10 ), iz = Math.round( p[ 1 ] * 10 );
	let h = ( Math.imul( ix, 374761393 ) + Math.imul( iz, 668265263 ) ) >>> 0;
	h = Math.imul( h ^ ( h >>> 13 ), 1274126177 ) >>> 0;
	return ( h ^ ( h >>> 16 ) ) >>> 0;

}

function pushTri(
	acc: Acc | null, coll: number[] | null,
	ax: number, ay: number, az: number,
	bx: number, by: number, bz: number,
	cx: number, cy: number, cz: number,
	nx: number, ny: number, nz: number,
	r: number, g: number, b: number,
	addToColl = true,
) {

	if ( acc ) {

		acc.push( ax, ay, az, nx, ny, nz, ax / 8, az / 8, r, g, b );
		acc.push( bx, by, bz, nx, ny, nz, bx / 8, bz / 8, r, g, b );
		acc.push( cx, cy, cz, nx, ny, nz, cx / 8, cz / 8, r, g, b );

	}

	if ( coll && addToColl ) coll.push( ax, ay, az, bx, by, bz, cx, cy, cz );

}

function pushQuad(
	acc: Acc | null, coll: number[] | null,
	ax: number, ay: number, az: number,
	bx: number, by: number, bz: number,
	cx: number, cy: number, cz: number,
	dx: number, dy: number, dz: number,
	wantNx: number, wantNy: number, wantNz: number,
	r: number, g: number, b: number,
	addToColl = true,
) {

	_va.set( ax, ay, az );
	_vb.set( bx, by, bz );
	_vc.set( cx, cy, cz );
	THREE.Triangle.getNormal( _va, _vb, _vc, _vn );
	const flip = _vn.x * wantNx + _vn.y * wantNy + _vn.z * wantNz < 0;
	const n = _vn.length() > 1e-6 ? _vn : _vn.set( wantNx, wantNy, wantNz );
	const nx = flip ? - n.x : n.x, ny = flip ? - n.y : n.y, nz = flip ? - n.z : n.z;
	if ( flip ) {

		pushTri( acc, coll, ax, ay, az, cx, cy, cz, bx, by, bz, nx, ny, nz, r, g, b, addToColl );
		pushTri( acc, coll, ax, ay, az, dx, dy, dz, cx, cy, cz, nx, ny, nz, r, g, b, addToColl );

	} else {

		pushTri( acc, coll, ax, ay, az, bx, by, bz, cx, cy, cz, nx, ny, nz, r, g, b, addToColl );
		pushTri( acc, coll, ax, ay, az, cx, cy, cz, dx, dy, dz, nx, ny, nz, r, g, b, addToColl );

	}

}

function addPitchedRoof( b: BuildingSpec, roofs: Acc | null, coll: number[] | null, isSpawn: boolean ) {

	if ( isSpawn || b.hanging || b.outer.length !== 4 || ( b.holes && b.holes.length ) ) return false;
	const [ p0, p1, p2, p3 ] = b.outer;
	const e0x = p1[ 0 ] - p0[ 0 ], e0z = p1[ 1 ] - p0[ 1 ], l0 = Math.hypot( e0x, e0z );
	const e1x = p2[ 0 ] - p1[ 0 ], e1z = p2[ 1 ] - p1[ 1 ], l1 = Math.hypot( e1x, e1z );
	const e2x = p3[ 0 ] - p2[ 0 ], e2z = p3[ 1 ] - p2[ 1 ], l2 = Math.hypot( e2x, e2z );
	const e3x = p0[ 0 ] - p3[ 0 ], e3z = p0[ 1 ] - p3[ 1 ], l3 = Math.hypot( e3x, e3z );
	if ( Math.min( l0, l1, l2, l3 ) < 3.2 ) return false;
	const d01 = ( e0x * e1x + e0z * e1z ) / ( l0 * l1 );
	const d12 = ( e1x * e2x + e1z * e2z ) / ( l1 * l2 );
	const d23 = ( e2x * e3x + e2z * e3z ) / ( l2 * l3 );
	const d30 = ( e3x * e0x + e3z * e0z ) / ( l3 * l0 );
	if ( Math.max( Math.abs( d01 ), Math.abs( d12 ), Math.abs( d23 ), Math.abs( d30 ) ) > 0.14 ) return false;
	if ( Math.min( l0, l2 ) / Math.max( l0, l2 ) < 0.75 || Math.min( l1, l3 ) / Math.max( l1, l3 ) < 0.75 ) return false;

	const long02 = l0 + l2 >= l1 + l3;
	const shortSpan = long02 ? ( l1 + l3 ) * 0.5 : ( l0 + l2 ) * 0.5;
	if ( shortSpan > 18 ) return false;

	const rh = THREE.MathUtils.clamp( shortSpan * 0.24, 0.9, 2.6 );
	const top = b.top, peak = top + rh;
	const a0 = long02 ? p0 : p1;
	const a1 = long02 ? p1 : p2;
	const a2 = long02 ? p2 : p3;
	const a3 = long02 ? p3 : p0;
	const m0x = ( a3[ 0 ] + a0[ 0 ] ) * 0.5, m0z = ( a3[ 1 ] + a0[ 1 ] ) * 0.5;
	const m1x = ( a1[ 0 ] + a2[ 0 ] ) * 0.5, m1z = ( a1[ 1 ] + a2[ 1 ] ) * 0.5;
	const cx = ( a0[ 0 ] + a1[ 0 ] + a2[ 0 ] + a3[ 0 ] ) * 0.25;
	const cz = ( a0[ 1 ] + a1[ 1 ] + a2[ 1 ] + a3[ 1 ] ) * 0.25;

	_c.setHex( b.roofColor ?? 0x8a4a3a );
	const rr = _c.r, rg = _c.g, rb = _c.b;
	pushQuad( roofs, coll, a0[ 0 ], top, a0[ 1 ], a1[ 0 ], top, a1[ 1 ], m1x, peak, m1z, m0x, peak, m0z, 0, 1, 0, rr, rg, rb, true );
	pushQuad( roofs, coll, a2[ 0 ], top, a2[ 1 ], a3[ 0 ], top, a3[ 1 ], m0x, peak, m0z, m1x, peak, m1z, 0, 1, 0, rr, rg, rb, true );

	// Фронтоны на торцах (цвет стен чуть темнее)
	_c.setHex( b.color );
	const gr = _c.r * 0.88, gg = _c.g * 0.88, gb = _c.b * 0.88;
	for ( const [ g0, g1, mx, mz ] of [ [ a1, a2, m1x, m1z ], [ a3, a0, m0x, m0z ] ] as const ) {

		_va.set( g0[ 0 ], top, g0[ 1 ] );
		_vb.set( g1[ 0 ], top, g1[ 1 ] );
		_vc.set( mx, peak, mz );
		THREE.Triangle.getNormal( _va, _vb, _vc, _vn );
		const outX = mx - cx, outZ = mz - cz;
		const flip = _vn.x * outX + _vn.z * outZ < 0;
		const nx = flip ? - _vn.x : _vn.x, ny = flip ? - _vn.y : _vn.y, nz = flip ? - _vn.z : _vn.z;
		if ( flip ) pushTri( roofs, coll, g0[ 0 ], top, g0[ 1 ], mx, peak, mz, g1[ 0 ], top, g1[ 1 ], nx, ny, nz, gr, gg, gb, true );
		else pushTri( roofs, coll, g0[ 0 ], top, g0[ 1 ], g1[ 0 ], top, g1[ 1 ], mx, peak, mz, nx, ny, nz, gr, gg, gb, true );

	}

	return true;

}

function addRooftopUnits( b: BuildingSpec, area: number, roofs: Acc | null, coll: number[] | null, spawnPoint?: XZ | null ) {

	if ( b.hanging || b.style === 5 || b.top - b.ground < 9 || area < 120 || b.outer.length < 3 ) return;
	const h = buildingHash( b );
	if ( ( h % 10 ) >= 7 ) return;

	let cx = 0, cz = 0;
	for ( const [ x, z ] of b.outer ) {

		cx += x;
		cz += z;

	}

	cx /= b.outer.length;
	cz /= b.outer.length;

	// Ось вдоль самого длинного ребра
	let ux = 1, uz = 0, bestLen = 0;
	for ( let i = 0; i < b.outer.length; i ++ ) {

		const p = b.outer[ i ], q = b.outer[ ( i + 1 ) % b.outer.length ];
		const dx = q[ 0 ] - p[ 0 ], dz = q[ 1 ] - p[ 1 ], len = Math.hypot( dx, dz );
		if ( len > bestLen ) {

			bestLen = len;
			ux = dx / len;
			uz = dz / len;

		}

	}

	const vx = - uz, vz = ux;
	const units = area >= 320 && ( h % 3 ) === 0 ? 2 : 1;
	for ( let uIdx = 0; uIdx < units; uIdx ++ ) {

		const uh = ( h ^ ( uIdx * 2654435761 ) ) >>> 0;
		const signU = uIdx === 0 ? ( ( uh & 1 ) ? 1 : - 1 ) : - ( ( h & 1 ) ? 1 : - 1 );
		const signV = ( uh & 2 ) ? 1 : - 1;
		const offU = signU * ( 2.6 + ( ( uh >>> 2 ) % 5 ) * 0.6 );
		const offV = signV * ( 1.4 + ( ( uh >>> 5 ) % 4 ) * 0.5 );
		const ox = cx + ux * offU + vx * offV;
		const oz = cz + uz * offU + vz * offV;
		if ( spawnPoint && Math.hypot( ox - spawnPoint[ 0 ], oz - spawnPoint[ 1 ] ) < 4.5 ) continue;

		const hw = uIdx === 0 ? 1.5 + ( ( uh >>> 8 ) % 5 ) * 0.25 : 1.0 + ( ( uh >>> 8 ) % 4 ) * 0.2;
		const hd = uIdx === 0 ? 1.3 + ( ( uh >>> 11 ) % 4 ) * 0.2 : 0.9 + ( ( uh >>> 11 ) % 3 ) * 0.2;
		const sh = uIdx === 0 ? 2.1 + ( ( uh >>> 14 ) % 5 ) * 0.3 : 1.1 + ( ( uh >>> 14 ) % 4 ) * 0.2;

		const pad = 0.8;
		let fits = pointInPoly( ox, oz, b.outer, b.holes );
		if ( fits ) {

			for ( const [ su, sv ] of [ [ - 1, - 1 ], [ 1, - 1 ], [ 1, 1 ], [ - 1, 1 ] ] ) {

				const px = ox + ux * ( hw + pad ) * su + vx * ( hd + pad ) * sv;
				const pz = oz + uz * ( hw + pad ) * su + vz * ( hd + pad ) * sv;
				if ( ! pointInPoly( px, pz, b.outer, b.holes ) ) {

					fits = false;
					break;

				}

			}

		}

		if ( ! fits ) continue;

		const c0: XZ = [ ox - ux * hw - vx * hd, oz - uz * hw - vz * hd ];
		const c1: XZ = [ ox + ux * hw - vx * hd, oz + uz * hw - vz * hd ];
		const c2: XZ = [ ox + ux * hw + vx * hd, oz + uz * hw + vz * hd ];
		const c3: XZ = [ ox - ux * hw + vx * hd, oz - uz * hw + vz * hd ];
		const y0 = b.top, y1 = b.top + sh;
		_c.setHex( uIdx === 0 ? 0x8d8f94 : 0x777c82 );
		const rr = _c.r, rg = _c.g, rb = _c.b;
		const corners: XZ[] = [ c0, c1, c2, c3 ];
		for ( let i = 0; i < 4; i ++ ) {

			const a = corners[ i ], bb = corners[ ( i + 1 ) % 4 ];
			const mx = ( a[ 0 ] + bb[ 0 ] ) * 0.5 - ox, mz = ( a[ 1 ] + bb[ 1 ] ) * 0.5 - oz;
			const ml = Math.hypot( mx, mz ) || 1;
			pushQuad( roofs, coll, a[ 0 ], y0, a[ 1 ], bb[ 0 ], y0, bb[ 1 ], bb[ 0 ], y1, bb[ 1 ], a[ 0 ], y1, a[ 1 ], mx / ml, 0, mz / ml, rr * 0.9, rg * 0.9, rb * 0.9, true );

		}

		pushQuad( roofs, coll, c0[ 0 ], y1, c0[ 1 ], c1[ 0 ], y1, c1[ 1 ], c2[ 0 ], y1, c2[ 1 ], c3[ 0 ], y1, c3[ 1 ], 0, 1, 0, rr, rg, rb, true );

	}

}

// Митрованный парапет по внешнему периметру без наложений в углах и без щелей на вогнутых поворотах
function addParapet( ring: XZ[], ccw: boolean, top: number, rc: number, roofs: Acc ) {

	const pts: XZ[] = [];
	for ( const p of ring ) {

		const prev = pts[ pts.length - 1 ];
		if ( ! prev || Math.hypot( p[ 0 ] - prev[ 0 ], p[ 1 ] - prev[ 1 ] ) >= 0.01 ) pts.push( p );

	}

	if ( pts.length >= 2 && Math.hypot( pts[ 0 ][ 0 ] - pts[ pts.length - 1 ][ 0 ], pts[ 0 ][ 1 ] - pts[ pts.length - 1 ][ 1 ] ) < 0.01 ) pts.pop();
	const m = pts.length;
	if ( m < 3 ) return;

	const enx: number[] = new Array( m );
	const enz: number[] = new Array( m );
	for ( let i = 0; i < m; i ++ ) {

		const [ ax, az ] = pts[ i ], [ bx, bz ] = pts[ ( i + 1 ) % m ];
		const dx = bx - ax, dz = bz - az, len = Math.hypot( dx, dz );
		enx[ i ] = ( ccw ? dz : - dz ) / len;
		enz[ i ] = ( ccw ? - dx : dx ) / len;

	}

	const t = 0.32, ph = 0.55, yt = top + ph;
	const inner: XZ[] = new Array( m );
	for ( let i = 0; i < m; i ++ ) {

		const prev = ( i - 1 + m ) % m;
		const i0x = - enx[ prev ], i0z = - enz[ prev ];
		const i1x = - enx[ i ], i1z = - enz[ i ];
		const denom = 1 + i0x * i1x + i0z * i1z;
		let mx: number, mz: number;
		if ( denom < 1e-4 ) {

			mx = i1x * t;
			mz = i1z * t;

		} else {

			const k = t / denom;
			mx = ( i0x + i1x ) * k;
			mz = ( i0z + i1z ) * k;
			const ml = Math.hypot( mx, mz );
			if ( ml > 2.5 * t ) {

				const s = ( 2.5 * t ) / ml;
				mx *= s;
				mz *= s;

			}

		}

		inner[ i ] = [ pts[ i ][ 0 ] + mx, pts[ i ][ 1 ] + mz ];

	}

	_c.setHex( rc );
	const rr = _c.r, rg = _c.g, rb = _c.b;
	const pr = rr * 0.92, pg = rg * 0.92, pb = rb * 0.92;
	for ( let i = 0; i < m; i ++ ) {

		const j = ( i + 1 ) % m;
		const [ ax, az ] = pts[ i ], [ bx, bz ] = pts[ j ];
		const [ iax, iaz ] = inner[ i ], [ ibx, ibz ] = inner[ j ];
		const nx = enx[ i ], nz = enz[ i ];
		pushQuad( roofs, null, ax, top, az, bx, top, bz, bx, yt, bz, ax, yt, az, nx, 0, nz, pr, pg, pb, false );
		pushQuad( roofs, null, ax, yt, az, bx, yt, bz, ibx, yt, ibz, iax, yt, iaz, 0, 1, 0, rr, rg, rb, false );
		pushQuad( roofs, null, ibx, top, ibz, iax, top, iaz, iax, yt, iaz, ibx, yt, ibz, - nx, 0, - nz, pr * 0.9, pg * 0.9, pb * 0.9, false );

	}

}

export function buildBuildingGeometry( buildings: BuildingSpec[], opts: BuildBuildingOptions = {} ) {

	const near = opts.detail === 'near';
	const wantVisual = opts.visual !== false;
	const wantColl = opts.collision !== false;
	const merged = !! opts.merged && wantVisual;
	const walls = wantVisual && ! merged ? Array.from( { length: STYLE_COUNT }, () => new Acc() ) : null;
	const roofs = wantVisual && ! merged ? new Acc() : null;
	const mergedAcc = merged ? new Acc( false, true ) : null;
	const coll: number[] | null = wantColl ? [] : null;
	const wallShade = merged ? 0.8 : 1;
	const roofShade = merged ? 0.92 : 1;

	if ( wantVisual || wantColl ) for ( const b of buildings ) {

		_c.setHex( b.color );
		const cr = _c.r * wallShade, cg = _c.g * wallShade, cb = _c.b * wallShade;
		const wall = mergedAcc ?? ( walls ? ( walls[ b.style ] || walls[ 0 ] ) : null );
		const roofAcc = mergedAcc ?? roofs;
		const floorH = b.floorH || 3;
		const uScale = 1 / ( BAY_WIDTH * TEX_BAYS );
		const vScale = 1 / ( floorH * TEX_FLOORS );
		const vb = ( b.base - b.ground ) * vScale, vt = ( b.top - b.ground ) * vScale;
		const area = Math.abs( ringArea( b.outer ) );
		const wantParapet = wantVisual && near && ! b.hanging && b.style !== 5 && b.top - b.ground >= 6 && b.outer.length >= 3 && area >= 50;
		const rc = b.roofColor ?? 0x8a8a86;

		const rings: [ XZ[], boolean ][] = [ [ b.outer, false ], ...( b.holes || [] ).map( ( h ): [ XZ[], boolean ] => [ h, true ] ) ];
		for ( const [ ring, isHole ] of rings ) {

			const n = ring.length;
			if ( n < 3 ) continue;
			const ccw = ringArea( ring ) > 0;
			let s = 0;
			for ( let i = 0; i < n; i ++ ) {

				const [ ax, az ] = ring[ i ], [ bx, bz ] = ring[ ( i + 1 ) % n ];
				const dx = bx - ax, dz = bz - az;
				const len = Math.hypot( dx, dz );
				if ( len < 0.01 ) continue;
				// наружная нормаль (для двора — внутрь двора)
				let nx = ccw ? dz : - dz, nz = ccw ? - dx : dx;
				if ( isHole ) {

					nx = - nx; nz = - nz;

				}

				nx /= len; nz /= len;
				const u0 = s * uScale, u1 = ( s + len ) * uScale;
				s += len;
				// левая нормаль ребра (-dz, dx): совпадает с наружной → прямой порядок обхода
				const straight = - dz * nx + dx * nz > 0;
				const A0 = [ ax, b.base, az, u0, vb ], B0 = [ bx, b.base, bz, u1, vb ];
				const B1 = [ bx, b.top, bz, u1, vt ], A1 = [ ax, b.top, az, u0, vt ];
				const tris = straight ? [ A0, B0, B1, A0, B1, A1 ] : [ A0, B1, B0, A0, A1, B1 ];
				for ( const v of tris ) {

					if ( wall ) wall.push( v[ 0 ], v[ 1 ], v[ 2 ], nx, 0, nz, v[ 3 ], v[ 4 ], cr, cg, cb );
					if ( coll ) coll.push( v[ 0 ], v[ 1 ], v[ 2 ] );

				}

			}

			if ( wantParapet && ! isHole && roofAcc ) addParapet( ring, ccw, b.top, rc, roofAcc );

		}

		const isSpawn = !! ( opts.spawnPoint && pointInRing( opts.spawnPoint[ 0 ], opts.spawnPoint[ 1 ], b.outer ) );
		if ( near && b.style === 5 && addPitchedRoof( b, roofAcc, coll, isSpawn ) ) continue;

		// Крыша (и днище, если здание «висит» — навес, переход)
		const contour = b.outer.map( ( p ) => new THREE.Vector2( p[ 0 ], p[ 1 ] ) );
		const holes = ( b.holes || [] ).map( ( h ) => h.map( ( p ) => new THREE.Vector2( p[ 0 ], p[ 1 ] ) ) );
		let faces: number[][];
		try {

			faces = THREE.ShapeUtils.triangulateShape( contour, holes );

		} catch ( e ) {

			faces = [];

		}

		const all = contour.concat( ...holes );
		_c.setHex( rc );
		const rcr = _c.r * roofShade, rcg = _c.g * roofShade, rcb = _c.b * roofShade;
		for ( const f of faces ) {

			let [ i0, i1, i2 ] = f;
			const p0 = all[ i0 ], p1 = all[ i1 ], p2 = all[ i2 ];
			// нормаль треугольника в XZ: хотим вверх (+y)
			const cross = ( p1.x - p0.x ) * ( p2.y - p0.y ) - ( p1.y - p0.y ) * ( p2.x - p0.x );
			// для (x,z) с y вверх: нормаль вверх, если cross < 0
			if ( cross > 0 ) [ i1, i2 ] = [ i2, i1 ];
			for ( const i of [ i0, i1, i2 ] ) {

				const p = all[ i ];
				if ( roofAcc ) roofAcc.push( p.x, b.top, p.y, 0, 1, 0, p.x / 8, p.y / 8, rcr, rcg, rcb );
				if ( coll ) coll.push( p.x, b.top, p.y );

			}

			if ( b.hanging ) {

				for ( const i of [ i0, i2, i1 ] ) {

					const p = all[ i ];
					if ( roofAcc ) roofAcc.push( p.x, b.base, p.y, 0, - 1, 0, p.x / 8, p.y / 8, rcr * 0.7, rcg * 0.7, rcb * 0.7 );
					if ( coll ) coll.push( p.x, b.base, p.y );

				}

			}

		}

		if ( near ) addRooftopUnits( b, area, roofAcc, coll, opts.spawnPoint );

	}

	const collision = new THREE.BufferGeometry();
	if ( coll && coll.length ) {

		collision.setAttribute( 'position', new THREE.Float32BufferAttribute( coll, 3 ) );
		collision.computeBoundingSphere();

	}

	return {
		walls: walls ? walls.map( ( a ) => a.geometry() ) : Array.from( { length: STYLE_COUNT }, () => null ),
		roofs: roofs ? roofs.geometry() : null,
		merged: mergedAcc ? mergedAcc.geometry() : null,
		collision,
	};

}
