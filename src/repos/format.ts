// Формат каталога карт и модов на GitHub (ветка skystreet-repo, файл repo.json).
// Чистый TypeScript без зависимостей от Node/Bun: работает и в браузере, и в CLI-скриптах.

export const REPO_FORMAT = 'skystreet-repo';
export const REPO_VERSION = 1;
export const REPO_BRANCH = 'skystreet-repo';
export const REPO_MANIFEST = 'repo.json';

export type RepoItemType = 'map' | 'mod';

export interface RepoItem {
	type: RepoItemType;
	id: string;
	title: string;
	description?: string;
	author?: string;
	modVersion?: string;
	formatVersion?: number;
	size: number;
	sha256: string;
	file: string;
}

export interface RepoManifest {
	format: typeof REPO_FORMAT;
	version: number;
	title?: string;
	description?: string;
	generated?: string;
	items: RepoItem[];
}

const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const REPO_RE = /^[A-Za-z0-9._-]{1,100}$/;
const ID_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;

// Разбирает строку вида `username/repo` или `https://github.com/username/repo(.git)?/?`.
// Любые другие хосты, лишние сегменты пути, query и hash отклоняются (возвращается null).
export function parseGitHubRepo( input: string ): { owner: string; repo: string; slug: string } | null {

	const raw = input.trim();
	if ( ! raw ) return null;

	let owner = '';
	let repo = '';

	if ( /^https?:\/\//i.test( raw ) ) {

		let url: URL;
		try {

			url = new URL( raw );

		} catch {

			return null;

		}

		if ( url.hostname.toLowerCase() !== 'github.com' ) return null;
		if ( url.port || url.username || url.password || url.search || url.hash ) return null;

		const parts = url.pathname.replace( /^\/+/, '' ).replace( /\/+$/, '' ).split( '/' );
		if ( parts.length !== 2 ) return null;
		owner = parts[ 0 ];
		repo = parts[ 1 ].replace( /\.git$/i, '' );

	} else {

		if ( raw.includes( '://' ) || raw.includes( '?' ) || raw.includes( '#' ) ) return null;
		const parts = raw.split( '/' );
		if ( parts.length !== 2 ) return null;
		owner = parts[ 0 ];
		repo = parts[ 1 ];

	}

	if ( ! OWNER_RE.test( owner ) ) return null;
	if ( ! REPO_RE.test( repo ) || repo === '.' || repo === '..' ) return null;
	return { owner, repo, slug: `${owner}/${repo}` };

}

function encodeSlug( slug: string ) {

	const [ owner = '', repo = '' ] = slug.split( '/' );
	return `${encodeURIComponent( owner )}/${encodeURIComponent( repo )}`;

}

export function repoManifestUrl( slug: string ): string {

	return `https://raw.githubusercontent.com/${encodeSlug( slug )}/${encodeURIComponent( REPO_BRANCH )}/${REPO_MANIFEST}`;

}

export function repoFileUrl( slug: string, file: string ): string {

	const clean = file.replace( /^\/+/, '' ).split( '/' ).map( encodeURIComponent ).join( '/' );
	return `https://raw.githubusercontent.com/${encodeSlug( slug )}/${encodeURIComponent( REPO_BRANCH )}/${clean}`;

}

export function repoGitHubUrl( slug: string ): string {

	return `https://github.com/${encodeSlug( slug )}`;

}

const nonEmptyStr = ( v: unknown ): v is string => typeof v === 'string' && v.trim().length > 0;

function isSafeRelativePath( file: string ): boolean {

	if ( ! file || file.startsWith( '/' ) || file.includes( '..' ) || file.includes( '\\' ) || file.includes( '://' ) ) return false;
	const parts = file.split( '/' );
	return parts.every( ( seg ) => seg.length > 0 && seg !== '.' );

}

// Проверка repo.json. Каталог валиден, если errors пуст.
export function validateRepoManifest( raw: unknown ): { errors: string[]; warnings: string[] } {

	const errors: string[] = [];
	const warnings: string[] = [];
	const need = ( ok: unknown, msg: string ) => ok || errors.push( msg );

	if ( ! raw || typeof raw !== 'object' || Array.isArray( raw ) ) {

		return { errors: [ 'repo.json — не объект JSON' ], warnings };

	}

	const m = raw as Record<string, unknown>;
	need( m.format === REPO_FORMAT, `format должен быть "${REPO_FORMAT}"` );
	need( Number.isInteger( m.version ) && ( m.version as number ) >= 1, 'version — целое число ≥ 1' );
	if ( Number.isInteger( m.version ) && ( m.version as number ) > REPO_VERSION ) {

		errors.push( `каталог версии ${m.version}, а игра понимает до ${REPO_VERSION} — обнови игру` );

	}

	if ( m.title !== undefined && typeof m.title !== 'string' ) warnings.push( 'title должен быть строкой' );
	if ( m.description !== undefined && typeof m.description !== 'string' ) warnings.push( 'description должен быть строкой' );
	if ( m.generated !== undefined && typeof m.generated !== 'string' ) warnings.push( 'generated должен быть строкой' );

	if ( ! Array.isArray( m.items ) ) {

		errors.push( 'items — должен быть массивом пакетов' );
		return { errors, warnings };

	}

	const seen = new Set<string>();
	m.items.forEach( ( rawItem, idx ) => {

		const at = `items[${idx}]`;
		if ( ! rawItem || typeof rawItem !== 'object' || Array.isArray( rawItem ) ) {

			errors.push( `${at} — не объект JSON` );
			return;

		}

		const it = rawItem as Record<string, unknown>;
		const isMap = it.type === 'map';
		const isMod = it.type === 'mod';
		need( isMap || isMod, `${at}.type — должен быть "map" или "mod"` );

		if ( typeof it.id !== 'string' || ! ID_RE.test( it.id ) ) {

			errors.push( `${at}.id — латиница, цифры, - и _, до 40 знаков, с маленькой буквы или цифры` );

		} else {

			if ( isMap && it.id === 'test' ) errors.push( `${at}.id — "test" занят встроенной картой` );
			if ( isMod && it.id.startsWith( 'builtin-' ) ) errors.push( `${at}.id — имена builtin-* заняты встроенными модами` );
			if ( isMap || isMod ) {

				const key = `${it.type}:${it.id}`;
				if ( seen.has( key ) ) errors.push( `${at}: дубликат (${it.type}, ${it.id})` );
				else seen.add( key );

			}

		}

		need( nonEmptyStr( it.title ), `${at}.title — непустое название` );
		need( Number.isInteger( it.size ) && ( it.size as number ) >= 0, `${at}.size — целое число ≥ 0` );
		need( typeof it.sha256 === 'string' && SHA256_RE.test( it.sha256 ), `${at}.sha256 — 64 hex-символа в нижнем регистре` );

		if ( typeof it.file !== 'string' || ! isSafeRelativePath( it.file ) ) {

			errors.push( `${at}.file — безопасный относительный путь без /, .., \\ и ://` );

		} else {

			if ( isMap && ! it.file.endsWith( '.flymap' ) ) errors.push( `${at}.file — файл карты должен оканчиваться на .flymap` );
			if ( isMod && ! it.file.endsWith( '.flymod' ) ) errors.push( `${at}.file — файл мода должен оканчиваться на .flymod` );

		}

		if ( it.description !== undefined && typeof it.description !== 'string' ) warnings.push( `${at}.description должен быть строкой` );
		if ( it.author !== undefined && typeof it.author !== 'string' ) warnings.push( `${at}.author должен быть строкой` );
		if ( it.modVersion !== undefined && typeof it.modVersion !== 'string' ) warnings.push( `${at}.modVersion должен быть строкой` );
		if ( it.formatVersion !== undefined && ( ! Number.isInteger( it.formatVersion ) || ( it.formatVersion as number ) < 1 ) ) {

			warnings.push( `${at}.formatVersion должен быть целым числом ≥ 1` );

		}

	} );

	return { errors, warnings };

}
