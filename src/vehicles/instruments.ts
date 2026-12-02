import * as THREE from 'three';

// Стрелочные приборы кабины. Циферблаты рисуются один раз (canvas), двигаются только стрелки,
// карта курса и шар авиагоризонта (смещение текстуры) — без перерисовки текстур каждый кадр.
// Единицы: скорость — узлы (внутренняя шкала — км/ч), высота — метры, вариометр — м/с.

const KT = 1.94384; // м/с → узлы
const DEG = Math.PI / 180;

// Прибор: группа и обновление по состоянию полёта
export interface Gauge { node: THREE.Group; update( s: FlightState ): void }
// Прибор на панели: вид, место (м) и радиус
export interface PanelItem { type: string; x: number; y: number; r?: number; maxKt?: number; arcs?: boolean; stepKt?: number; max?: number }
type Maker = ( r: number, opts: PanelItem ) => Gauge;

function canvasTex( size: number, draw: ( x: CanvasRenderingContext2D, w: number, h: number ) => void, w = size ) {

	const c = document.createElement( 'canvas' );
	c.width = w;
	c.height = size;
	const x = c.getContext( '2d' )!;
	draw( x, w, size );
	const t = new THREE.CanvasTexture( c );
	t.colorSpace = THREE.SRGBColorSpace;
	t.anisotropy = 4;
	return t;

}

const basic = ( opts: THREE.MeshBasicMaterialParameters ) => new THREE.MeshBasicMaterial( { fog: false, ...opts } );

// Циферблат: тёмный круг, ободок, шкала. angleOf(v) — угол по часовой от 12 часов (рад)
function dial( draw: ( x: CanvasRenderingContext2D ) => void ) {

	return canvasTex( 256, ( x, s ) => {

		x.fillStyle = '#0f1012';
		x.beginPath();
		x.arc( 128, 128, 127, 0, Math.PI * 2 );
		x.fill();
		x.strokeStyle = '#3a3c40';
		x.lineWidth = 6;
		x.stroke();
		x.translate( 128, 128 );
		draw( x );

	} );

}

function ticks( x: CanvasRenderingContext2D, { from, to, step, major, angleOf, r = 112, label, font = 'bold 22px sans-serif', labelR = 84, color = '#f2f2f2' }: {
	from: number; to: number; step: number; major: number; angleOf: ( v: number ) => number; r?: number;
	label?: ( v: number ) => string | null; font?: string; labelR?: number; color?: string;
} ) {

	x.strokeStyle = color;
	x.fillStyle = color;
	x.font = font;
	x.textAlign = 'center';
	x.textBaseline = 'middle';
	for ( let v = from; v <= to + 1e-6; v += step ) {

		const a = angleOf( v );
		const isMajor = Math.abs( v / major - Math.round( v / major ) ) < 1e-6;
		const len = isMajor ? 16 : 8;
		x.lineWidth = isMajor ? 3.5 : 2;
		x.beginPath();
		x.moveTo( Math.sin( a ) * r, - Math.cos( a ) * r );
		x.lineTo( Math.sin( a ) * ( r - len ), - Math.cos( a ) * ( r - len ) );
		x.stroke();
		if ( isMajor && label ) {

			const t = label( v );
			if ( t !== null ) x.fillText( t, Math.sin( a ) * labelR, - Math.cos( a ) * labelR );

		}

	}

}

function arc( x: CanvasRenderingContext2D, a0: number, a1: number, r: number, w: number, color: string ) {

	x.strokeStyle = color;
	x.lineWidth = w;
	x.beginPath();
	x.arc( 0, 0, r, a0 - Math.PI / 2, a1 - Math.PI / 2 );
	x.stroke();

}

function caption( x: CanvasRenderingContext2D, text: string, y: number, font = 'bold 15px sans-serif', color = '#cfd3d8' ) {

	x.fillStyle = color;
	x.font = font;
	x.textAlign = 'center';
	x.textBaseline = 'middle';
	x.fillText( text, 0, y );

}

// Стрелка вдоль +Y из центра
function needle( r: number, w = 0.006, color = 0xffffff, tail = 0.18 ) {

	const s = new THREE.Shape();
	s.moveTo( - w / 2, - r * tail );
	s.lineTo( w / 2, - r * tail );
	s.lineTo( w * 0.35, r * 0.92 );
	s.lineTo( 0, r );
	s.lineTo( - w * 0.35, r * 0.92 );
	s.closePath();
	const m = new THREE.Mesh( new THREE.ShapeGeometry( s ), basic( { color } ) );
	m.position.z = 0.002;
	return m;

}

function face( r: number, map: THREE.Texture ) {

	return new THREE.Mesh( new THREE.CircleGeometry( r, 40 ), basic( { map } ) );

}

function cap( r: number ) {

	const m = new THREE.Mesh( new THREE.CircleGeometry( r * 0.09, 16 ), basic( { color: 0x222222 } ) );
	m.position.z = 0.003;
	return m;

}

// ---------- Приборы ----------

// Указатель скорости: узлы снаружи (с дугами как у лёгкого самолёта), км/ч — внутренняя шкала
function asi( r: number, { maxKt = 200, arcs = true, stepKt = 20 }: { maxKt?: number; arcs?: boolean; stepKt?: number } = {} ): Gauge {

	const angleOf = ( kt: number ) => ( 20 + ( kt / maxKt ) * 320 ) * DEG;
	const map = dial( ( x ) => {

		if ( arcs ) {

			arc( x, angleOf( 40 ), angleOf( 85 ), 117, 7, '#f4f4f4' );
			arc( x, angleOf( 48 ), angleOf( 129 ), 110, 7, '#2fb34a' );
			arc( x, angleOf( 129 ), angleOf( 163 ), 110, 7, '#e8c62a' );
			arc( x, angleOf( 162 ), angleOf( 164 ), 112, 12, '#e23b2b' );

		}

		ticks( x, { from: 0, to: maxKt, step: stepKt / 2, major: stepKt, angleOf, label: ( v ) => ( v ? `${v}` : null ) } );
		// внутренняя шкала км/ч
		const kmh = ( v: number ) => angleOf( v / 1.852 );
		const kmStep = maxKt > 220 ? 100 : 50;
		ticks( x, { from: 0, to: maxKt * 1.852, step: kmStep, major: kmStep, angleOf: kmh, r: 62, labelR: 46, font: '13px sans-serif', color: '#9fb6cc', label: ( v ) => ( v ? `${v}` : null ) } );
		caption( x, 'УЗЛЫ', 30 );
		caption( x, 'км/ч', 62, '12px sans-serif', '#9fb6cc' );

	} );
	const g = new THREE.Group();
	g.add( face( r, map ) );
	const n = needle( r * 0.86 );
	g.add( n, cap( r ) );
	return { node: g, update( s ) {

		n.rotation.z = - angleOf( THREE.MathUtils.clamp( s.speed * KT, 0, maxKt ) );

	} };

}

// Авиагоризонт: «шар» — длинная текстура неба/земли с линиями тангажа, сдвигаем и поворачиваем UV
function attitude( r: number ): Gauge {

	const tex = canvasTex( 1024, ( x, w, h ) => {

		const sky = x.createLinearGradient( 0, 0, 0, h / 2 );
		sky.addColorStop( 0, '#1f5fa8' );
		sky.addColorStop( 1, '#4a9be0' );
		x.fillStyle = sky;
		x.fillRect( 0, 0, w, h / 2 );
		const gr = x.createLinearGradient( 0, h / 2, 0, h );
		gr.addColorStop( 0, '#8a5a2c' );
		gr.addColorStop( 1, '#4f3218' );
		x.fillStyle = gr;
		x.fillRect( 0, h / 2, w, h / 2 );
		x.fillStyle = '#ffffff';
		x.fillRect( 0, h / 2 - 2, w, 4 );
		// линии тангажа: каждые 5°, 120° на всю высоту текстуры
		const pxPerDeg = h / 120;
		x.font = 'bold 22px sans-serif';
		x.textAlign = 'left';
		x.textBaseline = 'middle';
		for ( let d = - 50; d <= 50; d += 5 ) {

			if ( ! d ) continue;
			const y = h / 2 - d * pxPerDeg;
			const half = d % 10 ? 22 : 46;
			x.fillRect( w / 2 - half, y - 1.5, half * 2, 3 );
			if ( ! ( d % 10 ) ) x.fillText( `${Math.abs( d )}`, w / 2 + half + 6, y );

		}

	}, 256 );
	tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
	tex.center.set( 0.5, 0.5 );
	tex.repeat.set( 1, 0.25 );
	const g = new THREE.Group();
	g.add( new THREE.Mesh( new THREE.CircleGeometry( r, 40 ), basic( { map: tex } ) ) );
	// неподвижный силуэт самолёта и шкала крена поверх
	const over = canvasTex( 256, ( x ) => {

		x.translate( 128, 128 );
		x.strokeStyle = '#3a3c40';
		x.lineWidth = 10;
		x.beginPath();
		x.arc( 0, 0, 124, 0, Math.PI * 2 );
		x.stroke();
		x.strokeStyle = '#ffffff';
		x.lineWidth = 3;
		for ( const a of [ - 60, - 45, - 30, - 20, - 10, 10, 20, 30, 45, 60 ] ) {

			const rr = Math.abs( a ) % 30 ? 108 : 100;
			x.beginPath();
			x.moveTo( Math.sin( a * DEG ) * 118, - Math.cos( a * DEG ) * 118 );
			x.lineTo( Math.sin( a * DEG ) * rr, - Math.cos( a * DEG ) * rr );
			x.stroke();

		}

		x.fillStyle = '#ffffff';
		x.beginPath();
		x.moveTo( 0, - 118 );
		x.lineTo( - 8, - 104 );
		x.lineTo( 8, - 104 );
		x.fill();
		x.strokeStyle = '#ffb02a';
		x.lineWidth = 7;
		x.lineCap = 'round';
		x.beginPath();
		x.moveTo( - 70, 0 );
		x.lineTo( - 24, 0 );
		x.lineTo( 0, 14 );
		x.lineTo( 24, 0 );
		x.lineTo( 70, 0 );
		x.stroke();
		x.fillStyle = '#ffb02a';
		x.beginPath();
		x.arc( 0, 0, 5, 0, Math.PI * 2 );
		x.fill();

	} );
	const top = new THREE.Mesh( new THREE.CircleGeometry( r, 40 ), basic( { map: over, transparent: true } ) );
	top.position.z = 0.002;
	g.add( top );
	return { node: g, update( s ) {

		tex.offset.y = THREE.MathUtils.clamp( s.pitch / DEG, - 45, 45 ) / 120;
		tex.rotation = s.roll; // крен вправо — горизонт на приборе против часовой

	} };

}

// Высотомер в метрах: длинная стрелка — сотни (оборот = 1000 м), короткая — тысячи
function altimeter( r: number ): Gauge {

	const angleOf = ( v: number ) => ( v / 10 ) * Math.PI * 2;
	const map = dial( ( x ) => {

		ticks( x, { from: 0, to: 9.8, step: 0.2, major: 1, angleOf, label: ( v ) => `${Math.round( v )}` } );
		caption( x, 'ВЫСОТА', 34 );
		caption( x, '×100 м', 54, '13px sans-serif', '#9fb6cc' );

	} );
	const g = new THREE.Group();
	g.add( face( r, map ) );
	const big = needle( r * 0.86 ), small = needle( r * 0.55, 0.01 );
	small.position.z = 0.0025;
	g.add( small, big, cap( r ) );
	return { node: g, update( s ) {

		const alt = Math.max( 0, s.alt );
		big.rotation.z = - ( ( alt % 1000 ) / 1000 ) * Math.PI * 2;
		small.rotation.z = - ( alt / 10000 ) * Math.PI * 2;

	} };

}

// Вариометр, м/с: ноль слева (9 часов), набор — стрелка вверх, снижение — вниз
function vsi( r: number, { max = 10 }: { max?: number } = {} ): Gauge {

	const angleOf = ( v: number ) => ( - 90 + ( v / max ) * 170 ) * DEG;
	const map = dial( ( x ) => {

		ticks( x, { from: - max, to: max, step: 1, major: 5, angleOf, label: ( v ) => `${Math.abs( v )}` } );
		caption( x, 'ВАРИОМЕТР', 34, 'bold 13px sans-serif' );
		caption( x, 'м/с', 54, '13px sans-serif', '#9fb6cc' );

	} );
	const g = new THREE.Group();
	g.add( face( r, map ) );
	const n = needle( r * 0.86 );
	g.add( n, cap( r ) );
	return { node: g, update( s ) {

		n.rotation.z = - angleOf( THREE.MathUtils.clamp( s.vs, - max, max ) );

	} };

}

// Указатель курса: вращается карта
function heading( r: number ): Gauge {

	const card = canvasTex( 256, ( x ) => {

		x.fillStyle = '#0f1012';
		x.beginPath();
		x.arc( 128, 128, 127, 0, Math.PI * 2 );
		x.fill();
		x.translate( 128, 128 );
		const angleOf = ( v: number ) => v * DEG;
		ticks( x, { from: 0, to: 355, step: 5, major: 30, angleOf, r: 120, labelR: 92, label: ( v ) => ( { 0: 'N', 90: 'E', 180: 'S', 270: 'W' }[ v ] ?? `${v / 10}` ) } );

	} );
	const g = new THREE.Group();
	const cardMesh = face( r, card );
	g.add( cardMesh );
	const over = canvasTex( 256, ( x ) => {

		x.translate( 128, 128 );
		x.strokeStyle = '#3a3c40';
		x.lineWidth = 8;
		x.beginPath();
		x.arc( 0, 0, 124, 0, Math.PI * 2 );
		x.stroke();
		x.strokeStyle = '#ffb02a';
		x.lineWidth = 6;
		x.lineCap = 'round';
		// силуэт самолёта и метка курса
		x.beginPath();
		x.moveTo( 0, - 40 );
		x.lineTo( 0, 40 );
		x.moveTo( - 34, - 6 );
		x.lineTo( 34, - 6 );
		x.moveTo( - 14, 30 );
		x.lineTo( 14, 30 );
		x.stroke();
		x.fillStyle = '#ffb02a';
		x.beginPath();
		x.moveTo( 0, - 104 );
		x.lineTo( - 9, - 122 );
		x.lineTo( 9, - 122 );
		x.fill();

	} );
	const top = new THREE.Mesh( new THREE.CircleGeometry( r, 40 ), basic( { map: over, transparent: true } ) );
	top.position.z = 0.002;
	g.add( top );
	return { node: g, update( s ) {

		cardMesh.rotation.z = s.heading;

	} };

}

// Указатель поворота: силуэт наклоняется по скорости разворота, шарик — скольжение
function turnCoordinator( r: number ): Gauge {

	const map = dial( ( x ) => {

		x.strokeStyle = '#f2f2f2';
		x.lineWidth = 4;
		for ( const a of [ - 90, - 70, 70, 90 ] ) {

			x.beginPath();
			x.moveTo( Math.sin( a * DEG ) * 112, - Math.cos( a * DEG ) * 112 );
			x.lineTo( Math.sin( a * DEG ) * 96, - Math.cos( a * DEG ) * 96 );
			x.stroke();

		}

		x.fillStyle = '#f2f2f2';
		x.font = 'bold 18px sans-serif';
		x.fillText( 'L', - 92, 26 );
		x.fillText( 'R', 92, 26 );
		caption( x, 'ПОВОРОТ', - 54, 'bold 13px sans-serif' );
		// трубка шарика
		x.fillStyle = '#2a2c30';
		x.beginPath();
		x.roundRect( - 60, 62, 120, 26, 13 );
		x.fill();
		x.strokeStyle = '#cfd3d8';
		x.lineWidth = 2;
		x.beginPath();
		x.moveTo( - 15, 60 );
		x.lineTo( - 15, 90 );
		x.moveTo( 15, 60 );
		x.lineTo( 15, 90 );
		x.stroke();

	} );
	const g = new THREE.Group();
	g.add( face( r, map ) );
	const plane = new THREE.Group();
	const m = basic( { color: 0xffffff } );
	const wing = new THREE.Mesh( new THREE.PlaneGeometry( r * 1.3, r * 0.07 ), m );
	const body = new THREE.Mesh( new THREE.CircleGeometry( r * 0.1, 16 ), m );
	const fin = new THREE.Mesh( new THREE.PlaneGeometry( r * 0.05, r * 0.2 ).translate( 0, r * 0.12, 0 ), m );
	plane.add( wing, body, fin );
	plane.position.z = 0.002;
	plane.position.y = r * 0.05;
	const ball = new THREE.Mesh( new THREE.CircleGeometry( r * 0.085, 16 ), basic( { color: 0x111111 } ) );
	const ring = new THREE.Mesh( new THREE.RingGeometry( r * 0.085, r * 0.1, 16 ), basic( { color: 0xdddddd } ) );
	ball.add( ring );
	ball.position.set( 0, - r * 0.59, 0.002 );
	g.add( plane, ball );
	return { node: g, update( s ) {

		// стандартный разворот 3°/с — силуэт на метке (20°)
		plane.rotation.z = - THREE.MathUtils.clamp( s.turnRate / ( 3 * DEG ), - 1.6, 1.6 ) * 20 * DEG;
		ball.position.x = THREE.MathUtils.clamp( - s.slip * 3, - 1, 1 ) * r * 0.35;

	} };

}

// Тахометр, об/мин
function tach( r: number ): Gauge {

	const angleOf = ( v: number ) => ( 30 + ( v / 3500 ) * 300 ) * DEG;
	const map = dial( ( x ) => {

		arc( x, angleOf( 2100 ), angleOf( 2700 ), 110, 7, '#2fb34a' );
		arc( x, angleOf( 2690 ), angleOf( 2720 ), 112, 12, '#e23b2b' );
		ticks( x, { from: 0, to: 3500, step: 100, major: 500, angleOf, label: ( v ) => `${v / 100}` } );
		caption( x, 'ОБ/МИН', 34, 'bold 13px sans-serif' );
		caption( x, '×100', 54, '13px sans-serif', '#9fb6cc' );

	} );
	const g = new THREE.Group();
	g.add( face( r, map ) );
	const n = needle( r * 0.86 );
	g.add( n, cap( r ) );
	return { node: g, update( s ) {

		n.rotation.z = - angleOf( THREE.MathUtils.clamp( s.rpm, 0, 3500 ) );

	} };

}

function speedo( r: number ): Gauge {

	const angleOf = ( v: number ) => ( - 135 + ( v / 220 ) * 270 ) * DEG;
	const map = dial( ( x ) => {

		ticks( x, { from: 0, to: 220, step: 10, major: 20, angleOf, label: ( v ) => `${v}` } );
		caption( x, 'км/ч', 46, 'bold 18px sans-serif' );

	} );
	const g = new THREE.Group();
	g.add( face( r, map ) );
	const n = needle( r * 0.86, 0.006, 0xff7a3a );
	g.add( n, cap( r ) );
	return { node: g, update( s ) {

		n.rotation.z = - angleOf( THREE.MathUtils.clamp( Math.abs( s.fwd ) * 3.6, 0, 225 ) );

	} };

}

function revs( r: number ): Gauge {

	const angleOf = ( v: number ) => ( - 135 + ( v / 8000 ) * 270 ) * DEG;
	const map = dial( ( x ) => {

		arc( x, angleOf( 6500 ), angleOf( 8000 ), 110, 9, '#e23b2b' );
		ticks( x, { from: 0, to: 8000, step: 500, major: 1000, angleOf, label: ( v ) => `${v / 1000}` } );
		caption( x, 'об/мин', 40, 'bold 15px sans-serif' );
		caption( x, '×1000', 60, '13px sans-serif', '#9fb6cc' );

	} );
	const g = new THREE.Group();
	g.add( face( r, map ) );
	const n = needle( r * 0.86, 0.006, 0xff7a3a );
	g.add( n, cap( r ) );
	return { node: g, update( s ) {

		n.rotation.z = - angleOf( THREE.MathUtils.clamp( s.rpm, 0, 8300 ) );

	} };

}

const MAKERS: Record<string, Maker> = { asi, attitude, altimeter, vsi, heading, turn: turnCoordinator, tach, speedo, revs };

// Панель: список приборов с позициями (м, в плоскости панели). Возвращает { node, update(state) }
export function makePanel( items: PanelItem[], { r = 0.045 } = {} ) {

	const node = new THREE.Group();
	const list = items.map( ( it ) => {

		const g = MAKERS[ it.type ]( it.r || r, it );
		g.node.position.set( it.x, it.y, 0 );
		node.add( g.node );
		// ободок прибора
		const rim = new THREE.Mesh( new THREE.RingGeometry( ( it.r || r ) * 0.99, ( it.r || r ) * 1.1, 40 ), new THREE.MeshLambertMaterial( { color: 0x1c1d20 } ) );
		rim.position.set( it.x, it.y, 0.001 );
		node.add( rim );
		return g;

	} );
	return {
		node,
		update( s: FlightState ) {

			for ( const g of list ) g.update( s );

		},
	};

}

// Состояние для приборов из тела транспорта (позиция, скорость, ориентация)
const _e = new THREE.Euler();
const _f = new THREE.Vector3();
const _r = new THREE.Vector3();
export class FlightState {

	speed: number;
	fwd: number;
	alt: number;
	vs: number;
	pitch: number;
	roll: number;
	heading: number;
	turnRate: number;
	slip: number;
	rpm: number;
	prevYaw: number | null;

	constructor() {

		this.speed = 0; this.fwd = 0; this.alt = 0; this.vs = 0; this.pitch = 0; this.roll = 0;
		this.heading = 0; this.turnRate = 0; this.slip = 0; this.rpm = 0;
		this.prevYaw = null;

	}

	read( body: { quat: THREE.Quaternion; vel: THREE.Vector3 }, altM: number, dt: number, rpm = 0 ) {

		_e.setFromQuaternion( body.quat, 'YXZ' );
		this.pitch = _e.x;
		this.roll = - _e.z; // + — правый крен
		_f.set( 0, 0, - 1 ).applyQuaternion( body.quat );
		this.fwd = body.vel.dot( _f );
		this.speed = Math.max( 0, this.fwd );
		this.alt = altM;
		this.vs += ( body.vel.y - this.vs ) * Math.min( 1, dt * 3 ); // у вариометра есть инерция
		this.heading = Math.atan2( _f.x, - _f.z ); // по часовой от «севера» (−Z)
		if ( this.prevYaw !== null && dt > 0 ) {

			let d = this.heading - this.prevYaw;
			d = Math.atan2( Math.sin( d ), Math.cos( d ) );
			this.turnRate += ( d / dt - this.turnRate ) * Math.min( 1, dt * 4 );

		}

		this.prevYaw = this.heading;
		_r.set( 1, 0, 0 ).applyQuaternion( body.quat );
		const v = body.vel.length();
		this.slip = v > 3 ? body.vel.dot( _r ) / v : 0;
		this.rpm = rpm;
		return this;

	}

}
