import * as THREE from 'three';

const COLS = 18, ROWS = 10;
const _f = new THREE.Vector3();
const _r = new THREE.Vector3();
const _up = new THREE.Vector3( 0, 1, 0 );
const _back = new THREE.Vector3();
const _neck = new THREE.Vector3();
const _p = new THREE.Vector3();
const _q = new THREE.Vector3();
const top = Array.from( { length: COLS + 1 }, () => new THREE.Vector3() );
const bottom = Array.from( { length: COLS + 1 }, () => new THREE.Vector3() );
const ctrlTop = Array.from( { length: 5 }, () => new THREE.Vector3() );
const ctrlBot = Array.from( { length: 5 }, () => new THREE.Vector3() );
const curveTop = new THREE.CatmullRomCurve3( ctrlTop, false, 'centripetal' );
const curveBot = new THREE.CatmullRomCurve3( ctrlBot, false, 'centripetal' );

// Плащ при планировании: перепонка от рук через плечи до щиколоток, как у вингсьюта.
// Видно краем глаза, когда разводишь руки. Ткань полощется от скорости.
export class Cape {

	pos: Float32Array;
	geo: THREE.BufferGeometry;
	mesh: THREE.Group;
	deploy: number;
	time: number;

	constructor() {

		const n = ( COLS + 1 ) * ( ROWS + 1 );
		const geo = new THREE.BufferGeometry();
		this.pos = new Float32Array( n * 3 );
		geo.setAttribute( 'position', new THREE.BufferAttribute( this.pos, 3 ).setUsage( THREE.DynamicDrawUsage ) );
		const uv = new Float32Array( n * 2 );
		const idx: number[] = [];
		for ( let j = 0; j <= ROWS; j ++ ) for ( let i = 0; i <= COLS; i ++ ) {

			const k = j * ( COLS + 1 ) + i;
			uv[ k * 2 ] = i / COLS;
			uv[ k * 2 + 1 ] = 1 - j / ROWS;
			if ( i < COLS && j < ROWS ) {

				const a = k, b = k + 1, c = k + COLS + 1, d = c + 1;
				idx.push( a, c, b, b, c, d );

			}

		}

		geo.setAttribute( 'uv', new THREE.BufferAttribute( uv, 2 ) );
		geo.setIndex( idx );
		this.geo = geo;
		// снаружи — тёмный, изнутри — светлее подкладка (её и видно, когда разводишь руки)
		this.mesh = new THREE.Group();
		const outer = new THREE.Mesh( geo, new THREE.MeshLambertMaterial( { color: 0x24242c, side: THREE.FrontSide } ) );
		const inner = new THREE.Mesh( geo, new THREE.MeshLambertMaterial( { color: 0x4a5266, side: THREE.BackSide } ) );
		outer.frustumCulled = inner.frustumCulled = false;
		this.mesh.add( outer, inner );
		this.mesh.visible = false;
		this.deploy = 0;
		this.time = 0;

	}

	// hands: [левая, правая] в мировых координатах
	update( dt: number, { open, headPos, yaw, hands, vel }: { open: boolean; headPos: THREE.Vector3; yaw: number; hands: THREE.Vector3[]; vel: THREE.Vector3 } ) {

		this.deploy += ( ( open ? 1 : 0 ) - this.deploy ) * ( 1 - Math.exp( - dt * ( open ? 9 : 8 ) ) );
		this.mesh.visible = this.deploy > ( open ? 0.02 : 0.15 );
		if ( ! this.mesh.visible ) return;
		this.time += dt;
		const d = this.deploy;

		_f.set( - Math.sin( yaw ), 0, - Math.cos( yaw ) );
		_r.set( Math.cos( yaw ), 0, - Math.sin( yaw ) );
		const speed = vel.length();
		if ( speed > 2 ) _back.copy( vel ).multiplyScalar( - 1 / speed );
		else _back.copy( _f ).negate();

		_neck.copy( headPos ).addScaledVector( _up, - 0.24 ).addScaledVector( _f, - 0.07 );

		// Верхний край: левая рука → левое плечо → шея → правое плечо → правая рука
		for ( let s = 0; s < 2; s ++ ) {

			const sign = s === 0 ? - 1 : 1;
			// сложенный плащ — руки «у бёдер»
			_p.copy( _neck ).addScaledVector( _r, sign * 0.28 ).addScaledVector( _up, - 0.7 ).addScaledVector( _back, 0.1 );
			_q.copy( hands[ s ] );
			ctrlTop[ s === 0 ? 0 : 4 ].copy( _p ).lerp( _q, d );
			ctrlTop[ s === 0 ? 1 : 3 ].copy( _neck ).addScaledVector( _r, sign * 0.19 ).addScaledVector( _up, - 0.04 );

		}

		ctrlTop[ 2 ].copy( _neck ).addScaledVector( _f, - 0.05 );

		// Нижний край: ниже щиколоток, шире плеч, сдут потоком назад
		const len = 1.55;
		const trail = 0.3 + 0.9 * d;
		for ( let k = 0; k < 5; k ++ ) {

			const t = k / 4 - 0.5; // -0.5..0.5
			ctrlBot[ k ].copy( _neck )
				.addScaledVector( _up, - len * ( 1 - 0.35 * d ) )
				.addScaledVector( _r, t * ( 0.7 + 0.8 * d ) )
				.addScaledVector( _back, trail * ( 0.6 + 0.4 * ( 1 - Math.abs( t ) * 2 ) ) );

		}

		for ( let i = 0; i <= COLS; i ++ ) {

			curveTop.getPoint( i / COLS, top[ i ] );
			curveBot.getPoint( i / COLS, bottom[ i ] );

		}

		// Поверхность: от верхнего края к нижнему, с «пузом» под потоком и рябью
		const flutter = Math.min( 1, speed / 25 ) * 0.05 + 0.01;
		const pos = this.pos;
		for ( let j = 0; j <= ROWS; j ++ ) {

			const v = j / ROWS;
			for ( let i = 0; i <= COLS; i ++ ) {

				const u = i / COLS;
				// фестоны по нижнему краю: между «зубцами» ткань подрезана
				const scallop = j >= ROWS - 1 ? ( 1 - Math.abs( Math.sin( Math.PI * u * 5 ) ) ) * 0.16 * ( j === ROWS ? 1 : 0.35 ) : 0;
				_p.copy( top[ i ] ).lerp( bottom[ i ], v * ( 1 - scallop ) );
				const belly = Math.sin( Math.PI * u ) * Math.sin( Math.PI * v ) * 0.16 * d;
				const wave = Math.sin( this.time * 13 + v * 7 + u * 4 ) * flutter * v;
				_p.addScaledVector( _up, belly + wave ).addScaledVector( _back, belly * 0.3 );
				const k = ( j * ( COLS + 1 ) + i ) * 3;
				pos[ k ] = _p.x;
				pos[ k + 1 ] = _p.y;
				pos[ k + 2 ] = _p.z;

			}

		}

		this.geo.attributes.position.needsUpdate = true;
		this.geo.computeVertexNormals();

	}

}
