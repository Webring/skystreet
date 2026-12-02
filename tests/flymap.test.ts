import { test } from 'bun:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ZipWriter } from '../scripts/lib/zip.ts';
import { writePackage, type PackageFile } from '../scripts/lib/flymap.ts';
import { readZipIndex, entryBytes, entryBlob } from '../src/world/flymap/zip.ts';
import { validateManifest, makeFrame, tilePath, type Manifest, type TilesSource } from '../src/world/flymap/format.ts';
import { openFlymap } from '../src/world/flymap/package.ts';
import { readPackageData, prepareOsmBuildings, osmHeightField } from '../src/world/osmWorld.ts';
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
	assert.match( bad( manifest( { version: 2 } ) ), /обнови игру/ );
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
