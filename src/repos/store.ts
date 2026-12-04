import {
	REPO_BRANCH,
	REPO_MANIFEST,
	parseGitHubRepo,
	repoFileUrl,
	repoManifestUrl,
	validateRepoManifest,
	type RepoItem,
	type RepoManifest,
} from './format.ts';

export interface SavedRepo {
	slug: string;
	added: number;
	manifest?: RepoManifest;
	fetchedAt?: number;
	error?: string;
}

const STORAGE_KEY = 'flyvr.repos';

export function loadRepos(): SavedRepo[] {

	try {

		const raw = localStorage.getItem( STORAGE_KEY );
		if ( ! raw ) return [];
		const parsed = JSON.parse( raw );
		if ( ! Array.isArray( parsed ) ) return [];
		const out: SavedRepo[] = [];
		for ( const item of parsed ) {

			if ( ! item || typeof item !== 'object' || Array.isArray( item ) ) continue;
			const r = item as Record<string, unknown>;
			if ( typeof r.slug !== 'string' || typeof r.added !== 'number' || ! Number.isFinite( r.added ) ) continue;
			const parsedRepo = parseGitHubRepo( r.slug );
			if ( ! parsedRepo ) continue;
			const hasValidManifest = r.manifest !== undefined && validateRepoManifest( r.manifest ).errors.length === 0;
			out.push( {
				slug: parsedRepo.slug,
				added: r.added,
				...( hasValidManifest ? { manifest: r.manifest as RepoManifest } : {} ),
				...( typeof r.fetchedAt === 'number' && Number.isFinite( r.fetchedAt ) ? { fetchedAt: r.fetchedAt } : {} ),
				...( typeof r.error === 'string' ? { error: r.error } : {} ),
			} );

		}

		return out;

	} catch {

		return [];

	}

}

export function saveRepos( list: SavedRepo[] ): void {

	try {

		localStorage.setItem( STORAGE_KEY, JSON.stringify( list ) );

	} catch { /* приватный режим или переполненное хранилище */ }

}

export async function fetchRepoManifest( slug: string ): Promise<RepoManifest> {

	const res = await fetch( repoManifestUrl( slug ), { cache: 'no-store' } );
	if ( res.status === 404 ) {

		throw new Error( `Каталог не найден (404): в репозитории ${slug} нужна ветка ${REPO_BRANCH} с файлом ${REPO_MANIFEST}` );

	}

	if ( ! res.ok ) {

		throw new Error( `Не удалось загрузить каталог ${slug}: ${res.status} ${res.statusText}` );

	}

	let data: unknown;
	try {

		data = await res.json();

	} catch {

		throw new Error( `Файл ${REPO_MANIFEST} в ${slug} повреждён или не является JSON` );

	}

	const { errors } = validateRepoManifest( data );
	if ( errors.length ) {

		throw new Error( `Неверный ${REPO_MANIFEST} в ${slug}: ${errors.join( '; ' )}` );

	}

	return data as RepoManifest;

}

export async function addRepo( input: string ): Promise<SavedRepo> {

	const parsed = parseGitHubRepo( input );
	if ( ! parsed ) {

		throw new Error( 'Укажи репозиторий GitHub в виде username/repo или ссылки https://github.com/username/repo' );

	}

	const manifest = await fetchRepoManifest( parsed.slug );
	const list = loadRepos();
	const idx = list.findIndex( ( r ) => r.slug.toLowerCase() === parsed.slug.toLowerCase() );
	const now = Date.now();
	const entry: SavedRepo = {
		slug: parsed.slug,
		added: idx >= 0 ? list[ idx ].added : now,
		manifest,
		fetchedAt: now,
	};

	if ( idx >= 0 ) list[ idx ] = entry;
	else list.push( entry );

	saveRepos( list );
	return entry;

}

export async function refreshRepo( slug: string ): Promise<SavedRepo> {

	const list = loadRepos();
	const slugKey = slug.toLowerCase();
	const idx = list.findIndex( ( r ) => r.slug.toLowerCase() === slugKey );
	if ( idx < 0 ) throw new Error( `Репозиторий ${slug} не подключён` );

	const initial = list[ idx ];
	try {

		const manifest = await fetchRepoManifest( initial.slug );
		const latest = loadRepos();
		const latestIdx = latest.findIndex( ( r ) => r.slug.toLowerCase() === slugKey );
		const current = latestIdx >= 0 ? latest[ latestIdx ] : initial;
		const updated: SavedRepo = {
			slug: current.slug,
			added: current.added,
			manifest,
			fetchedAt: Date.now(),
		};
		if ( latestIdx >= 0 ) {

			latest[ latestIdx ] = updated;
			saveRepos( latest );

		}

		return updated;

	} catch ( e ) {

		const latest = loadRepos();
		const latestIdx = latest.findIndex( ( r ) => r.slug.toLowerCase() === slugKey );
		const current = latestIdx >= 0 ? latest[ latestIdx ] : initial;
		const updated: SavedRepo = {
			...current,
			fetchedAt: Date.now(),
			error: ( e as Error ).message,
		};
		if ( latestIdx >= 0 ) {

			latest[ latestIdx ] = updated;
			saveRepos( latest );

		}

		return updated;

	}

}

export function removeRepo( slug: string ): SavedRepo[] {

	const next = loadRepos().filter( ( r ) => r.slug.toLowerCase() !== slug.toLowerCase() );
	saveRepos( next );
	return next;

}

export async function sha256Hex( blob: Blob ): Promise<string> {

	const subtle = globalThis.crypto?.subtle;
	if ( ! subtle ) throw new Error( 'crypto.subtle недоступен для проверки SHA-256' );
	const digest = await subtle.digest( 'SHA-256', await blob.arrayBuffer() );
	return Array.from( new Uint8Array( digest ), ( b ) => b.toString( 16 ).padStart( 2, '0' ) ).join( '' );

}

export async function downloadRepoItem( slug: string, item: RepoItem, onProgress?: ( f: number ) => void ): Promise<Blob> {

	const url = repoFileUrl( slug, item.file );
	const res = await fetch( url, { cache: 'no-store' } );
	if ( res.status === 404 ) {

		throw new Error( `Файл ${item.file} не найден в репозитории ${slug} (404)` );

	}

	if ( ! res.ok ) {

		throw new Error( `Не удалось скачать ${item.file}: ${res.status} ${res.statusText}` );

	}

	const total = Number( res.headers.get( 'content-length' ) ) || item.size || 0;
	let blob: Blob;
	if ( ! res.body || ! total ) {

		blob = await res.blob();

	} else {

		const reader = res.body.getReader();
		const parts: Uint8Array<ArrayBuffer>[] = [];
		let got = 0;
		for ( ;; ) {

			const { done, value } = await reader.read();
			if ( done ) break;
			parts.push( value );
			got += value.length;
			onProgress?.( Math.min( 1, got / total ) );

		}

		blob = new Blob( parts, { type: 'application/zip' } );

	}

	const actual = await sha256Hex( blob );
	if ( actual !== item.sha256 ) {

		throw new Error( `Контрольная сумма файла «${item.title}» не совпадает (ожидалась ${item.sha256.slice( 0, 8 )}…, получена ${actual.slice( 0, 8 )}…)` );

	}

	return blob;

}
