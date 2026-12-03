#!/usr/bin/env bun
// Работа с пакетами карт .flymap (формат: docs/flymap.md)
//
//   bun scripts/flymap.ts info <карта.flymap>                 — что внутри: карта, слои, спутник по уровням
//   bun scripts/flymap.ts optimize <карта.flymap> [--out <файл>] — перекодировать карту в v2 (world.bin + terrain.q16)
//   bun scripts/flymap.ts unpack <карта.flymap> <папка>       — разобрать в папку (manifest.json, world.json/bin, …)
//   bun scripts/flymap.ts pack <папка> <карта.flymap>         — собрать из папки обратно (после правок руками)
//   bun scripts/flymap.ts add-imagery <карта.flymap> <папка тайлов> [флаги]
//        вложить свои спутниковые XYZ-тайлы {z}/{x}/{y}.jpg (SAS.Planet, QGIS «Generate XYZ tiles», gdal2tiles…).
//        --scheme tms       тайлы gdal2tiles (ось y снизу)
//        --attribution "…"  чьи снимки (покажется в игре)
//        --minzoom N --maxzoom N   какие уровни брать
//        --out <файл>       записать в другой файл (по умолчанию — заменить исходный)
//        Подложка на всю карту берётся с уровня, где карта ≤ 4096 пикс; у камеры — самый подробный уровень.
//   bun scripts/flymap.ts remove-imagery <карта.flymap>       — убрать вложенные снимки (останется источник по ссылке)
//   bun scripts/flymap.ts set-remote <карта.flymap> [флаги]   — спутник по ссылке (грузится в игре из сети, в файл не кладётся)
//        --url esri | <https-шаблон с {z} {x} {y}>   по умолчанию Esri World Imagery
//        --maxzoom N | auto  подробный уровень у камеры (auto — проверить, до какого сервер отдаёт снимки)
//        --zoom N            уровень подложки (по умолчанию — где вся карта ≤ 4096 пикс)
//        --tile 512          тайлы 512 пикс (Mapbox @2x, MapTiler 512) · --attribution "…" · --none — убрать
import fs from 'node:fs';
import path from 'node:path';
import { readPackage, writePackage, collectTiles, tileStats, validateManifest, makeFrame, remoteEntry, type PackageFiles } from './lib/flymap.ts';
import { ESRI } from '../src/world/imagery.ts';
import { decodeTerrainQ16, decodeWorld, encodeTerrainQ16, encodeWorld } from '../src/world/flymap/binary.ts';
import { tilePath, type Manifest, type RemoteSource, type TilesSource, type WorldData } from '../src/world/flymap/format.ts';

const [ cmd, ...rest ] = process.argv.slice( 2 );
const pos = rest.filter( ( a, i ) => ! a.startsWith( '--' ) && ! rest[ i - 1 ]?.startsWith( '--' ) );
// --имя значение; флаг без значения — true
function flag( name: string ): string | true | undefined;
function flag<T>( name: string, def: T ): string | true | T;
function flag( name: string, def?: unknown ) {

	const i = rest.indexOf( '--' + name );
	return i >= 0 ? rest[ i + 1 ] ?? true : def;

}

const mb = ( n: number ) => n > 1048576 ? `${( n / 1048576 ).toFixed( 1 )} МБ` : `${( n / 1024 ).toFixed( 0 )} КБ`;

async function info( file: string ) {

	const { manifest: m, index } = await readPackage( file );
	const { errors, warnings } = validateManifest( m, new Set( index.keys() ) );
	const frame = makeFrame( m.origin );
	console.log( `${m.title}  (id: ${m.id}, формат ${m.format} v${m.version}, ${mb( fs.statSync( file ).size )})` );
	if ( m.description ) console.log( m.description );
	console.log( `Центр ${m.origin.lat}, ${m.origin.lon}, ${m.origin.elevation ?? 0} м · квадрат ${( m.bounds.size / 1000 ).toFixed( 2 )} км` );
	const [ la0, lo0 ] = frame.toLatLon( m.bounds.minX, m.bounds.minZ + m.bounds.size );
	const [ la1, lo1 ] = frame.toLatLon( m.bounds.minX + m.bounds.size, m.bounds.minZ );
	console.log( `Границы: ${la0.toFixed( 5 )},${lo0.toFixed( 5 )} – ${la1.toFixed( 5 )},${lo1.toFixed( 5 )}` );
	if ( m.spawn ) console.log( `Старт: x ${m.spawn.x}, z ${m.spawn.z}${m.spawn.name ? ' — ' + m.spawn.name : ''}` );
	console.log( `Мир: ${m.world.path} (${m.world.encoding || 'json'})` );
	if ( m.terrain ) console.log( `Рельеф: ${m.terrain.res}×${m.terrain.res}, шаг ${( m.bounds.size / ( m.terrain.res - 1 ) ).toFixed( 1 )} м (${m.terrain.encoding || 'f32le'})` );
	const byDir = new Map<string, { n: number; size: number; csize: number }>();
	for ( const e of index.values() ) {

		const top = e.name.includes( '/' ) ? e.name.split( '/' )[ 0 ] + '/' : e.name;
		const s = byDir.get( top ) || { n: 0, size: 0, csize: 0 };
		s.n ++;
		s.size += e.size;
		s.csize += e.csize;
		byDir.set( top, s );

	}

	console.log( 'Файлы:' );
	for ( const [ k, s ] of byDir ) console.log( `  ${k.padEnd( 16 )} ${String( s.n ).padStart( 6 )} шт.  ${mb( s.csize ).padStart( 9 )} (без сжатия ${mb( s.size )})` );
	for ( const [ i, im ] of ( m.imagery || [] ).entries() ) {

		if ( im.type === 'remote' ) {

			const mz = im.maxzoom ?? im.zoom;
			console.log( `Спутник ${i + 1}: по ссылке — ${im.url.replace( /^https:\/\/([^/]+).*/, '$1' )}, подложка z${im.zoom}, у камеры z${mz} (${frame.metersPerPixel( mz, im.tileSize || 256 ).toFixed( 2 )} м/пикс)${im.attribution ? ' · ' + im.attribution : ''}` );
			continue;

		}

		console.log( `Спутник ${i + 1}: в пакете, z${im.minzoom}–${im.maxzoom}${im.attribution ? ' · ' + im.attribution : ''}` );
		const tiles: { z: number }[] = [];
		for ( let z = im.minzoom; z <= im.maxzoom; z ++ ) {

			const r = frame.tileRange( z, m.bounds.minX, m.bounds.minZ, m.bounds.minX + m.bounds.size, m.bounds.minZ + m.bounds.size );
			for ( let y = r.y0; y <= r.y1; y ++ ) for ( let x = r.x0; x <= r.x1; x ++ ) if ( index.has( tilePath( im.path, z, x, y, im.scheme ) ) ) tiles.push( { z } );

		}

		for ( const st of tileStats( tiles, m ) ) console.log( `  z${st.z}: ${st.have}/${st.need} тайлов, ${st.mpp.toFixed( 2 )} м/пикс, вся карта ${st.px} пикс` );

	}

	for ( const w of warnings ) console.log( '⚠ ' + w );
	for ( const e of errors ) console.log( '✖ ' + e );
	if ( errors.length ) process.exitCode = 1;

}

async function unpack( file: string, dir: string ) {

	const { index, read } = await readPackage( file );
	for ( const name of index.keys() ) {

		const out = path.join( dir, name );
		if ( ! out.startsWith( path.resolve( dir ) ) && ! path.resolve( out ).startsWith( path.resolve( dir ) ) ) throw new Error( `плохой путь ${name}` );
		fs.mkdirSync( path.dirname( out ), { recursive: true } );
		fs.writeFileSync( out, await read( name ) );

	}

	console.log( `${index.size} файлов → ${dir}` );

}

function pack( dir: string, file: string ) {

	const manifest = JSON.parse( fs.readFileSync( path.join( dir, 'manifest.json' ), 'utf8' ) );
	const files: PackageFiles = new Map();
	const walk = ( d: string ) => {

		for ( const f of fs.readdirSync( d, { withFileTypes: true } ) ) {

			const full = path.join( d, f.name );
			const rel = path.relative( dir, full ).split( path.sep ).join( '/' );
			if ( f.isDirectory() ) walk( full );
			else if ( rel !== 'manifest.json' && ! f.name.startsWith( '.' ) ) files.set( rel, { file: full } );

		}

	};

	walk( dir );
	const size = writePackage( file, manifest, files );
	console.log( `${files.size + 1} файлов → ${file} (${mb( size )})` );

}

// Переписать пакет: оставить нужные файлы, добавить новые
async function rewrite( file: string, out: string, edit: ( m: Manifest, keep: Map<string, null> ) => PackageFiles ) {

	const pkg = await readPackage( file );
	const manifest = structuredClone( pkg.manifest );
	const keep = new Map<string, null>();
	for ( const name of pkg.index.keys() ) if ( name !== 'manifest.json' ) keep.set( name, null );
	const extra = edit( manifest, keep );
	const files: PackageFiles = new Map();
	for ( const name of keep.keys() ) files.set( name, await pkg.read( name ) );
	for ( const [ k, v ] of extra ) files.set( k, v );
	const tmp = out === file ? file + '.new' : out;
	const size = writePackage( tmp, manifest, files );
	if ( tmp !== out ) fs.renameSync( tmp, out );
	return size;

}

async function addImagery( file: string, dir: string ) {

	const out = flag( 'out', file ) as string;
	const scheme = flag( 'scheme', 'xyz' ) === 'tms' ? 'tms' : 'xyz';
	const minzoom = + flag( 'minzoom', 0 ), maxzoom = + flag( 'maxzoom', 24 );
	const size = await rewrite( file, out, ( m, keep ) => {

		const { tiles, exts } = collectTiles( dir, m, { scheme, minzoom, maxzoom } );
		if ( ! tiles.length ) throw new Error( `в ${dir} нет тайлов {z}/{x}/{y} над этой картой (проверь --scheme и что тайлы в EPSG:3857)` );
		if ( exts.length > 1 ) throw new Error( `тайлы разных форматов: ${exts.join( ', ' )} — нужен один` );
		// старые вложенные снимки — убираем
		for ( const name of [ ...keep.keys() ] ) if ( name.startsWith( 'imagery/' ) ) keep.delete( name );
		m.imagery = ( m.imagery || [] ).filter( ( im ) => im.type !== 'tiles' );
		const zs = tiles.map( ( t ) => t.z );
		const entry: TilesSource = { type: 'tiles', path: `imagery/{z}/{x}/{y}.${exts[ 0 ]}`, minzoom: Math.min( ...zs ), maxzoom: Math.max( ...zs ), tileSize: 256 };
		const att = flag( 'attribution' );
		if ( typeof att === 'string' ) entry.attribution = att;
		m.imagery.unshift( entry );
		const stats = tileStats( tiles, m );
		for ( const st of stats ) console.log( `z${st.z}: ${st.have}/${st.need} тайлов, ${st.mpp.toFixed( 2 )} м/пикс` );
		const overview = stats.find( ( st ) => st.px <= 4096 * 1.02 );
		if ( ! overview ) console.warn( `⚠ нет обзорного уровня (вся карта ≤ 4096 пикс, это z${stats[ 0 ].z - Math.ceil( Math.log2( stats[ 0 ].px / 4096 ) )} или ниже): подложка соберётся с подробного — долго. Добавь уровни пониже.` );
		const added: PackageFiles = new Map();
		for ( const t of tiles ) added.set( `imagery/${t.z}/${t.x}/${t.y}.${exts[ 0 ]}`, fs.readFileSync( t.file ) );
		return added;

	} );
	console.log( `→ ${out} (${mb( size )})` );

}

async function setRemote( file: string ) {

	const out = flag( 'out', file ) as string;
	let entry: RemoteSource | null = null;
	if ( ! flag( 'none' ) ) {

		const { manifest } = await readPackage( file );
		const u = flag( 'url', 'esri' );
		const esri = u === 'esri';
		const url = esri ? ESRI.url : u;
		if ( typeof url !== 'string' || ! /^https:\/\//.test( url ) || ! /\{z\}/.test( url ) ) throw new Error( '--url — esri или https-шаблон с {z} {x} {y}' );
		const att = flag( 'attribution' );
		const mz = flag( 'maxzoom', 'auto' );
		entry = await remoteEntry( manifest, {
			url,
			zoom: flag( 'zoom' ) !== undefined ? + flag( 'zoom' )! : undefined,
			maxzoom: mz === 'auto' ? 'auto' : + mz,
			tileSize: + flag( 'tile', 256 ),
			attribution: typeof att === 'string' ? att : esri ? ESRI.attribution : '',
		} );
		console.log( `Подложка z${entry.zoom}, у камеры z${entry.maxzoom ?? entry.zoom}` );
		if ( /[?&](key|access_token|token)=/i.test( url ) ) console.warn( '⚠ в ссылке ключ доступа — он окажется внутри файла карты, не раздавай её' );

	}

	const size = await rewrite( file, out, ( m ) => {

		m.imagery = ( m.imagery || [] ).filter( ( im ) => im.type !== 'remote' );
		if ( entry ) m.imagery.push( entry ); // свои снимки (tiles) остаются первыми
		if ( ! m.imagery.length ) delete m.imagery;
		return new Map();

	} );
	console.log( `→ ${out} (${mb( size )})` );

}

async function removeImagery( file: string ) {

	const size = await rewrite( file, flag( 'out', file ) as string, ( m, keep ) => {

		for ( const name of [ ...keep.keys() ] ) if ( name.startsWith( 'imagery/' ) ) keep.delete( name );
		m.imagery = ( m.imagery || [] ).filter( ( im ) => im.type !== 'tiles' );
		return new Map();

	} );
	console.log( `→ ${flag( 'out', file )} (${mb( size )})` );

}

async function optimize( file: string ) {

	const out = flag( 'out', file ) as string;
	const oldPkgSize = fs.statSync( file ).size;
	const pkg = await readPackage( file );
	const m = structuredClone( pkg.manifest );
	const oldWorldPath = m.world.path;
	const oldTerrainPath = m.terrain?.path;
	const oldWorldEntry = pkg.index.get( oldWorldPath );
	const oldTerrainEntry = oldTerrainPath ? pkg.index.get( oldTerrainPath ) : undefined;

	let worldData: WorldData;
	let proceduralTrees = false;
	const rawWorld = await pkg.read( oldWorldPath );
	if ( m.world.encoding === 'bin' ) {

		const dec = decodeWorld( rawWorld );
		worldData = dec.data;
		proceduralTrees = dec.proceduralTrees;

	} else {

		worldData = JSON.parse( rawWorld.toString( 'utf8' ) ) as WorldData;

	}

	const spawnBuilding = m.spawn?.building;
	const encodedWorld = encodeWorld( worldData, { proceduralTrees, computedJunctions: true, spawnBuilding } );
	if ( m.spawn && spawnBuilding !== undefined && spawnBuilding >= 0 && encodedWorld.spawnBuilding !== undefined ) {

		m.spawn.building = encodedWorld.spawnBuilding;

	}

	const files: PackageFiles = new Map();
	for ( const name of pkg.index.keys() ) {

		if ( name === 'manifest.json' || name === oldWorldPath || name === oldTerrainPath ) continue;
		files.set( name, await pkg.read( name ) );

	}

	m.version = 2;
	m.world = { path: 'world.bin', encoding: 'bin' };
	files.set( 'world.bin', Buffer.from( encodedWorld.bytes ) );

	if ( m.terrain ) {

		const rawTerrain = await pkg.read( m.terrain.path );
		const res = m.terrain.res;
		let heights: Float32Array;
		if ( m.terrain.encoding === 'q16d' ) {

			heights = decodeTerrainQ16( rawTerrain, res );

		} else {

			if ( rawTerrain.byteLength !== res * res * 4 ) throw new Error( `${m.terrain.path}: ${rawTerrain.byteLength} байт, а для сетки ${res}×${res} нужно ${res * res * 4}` );
			heights = new Float32Array( rawTerrain.buffer, rawTerrain.byteOffset, res * res );

		}

		const q16 = Buffer.from( encodeTerrainQ16( heights, res ) );
		m.terrain = { path: 'terrain.q16', res, encoding: 'q16d' };
		files.set( 'terrain.q16', q16 );

	}

	const tmp = out === file ? file + '.new' : out;
	const newPkgSize = writePackage( tmp, m, files );
	if ( tmp !== out ) fs.renameSync( tmp, out );

	const newPkg = await readPackage( out );
	const newWorldEntry = newPkg.index.get( 'world.bin' )!;
	const newTerrainEntry = m.terrain ? newPkg.index.get( 'terrain.q16' ) : undefined;
	const pct = ( a: number, b: number ) => `${( ( 1 - b / a ) * 100 ).toFixed( 1 )}%`;

	console.log( `Оптимизация → ${out} (v${pkg.manifest.version} → v2)` );
	if ( oldWorldEntry ) console.log( `  Мир:    ${oldWorldPath} ${mb( oldWorldEntry.csize )} (raw ${mb( oldWorldEntry.size )}) → world.bin ${mb( newWorldEntry.csize )} (raw ${mb( newWorldEntry.size )})  [-${pct( oldWorldEntry.csize, newWorldEntry.csize )}]` );
	if ( oldTerrainEntry && newTerrainEntry ) console.log( `  Рельеф: ${oldTerrainPath} ${mb( oldTerrainEntry.csize )} (raw ${mb( oldTerrainEntry.size )}) → terrain.q16 ${mb( newTerrainEntry.csize )} (raw ${mb( newTerrainEntry.size )})  [-${pct( oldTerrainEntry.csize, newTerrainEntry.csize )}]` );
	console.log( `  Пакет:  ${mb( oldPkgSize )} → ${mb( newPkgSize )}  [-${pct( oldPkgSize, newPkgSize )}]` );

}

try {

	if ( cmd === 'info' && pos[ 0 ] ) await info( pos[ 0 ] );
	else if ( cmd === 'optimize' && pos[ 0 ] ) await optimize( pos[ 0 ] );
	else if ( cmd === 'unpack' && pos[ 1 ] ) await unpack( pos[ 0 ], pos[ 1 ] );
	else if ( cmd === 'pack' && pos[ 1 ] ) pack( pos[ 0 ], pos[ 1 ] );
	else if ( cmd === 'add-imagery' && pos[ 1 ] ) await addImagery( pos[ 0 ], pos[ 1 ] );
	else if ( cmd === 'remove-imagery' && pos[ 0 ] ) await removeImagery( pos[ 0 ] );
	else if ( cmd === 'set-remote' && pos[ 0 ] ) await setRemote( pos[ 0 ] );
	else {

		const lines = fs.readFileSync( new URL( import.meta.url ), 'utf8' ).split( '\n' ).slice( 1 );
		console.log( lines.slice( 0, lines.findIndex( ( l ) => ! l.startsWith( '//' ) ) ).map( ( l ) => l.replace( /^\/\/ ?/, '' ) ).join( '\n' ) );
		process.exitCode = cmd ? 1 : 0;

	}

} catch ( e ) {

	console.error( '✖ ' + ( e as Error ).message );
	process.exitCode = 1;

}
