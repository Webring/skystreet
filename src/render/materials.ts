import * as THREE from 'three';
import { makeFacadeTexture, makeRoofTexture } from './textures.ts';
import { STYLE_COUNT, type BuildingGeometry } from '../world/buildings.ts';

let cache: { walls: THREE.MeshLambertMaterial[]; roof: THREE.MeshLambertMaterial } | null = null;

export function getBuildingMaterials( anisotropy = 4 ) {

	if ( cache ) return cache;
	cache = {
		walls: Array.from( { length: STYLE_COUNT }, ( _, s ) => new THREE.MeshLambertMaterial( { map: makeFacadeTexture( s, anisotropy ), vertexColors: true } ) ),
		roof: new THREE.MeshLambertMaterial( { map: makeRoofTexture( anisotropy ), vertexColors: true } ),
	};
	return cache;

}

export function buildingMeshes( geo: BuildingGeometry, anisotropy?: number ) {

	const mats = getBuildingMaterials( anisotropy );
	const group = new THREE.Group();
	group.name = 'buildings';
	geo.walls.forEach( ( g, s ) => {

		if ( g ) group.add( new THREE.Mesh( g, mats.walls[ s ] ) );

	} );
	if ( geo.roofs ) group.add( new THREE.Mesh( geo.roofs, mats.roof ) );
	return group;

}

export const ROOF_COLORS = [ 0x8a8a86, 0x7a7a78, 0x9a958c, 0x6e6e70, 0x8c7f70, 0x7f8a84, 0x5f6063 ];
export const HOUSE_ROOF_COLORS = [ 0x8a4a3a, 0x6a5a4a, 0x5a6a5a, 0x7a3a34, 0x4f5a6a ];
