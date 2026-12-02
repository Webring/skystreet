import { MANIFEST, validateModManifest, type ModManifest } from './format.ts';
import { readZipIndex, entryBlob, entryBytes } from '../world/flymap/zip.ts';

const td = new TextDecoder();
const MIME: Record<string, string> = {
	js: 'text/javascript', mjs: 'text/javascript', json: 'application/json',
	jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', svg: 'image/svg+xml',
	mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav', txt: 'text/plain',
};
const mimeOf = ( p: string ) => MIME[ p.slice( p.lastIndexOf( '.' ) + 1 ).toLowerCase() ] || '';

// Открыть пакет мода .flymod (Blob/File). Проверяет manifest.json и наличие entry-файла.
export async function openFlymod( blob: Blob ) {

	const index = await readZipIndex( blob );
	const en = index.get( MANIFEST );
	if ( ! en ) throw new Error( 'в архиве нет manifest.json — это не мод .flymod' );
	let manifest: ModManifest;
	try {

		manifest = JSON.parse( td.decode( await entryBytes( blob, en ) ) );

	} catch ( e ) {

		throw new Error( 'manifest.json — не JSON: ' + ( e as Error ).message );

	}

	const { errors, warnings } = validateModManifest( manifest, new Set( index.keys() ) );
	if ( errors.length ) throw new Error( 'мод не по формату: ' + errors.join( '; ' ) );

	const get = ( path: string ) => {

		const e = index.get( path );
		if ( ! e ) throw new Error( `в моде нет файла ${path}` );
		return e;

	};

	const pkg = {
		manifest,
		size: blob.size,
		warnings,
		files: index,
		has: ( path: string ) => index.has( path ),
		blob: ( path: string, mime?: string ) => entryBlob( blob, get( path ), mime ?? mimeOf( path ) ),
		bytes: ( path: string ) => entryBytes( blob, get( path ) ),
		text: async ( path: string ): Promise<string> => td.decode( await entryBytes( blob, get( path ) ) ),
		json: async <T = unknown>( path: string ): Promise<T> => JSON.parse( await pkg.text( path ) ),
		assetUrl: async ( path: string, mime?: string ): Promise<string> => URL.createObjectURL( await entryBlob( blob, get( path ), mime ?? mimeOf( path ) ) ),
	};
	return pkg;

}

export type Flymod = Awaited<ReturnType<typeof openFlymod>>;
