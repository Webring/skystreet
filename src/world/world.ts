import type * as THREE from 'three';
import type { CollisionWorld } from '../physics/collision.ts';
import type { CraterOptions } from '../physics/heightfield.ts';
import type { RemovedTree, TreeSet } from '../render/trees.ts';
import type { BuildingSpec } from './buildings.ts';
import type { GrassField } from './landcover.ts';
import type { GroundDetail } from './groundDetail.ts';
import type { Manifest } from './flymap/format.ts';
import type { PackageData } from './osmWorld.ts';

// Где самолёту разбегаться: точка на прямой улице и направление вдоль неё
export interface Runway { x: number; z: number; dx: number; dz: number }

export interface RemovedBuildings {
	count: number;
	mesh: THREE.Group;
	specs: BuildingSpec[];
}

export interface RemovedTrees {
	count: number;
	items: RemovedTree[];
}

export interface CarvedCrater {
	mesh: THREE.Mesh;
	groundY: number;
	radius: number;
	depth: number;
}

export interface WorldMapData {
	bounds: { minX: number; minZ: number; size: number };
	buildings: { outer: [ number, number ][]; height: number; name?: string }[];
	roads?: { points: number[]; width: number; kind: number }[];
	areas?: { outer: number[]; type: string }[];
	grid?: { period: number; street: number; half: number };
	getSatelliteCanvas?: () => HTMLCanvasElement | null;
	onSatelliteReady?: ( cb: () => void ) => void;
}

// Загруженный мир: тестовый город или карта .flymap
export interface GameWorld {
	id?: string;
	name: string;
	group: THREE.Group;
	collision: CollisionWorld;
	bounds?: { minX: number; maxX: number; minZ: number; maxZ: number } | null;
	spawn: THREE.Vector3;
	spawnYaw: number;
	spawnName?: string;
	fog: { color: number; near: number; far: number };
	attribution: string;
	buildingCount: number;
	roadCount?: number;
	treeCount?: number;
	mapData?: WorldMapData;
	surfaceHeightAt?( x: number, z: number ): number;
	ensureCollisionAt?( x: number, z: number ): void;
	// слои, которые можно выключить в настройках (физику они не трогают)
	layers: Record<string, THREE.Object3D>;
	setLayer( name: string, on: boolean ): void;
	// цвет и прозрачность участков по типам; 'ground' — оттенок земли
	setAreaStyle( type: string, color: THREE.ColorRepresentation, opacity: number ): void;
	areaTypes: string[];
	// cam — позиция камеры
	update( cam: THREE.Vector3 | null, dt: number ): void;
	dispose?(): void;
	removeBuildingsInRadius( x: number, z: number, radius: number ): RemovedBuildings;
	removeTreesInRadius( x: number, z: number, radius: number ): RemovedTrees;
	carveCrater( opts: CraterOptions ): CarvedCrater;
	grass: GrassField;
	trees: TreeSet;
	runways: Runway[];
	detail?: GroundDetail | null;
	imagery?: { source: string | null; zoom: number | null };
	imageryPromise?: Promise<unknown>;
	data?: PackageData;
	manifest?: Manifest;
}
