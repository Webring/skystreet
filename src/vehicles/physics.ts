import * as THREE from 'three';
import { CFG, type Config, type HullSphere } from '../config.ts';
import type { CollisionWorld } from '../physics/collision.ts';

// Ручки управления (заполняет VehicleControls из рук или клавиатуры). Каждый вид транспорта читает свои:
// машина — throttle, brake, steer, handbrake; вертолёт — collective, cyclicX/Y, pedals; НЛО — x, y, z, yaw, boost;
// самолёт — pitch, roll, yaw, throttle, brake, flaps; аэромобиль — всё машинное и самолётное плюс wings.
export interface VehicleControls {
	throttle?: number;
	brake?: number;
	steer?: number;
	handbrake?: boolean;
	collective?: number;
	cyclicX?: number;
	cyclicY?: number;
	pedals?: number;
	x?: number;
	y?: number;
	z?: number;
	yaw?: number;
	boost?: boolean;
	pitch?: number;
	roll?: number;
	flaps?: number;
	wings?: boolean;
	gear?: number;
}

// Параметры крыла: у самолёта есть закрылки и автомат скорости, у аэромобиля — нет
export type AeroConfig = Config[ 'flycar' ] & Partial<Config[ 'plane' ]>;

// Физика транспорта (без графики — её гоняют тесты в Bun). Аркадная, но с массой и инерцией:
// машина на пружинах по четырём колёсам, вертолёт с автоматом стабилизации, НЛО на антигравитации.
// Локальные оси: вперёд -Z, вправо +X, вверх +Y.

const _down = new THREE.Vector3( 0, - 1, 0 );
const _up = new THREE.Vector3( 0, 1, 0 );
const _acc = new THREE.Vector3();
const _f = new THREE.Vector3();
const _r = new THREE.Vector3();
const _c = new THREE.Vector3();
const _c0 = new THREE.Vector3();
const _o = new THREE.Vector3();
const _n = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _e = new THREE.Euler();
const _t = new THREE.Vector3();
const _wheelPts = [ 0, 1, 2, 3 ].map( () => new THREE.Vector3() );

// Корпус из сфер: выталкиваем из зданий и земли, гасим скорость в стену (с отскоком).
export function collideHull( world: CollisionWorld, body: { pos: THREE.Vector3; vel: THREE.Vector3; quat: THREE.Quaternion }, hull: HullSphere[], restitution: number ) {

	let impact = 0;
	for ( const [ x, y, z, r ] of hull ) {

		_c.set( x, y, z ).applyQuaternion( body.quat ).add( body.pos );
		_c0.copy( _c );
		world.collideSphere( _c, r, ( n ) => {

			const vn = body.vel.dot( n );
			if ( vn < 0 ) {

				body.vel.addScaledVector( n, - vn * ( 1 + restitution ) );
				impact = Math.max( impact, - vn );

			}

		} );
		body.pos.add( _c.sub( _c0 ) );

	}

	const b = world.bounds;
	if ( b ) {

		if ( body.pos.x < b.minX ) { body.pos.x = b.minX; body.vel.x = Math.max( 0, body.vel.x ); }
		if ( body.pos.x > b.maxX ) { body.pos.x = b.maxX; body.vel.x = Math.min( 0, body.vel.x ); }
		if ( body.pos.z < b.minZ ) { body.pos.z = b.minZ; body.vel.z = Math.max( 0, body.vel.z ); }
		if ( body.pos.z > b.maxZ ) { body.pos.z = b.maxZ; body.vel.z = Math.min( 0, body.vel.z ); }
		if ( b.maxY !== undefined && body.pos.y > b.maxY ) { body.pos.y = b.maxY; body.vel.y = Math.min( 0, body.vel.y ); }

	}

	return impact;

}

class Body {

	pos: THREE.Vector3;
	vel: THREE.Vector3;
	quat: THREE.Quaternion;
	yaw: number;
	impact: number;

	constructor() {

		this.pos = new THREE.Vector3();
		this.vel = new THREE.Vector3();
		this.quat = new THREE.Quaternion();
		this.yaw = 0;
		this.impact = 0; // самый сильный удар за шаг (м/с) — для вибро/звука

	}

	get speed() {

		return this.vel.length();

	}

	forward( out: THREE.Vector3 ) {

		return out.set( 0, 0, - 1 ).applyQuaternion( this.quat );

	}

}

// ---------- Машина ----------
export class CarPhysics extends Body {

	c: Config[ 'car' ];
	g: number;
	up: THREE.Vector3;
	steer: number;
	yawRate: number;
	grounded: boolean;
	fwdSpeed: number;
	wheelSpin: number;
	contacts: number;
	manual: boolean;
	gear: number;
	rpm: number;
	revCut: boolean;
	overRev: boolean;
	cutTime: number;

	constructor( cfg: Config = CFG ) {

		super();
		this.c = cfg.car;
		this.g = cfg.gravity;
		this.up = new THREE.Vector3( 0, 1, 0 );
		this.steer = 0; // фактический угол колёс, рад
		this.yawRate = 0;
		this.grounded = false;
		this.fwdSpeed = 0;
		this.wheelSpin = 0;
		this.contacts = 0;
		this.manual = false;
		this.gear = 1;
		this.rpm = this.c.idleRpm;
		this.revCut = false;
		this.overRev = false;
		this.cutTime = 0;

	}

	place( pos: THREE.Vector3, yaw: number ) {

		this.pos.copy( pos );
		this.yaw = yaw;
		this.vel.set( 0, 0, 0 );
		this.up.set( 0, 1, 0 );
		this.steer = this.yawRate = 0;
		this.rpm = this.c.idleRpm;
		this.updateQuat();

	}

	updateQuat() {

		_f.set( - Math.sin( this.yaw ), 0, - Math.cos( this.yaw ) );
		_f.addScaledVector( this.up, - this.up.dot( _f ) ).normalize();
		_r.crossVectors( _f, this.up ).normalize();
		_m.makeBasis( _r, this.up, _t.copy( _f ).negate() );
		this.quat.setFromRotationMatrix( _m );

	}

	// ctl: { throttle 0..1, brake 0..1, steer -1..1 (+ вправо), handbrake }
	step( world: CollisionWorld, ctl: VehicleControls, dt: number ) {

		if ( this.manual && ctl.gear !== undefined ) this.gear = ctl.gear;
		const n = THREE.MathUtils.clamp( Math.ceil( this.speed * dt / 0.25 ), 1, 10 );
		this.impact = 0;
		for ( let i = 0; i < n; i ++ ) this.substep( world, ctl, dt / n );
		this.wheelSpin += ( this.fwdSpeed / 0.34 ) * dt;
		this.updateEngine( ctl.throttle || 0, ctl.brake || 0, dt );

	}

	wheelRpm( vf: number, gear: number ) {

		const c = this.c;
		const ratio = gear < 0 ? c.reverseGear : gear > 0 ? c.gears[ gear - 1 ] : 0;
		return Math.abs( vf ) / c.wheelRadius * ratio * 60 / ( 2 * Math.PI );

	}

	torque( rpm: number ) {

		const c = this.c;
		if ( rpm >= c.limiter ) return 0;
		if ( rpm < c.peakRpm ) return 0.55 + 0.45 * Math.sin( THREE.MathUtils.clamp( ( rpm - c.idleRpm ) / ( c.peakRpm - c.idleRpm ), 0, 1 ) * Math.PI / 2 );
		return 1 - 0.25 * ( ( rpm - c.peakRpm ) / ( c.redline - c.peakRpm ) ) ** 2;

	}

	updateEngine( throttle: number, brake: number, dt: number ) {

		const c = this.c;
		if ( ! this.manual ) {

			if ( this.fwdSpeed < - 0.5 ) this.gear = - 1;
			else {

				if ( this.gear < 1 ) this.gear = 1;
				const rpm = this.wheelRpm( this.fwdSpeed, this.gear );
				if ( rpm > 2500 + 3500 * throttle && this.gear < c.gears.length ) this.gear ++;
				else if ( rpm < 1200 + 1800 * throttle && this.gear > 1 ) this.gear --;

			}

		}

		const t = ! this.manual && this.gear < 0 ? brake : throttle;
		const launch = c.idleRpm + t * c.launchRpm;
		const inGear = this.gear !== 0 && this.grounded;
		const wheel = inGear && this.fwdSpeed * Math.sign( this.gear ) > 0 ? this.wheelRpm( this.fwdSpeed, this.gear ) : 0;
		let target = inGear ? Math.max( wheel, launch ) : c.idleRpm + t * ( c.limiter - c.idleRpm );
		this.overRev = wheel > c.limiter + 200;
		this.revCut = t > 0.1 && target >= c.limiter - 1 && ! this.overRev;
		if ( this.revCut ) {

			this.cutTime += dt;
			target = c.limiter - ( Math.floor( this.cutTime / 0.06 ) % 2 ) * 250;

		}

		this.rpm += ( target - this.rpm ) * ( 1 - Math.exp( - dt * ( inGear && wheel >= launch ? 25 : 8 ) ) );

	}

	manualDrive( ctl: VehicleControls, vf: number, h: number ) {

		const c = this.c;
		const throttle = ctl.throttle || 0;
		const brake = ctl.brake || 0;
		if ( brake > 0 ) _acc.addScaledVector( _f, - Math.sign( vf ) * Math.min( Math.abs( vf ) / h, brake * c.brake ) );
		if ( ! this.gear ) return;
		const dir = Math.sign( this.gear );
		const pull = ( this.gear < 0 ? c.reverseGear : c.gears[ this.gear - 1 ] ) / c.gears[ 0 ] * c.pull;
		const wheel = vf * dir > 0 ? this.wheelRpm( vf, this.gear ) : 0;
		const launch = c.idleRpm + throttle * c.launchRpm;
		_acc.addScaledVector( _f, dir * throttle * c.engine * pull * this.torque( Math.max( wheel, launch ) ) );
		if ( wheel > launch ) {

			const drag = c.engineBrake * pull * Math.min( wheel, c.limiter ) / c.redline * ( 1 - throttle ) + c.overRevBrake * pull * Math.max( 0, wheel - c.limiter ) / 1000;
			_acc.addScaledVector( _f, - dir * Math.min( drag, 9, Math.abs( vf ) / h ) );

		}

	}

	substep( world: CollisionWorld, ctl: VehicleControls, h: number ) {

		const c = this.c;
		_f.set( - Math.sin( this.yaw ), 0, - Math.cos( this.yaw ) );
		_f.addScaledVector( this.up, - this.up.dot( _f ) ).normalize();
		_r.crossVectors( _f, this.up ).normalize();

		// Колёса: луч вниз из-под каждого колеса
		let contacts = 0, sumY = 0;
		const hits: boolean[] = [];
		c.wheels.forEach( ( [ x, z ], i ) => {

			_o.copy( this.pos ).addScaledVector( _r, x ).addScaledVector( _f, - z );
			_o.y += 1.0;
			const hit = world.raycast( _o, _down, 1.0 + c.rideHeight + 0.7 );
			if ( hit && hit.normal.y > 0.5 ) {

				_wheelPts[ i ].copy( hit.point );
				sumY += hit.point.y;
				contacts ++;
				hits[ i ] = true;

			} else {

				// нет опоры — точка «висит» на номинальной высоте
				_wheelPts[ i ].copy( _o ).setY( this.pos.y - c.rideHeight );
				hits[ i ] = false;

			}

		} );
		this.contacts = contacts;

		_acc.set( 0, - this.g, 0 );
		this.grounded = false;
		if ( contacts > 0 ) {

			const gy = sumY / contacts;
			const above = this.pos.y - gy;
			if ( above < c.rideHeight + 0.3 ) {

				this.grounded = true;
				_acc.y += c.spring * ( c.rideHeight - above ) - c.damper * this.vel.y;

			}

			if ( above < 0.2 ) {

				this.pos.y = gy + 0.2;
				if ( this.vel.y < 0 ) this.vel.y = 0;

			}

			if ( contacts >= 3 ) {

				// Наклон кузова по плоскости под колёсами
				const [ fl, fr, rl, rr ] = _wheelPts;
				_t.addVectors( fl, fr ).sub( rl ).sub( rr ); // вперёд
				_c.addVectors( fr, rr ).sub( fl ).sub( rl ); // вправо
				_n.crossVectors( _c, _t ).normalize();
				if ( _n.y > 0.5 && this.grounded ) this.up.lerp( _n, 1 - Math.exp( - 12 * h ) ).normalize();

			}

		}

		if ( ! this.grounded ) this.up.lerp( _up, 1 - Math.exp( - 1.5 * h ) ).normalize();

		const vf = this.vel.dot( _f );
		const vr = this.vel.dot( _r );
		this.fwdSpeed = vf;
		if ( this.grounded ) {

			if ( this.manual ) this.manualDrive( ctl, vf, h );
			else {

				_acc.addScaledVector( _f, ( ctl.throttle || 0 ) * c.engine * Math.max( 0, 1 - vf / c.maxSpeed ) );
				const brake = ctl.brake || 0;
				if ( brake > 0 ) {

					if ( vf > 0.5 ) _acc.addScaledVector( _f, - brake * c.brake );
					else _acc.addScaledVector( _f, - brake * c.reverse * Math.max( 0, 1 + vf / c.maxReverse ) );

				}

			}

			if ( ctl.handbrake ) _acc.addScaledVector( _f, - Math.sign( vf ) * Math.min( Math.abs( vf ) / h, c.brake * 0.6 ) );
			_acc.addScaledVector( _f, - vf * c.rolling );

			const maxLat = ctl.handbrake ? c.maxLateral * 0.35 : c.maxLateral;
			const la = THREE.MathUtils.clamp( - vr * c.grip, - maxLat, maxLat );
			_acc.addScaledVector( _r, la );

			const target = ( ctl.steer || 0 ) * c.maxSteer / ( 1 + Math.abs( vf ) / 18 );
			const ds = THREE.MathUtils.clamp( target - this.steer, - c.steerRate * h, c.steerRate * h );
			this.steer += ds;
			// поворот по велосипедной модели: рулим против часовой — yaw растёт (налево)
			this.yawRate = - vf * Math.tan( this.steer ) / c.wheelbase;

		} else {

			this.yawRate *= Math.exp( - 1.5 * h );

		}

		_acc.addScaledVector( this.vel, - this.vel.length() * c.aero );
		this.vel.addScaledVector( _acc, h );
		this.pos.addScaledVector( this.vel, h );
		this.yaw += this.yawRate * h;
		this.updateQuat();
		this.impact = Math.max( this.impact, collideHull( world, this, c.hull, 0.2 ) );

	}

}

export class ManualCarPhysics extends CarPhysics {

	constructor( cfg: Config = CFG ) {

		super( cfg );
		this.manual = true;
		this.gear = 0;

	}

}

// ---------- Вертолёт ----------
export class HeliPhysics extends Body {

	c: Config[ 'heli' ];
	g: number;
	pitch: number;
	roll: number;
	rotor: number;
	engineOn: boolean;
	grounded: boolean;
	rotorAngle: number;

	constructor( cfg: Config = CFG ) {

		super();
		this.c = cfg.heli;
		this.g = cfg.gravity;
		this.pitch = 0;
		this.roll = 0;
		this.rotor = 0; // обороты 0..1
		this.engineOn = false;
		this.grounded = false;
		this.rotorAngle = 0;

	}

	place( pos: THREE.Vector3, yaw: number, airborne = false ) {

		this.pos.copy( pos );
		this.yaw = yaw;
		this.pitch = this.roll = 0;
		this.vel.set( 0, 0, 0 );
		this.rotor = airborne ? 1 : 0;
		this.quat.setFromEuler( _e.set( 0, yaw, 0, 'YXZ' ) );

	}

	// ctl: { cyclicX -1..1 (+ крен вправо), cyclicY -1..1 (+ от себя: нос вниз), collective 0..1, pedals -1..1 (+ вправо) }
	step( world: CollisionWorld, ctl: VehicleControls, dt: number ) {

		const c = this.c;
		const target = this.engineOn ? 1 : 0;
		this.rotor += THREE.MathUtils.clamp( target - this.rotor, - c.spinUp * 0.6 * dt, c.spinUp * dt );
		this.rotorAngle += this.rotor * 38 * dt;
		const n = THREE.MathUtils.clamp( Math.ceil( this.speed * dt / 0.3 ), 1, 8 );
		this.impact = 0;
		for ( let i = 0; i < n; i ++ ) this.substep( world, ctl, dt / n );

	}

	substep( world: CollisionWorld, ctl: VehicleControls, h: number ) {

		const c = this.c;
		const lift = this.rotor * this.rotor * ( ctl.collective || 0 ) * c.maxThrust;
		let pitchT = - ( ctl.cyclicY || 0 ) * c.maxPitch;
		let rollT = - ( ctl.cyclicX || 0 ) * c.maxRoll;
		if ( this.grounded && lift < 1.02 ) pitchT = rollT = 0; // стоим на полозьях — ровно
		const k = 1 - Math.exp( - c.attitudeRate * h );
		this.pitch += ( pitchT - this.pitch ) * k;
		this.roll += ( rollT - this.roll ) * k;
		const hs = Math.hypot( this.vel.x, this.vel.z );
		let yawRate = - ( ctl.pedals || 0 ) * c.yawRate * Math.max( 0.2, this.rotor );
		if ( ! this.grounded ) yawRate += this.roll * c.turnCoord * Math.min( 1, hs / 15 );
		this.yaw += yawRate * h;
		this.quat.setFromEuler( _e.set( this.pitch, this.yaw, this.roll, 'YXZ' ) );

		// Тяга по оси ротора; автомат компенсирует наклон, чтобы высота не проваливалась
		const tiltComp = 1 / Math.max( 0.75, Math.cos( this.pitch ) * Math.cos( this.roll ) );
		_n.set( 0, 1, 0 ).applyQuaternion( this.quat );
		_acc.copy( _n ).multiplyScalar( lift * this.g * tiltComp );
		_acc.y -= this.g;
		_acc.addScaledVector( this.vel, - ( c.linDrag + c.quadDrag * this.vel.length() ) );
		// индуктивный поток через винт гасит вертикальную скорость: шаг задаёт скороподъёмность
		_acc.y -= this.vel.y * c.inflowDamp * this.rotor;
		this.vel.addScaledVector( _acc, h );
		this.pos.addScaledVector( this.vel, h );

		// Полозья
		this.grounded = false;
		_o.copy( this.pos );
		_o.y += 0.5;
		const hit = world.raycast( _o, _down, c.skidHeight + 2 );
		if ( hit && this.pos.y - hit.point.y < c.skidHeight ) {

			this.pos.y = hit.point.y + c.skidHeight;
			if ( this.vel.y < 0 ) {

				this.impact = Math.max( this.impact, - this.vel.y );
				this.vel.y = 0;

			}

			this.grounded = true;
			const fr = Math.exp( - 3 * h );
			this.vel.x *= fr;
			this.vel.z *= fr;

		}

		this.impact = Math.max( this.impact, collideHull( world, this, c.hull, 0.1 ) );

	}

}

// ---------- НЛО ----------
export class UfoPhysics extends Body {

	c: Config[ 'ufo' ];
	tiltX: number;
	tiltZ: number;
	spin: number;

	constructor( cfg: Config = CFG ) {

		super();
		this.c = cfg.ufo;
		this.tiltX = 0;
		this.tiltZ = 0;
		this.spin = 0;

	}

	place( pos: THREE.Vector3, yaw: number ) {

		this.pos.copy( pos );
		this.yaw = yaw;
		this.vel.set( 0, 0, 0 );
		this.quat.setFromEuler( _e.set( 0, yaw, 0, 'YXZ' ) );

	}

	// ctl: { x -1..1 (вправо), z -1..1 (вперёд), y -1..1 (вверх), yaw -1..1 (+ вправо), boost }
	step( world: CollisionWorld, ctl: VehicleControls, dt: number ) {

		const c = this.c;
		const max = ctl.boost ? c.boostSpeed : c.speed;
		const acc = ctl.boost ? c.boostAccel : c.accel;
		_f.set( - Math.sin( this.yaw ), 0, - Math.cos( this.yaw ) );
		_r.set( Math.cos( this.yaw ), 0, - Math.sin( this.yaw ) );
		_t.set( 0, 0, 0 ).addScaledVector( _f, ( ctl.z || 0 ) * max ).addScaledVector( _r, ( ctl.x || 0 ) * max );
		_t.y = ( ctl.y || 0 ) * c.climb;
		_t.sub( this.vel );
		const lim = acc * dt;
		if ( _t.length() > lim ) _t.setLength( lim );
		this.vel.add( _t );
		this.yaw -= ( ctl.yaw || 0 ) * c.yawRate * dt;

		const n = THREE.MathUtils.clamp( Math.ceil( this.speed * dt / 0.4 ), 1, 12 );
		this.impact = 0;
		for ( let i = 0; i < n; i ++ ) {

			this.pos.addScaledVector( this.vel, dt / n );
			this.impact = Math.max( this.impact, collideHull( world, this, c.hull, 0.3 ) );

		}

		// Наклон в сторону движения — только для красоты
		const k = 1 - Math.exp( - 4 * dt );
		this.tiltX += ( - ( ctl.z || 0 ) * 0.16 - this.tiltX ) * k;
		this.tiltZ += ( - ( ctl.x || 0 ) * 0.16 - this.tiltZ ) * k;
		this.spin += dt * ( 0.6 + this.speed * 0.02 );
		this.quat.setFromEuler( _e.set( this.tiltX, this.yaw, this.tiltZ, 'YXZ' ) );

	}

}

// ---------- Самолёт (и летающая машина в режиме крыльев) ----------
// Силы честные: подъёмная сила от угла атаки, сопротивление, тяга винта, боковая сила.
// Повороты — «ручка задаёт скорость вращения» (как fly-by-wire), плюс устойчивость:
// нос сам идёт за скоростью (флюгер), на большом угле атаки — сваливание и опускание носа.
const _fw = new THREE.Vector3();
const _upB = new THREE.Vector3();
const _rt = new THREE.Vector3();
const _vh = new THREE.Vector3();
const _ld = new THREE.Vector3();
const _dq = new THREE.Quaternion();
const _ax = new THREE.Vector3();
const _gp = new THREE.Vector3();

export class AeroPhysics extends Body {

	c: AeroConfig;
	g: number;
	omega: THREE.Vector3;
	grounded: boolean;
	alpha: number;
	beta: number;
	stall: boolean;
	throttle: number;
	propAngle: number;
	flaps: number;
	rpm: number;
	gammaHold: number | null;
	euler: THREE.Euler;
	wingFactor?: number; // доля раскрытых крыльев (аэромобиль)

	constructor( cfg: Config = CFG, key: 'plane' | 'flycar' = 'plane' ) {

		super();
		this.c = cfg[ key ] as AeroConfig;
		this.g = cfg.gravity;
		this.omega = new THREE.Vector3(); // скорости вращения в осях самолёта: x — тангаж, y — рысканье, z — крен
		this.grounded = false;
		this.alpha = 0;
		this.beta = 0;
		this.stall = false;
		this.throttle = 0;
		this.propAngle = 0;
		this.flaps = 0; // 0..1 (0°..30°), выпускаются плавно
		this.rpm = 0;
		this.gammaHold = null;
		this.euler = new THREE.Euler( 0, 0, 0, 'YXZ' );

	}

	place( pos: THREE.Vector3, yaw: number, airborne = false, speed = 0 ) {

		this.pos.copy( pos );
		this.yaw = yaw;
		this.quat.setFromEuler( _e.set( 0, yaw, 0, 'YXZ' ) );
		this.vel.set( - Math.sin( yaw ), 0, - Math.cos( yaw ) ).multiplyScalar( airborne ? speed : 0 );
		this.omega.set( 0, 0, 0 );
		this.throttle = airborne ? 0.75 : 0;
		this.flaps = 0;
		this.gammaHold = airborne ? 0 : null;

	}

	get heading() {

		this.euler.setFromQuaternion( this.quat, 'YXZ' );
		return this.euler.y;

	}

	// ctl: { pitch -1..1 (+ от себя: нос вниз), roll -1..1 (+ вправо), yaw -1..1 (+ вправо), throttle 0..1, brake 0..1 }
	step( world: CollisionWorld, ctl: VehicleControls, dt: number ) {

		const c = this.c;
		this.throttle += THREE.MathUtils.clamp( ( ctl.throttle ?? this.throttle ) - this.throttle, - dt * 1.5, dt * 1.5 );
		this.flaps += THREE.MathUtils.clamp( ( ctl.flaps ?? this.flaps ) - this.flaps, - dt * 0.5, dt * 0.5 ); // ~2 с на полный выпуск
		// обороты винта фиксированного шага: от газа и набегающего потока
		const u0 = Math.max( 0, this.vel.dot( _fw.set( 0, 0, - 1 ).applyQuaternion( this.quat ) ) );
		const rpmT = Math.min( 2750, 650 + this.throttle * 1650 + u0 * 11 * Math.sqrt( this.throttle ) );
		this.rpm += ( rpmT - this.rpm ) * Math.min( 1, dt * 2.5 );
		this.propAngle += ( this.rpm / 60 ) * Math.PI * 2 * dt;
		const n = THREE.MathUtils.clamp( Math.ceil( this.speed * dt / 0.4 ), 2, 12 );
		this.impact = 0;
		for ( let i = 0; i < n; i ++ ) this.substep( world, ctl, dt / n );
		this.yaw = this.heading;

	}

	substep( world: CollisionWorld, ctl: VehicleControls, h: number ) {

		const c = this.c, q = this.quat;
		_fw.set( 0, 0, - 1 ).applyQuaternion( q );
		_upB.set( 0, 1, 0 ).applyQuaternion( q );
		_rt.set( 1, 0, 0 ).applyQuaternion( q );
		const V = this.vel.length();
		const u = this.vel.dot( _fw ), w = this.vel.dot( _upB ), sv = this.vel.dot( _rt );
		this.alpha = V > 1 ? Math.atan2( - w, Math.max( u, 0.5 ) ) : 0;
		this.beta = V > 1 ? Math.atan2( sv, Math.max( u, 0.5 ) ) : 0;

		// Аэродинамика (закрылки: больше подъёмной силы и сопротивления, сваливание чуть раньше по углу)
		const f = this.flaps;
		const aStall = c.alphaStall - ( c.flapStall || 0 ) * f;
		let cl = c.cl0 + ( c.flapCl || 0 ) * f + c.clSlope * this.alpha;
		this.stall = Math.abs( this.alpha ) > aStall;
		if ( this.stall ) cl = Math.sign( this.alpha ) * c.clStall;
		const clMax = c.clMax + ( c.flapClMax || 0 ) * f;
		cl = THREE.MathUtils.clamp( cl, - clMax, clMax ) * ( this.wingFactor ?? 1 );
		const cd = c.cd0 + ( c.flapCd || 0 ) * f * f + c.cdi * cl * cl + ( this.stall ? 0.25 : 0 );
		const qd = c.liftK * V * V;
		_acc.set( 0, - this.g, 0 );
		if ( V > 0.5 ) {

			_vh.copy( this.vel ).divideScalar( V );
			_ld.crossVectors( _rt, _vh );
			if ( _ld.lengthSq() > 1e-6 ) _acc.addScaledVector( _ld.normalize(), qd * cl );
			_acc.addScaledVector( _vh, - qd * cd );
			_acc.addScaledVector( _rt, - qd * c.sideK * this.beta );

		}

		if ( c.power ) {

			// винт: на месте — статическая тяга, на скорости — ограничена мощностью (тяга = мощность / скорость)
			const thr = c.idleThrust! + ( 1 - c.idleThrust! ) * this.throttle; // у самолёта с power есть и idleThrust
			_acc.addScaledVector( _fw, thr * Math.min( c.thrust, c.power / Math.max( u, 1 ) ) );

		} else _acc.addScaledVector( _fw, this.throttle * c.thrust * Math.max( 0, 1 - u / c.vProp ) );

		// Шасси: колёса лучами вниз
		this.grounded = false;
		let pen = - Infinity, noseGround = false;
		for ( const [ x, z, nose ] of c.gear ) {

			_gp.set( x, - c.gearH, z ).applyQuaternion( q ).add( this.pos );
			_o.copy( _gp );
			_o.y += 1.5;
			const hit = world.raycast( _o, _down, 3 );
			if ( ! hit || hit.normal.y < 0.6 ) continue;
			const p = hit.point.y - _gp.y;
			if ( p > - 0.05 ) {

				if ( nose ) noseGround = true;
				else this.grounded = true;
				pen = Math.max( pen, p );

			}

		}

		if ( noseGround ) this.grounded = true;
		this.euler.setFromQuaternion( q, 'YXZ' );

		// Управление: желаемые скорости вращения (с ростом скорости рули работают сильнее)
		const auth = THREE.MathUtils.clamp( V / c.vRef, 0.12, 1.3 );
		let tPitch = - ( ctl.pitch || 0 ) * c.pitchRate * auth;
		let tRoll = - ( ctl.roll || 0 ) * c.rollRate * auth;
		let tYaw = - ( ctl.yaw || 0 ) * c.yawRate * auth;
		if ( ! this.grounded ) {

			// Ручка отпущена — автомат держит траекторию (набор/снижение, какие были), газ — скорость.
			// В крене он же тянет нос — получается координированный разворот.
			const gamma = V > 5 ? Math.asin( THREE.MathUtils.clamp( this.vel.y / V, - 1, 1 ) ) : 0;
			if ( Math.abs( ctl.pitch || 0 ) > 0.05 || this.gammaHold === null ) this.gammaHold = gamma;
			else {

				// крутой набор на малой скорости автомат не держит — плавно опускает нос, чтобы не свалиться
				if ( c.vSafe && V < c.vSafe ) this.gammaHold -= ( ( c.vSafe - V ) / c.vSafe ) * 0.6 * h;
				this.gammaHold = THREE.MathUtils.clamp( this.gammaHold, - 0.7, c.maxHoldGamma ?? 0.6 );
				tPitch = THREE.MathUtils.clamp( ( this.gammaHold - gamma ) * c.pathHold, - c.pitchRate, c.pitchRate ) * auth;

			}
			// руль высоты не даёт затянуть за сваливание (мягкий ограничитель угла атаки)
			if ( tPitch > 0 ) tPitch *= THREE.MathUtils.clamp( ( aStall - 0.015 - this.alpha ) / 0.05, 0, 1 );
			// на сваливании нос сам опускается
			const a0 = c.alphaStall * 0.85;
			if ( this.alpha > a0 ) tPitch -= ( this.alpha - a0 ) * c.pitchStab * 3;
			tYaw -= this.beta * c.yawStab * auth;

		} else {

			this.gammaHold = null;

			// на земле: крылья ровно, нос не ниже стоянки, руление носовым колесом
			tRoll = - this.euler.z * 6;
			if ( this.euler.x < c.groundPitch ) tPitch = Math.max( tPitch, ( c.groundPitch - this.euler.x ) * 6 );
			if ( u < c.rotateSpeed ) tPitch = Math.min( tPitch, ( c.groundPitch - this.euler.x ) * 6 );
			// на разбеге нос поднимаем не выше maxGroundPitch — хвостом не чиркнуть
			if ( c.maxGroundPitch !== undefined && this.euler.x > c.maxGroundPitch ) tPitch = Math.min( tPitch, ( c.maxGroundPitch - this.euler.x ) * 6 );
			tYaw = - ( ( ctl.yaw || 0 ) + ( ctl.roll || 0 ) * 0.6 ) * c.taxiYaw * THREE.MathUtils.clamp( u / 6, - 1, 1 );

		}

		const k = 1 - Math.exp( - h / c.rateTau );
		this.omega.x += ( tPitch - this.omega.x ) * k;
		this.omega.y += ( tYaw - this.omega.y ) * k;
		this.omega.z += ( tRoll - this.omega.z ) * k;
		const wl = this.omega.length();
		if ( wl > 1e-6 ) {

			_dq.setFromAxisAngle( _ax.copy( this.omega ).divideScalar( wl ), wl * h );
			q.multiply( _dq ).normalize();

		}

		// Колёса держат и тормозят
		if ( this.grounded ) {

			_acc.addScaledVector( _fw, - Math.sign( u ) * Math.min( Math.abs( u ) / h, c.rollFric + ( ctl.brake || 0 ) * c.brakeDecel ) );
			_acc.addScaledVector( _rt, - THREE.MathUtils.clamp( sv * 8, - 12, 12 ) );

		}

		this.vel.addScaledVector( _acc, h );
		this.pos.addScaledVector( this.vel, h );
		if ( pen > 0 ) {

			this.pos.y += pen;
			if ( this.vel.y < 0 ) {

				this.impact = Math.max( this.impact, - this.vel.y );
				this.vel.y = 0;

			}

		}

		this.impact = Math.max( this.impact, collideHull( world, this, c.hull, 0.15 ) );

	}

}

// ---------- Летающая машина: едет как машина, выпустил крылья — летит как самолёт ----------
export class FlyCarPhysics {

	car: CarPhysics;
	air: AeroPhysics;
	mode: 'drive' | 'fly';
	wings: number;
	wantWings: boolean;
	impact: number;

	constructor( cfg: Config = CFG ) {

		this.car = new CarPhysics( cfg );
		this.air = new AeroPhysics( cfg, 'flycar' );
		this.mode = 'drive';
		this.wings = 0; // 0 — сложены, 1 — раскрыты
		this.wantWings = false;
		this.impact = 0;

	}

	get body() {

		return this.mode === 'drive' ? this.car : this.air;

	}

	get pos() {

		return this.body.pos;

	}

	get vel() {

		return this.body.vel;

	}

	get quat() {

		return this.body.quat;

	}

	get speed() {

		return this.body.speed;

	}

	get yaw() {

		return this.mode === 'drive' ? this.car.yaw : this.air.heading;

	}

	get c() {

		return this.car.c;

	}

	place( pos: THREE.Vector3, yaw: number ) {

		this.mode = 'drive';
		this.wings = 0;
		this.wantWings = false;
		this.car.place( pos, yaw );

	}

	// ctl: { throttle, brake, steer, handbrake, pitch, roll, yaw, wings }
	step( world: CollisionWorld, ctl: VehicleControls, dt: number ) {

		if ( ctl.wings !== undefined ) this.wantWings = ctl.wings;
		this.wings = THREE.MathUtils.clamp( this.wings + ( this.wantWings ? dt : - dt ) / 1.2, 0, 1 );
		if ( this.mode === 'drive' && this.wantWings && this.wings > 0.95 ) {

			const a = this.air;
			a.pos.copy( this.car.pos );
			a.vel.copy( this.car.vel );
			a.quat.copy( this.car.quat );
			a.omega.set( 0, 0, 0 );
			a.throttle = ctl.throttle || 0;
			a.gammaHold = null;
			this.mode = 'fly';

		} else if ( this.mode === 'fly' && ! this.wantWings ) {

			const car = this.car;
			car.pos.copy( this.air.pos );
			car.vel.copy( this.air.vel );
			car.yaw = this.air.heading;
			car.up.set( 0, 1, 0 ).applyQuaternion( this.air.quat );
			if ( car.up.y < 0.3 ) car.up.set( 0, 1, 0 );
			car.steer = car.yawRate = 0;
			car.updateQuat();
			this.mode = 'drive';

		}

		if ( this.mode === 'drive' ) this.car.step( world, ctl, dt );
		else {

			this.air.wingFactor = this.wings;
			this.air.step( world, ctl, dt );

		}

		this.impact = this.body.impact;

	}

}
