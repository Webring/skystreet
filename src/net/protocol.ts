import * as THREE from 'three';
import { readSkin, isToken, type SkinSpec } from '../skins/skins.ts';

export const PROTOCOL_VERSION = 1;
export const MSG_STATE = 1;
export const POSE_V1 = 1;
export const MAX_NAME = 20;
export const MAX_ROOM = 32;
export const DEFAULT_ROOM = 'общая';

export interface Profile {
	name: string;
	map: string;
	hero: string;
	vehicle: string | null;
	skin: SkinSpec;
}

export interface PlayerInfo extends Profile {
	id: number;
}

export type ServerMessage =
	| { t: 'welcome'; v: number; id: number; room: string; rate: number; players: PlayerInfo[] }
	| { t: 'join'; player: PlayerInfo }
	| { t: 'info'; player: PlayerInfo }
	| { t: 'leave'; id: number }
	| { t: 'pong'; c: number }
	| { t: 'error'; code: string; message: string };

function cleanText( raw: string, max: number ) {

	let out = '';
	let space = false;
	for ( const ch of raw ) {

		const cp = ch.codePointAt( 0 )!;
		if ( cp < 32 || ( cp >= 0x7f && cp < 0xa0 ) || /[​-‏‪-‮⁠-⁩﻿­]/.test( ch ) ) continue;
		if ( /\s/.test( ch ) ) {

			space = out.length > 0;
			continue;

		}

		if ( space ) out += ' ';
		space = false;
		out += ch;

	}

	return Array.from( out ).slice( 0, max ).join( '' ).trimEnd();

}

export function cleanName( raw: string ) {

	return cleanText( raw, MAX_NAME );

}

export function cleanRoom( raw: string ) {

	return cleanText( raw, MAX_ROOM ).toLowerCase() || DEFAULT_ROOM;

}

export function readPlayer( raw: unknown ): PlayerInfo | null {

	if ( ! raw || typeof raw !== 'object' ) return null;
	const r = raw as Record<string, unknown>;
	if ( typeof r.id !== 'number' || ! Number.isInteger( r.id ) || r.id < 1 || r.id > 65535 ) return null;
	if ( typeof r.name !== 'string' || ! isToken( r.map, 48 ) || ! isToken( r.hero, 48 ) ) return null;
	if ( r.vehicle !== null && r.vehicle !== undefined && ! isToken( r.vehicle, 48 ) ) return null;
	const skin = readSkin( r.skin );
	if ( ! skin ) return null;
	return { id: r.id, name: cleanName( r.name ) || `Игрок ${r.id}`, map: r.map, hero: r.hero, vehicle: ( r.vehicle as string | null | undefined ) ?? null, skin };

}

export function parseServer( text: string ): ServerMessage | null {

	let raw: unknown;
	try {

		raw = JSON.parse( text );

	} catch {

		return null;

	}

	if ( ! raw || typeof raw !== 'object' ) return null;
	const r = raw as Record<string, unknown>;
	switch ( r.t ) {

		case 'welcome': {

			if ( typeof r.id !== 'number' || typeof r.room !== 'string' || ! Array.isArray( r.players ) ) return null;
			const players = r.players.map( readPlayer ).filter( ( p ): p is PlayerInfo => !! p );
			const rate = typeof r.rate === 'number' && r.rate >= 1 && r.rate <= 60 ? r.rate : 20;
			return { t: 'welcome', v: Number( r.v ), id: r.id, room: cleanText( r.room, MAX_ROOM ), rate, players };

		}

		case 'join':
		case 'info': {

			const player = readPlayer( r.player );
			return player ? { t: r.t, player } : null;

		}

		case 'leave':
			return typeof r.id === 'number' ? { t: 'leave', id: r.id } : null;
		case 'pong':
			return typeof r.c === 'number' ? { t: 'pong', c: r.c } : null;
		case 'error':
			return { t: 'error', code: String( r.code ?? 'error' ), message: cleanText( String( r.message ?? '' ), 200 ) };
		default:
			return null;

	}

}

export function normalizeServerUrl( raw: string, page: { protocol: string; host: string } ): string {

	const secure = page.protocol === 'https:';
	let s = raw.trim();
	if ( ! s ) return `${secure ? 'wss' : 'ws'}://${page.host}/ws`;
	if ( /^https:\/\//i.test( s ) ) s = 'wss://' + s.slice( 8 );
	else if ( /^http:\/\//i.test( s ) ) s = 'ws://' + s.slice( 7 );
	else if ( ! /^wss?:\/\//i.test( s ) ) s = `${secure ? 'wss' : 'ws'}://${s}`;
	const url = new URL( s );
	if ( url.pathname === '/' || url.pathname === '' ) url.pathname = '/ws';
	url.hash = '';
	return url.toString();

}

export interface HandPose {
	visible: boolean;
	pos: THREE.Vector3;
	quat: THREE.Quaternion;
	trigger: number;
	grip: number;
	index: boolean;
	thumb: boolean;
}

export interface CablePose {
	visible: boolean;
	hand: number;
	anchor: THREE.Vector3;
	tip: number;
}

export interface PoseFrame {
	t: number;
	vr: boolean;
	seated: boolean;
	cape: boolean;
	gunHand: number;
	head: THREE.Vector3;
	headQ: THREE.Quaternion;
	vel: THREE.Vector3;
	hands: HandPose[];
	vehiclePos: THREE.Vector3;
	vehicleQ: THREE.Quaternion;
	cables: CablePose[];
}

export function makePose(): PoseFrame {

	const hand = (): HandPose => ( { visible: false, pos: new THREE.Vector3(), quat: new THREE.Quaternion(), trigger: 0, grip: 0, index: false, thumb: false } );
	const cable = (): CablePose => ( { visible: false, hand: 0, anchor: new THREE.Vector3(), tip: 1 } );
	return {
		t: 0, vr: false, seated: false, cape: false, gunHand: - 1,
		head: new THREE.Vector3(), headQ: new THREE.Quaternion(), vel: new THREE.Vector3(),
		hands: [ hand(), hand() ],
		vehiclePos: new THREE.Vector3(), vehicleQ: new THREE.Quaternion(),
		cables: [ cable(), cable() ],
	};

}

export function copyPose( out: PoseFrame, p: PoseFrame ) {

	out.t = p.t;
	out.vr = p.vr;
	out.seated = p.seated;
	out.cape = p.cape;
	out.gunHand = p.gunHand;
	out.head.copy( p.head );
	out.headQ.copy( p.headQ );
	out.vel.copy( p.vel );
	for ( let i = 0; i < 2; i ++ ) {

		const a = out.hands[ i ], b = p.hands[ i ];
		a.visible = b.visible;
		a.pos.copy( b.pos );
		a.quat.copy( b.quat );
		a.trigger = b.trigger;
		a.grip = b.grip;
		a.index = b.index;
		a.thumb = b.thumb;
		const c = out.cables[ i ], d = p.cables[ i ];
		c.visible = d.visible;
		c.hand = d.hand;
		c.anchor.copy( d.anchor );
		c.tip = d.tip;

	}

	out.vehiclePos.copy( p.vehiclePos );
	out.vehicleQ.copy( p.vehicleQ );
	return out;

}

export const POSE_MAX_BYTES = 1 + 1 + 4 + 1 + 1 + 20 + 12 + 22 * 2 + 20 + 13 * 2;

const F_SEATED = 1, F_VR = 2, F_HAND_L = 4, F_HAND_R = 8, F_CAPE = 16, F_CABLE_0 = 32, F_CABLE_1 = 64;

const u8 = ( v: number ) => Math.max( 0, Math.min( 255, Math.round( v * 255 ) ) );
const q16 = ( v: number ) => Math.max( - 32767, Math.min( 32767, Math.round( v * 32767 ) ) );

function writeVec( dv: DataView, o: number, v: THREE.Vector3 ) {

	dv.setFloat32( o, v.x, true );
	dv.setFloat32( o + 4, v.y, true );
	dv.setFloat32( o + 8, v.z, true );
	return o + 12;

}

function writeQuat( dv: DataView, o: number, q: THREE.Quaternion ) {

	dv.setInt16( o, q16( q.x ), true );
	dv.setInt16( o + 2, q16( q.y ), true );
	dv.setInt16( o + 4, q16( q.z ), true );
	dv.setInt16( o + 6, q16( q.w ), true );
	return o + 8;

}

function readVec( dv: DataView, o: number, v: THREE.Vector3 ) {

	v.set( dv.getFloat32( o, true ), dv.getFloat32( o + 4, true ), dv.getFloat32( o + 8, true ) );
	return o + 12;

}

function readQuat( dv: DataView, o: number, q: THREE.Quaternion ) {

	q.set( dv.getInt16( o, true ), dv.getInt16( o + 2, true ), dv.getInt16( o + 4, true ), dv.getInt16( o + 6, true ) );
	if ( q.lengthSq() < 1e-6 ) q.identity();
	else q.normalize();
	return o + 8;

}

export function encodePose( p: PoseFrame, buf: Uint8Array<ArrayBuffer> = new Uint8Array( POSE_MAX_BYTES ) ): Uint8Array<ArrayBuffer> {

	const dv = new DataView( buf.buffer, buf.byteOffset, buf.byteLength );
	let flags = 0;
	if ( p.seated ) flags |= F_SEATED;
	if ( p.vr ) flags |= F_VR;
	if ( p.hands[ 0 ].visible ) flags |= F_HAND_L;
	if ( p.hands[ 1 ].visible ) flags |= F_HAND_R;
	if ( p.cape ) flags |= F_CAPE;
	if ( p.cables[ 0 ].visible ) flags |= F_CABLE_0;
	if ( p.cables[ 1 ].visible ) flags |= F_CABLE_1;
	let extra = p.gunHand === 0 ? 1 : p.gunHand === 1 ? 2 : 0;
	if ( p.cables[ 0 ].hand === 1 ) extra |= 4;
	if ( p.cables[ 1 ].hand === 1 ) extra |= 8;
	if ( p.hands[ 0 ].index ) extra |= 16;
	if ( p.hands[ 0 ].thumb ) extra |= 32;
	if ( p.hands[ 1 ].index ) extra |= 64;
	if ( p.hands[ 1 ].thumb ) extra |= 128;
	let o = 0;
	dv.setUint8( o ++, MSG_STATE );
	dv.setUint8( o ++, POSE_V1 );
	dv.setUint32( o, p.t >>> 0, true );
	o += 4;
	dv.setUint8( o ++, flags );
	dv.setUint8( o ++, extra );
	o = writeVec( dv, o, p.head );
	o = writeQuat( dv, o, p.headQ );
	o = writeVec( dv, o, p.vel );
	for ( const h of p.hands ) {

		if ( ! h.visible ) continue;
		o = writeVec( dv, o, h.pos );
		o = writeQuat( dv, o, h.quat );
		dv.setUint8( o ++, u8( h.trigger ) );
		dv.setUint8( o ++, u8( h.grip ) );

	}

	if ( p.seated ) {

		o = writeVec( dv, o, p.vehiclePos );
		o = writeQuat( dv, o, p.vehicleQ );

	}

	for ( const c of p.cables ) {

		if ( ! c.visible ) continue;
		o = writeVec( dv, o, c.anchor );
		dv.setUint8( o ++, u8( c.tip ) );

	}

	return buf.subarray( 0, o );

}

export function decodePose( dv: DataView, offset: number, out: PoseFrame ): PoseFrame | null {

	const end = dv.byteLength;
	if ( end - offset < 1 + 4 + 2 + 32 ) return null;
	let o = offset;
	if ( dv.getUint8( o ++ ) !== POSE_V1 ) return null;
	out.t = dv.getUint32( o, true );
	o += 4;
	const flags = dv.getUint8( o ++ );
	const extra = dv.getUint8( o ++ );
	const need = 32 + ( flags & F_HAND_L ? 22 : 0 ) + ( flags & F_HAND_R ? 22 : 0 ) + ( flags & F_SEATED ? 20 : 0 ) + ( flags & F_CABLE_0 ? 13 : 0 ) + ( flags & F_CABLE_1 ? 13 : 0 );
	if ( end - o < need ) return null;
	out.seated = !! ( flags & F_SEATED );
	out.vr = !! ( flags & F_VR );
	out.cape = !! ( flags & F_CAPE );
	out.gunHand = ( extra & 3 ) === 1 ? 0 : ( extra & 3 ) === 2 ? 1 : - 1;
	o = readVec( dv, o, out.head );
	o = readQuat( dv, o, out.headQ );
	o = readVec( dv, o, out.vel );
	for ( let i = 0; i < 2; i ++ ) {

		const h = out.hands[ i ];
		h.visible = !! ( flags & ( i === 0 ? F_HAND_L : F_HAND_R ) );
		h.index = !! ( extra & ( i === 0 ? 16 : 64 ) );
		h.thumb = !! ( extra & ( i === 0 ? 32 : 128 ) );
		if ( ! h.visible ) continue;
		o = readVec( dv, o, h.pos );
		o = readQuat( dv, o, h.quat );
		h.trigger = dv.getUint8( o ++ ) / 255;
		h.grip = dv.getUint8( o ++ ) / 255;

	}

	if ( out.seated ) {

		o = readVec( dv, o, out.vehiclePos );
		o = readQuat( dv, o, out.vehicleQ );

	}

	for ( let i = 0; i < 2; i ++ ) {

		const c = out.cables[ i ];
		c.visible = !! ( flags & ( i === 0 ? F_CABLE_0 : F_CABLE_1 ) );
		c.hand = extra & ( i === 0 ? 4 : 8 ) ? 1 : 0;
		if ( ! c.visible ) continue;
		o = readVec( dv, o, c.anchor );
		c.tip = dv.getUint8( o ++ ) / 255;

	}

	const finite = [ out.head, out.vel, out.vehiclePos, ...out.hands.map( ( h ) => h.pos ), ...out.cables.map( ( c ) => c.anchor ) ]
		.every( ( v ) => Number.isFinite( v.x ) && Number.isFinite( v.y ) && Number.isFinite( v.z ) );
	return finite ? out : null;

}
