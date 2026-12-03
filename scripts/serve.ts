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
const port = preview ? 4173 : 5173;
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

const common = { port, hostname: '0.0.0.0', tls: await devCertificate(), fetch: notFound };
const server = preview
	? Bun.serve( { ...common, routes: { ...mapRoutes, '/*': { dir: DIST } } } )
	// console: логи из браузера (и из шлема) печатаются здесь же
	: Bun.serve( { ...common, development: { hmr: true, console: true }, routes: { '/': index, '/mapmaker/': mapmaker, '/mapmaker': Response.redirect( '/mapmaker/', 301 ), '/tools/models.html': models, ...mapRoutes } } );

console.log( `${preview ? 'Сборка из dist/' : 'Skystreet'}: ${server.url.href.replace( '0.0.0.0', 'localhost' )}` );
for ( const ip of lanAddresses() ) console.log( `  в шлеме: https://${ip}:${port}` );
console.log( 'Сертификат самоподписанный: браузер предупредит — «Дополнительно» → «Перейти на сайт».' );
