import { test } from 'bun:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as THREE from 'three';
import { CFG } from '../src/config.ts';
import { GameAudio } from '../src/audio.ts';
import { validateModManifest, type ModManifest } from '../src/mods/format.ts';
import { openFlymod } from '../src/mods/package.ts';
import { ModManager } from '../src/mods/manager.ts';
import { formatKeyLabel } from '../src/mods/api.ts';
import { wheelSectorAngles, pickWheelIndex } from '../src/render/actionWheel.ts';
import { packModDir } from '../scripts/lib/flymod.ts';
import { HeightField, MAX_CRATERS } from '../src/physics/heightfield.ts';
import { CollisionWorld } from '../src/physics/collision.ts';
import { Simulation } from '../src/physics/sim.ts';
import { BUILTIN_HEROES } from '../src/builtin/index.ts';
import { createTestCity } from '../src/world/testCity.ts';
import { createCraterUniforms, syncCraterUniforms } from '../src/world/crater.ts';
import type { GameWorld } from '../src/world/world.ts';
import type { Banner } from '../src/render/hud.ts';
import type { VRMenu } from '../src/render/vrMenu.ts';

const tmp = fs.mkdtempSync( path.join( os.tmpdir(), 'flymod-test-' ) );

function manifest( extra: Record<string, unknown> = {} ) {

	return {
		format: 'flymod',
		version: 1,
		id: 'demo-mod',
		title: 'Демо мод',
		description: 'Тест',
		author: 'Test',
		modVersion: '1.0.0',
		entry: 'mod.js',
		...extra,
	} as ModManifest;

}

// Минимальная заглушка 2D canvas для вызова createTestCity() в Bun без браузера
function withMockCanvas<T>( fn: () => T | Promise<T> ): Promise<T> {

	const prevDoc = ( globalThis as { document?: unknown } ).document;
	const ctx = {
		fillStyle: '',
		strokeStyle: '',
		globalAlpha: 1,
		lineWidth: 1,
		fillRect() {},
		clearRect() {},
		strokeRect() {},
		beginPath() {},
		moveTo() {},
		lineTo() {},
		quadraticCurveTo() {},
		ellipse() {},
		arc() {},
		stroke() {},
		fill() {},
		save() {},
		restore() {},
		createLinearGradient: () => ( { addColorStop() {} } ),
		createImageData: ( w: number, h: number ) => ( { data: new Uint8ClampedArray( w * h * 4 ), width: w, height: h } ),
		getImageData: ( _x: number, _y: number, w: number, h: number ) => ( { data: new Uint8ClampedArray( w * h * 4 ), width: w, height: h } ),
		putImageData() {},
	};
	( globalThis as { document: unknown } ).document = {
		createElement: ( tag: string ) => tag === 'canvas' ? { width: 0, height: 0, getContext: () => ctx } : {},
	};
	return Promise.resolve().then( fn ).finally( () => {

		if ( prevDoc === undefined ) delete ( globalThis as { document?: unknown } ).document;
		else ( globalThis as { document: unknown } ).document = prevDoc;

	} );

}

function makeMockHost( worldRef: { current: GameWorld | null }, simRef: { current: Simulation | null } ) {

	const scene = new THREE.Scene();
	const camera = new THREE.PerspectiveCamera( 75, 1, 0.1, 5000 );
	const banners: { title: string; subtitle: string; seconds: number }[] = [];
	const banner = {
		show( title: string, subtitle = '', seconds = 2.5 ) {

			banners.push( { title, subtitle, seconds } );

		},
	} as unknown as Banner;
	const host = {
		scene,
		renderer: {} as THREE.WebGLRenderer,
		camera,
		menu: {} as VRMenu,
		audio: new GameAudio(),
		banner,
		CFG,
		getWorld: () => worldRef.current,
		getSim: () => simRef.current,
		getVehicles: () => null,
		getSeated: () => null,
		getLookDirection: ( out: THREE.Vector3 ) => out.set( 0, 0, - 1 ),
		getGame: () => null,
	};
	return { host, banners, scene, camera };

}

test( 'manifest .flymod: проверка валидации и ошибок на русском', () => {

	const files = new Set( [ 'manifest.json', 'mod.js', 'data/cfg.json' ] );
	assert.deepEqual( validateModManifest( manifest(), files ).errors, [] );

	const bad = ( m: unknown ) => validateModManifest( m, files ).errors.join( ' | ' );
	assert.match( bad( null ), /объект JSON/ );
	assert.match( bad( manifest( { format: 'flymap' } ) ), /format/ );
	assert.match( bad( manifest( { version: 3 } ) ), /обнови игру/ );
	assert.match( bad( manifest( { id: 'Плохой_ID' } ) ), /id/ );
	assert.match( bad( manifest( { title: '' } ) ), /title/ );
	assert.match( bad( manifest( { entry: 'mod.ts' } ) ), /\.js или \.mjs/ );
	assert.match( bad( manifest( { entry: '../evil.js' } ) ), /относительный путь/ );
	assert.match( bad( manifest( { entry: 'missing.js' } ) ), /нет файла missing\.js/ );

} );

test( 'пакет .flymod: сборка папкой и чтение через openFlymod', async () => {

	const modDir = path.join( tmp, 'hello-mod' );
	fs.mkdirSync( path.join( modDir, 'sub' ), { recursive: true } );
	fs.writeFileSync( path.join( modDir, 'manifest.json' ), JSON.stringify( manifest( { id: 'hello-mod', title: 'Привет' } ) ) );
	fs.writeFileSync( path.join( modDir, 'mod.js' ), 'export function activate( api ) { api.ui.showBanner( "OK" ); }\n' );
	fs.writeFileSync( path.join( modDir, 'sub', 'info.json' ), '{"hello":42}' );

	const out = path.join( tmp, 'hello-mod.flymod' );
	const packed = packModDir( modDir, out );
	assert.equal( packed.count, 3 );

	const pkg = await openFlymod( await fs.openAsBlob( out ) );
	assert.equal( pkg.manifest.id, 'hello-mod' );
	assert.equal( pkg.warnings.length, 0 );
	assert.ok( pkg.has( 'sub/info.json' ) );
	assert.deepEqual( await pkg.json( 'sub/info.json' ), { hello: 42 } );
	assert.match( await pkg.text( 'mod.js' ), /activate/ );

} );

test( 'HeightField и CollisionWorld: кратер на плоской земле и на DEM-рельефе', () => {

	// 1. Плоский рельеф (как testCity, step = 2e6)
	const flat = HeightField.flat( 0 );
	flat.addCrater( { x: 100, z: - 50, radius: 40, depth: 20 } );
	assert.equal( flat.isFlat, false );
	assert.equal( flat.baseAt( 100, - 50 ), 0 );
	assert.ok( Math.abs( flat.at( 100, - 50 ) + 20 ) < 1e-6, 'дно кратера ровно на -20 м' );
	assert.equal( flat.at( 200, - 50 ), 0, 'снаружи кратера без изменений' );

	// Нормаль на склоне кратера вычисляется с малым шагом (а не 1,000 км!)
	const nWall = flat.normal( 135, - 50, new THREE.Vector3() );
	assert.ok( nWall.x < - 0.3 && nWall.y > 0.1, `нормаль на восточной стенке смотрит внутрь (-X) и вверх: ${nWall.toArray()}` );

	const cw = new CollisionWorld();
	cw.ground = flat;
	const hitFloor = cw.raycastGround( new THREE.Vector3( 100, 50, - 50 ), new THREE.Vector3( 0, - 1, 0 ), 200 );
	assert.ok( hitFloor );
	assert.ok( Math.abs( hitFloor.point.y + 20 ) < 0.05, `луч попал в дно кратера: y=${hitFloor.point.y}` );

	const hitWall = cw.raycastGround( new THREE.Vector3( 100, - 5, - 50 ), new THREE.Vector3( 1, - 0.1, 0 ).normalize(), 100 );
	assert.ok( hitWall, 'луч изнутри кратера попадает в стенку' );
	assert.ok( hitWall.point.x > 120 && hitWall.point.x < 141, `точка на стенке: x=${hitWall.point.x}` );

	const sphere = new THREE.Vector3( 100, - 22, - 50 );
	assert.ok( cw.collideSphere( sphere, 1 ), 'сфера выталкивается со дна кратера' );
	assert.ok( Math.abs( sphere.y + 19 ) < 0.05 );

	// 2. Наклонный DEM-рельеф
	const dem = new HeightField( 0, 0, 100, 3, Float32Array.from( [ 10, 20, 30, 10, 20, 30, 10, 20, 30 ] ) );
	dem.addCrater( { x: 50, z: 50, radius: 20, depth: 12 } );
	assert.ok( Math.abs( dem.baseAt( 50, 50 ) - 20 ) < 1e-6 );
	assert.ok( Math.abs( dem.at( 50, 50 ) - 8 ) < 1e-6 );

} );

test( 'testCity: удаление зданий, деревьев и вырезание кратера обновляет физику и меши', async () => {

	await withMockCanvas( () => {

		const world = createTestCity( { anisotropy: 1 } );
		const initialBuildings = world.buildingCount;
		assert.ok( initialBuildings > 50 );

		// Луч сверху в центр города не встречает преград на улице (0, 0), но рядом в квартале (40, 40) есть дома
		const beforeTrees = world.trees.count;
		assert.ok( beforeTrees > 0 );

		const remB = world.removeBuildingsInRadius( 40, 40, 120 );
		assert.ok( remB.count > 0, `удалено зданий: ${remB.count}` );
		assert.equal( world.buildingCount, initialBuildings - remB.count );
		assert.ok( remB.mesh.children.length > 0, 'возвращён меш унесённых зданий' );

		// Физической коллизии удалённых зданий больше нет
		const bCenter = remB.specs[ 0 ].outer[ 0 ];
		const rayUp = world.collision.raycast( new THREE.Vector3( bCenter[ 0 ] + 2, 500, bCenter[ 1 ] + 2 ), new THREE.Vector3( 0, - 1, 0 ), 500 );
		assert.ok( rayUp && rayUp.object === null, 'после удаления здания луч уходит до земли' );

		// Парк в testCity находится при bi=-1, bj=1 -> x in [-69, -11], z in [91, 149]
		const remT = world.removeTreesInRadius( - 40, 120, 80 );
		assert.equal( remT.count, beforeTrees );
		world.trees.restoreAll();
		for ( let i = 0; i < world.trees.count; i ++ ) assert.equal( world.trees.standing( i ), false, 'удалённые деревья не воскресают' );

		const crater = world.carveCrater( { x: 40, z: 40, radius: 90, depth: 35 } );
		assert.equal( crater.groundY, 0 );
		assert.ok( world.collision.ground!.at( 40, 40 ) < - 34 );

	} );

} );

test( 'ModManager: загрузка, экшены, горячие клавиши, изоляция ошибок и выгрузка', async () => {

	await withMockCanvas( async () => {

		const modDir = path.join( tmp, 'test-runtime-mod' );
		fs.mkdirSync( modDir, { recursive: true } );
		fs.writeFileSync( path.join( modDir, 'manifest.json' ), JSON.stringify( manifest( { id: 'runtime-mod', title: 'Рантайм' } ) ) );
		fs.writeFileSync( path.join( modDir, 'mod.js' ), `
			export function activate( api ) {
				let ticks = 0;
				let unloaded = false;
				api.onWorldLoad( ( w ) => {
					api.ui.showBanner( 'loaded:' + w.raw.name );
				} );
				api.onWorldUnload( () => { unloaded = true; } );
				api.onUpdate( ( dt ) => {
					ticks += dt;
					if ( ticks > 0.05 && ticks < 0.1 ) throw new Error( 'boom-update' );
				} );
				api.addAction( {
					id: 'ping',
					label: 'Пинг',
					key: 'KeyP',
					run() { api.ui.showBanner( 'pong:' + unloaded ); },
				} );
				api.addAction( {
					id: 'crash',
					label: 'Краш',
					run() { throw new Error( 'boom-action' ); },
				} );
			}
		` );
		const zipPath = path.join( tmp, 'runtime-mod.flymod' );
		packModDir( modDir, zipPath );

		const world = createTestCity( { anisotropy: 1 } );
		const sim = new Simulation( world.collision, CFG, BUILTIN_HEROES );
		const worldRef = { current: world as GameWorld | null };
		const simRef = { current: sim as Simulation | null };
		const { host, banners } = makeMockHost( worldRef, simRef );
		const mgr = new ModManager( host );

		const pkg = await openFlymod( await fs.openAsBlob( zipPath ) );
		assert.equal( await mgr.activatePackage( pkg ), true );
		assert.ok( banners.some( ( b ) => b.title === 'loaded:Тестовый город' ), 'onWorldLoad сработал сразу при активации' );

		assert.equal( mgr.actions().length, 2 );
		assert.equal( mgr.runKey( 'KeyP' ), true );
		assert.ok( banners.some( ( b ) => b.title === 'pong:false' ) );

		// Ошибка в экшене изолируется
		assert.equal( mgr.runAction( 'crash' ), true );
		assert.ok( banners.some( ( b ) => b.title.includes( 'Ошибка мода' ) && b.subtitle.includes( 'boom-action' ) ) );

		// Ошибка в onUpdate изолируется и не роняет цикл
		mgr.update( 0.06 );
		const errCount = banners.filter( ( b ) => b.subtitle.includes( 'boom-update' ) ).length;
		assert.equal( errCount, 1 );
		mgr.update( 0.02 );
		assert.equal( banners.filter( ( b ) => b.subtitle.includes( 'boom-update' ) ).length, 1, 'сломанный onUpdate больше не спамит' );

		mgr.notifyWorldUnload();
		mgr.runAction( 'runtime-mod:ping' );
		assert.ok( banners.some( ( b ) => b.title === 'pong:true' ) );

		mgr.disposeAll();
		assert.equal( mgr.actions().length, 0 );

	} );

} );

test( 'реальный пакет mods/ufo-abduction: сборка, валидация и полный цикл похищения', async () => {

	await withMockCanvas( async () => {

		const modDir = path.resolve( 'mods/ufo-abduction' );
		assert.ok( fs.existsSync( modDir ), 'mods/ufo-abduction должен существовать' );

		const file = path.join( tmp, 'ufo-abduction.flymod' );
		packModDir( modDir, file );

		try {

			const pkg = await openFlymod( await fs.openAsBlob( file ) );
			assert.equal( pkg.manifest.id, 'ufo-abduction' );
			assert.equal( pkg.warnings.length, 0 );

			const world = createTestCity( { anisotropy: 1 } );
			const sim = new Simulation( world.collision, CFG, BUILTIN_HEROES );
			sim.setSpawn( world.spawn );
			sim.respawn();
			const worldRef = { current: world as GameWorld | null };
			const simRef = { current: sim as Simulation | null };
			const { host, banners } = makeMockHost( worldRef, simRef );
			const mgr = new ModManager( host );

			assert.equal( await mgr.activatePackage( pkg ), true );
			const acts = mgr.actions();
			assert.equal( acts.length, 1 );
			assert.equal( acts[ 0 ].id, 'spawn-ufo' );
			assert.equal( acts[ 0 ].key, 'KeyU' );

			const beforeBuildings = world.buildingCount;
			assert.equal( mgr.runAction( 'spawn-ufo' ), true );
			assert.ok( world.group.getObjectByName( 'ufo-abduction' ), 'группа НЛО добавлена в мир' );

			// Прогоняем 13 секунд симуляции (шагом 0.1 с)
			for ( let i = 0; i < 130; i ++ ) mgr.update( 0.1 );

			assert.ok( world.buildingCount < beforeBuildings, `здания вырезаны: было ${beforeBuildings}, стало ${world.buildingCount}` );
			assert.ok( world.collision.ground!.craters.length === 1, 'кратер создан в HeightField' );
			assert.ok( banners.some( ( b ) => b.title === 'ПОХИЩЕНО!' ), 'показан финальный баннер' );
			assert.equal( world.group.getObjectByName( 'ufo-abduction' ), undefined, 'временные объекты НЛО убраны после завершения' );

			mgr.disposeAll();

		} finally {

			fs.rmSync( file, { force: true } );

		}

	} );

} );

test( 'кратеры: лимит MAX_CRATERS, синхронизация с мешами и перекрытие кратеров', async () => {

	await withMockCanvas( () => {

		// 1. Лимит MAX_CRATERS в HeightField и syncCraterUniforms
		const hf = HeightField.flat( 0 );
		const uniforms = createCraterUniforms();
		for ( let i = 0; i < MAX_CRATERS + 3; i ++ ) {

			hf.addCrater( { x: i * 100, z: 0, radius: 20, depth: 10 } );

		}

		assert.equal( hf.craters.length, MAX_CRATERS );
		assert.equal( hf.craters[ 0 ].x, 300, 'самые старые кратеры вытесняются первыми' );
		syncCraterUniforms( uniforms, hf.craters );
		assert.equal( uniforms.uCraterCount.value, MAX_CRATERS );
		assert.equal( uniforms.uCraters.value[ 0 ].x, 300 );

		// 2. В мире (createTestCity) вырезание > MAX_CRATERS сохраняет физику и меши в синхроне
		const world = createTestCity( { anisotropy: 1 } );
		const total = MAX_CRATERS + 3;
		for ( let i = 0; i < total; i ++ ) {

			world.carveCrater( { x: - 400 + i * 50, z: 400, radius: 15, depth: 12 } );

		}

		const ground = world.collision.ground!;
		assert.equal( ground.craters.length, MAX_CRATERS );
		assert.equal( world.group.children.filter( ( o ) => o.name === 'crater' ).length, MAX_CRATERS );
		assert.equal( ground.at( - 400, 400 ), 0, 'вытесненный первый кратер больше не режет рельеф' );
		assert.ok( ground.at( - 400 + ( total - 1 ) * 50, 400 ) < - 11, 'последний кратер активен' );

		// 3. Перекрывающиеся кратеры: юбка и пересчёт перекрытого старого меша
		const overlapWorld = createTestCity( { anisotropy: 1 } );
		const og = overlapWorld.collision.ground!;
		const c1 = overlapWorld.carveCrater( { x: 0, z: 0, radius: 100, depth: 40 } );
		const c2 = overlapWorld.carveCrater( { x: 80, z: 0, radius: 100, depth: 40 } );

		const checkMesh = ( mesh: THREE.Mesh, label: string ) => {

			const pos = mesh.geometry.getAttribute( 'position' ) as THREE.BufferAttribute;
			for ( let i = 0; i < pos.count; i ++ ) {

				const x = pos.getX( i );
				const y = pos.getY( i );
				const z = pos.getZ( i );
				const surf = og.at( x, z );
				assert.ok( y <= surf + 1e-4, `${label}: вершина (${x.toFixed( 1 )}, ${z.toFixed( 1 )}) не торчит выше поверхности (${y.toFixed( 2 )} <= ${surf.toFixed( 2 )})` );
				assert.ok( y >= surf - 0.25, `${label}: вершина не проваливается глубже юбки (${y.toFixed( 2 )} >= ${( surf - 0.25 ).toFixed( 2 )})` );

			}

		};

		checkMesh( c1.mesh, 'старый кратер после перекрытия' );
		checkMesh( c2.mesh, 'новый перекрывающий кратер' );

		// Юбка c2 в точке (-20.8, 0) внутри c1 должна опуститься в c1, а не висеть у baseAt - 0.18
		const pos2 = c2.mesh.geometry.getAttribute( 'position' ) as THREE.BufferAttribute;
		let minSkirtY = Infinity;
		for ( let i = 0; i < pos2.count; i ++ ) {

			if ( pos2.getY( i ) < minSkirtY && Math.hypot( pos2.getX( i ) - 80, pos2.getZ( i ) ) > 100.1 ) {

				minSkirtY = pos2.getY( i );

			}

		}

		assert.ok( minSkirtY < - 10, `юбка нового кратера внутри старого опущена до дна старого: ${minSkirtY}` );

	} );

} );

test( 'ModManager: startup активирует только установленные моды, а installFromUrl ставит и активирует ровно один раз', async () => {

	const modDir = path.join( tmp, 'url-single-mod' );
	fs.mkdirSync( modDir, { recursive: true } );
	fs.writeFileSync( path.join( modDir, 'manifest.json' ), JSON.stringify( manifest( { id: 'url-single-mod', title: 'URL Mod' } ) ) );
	fs.writeFileSync( path.join( modDir, 'mod.js' ), 'export function activate( api ) { api.ui.showBanner( "activated" ); }\n' );
	const zipPath = path.join( tmp, 'url-single-mod.flymod' );
	packModDir( modDir, zipPath );
	const zipBytes = fs.readFileSync( zipPath );

	const records = new Map<string, unknown>();
	const makeReq = <T>( run: () => T ) => {

		const req: { result?: T; onsuccess?: () => void; onerror?: () => void } = {};
		queueMicrotask( () => {

			req.result = run();
			req.onsuccess?.();

		} );
		return req;

	};

	const prevIDB = ( globalThis as { indexedDB?: unknown } ).indexedDB;
	const prevFetch = globalThis.fetch;
	let fetchCalls = 0;

	( globalThis as { indexedDB: unknown } ).indexedDB = {
		open: () => {

			const openReq: {
				result?: unknown;
				onupgradeneeded?: () => void;
				onsuccess?: () => void;
				onerror?: () => void;
			} = {};
			const db = {
				createObjectStore() {},
				transaction: () => {

					const txObj: {
						oncomplete?: () => void;
						onerror?: () => void;
						onabort?: () => void;
						objectStore: () => unknown;
					} = {
						objectStore: () => ( {
							getAll: () => makeReq( () => [ ...records.values() ] ),
							get: ( id: string ) => makeReq( () => records.get( id ) ),
							put: ( val: { id: string } ) => makeReq( () => {

								records.set( val.id, val );
								return val.id;

							} ),
							delete: ( id: string ) => makeReq( () => {

								records.delete( id );

							} ),
						} ),
					};
					queueMicrotask( () => queueMicrotask( () => txObj.oncomplete?.() ) );
					return txObj;

				},
			};
			openReq.result = db;
			queueMicrotask( () => {

				openReq.onupgradeneeded?.();
				openReq.onsuccess?.();

			} );
			return openReq;

		},
	};
	globalThis.fetch = ( async () => {

		fetchCalls ++;
		return new Response( zipBytes, { status: 200 } );

	} ) as unknown as typeof fetch;

	try {

		const { host, banners } = makeMockHost( { current: null }, { current: null } );
		const mgr = new ModManager( host );

		// startup() не скачивает и не исполняет удалённые моды без действия пользователя
		await ( mgr.startup as ( opts?: Record<string, unknown> ) => Promise<void> )( { modUrl: 'https://example.test/url-single-mod.flymod' } );
		assert.equal( fetchCalls, 0 );
		assert.equal( mgr.runtimes.has( 'url-single-mod' ), false );
		assert.equal( mgr.list().length, 0 );
		assert.equal( banners.length, 0 );

		// Явный installFromUrl() скачивает, сохраняет и активирует ровно один раз
		await mgr.installFromUrl( 'https://example.test/url-single-mod.flymod' );
		assert.equal( fetchCalls, 1 );
		assert.equal( mgr.runtimes.has( 'url-single-mod' ), true );
		assert.equal( mgr.list().length, 1 );
		assert.equal( mgr.list()[ 0 ].builtin, false );
		assert.equal( banners.filter( ( b ) => b.title === 'activated' ).length, 1 );
		mgr.disposeAll();

		// Повторный startup() активирует уже установленный мод из IndexedDB без повторного fetch
		const { host: host2, banners: banners2 } = makeMockHost( { current: null }, { current: null } );
		const mgr2 = new ModManager( host2 );
		await mgr2.startup();
		assert.equal( fetchCalls, 1 );
		assert.equal( mgr2.runtimes.has( 'url-single-mod' ), true );
		assert.equal( mgr2.list().length, 1 );
		assert.equal( banners2.filter( ( b ) => b.title === 'activated' ).length, 1 );
		mgr2.disposeAll();

	} finally {

		globalThis.fetch = prevFetch;
		if ( prevIDB === undefined ) delete ( globalThis as { indexedDB?: unknown } ).indexedDB;
		else ( globalThis as { indexedDB: unknown } ).indexedDB = prevIDB;

	}

} );

test( 'ActionWheel: углы секторов и выбор по стику для n = 1, 2, 3, 4, 6', () => {

	assert.deepEqual( wheelSectorAngles( 0 ), [] );

	// n = 1: один сектор строго вверх (-π/2 ± 60°), остальное — пустая зона отмены
	const s1 = wheelSectorAngles( 1 );
	assert.equal( s1.length, 1 );
	assert.ok( Math.abs( s1[ 0 ].angle + Math.PI / 2 ) < 1e-6 );
	assert.ok( Math.abs( s1[ 0 ].halfSpan - Math.PI / 3 ) < 1e-6 );

	assert.equal( pickWheelIndex( 1, 0, 0 ), - 1, 'мертвая зона в центре' );
	assert.equal( pickWheelIndex( 1, 0, 0.2 ), - 1, 'внутри deadzone 0.35' );
	assert.equal( pickWheelIndex( 1, 0, 1 ), 0, 'стик вверх выбирает 0' );
	assert.equal( pickWheelIndex( 1, 1, 0 ), - 1, 'вправо при n=1 — пустая зона' );
	assert.equal( pickWheelIndex( 1, - 1, 0 ), - 1, 'влево при n=1 — пустая зона' );
	assert.equal( pickWheelIndex( 1, 0, - 1 ), - 1, 'вниз при n=1 — пустая зона' );

	// n = 2: 0 = вверх, 1 = вправо
	const s2 = wheelSectorAngles( 2 );
	assert.equal( s2.length, 2 );
	assert.equal( pickWheelIndex( 2, 0, 1 ), 0 );
	assert.equal( pickWheelIndex( 2, 1, 0 ), 1 );
	assert.equal( pickWheelIndex( 2, - 1, 0 ), - 1 );
	assert.equal( pickWheelIndex( 2, 0, - 1 ), - 1 );

	// n = 3: 0 = вверх, 1 = вправо, 2 = влево
	const s3 = wheelSectorAngles( 3 );
	assert.equal( s3.length, 3 );
	assert.equal( pickWheelIndex( 3, 0, 1 ), 0 );
	assert.equal( pickWheelIndex( 3, 1, 0 ), 1 );
	assert.equal( pickWheelIndex( 3, - 1, 0 ), 2 );
	assert.equal( pickWheelIndex( 3, 0, - 1 ), - 1 );

	// n = 4: 0 = вверх, 1 = вправо, 2 = влево, 3 = вниз
	const s4 = wheelSectorAngles( 4 );
	assert.equal( s4.length, 4 );
	assert.equal( pickWheelIndex( 4, 0, 0.1 ), - 1 );
	assert.equal( pickWheelIndex( 4, 0, 1 ), 0 );
	assert.equal( pickWheelIndex( 4, 1, 0 ), 1 );
	assert.equal( pickWheelIndex( 4, - 1, 0 ), 2 );
	assert.equal( pickWheelIndex( 4, 0, - 1 ), 3 );

	// n = 6: равномерно по 60° по часовой стрелке, начиная с вверх (-π/2)
	const s6 = wheelSectorAngles( 6 );
	assert.equal( s6.length, 6 );
	assert.ok( Math.abs( s6[ 0 ].angle + Math.PI / 2 ) < 1e-6 );
	assert.ok( Math.abs( s6[ 3 ].angle - Math.PI / 2 ) < 1e-6 );
	assert.equal( pickWheelIndex( 6, 0, 0 ), - 1 );
	assert.equal( pickWheelIndex( 6, 0, 1 ), 0, 'n=6 вверх -> 0' );
	assert.equal( pickWheelIndex( 6, Math.cos( Math.PI / 6 ), Math.sin( Math.PI / 6 ) ), 1, 'n=6 вверх-вправо -> 1' );
	assert.equal( pickWheelIndex( 6, Math.cos( - Math.PI / 6 ), Math.sin( - Math.PI / 6 ) ), 2, 'n=6 вниз-вправо -> 2' );
	assert.equal( pickWheelIndex( 6, 0, - 1 ), 3, 'n=6 вниз -> 3' );
	assert.equal( pickWheelIndex( 6, - Math.cos( Math.PI / 6 ), - Math.sin( Math.PI / 6 ) ), 4, 'n=6 вниз-влево -> 4' );
	assert.equal( pickWheelIndex( 6, - Math.cos( Math.PI / 6 ), Math.sin( Math.PI / 6 ) ), 5, 'n=6 вверх-влево -> 5' );

} );

test( 'formatKeyLabel: форматирование кодов клавиш для HUD', () => {

	assert.equal( formatKeyLabel( 'KeyU' ), 'U' );
	assert.equal( formatKeyLabel( 'KeyA' ), 'A' );
	assert.equal( formatKeyLabel( 'Digit3' ), '3' );
	assert.equal( formatKeyLabel( 'Digit5' ), '5' );
	assert.equal( formatKeyLabel( 'Space' ), 'Space' );
	assert.equal( formatKeyLabel( 'F1' ), 'F1' );
	assert.equal( formatKeyLabel( 'ShiftLeft' ), 'Shift' );

} );
