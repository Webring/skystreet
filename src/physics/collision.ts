import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import type { HeightField } from './heightfield.ts';

// Мир столкновений: набор мешей с BVH (здания, 3D-тайлы) + рельеф-сетка высот.
// Работает и в браузере, и в Bun (для тестов физики).

// Попадание луча: точка, нормаль к лучу, расстояние; object — меш (null — рельеф)
export interface RayHit { point: THREE.Vector3; normal: THREE.Vector3; distance: number; object: THREE.Mesh | null }

const _ray = new THREE.Ray();
const _inv = new THREE.Matrix4();
const _nm = new THREE.Matrix3();
const _sphere = new THREE.Sphere();
const _local = new THREE.Vector3();
const _p = new THREE.Vector3();
const _n = new THREE.Vector3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _target = { point: new THREE.Vector3(), distance: 0, faceIndex: 0 };

export function ensureBVH( geometry: THREE.BufferGeometry ) {

	// Размер листа — по умолчанию (10). Раньше здесь стояло maxLeafSize: 8, но three-mesh-bvh 0.10 такого
	// параметра не знает (он называется targetLeafSize) и молча его пропускал.
	if ( ! geometry.boundsTree ) geometry.boundsTree = new MeshBVH( geometry );
	if ( ! geometry.boundingSphere ) geometry.computeBoundingSphere();
	return geometry.boundsTree as MeshBVH;

}

function faceNormal( geometry: THREE.BufferGeometry, faceIndex: number, out: THREE.Vector3 ) {

	const pos = geometry.attributes.position;
	const idx = geometry.index;
	let i0 = faceIndex * 3, i1 = i0 + 1, i2 = i0 + 2;
	if ( idx ) {

		i0 = idx.getX( i0 ); i1 = idx.getX( i1 ); i2 = idx.getX( i2 );

	}

	_a.fromBufferAttribute( pos, i0 );
	_b.fromBufferAttribute( pos, i1 );
	_c.fromBufferAttribute( pos, i2 );
	return THREE.Triangle.getNormal( _a, _b, _c, out );

}

export class CollisionWorld {

	meshes: Set<THREE.Mesh>;
	ground: HeightField | null;
	bounds: { minX: number; maxX: number; minZ: number; maxZ: number; maxY?: number } | null;
	loadedRadius?: number;

	constructor() {

		this.meshes = new Set();
		this.ground = null; // HeightField
		this.bounds = null; // { minX, maxX, minZ, maxZ } — мягкая граница карты

	}

	addStaticGeometry( geometry: THREE.BufferGeometry ) {

		const mesh = new THREE.Mesh( geometry );
		mesh.updateMatrixWorld( true );
		mesh.userData.identity = true;
		this.addMesh( mesh, true );
		return mesh;

	}

	// BVH строится лениво — только для мешей, к которым реально подлетели (важно для 3D-тайлов)
	addMesh( mesh: THREE.Mesh, buildNow = false ) {

		if ( buildNow ) ensureBVH( mesh.geometry );
		else if ( ! mesh.geometry.boundingSphere ) mesh.geometry.computeBoundingSphere();
		this.meshes.add( mesh );

	}

	removeMesh( mesh: THREE.Mesh ) {

		this.meshes.delete( mesh );

	}

	// Первый пересечённый объект вдоль луча. dir должен быть нормализован.
	raycast( origin: THREE.Vector3, dir: THREE.Vector3, maxDist: number ): RayHit | null {

		let best: RayHit | null = null;
		for ( const mesh of this.meshes ) {

			const g = mesh.geometry;
			_sphere.copy( g.boundingSphere! ).applyMatrix4( mesh.matrixWorld );
			if ( _sphere.distanceToPoint( origin ) > maxDist ) continue;
			_ray.set( origin, dir );
			if ( ! _ray.intersectsSphere( _sphere ) ) continue;
			ensureBVH( g );

			_inv.copy( mesh.matrixWorld ).invert();
			_ray.applyMatrix4( _inv );
			const hit = ( g.boundsTree as MeshBVH ).raycastFirst( _ray, THREE.DoubleSide );
			if ( ! hit ) continue;

			const point = hit.point.clone().applyMatrix4( mesh.matrixWorld );
			const distance = point.distanceTo( origin );
			if ( distance > maxDist || ( best && distance >= best.distance ) ) continue;
			_nm.getNormalMatrix( mesh.matrixWorld );
			const normal = hit.face!.normal.clone().applyMatrix3( _nm ).normalize();
			if ( normal.dot( dir ) > 0 ) normal.negate();
			best = { point, normal, distance, object: mesh };

		}

		if ( this.ground ) {

			const g = this.raycastGround( origin, dir, best ? best.distance : maxDist );
			if ( g ) best = g;

		}

		return best;

	}

	raycastGround( origin: THREE.Vector3, dir: THREE.Vector3, maxDist: number ): RayHit | null {

		const ground = this.ground!;
		const h0 = origin.y - ground.at( origin.x, origin.z );
		if ( h0 < 0 ) return null;
		if ( ground.isFlat && ground.craters.length === 0 ) {

			if ( dir.y >= - 1e-6 ) return null;
			const t = h0 / - dir.y;
			if ( t > maxDist ) return null;
			const point = origin.clone().addScaledVector( dir, t );
			return { point, normal: new THREE.Vector3( 0, 1, 0 ), distance: t, object: null };

		}

		// На плоском рельефе с кратером step был 2e6 — ограничиваем базовый шаг, а около кратеров идём мельче
		const hasCraters = ground.craters.length > 0;
		const baseStep = ground.step > 1000 ? 16 : Math.max( 1, ground.step * 0.5 );
		let tPrev = 0;
		while ( tPrev < maxDist ) {

			let step = baseStep;
			if ( hasCraters ) {

				_p.copy( origin ).addScaledVector( dir, tPrev );
				for ( const c of ground.craters ) {

					const d = Math.hypot( _p.x - c.x, _p.z - c.z ) - c.radius;
					if ( d < baseStep + 4 ) step = Math.min( step, Math.max( 1.5, d > 0 ? d * 0.5 : 1.5 ) );

				}

			}

			const tt = Math.min( tPrev + step, maxDist );
			_p.copy( origin ).addScaledVector( dir, tt );
			if ( _p.y < ground.at( _p.x, _p.z ) ) {

				let lo = tPrev, hi = tt;
				for ( let i = 0; i < 10; i ++ ) {

					const mid = ( lo + hi ) * 0.5;
					_p.copy( origin ).addScaledVector( dir, mid );
					if ( _p.y < ground.at( _p.x, _p.z ) ) hi = mid; else lo = mid;

				}

				const point = origin.clone().addScaledVector( dir, hi );
				const normal = ground.normal( point.x, point.z, new THREE.Vector3() );
				return { point, normal, distance: hi, object: null };

			}

			tPrev = tt;

		}

		return null;

	}

	// Ближайшая точка геометрии (без рельефа) в радиусе maxDist: для лазания по стенам.
	closestPoint( center: THREE.Vector3, maxDist: number, out = { point: new THREE.Vector3(), distance: 0 } ) {

		let found = false;
		let best = maxDist;
		for ( const mesh of this.meshes ) {

			const g = mesh.geometry;
			_sphere.copy( g.boundingSphere! ).applyMatrix4( mesh.matrixWorld );
			if ( _sphere.distanceToPoint( center ) > best ) continue;
			ensureBVH( g );
			const identity = mesh.userData.identity === true;
			if ( identity ) _local.copy( center );
			else {

				_inv.copy( mesh.matrixWorld ).invert();
				_local.copy( center ).applyMatrix4( _inv );

			}

			const res = ( g.boundsTree as MeshBVH ).closestPointToPoint( _local, _target, 0, best );
			if ( ! res ) continue;
			_p.copy( res.point );
			if ( ! identity ) _p.applyMatrix4( mesh.matrixWorld );
			const d = _p.distanceTo( center );
			if ( d >= best ) continue;
			best = d;
			out.point.copy( _p );
			out.distance = d;
			found = true;

		}

		return found ? out : null;

	}

	// Выталкивает сферу из геометрии. onContact(normal) вызывается для каждого касания.
	collideSphere( center: THREE.Vector3, radius: number, onContact?: ( normal: THREE.Vector3 ) => void ) {

		let hit = false;
		for ( let iter = 0; iter < 4; iter ++ ) {

			let pushed = false;
			for ( const mesh of this.meshes ) {

				const g = mesh.geometry;
				_sphere.copy( g.boundingSphere! ).applyMatrix4( mesh.matrixWorld );
				if ( _sphere.distanceToPoint( center ) > radius ) continue;
				ensureBVH( g );

				const identity = mesh.userData.identity === true;
				if ( identity ) _local.copy( center );
				else {

					_inv.copy( mesh.matrixWorld ).invert();
					_local.copy( center ).applyMatrix4( _inv );

				}

				const res = ( g.boundsTree as MeshBVH ).closestPointToPoint( _local, _target, 0, radius );
				if ( ! res || res.distance >= radius ) continue;

				_p.copy( res.point );
				if ( ! identity ) _p.applyMatrix4( mesh.matrixWorld );
				_n.subVectors( center, _p );
				const d = _n.length();
				if ( d > 1e-5 ) _n.divideScalar( d );
				else {

					faceNormal( g, res.faceIndex, _n );
					if ( ! identity ) _n.applyMatrix3( _nm.getNormalMatrix( mesh.matrixWorld ) ).normalize();

				}

				center.addScaledVector( _n, radius - d + 1e-4 );
				if ( onContact ) onContact( _n );
				pushed = hit = true;

			}

			if ( ! pushed ) break;

		}

		if ( this.ground ) {

			const gy = this.ground.at( center.x, center.z );
			if ( center.y - radius < gy ) {

				center.y = gy + radius;
				if ( onContact ) onContact( this.ground.normal( center.x, center.z, _n ) );
				hit = true;

			}

		}

		return hit;

	}

}
