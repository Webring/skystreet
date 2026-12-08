import * as THREE from 'three';
import { Avatar, NameTag } from '../skins/avatar.ts';
import { skinColors } from '../skins/skins.ts';
import { HandModel, VEHICLE_LOOK, type HandLook } from '../render/handModel.ts';
import { Cable } from '../render/cables.ts';
import { Cape } from '../render/cape.ts';
import { PoseBuffer } from './interp.ts';
import { decodePose, makePose, type PlayerInfo, type PoseFrame } from './protocol.ts';
import type { CableStyle, HeroDef } from '../content/types.ts';
import type { Vehicle } from '../vehicles/vehicles.ts';

export interface RemoteHost {
	scene: THREE.Object3D;
	hero( id: string ): HeroDef | undefined;
	createVehicle( kind: string ): Vehicle | null;
}

export const HAND_LOD = 35;
const STALE_MS = 4000;
const DEFAULT_CABLE: CableStyle = { color: 0x2b2b2b, tipColor: 0xc0c6cc, radius: 0.012 };

const _cam = new THREE.Vector3();
const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _up = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _hl = new THREE.Vector3();
const _hr = new THREE.Vector3();
const scratch = makePose();

function heroLook( def: HeroDef | undefined ): HandLook {

	return def?.look ?? VEHICLE_LOOK;

}

export class RemotePlayer {

	info: PlayerInfo;
	buffer: PoseBuffer;
	pose: PoseFrame;
	root: THREE.Group;
	avatar: Avatar;
	tag: NameTag;
	hands: HandModel[] | null;
	cables: Cable[];
	cape: Cape | null;
	vehicle: Vehicle | null;
	vehicleKind: string | null;
	shown: boolean;
	distance: number;

	constructor( info: PlayerInfo ) {

		this.info = info;
		this.buffer = new PoseBuffer();
		this.pose = makePose();
		this.root = new THREE.Group();
		this.root.name = `player-${info.id}`;
		this.root.visible = false;
		this.avatar = new Avatar( info.skin );
		this.tag = new NameTag();
		this.root.add( this.avatar.root, this.tag.sprite );
		this.hands = null;
		this.cables = [];
		this.cape = null;
		this.vehicle = null;
		this.vehicleKind = null;
		this.shown = false;
		this.distance = Infinity;

	}

	get position() {

		return this.pose.seated ? this.pose.vehiclePos : this.pose.head;

	}

}

export class RemotePlayers {

	host: RemoteHost;
	players: Map<number, RemotePlayer>;
	map: string;
	handPool: HandModel[][];

	constructor( host: RemoteHost ) {

		this.host = host;
		this.players = new Map();
		this.map = '';
		this.handPool = [];

	}

	setMap( id: string ) {

		if ( id === this.map ) return;
		this.map = id;
		for ( const p of this.players.values() ) {

			p.buffer.clear();
			this.hide( p );

		}

	}

	upsert( info: PlayerInfo ) {

		const prev = this.players.get( info.id );
		if ( ! prev ) {

			const p = new RemotePlayer( info );
			this.host.scene.add( p.root );
			this.players.set( info.id, p );
			this.applyHero( p );
			return p;

		}

		const heroChanged = prev.info.hero !== info.hero;
		if ( prev.info.map !== info.map ) {

			prev.buffer.clear();
			this.hide( prev );

		}

		prev.info = info;
		prev.avatar.setSkin( info.skin );
		if ( heroChanged ) this.applyHero( prev );
		if ( prev.vehicleKind && prev.vehicleKind !== info.vehicle ) this.dropVehicle( prev );
		return prev;

	}

	private applyHero( p: RemotePlayer ) {

		const def = this.host.hero( p.info.hero );
		if ( p.hands ) for ( const h of p.hands ) h.setLook( heroLook( def ) );
		for ( const c of p.cables ) c.setStyle( def?.cable ?? DEFAULT_CABLE );

	}

	remove( id: number ) {

		const p = this.players.get( id );
		if ( ! p ) return;
		this.players.delete( id );
		this.dropVehicle( p );
		if ( p.hands ) {

			for ( const h of p.hands ) p.root.remove( h.root );
			this.handPool.push( p.hands );

		}

		this.host.scene.remove( p.root );
		p.avatar.dispose();
		p.tag.dispose();

	}

	clear() {

		for ( const id of [ ...this.players.keys() ] ) this.remove( id );

	}

	receive( id: number, dv: DataView, offset: number, now: number ) {

		const p = this.players.get( id );
		if ( ! p || p.info.map !== this.map ) return false;
		if ( ! decodePose( dv, offset, scratch ) ) return false;
		p.buffer.push( scratch, now );
		return true;

	}

	private hide( p: RemotePlayer ) {

		p.root.visible = false;
		p.shown = false;
		if ( p.vehicle ) p.vehicle.group.visible = false;
		for ( const c of p.cables ) c.update( null, null, false );

	}

	private dropVehicle( p: RemotePlayer ) {

		if ( ! p.vehicle ) return;
		this.host.scene.remove( p.vehicle.group );
		p.vehicle = null;
		p.vehicleKind = null;

	}

	private ensureHands( p: RemotePlayer ) {

		if ( p.hands ) return p.hands;
		const hands = this.handPool.pop() ?? [ new HandModel( 0 ), new HandModel( 1 ) ];
		for ( const h of hands ) {

			h.setIndicator( 0x334455 );
			p.root.add( h.root );

		}

		p.hands = hands;
		this.applyHero( p );
		return hands;

	}

	private ensureCables( p: RemotePlayer ) {

		if ( p.cables.length ) return p.cables;
		p.cables = [ new Cable(), new Cable() ];
		for ( const c of p.cables ) p.root.add( c.group );
		this.applyHero( p );
		return p.cables;

	}

	private ensureVehicle( p: RemotePlayer ) {

		const kind = p.info.vehicle;
		if ( ! kind ) {

			this.dropVehicle( p );
			return null;

		}

		if ( p.vehicle && p.vehicleKind === kind ) return p.vehicle;
		this.dropVehicle( p );
		const v = this.host.createVehicle( kind );
		if ( ! v ) {

			p.vehicleKind = kind;
			return null;

		}

		v.prompt.visible = false;
		this.host.scene.add( v.group );
		p.vehicle = v;
		p.vehicleKind = kind;
		return v;

	}

	update( dt: number, now: number, camera: THREE.Camera ) {

		camera.getWorldPosition( _cam );
		for ( const p of this.players.values() ) {

			if ( p.info.map !== this.map || p.buffer.empty || p.buffer.stale( now, STALE_MS ) || ! p.buffer.sample( now, p.pose ) ) {

				if ( p.shown ) this.hide( p );
				continue;

			}

			this.show( p, dt, _cam );

		}

	}

	private show( p: RemotePlayer, dt: number, cam: THREE.Vector3 ) {

		const pose = p.pose;
		p.root.visible = true;
		p.shown = true;
		p.distance = pose.head.distanceTo( cam );

		let vehicle: Vehicle | null = null;
		if ( pose.seated ) vehicle = this.ensureVehicle( p );
		else if ( p.vehicle ) p.vehicle.group.visible = false;
		if ( vehicle ) {

			vehicle.group.visible = true;
			vehicle.phys.pos.copy( pose.vehiclePos );
			vehicle.phys.quat.copy( pose.vehicleQ );
			vehicle.phys.vel.copy( pose.vel );
			vehicle.sync( dt );

		}

		_up.set( 0, 1, 0 ).applyQuaternion( pose.vehicleQ );
		p.avatar.pose( { head: pose.head, headQ: pose.headQ, vel: pose.vel, seated: pose.seated, seatUp: pose.seated ? _up : undefined, hands: pose.hands }, dt );

		const near = p.distance < HAND_LOD;
		const handsShown = near && pose.hands.some( ( h ) => h.visible );
		if ( handsShown || p.hands ) {

			const hands = this.ensureHands( p );
			for ( let s = 0; s < 2; s ++ ) {

				const h = hands[ s ], hp = pose.hands[ s ];
				h.root.visible = near && hp.visible;
				if ( ! h.root.visible ) continue;
				h.root.position.copy( hp.pos );
				h.root.quaternion.copy( hp.quat );
				h.setGunHeld( pose.gunHand === s );
				h.update( dt, { trigger: hp.trigger, grip: hp.grip, indexTouch: hp.index, thumbTouch: hp.thumb } );

			}

		}

		p.avatar.showFists( ! p.hands?.[ 0 ].root.visible, ! p.hands?.[ 1 ].root.visible );

		if ( pose.cables.some( ( c ) => c.visible ) || p.cables.length ) {

			const cables = this.ensureCables( p );
			for ( let i = 0; i < 2; i ++ ) {

				const c = pose.cables[ i ];
				if ( ! c.visible || pose.seated ) {

					cables[ i ].update( null, null, false );
					continue;

				}

				const hand = p.hands?.[ c.hand ];
				if ( hand && hand.root.visible ) {

					hand.root.updateMatrixWorld( true );
					hand.muzzleWorld( _v );

				} else _v.copy( pose.hands[ c.hand ].visible ? pose.hands[ c.hand ].pos : pose.head );
				_v2.copy( _v ).lerp( c.anchor, c.tip );
				cables[ i ].update( _v, _v2, true );

			}

		}

		if ( pose.cape || p.cape ) {

			if ( ! p.cape ) {

				p.cape = new Cape();
				p.root.add( p.cape.mesh );

			}

			_fwd.set( 0, 0, - 1 ).applyQuaternion( pose.headQ );
			const yaw = Math.atan2( - _fwd.x, - _fwd.z );
			_hl.copy( pose.hands[ 0 ].visible ? pose.hands[ 0 ].pos : pose.head );
			_hr.copy( pose.hands[ 1 ].visible ? pose.hands[ 1 ].pos : pose.head );
			p.cape.update( dt, { open: pose.cape && ! pose.seated, headPos: pose.head, yaw, hands: [ _hl, _hr ], vel: pose.vel } );

		}

		const far = p.distance;
		p.tag.sprite.visible = far > 1.2;
		if ( p.tag.sprite.visible ) {

			const scale = THREE.MathUtils.clamp( far / 5, 1, 40 );
			p.tag.sprite.scale.set( 1.5 * scale, 0.328 * scale, 1 );
			p.tag.sprite.position.copy( pose.head ).y += 0.3 + 0.17 * scale;
			const detail = far >= 30 ? `${far >= 1000 ? ( far / 1000 ).toFixed( 1 ).replace( '.', ',' ) + ' км' : Math.round( far / 10 ) * 10 + ' м'}` : '';
			p.tag.set( p.info.name, skinColors( p.info.skin )[ 1 ], detail );

		}

	}

	list() {

		return [ ...this.players.values() ];

	}

	visible() {

		return this.list().filter( ( p ) => p.shown );

	}

}
