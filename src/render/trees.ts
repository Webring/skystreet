import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// Низкополигональные деревья, инстансами, разбитые на клетки (чтобы отсекались вне взгляда).
// Деревья можно валить: врезаться на скорости (телом или транспортом) или рубануть клинком Разведчика.
// Поваленное дерево встаёт обратно, когда улетишь подальше.

const TRUNK_H = 3.2, CROWN_Y = 5.6, CROWN_R = 2.4;

function treeGeometry() {

	const trunk = new THREE.CylinderGeometry( 0.14, 0.22, TRUNK_H, 5, 1, true );
	trunk.translate( 0, TRUNK_H / 2, 0 );
	const crown = new THREE.IcosahedronGeometry( CROWN_R, 0 );
	crown.scale( 1, 1.55, 1 );
	crown.translate( 0, CROWN_Y, 0 );
	const paint = ( g: THREE.BufferGeometry, hex: number ) => {

		const c = new THREE.Color( hex );
		const n = g.attributes.position.count;
		const arr = new Float32Array( n * 3 );
		for ( let i = 0; i < n; i ++ ) {

			arr[ i * 3 ] = c.r; arr[ i * 3 + 1 ] = c.g; arr[ i * 3 + 2 ] = c.b;

		}

		g.setAttribute( 'color', new THREE.BufferAttribute( arr, 3 ) );
		return g.index ? g.toNonIndexed() : g;

	};

	return mergeGeometries( [ paint( trunk.toNonIndexed(), 0x8a7f72 ), paint( crown, 0xffffff ) ] );

}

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

export class TreeSet {

	group: THREE.Group;
	count: number;
	x: Float32Array;
	z: Float32Array;
	y: Float32Array;
	sc: Float32Array;
	sx: Float32Array;
	sz: Float32Array;
	yaw: Float32Array;
	removed: Uint8Array;
	mesh: THREE.InstancedMesh[];
	slot: Int32Array;
	falling: Map<number, Falling>;
	down: Map<number, { t: number; dir: THREE.Vector3 }>;
	grid: Map<string, number[]>;
	time: number;
	restoreDist: number;
	onFall: ( ( pos: THREE.Vector3, speed: number ) => void ) | null;
	onLand: ( ( pos: THREE.Vector3 ) => void ) | null;

	// list — плоский массив [x, z, масштаб, ...]
	constructor( list: ArrayLike<number>, heightAt: ( x: number, z: number ) => number, cell = 300 ) {

		this.group = new THREE.Group();
		this.group.name = 'trees';
		const n = list.length / 3;
		this.count = n;
		this.x = new Float32Array( n );
		this.z = new Float32Array( n );
		this.y = new Float32Array( n );
		this.sc = new Float32Array( n );
		this.sx = new Float32Array( n );
		this.sz = new Float32Array( n );
		this.yaw = new Float32Array( n );
		this.removed = new Uint8Array( n );
		this.mesh = new Array( n );
		this.slot = new Int32Array( n );
		this.falling = new Map(); // индекс → { angle, rate, dir, landed }
		this.down = new Map(); // поваленные: индекс → время, когда упало
		this.grid = new Map();
		this.time = 0;
		this.restoreDist = 120;
		this.onFall = null; // ( pos, speed ) — треск
		this.onLand = null; // ( pos ) — глухой удар о землю
		if ( ! n ) return;

		const geo = treeGeometry();
		const mat = new THREE.MeshLambertMaterial( { vertexColors: true } );
		const cells = new Map<string, number[]>();
		for ( let i = 0; i < n; i ++ ) {

			const k = Math.floor( list[ i * 3 ] / cell ) + ',' + Math.floor( list[ i * 3 + 1 ] / cell );
			if ( ! cells.has( k ) ) cells.set( k, [] );
			cells.get( k )!.push( i );

		}

		const greens = [ 0x4f7a35, 0x5d8a3c, 0x46703a, 0x6b8f40, 0x557e45, 0x3f6630 ].map( ( h ) => new THREE.Color( h ) );
		let seed = 11;
		const rnd = () => ( seed = ( seed * 16807 ) % 2147483647 ) / 2147483647;
		for ( const idx of cells.values() ) {

			const mesh = new THREE.InstancedMesh( geo, mat, idx.length );
			idx.forEach( ( i, j ) => {

				const x = list[ i * 3 ], z = list[ i * 3 + 1 ], sc = list[ i * 3 + 2 ];
				this.x[ i ] = x;
				this.z[ i ] = z;
				this.y[ i ] = heightAt( x, z ) - 0.2;
				this.sc[ i ] = sc;
				this.yaw[ i ] = rnd() * Math.PI * 2;
				this.sx[ i ] = sc * ( 0.85 + rnd() * 0.3 );
				this.sz[ i ] = sc * ( 0.85 + rnd() * 0.3 );
				this.mesh[ i ] = mesh;
				this.slot[ i ] = j;
				this.writeMatrix( i, null, 0 );
				mesh.setColorAt( j, greens[ Math.floor( rnd() * greens.length ) ] );
				const gk = Math.floor( x / GRID ) + ',' + Math.floor( z / GRID );
				if ( ! this.grid.has( gk ) ) this.grid.set( gk, [] );
				this.grid.get( gk )!.push( i );

			} );
			mesh.computeBoundingSphere();
			this.group.add( mesh );

		}

	}

	// Матрица инстанса: стоит (angle = 0) или наклонено вокруг оси у основания
	writeMatrix( i: number, dir: THREE.Vector3 | null, angle: number ) {

		_q.setFromAxisAngle( _up, this.yaw[ i ] );
		if ( dir && angle ) {

			_ax.set( dir.z, 0, - dir.x ); // наклон в сторону dir
			_qf.setFromAxisAngle( _ax, angle );
			_q.premultiply( _qf );

		}

		_p.set( this.x[ i ], this.y[ i ], this.z[ i ] );
		_s.set( this.sx[ i ], this.sc[ i ], this.sz[ i ] );
		_m.compose( _p, _q, _s );
		const mesh = this.mesh[ i ];
		mesh.setMatrixAt( this.slot[ i ], _m );
		mesh.instanceMatrix.needsUpdate = true;

	}

	standing( i: number ) {

		return ! this.removed[ i ] && ! this.falling.has( i ) && ! this.down.has( i );

	}

	// Безвозвратно убрать деревья в радиусе r (при вырезании участка); возвращает их параметры для подъёма
	removeInRadius( cx: number, cz: number, r: number ): RemovedTree[] {

		const out: RemovedTree[] = [];
		if ( ! this.count ) return out;
		this.near( cx, cz, r + 1, ( i ) => {

			if ( this.removed[ i ] ) return;
			if ( Math.hypot( this.x[ i ] - cx, this.z[ i ] - cz ) > r ) return;
			this.removed[ i ] = 1;
			this.falling.delete( i );
			this.down.delete( i );
			_p.set( this.x[ i ], this.y[ i ], this.z[ i ] );
			_q.identity();
			_s.set( 0, 0, 0 );
			_m.compose( _p, _q, _s );
			const mesh = this.mesh[ i ];
			mesh.setMatrixAt( this.slot[ i ], _m );
			mesh.instanceMatrix.needsUpdate = true;
			out.push( { x: this.x[ i ], y: this.y[ i ], z: this.z[ i ], scale: this.sc[ i ], sx: this.sx[ i ], sz: this.sz[ i ], yaw: this.yaw[ i ] } );

		} );
		return out;

	}

	near( x: number, z: number, r: number, fn: ( i: number ) => void ) {

		const i0 = Math.floor( ( x - r ) / GRID ), i1 = Math.floor( ( x + r ) / GRID );
		const j0 = Math.floor( ( z - r ) / GRID ), j1 = Math.floor( ( z + r ) / GRID );
		for ( let i = i0; i <= i1; i ++ ) for ( let j = j0; j <= j1; j ++ ) {

			const list = this.grid.get( i + ',' + j );
			if ( list ) for ( const t of list ) fn( t );

		}

	}

	// Повалить дерево в сторону (dx, dz) с силой speed (м/с)
	fell( i: number, dx: number, dz: number, speed: number ) {

		if ( ! this.standing( i ) ) return false;
		const l = Math.hypot( dx, dz ) || 1;
		const L = 7 * this.sc[ i ];
		this.falling.set( i, { angle: 0, rate: Math.min( 1.6, 0.15 + speed / L * 0.35 ), dir: new THREE.Vector3( dx / l, 0, dz / l ), L, bounced: false } );
		this.onFall?.( _p.set( this.x[ i ], this.y[ i ] + 1, this.z[ i ] ), speed );
		return true;

	}

	// Тело или транспорт: сфера pos/radius со скоростью vel. Возвращает, во сколько раз погасить скорость (1 — не задели).
	hit( pos: THREE.Vector3, vel: THREE.Vector3, radius: number, { trunkSpeed = 6, crownSpeed = 14 } = {} ) {

		if ( ! this.count || ! this.group.visible ) return 1;
		const speed = vel.length();
		if ( speed < Math.min( trunkSpeed, crownSpeed ) ) return 1;
		let damp = 1;
		this.near( pos.x, pos.z, radius + 4, ( i ) => {

			if ( ! this.standing( i ) ) return;
			const sc = this.sc[ i ], y0 = this.y[ i ];
			const dx = pos.x - this.x[ i ], dz = pos.z - this.z[ i ];
			const hd = Math.hypot( dx, dz );
			// ствол
			if ( speed >= trunkSpeed && pos.y > y0 - radius && pos.y < y0 + TRUNK_H * 1.15 * sc && hd < radius + 0.28 * sc ) {

				if ( this.fell( i, vel.x, vel.z, speed ) ) damp = Math.min( damp, 0.8 );
				return;

			}

			// крона
			const cy = y0 + CROWN_Y * sc, cr = CROWN_R * 0.8 * sc;
			if ( speed >= crownSpeed && Math.hypot( hd, ( pos.y - cy ) / 1.4 ) < radius + cr ) {

				if ( this.fell( i, vel.x, vel.z, speed * 0.7 ) ) damp = Math.min( damp, 0.9 );

			}

		} );
		return damp;

	}

	// Удар клинком: отрезок a→b, рука движется со скоростью vel (м/с, в мире)
	slash( a: THREE.Vector3, b: THREE.Vector3, vel: THREE.Vector3, minSpeed = 2.5 ) {

		if ( ! this.count || ! this.group.visible ) return 0;
		const speed = vel.length();
		if ( speed < minSpeed ) return 0;
		let cut = 0;
		const cx = ( a.x + b.x ) / 2, cz = ( a.z + b.z ) / 2;
		const r = a.distanceTo( b ) / 2 + 1;
		this.near( cx, cz, r, ( i ) => {

			if ( ! this.standing( i ) ) return;
			const sc = this.sc[ i ];
			_a.set( this.x[ i ], this.y[ i ] + 0.2, this.z[ i ] );
			_b.set( this.x[ i ], this.y[ i ] + TRUNK_H * sc, this.z[ i ] );
			if ( segSegDist( a, b, _a, _b ) < 0.28 * sc + 0.06 ) {

				if ( this.fell( i, vel.x, vel.z, Math.max( 6, speed * 3 ) ) ) cut ++;

			}

		} );
		return cut;

	}

	// Анимация падения и возврат деревьев, от которых улетели
	update( dt: number, viewer?: THREE.Vector3 | null ) {

		this.time += dt;
		const g = 9.81;
		for ( const [ i, f ] of this.falling ) {

			// перевёрнутый маятник: чем ниже наклон, тем быстрее падает
			f.rate += ( 1.5 * g / f.L ) * Math.sin( Math.max( f.angle, 0.02 ) ) * dt;
			f.angle += f.rate * dt;
			const maxA = 1.42;
			if ( f.angle >= maxA ) {

				f.angle = maxA;
				if ( ! f.bounced ) {

					f.bounced = true;
					f.rate = - f.rate * 0.18;
					this.onLand?.( _p.set( this.x[ i ] + f.dir.x * f.L * 0.6, this.y[ i ], this.z[ i ] + f.dir.z * f.L * 0.6 ) );

				} else {

					this.falling.delete( i );
					this.down.set( i, { t: this.time, dir: f.dir } );
					this.mesh[ i ].computeBoundingSphere();

				}

			}

			this.writeMatrix( i, f.dir, f.angle );

		}

		// встают, когда далеко и прошло время
		if ( viewer && this.down.size ) {

			for ( const [ i, d ] of this.down ) {

				if ( this.removed[ i ] ) continue;
				if ( this.time - d.t < 6 ) continue;
				if ( Math.hypot( viewer.x - this.x[ i ], viewer.z - this.z[ i ] ) < this.restoreDist ) continue;
				this.down.delete( i );
				this.writeMatrix( i, null, 0 );
				this.mesh[ i ].computeBoundingSphere();

			}

		}

	}

	// Поднять все сразу (кнопка в меню, смена карты)
	restoreAll() {

		for ( const i of [ ...this.falling.keys(), ...this.down.keys() ] ) {

			if ( this.removed[ i ] ) continue;
			this.writeMatrix( i, null, 0 );
			this.mesh[ i ].computeBoundingSphere();

		}

		this.falling.clear();
		this.down.clear();

	}

}

// Совместимость: группа деревьев (без взаимодействия)
export function createTrees( list: ArrayLike<number>, heightAt: ( x: number, z: number ) => number, cell?: number ) {

	return new TreeSet( list, heightAt, cell );

}
