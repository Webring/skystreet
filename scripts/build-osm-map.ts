#!/usr/bin/env bun
// Собирает карту района из открытых данных:
//   здания, деревья — OpenStreetMap (© участники OpenStreetMap, ODbL)
//   рельеф — Terrain Tiles на AWS (Mapzen/Tilezen, SRTM и др.)
//   спутник — не скачивается: в пакете ссылка (по умолчанию Esri World Imagery), браузер грузит её во время игры;
//            у камеры — самый подробный уровень, который сервер отдаёт над картой (проверяется при сборке).
//            Свои снимки (XYZ-тайлы) кладутся в пакет: --imagery <папка> или потом scripts/flymap.ts add-imagery
//
// Результат — пакет maps/<name>.flymap (формат: docs/flymap.md). Его загружают в игре: «Добавить карту».
// Пример: bun scripts/build-osm-map.ts --name gorod --title "Мой район" --lat <широта> --lon <долгота>
// Флаги: --tiles 16 (сторона квадрата в тайлах z17, 16 ≈ 2.8 км), --refresh (перекачать OSM),
//        --spawn-osm way/123 (старт на крыше этого здания OSM), --spawn-name "…" (или по названию),
//        --imagery <папка с {z}/{x}/{y}.jpg> [--imagery-scheme tms] [--imagery-attribution "…"],
//        --remote-url <https-шаблон {z}/{x}/{y}> [--remote-maxzoom N] [--remote-attribution "…"], --no-remote

import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';
import { writePackage, collectTiles, tileStats, type PackageFile } from './lib/flymap.ts';
import { ESRI } from '../src/world/imagery.ts';
import { buildMap, bboxSquare } from '../src/mapgen/build.ts';

// --имя значение; флаг без значения — true

const args = Object.fromEntries(
	process.argv.slice( 2 ).reduce( ( acc, a, i, arr ) => {

		if ( a.startsWith( '--' ) ) acc.push( [ a.slice( 2 ), arr[ i + 1 ] && ! arr[ i + 1 ].startsWith( '--' ) ? arr[ i + 1 ] : true ] );
		return acc;

	}, [] as [ string, string | true ][] ),
) as Record<string, string | true | undefined>;

function parseLatLon( flag: string, n: number ) {

	const v = args[ flag ];
	if ( v === undefined ) return null;
	const parts = typeof v === 'string' ? v.split( ',' ).map( ( s ) => parseFloat( s.trim() ) ) : [];
	if ( parts.length !== n || parts.some( ( p ) => ! Number.isFinite( p ) ) ) throw new Error( `--${flag}: нужно ${n} числа через запятую (градусы), а пришло «${v}»` );
	return parts;

}

const BBOX = parseLatLon( 'bbox', 4 );
if ( BBOX && ( BBOX[ 0 ] >= BBOX[ 2 ] || BBOX[ 1 ] >= BBOX[ 3 ] ) ) throw new Error( `--bbox: порядок юг,запад,север,восток, а пришло ${BBOX.join( ',' )}` );
const SPAWN_AT = parseLatLon( 'spawn', 2 );
const SQUARE = BBOX ? bboxSquare( BBOX ) : null;
const NAME = ( args.name || 'map' ) as string;
const LAT0 = SQUARE ? SQUARE.lat : parseFloat( args.lat as string );
const LON0 = SQUARE ? SQUARE.lon : parseFloat( args.lon as string );
const N_TILES = SQUARE ? SQUARE.tiles : parseInt( ( args.tiles || '16' ) as string, 10 );
const UA = 'skystreet-map-builder/0.1 (personal VR prototype)';

if ( ! Number.isFinite( LAT0 ) || ! Number.isFinite( LON0 ) ) {

	console.error( 'Нужны --lat и --lon (или --bbox юг,запад,север,восток)' );
	process.exit( 1 );

}

const ROOT = path.resolve( path.dirname( new URL( import.meta.url ).pathname ), '..' );
const RAW = path.join( ROOT, 'data', 'raw' );
const OUT = path.join( ROOT, 'maps' );
fs.mkdirSync( RAW, { recursive: true } );
fs.mkdirSync( OUT, { recursive: true } );

const custom = typeof args[ 'remote-url' ] === 'string';
const { manifest, files: built } = await buildMap( {
	name: NAME,
	title: typeof args.title === 'string' ? args.title : NAME,
	lat: LAT0,
	lon: LON0,
	tiles: N_TILES,
	bbox: BBOX,
	spawn: SPAWN_AT,
	spawnOsm: typeof args[ 'spawn-osm' ] === 'string' ? args[ 'spawn-osm' ] : null,
	spawnName: typeof args[ 'spawn-name' ] === 'string' ? args[ 'spawn-name' ] : null,
	remote: args[ 'no-remote' ] ? null : {
		url: custom ? args[ 'remote-url' ] as string : ESRI.url,
		attribution: typeof args[ 'remote-attribution' ] === 'string' ? args[ 'remote-attribution' ] : custom ? '' : ESRI.attribution,
		maxzoom: ( args[ 'remote-maxzoom' ] ?? 'auto' ) as string,
	},
	generator: 'skystreet scripts/build-osm-map.ts',
}, {
	log: ( msg ) => console.log( msg ),
	headers: { 'User-Agent': UA },
	decodePng: async ( png ) => PNG.sync.read( Buffer.from( png ) ),
	cache: {
		get: async ( key, refreshable ) => {

			const file = path.join( RAW, key );
			if ( refreshable && args.refresh ) return null;
			return fs.existsSync( file ) ? new Uint8Array( fs.readFileSync( file ) ) : null;

		},
		set: async ( key, data ) => fs.writeFileSync( path.join( RAW, key ), data ),
	},
} );
const files = new Map<string, PackageFile>( [ ...built ].map( ( [ k, v ] ) => [ k, Buffer.from( v ) ] ) );

// Свои снимки: XYZ-тайлы из папки — внутрь пакета, перед Esri (Esri остаётся запасным)
if ( typeof args.imagery === 'string' ) {

	const { tiles, exts } = collectTiles( args.imagery, manifest, { scheme: args[ 'imagery-scheme' ] === 'tms' ? 'tms' : 'xyz' } );
	if ( ! tiles.length ) throw new Error( `в ${args.imagery} нет тайлов {z}/{x}/{y} над картой` );
	if ( exts.length > 1 ) throw new Error( `тайлы разных форматов: ${exts.join( ', ' )} — нужен один` );
	const zs = tiles.map( ( t ) => t.z );
	for ( const t of tiles ) files.set( `imagery/${t.z}/${t.x}/${t.y}.${exts[ 0 ]}`, { file: t.file } );
	manifest.imagery.unshift( { type: 'tiles', path: `imagery/{z}/{x}/{y}.${exts[ 0 ]}`, minzoom: Math.min( ...zs ), maxzoom: Math.max( ...zs ), tileSize: 256, attribution: typeof args[ 'imagery-attribution' ] === 'string' ? args[ 'imagery-attribution' ] : '' } );
	for ( const st of tileStats( tiles, manifest ) ) console.log( `Спутник z${st.z}: ${st.have}/${st.need} тайлов, ${st.mpp.toFixed( 2 )} м/пикс` );

}

const file = path.join( OUT, `${NAME}.flymap` );
writePackage( file, manifest, files );
console.log( `→ ${path.relative( ROOT, file )} (${( fs.statSync( file ).size / 1024 ).toFixed( 0 )} КБ)` );
