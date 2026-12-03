// Инструмент замера производительности Skystreet на средней (uralmash) и большой (ekb-full, 21.4 × 21.4 км) картах.
// Использование: bun tools/bench.ts [--tag baseline|after] [--maps uralmash,ekb-full] [--out path.json] [--regen] [--timeout 180] [--swiftshader]
import fs from 'node:fs';
import path from 'node:path';
import puppeteer, { type Page } from 'puppeteer-core';
import { ensureEkbFullMap, inspectFlymapFile, type MapDataSummary } from './bench-map.ts';

declare const window: Window & {
	__game: any;
	__benchStages?: { text: string; atMs: number }[];
};

const argv = process.argv.slice( 2 );
function flag( name: string, fallback?: string ): string | undefined {

	const i = argv.indexOf( `--${name}` );
	if ( i >= 0 && argv[ i + 1 ] && ! argv[ i + 1 ].startsWith( '--' ) ) return argv[ i + 1 ];
	return fallback;

}

const hasFlag = ( name: string ) => argv.includes( `--${name}` );

const tag = flag( 'tag', 'baseline' )!;
const outFile = flag( 'out', `tools/shots/bench-${tag}.json` )!;
const requestedMaps = ( flag( 'maps', 'uralmash,ekb-full' )! ).split( ',' ).map( ( s ) => s.trim() ).filter( Boolean );
const forceRegen = hasFlag( 'regen' );
const timeoutSec = Math.max( 10, parseInt( flag( 'timeout', '180' )!, 10 ) || 180 );
const useSwiftShader = hasFlag( 'swiftshader' );

const DIST = path.resolve( flag( 'dist', 'dist' )! );
const MAPS = path.resolve( 'maps' );
const SHOTS = path.resolve( 'tools/shots' );
fs.mkdirSync( SHOTS, { recursive: true } );

if ( ! fs.existsSync( path.join( DIST, 'index.html' ) ) ) {

	console.error( 'Нет сборки в dist/ — сначала выполни bun run build' );
	process.exit( 1 );

}

const MAC_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
function findChrome(): string {

	if ( process.env.CHROME ) return process.env.CHROME;
	if ( fs.existsSync( MAC_CHROME ) ) return MAC_CHROME;
	throw new Error( 'Chrome не найден: задай CHROME=/путь/к/chrome' );

}

const chromePath = findChrome();

// Подготовка карт и чтение статических метрик в Bun
const uralmashPath = path.join( MAPS, 'uralmash.flymap' );
const ekbPath = path.join( SHOTS, 'ekb-full.flymap' );

if ( ! fs.existsSync( uralmashPath ) ) {

	console.error( `Не найдена карта ${uralmashPath}` );
	process.exit( 1 );

}

console.log( 'Подготовка карт и проверка пакета в Bun…' );
const dataSummaries: Record<string, MapDataSummary> = {};
const mapUrls: Record<string, string> = {};
for ( const m of requestedMaps ) {

	if ( m === 'ekb-full' ) {

		dataSummaries[ m ] = await ensureEkbFullMap( uralmashPath, ekbPath, forceRegen );
		mapUrls[ m ] = 'bench-maps/ekb-full.flymap';

	} else {

		const file = path.join( MAPS, `${m}.flymap` );
		if ( ! fs.existsSync( file ) ) {

			console.error( `Не найдена карта ${file}` );
			process.exit( 1 );

		}

		dataSummaries[ m ] = await inspectFlymapFile( file, m === 'uralmash' );
		mapUrls[ m ] = `maps/${m}.flymap`;

	}

}

// Лёгкий локальный HTTP-сервер поверх dist/ + maps/ + tools/shots/
const noStore = { 'Cache-Control': 'no-store' };
const notFound = () => new Response( 'Not found', { status: 404 } );

const server = Bun.serve( {
	port: 0,
	hostname: '127.0.0.1',
	fetch: notFound,
	routes: {
		'/maps/:file': ( req: Bun.BunRequest<'/maps/:file'> ) => {

			const name = decodeURIComponent( req.params.file );
			const file = path.join( MAPS, name );
			if ( ! name.endsWith( '.flymap' ) || name.includes( '/' ) || ! fs.existsSync( file ) ) return notFound();
			return new Response( Bun.file( file ), { headers: { 'Content-Type': 'application/zip', ...noStore } } );

		},
		'/bench-maps/:file': ( req: Bun.BunRequest<'/bench-maps/:file'> ) => {

			const name = decodeURIComponent( req.params.file );
			const file = path.join( SHOTS, name );
			if ( ! name.endsWith( '.flymap' ) || name.includes( '/' ) || ! fs.existsSync( file ) ) return notFound();
			return new Response( Bun.file( file ), { headers: { 'Content-Type': 'application/zip', ...noStore } } );

		},
		'/*': { dir: DIST },
	},
} );

const baseUrl = `http://127.0.0.1:${server.port}`;

const chromeArgs = [
	'--ignore-gpu-blocklist',
	'--enable-precise-memory-info',
	'--window-size=1280,720',
	...( useSwiftShader ? [ '--use-angle=swiftshader', '--enable-unsafe-swiftshader' ] : [] ),
];

const browser = await puppeteer.launch( {
	executablePath: chromePath,
	headless: true,
	args: chromeArgs,
} );

interface ViewMetrics {
	triangles: number;
	calls: number;
	avgFrameMs: number;
	p95FrameMs: number;
	maxFrameMs: number;
	screenshot: string;
}

interface MapBenchResult {
	map: string;
	status: 'ok' | 'timeout' | 'error';
	error?: string;
	fileSizeBytes: number;
	fileSizeMB: number;
	v2SizeBytes?: number;
	v2SizeMB?: number;
	mapSizeKm: number;
	counts: {
		buildings: number;
		roads: number;
		junctions: number;
		crossings: number;
		barriers: number;
		areas: number;
		dataTrees: number;
		worldTrees?: number;
	};
	readPackageMs: {
		bun: number;
		browser?: number;
	};
	installMs?: number;
	loadTimeMs?: number;
	stagesMs?: Record<string, number>;
	lastStage?: string;
	memory?: {
		usedJSHeapMB: number | null;
		steadyUsedJSHeapMB?: number | null;
		totalJSHeapMB: number | null;
		jsHeapLimitMB: number | null;
		geometries: number;
		steadyGeometries?: number;
		textures: number;
	};
	views?: Record<'spawn' | 'street' | 'aerial', ViewMetrics>;
	flight?: {
		distanceM: number;
		endSpeedKmh: number;
		physicsSteps: number;
		physicsMsPerFrame: number;
		avgFrameMs: number;
		p95FrameMs: number;
		maxFrameMs: number;
		endTriangles: number;
		endCalls: number;
		endGeometries: number;
		endUsedHeapMB: number | null;
	};
	destroyBuildingMs?: number;
	destroyedCount?: number;
	consoleErrors: string[];
	externalImageryErrors: string[];
}

function summarizeStages( stages: { text: string; atMs: number }[], totalLoadMs: number ) {

	const out: Record<string, number> = {};
	const findAt = ( re: RegExp ) => stages.find( ( s ) => re.test( s.text ) )?.atMs;
	const tRead = findAt( /^Читаю карту/ );
	const tBld = findAt( /^Строю .* зданий/ );
	const tRoad = findAt( /^Прокладываю дороги/ );
	const tCover = findAt( /^Газоны, заборы, трава/ );
	const tTrees = findAt( /^Сажаю деревья/ );
	const tDone = stages.find( ( s ) => /зданий/.test( s.text ) && ! /^Строю /.test( s.text ) )?.atMs;

	if ( tRead !== undefined && tBld !== undefined ) out.readAndPrepareMs = +( tBld - tRead ).toFixed( 2 );
	if ( tBld !== undefined && tRoad !== undefined ) out.buildingsMs = +( tRoad - tBld ).toFixed( 2 );
	if ( tRoad !== undefined && tCover !== undefined ) out.roadsMs = +( tCover - tRoad ).toFixed( 2 );
	if ( tCover !== undefined && tTrees !== undefined ) out.landcoverMs = +( tTrees - tCover ).toFixed( 2 );
	if ( tTrees !== undefined ) out.treesBvhAndFinalizeMs = +( ( tDone ?? totalLoadMs ) - tTrees ).toFixed( 2 );

	return {
		browserReadMs: out.readAndPrepareMs,
		stagesMs: out,
	};

}

const results: Record<string, MapBenchResult> = {};

try {

	for ( const mapName of requestedMaps ) {

		const summary = dataSummaries[ mapName ];
		if ( ! summary ) throw new Error( `Неизвестная карта: ${mapName}` );
		const mapUrl = mapUrls[ mapName ];

		console.log( `\n=== [${tag}] ${mapName} (${summary.mapSizeKm} км, ${( summary.fileSizeBytes / 1048576 ).toFixed( 2 )} МБ, ${summary.counts.buildings} зданий) ===` );

		const ctx = await browser.createBrowserContext();
		const consoleErrors: string[] = [];
		const externalImageryErrors: string[] = [];
		const result: MapBenchResult = {
			map: mapName,
			status: 'ok',
			fileSizeBytes: summary.fileSizeBytes,
			fileSizeMB: +( summary.fileSizeBytes / 1048576 ).toFixed( 3 ),
			...( summary.v2SizeBytes !== undefined ? {
				v2SizeBytes: summary.v2SizeBytes,
				v2SizeMB: +( summary.v2SizeBytes / 1048576 ).toFixed( 3 ),
			} : {} ),
			mapSizeKm: summary.mapSizeKm,
			counts: {
				buildings: summary.counts.buildings,
				roads: summary.counts.roads,
				junctions: summary.counts.junctions,
				crossings: summary.counts.crossings,
				barriers: summary.counts.barriers,
				areas: summary.counts.areas,
				dataTrees: summary.counts.trees,
			},
			readPackageMs: {
				bun: summary.readPackageMs,
			},
			consoleErrors,
			externalImageryErrors,
		};

		const attachErrorListeners = ( page: Page ) => {

			page.on( 'pageerror', ( e ) => consoleErrors.push( `pageerror: ${( e as Error ).message}` ) );
			page.on( 'console', ( m ) => {

				if ( m.type() !== 'error' ) return;
				const txt = m.text();
				const loc = m.location()?.url || '';
				if ( /Failed to load resource/.test( txt ) && ( /arcgisonline\.com/.test( loc ) || /arcgisonline\.com/.test( txt ) ) ) {

					externalImageryErrors.push( txt );
					return;

				}

				if ( /Failed to load resource/.test( txt ) && ! loc.startsWith( baseUrl ) ) {

					externalImageryErrors.push( `${txt} (${loc})` );
					return;

				}

				consoleErrors.push( `console: ${txt}` );

			} );

		};

		let lastPolledStage = '';
		let lastPolledStages: { text: string; atMs: number }[] = [];
		try {
			const installPage = await ctx.newPage();
			await installPage.setViewport( { width: 1280, height: 720 } );
			attachErrorListeners( installPage );
			await installPage.goto( `${baseUrl}/?world=test`, { waitUntil: 'load', timeout: 60000 } );
			await installPage.waitForFunction( () => window.__game?.sim, { timeout: 60000 } );
			const installRes = await installPage.evaluate( async ( url ) => {

				const t0 = performance.now();
				const m = await window.__game.installMapFromUrl( url );
				return { ok: !! m, id: m?.id, ms: +( performance.now() - t0 ).toFixed( 2 ), status: document.getElementById( 'status' )?.textContent };

			}, mapUrl );
			if ( ! installRes.ok ) throw new Error( `installMapFromUrl failed: ${installRes.status}` );
			result.installMs = installRes.ms;
			await installPage.close();

			// Шаг 2: загрузка карты в чистой вкладке с отслеживанием стадий
			const page = await ctx.newPage();
			await page.setViewport( { width: 1280, height: 720 } );
			attachErrorListeners( page );

			await page.evaluateOnNewDocument( () => {

				window.__benchStages = [];
				const desc = Object.getOwnPropertyDescriptor( Node.prototype, 'textContent' );
				if ( desc && desc.set && desc.get ) {

					const origGet = desc.get;
					const origSet = desc.set;
					Object.defineProperty( Node.prototype, 'textContent', {
						configurable: true,
						get() {

							return origGet.call( this );

						},
						set( v ) {

							origSet.call( this, v );
							if ( ( this as Element ).id === 'status' ) {

								const t = String( v ?? '' ).trim();
								const arr = window.__benchStages!;
								if ( ! arr.length || arr[ arr.length - 1 ].text !== t ) {

									arr.push( { text: t, atMs: performance.now() } );

								}

							}

						},
					} );

				}

			} );

			const tNav0 = performance.now();
			await page.goto( `${baseUrl}/?world=${encodeURIComponent( installRes.id )}`, { waitUntil: 'domcontentloaded', timeout: 60000 } );

			const pollTimer = setInterval( async () => {

				try {

					const snap = await page.evaluate( () => ( {
						text: document.getElementById( 'status' )?.textContent || '',
						stages: window.__benchStages || [],
					} ) );
					if ( snap.text ) lastPolledStage = snap.text;
					if ( snap.stages.length ) lastPolledStages = snap.stages;

				} catch ( _e ) {}

			}, 500 );

			try {

				await page.waitForFunction(
					( id ) => {

						const st = document.getElementById( 'status' );
						const txt = st?.textContent || '';
						if ( st?.classList.contains( 'error' ) || /Открыт тестовый город/.test( txt ) ) return true;
						return !! ( window.__game?.sim && window.__game?.world?.id === id );

					},
					{ timeout: timeoutSec * 1000 },
					installRes.id,
				);

			} finally {

				clearInterval( pollTimer );

			}

			const loadTimeMs = +( performance.now() - tNav0 ).toFixed( 2 );
			const loadCheck = await page.evaluate( ( id ) => {

				const st = document.getElementById( 'status' );
				const stages = window.__benchStages || [];
				return {
					ok: !! ( window.__game?.sim && window.__game?.world?.id === id ) && ! st?.classList.contains( 'error' ),
					status: st?.textContent || '',
					stages,
				};

			}, installRes.id );

			result.loadTimeMs = loadTimeMs;
			result.lastStage = loadCheck.status || lastPolledStage;
			const stageSummary = summarizeStages( loadCheck.stages, loadTimeMs );
			if ( stageSummary.browserReadMs !== undefined ) result.readPackageMs.browser = stageSummary.browserReadMs;
			result.stagesMs = stageSummary.stagesMs;

			if ( ! loadCheck.ok ) {

				throw new Error( `Ошибка загрузки карты: ${loadCheck.status}` );

			}

			// Шаг 3: память и счётчики мира сразу после загрузки
			const initMetrics = await page.evaluate( () => {

				const g = window.__game;
				const mem = ( performance as any ).memory;
				const info = g.renderer.info;
				return {
					worldTrees: g.world.treeCount,
					buildings: g.world.buildingCount,
					roads: g.world.roadCount,
					memory: {
						usedJSHeapMB: mem ? +( mem.usedJSHeapSize / 1048576 ).toFixed( 2 ) : null,
						totalJSHeapMB: mem ? +( mem.totalJSHeapSize / 1048576 ).toFixed( 2 ) : null,
						jsHeapLimitMB: mem ? +( mem.jsHeapSizeLimit / 1048576 ).toFixed( 2 ) : null,
						geometries: info.memory.geometries,
						textures: info.memory.textures,
					},
				};

			} );

			result.counts.worldTrees = initMetrics.worldTrees;
			result.memory = initMetrics.memory;

			// Шаг 4: замеры установившейся памяти и 3 ракурсов (spawn, street, aerial) + скриншоты
			const steadyMem = await page.evaluate( async () => {

				const g = window.__game;
				g.setPlaying( true );
				g.manual = true;
				g.sim.setMode( 'flight' );
				g.sim.respawn();
				g.sim.player.vel.set( 0, 0, 0 );

				const raf = () => new Promise<void>( ( r ) => requestAnimationFrame( () => r() ) );
				let prevGeo = - 1, stable = 0;
				for ( let i = 0; i < 60; i ++ ) {

					await raf();
					g.advance( 1, 1 / 72 );
					g.renderer.render( g.scene, g.camera );
					const curGeo = g.renderer.info.memory.geometries;
					if ( curGeo === prevGeo ) {

						if ( ++ stable >= 5 ) break;

					} else {

						prevGeo = curGeo;
						stable = 0;

					}

				}

				const mem = ( performance as any ).memory;
				return {
					steadyUsedJSHeapMB: mem ? +( mem.usedJSHeapSize / 1048576 ).toFixed( 2 ) : null,
					steadyGeometries: g.renderer.info.memory.geometries,
				};

			} );

			result.memory.steadyUsedJSHeapMB = steadyMem.steadyUsedJSHeapMB;
			result.memory.steadyGeometries = steadyMem.steadyGeometries;

			const views: Record<'spawn' | 'street' | 'aerial', ViewMetrics> = {} as any;
			for ( const viewName of [ 'spawn', 'street', 'aerial' ] as const ) {

				const viewStat = await page.evaluate( async ( vName ) => {

					const g = window.__game;
					const { sim, world, renderer, scene, camera } = g;
					const hf = world.collision.ground;
					const sp = world.spawn;
					const raf = () => new Promise<void>( ( r ) => requestAnimationFrame( () => r() ) );

					if ( vName === 'spawn' ) {

						sim.respawn();
						sim.player.vel.set( 0, 0, 0 );
						g.forceView = { yaw: 0.35, pitch: - 0.15 };

					} else if ( vName === 'street' ) {

						// Ищем ближайшую к старту дорогу, не перекрытую крышей здания
						let sx = sp.x, sz = sp.z, yaw = 0.2;
						let bestD = Infinity;
						const candidates: { x: number; z: number; dx: number; dz: number }[] = [];
						for ( const r of world.runways || [] ) candidates.push( r );
						if ( ! candidates.length ) {

							for ( const rd of world.data?.roads || [] ) {

								if ( rd.p.length < 4 ) continue;
								const dx = rd.p[ 2 ] - rd.p[ 0 ], dz = rd.p[ 3 ] - rd.p[ 1 ];
								const len = Math.hypot( dx, dz ) || 1;
								candidates.push( { x: rd.p[ 0 ], z: rd.p[ 1 ], dx: dx / len, dz: dz / len } );

							}

						}

						const Probe = sp.clone();
						const Down = sp.clone().set( 0, - 1, 0 );
						for ( const c of candidates ) {

							const d = Math.hypot( c.x - sp.x, c.z - sp.z );
							if ( d >= bestD ) continue;
							const gy = hf ? hf.at( c.x, c.z ) : 0;
							Probe.set( c.x, gy + 100, c.z );
							const hit = world.collision.raycast( Probe, Down, 110 );
							if ( hit && hit.point.y > gy + 1.5 ) continue; // точка под крышей
							bestD = d;
							sx = c.x;
							sz = c.z;
							yaw = Math.atan2( - c.dx, - c.dz );

						}

						const gy = hf ? hf.at( sx, sz ) : 0;
						sim.player.pos.set( sx, gy + 2.0, sz );
						sim.player.vel.set( 0, 0, 0 );
						g.forceView = { yaw, pitch: - 0.02 };

					} else {

						const gy = hf ? hf.at( sp.x, sp.z ) : 0;
						sim.player.pos.set( sp.x, gy + 250, sp.z );
						sim.player.vel.set( 0, 0, 0 );
						g.forceView = { yaw: 0.3, pitch: - 0.55 };

					}

					// Прогрев до стабилизации стриминга (до 60 кадров или пока geometries не перестанет меняться 5 кадров подряд)
					let prevGeo = - 1, stable = 0;
					for ( let i = 0; i < 60; i ++ ) {

						await raf();
						g.advance( 1, 1 / 72 );
						renderer.render( scene, camera );
						const curGeo = renderer.info.memory.geometries;
						if ( curGeo === prevGeo ) {

							if ( ++ stable >= 5 ) break;

						} else {

							prevGeo = curGeo;
							stable = 0;

						}

					}

					// 30 замерных кадров
					const times: number[] = [];
					for ( let i = 0; i < 30; i ++ ) {

						await raf();
						const t0 = performance.now();
						g.advance( 1, 1 / 72 );
						renderer.render( scene, camera );
						times.push( performance.now() - t0 );

					}

					const sorted = [ ...times ].sort( ( a, b ) => a - b );
					const avg = times.reduce( ( a, b ) => a + b, 0 ) / times.length;
					const p95 = sorted[ Math.min( sorted.length - 1, Math.floor( sorted.length * 0.95 ) ) ];
					const max = sorted[ sorted.length - 1 ];
					return {
						triangles: renderer.info.render.triangles,
						calls: renderer.info.render.calls,
						avgFrameMs: +avg.toFixed( 3 ),
						p95FrameMs: +p95.toFixed( 3 ),
						maxFrameMs: +max.toFixed( 3 ),
					};

				}, viewName );

				const shotRel = `${SHOTS.replace( process.cwd() + '/', '' )}/${tag}-${mapName}-${viewName}.png`;
				await page.screenshot( { path: path.join( SHOTS, `${tag}-${mapName}-${viewName}.png` ) } );
				views[ viewName ] = { ...viewStat, screenshot: shotRel };

			}

			result.views = views;

			// Шаг 5: пролёт 3 км по прямой (~100 м/с, 62 кадра × 0.5 с = 31 с)
			result.flight = await page.evaluate( async () => {

				const g = window.__game;
				const { sim, world, input, renderer, scene, camera, desktop } = g;
				const hf = world.collision.ground;
				const b = world.bounds || { minZ: - 1800, maxZ: 1800 };
				const sp = world.spawn;
				const startZ = Math.min( b.maxZ - 200, sp.z + 1500 );
				const gy = hf ? hf.at( sp.x, startZ ) : 0;

				sim.setMode( 'flight' );
				sim.player.pos.set( sp.x, gy + 120, startZ );
				sim.player.vel.set( 0, 0, - 100 );
				g.forceView = { yaw: 0, pitch: 0 };
				desktop.buttons.clear();
				desktop.keys.clear();
				desktop.buttons.add( 0 );
				desktop.buttons.add( 2 );

				const raf = () => new Promise<void>( ( r ) => requestAnimationFrame( () => r() ) );
				await raf();
				g.advance( 1, 1 / 72 );

				const pStart = sim.player.pos.clone();
				const frameTimes: number[] = [];
				let physicsTotalMs = 0;
				let physicsSteps = 0;

				for ( let f = 0; f < 62; f ++ ) {

					const pt0 = performance.now();
					for ( let s = 0; s < 35; s ++ ) sim.step( input, 1 / 72 );
					physicsTotalMs += performance.now() - pt0;
					physicsSteps += 35;

					await raf();
					const ft0 = performance.now();
					g.advance( 1, 1 / 72 );
					renderer.render( scene, camera );
					frameTimes.push( performance.now() - ft0 );

				}

				desktop.buttons.clear();
				const sorted = [ ...frameTimes ].sort( ( a, b ) => a - b );
				const avgFrameMs = frameTimes.reduce( ( a, b ) => a + b, 0 ) / frameTimes.length;
				const p95FrameMs = sorted[ Math.min( sorted.length - 1, Math.floor( sorted.length * 0.95 ) ) ];
				const maxFrameMs = sorted[ sorted.length - 1 ];
				const mem = ( performance as any ).memory;

				return {
					distanceM: +pStart.distanceTo( sim.player.pos ).toFixed( 1 ),
					endSpeedKmh: Math.round( sim.player.vel.length() * 3.6 ),
					physicsSteps,
					physicsMsPerFrame: +( physicsTotalMs / physicsSteps ).toFixed( 4 ),
					avgFrameMs: +avgFrameMs.toFixed( 3 ),
					p95FrameMs: +p95FrameMs.toFixed( 3 ),
					maxFrameMs: +maxFrameMs.toFixed( 3 ),
					endTriangles: renderer.info.render.triangles,
					endCalls: renderer.info.render.calls,
					endGeometries: renderer.info.memory.geometries,
					endUsedHeapMB: mem ? +( mem.usedJSHeapSize / 1048576 ).toFixed( 2 ) : null,
				};

			} );

			// Шаг 6: проверка разрушения зданий у старта (в самом конце, после скриншотов!)
			const destroyRes = await page.evaluate( () => {

				const g = window.__game;
				const sp = g.world.spawn;
				const t0 = performance.now();
				const removed = g.world.removeBuildingsInRadius( sp.x, sp.z, 80 );
				const ms = performance.now() - t0;
				return { ms: +ms.toFixed( 2 ), count: removed.count };

			} );
			result.destroyBuildingMs = destroyRes.ms;
			result.destroyedCount = destroyRes.count;

			if ( consoleErrors.length ) {

				result.status = 'error';
				result.error = `Ошибки консоли/страницы: ${consoleErrors.join( '; ' )}`;

			}

		} catch ( e ) {

			const msg = ( e as Error ).message || String( e );
			result.status = /Timeout/i.test( msg ) ? 'timeout' : 'error';
			result.error = msg;
			if ( ! result.lastStage && lastPolledStage ) result.lastStage = lastPolledStage;
			if ( ! result.stagesMs && lastPolledStages.length ) {

				result.stagesMs = summarizeStages( lastPolledStages, lastPolledStages[ lastPolledStages.length - 1 ].atMs ).stagesMs;

			}

		} finally {

			await ctx.close().catch( () => {} );

		}

		results[ mapName ] = result;
		console.log( `[${mapName}] status=${result.status} load=${result.loadTimeMs ?? '-'}ms heap=${result.memory?.usedJSHeapMB ?? '-'}MB destroy=${result.destroyBuildingMs ?? '-'}ms` );
		if ( result.error ) console.log( `  error: ${result.error}` );

	}

} finally {

	await browser.close().catch( () => {} );
	server.stop();

}

const report = {
	tag,
	timestamp: new Date().toISOString(),
	chromePath,
	rendererMode: useSwiftShader ? 'swiftshader' : 'native',
	maps: results,
};

fs.mkdirSync( path.dirname( path.resolve( outFile ) ), { recursive: true } );
fs.writeFileSync( outFile, JSON.stringify( report, null, 2 ) );
console.log( `\nОтчёт сохранён: ${outFile}` );

for ( const [ name, r ] of Object.entries( results ) ) {

	console.log( `\n--- ${name} (${r.status}) ---` );
	console.log( `  Размер: ${r.fileSizeMB} МБ${r.v2SizeMB !== undefined ? ` (v2: ${r.v2SizeMB} МБ)` : ''} · ${r.mapSizeKm} км` );
	console.log( `  Объекты: bld=${r.counts.buildings}, roads=${r.counts.roads}, bar=${r.counts.barriers}, area=${r.counts.areas}, trees=${r.counts.worldTrees ?? r.counts.dataTrees}` );
	console.log( `  Чтение пакета: Bun=${r.readPackageMs.bun}ms, Browser=${r.readPackageMs.browser ?? '-'}ms · Полная загрузка=${r.loadTimeMs ?? '-'}ms` );
	if ( r.stagesMs ) console.log( `  Стадии:`, r.stagesMs );
	if ( r.memory ) console.log( `  Память: heap=${r.memory.usedJSHeapMB ?? '-'} МБ (steady=${r.memory.steadyUsedJSHeapMB ?? '-'} МБ), geo=${r.memory.geometries} (steady=${r.memory.steadyGeometries ?? '-'}), tex=${r.memory.textures}` );
	if ( r.views ) {

		for ( const [ vn, v ] of Object.entries( r.views ) ) {

			console.log( `  Ракурс ${vn}: tris=${v.triangles}, calls=${v.calls}, avg=${v.avgFrameMs}ms, p95=${v.p95FrameMs}ms` );

		}

	}

	if ( r.flight ) console.log( `  Полёт 3 км: dist=${r.flight.distanceM}м, phys=${r.flight.physicsMsPerFrame}ms/step, avg=${r.flight.avgFrameMs}ms, max=${r.flight.maxFrameMs}ms, endTris=${r.flight.endTriangles}, endCalls=${r.flight.endCalls}` );
	if ( r.destroyBuildingMs !== undefined ) console.log( `  removeBuildingsInRadius(80м): ${r.destroyBuildingMs}ms (удалено ${r.destroyedCount})` );
	if ( r.consoleErrors.length ) console.log( `  Ошибки консоли (${r.consoleErrors.length}):`, r.consoleErrors );
	if ( r.externalImageryErrors.length ) console.log( `  Внешние ошибки спутника (${r.externalImageryErrors.length})` );

}
