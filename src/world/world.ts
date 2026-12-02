import type * as THREE from 'three';
import type { CollisionWorld } from '../physics/collision.ts';
import type { TreeSet } from '../render/trees.ts';
import type { GrassField } from './landcover.ts';
import type { GroundDetail } from './groundDetail.ts';
import type { Manifest } from './flymap/format.ts';
import type { PackageData } from './osmWorld.ts';

// Где самолёту разбегаться: точка на прямой улице и направление вдоль неё
export interface Runway { x: number; z: number; dx: number; dz: number }

// Загруженный мир: тестовый город или карта .flymap
export interface GameWorld {
	id?: string;
	name: string;
	group: THREE.Group;
	collision: CollisionWorld;
	spawn: THREE.Vector3;
	spawnYaw: number;
	spawnName?: string;
	fog: { color: number; near: number; far: number };
	attribution: string;
	buildingCount: number;
	roadCount?: number;
	treeCount?: number;
	// слои, которые можно выключить в настройках (физику они не трогают)
	layers: Record<string, THREE.Object3D>;
	setLayer( name: string, on: boolean ): void;
	// цвет и прозрачность участков по типам; 'ground' — оттенок земли
	setAreaStyle( type: string, color: THREE.ColorRepresentation, opacity: number ): void;
	areaTypes: string[];
	// cam — позиция камеры
	update( cam: THREE.Vector3 | null, dt: number ): void;
	dispose?(): void;
	grass: GrassField;
	trees: TreeSet;
	runways: Runway[];
	detail?: GroundDetail | null;
	imagery?: { source: string | null; zoom: number | null };
	imageryPromise?: Promise<unknown>;
	data?: PackageData;
	manifest?: Manifest;
}
