import * as THREE from 'three';
import { NetClient, type NetState, type SocketFactory } from './client.ts';
import { RemotePlayers, type RemotePlayer } from './remote.ts';
import { DEFAULT_ROOM, MAX_NAME, POSE_MAX_BYTES, cleanName, cleanRoom, encodePose, makePose, normalizeServerUrl, type PlayerInfo, type PoseFrame, type Profile } from './protocol.ts';
import { COLOR_SLOTS, DEFAULT_SKIN, HELMETS, SKIN_PALETTE, SUITS, knownPart, partLabel, readSkin, sameSkin, skinColors, specOf, type SkinPart, type SkinSpec } from '../skins/skins.ts';
import { Avatar } from '../skins/avatar.ts';
import { SkinPreview } from '../skins/preview.ts';
import type { HeroDef, SkinDef } from '../content/types.ts';
import type { Vehicle } from '../vehicles/vehicles.ts';
import type { MapMarker } from '../render/worldMap.ts';
import type { VRMenu } from '../render/vrMenu.ts';

export interface NetMenuPlayer {
	id: number;
	name: string;
	detail: string;
	here: boolean;
	color: string;
}

export interface NetMenuState {
	state: NetState;
	text: string;
	room: string;
	name: string;
	players: NetMenuPlayer[];
}

export interface SkinMenuState {
	name: string;
	presets: { id: string; name: string; active: boolean; colors: string[] }[];
	helmet: string;
	suit: string;
	colors: string[];
}

export interface MultiplayerHost {
	scene: THREE.Scene;
	camera: THREE.Camera;
	menu: VRMenu;
	store: { get( k: string ): string | null; set( k: string, v: string ): void };
	hero( id: string ): HeroDef | undefined;
	skins(): SkinDef[];
	createVehicle( kind: string ): Vehicle | null;
	banner( title: string, subtitle: string, seconds: number ): void;
	capture( out: PoseFrame ): boolean;
	local(): { map: string; hero: string; vehicle: string | null } | null;
	mapTitle( id: string ): string;
	hasMap( id: string ): boolean;
	switchWorld( id: string ): Promise<void>;
	teleport( x: number, z: number ): void;
	pageVisible(): boolean;
	changed(): void;
}

interface Settings {
	name: string;
	room: string;
	server: string;
	skin: SkinSpec;
	auto: boolean;
}

const NICKS = [ 'Стриж', 'Сокол', 'Чайка', 'Сыч', 'Кондор', 'Буревестник', 'Ястреб', 'Альбатрос', 'Зимородок', 'Сапсан' ];

export function randomName() {

	return `${NICKS[ Math.floor( Math.random() * NICKS.length ) ]} ${100 + Math.floor( Math.random() * 900 )}`;

}

function cycle<T>( list: T[], current: T, dir: number ) {

	const i = list.indexOf( current );
	return list[ ( ( i < 0 ? 0 : i + dir ) % list.length + list.length ) % list.length ];

}

function distanceText( m: number ) {

	return m >= 1000 ? `${( m / 1000 ).toFixed( 1 ).replace( '.', ',' )} км` : `${Math.round( m )} м`;

}

const _f = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _y = new THREE.Vector3( 0, 1, 0 );
const _head = new THREE.Vector3( 0, 1.62, 0 );
const _zero = new THREE.Vector3();
const NO_HANDS = [ 0, 1 ].map( () => ( { visible: false, pos: new THREE.Vector3(), quat: new THREE.Quaternion() } ) );

export class Multiplayer {

	host: MultiplayerHost;
	client: NetClient;
	remote: RemotePlayers;
	settings: Settings;
	pose: PoseFrame;
	buf: Uint8Array<ArrayBuffer>;
	sendAcc: number;
	syncTimer: number;
	pageTimer: number;
	room: string;
	pendingGoto: { id: number; until: number } | null;
	preview: SkinPreview | null;
	menuPreview: { group: THREE.Group; avatar: Avatar; angle: number } | null;

	constructor( host: MultiplayerHost, factory?: SocketFactory ) {

		this.host = host;
		this.settings = this.load();
		this.pose = makePose();
		this.buf = new Uint8Array( POSE_MAX_BYTES );
		this.sendAcc = 0;
		this.syncTimer = 0;
		this.pageTimer = 0;
		this.room = '';
		this.pendingGoto = null;
		this.preview = null;
		this.menuPreview = null;
		this.remote = new RemotePlayers( {
			scene: host.scene,
			hero: ( id ) => host.hero( id ),
			createVehicle: ( kind ) => host.createVehicle( kind ),
		} );
		this.client = new NetClient( {
			state: ( state, text ) => this.onState( state, text ),
			welcome: ( _id, room, players ) => this.onWelcome( room, players ),
			join: ( p ) => {

				this.remote.upsert( p );
				host.banner( `${p.name} в игре`, p.map === host.local()?.map ? '' : `на карте «${host.mapTitle( p.map )}»`, 2.5 );
				this.changed();

			},
			info: ( p ) => {

				this.remote.upsert( p );
				this.changed();

			},
			leave: ( id ) => {

				const p = this.remote.players.get( id );
				if ( p ) host.banner( `${p.info.name} вышел`, '', 2 );
				this.remote.remove( id );
				this.changed();

			},
			pose: ( id, dv, offset ) => {

				this.remote.receive( id, dv, offset, performance.now() );

			},
		}, factory );

	}

	private load(): Settings {

		let raw: Record<string, unknown> = {};
		try {

			raw = JSON.parse( this.host.store.get( 'mp' ) ?? '{}' ) ?? {};

		} catch ( e ) {

			console.warn( 'мультиплеер: сохранённые настройки битые, беру по умолчанию', e );

		}

		const name = typeof raw.name === 'string' ? cleanName( raw.name ) : '';
		const settings: Settings = {
			name: name || randomName(),
			room: typeof raw.room === 'string' ? cleanRoom( raw.room ) : DEFAULT_ROOM,
			server: typeof raw.server === 'string' ? raw.server.trim().slice( 0, 200 ) : '',
			skin: readSkin( raw.skin ) ?? { ...DEFAULT_SKIN, colors: [ ...DEFAULT_SKIN.colors ] },
			auto: raw.auto === true,
		};
		if ( ! name ) this.host.store.set( 'mp', JSON.stringify( settings ) );
		return settings;

	}

	save() {

		this.host.store.set( 'mp', JSON.stringify( this.settings ) );

	}

	private changed() {

		this.pageTimer = 0;
		this.host.changed();

	}

	profile( local: { map: string; hero: string; vehicle: string | null } ): Profile {

		return { name: this.settings.name, map: local.map, hero: local.hero, vehicle: local.vehicle, skin: this.settings.skin };

	}

	connect() {

		const local = this.host.local();
		if ( ! local ) {

			this.host.banner( 'Мультиплеер', 'Карта ещё загружается', 2 );
			return;

		}

		let url: string;
		try {

			url = normalizeServerUrl( this.settings.server, location );

		} catch ( e ) {

			this.client.state = 'error';
			this.client.text = `Неверный адрес сервера: ${( e as Error ).message}`;
			this.onState( 'error', this.client.text );
			return;

		}

		this.settings.auto = true;
		this.save();
		this.client.connect( url, this.settings.room, this.profile( local ) );

	}

	disconnect() {

		this.settings.auto = false;
		this.save();
		this.client.disconnect();

	}

	toggle() {

		if ( this.client.state === 'off' || this.client.state === 'error' ) this.connect();
		else this.disconnect();

	}

	start( params: URLSearchParams ) {

		const room = params.get( 'room' ), server = params.get( 'server' );
		if ( room !== null || server !== null ) {

			if ( room !== null ) this.settings.room = cleanRoom( room );
			if ( server !== null ) this.settings.server = server.trim().slice( 0, 200 );
			this.save();
			this.fillInputs();
			const url = new URL( location.href );
			url.searchParams.delete( 'room' );
			url.searchParams.delete( 'server' );
			history.replaceState( null, '', url );
			this.connect();
			return;

		}

		if ( this.settings.auto ) this.connect();

	}

	private onState( state: NetState, text: string ) {

		if ( state !== 'online' ) {

			this.remote.clear();
			this.pendingGoto = null;

		}

		if ( state === 'error' ) this.host.banner( 'Мультиплеер', text, 4 );
		if ( state === 'retry' ) this.host.banner( 'Мультиплеер', text, 2.5 );
		this.renderStatus();
		this.changed();

	}

	private onWelcome( room: string, players: PlayerInfo[] ) {

		this.room = room;
		this.remote.clear();
		for ( const p of players ) this.remote.upsert( p );
		const n = players.length + 1;
		this.host.banner( 'Мультиплеер', `Комната «${room}» · ${n} ${n === 1 ? 'игрок' : n < 5 ? 'игрока' : 'игроков'}`, 3 );
		this.renderStatus();
		this.changed();

	}

	update( dt: number ) {

		const now = performance.now();
		const local = this.host.local();
		this.remote.setMap( local?.map ?? '' );
		this.client.tick();
		this.syncTimer -= dt;
		if ( this.syncTimer <= 0 && local ) {

			this.syncTimer = 0.25;
			this.client.setProfile( this.profile( local ) );

		}

		if ( this.client.online && local ) {

			this.sendAcc += dt;
			const interval = 1 / this.client.rate;
			if ( this.sendAcc >= interval ) {

				this.sendAcc = Math.min( this.sendAcc - interval, interval );
				if ( this.host.capture( this.pose ) ) {

					this.pose.t = Math.round( now ) >>> 0;
					this.client.sendPose( encodePose( this.pose, this.buf ) );

				}

			}

		}

		this.remote.update( dt, now, this.host.camera );
		if ( this.pendingGoto ) {

			const p = this.remote.players.get( this.pendingGoto.id );
			if ( ! p || now > this.pendingGoto.until ) this.pendingGoto = null;
			else if ( p.shown && p.info.map === local?.map ) {

				this.pendingGoto = null;
				this.teleportNear( p );

			}

		}

		const page = this.host.pageVisible();
		this.preview?.update( dt, page );
		this.updateMenuPreview( dt );
		this.pageTimer -= dt;
		if ( page && this.pageTimer <= 0 ) {

			this.pageTimer = 1;
			this.renderStatus();
			this.renderPlayers();

		}

	}

	markers(): MapMarker[] {

		return this.remote.visible().map( ( p ) => ( {
			id: `mp:${p.info.id}`,
			x: p.position.x,
			z: p.position.z,
			label: p.info.name,
			color: skinColors( p.info.skin )[ 1 ],
			icon: 'person',
		} ) );

	}

	private teleportNear( p: RemotePlayer ) {

		_f.set( 0, 0, - 1 ).applyQuaternion( p.pose.headQ ).setY( 0 );
		if ( _f.lengthSq() < 1e-4 ) _f.set( 0, 0, - 1 );
		_f.normalize();
		const pos = p.position;
		this.host.teleport( pos.x - _f.x * 2.5, pos.z - _f.z * 2.5 );
		this.host.banner( `Рядом с ${p.info.name}`, '', 2 );

	}

	goto( id: number ) {

		const p = this.remote.players.get( id );
		if ( ! p ) return;
		const local = this.host.local();
		if ( local && p.info.map === local.map ) {

			if ( p.shown ) this.teleportNear( p );
			else this.host.banner( p.info.name, 'Ещё не видно, где игрок', 2 );
			return;

		}

		if ( ! this.host.hasMap( p.info.map ) ) {

			this.host.banner( 'Нет такой карты', `«${this.host.mapTitle( p.info.map )}» не установлена в этом браузере`, 3.5 );
			return;

		}

		this.pendingGoto = { id, until: performance.now() + 20000 };
		this.host.switchWorld( p.info.map ).catch( ( e: Error ) => {

			this.pendingGoto = null;
			this.host.banner( 'Карта не открылась', e.message, 3 );

		} );

	}

	setSkin( spec: SkinSpec ) {

		this.settings.skin = { ...spec, colors: [ ...spec.colors ] };
		this.save();
		this.preview?.set( this.settings.skin );
		this.menuPreview?.avatar.setSkin( this.settings.skin );
		this.renderSkinUi();
		this.host.changed();

	}

	setName( raw: string ) {

		this.settings.name = cleanName( raw ) || this.settings.name;
		this.save();
		this.fillInputs();
		this.host.changed();

	}

	private stepPart( parts: SkinPart[], key: 'helmet' | 'suit', dir: number ) {

		const ids = parts.map( ( p ) => p.id );
		this.setSkin( { ...this.settings.skin, [ key ]: cycle( ids, knownPart( parts, this.settings.skin[ key ] ), dir ) } );

	}

	private stepColor( slot: number, dir: number ) {

		const colors = [ ...skinColors( this.settings.skin ) ];
		colors[ slot ] = cycle( SKIN_PALETTE, colors[ slot ].toLowerCase(), dir );
		this.setSkin( { ...this.settings.skin, colors } );

	}

	menuAction( id: string ) {

		const parts = id.split( ':' );
		if ( parts[ 0 ] === 'net' ) {

			if ( parts[ 1 ] === 'toggle' ) this.toggle();
			else if ( parts[ 1 ] === 'goto' ) this.goto( Number( parts[ 2 ] ) );
			return parts[ 1 ] === 'goto';

		}

		if ( parts[ 0 ] === 'skin' ) {

			const dir = parts[ parts.length - 1 ] === '-' ? - 1 : 1;
			if ( parts[ 1 ] === 'preset' ) {

				const def = this.host.skins().find( ( s ) => s.id === parts[ 2 ] );
				if ( def ) this.setSkin( specOf( def ) );

			} else if ( parts[ 1 ] === 'helmet' ) this.stepPart( HELMETS, 'helmet', dir );
			else if ( parts[ 1 ] === 'suit' ) this.stepPart( SUITS, 'suit', dir );
			else if ( parts[ 1 ] === 'color' ) this.stepColor( Number( parts[ 2 ] ), dir );

		}

		return false;

	}

	private detail( p: RemotePlayer ) {

		const hero = this.host.hero( p.info.hero )?.name ?? p.info.hero;
		const local = this.host.local();
		const where = p.info.map !== local?.map
			? `карта «${this.host.mapTitle( p.info.map )}»`
			: p.shown ? distanceText( p.distance ) : 'рядом';
		return `${hero} · ${where}`;

	}

	menuState(): { net: NetMenuState; skin: SkinMenuState } {

		const local = this.host.local();
		const ping = this.client.rtt !== null ? ` · пинг ${Math.round( this.client.rtt )} мс` : '';
		const count = this.remote.players.size + 1;
		const text = this.client.online ? `${this.client.text} · ${count} в игре${ping}` : this.client.text;
		return {
			net: {
				state: this.client.state,
				text,
				room: this.settings.room,
				name: this.settings.name,
				players: this.remote.list().map( ( p ) => ( {
					id: p.info.id,
					name: p.info.name,
					detail: this.detail( p ),
					here: p.info.map === local?.map || this.host.hasMap( p.info.map ),
					color: skinColors( p.info.skin )[ 1 ],
				} ) ),
			},
			skin: {
				name: this.settings.name,
				presets: this.host.skins().map( ( s ) => ( { id: s.id, name: s.name, active: s.id === this.settings.skin.id && sameSkin( specOf( s ), this.settings.skin ), colors: s.colors } ) ),
				helmet: partLabel( HELMETS, knownPart( HELMETS, this.settings.skin.helmet ) ),
				suit: partLabel( SUITS, knownPart( SUITS, this.settings.skin.suit ) ),
				colors: skinColors( this.settings.skin ),
			},
		};

	}

	private updateMenuPreview( dt: number ) {

		const menu = this.host.menu;
		const show = menu.open && menu.page === 'skin';
		if ( ! show ) {

			if ( this.menuPreview ) this.menuPreview.group.visible = false;
			return;

		}

		if ( ! this.menuPreview ) {

			const group = new THREE.Group();
			const avatar = new Avatar( this.settings.skin );
			group.add( avatar.root );
			group.scale.setScalar( 0.42 );
			group.position.set( menu.width / 2 + 0.24, - menu.height / 2 - 0.02, 0.06 );
			menu.group.add( group );
			this.menuPreview = { group, avatar, angle: Math.PI - 0.5 };

		}

		const mp = this.menuPreview;
		mp.group.visible = true;
		mp.angle += dt * 0.6;
		_q.setFromAxisAngle( _y, mp.angle );
		mp.avatar.pose( { head: _head, headQ: _q, vel: _zero, seated: false, hands: NO_HANDS }, 1 );

	}

	bindPage() {

		const name = document.getElementById( 'mp-name' ) as HTMLInputElement | null;
		const room = document.getElementById( 'mp-room' ) as HTMLInputElement | null;
		const server = document.getElementById( 'mp-server' ) as HTMLInputElement | null;
		const connect = document.getElementById( 'mp-connect' );
		const invite = document.getElementById( 'mp-invite' );
		const canvas = document.getElementById( 'skin-preview' ) as HTMLCanvasElement | null;
		if ( ! name || ! room || ! server || ! connect || ! invite ) throw new Error( 'на странице нет полей мультиплеера (#mp-name, #mp-room, #mp-server, #mp-connect, #mp-invite)' );
		name.maxLength = MAX_NAME;
		this.fillInputs();
		name.addEventListener( 'change', () => this.setName( name.value ) );
		room.addEventListener( 'change', () => {

			const next = cleanRoom( room.value );
			const moved = next !== this.settings.room;
			this.settings.room = next;
			this.save();
			this.fillInputs();
			if ( moved && this.client.state !== 'off' && this.client.state !== 'error' ) this.connect();

		} );
		server.addEventListener( 'change', () => {

			const next = server.value.trim().slice( 0, 200 );
			const moved = next !== this.settings.server;
			this.settings.server = next;
			this.save();
			if ( moved && this.client.state !== 'off' && this.client.state !== 'error' ) this.connect();

		} );
		connect.addEventListener( 'click', () => this.toggle() );
		invite.addEventListener( 'click', () => this.copyInvite() );
		if ( canvas ) {

			this.preview = new SkinPreview( canvas, this.settings.skin );

		}

		this.renderSkinUi();
		this.renderStatus();
		this.renderPlayers();

	}

	private fillInputs() {

		const set = ( id: string, v: string ) => {

			const el = document.getElementById( id ) as HTMLInputElement | null;
			if ( el && document.activeElement !== el ) el.value = v;

		};
		set( 'mp-name', this.settings.name );
		set( 'mp-room', this.settings.room === DEFAULT_ROOM ? '' : this.settings.room );
		set( 'mp-server', this.settings.server );

	}

	inviteLink() {

		const url = new URL( location.origin + location.pathname );
		const map = this.host.local()?.map;
		if ( map ) url.searchParams.set( 'world', map );
		url.searchParams.set( 'room', this.settings.room );
		if ( this.settings.server ) url.searchParams.set( 'server', this.settings.server );
		return url.toString();

	}

	private async copyInvite() {

		const link = this.inviteLink();
		const status = document.getElementById( 'mp-status' );
		try {

			await navigator.clipboard.writeText( link );
			if ( status ) status.textContent = 'Ссылка скопирована: отправь её друзьям';

		} catch ( e ) {

			console.warn( 'буфер обмена недоступен', e );
			window.prompt( 'Скопируй ссылку для друзей', link );

		}

	}

	private renderStatus() {

		const status = document.getElementById( 'mp-status' );
		const connect = document.getElementById( 'mp-connect' );
		const invite = document.getElementById( 'mp-invite' ) as HTMLButtonElement | null;
		if ( ! status || ! connect ) return;
		const st = this.client.state;
		status.textContent = this.menuState().net.text.replace( /…$/, '' );
		status.classList.toggle( 'busy', st === 'connecting' || st === 'retry' );
		status.classList.toggle( 'error', st === 'error' );
		status.classList.toggle( 'idle', st === 'off' );
		const on = st !== 'off' && st !== 'error';
		connect.replaceChildren(
			Object.assign( document.createElement( 'span' ), { className: 'icon', textContent: on ? 'logout' : 'login' } ),
			Object.assign( document.createElement( 'span' ), { className: 'label', textContent: on ? 'Отключиться' : 'Подключиться' } ),
		);
		connect.className = on ? 'btn tonal' : 'btn filled';
		if ( invite ) invite.disabled = ! this.client.online;

	}

	private renderPlayers() {

		const box = document.getElementById( 'mp-players' );
		if ( ! box ) return;
		if ( ! this.client.online ) {

			box.replaceChildren();
			return;

		}

		const card = ( title: string, meta: string, color: string, action: HTMLElement | null, self = false ) => {

			const el = document.createElement( 'div' );
			el.className = 'map-card mp-player' + ( self ? ' active' : '' );
			const tile = document.createElement( 'span' );
			tile.className = 'tile';
			tile.style.background = color;
			tile.append( Object.assign( document.createElement( 'span' ), { className: 'icon', textContent: self ? 'person_pin' : 'person' } ) );
			const text = document.createElement( 'span' );
			text.className = 'text';
			text.append(
				Object.assign( document.createElement( 'span' ), { className: 'title', textContent: title } ),
				Object.assign( document.createElement( 'span' ), { className: 'meta', textContent: meta } ),
			);
			el.append( tile, text );
			if ( action ) el.append( action );
			return el;

		};
		const local = this.host.local();
		const rows = [ card( `${this.settings.name} (ты)`, local ? `${this.host.hero( local.hero )?.name ?? local.hero} · карта «${this.host.mapTitle( local.map )}»` : '', skinColors( this.settings.skin )[ 0 ], null, true ) ];
		for ( const p of this.remote.list() ) {

			const btn = document.createElement( 'button' );
			const here = p.info.map === local?.map;
			const can = here || this.host.hasMap( p.info.map );
			btn.className = 'btn tonal';
			btn.disabled = ! can;
			btn.textContent = here ? 'К игроку' : can ? 'На его карту' : 'Нет карты';
			btn.addEventListener( 'click', () => this.goto( p.info.id ) );
			rows.push( card( p.info.name, this.detail( p ), skinColors( p.info.skin )[ 0 ], btn ) );

		}

		box.replaceChildren( ...rows );

	}

	renderSkinUi() {

		const presets = document.getElementById( 'skins' );
		const helmets = document.getElementById( 'skin-helmets' );
		const suits = document.getElementById( 'skin-suits' );
		const colors = document.getElementById( 'skin-colors' );
		if ( ! presets || ! helmets || ! suits || ! colors ) return;
		const skin = this.settings.skin;
		const dots = ( cs: string[] ) => {

			const d = document.createElement( 'span' );
			d.className = 'skin-dots';
			for ( const c of cs.slice( 0, 3 ) ) {

				const i = document.createElement( 'i' );
				i.style.background = c;
				d.append( i );

			}

			return d;

		};
		presets.replaceChildren( ...this.host.skins().map( ( def ) => {

			const b = document.createElement( 'button' );
			b.type = 'button';
			b.className = 'skin-card' + ( def.id === skin.id ? ' active' : '' );
			b.append( dots( def.colors ), Object.assign( document.createElement( 'span' ), { textContent: def.name } ) );
			b.addEventListener( 'click', () => this.setSkin( specOf( def ) ) );
			return b;

		} ) );
		const chips = ( box: HTMLElement, parts: SkinPart[], key: 'helmet' | 'suit' ) => {

			const current = knownPart( parts, skin[ key ] );
			box.replaceChildren( ...parts.map( ( p ) => {

				const label = document.createElement( 'label' );
				label.className = 'chip';
				const input = document.createElement( 'input' );
				input.type = 'radio';
				input.name = `skin-${key}`;
				input.checked = p.id === current;
				input.addEventListener( 'change', () => this.setSkin( { ...this.settings.skin, [ key ]: p.id } ) );
				label.append( input, p.label );
				return label;

			} ) );

		};
		chips( helmets, HELMETS, 'helmet' );
		chips( suits, SUITS, 'suit' );
		const cs = skinColors( skin );
		colors.replaceChildren( ...COLOR_SLOTS.map( ( slot, i ) => {

			const label = document.createElement( 'label' );
			label.className = 'skin-color';
			const input = document.createElement( 'input' );
			input.type = 'color';
			input.value = cs[ i ];
			input.addEventListener( 'input', () => {

				const next = [ ...skinColors( this.settings.skin ) ];
				next[ i ] = input.value.toLowerCase();
				this.settings.skin = { ...this.settings.skin, colors: next };
				this.preview?.set( this.settings.skin );
				this.menuPreview?.avatar.setSkin( this.settings.skin );

			} );
			input.addEventListener( 'change', () => this.setSkin( this.settings.skin ) );
			label.append( input, Object.assign( document.createElement( 'span' ), { textContent: slot } ) );
			return label;

		} ) );

	}

}
