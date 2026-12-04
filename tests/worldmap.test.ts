import { test } from 'bun:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as THREE from 'three';
import { CFG } from '../src/config.ts';
import { GameAudio } from '../src/audio.ts';
import {
	atlasToWorld,
	compassHeading,
	compassText,
	formatDistance,
	radarRangeFor,
	viewToWorld,
	worldToAtlas,
	worldToView,
	type MapMarker,
} from '../src/render/worldMap.ts';
import { createTestCity } from '../src/world/testCity.ts';
import { createPackageWorld } from '../src/world/osmWorld.ts';
import { encodeTerrainQ16, encodeWorld } from '../src/world/flymap/binary.ts';
import { openFlymap } from '../src/world/flymap/package.ts';
import type { Manifest, WorldData } from '../src/world/flymap/format.ts';
import { writePackage, type PackageFile } from '../scripts/lib/flymap.ts';
import { ModManager } from '../src/mods/manager.ts';
import { openFlymod } from '../src/mods/package.ts';
import { packModDir } from '../scripts/lib/flymod.ts';
import type { ModManifest } from '../src/mods/format.ts';
import type { Banner } from '../src/render/hud.ts';
import type { VRMenu } from '../src/render/vrMenu.ts';

const tmp = fs.mkdtempSync( path.join( os.tmpdir(), 'worldmap-test-' ) );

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

test( 'worldMap: проекции worldToAtlas / worldToView и ориентация С-З-В-Ю', () => {

	const bounds = { minX: - 500, minZ: - 1000, size: 2000 };
	const size = 1000;

	const [ ax, ay ] = worldToAtlas( 123, - 456, bounds, size );
	const [ rx, rz ] = atlasToWorld( ax, ay, bounds, size );
	assert.ok( Math.abs( rx - 123 ) < 1e-6 );
	assert.ok( Math.abs( rz - ( - 456 ) ) < 1e-6 );

	// Север (-Z) должен быть выше на экране (меньше py), Восток (+X) — правее (больше px)
	const [ , pyNorth ] = worldToAtlas( 0, - 200, bounds, size );
	const [ , pySouth ] = worldToAtlas( 0, 200, bounds, size );
	assert.ok( pyNorth < pySouth, 'север (-Z) выше юга (+Z) в атласе' );

	const [ pxWest ] = worldToAtlas( - 200, 0, bounds, size );
	const [ pxEast ] = worldToAtlas( 200, 0, bounds, size );
	assert.ok( pxEast > pxWest, 'восток (+X) правее запада (-X) в атласе' );

	const view = { cx: 100, cz: - 50, metersPerPx: 2.5 };
	const [ vx, vy ] = worldToView( 250, - 150, view, 800, 600 );
	const [ wx, wz ] = viewToWorld( vx, vy, view, 800, 600 );
	assert.ok( Math.abs( wx - 250 ) < 1e-6 );
	assert.ok( Math.abs( wz - ( - 150 ) ) < 1e-6 );

	const [ , vyNorth ] = worldToView( 100, - 250, view, 800, 600 );
	const [ , vySouth ] = worldToView( 100, 150, view, 800, 600 );
	assert.ok( vyNorth < vySouth, 'север (-Z) выше юга (+Z) во вьюпорте' );

	const [ vxWest ] = worldToView( 0, - 50, view, 800, 600 );
	const [ vxEast ] = worldToView( 200, - 50, view, 800, 600 );
	assert.ok( vxEast > vxWest, 'восток (+X) правее запада (-X) во вьюпорте' );

} );

test( 'worldMap: compassHeading, compassText, formatDistance и radarRangeFor', () => {

	assert.ok( Math.abs( compassHeading( 0, - 1 ) ) < 1e-6 );
	assert.equal( compassText( compassHeading( 0, - 1 ) ), 'С 0°' );

	assert.equal( compassText( compassHeading( 1, - 1 ) ), 'СВ 45°' );
	assert.equal( compassText( compassHeading( 1, 0 ) ), 'В 90°' );
	assert.equal( compassText( compassHeading( 0, 1 ) ), 'Ю 180°' );
	assert.equal( compassText( compassHeading( - 1, 0 ) ), 'З 270°' );

	assert.equal( formatDistance( 85 ), '85 м' );
	assert.equal( formatDistance( 1400 ), '1.4 км' );

	assert.equal( radarRangeFor( 2, 2, null ), 180 );
	const mid = radarRangeFor( 28, 80, null );
	assert.ok( mid > 180 && mid < 900, `средний масштаб: ${mid}` );
	assert.equal( radarRangeFor( 70, 260, null ), 900 );
	assert.equal( radarRangeFor( 70, 260, 350 ), 350 );

} );

test( 'createTestCity: mapData и surfaceHeightAt на улице и на крыше', async () => {

	await withMockCanvas( () => {

		const world = createTestCity( { anisotropy: 1 } );
		assert.ok( world.mapData );
		assert.ok( world.mapData.buildings.length > 50 );
		assert.ok( world.mapData.grid );
		assert.ok( world.surfaceHeightAt );

		assert.equal( world.surfaceHeightAt( 0, 0 ), 0 );

		// Берём центр первого здания — высота поверхности должна быть выше земли
		const b = world.mapData.buildings[ 0 ];
		let cx = 0, cz = 0;
		for ( const [ x, z ] of b.outer ) { cx += x; cz += z; }
		cx /= b.outer.length;
		cz /= b.outer.length;
		const roofY = world.surfaceHeightAt( cx, cz );
		assert.ok( roofY > 5, `крыша в тестовом городе: ${roofY}` );

		world.dispose?.();

	} );

} );

test( 'osmWorld: полные bounds и surfaceHeightAt на далёком здании (>650 м)', async () => {

	await withMockCanvas( async () => {

		const file = path.join( tmp, 'distant-roof.flymap' );
		const worldData: WorldData = {
			buildings: [
				{ o: [ - 15, - 15, 15, - 15, 15, 15, - 15, 15 ], t: 18, l: 6, s: 0, c: 0xdddddd, n: 'Центр' },
				// Здание в 4 км от старта — чанк коллизии ещё не загружен
				{ o: [ 3980, 3980, 4020, 3980, 4020, 4020, 3980, 4020 ], t: 42, l: 14, s: 3, c: 0x9fb3c4, n: 'Дальняя башня' },
			],
			roads: [ { p: [ - 50, 0, 50, 0 ], w: 8, k: 0, m: 1, l: 2 } ],
			areas: [ { o: [ - 100, 30, 100, 30, 100, 130, - 100, 130 ], k: 4 } ],
		};
		const enc = encodeWorld( worldData, { proceduralTrees: false, computedJunctions: true, spawnBuilding: 0 } );
		const res = 9;
		const heights = new Float32Array( res * res ).fill( 10 );
		const m: Manifest = {
			format: 'flymap',
			version: 2,
			id: 'distant-test',
			title: 'Дальний тест',
			origin: { lat: 55.75, lon: 37.62 },
			bounds: { minX: - 2000, minZ: - 2000, size: 8000 },
			spawn: { x: 0, z: 0, building: enc.spawnBuilding },
			world: { path: 'world.bin', encoding: 'bin' },
			terrain: { path: 'terrain.q16', res, encoding: 'q16d' },
		};
		writePackage( file, m, new Map<string, PackageFile>( [
			[ 'world.bin', Buffer.from( enc.bytes ) ],
			[ 'terrain.q16', Buffer.from( encodeTerrainQ16( heights, res ) ) ],
		] ) );

		const pkg = await openFlymap( await fs.openAsBlob( file ) );
		const world = await createPackageWorld( pkg, { anisotropy: 1, nearDetail: true } );

		assert.ok( world.mapData );
		assert.deepEqual( world.mapData.bounds, { minX: - 2000, minZ: - 2000, size: 8000 } );
		assert.equal( world.mapData.buildings.length, 2 );
		assert.equal( world.mapData.buildings[ 1 ].name, 'Дальняя башня' );

		assert.ok( world.surfaceHeightAt );
		// Земля на (3900, 3900) = 10 м, крыша на (4000, 4000) = 10 + 42 = 52 м
		const groundY = world.surfaceHeightAt( 3900, 3900 );
		const farRoofY = world.surfaceHeightAt( 4000, 4000 );
		assert.ok( Math.abs( groundY - 10 ) < 0.1, `земля вдалеке: ${groundY}` );
		assert.ok( Math.abs( farRoofY - 52 ) < 0.1, `крыша вдалеке (>650 м): ${farRoofY}` );

		world.dispose?.();

	} );

} );

test( 'ModApi.map.addMarker: регистрация, передача в host.map и очистка при выключении мода', async () => {

	const modDir = path.join( tmp, 'marker-mod' );
	fs.mkdirSync( modDir, { recursive: true } );
	const mf: ModManifest = {
		format: 'flymod',
		version: 2,
		id: 'marker-mod',
		title: 'Маркеры',
		description: 'Тест маркеров',
		author: 'Test',
		modVersion: '1.0.0',
		entry: 'mod.js',
	};
	fs.writeFileSync( path.join( modDir, 'manifest.json' ), JSON.stringify( mf ) );
	fs.writeFileSync( path.join( modDir, 'mod.js' ), `
		export function activate( api ) {
			const off1 = api.map.addMarker( { id: 'beacon', x: 120, z: -240, label: 'Маяк', color: '#a0c9ff' } );
			api.map.addMarker( { id: 'temp', x: 10, z: 20, label: 'Временный' } );
			api.addAction( { id: 'drop-first', label: 'Убрать маяк', run() { off1(); } } );
		}
	` );
	const zipPath = path.join( tmp, 'marker-mod.flymod' );
	packModDir( modDir, zipPath );

	const hostMarkers = new Map<string, MapMarker>();
	const mgr = new ModManager( {
		scene: new THREE.Scene(),
		renderer: {} as THREE.WebGLRenderer,
		camera: new THREE.PerspectiveCamera(),
		menu: {} as VRMenu,
		audio: new GameAudio(),
		banner: { show() {} } as unknown as Banner,
		CFG,
		getWorld: () => null,
		getSim: () => null,
		getVehicles: () => null,
		getSeated: () => null,
		getLookDirection: ( out ) => out.set( 0, 0, - 1 ),
		getGame: () => null,
		map: {
			addMarker( marker ) {

				hostMarkers.set( marker.id, marker );
				return () => { hostMarkers.delete( marker.id ); };

			},
		},
	} );

	const pkg = await openFlymod( await fs.openAsBlob( zipPath ) );
	assert.equal( await mgr.activatePackage( pkg ), true );
	assert.equal( mgr.mapMarkers().length, 2 );
	assert.equal( hostMarkers.size, 2 );
	assert.equal( hostMarkers.get( 'marker-mod:beacon' )?.x, 120 );
	assert.equal( hostMarkers.get( 'marker-mod:beacon' )?.z, - 240 );

	// Ручной вызов возвращённой функции снимает только этот маркер
	assert.equal( mgr.runAction( 'drop-first' ), true );
	assert.equal( mgr.mapMarkers().length, 1 );
	assert.equal( hostMarkers.size, 1 );
	assert.ok( hostMarkers.has( 'marker-mod:temp' ) );

	// Деактивация мода автоматически очищает все оставшиеся маркеры
	mgr.deactivateMod( 'marker-mod' );
	assert.equal( mgr.mapMarkers().length, 0 );
	assert.equal( hostMarkers.size, 0 );

} );

test( 'ModApi.map.addMarker: замена маркера с тем же id и старый disposer не удаляют новый активный маркер', async () => {

	const modDir = path.join( tmp, 'marker-replace-mod' );
	fs.mkdirSync( modDir, { recursive: true } );
	const mf: ModManifest = {
		format: 'flymod',
		version: 2,
		id: 'marker-replace-mod',
		title: 'Замена маркеров',
		description: 'Тест замены маркеров',
		author: 'Test',
		modVersion: '1.0.0',
		entry: 'mod.js',
	};
	fs.writeFileSync( path.join( modDir, 'manifest.json' ), JSON.stringify( mf ) );
	fs.writeFileSync( path.join( modDir, 'mod.js' ), `
		export function activate( api ) {
			const offOld = api.map.addMarker( { id: 'moving', x: 10, z: 20, label: 'Старый' } );
			api.map.addMarker( { id: 'moving', x: 100, z: 200, label: 'Новый' } );
			api.addAction( { id: 'call-old-disposer', label: 'Вызвать старый disposer', run() { offOld(); } } );
		}
	` );
	const zipPath = path.join( tmp, 'marker-replace-mod.flymod' );
	packModDir( modDir, zipPath );

	let disposeCalls = 0;
	const hostMarkers = new Map<string, MapMarker>();
	const mgr = new ModManager( {
		scene: new THREE.Scene(),
		renderer: {} as THREE.WebGLRenderer,
		camera: new THREE.PerspectiveCamera(),
		menu: {} as VRMenu,
		audio: new GameAudio(),
		banner: { show() {} } as unknown as Banner,
		CFG,
		getWorld: () => null,
		getSim: () => null,
		getVehicles: () => null,
		getSeated: () => null,
		getLookDirection: ( out ) => out.set( 0, 0, - 1 ),
		getGame: () => null,
		map: {
			addMarker( marker ) {

				hostMarkers.set( marker.id, marker );
				return () => {

					disposeCalls ++;
					hostMarkers.delete( marker.id );

				};

			},
		},
	} );

	const pkg = await openFlymod( await fs.openAsBlob( zipPath ) );
	assert.equal( await mgr.activatePackage( pkg ), true );
	assert.equal( disposeCalls, 1, 'старый маркер снят один раз при замене' );
	assert.equal( mgr.mapMarkers().length, 1 );
	assert.equal( hostMarkers.get( 'marker-replace-mod:moving' )?.x, 100 );
	assert.equal( hostMarkers.get( 'marker-replace-mod:moving' )?.z, 200 );

	// Вызов старого disposer не должен повторно вызывать disposeHost и удалять новый активный маркер
	assert.equal( mgr.runAction( 'call-old-disposer' ), true );
	assert.equal( disposeCalls, 1 );
	assert.equal( mgr.mapMarkers().length, 1 );
	assert.equal( hostMarkers.size, 1 );
	assert.equal( hostMarkers.get( 'marker-replace-mod:moving' )?.label, 'Новый' );

	// Деактивация мода корректно снимает активный маркер
	mgr.deactivateMod( 'marker-replace-mod' );
	assert.equal( disposeCalls, 2 );
	assert.equal( mgr.mapMarkers().length, 0 );
	assert.equal( hostMarkers.size, 0 );

} );
