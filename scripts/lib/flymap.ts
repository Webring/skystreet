// Общие для скриптов операции с пакетами .flymap: собрать из папки, разобрать в папку,
// найти XYZ-тайлы спутника в папке и выбрать те, что задевают карту.
import fs from 'node:fs';
import path from 'node:path';
import { ZipWriter } from './zip.ts';
import { readZipIndex, entryBytes, type ZipIndex } from '../../src/world/flymap/zip.ts';
import { MANIFEST, validateManifest, makeFrame, type Manifest, type Origin, type RemoteSource, type TileScheme } from '../../src/world/flymap/format.ts';

export { validateManifest, makeFrame };

const fillUrl = ( t: string, z: number, x: number, y: number ) => t.replace( '{z}', `${z}` ).replace( '{x}', `${x}` ).replace( '{y}', `${y}` );

// Уровень, на котором вся карта ≤ maxPx пикселей (подложка)
export function overviewZoom( manifest: Pick<Manifest, 'origin' | 'bounds'>, maxPx = 4096, tilePx = 256 ) {

	const frame = makeFrame( manifest.origin );
	let z = 0;
	while ( z < 22 && ( manifest.bounds.size / frame.tileSize( z + 1 ) ) * tilePx <= maxPx * 1.02 ) z ++;
	return z;

}

// До какого уровня сервер отдаёт настоящие снимки над центром карты. Выше обычно заглушка
// («Map data not yet available» у Esri) или 404: сравниваем с тайлом z22, который заведомо заглушка.
export async function probeMaxZoom( url: string, origin: Origin, { from = 17, to = 21 } = {} ) {

	const get = async ( z: number ) => {

		const n = 2 ** z, lat = origin.lat * Math.PI / 180;
		const x = Math.floor( ( ( origin.lon + 180 ) / 360 ) * n ), y = Math.floor( ( ( 1 - Math.asinh( Math.tan( lat ) ) / Math.PI ) / 2 ) * n );
		try {

			const res = await fetch( fillUrl( url, z, x, y ), { signal: AbortSignal.timeout( 20000 ) } );
			return res.ok ? Buffer.from( await res.arrayBuffer() ) : null;

		} catch ( e ) {

			return null;

		}

	};

	const stub = await get( 22 );
	let best = from;
	for ( let z = from + 1; z <= to; z ++ ) {

		const b = await get( z );
		if ( ! b || b.length < 200 || ( stub && ( b.equals( stub ) || ( b.length === stub.length && b.length < 6000 ) ) ) ) break;
		best = z;

	}

	return best;

}

// Источник спутника по ссылке для манифеста: подложка — обзорный уровень, у камеры — maxzoom ('auto' — проверить сервер)
export async function remoteEntry(
	manifest: Pick<Manifest, 'origin' | 'bounds'>,
	{ url, attribution = '', zoom, maxzoom = 'auto', tileSize = 256 }: { url: string; attribution?: string; zoom?: number; maxzoom?: number | string; tileSize?: number },
) {

	const z = zoom ?? overviewZoom( manifest );
	let mz = maxzoom === 'auto' ? await probeMaxZoom( url, manifest.origin, { from: z } ) : + maxzoom;
	if ( ! Number.isInteger( mz ) || mz < z ) mz = z;
	const e: RemoteSource = { type: 'remote', url, zoom: z };
	if ( mz > z ) e.maxzoom = mz;
	if ( tileSize !== 256 ) e.tileSize = tileSize;
	if ( attribution ) e.attribution = attribution;
	return e;

}

// Пакет с диска: { manifest, index, blob, read(name) }
export async function readPackage( file: string ): Promise<{ manifest: Manifest; index: ZipIndex; blob: Blob; read: ( name: string ) => Promise<Buffer> }> {

	const blob = await fs.openAsBlob( file );
	const index = await readZipIndex( blob );
	if ( ! index.has( MANIFEST ) ) throw new Error( `${file}: нет manifest.json` );
	const read = async ( name: string ) => Buffer.from( await entryBytes( blob, index.get( name )! ) );
	const manifest = JSON.parse( ( await read( MANIFEST ) ).toString( 'utf8' ) );
	return { manifest, index, blob, read };

}

// Записать пакет: files — Map имя → Buffer или { file: путь на диске }. manifest.json идёт первым.
export type PackageFile = Buffer | string | { file: string };
export type PackageFiles = Map<string, PackageFile>;

export function writePackage( out: string, manifest: Manifest, files: PackageFiles ) {

	const { errors, warnings } = validateManifest( manifest, new Set( [ MANIFEST, ...files.keys() ] ) );
	if ( errors.length ) throw new Error( 'manifest не по формату:\n  ' + errors.join( '\n  ' ) );
	for ( const w of warnings ) console.warn( '⚠ ' + w );
	const tmp = out + '.part';
	const zip = new ZipWriter( tmp );
	zip.add( MANIFEST, JSON.stringify( manifest, null, '\t' ) );
	for ( const [ name, v ] of files ) {

		if ( Buffer.isBuffer( v ) || typeof v === 'string' ) zip.add( name, v );
		else zip.addFile( name, v.file );

	}

	const size = zip.close();
	fs.renameSync( tmp, out );
	return size;

}

// XYZ-тайлы в папке dir/{z}/{x}/{y}.{ext}, которые задевают квадрат карты.
// scheme 'tms' — y снизу (gdal2tiles); в пакет пишем всегда как xyz.
export interface TileFile { z: number; x: number; y: number; ext: string; file: string }

export function collectTiles( dir: string, manifest: Pick<Manifest, 'origin' | 'bounds'>, { scheme = 'xyz', minzoom = 0, maxzoom = 24 }: { scheme?: TileScheme; minzoom?: number; maxzoom?: number } = {} ) {

	const frame = makeFrame( manifest.origin );
	const b = manifest.bounds;
	const out: TileFile[] = [];
	const exts = new Set<string>();
	for ( const zName of fs.readdirSync( dir ) ) {

		const z = + zName;
		if ( ! /^\d+$/.test( zName ) || z < minzoom || z > maxzoom ) continue;
		const r = frame.tileRange( z, b.minX, b.minZ, b.minX + b.size, b.minZ + b.size );
		for ( const xName of fs.readdirSync( path.join( dir, zName ) ) ) {

			const x = + xName;
			if ( ! /^\d+$/.test( xName ) || x < r.x0 || x > r.x1 ) continue;
			for ( const f of fs.readdirSync( path.join( dir, zName, xName ) ) ) {

				const m = /^(\d+)\.(jpe?g|png|webp)$/i.exec( f );
				if ( ! m ) continue;
				const y = scheme === 'tms' ? 2 ** z - 1 - + m[ 1 ] : + m[ 1 ];
				if ( y < r.y0 || y > r.y1 ) continue;
				const ext = m[ 2 ].toLowerCase() === 'jpeg' ? 'jpg' : m[ 2 ].toLowerCase();
				exts.add( ext );
				out.push( { z, x, y, ext, file: path.join( dir, zName, xName, f ) } );

			}

		}

	}

	return { tiles: out, exts: [ ...exts ] };

}

// Сводка по тайлам: уровни, сколько есть из нужных
export function tileStats( tiles: { z: number }[], manifest: Pick<Manifest, 'origin' | 'bounds'> ) {

	const frame = makeFrame( manifest.origin );
	const b = manifest.bounds;
	const by = new Map<number, number>();
	for ( const t of tiles ) by.set( t.z, ( by.get( t.z ) || 0 ) + 1 );
	return [ ...by.keys() ].sort( ( a, b2 ) => a - b2 ).map( ( z ) => {

		const r = frame.tileRange( z, b.minX, b.minZ, b.minX + b.size, b.minZ + b.size );
		const need = ( r.x1 - r.x0 + 1 ) * ( r.y1 - r.y0 + 1 );
		return { z, have: by.get( z )!, need, mpp: frame.metersPerPixel( z ), px: Math.round( b.size / frame.metersPerPixel( z ) ) };

	} );

}
