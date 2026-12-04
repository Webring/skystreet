import * as THREE from 'three';
import type { CollisionWorld } from '../physics/collision.ts';
import { craterDepthAt, MAX_CRATERS, type Crater, type CraterOptions, type HeightField } from '../physics/heightfield.ts';
import { buildBuildingGeometry, type BuildingSpec } from './buildings.ts';
import { buildingMeshes } from '../render/materials.ts';
import type { RemovedTree, TreeSet } from '../render/trees.ts';
import type { GrassField } from './landcover.ts';

export { MAX_CRATERS };

export interface CraterUniforms {
	uCraters: { value: THREE.Vector4[] };
	uCraterCount: { value: number };
}

export function createCraterUniforms(): CraterUniforms {

	const arr: THREE.Vector4[] = [];
	for ( let i = 0; i < MAX_CRATERS; i ++ ) arr.push( new THREE.Vector4( 0, 0, - 1, 0 ) );
	return { uCraters: { value: arr }, uCraterCount: { value: 0 } };

}

export function syncCraterUniforms( uniforms: CraterUniforms, craters: readonly Crater[] ) {

	const count = Math.min( craters.length, MAX_CRATERS );
	uniforms.uCraterCount.value = count;
	for ( let i = 0; i < MAX_CRATERS; i ++ ) {

		if ( i < count ) {

			const c = craters[ i ];
			uniforms.uCraters.value[ i ].set( c.x, c.z, c.radius, 0 );

		} else {

			uniforms.uCraters.value[ i ].set( 0, 0, - 1, 0 );

		}

	}

}

// Вырез кругов кратеров в фрагментном шейдере по мировым XZ
export function injectCraterCutout( shader: THREE.WebGLProgramParametersWithUniforms, uniforms: CraterUniforms ) {

	Object.assign( shader.uniforms, uniforms );
	shader.vertexShader = 'varying vec3 vWorldCrater;\n' + shader.vertexShader.replace(
		'#include <fog_vertex>',
		'#include <fog_vertex>\n\tvWorldCrater = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;',
	);
	shader.fragmentShader = 'uniform vec4 uCraters[16];\nuniform int uCraterCount;\nvarying vec3 vWorldCrater;\n' +
		shader.fragmentShader.replace(
			'#include <clipping_planes_fragment>',
			`#include <clipping_planes_fragment>
			for ( int i = 0; i < 16; i ++ ) {
				if ( i >= uCraterCount ) break;
				vec2 cd = vWorldCrater.xz - uCraters[ i ].xy;
				if ( dot( cd, cd ) < uCraters[ i ].z * uCraters[ i ].z ) discard;
			}`,
		);

}

export function attachCraterCutout<M extends THREE.Material>( mat: M, uniforms: CraterUniforms ) {

	mat.userData.craters = uniforms;
	const prev = mat.onBeforeCompile;
	const prevKey = prev ? prev.toString() : '';
	mat.customProgramCacheKey = () => 'crater:' + prevKey;
	mat.onBeforeCompile = ( shader, renderer ) => {

		prev?.( shader, renderer );
		injectCraterCutout( shader, uniforms );

	};

	return mat;

}

let cachedTex: THREE.CanvasTexture | null = null;

// Процедурная текстура воронки: слоистая земля на стенках (v = 0.65..1) и каменистое дно (v = 0..0.65)
export function getCraterTexture( anisotropy = 8 ): THREE.CanvasTexture | null {

	if ( cachedTex ) return cachedTex;
	if ( typeof document === 'undefined' ) return null;

	const S = 512;
	const c = document.createElement( 'canvas' );
	c.width = c.height = S;
	const ctx = c.getContext( '2d' )!;

	let seed = 1337;
	const rnd = () => ( seed = ( seed * 16807 ) % 2147483647 ) / 2147483647;

	// Базовый градиент сверху вниз: v=1 (y=0) — верхний тёмный слой почвы, ниже — слои глины и суглинка, внизу (y=S) — дно
	const g = ctx.createLinearGradient( 0, 0, 0, S );
	g.addColorStop( 0.0, '#3a2b1d' );
	g.addColorStop( 0.06, '#5c402c' );
	g.addColorStop( 0.16, '#75533a' );
	g.addColorStop( 0.28, '#533927' );
	g.addColorStop( 0.42, '#4a3323' );
	g.addColorStop( 0.72, '#3d2a1c' );
	g.addColorStop( 1.0, '#322217' );
	ctx.fillStyle = g;
	ctx.fillRect( 0, 0, S, S );

	// Горизонтальные пласты почвы (повторяются по X бесшовно)
	for ( let k = 0; k < 48; k ++ ) {

		const y = rnd() * S * 0.45;
		const h = 2 + rnd() * 10;
		const bright = rnd() < 0.5;
		ctx.fillStyle = bright ? `rgba(170,128,92,${0.06 + rnd() * 0.1})` : `rgba(28,18,10,${0.08 + rnd() * 0.14})`;
		ctx.fillRect( 0, y, S, h );

	}

	// Вертикальные потёки и борозды на склоне
	for ( let k = 0; k < 220; k ++ ) {

		const x = rnd() * S;
		const y0 = rnd() * S * 0.32;
		const len = 25 + rnd() * 110;
		ctx.strokeStyle = rnd() < 0.5 ? 'rgba(30,20,12,0.16)' : 'rgba(145,108,76,0.10)';
		ctx.lineWidth = 1 + rnd() * 3;
		ctx.beginPath();
		ctx.moveTo( x, y0 );
		ctx.lineTo( x + ( rnd() - 0.5 ) * 8, y0 + len );
		ctx.stroke();

	}

	// Зернистость и камешки по всему полотну (особенно на дне)
	const img = ctx.getImageData( 0, 0, S, S );
	const d = img.data;
	for ( let i = 0; i < S * S; i ++ ) {

		const n = ( rnd() - 0.5 ) * 28;
		d[ i * 4 ] = Math.max( 0, Math.min( 255, d[ i * 4 ] + n ) );
		d[ i * 4 + 1 ] = Math.max( 0, Math.min( 255, d[ i * 4 + 1 ] + n * 0.9 ) );
		d[ i * 4 + 2 ] = Math.max( 0, Math.min( 255, d[ i * 4 + 2 ] + n * 0.8 ) );

	}

	ctx.putImageData( img, 0, 0 );

	for ( let k = 0; k < 450; k ++ ) {

		const x = rnd() * S, y = S * 0.32 + rnd() * S * 0.68;
		const rw = 1.5 + rnd() * 4.5, rh = 1 + rnd() * 3;
		ctx.fillStyle = rnd() < 0.5 ? 'rgba(22,15,9,0.28)' : 'rgba(130,104,80,0.22)';
		ctx.beginPath();
		ctx.ellipse( x, y, rw, rh, rnd() * Math.PI, 0, Math.PI * 2 );
		ctx.fill();

	}

	const tex = new THREE.CanvasTexture( c );
	tex.wrapS = THREE.RepeatWrapping;
	tex.wrapT = THREE.ClampToEdgeWrapping;
	tex.colorSpace = THREE.SRGBColorSpace;
	tex.anisotropy = anisotropy;
	cachedTex = tex;
	return tex;

}

const CRATER_ANG = 72;
const CRATER_TS: number[] = ( () => {

	const ts: number[] = [ 0 ];
	for ( let i = 1; i <= 10; i ++ ) ts.push( ( i / 10 ) * 0.68 );
	for ( let i = 1; i <= 12; i ++ ) ts.push( 0.68 + ( i / 12 ) * 0.32 );
	return ts;

} )();
const CRATER_SKIRT_PAD = 0.8;

function cratersOverlap( a: Crater, b: Crater ): boolean {

	return Math.hypot( a.x - b.x, a.z - b.z ) < a.radius + b.radius + CRATER_SKIRT_PAD * 2;

}

// Обновление вершин меша кратера по актуальному HeightField (учитывая перекрытия другими кратерами)
export function updateCraterMesh( mesh: THREE.Mesh, hf: HeightField, crater: Crater ) {

	const geo = mesh.geometry;
	const pos = geo.getAttribute( 'position' ) as THREE.BufferAttribute;
	const RINGS = CRATER_TS.length;
	const totalRings = RINGS + 1;
	const cols = CRATER_ANG + 1;
	const selfIdx = hf.craters.indexOf( crater );

	for ( let rIdx = 0; rIdx < totalRings; rIdx ++ ) {

		const isSkirt = rIdx === RINGS;
		const t = isSkirt ? 1 : CRATER_TS[ rIdx ];
		const rad = isSkirt ? crater.radius + CRATER_SKIRT_PAD : crater.radius * t;
		for ( let aIdx = 0; aIdx <= CRATER_ANG; aIdx ++ ) {

			const ang = ( aIdx / CRATER_ANG ) * Math.PI * 2;
			const px = crater.x + Math.cos( ang ) * rad;
			const pz = crater.z + Math.sin( ang ) * rad;
			const ySurf = hf.at( px, pz );
			let py: number;
			if ( isSkirt ) {

				py = ySurf - 0.18;

			} else {

				const selfDep = craterDepthAt( crater, px, pz );
				let buried = false;
				for ( let i = 0; i < hf.craters.length; i ++ ) {

					if ( i === selfIdx ) continue;
					const otherDep = craterDepthAt( hf.craters[ i ], px, pz );
					if ( otherDep > selfDep || ( otherDep > 0 && otherDep === selfDep && i > selfIdx ) ) {

						buried = true;
						break;

					}

				}

				py = buried ? ySurf - 0.12 : ySurf;

			}

			const idx = rIdx * cols + aIdx;
			pos.setXYZ( idx, px, py, pz );

		}

	}

	pos.needsUpdate = true;
	geo.computeVertexNormals();
	geo.computeBoundingSphere();

}

// Меш воронки по точному профилю HeightField + наружная юбка против щелей на краю
export function createCraterMesh( hf: HeightField, crater: Crater, anisotropy = 8 ): THREE.Mesh {

	const RINGS = CRATER_TS.length; // последнее кольцо — точно r = radius; +1 кольцо юбки снаружи
	const totalRings = RINGS + 1;
	const cols = CRATER_ANG + 1;

	const pos = new Float32Array( totalRings * cols * 3 );
	const uv = new Float32Array( totalRings * cols * 2 );

	for ( let rIdx = 0; rIdx < totalRings; rIdx ++ ) {

		const isSkirt = rIdx === RINGS;
		const t = isSkirt ? 1 : CRATER_TS[ rIdx ];
		for ( let aIdx = 0; aIdx <= CRATER_ANG; aIdx ++ ) {

			const u = aIdx / CRATER_ANG;
			const idx = rIdx * cols + aIdx;
			uv[ idx * 2 ] = u * 4;
			uv[ idx * 2 + 1 ] = t;

		}

	}

	const indices: number[] = [];
	for ( let rIdx = 0; rIdx < totalRings - 1; rIdx ++ ) {

		for ( let aIdx = 0; aIdx < CRATER_ANG; aIdx ++ ) {

			const a = rIdx * cols + aIdx;
			const b = a + 1;
			const c = ( rIdx + 1 ) * cols + aIdx;
			const d = c + 1;
			// Снизу вверх по нормали (+Y вверх)
			indices.push( a, b, c, b, d, c );

		}

	}

	const geo = new THREE.BufferGeometry();
	geo.setAttribute( 'position', new THREE.BufferAttribute( pos, 3 ) );
	geo.setAttribute( 'uv', new THREE.BufferAttribute( uv, 2 ) );
	geo.setIndex( indices );

	const tex = getCraterTexture( anisotropy );
	const mat = new THREE.MeshLambertMaterial( {
		map: tex,
		color: tex ? 0xffffff : 0x5c412d,
		side: THREE.DoubleSide,
	} );
	const mesh = new THREE.Mesh( geo, mat );
	mesh.name = 'crater';
	updateCraterMesh( mesh, hf, crater );
	return mesh;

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

import type { RemovedBuildings } from './world.ts';

export interface WorldEditorsConfig {
	group: THREE.Group;
	collision: CollisionWorld;
	buildings: BuildingSpec[];
	buildingGroup: THREE.Group;
	buildingCollision: THREE.Mesh | null;
	trees: TreeSet;
	grass: GrassField;
	craters: CraterUniforms;
	anisotropy: number;
	onBuildingCountChange?: ( count: number ) => void;
	removeBuildings?: ( x: number, z: number, radius: number ) => RemovedBuildings;
}

// Общие методы редактирования мира (здания, деревья, кратеры) для testCity и osmWorld
export function createWorldEditors( cfg: WorldEditorsConfig ) {

	let buildingCollision = cfg.buildingCollision;
	const craterEntries: { crater: Crater; mesh: THREE.Mesh }[] = [];

	return {
		removeBuildingsInRadius( x: number, z: number, radius: number ) {

			if ( cfg.removeBuildings ) return cfg.removeBuildings( x, z, radius );

			const kept: BuildingSpec[] = [];
			const removed: BuildingSpec[] = [];
			for ( const b of cfg.buildings ) {

				if ( buildingInRadius( b, x, z, radius ) ) removed.push( b );
				else kept.push( b );

			}

			if ( ! removed.length ) return { count: 0, mesh: new THREE.Group(), specs: [] as BuildingSpec[] };

			cfg.buildings.length = 0;
			cfg.buildings.push( ...kept );
			cfg.onBuildingCountChange?.( kept.length );

			// Освобождаем только старую геометрию (материалы кэшированы в getBuildingMaterials!)
			for ( const child of [ ...cfg.buildingGroup.children ] ) {

				( child as THREE.Mesh ).geometry?.dispose();
				cfg.buildingGroup.remove( child );

			}

			const newGeo = buildBuildingGeometry( kept );
			const rebuilt = buildingMeshes( newGeo, cfg.anisotropy );
			for ( const child of [ ...rebuilt.children ] ) cfg.buildingGroup.add( child );

			if ( buildingCollision ) {

				cfg.collision.removeMesh( buildingCollision );
				buildingCollision.geometry.dispose();
				buildingCollision = null;

			}

			if ( newGeo.collision.attributes.position.count > 0 ) {

				buildingCollision = cfg.collision.addStaticGeometry( newGeo.collision );

			}

			const removedGeo = buildBuildingGeometry( removed );
			const mesh = buildingMeshes( removedGeo, cfg.anisotropy );
			return { count: removed.length, mesh, specs: removed };

		},

		removeTreesInRadius( x: number, z: number, radius: number ) {

			const items: RemovedTree[] = cfg.trees.removeInRadius( x, z, radius );
			return { count: items.length, items };

		},

		carveCrater( opts: CraterOptions ) {

			const hf = cfg.collision.ground;
			if ( ! hf ) throw new Error( 'В мире нет рельефа' );
			const groundY = hf.baseAt( opts.x, opts.z );
			const crater = hf.addCrater( opts );

			const evicted: Crater[] = [];
			for ( let i = craterEntries.length - 1; i >= 0; i -- ) {

				const entry = craterEntries[ i ];
				if ( ! hf.craters.includes( entry.crater ) ) {

					cfg.group.remove( entry.mesh );
					entry.mesh.geometry.dispose();
					( entry.mesh.material as THREE.Material ).dispose();
					evicted.push( entry.crater );
					craterEntries.splice( i, 1 );

				}

			}

			syncCraterUniforms( cfg.craters, hf.craters );
			cfg.grass.excludeCircle( opts.x, opts.z, opts.radius );

			for ( const entry of craterEntries ) {

				if ( cratersOverlap( entry.crater, crater ) || evicted.some( ( e ) => cratersOverlap( entry.crater, e ) ) ) {

					updateCraterMesh( entry.mesh, hf, entry.crater );

				}

			}

			const mesh = createCraterMesh( hf, crater, cfg.anisotropy );
			cfg.group.add( mesh );
			craterEntries.push( { crater, mesh } );
			return { mesh, groundY, radius: crater.radius, depth: crater.depth };

		},
	};

}
