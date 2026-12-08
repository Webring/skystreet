import { copyPose, makePose, type PoseFrame } from './protocol.ts';

export const INTERP_DELAY = 110;
export const MAX_EXTRAPOLATE = 250;
const KEEP = 24;

interface Snap {
	t: number;
	pose: PoseFrame;
}

export class PoseBuffer {

	snaps: Snap[];
	offset: number | null;
	lastRaw: number | null;
	base: number;
	pool: PoseFrame[];
	lastLocal: number;

	constructor() {

		this.snaps = [];
		this.offset = null;
		this.lastRaw = null;
		this.base = 0;
		this.pool = [];
		this.lastLocal = - Infinity;

	}

	unwrap( raw: number ) {

		if ( this.lastRaw === null ) {

			this.lastRaw = raw;
			this.base = 0;
			return raw;

		}

		const diff = ( ( raw - this.lastRaw ) | 0 );
		const prev = this.base + this.lastRaw;
		this.lastRaw = raw;
		const t = prev + diff;
		this.base = t - raw;
		return t;

	}

	push( pose: PoseFrame, localNow: number ) {

		const t = this.unwrap( pose.t >>> 0 );
		const sample = localNow - t;
		if ( this.offset === null || sample < this.offset ) this.offset = sample;
		else this.offset += ( sample - this.offset ) * 0.01;
		this.lastLocal = localNow;
		const newest = this.snaps[ this.snaps.length - 1 ];
		if ( newest && t <= newest.t ) {

			if ( t === newest.t ) copyPose( newest.pose, pose );
			return;

		}

		const recycled = this.snaps.length >= KEEP ? this.snaps.shift()!.pose : this.pool.pop() ?? makePose();
		this.snaps.push( { t, pose: copyPose( recycled, pose ) } );

	}

	get empty() {

		return this.snaps.length === 0;

	}

	sample( localNow: number, out: PoseFrame ): PoseFrame | null {

		const n = this.snaps.length;
		if ( ! n || this.offset === null ) return null;
		const rt = localNow - this.offset - INTERP_DELAY;
		const first = this.snaps[ 0 ], last = this.snaps[ n - 1 ];
		if ( rt <= first.t ) return copyPose( out, first.pose );
		if ( rt >= last.t ) {

			copyPose( out, last.pose );
			const ahead = Math.min( rt - last.t, MAX_EXTRAPOLATE ) / 1000;
			out.head.addScaledVector( last.pose.vel, ahead );
			for ( const h of out.hands ) h.pos.addScaledVector( last.pose.vel, ahead );
			if ( out.seated ) out.vehiclePos.addScaledVector( last.pose.vel, ahead );
			return out;

		}

		let i = n - 2;
		while ( i > 0 && this.snaps[ i ].t > rt ) i --;
		const a = this.snaps[ i ], b = this.snaps[ i + 1 ];
		const k = ( rt - a.t ) / Math.max( 1e-6, b.t - a.t );
		const near = k < 0.5 ? a.pose : b.pose;
		copyPose( out, near );
		out.head.lerpVectors( a.pose.head, b.pose.head, k );
		out.headQ.slerpQuaternions( a.pose.headQ, b.pose.headQ, k );
		out.vel.lerpVectors( a.pose.vel, b.pose.vel, k );
		for ( let s = 0; s < 2; s ++ ) {

			const ha = a.pose.hands[ s ], hb = b.pose.hands[ s ], ho = out.hands[ s ];
			if ( ha.visible && hb.visible ) {

				ho.pos.lerpVectors( ha.pos, hb.pos, k );
				ho.quat.slerpQuaternions( ha.quat, hb.quat, k );
				ho.trigger = ha.trigger + ( hb.trigger - ha.trigger ) * k;
				ho.grip = ha.grip + ( hb.grip - ha.grip ) * k;

			}

			const ca = a.pose.cables[ s ], cb = b.pose.cables[ s ], co = out.cables[ s ];
			if ( ca.visible && cb.visible && ca.hand === cb.hand ) {

				co.anchor.lerpVectors( ca.anchor, cb.anchor, k );
				co.tip = ca.tip + ( cb.tip - ca.tip ) * k;

			}

		}

		if ( a.pose.seated && b.pose.seated ) {

			out.vehiclePos.lerpVectors( a.pose.vehiclePos, b.pose.vehiclePos, k );
			out.vehicleQ.slerpQuaternions( a.pose.vehicleQ, b.pose.vehicleQ, k );

		}

		return out;

	}

	stale( localNow: number, ms = 3000 ) {

		return localNow - this.lastLocal > ms;

	}

	clear() {

		for ( const s of this.snaps ) this.pool.push( s.pose );
		this.snaps = [];
		this.offset = null;
		this.lastRaw = null;
		this.base = 0;

	}

}
