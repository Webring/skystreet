import { test } from 'bun:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as THREE from 'three';
import { CFG } from '../src/config.ts';
import { GameAudio } from '../src/audio.ts';
import {
	FullMapBaseCache,
	MapAtlas,
	atlasToWorld,
	compassHeading,
	compassText,
	drawFullMap,
	formatDistance,
	radarRangeFor,
	viewToWorld,
	worldToAtlas,
	worldToView,
	type MapMarker,
	type MapSnapshot,
} from '../src/render/worldMap.ts';
import { VRMapPanel } from '../src/render/vrMapPanel.ts';
import { makeInput } from '../src/physics/input.ts';
import type { WorldMapData } from '../src/world/world.ts';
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

interface TrackedCtx extends CanvasRenderingContext2D {
	counts: {
		beginPath: number;
		fill: number;
		stroke: number;
		rect: number;
		drawImage: number;
		fillRect: number;
		fillText: number;
	};
	strokeColors: string[];
	fillColors: string[];
	drawImageSources: unknown[];
	resetCounts(): void;
}

function createTrackedCanvas2D(): { canvas: HTMLCanvasElement; ctx: TrackedCtx } {

	const counts = { beginPath: 0, fill: 0, stroke: 0, rect: 0, drawImage: 0, fillRect: 0, fillText: 0 };
	const strokeColors: string[] = [];
	const fillColors: string[] = [];
	const drawImageSources: unknown[] = [];
	const ctx = {
		fillStyle: '',
		strokeStyle: '',
		globalAlpha: 1,
		lineWidth: 1,
		lineCap: 'butt',
		lineJoin: 'miter',
		font: '',
		fontStretch: 'normal',
		textAlign: 'left',
		textBaseline: 'alphabetic',
		counts,
		strokeColors,
		fillColors,
		drawImageSources,
		resetCounts() {

			counts.beginPath = counts.fill = counts.stroke = counts.rect = counts.drawImage = counts.fillRect = counts.fillText = 0;
			strokeColors.length = 0;
			fillColors.length = 0;
			drawImageSources.length = 0;

		},
		fillRect() { counts.fillRect ++; },
		clearRect() {},
		strokeRect() {},
		beginPath() { counts.beginPath ++; },
		closePath() {},
		moveTo() {},
		lineTo() {},
		rect() { counts.rect ++; },
		roundRect() {},
		quadraticCurveTo() {},
		ellipse() {},
		arc() {},
		clip() {},
		translate() {},
		rotate() {},
		scale() {},
		setTransform() {},
		setLineDash() {},
		stroke() {

			counts.stroke ++;
			strokeColors.push( String( this.strokeStyle ) );

		},
		fill() {

			counts.fill ++;
			fillColors.push( String( this.fillStyle ) );

		},
		fillText() { counts.fillText ++; },
		measureText: ( s: string ) => ( { width: s.length * 7 } ),
		drawImage( img: unknown ) {

			counts.drawImage ++;
			drawImageSources.push( img );

		},
		save() {},
		restore() {},
		createLinearGradient: () => ( { addColorStop() {} } ),
		createRadialGradient: () => ( { addColorStop() {} } ),
		createImageData: ( w: number, h: number ) => ( { data: new Uint8ClampedArray( w * h * 4 ), width: w, height: h } ),
		getImageData: ( _x: number, _y: number, w: number, h: number ) => ( { data: new Uint8ClampedArray( w * h * 4 ), width: w, height: h } ),
		putImageData() {},
	};
	const canvas = {
		width: 0,
		height: 0,
		getContext: () => ctx,
	};
	return { canvas: canvas as unknown as HTMLCanvasElement, ctx: ctx as unknown as TrackedCtx };

}

function withTrackedDocument<T>( fn: ( created: { canvas: HTMLCanvasElement; ctx: TrackedCtx }[] ) => T | Promise<T> ): Promise<T> {

	const prevDoc = ( globalThis as { document?: unknown } ).document;
	const created: { canvas: HTMLCanvasElement; ctx: TrackedCtx }[] = [];
	( globalThis as { document: unknown } ).document = {
		createElement: ( tag: string ) => {

			if ( tag !== 'canvas' ) return {};
			const entry = createTrackedCanvas2D();
			created.push( entry );
			return entry.canvas;

		},
	};
	return Promise.resolve().then( () => fn( created ) ).finally( () => {

		if ( prevDoc === undefined ) delete ( globalThis as { document?: unknown } ).document;
		else ( globalThis as { document: unknown } ).document = prevDoc;

	} );

}

function makeSyntheticCity( buildingCount: number, roadCount: number, spanM = 3000 ): WorldMapData {

	const buildings: WorldMapData['buildings'] = [];
	const cols = Math.ceil( Math.sqrt( buildingCount ) );
	const step = spanM / cols;
	const half = spanM * 0.5;
	for ( let i = 0; i < buildingCount; i ++ ) {

		const gx = i % cols;
		const gz = Math.floor( i / cols );
		const x = - half + gx * step + step * 0.5;
		const z = - half + gz * step + step * 0.5;
		// Часть зданий мелкие (3 м -> < 1.5 px), часть средние-крошечные (8 м -> 2.5 px через rect), остальные обычные (16 м -> 5 px)
		const hs = i % 10 === 0 ? 1.5 : i % 10 === 1 ? 4 : 8;
		const h = 6 + ( i % 6 ) * 30;
		buildings.push( {
			outer: [ [ x - hs, z - hs ], [ x + hs, z - hs ], [ x + hs, z + hs ], [ x - hs, z + hs ] ],
			height: h,
			name: i < 20 ? `Здание ${i}` : undefined,
		} );

	}

	const roads: NonNullable<WorldMapData['roads']> = [];
	for ( let i = 0; i < roadCount; i ++ ) {

		const kind = i % 6 === 0 ? 0 : i % 3 === 0 ? 1 : 2;
		const width = kind === 0 ? 14 : kind === 1 ? 8 : 4;
		const t = - half + ( i / Math.max( 1, roadCount - 1 ) ) * spanM;
		if ( i % 2 === 0 ) {

			roads.push( { points: [ - half, t, half, t ], width, kind } );

		} else {

			roads.push( { points: [ t, - half, t, half ], width, kind } );

		}

	}

	const areas: NonNullable<WorldMapData['areas']> = [
		{ type: 'grass', outer: [ - 400, - 400, - 200, - 400, - 200, - 200, - 400, - 200 ] },
		{ type: 'grass', outer: [ 200, - 400, 400, - 400, 400, - 200, 200, - 200 ] },
		{ type: 'water', outer: [ - 500, 200, 500, 200, 500, 350, - 500, 350 ] },
		// Субпиксельный полигон (2x2 м)
		{ type: 'pitch', outer: [ 10, 10, 12, 10, 12, 12, 10, 12 ] },
	];

	return {
		bounds: { minX: - 9000, minZ: - 9000, size: 18000 },
		buildings,
		roads,
		areas,
	};

}

function makeTestSnap(): MapSnapshot {

	return {
		x: 0,
		z: 0,
		alt: 20,
		speed: 0,
		heading: 0,
		spawn: { x: 0, z: 0 },
		vehicles: [],
		waypoint: null,
		markers: [],
	};

}

test( 'worldMap: батчинг и LOD в drawVectorRegion на среднем (mpp=3.2) и крупном (mpp=0.7) зуме', async () => {

	await withTrackedDocument( () => {

		const data = makeSyntheticCity( 5000, 6000, 3000 );
		const atlas = new MapAtlas( data, 2048 );
		const { ctx } = createTrackedCanvas2D();

		// Средний зум: mpp = 3.2 (pxPerM = 0.3125), 5000 зданий и 6000 дорог в области
		const okMid = atlas.drawVectorRegion( ctx, 0, 0, 1 / 3.2, 1600, 900, false );
		assert.equal( okMid, true );
		assert.ok( ctx.counts.beginPath <= 40, `ожидалось <=40 beginPath, получено ${ctx.counts.beginPath}` );
		assert.ok( ctx.counts.fill <= 15, `ожидалось <=15 fill, получено ${ctx.counts.fill}` );
		assert.ok( ctx.counts.stroke <= 20, `ожидалось <=20 stroke, получено ${ctx.counts.stroke}` );
		assert.ok( ctx.counts.rect > 0, `ожидалось использование ctx.rect для мелких зданий (1.5..3.5 px), получено ${ctx.counts.rect}` );
		// На среднем зуме мелкие дороги (#282f40) и обводки зданий (#12151e) отсечены
		assert.equal( ctx.strokeColors.includes( '#282f40' ), false, 'мелкие дороги kind>=2 не рисуются на mpp=3.2' );
		assert.equal( ctx.strokeColors.includes( '#12151e' ), false, 'обводки зданий не рисуются на mpp=3.2' );

		// Крупный зум: mpp = 0.7 (pxPerM ≈ 1.43) — мелкие дороги и батченая обводка зданий появляются
		ctx.resetCounts();
		const okNear = atlas.drawVectorRegion( ctx, 0, 0, 1 / 0.7, 350, 200, false );
		assert.equal( okNear, true );
		assert.equal( ctx.strokeColors.includes( '#282f40' ), true, 'мелкие дороги kind>=2 рисуются на mpp=0.7' );
		assert.equal( ctx.strokeColors.includes( '#12151e' ), true, 'обводки зданий рисуются на mpp=0.7' );
		// Обводка зданий — ровно один вызов stroke с цветом #12151e
		assert.equal( ctx.strokeColors.filter( ( c ) => c === '#12151e' ).length, 1 );

		// satOverlay: только вода и дороги kind<=1, без зданий и парков
		ctx.resetCounts();
		const okSat = atlas.drawVectorRegion( ctx, 0, 0, 1 / 2.0, 1000, 600, true );
		assert.equal( okSat, true );
		assert.equal( ctx.counts.fill, 1, 'в satOverlay рисуется только батч воды' );
		assert.equal( ctx.fillColors[ 0 ], 'rgba(29, 66, 98, 0.35)' );
		assert.equal( ctx.strokeColors.includes( '#12151e' ), false );

	} );

} );

test( 'worldMap: satOverlay фолбэк на satCanvas при превышении лимитов в drawFullMap', async () => {

	await withTrackedDocument( () => {

		const satRaw = createTrackedCanvas2D().canvas;
		satRaw.width = satRaw.height = 2048;
		const data = makeSyntheticCity( 50, 100, 1800 );
		data.roads = Array.from( { length: 8500 }, ( _, i ) => {

			const t = - 500 + ( i / 8500 ) * 1000;
			return { points: [ - 850, t, 850, t ], width: 10, kind: 0 };

		} );
		data.getSatelliteCanvas = () => satRaw;
		const atlas = new MapAtlas( data, 2048 );
		const { ctx } = createTrackedCanvas2D();

		drawFullMap( ctx, 976, 550, atlas, makeTestSnap(), { cx: 0, cz: 0, metersPerPx: 2.0, style: 'satellite' }, 0 );
		// При превышении лимита дорог drawMapBase должен откатиться на запечённый satCanvas без предварительного рисования satRaw
		assert.equal( ctx.drawImageSources.includes( atlas.getCanvas( 'satellite' ) ), true, 'ожидался фолбэк на satCanvas' );
		assert.equal( ctx.drawImageSources.includes( satRaw ), false, 'satRaw не должен рисоваться при отказе drawVectorRegion' );

	} );

} );

test( 'FullMapBaseCache: кэширование базы, interactive репроекция и инвалидация', async () => {

	await withTrackedDocument( () => {

		const data1 = makeSyntheticCity( 300, 200, 2000 );
		const satRaw = createTrackedCanvas2D().canvas;
		satRaw.width = satRaw.height = 2048;
		data1.getSatelliteCanvas = () => satRaw;
		const atlas1 = new MapAtlas( data1, 2048 );
		const atlas2 = new MapAtlas( makeSyntheticCity( 100, 100, 2000 ), 2048 );

		const cache = new FullMapBaseCache();
		const { ctx } = createTrackedCanvas2D();
		const snap = makeTestSnap();

		let vectorCalls = 0;
		const origDrawVec = atlas1.drawVectorRegion.bind( atlas1 );
		atlas1.drawVectorRegion = ( ...args ) => {

			vectorCalls ++;
			return origDrawVec( ...args );

		};

		// 1. Первая отрисовка запекает базу (drawVectorRegion = 1) и блитит её
		drawFullMap( ctx, 976, 550, atlas1, snap, { cx: 0, cz: 0, metersPerPx: 3.2, style: 'scheme' }, 0, { baseCache: cache } );
		assert.equal( vectorCalls, 1 );
		assert.equal( ctx.counts.drawImage, 1 );

		// 2. Повторный вызов с тем же видом перерисовывает только оверлей (drawVectorRegion не вызывается)
		ctx.resetCounts();
		snap.heading = 0.8;
		drawFullMap( ctx, 976, 550, atlas1, snap, { cx: 0, cz: 0, metersPerPx: 3.2, style: 'scheme', hoverWorld: { x: 20, z: 30 } }, 250, { baseCache: cache } );
		assert.equal( vectorCalls, 1 );
		assert.equal( ctx.counts.drawImage, 1 );

		// 3. Интерактивный режим при сдвиге/зуме НЕ вызывает drawVectorRegion, а рисует атлас + репроекцию
		ctx.resetCounts();
		drawFullMap( ctx, 976, 550, atlas1, snap, { cx: 120, cz: - 80, metersPerPx: 2.6, style: 'scheme' }, 300, { baseCache: cache, interactive: true } );
		assert.equal( vectorCalls, 1, 'interactive режим не запускает drawVectorRegion' );
		assert.equal( ctx.counts.drawImage, 2, 'ожидались drawAtlasCrop + репроекция baseCanvas' );

		// 4. Неинтерактивная отрисовка с новым видом перепекает базу
		drawFullMap( ctx, 976, 550, atlas1, snap, { cx: 120, cz: - 80, metersPerPx: 2.6, style: 'scheme' }, 450, { baseCache: cache } );
		assert.equal( vectorCalls, 2 );

		// 5. Смена стиля на satellite перепекает базу
		drawFullMap( ctx, 976, 550, atlas1, snap, { cx: 120, cz: - 80, metersPerPx: 2.6, style: 'satellite' }, 500, { baseCache: cache } );
		assert.equal( vectorCalls, 3 );

		// 6. Смена атласа инвалидирует кэш и перепекает базу
		let vectorCalls2 = 0;
		const origDrawVec2 = atlas2.drawVectorRegion.bind( atlas2 );
		atlas2.drawVectorRegion = ( ...args ) => {

			vectorCalls2 ++;
			return origDrawVec2( ...args );

		};
		drawFullMap( ctx, 976, 550, atlas2, snap, { cx: 120, cz: - 80, metersPerPx: 2.6, style: 'satellite' }, 550, { baseCache: cache } );
		assert.equal( vectorCalls2, 1 );

	} );

} );

test( 'VRMapPanel: нет лишних перерисовок в простое, interactive при зуме стиком и settle после остановки', async () => {

	await withTrackedDocument( () => {

		const atlas = new MapAtlas( makeSyntheticCity( 200, 200, 2000 ), 2048 );
		const panel = new VRMapPanel();
		assert.equal( panel.tex.generateMipmaps, false );
		assert.equal( panel.tex.minFilter, THREE.LinearFilter );

		let vectorCalls = 0;
		const origDrawVec = atlas.drawVectorRegion.bind( atlas );
		atlas.drawVectorRegion = ( ...args ) => {

			vectorCalls ++;
			return origDrawVec( ...args );

		};

		let drawCalls = 0;
		const origDraw = panel.draw.bind( panel );
		const interactiveFlags: boolean[] = [];
		panel.draw = ( a, s, interactive = false ) => {

			drawCalls ++;
			interactiveFlags.push( interactive );
			origDraw( a, s, interactive );

		};

		const snap = makeTestSnap();
		const input = makeInput();
		panel.show( new THREE.Vector3( 0, 1.6, 0 ), 0, null, atlas, snap, 'Тест' );
		assert.equal( drawCalls, 1 );
		assert.equal( vectorCalls, 1 );

		// В простое без вейпоинта перерисовок за 1 секунду быть не должно
		for ( let i = 0; i < 30; i ++ ) panel.update( 1 / 30, input, atlas, () => makeTestSnap() );
		assert.equal( drawCalls, 1, 'в простое VRMapPanel не перерисовывается' );
		assert.equal( vectorCalls, 1 );

		// При зуме стиком включается interactive=true и drawVectorRegion не вызывается
		input.look.y = 0.8;
		panel.update( 1 / 30, input, atlas, () => makeTestSnap() );
		panel.update( 1 / 30, input, atlas, () => makeTestSnap() );
		assert.equal( drawCalls, 3 );
		assert.equal( interactiveFlags[ 1 ], true );
		assert.equal( interactiveFlags[ 2 ], true );
		assert.equal( vectorCalls, 1, 'во время зума стиком векторная база не перерисовывается' );

		// Отпускаем стик — через ~100 мс срабатывает settle с interactive=false и перепекает чёткую базу
		input.look.y = 0;
		panel.update( 0.05, input, atlas, () => makeTestSnap() );
		assert.equal( vectorCalls, 1 );
		panel.update( 0.07, input, atlas, () => makeTestSnap() );
		assert.equal( drawCalls, 4 );
		assert.equal( interactiveFlags[ 3 ], false );
		assert.equal( vectorCalls, 2, 'после settle-таймера перепеклась чёткая база' );

	} );

} );

test( 'VRMapPanel: одновременный зум стиком и клик по кнопке панели сохраняет needsSettle и перепекает чёткую базу после settle', async () => {

	await withTrackedDocument( () => {

		const atlas = new MapAtlas( makeSyntheticCity( 200, 200, 2000 ), 2048 );
		const panel = new VRMapPanel();

		let vectorCalls = 0;
		const origDrawVec = atlas.drawVectorRegion.bind( atlas );
		atlas.drawVectorRegion = ( ...args ) => {

			vectorCalls ++;
			return origDrawVec( ...args );

		};

		const interactiveFlags: boolean[] = [];
		const origDraw = panel.draw.bind( panel );
		panel.draw = ( a, s, interactive = false ) => {

			interactiveFlags.push( interactive );
			origDraw( a, s, interactive );

		};

		const snap = makeTestSnap();
		const input = makeInput();
		panel.show( new THREE.Vector3( 0, 1.6, 0 ), 0, null, atlas, snap, 'Тест' );
		assert.equal( vectorCalls, 1 );

		// Целимся правой рукой в центр кнопки '+' (zoom-in: x=98..162, y=648..716 на канвасе 1024x740)
		const u = 130, v = 682;
		const hitWorld = new THREE.Vector3(
			( u / 1024 - 0.5 ) * panel.width,
			( 0.5 - v / 740 ) * panel.height,
			0,
		);
		panel.panel.localToWorld( hitWorld );
		input.hands[ 1 ].connected = true;
		input.hands[ 1 ].aimOrigin.set( 0, 1.5, 0 );
		input.hands[ 1 ].aim.copy( hitWorld ).sub( input.hands[ 1 ].aimOrigin ).normalize();
		input.hands[ 1 ].trigger = 1;
		input.hands[ 1 ].triggerDown = true;

		// Одновременно с кликом по кнопке крутим зум стиком
		input.look.y = 0.8;
		const mppBefore = panel.metersPerPx;
		panel.update( 1 / 30, input, atlas, () => makeTestSnap() );
		assert.ok( panel.metersPerPx < mppBefore * 0.8, 'сработали и зум стиком, и кнопка +' );
		assert.equal( interactiveFlags.length, 2 );
		assert.equal( interactiveFlags[ 1 ], true, 'кадр с активным стиком рисуется в interactive-режиме' );
		assert.equal( vectorCalls, 1, 'векторная база не перепекается во время интерактивного кадра' );

		// Отпускаем стик и кнопку — через 120 мс должен сработать settle и перепечь чёткую базу
		input.look.y = 0;
		input.hands[ 1 ].triggerDown = false;
		input.hands[ 1 ].trigger = 0;
		panel.update( 0.05, input, atlas, () => makeTestSnap() );
		assert.equal( vectorCalls, 1 );
		panel.update( 0.07, input, atlas, () => makeTestSnap() );
		assert.equal( interactiveFlags.at( - 1 ), false, 'после отпускания стика settle перерисовывает чёткий кадр' );
		assert.equal( vectorCalls, 2, 'после settle перепеклась чёткая векторная база' );

	} );

} );
