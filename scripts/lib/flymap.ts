// Общие для скриптов операции с пакетами .flymap: собрать из папки, разобрать в папку,
// найти XYZ-тайлы спутника в папке и выбрать те, что задевают карту.
import fs from 'node:fs';
import path from 'node:path';
import { ZipWriter } from './zip.ts';
import { readZipIndex, entryBytes, type ZipIndex } from '../../src/world/flymap/zip.ts';
import { MANIFEST, validateManifest, makeFrame, type Manifest, type TileScheme } from '../../src/world/flymap/format.ts';

export { validateManifest, makeFrame };
export { overviewZoom, probeMaxZoom, remoteEntry } from '../../src/world/flymap/remote.ts';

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
	const sorted = [ ...files.entries() ].sort( ( [ a ], [ b ] ) => ( a < b ? - 1 : a > b ? 1 : 0 ) );
	for ( const [ name, v ] of sorted ) {

		if ( Buffer.isBuffer( v ) || typeof v === 'string' ) zip.add( name, v );
		else zip.addFile( name, v.file );

	}

	const size = zip.close();
	fs.renameSync( tmp, out );
	return size;

}

export function packMapDir( dir: string, out: string ) {

	const manifestPath = path.join( dir, MANIFEST );
	if ( ! fs.existsSync( manifestPath ) ) throw new Error( `в ${dir} нет manifest.json` );
	const manifest = JSON.parse( fs.readFileSync( manifestPath, 'utf8' ) ) as Manifest;
	const files: PackageFiles = new Map();
	const walk = ( d: string ) => {

		for ( const f of fs.readdirSync( d, { withFileTypes: true } ) ) {

			if ( f.name.startsWith( '.' ) ) continue;
			const full = path.join( d, f.name );
			const rel = path.relative( dir, full ).split( path.sep ).join( '/' );
			if ( f.isDirectory() ) walk( full );
			else if ( f.isFile() && rel !== MANIFEST ) files.set( rel, { file: full } );

		}

	};

	walk( dir );
	fs.mkdirSync( path.dirname( path.resolve( out ) ), { recursive: true } );
	const size = writePackage( out, manifest, files );
	return { size, count: files.size + 1, manifest };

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
