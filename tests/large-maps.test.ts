import { test } from 'bun:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as THREE from 'three';
import { writePackage, type PackageFile } from '../scripts/lib/flymap.ts';
import { openFlymap } from '../src/world/flymap/package.ts';
import { validateManifest, type Manifest, type WorldData } from '../src/world/flymap/format.ts';
import { encodeTerrainQ16, encodeWorld } from '../src/world/flymap/binary.ts';
import { buildBuildingGeometry, type BuildingSpec } from '../src/world/buildings.ts';
import { createPackageWorld, terrainSkirt } from '../src/world/osmWorld.ts';
import { HeightField } from '../src/physics/heightfield.ts';
import { buildMap, type BuildIO } from '../src/mapgen/build.ts';

const tmp = fs.mkdtempSync( path.join( os.tmpdir(), 'large-maps-' ) );
const CENTER = { lat: 56.8389, lon: 60.6057 };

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

test( 'validateManifest: 22 км без предупреждений, 55 км с предупреждением', () => {

	const base = {
		format: 'flymap',
		version: 2,
		id: 'ekb-test',
		title: 'Екатеринбург',
		origin: CENTER,
		world: { path: 'world.bin', encoding: 'bin' },
		terrain: { path: 'terrain.q16', res: 1025, encoding: 'q16d' },
	};
	const files = new Set( [ 'manifest.json', 'world.bin', 'terrain.q16' ] );

	const r22 = validateManifest( { ...base, bounds: { minX: - 11000, minZ: - 11000, size: 22000 } }, files );
	assert.deepEqual( r22.errors, [] );
	assert.deepEqual( r22.warnings, [] );

	const r55 = validateManifest( { ...base, bounds: { minX: - 27500, minZ: - 27500, size: 55000 } }, files );
	assert.deepEqual( r55.errors, [] );
	assert.equal( r55.warnings.length, 1 );
	assert.match( r55.warnings[ 0 ], /50 км/ );

} );

test( 'terrainSkirt: карта 45 км не ломается и внешний контур строго больше карты', () => {

	const size = 45000, minX = - 22500, minZ = - 22500, res = 9;
	const hf = new HeightField( minX, minZ, size, res, new Float32Array( res * res ).fill( 12 ) );
	const skirt = terrainSkirt( hf );
	const plane = skirt.children[ 0 ] as THREE.Mesh;
	plane.geometry.computeBoundingBox();
	const bb = plane.geometry.boundingBox!;
	assert.ok( bb.min.x < minX - 10000, `min.x=${bb.min.x} < ${minX}` );
	assert.ok( bb.max.x > minX + size + 10000, `max.x=${bb.max.x} > ${minX + size}` );
	assert.ok( bb.min.z < minZ - 10000, `min.z=${bb.min.z} < ${minZ}` );
	assert.ok( bb.max.z > minZ + size + 10000, `max.z=${bb.max.z} > ${minZ + size}` );
	const pos = plane.geometry.attributes.position.array;
	for ( let i = 0; i < pos.length; i ++ ) assert.ok( Number.isFinite( pos[ i ] ) );

} );

test( 'nearDetail зданий: парапеты, надстройки и скатная крыша vs дальний LOD', () => {

	const specs: BuildingSpec[] = [
		// Многоэтажка с плоской крышей (должна получить парапет и технадстройку)
		{
			outer: [ [ 0, 0 ], [ 30, 0 ], [ 30, 20 ], [ 0, 20 ] ],
			base: 0,
			ground: 0,
			top: 24,
			style: 0,
			color: 0xdcdcdc,
			roofColor: 0x808080,
		},
		// Частный дом (style === 5, прямоугольник 4 вершины → скатная крыша в near)
		{
			outer: [ [ 50, 0 ], [ 62, 0 ], [ 62, 8 ], [ 50, 8 ] ],
			base: 0,
			ground: 0,
			top: 6,
			style: 5,
			color: 0xc9a777,
			roofColor: 0x8a4a3a,
		},
	];

	const far = buildBuildingGeometry( specs, { detail: 'far' } );
	const near = buildBuildingGeometry( specs, { detail: 'near' } );

	assert.ok( near.roofs && far.roofs );
	assert.ok(
		near.roofs.attributes.position.count > far.roofs.attributes.position.count,
		`ближний LOD добавляет детали крыш (${near.roofs.attributes.position.count} > ${far.roofs.attributes.position.count})`,
	);

	// Проверяем, что на частном доме (x ∈ [50, 62]) есть вершины крыши выше b.top = 6
	const rPos = near.roofs.attributes.position;
	let housePeak = - Infinity;
	for ( let i = 0; i < rPos.count; i ++ ) {

		if ( rPos.getX( i ) >= 49 && rPos.getX( i ) <= 63 ) housePeak = Math.max( housePeak, rPos.getY( i ) );

	}

	assert.ok( housePeak > 6.8, `скатная крыша поднимает конёк выше 6 м: ${housePeak}` );

	const fPos = far.roofs.attributes.position;
	let farHousePeak = - Infinity;
	for ( let i = 0; i < fPos.count; i ++ ) {

		if ( fPos.getX( i ) >= 49 && fPos.getX( i ) <= 63 ) farHousePeak = Math.max( farHousePeak, fPos.getY( i ) );

	}

	assert.ok( Math.abs( farHousePeak - 6 ) < 1e-4, `в дальнем LOD крыша плоская: ${farHousePeak}` );

} );

test( 'чанковый мир: загрузка/выгрузка, nearDetail, деревья без возврата и локальное removeBuildingsInRadius', async () => {

	await withMockCanvas( async () => {

		const file = path.join( tmp, 'chunks.flymap' );
		const worldData: WorldData = {
			buildings: [
				// Группа у старта (0, 0)
				{ o: [ - 15, - 15, 15, - 15, 15, 15, - 15, 15 ], t: 20, l: 6, s: 0, c: 0xdddddd, n: 'Старт' },
				{ o: [ 35, - 10, 50, - 10, 50, 10, 35, 10 ], t: 12, l: 4, s: 1, c: 0xb5654a },
				{ o: [ 70, 0, 82, 0, 82, 8, 70, 8 ], t: 6, l: 2, s: 5, c: 0xc9a777 },
				// Удалённая группа в другом конце карты (4000, 4000)
				{ o: [ 3980, 3980, 4010, 3980, 4010, 4000, 3980, 4000 ], t: 24, l: 8, s: 2, c: 0xe0d0b0 },
				{ o: [ 4030, 3980, 4042, 3980, 4042, 3990, 4030, 3990 ], t: 6, l: 2, s: 5, c: 0xc9a777 },
			],
			roads: [
				{ p: [ - 100, - 30, 120, - 30 ], w: 10, k: 0, m: 1, l: 2 },
				{ p: [ 3950, 3960, 4080, 3960 ], w: 8, k: 1, m: 0, l: 2 },
			],
			barriers: [
				{ p: [ - 40, 25, 40, 25 ], t: 0 },
				{ p: [ 3960, 4015, 4050, 4015 ], t: 0 },
			],
			areas: [
				{ o: [ - 120, 40, 120, 40, 120, 180, - 120, 180 ], k: 4 },
				{ o: [ 3920, 4020, 4120, 4020, 4120, 4160, 3920, 4160 ], k: 4 },
			],
			trees: [ 10, 60, 1.0, 4000, 4040, 1.0 ],
		};
		const enc = encodeWorld( worldData, { proceduralTrees: true, computedJunctions: true, spawnBuilding: 0 } );
		const res = 9;
		const heights = new Float32Array( res * res );
		const m: Manifest = {
			format: 'flymap',
			version: 2,
			id: 'chunks-demo',
			title: 'Чанки',
			origin: CENTER,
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
		const bldGroup = world.group.getObjectByName( 'buildings' ) as THREE.Group;
		const roadGroup = world.layers.roads;
		const lawnGroup = world.layers.lawns;

		// На старте загружен только ближний чанк вокруг (0, 0), далёкий (4000, 4000) не загружен
		assert.ok( bldGroup.children.length > 0 );
		assert.ok( roadGroup.children.length > 0 );
		assert.ok( lawnGroup.children.length > 0 );
		const nearTreesAtStart = world.trees.count;
		assert.ok( nearTreesAtStart > 5, `рядом со стартом посажены деревья: ${nearTreesAtStart}` );

		// Переключатель nearDetail меняет геометрию ближних зданий
		const meshTriCount = () => bldGroup.children.reduce( ( acc, ch ) => acc + ( ch as THREE.Mesh ).geometry.attributes.position.count, 0 );
		const nearTris = meshTriCount();
		world.setLayer( 'nearDetail', false );
		const farTris = meshTriCount();
		assert.ok( nearTris > farTris, `выключение nearDetail упрощает ближние здания (${nearTris} > ${farTris})` );
		world.setLayer( 'nearDetail', true );
		assert.equal( meshTriCount(), nearTris );

		// Удаление дерева у (10, 60): после улёта и возврата дерево остаётся удалённым
		const remT = world.removeTreesInRadius( 10, 60, 20 );
		assert.ok( remT.count >= 1 );

		// Отслеживаем dispose старых геометрий при перелёте в (4000, 4000)
		const startGeos = bldGroup.children.map( ( ch ) => ( ch as THREE.Mesh ).geometry );
		let disposedCount = 0;
		for ( const g of startGeos ) {

			const orig = g.dispose.bind( g );
			g.dispose = () => {

				disposedCount ++;
				orig();

			};

		}

		// Улетаем за > 5600 м к (4000, 4000)
		const farCam = new THREE.Vector3( 4000, 30, 4000 );
		for ( let i = 0; i < 6; i ++ ) world.update( farCam, 0.2 );

		assert.equal( disposedCount, startGeos.length, 'геометрия выгруженного стартового чанка освобождена' );
		assert.ok( bldGroup.children.length > 0, 'здания у (4000, 4000) загрузились' );
		assert.ok( world.trees.count > 5, 'деревья у (4000, 4000) загрузились по чанкам' );

		// Проверка removeBuildingsInRadius на чанковом мире: удаляет здание у (4000, 4000), перестраивает только задетый чанк
		const untouchedGeos = bldGroup.children.filter( ( ch ) => {

			( ch as THREE.Mesh ).geometry.computeBoundingBox();
			const bb = ( ch as THREE.Mesh ).geometry.boundingBox!;
			return bb.max.x < 3500;

		} ).map( ( ch ) => ( ch as THREE.Mesh ).geometry );
		const beforeCount = world.buildingCount;
		const remB = world.removeBuildingsInRadius( 3995, 3990, 25 );
		assert.equal( remB.count, 1 );
		assert.equal( world.buildingCount, beforeCount - 1 );
		assert.ok( remB.mesh.children.length > 0 );
		assert.equal( remB.specs.length, 1 );
		for ( const g of untouchedGeos ) assert.ok( bldGroup.children.some( ( ch ) => ( ch as THREE.Mesh ).geometry === g ) );

		// Возвращаемся к (0, 0) — удалённое дерево у (10, 60) не должно воскресать
		const homeCam = new THREE.Vector3( 0, 20, 0 );
		for ( let i = 0; i < 6; i ++ ) world.update( homeCam, 0.2 );
		const again = world.removeTreesInRadius( 10, 60, 20 );
		assert.equal( again.count, 0, 'удалённые деревья не воскресают после выгрузки и повторной загрузки чанка' );

		world.dispose?.();

	} );

} );

test( 'сборка большой карты: building:part сеткой, crossings сеткой и TERRAIN_RES до 1025', async () => {

	const flat = new Uint8Array( 256 * 256 * 4 );
	for ( let i = 0; i < flat.length; i += 4 ) flat.set( [ 128, 10, 0, 255 ], i );

	const els: Record<string, unknown>[] = [];
	let id = 1;
	const node = ( lat: number, lon: number, tags?: Record<string, string> ) => {

		els.push( { type: 'node', id, lat, lon, ...( tags ? { tags } : {} ) } );
		return id ++;

	};

	const rect = ( lat: number, lon: number, h: number, tags: Record<string, string> ) => {

		const a = node( lat - h, lon - h ), b = node( lat - h, lon + h ), c = node( lat + h, lon + h ), d = node( lat + h, lon - h );
		els.push( { type: 'way', id: id ++, nodes: [ a, b, c, d, a ], tags } );

	};

	// Контур здания + building:part внутри него (должен заменить внешний контур)
	rect( CENTER.lat, CENTER.lon, 0.0004, { building: 'yes', 'building:levels': '5' } );
	rect( CENTER.lat, CENTER.lon, 0.00015, { 'building:part': 'yes', 'building:levels': '10' } );

	// Переходы рядом (должен остаться 1 после дедупликации по сетке)
	const c1 = node( CENTER.lat + 0.001, CENTER.lon - 0.0002, { highway: 'crossing' } );
	const c2 = node( CENTER.lat + 0.001, CENTER.lon - 0.00018, { highway: 'crossing' } );
	const r0 = node( CENTER.lat + 0.001, CENTER.lon - 0.001 );
	const r1 = node( CENTER.lat + 0.001, CENTER.lon + 0.001 );
	els.push( { type: 'way', id: id ++, nodes: [ r0, c1, c2, r1 ], tags: { highway: 'primary', lanes: '4' } } );

	const payload = new TextEncoder().encode( JSON.stringify( { elements: els } ) );
	const io: BuildIO = {
		log: () => {},
		decodePng: async () => ( { width: 256, height: 256, data: flat } ),
		cache: {
			get: async ( key ) => key.startsWith( 'dem-' ) ? new Uint8Array( 1 ) : payload,
			set: async () => {},
		},
	};

	// 84 тайла на широте 56.8° ≈ 14 км → шаг > 25 м на 513 → TERRAIN_RES должен стать 1025
	const res = await buildMap( { name: 'big', ...CENTER, tiles: 84, source: 'osm-api', remote: null, generator: 'test' }, io );
	assert.equal( res.manifest.terrain?.res, 1025 );
	assert.equal( res.stats.buildings, 1, 'контур здания с building:part заменён частью' );
	assert.ok( res.summary.some( ( s ) => s.includes( 'зебр 1' ) ), 'близкие переходы дедуплицированы' );

} );

test( 'синхронизация коллизии зданий при переключении nearDetail и подлёте из mid в near', async () => {

	await withMockCanvas( async () => {

		const file = path.join( tmp, 'coll-sync.flymap' );
		// Дом 1 у (0, 0) с плоской крышей, дом 2 в чанке (1, 0) (x ∈ [512, 1024]) со скатной крышей (s: 5, 4 вершины)
		// и дом 3 у (0, 60) со скатной крышей (s: 5) для проверки синхронного setNearDetail у старта
		const worldData: WorldData = {
			buildings: [
				{ o: [ - 15, - 15, 15, - 15, 15, 15, - 15, 15 ], t: 20, l: 6, s: 0, c: 0xdddddd },
				{ o: [ 10, 50, 22, 50, 22, 58, 10, 58 ], t: 6, l: 2, s: 5, c: 0xc9a777 },
				{ o: [ 520, 0, 532, 0, 532, 8, 520, 8 ], t: 6, l: 2, s: 5, c: 0xc9a777 },
			],
		};
		const enc = encodeWorld( worldData, { spawnBuilding: 0 } );
		const res = 9;
		const m: Manifest = {
			format: 'flymap',
			version: 2,
			id: 'coll-sync',
			title: 'Коллизия nearDetail',
			origin: CENTER,
			bounds: { minX: - 2000, minZ: - 2000, size: 6000 },
			spawn: { x: 0, z: 0, building: enc.spawnBuilding },
			world: { path: 'world.bin', encoding: 'bin' },
			terrain: { path: 'terrain.q16', res, encoding: 'q16d' },
		};
		writePackage( file, m, new Map<string, PackageFile>( [
			[ 'world.bin', Buffer.from( enc.bytes ) ],
			[ 'terrain.q16', Buffer.from( encodeTerrainQ16( new Float32Array( res * res ), res ) ) ],
		] ) );

		const pkg = await openFlymap( await fs.openAsBlob( file ) );
		const world = await createPackageWorld( pkg, { anisotropy: 1, nearDetail: true } );
		const down = new THREE.Vector3( 0, - 1, 0 );

		// 1. Дом у (16, 54) (в near на старте): при nearDetail=true луч сверху бьёт в конёк скатной крыши (> 6.8 м)
		const rayNear = () => world.collision.raycast( new THREE.Vector3( 16, 30, 54 ), down, 50 );
		const hitNearOn = rayNear();
		assert.ok( hitNearOn && hitNearOn.point.y > 6.8, `коллизия имеет скатную крышу при nearDetail=true: y=${hitNearOn?.point.y}` );

		// Выключаем nearDetail → коллизия синхронно перестраивается на плоскую крышу (y = 6.0 м)
		world.setLayer( 'nearDetail', false );
		const hitNearOff = rayNear();
		assert.ok( hitNearOff && Math.abs( hitNearOff.point.y - 6 ) < 1e-3, `после setLayer(nearDetail, false) коллизия стала плоской: y=${hitNearOff?.point.y}` );

		// Включаем обратно → снова скатная крыша
		world.setLayer( 'nearDetail', true );
		const hitNearBack = rayNear();
		assert.ok( hitNearBack && hitNearBack.point.y > 6.8, `после setLayer(nearDetail, true) коллизия снова скатная: y=${hitNearBack?.point.y}` );

		// 2. Чанк (1, 0) с домом у (526, 4): ставим камеру в (-80, 0), чтобы chunkDist = 592 ∈ (BLD_NEAR_R=550, BLD_COLL_R=650] (режим mid!)
		for ( let i = 0; i < 6; i ++ ) world.update( new THREE.Vector3( - 80, 20, 0 ), 0.2 );
		const rayMid = () => world.collision.raycast( new THREE.Vector3( 526, 30, 4 ), down, 50 );
		const hitInMid = rayMid();
		assert.ok( hitInMid && hitInMid.point.y > 6.8, `даже в mid-кольце (d=592) коллизия уже с nearDetail=true: y=${hitInMid?.point.y}` );

		// Подлетаем из mid в near (d < 550): визуал и коллизия остаются синхронны (скатная крыша)
		for ( let i = 0; i < 6; i ++ ) world.update( new THREE.Vector3( 200, 20, 0 ), 0.2 );
		const hitAfterFly = rayMid();
		assert.ok( hitAfterFly && hitAfterFly.point.y > 6.8, `после подлёта из mid в near коллизия скатная: y=${hitAfterFly?.point.y}` );

		world.dispose?.();

	} );

} );

test( 'митрованный парапет на Г-образном здании: без Z-fighting и щелей на вогнутом углу', () => {

	// Г-образное здание: внешний контур, area >= 50, top = 20
	const spec: BuildingSpec = {
		outer: [ [ 0, 0 ], [ 20, 0 ], [ 20, 10 ], [ 10, 10 ], [ 10, 20 ], [ 0, 20 ] ],
		base: 0,
		ground: 0,
		top: 20,
		style: 0,
		color: 0xdddddd,
		roofColor: 0x808080,
	};
	const geo = buildBuildingGeometry( [ spec ], { detail: 'near' } );
	assert.ok( geo.roofs );
	const pos = geo.roofs.attributes.position;
	const norm = geo.roofs.attributes.normal;
	// Все вершины конечны, и на уровне y = 20.55 (верх парапета) есть треугольники с нормалью вверх без нулевой площади
	let topArea = 0;
	for ( let i = 0; i < pos.count; i += 3 ) {

		for ( let k = 0; k < 3; k ++ ) {

			assert.ok( Number.isFinite( pos.getX( i + k ) ) && Number.isFinite( pos.getY( i + k ) ) && Number.isFinite( pos.getZ( i + k ) ) );

		}

		if ( Math.abs( pos.getY( i ) - 20.55 ) < 1e-3 && Math.abs( pos.getY( i + 1 ) - 20.55 ) < 1e-3 && Math.abs( pos.getY( i + 2 ) - 20.55 ) < 1e-3 ) {

			assert.ok( norm.getY( i ) > 0.99 );
			const ax = pos.getX( i ), az = pos.getZ( i );
			const bx = pos.getX( i + 1 ), bz = pos.getZ( i + 1 );
			const cx = pos.getX( i + 2 ), cz = pos.getZ( i + 2 );
			topArea += 0.5 * Math.abs( ( bx - ax ) * ( cz - az ) - ( bz - az ) * ( cx - ax ) );

		}

	}

	// Точная площадь митрованного парапета шириной t=0.32 для периметра L=80 (P*t - 4*t^2 на внешних/внутренних углах): ~25.6 - 0.41 ≈ 25.19 м²
	assert.ok( Math.abs( topArea - 25.1904 ) < 0.05, `площадь верха парапета без перекрытий: ${topArea}` );

} );
