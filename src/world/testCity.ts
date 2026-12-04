import * as THREE from 'three';
import { CollisionWorld } from '../physics/collision.ts';
import { HeightField } from '../physics/heightfield.ts';
import { buildBuildingGeometry, type BuildingSpec, type XZ } from './buildings.ts';
import { buildingMeshes, ROOF_COLORS, HOUSE_ROOF_COLORS } from '../render/materials.ts';
import { makeTestGroundTexture } from '../render/textures.ts';
import { createTrees } from '../render/trees.ts';
import { createCraterUniforms, createWorldEditors } from './crater.ts';
import { GrassField, makeTintable, setTint, type GrassPoly } from './landcover.ts';
import type { GameWorld, Runway } from './world.ts';

const _rayOrigin = new THREE.Vector3();
const _rayDown = new THREE.Vector3( 0, - 1, 0 );

// Тестовый город для разбора физики: сетка кварталов, небоскрёбы в центре, ниже к окраинам.
const PALETTE = [
	[ 0xe8e4da, 0xdcd6c8, 0xe9e2cf, 0xd4d8dc, 0xefe9dc ],
	[ 0xb5654a, 0xa85a42, 0xc07a5a, 0xd8cdb2 ],
	[ 0xe6d3a3, 0xe8c9b0, 0xd7c4a8, 0xc9d3c0, 0xf0e6c8 ],
	[ 0x9fb3c4, 0x8ea4b8, 0xb0c0cc, 0x8fa9a8 ],
	[ 0xb8b8b0, 0xa8aaa6, 0xc4bfb2 ],
	[ 0xc9a777, 0xb58e5f, 0xd2c3a3 ],
];

export function createTestCity( { anisotropy = 8 } = {} ): GameWorld {

	let seed = 42;
	const rnd = () => ( seed = ( seed * 16807 ) % 2147483647 ) / 2147483647;
	const pick = <T>( a: T[] ) => a[ Math.floor( rnd() * a.length ) ];

	const period = 80, street = 22, half = 7;
	const buildings: BuildingSpec[] = [];
	const trees: number[] = [];
	const grassFields: GrassPoly[] = [];

	for ( let bi = - half; bi < half; bi ++ ) for ( let bj = - half; bj < half; bj ++ ) {

		const x0 = bi * period + street / 2, z0 = bj * period + street / 2;
		const size = period - street;
		const cx = x0 + size / 2, cz = z0 + size / 2;
		const r = Math.hypot( cx, cz );

		// Парк на юге от центра
		if ( bi === - 1 && bj === 1 ) {

			for ( let k = 0; k < 40; k ++ ) trees.push( x0 + 4 + rnd() * ( size - 8 ), z0 + 4 + rnd() * ( size - 8 ), 0.8 + rnd() * 0.5 );
			grassFields.push( { ring: [ [ x0 + 1, z0 + 1 ], [ x0 + size - 1, z0 + 1 ], [ x0 + size - 1, z0 + size - 1 ], [ x0 + 1, z0 + size - 1 ] ], density: 0.8 } );
			continue;

		}

		const base = 150 * Math.exp( - ( ( r / 260 ) ** 2 ) ) + 14;
		const lots = r < 200 && rnd() < 0.6 ? 1 : 2;
		const lot = size / lots;
		for ( let li = 0; li < lots; li ++ ) for ( let lj = 0; lj < lots; lj ++ ) {

			const inset = 1 + rnd() * 3;
			const ax = x0 + li * lot + inset, az = z0 + lj * lot + inset;
			const w = lot - inset * 2 - ( lots > 1 ? 1.5 : 0 ), d = lot - inset * 2 - ( lots > 1 ? 1.5 : 0 );
			let h = base * ( 0.45 + rnd() * 0.9 );
			if ( r < 120 && rnd() < 0.3 ) h = 190 + rnd() * 70; // доминанты
			let style: number;
			if ( h > 90 ) style = rnd() < 0.65 ? 3 : 0;
			else if ( h > 25 ) style = pick( [ 0, 0, 1, 2 ] );
			else style = pick( [ 1, 2, 2, 4, 5 ] );
			const floorH = style === 3 ? 3.6 : 3;
			const floors = Math.max( 2, Math.round( h / floorH ) );
			h = floors * floorH + 0.6;

			// Высокие башни — со ступенчатым верхом
			const rect = ( x: number, z: number, ww: number, dd: number ): XZ[] => [ [ x, z ], [ x + ww, z ], [ x + ww, z + dd ], [ x, z + dd ] ];
			const color = pick( PALETTE[ style ] );
			const roofColor = style === 5 ? pick( HOUSE_ROOF_COLORS ) : pick( ROOF_COLORS );
			if ( h > 120 && rnd() < 0.7 ) {

				const h1 = Math.round( ( h * 0.7 ) / floorH ) * floorH;
				buildings.push( { outer: rect( ax, az, w, d ), base: - 1, ground: 0, top: h1, floorH, style, color, roofColor } );
				const s = 0.6;
				buildings.push( { outer: rect( ax + ( w * ( 1 - s ) ) / 2, az + ( d * ( 1 - s ) ) / 2, w * s, d * s ), base: h1, ground: 0, top: h, floorH, style, color, roofColor } );

			} else {

				buildings.push( { outer: rect( ax, az, w, d ), base: - 1, ground: 0, top: h, floorH, style, color, roofColor } );

			}

		}

	}

	const geo = buildBuildingGeometry( buildings );
	const group = new THREE.Group();
	const buildingGroup = buildingMeshes( geo, anisotropy );
	group.add( buildingGroup );

	const craters = createCraterUniforms();

	// Земля
	const groundTex = makeTestGroundTexture( period - street, street, anisotropy );
	const extent = 6000;
	groundTex.repeat.set( extent / period, extent / period );
	groundTex.offset.set( 0.5 * ( extent / period ) % 1, 0.5 * ( extent / period ) % 1 );
	const ground = new THREE.Mesh(
		new THREE.PlaneGeometry( extent, extent ).rotateX( - Math.PI / 2 ),
		makeTintable( new THREE.MeshLambertMaterial( { map: groundTex } ), craters ),
	);
	ground.name = 'ground';
	group.add( ground );
	const treeSet = createTrees( trees, () => 0 );
	group.add( treeSet.group );
	const grass = new GrassField( { fields: grassFields, blocked: () => false, heightAt: () => 0 } );
	group.add( grass.group );
	const layers: Record<string, THREE.Object3D> = { trees: treeSet.group, grass: grass.group };

	// Полосы для разбега самолёта: прямые улицы между кварталами (каждые period м)
	const runways: Runway[] = [];
	for ( let k = - half + 1; k < half; k ++ ) for ( let m = - half; m < half; m ++ ) {

		const a = k * period, b = m * period + period / 2;
		for ( const d of [ 1, - 1 ] ) runways.push( { x: a, z: b, dx: 0, dz: d }, { x: b, z: a, dx: d, dz: 0 } );

	}

	const collision = new CollisionWorld();
	const buildingCollision = collision.addStaticGeometry( geo.collision );
	collision.ground = HeightField.flat( 0 );
	const lim = half * period + 300;
	collision.bounds = { minX: - lim, maxX: lim, minZ: - lim, maxZ: lim, maxY: 1500 };

	const world: GameWorld = {
		name: 'Тестовый город',
		group,
		collision,
		bounds: { minX: - lim, maxX: lim, minZ: - lim, maxZ: lim },
		spawn: new THREE.Vector3( 0, 0, 0 ),
		spawnYaw: 0,
		fog: { color: 0xc8dcef, near: 250, far: 1800 },
		attribution: 'Процедурный город',
		buildingCount: buildings.length,
		layers,
		setLayer( name, on ) {

			if ( layers[ name ] ) layers[ name ].visible = on;

		},
		update( cam, dt ) {

			if ( cam ) grass.update( cam, dt );
			treeSet.update( dt, cam );

		},
		setAreaStyle( type, color, opacity ) {

			if ( type === 'ground' ) setTint( ground.material, color, opacity );

		},
		areaTypes: [],
		grass,
		trees: treeSet,
		runways,
		mapData: {
			bounds: { minX: - lim, minZ: - lim, size: lim * 2 },
			buildings: buildings.map( ( b ) => ( { outer: b.outer, height: Math.max( 0, b.top - b.ground ), name: b.name } ) ),
			areas: grassFields.map( ( g ) => ( { outer: g.ring.flat(), type: 'grass' } ) ),
			grid: { period, street, half },
		},
		surfaceHeightAt( x, z ) {

			_rayOrigin.set( x, 1200, z );
			const hit = collision.raycast( _rayOrigin, _rayDown, 2000 );
			return hit ? hit.point.y : 0;

		},
		dispose() {

			grass.dispose();
			treeSet.dispose();
			for ( const m of collision.meshes ) m.geometry.dispose();
			collision.meshes.clear();
			buildingCollision?.geometry.dispose();

		},
		...createWorldEditors( {
			group,
			collision,
			buildings,
			buildingGroup,
			buildingCollision,
			trees: treeSet,
			grass,
			craters,
			anisotropy,
			onBuildingCountChange: ( n ) => ( world.buildingCount = n ),
		} ),
	};
	return world;

}
