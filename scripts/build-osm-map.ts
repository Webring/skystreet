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
import { writePackage, collectTiles, tileStats, remoteEntry, overviewZoom, type PackageFile } from './lib/flymap.ts';
import { ESRI } from '../src/world/imagery.ts';
import type { Manifest, ImagerySource, WorldArea, WorldBarrier, WorldBuilding, WorldRoad } from '../src/world/flymap/format.ts';

// Данные OSM API 0.6 (map.json)
type Tags = Record<string, string>;
interface OsmNode { type: 'node'; id: number; lat: number; lon: number; tags?: Tags }
interface OsmWay { type: 'way'; id: number; nodes: number[]; tags?: Tags }
interface OsmRelation { type: 'relation'; id: number; members: { type: string; ref: number; role: string }[]; tags?: Tags }
type OsmElement = OsmNode | OsmWay | OsmRelation;
type XZ = [ number, number ];
interface Poly { id: number; tags: Tags; outer: XZ[]; holes: XZ[][] }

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

function bboxSquare( [ s, w, n, e ]: number[] ) {

	const k = 2 ** 17, rad = Math.PI / 180;
	const tX = ( lon: number ) => ( ( lon + 180 ) / 360 ) * k;
	const tY = ( lat: number ) => ( ( 1 - Math.asinh( Math.tan( lat * rad ) ) / Math.PI ) / 2 ) * k;
	const xa = tX( w ), xb = tX( e ), ya = tY( n ), yb = tY( s );
	const tiles = 2 * Math.ceil( ( Math.max( xb - xa, yb - ya ) + 2 ) / 2 );
	const yc = ( ya + yb ) / 2;
	return { lat: Math.atan( Math.sinh( Math.PI * ( 1 - ( 2 * yc ) / k ) ) ) / rad, lon: ( w + e ) / 2, tiles };

}

const BBOX = parseLatLon( 'bbox', 4 );
if ( BBOX && ( BBOX[ 0 ] >= BBOX[ 2 ] || BBOX[ 1 ] >= BBOX[ 3 ] ) ) throw new Error( `--bbox: порядок юг,запад,север,восток, а пришло ${BBOX.join( ',' )}` );
const SPAWN_AT = parseLatLon( 'spawn', 2 );
const SQUARE = BBOX ? bboxSquare( BBOX ) : null;
const NAME = ( args.name || 'map' ) as string;
const LAT0 = SQUARE ? SQUARE.lat : parseFloat( args.lat as string );
const LON0 = SQUARE ? SQUARE.lon : parseFloat( args.lon as string );
const N_TILES = SQUARE ? SQUARE.tiles : parseInt( ( args.tiles || '16' ) as string, 10 );
const Z_IMG = 17;
const Z_DEM = 14;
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

// ---------- Проекция: Web Mercator, масштабированный к метрам на широте центра ----------
const R = 6378137;
const D2R = Math.PI / 180;
const mercX = ( lon: number ) => R * lon * D2R;
const mercY = ( lat: number ) => R * Math.log( Math.tan( Math.PI / 4 + ( lat * D2R ) / 2 ) );
const SCALE = Math.cos( LAT0 * D2R );
const MX0 = mercX( LON0 ), MY0 = mercY( LAT0 );
// x — восток, z — юг (север = -z), метры
const toLocal = ( lat: number, lon: number ): XZ => [ ( mercX( lon ) - MX0 ) * SCALE, - ( mercY( lat ) - MY0 ) * SCALE ];

const tileXf = ( lon: number, z: number ) => ( ( lon + 180 ) / 360 ) * 2 ** z;
const tileYf = ( lat: number, z: number ) => ( ( 1 - Math.asinh( Math.tan( lat * D2R ) ) / Math.PI ) / 2 ) * 2 ** z;
const tile2lon = ( x: number, z: number ) => ( x / 2 ** z ) * 360 - 180;
const tile2lat = ( y: number, z: number ) => Math.atan( Math.sinh( Math.PI * ( 1 - ( 2 * y ) / 2 ** z ) ) ) / D2R;

// Квадрат спутниковых тайлов вокруг центра
const tx = Math.floor( tileXf( LON0, Z_IMG ) ), ty = Math.floor( tileYf( LAT0, Z_IMG ) );
const x0 = tx - N_TILES / 2, y0 = ty - N_TILES / 2;
const lonMin = tile2lon( x0, Z_IMG ), lonMax = tile2lon( x0 + N_TILES, Z_IMG );
const latMax = tile2lat( y0, Z_IMG ), latMin = tile2lat( y0 + N_TILES, Z_IMG );
const [ minX, minZ ] = toLocal( latMax, lonMin );
const [ maxX, maxZ ] = toLocal( latMin, lonMax );
const SIZE = maxX - minX;
let TERRAIN_RES = 129;
while ( SIZE / ( TERRAIN_RES - 1 ) > 25 && TERRAIN_RES < 513 ) TERRAIN_RES = TERRAIN_RES * 2 - 1;
const OSM_BOX = BBOX ?? [ latMin, lonMin, latMax, lonMax ];
if ( OSM_BOX[ 0 ] < latMin || OSM_BOX[ 1 ] < lonMin || OSM_BOX[ 2 ] > latMax || OSM_BOX[ 3 ] > lonMax ) throw new Error( `--bbox ${OSM_BOX.join( ',' )} не влез в квадрат ${latMin},${lonMin} – ${latMax},${lonMax}` );
const [ boxMinX, boxMinZ ] = toLocal( OSM_BOX[ 2 ], OSM_BOX[ 1 ] );
const [ boxMaxX, boxMaxZ ] = toLocal( OSM_BOX[ 0 ], OSM_BOX[ 3 ] );
if ( BBOX ) console.log( `Дома, дороги и деревья: ${( ( boxMaxX - boxMinX ) / 1000 ).toFixed( 1 )} × ${( ( boxMaxZ - boxMinZ ) / 1000 ).toFixed( 1 )} км внутри квадрата` );
console.log( `Область: ${SIZE.toFixed( 0 )} × ${( maxZ - minZ ).toFixed( 0 )} м, bbox ${latMin.toFixed( 5 )},${lonMin.toFixed( 5 )} – ${latMax.toFixed( 5 )},${lonMax.toFixed( 5 )}` );

// ---------- Загрузка ----------
async function fetchRetry( url: string, opts: RequestInit = {}, tries = 4, timeoutMs = 120000 ) {

	let last: unknown;
	for ( let i = 0; i < tries; i ++ ) {

		try {

			const res = await fetch( url, { ...opts, headers: { 'User-Agent': UA, ...( opts.headers || {} ) }, signal: AbortSignal.timeout( timeoutMs ) } );
			if ( res.ok ) return res;
			last = new Error( `${res.status} ${res.statusText} — ${url}` );

		} catch ( e ) {

			last = e;

		}

		await new Promise( ( r ) => setTimeout( r, 2000 * 2 ** i ) );

	}

	throw last;

}

async function loadOSM() {

	// Делим на 2×2 куска — у OSM API лимит 50 000 точек на запрос
	const elements = new Map<string, OsmElement>();
	let k = 0;
	for ( let i = 0; i < 2; i ++ ) for ( let j = 0; j < 2; j ++ ) {

		const a = lonMin + ( ( lonMax - lonMin ) * i ) / 2, b = lonMin + ( ( lonMax - lonMin ) * ( i + 1 ) ) / 2;
		const c = latMin + ( ( latMax - latMin ) * j ) / 2, d = latMin + ( ( latMax - latMin ) * ( j + 1 ) ) / 2;
		const file = path.join( RAW, `${NAME}-osm-${k ++}.json` );
		let json: { elements: OsmElement[] };
		if ( fs.existsSync( file ) && ! args.refresh ) {

			json = JSON.parse( fs.readFileSync( file, 'utf8' ) );

		} else {

			const url = `https://api.openstreetmap.org/api/0.6/map.json?bbox=${a.toFixed( 6 )},${c.toFixed( 6 )},${b.toFixed( 6 )},${d.toFixed( 6 )}`;
			console.log( 'OSM ←', url );
			const res = await fetchRetry( url );
			const text = await res.text();
			fs.writeFileSync( file, text );
			json = JSON.parse( text );

		}

		for ( const e of json.elements ) elements.set( e.type + e.id, e );

	}

	return [ ...elements.values() ];

}

const OVERPASS = [ 'https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter' ];
const OVERPASS_PIECE_M = 2000;

function overpassQuery( s: number, w: number, n: number, e: number ) {

	return `[out:json][timeout:180][maxsize:268435456][bbox:${s.toFixed( 6 )},${w.toFixed( 6 )},${n.toFixed( 6 )},${e.toFixed( 6 )}];
(
  nwr[building];
  nwr["building:part"];
  way[highway];
  node[highway=crossing];
  way[railway=tram];
  nwr[barrier];
  nwr[landuse];
  nwr[leisure];
  nwr[natural];
  nwr[amenity=parking];
  nwr[surface=grass];
);
(._;>;);
out body;`;

}

async function overpassFetch( query: string ) {

	const fails: string[] = [];
	for ( const url of OVERPASS ) {

		try {

			const res = await fetchRetry( url, { method: 'POST', body: new URLSearchParams( { data: query } ) }, 1, 300000 );
			const text = await res.text();
			const json = JSON.parse( text ) as { elements: OsmElement[]; remark?: string };
			if ( json.remark ) throw new Error( `отдал не целиком: ${json.remark}` );
			return { text, json };

		} catch ( err ) {

			fails.push( `${url}: ${( err as Error ).message}` );
			console.log( `  ${url}: ${( err as Error ).message}` );

		}

	}

	throw new Error( fails.join( '\n' ) );

}

async function overpassPiece( s: number, w: number, n: number, e: number, depth: number, out: Map<string, OsmElement> ) {

	const file = path.join( RAW, `${NAME}-overpass-${s.toFixed( 5 )}_${w.toFixed( 5 )}_${n.toFixed( 5 )}_${e.toFixed( 5 )}.json` );
	let json: { elements: OsmElement[] };
	if ( fs.existsSync( file ) && ! args.refresh ) {

		json = JSON.parse( fs.readFileSync( file, 'utf8' ) );

	} else {

		try {

			const got = await overpassFetch( overpassQuery( s, w, n, e ) );
			fs.writeFileSync( file, got.text );
			json = got.json;
			await new Promise( ( r ) => setTimeout( r, 2000 ) );

		} catch ( err ) {

			if ( depth >= 2 ) throw new Error( `Overpass не отдал ${s.toFixed( 5 )},${w.toFixed( 5 )} – ${n.toFixed( 5 )},${e.toFixed( 5 )} даже мелким куском:\n${( err as Error ).message}` );
			console.log( '  делю кусок на 4 и пробую по частям' );
			const ms = ( s + n ) / 2, mw = ( w + e ) / 2;
			for ( const [ a, b, c, d ] of [ [ s, w, ms, mw ], [ s, mw, ms, e ], [ ms, w, n, mw ], [ ms, mw, n, e ] ] ) await overpassPiece( a, b, c, d, depth + 1, out );
			return;

		}

	}

	for ( const el of json.elements ) out.set( el.type + el.id, el );

}

async function loadOverpass() {

	const [ s, w, n, e ] = OSM_BOX;
	const nx = Math.max( 1, Math.ceil( ( boxMaxX - boxMinX ) / OVERPASS_PIECE_M ) );
	const nz = Math.max( 1, Math.ceil( ( boxMaxZ - boxMinZ ) / OVERPASS_PIECE_M ) );
	const elements = new Map<string, OsmElement>();
	let k = 0;
	for ( let i = 0; i < nx; i ++ ) for ( let j = 0; j < nz; j ++ ) {

		const a = w + ( ( e - w ) * i ) / nx, b = w + ( ( e - w ) * ( i + 1 ) ) / nx;
		const c = s + ( ( n - s ) * j ) / nz, d = s + ( ( n - s ) * ( j + 1 ) ) / nz;
		console.log( `Overpass ← кусок ${++ k}/${nx * nz}: ${c.toFixed( 4 )},${a.toFixed( 4 )} – ${d.toFixed( 4 )},${b.toFixed( 4 )}` );
		await overpassPiece( c, a, d, b, 0, elements );

	}

	return [ ...elements.values() ];

}

async function loadDEM() {

	const m = 2 / 256;
	const txa = Math.floor( tileXf( lonMin, Z_DEM ) - m ), txb = Math.floor( tileXf( lonMax, Z_DEM ) + m );
	const tya = Math.floor( tileYf( latMax, Z_DEM ) - m ), tyb = Math.floor( tileYf( latMin, Z_DEM ) + m );
	const tiles = new Map<string, PNG>();
	for ( let x = txa; x <= txb; x ++ ) for ( let y = tya; y <= tyb; y ++ ) {

		const file = path.join( RAW, `dem-${Z_DEM}-${x}-${y}.png` );
		if ( ! fs.existsSync( file ) ) {

			const url = `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${Z_DEM}/${x}/${y}.png`;
			console.log( 'DEM ←', url );
			const res = await fetchRetry( url );
			fs.writeFileSync( file, Buffer.from( await res.arrayBuffer() ) );

		}

		tiles.set( `${x}/${y}`, PNG.sync.read( fs.readFileSync( file ) ) );

	}

	const px = ( gx: number, gy: number ) => {

		const tX = Math.floor( gx / 256 ), tY = Math.floor( gy / 256 );
		const png = tiles.get( `${tX}/${tY}` );
		if ( ! png ) return NaN;
		const i = ( ( gy - tY * 256 ) * 256 + ( gx - tX * 256 ) ) * 4;
		const d = png.data;
		return d[ i ] * 256 + d[ i + 1 ] + d[ i + 2 ] / 256 - 32768;

	};

	// Высота в точке (lat, lon) — билинейно по пикселям
	return ( lat: number, lon: number ) => {

		const fx = tileXf( lon, Z_DEM ) * 256 - 0.5, fy = tileYf( lat, Z_DEM ) * 256 - 0.5;
		const ix = Math.floor( fx ), iy = Math.floor( fy ), ax = fx - ix, ay = fy - iy;
		return ( px( ix, iy ) * ( 1 - ax ) + px( ix + 1, iy ) * ax ) * ( 1 - ay ) + ( px( ix, iy + 1 ) * ( 1 - ax ) + px( ix + 1, iy + 1 ) * ax ) * ay;

	};

}

// ---------- Геометрия ----------
const ringArea = ( r: XZ[] ) => {

	let a = 0;
	for ( let i = 0, n = r.length; i < n; i ++ ) {

		const [ x1, z1 ] = r[ i ], [ x2, z2 ] = r[ ( i + 1 ) % n ];
		a += x1 * z2 - x2 * z1;

	}

	return a / 2;

};

const pointInRing = ( x: number, z: number, r: XZ[] ) => {

	let inside = false;
	for ( let i = 0, j = r.length - 1; i < r.length; j = i ++ ) {

		const [ xi, zi ] = r[ i ], [ xj, zj ] = r[ j ];
		if ( ( zi > z ) !== ( zj > z ) && x < ( ( xj - xi ) * ( z - zi ) ) / ( zj - zi ) + xi ) inside = ! inside;

	}

	return inside;

};

const pointInPoly = ( x: number, z: number, poly: Poly ) => pointInRing( x, z, poly.outer ) && ! poly.holes.some( ( h ) => pointInRing( x, z, h ) );

const centroid = ( r: XZ[] ): XZ => {

	let x = 0, z = 0;
	for ( const p of r ) {

		x += p[ 0 ]; z += p[ 1 ];

	}

	return [ x / r.length, z / r.length ];

};

// Сборка колец мультиполигона из кусков линий
function assembleRings( wayLists: number[][] ) {

	const pieces = wayLists.filter( ( w ) => w && w.length > 1 ).map( ( w ) => w.slice() );
	const rings: number[][] = [];
	while ( pieces.length ) {

		let ring = pieces.shift()!;
		let guard = 0;
		while ( ring[ 0 ] !== ring[ ring.length - 1 ] && guard ++ < 1000 ) {

			const end = ring[ ring.length - 1 ];
			const idx = pieces.findIndex( ( p ) => p[ 0 ] === end || p[ p.length - 1 ] === end );
			if ( idx < 0 ) break;
			let p = pieces.splice( idx, 1 )[ 0 ];
			if ( p[ 0 ] !== end ) p = p.reverse();
			ring = ring.concat( p.slice( 1 ) );

		}

		if ( ring[ 0 ] === ring[ ring.length - 1 ] && ring.length >= 4 ) rings.push( ring );

	}

	return rings;

}

const num = ( v: string | undefined ) => {

	if ( v === undefined || v === null ) return NaN;
	const m = String( v ).replace( ',', '.' ).match( /-?\d+(\.\d+)?/ );
	return m ? parseFloat( m[ 0 ] ) : NaN;

};

// Детерминированный «рандом» по id
const hash = ( n: number ) => {

	let x = ( n * 2654435761 ) >>> 0;
	x ^= x >>> 15; x = Math.imul( x, 2246822519 ) >>> 0; x ^= x >>> 13;
	return ( x >>> 0 ) / 4294967296;

};

const STYLE = { panel: 0, brick: 1, plaster: 2, glass: 3, industrial: 4, house: 5 };
const PALETTE = [
	[ 0xe8e4da, 0xdcd6c8, 0xe9e2cf, 0xd4d8dc, 0xefe9dc, 0xcfc6b4, 0xe3dfe6 ],
	[ 0xb5654a, 0xa85a42, 0xc07a5a, 0xd8cdb2, 0xc9b48f, 0xb9876a ],
	[ 0xe6d3a3, 0xe8c9b0, 0xd7c4a8, 0xc9d3c0, 0xe0b89a, 0xf0e6c8, 0xd9dde3 ],
	[ 0x9fb3c4, 0x8ea4b8, 0xb0c0cc, 0x8fa9a8 ],
	[ 0xb8b8b0, 0xa8aaa6, 0xc4bfb2, 0x9ea3a8, 0xb5ada0 ],
	[ 0xc9a777, 0xb58e5f, 0xd2c3a3, 0xa87e5a, 0xc4b6a0 ],
];
const NAMED_COLORS: Record<string, number> = { white: 0xf0f0f0, gray: 0x9a9a9a, grey: 0x9a9a9a, red: 0xb04a3a, brown: 0x8a5a3a, yellow: 0xe8d38a, beige: 0xe0d2b0, blue: 0x7f9fc0, green: 0x8fae8a, orange: 0xd89050, pink: 0xe0b0b0, black: 0x404040, silver: 0xc0c4c8, maroon: 0x803030 };

function parseColor( v: string | undefined ) {

	if ( ! v ) return null;
	v = v.trim().toLowerCase();
	if ( v.startsWith( '#' ) ) {

		let h = v.slice( 1 );
		if ( h.length === 3 ) h = h.split( '' ).map( ( c ) => c + c ).join( '' );
		const n = parseInt( h, 16 );
		return Number.isFinite( n ) ? n : null;

	}

	return NAMED_COLORS[ v ] ?? null;

}

function defaultLevels( type: string, area: number ) {

	switch ( type ) {

		case 'house': case 'detached': case 'semidetached_house': case 'bungalow': case 'cabin': case 'farm': return 2;
		case 'garage': case 'garages': case 'shed': case 'kiosk': case 'carport': case 'hut': case 'toilets': case 'service':
		case 'transformer_tower': case 'guardhouse': case 'container': return 1;
		case 'apartments': case 'residential': case 'dormitory': case 'hotel': return 5;
		case 'university': case 'college': return 4;
		case 'school': return 3;
		case 'kindergarten': case 'retail': case 'supermarket': return 2;
		case 'hospital': return 5;
		case 'office': case 'commercial': case 'public': case 'civic': case 'government': return 4;
		case 'industrial': case 'warehouse': return 2;
		case 'church': case 'cathedral': return 3;
		default:
			if ( area < 60 ) return 1;
			if ( area < 250 ) return 2;
			if ( area < 800 ) return 4;
			return 5;

	}

}

function pickStyle( tags: Tags, levels: number, area: number, h: number ) {

	const mat = ( tags[ 'building:material' ] || tags[ 'building:facade:material' ] || '' ).toLowerCase();
	if ( mat.includes( 'brick' ) ) return STYLE.brick;
	if ( mat.includes( 'glass' ) ) return STYLE.glass;
	if ( mat.includes( 'wood' ) ) return STYLE.house;
	if ( mat.includes( 'plaster' ) ) return STYLE.plaster;
	if ( mat.includes( 'metal' ) ) return STYLE.industrial;
	if ( mat.includes( 'concrete' ) || mat.includes( 'panel' ) ) return STYLE.panel;

	const t = tags.building || tags[ 'building:part' ];
	switch ( t ) {

		case 'apartments': case 'residential': case 'dormitory':
			return h < 0.6 ? STYLE.panel : h < 0.85 ? STYLE.brick : STYLE.plaster;
		case 'house': case 'detached': case 'semidetached_house': case 'bungalow': case 'cabin': case 'hut':
			return STYLE.house;
		case 'university': case 'college': case 'school': case 'hospital': case 'public': case 'civic': case 'government': case 'kindergarten':
			return h < 0.5 ? STYLE.panel : h < 0.8 ? STYLE.plaster : STYLE.brick;
		case 'office': case 'commercial': case 'retail': case 'supermarket': case 'mall': case 'hotel':
			return h < 0.5 ? STYLE.glass : STYLE.plaster;
		case 'industrial': case 'warehouse': case 'garages': case 'garage': case 'service': case 'shed':
		case 'transformer_tower': case 'carport': case 'container':
			return STYLE.industrial;
		case 'church': case 'cathedral': case 'chapel':
			return STYLE.plaster;
		default:
			if ( levels >= 5 ) return h < 0.6 ? STYLE.panel : STYLE.brick;
			if ( levels <= 1 && area < 400 ) return STYLE.industrial;
			return h < 0.5 ? STYLE.plaster : STYLE.brick;

	}

}

// ---------- main ----------
const elements = BBOX || N_TILES > 16 ? await loadOverpass() : await loadOSM();
const heightAtLatLon = await loadDEM();

const nodes = new Map<number, OsmNode>(), ways = new Map<number, OsmWay>(), rels: OsmRelation[] = [];
for ( const e of elements ) {

	if ( e.type === 'node' ) nodes.set( e.id, e );
	else if ( e.type === 'way' ) ways.set( e.id, e );
	else if ( e.type === 'relation' ) rels.push( e );

}

const nodeXZ = new Map<number, XZ>();
for ( const n of nodes.values() ) nodeXZ.set( n.id, toLocal( n.lat, n.lon ) );

const toRing = ( ids: number[] ) => {

	const r: XZ[] = [];
	for ( const id of ids ) {

		const p = nodeXZ.get( id );
		if ( ! p ) return null;
		r.push( p );

	}

	if ( r.length && r[ 0 ] === r[ r.length - 1 ] ) r.pop();
	return r.length >= 3 ? r : null;

};

// Полигоны (way + multipolygon)
const polys: Poly[] = [];
for ( const w of ways.values() ) {

	if ( ! w.tags || w.nodes[ 0 ] !== w.nodes[ w.nodes.length - 1 ] ) continue;
	const outer = toRing( w.nodes );
	if ( outer ) polys.push( { id: w.id, tags: w.tags, outer, holes: [] } );

}

for ( const r of rels ) {

	if ( ! r.tags || r.tags.type !== 'multipolygon' ) continue;
	const outerWays: number[][] = [], innerWays: number[][] = [];
	for ( const m of r.members ) {

		if ( m.type !== 'way' ) continue;
		const w = ways.get( m.ref );
		if ( ! w ) continue;
		( m.role === 'inner' ? innerWays : outerWays ).push( w.nodes );

	}

	const outers = assembleRings( outerWays ).map( toRing ).filter( Boolean ) as XZ[][];
	const inners = assembleRings( innerWays ).map( toRing ).filter( Boolean ) as XZ[][];
	for ( const outer of outers ) {

		const holes = inners.filter( ( h ) => pointInRing( ...centroid( h ), outer ) );
		polys.push( { id: r.id + 1e10, tags: r.tags, outer, holes } );

	}

}

// Здания
const isBuilding = ( t: Tags ) => ( t.building && t.building !== 'no' ) || ( t[ 'building:part' ] && t[ 'building:part' ] !== 'no' );
const bPolys = polys.filter( ( p ) => isBuilding( p.tags ) );
const parts = bPolys.filter( ( p ) => p.tags[ 'building:part' ] && p.tags[ 'building:part' ] !== 'no' );
const partCentroids = parts.map( ( p ) => centroid( p.outer ) );

// Подпись здания: имя или «оператор, адрес» (у многих корпусов в OSM нет имён, но есть operator и адрес)
const displayName = ( t: Tags ) => {

	if ( t.name ) return t.name;
	const street = ( t[ 'addr:street' ] || '' ).replace( 'проспект', 'пр.' ).replace( 'улица', 'ул.' ).trim();
	const num = t[ 'addr:housenumber' ];
	if ( t.operator && num ) return `${t.operator}, ${street} ${num}`.replace( /\s+/g, ' ' );
	return undefined;

};

// --spawn-osm way/123456 — старт на крыше конкретного здания OSM
let spawnOsm: number | null = null, spawnFromOsm = - 1;
if ( typeof args[ 'spawn-osm' ] === 'string' ) {

	const [ type, id ] = args[ 'spawn-osm' ].split( '/' );
	spawnOsm = type === 'relation' ? Number( id ) + 1e10 : Number( id );

}

const buildings: WorldBuilding[] = [];
let skippedOutlines = 0;
for ( const p of bPolys ) {

	const t = p.tags;
	const isPart = !! ( t[ 'building:part' ] && t[ 'building:part' ] !== 'no' );
	if ( ! isPart && partCentroids.some( ( c ) => pointInPoly( c[ 0 ], c[ 1 ], p ) ) ) {

		skippedOutlines ++;
		continue; // контур, у которого есть части — рисуем части

	}

	const area = Math.abs( ringArea( p.outer ) );
	if ( area < 4 ) continue;
	const type = t.building && t.building !== 'yes' ? t.building : t[ 'building:part' ] || t.building;
	let levels = num( t[ 'building:levels' ] );
	const roofLevels = num( t[ 'roof:levels' ] ) || 0;
	let height = num( t.height );
	let minHeight = num( t.min_height );
	const minLevel = num( t[ 'building:min_level' ] );

	if ( ! Number.isFinite( height ) ) {

		if ( ! Number.isFinite( levels ) ) levels = defaultLevels( type, area );
		const floorH = type === 'industrial' || type === 'warehouse' ? 4.5 : 3;
		height = levels * floorH + roofLevels * 2.5 + ( levels > 0 ? 0.8 : 0 );

	}

	if ( ! Number.isFinite( levels ) || levels <= 0 ) levels = Math.max( 1, Math.round( height / 3 ) );
	if ( ! Number.isFinite( minHeight ) ) minHeight = Number.isFinite( minLevel ) ? minLevel * 3 : 0;
	if ( t.building === 'roof' || t[ 'building:part' ] === 'roof' ) {

		if ( height < 2.5 ) height = 4;
		if ( minHeight <= 0 ) minHeight = Math.max( 0, height - 0.6 );

	}

	if ( minHeight >= height - 0.2 ) minHeight = Math.max( 0, height - 0.5 );

	const h = hash( p.id );
	const style = pickStyle( t, levels, area, h );
	const color = parseColor( t[ 'building:colour' ] ) ?? PALETTE[ style ][ Math.floor( hash( p.id + 7 ) * PALETTE[ style ].length ) ];
	const r2 = ( v: number ) => Math.round( v * 100 ) / 100;
	const flat = ( ring: XZ[] ) => ring.flatMap( ( [ x, z ] ) => [ r2( x ), r2( z ) ] );
	const b: WorldBuilding = { o: flat( p.outer ), t: r2( height ), l: levels, s: style, c: color };
	if ( p.holes.length ) b.h = p.holes.map( flat );
	if ( minHeight > 0 ) b.b = r2( minHeight );
	const label = displayName( t );
	if ( label ) b.n = label;
	if ( spawnOsm && p.id === spawnOsm ) spawnFromOsm = buildings.length;
	buildings.push( b );

}

// Деревья
const trees: number[] = [];
const bGrid = new Map<string, Poly[]>(); // грубая сетка зданий для отсечения деревьев
const CELL = 50;
bPolys.forEach( ( p ) => {

	const xs = p.outer.map( ( q ) => q[ 0 ] ), zs = p.outer.map( ( q ) => q[ 1 ] );
	for ( let gx = Math.floor( Math.min( ...xs ) / CELL ); gx <= Math.floor( Math.max( ...xs ) / CELL ); gx ++ )
		for ( let gz = Math.floor( Math.min( ...zs ) / CELL ); gz <= Math.floor( Math.max( ...zs ) / CELL ); gz ++ ) {

			const k = gx + ',' + gz;
			if ( ! bGrid.has( k ) ) bGrid.set( k, [] );
			bGrid.get( k )!.push( p );

		}

} );
const inBuilding = ( x: number, z: number ) => ( bGrid.get( Math.floor( x / CELL ) + ',' + Math.floor( z / CELL ) ) || [] ).some( ( p ) => pointInPoly( x, z, p ) );
const inBounds = ( x: number, z: number ) => x > minX && x < maxX && z > minZ && z < maxZ && x > boxMinX && x < boxMaxX && z > boxMinZ && z < boxMaxZ;
const MAX_TREES = Math.round( 15000 * Math.max( 1, N_TILES / 16 ) );
let seed = 1;
const rnd = () => ( seed = ( seed * 16807 ) % 2147483647 ) / 2147483647;
const addTree = ( x: number, z: number ) => {

	if ( ! inBounds( x, z ) || inBuilding( x, z ) ) return;
	trees.push( Math.round( x * 10 ) / 10, Math.round( z * 10 ) / 10, Math.round( ( 0.7 + rnd() * 0.6 ) * 100 ) / 100 );

};

for ( const p of polys ) {

	const t = p.tags;
	let spacing = 0;
	if ( t.natural === 'wood' || t.landuse === 'forest' ) spacing = 7;
	else if ( t.natural === 'scrub' ) spacing = 11;
	else if ( t.leisure === 'park' || t.leisure === 'garden' || t.landuse === 'recreation_ground' ) spacing = 16;
	if ( ! spacing ) continue;
	const xs = p.outer.map( ( q ) => q[ 0 ] ), zs = p.outer.map( ( q ) => q[ 1 ] );
	for ( let x = Math.min( ...xs ); x < Math.max( ...xs ); x += spacing )
		for ( let z = Math.min( ...zs ); z < Math.max( ...zs ); z += spacing ) {

			const jx = x + ( rnd() - 0.5 ) * spacing * 0.8, jz = z + ( rnd() - 0.5 ) * spacing * 0.8;
			if ( pointInPoly( jx, jz, p ) ) addTree( jx, jz );

		}

}

for ( const n of nodes.values() ) if ( n.tags && n.tags.natural === 'tree' ) addTree( ...nodeXZ.get( n.id )! );
for ( const w of ways.values() ) {

	if ( ! w.tags || w.tags.natural !== 'tree_row' ) continue;
	const r = w.nodes.map( ( id ) => nodeXZ.get( id ) ).filter( Boolean ) as XZ[];
	for ( let i = 0; i + 1 < r.length; i ++ ) {

		const [ ax, az ] = r[ i ], [ bx, bz ] = r[ i + 1 ];
		const L = Math.hypot( bx - ax, bz - az );
		for ( let s = 0; s < L; s += 7 ) addTree( ax + ( ( bx - ax ) * s ) / L, az + ( ( bz - az ) * s ) / L );

	}

}

const treeCandidates = trees.length / 3;
if ( treeCandidates > MAX_TREES ) {

	const keep = MAX_TREES / treeCandidates;
	const all = trees.splice( 0 );
	for ( let i = 0; i < all.length; i += 3 ) if ( rnd() < keep ) trees.push( all[ i ], all[ i + 1 ], all[ i + 2 ] );
	console.log( `Деревьев набралось ${treeCandidates}, оставлено равномерно ${trees.length / 3} (предел ${MAX_TREES})` );

}

// Дороги: ленты по рельефу (рисует src/world/roads.ts). k: 0 — магистраль, 1 — улица, 2 — проезд,
// 3 — тротуар/дорожка, 4 — трамвайные пути. m: разметка (0 нет, 1 прерывистая ось, 2 двойная сплошная, 3 полосы одностороннего)
const ROAD_KIND: Record<string, number> = {
	motorway: 0, trunk: 0, primary: 0, secondary: 0, tertiary: 0,
	motorway_link: 0, trunk_link: 0, primary_link: 0, secondary_link: 0, tertiary_link: 0,
	residential: 1, unclassified: 1, living_street: 1, road: 1,
	service: 2, track: 2,
	pedestrian: 3, footway: 3, path: 3, cycleway: 3, steps: 3, bridleway: 3,
};
const ROAD_WIDTH: Record<string, number> = {
	motorway: 16, trunk: 14, primary: 12, secondary: 10, tertiary: 8,
	residential: 6, unclassified: 6, living_street: 5, road: 6, service: 4, track: 3,
	pedestrian: 4, footway: 2, path: 1.5, cycleway: 2, steps: 2, bridleway: 2,
};
const roads: WorldRoad[] = [];
const roadNodeUse = new Map<number, number>();
const crossingByNode = new Map<number, { x: number; z: number; a: number; w: number }>(); // узел перехода → одна «зебра» (узел бывает в двух кусках дороги)
for ( const w of ways.values() ) {

	const t = w.tags;
	if ( ! t ) continue;
	let kind: number, width: number;
	if ( t.railway === 'tram' ) {

		kind = 4;
		width = 2.6;

	} else {

		const hw = t.highway;
		if ( ! hw || ROAD_KIND[ hw ] === undefined || t.area === 'yes' ) continue;
		kind = ROAD_KIND[ hw ];
		width = ROAD_WIDTH[ hw ] ?? ( hw.endsWith( '_link' ) ? 6 : 4 );
		if ( t.service === 'driveway' ) width = 3;
		if ( t.service === 'parking_aisle' ) width = 4.5;
		const lanes = num( t.lanes );
		if ( lanes && kind <= 1 ) width = Math.max( width * 0.6, lanes * 3.3 + ( kind === 0 ? 1 : 0 ) );

	}

	if ( t.tunnel === 'yes' || t.location === 'underground' || num( t.layer ) < 0 ) continue;
	const wt = num( t.width );
	if ( wt && wt >= 1 && wt <= 40 ) width = wt;

	// режем на куски внутри границ карты
	let run: XZ[] = [], runIds: number[] = [];
	const flush = () => {

		if ( run.length >= 2 ) {

			const lanes = num( t.lanes ) || ( kind === 0 ? 2 : 0 );
			const oneway = t.oneway === 'yes' || t.junction === 'roundabout';
			let m = 0;
			if ( kind === 0 ) m = oneway ? ( lanes >= 2 ? 3 : 0 ) : lanes >= 4 ? 2 : 1;
			roads.push( { p: run.flat().map( ( v ) => Math.round( v * 10 ) / 10 ), w: Math.round( width * 10 ) / 10, k: kind, m, l: lanes } );
			if ( kind <= 2 ) for ( const id of runIds ) roadNodeUse.set( id, ( roadNodeUse.get( id ) || 0 ) + 1 );
			// переходы-«зебры» на магистралях и улицах
			if ( kind <= 1 ) runIds.forEach( ( id, i ) => {

				const n = nodes.get( id );
				if ( n?.tags?.highway !== 'crossing' || n.tags.crossing === 'unmarked' ) return;
				const a = run[ Math.max( 0, i - 1 ) ], b = run[ Math.min( run.length - 1, i + 1 ) ];
				const prev = crossingByNode.get( id );
				if ( prev && prev.w >= width ) return;
				crossingByNode.set( id, { x: run[ i ][ 0 ], z: run[ i ][ 1 ], a: Math.atan2( b[ 1 ] - a[ 1 ], b[ 0 ] - a[ 0 ] ), w: width } );

			} );

		}

		run = [];
		runIds = [];

	};

	for ( const id of w.nodes ) {

		const p = nodeXZ.get( id );
		if ( p && p[ 0 ] > minX && p[ 0 ] < maxX && p[ 1 ] > minZ && p[ 1 ] < maxZ ) {

			run.push( p );
			runIds.push( id );

		} else flush();

	}

	flush();

}

// «Зебры»: по одной на узел; если две почти в одном месте — оставляем более широкую
const crossings: number[] = [];
const cList = [ ...crossingByNode.values() ].sort( ( a, b ) => b.w - a.w );
const kept: typeof cList = [];
for ( const c of cList ) {

	if ( kept.some( ( k ) => Math.hypot( k.x - c.x, k.z - c.z ) < Math.max( 4, ( k.w + c.w ) * 0.25 ) ) ) continue;
	kept.push( c );
	crossings.push( Math.round( c.x * 10 ) / 10, Math.round( c.z * 10 ) / 10, Math.round( c.a * 1000 ) / 1000, Math.round( c.w * 10 ) / 10 );

}

// Перекрёстки: узлы, общие для двух и более дорог, — там не рисуем разметку
const junctions: number[] = [];
for ( const [ id, c ] of roadNodeUse ) if ( c >= 2 ) {

	const p = nodeXZ.get( id )!;
	junctions.push( Math.round( p[ 0 ] * 10 ) / 10, Math.round( p[ 1 ] * 10 ) / 10 );

}

// Заборы и стены: t 0 — забор, 1 — стена, 2 — живая изгородь, 3 — отбойник, 4 — подпорная стенка.
// g — индексы вершин с калитками/воротами (там проём)
const BARRIER: Record<string, number> = { fence: 0, wall: 1, city_wall: 1, hedge: 2, guard_rail: 3, retaining_wall: 4, handrail: 3 };
const GATE: Record<string, number> = { gate: 3.5, wicket_gate: 1.2, swing_gate: 3.5, sliding_gate: 4, lift_gate: 3.5, entrance: 1.5, turnstile: 1.2, kissing_gate: 1.2 };
const barriers: WorldBarrier[] = [];
for ( const w of ways.values() ) {

	const t = w.tags;
	if ( ! t || BARRIER[ t.barrier ] === undefined ) continue;
	let run: XZ[] = [], gates: number[] = [];
	const flush = () => {

		if ( run.length >= 2 ) {

			const b: WorldBarrier = { p: run.flat().map( ( v ) => Math.round( v * 10 ) / 10 ), t: BARRIER[ t.barrier ] };
			const h = num( t.height );
			if ( h > 0.3 && h < 8 ) b.h = h;
			if ( gates.length ) b.g = gates;
			barriers.push( b );

		}

		run = [];
		gates = [];

	};

	for ( const id of w.nodes ) {

		const p = nodeXZ.get( id );
		if ( p && p[ 0 ] > minX && p[ 0 ] < maxX && p[ 1 ] > minZ && p[ 1 ] < maxZ ) {

			const gw = GATE[ nodes.get( id )?.tags?.barrier as string ];
			if ( gw ) gates.push( run.length, gw );
			run.push( p );

		} else flush();

	}

	flush();

}

// Покрытие земли: k 0 — газон/парк, 1 — спортплощадка, 2 — парковка, 3 — детская площадка, 4 — лес (подлесок), 5 — вода
const areaKind = ( t: Tags ) => {

	if ( t.amenity === 'parking' && t.parking !== 'underground' && t.parking !== 'multi-storey' ) return 2;
	if ( t.leisure === 'pitch' ) return 1;
	if ( t.leisure === 'playground' ) return 3;
	if ( t.natural === 'water' ) return 5;
	if ( t.natural === 'wood' || t.landuse === 'forest' ) return 4;
	if ( t.landuse === 'grass' || t.landuse === 'meadow' || t.landuse === 'village_green' || t.natural === 'grassland' ||
		t.leisure === 'park' || t.leisure === 'garden' || t.landuse === 'recreation_ground' || t.surface === 'grass' ) return 0;
	return - 1;

};
const ringFlat = ( r: XZ[] ) => r.flat().map( ( v ) => Math.round( v * 10 ) / 10 );
const areas: WorldArea[] = [];
for ( const p of polys ) {

	if ( isBuilding( p.tags ) ) continue;
	const k = areaKind( p.tags );
	if ( k < 0 ) continue;
	if ( ! p.outer.some( ( [ x, z ] ) => x > minX && x < maxX && z > minZ && z < maxZ ) ) continue;
	const a: WorldArea = { o: ringFlat( p.outer ), k };
	if ( p.holes.length ) a.h = p.holes.map( ringFlat );
	if ( k === 1 && /tartan|clay/.test( p.tags.surface || '' ) ) a.s = 1; // красное покрытие
	areas.push( a );

}

// Рельеф
const heights = new Float64Array( TERRAIN_RES * TERRAIN_RES );
const step = SIZE / ( TERRAIN_RES - 1 );
for ( let j = 0; j < TERRAIN_RES; j ++ ) for ( let i = 0; i < TERRAIN_RES; i ++ ) {

	const x = minX + i * step, z = minZ + j * step;
	const lon = ( ( x / SCALE + MX0 ) / R ) / D2R;
	const lat = ( 2 * Math.atan( Math.exp( ( - z / SCALE + MY0 ) / R ) ) - Math.PI / 2 ) / D2R;
	heights[ j * TERRAIN_RES + i ] = heightAtLatLon( lat, lon );

}

// Сглаживание: в городе SRTM «видит» крыши и кроны — убираем мелкие бугры
const blur = ( src: Float64Array ) => {

	const dst = new Float64Array( src.length );
	for ( let j = 0; j < TERRAIN_RES; j ++ ) for ( let i = 0; i < TERRAIN_RES; i ++ ) {

		let s = 0, c = 0;
		for ( let dj = - 1; dj <= 1; dj ++ ) for ( let di = - 1; di <= 1; di ++ ) {

			const ii = i + di, jj = j + dj;
			if ( ii < 0 || jj < 0 || ii >= TERRAIN_RES || jj >= TERRAIN_RES ) continue;
			s += src[ jj * TERRAIN_RES + ii ]; c ++;

		}

		dst[ j * TERRAIN_RES + i ] = s / c;

	}

	return dst;

};

let hs = heights;
for ( let k = 0; k < 3; k ++ ) hs = blur( hs );
const ci = Math.round( ( 0 - minX ) / step ), cj = Math.round( ( 0 - minZ ) / step );
const h0 = hs[ cj * TERRAIN_RES + ci ];
const terrain = Array.from( hs, ( v ) => Math.round( ( v - h0 ) * 10 ) / 10 );
const tmin = Math.min( ...terrain ), tmax = Math.max( ...terrain );

// Точка старта: крыша здания по имени (--spawn-name) или здания в центре карты
let spawnBuilding = - 1;
let spawnXZ: XZ = [ 0, 0 ];
const ringOf = ( b: WorldBuilding ) => {

	const ring: XZ[] = [];
	for ( let k = 0; k < b.o.length; k += 2 ) ring.push( [ b.o[ k ], b.o[ k + 1 ] ] );
	return ring;

};

if ( spawnFromOsm >= 0 ) {

	spawnBuilding = spawnFromOsm;
	const ring = ringOf( buildings[ spawnBuilding ] );
	const c = centroid( ring );
	spawnXZ = pointInRing( c[ 0 ], c[ 1 ], ring ) ? c : ring[ 0 ];

} else if ( typeof args[ 'spawn-name' ] === 'string' ) {

	spawnBuilding = buildings.findIndex( ( b ) => b.n === args[ 'spawn-name' ] );
	if ( spawnBuilding >= 0 ) {

		const ring = ringOf( buildings[ spawnBuilding ] );
		const c = centroid( ring );
		spawnXZ = pointInRing( c[ 0 ], c[ 1 ], ring ) ? c : ring[ 0 ];

	} else console.warn( `Здание «${args[ 'spawn-name' ]}» не найдено, старт в центре` );

}

if ( SPAWN_AT ) {

	const [ sx, sz ] = toLocal( SPAWN_AT[ 0 ], SPAWN_AT[ 1 ] );
	if ( ! ( sx > minX + 10 && sx < maxX - 10 && sz > minZ + 10 && sz < maxZ - 10 ) ) throw new Error( `--spawn ${SPAWN_AT.join( ',' )} вне карты` );
	spawnXZ = [ sx, sz ];
	buildings.forEach( ( b, i ) => {

		if ( pointInRing( sx, sz, ringOf( b ) ) && ( spawnBuilding < 0 || b.t > buildings[ spawnBuilding ].t ) ) spawnBuilding = i;

	} );

} else if ( spawnBuilding < 0 ) buildings.forEach( ( b, i ) => {

	if ( spawnBuilding < 0 && pointInRing( 0, 0, ringOf( b ) ) ) spawnBuilding = i;

} );

// ---------- Пакет .flymap ----------
const world = { buildings, roads, junctions, crossings, barriers, areas, trees };
const terrainBytes = Buffer.from( Float32Array.from( terrain ).buffer );
const sb = spawnBuilding >= 0 ? buildings[ spawnBuilding ] : null;
const manifest: Manifest & { imagery: ImagerySource[] } = {
	format: 'flymap',
	version: 1,
	id: NAME,
	title: typeof args.title === 'string' ? args.title : NAME,
	description: `OpenStreetMap + рельеф, ${( SIZE / 1000 ).toFixed( 1 )} × ${( SIZE / 1000 ).toFixed( 1 )} км`,
	created: new Date().toISOString(),
	generator: 'skystreet scripts/build-osm-map.ts',
	origin: { lat: LAT0, lon: LON0, elevation: Math.round( h0 * 10 ) / 10 },
	frame: 'mercator-local',
	bounds: { minX, minZ, size: SIZE },
	spawn: { x: Math.round( spawnXZ[ 0 ] * 100 ) / 100, z: Math.round( spawnXZ[ 1 ] * 100 ) / 100, building: spawnBuilding, yaw: 0, ...( sb?.n ? { name: sb.n } : {} ) },
	world: { path: 'world.json' },
	terrain: { path: 'terrain.f32', res: TERRAIN_RES, encoding: 'f32le' },
	imagery: [],
	attribution: 'Здания, дороги, заборы, газоны и деревья © участники OpenStreetMap (ODbL) · Рельеф: Terrain Tiles (Mapzen/AWS, SRTM)',
	licenses: [
		{ data: 'OpenStreetMap', license: 'ODbL-1.0', url: 'https://www.openstreetmap.org/copyright' },
		{ data: 'Terrain Tiles', license: 'см. источники', url: 'https://github.com/tilezen/joerd/blob/master/docs/attribution.md' },
	],
};
const files = new Map<string, PackageFile>( [ [ 'world.json', JSON.stringify( world ) ], [ 'terrain.f32', terrainBytes ] ] );

// Спутник по ссылке (запасной, если есть свои снимки): подложка z17, у камеры — сколько отдаёт сервер
if ( ! args[ 'no-remote' ] ) {

	const custom = typeof args[ 'remote-url' ] === 'string';
	const entry = await remoteEntry( manifest, {
		url: custom ? args[ 'remote-url' ] as string : ESRI.url,
		zoom: Math.min( Z_IMG, overviewZoom( manifest ) ),
		maxzoom: ( args[ 'remote-maxzoom' ] ?? 'auto' ) as string,
		attribution: typeof args[ 'remote-attribution' ] === 'string' ? args[ 'remote-attribution' ] : custom ? '' : ESRI.attribution,
	} );
	manifest.imagery.push( entry );
	console.log( `Спутник по ссылке: подложка z${entry.zoom}, у камеры z${entry.maxzoom ?? entry.zoom} (${frameMpp( entry.maxzoom ?? entry.zoom )} м/пикс)` );

}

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
function frameMpp( z: number ) {

	return ( ( 2 * Math.PI * R ) / 2 ** z / 256 * SCALE ).toFixed( 2 );

}

writePackage( file, manifest, files );

const withLevels = bPolys.filter( ( p ) => p.tags[ 'building:levels' ] || p.tags.height ).length;
console.log( `Здания: ${buildings.length} (этажность из OSM у ${withLevels} из ${bPolys.length}, контуров заменено частями: ${skippedOutlines})` );
console.log( `Деревья: ${trees.length / 3}` );
console.log( `Заборы и стены: ${barriers.length}, участки покрытия: ${areas.length} (газоны ${areas.filter( ( a ) => a.k === 0 ).length}, площадки ${areas.filter( ( a ) => a.k === 1 || a.k === 3 ).length}, парковки ${areas.filter( ( a ) => a.k === 2 ).length}, лес ${areas.filter( ( a ) => a.k === 4 ).length})` );
console.log( `Дороги: ${roads.length} (магистрали ${roads.filter( ( r ) => r.k === 0 ).length}, улицы ${roads.filter( ( r ) => r.k === 1 ).length}, проезды ${roads.filter( ( r ) => r.k === 2 ).length}, дорожки ${roads.filter( ( r ) => r.k === 3 ).length}, трамвай ${roads.filter( ( r ) => r.k === 4 ).length}), перекрёстков ${junctions.length / 2}, зебр ${crossings.length / 4}` );
console.log( `Рельеф: ${tmin.toFixed( 1 )}…${tmax.toFixed( 1 )} м относительно центра (центр ≈ ${h0.toFixed( 0 )} м над уровнем моря)` );
console.log( `Старт: ${spawnBuilding >= 0 ? 'крыша «' + ( buildings[ spawnBuilding ].n || 'здание #' + spawnBuilding ) + '», ' + buildings[ spawnBuilding ].t + ' м' : 'на земле'}` );
console.log( `→ ${path.relative( ROOT, file )} (${( fs.statSync( file ).size / 1024 ).toFixed( 0 )} КБ)` );
