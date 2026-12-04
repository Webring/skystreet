import { afterAll, test } from 'bun:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
	REPO_BRANCH,
	REPO_FORMAT,
	REPO_MANIFEST,
	REPO_VERSION,
	parseGitHubRepo,
	repoFileUrl,
	repoGitHubUrl,
	repoManifestUrl,
	validateRepoManifest,
	type RepoItem,
	type RepoManifest,
} from '../src/repos/format.ts';
import {
	addRepo,
	downloadRepoItem,
	fetchRepoManifest,
	loadRepos,
	refreshRepo,
	removeRepo,
	sha256Hex,
} from '../src/repos/store.ts';
import { packMapDir, readPackage, writePackage } from '../scripts/lib/flymap.ts';
import { packModDir } from '../scripts/lib/flymod.ts';
import { ZipWriter } from '../scripts/lib/zip.ts';
import { buildRepo, checkRepo, isCatalogUnchanged } from '../scripts/lib/repo.ts';
import { installMap } from '../src/world/flymap/store.ts';
import { installMod } from '../src/mods/store.ts';
import { ModManager, type ModHost } from '../src/mods/manager.ts';
import * as THREE from 'three';
import { CFG } from '../src/config.ts';

const tmp = fs.mkdtempSync( path.join( os.tmpdir(), 'skystreet-repos-test-' ) );
afterAll( () => {

	fs.rmSync( tmp, { recursive: true, force: true } );

} );

function makeMapDir( dir: string, id: string, title = 'Тест карта' ) {

	fs.mkdirSync( dir, { recursive: true } );
	fs.writeFileSync( path.join( dir, 'manifest.json' ), JSON.stringify( {
		format: 'flymap',
		version: 1,
		id,
		title,
		description: 'Описание карты',
		origin: { lat: 55.75, lon: 37.62 },
		bounds: { minX: - 500, minZ: - 500, size: 1000 },
		world: { path: 'world.json', encoding: 'json' },
	}, null, '\t' ) );
	fs.writeFileSync( path.join( dir, 'world.json' ), JSON.stringify( { buildings: [] } ) );

}

function makeModDir( dir: string, id: string, title = 'Тест мод' ) {

	fs.mkdirSync( dir, { recursive: true } );
	fs.writeFileSync( path.join( dir, 'manifest.json' ), JSON.stringify( {
		format: 'flymod',
		version: 2,
		id,
		title,
		description: 'Описание мода',
		author: 'Tester',
		modVersion: '1.2.3',
		entry: 'mod.js',
	}, null, '\t' ) );
	fs.writeFileSync( path.join( dir, 'mod.js' ), 'export function init() {}\n' );

}

async function withMocks<T>(
	mockFetch: typeof fetch,
	fn: () => Promise<T>,
): Promise<T> {

	const storage = new Map<string, string>();
	const prevStorage = ( globalThis as { localStorage?: unknown } ).localStorage;
	const prevFetch = globalThis.fetch;

	( globalThis as { localStorage: unknown } ).localStorage = {
		getItem: ( k: string ) => storage.get( k ) ?? null,
		setItem: ( k: string, v: string ) => {

			storage.set( k, String( v ) );

		},
		removeItem: ( k: string ) => {

			storage.delete( k );

		},
	};
	globalThis.fetch = mockFetch;

	try {

		return await fn();

	} finally {

		if ( prevStorage === undefined ) delete ( globalThis as { localStorage?: unknown } ).localStorage;
		else ( globalThis as { localStorage: unknown } ).localStorage = prevStorage;
		globalThis.fetch = prevFetch;

	}

}

test( 'parseGitHubRepo: принимает owner/repo и ссылки GitHub, отклоняет лишнее', () => {

	assert.deepEqual( parseGitHubRepo( 'Webring/skystreet' ), {
		owner: 'Webring',
		repo: 'skystreet',
		slug: 'Webring/skystreet',
	} );
	assert.deepEqual( parseGitHubRepo( '  https://github.com/user-1/my.pack_2.git/  ' ), {
		owner: 'user-1',
		repo: 'my.pack_2',
		slug: 'user-1/my.pack_2',
	} );
	assert.deepEqual( parseGitHubRepo( 'http://github.com/a/b/' ), {
		owner: 'a',
		repo: 'b',
		slug: 'a/b',
	} );

	// Невалидные входы
	assert.equal( parseGitHubRepo( '' ), null );
	assert.equal( parseGitHubRepo( 'justowner' ), null );
	assert.equal( parseGitHubRepo( 'owner/repo/extra' ), null );
	assert.equal( parseGitHubRepo( '-badowner/repo' ), null );
	assert.equal( parseGitHubRepo( 'owner-/repo' ), null );
	assert.equal( parseGitHubRepo( 'owner/..' ), null );
	assert.equal( parseGitHubRepo( 'owner/.' ), null );
	assert.equal( parseGitHubRepo( 'https://gitlab.com/owner/repo' ), null );
	assert.equal( parseGitHubRepo( 'https://github.com/owner/repo/tree/main' ), null );
	assert.equal( parseGitHubRepo( 'https://github.com/owner/repo?tab=1' ), null );
	assert.equal( parseGitHubRepo( 'https://github.com/owner/repo#readme' ), null );
	assert.equal( parseGitHubRepo( 'github.com/owner/repo' ), null );

} );

test( 'repoManifestUrl, repoFileUrl и repoGitHubUrl формируют корректные URL', () => {

	assert.equal(
		repoManifestUrl( 'Webring/skystreet' ),
		`https://raw.githubusercontent.com/Webring/skystreet/${REPO_BRANCH}/${REPO_MANIFEST}`,
	);
	assert.equal(
		repoFileUrl( 'Webring/skystreet', 'mods/my mod.flymod' ),
		`https://raw.githubusercontent.com/Webring/skystreet/${REPO_BRANCH}/mods/my%20mod.flymod`,
	);
	assert.equal( repoGitHubUrl( 'Webring/skystreet' ), 'https://github.com/Webring/skystreet' );
	assert.equal( repoGitHubUrl( 'owner/my repo' ), 'https://github.com/owner/my%20repo' );

} );

test( 'validateRepoManifest проверяет формат, зарезервированные id, дубликаты и безопасность путей', () => {

	const validHash = 'a'.repeat( 64 );
	const ok: RepoManifest = {
		format: REPO_FORMAT,
		version: REPO_VERSION,
		title: 'Каталог',
		items: [
			{ type: 'map', id: 'city', title: 'Город', size: 100, sha256: validHash, file: 'maps/city.flymap' },
			{ type: 'mod', id: 'city', title: 'Мод с таким же id', size: 50, sha256: validHash, file: 'mods/city.flymod' },
		],
	};
	assert.deepEqual( validateRepoManifest( ok ).errors, [] );

	// Версия выше поддерживаемой
	assert.ok( validateRepoManifest( { ...ok, version: REPO_VERSION + 1 } ).errors.length > 0 );

	// Запрещённые id, дубликат (type, id), небезопасные пути
	const bad = validateRepoManifest( {
		format: REPO_FORMAT,
		version: 1,
		items: [
			{ type: 'map', id: 'test', title: 'Запрещена', size: 10, sha256: validHash, file: 'maps/test.flymap' },
			{ type: 'mod', id: 'builtin-hero', title: 'Запрещён', size: 10, sha256: validHash, file: 'mods/b.flymod' },
			{ type: 'mod', id: 'cool', title: 'Раз', size: 10, sha256: validHash, file: '/abs/cool.flymod' },
			{ type: 'mod', id: 'cool', title: 'Два', size: 10, sha256: 'BAD', file: '../cool.flymod' },
			{ type: 'map', id: 'win', title: 'Слэш', size: - 1, sha256: validHash, file: 'maps\\win.flymap' },
			{ type: 'map', id: 'ext', title: 'Расширение', size: 10, sha256: validHash, file: 'maps/ext.flymod' },
			{ type: 'mod', id: 'proto', title: 'Протокол', size: 10, sha256: validHash, file: 'https://evil.com/a.flymod' },
		],
	} );
	assert.ok( bad.errors.length >= 9 );

} );

test( 'buildRepo и checkRepo: сборка папок + готовых пакетов, config, проверка порчи и дубликатов', async () => {

	const src = path.join( tmp, 'repo-src' );
	const out = path.join( tmp, 'repo-out' );
	fs.mkdirSync( path.join( src, 'maps' ), { recursive: true } );
	fs.mkdirSync( path.join( src, 'mods' ), { recursive: true } );

	fs.writeFileSync( path.join( src, 'repo.config.json' ), JSON.stringify( {
		title: 'Из конфига',
		description: 'Описание из конфига',
	} ) );

	// 1) Папка карты + готовый .flymap
	makeMapDir( path.join( src, 'maps', 'alpha-src' ), 'alpha-map', 'Альфа' );
	const betaDir = path.join( tmp, 'beta-tmp' );
	makeMapDir( betaDir, 'beta-map', 'Бета' );
	packMapDir( betaDir, path.join( src, 'maps', 'beta.flymap' ) );

	// 2) Папка мода + готовый .flymod
	makeModDir( path.join( src, 'mods', 'gamma-src' ), 'gamma-mod', 'Гамма' );
	const deltaDir = path.join( tmp, 'delta-tmp' );
	makeModDir( deltaDir, 'delta-mod', 'Дельта' );
	packModDir( deltaDir, path.join( src, 'mods', 'delta.flymod' ) );

	const built = await buildRepo( { srcDir: src, outDir: out, title: 'Перекрыто флагом' } );
	assert.equal( built.manifest.title, 'Перекрыто флагом' );
	assert.equal( built.manifest.description, 'Описание из конфига' );
	assert.equal( built.manifest.items.length, 4 );

	const checked = await checkRepo( out );
	assert.deepEqual( checked.errors, [] );
	assert.equal( checked.manifest.items.length, 4 );

	// Проверка по прямому пути к repo.json
	const checkedFile = await checkRepo( path.join( out, REPO_MANIFEST ) );
	assert.deepEqual( checkedFile.errors, [] );

	// Порча содержимого файла должна ловиться checkRepo
	const modOutFile = path.join( out, 'mods', 'gamma-mod.flymod' );
	const origBytes = fs.readFileSync( modOutFile );
	fs.writeFileSync( modOutFile, Buffer.concat( [ origBytes, Buffer.from( 'corrupt' ) ] ) );
	const broken = await checkRepo( out );
	assert.ok( broken.errors.some( ( e ) => e.includes( 'размер' ) || e.includes( 'sha256' ) ) );

	// Дубликат id между папкой и готовым пакетом отклоняется
	const dupSrc = path.join( tmp, 'dup-src' );
	fs.mkdirSync( path.join( dupSrc, 'mods' ), { recursive: true } );
	makeModDir( path.join( dupSrc, 'mods', 'one' ), 'same-id', 'Один' );
	packModDir( path.join( dupSrc, 'mods', 'one' ), path.join( dupSrc, 'mods', 'two.flymod' ) );
	await assert.rejects( () => buildRepo( { srcDir: dupSrc, outDir: path.join( tmp, 'dup-out' ) } ), /дубликат id мода/ );

	// Запрещённые id в исходниках отклоняются
	const reservedSrc = path.join( tmp, 'reserved-src' );
	makeMapDir( path.join( reservedSrc, 'maps', 't' ), 'test', 'Плохая карта' );
	await assert.rejects( () => buildRepo( { srcDir: reservedSrc, outDir: path.join( tmp, 'reserved-out' ) } ) );

} );

test( 'клиентский store: addRepo, refreshRepo, removeRepo, дедупликация и проверка sha256', async () => {

	const payload = new TextEncoder().encode( 'fake-flymod-zip-bytes' );
	const goodSha = crypto.createHash( 'sha256' ).update( payload ).digest( 'hex' );
	const item: RepoItem = {
		type: 'mod',
		id: 'demo-mod',
		title: 'Демо мод',
		size: payload.byteLength,
		sha256: goodSha,
		file: 'mods/demo-mod.flymod',
	};

	let manifestCalls = 0;
	let failNextManifest = false;
	let corruptDownload = false;

	const mockFetch = ( async ( input: RequestInfo | URL ) => {

		const url = String( input );
		if ( url.endsWith( '/repo.json' ) ) {

			if ( failNextManifest ) {

				return new Response( 'Not Found', { status: 404, statusText: 'Not Found' } );

			}

			manifestCalls ++;
			const body: RepoManifest = {
				format: REPO_FORMAT,
				version: 1,
				title: `Каталог #${manifestCalls}`,
				items: [ item ],
			};
			return new Response( JSON.stringify( body ), { status: 200 } );

		}

		if ( url.endsWith( '/mods/demo-mod.flymod' ) ) {

			const bytes = corruptDownload ? new TextEncoder().encode( 'tampered!' ) : payload;
			return new Response( bytes, {
				status: 200,
				headers: { 'content-length': String( bytes.byteLength ) },
			} );

		}

		return new Response( 'Not Found', { status: 404, statusText: 'Not Found' } );

	} ) as unknown as typeof fetch;

	await withMocks( mockFetch, async () => {

		// Понятная ошибка при 404
		failNextManifest = true;
		await assert.rejects( () => fetchRepoManifest( 'User/Repo' ), /skystreet-repo.*repo\.json/ );
		failNextManifest = false;

		// Добавление по URL и дедупликация без учёта регистра
		const added = await addRepo( 'https://github.com/User/MyRepo.git/' );
		assert.equal( added.slug, 'User/MyRepo' );
		assert.equal( loadRepos().length, 1 );

		const updated = await addRepo( 'user/myrepo' );
		assert.equal( updated.slug, 'user/myrepo' );
		assert.equal( updated.manifest?.title, 'Каталог #2' );
		assert.equal( loadRepos().length, 1 );

		// Скачивание с прогрессом и проверкой sha256
		let lastProgress = 0;
		const blob = await downloadRepoItem( updated.slug, item, ( f ) => {

			lastProgress = f;

		} );
		assert.equal( lastProgress, 1 );
		assert.equal( await sha256Hex( blob ), goodSha );

		// Подмена файла должна вызывать ошибку sha256
		corruptDownload = true;
		await assert.rejects( () => downloadRepoItem( updated.slug, item ), /Контрольная сумма/ );
		corruptDownload = false;

		// refreshRepo при ошибке сохраняет error, не удаляя запись
		failNextManifest = true;
		const errored = await refreshRepo( 'USER/MYREPO' );
		assert.ok( errored.error?.includes( '404' ) );
		assert.equal( loadRepos().length, 1 );
		assert.equal( loadRepos()[ 0 ].manifest?.title, 'Каталог #2' );
		failNextManifest = false;

		// Успешный refreshRepo очищает error
		const refreshed = await refreshRepo( 'user/myrepo' );
		assert.equal( refreshed.error, undefined );

		// Удаление без учёта регистра
		const rest = removeRepo( 'USER/MYREPO' );
		assert.equal( rest.length, 0 );
		assert.equal( loadRepos().length, 0 );

	} );

} );

test( 'loadRepos санитизирует невалидные slug и битые manifest из localStorage', async () => {

	const validManifest: RepoManifest = {
		format: REPO_FORMAT,
		version: REPO_VERSION,
		title: 'Валидный каталог',
		items: [],
	};

	await withMocks( globalThis.fetch, async () => {

		localStorage.setItem( 'flyvr.repos', JSON.stringify( [
			null,
			{ slug: 'invalid-slug', added: 1 },
			{ slug: 'owner/repo/extra', added: 2 },
			{ slug: 'https://evil.com/a/b', added: 3 },
			{ slug: 'user/broken-manifest', added: 10, manifest: { format: 'wrong', items: 'bad' }, error: 'err' },
			{ slug: 'user/good-repo', added: 20, manifest: validManifest },
		] ) );

		const loaded = loadRepos();
		assert.equal( loaded.length, 2 );
		assert.equal( loaded[ 0 ].slug, 'user/broken-manifest' );
		assert.equal( loaded[ 0 ].manifest, undefined );
		assert.equal( loaded[ 0 ].error, 'err' );
		assert.equal( loaded[ 1 ].slug, 'user/good-repo' );
		assert.equal( loaded[ 1 ].manifest?.title, 'Валидный каталог' );

	} );

} );

test( 'refreshRepo: параллельное обновление и отсутствие гонок с removeRepo / addRepo', async () => {

	function makeGate() {

		let resolve!: () => void;
		const promise = new Promise<void>( ( r ) => {

			resolve = r;

		} );
		return { promise, resolve };

	}

	let gateA = makeGate();
	let gateB = makeGate();

	const mockFetch = ( async ( input: RequestInfo | URL ) => {

		const url = String( input );
		if ( url.includes( '/user/repo-a/' ) ) {

			await gateA.promise;
			const body: RepoManifest = { format: REPO_FORMAT, version: 1, title: 'Обновлённый A', items: [] };
			return new Response( JSON.stringify( body ), { status: 200 } );

		}

		if ( url.includes( '/user/repo-b/' ) ) {

			await gateB.promise;
			const body: RepoManifest = { format: REPO_FORMAT, version: 1, title: 'Обновлённый B', items: [] };
			return new Response( JSON.stringify( body ), { status: 200 } );

		}

		if ( url.includes( '/user/repo-c/' ) ) {

			const body: RepoManifest = { format: REPO_FORMAT, version: 1, title: 'Новый C', items: [] };
			return new Response( JSON.stringify( body ), { status: 200 } );

		}

		return new Response( 'Not Found', { status: 404 } );

	} ) as unknown as typeof fetch;

	await withMocks( mockFetch, async () => {

		gateA.resolve();
		gateB.resolve();
		await addRepo( 'user/repo-a' );
		await addRepo( 'user/repo-b' );

		// 1) Параллельное обновление двух репо сохраняет оба результата
		gateA = makeGate();
		gateB = makeGate();
		const pBoth = Promise.all( [ refreshRepo( 'user/repo-a' ), refreshRepo( 'user/repo-b' ) ] );
		gateB.resolve();
		gateA.resolve();
		await pBoth;

		const afterParallel = loadRepos();
		assert.equal( afterParallel.length, 2 );
		assert.equal( afterParallel.find( ( r ) => r.slug === 'user/repo-a' )?.manifest?.title, 'Обновлённый A' );
		assert.equal( afterParallel.find( ( r ) => r.slug === 'user/repo-b' )?.manifest?.title, 'Обновлённый B' );

		// 2) removeRepo во время незавершённого refreshRepo не воскрешает удалённый репо
		gateA = makeGate();
		const pRefreshA = refreshRepo( 'user/repo-a' );
		removeRepo( 'user/repo-a' );
		gateA.resolve();
		await pRefreshA;
		assert.deepEqual( loadRepos().map( ( r ) => r.slug ), [ 'user/repo-b' ] );

		// 3) addRepo во время незавершённого refreshRepo не затирает добавленный репо
		gateB = makeGate();
		const pRefreshB = refreshRepo( 'user/repo-b' );
		await addRepo( 'user/repo-c' );
		gateB.resolve();
		await pRefreshB;
		const slugs = loadRepos().map( ( r ) => r.slug );
		assert.deepEqual( slugs, [ 'user/repo-b', 'user/repo-c' ] );

	} );

} );

test( 'downloadRepoItem отклоняет загрузку при отсутствии crypto.subtle', async () => {

	const payload = new TextEncoder().encode( 'fake-flymod' );
	const sha = crypto.createHash( 'sha256' ).update( payload ).digest( 'hex' );
	const item: RepoItem = {
		type: 'mod',
		id: 'demo-mod',
		title: 'Демо мод',
		size: payload.byteLength,
		sha256: sha,
		file: 'mods/demo-mod.flymod',
	};

	const mockFetch = ( async () => new Response( payload, {
		status: 200,
		headers: { 'content-length': String( payload.byteLength ) },
	} ) ) as unknown as typeof fetch;

	const origCryptoDesc = Object.getOwnPropertyDescriptor( globalThis, 'crypto' );
	Object.defineProperty( globalThis, 'crypto', { value: {}, configurable: true, writable: true } );
	try {

		await withMocks( mockFetch, async () => {

			await assert.rejects( () => downloadRepoItem( 'user/repo', item ), /crypto\.subtle недоступен/ );

		} );

	} finally {

		if ( origCryptoDesc ) Object.defineProperty( globalThis, 'crypto', origCryptoDesc );

	}

} );

test( 'installMap, installMod и ModManager.installBlob отклоняют архив с несовпадающим manifest.id', async () => {

	const mapSrc = path.join( tmp, 'mismatch-map-src' );
	makeMapDir( mapSrc, 'real-map', 'Настоящая карта' );
	const mapFile = path.join( tmp, 'real-map.flymap' );
	packMapDir( mapSrc, mapFile );
	const mapBlob = await fs.openAsBlob( mapFile );

	await assert.rejects(
		() => installMap( mapBlob, { expectedId: 'catalog-map' } ),
		/real-map.*catalog-map/,
	);

	const modSrc = path.join( tmp, 'mismatch-mod-src' );
	makeModDir( modSrc, 'real-mod', 'Настоящий мод' );
	const modFile = path.join( tmp, 'real-mod.flymod' );
	packModDir( modSrc, modFile );
	const modBlob = await fs.openAsBlob( modFile );

	await assert.rejects(
		() => installMod( modBlob, { expectedId: 'catalog-mod' } ),
		/real-mod.*catalog-mod/,
	);

	const host: ModHost = {
		scene: new THREE.Scene(),
		renderer: {} as THREE.WebGLRenderer,
		camera: new THREE.PerspectiveCamera(),
		menu: {} as ModHost[ 'menu' ],
		audio: {} as ModHost[ 'audio' ],
		banner: { show() {} } as unknown as ModHost[ 'banner' ],
		CFG,
		getWorld: () => null,
		getSim: () => null,
		getVehicles: () => null,
		getSeated: () => null,
		getLookDirection: ( out ) => out.set( 0, 0, - 1 ),
		getGame: () => null,
	};
	const mgr = new ModManager( host );
	await assert.rejects(
		() => mgr.installBlob( modBlob, { expectedId: 'catalog-mod' } ),
		/real-mod.*catalog-mod/,
	);
	assert.equal( mgr.runtimes.size, 0 );

} );

test( 'buildRepo отклоняет небезопасный outDir, а packMapDir не следует по симлинкам', async () => {

	const safeSrc = path.join( tmp, 'safe-repo-src' );
	makeMapDir( path.join( safeSrc, 'maps', 'm1' ), 'safe-map', 'Карта' );
	makeModDir( path.join( safeSrc, 'mods', 'mod1' ), 'safe-mod', 'Мод' );

	// outDir совпадает с srcDir
	await assert.rejects( () => buildRepo( { srcDir: safeSrc, outDir: safeSrc } ), /не может совпадать/ );
	// outDir является родителем srcDir
	await assert.rejects( () => buildRepo( { srcDir: safeSrc, outDir: tmp } ), /не может совпадать/ );
	// outDir === '/'
	await assert.rejects( () => buildRepo( { srcDir: safeSrc, outDir: '/' } ), /не может совпадать/ );
	// outDir внутри maps или mods
	await assert.rejects( () => buildRepo( { srcDir: safeSrc, outDir: path.join( safeSrc, 'maps' ) } ), /maps\/mods/ );
	await assert.rejects( () => buildRepo( { srcDir: safeSrc, outDir: path.join( safeSrc, 'maps', 'dist' ) } ), /maps\/mods/ );
	await assert.rejects( () => buildRepo( { srcDir: safeSrc, outDir: path.join( safeSrc, 'mods', 'dist' ) } ), /maps\/mods/ );

	// packMapDir не должен следовать по симлинкам
	const symMapDir = path.join( tmp, 'sym-map-src' );
	makeMapDir( symMapDir, 'sym-map', 'Симлинк карта' );
	const secretFile = path.join( tmp, 'secret.txt' );
	fs.writeFileSync( secretFile, 'secret-data' );
	fs.symlinkSync( secretFile, path.join( symMapDir, 'leak.txt' ) );
	const symOut = path.join( tmp, 'sym-map.flymap' );
	packMapDir( symMapDir, symOut );
	const pkg = await readPackage( symOut );
	assert.equal( pkg.index.has( 'leak.txt' ), false );

} );

test( 'детерминированная упаковка ZIP: стабильный SHA-256 при повторных сборках и разном порядке файлов', async () => {

	// 1. ZipWriter по умолчанию пишет фиксированную DOS-метку 1980-01-01 00:00:00 (0x0000 / 0x0021)
	const z1 = path.join( tmp, 'det-1.zip' );
	const z2 = path.join( tmp, 'det-2.zip' );
	const w1 = new ZipWriter( z1 );
	w1.add( 'a.txt', 'hello' );
	w1.close();
	const w2 = new ZipWriter( z2 );
	w2.add( 'a.txt', 'hello' );
	w2.close();
	const b1 = fs.readFileSync( z1 );
	const b2 = fs.readFileSync( z2 );
	assert.deepEqual( b1, b2 );
	assert.equal( b1.readUInt16LE( 10 ), 0x0000, 'DOS time фиксировано на 00:00:00' );
	assert.equal( b1.readUInt16LE( 12 ), 0x0021, 'DOS date фиксировано на 1980-01-01' );

	// 2. writePackage не зависит от порядка ключей в Map
	const m = {
		format: 'flymap' as const,
		version: 1,
		id: 'det-map',
		title: 'Детерминированная карта',
		origin: { lat: 55.75, lon: 37.62 },
		bounds: { minX: - 500, minZ: - 500, size: 1000 },
		world: { path: 'world.json', encoding: 'json' as const },
	};
	const p1 = path.join( tmp, 'order-1.flymap' );
	const p2 = path.join( tmp, 'order-2.flymap' );
	writePackage( p1, m, new Map( [ [ 'world.json', '{}' ], [ 'extra/a.txt', '1' ], [ 'extra/b.txt', '2' ] ] ) );
	writePackage( p2, m, new Map( [ [ 'extra/b.txt', '2' ], [ 'world.json', '{}' ], [ 'extra/a.txt', '1' ] ] ) );
	assert.deepEqual( fs.readFileSync( p1 ), fs.readFileSync( p2 ) );

	// 3. Повторный buildRepo даёт идентичные архивы и одинаковые SHA-256
	const src = path.join( tmp, 'det-repo-src' );
	makeMapDir( path.join( src, 'maps', 'city' ), 'det-city', 'Город' );
	makeModDir( path.join( src, 'mods', 'nuke' ), 'det-mod', 'Мод' );
	fs.writeFileSync( path.join( src, 'mods', 'nuke', 'extra.txt' ), 'asset' );

	const out1 = path.join( tmp, 'det-repo-out-1' );
	const out2 = path.join( tmp, 'det-repo-out-2' );
	const r1 = await buildRepo( { srcDir: src, outDir: out1 } );
	const r2 = await buildRepo( { srcDir: src, outDir: out2 } );

	assert.deepEqual(
		r1.manifest.items.map( ( it ) => ( { id: it.id, sha256: it.sha256, size: it.size } ) ),
		r2.manifest.items.map( ( it ) => ( { id: it.id, sha256: it.sha256, size: it.size } ) ),
	);
	assert.deepEqual(
		fs.readFileSync( path.join( out1, 'mods', 'det-mod.flymod' ) ),
		fs.readFileSync( path.join( out2, 'mods', 'det-mod.flymod' ) ),
	);
	assert.deepEqual(
		fs.readFileSync( path.join( out1, 'maps', 'det-city.flymap' ) ),
		fs.readFileSync( path.join( out2, 'maps', 'det-city.flymap' ) ),
	);

} );

test( 'isCatalogUnchanged: игнорирует generated и .git, но замечает любые реальные изменения каталога', async () => {

	const src = path.join( tmp, 'unchanged-src' );
	makeMapDir( path.join( src, 'maps', 'city' ), 'u-city', 'Город' );
	makeModDir( path.join( src, 'mods', 'mod1' ), 'u-mod', 'Мод' );

	const prev = path.join( tmp, 'unchanged-prev' );
	const next = path.join( tmp, 'unchanged-next' );
	await buildRepo( { srcDir: src, outDir: prev, title: 'Каталог' } );
	await buildRepo( { srcDir: src, outDir: next, title: 'Каталог' } );

	// Разные generated и наличие .git в prev не считаются изменением
	const prevManifestPath = path.join( prev, REPO_MANIFEST );
	const prevManifest = JSON.parse( fs.readFileSync( prevManifestPath, 'utf8' ) ) as RepoManifest;
	prevManifest.generated = '2020-01-01T00:00:00.000Z';
	fs.writeFileSync( prevManifestPath, JSON.stringify( prevManifest, null, '\t' ) + '\n' );
	fs.mkdirSync( path.join( prev, '.git' ), { recursive: true } );
	fs.writeFileSync( path.join( prev, '.git', 'HEAD' ), 'ref: refs/heads/skystreet-repo\n' );

	assert.equal( isCatalogUnchanged( prev, next ), true );
	assert.equal( isCatalogUnchanged( path.join( tmp, 'does-not-exist' ), next ), false );

	// Изменение заголовка каталога
	const nextTitle = path.join( tmp, 'unchanged-title' );
	await buildRepo( { srcDir: src, outDir: nextTitle, title: 'Другое название' } );
	assert.equal( isCatalogUnchanged( prev, nextTitle ), false );

	// Изменение содержимого мода
	fs.writeFileSync( path.join( src, 'mods', 'mod1', 'mod.js' ), 'export function init() { return 2; }\n' );
	const nextMod = path.join( tmp, 'unchanged-mod' );
	await buildRepo( { srcDir: src, outDir: nextMod, title: 'Каталог' } );
	assert.equal( isCatalogUnchanged( prev, nextMod ), false );

	// Лишний файл в prev должен триггерить перепубликацию
	fs.writeFileSync( path.join( prev, 'stale.txt' ), 'leftover' );
	assert.equal( isCatalogUnchanged( prev, next ), false );

} );
