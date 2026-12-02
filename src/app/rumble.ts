export class Rumble {

	burst: number[];
	sent: number[];
	wait: number[];
	send: ( side: number, intensity: number, ms: number ) => void;

	constructor( send: ( side: number, intensity: number, ms: number ) => void ) {

		this.burst = [ 0, 0 ];
		this.sent = [ 0, 0 ];
		this.wait = [ 0, 0 ];
		this.send = send;

	}

	kick( side: number, v: number ) {

		this.burst[ side ] = Math.max( this.burst[ side ], v );
		this.wait[ side ] = 0;

	}

	both( v: number ) {

		this.kick( 0, v );
		this.kick( 1, v );

	}

	update( dt: number, base: number[] ) {

		for ( let s = 0; s < 2; s ++ ) {

			this.burst[ s ] *= Math.exp( - dt / 0.09 );
			const v = Math.min( 1, Math.max( base[ s ], this.burst[ s ] ) );
			this.wait[ s ] -= dt;
			if ( v < 0.02 ) {

				this.sent[ s ] = 0;
				continue;

			}

			if ( this.wait[ s ] > 0 && Math.abs( v - this.sent[ s ] ) < 0.05 ) continue;
			this.send( s, v, 80 );
			this.sent[ s ] = v;
			this.wait[ s ] = 0.05;

		}

	}

}
