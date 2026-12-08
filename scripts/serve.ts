#!/usr/bin/env bun
// Сервер по HTTPS (без него WebXR в шлеме не включится):
//   bun run dev      — игра из исходников, страница обновляется сама при правках: https://<IP компьютера>:5173
//   bun run preview  — готовая сборка из dist/ (после bun run build): https://localhost:4173
// Карты .flymap из папки maps/ (её пишет scripts/build-osm-map.ts) раздаются по /maps/: шлем ставит их ссылкой
// ?map=maps/<файл>.flymap, автотесты берут список из /maps/index.json. В сборку (dist) карты не попадают.
import fs from 'node:fs';
import path from 'node:path';
import index from '../index.html';
import models from '../tools/models.html';
import mapmaker from '../mapmaker/index.html';
import { devCertificate, lanAddresses } from './lib/cert.ts';
import { readPackage } from './lib/flymap.ts';

const preview = process.argv.includes( '--preview' );
const MP_UPSTREAM = process.env.SKYSTREET_SERVER || 'ws://127.0.0.1:7777/ws';
const port = Number( process.env.PORT ) || ( preview ? 4173 : 5173 );
const MAPS = path.resolve( 'maps' );
const DIST = path.resolve( 'dist' );

// Список карт в maps/ (для автотестов)
async function catalog() {

	if ( ! fs.existsSync( MAPS ) ) return [];
	const out = [];
	for ( const f of fs.readdirSync( MAPS ).filter( ( n ) => n.endsWith( '.flymap' ) ).sort() ) {

		try {

			const { manifest: m } = await readPackage( path.join( MAPS, f ) );
			out.push( { file: f, id: m.id, title: m.title, description: m.description || '', size: fs.statSync( path.join( MAPS, f ) ).size } );

		} catch ( e ) {

			out.push( { file: f, error: ( e as Error ).message } );

		}

	}

	return out;

}

const noStore = { 'Cache-Control': 'no-store' };
const notFound = () => new Response( 'Not found', { status: 404 } );

const mapRoutes = {
	'/maps/index.json': async () => Response.json( await catalog(), { headers: noStore } ),
	'/maps/:file': ( req: Bun.BunRequest<'/maps/:file'> ) => {

		const name = decodeURIComponent( req.params.file );
		const file = path.join( MAPS, name );
		if ( ! name.endsWith( '.flymap' ) || name.includes( '/' ) || ! fs.existsSync( file ) ) return notFound();
		return new Response( Bun.file( file ), { headers: { 'Content-Type': 'application/zip', ...noStore } } );

	},
};

if ( preview && ! fs.existsSync( path.join( DIST, 'index.html' ) ) ) {

	console.error( 'Нет сборки в dist/ — сначала bun run build' );
	process.exit( 1 );

}

interface ProxyData {
	up: WebSocket | null;
	queue: ( string | Uint8Array<ArrayBuffer> )[];
}

const UPSTREAM_DOWN = 'сервер мультиплеера не запущен: bun run server';

function closeCode( code: number ) {

	return code === 1000 || ( code >= 3000 && code <= 4999 ) ? code : 1011;

}

const websocket: Bun.WebSocketHandler<ProxyData> = {
	open( ws ) {

		const up = new WebSocket( MP_UPSTREAM );
		up.binaryType = 'arraybuffer';
		ws.data.up = up;
		let opened = false;
		up.addEventListener( 'open', () => {

			opened = true;
			for ( const m of ws.data.queue ) up.send( m );
			ws.data.queue = [];

		} );
		up.addEventListener( 'message', ( e ) => ws.send( e.data as string | ArrayBuffer ) );
		up.addEventListener( 'close', ( e ) => ws.close( opened ? closeCode( e.code ) : 1011, opened ? e.reason : UPSTREAM_DOWN ) );
		up.addEventListener( 'error', () => {

			if ( ! opened ) console.warn( `Мультиплеер: ${MP_UPSTREAM} не отвечает (${UPSTREAM_DOWN})` );

		} );

	},
	message( ws, msg ) {

		const up = ws.data.up;
		const data = typeof msg === 'string' ? msg : new Uint8Array( msg );
		if ( up && up.readyState === WebSocket.OPEN ) up.send( data );
		else if ( ws.data.queue.length < 16 ) ws.data.queue.push( data );

	},
	close( ws ) {

		ws.data.up?.close();

	},
};

function fetch( req: Request, server: Bun.Server<ProxyData> ) {

	if ( new URL( req.url ).pathname !== '/ws' ) return notFound();
	if ( server.upgrade( req, { data: { up: null, queue: [] } } ) ) return undefined;
	return new Response( 'Нужно WebSocket-соединение', { status: 426 } );

}

const common = { port, hostname: '0.0.0.0', tls: await devCertificate(), fetch, websocket };
const server = preview
	? Bun.serve( { ...common, routes: { ...mapRoutes, '/*': { dir: DIST } } } )
	// console: логи из браузера (и из шлема) печатаются здесь же
	: Bun.serve( { ...common, development: { hmr: true, console: true }, routes: { '/': index, '/mapmaker/': mapmaker, '/mapmaker': Response.redirect( '/mapmaker/', 301 ), '/tools/models.html': models, ...mapRoutes } } );

console.log( `${preview ? 'Сборка из dist/' : 'Skystreet'}: ${server.url.href.replace( '0.0.0.0', 'localhost' )}` );
for ( const ip of lanAddresses() ) console.log( `  в шлеме: https://${ip}:${port}` );
console.log( 'Сертификат самоподписанный: браузер предупредит — «Дополнительно» → «Перейти на сайт».' );
console.log( `Мультиплеер: /ws → ${MP_UPSTREAM} (сервер: bun run server)` );
