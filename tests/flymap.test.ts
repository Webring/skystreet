import { test } from 'bun:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ZipWriter } from '../scripts/lib/zip.ts';
import { writePackage, type PackageFile } from '../scripts/lib/flymap.ts';
import { readZipIndex, entryBytes, entryBlob } from '../src/world/flymap/zip.ts';
import { validateManifest, makeFrame, tilePath, type Manifest, type TilesSource, type WorldData } from '../src/world/flymap/format.ts';
import { encodeWorld, decodeWorld, encodeTerrainQ16, decodeTerrainQ16, computeJunctions, scatterTrees } from '../src/world/flymap/binary.ts';
import { openFlymap } from '../src/world/flymap/package.ts';
import { readPackageData, prepareOsmBuildings, osmHeightField } from '../src/world/osmWorld.ts';
import { buildBuildingGeometry } from '../src/world/buildings.ts';
import { chooseZoom } from '../src/world/imagery.ts';
import { terrainGeometry } from '../src/world/groundDetail.ts';

const tmp = fs.mkdtempSync( path.join( os.tmpdir(), 'flymap-' ) );
const CENTER = { lat: 55.01, lon: - 30.02 }; // точка в Северной Атлантике на широте ~55°: в тестах ни одного реального места

// extra может быть и неправильным — так проверяем ошибки формата
function manifest( extra: Record<string, unknown> = {} ) {

	return {
		format: 'flymap', version: 1, id: 'demo', title: 'Демо',
		origin: { ...CENTER, elevation: 0 },
		bounds: { minX: - 100, minZ: - 100, size: 200 },
		spawn: { x: 0, z: 0, building: 0 },
		world: { path: 'world.json' },
		terrain: { path: 'terrain.f32', res: 3 },
		...extra,
	} as Manifest;

}

test( 'ZIP: что записали — то и прочитали (deflate, store, русские имена)', async () => {

	const file = path.join( tmp, 'a.zip' );
	const z = new ZipWriter( file );
	const text = 'привет '.repeat( 1000 );
	const bin = Buffer.from( Array.from( { length: 5000 }, ( _, i ) => ( i * 7 ) & 255 ) );
	z.add( 'тексты/привет.txt', text );
	z.add( 'img/1.jpg', bin );
	z.close();
	const blob = await fs.openAsBlob( file );
	const idx = await readZipIndex( blob );
	assert.deepEqual( [ ...idx.keys() ], [ 'тексты/привет.txt', 'img/1.jpg' ] );
	assert.equal( idx.get( 'тексты/привет.txt' )!.method, 8, 'текст сжат' );
	assert.equal( idx.get( 'img/1.jpg' )!.method, 0, 'картинка без сжатия' );
	assert.equal( new TextDecoder().decode( await entryBytes( blob, idx.get( 'тексты/привет.txt' )! ) ), text );
	assert.deepEqual( Buffer.from( await entryBytes( blob, idx.get( 'img/1.jpg' )! ) ), bin );
	const b = await entryBlob( blob, idx.get( 'img/1.jpg' )!, 'image/jpeg' );
	assert.equal( b.type, 'image/jpeg' );
	assert.equal( b.size, bin.length );

} );

test( 'ZIP: не архив и обрезанный архив — понятная ошибка', async () => {

	await assert.rejects( readZipIndex( new Blob( [ 'просто текст, а не zip, длиннее двадцати двух байт' ] ) ), /не ZIP/ );
	const file = path.join( tmp, 'b.zip' );
	const z = new ZipWriter( file );
	z.add( 'a.txt', 'x'.repeat( 3000 ) );
	z.close();
	const buf = fs.readFileSync( file );
	await assert.rejects( readZipIndex( new Blob( [ buf.subarray( 0, 40 ), buf.subarray( buf.length - 22 ) ] ) ), /обрезан|повреждён/ );

} );

test( 'manifest: правильный проходит, ошибки называются по-русски', () => {

	const files = new Set( [ 'manifest.json', 'world.json', 'terrain.f32' ] );
	assert.deepEqual( validateManifest( manifest(), files ).errors, [] );
	const bad = ( m: unknown ) => validateManifest( m, files ).errors.join( ' | ' );
	assert.match( bad( manifest( { format: 'zip' } ) ), /format/ );
	assert.match( bad( manifest( { version: 3 } ) ), /обнови игру/ );
	assert.deepEqual( bad( manifest( { version: 2, world: { path: 'world.json', encoding: 'bin' }, terrain: { path: 'terrain.f32', res: 3, encoding: 'q16d' } } ) ), '' );
	assert.match( bad( manifest( { world: { path: 'world.json', encoding: 'xml' } } ) ), /world\.encoding/ );
	assert.match( bad( manifest( { terrain: { path: 'terrain.f32', res: 3, encoding: 'i8' } } ) ), /terrain\.encoding/ );
	assert.match( bad( manifest( { id: 'Город' } ) ), /id/ );
	assert.match( bad( manifest( { imagery: [ { type: 'remote', url: 'https://x/{z}/{x}/{y}', zoom: 17, maxzoom: 15 } ] } ) ), /maxzoom/ );
	assert.deepEqual( bad( manifest( { imagery: [ { type: 'remote', url: 'https://x/{z}/{x}/{y}', zoom: 17, maxzoom: 19 } ] } ) ), '' );
	assert.match( bad( manifest( { id: 'test' } ) ), /занят/ );
	assert.match( bad( manifest( { world: { path: 'нет.json' } } ) ), /нет файла нет\.json/ );
	assert.match( bad( manifest( { imagery: [ { type: 'tiles', path: 'imagery/{z}/{x}.jpg', minzoom: 1, maxzoom: 2 } ] } ) ), /шаблон/ );
	assert.match( bad( manifest( { imagery: [ { type: 'remote', url: 'http://x/{z}/{x}/{y}', zoom: 17 } ] } ) ), /https/ );
	assert.match( bad( manifest( { imagery: [ { type: 'wms' } ] } ) ), /type/ );

} );

test( 'система координат: туда-обратно, тайлы — квадраты на своих местах (как у сборщика карты)', () => {

	const f = makeFrame( CENTER );
	const [ x, z ] = f.toLocal( CENTER.lat + 0.01, CENTER.lon + 0.02 ); // северо-восточнее центра
	const [ la, lo ] = f.toLatLon( x, z );
	assert.ok( Math.abs( la - CENTER.lat - 0.01 ) < 1e-9 && Math.abs( lo - CENTER.lon - 0.02 ) < 1e-9 );
	assert.ok( x > 0 && z < 0, 'восток → +x, север → −z' );
	// тайл z17 под центром: центр его квадрата снова попадает в него
	const tx = Math.floor( ( ( CENTER.lon + 180 ) / 360 ) * 2 ** 17 );
	const ty = Math.floor( ( ( 1 - Math.asinh( Math.tan( CENTER.lat * Math.PI / 180 ) ) / Math.PI ) / 2 ) * 2 ** 17 );
	const r = f.tileRect( 17, tx, ty );
	assert.ok( r.minX <= 0 && r.minX + r.size > 0 && r.minZ <= 0 && r.minZ + r.size > 0, 'центр карты внутри своего тайла' );
	const c = f.tileRange( 17, r.minX + 1, r.minZ + 1, r.minX + r.size - 1, r.minZ + r.size - 1 );
	assert.deepEqual( c, { x0: tx, x1: tx, y0: ty, y1: ty } );
	// квадрат карты, как у сборщика: 16×16 тайлов z17 вокруг тайла центра
	const c0 = f.tileRect( 17, tx - 8, ty - 8 );
	const sq = { minX: c0.minX, minZ: c0.minZ, size: c0.size * 16 };
	const rr = f.tileRange( 17, sq.minX + 0.01, sq.minZ + 0.01, sq.minX + sq.size - 0.01, sq.minZ + sq.size - 0.01 );
	assert.equal( rr.x1 - rr.x0 + 1, 16 );
	assert.equal( rr.y1 - rr.y0 + 1, 16 );
	assert.equal( rr.x0, tx - 8 );
	assert.ok( Math.abs( sq.size - 2805 ) < 10, `сторона 16 тайлов z17 на 55° ≈ 2,8 км: ${sq.size.toFixed( 0 )}` );
	// подложка 4096 пикс на 2,8 км — z17, а у камеры 1024 пикс на кусок — подробный уровень
	assert.equal( chooseZoom( { minzoom: 15, maxzoom: 19, tileSize: 256 }, f, sq.size, 4096 ), 17 );
	assert.equal( chooseZoom( { minzoom: 15, maxzoom: 19, tileSize: 256 }, f, 175.4, 1024 ), 19 );
	assert.equal( tilePath( 'imagery/{z}/{x}/{y}.jpg', 3, 1, 2, 'tms' ), 'imagery/3/1/5.jpg' );

} );

test( 'пакет: собрали скриптом — игра открывает, слои и рельеф на месте', async () => {

	const file = path.join( tmp, 'demo.flymap' );
	const world = {
		buildings: [ { o: [ - 10, - 10, 10, - 10, 10, 10, - 10, 10 ], t: 12, l: 4, s: 0, c: 0xdddddd, n: 'Дом' } ],
		roads: [], trees: [ 30, 30, 1 ],
	};
	const heights = Float32Array.from( [ 0, 1, 2, 3, 4, 5, 6, 7, 8 ] );
	const m = manifest( { imagery: [ { type: 'tiles', path: 'imagery/{z}/{x}/{y}.png', minzoom: 17, maxzoom: 17 } ] } );
	const f = makeFrame( m.origin );
	const r = f.tileRange( 17, - 100, - 100, 100, 100 );
	const files = new Map<string, PackageFile>( [ [ 'world.json', JSON.stringify( world ) ], [ 'terrain.f32', Buffer.from( heights.buffer ) ] ] );
	files.set( `imagery/17/${r.x0}/${r.y0}.png`, Buffer.from( [ 137, 80, 78, 71 ] ) );
	writePackage( file, m, files );

	const pkg = await openFlymap( await fs.openAsBlob( file ) );
	assert.equal( pkg.manifest.title, 'Демо' );
	assert.equal( pkg.warnings.length, 0 );
	const data = await readPackageData( pkg );
	assert.equal( data.buildings.length, 1 );
	assert.deepEqual( data.junctions, [], 'отсутствующие слои — пустые' );
	assert.deepEqual( [ ...data.terrain.heights ], [ ...heights ] );
	const hf = osmHeightField( data );
	assert.ok( Math.abs( hf.at( 100, 100 ) - 8 ) < 0.01, 'юго-восточный угол рельефа' );
	assert.ok( Math.abs( hf.at( - 100, - 100 ) ) < 0.01, 'северо-западный угол' );
	const b = prepareOsmBuildings( data, hf );
	assert.ok( b[ 0 ].top > 12 );
	const tiles = m.imagery![ 0 ] as TilesSource;
	const tile = await pkg.tile( tiles, 17, r.x0, r.y0 );
	assert.equal( tile!.type, 'image/png' );
	assert.equal( await pkg.tile( tiles, 17, r.x0 + 5, r.y0 ), null, 'нет тайла — null' );

	// битый пакет: рельеф не того размера
	const bad = path.join( tmp, 'bad.flymap' );
	writePackage( bad, m, new Map<string, PackageFile>( [ [ 'world.json', '{}' ], [ 'terrain.f32', Buffer.alloc( 8 ) ] ] ) );
	await assert.rejects( readPackageData( await openFlymap( await fs.openAsBlob( bad ) ) ), /terrain\.f32/ );
	await assert.rejects( openFlymap( new Blob( [ fs.readFileSync( file ).subarray( 0, 100 ) ] ) ), /ZIP/ );

} );

test( 'рельеф кусками: индексы кусок за куском, каждый кусок — равная доля', () => {

	const res = 17, data = new Float32Array( res * res );
	const hf = { res, data, minX: 0, minZ: 0, size: 160, step: 10 };
	const g = terrainGeometry( hf, 4 );
	assert.equal( g.index!.count, 16 * 16 * 6 );
	assert.equal( g.userData.chunk, 4 * 4 * 6 );
	// первый кусок — только северо-западный угол
	const idx = g.index!.array, pos = g.attributes.position.array;
	for ( let k = 0; k < g.userData.chunk; k ++ ) {

		const v = idx[ k ];
		assert.ok( pos[ v * 3 ] <= 40 && pos[ v * 3 + 2 ] <= 40 );

	}

} );

test( 'v2 world.bin: прямоугольники, полигоны с дырами, >255 цветов, имена и ремап spawnBuilding', () => {

	const rotAngle = 0.42;
	const ux = Math.cos( rotAngle ), uz = Math.sin( rotAngle );
	const vx = - uz, vz = ux;
	const rectBuilding = ( cx: number, cz: number, hw: number, hd: number, c: number, n?: string ) => ( {
		o: [
			cx - hw * ux - hd * vx, cz - hw * uz - hd * vz,
			cx + hw * ux - hd * vx, cz + hw * uz - hd * vz,
			cx + hw * ux + hd * vx, cz + hw * uz + hd * vz,
			cx - hw * ux + hd * vx, cz - hw * uz + hd * vz,
		],
		t: 18.5, b: 2.5, l: 6, s: 1, c, ...( n ? { n } : {} ),
	} );

	const buildings = [];
	// 300 уникальных цветов (> 255) и разные позиции для сортировки Мортона
	for ( let i = 0; i < 300; i ++ ) {

		const color = ( ( i * 37 ) & 0xff ) << 16 | ( ( i * 97 ) & 0xff ) << 8 | ( ( i * 193 ) & 0xff );
		buildings.push( rectBuilding( ( i % 20 ) * 40 - 400, Math.floor( i / 20 ) * 40 - 300, 8, 5, color, i === 123 ? 'Башня 123' : undefined ) );

	}

	// Сложный полигон с дырой и именем — он окажется в секции polys после всех rects
	const spawnIdx = buildings.length;
	buildings.push( {
		o: [ - 200, - 200, - 160, - 200, - 150, - 170, - 180, - 155, - 200, - 170 ],
		h: [ [ - 190, - 190, - 175, - 190, - 175, - 175, - 190, - 175 ] ],
		t: 32, b: 0, l: 10, s: 3, c: 0xabcdef, n: 'Главный корпус',
	} );

	const encoded = encodeWorld( { buildings }, { spawnBuilding: spawnIdx } );
	assert.ok( encoded.spawnBuilding !== undefined && encoded.spawnBuilding >= 300 );
	const { data, proceduralTrees, computedJunctions } = decodeWorld( encoded.bytes );
	assert.equal( proceduralTrees, false );
	assert.equal( computedJunctions, false );
	assert.equal( data.buildings!.length, 301 );

	const uniqueColors = new Set( data.buildings!.map( ( b ) => b.c ) );
	assert.ok( uniqueColors.size > 255, `сохранилось >255 уникальных цветов: ${uniqueColors.size}` );

	const sb = data.buildings![ encoded.spawnBuilding! ];
	assert.equal( sb.n, 'Главный корпус' );
	assert.equal( sb.h?.length, 1 );
	assert.equal( sb.t, 32 );
	assert.equal( sb.c, 0xabcdef );
	assert.ok( data.buildings!.some( ( b ) => b.n === 'Башня 123' ) );

	// Прямоугольник сохранил габариты и ортогональность
	const r0 = data.buildings![ 0 ];
	assert.equal( r0.o.length, 8 );
	assert.equal( r0.b, 2.5 );
	assert.equal( r0.t, 18.5 );

} );

test( 'v2 world.bin: Т-перекрёстки, склейка дорог, переходы, заборы с воротами, участки k=0..7, деревья и ошибки', () => {

	const world: WorldData = {
		roads: [
			// Прямая магистраль из 3 точек, средняя (50, 0) — Т-перекрёсток с улицей: DP не должен её удалить
			{ p: [ 0, 0, 50, 0, 100, 0 ], w: 12, k: 0, m: 1, l: 4 },
			{ p: [ 50, 0, 50, 60 ], w: 6, k: 1, m: 0, l: 2 },
			// Две смежные улицы с одинаковыми параметрами и степенью 2 в (200, 10) — должны склеиться в одну
			{ p: [ 180, 10, 200, 10 ], w: 6, k: 1, m: 0, l: 2 },
			{ p: [ 200, 10, 230, 10 ], w: 6, k: 1, m: 0, l: 2 },
			// Самопересекающаяся петля (одна дорога) — не должна плодить ложный перекрёсток
			{ p: [ - 50, - 50, - 30, - 50, - 30, - 30, - 50, - 30, - 50, - 50 ], w: 6, k: 1, m: 0, l: 1 },
		],
		crossings: [ 25, 0, 1.234, 12 ],
		barriers: [
			// Прямой забор из 4 точек: вершина 2 (20, 5) с воротами — DP обязан закрепить её и обновить индекс
			{ p: [ 0, 5, 10, 5, 20, 5, 40, 5 ], t: 0, h: 1.8, g: [ 2, 3.5 ] },
		],
		areas: Array.from( { length: 8 }, ( _, k ) => ( {
			o: [ k * 30, 100, k * 30 + 20, 100, k * 30 + 20, 120, k * 30, 120 ],
			k,
			...( k === 1 ? { s: 1 } : {} ),
		} ) ),
		trees: [ 12.5, - 8.5, 1.0, - 15, 22, 0.9 ],
	};

	const { bytes } = encodeWorld( world, { proceduralTrees: true, computedJunctions: true } );
	const dec = decodeWorld( bytes );
	assert.equal( dec.proceduralTrees, true );
	assert.equal( dec.computedJunctions, true );

	// Склейка уменьшила 5 дорог до 4, а Т-перекрёсток (50, 0) сохранён и восстановлен
	assert.equal( dec.data.roads!.length, 4 );
	assert.deepEqual( dec.data.junctions, [ 50, 0 ] );
	assert.deepEqual( computeJunctions( dec.data.roads! ), [ 50, 0 ] );

	// Переходы
	assert.equal( dec.data.crossings!.length, 4 );
	assert.ok( Math.abs( dec.data.crossings![ 0 ] - 25 ) <= 0.1 );
	assert.ok( Math.abs( dec.data.crossings![ 2 ] - 1.234 ) < 0.002 );
	assert.equal( dec.data.crossings![ 3 ], 12 );

	// Забор: промежуточная точка (10, 5) упрощена, но ворота на (20, 5) сохранены с обновлённым индексом 1
	const bar = dec.data.barriers![ 0 ];
	assert.equal( bar.p.length, 6 );
	assert.deepEqual( bar.g, [ 1, 3.5 ] );
	assert.equal( bar.p[ bar.g![ 0 ] * 2 ], 20 );

	// Участки k = 0..7 и стиль тартан
	assert.equal( dec.data.areas!.length, 8 );
	const areaKinds = new Set( dec.data.areas!.map( ( a ) => a.k ) );
	assert.equal( areaKinds.size, 8 );
	assert.equal( dec.data.areas!.find( ( a ) => a.k === 1 )!.s, 1 );

	// Деревья: явные восстановлены, масштаб ∈ [0.7, 1.3]
	assert.equal( dec.data.trees!.length, 6 );
	for ( let i = 2; i < dec.data.trees!.length; i += 3 ) assert.ok( dec.data.trees![ i ] >= 0.7 && dec.data.trees![ i ] <= 1.3 );

	// Процедурная рассадка деревьев из k=4 (лес), k=6 (парк), k=7 (кусты) + явные
	const scattered = scatterTrees(
		dec.data.areas!,
		[ { o: [ 120, 100, 140, 100, 140, 120, 120, 120 ], t: 10, l: 3, s: 0, c: 0xffffff } ],
		{ minX: - 200, minZ: - 200, size: 500 },
		dec.data.trees!,
		100,
	);
	assert.ok( scattered.length > 6 && scattered.length <= 300 );
	assert.deepEqual( scattered.slice( 0, 6 ), dec.data.trees! );

	// Битый заголовок / версия
	assert.throws( () => decodeWorld( new Uint8Array( [ 1, 2, 3 ] ) ), /маленький|FLYW/ );
	assert.throws( () => decodeWorld( new Uint8Array( [ 0x41, 0x42, 0x43, 0x44, 1, 0 ] ) ), /FLYW/ );
	assert.throws( () => decodeWorld( new Uint8Array( [ 0x46, 0x4c, 0x59, 0x57, 9, 0 ] ) ), /версия/ );

} );

test( 'v2 terrain.q16: точность для обычного, горного и плоского рельефа и проверка размера', () => {

	const res = 33;
	const n = res * res;

	// Обычный рельеф (перепад ~50 м): точность ≤ 1 см
	const normal = new Float32Array( n );
	for ( let j = 0; j < res; j ++ ) for ( let i = 0; i < res; i ++ ) normal[ j * res + i ] = 25 * Math.sin( i * 0.2 ) * Math.cos( j * 0.2 );
	const qNormal = encodeTerrainQ16( normal, res );
	assert.equal( qNormal.byteLength, 8 + n * 2 );
	const dNormal = decodeTerrainQ16( qNormal, res );
	let maxErr = 0;
	for ( let i = 0; i < n; i ++ ) maxErr = Math.max( maxErr, Math.abs( dNormal[ i ] - normal[ i ] ) );
	assert.ok( maxErr <= 0.01, `ошибка обычного рельефа ${maxErr} <= 0.01 м` );

	// Горный рельеф (перепад > 1000 м)
	const mountain = new Float32Array( n );
	for ( let j = 0; j < res; j ++ ) for ( let i = 0; i < res; i ++ ) mountain[ j * res + i ] = ( i + j ) * 22 + 50 * Math.sin( i * 0.5 );
	const dMountain = decodeTerrainQ16( encodeTerrainQ16( mountain, res ), res );
	let maxMtErr = 0;
	for ( let i = 0; i < n; i ++ ) maxMtErr = Math.max( maxMtErr, Math.abs( dMountain[ i ] - mountain[ i ] ) );
	assert.ok( maxMtErr <= 0.03, `ошибка горного рельефа ${maxMtErr} <= 0.03 м` );

	// Плоский рельеф
	const flat = new Float32Array( n ).fill( 123.4 );
	const dFlat = decodeTerrainQ16( encodeTerrainQ16( flat, res ), res );
	for ( let i = 0; i < n; i ++ ) assert.ok( Math.abs( dFlat[ i ] - 123.4 ) < 1e-4 );

	// Неверный размер
	assert.throws( () => decodeTerrainQ16( new Uint8Array( 10 ), res ), /terrain\.q16/ );

} );

test( 'v2 сквозной цикл: writePackage → openFlymap → readPackageData → prepareOsmBuildings → buildBuildingGeometry', async () => {

	const file = path.join( tmp, 'v2.flymap' );
	const world: WorldData = {
		buildings: [
			{ o: [ 40, 40, 60, 40, 60, 60, 40, 60 ], t: 10, l: 3, s: 2, c: 0xccbb99 },
			{ o: [ - 12, - 12, 12, - 12, 12, 12, - 12, 12 ], t: 24, l: 8, s: 0, c: 0xdddddd, n: 'Стартовый дом' },
		],
		roads: [ { p: [ - 50, 0, 0, 0, 50, 0 ], w: 10, k: 0, m: 1, l: 2 }, { p: [ 0, 0, 0, 50 ], w: 6, k: 1, m: 0, l: 2 } ],
		areas: [ { o: [ - 80, - 80, - 40, - 80, - 40, - 40, - 80, - 40 ], k: 6 } ],
		trees: [ 70, 70, 1.0 ],
	};
	const enc = encodeWorld( world, { proceduralTrees: true, computedJunctions: true, spawnBuilding: 1 } );
	const heights = Float32Array.from( [ 0, 0.5, 1, 0.5, 1, 1.5, 1, 1.5, 2 ] );
	const q16 = encodeTerrainQ16( heights, 3 );
	const m = manifest( {
		version: 2,
		spawn: { x: 0, z: 0, building: enc.spawnBuilding, name: 'Стартовый дом' },
		world: { path: 'world.bin', encoding: 'bin' },
		terrain: { path: 'terrain.q16', res: 3, encoding: 'q16d' },
	} );
	const files = new Map<string, PackageFile>( [ [ 'world.bin', Buffer.from( enc.bytes ) ], [ 'terrain.q16', Buffer.from( q16 ) ] ] );
	writePackage( file, m, files );

	const pkg = await openFlymap( await fs.openAsBlob( file ) );
	assert.equal( pkg.manifest.version, 2 );
	const data = await readPackageData( pkg );
	assert.equal( data.buildings.length, 2 );
	assert.deepEqual( data.junctions, [ 0, 0 ] );
	assert.ok( data.trees.length > 3, 'процедурные деревья парка добавлены к явному' );
	assert.equal( data.buildings[ data.spawn.building ].n, 'Стартовый дом' );

	const hf = osmHeightField( data );
	const specs = prepareOsmBuildings( data, hf );
	const geo = buildBuildingGeometry( specs );
	assert.ok( geo.collision.attributes.position.count > 0 );

} );

test( 'v2 world.bin: защита от битых счётчиков, переполнения varint и некорректных контуров/ворот', () => {

	// 11-байтный FLYW\x01\x00\xff\xff\xff\xff\x07 — огромный paletteCount без данных → ошибка формата (не OOM)
	const hugePalette = new Uint8Array( [ 0x46, 0x4c, 0x59, 0x57, 1, 0, 0xff, 0xff, 0xff, 0xff, 0x07 ] );
	assert.throws( () => decodeWorld( hugePalette ), /world\.bin: (повреждённый|некорректное)/ );

	// 8-байтный varint, переполняющий Number.MAX_SAFE_INTEGER (0xff * 7 + 0x7f)
	const overflowVarint = new Uint8Array( [ 0x46, 0x4c, 0x59, 0x57, 1, 0, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x7f ] );
	assert.throws( () => decodeWorld( overflowVarint ), /world\.bin: повреждённый varint/ );

	// Значение > 0xffffffff (но <= MAX_SAFE_INTEGER): 0x00, 0x00, 0x00, 0x00, 0x10 = 2^32 (0x100000000)
	const overU32 = new Uint8Array( [ 0x46, 0x4c, 0x59, 0x57, 1, 0, 0x80, 0x80, 0x80, 0x80, 0x10 ] );
	assert.throws( () => decodeWorld( overU32 ), /world\.bin: некорректное количество/ );

	// ringCounts = 0 для poly: header + palette(0) + rects(0) + polyCount(1) + ringCount(0) + 5 нулевых колонок
	const zeroRingPoly = new Uint8Array( [ 0x46, 0x4c, 0x59, 0x57, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0 ] );
	assert.throws( () => decodeWorld( zeroRingPoly ), /≥ 1 контура/ );

	// ringCounts = 0 для area: header + palette(0) + rects(0) + polys(0) + named(0) + roads(0) + j(0) + c(0) + b(0) + areaCount(1) + ringCount(0) + ks(0)
	const zeroRingArea = new Uint8Array( [ 0x46, 0x4c, 0x59, 0x57, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0 ] );
	assert.throws( () => decodeWorld( zeroRingArea ), /≥ 1 контура/ );

	// vertCount < 3 для poly: header + palette(0) + rects(0) + polyCount(1) + ringCount(1) + vertCount(2) + padding
	const badPolyVerts = new Uint8Array( [ 0x46, 0x4c, 0x59, 0x57, 1, 0, 0, 0, 1, 1, 2, 0, 0, 0, 0, 0, 0, 0, 0 ] );
	assert.throws( () => decodeWorld( badPolyVerts ), /≥ 3 вершин/ );

	// gateIdx >= vc для barrier: кодируем валидный забор с воротами на вершине 1 и подменяем gateIdx на 5
	const encBar = encodeWorld( { barriers: [ { p: [ 0, 0, 10, 0 ], t: 0, h: 1.5, g: [ 1, 2.0 ] } ] } ).bytes;
	// 6 байт заголовок + 7 нулевых секций (palette..crossings) + bCount(1) + vc(2) + bt(0) + bh(15) + gc(1) → индекс gateIdx[0] = 18
	const mutatedBar = encBar.slice();
	assert.equal( mutatedBar[ 18 ], 1 );
	mutatedBar[ 18 ] = 5; // >= vc (2)
	assert.throws( () => decodeWorld( mutatedBar ), /вне диапазона вершин/ );

	// vertCount < 2 для road: header + 5 нулевых секций (palette..named) + roadCount(1) + vc(1) + rw,rk,rm,rl
	const badRoadVerts = new Uint8Array( [ 0x46, 0x4c, 0x59, 0x57, 1, 0, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0 ] );
	assert.throws( () => decodeWorld( badRoadVerts ), /≥ 2 вершин/ );

} );

test( 'v2 terrain.q16: валидация res, scale, min и NaN/Infinity высот', () => {

	const valid = encodeTerrainQ16( Float32Array.from( [ 1, 2, 3, 4 ] ), 2 );
	assert.throws( () => decodeTerrainQ16( valid, 1 ), /разрешение сетки/ );
	assert.throws( () => decodeTerrainQ16( valid, 2.5 ), /разрешение сетки/ );
	assert.throws( () => encodeTerrainQ16( Float32Array.from( [ 1 ] ), 1 ), /разрешение сетки/ );
	assert.throws( () => encodeTerrainQ16( Float32Array.from( [ 1, NaN, 3, 4 ] ), 2 ), /некорректная высота/ );
	assert.throws( () => encodeTerrainQ16( Float32Array.from( [ 1, Infinity, 3, 4 ] ), 2 ), /некорректная высота/ );

	for ( const badScale of [ 0, - 1, NaN, Infinity ] ) {

		const bad = valid.slice();
		new DataView( bad.buffer ).setFloat32( 4, badScale, true );
		assert.throws( () => decodeTerrainQ16( bad, 2 ), /некорректный заголовок/ );

	}

	const badMin = valid.slice();
	new DataView( badMin.buffer ).setFloat32( 0, NaN, true );
	assert.throws( () => decodeTerrainQ16( badMin, 2 ), /некорректный заголовок/ );

} );

test( 'v2 scatterTrees: огромный лесной полигон за пределами bounds отрабатывает мгновенно и сажает только внутри bounds', () => {

	const t0 = performance.now();
	const trees = scatterTrees(
		[ { o: [ - 50000, - 50000, 50000, - 50000, 50000, 50000, - 50000, 50000 ], k: 4 } ],
		[],
		{ minX: - 100, minZ: - 100, size: 200 },
		[],
		15000,
	);
	const elapsed = performance.now() - t0;
	assert.ok( elapsed < 500, `scatterTrees выполнился за ${elapsed.toFixed( 1 )} мс` );
	assert.ok( trees.length > 0 );
	for ( let i = 0; i < trees.length; i += 3 ) {

		assert.ok( trees[ i ] >= - 100 && trees[ i ] <= 100, `x=${trees[ i ]} внутри bounds` );
		assert.ok( trees[ i + 1 ] >= - 100 && trees[ i + 1 ] <= 100, `z=${trees[ i + 1 ]} внутри bounds` );
		assert.ok( trees[ i + 2 ] >= 0.7 && trees[ i + 2 ] <= 1.3 );

	}

	// Детерминизм при полигоне полностью внутри bounds
	const innerArgs: Parameters<typeof scatterTrees> = [
		[ { o: [ - 40, - 40, 40, - 40, 40, 40, - 40, 40 ], k: 4 } ],
		[],
		{ minX: - 100, minZ: - 100, size: 200 },
		[],
		500,
	];
	assert.deepEqual( scatterTrees( ...innerArgs ), scatterTrees( ...innerArgs ) );

	// Приоритет парков: огромный окраинный лес не должен оставлять центральный парк без деревьев
	const mixed = scatterTrees(
		[
			{ o: [ - 1000, - 1000, - 100, - 1000, - 100, 1000, - 1000, 1000 ], k: 4 }, // большой окраинный лес
			{ o: [ - 60, - 60, 60, - 60, 60, 60, - 60, 60 ], k: 6 }, // центральный парк
		],
		[],
		{ minX: - 1000, minZ: - 1000, size: 2000 },
		[],
		500,
	);
	let parkCount = 0, woodCount = 0;
	for ( let i = 0; i < mixed.length; i += 3 ) {

		if ( Math.abs( mixed[ i ] ) <= 60 && Math.abs( mixed[ i + 1 ] ) <= 60 ) parkCount ++;
		else if ( mixed[ i ] < - 100 ) woodCount ++;

	}

	assert.ok( parkCount > 10, `в центральном парке должны быть деревья (${parkCount})` );
	assert.ok( woodCount > 100, `в окраинном лесу тоже должны остаться деревья (${woodCount})` );

} );
