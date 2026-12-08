import { PROTOCOL_VERSION, MSG_STATE, parseServer, type PlayerInfo, type Profile } from './protocol.ts';

export type NetState = 'off' | 'connecting' | 'online' | 'retry' | 'error';

export interface NetEvents {
	state( state: NetState, text: string ): void;
	welcome( id: number, room: string, players: PlayerInfo[] ): void;
	join( p: PlayerInfo ): void;
	info( p: PlayerInfo ): void;
	leave( id: number ): void;
	pose( id: number, data: DataView, offset: number ): void;
}

interface SocketLike {
	readyState: number;
	bufferedAmount: number;
	binaryType: string;
	onopen: ( ( ev: unknown ) => void ) | null;
	onmessage: ( ( ev: { data: unknown } ) => void ) | null;
	onclose: ( ( ev: { code: number; reason: string } ) => void ) | null;
	onerror: ( ( ev: unknown ) => void ) | null;
	send( data: string | ArrayBufferView | ArrayBuffer ): void;
	close( code?: number, reason?: string ): void;
}

export type SocketFactory = ( url: string ) => SocketLike;

const OPEN = 1;
const FATAL = new Set( [ 'version', 'bad_hello', 'bad_message', 'room_full', 'server_full', 'too_many_rooms' ] );
const RETRY = [ 1000, 2000, 4000, 8000, 10000 ];
const PING_MS = 2000;
const MAX_BUFFERED = 32 * 1024;

export class NetClient {

	events: NetEvents;
	factory: SocketFactory;
	ws: SocketLike | null;
	url: string;
	room: string;
	profile: Profile | null;
	state: NetState;
	text: string;
	selfId: number | null;
	rate: number;
	rtt: number | null;
	want: boolean;
	attempt: number;
	retryTimer: ReturnType<typeof setTimeout> | null;
	lastPing: number;
	lastInfo: string;
	failure: string | null;
	now: () => number;

	constructor( events: NetEvents, factory: SocketFactory = ( url ) => new WebSocket( url ) as unknown as SocketLike, now: () => number = () => performance.now() ) {

		this.events = events;
		this.factory = factory;
		this.now = now;
		this.ws = null;
		this.url = '';
		this.room = '';
		this.profile = null;
		this.state = 'off';
		this.text = 'Не подключено';
		this.selfId = null;
		this.rate = 20;
		this.rtt = null;
		this.want = false;
		this.attempt = 0;
		this.retryTimer = null;
		this.lastPing = 0;
		this.lastInfo = '';
		this.failure = null;

	}

	get online() {

		return this.state === 'online';

	}

	private setState( state: NetState, text: string ) {

		this.state = state;
		this.text = text;
		this.events.state( state, text );

	}

	connect( url: string, room: string, profile: Profile ) {

		this.disconnect( false );
		this.url = url;
		this.room = room;
		this.profile = profile;
		this.want = true;
		this.attempt = 0;
		this.open();

	}

	private open() {

		this.failure = null;
		this.setState( 'connecting', 'Подключаюсь…' );
		let ws: SocketLike;
		try {

			ws = this.factory( this.url );

		} catch ( e ) {

			this.want = false;
			this.setState( 'error', `Неверный адрес сервера: ${( e as Error ).message}` );
			return;

		}

		ws.binaryType = 'arraybuffer';
		this.ws = ws;
		ws.onopen = () => {

			if ( this.ws !== ws || ! this.profile ) return;
			const hello = { t: 'hello', v: PROTOCOL_VERSION, room: this.room, ...this.profile };
			this.lastInfo = JSON.stringify( this.profile );
			ws.send( JSON.stringify( hello ) );

		};
		ws.onmessage = ( ev ) => {

			if ( this.ws === ws ) this.receive( ev.data );

		};
		ws.onerror = () => {};
		ws.onclose = ( ev ) => {

			if ( this.ws !== ws ) return;
			this.ws = null;
			this.selfId = null;
			this.rtt = null;
			const wasOnline = this.state === 'online';
			if ( this.failure ) {

				this.want = false;
				this.setState( 'error', this.failure );
				return;

			}

			if ( ! this.want ) {

				this.setState( 'off', 'Не подключено' );
				return;

			}

			if ( wasOnline ) this.attempt = 0;
			const wait = RETRY[ Math.min( this.attempt, RETRY.length - 1 ) ];
			this.attempt ++;
			const why = wasOnline ? 'Связь потеряна' : ev.reason ? ev.reason : ev.code === 1006 || ev.code === 1015 ? 'Сервер не отвечает' : `Сервер закрыл соединение (${ev.code})`;
			this.setState( 'retry', `${why}, повтор через ${Math.round( wait / 1000 )} с` );
			this.retryTimer = setTimeout( () => {

				this.retryTimer = null;
				if ( this.want ) this.open();

			}, wait );

		};

	}

	disconnect( notify = true ) {

		this.want = false;
		if ( this.retryTimer ) {

			clearTimeout( this.retryTimer );
			this.retryTimer = null;

		}

		const ws = this.ws;
		this.ws = null;
		this.selfId = null;
		this.rtt = null;
		if ( ws ) {

			ws.onclose = null;
			ws.onmessage = null;
			try {

				ws.close( 1000, 'bye' );

			} catch ( e ) {

				console.warn( 'мультиплеер: сокет не закрылся', e );

			}

		}

		if ( notify && this.state !== 'off' ) this.setState( 'off', 'Не подключено' );

	}

	private receive( data: unknown ) {

		if ( data instanceof ArrayBuffer ) {

			const dv = new DataView( data );
			if ( dv.byteLength < 4 || dv.getUint8( 0 ) !== MSG_STATE ) return;
			this.events.pose( dv.getUint16( 1, true ), dv, 3 );
			return;

		}

		if ( typeof data !== 'string' ) return;
		const msg = parseServer( data );
		if ( ! msg ) return;
		switch ( msg.t ) {

			case 'welcome':
				this.selfId = msg.id;
				this.rate = msg.rate;
				this.attempt = 0;
				this.lastPing = 0;
				this.setState( 'online', `Комната «${msg.room}»` );
				this.events.welcome( msg.id, msg.room, msg.players );
				break;
			case 'join':
				this.events.join( msg.player );
				break;
			case 'info':
				this.events.info( msg.player );
				break;
			case 'leave':
				this.events.leave( msg.id );
				break;
			case 'pong': {

				const rtt = this.now() - msg.c;
				if ( rtt >= 0 && rtt < 60000 ) this.rtt = this.rtt === null ? rtt : this.rtt * 0.7 + rtt * 0.3;
				break;

			}

			case 'error':
				if ( FATAL.has( msg.code ) ) this.failure = msg.message || msg.code;
				else console.warn( `мультиплеер: ${msg.code}: ${msg.message}` );
				break;

		}

	}

	setProfile( profile: Profile ) {

		this.profile = profile;
		const json = JSON.stringify( profile );
		if ( ! this.online || json === this.lastInfo ) return;
		this.lastInfo = json;
		this.ws!.send( JSON.stringify( { t: 'info', ...profile } ) );

	}

	sendPose( bytes: Uint8Array ) {

		const ws = this.ws;
		if ( ! ws || ! this.online || ws.readyState !== OPEN || ws.bufferedAmount > MAX_BUFFERED ) return false;
		ws.send( bytes );
		return true;

	}

	tick() {

		const now = this.now();
		const ws = this.ws;
		if ( ! ws || ! this.online || ws.readyState !== OPEN ) return;
		if ( now - this.lastPing < PING_MS ) return;
		this.lastPing = now;
		ws.send( JSON.stringify( { t: 'ping', c: now } ) );

	}

}
