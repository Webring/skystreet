import { openFlymap } from './package.js';

// Установленные карты хранятся в IndexedDB этого браузера (на Quest — в памяти шлема): сам файл .flymap
// целиком (Blob) и краткие сведения для списка. Карта читается прямо из сохранённого Blob, без распаковки.

const DB = 'flyvr', STORE = 'maps'; // имя базы со времён старого названия: не меняем, иначе пропадут установленные карты
let dbp = null;

function db() {

	dbp ??= new Promise( ( resolve, reject ) => {

		const req = indexedDB.open( DB, 1 );
		req.onupgradeneeded = () => req.result.createObjectStore( STORE, { keyPath: 'id' } );
		req.onsuccess = () => resolve( req.result );
		req.onerror = () => reject( req.error );

	} );
	return dbp;

}

async function tx( mode, fn ) {

	const d = await db();
	return new Promise( ( resolve, reject ) => {

		const t = d.transaction( STORE, mode );
		const req = fn( t.objectStore( STORE ) );
		t.oncomplete = () => resolve( req?.result );
		t.onerror = t.onabort = () => reject( t.error || new Error( 'IndexedDB: транзакция не прошла' ) );

	} );

}

const summary = ( r ) => ( { id: r.id, title: r.title, description: r.description, size: r.size, added: r.added, version: r.version } );

export async function listMaps() {

	try {

		const all = await tx( 'readonly', ( s ) => s.getAll() );
		return ( all || [] ).map( summary ).sort( ( a, b ) => a.title.localeCompare( b.title, 'ru' ) );

	} catch ( e ) {

		console.warn( 'Список карт недоступен', e );
		return [];

	}

}

export async function getMap( id ) {

	return tx( 'readonly', ( s ) => s.get( id ) );

}

export async function deleteMap( id ) {

	await tx( 'readwrite', ( s ) => s.delete( id ) );

}

// Проверить и сохранить пакет. Карта с тем же id заменяется. Возвращает manifest.
export async function installMap( blob ) {

	const pkg = await openFlymap( blob );
	const m = pkg.manifest;
	// сохраняем ровно этот файл (File → Blob, чтобы не зависеть от выбранного файла на диске)
	const copy = blob instanceof File ? new Blob( [ blob ], { type: 'application/zip' } ) : blob;
	try {

		await tx( 'readwrite', ( s ) => s.put( { id: m.id, title: m.title, description: m.description || '', size: blob.size, added: Date.now(), version: m.version, blob: copy } ) );

	} catch ( e ) {

		throw new Error( `не хватает места в браузере для ${( blob.size / 1048576 ).toFixed( 0 )} МБ: ${e.message}` );

	}

	navigator.storage?.persist?.().catch( () => {} ); // чтобы браузер не стёр карты при нехватке места
	return m;

}

// Скачать .flymap по ссылке (с прогрессом) — для шлема удобнее, чем выбор файла
export async function downloadMap( url, onProgress ) {

	const res = await fetch( url );
	if ( ! res.ok ) throw new Error( `${res.status} ${res.statusText} — ${url}` );
	const total = + res.headers.get( 'content-length' ) || 0;
	if ( ! res.body || ! total ) return res.blob();
	const reader = res.body.getReader();
	const parts = [];
	let got = 0;
	for ( ;; ) {

		const { done, value } = await reader.read();
		if ( done ) break;
		parts.push( value );
		got += value.length;
		onProgress?.( got / total );

	}

	return new Blob( parts, { type: 'application/zip' } );

}

export async function storageInfo() {

	try {

		const e = await navigator.storage.estimate();
		return { used: e.usage || 0, quota: e.quota || 0 };

	} catch ( e ) {

		return null;

	}

}
