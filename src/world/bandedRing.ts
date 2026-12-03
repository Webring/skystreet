const BAND = 32;

export class BandedRing {

	flat: ArrayLike<number>;
	bands: Map<number, Float64Array>;

	constructor( ring: ArrayLike<number> | readonly ( readonly [ number, number ] )[] ) {

		this.flat = ring.length && Array.isArray( ring[ 0 ] ) ? ( ring as readonly ( readonly [ number, number ] )[] ).flat() : ring as ArrayLike<number>;
		this.bands = new Map();

	}

	edges( band: number ) {

		let e = this.bands.get( band );
		if ( e ) return e;
		const z0 = band * BAND, z1 = z0 + BAND, r = this.flat, n = r.length, out: number[] = [];
		for ( let i = 0, j = n - 2; i < n; j = i, i += 2 ) {

			const zi = r[ i + 1 ], zj = r[ j + 1 ];
			if ( ( zi > zj ? zi : zj ) >= z0 && ( zi < zj ? zi : zj ) <= z1 ) out.push( r[ i ], zi, r[ j ], zj );

		}

		e = Float64Array.from( out );
		this.bands.set( band, e );
		return e;

	}

	contains( x: number, z: number ) {

		const e = this.edges( Math.floor( z / BAND ) );
		let inside = false;
		for ( let k = 0; k < e.length; k += 4 ) {

			const xi = e[ k ], zi = e[ k + 1 ], xj = e[ k + 2 ], zj = e[ k + 3 ];
			if ( ( zi > z ) !== ( zj > z ) && x < ( ( xj - xi ) * ( z - zi ) ) / ( zj - zi ) + xi ) inside = ! inside;

		}

		return inside;

	}

}
