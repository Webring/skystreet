import { MANIFEST, validateManifest, makeFrame, tilePath } from './format.js';
import { readZipIndex, entryBlob, entryBytes } from './zip.js';

const td = new TextDecoder();
const MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', json: 'application/json' };
const mimeOf = ( p ) => MIME[ p.slice( p.lastIndexOf( '.' ) + 1 ).toLowerCase() ] || '';

// Открыть пакет .flymap (Blob/File). Проверяет manifest.json и наличие файлов, на которые он ссылается.
// Возвращает { manifest, frame, size, warnings, has, blob, bytes, text, json, tile }.
export async function openFlymap( blob ) {

	const index = await readZipIndex( blob );
	const en = index.get( MANIFEST );
	if ( ! en ) throw new Error( 'в архиве нет manifest.json — это не карта .flymap' );
	let manifest;
	try {

		manifest = JSON.parse( td.decode( await entryBytes( blob, en ) ) );

	} catch ( e ) {

		throw new Error( 'manifest.json — не JSON: ' + e.message );

	}

	const { errors, warnings } = validateManifest( manifest, new Set( index.keys() ) );
	if ( errors.length ) throw new Error( 'карта не по формату: ' + errors.join( '; ' ) );

	const get = ( path ) => {

		const e = index.get( path );
		if ( ! e ) throw new Error( `в карте нет файла ${path}` );
		return e;

	};

	const pkg = {
		manifest,
		frame: makeFrame( manifest.origin ),
		size: blob.size,
		warnings,
		files: index,
		has: ( path ) => index.has( path ),
		blob: ( path ) => entryBlob( blob, get( path ), mimeOf( path ) ),
		bytes: ( path ) => entryBytes( blob, get( path ) ),
		text: async ( path ) => td.decode( await entryBytes( blob, get( path ) ) ),
		json: async ( path ) => JSON.parse( await pkg.text( path ) ),
		// Тайл спутника из источника imagery типа 'tiles' — Blob или null, если такого нет
		tile( source, z, x, y ) {

			const p = tilePath( source.path, z, x, y, source.scheme );
			const e = index.get( p );
			return e ? entryBlob( blob, e, mimeOf( p ) ) : Promise.resolve( null );

		},
	};
	return pkg;

}
