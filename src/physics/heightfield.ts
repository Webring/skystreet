import type * as THREE from 'three';

export const MAX_CRATERS = 16;

export interface CraterOptions {
	x: number;
	z: number;
	radius: number;
	depth: number;
	wallPower?: number;
}

export interface Crater {
	x: number;
	z: number;
	radius: number;
	depth: number;
	wallPower: number;
}

export function craterDepthAt( c: Crater, x: number, z: number ): number {

	const dist = Math.hypot( x - c.x, z - c.z );
	if ( dist >= c.radius ) return 0;
	return c.depth * ( 1 - Math.pow( dist / c.radius, c.wallPower ) );

}

// Регулярная сетка высот рельефа (y вверх, x — восток, z — юг).
export class HeightField {

	minX: number;
	minZ: number;
	size: number;
	res: number;
	data: Float32Array;
	step: number;
	isFlat?: boolean;
	craters: Crater[];

	constructor( minX: number, minZ: number, size: number, res: number, data: Float32Array ) {

		this.minX = minX;
		this.minZ = minZ;
		this.size = size;
		this.res = res; // вершин на сторону
		this.data = data; // Float32Array res*res, строки по z
		this.step = size / ( res - 1 );
		this.craters = [];

	}

	static flat( y = 0 ) {

		const hf = new HeightField( - 1e6, - 1e6, 2e6, 2, new Float32Array( [ y, y, y, y ] ) );
		hf.isFlat = true;
		return hf;

	}

	addCrater( opts: CraterOptions ): Crater {

		const crater: Crater = {
			x: opts.x,
			z: opts.z,
			radius: opts.radius,
			depth: opts.depth,
			wallPower: opts.wallPower ?? 5,
		};
		while ( this.craters.length >= MAX_CRATERS ) this.craters.shift();
		this.craters.push( crater );
		this.isFlat = false;
		return crater;

	}

	baseAt( x: number, z: number ) {

		const { res, data } = this;
		let fx = ( x - this.minX ) / this.step;
		let fz = ( z - this.minZ ) / this.step;
		fx = Math.min( Math.max( fx, 0 ), res - 1.0001 );
		fz = Math.min( Math.max( fz, 0 ), res - 1.0001 );
		const ix = Math.floor( fx ), iz = Math.floor( fz );
		const tx = fx - ix, tz = fz - iz;
		const i = iz * res + ix;
		// Ровно как треугольники PlaneGeometry (диагональ из (i, j+1) в (i+1, j)),
		// чтобы физика, дороги и видимая земля совпадали до сантиметра
		const a = data[ i ], d = data[ i + 1 ], b = data[ i + res ], c = data[ i + res + 1 ];
		if ( tx + tz <= 1 ) return a + ( d - a ) * tx + ( b - a ) * tz;
		return c + ( b - c ) * ( 1 - tx ) + ( d - c ) * ( 1 - tz );

	}

	at( x: number, z: number ) {

		let y = this.baseAt( x, z );
		if ( this.craters.length ) {

			let d = 0;
			for ( const c of this.craters ) {

				const dep = craterDepthAt( c, x, z );
				if ( dep > d ) d = dep;

			}

			y -= d;

		}

		return y;

	}

	normal( x: number, z: number, out: THREE.Vector3 ) {

		const nearCrater = this.craters.some( ( c ) => Math.hypot( x - c.x, z - c.z ) <= c.radius + 8 );
		const e = nearCrater ? 0.5 : Math.max( this.step * 0.5, 0.5 );
		const dx = this.at( x + e, z ) - this.at( x - e, z );
		const dz = this.at( x, z + e ) - this.at( x, z - e );
		return out.set( - dx, 2 * e, - dz ).normalize();

	}

}
