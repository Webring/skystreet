// Сборка и чтение пакетов модов .flymod в Bun
import fs from 'node:fs';
import path from 'node:path';
import { ZipWriter } from './zip.ts';
import { readZipIndex, entryBytes, type ZipIndex } from '../../src/world/flymap/zip.ts';
import { MANIFEST, validateModManifest, type ModManifest } from '../../src/mods/format.ts';

export async function readModPackage( file: string ): Promise<{ manifest: ModManifest; index: ZipIndex; blob: Blob; read: ( name: string ) => Promise<Buffer> }> {

	const blob = await fs.openAsBlob( file );
	const index = await readZipIndex( blob );
	if ( ! index.has( MANIFEST ) ) throw new Error( `${file}: нет manifest.json` );
	const read = async ( name: string ) => Buffer.from( await entryBytes( blob, index.get( name )! ) );
	const manifest = JSON.parse( ( await read( MANIFEST ) ).toString( 'utf8' ) );
	return { manifest, index, blob, read };

}

export function packModDir( dir: string, out: string ) {

	const manifestPath = path.join( dir, MANIFEST );
	if ( ! fs.existsSync( manifestPath ) ) throw new Error( `в ${dir} нет manifest.json` );
	const manifest = JSON.parse( fs.readFileSync( manifestPath, 'utf8' ) ) as ModManifest;
	const files = new Map<string, string>();
	const walk = ( d: string ) => {

		for ( const f of fs.readdirSync( d, { withFileTypes: true } ) ) {

			if ( f.name.startsWith( '.' ) ) continue;
			const full = path.join( d, f.name );
			const rel = path.relative( dir, full ).split( path.sep ).join( '/' );
			if ( f.isDirectory() ) walk( full );
			else if ( rel !== MANIFEST ) files.set( rel, full );

		}

	};

	walk( dir );
	const { errors, warnings } = validateModManifest( manifest, new Set( [ MANIFEST, ...files.keys() ] ) );
	if ( errors.length ) throw new Error( 'manifest не по формату:\n  ' + errors.join( '\n  ' ) );
	for ( const w of warnings ) console.warn( '⚠ ' + w );

	fs.mkdirSync( path.dirname( path.resolve( out ) ), { recursive: true } );
	const tmp = out + '.part';
	const zip = new ZipWriter( tmp );
	zip.add( MANIFEST, JSON.stringify( manifest, null, '\t' ) );
	const sorted = [ ...files.entries() ].sort( ( [ a ], [ b ] ) => ( a < b ? - 1 : a > b ? 1 : 0 ) );
	for ( const [ name, full ] of sorted ) zip.addFile( name, full );
	const size = zip.close();
	fs.renameSync( tmp, out );
	return { size, count: files.size + 1, manifest };

}
