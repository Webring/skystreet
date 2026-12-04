import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// Низкополигональные деревья, инстансами, разбитые на клетки (чтобы отсекались вне взгляда).
// Деревья можно валить: врезаться на скорости (телом или транспортом) или рубануть клинком Разведчика.
// Поваленное дерево встаёт обратно, когда улетишь подальше.

const TRUNK_H = 3.2, CROWN_Y = 5.6, CROWN_R = 2.4;

function paintGeo( g: THREE.BufferGeometry, hex: number ) {

	const c = new THREE.Color( hex );
	const nonIdx = g.index ? g.toNonIndexed() : g;
	const n = nonIdx.attributes.position.count;
	const arr = new Float32Array( n * 3 );
	for ( let i = 0; i < n; i ++ ) {

		arr[ i * 3 ] = c.r;
		arr[ i * 3 + 1 ] = c.g;
		arr[ i * 3 + 2 ] = c.b;

	}

	nonIdx.setAttribute( 'color', new THREE.BufferAttribute( arr, 3 ) );
	return nonIdx;

}

// Лёгкий низкополигональный инстанс (средняя зона, минимум треугольников)
function midTreeGeometry() {

	const trunk = new THREE.CylinderGeometry( 0.14, 0.22, TRUNK_H, 4, 1, true );
	trunk.translate( 0, TRUNK_H / 2, 0 );
	const crown = new THREE.OctahedronGeometry( CROWN_R * 1.05, 0 );
	crown.scale( 1, 1.5, 1 );
	crown.translate( 0, CROWN_Y, 0 );
	const merged = mergeGeometries( [ paintGeo( trunk, 0x8a7f72 ), paintGeo( crown, 0xffffff ) ] );
	merged.userData.shared = true;
	return merged;

}

// Ближняя лиственная крона: 3 пересекающихся кластера с лёгкой разницей оттенков
function nearDeciduousGeometry() {

	const trunk = new THREE.CylinderGeometry( 0.15, 0.24, TRUNK_H, 5, 1, true );
	trunk.translate( 0, TRUNK_H / 2, 0 );
	const c1 = new THREE.IcosahedronGeometry( CROWN_R * 0.95, 0 );
	c1.scale( 1, 1.35, 1 );
	c1.translate( 0, CROWN_Y + 0.3, 0 );
	const c2 = new THREE.IcosahedronGeometry( CROWN_R * 0.72, 0 );
	c2.scale( 1.05, 1.15, 0.95 );
	c2.translate( - 0.75, CROWN_Y - 0.7, 0.45 );
	const c3 = new THREE.IcosahedronGeometry( CROWN_R * 0.68, 0 );
	c3.scale( 0.95, 1.15, 1.05 );
	c3.translate( 0.72, CROWN_Y - 0.5, - 0.5 );
	const merged = mergeGeometries( [
		paintGeo( trunk, 0x8a7f72 ),
		paintGeo( c1, 0xffffff ),
		paintGeo( c2, 0xe8eee4 ),
		paintGeo( c3, 0xf2f5ee ),
	] );
	merged.userData.shared = true;
	return merged;

}

// Ближняя хвойная крона: 3 яруса конусов
function nearConiferGeometry() {

	const trunk = new THREE.CylinderGeometry( 0.13, 0.22, TRUNK_H * 0.95, 5, 1, true );
	trunk.translate( 0, TRUNK_H * 0.475, 0 );
	const k1 = new THREE.ConeGeometry( CROWN_R * 1.05, 3.4, 6 );
	k1.translate( 0, TRUNK_H + 1.1, 0 );
	const k2 = new THREE.ConeGeometry( CROWN_R * 0.82, 3.2, 6 );
	k2.translate( 0, TRUNK_H + 2.8, 0 );
	const k3 = new THREE.ConeGeometry( CROWN_R * 0.54, 2.8, 6 );
	k3.translate( 0, TRUNK_H + 4.4, 0 );
	const merged = mergeGeometries( [
		paintGeo( trunk, 0x7c6e60 ),
		paintGeo( k1, 0xd8e0d6 ),
		paintGeo( k2, 0xeaf0e6 ),
		paintGeo( k3, 0xffffff ),
	] );
	merged.userData.shared = true;
	return merged;

}

let sharedGeos: { mid: THREE.BufferGeometry; nearDeciduous: THREE.BufferGeometry; nearConifer: THREE.BufferGeometry } | null = null;
let sharedMat: THREE.MeshLambertMaterial | null = null;

function getTreeResources() {

	if ( ! sharedGeos ) {

		sharedGeos = {
			mid: midTreeGeometry(),
			nearDeciduous: nearDeciduousGeometry(),
			nearConifer: nearConiferGeometry(),
		};

	}

	if ( ! sharedMat ) {

		sharedMat = new THREE.MeshLambertMaterial( { vertexColors: true } );
		sharedMat.userData.shared = true;

	}

	return { geos: sharedGeos, mat: sharedMat };

}

export type TreeLod = 'near' | 'mid';

function treeHash( x: number, z: number ) {

	const ix = Math.round( x * 10 ), iz = Math.round( z * 10 );
	let h = ( Math.imul( ix, 374761393 ) + Math.imul( iz, 668265263 ) ) >>> 0;
	h = Math.imul( h ^ ( h >>> 13 ), 1274126177 ) >>> 0;
	return ( h ^ ( h >>> 16 ) ) >>> 0;

}

const treeKey = ( x: number, z: number ) => `${Math.round( x * 10 )},${Math.round( z * 10 )}`;

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _qf = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _ax = new THREE.Vector3();
const _up = new THREE.Vector3( 0, 1, 0 );
const GRID = 8;

// Расстояние между отрезками [p1,q1] и [p2,q2] (классика из Real-Time Collision Detection)
function segSegDist( p1: THREE.Vector3, q1: THREE.Vector3, p2: THREE.Vector3, q2: THREE.Vector3 ) {

	const d1x = q1.x - p1.x, d1y = q1.y - p1.y, d1z = q1.z - p1.z;
	const d2x = q2.x - p2.x, d2y = q2.y - p2.y, d2z = q2.z - p2.z;
	const rx = p1.x - p2.x, ry = p1.y - p2.y, rz = p1.z - p2.z;
	const a = d1x * d1x + d1y * d1y + d1z * d1z, e = d2x * d2x + d2y * d2y + d2z * d2z;
	const f = d2x * rx + d2y * ry + d2z * rz;
	let s = 0, t = 0;
	if ( a < 1e-9 && e < 1e-9 ) return Math.hypot( rx, ry, rz );
	if ( a < 1e-9 ) t = THREE.MathUtils.clamp( f / e, 0, 1 );
	else {

		const c = d1x * rx + d1y * ry + d1z * rz;
		if ( e < 1e-9 ) s = THREE.MathUtils.clamp( - c / a, 0, 1 );
		else {

			const b = d1x * d2x + d1y * d2y + d1z * d2z, den = a * e - b * b;
			s = den > 1e-9 ? THREE.MathUtils.clamp( ( b * f - c * e ) / den, 0, 1 ) : 0;
			t = ( b * s + f ) / e;
			if ( t < 0 ) {

				t = 0;
				s = THREE.MathUtils.clamp( - c / a, 0, 1 );

			} else if ( t > 1 ) {

				t = 1;
				s = THREE.MathUtils.clamp( ( b - c ) / a, 0, 1 );

			}

		}

	}

	const x = p1.x + d1x * s - ( p2.x + d2x * t ), y = p1.y + d1y * s - ( p2.y + d2y * t ), z = p1.z + d1z * s - ( p2.z + d2z * t );
	return Math.hypot( x, y, z );

}

const _a = new THREE.Vector3(), _b = new THREE.Vector3();

// Падающее дерево: угол и скорость наклона, куда падает, высота (для маятника), отскочило ли от земли
interface Falling { angle: number; rate: number; dir: THREE.Vector3; L: number; bounced: boolean }

export interface RemovedTree { x: number; y: number; z: number; scale: number; sx: number; sz: number; yaw: number }

const GREENS = [ 0x4f7a35, 0x5d8a3c, 0x46703a, 0x6b8f40, 0x557e45, 0x3f6630 ].map( ( h ) => new THREE.Color( h ) );
const CONIFER_GREENS = [ 0x2e5230, 0x355c34, 0x28472a, 0x3b6338 ].map( ( h ) => new THREE.Color( h ) );

interface TreeChunkData {
	key: string;
	lod: TreeLod;
	count: number;
	minX: number;
	maxX: number;
	minZ: number;
	maxZ: number;
	x: Float32Array;
	z: Float32Array;
	y: Float32Array;
	sc: Float32Array;
	sx: Float32Array;
	sz: Float32Array;
	yaw: Float32Array;
	kind: Uint8Array;
	colorIdx: Uint8Array;
	removed: Uint8Array;
	mesh: THREE.InstancedMesh[];
	slot: Int32Array;
	meshes: THREE.InstancedMesh[];
	falling: Map<number, Falling>;
	down: Map<number, { t: number; dir: THREE.Vector3 }>;
	grid: Map<string, number[]>;
}

export class TreeSet {

	group: THREE.Group;
	heightAt: ( x: number, z: number ) => number;
	chunks: Map<string, TreeChunkData>;
	removedKeys: Set<string>;
	removedCircles: { x: number; z: number; r: number }[];
	time: number;
	restoreDist: number;
	onFall: ( ( pos: THREE.Vector3, speed: number ) => void ) | null;
	onLand: ( ( pos: THREE.Vector3 ) => void ) | null;

	// list — плоский массив [x, z, масштаб, ...]
	constructor( list: ArrayLike<number>, heightAt: ( x: number, z: number ) => number, cell = 300 ) {

		this.group = new THREE.Group();
		this.group.name = 'trees';
		this.heightAt = heightAt;
		this.chunks = new Map();
		this.removedKeys = new Set();
		this.removedCircles = [];
		this.time = 0;
		this.restoreDist = 120;
		this.onFall = null; // ( pos, speed ) — треск
		this.onLand = null; // ( pos ) — глухой удар о землю
		if ( list.length >= 3 ) this.loadChunk( 'static', list, 'near', cell );

	}

	get count() {

		let total = 0;
		for ( const c of this.chunks.values() ) total += c.count;
		return total;

	}

	private isPermanentlyRemoved( x: number, z: number ) {

		if ( this.removedKeys.has( treeKey( x, z ) ) ) return true;
		for ( const c of this.removedCircles ) if ( Math.hypot( x - c.x, z - c.z ) <= c.r ) return true;
		return false;

	}

	private buildChunkMeshes( c: TreeChunkData, lod: TreeLod, cell = 0 ) {

		for ( const m of c.meshes ) {

			this.group.remove( m );
			m.dispose();

		}

		c.meshes = [];
		c.lod = lod;
		if ( ! c.count ) return;

		const { geos, mat } = getTreeResources();
		// Группируем по типу (если near) и при необходимости по подклетке (для static)
		const buckets = new Map<string, { geo: THREE.BufferGeometry; indices: number[] }>();
		for ( let i = 0; i < c.count; i ++ ) {

			const k = c.kind[ i ];
			const sub = cell > 0 ? `${Math.floor( c.x[ i ] / cell )},${Math.floor( c.z[ i ] / cell )}:` : '';
			const bKey = lod === 'near' ? `${sub}${k}` : `${sub}m`;
			let b = buckets.get( bKey );
			if ( ! b ) {

				const geo = lod === 'near' ? ( k === 1 ? geos.nearConifer : geos.nearDeciduous ) : geos.mid;
				buckets.set( bKey, b = { geo, indices: [] } );

			}

			b.indices.push( i );

		}

		for ( const b of buckets.values() ) {

			const im = new THREE.InstancedMesh( b.geo, mat, b.indices.length );
			b.indices.forEach( ( i, j ) => {

				c.mesh[ i ] = im;
				c.slot[ i ] = j;
				const palette = lod === 'near' && c.kind[ i ] === 1 ? CONIFER_GREENS : GREENS;
				im.setColorAt( j, palette[ c.colorIdx[ i ] % palette.length ] );
				this.writeChunkMatrix( c, i, null, 0 );

			} );
			im.frustumCulled = true;
			im.computeBoundingSphere();
			this.group.add( im );
			c.meshes.push( im );

		}

	}

	loadChunk( key: string, list: ArrayLike<number>, lod: TreeLod = 'near', cell = 0 ) {

		this.unloadChunk( key );
		const n = Math.floor( list.length / 3 );
		if ( ! n ) return;

		const c: TreeChunkData = {
			key,
			lod,
			count: n,
			minX: Infinity,
			maxX: - Infinity,
			minZ: Infinity,
			maxZ: - Infinity,
			x: new Float32Array( n ),
			z: new Float32Array( n ),
			y: new Float32Array( n ),
			sc: new Float32Array( n ),
			sx: new Float32Array( n ),
			sz: new Float32Array( n ),
			yaw: new Float32Array( n ),
			kind: new Uint8Array( n ),
			colorIdx: new Uint8Array( n ),
			removed: new Uint8Array( n ),
			mesh: new Array( n ),
			slot: new Int32Array( n ),
			meshes: [],
			falling: new Map(),
			down: new Map(),
			grid: new Map(),
		};

		for ( let i = 0; i < n; i ++ ) {

			const x = list[ i * 3 ], z = list[ i * 3 + 1 ], sc = list[ i * 3 + 2 ];
			const h = treeHash( x, z );
			const u1 = ( ( h >>> 0 ) & 0xffff ) / 65536;
			const u2 = ( ( h >>> 16 ) & 0xffff ) / 65536;
			const u3 = ( ( ( h * 2654435761 ) >>> 0 ) & 0xffff ) / 65536;
			c.x[ i ] = x;
			c.z[ i ] = z;
			c.y[ i ] = this.heightAt( x, z ) - 0.2;
			c.sc[ i ] = sc;
			c.yaw[ i ] = u1 * Math.PI * 2;
			c.sx[ i ] = sc * ( 0.85 + u2 * 0.3 );
			c.sz[ i ] = sc * ( 0.85 + u3 * 0.3 );
			c.kind[ i ] = ( h % 10 ) < 3 ? 1 : 0; // 30% хвойных, 70% лиственных
			c.colorIdx[ i ] = ( h >>> 8 ) % 12;
			if ( this.isPermanentlyRemoved( x, z ) ) c.removed[ i ] = 1;
			if ( x < c.minX ) c.minX = x;
			if ( x > c.maxX ) c.maxX = x;
			if ( z < c.minZ ) c.minZ = z;
			if ( z > c.maxZ ) c.maxZ = z;
			const gk = Math.floor( x / GRID ) + ',' + Math.floor( z / GRID );
			let gList = c.grid.get( gk );
			if ( ! gList ) c.grid.set( gk, gList = [] );
			gList.push( i );

		}

		this.buildChunkMeshes( c, lod, cell );
		this.chunks.set( key, c );

	}

	setChunkLod( key: string, lod: TreeLod ) {

		const c = this.chunks.get( key );
		if ( ! c || c.lod === lod ) return;
		this.buildChunkMeshes( c, lod );
		for ( const [ i, f ] of c.falling ) this.writeChunkMatrix( c, i, f.dir, f.angle );
		for ( const [ i, d ] of c.down ) this.writeChunkMatrix( c, i, d.dir, 1.42 );

	}

	unloadChunk( key: string ) {

		const c = this.chunks.get( key );
		if ( ! c ) return;
		for ( const m of c.meshes ) {

			this.group.remove( m );
			m.dispose();

		}

		this.chunks.delete( key );

	}

	hasChunk( key: string ) {

		return this.chunks.has( key );

	}

	// Матрица инстанса: стоит (angle = 0) или наклонено вокруг оси у основания
	private writeChunkMatrix( c: TreeChunkData, i: number, dir: THREE.Vector3 | null, angle: number ) {

		if ( c.removed[ i ] ) {

			_p.set( c.x[ i ], c.y[ i ], c.z[ i ] );
			_q.identity();
			_s.set( 0, 0, 0 );

		} else {

			_q.setFromAxisAngle( _up, c.yaw[ i ] );
			if ( dir && angle ) {

				_ax.set( dir.z, 0, - dir.x ); // наклон в сторону dir
				_qf.setFromAxisAngle( _ax, angle );
				_q.premultiply( _qf );

			}

			_p.set( c.x[ i ], c.y[ i ], c.z[ i ] );
			_s.set( c.sx[ i ], c.sc[ i ], c.sz[ i ] );

		}

		_m.compose( _p, _q, _s );
		const mesh = c.mesh[ i ];
		mesh.setMatrixAt( c.slot[ i ], _m );
		mesh.instanceMatrix.needsUpdate = true;

	}

	private chunkStanding( c: TreeChunkData, i: number ) {

		return ! c.removed[ i ] && ! c.falling.has( i ) && ! c.down.has( i );

	}

	standing( i: number ) {

		const c = this.chunks.get( 'static' );
		if ( ! c || i < 0 || i >= c.count ) return false;
		return this.chunkStanding( c, i );

	}

	// Безвозвратно убрать деревья в радиусе r (при вырезании участка); возвращает их параметры для подъёма
	removeInRadius( cx: number, cz: number, r: number ): RemovedTree[] {

		const out: RemovedTree[] = [];
		this.removedCircles.push( { x: cx, z: cz, r } );
		this.nearChunked( cx, cz, r + 1, ( c, i ) => {

			if ( c.removed[ i ] ) return;
			if ( Math.hypot( c.x[ i ] - cx, c.z[ i ] - cz ) > r ) return;
			c.removed[ i ] = 1;
			c.falling.delete( i );
			c.down.delete( i );
			this.removedKeys.add( treeKey( c.x[ i ], c.z[ i ] ) );
			this.writeChunkMatrix( c, i, null, 0 );
			out.push( { x: c.x[ i ], y: c.y[ i ], z: c.z[ i ], scale: c.sc[ i ], sx: c.sx[ i ], sz: c.sz[ i ], yaw: c.yaw[ i ] } );

		} );
		return out;

	}

	private nearChunked( x: number, z: number, r: number, fn: ( c: TreeChunkData, i: number ) => void ) {

		const i0 = Math.floor( ( x - r ) / GRID ), i1 = Math.floor( ( x + r ) / GRID );
		const j0 = Math.floor( ( z - r ) / GRID ), j1 = Math.floor( ( z + r ) / GRID );
		for ( const c of this.chunks.values() ) {

			if ( ! c.count || x + r < c.minX || x - r > c.maxX || z + r < c.minZ || z - r > c.maxZ ) continue;
			for ( let i = i0; i <= i1; i ++ ) for ( let j = j0; j <= j1; j ++ ) {

				const list = c.grid.get( i + ',' + j );
				if ( list ) for ( const t of list ) fn( c, t );

			}

		}

	}

	// Повалить дерево в сторону (dx, dz) с силой speed (м/с)
	private fellInChunk( c: TreeChunkData, i: number, dx: number, dz: number, speed: number ) {

		if ( ! this.chunkStanding( c, i ) ) return false;
		const l = Math.hypot( dx, dz ) || 1;
		const L = 7 * c.sc[ i ];
		c.falling.set( i, { angle: 0, rate: Math.min( 1.6, 0.15 + speed / L * 0.35 ), dir: new THREE.Vector3( dx / l, 0, dz / l ), L, bounced: false } );
		this.onFall?.( _p.set( c.x[ i ], c.y[ i ] + 1, c.z[ i ] ), speed );
		return true;

	}

	// Тело или транспорт: сфера pos/radius со скоростью vel. Возвращает, во сколько раз погасить скорость (1 — не задели).
	hit( pos: THREE.Vector3, vel: THREE.Vector3, radius: number, { trunkSpeed = 6, crownSpeed = 14 } = {} ) {

		if ( ! this.chunks.size || ! this.group.visible ) return 1;
		const speed = vel.length();
		if ( speed < Math.min( trunkSpeed, crownSpeed ) ) return 1;
		let damp = 1;
		this.nearChunked( pos.x, pos.z, radius + 4, ( c, i ) => {

			if ( ! this.chunkStanding( c, i ) ) return;
			const sc = c.sc[ i ], y0 = c.y[ i ];
			const dx = pos.x - c.x[ i ], dz = pos.z - c.z[ i ];
			const hd = Math.hypot( dx, dz );
			// ствол
			if ( speed >= trunkSpeed && pos.y > y0 - radius && pos.y < y0 + TRUNK_H * 1.15 * sc && hd < radius + 0.28 * sc ) {

				if ( this.fellInChunk( c, i, vel.x, vel.z, speed ) ) damp = Math.min( damp, 0.8 );
				return;

			}

			// крона
			const cy = y0 + CROWN_Y * sc, cr = CROWN_R * 0.8 * sc;
			if ( speed >= crownSpeed && Math.hypot( hd, ( pos.y - cy ) / 1.4 ) < radius + cr ) {

				if ( this.fellInChunk( c, i, vel.x, vel.z, speed * 0.7 ) ) damp = Math.min( damp, 0.9 );

			}

		} );
		return damp;

	}

	// Удар клинком: отрезок a→b, рука движется со скоростью vel (м/с, в мире)
	slash( a: THREE.Vector3, b: THREE.Vector3, vel: THREE.Vector3, minSpeed = 2.5 ) {

		if ( ! this.chunks.size || ! this.group.visible ) return 0;
		const speed = vel.length();
		if ( speed < minSpeed ) return 0;
		let cut = 0;
		const cx = ( a.x + b.x ) / 2, cz = ( a.z + b.z ) / 2;
		const r = a.distanceTo( b ) / 2 + 1;
		this.nearChunked( cx, cz, r, ( c, i ) => {

			if ( ! this.chunkStanding( c, i ) ) return;
			const sc = c.sc[ i ];
			_a.set( c.x[ i ], c.y[ i ] + 0.2, c.z[ i ] );
			_b.set( c.x[ i ], c.y[ i ] + TRUNK_H * sc, c.z[ i ] );
			if ( segSegDist( a, b, _a, _b ) < 0.28 * sc + 0.06 ) {

				if ( this.fellInChunk( c, i, vel.x, vel.z, Math.max( 6, speed * 3 ) ) ) cut ++;

			}

		} );
		return cut;

	}

	// Анимация падения и возврат деревьев, от которых улетели
	update( dt: number, viewer?: THREE.Vector3 | null ) {

		this.time += dt;
		const g = 9.81;
		for ( const c of this.chunks.values() ) {

			for ( const [ i, f ] of c.falling ) {

				// перевёрнутый маятник: чем ниже наклон, тем быстрее падает
				f.rate += ( 1.5 * g / f.L ) * Math.sin( Math.max( f.angle, 0.02 ) ) * dt;
				f.angle += f.rate * dt;
				const maxA = 1.42;
				if ( f.angle >= maxA ) {

					f.angle = maxA;
					if ( ! f.bounced ) {

						f.bounced = true;
						f.rate = - f.rate * 0.18;
						this.onLand?.( _p.set( c.x[ i ] + f.dir.x * f.L * 0.6, c.y[ i ], c.z[ i ] + f.dir.z * f.L * 0.6 ) );

					} else {

						c.falling.delete( i );
						c.down.set( i, { t: this.time, dir: f.dir } );
						c.mesh[ i ].computeBoundingSphere();

					}

				}

				this.writeChunkMatrix( c, i, f.dir, f.angle );

			}

			// встают, когда далеко и прошло время
			if ( viewer && c.down.size ) {

				for ( const [ i, d ] of c.down ) {

					if ( c.removed[ i ] ) continue;
					if ( this.time - d.t < 6 ) continue;
					if ( Math.hypot( viewer.x - c.x[ i ], viewer.z - c.z[ i ] ) < this.restoreDist ) continue;
					c.down.delete( i );
					this.writeChunkMatrix( c, i, null, 0 );
					c.mesh[ i ].computeBoundingSphere();

				}

			}

		}

	}

	// Поднять все сразу (кнопка в меню, смена карты)
	restoreAll() {

		for ( const c of this.chunks.values() ) {

			for ( const i of [ ...c.falling.keys(), ...c.down.keys() ] ) {

				if ( c.removed[ i ] ) continue;
				this.writeChunkMatrix( c, i, null, 0 );
				c.mesh[ i ].computeBoundingSphere();

			}

			c.falling.clear();
			c.down.clear();

		}

	}

	dispose() {

		for ( const c of this.chunks.values() ) {

			for ( const m of c.meshes ) {

				this.group.remove( m );
				m.dispose();

			}

			c.meshes = [];

		}

		this.chunks.clear();
		this.removedKeys.clear();
		this.removedCircles = [];

	}

}

// Совместимость: группа деревьев (без взаимодействия)
export function createTrees( list: ArrayLike<number>, heightAt: ( x: number, z: number ) => number, cell?: number ) {

	return new TreeSet( list, heightAt, cell );

}
