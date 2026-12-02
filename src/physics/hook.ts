import * as THREE from 'three';
import type { CollisionWorld, RayHit } from './collision.ts';

// Тело для троса: точка с массой
export interface PointBody { pos: THREE.Vector3; vel: THREE.Vector3 }
export type HookState = 'idle' | 'flying' | 'missed' | 'attached';

const _d = new THREE.Vector3();

// Трос/паутина/гарпун: летит к точке, цепляется, держит длину.
export class Hook {

	state: HookState;
	anchor: THREE.Vector3;
	normal: THREE.Vector3;
	tip: THREE.Vector3;
	length: number;
	dist: number;
	progress: number;
	attachTime: number;

	constructor() {

		this.state = 'idle'; // idle | flying | missed | attached
		this.anchor = new THREE.Vector3();
		this.normal = new THREE.Vector3();
		this.tip = new THREE.Vector3();
		this.length = 0;
		this.dist = 0;
		this.progress = 0;
		this.attachTime = 0;

	}

	get attached() {

		return this.state === 'attached';

	}

	get visible() {

		return this.state !== 'idle';

	}

	// Где наконечник на пути «от игрока к якорю» (0..1) — чтобы рисовать трос из дула
	get tipFraction() {

		if ( this.state === 'attached' ) return 1;
		if ( this.state === 'idle' || this.dist <= 0 ) return 0;
		const t = this.progress <= this.dist ? this.progress / this.dist : 2 - this.progress / this.dist;
		return Math.min( Math.max( t, 0 ), 1 );

	}

	fire( from: THREE.Vector3, hit: { point: THREE.Vector3; normal: THREE.Vector3 } ) {

		this.state = 'flying';
		this.anchor.copy( hit.point );
		this.normal.copy( hit.normal );
		this.dist = from.distanceTo( hit.point );
		this.progress = 0;
		this.tip.copy( from );

	}

	miss( from: THREE.Vector3, dir: THREE.Vector3, range: number ) {

		this.state = 'missed';
		this.anchor.copy( from ).addScaledVector( dir, range );
		this.dist = range;
		this.progress = 0;
		this.tip.copy( from );

	}

	release() {

		this.state = 'idle';

	}

	// from — текущая точка крепления у игрока. Возвращает 'attach', когда гарпун воткнулся.
	update( dt: number, speed: number, from: THREE.Vector3 ) {

		let event: 'attach' | null = null;
		if ( this.state === 'flying' ) {

			this.progress += speed * dt;
			if ( this.progress >= this.dist ) {

				this.state = 'attached';
				this.length = from.distanceTo( this.anchor );
				this.attachTime = 0;
				event = 'attach';

			}

		} else if ( this.state === 'missed' ) {

			this.progress += speed * dt;
			if ( this.progress >= this.dist * 2 ) this.state = 'idle';

		} else if ( this.state === 'attached' ) {

			this.attachTime += dt;

		}

		if ( this.state === 'flying' || this.state === 'missed' ) {

			const t = this.progress <= this.dist ? this.progress / this.dist : 2 - this.progress / this.dist;
			this.tip.copy( from ).lerp( this.anchor, Math.min( Math.max( t, 0 ), 1 ) );

		} else if ( this.state === 'attached' ) {

			this.tip.copy( this.anchor );

		}

		return event;

	}

}

// Жёсткое ограничение длины троса: если улетели дальше — возвращаем на сферу и гасим радиальную скорость.
export function ropeConstraint( player: PointBody, anchor: THREE.Vector3, length: number ) {

	_d.subVectors( player.pos, anchor );
	const dist = _d.length();
	if ( dist <= length || dist < 1e-6 ) return false;
	_d.divideScalar( dist );
	player.pos.copy( anchor ).addScaledVector( _d, length );
	const vr = player.vel.dot( _d );
	if ( vr > 0 ) player.vel.addScaledVector( _d, - vr );
	return true;

}

// Подтяг к точке: ускорение к якорю, пока скорость сближения не достигла maxSpeed.
export function reelForce( player: PointBody, anchor: THREE.Vector3, accel: number, maxSpeed: number, scale: number, outAcc: THREE.Vector3 ) {

	_d.subVectors( anchor, player.pos );
	const dist = _d.length();
	if ( dist < 1e-6 ) return;
	_d.divideScalar( dist );
	const vin = player.vel.dot( _d );
	const k = THREE.MathUtils.clamp( ( maxSpeed - vin ) / 6, 0, 1 );
	outAcc.addScaledVector( _d, accel * k * scale );

}

// Прицел с автодоводкой: если луч мимо — ищем точку в конусе, ближе к направлению прицела и чуть выше.
const _q = new THREE.Quaternion();
const _axis = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _up = new THREE.Vector3( 0, 1, 0 );

export function aimAssistRaycast( world: CollisionWorld, origin: THREE.Vector3, aim: THREE.Vector3, range: number, anglesDeg: number[] ) {

	const direct = world.raycast( origin, aim, range );
	if ( direct ) return direct;

	// базис вокруг направления прицела
	const right = new THREE.Vector3().crossVectors( aim, _up );
	if ( right.lengthSq() < 1e-6 ) right.set( 1, 0, 0 );
	right.normalize();

	let best: RayHit | null = null, bestScore = Infinity;
	const N = 10;
	for ( const deg of anglesDeg ) {

		const ang = THREE.MathUtils.degToRad( deg );
		for ( let i = 0; i < N; i ++ ) {

			const phi = ( i / N ) * Math.PI * 2;
			// ось отклонения, перпендикулярная aim
			_axis.copy( right ).applyAxisAngle( aim, phi );
			_q.setFromAxisAngle( _axis, ang );
			_dir.copy( aim ).applyQuaternion( _q ).normalize();
			const hit = world.raycast( origin, _dir, range );
			if ( ! hit ) continue;
			// предпочитаем точки выше игрока и ближе к прицелу
			const score = deg - ( _dir.y > aim.y ? 3 : 0 );
			if ( score < bestScore ) {

				bestScore = score;
				best = hit;

			}

		}

		if ( best ) break;

	}

	return best;

}
