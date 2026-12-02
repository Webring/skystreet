import * as THREE from 'three';
import { CFG, type Config } from '../config.ts';
import { Vehicle, type VehicleKind } from './vehicles.ts';
import { collideHull } from './physics.ts';
import type { CollisionWorld } from '../physics/collision.ts';
import type { Runway } from '../world/world.ts';

const _down = new THREE.Vector3( 0, - 1, 0 );
const _v = new THREE.Vector3();
const _o = new THREE.Vector3();

const SPAWN_DIST = { car: 4.5, manual: 4.5, flycar: 4.5, heli: 8.5, plane: 30, ufo: 8.5 };

// Транспорт в мире: появление перед игроком, кто рядом, шаг физики пустых машин.
export class VehicleManager {

	scene: THREE.Object3D;
	world: CollisionWorld;
	cfg: Config;
	list: Vehicle[];
	runways: Runway[];

	constructor( scene: THREE.Object3D, world: CollisionWorld, cfg: Config = CFG, runways: Runway[] = [] ) {

		this.scene = scene;
		this.world = world; // CollisionWorld
		this.cfg = cfg;
		this.list = [];
		this.runways = runways; // подсказки, где разбегаться самолёту: [{ x, z, dx, dz }]

	}

	// Сколько метров по прямой свободно для разбега: дома, рельеф, концы крыльев (лучами)
	clearLength( x: number, z: number, dx: number, dz: number, max = 450 ) {

		const ground = this.world.ground ? this.world.ground.at( x, z ) : 0;
		const dir = _v.set( dx, 0, dz ).normalize();
		const rx = - dz, rz = dx;
		let best = max;
		// центр (шасси, винт), середины и концы крыльев
		for ( const [ side, h ] of [ [ 0, 1.0 ], [ 0, 2.2 ], [ - 2.8, 2.2 ], [ 2.8, 2.2 ], [ - 5.6, 2.3 ], [ 5.6, 2.3 ] ] ) {

			_o.set( x + rx * side, ground + h, z + rz * side );
			const hit = this.world.raycast( _o, dir, best );
			if ( hit ) best = Math.min( best, hit.distance );

		}

		return best;

	}

	// Самолёт на земле: ближайшая прямая улица, где свободно для разбега (иначе — null)
	findRunway( feet: THREE.Vector3, need = 230 ) {

		if ( ! this.runways.length ) return null;
		const near = this.runways
			.map( ( r ) => ( { r, d: Math.hypot( r.x - feet.x, r.z - feet.z ) } ) )
			.filter( ( q ) => q.d < 900 )
			.sort( ( a, b ) => a.d - b.d )
			.slice( 0, 160 );
		let best: ( Runway & { len: number; score: number } ) | null = null;
		for ( const { r, d } of near ) {

			// сзади тоже немного места — чтобы хвост не в стене
			if ( this.clearLength( r.x, r.z, - r.dx, - r.dz, 10 ) < 8 ) continue;
			const len = this.clearLength( r.x, r.z, r.dx, r.dz );
			if ( len < need ) continue;
			const score = Math.min( len, 450 ) - d * 0.35;
			if ( ! best || score > best.score ) best = { ...r, len, score };
			if ( len >= 450 && d < 150 ) break;

		}

		return best;

	}

	// Место перед игроком, где сверху ничего нет (не внутри и не под домом).
	// Возвращает { x, z, top } — top: высота поверхности под точкой (крыша или земля).
	findSpot( kind: VehicleKind, feet: THREE.Vector3, yaw: number ) {

		const base = SPAWN_DIST[ kind ];
		const tries: [ number, number ][] = [];
		for ( const da of [ 0, 0.5, - 0.5, 1.1, - 1.1, 1.8, - 1.8, Math.PI ] ) for ( const k of [ 1, 0.6, 1.6 ] ) tries.push( [ yaw + da, base * k ] );
		// машину сначала ищем на том же уровне (на той же крыше), потом где угодно ниже
		const passes = kind === 'car' || kind === 'manual' || kind === 'flycar' ? [ 1.5, Infinity ] : [ Infinity ];
		for ( const maxDrop of passes ) for ( const [ a, dist ] of tries ) {

			const x = feet.x - Math.sin( a ) * dist, z = feet.z - Math.cos( a ) * dist;
			_o.set( x, feet.y + 600, z );
			const hit = this.world.raycast( _o, _down, 2000 );
			const top = hit ? hit.point.y : - Infinity;
			if ( top > feet.y + 1.0 ) continue; // там дом выше нас
			if ( feet.y - top > maxDrop ) continue;
			// и по прямой до точки нет стены (не ставим машину за стеной)
			_o.set( feet.x, feet.y + 1.2, feet.z );
			_v.set( x - feet.x, 0, z - feet.z );
			const len = _v.length();
			if ( len > 1e-3 && this.world.raycast( _o, _v.divideScalar( len ), len + 2 ) ) continue;
			return { x, z, top };

		}

		return { x: feet.x, z: feet.z, top: feet.y };

	}

	// kind — вид транспорта или 'plane-air' (самолёт сразу в небе)
	spawn( kind: VehicleKind | 'plane-air', feet: THREE.Vector3, yaw: number ) {

		const air = kind === 'plane-air';
		if ( air ) kind = 'plane';
		for ( const v of this.list.filter( ( q ) => q.kind === kind ) ) this.remove( v );
		const v = new Vehicle( kind as VehicleKind, this.cfg );
		if ( kind === 'plane' ) {

			const rw = air ? null : this.findRunway( feet );
			if ( rw ) return this.spawnPlaneOnGround( v, rw );
			return this.spawnPlane( v, feet, yaw );

		}
		const spot = this.findSpot( kind as VehicleKind, feet, yaw );
		const drop = feet.y - spot.top;
		const pos = new THREE.Vector3( spot.x, 0, spot.z );
		let airborne = false;
		if ( kind === 'car' || kind === 'manual' || kind === 'flycar' ) {

			pos.y = spot.top + this.cfg.car.rideHeight + 0.15;

		} else if ( kind === 'heli' ) {

			if ( drop < 4 ) pos.y = spot.top + this.cfg.heli.skidHeight + 0.05;
			else {

				// стоим на крыше или в воздухе — вертолёт висит рядом на нашей высоте
				pos.y = feet.y + 1.5;
				airborne = true;

			}

		} else {

			pos.y = drop < 4 ? spot.top + 1.8 : feet.y + 1.5;

		}

		v.place( pos, yaw, airborne );
		// не застрять в стене
		for ( let i = 0; i < 4; i ++ ) collideHull( this.world, v.phys, v.phys.c.hull, 0 );
		v.phys.vel.set( 0, 0, 0 );
		v.sync( 0 );
		this.scene.add( v.group );
		this.list.push( v );
		return v;

	}

	// Самолёт появляется в воздухе с разгоном: взлетать с улиц тесно (но сесть и взлететь можно)
	spawnPlane( v: Vehicle, feet: THREE.Vector3, yaw: number ) {

		const fx = - Math.sin( yaw ), fz = - Math.cos( yaw );
		const x = feet.x + fx * SPAWN_DIST.plane, z = feet.z + fz * SPAWN_DIST.plane;
		_o.set( x, feet.y + 3000, z );
		const hit = this.world.raycast( _o, _down, 6000 );
		const top = hit ? hit.point.y : feet.y;
		const ground = this.world.ground ? this.world.ground.at( x, z ) : 0;
		let y = Math.max( top + 60, feet.y + 40, ground + 120 );
		if ( this.world.bounds?.maxY ) y = Math.min( y, this.world.bounds.maxY - 50 );
		v.place( new THREE.Vector3( x, y, z ), yaw, true, 40 );
		this.scene.add( v.group );
		this.list.push( v );
		return v;

	}

	// Самолёт стоит в начале свободной прямой, носом вдоль неё
	spawnPlaneOnGround( v: Vehicle, rw: Runway & { len: number } ) {

		const g = this.world.ground ? this.world.ground.at( rw.x, rw.z ) : 0;
		const yaw = Math.atan2( - rw.dx, - rw.dz );
		v.place( new THREE.Vector3( rw.x, g + this.cfg.plane.gearH + 0.05, rw.z ), yaw, false );
		v.runway = rw.len;
		v.sync( 0 );
		this.scene.add( v.group );
		this.list.push( v );
		return v;

	}

	remove( v: Vehicle ) {

		this.scene.remove( v.group );
		this.list = this.list.filter( ( q ) => q !== v );

	}

	clear() {

		for ( const v of [ ...this.list ] ) this.remove( v );

	}

	// Ближайший свободный транспорт, к которому можно сесть
	nearest( pos: THREE.Vector3, maxDist = 3.4 ) {

		let best: Vehicle | null = null, bestD = maxDist;
		for ( const v of this.list ) {

			if ( v.occupied ) continue;
			const d = v.worldPoint( v.entry, _v ).distanceTo( pos );
			const reach = v.kind === 'car' || v.kind === 'manual' ? bestD : bestD + 1.2; // у вертолёта и тарелки дверь дальше от центра
			if ( d < reach ) {

				bestD = Math.min( d, bestD );
				best = v;

			}

		}

		return best;

	}

	// Пустой транспорт тоже живёт: машина катится и тормозит, вертолёт глохнет, тарелка висит
	updateIdle( dt: number, except?: Vehicle | null ) {

		for ( const v of this.list ) {

			if ( v === except ) continue;
			v.idleControls( dt );
			v.step( this.world, dt );
			v.altM = v.altitude( this.world );
			v.sync( dt );

		}

	}

}
