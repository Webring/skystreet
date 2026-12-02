import * as THREE from 'three';

// Органы управления в кабине, за которые хватаешься рукой (хват), как в VTOL VR.
// Всё в локальных координатах транспорта. Отпустил — ручка возвращается (кроме рычагов шага/газа).

const _v = new THREE.Vector3();
const _w = new THREE.Vector3();
const _q = new THREE.Quaternion();

const GRAB_RADIUS = 0.13;

function mat( color: number, emissive = 0 ) {

	return new THREE.MeshLambertMaterial( { color, emissive } );

}

// Джойстик/ручка циклического шага: качается вокруг основания по двум осям.
// Ручка, за которую берутся хватом: где она (handle), далеко ли рука, взять, тянуть, отпустить. held — какая рука держит (−1 — никто)
export interface GrabControl {
	kind: string;
	node: THREE.Group;
	readonly held: number;
	distance( local: THREE.Vector3 ): number;
	grab( side: number, local: THREE.Vector3 ): void;
	drag( side: number, local: THREE.Vector3 ): void;
	release( side: number ): void;
}

export class StickControl implements GrabControl {

	kind: 'stick';
	pivot: THREE.Vector3;
	length: number;
	maxAngle: number;
	node: THREE.Group;
	value: { x: number; y: number };
	held: number;
	offset: THREE.Vector3;

	constructor( { pivot, length = 0.3, maxAngle = 0.35, color = 0x2a2a2e }: { pivot: THREE.Vector3; length?: number; maxAngle?: number; color?: number } ) {

		this.kind = 'stick';
		this.pivot = pivot.clone();
		this.length = length;
		this.maxAngle = maxAngle;
		this.node = new THREE.Group();
		this.node.position.copy( pivot );
		const rod = new THREE.Mesh( new THREE.CylinderGeometry( 0.012, 0.016, length, 8 ).translate( 0, length / 2, 0 ), mat( 0x55585e ) );
		const knob = new THREE.Mesh( new THREE.CapsuleGeometry( 0.022, 0.07, 3, 8 ), mat( color ) );
		knob.position.y = length + 0.02;
		const boot = new THREE.Mesh( new THREE.SphereGeometry( 0.045, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2 ), mat( 0x1a1a1c ) );
		this.node.add( rod, knob, boot );
		this.value = { x: 0, y: 0 };
		this.held = - 1;
		this.offset = new THREE.Vector3();

	}

	handle( out: THREE.Vector3 ) {

		return out.set( 0, this.length + 0.02, 0 ).applyEuler( this.node.rotation ).add( this.pivot );

	}

	distance( local: THREE.Vector3 ) {

		return local.distanceTo( this.handle( _v ) );

	}

	grab( side: number, local: THREE.Vector3 ) {

		this.held = side;
		this.offset.copy( local ).sub( this.handle( _v ) );

	}

	drag( side: number, local: THREE.Vector3 ) {

		_v.copy( local ).sub( this.offset ).sub( this.pivot );
		const ax = Math.atan2( _v.x, Math.max( 0.05, _v.y ) );
		const az = Math.atan2( - _v.z, Math.max( 0.05, _v.y ) );
		this.value.x = THREE.MathUtils.clamp( ax / this.maxAngle, - 1, 1 );
		this.value.y = THREE.MathUtils.clamp( az / this.maxAngle, - 1, 1 );

	}

	release() {

		this.held = - 1;

	}

	// fallback — значение от стика контроллера, когда ручку не держат
	update( dt: number, fx = 0, fy = 0 ) {

		if ( this.held < 0 ) {

			const k = 1 - Math.exp( - dt * 10 );
			this.value.x += ( fx - this.value.x ) * k;
			this.value.y += ( fy - this.value.y ) * k;

		}

		this.node.rotation.set( - this.value.y * this.maxAngle, 0, - this.value.x * this.maxAngle );

	}

}

// Рычаг (шаг-газ вертолёта, высота НЛО): поворачивается вокруг оси X у основания. value 0..1.
export class LeverControl implements GrabControl {

	kind: 'lever';
	pivot: THREE.Vector3;
	length: number;
	a0: number;
	a1: number;
	node: THREE.Group;
	value: number;
	held: number;
	offset: THREE.Vector3;

	constructor( { pivot, length = 0.35, a0 = - 0.15, a1 = 0.55, color = 0x2a2a2e, value = 0 }: { pivot: THREE.Vector3; length?: number; a0?: number; a1?: number; color?: number; value?: number } ) {

		this.kind = 'lever';
		this.pivot = pivot.clone();
		this.length = length;
		this.a0 = a0;
		this.a1 = a1;
		this.node = new THREE.Group();
		this.node.position.copy( pivot );
		const rod = new THREE.Mesh( new THREE.CylinderGeometry( 0.014, 0.014, length, 8 ).rotateX( Math.PI / 2 ).translate( 0, 0, - length / 2 ), mat( 0x55585e ) );
		const knob = new THREE.Mesh( new THREE.CylinderGeometry( 0.024, 0.024, 0.11, 10 ).rotateZ( Math.PI / 2 ), mat( color ) );
		knob.position.z = - length;
		this.node.add( rod, knob );
		this.value = value;
		this.held = - 1;
		this.offset = new THREE.Vector3();

	}

	angle() {

		return this.a0 + ( this.a1 - this.a0 ) * this.value;

	}

	handle( out: THREE.Vector3 ) {

		const a = this.angle();
		return out.set( 0, Math.sin( a ) * this.length, - Math.cos( a ) * this.length ).add( this.pivot );

	}

	distance( local: THREE.Vector3 ) {

		return local.distanceTo( this.handle( _v ) );

	}

	grab( side: number, local: THREE.Vector3 ) {

		this.held = side;
		this.offset.copy( local ).sub( this.handle( _v ) );

	}

	drag( side: number, local: THREE.Vector3 ) {

		_v.copy( local ).sub( this.offset ).sub( this.pivot );
		const a = Math.atan2( _v.y, Math.max( 0.02, - _v.z ) );
		this.value = THREE.MathUtils.clamp( ( a - this.a0 ) / ( this.a1 - this.a0 ), 0, 1 );

	}

	release() {

		this.held = - 1;

	}

	// rate — изменение от стика (в долях в секунду), когда рычаг не держат
	update( dt: number, rate = 0 ) {

		if ( this.held < 0 && rate ) this.value = THREE.MathUtils.clamp( this.value + rate * dt, 0, 1 );
		this.node.rotation.set( this.angle(), 0, 0 );

	}

}

// Руль машины: хватаешься за обод одной или двумя руками и крутишь.
// Рука на руле: угол руки и руля при хвате, смещение к себе; want/pz — куда тянет сейчас
interface WheelHand { a0: number; z0: number; want: number; pz: number; stop: boolean }

export class WheelControl implements GrabControl {

	kind: 'wheel';
	style: string;
	center: THREE.Vector3;
	radius: number;
	maxAngle: number;
	travel: number;
	node: THREE.Group;
	spin: THREE.Group;
	inv: THREE.Matrix4;
	angle: number;
	push: number;
	hands: ( WheelHand | null )[];
	twin?: WheelControl; // второй штурвал у правого кресла

	// style: 'wheel' — руль-баранка; 'yoke' — штурвал самолёта (два рога на колонке, ходит на себя/от себя)
	constructor( { center, tilt = 0.45, radius = 0.18, maxAngle = 2.4, color = 0x222226, style = 'wheel', column = 0, travel = 0.08 }: {
		center: THREE.Vector3; tilt?: number; radius?: number; maxAngle?: number; color?: number; style?: 'wheel' | 'yoke'; column?: number; travel?: number;
	} ) {

		this.kind = 'wheel';
		this.style = style;
		this.center = center.clone();
		this.radius = radius;
		this.maxAngle = maxAngle;
		this.travel = travel;
		this.node = new THREE.Group();
		this.node.position.copy( center );
		// плоскость руля наклонена к водителю: локальная +Z смотрит на водителя
		this.node.rotation.set( - tilt, 0, 0 );
		this.spin = new THREE.Group();
		this.node.add( this.spin );
		const m = mat( color );
		if ( style === 'yoke' ) {

			// перемычка и два рога-рукояти, как у лёгкого самолёта
			const bar = new THREE.Mesh( new THREE.BoxGeometry( radius * 2, 0.035, 0.03 ), m );
			bar.position.y = - 0.02;
			this.spin.add( bar );
			for ( const sx of [ - 1, 1 ] ) {

				const horn = new THREE.Mesh( new THREE.CapsuleGeometry( 0.019, 0.085, 4, 10 ), m );
				horn.position.set( sx * radius, 0.03, 0 );
				horn.rotation.z = sx * 0.12;
				this.spin.add( horn );
				const button = new THREE.Mesh( new THREE.CylinderGeometry( 0.007, 0.007, 0.01, 8 ).rotateX( Math.PI / 2 ), mat( 0xc23a2a ) );
				button.position.set( sx * radius, 0.085, 0.012 );
				this.spin.add( button );

			}

			const logo = new THREE.Mesh( new THREE.BoxGeometry( 0.07, 0.05, 0.035 ), mat( 0x33353b ) );
			this.spin.add( logo );
			if ( column ) {

				const col = new THREE.Mesh( new THREE.CylinderGeometry( 0.016, 0.016, column, 10 ).rotateX( Math.PI / 2 ).translate( 0, 0, - column / 2 ), mat( 0x8a8e96 ) );
				this.spin.add( col );

			}

		} else {

			this.spin.add( new THREE.Mesh( new THREE.TorusGeometry( radius, 0.017, 8, 28 ), m ) );
			for ( const a of [ Math.PI, Math.PI / 2, - Math.PI / 2 ] ) {

				const spoke = new THREE.Mesh( new THREE.BoxGeometry( 0.02, radius, 0.012 ).translate( 0, - radius / 2, 0 ), m );
				spoke.rotation.z = a + Math.PI;
				this.spin.add( spoke );

			}

			const hub = new THREE.Mesh( new THREE.CylinderGeometry( 0.05, 0.05, 0.04, 14 ).rotateX( Math.PI / 2 ), mat( 0x333338 ) );
			this.spin.add( hub );
			const mark = new THREE.Mesh( new THREE.BoxGeometry( 0.025, 0.03, 0.022 ), mat( 0xc23a2a ) );
			mark.position.y = radius;
			this.spin.add( mark );

		}

		this.node.updateMatrix();
		this.inv = new THREE.Matrix4().copy( this.node.matrix ).invert();
		this.angle = 0;
		this.push = 0; // штурвал: + к себе (нос вверх), −1..1
		this.hands = [ null, null ];

	}

	get held() {

		return this.hands[ 0 ] || this.hands[ 1 ] ? 0 : - 1;

	}

	get value() {

		// по часовой (как видит водитель) — вправо
		return THREE.MathUtils.clamp( - this.angle / this.maxAngle, - 1, 1 );

	}

	toWheel( local: THREE.Vector3, out: THREE.Vector3 ) {

		return out.copy( local ).applyMatrix4( this.inv );

	}

	distance( local: THREE.Vector3 ) {

		this.toWheel( local, _w );
		if ( this.style === 'yoke' ) {

			// хватаемся за рога
			if ( Math.abs( _w.z - this.push * this.travel ) > 0.12 ) return Infinity;
			const c = Math.cos( this.angle ), sn = Math.sin( this.angle );
			let best = Infinity;
			for ( const sx of [ - 1, 1 ] ) best = Math.min( best, Math.hypot( _w.x - sx * this.radius * c, _w.y - sx * this.radius * sn - 0.03 ) );
			return best;

		}

		const r = Math.hypot( _w.x, _w.y );
		if ( Math.abs( _w.z ) > 0.1 ) return Infinity;
		return Math.abs( r - this.radius );

	}

	grab( side: number, local: THREE.Vector3 ) {

		this.toWheel( local, _w );
		const pz = this.push * this.travel * 1.5;
		this.hands[ side ] = { a0: Math.atan2( _w.y, _w.x ), z0: _w.z - pz, want: this.angle, pz, stop: false };

	}

	drag( side: number, local: THREE.Vector3 ) {

		const h = this.hands[ side ];
		if ( ! h ) return;
		this.toWheel( local, _w );
		h.pz = _w.z - h.z0; // рука к себе (+z к водителю) или от себя
		h.stop = false;
		if ( Math.hypot( _w.x, _w.y ) < this.radius * 0.25 ) return;
		const a = Math.atan2( _w.y, _w.x );
		const d = Math.atan2( Math.sin( a - h.a0 ), Math.cos( a - h.a0 ) );
		h.a0 = a;
		const next = h.want + d;
		h.want = THREE.MathUtils.clamp( next, - this.maxAngle, this.maxAngle );
		h.stop = next !== h.want;

	}

	atStop( side: number ) {

		return !! this.hands[ side ]?.stop;

	}

	release( side: number ) {

		this.hands[ side ] = null;
		// оставшаяся рука перехватывает руль от текущего угла
		for ( const h of this.hands ) if ( h ) h.want = this.angle;

	}

	update( dt: number, fallback = 0, pushFallback = 0 ) {

		const held = this.hands.filter( ( h ): h is WheelHand => !! h );
		if ( held.length ) {

			this.angle = held.reduce( ( s, h ) => s + h.want, 0 ) / held.length;
			this.angle = THREE.MathUtils.clamp( this.angle, - this.maxAngle, this.maxAngle );
			// без хода колонки (обычная машина) руль только крутится
			this.push = this.travel > 0 ? THREE.MathUtils.clamp( held.reduce( ( s, h ) => s + h.pz, 0 ) / held.length / ( this.travel * 1.5 ), - 1, 1 ) : 0;

		} else if ( ! this.hands[ 0 ] && ! this.hands[ 1 ] ) {

			this.push += ( pushFallback - this.push ) * Math.min( 1, dt * 8 );

			// самовозврат руля / руль от стика
			const target = - fallback * this.maxAngle;
			const step = 4 * dt;
			this.angle += THREE.MathUtils.clamp( target - this.angle, - step, step );

		}

		this.spin.rotation.z = this.angle;
		this.spin.position.z = this.push * this.travel;
		// второй штурвал (у правого кресла) ходит вместе с этим
		if ( this.twin ) {

			this.twin.spin.rotation.z = this.angle;
			this.twin.spin.position.z = this.spin.position.z;

		}

	}

}

export const GRAB = { radius: GRAB_RADIUS, _q };

// Рычаг, который ходит по прямой (шаг-газ вертолёта, РУД самолёта): value 0..1 от start к end.
// Тянем рукой: значение = смещение руки вдоль хода / длина хода. Остаётся там, где отпустил.
export class LinearLever implements GrabControl {

	kind: 'lever';
	start: THREE.Vector3;
	end: THREE.Vector3;
	hinge: THREE.Vector3;
	axis: THREE.Vector3;
	travel: number;
	node: THREE.Group;
	rod: THREE.Mesh;
	knob: THREE.Mesh;
	value: number;
	held: number;
	grab0: THREE.Vector3;
	value0: number;

	constructor( { start, end, hinge, color = 0x2a2a2e, value = 0, knob = 'twist' }: {
		start: THREE.Vector3; end: THREE.Vector3; hinge?: THREE.Vector3; color?: number; value?: number; knob?: string;
	} ) {

		this.kind = 'lever';
		this.start = start.clone();
		this.end = end.clone();
		this.hinge = ( hinge || start ).clone();
		this.axis = new THREE.Vector3().subVectors( end, start );
		this.travel = this.axis.length();
		this.axis.divideScalar( this.travel );
		this.node = new THREE.Group();
		this.rod = new THREE.Mesh( new THREE.CylinderGeometry( 0.012, 0.014, 1, 8 ).translate( 0, 0.5, 0 ), mat( 0x55585e ) );
		const KNOBS: Record<string, () => THREE.BufferGeometry> = {
			twist: () => new THREE.CylinderGeometry( 0.024, 0.024, 0.12, 12 ).rotateZ( Math.PI / 2 ),
			ball: () => new THREE.SphereGeometry( 0.03, 12, 8 ),
			push: () => new THREE.CylinderGeometry( 0.026, 0.024, 0.032, 16 ).rotateX( Math.PI / 2 ), // тяга РУД «на себя/от себя»
			flap: () => new THREE.BoxGeometry( 0.04, 0.02, 0.03 ), // рычажок закрылков
		};
		this.knob = new THREE.Mesh( ( KNOBS[ knob ] || KNOBS.ball )(), mat( color ) );
		this.node.add( this.rod, this.knob );
		this.value = value;
		this.held = - 1;
		this.grab0 = new THREE.Vector3();
		this.value0 = 0;
		this.update( 0 );

	}

	handle( out: THREE.Vector3 ) {

		return out.copy( this.start ).lerp( this.end, this.value );

	}

	distance( local: THREE.Vector3 ) {

		return local.distanceTo( this.handle( _v ) );

	}

	grab( side: number, local: THREE.Vector3 ) {

		this.held = side;
		this.grab0.copy( local );
		this.value0 = this.value;

	}

	drag( side: number, local: THREE.Vector3 ) {

		const d = _v.subVectors( local, this.grab0 ).dot( this.axis );
		this.value = THREE.MathUtils.clamp( this.value0 + d / this.travel, 0, 1 );

	}

	release() {

		this.held = - 1;

	}

	update( dt: number, rate = 0 ) {

		if ( this.held < 0 && rate ) this.value = THREE.MathUtils.clamp( this.value + rate * dt, 0, 1 );
		const h = this.handle( _w );
		this.knob.position.copy( h );
		_v.subVectors( h, this.hinge );
		const len = Math.max( 0.01, _v.length() );
		this.rod.position.copy( this.hinge );
		this.rod.quaternion.setFromUnitVectors( new THREE.Vector3( 0, 1, 0 ), _v.divideScalar( len ) );
		this.rod.scale.set( 1, len, 1 );

	}

}

const GATE = [ [ 1, 2 ], [ 3, 4 ], [ 5, - 1 ] ];
const SEQUENCE = [ - 1, 0, 1, 2, 3, 4, 5 ];
const towards = ( a: number, b: number, step: number ) => a + THREE.MathUtils.clamp( b - a, - step, step );

export class ShifterControl implements GrabControl {

	kind: 'shifter';
	pivot: THREE.Vector3;
	length: number;
	maxAngle: number;
	node: THREE.Group;
	knob: THREE.Mesh;
	cap: THREE.Mesh<THREE.CircleGeometry, THREE.MeshLambertMaterial>;
	x: number;
	y: number;
	target: { x: number; y: number };
	gear: number;
	held: number;
	offset: THREE.Vector3;

	constructor( { pivot, length = 0.2, maxAngle = 0.3 }: { pivot: THREE.Vector3; length?: number; maxAngle?: number } ) {

		this.kind = 'shifter';
		this.pivot = pivot.clone();
		this.length = length;
		this.maxAngle = maxAngle;
		this.node = new THREE.Group();
		this.node.position.copy( pivot );
		const rod = new THREE.Mesh( new THREE.CylinderGeometry( 0.009, 0.012, length, 8 ).translate( 0, length / 2, 0 ), mat( 0x9aa0a8 ) );
		this.knob = new THREE.Mesh( new THREE.SphereGeometry( 0.03, 16, 12, 0, Math.PI * 2, Math.PI * 0.25, Math.PI * 0.75 ), mat( 0x1d1d20 ) );
		this.knob.position.y = length + 0.01;
		this.cap = new THREE.Mesh( new THREE.CircleGeometry( 0.03 * Math.sin( Math.PI * 0.25 ), 20 ).rotateX( - Math.PI / 2 ), new THREE.MeshLambertMaterial( { color: 0xffffff } ) );
		this.cap.position.y = 0.03 * Math.cos( Math.PI * 0.25 );
		this.knob.add( this.cap );
		const boot = new THREE.Mesh( new THREE.SphereGeometry( 0.05, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2 ), mat( 0x1a1a1c ) );
		boot.scale.y = 0.7;
		this.node.add( rod, this.knob, boot );
		this.x = 0;
		this.y = 0;
		this.target = { x: 0, y: 0 };
		this.gear = 0;
		this.held = - 1;
		this.offset = new THREE.Vector3();

	}

	handle( out: THREE.Vector3 ) {

		return out.set( 0, this.length + 0.01, 0 ).applyEuler( this.node.rotation ).add( this.pivot );

	}

	distance( local: THREE.Vector3 ) {

		return local.distanceTo( this.handle( _v ) );

	}

	grab( side: number, local: THREE.Vector3 ) {

		this.held = side;
		this.offset.copy( local ).sub( this.handle( _v ) );

	}

	drag( side: number, local: THREE.Vector3 ) {

		_v.copy( local ).sub( this.offset ).sub( this.pivot );
		this.slide( Math.atan2( _v.x, Math.max( 0.05, _v.y ) ) / this.maxAngle, Math.atan2( - _v.z, Math.max( 0.05, _v.y ) ) / this.maxAngle );
		this.target.x = this.x;
		this.target.y = this.y;
		this.gear = this.gearAt();
		this.node.rotation.set( - this.y * this.maxAngle, 0, - this.x * this.maxAngle );

	}

	slide( tx: number, ty: number ) {

		const cy = THREE.MathUtils.clamp( ty, - 1, 1 );
		const rx = THREE.MathUtils.clamp( tx, - 1, 1 );
		const c = Math.round( rx );
		if ( Math.abs( this.y ) > 0.02 && ( Math.abs( cy ) > 0.25 || Math.abs( rx - this.x ) < 0.3 ) ) this.y = cy;
		else if ( Math.abs( rx - c ) < 0.3 && Math.abs( cy ) > 0.25 ) {

			this.x = c;
			this.y = cy;

		} else {

			this.x = rx;
			this.y = 0;

		}

	}

	gearAt() {

		const col = Math.round( this.x );
		if ( Math.abs( this.x - col ) > 0.01 || Math.abs( this.y ) < ( this.gear ? 0.45 : 0.65 ) ) return 0;
		return GATE[ col + 1 ][ this.y > 0 ? 0 : 1 ];

	}

	goal() {

		if ( ! this.target.y ) return 0;
		return GATE[ Math.round( this.target.x ) + 1 ][ this.target.y > 0 ? 0 : 1 ];

	}

	shiftTo( gear: number ) {

		this.target.x = 0;
		this.target.y = 0;
		GATE.forEach( ( col, c ) => col.forEach( ( g, r ) => {

			if ( g !== gear ) return;
			this.target.x = c - 1;
			this.target.y = r ? - 1 : 1;

		} ) );

	}

	shiftBy( dir: number ) {

		const i = THREE.MathUtils.clamp( SEQUENCE.indexOf( this.goal() ) + dir, 0, SEQUENCE.length - 1 );
		this.shiftTo( SEQUENCE[ i ] );

	}

	release() {

		this.held = - 1;
		if ( this.gear ) {

			this.target.x = Math.round( this.x );
			this.target.y = Math.sign( this.y );

		} else {

			this.target.x = 0;
			this.target.y = 0;

		}

	}

	update( dt: number ) {

		if ( this.held < 0 ) {

			const step = 7 * dt;
			if ( Math.abs( this.x - this.target.x ) > 1e-3 ) {

				if ( Math.abs( this.y ) > 1e-3 ) this.y = towards( this.y, 0, step );
				else this.x = towards( this.x, this.target.x, step );

			} else {

				this.x = this.target.x;
				this.y = towards( this.y, this.target.y, step );

			}

			this.gear = this.gearAt();

		}

		this.node.rotation.set( - this.y * this.maxAngle, 0, - this.x * this.maxAngle );

	}

}

// Кнопка, которую нажимаешь пальцем (выпустить крылья и т. п.)
export class PokeButton {

	kind: 'button';
	pos: THREE.Vector3;
	size: number;
	node: THREE.Group;
	cap: THREE.Mesh<THREE.CylinderGeometry, THREE.MeshLambertMaterial>;
	label: string;
	down: boolean;
	cooldown: number;

	constructor( { pos, size = 0.05, color = 0xd0702a, label = '' }: { pos: THREE.Vector3; size?: number; color?: number; label?: string } ) {

		this.kind = 'button';
		this.pos = pos.clone();
		this.size = size;
		this.node = new THREE.Group();
		this.node.position.copy( pos );
		this.cap = new THREE.Mesh( new THREE.CylinderGeometry( size / 2, size / 2, 0.02, 16 ), new THREE.MeshLambertMaterial( { color, emissive: 0x000000 } ) );
		this.node.add( this.cap );
		this.label = label;
		this.down = false;
		this.cooldown = 0;

	}

	// Кончик пальца в локальных координатах транспорта; true — нажали
	poke( local: THREE.Vector3, dt: number ) {

		this.cooldown = Math.max( 0, this.cooldown - dt );
		const d = local.distanceTo( this.pos );
		const inside = d < this.size * 0.75;
		let pressed = false;
		if ( inside && ! this.down && this.cooldown <= 0 ) {

			pressed = true;
			this.cooldown = 0.6;

		}

		this.down = inside;
		this.cap.position.y = inside ? - 0.008 : 0;
		return pressed;

	}

	setLit( on: boolean ) {

		this.cap.material.emissive.set( on ? 0x6a3a10 : 0x000000 );

	}

}
