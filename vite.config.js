import { defineConfig } from 'vite';
import basicSsl from '@vitejs/plugin-basic-ssl';
import fs from 'node:fs';
import path from 'node:path';

// При разработке карты .flymap из папки maps/ (её пишет scripts/build-osm-map.mjs) раздаются по /maps/:
// шлем ставит их ссылкой ?map=maps/<файл>.flymap, автотесты берут список из /maps/index.json.
// В сборку (dist) карты не попадают: в игре по умолчанию только тестовый город, остальное ставится отдельно.
const MAPS = path.resolve( 'maps' );

async function catalog() {

	if ( ! fs.existsSync( MAPS ) ) return [];
	const { readPackage } = await import( './scripts/lib/flymap.mjs' );
	const out = [];
	for ( const f of fs.readdirSync( MAPS ).filter( ( n ) => n.endsWith( '.flymap' ) ).sort() ) {

		try {

			const { manifest: m } = await readPackage( path.join( MAPS, f ) );
			out.push( { file: f, id: m.id, title: m.title, description: m.description || '', size: fs.statSync( path.join( MAPS, f ) ).size } );

		} catch ( e ) {

			out.push( { file: f, error: e.message } );

		}

	}

	return out;

}

function serveMaps( server ) {

	server.middlewares.use( '/maps', async ( req, res, next ) => {

		const name = decodeURIComponent( ( req.url || '/' ).split( '?' )[ 0 ] ).replace( /^\/+/, '' );
		if ( name === 'index.json' ) {

			res.setHeader( 'Content-Type', 'application/json; charset=utf-8' );
			res.setHeader( 'Cache-Control', 'no-store' );
			res.end( JSON.stringify( await catalog() ) );
			return;

		}

		const file = path.join( MAPS, name );
		if ( ! name.endsWith( '.flymap' ) || name.includes( '/' ) || ! fs.existsSync( file ) ) return next();
		res.setHeader( 'Content-Type', 'application/zip' );
		res.setHeader( 'Content-Length', fs.statSync( file ).size );
		res.setHeader( 'Cache-Control', 'no-store' );
		fs.createReadStream( file ).pipe( res );

	} );

}

const mapsPlugin = {
	name: 'flymap-maps',
	configureServer: serveMaps,
	configurePreviewServer: serveMaps,
};

// HTTPS нужен для WebXR: Quest откроет https://<IP компьютера>:5173 (придётся один раз принять сертификат)
export default defineConfig( {
	base: './',
	plugins: [ basicSsl(), mapsPlugin ],
	server: { host: true, port: 5173, watch: { ignored: [ '**/maps/**', '**/data/**', '**/tools/shots/**' ] } },
	preview: { host: true, port: 4173 },
	// licenses.md рядом с игрой: лицензии библиотек, попавших в сборку (Three.js, three-mesh-bvh)
	build: { target: 'es2022', chunkSizeWarningLimit: 2000, license: { fileName: 'licenses.md' } },
} );
