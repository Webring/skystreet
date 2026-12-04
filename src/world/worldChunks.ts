import * as THREE from 'three';
import type { CollisionWorld } from '../physics/collision.ts';
import type { HeightField } from '../physics/heightfield.ts';
import { BandedRing } from './bandedRing.ts';
import { buildBuildingGeometry, type BuildingDetail, type BuildingSpec, type XZ } from './buildings.ts';
import { buildingMeshes, getFarBuildingMaterial } from '../render/materials.ts';
import { TreeSet, type TreeLod } from '../render/trees.ts';
import { buildRoadChunk, createRoadMaterials, type RoadChunkItem, type RoadMaterials } from './roads.ts';
import {
	AREA_TYPES,
	areaType,
	buildAreaChunk,
	buildBarrierChunk,
	createAreaMaterials,
	createBarrierMaterials,
	GrassField,
	setAreaSatelliteMaterials,
	styleAreaMaterial,
	triangulateArea,
	type AreaMaterials,
	type BarrierChunkItem,
	type BarrierMaterials,
	type GrassPoly,
	type PreTriArea,
} from './landcover.ts';
import type { CraterUniforms } from './crater.ts';
import type { Bounds, WorldArea, WorldBarrier, WorldData, WorldRoad } from './flymap/format.ts';
import type { RemovedBuildings } from './world.ts';

export const CHUNK_SIZE = 512;

const BLD_NEAR_R = 550;
const BLD_COLL_R = 650;
const BLD_MID_R = 750;
const BLD_FAR_R = 2650;

const ROAD_NEAR_R = 500;
const ROAD_MID_R = 1600;
const FENCE_R = 500;
const AREA_NEAR_R = 550;
const AREA_FAR_R = 1600;
const TREE_NEAR_R = 260;
const TREE_FAR_R = 1150;

const HYST = 100;
const MAX_LOAD_R = Math.max( BLD_FAR_R, AREA_FAR_R, ROAD_MID_R, TREE_FAR_R );
const FRAME_BUDGET_MS = 2.5;

const pairs = ( flat: number[] ): XZ[] => {

	const r: XZ[] = [];
	for ( let i = 0; i < flat.length; i += 2 ) r.push( [ flat[ i ], flat[ i + 1 ] ] );
	return r;

};

const ringArea = ( r: XZ[] ) => {

	let a = 0;
	for ( let i = 0, n = r.length; i < n; i ++ ) {

		const p = r[ i ], q = r[ ( i + 1 ) % n ];
		a += p[ 0 ] * q[ 1 ] - q[ 0 ] * p[ 1 ];

	}

	return a / 2;

};

function polyBbox( flat: number[] ): [ number, number, number, number ] {

	let x0 = Infinity, z0 = Infinity, x1 = - Infinity, z1 = - Infinity;
	for ( let i = 0; i + 1 < flat.length; i += 2 ) {

		const x = flat[ i ], z = flat[ i + 1 ];
		if ( x < x0 ) x0 = x;
		if ( x > x1 ) x1 = x;
		if ( z < z0 ) z0 = z;
		if ( z > z1 ) z1 = z;

	}

	return [ x0, z0, x1, z1 ];

}

function ringBbox( ring: XZ[] ): [ number, number, number, number ] {

	let x0 = Infinity, z0 = Infinity, x1 = - Infinity, z1 = - Infinity;
	for ( const [ x, z ] of ring ) {

		if ( x < x0 ) x0 = x;
		if ( x > x1 ) x1 = x;
		if ( z < z0 ) z0 = z;
		if ( z > z1 ) z1 = z;

	}

	return [ x0, z0, x1, z1 ];

}

function pointInRing( x: number, z: number, r: XZ[] ) {

	let inside = false;
	for ( let i = 0, j = r.length - 1; i < r.length; j = i ++ ) {

		const [ xi, zi ] = r[ i ], [ xj, zj ] = r[ j ];
		if ( ( zi > z ) !== ( zj > z ) && x < ( ( xj - xi ) * ( z - zi ) ) / ( zj - zi ) + xi ) inside = ! inside;

	}

	return inside;

}

function buildingInRadius( b: BuildingSpec, cx: number, cz: number, radius: number ) {

	const ring = b.outer;
	if ( ! ring.length ) return false;
	let sx = 0, sz = 0;
	for ( const [ x, z ] of ring ) {

		if ( Math.hypot( x - cx, z - cz ) <= radius ) return true;
		sx += x;
		sz += z;

	}

	return Math.hypot( sx / ring.length - cx, sz / ring.length - cz ) <= radius;

}

function hashGrid( gx: number, gz: number, salt: number ) {

	let h = ( Math.imul( gx, 374761393 ) + Math.imul( gz, 668265263 ) + Math.imul( salt, 1442695041 ) ) >>> 0;
	h = Math.imul( h ^ ( h >>> 13 ), 1274126177 ) >>> 0;
	return ( h ^ ( h >>> 16 ) ) >>> 0;

}

interface BuildingEntry {
	spec: BuildingSpec;
	area: number;
	height: number;
	x0: number;
	z0: number;
	x1: number;
	z1: number;
}

interface TreePolyRef {
	a: WorldArea;
	spacing: number;
	ax0: number;
	az0: number;
	ax1: number;
	az1: number;
	salt: number;
	outerRing?: BandedRing;
	holeRings?: BandedRing[];
}

interface BlockAreaRef {
	flat: number[];
	x0: number;
	z0: number;
	x1: number;
	z1: number;
}

interface GrassFieldRef {
	a: WorldArea;
	density: number;
	x0: number;
	z0: number;
	x1: number;
	z1: number;
	poly?: GrassPoly;
}

type BldVisualMode = 'none' | 'near' | 'mid' | 'far';
type RoadMode = 'none' | 'near' | 'mid';
type AreaMode = 'none' | 'near' | 'far';

interface ChunkRoadEntry extends RoadChunkItem {
	x0: number;
	z0: number;
	x1: number;
	z1: number;
}

interface ChunkData {
	ci: number;
	cj: number;
	key: string;
	buildings?: BuildingEntry[];
	roads?: ChunkRoadEntry[];
	junctions?: number[];
	crossings?: number[];
	barriers?: BarrierChunkItem[];
	areas?: WorldArea[];
	preAreas?: PreTriArea[];
	treePolys?: TreePolyRef[];
	explicitTrees?: number[];
	blockAreas?: BlockAreaRef[];
	grassFields?: GrassFieldRef[];

	bldVisualMode: BldVisualMode;
	bldMeshes: THREE.Object3D[];
	bldCollMesh: THREE.Mesh | null;
	roadMode: RoadMode;
	roadMeshes: THREE.Mesh[];
	fenceLoaded: boolean;
	fenceMeshes: THREE.Mesh[];
	areaMode: AreaMode;
	areaMeshes: THREE.Mesh[];
	treeMode: 'none' | TreeLod;
}

interface MacroChunkData {
	mi: number;
	mj: number;
	key: string;
	bldMeshes: THREE.Object3D[];
	bldMask: number;
	bldDirty: boolean;
	bldUrgent: boolean;
	areaMeshes: THREE.Mesh[];
	areaMask: number;
	areaDirty: boolean;
	areaUrgent: boolean;
	roadMeshes: THREE.Mesh[];
	roadMask: number;
	roadDirty: boolean;
	roadUrgent: boolean;
}

export interface WorldChunksConfig {
	data: Pick<WorldData, 'roads' | 'junctions' | 'crossings' | 'barriers' | 'areas' | 'trees'>;
	buildings: BuildingSpec[];
	hf: HeightField;
	bounds: Bounds;
	collision: CollisionWorld;
	proceduralTrees: boolean;
	nearDetail: boolean;
	anisotropy: number;
	craters: CraterUniforms;
	spawn: XZ;
	onBuildingCountChange?: ( n: number ) => void;
}

export class WorldChunks {

	hf: HeightField;
	bounds: Bounds;
	collision: CollisionWorld;
	proceduralTrees: boolean;
	nearDetail: boolean;
	anisotropy: number;
	spawnPoint: XZ;
	onBuildingCountChange?: ( n: number ) => void;

	buildingGroup: THREE.Group;
	roadsGroup: THREE.Group;
	lawnsGroup: THREE.Group;
	fencesGroup: THREE.Group;
	trees: TreeSet;
	grass: GrassField;

	roadMats: RoadMaterials;
	areaMats: AreaMaterials;
	barrierMats: BarrierMaterials;

	chunks: Map<string, ChunkData>;
	macroChunks: Map<string, MacroChunkData>;
	dirtyMacros: Set<MacroChunkData>;
	loadedChunks: Set<ChunkData>;
	totalBuildings: number;
	private grassBlockCache: Map<string, { polys: { test: BandedRing; x0: number; z0: number; x1: number; z1: number }[]; segs: number[][] }>;
	private minCi: number;
	private maxCi: number;
	private minCj: number;
	private maxCj: number;
	private lastCam: THREE.Vector3;

	constructor( cfg: WorldChunksConfig ) {

		this.hf = cfg.hf;
		this.bounds = cfg.bounds;
		this.collision = cfg.collision;
		this.proceduralTrees = cfg.proceduralTrees;
		this.nearDetail = cfg.nearDetail;
		this.anisotropy = cfg.anisotropy;
		this.spawnPoint = cfg.spawn;
		this.onBuildingCountChange = cfg.onBuildingCountChange;

		this.buildingGroup = new THREE.Group();
		this.buildingGroup.name = 'buildings';
		this.roadsGroup = new THREE.Group();
		this.roadsGroup.name = 'roads';
		this.lawnsGroup = new THREE.Group();
		this.lawnsGroup.name = 'lawns';
		this.fencesGroup = new THREE.Group();
		this.fencesGroup.name = 'fences';

		this.roadMats = createRoadMaterials( cfg.anisotropy, cfg.craters );
		this.areaMats = createAreaMaterials( cfg.anisotropy, cfg.craters );
		this.barrierMats = createBarrierMaterials( cfg.anisotropy, cfg.craters );

		this.trees = new TreeSet( [], ( x, z ) => this.hf.at( x, z ) );
		this.chunks = new Map();
		this.macroChunks = new Map();
		this.dirtyMacros = new Set();
		this.loadedChunks = new Set();
		this.totalBuildings = cfg.buildings.length;
		this.grassBlockCache = new Map();
		this.collision.loadedRadius = BLD_COLL_R;

		this.minCi = Math.floor( this.bounds.minX / CHUNK_SIZE );
		this.maxCi = Math.floor( ( this.bounds.minX + this.bounds.size ) / CHUNK_SIZE );
		this.minCj = Math.floor( this.bounds.minZ / CHUNK_SIZE );
		this.maxCj = Math.floor( ( this.bounds.minZ + this.bounds.size ) / CHUNK_SIZE );
		this.lastCam = new THREE.Vector3( cfg.spawn[ 0 ], 0, cfg.spawn[ 1 ] );

		this.indexBuildings( cfg.buildings );
		this.indexRoads( cfg.data.roads || [], cfg.data.junctions || [], cfg.data.crossings || [] );
		this.indexBarriers( cfg.data.barriers || [] );
		this.indexAreas( cfg.data.areas || [] );
		this.indexTrees( cfg.data.trees || [] );

		this.grass = new GrassField( {
			fields: [],
			getFields: ( x0, z0, x1, z1 ) => this.queryGrassFields( x0, z0, x1, z1 ),
			blocked: this.makeGrassBlocked(),
			heightAt: ( x, z ) => this.hf.at( x, z ),
		} );

		this.initNearSpawn();

	}

	private getChunk( ci: number, cj: number, create = false ): ChunkData | undefined {

		const key = `${ci},${cj}`;
		let c = this.chunks.get( key );
		if ( ! c && create ) {

			c = {
				ci,
				cj,
				key,
				bldVisualMode: 'none',
				bldMeshes: [],
				bldCollMesh: null,
				roadMode: 'none',
				roadMeshes: [],
				fenceLoaded: false,
				fenceMeshes: [],
				areaMode: 'none',
				areaMeshes: [],
				treeMode: 'none',
			};
			this.chunks.set( key, c );

		}

		return c;

	}

	private chunkDist( ci: number, cj: number, x: number, z: number ) {

		const x0 = ci * CHUNK_SIZE, z0 = cj * CHUNK_SIZE;
		const dx = Math.max( x0 - x, 0, x - ( x0 + CHUNK_SIZE ) );
		const dz = Math.max( z0 - z, 0, z - ( z0 + CHUNK_SIZE ) );
		return Math.hypot( dx, dz );

	}

	private indexBuildings( buildings: BuildingSpec[] ) {

		for ( const b of buildings ) {

			if ( b.outer.length < 3 ) continue;
			let sx = 0, sz = 0;
			for ( const [ x, z ] of b.outer ) {

				sx += x;
				sz += z;

			}

			const cx = sx / b.outer.length, cz = sz / b.outer.length;
			const ci = Math.floor( cx / CHUNK_SIZE ), cj = Math.floor( cz / CHUNK_SIZE );
			const [ x0, z0, x1, z1 ] = ringBbox( b.outer );
			const c = this.getChunk( ci, cj, true )!;
			if ( ! c.buildings ) c.buildings = [];
			c.buildings.push( {
				spec: b,
				area: Math.abs( ringArea( b.outer ) ),
				height: b.top - b.ground,
				x0,
				z0,
				x1,
				z1,
			} );
			if ( ci < this.minCi ) this.minCi = ci;
			if ( ci > this.maxCi ) this.maxCi = ci;
			if ( cj < this.minCj ) this.minCj = cj;
			if ( cj > this.maxCj ) this.maxCj = cj;

		}

	}

	private indexRoads( roads: WorldRoad[], junctions: number[], crossings: number[] ) {

		const maxSeg = CHUNK_SIZE * 0.5;
		roads.forEach( ( r, id ) => {

			const raw = r.p;
			if ( raw.length < 4 ) return;
			// Разбиваем слишком длинные сегменты и группируем подряд идущие по чанку середины сегмента
			let curKey = '';
			let curCi = 0, curCj = 0;
			let run: number[] = [];
			let x0 = Infinity, z0 = Infinity, x1 = - Infinity, z1 = - Infinity;

			const flush = () => {

				if ( run.length < 4 ) return;
				const c = this.getChunk( curCi, curCj, true )!;
				if ( ! c.roads ) c.roads = [];
				c.roads.push( { road: { p: run, w: r.w, k: r.k, m: r.m, l: r.l }, id, x0, z0, x1, z1 } );
				run = [];
				x0 = Infinity; z0 = Infinity; x1 = - Infinity; z1 = - Infinity;

			};

			const pushSeg = ( ax: number, az: number, bx: number, bz: number ) => {

				const mx = ( ax + bx ) * 0.5, mz = ( az + bz ) * 0.5;
				const ci = Math.floor( mx / CHUNK_SIZE ), cj = Math.floor( mz / CHUNK_SIZE );
				const key = `${ci},${cj}`;
				if ( key !== curKey ) {

					flush();
					curKey = key;
					curCi = ci;
					curCj = cj;
					run.push( ax, az );
					x0 = Math.min( x0, ax ); x1 = Math.max( x1, ax );
					z0 = Math.min( z0, az ); z1 = Math.max( z1, az );

				} else if ( ! run.length ) {

					run.push( ax, az );
					x0 = Math.min( x0, ax ); x1 = Math.max( x1, ax );
					z0 = Math.min( z0, az ); z1 = Math.max( z1, az );

				}

				run.push( bx, bz );
				x0 = Math.min( x0, bx ); x1 = Math.max( x1, bx );
				z0 = Math.min( z0, bz ); z1 = Math.max( z1, bz );

			};

			for ( let i = 2; i + 1 < raw.length; i += 2 ) {

				const ax = raw[ i - 2 ], az = raw[ i - 1 ], bx = raw[ i ], bz = raw[ i + 1 ];
				const len = Math.hypot( bx - ax, bz - az );
				const n = len > maxSeg ? Math.ceil( len / maxSeg ) : 1;
				for ( let s = 0; s < n; s ++ ) {

					const t0 = s / n, t1 = ( s + 1 ) / n;
					pushSeg( ax + ( bx - ax ) * t0, az + ( bz - az ) * t0, ax + ( bx - ax ) * t1, az + ( bz - az ) * t1 );

				}

			}

			flush();

		} );

		for ( let i = 0; i + 1 < junctions.length; i += 2 ) {

			const x = junctions[ i ], z = junctions[ i + 1 ];
			const c = this.getChunk( Math.floor( x / CHUNK_SIZE ), Math.floor( z / CHUNK_SIZE ), true )!;
			if ( ! c.junctions ) c.junctions = [];
			c.junctions.push( x, z );

		}

		for ( let i = 0; i + 3 < crossings.length; i += 4 ) {

			const x = crossings[ i ], z = crossings[ i + 1 ];
			const c = this.getChunk( Math.floor( x / CHUNK_SIZE ), Math.floor( z / CHUNK_SIZE ), true )!;
			if ( ! c.crossings ) c.crossings = [];
			c.crossings.push( x, z, crossings[ i + 2 ], crossings[ i + 3 ] );

		}

	}

	private indexBarriers( barriers: WorldBarrier[] ) {

		for ( const b of barriers ) {

			if ( b.p.length < 4 ) continue;
			const gates: [ XZ, number ][] = [];
			for ( let i = 0; i + 1 < ( b.g || [] ).length; i += 2 ) {

				const idx = b.g![ i ] * 2;
				if ( idx + 1 < b.p.length ) gates.push( [ [ b.p[ idx ], b.p[ idx + 1 ] ], b.g![ i + 1 ] ] );

			}

			let curKey = '', curCi = 0, curCj = 0, run: number[] = [];
			const flush = () => {

				if ( run.length < 4 ) return;
				const c = this.getChunk( curCi, curCj, true )!;
				if ( ! c.barriers ) c.barriers = [];
				c.barriers.push( { p: run, t: b.t, h: b.h, gaps: gates } );
				run = [];

			};

			for ( let i = 2; i + 1 < b.p.length; i += 2 ) {

				const ax = b.p[ i - 2 ], az = b.p[ i - 1 ], bx = b.p[ i ], bz = b.p[ i + 1 ];
				const mx = ( ax + bx ) * 0.5, mz = ( az + bz ) * 0.5;
				const ci = Math.floor( mx / CHUNK_SIZE ), cj = Math.floor( mz / CHUNK_SIZE );
				const key = `${ci},${cj}`;
				if ( key !== curKey ) {

					flush();
					curKey = key;
					curCi = ci;
					curCj = cj;
					run.push( ax, az );

				} else if ( ! run.length ) {

					run.push( ax, az );

				}

				run.push( bx, bz );

			}

			flush();

		}

	}

	private indexAreas( areas: WorldArea[] ) {

		const largeLimit = CHUNK_SIZE * 1.5;
		const coarseEdge = Math.max( 40, ( this.hf.step > 1000 ? 22 : this.hf.step ) * 1.2 );

		areas.forEach( ( a, idx ) => {

			if ( a.o.length < 6 ) return;
			const [ x0, z0, x1, z1 ] = polyBbox( a.o );
			const ci0 = Math.floor( x0 / CHUNK_SIZE ), ci1 = Math.floor( x1 / CHUNK_SIZE );
			const cj0 = Math.floor( z0 / CHUNK_SIZE ), cj1 = Math.floor( z1 / CHUNK_SIZE );

			// 1. Покрытия для рендера
			if ( x1 - x0 <= largeLimit && z1 - z0 <= largeLimit ) {

				let sx = 0, sz = 0;
				const n = a.o.length / 2;
				for ( let i = 0; i < a.o.length; i += 2 ) {

					sx += a.o[ i ];
					sz += a.o[ i + 1 ];

				}

				const c = this.getChunk( Math.floor( ( sx / n ) / CHUNK_SIZE ), Math.floor( ( sz / n ) / CHUNK_SIZE ), true )!;
				if ( ! c.areas ) c.areas = [];
				c.areas.push( a );

			} else {

				// Крупный полигон (лес/водоём) — триангулируем 1 раз грубо и раскладываем треугольники по чанкам без дублей
				const tri = triangulateArea( a, coarseEdge, this.hf );
				if ( tri ) {

					const buckets = new Map<string, XZ[][]>();
					for ( const t of tri.tris ) {

						const tcx = ( t[ 0 ][ 0 ] + t[ 1 ][ 0 ] + t[ 2 ][ 0 ] ) / 3;
						const tcz = ( t[ 0 ][ 1 ] + t[ 1 ][ 1 ] + t[ 2 ][ 1 ] ) / 3;
						const key = `${Math.floor( tcx / CHUNK_SIZE )},${Math.floor( tcz / CHUNK_SIZE )}`;
						let list = buckets.get( key );
						if ( ! list ) buckets.set( key, list = [] );
						list.push( t );

					}

					for ( const [ key, tris ] of buckets ) {

						const [ ci, cj ] = key.split( ',' ).map( Number );
						const c = this.getChunk( ci, cj, true )!;
						if ( ! c.preAreas ) c.preAreas = [];
						c.preAreas.push( { type: tri.type, tris, jitter: tri.jitter } );

					}

				}

			}

			// 2. Индекс для 3D-травы и препятствий травы
			const isGrass = a.k === 0 || a.k === 4 || a.k === 6 || a.k === 7;
			const gRef: GrassFieldRef | null = isGrass ? { a, density: a.k === 0 || a.k === 6 ? 0.75 : 0.35, x0, z0, x1, z1 } : null;
			const bRef: BlockAreaRef | null = ! isGrass ? { flat: a.o, x0, z0, x1, z1 } : null;

			// 3. Индекс для процедурных деревьев (парки k=6, кусты k=7, леса k=4)
			const spacing = a.k === 4 ? 7 : a.k === 7 ? 11 : a.k === 6 ? 16 : 0;
			const tRef: TreePolyRef | null = this.proceduralTrees && spacing > 0
				? { a, spacing, ax0: x0, az0: z0, ax1: x1, az1: z1, salt: idx + 1 }
				: null;

			if ( gRef || bRef || tRef ) {

				for ( let ci = ci0; ci <= ci1; ci ++ ) for ( let cj = cj0; cj <= cj1; cj ++ ) {

					const c = this.getChunk( ci, cj, true )!;
					if ( gRef ) {

						if ( ! c.grassFields ) c.grassFields = [];
						c.grassFields.push( gRef );

					}

					if ( bRef ) {

						if ( ! c.blockAreas ) c.blockAreas = [];
						c.blockAreas.push( bRef );

					}

					if ( tRef ) {

						if ( ! c.treePolys ) c.treePolys = [];
						c.treePolys.push( tRef );

					}

				}

			}

		} );

	}

	private indexTrees( trees: number[] ) {

		for ( let i = 0; i + 2 < trees.length; i += 3 ) {

			const x = trees[ i ], z = trees[ i + 1 ], sc = trees[ i + 2 ];
			const c = this.getChunk( Math.floor( x / CHUNK_SIZE ), Math.floor( z / CHUNK_SIZE ), true )!;
			if ( ! c.explicitTrees ) c.explicitTrees = [];
			c.explicitTrees.push( x, z, sc );

		}

	}

	// Быстрая проверка «точка заблокирована дорогой/домом/площадкой» для 3D-травы, с ленивым кэшем 128м-блоков
	private makeGrassBlocked() {

		const BCELL = 128;
		return ( x: number, z: number ) => {

			if ( x < this.hf.minX || x > this.hf.minX + this.hf.size || z < this.hf.minZ || z > this.hf.minZ + this.hf.size ) return true;
			const bx = Math.floor( x / BCELL ), bz = Math.floor( z / BCELL );
			const key = `${bx},${bz}`;
			let block = this.grassBlockCache.get( key );
			if ( ! block ) {

				if ( this.grassBlockCache.size >= 24 ) {

					const first = this.grassBlockCache.keys().next().value;
					if ( first !== undefined ) this.grassBlockCache.delete( first );

				}

				const rx0 = bx * BCELL, rz0 = bz * BCELL, rx1 = rx0 + BCELL, rz1 = rz0 + BCELL;
				const ci0 = Math.floor( ( rx0 - 150 ) / CHUNK_SIZE ), ci1 = Math.floor( ( rx1 + 150 ) / CHUNK_SIZE );
				const cj0 = Math.floor( ( rz0 - 150 ) / CHUNK_SIZE ), cj1 = Math.floor( ( rz1 + 150 ) / CHUNK_SIZE );
				const polys: { test: BandedRing; x0: number; z0: number; x1: number; z1: number }[] = [];
				const segs: number[][] = [];
				const seenAreas = new Set<BlockAreaRef>();

				for ( let ci = ci0; ci <= ci1; ci ++ ) for ( let cj = cj0; cj <= cj1; cj ++ ) {

					const c = this.getChunk( ci, cj );
					if ( ! c ) continue;
					if ( c.buildings ) for ( const b of c.buildings ) {

						if ( b.x1 < rx0 || b.x0 > rx1 || b.z1 < rz0 || b.z0 > rz1 ) continue;
						polys.push( { test: new BandedRing( b.spec.outer ), x0: b.x0, z0: b.z0, x1: b.x1, z1: b.z1 } );

					}

					if ( c.blockAreas ) for ( const a of c.blockAreas ) {

						if ( seenAreas.has( a ) ) continue;
						seenAreas.add( a );
						if ( a.x1 < rx0 || a.x0 > rx1 || a.z1 < rz0 || a.z0 > rz1 ) continue;
						polys.push( { test: new BandedRing( a.flat ), x0: a.x0, z0: a.z0, x1: a.x1, z1: a.z1 } );

					}

					if ( c.roads ) for ( const item of c.roads ) {

						const r = item.road;
						if ( r.k > 3 ) continue;
						const hw = r.w / 2 + 0.4;
						if ( item.x1 + hw < rx0 || item.x0 - hw > rx1 || item.z1 + hw < rz0 || item.z0 - hw > rz1 ) continue;
						for ( let i = 2; i < r.p.length; i += 2 ) {

							const ax = r.p[ i - 2 ], az = r.p[ i - 1 ], bx2 = r.p[ i ], bz2 = r.p[ i + 1 ];
							if ( Math.max( ax, bx2 ) + hw < rx0 || Math.min( ax, bx2 ) - hw > rx1 ) continue;
							if ( Math.max( az, bz2 ) + hw < rz0 || Math.min( az, bz2 ) - hw > rz1 ) continue;
							segs.push( [ ax, az, bx2, bz2, hw ] );

						}

					}

				}

				block = { polys, segs };
				this.grassBlockCache.set( key, block );

			}

			for ( const s of block.segs ) {

				const [ ax, az, bx2, bz2, hw ] = s;
				const dx = bx2 - ax, dz = bz2 - az, l2 = dx * dx + dz * dz || 1;
				const t = Math.max( 0, Math.min( 1, ( ( x - ax ) * dx + ( z - az ) * dz ) / l2 ) );
				if ( Math.hypot( ax + dx * t - x, az + dz * t - z ) < hw ) return true;

			}

			for ( const p of block.polys ) {

				if ( x >= p.x0 && x <= p.x1 && z >= p.z0 && z <= p.z1 && p.test.contains( x, z ) ) return true;

			}

			return false;

		};

	}

	private queryGrassFields( x0: number, z0: number, x1: number, z1: number ): GrassPoly[] {

		const ci0 = Math.floor( x0 / CHUNK_SIZE ), ci1 = Math.floor( x1 / CHUNK_SIZE );
		const cj0 = Math.floor( z0 / CHUNK_SIZE ), cj1 = Math.floor( z1 / CHUNK_SIZE );
		const out: GrassPoly[] = [];
		const seen = new Set<GrassFieldRef>();
		for ( let ci = ci0; ci <= ci1; ci ++ ) for ( let cj = cj0; cj <= cj1; cj ++ ) {

			const c = this.getChunk( ci, cj );
			if ( ! c?.grassFields ) continue;
			for ( const gf of c.grassFields ) {

				if ( seen.has( gf ) ) continue;
				seen.add( gf );
				if ( gf.x1 < x0 || gf.x0 > x1 || gf.z1 < z0 || gf.z0 > z1 ) continue;
				if ( ! gf.poly ) {

					gf.poly = {
						ring: pairs( gf.a.o ),
						holes: gf.a.h ? gf.a.h.map( pairs ) : undefined,
						density: gf.density,
						bb: [ gf.x0, gf.z0, gf.x1, gf.z1 ],
					};

				}

				out.push( gf.poly );

			}

		}

		return out;

	}

	private getMacroChunk( ci: number, cj: number, create = false ): MacroChunkData | undefined {

		const mi = Math.floor( ci / 2 ), mj = Math.floor( cj / 2 );
		const key = `${mi},${mj}`;
		let m = this.macroChunks.get( key );
		if ( ! m && create ) {

			m = {
				mi,
				mj,
				key,
				bldMeshes: [],
				bldMask: 0,
				bldDirty: false,
				bldUrgent: false,
				areaMeshes: [],
				areaMask: 0,
				areaDirty: false,
				areaUrgent: false,
				roadMeshes: [],
				roadMask: 0,
				roadDirty: false,
				roadUrgent: false,
			};
			this.macroChunks.set( key, m );

		}

		return m;

	}

	private markMacroDirty( c: ChunkData, kind: 'bld' | 'area' | 'road', urgent = false ) {

		const m = this.getMacroChunk( c.ci, c.cj, true )!;
		if ( kind === 'bld' ) {

			m.bldDirty = true;
			if ( urgent ) m.bldUrgent = true;

		} else if ( kind === 'area' ) {

			m.areaDirty = true;
			if ( urgent ) m.areaUrgent = true;

		} else {

			m.roadDirty = true;
			if ( urgent ) m.roadUrgent = true;

		}

		this.dirtyMacros.add( m );

	}

	private macroSubChunks( m: MacroChunkData, pred: ( c: ChunkData ) => boolean ): { mask: number; list: ChunkData[] } {

		let mask = 0;
		const list: ChunkData[] = [];
		for ( let dj = 0; dj < 2; dj ++ ) for ( let di = 0; di < 2; di ++ ) {

			const c = this.getChunk( m.mi * 2 + di, m.mj * 2 + dj );
			if ( c && pred( c ) ) {

				mask |= 1 << ( ( dj << 1 ) | di );
				list.push( c );

			}

		}

		return { mask, list };

	}

	private disposeMeshList( list: THREE.Object3D[], group: THREE.Group ) {

		for ( const mesh of list ) {

			( mesh as THREE.Mesh ).geometry?.dispose();
			group.remove( mesh );

		}

	}

	private rebuildMacroBuildings( m: MacroChunkData, force = false ): boolean {

		m.bldDirty = false;
		m.bldUrgent = false;
		const { mask, list } = this.macroSubChunks( m, ( c ) => c.bldVisualMode === 'far' );
		if ( ! force && mask === m.bldMask ) return false;

		this.disposeMeshList( m.bldMeshes, this.buildingGroup );
		m.bldMeshes = [];
		m.bldMask = mask;
		if ( ! mask ) return false;

		const specs: BuildingSpec[] = [];
		for ( const c of list ) {

			if ( ! c.buildings?.length ) continue;
			for ( const b of c.buildings ) {

				if ( b.area < 45 && b.height <= 4.5 ) continue;
				specs.push( b.spec );

			}

		}

		if ( ! specs.length ) return false;
		const geo = buildBuildingGeometry( specs, { detail: 'far', spawnPoint: this.spawnPoint, visual: true, collision: false, merged: true } );
		geo.collision.dispose();
		if ( geo.merged ) {

			const mesh = new THREE.Mesh( geo.merged, getFarBuildingMaterial() );
			mesh.frustumCulled = true;
			this.buildingGroup.add( mesh );
			m.bldMeshes.push( mesh );
			return true;

		}

		return false;

	}

	private rebuildMacroAreas( m: MacroChunkData ): boolean {

		m.areaDirty = false;
		m.areaUrgent = false;
		const { mask, list } = this.macroSubChunks( m, ( c ) => c.areaMode === 'far' );
		if ( mask === m.areaMask ) return false;

		this.disposeMeshList( m.areaMeshes, this.lawnsGroup );
		m.areaMeshes = [];
		m.areaMask = mask;
		if ( ! mask ) return false;

		const areas: WorldArea[] = [];
		const preAreas: PreTriArea[] = [];
		for ( const c of list ) {

			if ( c.areas ) areas.push( ...c.areas );
			if ( c.preAreas ) preAreas.push( ...c.preAreas );

		}

		if ( ! areas.length && ! preAreas.length ) return false;
		const meshes = buildAreaChunk( areas, preAreas, this.hf, this.areaMats.materials, false );
		for ( const mesh of meshes ) {

			this.lawnsGroup.add( mesh );
			m.areaMeshes.push( mesh );

		}

		return meshes.length > 0;

	}

	private rebuildMacroRoads( m: MacroChunkData ): boolean {

		m.roadDirty = false;
		m.roadUrgent = false;
		const { mask, list } = this.macroSubChunks( m, ( c ) => c.roadMode === 'mid' );
		if ( mask === m.roadMask ) return false;

		this.disposeMeshList( m.roadMeshes, this.roadsGroup );
		m.roadMeshes = [];
		m.roadMask = mask;
		if ( ! mask ) return false;

		const roads: ChunkRoadEntry[] = [];
		for ( const c of list ) if ( c.roads ) roads.push( ...c.roads );
		if ( ! roads.length ) return false;

		const meshes = buildRoadChunk( roads, [], () => false, () => false, this.hf, this.roadMats, false );
		for ( const mesh of meshes ) {

			this.roadsGroup.add( mesh );
			m.roadMeshes.push( mesh );

		}

		return meshes.length > 0;

	}

	private flushMacroChunks( deadlineMs: number, builtInFrame: boolean ) {

		if ( ! this.dirtyMacros.size ) return;
		let built = builtInFrame;
		for ( const m of [ ...this.dirtyMacros ] ) {

			if ( m.bldDirty ) {

				const willEmpty = this.macroSubChunks( m, ( c ) => c.bldVisualMode === 'far' ).mask === 0;
				if ( willEmpty || m.bldUrgent || ! built || performance.now() < deadlineMs ) {

					if ( this.rebuildMacroBuildings( m ) ) built = true;

				}

			}

			if ( m.areaDirty ) {

				const willEmpty = this.macroSubChunks( m, ( c ) => c.areaMode === 'far' ).mask === 0;
				if ( willEmpty || m.areaUrgent || ! built || performance.now() < deadlineMs ) {

					if ( this.rebuildMacroAreas( m ) ) built = true;

				}

			}

			if ( m.roadDirty ) {

				const willEmpty = this.macroSubChunks( m, ( c ) => c.roadMode === 'mid' ).mask === 0;
				if ( willEmpty || m.roadUrgent || ! built || performance.now() < deadlineMs ) {

					if ( this.rebuildMacroRoads( m ) ) built = true;

				}

			}

			if ( ! m.bldDirty && ! m.areaDirty && ! m.roadDirty ) {

				this.dirtyMacros.delete( m );
				if ( ! m.bldMask && ! m.areaMask && ! m.roadMask ) this.macroChunks.delete( m.key );

			}

		}

	}

	private buildChunkBuildingsVisual( c: ChunkData, mode: Exclude<BldVisualMode, 'none'> ): boolean {

		const prev = c.bldVisualMode;
		this.disposeMeshList( c.bldMeshes, this.buildingGroup );
		c.bldMeshes = [];
		c.bldVisualMode = mode;

		if ( mode === 'far' ) {

			if ( prev !== 'far' ) this.markMacroDirty( c, 'bld', prev === 'near' || prev === 'mid' );
			return false;

		}

		if ( prev === 'far' ) this.markMacroDirty( c, 'bld', true );
		if ( ! c.buildings?.length ) return false;

		const list = c.buildings.map( ( b ) => b.spec );
		const detail: BuildingDetail = mode === 'near' && this.nearDetail ? 'near' : 'far';
		const geo = buildBuildingGeometry( list, { detail, spawnPoint: this.spawnPoint, visual: true, collision: false } );
		const built = buildingMeshes( geo, this.anisotropy );
		for ( const child of [ ...built.children ] ) {

			child.frustumCulled = true;
			this.buildingGroup.add( child );
			c.bldMeshes.push( child );

		}

		geo.collision.dispose();
		return true;

	}

	private buildChunkBuildingsCollision( c: ChunkData ): boolean {

		if ( c.bldCollMesh ) {

			this.collision.removeMesh( c.bldCollMesh );
			c.bldCollMesh.geometry.dispose();
			c.bldCollMesh = null;

		}

		if ( ! c.buildings?.length ) return false;
		const list = c.buildings.map( ( b ) => b.spec );
		const detail: BuildingDetail = this.nearDetail ? 'near' : 'far';
		const geo = buildBuildingGeometry( list, { detail, spawnPoint: this.spawnPoint, visual: false, collision: true } );
		for ( const wg of geo.walls ) wg?.dispose();
		geo.roofs?.dispose();
		geo.merged?.dispose();
		if ( geo.collision.attributes.position.count > 0 ) {

			const mesh = new THREE.Mesh( geo.collision );
			mesh.updateMatrixWorld( true );
			mesh.userData.identity = true;
			this.collision.addMesh( mesh, false ); // ленивый MeshBVH
			c.bldCollMesh = mesh;

		} else {

			geo.collision.dispose();

		}

		return true;

	}

	private buildChunkBuildingsVisualAndCollision( c: ChunkData, mode: 'near' | 'mid', detail: BuildingDetail ) {

		const prev = c.bldVisualMode;
		this.disposeMeshList( c.bldMeshes, this.buildingGroup );
		c.bldMeshes = [];
		c.bldVisualMode = mode;
		if ( prev === 'far' ) this.markMacroDirty( c, 'bld', true );

		if ( c.bldCollMesh ) {

			this.collision.removeMesh( c.bldCollMesh );
			c.bldCollMesh.geometry.dispose();
			c.bldCollMesh = null;

		}

		if ( ! c.buildings?.length ) return;
		const list = c.buildings.map( ( b ) => b.spec );
		const geo = buildBuildingGeometry( list, { detail, spawnPoint: this.spawnPoint, visual: true, collision: true } );
		const built = buildingMeshes( geo, this.anisotropy );
		for ( const child of [ ...built.children ] ) {

			child.frustumCulled = true;
			this.buildingGroup.add( child );
			c.bldMeshes.push( child );

		}

		if ( geo.collision.attributes.position.count > 0 ) {

			const mesh = new THREE.Mesh( geo.collision );
			mesh.updateMatrixWorld( true );
			mesh.userData.identity = true;
			this.collision.addMesh( mesh, false );
			c.bldCollMesh = mesh;

		} else {

			geo.collision.dispose();

		}

	}

	private unloadChunkBuildingsVisual( c: ChunkData ) {

		if ( c.bldVisualMode === 'far' ) this.markMacroDirty( c, 'bld' );
		this.disposeMeshList( c.bldMeshes, this.buildingGroup );
		c.bldMeshes = [];
		c.bldVisualMode = 'none';

	}

	private unloadChunkBuildingsCollision( c: ChunkData ) {

		if ( ! c.bldCollMesh ) return;
		this.collision.removeMesh( c.bldCollMesh );
		c.bldCollMesh.geometry.dispose();
		c.bldCollMesh = null;

	}

	private buildChunkRoads( c: ChunkData, mode: Exclude<RoadMode, 'none'> ): boolean {

		const prev = c.roadMode;
		this.disposeMeshList( c.roadMeshes, this.roadsGroup );
		c.roadMeshes = [];
		c.roadMode = mode;

		if ( mode === 'mid' ) {

			if ( prev !== 'mid' ) this.markMacroDirty( c, 'road', prev === 'near' );
			return false;

		}

		if ( prev === 'mid' ) this.markMacroDirty( c, 'road', true );
		if ( ! c.roads?.length && ! c.crossings?.length ) return false;

		const near = true;
		let nearJ = ( _x: number, _z: number, _r: number ) => false;
		let onOther = ( _x: number, _z: number, _self: number ) => false;

		{

			const jCell = 16;
			const jMap = new Map<string, number[]>();
			const rCell = 24;
			const rMap = new Map<string, number[][]>();

			for ( let di = - 1; di <= 1; di ++ ) for ( let dj = - 1; dj <= 1; dj ++ ) {

				const nb = this.getChunk( c.ci + di, c.cj + dj );
				if ( ! nb ) continue;
				if ( nb.junctions ) for ( let i = 0; i < nb.junctions.length; i += 2 ) {

					const jx = nb.junctions[ i ], jz = nb.junctions[ i + 1 ];
					const k = `${Math.floor( jx / jCell )},${Math.floor( jz / jCell )}`;
					let arr = jMap.get( k );
					if ( ! arr ) jMap.set( k, arr = [] );
					arr.push( jx, jz );

				}

				if ( nb.roads ) for ( const item of nb.roads ) {

					const r = item.road;
					if ( r.k > 2 ) continue;
					const hw = r.w / 2;
					for ( let i = 2; i < r.p.length; i += 2 ) {

						const s = [ r.p[ i - 2 ], r.p[ i - 1 ], r.p[ i ], r.p[ i + 1 ], hw, item.id ];
						const rx0 = Math.floor( ( Math.min( s[ 0 ], s[ 2 ] ) - hw ) / rCell );
						const rx1 = Math.floor( ( Math.max( s[ 0 ], s[ 2 ] ) + hw ) / rCell );
						const rz0 = Math.floor( ( Math.min( s[ 1 ], s[ 3 ] ) - hw ) / rCell );
						const rz1 = Math.floor( ( Math.max( s[ 1 ], s[ 3 ] ) + hw ) / rCell );
						for ( let a = rx0; a <= rx1; a ++ ) for ( let b = rz0; b <= rz1; b ++ ) {

							const k = `${a},${b}`;
							let arr = rMap.get( k );
							if ( ! arr ) rMap.set( k, arr = [] );
							arr.push( s );

						}

					}

				}

			}

			nearJ = ( x: number, z: number, r: number ) => {

				const cx = Math.floor( x / jCell ), cz = Math.floor( z / jCell );
				for ( let i = - 1; i <= 1; i ++ ) for ( let j = - 1; j <= 1; j ++ ) {

					const list = jMap.get( `${cx + i},${cz + j}` );
					if ( ! list ) continue;
					for ( let k = 0; k < list.length; k += 2 ) if ( Math.hypot( list[ k ] - x, list[ k + 1 ] - z ) < r ) return true;

				}

				return false;

			};

			onOther = ( x: number, z: number, self: number ) => {

				const list = rMap.get( `${Math.floor( x / rCell )},${Math.floor( z / rCell )}` );
				if ( ! list ) return false;
				for ( const [ ax, az, bx, bz, hw, ri ] of list ) {

					if ( ri === self ) continue;
					const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1;
					const t = Math.max( 0, Math.min( 1, ( ( x - ax ) * dx + ( z - az ) * dz ) / l2 ) );
					if ( Math.hypot( ax + dx * t - x, az + dz * t - z ) < hw - 0.2 ) return true;

				}

				return false;

			};

		}

		const meshes = buildRoadChunk( c.roads || [], c.crossings || [], nearJ, onOther, this.hf, this.roadMats, near );
		for ( const m of meshes ) {

			this.roadsGroup.add( m );
			c.roadMeshes.push( m );

		}

		return meshes.length > 0;

	}

	private unloadChunkRoads( c: ChunkData ) {

		if ( c.roadMode === 'mid' ) this.markMacroDirty( c, 'road' );
		this.disposeMeshList( c.roadMeshes, this.roadsGroup );
		c.roadMeshes = [];
		c.roadMode = 'none';

	}

	private buildChunkFences( c: ChunkData ): boolean {

		if ( c.fenceLoaded ) return false;
		c.fenceLoaded = true;
		if ( ! c.barriers?.length ) return false;
		const meshes = buildBarrierChunk( c.barriers, this.hf, this.barrierMats );
		for ( const m of meshes ) {

			this.fencesGroup.add( m );
			c.fenceMeshes.push( m );

		}

		return meshes.length > 0;

	}

	private unloadChunkFences( c: ChunkData ) {

		if ( ! c.fenceLoaded ) return;
		this.disposeMeshList( c.fenceMeshes, this.fencesGroup );
		c.fenceMeshes = [];
		c.fenceLoaded = false;

	}

	private buildChunkAreas( c: ChunkData, mode: Exclude<AreaMode, 'none'> ): boolean {

		const prev = c.areaMode;
		this.disposeMeshList( c.areaMeshes, this.lawnsGroup );
		c.areaMeshes = [];
		c.areaMode = mode;

		if ( mode === 'far' ) {

			if ( prev !== 'far' ) this.markMacroDirty( c, 'area', prev === 'near' );
			return false;

		}

		if ( prev === 'far' ) this.markMacroDirty( c, 'area', true );
		if ( ! c.areas?.length && ! c.preAreas?.length ) return false;
		const meshes = buildAreaChunk( c.areas || [], c.preAreas || [], this.hf, this.areaMats.materials, true );
		for ( const m of meshes ) {

			this.lawnsGroup.add( m );
			c.areaMeshes.push( m );

		}

		return meshes.length > 0;

	}

	private unloadChunkAreas( c: ChunkData ) {

		if ( c.areaMode === 'far' ) this.markMacroDirty( c, 'area' );
		this.disposeMeshList( c.areaMeshes, this.lawnsGroup );
		c.areaMeshes = [];
		c.areaMode = 'none';

	}

	private scatterChunkTrees( c: ChunkData ): number[] {

		const out: number[] = [];
		if ( c.explicitTrees ) for ( let i = 0; i < c.explicitTrees.length; i ++ ) out.push( c.explicitTrees[ i ] );
		if ( ! this.proceduralTrees || ! c.treePolys?.length ) return out;

		const x0 = c.ci * CHUNK_SIZE, z0 = c.cj * CHUNK_SIZE;
		const x1 = x0 + CHUNK_SIZE, z1 = z0 + CHUNK_SIZE;
		const maxX = this.bounds.minX + this.bounds.size, maxZ = this.bounds.minZ + this.bounds.size;

		// Локальная сетка зданий для этого чанка (+1 соседний по краю)
		const BCELL = 50;
		const bGrid = new Map<string, BuildingEntry[]>();
		for ( let di = - 1; di <= 1; di ++ ) for ( let dj = - 1; dj <= 1; dj ++ ) {

			const nb = this.getChunk( c.ci + di, c.cj + dj );
			if ( ! nb?.buildings ) continue;
			for ( const b of nb.buildings ) {

				if ( b.x1 < x0 || b.x0 > x1 || b.z1 < z0 || b.z0 > z1 ) continue;
				const gx0 = Math.floor( b.x0 / BCELL ), gx1 = Math.floor( b.x1 / BCELL );
				const gz0 = Math.floor( b.z0 / BCELL ), gz1 = Math.floor( b.z1 / BCELL );
				for ( let gx = gx0; gx <= gx1; gx ++ ) for ( let gz = gz0; gz <= gz1; gz ++ ) {

					const k = `${gx},${gz}`;
					let arr = bGrid.get( k );
					if ( ! arr ) bGrid.set( k, arr = [] );
					arr.push( b );

				}

			}

		}

		const inBuilding = ( x: number, z: number ) => {

			const list = bGrid.get( `${Math.floor( x / BCELL )},${Math.floor( z / BCELL )}` );
			if ( ! list ) return false;
			for ( const b of list ) {

				if ( x < b.x0 || x > b.x1 || z < b.z0 || z > b.z1 ) continue;
				if ( ! pointInRing( x, z, b.spec.outer ) ) continue;
				if ( b.spec.holes && b.spec.holes.some( ( h ) => pointInRing( x, z, h ) ) ) continue;
				return true;

			}

			return false;

		};

		for ( const tp of c.treePolys ) {

			if ( ! tp.outerRing ) {

				tp.outerRing = new BandedRing( tp.a.o );
				tp.holeRings = ( tp.a.h || [] ).map( ( h ) => new BandedRing( h ) );

			}

			const sp = tp.spacing;
			const minX = Math.max( tp.ax0, x0, this.bounds.minX );
			const maxPx = Math.min( tp.ax1, x1, maxX );
			const minZ = Math.max( tp.az0, z0, this.bounds.minZ );
			const maxPz = Math.min( tp.az1, z1, maxZ );
			const gx0 = Math.floor( ( minX - this.bounds.minX ) / sp ) - 1;
			const gx1 = Math.floor( ( maxPx - this.bounds.minX ) / sp ) + 1;
			const gz0 = Math.floor( ( minZ - this.bounds.minZ ) / sp ) - 1;
			const gz1 = Math.floor( ( maxPz - this.bounds.minZ ) / sp ) + 1;

			for ( let gx = gx0; gx <= gx1; gx ++ ) for ( let gz = gz0; gz <= gz1; gz ++ ) {

				const h1 = hashGrid( gx, gz, tp.salt );
				const h2 = hashGrid( gx + 17, gz - 31, tp.salt ^ 0x9e3779b9 );
				const ux = ( h1 & 0xffff ) / 65536;
				const uz = ( ( h1 >>> 16 ) & 0xffff ) / 65536;
				const usc = ( h2 & 0xffff ) / 65536;
				const jx = this.bounds.minX + ( gx + 0.5 + ( ux - 0.5 ) * 0.8 ) * sp;
				const jz = this.bounds.minZ + ( gz + 0.5 + ( uz - 0.5 ) * 0.8 ) * sp;
				if ( jx < x0 || jx >= x1 || jz < z0 || jz >= z1 ) continue;
				if ( jx <= this.bounds.minX || jx >= maxX || jz <= this.bounds.minZ || jz >= maxZ ) continue;
				if ( ! tp.outerRing.contains( jx, jz ) || tp.holeRings!.some( ( hr ) => hr.contains( jx, jz ) ) ) continue;
				if ( inBuilding( jx, jz ) ) continue;
				out.push( Math.round( jx * 10 ) / 10, Math.round( jz * 10 ) / 10, Math.round( ( 0.7 + usc * 0.6 ) * 100 ) / 100 );

			}

		}

		return out;

	}

	private buildChunkTrees( c: ChunkData, lod: TreeLod ): boolean {

		const wantLod: TreeLod = lod === 'near' && this.nearDetail ? 'near' : 'mid';
		if ( c.treeMode === wantLod ) return false;
		if ( this.trees.hasChunk( c.key ) ) {

			this.trees.setChunkLod( c.key, wantLod );
			c.treeMode = wantLod;
			return true;

		}

		const list = this.scatterChunkTrees( c );
		if ( list.length >= 3 ) {

			this.trees.loadChunk( c.key, list, wantLod );
			c.treeMode = wantLod;
			return true;

		}

		c.treeMode = wantLod;
		return false;

	}

	private unloadChunkTrees( c: ChunkData ) {

		if ( c.treeMode === 'none' ) return;
		this.trees.unloadChunk( c.key );
		c.treeMode = 'none';

	}

	private hasLoadedContent( c: ChunkData ) {

		return c.bldVisualMode !== 'none' || c.bldCollMesh !== null || c.roadMode !== 'none' || c.fenceLoaded || c.areaMode !== 'none' || c.treeMode !== 'none';

	}

	private updateLoadedSet( c: ChunkData ) {

		if ( this.hasLoadedContent( c ) ) this.loadedChunks.add( c );
		else this.loadedChunks.delete( c );

	}

	private targetBldMode( d: number, cur: BldVisualMode ): BldVisualMode {

		if ( this.nearDetail ) {

			if ( d <= BLD_NEAR_R ) return 'near';
			if ( cur === 'near' && d <= BLD_NEAR_R + HYST ) return 'near';
			if ( d <= BLD_MID_R ) return 'mid';
			if ( ( cur === 'near' || cur === 'mid' ) && d <= BLD_MID_R + HYST ) return 'mid';

		} else {

			if ( d <= BLD_MID_R ) return 'mid';
			if ( ( cur === 'near' || cur === 'mid' ) && d <= BLD_MID_R + HYST ) return 'mid';

		}

		if ( d <= BLD_FAR_R ) return 'far';
		if ( cur !== 'none' && d <= BLD_FAR_R + HYST ) return 'far';
		return 'none';

	}

	private wantBldColl( d: number, hasColl: boolean, hasBuildings: boolean ) {

		if ( ! hasBuildings ) return false;
		return d <= BLD_COLL_R || ( hasColl && d <= BLD_COLL_R + HYST );

	}

	private targetRoadMode( d: number, cur: RoadMode ): RoadMode {

		if ( d <= ROAD_NEAR_R ) return 'near';
		if ( cur === 'near' && d <= ROAD_NEAR_R + HYST ) return 'near';
		if ( d <= ROAD_MID_R ) return 'mid';
		if ( cur !== 'none' && d <= ROAD_MID_R + HYST ) return 'mid';
		return 'none';

	}

	private wantFence( d: number, loaded: boolean ) {

		return d <= FENCE_R || ( loaded && d <= FENCE_R + HYST );

	}

	private targetAreaMode( d: number, cur: AreaMode ): AreaMode {

		if ( d <= AREA_NEAR_R ) return 'near';
		if ( cur === 'near' && d <= AREA_NEAR_R + HYST ) return 'near';
		if ( d <= AREA_FAR_R ) return 'far';
		if ( cur !== 'none' && d <= AREA_FAR_R + HYST ) return 'far';
		return 'none';

	}

	private targetTreeMode( d: number, cur: 'none' | TreeLod ): 'none' | TreeLod {

		const nearLod: TreeLod = this.nearDetail ? 'near' : 'mid';
		if ( d <= TREE_NEAR_R ) return nearLod;
		if ( cur === 'near' && this.nearDetail && d <= TREE_NEAR_R + HYST ) return 'near';
		if ( d <= TREE_FAR_R ) return 'mid';
		if ( cur !== 'none' && d <= TREE_FAR_R + HYST ) return 'mid';
		return 'none';

	}

	private syncChunkAtDist( c: ChunkData, d: number, syncTrees = true, deadlineMs = Infinity, builtInFrame = false ): boolean {

		let built = builtInFrame;
		const overBudget = () => built && performance.now() >= deadlineMs;

		const wantBld = this.targetBldMode( d, c.bldVisualMode );
		const wantColl = this.wantBldColl( d, !! c.bldCollMesh, !! c.buildings?.length );
		const bldChanged = wantBld !== c.bldVisualMode;
		const collChanged = wantColl !== !! c.bldCollMesh;

		if ( bldChanged || collChanged ) {

			if ( overBudget() ) {

				this.updateLoadedSet( c );
				return built;

			}

			const visDetail: BuildingDetail = wantBld === 'near' && this.nearDetail ? 'near' : 'far';
			const collDetail: BuildingDetail = this.nearDetail ? 'near' : 'far';
			if (
				bldChanged && collChanged &&
				( wantBld === 'near' || wantBld === 'mid' ) && wantColl &&
				visDetail === collDetail && c.buildings?.length
			) {

				this.buildChunkBuildingsVisualAndCollision( c, wantBld, visDetail );
				built = true;

			} else {

				if ( bldChanged ) {

					if ( wantBld === 'none' ) this.unloadChunkBuildingsVisual( c );
					else if ( this.buildChunkBuildingsVisual( c, wantBld ) ) built = true;

				}

				if ( collChanged ) {

					if ( ! wantColl ) this.unloadChunkBuildingsCollision( c );
					else if ( ! overBudget() ) {

						if ( this.buildChunkBuildingsCollision( c ) ) built = true;

					}

				}

			}

		}

		const wantRoad = this.targetRoadMode( d, c.roadMode );
		if ( wantRoad !== c.roadMode ) {

			if ( overBudget() ) {

				this.updateLoadedSet( c );
				return built;

			}

			if ( wantRoad === 'none' ) this.unloadChunkRoads( c );
			else if ( this.buildChunkRoads( c, wantRoad ) ) built = true;

		}

		const wantF = this.wantFence( d, c.fenceLoaded );
		if ( wantF !== c.fenceLoaded ) {

			if ( overBudget() ) {

				this.updateLoadedSet( c );
				return built;

			}

			if ( ! wantF ) this.unloadChunkFences( c );
			else if ( this.buildChunkFences( c ) ) built = true;

		}

		const wantArea = this.targetAreaMode( d, c.areaMode );
		if ( wantArea !== c.areaMode ) {

			if ( overBudget() ) {

				this.updateLoadedSet( c );
				return built;

			}

			if ( wantArea === 'none' ) this.unloadChunkAreas( c );
			else if ( this.buildChunkAreas( c, wantArea ) ) built = true;

		}

		if ( syncTrees ) {

			const wantTree = this.targetTreeMode( d, c.treeMode );
			if ( wantTree !== c.treeMode ) {

				if ( overBudget() ) {

					this.updateLoadedSet( c );
					return built;

				}

				if ( wantTree === 'none' ) this.unloadChunkTrees( c );
				else if ( this.buildChunkTrees( c, wantTree ) ) built = true;

			}

		}

		this.updateLoadedSet( c );
		return built;

	}

	// Синхронная сборка ближнего кольца вокруг старта к первому кадру
	private initNearSpawn() {

		const [ sx, sz ] = this.spawnPoint;
		const r = Math.ceil( BLD_MID_R / CHUNK_SIZE );
		const c0i = Math.floor( sx / CHUNK_SIZE ), c0j = Math.floor( sz / CHUNK_SIZE );
		for ( let ci = c0i - r; ci <= c0i + r; ci ++ ) for ( let cj = c0j - r; cj <= c0j + r; cj ++ ) {

			const c = this.getChunk( ci, cj );
			if ( ! c ) continue;
			const d = this.chunkDist( ci, cj, sx, sz );
			if ( d > BLD_MID_R ) continue;
			this.syncChunkAtDist( c, d, true );

		}

		this.flushMacroChunks( Infinity, false );

	}

	// Пошаговая догрузка/выгрузка чанков вокруг камеры с бюджетом времени на кадр
	update( cam: THREE.Vector3 | null, dt: number ) {

		if ( ! cam ) {

			this.trees.update( dt, cam );
			return;

		}

		const cx = cam.x, cz = cam.z;
		this.lastCam.copy( cam );

		// 1. Выгружаем ушедшие за предел (+гистерезис) чанки
		for ( const c of this.loadedChunks ) {

			const d = this.chunkDist( c.ci, c.cj, cx, cz );
			if ( this.targetBldMode( d, c.bldVisualMode ) === 'none' ) this.unloadChunkBuildingsVisual( c );
			if ( ! this.wantBldColl( d, !! c.bldCollMesh, !! c.buildings?.length ) ) this.unloadChunkBuildingsCollision( c );
			if ( this.targetRoadMode( d, c.roadMode ) === 'none' ) this.unloadChunkRoads( c );
			if ( ! this.wantFence( d, c.fenceLoaded ) ) this.unloadChunkFences( c );
			if ( this.targetAreaMode( d, c.areaMode ) === 'none' ) this.unloadChunkAreas( c );
			if ( this.targetTreeMode( d, c.treeMode ) === 'none' ) this.unloadChunkTrees( c );
			if ( ! this.hasLoadedContent( c ) ) this.loadedChunks.delete( c );

		}

		// 2. Ищем чанки в радиусе видимости, требующие загрузки или смены LOD
		const r = Math.ceil( MAX_LOAD_R / CHUNK_SIZE );
		const c0i = Math.max( this.minCi, Math.floor( cx / CHUNK_SIZE ) - r );
		const c1i = Math.min( this.maxCi, Math.floor( cx / CHUNK_SIZE ) + r );
		const c0j = Math.max( this.minCj, Math.floor( cz / CHUNK_SIZE ) - r );
		const c1j = Math.min( this.maxCj, Math.floor( cz / CHUNK_SIZE ) + r );

		const todo: { c: ChunkData; d: number }[] = [];
		for ( let ci = c0i; ci <= c1i; ci ++ ) for ( let cj = c0j; cj <= c1j; cj ++ ) {

			const c = this.getChunk( ci, cj );
			if ( ! c ) continue;
			const d = this.chunkDist( ci, cj, cx, cz );
			if ( d > MAX_LOAD_R ) continue;

			const wantBld = this.targetBldMode( d, c.bldVisualMode );
			const wantColl = this.wantBldColl( d, !! c.bldCollMesh, !! c.buildings?.length );
			const wantRoad = this.targetRoadMode( d, c.roadMode );
			const wantF = this.wantFence( d, c.fenceLoaded );
			const wantArea = this.targetAreaMode( d, c.areaMode );
			const wantTree = this.targetTreeMode( d, c.treeMode );

			const bldNeed = wantBld !== 'none' && wantBld !== c.bldVisualMode;
			const collNeed = wantColl && ! c.bldCollMesh;
			const roadNeed = wantRoad !== 'none' && wantRoad !== c.roadMode;
			const fenceNeed = wantF && ! c.fenceLoaded;
			const areaNeed = wantArea !== 'none' && wantArea !== c.areaMode;
			const treeNeed = wantTree !== 'none' && wantTree !== c.treeMode;

			if ( bldNeed || collNeed || roadNeed || fenceNeed || areaNeed || treeNeed ) {

				todo.push( { c, d } );

			}

		}

		todo.sort( ( a, b ) => a.d - b.d );

		const t0 = performance.now();
		let builtInFrame = false;
		for ( const { c, d } of todo ) {

			const budget = d <= BLD_COLL_R ? 4.0 : FRAME_BUDGET_MS;
			const deadline = t0 + budget;
			if ( builtInFrame && performance.now() >= deadline ) break;
			builtInFrame = this.syncChunkAtDist( c, d, true, deadline, builtInFrame );

		}

		this.flushMacroChunks( t0 + FRAME_BUDGET_MS, builtInFrame );

		this.grass.update( cam, dt );
		this.trees.update( dt, cam );

	}

	setNearDetail( on: boolean ) {

		if ( this.nearDetail === on ) return;
		this.nearDetail = on;
		const lx = this.lastCam.x, lz = this.lastCam.z;
		for ( const c of this.loadedChunks ) {

			const d = this.chunkDist( c.ci, c.cj, lx, lz );
			if ( c.bldVisualMode === 'near' || c.bldVisualMode === 'mid' ) {

				const wantBld = this.targetBldMode( d, c.bldVisualMode );
				if ( wantBld !== 'none' && wantBld !== c.bldVisualMode ) {

					this.buildChunkBuildingsVisual( c, wantBld );

				}

			}

			if ( c.bldCollMesh ) this.buildChunkBuildingsCollision( c );
			if ( c.treeMode !== 'none' ) {

				const wantTree = this.targetTreeMode( d, c.treeMode );
				if ( wantTree !== 'none' ) this.buildChunkTrees( c, wantTree );

			}

		}

		this.flushMacroChunks( Infinity, false );

	}

	setAreaStyle( type: string, color: THREE.ColorRepresentation, opacity: number ) {

		styleAreaMaterial( this.areaMats.materials[ type ], color, opacity );

	}

	setAreaSatellite( tex: THREE.Texture | null ) {

		setAreaSatelliteMaterials( this.areaMats.materials, tex, this.hf );

	}

	ensureCollisionAt( x: number, z: number ) {

		const pad = 250;
		const ci0 = Math.floor( ( x - pad ) / CHUNK_SIZE );
		const ci1 = Math.floor( ( x + pad ) / CHUNK_SIZE );
		const cj0 = Math.floor( ( z - pad ) / CHUNK_SIZE );
		const cj1 = Math.floor( ( z + pad ) / CHUNK_SIZE );

		for ( let ci = ci0; ci <= ci1; ci ++ ) for ( let cj = cj0; cj <= cj1; cj ++ ) {

			const c = this.getChunk( ci, cj );
			if ( ! c?.buildings?.length || c.bldCollMesh ) continue;
			if ( this.buildChunkBuildingsCollision( c ) ) this.updateLoadedSet( c );

		}

	}

	surfaceHeightAt( x: number, z: number ): number {

		let y = this.hf.at( x, z );
		const pad = 250;
		const ci0 = Math.floor( ( x - pad ) / CHUNK_SIZE );
		const ci1 = Math.floor( ( x + pad ) / CHUNK_SIZE );
		const cj0 = Math.floor( ( z - pad ) / CHUNK_SIZE );
		const cj1 = Math.floor( ( z + pad ) / CHUNK_SIZE );

		for ( let ci = ci0; ci <= ci1; ci ++ ) for ( let cj = cj0; cj <= cj1; cj ++ ) {

			const c = this.getChunk( ci, cj );
			if ( ! c?.buildings?.length ) continue;
			for ( const b of c.buildings ) {

				if ( x < b.x0 || x > b.x1 || z < b.z0 || z > b.z1 ) continue;
				if ( b.spec.top <= y ) continue;
				if ( ! pointInRing( x, z, b.spec.outer ) ) continue;
				if ( b.spec.holes?.some( ( h ) => pointInRing( x, z, h ) ) ) continue;
				y = b.spec.top;

			}

		}

		return y;

	}

	removeBuildingsInRadius( x: number, z: number, radius: number ): RemovedBuildings {

		const pad = 250;
		const ci0 = Math.floor( ( x - radius - pad ) / CHUNK_SIZE );
		const ci1 = Math.floor( ( x + radius + pad ) / CHUNK_SIZE );
		const cj0 = Math.floor( ( z - radius - pad ) / CHUNK_SIZE );
		const cj1 = Math.floor( ( z + radius + pad ) / CHUNK_SIZE );

		const removedSpecs: BuildingSpec[] = [];
		for ( let ci = ci0; ci <= ci1; ci ++ ) for ( let cj = cj0; cj <= cj1; cj ++ ) {

			const c = this.getChunk( ci, cj );
			if ( ! c?.buildings?.length ) continue;
			const kept: BuildingEntry[] = [];
			let changed = false;
			for ( const b of c.buildings ) {

				if ( buildingInRadius( b.spec, x, z, radius ) ) {

					removedSpecs.push( b.spec );
					changed = true;

				} else kept.push( b );

			}

			if ( ! changed ) continue;
			c.buildings = kept;
			if ( c.bldVisualMode === 'far' ) {

				const m = this.getMacroChunk( c.ci, c.cj );
				if ( m ) this.rebuildMacroBuildings( m, true );

			} else if ( c.bldVisualMode !== 'none' ) {

				this.buildChunkBuildingsVisual( c, c.bldVisualMode );

			}

			if ( c.bldCollMesh ) this.buildChunkBuildingsCollision( c );

		}

		if ( ! removedSpecs.length ) return { count: 0, mesh: new THREE.Group(), specs: [] };
		this.totalBuildings -= removedSpecs.length;
		this.onBuildingCountChange?.( this.totalBuildings );
		this.grassBlockCache.clear();

		const removedGeo = buildBuildingGeometry( removedSpecs, { visual: true, collision: false } );
		removedGeo.collision.dispose();
		const mesh = buildingMeshes( removedGeo, this.anisotropy );
		return { count: removedSpecs.length, mesh, specs: removedSpecs };

	}

	dispose() {

		for ( const c of this.loadedChunks ) {

			this.unloadChunkBuildingsVisual( c );
			this.unloadChunkBuildingsCollision( c );
			this.unloadChunkRoads( c );
			this.unloadChunkFences( c );
			this.unloadChunkAreas( c );
			this.unloadChunkTrees( c );

		}

		for ( const m of this.macroChunks.values() ) {

			this.disposeMeshList( m.bldMeshes, this.buildingGroup );
			this.disposeMeshList( m.areaMeshes, this.lawnsGroup );
			this.disposeMeshList( m.roadMeshes, this.roadsGroup );

		}

		this.macroChunks.clear();
		this.dirtyMacros.clear();
		this.loadedChunks.clear();
		this.trees.dispose();
		this.roadMats.dispose();
		this.areaMats.dispose();
		this.barrierMats.dispose();
		this.grass.dispose();

	}

}
