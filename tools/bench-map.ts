// Генерация эталонной большой карты масштаба Екатеринбурга (ekb-full.flymap, ~21.4 × 21.4 км, v2)
// из реальных данных maps/uralmash.flymap, а также замер размера uralmash в формате v2.
import fs from 'node:fs';
import path from 'node:path';
import { writePackage, type PackageFiles } from '../scripts/lib/flymap.ts';
import { openFlymap } from '../src/world/flymap/package.ts';
import { makeFrame, validateManifest, type Manifest, type WorldArea, type WorldBarrier, type WorldBuilding, type WorldData, type WorldRoad } from '../src/world/flymap/format.ts';
import { encodeTerrainQ16, encodeWorld } from '../src/world/flymap/binary.ts';
import { ESRI } from '../src/world/flymap/remote.ts';
import { osmHeightField, readPackageData } from '../src/world/osmWorld.ts';

export interface MapDataSummary {
	fileSizeBytes: number;
	v2SizeBytes?: number;
	readPackageMs: number;
	mapSizeKm: number;
	counts: {
		buildings: number;
		roads: number;
		junctions: number;
		crossings: number;
		barriers: number;
		areas: number;
		trees: number;
	};
}

function mulberry32( seed: number ) {

	let a = seed >>> 0;
	return () => {

		a = ( a + 0x6d2b79f5 ) | 0;
		let t = Math.imul( a ^ ( a >>> 15 ), 1 | a );
		t = ( t + Math.imul( t ^ ( t >>> 7 ), 61 | t ) ) ^ t;
		return ( ( t ^ ( t >>> 14 ) ) >>> 0 ) / 4294967296;

	};

}

function pointInFlatRing( x: number, z: number, ring: number[] ) {

	let inside = false;
	for ( let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2 ) {

		const xi = ring[ i ], zi = ring[ i + 1 ];
		const xj = ring[ j ], zj = ring[ j + 1 ];
		if ( ( zi > z ) !== ( zj > z ) && x < ( ( xj - xi ) * ( z - zi ) ) / ( zj - zi ) + xi ) inside = ! inside;

	}

	return inside;

}

function flatRingCentroid( ring: number[] ): [ number, number ] {

	let sx = 0, sz = 0;
	const n = ring.length / 2;
	for ( let i = 0; i < ring.length; i += 2 ) {

		sx += ring[ i ];
		sz += ring[ i + 1 ];

	}

	return n ? [ sx / n, sz / n ] : [ 0, 0 ];

}

function reverseFlatRing( ring: number[] ): number[] {

	const out = new Array<number>( ring.length );
	for ( let i = 0; i < ring.length; i += 2 ) {

		const j = ring.length - 2 - i;
		out[ i ] = ring[ j ];
		out[ i + 1 ] = ring[ j + 1 ];

	}

	return out;

}

function transformFlatCoords(
	flat: number[],
	cx0: number,
	cz0: number,
	srcSize: number,
	tx: number,
	tz: number,
	cellSize: number,
	rot: number,
	flip: boolean,
): number[] {

	const out = new Array<number>( flat.length );
	for ( let i = 0; i < flat.length; i += 2 ) {

		let ux = ( flat[ i ] - cx0 ) / srcSize;
		let uz = ( flat[ i + 1 ] - cz0 ) / srcSize;
		if ( flip ) ux = - ux;
		let rx = ux, rz = uz;
		if ( rot === 1 ) {

			rx = - uz;
			rz = ux;

		} else if ( rot === 2 ) {

			rx = - ux;
			rz = - uz;

		} else if ( rot === 3 ) {

			rx = uz;
			rz = - ux;

		}

		out[ i ] = tx * cellSize + rx * cellSize;
		out[ i + 1 ] = tz * cellSize + rz * cellSize;

	}

	return out;

}

function insideBounds( x: number, z: number, minX: number, minZ: number, size: number, pad = 2 ) {

	return x >= minX + pad && x <= minX + size - pad && z >= minZ + pad && z <= minZ + size - pad;

}

export async function inspectFlymapFile( filePath: string, measureV2 = false ): Promise<MapDataSummary> {

	const stat = fs.statSync( filePath );
	const t0 = performance.now();
	const blob = await fs.openAsBlob( filePath );
	const pkg = await openFlymap( blob );
	const data = await readPackageData( pkg );
	const readPackageMs = +( performance.now() - t0 ).toFixed( 2 );

	let v2SizeBytes: number | undefined;
	if ( measureV2 ) {

		const m = structuredClone( pkg.manifest );
		const encodedWorld = encodeWorld( data, {
			proceduralTrees: false,
			computedJunctions: true,
			spawnBuilding: m.spawn?.building,
		} );
		if ( m.spawn && encodedWorld.spawnBuilding !== undefined ) m.spawn.building = encodedWorld.spawnBuilding;
		m.version = 2;
		m.world = { path: 'world.bin', encoding: 'bin' };
		const files: PackageFiles = new Map();
		files.set( 'world.bin', Buffer.from( encodedWorld.bytes ) );
		if ( m.terrain ) {

			const q16 = Buffer.from( encodeTerrainQ16( data.terrain.heights, m.terrain.res ) );
			m.terrain = { path: 'terrain.q16', res: m.terrain.res, encoding: 'q16d' };
			files.set( 'terrain.q16', q16 );

		}

		const tmp = path.join( path.dirname( filePath ), `.tmp-${path.basename( filePath )}.v2` );
		try {

			v2SizeBytes = writePackage( tmp, m, files );

		} finally {

			fs.rmSync( tmp, { force: true } );

		}

	}

	return {
		fileSizeBytes: stat.size,
		v2SizeBytes,
		readPackageMs,
		mapSizeKm: +( pkg.manifest.bounds.size / 1000 ).toFixed( 2 ),
		counts: {
			buildings: data.buildings.length,
			roads: data.roads.length,
			junctions: Math.round( ( data.junctions?.length || 0 ) / 2 ),
			crossings: Math.round( ( data.crossings?.length || 0 ) / 4 ),
			barriers: data.barriers.length,
			areas: data.areas.length,
			trees: Math.round( data.trees.length / 3 ),
		},
	};

}

// Генерирует ekb-full.flymap (v2, 128 тайлов z17 ≈ 21.4 × 21.4 км) на базе maps/uralmash.flymap
export async function ensureEkbFullMap( srcPath: string, outPath: string, force = false ): Promise<MapDataSummary> {

	if ( ! force && fs.existsSync( outPath ) ) {

		return inspectFlymapFile( outPath, false );

	}

	const srcBlob = await fs.openAsBlob( srcPath );
	const srcPkg = await openFlymap( srcBlob );
	const srcData = await readPackageData( srcPkg );
	const srcHf = osmHeightField( srcData );
	const srcB = srcPkg.manifest.bounds;
	const cx0 = srcB.minX + srcB.size / 2;
	const cz0 = srcB.minZ + srcB.size / 2;

	const origin = { lat: 56.8389, lon: 60.6057, elevation: srcPkg.manifest.origin.elevation };
	const frame = makeFrame( origin );
	const size = 128 * frame.tileSize( 17 );
	const minX = - size / 2;
	const minZ = - size / 2;
	const cellSize = size / 5;
	const halfSize = size / 2;

	const buildings: WorldBuilding[] = [];
	const roads: WorldRoad[] = [];
	const crossings: number[] = [];
	const barriers: WorldBarrier[] = [];
	const areas: WorldArea[] = [];
	const trees: number[] = [];

	const rnd = mulberry32( 20261204 );

	for ( let tz = - 2; tz <= 2; tz ++ ) {

		for ( let tx = - 2; tx <= 2; tx ++ ) {

			const isCenter = tx === 0 && tz === 0;
			const h = ( ( tx + 3 ) * 73856093 ) ^ ( ( tz + 3 ) * 19349663 );
			const rot = isCenter ? 0 : ( h >>> 2 ) & 3;
			const flip = isCenter ? false : ( ( h >>> 4 ) & 1 ) === 1;

			const xform = ( flat: number[] ) => transformFlatCoords( flat, cx0, cz0, srcB.size, tx, tz, cellSize, rot, flip );
			const xformRing = ( flat: number[] ) => {

				const r = xform( flat );
				return flip ? reverseFlatRing( r ) : r;

			};

			// Здания: центр плотный (100%), срединное кольцо плотное, окраины разреженные → ~80 000–86 000 зданий
			for ( const b of srcData.buildings ) {

				const outer = xformRing( b.o );
				const [ mx, mz ] = flatRingCentroid( outer );
				if ( ! insideBounds( mx, mz, minX, minZ, size, 4 ) ) continue;
				const r = Math.hypot( mx, mz ) / halfSize;
				const keepProb = r <= 0.25 ? 1.0 : Math.max( 0.06, 0.92 - 0.86 * Math.pow( ( r - 0.25 ) / 1.16, 0.70 ) );
				if ( rnd() > keepProb ) continue;
				buildings.push( {
					...b,
					o: outer,
					h: b.h?.map( xformRing ),
				} );

			}

			// Дороги: магистрали/улицы (k <= 1) сохраняем плотно, проезды и тропинки разреживаем к окраинам → ~50 000–55 000 дорог
			for ( const rd of srcData.roads ) {

				const p = xform( rd.p );
				if ( p.length < 4 ) continue;
				const mx = ( p[ 0 ] + p[ p.length - 2 ] ) * 0.5;
				const mz = ( p[ 1 ] + p[ p.length - 1 ] ) * 0.5;
				if ( ! insideBounds( mx, mz, minX, minZ, size, 2 ) ) continue;
				const r = Math.hypot( mx, mz ) / halfSize;
				const keepProb = rd.k <= 1
					? ( r <= 0.45 ? 1.0 : Math.max( 0.28, 0.90 - 0.62 * ( ( r - 0.45 ) / 0.96 ) ) )
					: ( r <= 0.25 ? 0.90 : Math.max( 0.06, 0.72 - 0.66 * Math.pow( ( r - 0.25 ) / 1.16, 0.75 ) ) );
				if ( rnd() > keepProb ) continue;
				roads.push( { ...rd, p } );

			}

			// Переходы
			const srcCross = srcData.crossings || [];
			for ( let i = 0; i + 3 < srcCross.length; i += 4 ) {

				const [ cx, cz ] = xform( [ srcCross[ i ], srcCross[ i + 1 ] ] );
				if ( ! insideBounds( cx, cz, minX, minZ, size, 4 ) ) continue;
				const r = Math.hypot( cx, cz ) / halfSize;
				if ( rnd() > ( r <= 0.4 ? 0.85 : 0.30 ) ) continue;
				let ang = srcCross[ i + 2 ];
				if ( flip ) ang = Math.PI - ang;
				ang += rot * ( Math.PI / 2 );
				crossings.push( cx, cz, ang, srcCross[ i + 3 ] );

			}

			// Заборы и стены: ~9 000–11 000 итого
			for ( const bar of srcData.barriers ) {

				const p = xform( bar.p );
				if ( p.length < 4 ) continue;
				const mx = ( p[ 0 ] + p[ p.length - 2 ] ) * 0.5;
				const mz = ( p[ 1 ] + p[ p.length - 1 ] ) * 0.5;
				if ( ! insideBounds( mx, mz, minX, minZ, size, 2 ) ) continue;
				const r = Math.hypot( mx, mz ) / halfSize;
				const keepProb = r <= 0.25 ? 0.90 : Math.max( 0.05, 0.72 - 0.67 * Math.pow( ( r - 0.25 ) / 1.16, 0.75 ) );
				if ( rnd() > keepProb ) continue;
				barriers.push( { ...bar, p } );

			}

			// Участки покрытия: лесопарки (k=4,6,7) оставляем полностью, на окраинах часть разрежённых кварталов превращаем в лес (k=4) → ~12 000–14 000 участков
			for ( const ar of srcData.areas ) {

				const outer = xformRing( ar.o );
				const [ mx, mz ] = flatRingCentroid( outer );
				if ( ! insideBounds( mx, mz, minX, minZ, size, 2 ) ) continue;
				const r = Math.hypot( mx, mz ) / halfSize;
				const isForest = ar.k === 4 || ar.k === 6 || ar.k === 7;
				if ( isForest ) {

					areas.push( { ...ar, o: outer, h: ar.h?.map( xformRing ) } );
					continue;

				}

				const keepProb = r <= 0.25 ? 0.92 : Math.max( 0.08, 0.72 - 0.64 * Math.pow( ( r - 0.25 ) / 1.16, 0.80 ) );
				if ( rnd() <= keepProb ) {

					areas.push( { ...ar, o: outer, h: ar.h?.map( xformRing ) } );

				} else if ( r > 0.72 && rnd() < 0.14 ) {

					areas.push( { k: 4, o: outer } );

				}

			}

			// Явные городские деревья из центра и среднего кольца (процедурные добавит scatterTrees)
			const srcTrees = srcData.trees || [];
			for ( let i = 0; i + 2 < srcTrees.length; i += 3 ) {

				if ( trees.length >= 4500 * 3 ) break;
				const [ px, pz ] = xform( [ srcTrees[ i ], srcTrees[ i + 1 ] ] );
				if ( ! insideBounds( px, pz, minX, minZ, size, 4 ) ) continue;
				const r = Math.hypot( px, pz ) / halfSize;
				if ( r > 0.75 || rnd() > 0.12 ) continue;
				trees.push( px, pz, srcTrees[ i + 2 ] );

			}

		}

	}

	// Выбираем высокое здание рядом с центром (0, 0) для старта на крыше
	let spawnBuilding = - 1;
	let bestScore = - Infinity;
	for ( let i = 0; i < buildings.length; i ++ ) {

		const b = buildings[ i ];
		const [ cx, cz ] = flatRingCentroid( b.o );
		const dist = Math.hypot( cx, cz );
		if ( dist > 250 || b.t < 12 ) continue;
		const score = b.t - dist * 0.1;
		if ( score > bestScore ) {

			bestScore = score;
			spawnBuilding = i;

		}

	}

	let spawnX = 0, spawnZ = 0;
	if ( spawnBuilding >= 0 ) {

		const ring = buildings[ spawnBuilding ].o;
		const [ cx, cz ] = flatRingCentroid( ring );
		if ( pointInFlatRing( cx, cz, ring ) ) {

			spawnX = cx;
			spawnZ = cz;

		} else {

			spawnX = ring[ 0 ];
			spawnZ = ring[ 1 ];

		}

	}

	// Рельеф 513×513: зеркальный тайлинг 5×5 поверх реального рельефа Уралмаша (без швов на границах)
	const TERRAIN_RES = 513;
	const heights = new Float32Array( TERRAIN_RES * TERRAIN_RES );
	for ( let j = 0; j < TERRAIN_RES; j ++ ) {

		const wz = minZ + ( j / ( TERRAIN_RES - 1 ) ) * size;
		const fz = Math.max( 0, Math.min( 4.999999, wz / cellSize + 2.5 ) );
		const tz = Math.floor( fz );
		const v = fz - tz;
		const mv = ( tz & 1 ) === 1 ? 1 - v : v;
		const sz = srcB.minZ + mv * srcB.size;

		for ( let i = 0; i < TERRAIN_RES; i ++ ) {

			const wx = minX + ( i / ( TERRAIN_RES - 1 ) ) * size;
			const fx = Math.max( 0, Math.min( 4.999999, wx / cellSize + 2.5 ) );
			const tx = Math.floor( fx );
			const u = fx - tx;
			const mu = ( tx & 1 ) === 1 ? 1 - u : u;
			const sx = srcB.minX + mu * srcB.size;
			heights[ j * TERRAIN_RES + i ] = srcHf.at( sx, sz );

		}

	}

	const worldData: WorldData = { buildings, roads, crossings, barriers, areas, trees };
	const encodedWorld = encodeWorld( worldData, {
		proceduralTrees: true,
		computedJunctions: true,
		spawnBuilding,
	} );
	const terrainBytes = encodeTerrainQ16( heights, TERRAIN_RES );
	const finalSpawnBuilding = encodedWorld.spawnBuilding ?? - 1;
	const sb = spawnBuilding >= 0 ? buildings[ spawnBuilding ] : null;

	const manifest: Manifest = {
		format: 'flymap',
		version: 2,
		id: 'ekb-full',
		title: 'Екатеринбург (полный масштаб, бенчмарк)',
		description: `Синтетика на базе Уралмаша, ${( size / 1000 ).toFixed( 1 )} × ${( size / 1000 ).toFixed( 1 )} км`,
		created: new Date().toISOString(),
		generator: 'skystreet tools/bench-map.ts',
		origin,
		frame: 'mercator-local',
		bounds: { minX, minZ, size },
		spawn: {
			x: Math.round( spawnX * 100 ) / 100,
			z: Math.round( spawnZ * 100 ) / 100,
			building: finalSpawnBuilding,
			yaw: 0,
			...( sb?.n ? { name: sb.n } : {} ),
		},
		world: { path: 'world.bin', encoding: 'bin' },
		terrain: { path: 'terrain.q16', res: TERRAIN_RES, encoding: 'q16d' },
		imagery: [
			{
				type: 'remote',
				url: ESRI.url,
				zoom: 15,
				maxzoom: 19,
				attribution: ESRI.attribution,
			},
		],
		attribution: srcPkg.manifest.attribution,
	};

	const files: PackageFiles = new Map();
	files.set( 'world.bin', Buffer.from( encodedWorld.bytes ) );
	files.set( 'terrain.q16', Buffer.from( terrainBytes ) );

	const { errors } = validateManifest( manifest, new Set( [ 'manifest.json', ...files.keys() ] ) );
	if ( errors.length ) throw new Error( `ekb-full manifest errors: ${errors.join( '; ' )}` );

	fs.mkdirSync( path.dirname( outPath ), { recursive: true } );
	writePackage( outPath, manifest, files );

	return inspectFlymapFile( outPath, false );

}
