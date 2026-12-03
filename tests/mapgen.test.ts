import { test } from 'bun:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { crc32, packFlymap } from '../src/mapgen/pack.ts';
import { buildMap, bboxSquare, type BuildIO } from '../src/mapgen/build.ts';
import { readZipIndex, entryBytes } from '../src/world/flymap/zip.ts';
import { openFlymap } from '../src/world/flymap/package.ts';
import { readPackageData } from '../src/world/osmWorld.ts';
import type { Manifest } from '../src/world/flymap/format.ts';
import { BandedRing } from '../src/world/bandedRing.ts';

const CENTER = { lat: 55.01, lon: - 30.02 };

test( 'crc32 совпадает с zlib', () => {

	const data = new Uint8Array( Array.from( { length: 10000 }, ( _, i ) => ( i * 31 + ( i >> 3 ) ) & 255 ) );
	assert.equal( crc32( data ), zlib.crc32( data ) );
	assert.equal( crc32( new Uint8Array() ), zlib.crc32( new Uint8Array() ) );

} );

test( 'ZIP из браузера: читается тем же кодом, что и в игре, текст сжат, картинки нет', async () => {

	const manifest = {
		format: 'flymap', version: 1, id: 'demo', title: 'Демо', origin: { ...CENTER, elevation: 0 },
		bounds: { minX: - 100, minZ: - 100, size: 200 }, spawn: { x: 0, z: 0, building: - 1 },
		world: { path: 'world.json' }, terrain: { path: 'terrain.f32', res: 2 },
	} as Manifest;
	const world = new TextEncoder().encode( JSON.stringify( { buildings: [] } ).repeat( 1 ) + ' '.repeat( 4000 ) );
	const terrain = new Uint8Array( 16 );
	const jpg = new Uint8Array( Array.from( { length: 3000 }, ( _, i ) => i & 255 ) );
	const blob = await packFlymap( manifest, new Map( [ [ 'world.json', world ], [ 'terrain.f32', terrain ], [ 'imagery/1/0/0.jpg', jpg ] ] ) );
	const index = await readZipIndex( blob );
	assert.deepEqual( [ ...index.keys() ], [ 'manifest.json', 'world.json', 'terrain.f32', 'imagery/1/0/0.jpg' ] );
	assert.equal( index.get( 'world.json' )!.method, 8 );
	assert.equal( index.get( 'imagery/1/0/0.jpg' )!.method, 0 );
	assert.deepEqual( await entryBytes( blob, index.get( 'world.json' )! ), world );
	assert.deepEqual( await entryBytes( blob, index.get( 'imagery/1/0/0.jpg' )! ), jpg );
	assert.equal( JSON.parse( new TextDecoder().decode( await entryBytes( blob, index.get( 'manifest.json' )! ) ) ).id, 'demo' );
	await assert.rejects( packFlymap( { ...manifest, world: { path: 'нет.json' } } as Manifest, new Map() ), /manifest не по формату/ );

} );

function osm() {

	const d = 0.0001;
	let id = 1;
	const els: Record<string, unknown>[] = [];
	const node = ( lat: number, lon: number, tags?: Record<string, string> ) => {

		els.push( { type: 'node', id, lat: CENTER.lat + lat, lon: CENTER.lon + lon, ...( tags ? { tags } : {} ) } );
		return id ++;

	};

	const ring = ( lat: number, lon: number, h: number, tags: Record<string, string> ) => {

		const a = node( lat - h, lon - h ), b = node( lat - h, lon + h ), c = node( lat + h, lon + h ), e = node( lat + h, lon - h );
		els.push( { type: 'way', id: id ++, nodes: [ a, b, c, e, a ], tags } );

	};

	ring( 0, 0, d, { building: 'yes', 'building:levels': '9' } );
	ring( 5 * d, 5 * d, d, { building: 'house' } );
	ring( - 8 * d, 0, 3 * d, { leisure: 'park' } );
	node( 4 * d, - 6 * d, { natural: 'tree' } );
	const r1 = node( - 3 * d, - 12 * d ), r2 = node( - 3 * d, 12 * d );
	els.push( { type: 'way', id: id ++, nodes: [ r1, r2 ], tags: { highway: 'residential' } } );
	return new TextEncoder().encode( JSON.stringify( { elements: els } ) );

}

test( 'сборка карты без сети: OSM и рельеф из кэша → пакет, который игра открывает', async () => {

	const flat = new Uint8Array( 256 * 256 * 4 );
	for ( let i = 0; i < flat.length; i += 4 ) flat.set( [ 128, 10, 0, 255 ], i );
	const data = osm();
	const logs: string[] = [];
	const io: BuildIO = {
		log: ( m ) => logs.push( m ),
		decodePng: async () => ( { width: 256, height: 256, data: flat } ),
		cache: {
			get: async ( key ) => key.startsWith( 'demo-osm-' ) ? data : key.startsWith( 'dem-' ) ? new Uint8Array( 1 ) : null,
			set: async ( key ) => {

				throw new Error( `сеть не нужна, а пришлось бы сохранить ${key}` );

			},
		},
	};
	const res = await buildMap( { name: 'demo', title: 'Демо', ...CENTER, tiles: 4, source: 'osm-api', remote: null, generator: 'test' }, io );
	assert.equal( res.manifest.version, 2 );
	assert.ok( ( res.manifest.spawn?.building ?? - 1 ) >= 0, 'старт на крыше здания в центре' );
	assert.ok( logs.some( ( l ) => l.startsWith( 'Здания: 2' ) ), logs.join( '\n' ) );
	const pkg = await openFlymap( await packFlymap( res.manifest, res.files ) );
	const w = await readPackageData( pkg );
	assert.equal( w.buildings.length, 2 );
	assert.equal( w.roads.length, 1 );
	assert.ok( w.trees.length / 3 > 1, 'в парке деревья рассыпаны, одиночное дерево на месте' );
	assert.ok( w.terrain.heights.every( ( h ) => Math.abs( h ) < 0.01 ), 'плоский рельеф относительно центра' );

} );

test( 'квадрат по прямоугольнику: накрывает его целиком, сторона чётная', () => {

	const b = [ CENTER.lat - 0.02, CENTER.lon - 0.01, CENTER.lat + 0.03, CENTER.lon + 0.02 ];
	const s = bboxSquare( b );
	assert.equal( s.tiles % 2, 0 );
	const k = 2 ** 17, rad = Math.PI / 180;
	const tx = ( lon: number ) => ( ( lon + 180 ) / 360 ) * k, ty = ( lat: number ) => ( ( 1 - Math.asinh( Math.tan( lat * rad ) ) / Math.PI ) / 2 ) * k;
	const x0 = Math.floor( tx( s.lon ) ) - s.tiles / 2, y0 = Math.floor( ty( s.lat ) ) - s.tiles / 2;
	assert.ok( x0 <= tx( b[ 1 ] ) && x0 + s.tiles >= tx( b[ 3 ] ) );
	assert.ok( y0 <= ty( b[ 2 ] ) && y0 + s.tiles >= ty( b[ 0 ] ) );

} );

function offlineIO( data: Uint8Array, extra: Partial<BuildIO> = {} ): BuildIO {

	const flat = new Uint8Array( 256 * 256 * 4 );
	for ( let i = 0; i < flat.length; i += 4 ) flat.set( [ 128, 10, 0, 255 ], i );
	const store = new Map<string, Uint8Array>();
	return {
		log: () => {},
		decodePng: async () => ( { width: 256, height: 256, data: flat } ),
		cache: {
			get: async ( key ) => key.startsWith( 'dem-' ) ? new Uint8Array( 1 ) : store.get( key ) ?? null,
			set: async ( key, v ) => {

				store.set( key, v );

			},
		},
		...extra,
	};

}

test( 'серверы OSM лежат: сборка ждёт и повторяет, пока не получится, скачанное кладёт в кэш', async () => {

	const data = osm();
	const real = globalThis.fetch;
	let calls = 0, waits = 0;
	globalThis.fetch = ( async () => {

		calls ++;
		return calls <= 10 ? new Response( 'busy', { status: 502 } ) : new Response( data );

	} ) as unknown as typeof fetch;
	try {

		const io = offlineIO( data, { waitRetry: async () => {

			waits ++;

		} } );
		const saved: string[] = [];
		const set = io.cache!.set;
		io.cache!.set = async ( key, v ) => {

			saved.push( key );
			await set( key, v );

		};
		const res = await buildMap( { name: 'retry', ...CENTER, tiles: 2, source: 'overpass', remote: null, generator: 'test' }, io );
		assert.equal( waits, 2 );
		assert.equal( calls, 11, 'два круга по 4 сервера Overpass и API OSM, потом удача' );
		assert.equal( res.stats.buildings, 2 );
		assert.deepEqual( saved.filter( ( k ) => k.startsWith( 'retry-overpass-' ) ).length, 1 );

	} finally {

		globalThis.fetch = real;

	}

} );

test( 'остановка: сборка прерывается на ожидании повтора и больше не ходит в сеть', async () => {

	const real = globalThis.fetch;
	let calls = 0;
	globalThis.fetch = ( async () => {

		calls ++;
		return new Response( 'busy', { status: 502 } );

	} ) as unknown as typeof fetch;
	try {

		const ctl = new AbortController();
		const io = offlineIO( osm(), {
			signal: ctl.signal,
			waitRetry: () => {

				ctl.abort( new DOMException( 'остановлено', 'AbortError' ) );
				return Promise.reject( ctl.signal.reason );

			},
		} );
		await assert.rejects( buildMap( { name: 'stop', ...CENTER, tiles: 2, source: 'overpass', remote: null, generator: 'test' }, io ), /остановлено/ );
		const after = calls;
		await new Promise( ( r ) => setTimeout( r, 50 ) );
		assert.equal( calls, after );

	} finally {

		globalThis.fetch = real;

	}

} );

test( 'точка внутри контура по полосам: ответ тот же, что у перебора всего контура', () => {

	let seed = 7;
	const rnd = () => ( seed = ( seed * 16807 ) % 2147483647 ) / 2147483647;
	const ring: number[] = [];
	const n = 2000;
	for ( let i = 0; i < n; i ++ ) {

		const a = ( i / n ) * Math.PI * 2, r = 300 + rnd() * 250 + ( i % 7 === 0 ? 120 : 0 );
		ring.push( Math.round( Math.cos( a ) * r * 10 ) / 10, Math.round( Math.sin( a ) * r * 10 ) / 10 );

	}

	const slow = ( x: number, z: number ) => {

		let inside = false;
		for ( let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2 ) {

			const xi = ring[ i ], zi = ring[ i + 1 ], xj = ring[ j ], zj = ring[ j + 1 ];
			if ( ( zi > z ) !== ( zj > z ) && x < ( ( xj - xi ) * ( z - zi ) ) / ( zj - zi ) + xi ) inside = ! inside;

		}

		return inside;

	};

	const fast = new BandedRing( ring );
	const pairs = new BandedRing( Array.from( { length: n }, ( _, i ) => [ ring[ i * 2 ], ring[ i * 2 + 1 ] ] as [ number, number ] ) );
	const zs = [ ...Array.from( { length: 40 }, ( _, i ) => ( i - 20 ) * 32 ), ...ring.filter( ( _, i ) => i % 2 === 1 ).slice( 0, 300 ) ];
	let inside = 0;
	for ( let k = 0; k < 20000; k ++ ) {

		const x = ( rnd() - 0.5 ) * 1400, z = k < zs.length * 3 ? zs[ k % zs.length ] : ( rnd() - 0.5 ) * 1400;
		const want = slow( x, z );
		assert.equal( fast.contains( x, z ), want, `точка ${x}, ${z}` );
		assert.equal( pairs.contains( x, z ), want );
		if ( want ) inside ++;

	}

	assert.ok( inside > 3000 && inside < 17000, `внутри ${inside}` );

} );
