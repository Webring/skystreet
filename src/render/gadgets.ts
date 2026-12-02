import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

// Гаджеты в руках. Координаты — пространство луча контроллера: -Z — куда целишься,
// +Y — верх контроллера, начало — центр кулака. Ствол всегда вдоль -Z,
// а muzzle — точка, откуда вылетает трос/паутина.

const lam = ( color: number ) => new THREE.MeshLambertMaterial( { color } );
const DARK = lam( 0x26262a );
const STEEL = lam( 0xd5dbe2 );
const GUN = lam( 0x34343b );

function mesh( geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0 ) {

	const m = new THREE.Mesh( geo, mat );
	m.position.set( x, y, z );
	return m;

}

// Текстура клинка: полированная сталь, светлая кромка снизу, косые линии отлома (как у канцелярского ножа)
let bladeTex: THREE.CanvasTexture | null = null;
function makeBladeTexture() {

	if ( bladeTex ) return bladeTex;
	const c = document.createElement( 'canvas' );
	c.width = 1024;
	c.height = 64;
	const x = c.getContext( '2d' )!;
	const g = x.createLinearGradient( 0, 0, 0, 64 );
	g.addColorStop( 0, '#8d949c' ); // обух
	g.addColorStop( 0.55, '#c9d0d8' );
	g.addColorStop( 0.78, '#e9eef3' );
	g.addColorStop( 0.82, '#ffffff' ); // кромка
	g.addColorStop( 1, '#f4f7fa' );
	x.fillStyle = g;
	x.fillRect( 0, 0, 1024, 64 );
	// линии отлома сегментов, как на референсе: почти поперёк, чуть наискось
	x.strokeStyle = 'rgba(40,46,54,0.7)';
	x.lineWidth = 3;
	for ( let u = 70; u < 1000; u += 118 ) {

		x.beginPath();
		x.moveTo( u + 14, 0 );
		x.lineTo( u, 64 );
		x.stroke();

	}

	bladeTex = new THREE.CanvasTexture( c );
	bladeTex.colorSpace = THREE.SRGBColorSpace;
	bladeTex.anisotropy = 4;
	return bladeTex;

}

// Клинок в плоскости YZ: от z=0 вперёд на len, кромка снизу длиннее обуха (косой кончик)
function bladeGeometry( len: number, w: number, t: number ) {

	const tip = w * 0.9;
	// контур (z, y): основание-низ, кончик-низ, кончик-верх, основание-верх
	const P = [ [ 0, - w / 2 ], [ - len, - w / 2 ], [ - len + tip, w / 2 ], [ 0, w / 2 ] ];
	const uvOf = ( z: number, y: number ) => [ - z / len, ( y + w / 2 ) / w ];
	const pos: number[] = [], nor: number[] = [], uv: number[] = [];
	type V = { p: number[]; uv: number[] };
	const tri = ( a: V, b: V, c: V, n: number[] ) => {

		for ( const v of [ a, b, c ] ) {

			pos.push( ...v.p );
			nor.push( ...n );
			uv.push( ...v.uv );

		}

	};

	// две плоские стороны
	for ( const sx of [ 1, - 1 ] ) {

		const V = P.map( ( [ z, y ] ) => ( { p: [ sx * t / 2, y, z ], uv: uvOf( z, y ) } ) );
		if ( sx > 0 ) {

			tri( V[ 0 ], V[ 1 ], V[ 2 ], [ 1, 0, 0 ] );
			tri( V[ 0 ], V[ 2 ], V[ 3 ], [ 1, 0, 0 ] );

		} else {

			tri( V[ 0 ], V[ 2 ], V[ 1 ], [ - 1, 0, 0 ] );
			tri( V[ 0 ], V[ 3 ], V[ 2 ], [ - 1, 0, 0 ] );

		}

	}

	// торцы: кромка, кончик, обух, основание
	for ( let i = 0; i < 4; i ++ ) {

		const [ z0, y0 ] = P[ i ], [ z1, y1 ] = P[ ( i + 1 ) % 4 ];
		const dz = z1 - z0, dy = y1 - y0, l = Math.hypot( dz, dy );
		const n = [ 0, dz / l, - dy / l ]; // наружу от контура
		const A = { p: [ t / 2, y0, z0 ], uv: uvOf( z0, y0 ) }, B = { p: [ t / 2, y1, z1 ], uv: uvOf( z1, y1 ) };
		const C = { p: [ - t / 2, y1, z1 ], uv: uvOf( z1, y1 ) }, D = { p: [ - t / 2, y0, z0 ], uv: uvOf( z0, y0 ) };
		tri( A, C, B, n );
		tri( A, D, C, n );

	}

	const g = new THREE.BufferGeometry();
	g.setAttribute( 'position', new THREE.Float32BufferAttribute( pos, 3 ) );
	g.setAttribute( 'normal', new THREE.Float32BufferAttribute( nor, 3 ) );
	g.setAttribute( 'uv', new THREE.Float32BufferAttribute( uv, 2 ) );
	return g;

}

function tube( points: [ number, number, number ][], r: number, mat: THREE.Material ) {

	const curve = new THREE.CatmullRomCurve3( points.map( ( p ) => new THREE.Vector3( ...p ) ) );
	return new THREE.Mesh( new THREE.TubeGeometry( curve, 16, r, 6, false ), mat );

}

// Плоская деталь по контуру «вид сбоку»: точки [a, b] — a вдоль клинка (вверх), b назад (к запястью);
// толщина по X. Возвращает геометрию в осях pivot рукояти Разведчика (−Z вдоль клинка, +Y назад).
const _side = new THREE.Matrix4().set( 0, 0, - 1, 0, 1, 0, 0, 0, 0, - 1, 0, 0, 0, 0, 0, 1 );
function sidePlate( outline: number[][], holes: number[][][], t: number, bevel = 0.0015 ) {

	const shape = new THREE.Shape( outline.map( ( [ a, b ] ) => new THREE.Vector2( b, a ) ) );
	for ( const h of holes ) shape.holes.push( new THREE.Path( h.map( ( [ a, b ] ) => new THREE.Vector2( b, a ) ) ) );
	const g = new THREE.ExtrudeGeometry( shape, { depth: t, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 1, curveSegments: 4 } );
	g.applyMatrix4( _side );
	g.translate( t / 2, 0, 0 );
	return g;

}

// Рукоять Разведчика: изогнутая рукоять в кулаке, над кулаком — корпус, в который снизу вставлен широкий
// клинок из отламываемых сегментов. У корпуса сзади шпора над большим пальцем, спереди — рамка с окнами
// над пальцами и колесо, от которого перед пальцами идёт длинный изогнутый рычаг (спуск).
// Снизу рукояти — колпачок со штуцером шланга к баллонам.
// Корпус с клинком наклонён на 70° вверх от линии прицела — клинок идёт по оси кулака (подобрано в шлеме).
const GRIP_TILT = 0.32; // рукоять в кулаке наклонена вперёд от «верха» контроллера
const _ax = new THREE.Vector3( 0, Math.cos( GRIP_TILT ), - Math.sin( GRIP_TILT ) ); // ось рукояти, к большому пальцу
const _fw = new THREE.Vector3( 0, - Math.sin( GRIP_TILT ), - Math.cos( GRIP_TILT ) ); // от рукояти к костяшкам
const GRIP_C = new THREE.Vector3( 0, - 0.004, 0.006 ); // центр кулака на рукояти
const BLADE = { len: 0.85, w: 0.065, t: 0.004, a0: 0.082, b: 0.01 };
const BLADE_TILT = 70; // градусы от линии прицела

export function makeOdmHandle() {

	const g = new THREE.Group();
	const at = ( t: number, f = 0 ) => GRIP_C.clone().addScaledVector( _ax, t ).addScaledVector( _fw, f );
	const BODY = lam( 0x6b7079 ), DARKM = lam( 0x2c2e33 ), WOOD = lam( 0x4a3122 ), CAP = lam( 0x8d939b );

	// изогнутая рукоять: низ уходит чуть назад
	const grip = tube( [ at( 0.062, - 0.002 ), at( 0.02, 0.003 ), at( - 0.025, 0.002 ), at( - 0.066, - 0.01 ) ].map( ( v ) => v.toArray() ), 0.0175, WOOD );
	grip.scale.x = 0.8;
	g.add( grip );
	// колпачок и штуцер шланга
	const cap = new THREE.Mesh( new RoundedBoxGeometry( 0.026, 0.024, 0.036, 2, 0.004 ), CAP );
	cap.rotation.x = - GRIP_TILT;
	cap.position.copy( at( - 0.074, - 0.012 ) );
	g.add( cap );
	const pin = new THREE.Mesh( new THREE.CylinderGeometry( 0.004, 0.004, 0.018, 8 ), DARKM );
	pin.rotation.x = - GRIP_TILT;
	pin.position.copy( at( - 0.093, - 0.012 ) );
	g.add( pin );
	const p0 = at( - 0.1, - 0.012 );
	g.add( tube( [ [ p0.x, p0.y, p0.z ], [ 0, p0.y - 0.04, p0.z + 0.03 ], [ 0.01, - 0.15, 0.09 ], [ 0.02, - 0.22, 0.11 ] ], 0.006, lam( 0x1a1a1c ) ) );

	// корпус и клинок: локально −Z — вдоль клинка, −Y — вперёд (к пальцам и кромке)
	const pivot = new THREE.Group();
	pivot.position.copy( at( 0.058 ) );
	pivot.rotation.x = THREE.MathUtils.degToRad( BLADE_TILT );
	g.add( pivot );
	const P = ( a: number, b: number ) => new THREE.Vector3( 0, b, - a ); // точка «вид сбоку» в осях pivot

	// корпус: верх под клинок, сзади шпора над большим пальцем, спереди рамка с двумя окнами
	const body = new THREE.Mesh( sidePlate( [
		[ 0.074, - 0.024 ], [ 0.074, 0.044 ], [ 0.045, 0.046 ], [ 0.032, 0.068 ], [ 0.02, 0.03 ],
		[ 0.0, 0.026 ], [ - 0.012, 0.004 ], [ - 0.012, - 0.036 ], [ 0.064, - 0.036 ],
	], [
		[ [ 0.002, - 0.029 ], [ 0.002, - 0.004 ], [ 0.024, - 0.004 ], [ 0.024, - 0.029 ] ],
		[ [ 0.032, - 0.029 ], [ 0.032, - 0.004 ], [ 0.05, - 0.004 ], [ 0.05, - 0.029 ] ],
	], 0.026 ), BODY );
	pivot.add( body );
	// гнездо клинка сверху корпуса
	pivot.add( mesh( new THREE.BoxGeometry( 0.02, 0.07, 0.012 ), DARKM, 0, BLADE.b, - 0.079 ) );
	// по бокам: продольная прорезь и винты
	for ( const sx of [ - 1, 1 ] ) {

		pivot.add( mesh( new RoundedBoxGeometry( 0.003, 0.032, 0.008, 1, 0.0015 ), DARKM, sx * 0.0145, 0.008, - 0.058 ) );
		for ( const [ a, b ] of [ [ 0.066, 0.03 ], [ 0.066, - 0.012 ], [ 0.012, 0.014 ] ] ) {

			const screw = new THREE.Mesh( new THREE.CylinderGeometry( 0.0035, 0.0035, 0.003, 8 ).rotateZ( Math.PI / 2 ), DARKM );
			screw.position.copy( P( a, b ) ).setX( sx * 0.0145 );
			pivot.add( screw );

		}

	}

	// колесо спереди сверху и рычаг-спуск перед пальцами (низ чуть отогнут)
	pivot.add( mesh( new THREE.BoxGeometry( 0.012, 0.026, 0.012 ), BODY, 0, - 0.046, - 0.062 ) );
	const hub = new THREE.Mesh( new THREE.CylinderGeometry( 0.012, 0.012, 0.022, 14 ).rotateZ( Math.PI / 2 ), BODY );
	hub.position.copy( P( 0.064, - 0.062 ) );
	pivot.add( hub );
	const hubCore = new THREE.Mesh( new THREE.CylinderGeometry( 0.006, 0.006, 0.024, 10 ).rotateZ( Math.PI / 2 ), DARKM );
	hubCore.position.copy( hub.position );
	pivot.add( hubCore );
	const lever = tube( [ [ 0.06, - 0.066 ], [ 0.035, - 0.061 ], [ 0.0, - 0.058 ], [ - 0.03, - 0.059 ], [ - 0.06, - 0.063 ], [ - 0.075, - 0.074 ] ].map( ( [ a, b ] ) => P( a, b ).toArray() ), 0.0045, BODY );
	lever.scale.x = 1.5;
	pivot.add( lever );

	// широкий клинок
	const blade = new THREE.Mesh( bladeGeometry( BLADE.len, BLADE.w, BLADE.t ), new THREE.MeshPhongMaterial( {
		map: makeBladeTexture(), specular: 0x9aa4ae, shininess: 90,
	} ) );
	blade.position.set( 0, BLADE.b, - BLADE.a0 );
	pivot.add( blade );
	const muzzle = new THREE.Object3D();
	muzzle.position.copy( blade.position );
	pivot.add( muzzle );

	return { group: g, muzzle, pivot, blade };

}

// Гаджет в руке: группа и точка, откуда вылетает трос
export interface Gadget { group: THREE.Group; muzzle: THREE.Object3D }

// Крюкомёт: рукоять в кулаке, ствол вдоль прицела, «кошка» на конце
export function makeGrappleGun(): Gadget {

	const g = new THREE.Group();
	const grip = mesh( new THREE.BoxGeometry( 0.03, 0.11, 0.04 ), GUN, 0, - 0.01, 0.005 );
	grip.rotation.x = 0.3;
	g.add( grip );
	g.add( mesh( new THREE.BoxGeometry( 0.036, 0.045, 0.2 ), GUN, 0, 0.045, - 0.06 ) );
	g.add( mesh( new THREE.CylinderGeometry( 0.012, 0.012, 0.06, 8 ).rotateX( Math.PI / 2 ), DARK, 0, 0.045, - 0.18 ) );
	const claw = new THREE.Group();
	claw.position.set( 0, 0.045, - 0.215 );
	for ( let k = 0; k < 3; k ++ ) {

		const prong = mesh( new THREE.BoxGeometry( 0.006, 0.03, 0.006 ), lam( 0x6a6a72 ), 0, 0.012, 0 );
		const arm = new THREE.Group();
		arm.rotation.z = ( k / 3 ) * Math.PI * 2;
		arm.rotation.x = - 0.6;
		arm.add( prong );
		claw.add( arm );

	}

	g.add( claw );
	g.add( mesh( new THREE.BoxGeometry( 0.012, 0.03, 0.03 ), lam( 0x55555c ), 0, 0.012, - 0.03 ) ); // спуск
	const muzzle = new THREE.Object3D();
	muzzle.position.set( 0, 0.045, - 0.22 );
	g.add( muzzle );
	return { group: g, muzzle };

}

// Веб-шутер на запястье: паутина летит из-под ладони
export function makeWebShooter(): Gadget {

	const g = new THREE.Group();
	g.add( mesh( new THREE.CylinderGeometry( 0.014, 0.014, 0.014, 12 ).rotateZ( Math.PI / 2 ), STEEL, - 0.03, - 0.01, 0.06 ) );
	const muzzle = new THREE.Object3D();
	muzzle.position.set( - 0.035, - 0.015, 0.02 );
	g.add( muzzle );
	return { group: g, muzzle };

}

export function makeFlightGlow(): Gadget {

	const g = new THREE.Group();
	g.add( mesh( new THREE.IcosahedronGeometry( 0.06, 2 ), new THREE.MeshBasicMaterial( { color: 0x7fdcff, transparent: true, opacity: 0.18, depthWrite: false } ) ) );
	return { group: g, muzzle: g };

}
