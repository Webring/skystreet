import { openFlymod } from './package.ts';
import type { ModManifest } from './format.ts';

// Запись в базе: архив .flymod целиком и метаданные для списка
export interface StoredMod {
	id: string;
	title: string;
	description: string;
	author: string;
	modVersion: string;
	size: number;
	added: number;
	version: number;
	enabled: boolean;
	sha256?: string;
	sourceRepo?: string;
	blob: Blob;
}
export type ModSummary = Omit<StoredMod, 'blob'>;

// Отдельная база IndexedDB для модов (не трогаем 'flyvr' из src/world/flymap/store.ts)
const DB = 'skystreet-mods', STORE = 'mods';
let dbp: Promise<IDBDatabase> | null = null;

function db() {

	if ( typeof indexedDB === 'undefined' ) return Promise.reject( new Error( 'IndexedDB недоступен' ) );
	dbp ??= new Promise<IDBDatabase>( ( resolve, reject ) => {

		const req = indexedDB.open( DB, 1 );
		req.onupgradeneeded = () => req.result.createObjectStore( STORE, { keyPath: 'id' } );
		req.onsuccess = () => resolve( req.result );
		req.onerror = () => reject( req.error );

	} );
	return dbp;

}

async function tx<T>( mode: IDBTransactionMode, fn: ( store: IDBObjectStore ) => IDBRequest<T> | undefined ) {

	const d = await db();
	return new Promise<T | undefined>( ( resolve, reject ) => {

		const t = d.transaction( STORE, mode );
		const req = fn( t.objectStore( STORE ) );
		t.oncomplete = () => resolve( req?.result );
		t.onerror = t.onabort = () => reject( t.error || new Error( 'IndexedDB: транзакция не прошла' ) );

	} );

}

const summary = ( r: StoredMod ): ModSummary => ( {
	id: r.id, title: r.title, description: r.description, author: r.author, modVersion: r.modVersion,
	size: r.size, added: r.added, version: r.version, enabled: r.enabled !== false,
	...( r.sha256 ? { sha256: r.sha256 } : {} ),
	...( r.sourceRepo ? { sourceRepo: r.sourceRepo } : {} ),
} );

export async function listMods(): Promise<ModSummary[]> {

	try {

		const all = await tx<StoredMod[]>( 'readonly', ( s ) => s.getAll() );
		return ( all || [] ).map( summary ).sort( ( a, b ) => a.title.localeCompare( b.title, 'ru' ) );

	} catch ( e ) {

		console.warn( 'Список модов недоступен', e );
		return [];

	}

}

export async function getMod( id: string ) {

	return tx<StoredMod>( 'readonly', ( s ) => s.get( id ) );

}

export async function deleteMod( id: string ) {

	await tx( 'readwrite', ( s ) => s.delete( id ) );

}

export async function setModEnabled( id: string, enabled: boolean ): Promise<boolean> {

	const rec = await getMod( id ).catch( () => undefined );
	if ( ! rec ) return false;
	await tx( 'readwrite', ( s ) => s.put( { ...rec, enabled } ) );
	return true;

}

// Проверить и установить мод .flymod. Мод с тем же id обновляется.
export async function installMod( blob: Blob, opts?: { enabled?: boolean; sha256?: string; sourceRepo?: string; expectedId?: string } ): Promise<ModManifest> {

	const pkg = await openFlymod( blob );
	const m = pkg.manifest;
	if ( opts?.expectedId !== undefined && m.id !== opts.expectedId ) {

		throw new Error( `id мода в архиве («${m.id}») не совпадает с каталогом («${opts.expectedId}»)` );

	}
	const existing = await getMod( m.id ).catch( () => undefined );
	const enabled = opts?.enabled ?? ( existing ? existing.enabled !== false : true );
	const copy = blob instanceof File ? new Blob( [ blob ], { type: 'application/zip' } ) : blob;
	const record: StoredMod = {
		id: m.id,
		title: m.title,
		description: m.description || '',
		author: m.author || '',
		modVersion: m.modVersion || '',
		size: blob.size,
		added: Date.now(),
		version: m.version,
		enabled,
		blob: copy,
	};
	if ( opts?.sha256 ) record.sha256 = opts.sha256;
	if ( opts?.sourceRepo ) record.sourceRepo = opts.sourceRepo;
	try {

		await tx( 'readwrite', ( s ) => s.put( record ) );

	} catch ( e ) {

		throw new Error( `не хватает места в браузере для ${( blob.size / 1048576 ).toFixed( 1 )} МБ: ${( e as Error ).message }` );

	}

	return m;

}

// Скачать .flymod по ссылке (с прогрессом)
export async function downloadMod( url: string, onProgress?: ( f: number ) => void ) {

	const res = await fetch( url );
	if ( ! res.ok ) throw new Error( `${res.status} ${res.statusText} — ${url}` );
	const total = Number( res.headers.get( 'content-length' ) ) || 0;
	if ( ! res.body || ! total ) return res.blob();
	const reader = res.body.getReader();
	const parts: Uint8Array<ArrayBuffer>[] = [];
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
