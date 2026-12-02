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

const _c = new THREE.Color();

export function buildBuildingGeometry( buildings: BuildingSpec[] ) {

	const walls = Array.from( { length: STYLE_COUNT }, () => new Acc() );
	const roofs = new Acc();
	const coll: number[] = [];

	for ( const b of buildings ) {

		_c.setHex( b.color );
		const cr = _c.r, cg = _c.g, cb = _c.b;
		const wall = walls[ b.style ] || walls[ 0 ];
		const floorH = b.floorH || 3;
		const uScale = 1 / ( BAY_WIDTH * TEX_BAYS );
		const vScale = 1 / ( floorH * TEX_FLOORS );
		const vb = ( b.base - b.ground ) * vScale, vt = ( b.top - b.ground ) * vScale;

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

					wall.push( v[ 0 ], v[ 1 ], v[ 2 ], nx, 0, nz, v[ 3 ], v[ 4 ], cr, cg, cb );
					coll.push( v[ 0 ], v[ 1 ], v[ 2 ] );

				}

			}

		}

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
		const rc = b.roofColor ?? 0x8a8a86;
		_c.setHex( rc );
		for ( const f of faces ) {

			let [ i0, i1, i2 ] = f;
			const p0 = all[ i0 ], p1 = all[ i1 ], p2 = all[ i2 ];
			// нормаль треугольника в XZ: хотим вверх (+y)
			const cross = ( p1.x - p0.x ) * ( p2.y - p0.y ) - ( p1.y - p0.y ) * ( p2.x - p0.x );
			// для (x,z) с y вверх: нормаль вверх, если cross < 0
			if ( cross > 0 ) [ i1, i2 ] = [ i2, i1 ];
			for ( const i of [ i0, i1, i2 ] ) {

				const p = all[ i ];
				roofs.push( p.x, b.top, p.y, 0, 1, 0, p.x / 8, p.y / 8, _c.r, _c.g, _c.b );
				coll.push( p.x, b.top, p.y );

			}

			if ( b.hanging ) {

				for ( const i of [ i0, i2, i1 ] ) {

					const p = all[ i ];
					roofs.push( p.x, b.base, p.y, 0, - 1, 0, p.x / 8, p.y / 8, _c.r * 0.7, _c.g * 0.7, _c.b * 0.7 );
					coll.push( p.x, b.base, p.y );

				}

			}

		}

	}

	const collision = new THREE.BufferGeometry();
	collision.setAttribute( 'position', new THREE.Float32BufferAttribute( coll, 3 ) );
	collision.computeBoundingSphere();

	return {
		walls: walls.map( ( a ) => a.geometry() ),
		roofs: roofs.geometry(),
		collision,
	};

}
