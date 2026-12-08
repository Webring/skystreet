import { test, beforeAll, afterAll } from 'bun:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
	DEFAULT_ROOM, MSG_STATE, POSE_MAX_BYTES, PROTOCOL_VERSION,
	cleanName, cleanRoom, decodePose, encodePose, makePose, normalizeServerUrl, parseServer, readPlayer,
	type PlayerInfo, type PoseFrame,
} from '../src/net/protocol.ts';
import { INTERP_DELAY, MAX_EXTRAPOLATE, PoseBuffer } from '../src/net/interp.ts';
import { NetClient, type NetEvents } from '../src/net/client.ts';
import { RemotePlayers } from '../src/net/remote.ts';
import { BUILTIN_SKINS, DEFAULT_SKIN, HELMETS, SUITS, checkSkin, readSkin, sameSkin, skinColors, specOf } from '../src/skins/skins.ts';
import { Avatar } from '../src/skins/avatar.ts';
import { BUILTIN_HEROES } from '../src/builtin/index.ts';

let prevDoc: unknown;

beforeAll( () => {

	const ctx = new Proxy( {} as Record<string | symbol, unknown>, {
		get( t, k ) {

			if ( k in t ) return t[ k ];
			if ( k === 'measureText' ) return () => ( { width: 10 } );
			if ( k === 'createLinearGradient' || k === 'createRadialGradient' ) return () => ( { addColorStop() {} } );
			if ( k === 'getImageData' || k === 'createImageData' ) return ( ...a: number[] ) => ( { data: new Uint8ClampedArray( 4 * ( a[ 2 ] ?? a[ 0 ] ) * ( a[ 3 ] ?? a[ 1 ] ) ) } );
			return () => {};

		},
		set( t, k, v ) {

			t[ k ] = v;
			return true;

		},
	} );
	prevDoc = ( globalThis as { document?: unknown } ).document;
	( globalThis as { document?: unknown } ).document = {
		createElement: () => ( { width: 0, height: 0, getContext: () => ctx, style: {} } ),
	};

} );

afterAll( () => {

	( globalThis as { document?: unknown } ).document = prevDoc;

} );

const skin = () => ( { ...DEFAULT_SKIN, colors: [ ...DEFAULT_SKIN.colors ] } );

function fullPose(): PoseFrame {

	const p = makePose();
	p.t = 123456;
	p.vr = true;
	p.seated = true;
	p.cape = true;
	p.gunHand = 1;
	p.head.set( 1000.25, 52.5, - 3000.75 );
	p.headQ.setFromEuler( new THREE.Euler( 0.2, 1.1, - 0.1 ) );
	p.vel.set( 12, - 3, 40 );
	p.hands[ 0 ].visible = true;
	p.hands[ 0 ].pos.set( 999.9, 52.1, - 3000.5 );
	p.hands[ 0 ].quat.setFromEuler( new THREE.Euler( - 0.5, 0.3, 0.9 ) );
	p.hands[ 0 ].trigger = 1;
	p.hands[ 0 ].grip = 0.5;
	p.hands[ 0 ].index = true;
	p.hands[ 1 ].visible = true;
	p.hands[ 1 ].pos.set( 1000.6, 52.0, - 3000.4 );
	p.hands[ 1 ].thumb = true;
	p.vehiclePos.set( 1000, 51, - 3001 );
	p.vehicleQ.setFromEuler( new THREE.Euler( 0, 2, 0.3 ) );
	p.cables[ 0 ].visible = true;
	p.cables[ 0 ].hand = 1;
	p.cables[ 0 ].anchor.set( 1100, 80, - 3100 );
	p.cables[ 0 ].tip = 0.25;
	return p;

}

function serverFrame( id: number, client: Uint8Array ) {

	const out = new Uint8Array( client.length + 2 );
	out[ 0 ] = MSG_STATE;
	out[ 1 ] = id & 255;
	out[ 2 ] = id >> 8;
	out.set( client.subarray( 1 ), 3 );
	return out;

}

test( 'адрес сервера: пустой - этот же сайт, без схемы - как у страницы, путь /ws по умолчанию', () => {

	const https = { protocol: 'https:', host: '192.168.1.5:5173' };
	const http = { protocol: 'http:', host: 'localhost:4173' };
	assert.equal( normalizeServerUrl( '', https ), 'wss://192.168.1.5:5173/ws' );
	assert.equal( normalizeServerUrl( '  ', http ), 'ws://localhost:4173/ws' );
	assert.equal( normalizeServerUrl( '10.0.0.2:7777', https ), 'wss://10.0.0.2:7777/ws' );
	assert.equal( normalizeServerUrl( 'https://mp.example.org', http ), 'wss://mp.example.org/ws' );
	assert.equal( normalizeServerUrl( 'http://box:7777/', https ), 'ws://box:7777/ws' );
	assert.equal( normalizeServerUrl( 'wss://mp.example.org/skystreet', https ), 'wss://mp.example.org/skystreet' );
	assert.throws( () => normalizeServerUrl( 'wss://', https ) );

} );

test( 'ник и комната чистятся так же, как на сервере', () => {

	assert.equal( cleanName( '  Вася \n  Пупкин​  ' ), 'Вася Пупкин' );
	assert.equal( cleanName( '‮abc' ), 'abc' );
	assert.equal( cleanName( '12345678901234567890 x' ), '12345678901234567890' );
	assert.equal( cleanName( '1234567890123456789 x' ), '1234567890123456789' );
	assert.equal( cleanRoom( '' ), DEFAULT_ROOM );
	assert.equal( cleanRoom( '  Друзья   Навсегда ' ), 'друзья навсегда' );

} );

test( 'поза: кодируется и читается обратно, с префиксом сервера', () => {

	const p = fullPose();
	const bytes = encodePose( p );
	assert.equal( bytes[ 0 ], MSG_STATE );
	assert.ok( bytes.length <= POSE_MAX_BYTES );
	assert.ok( bytes.length - 1 <= 240, 'сервер пропускает до 240 байт позы' );
	const frame = serverFrame( 513, bytes );
	const dv = new DataView( frame.buffer );
	assert.equal( dv.getUint16( 1, true ), 513 );
	const out = decodePose( dv, 3, makePose() )!;
	assert.ok( out );
	assert.equal( out.t, 123456 );
	assert.equal( out.vr, true );
	assert.equal( out.seated, true );
	assert.equal( out.cape, true );
	assert.equal( out.gunHand, 1 );
	assert.ok( out.head.distanceTo( p.head ) < 1e-3 );
	assert.ok( out.vel.distanceTo( p.vel ) < 1e-4 );
	assert.ok( Math.abs( out.headQ.angleTo( p.headQ ) ) < 1e-3 );
	assert.ok( out.hands[ 0 ].pos.distanceTo( p.hands[ 0 ].pos ) < 1e-3 );
	assert.ok( Math.abs( out.hands[ 0 ].quat.angleTo( p.hands[ 0 ].quat ) ) < 1e-3 );
	assert.equal( out.hands[ 0 ].trigger, 1 );
	assert.ok( Math.abs( out.hands[ 0 ].grip - 0.5 ) < 0.01 );
	assert.equal( out.hands[ 0 ].index, true );
	assert.equal( out.hands[ 0 ].thumb, false );
	assert.equal( out.hands[ 1 ].thumb, true );
	assert.ok( out.vehiclePos.distanceTo( p.vehiclePos ) < 1e-3 );
	assert.ok( Math.abs( out.vehicleQ.angleTo( p.vehicleQ ) ) < 1e-3 );
	assert.equal( out.cables[ 0 ].visible, true );
	assert.equal( out.cables[ 0 ].hand, 1 );
	assert.ok( out.cables[ 0 ].anchor.distanceTo( p.cables[ 0 ].anchor ) < 1e-3 );
	assert.ok( Math.abs( out.cables[ 0 ].tip - 0.25 ) < 0.01 );
	assert.equal( out.cables[ 1 ].visible, false );

} );

test( 'поза: короткая без рук и транспорта, битая не читается', () => {

	const p = makePose();
	p.head.set( 1, 2, 3 );
	const bytes = encodePose( p );
	assert.equal( bytes.length, 1 + 1 + 4 + 2 + 32 );
	const frame = serverFrame( 1, bytes );
	const out = decodePose( new DataView( frame.buffer ), 3, makePose() )!;
	assert.equal( out.seated, false );
	assert.equal( out.hands[ 0 ].visible, false );
	assert.equal( out.gunHand, - 1 );

	const full = serverFrame( 1, encodePose( fullPose() ) );
	assert.equal( decodePose( new DataView( full.buffer, 0, full.length - 1 ), 3, makePose() ), null );
	const wrongVersion = serverFrame( 1, bytes );
	wrongVersion[ 3 ] = 9;
	assert.equal( decodePose( new DataView( wrongVersion.buffer ), 3, makePose() ), null );
	const nan = makePose();
	nan.head.set( NaN, 0, 0 );
	const bad = serverFrame( 1, encodePose( nan ) );
	assert.equal( decodePose( new DataView( bad.buffer ), 3, makePose() ), null );

} );

function poseAt( t: number, x: number, vx = 0 ) {

	const p = makePose();
	p.t = t >>> 0;
	p.head.set( x, 1.7, 0 );
	p.vel.set( vx, 0, 0 );
	return p;

}

test( 'интерполяция: между снимками, с задержкой и ограниченной экстраполяцией', () => {

	const b = new PoseBuffer();
	b.push( poseAt( 0, 0, 10 ), 1000 );
	b.push( poseAt( 50, 0.5, 10 ), 1050 );
	b.push( poseAt( 100, 1, 10 ), 1100 );
	const out = makePose();
	assert.ok( Math.abs( b.sample( 1075 + INTERP_DELAY, out )!.head.x - 0.75 ) < 1e-6 );
	assert.equal( b.sample( 900, out )!.head.x, 0 );
	assert.ok( Math.abs( b.sample( 1100 + INTERP_DELAY + 90, out )!.head.x - 1.9 ) < 1e-6 );
	const far = b.sample( 1100 + INTERP_DELAY + 5000, out )!.head.x;
	assert.ok( Math.abs( far - ( 1 + 10 * MAX_EXTRAPOLATE / 1000 ) ) < 1e-6 );

	b.push( poseAt( 60, 99 ), 1200 );
	assert.equal( b.snaps.length, 3, 'старый снимок после нового не берём' );
	assert.equal( b.stale( 1200 + 3001 ), true );
	assert.equal( b.stale( 1200 + 100 ), false );

} );

test( 'интерполяция: время отправителя переходит через 2^32', () => {

	const b = new PoseBuffer();
	const top = 2 ** 32;
	b.push( poseAt( top - 30, 0 ), 500 );
	b.push( poseAt( 20, 5 ), 550 );
	const out = makePose();
	assert.ok( b.snaps[ 1 ].t > b.snaps[ 0 ].t );
	assert.ok( Math.abs( b.sample( 525 + INTERP_DELAY, out )!.head.x - 2.5 ) < 1e-6 );

} );

test( 'интерполяция: сдвиг часов берётся по самому быстрому пакету', () => {

	const b = new PoseBuffer();
	b.push( poseAt( 0, 0 ), 1080 );
	b.push( poseAt( 50, 1 ), 1050 + 20 );
	b.push( poseAt( 100, 2 ), 1100 + 5 );
	assert.equal( b.offset, 1005 );
	b.clear();
	assert.equal( b.empty, true );
	assert.equal( b.offset, null );

} );

class FakeSocket {

	static all: FakeSocket[] = [];
	url: string;
	readyState = 0;
	bufferedAmount = 0;
	binaryType = '';
	sent: ( string | Uint8Array )[] = [];
	closed: number | null = null;
	onopen: ( ( ev: unknown ) => void ) | null = null;
	onmessage: ( ( ev: { data: unknown } ) => void ) | null = null;
	onclose: ( ( ev: { code: number; reason: string } ) => void ) | null = null;
	onerror: ( ( ev: unknown ) => void ) | null = null;

	constructor( url: string ) {

		this.url = url;
		FakeSocket.all.push( this );

	}

	open() {

		this.readyState = 1;
		this.onopen?.( {} );

	}

	server( msg: unknown ) {

		this.onmessage?.( { data: typeof msg === 'string' || msg instanceof ArrayBuffer ? msg : JSON.stringify( msg ) } );

	}

	drop( code = 1006, reason = '' ) {

		this.readyState = 3;
		this.onclose?.( { code, reason } );

	}

	send( data: string | Uint8Array ) {

		this.sent.push( data );

	}

	close( code?: number ) {

		this.closed = code ?? 1000;

	}

	json() {

		return this.sent.filter( ( s ): s is string => typeof s === 'string' ).map( ( s ) => JSON.parse( s ) );

	}

}

function recorder() {

	const log: { ev: string; args: unknown[] }[] = [];
	const events: NetEvents = {
		state: ( ...args ) => log.push( { ev: 'state', args } ),
		welcome: ( ...args ) => log.push( { ev: 'welcome', args } ),
		join: ( ...args ) => log.push( { ev: 'join', args } ),
		info: ( ...args ) => log.push( { ev: 'info', args } ),
		leave: ( ...args ) => log.push( { ev: 'leave', args } ),
		pose: ( ...args ) => log.push( { ev: 'pose', args } ),
	};
	return { log, events };

}

const profile = () => ( { name: 'Аня', map: 'test', hero: 'odm', vehicle: null, skin: skin() } );
const player = ( id: number, extra: Partial<PlayerInfo> = {} ) => ( { id, name: `p${id}`, map: 'test', hero: 'odm', vehicle: null, skin: skin(), ...extra } );

test( 'клиент: приветствие, комната, игроки, позы и смена профиля', () => {

	FakeSocket.all = [];
	let clock = 10000;
	const { log, events } = recorder();
	const c = new NetClient( events, ( url ) => new FakeSocket( url ), () => clock );
	c.connect( 'wss://h/ws', 'друзья', profile() );
	const ws = FakeSocket.all[ 0 ];
	assert.equal( ws.url, 'wss://h/ws' );
	assert.equal( c.state, 'connecting' );
	ws.open();
	const hello = ws.json()[ 0 ];
	assert.equal( hello.t, 'hello' );
	assert.equal( hello.v, PROTOCOL_VERSION );
	assert.equal( hello.room, 'друзья' );
	assert.equal( hello.name, 'Аня' );
	assert.deepEqual( hello.skin, skin() );

	ws.server( { t: 'welcome', v: 1, id: 7, room: 'друзья', rate: 15, players: [ player( 3 ), { ...player( 4 ), skin: { id: 'x', helmet: 'dome', suit: 'plain', colors: [ 'red' ] } } ] } );
	assert.equal( c.state, 'online' );
	assert.equal( c.selfId, 7 );
	assert.equal( c.rate, 15 );
	const welcome = log.find( ( l ) => l.ev === 'welcome' )!;
	assert.equal( ( welcome.args[ 2 ] as PlayerInfo[] ).length, 1, 'игрок с битым скином отброшен' );

	ws.server( { t: 'join', player: player( 5, { name: '  Боря ' } ) } );
	assert.equal( ( log.at( - 1 )!.args[ 0 ] as PlayerInfo ).name, 'Боря' );
	ws.server( { t: 'leave', id: 5 } );
	assert.deepEqual( log.at( - 1 ), { ev: 'leave', args: [ 5 ] } );

	const frame = serverFrame( 3, encodePose( fullPose() ) );
	ws.server( frame.buffer );
	const pose = log.at( - 1 )!;
	assert.equal( pose.ev, 'pose' );
	assert.equal( pose.args[ 0 ], 3 );
	assert.equal( pose.args[ 2 ], 3 );

	const before = ws.sent.length;
	c.setProfile( profile() );
	assert.equal( ws.sent.length, before, 'без изменений info не шлём' );
	c.setProfile( { ...profile(), hero: 'flight' } );
	assert.equal( ws.json().at( - 1 ).t, 'info' );
	assert.equal( ws.json().at( - 1 ).hero, 'flight' );

	c.tick();
	assert.equal( ws.json().at( - 1 ).t, 'ping' );
	const pings = ws.json().filter( ( m ) => m.t === 'ping' ).length;
	clock += 500;
	c.tick();
	assert.equal( ws.json().filter( ( m ) => m.t === 'ping' ).length, pings );
	clock += 40;
	ws.server( { t: 'pong', c: 10000 } );
	assert.equal( c.rtt, 540 );

	assert.equal( c.sendPose( new Uint8Array( [ 1, 2 ] ) ), true );
	ws.bufferedAmount = 1 << 20;
	assert.equal( c.sendPose( new Uint8Array( [ 1, 2 ] ) ), false );

	c.disconnect();
	assert.equal( c.state, 'off' );
	assert.equal( ws.closed, 1000 );

} );

test( 'клиент: отказ сервера - ошибка без повторов, обрыв - повтор', () => {

	FakeSocket.all = [];
	const { events } = recorder();
	const c = new NetClient( events, ( url ) => new FakeSocket( url ) );
	c.connect( 'wss://h/ws', 'r', profile() );
	let ws = FakeSocket.all[ 0 ];
	ws.open();
	ws.server( { t: 'error', code: 'version', message: 'обнови игру' } );
	ws.drop( 4004, 'version' );
	assert.equal( c.state, 'error' );
	assert.equal( c.text, 'обнови игру' );
	assert.equal( c.retryTimer, null );

	c.connect( 'wss://h/ws', 'r', profile() );
	ws = FakeSocket.all[ 1 ];
	ws.open();
	ws.server( { t: 'welcome', v: 1, id: 1, room: 'r', rate: 20, players: [] } );
	ws.drop( 1006 );
	assert.equal( c.state, 'retry' );
	assert.match( c.text, /Связь потеряна/ );
	assert.notEqual( c.retryTimer, null );
	c.disconnect();
	assert.equal( c.retryTimer, null );
	assert.equal( c.state, 'off' );

	c.connect( 'wss://h/ws', 'r', profile() );
	FakeSocket.all[ 2 ].drop( 1011, 'сервер мультиплеера не запущен: bun run server' );
	assert.match( c.text, /не запущен/ );
	c.disconnect();

} );

test( 'сообщения сервера: мусор не ломает разбор', () => {

	assert.equal( parseServer( '{' ), null );
	assert.equal( parseServer( '"x"' ), null );
	assert.equal( parseServer( JSON.stringify( { t: 'join', player: { id: 0 } } ) ), null );
	assert.equal( parseServer( JSON.stringify( { t: 'unknown' } ) ), null );
	assert.equal( readPlayer( { ...player( 2 ), map: '../etc' } ), null );
	assert.equal( readPlayer( { ...player( 2 ), name: '' } )!.name, 'Игрок 2' );

} );

test( 'скины: встроенные валидны, разбор и сравнение', () => {

	const ids = new Set<string>();
	for ( const s of BUILTIN_SKINS ) {

		checkSkin( s );
		assert.ok( ! ids.has( s.id ) );
		ids.add( s.id );
		assert.ok( HELMETS.some( ( h ) => h.id === s.helmet ), s.id );
		assert.ok( SUITS.some( ( p ) => p.id === s.suit ), s.id );

	}

	assert.throws( () => checkSkin( { id: 'a b', name: 'x', helmet: 'dome', suit: 'plain', colors: [ '#000000' ] } ), /id/ );
	assert.throws( () => checkSkin( { id: 'a', name: '', helmet: 'dome', suit: 'plain', colors: [ '#000000' ] } ), /name/ );
	assert.throws( () => checkSkin( { id: 'a', name: 'x', helmet: 'dome', suit: 'plain', colors: [] } ), /colors/ );
	assert.deepEqual( readSkin( { id: 'a', helmet: 'dome', suit: 'plain', colors: [ '#ABCDEF' ] } ), { id: 'a', helmet: 'dome', suit: 'plain', colors: [ '#abcdef' ] } );
	assert.equal( readSkin( { id: 'a', helmet: 'dome', suit: 'plain', colors: [ '#ABCDEF', 'x' ] } ), null );
	assert.equal( readSkin( null ), null );
	assert.deepEqual( skinColors( { id: 'a', helmet: 'dome', suit: 'plain', colors: [ '#111111' ] } ), [ '#111111', '#111111', DEFAULT_SKIN.colors[ 2 ] ] );
	const pilot = specOf( BUILTIN_SKINS[ 1 ] );
	assert.ok( sameSkin( pilot, specOf( BUILTIN_SKINS[ 1 ] ) ) );
	assert.ok( ! sameSkin( pilot, { ...pilot, colors: [ '#000000', ...pilot.colors.slice( 1 ) ] } ) );

} );

test( 'аватар: любой скин собирается, руки тянутся к контроллерам, ноги прячутся в кресле', () => {

	const a = new Avatar( specOf( BUILTIN_SKINS[ 0 ] ) );
	for ( const s of BUILTIN_SKINS ) a.setSkin( specOf( s ) );
	a.setSkin( { id: 'mod', helmet: 'unknown-part', suit: 'unknown', colors: [ '#123456' ] } );
	const head = new THREE.Vector3( 0, 1.7, 0 );
	const hand = new THREE.Vector3( 0.3, 1.2, - 0.3 );
	const hands = [
		{ visible: false, pos: new THREE.Vector3(), quat: new THREE.Quaternion() },
		{ visible: true, pos: hand, quat: new THREE.Quaternion() },
	];
	a.pose( { head, headQ: new THREE.Quaternion(), vel: new THREE.Vector3(), seated: false, hands }, 1 );
	assert.equal( a.legs.visible, true );
	const fist = a.arms[ 1 ].fist.position;
	assert.ok( fist.distanceTo( hand.clone().add( new THREE.Vector3( 0, 0, 0.07 ) ) ) < 0.02, 'кулак у контроллера' );
	assert.ok( a.down.y < - 0.99, 'стоя - тело вниз' );
	a.pose( { head, headQ: new THREE.Quaternion(), vel: new THREE.Vector3( 0, 0, - 40 ), seated: false, hands }, 1 );
	assert.ok( a.down.z > 0.8, 'в быстром полёте тело тянется назад' );
	a.pose( { head, headQ: new THREE.Quaternion(), vel: new THREE.Vector3(), seated: true, seatUp: new THREE.Vector3( 0, 1, 0 ), hands }, 1 );
	assert.equal( a.legs.visible, false );
	a.dispose();

} );

test( 'чужие игроки: видны только на своей карте, исчезают при выходе', () => {

	const scene = new THREE.Scene();
	const remote = new RemotePlayers( {
		scene,
		hero: ( id ) => BUILTIN_HEROES.find( ( h ) => h.id === id ),
		createVehicle: () => null,
	} );
	remote.setMap( 'test' );
	const cam = new THREE.PerspectiveCamera();
	cam.position.set( 0, 1.7, 5 );
	cam.updateMatrixWorld();
	const a = remote.upsert( player( 3 ) );
	const b = remote.upsert( player( 4, { map: 'gorod' } ) );
	assert.equal( scene.children.length, 2 );
	const pose = fullPose();
	pose.seated = false;
	pose.vel.set( 0, 0, 0 );
	pose.head.set( 0, 1.7, 0 );
	pose.hands[ 0 ].pos.set( - 0.3, 1.2, - 0.2 );
	pose.hands[ 1 ].pos.set( 0.3, 1.2, - 0.2 );
	pose.cables[ 0 ].anchor.set( 10, 20, - 30 );
	const bytes = serverFrame( 3, encodePose( pose ) );
	const now = performance.now();
	assert.equal( remote.receive( 3, new DataView( bytes.buffer ), 3, now ), true );
	assert.equal( remote.receive( 4, new DataView( serverFrame( 4, encodePose( pose ) ).buffer ), 3, now ), false );
	remote.update( 1 / 72, now + 500, cam );
	assert.equal( a.root.visible, true );
	assert.equal( b.root.visible, false );
	assert.ok( a.avatar.head.position.distanceTo( pose.head ) < 1e-3 );
	assert.ok( a.hands && a.hands[ 0 ].root.visible, 'вблизи руки с гаджетом' );
	assert.equal( a.cables[ 0 ].group.visible, true );
	assert.deepEqual( remote.visible().map( ( p ) => p.info.id ), [ 3 ] );

	remote.upsert( player( 3, { hero: 'flight', skin: specOf( BUILTIN_SKINS[ 3 ] ) } ) );
	assert.equal( a.avatar.spec!.helmet, 'crest' );
	remote.setMap( 'gorod' );
	assert.equal( a.root.visible, false );
	assert.equal( a.buffer.empty, true );
	remote.remove( 3 );
	remote.remove( 4 );
	assert.equal( scene.children.length, 0 );
	assert.equal( remote.handPool.length, 1, 'руки уходят в запас' );

} );
