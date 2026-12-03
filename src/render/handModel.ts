import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { makeOdmHandle, makeGrappleGun, makeWebShooter, makeFlightGlow, type Gadget } from './gadgets.ts';
import type { Hand } from '../physics/input.ts';

// Руки-перчатки с гнущимися пальцами и экраном на запястье.
// Модель — правая рука в своей системе H: тыльная сторона +Y, пальцы вдоль -Z, большой палец к -X.
// Левая — зеркальная копия. Ориентацию берём из луча контроллера (target ray: -Z вперёд, +Y вверх),
// положение — из grip (центр кулака). Все подгоночные константы — в POSE.

export const POSE = {
	tilt: - 0.32, // рад: кисть чуть опущена относительно луча
	offset: new THREE.Vector3( 0.03, - 0.005, 0.035 ), // центр ладони от центра кулака (оси луча, правая рука)
};

const FINGERS = [
	{ x: - 0.028, z: - 0.046, len: [ 0.044, 0.027, 0.022 ], r: 0.0092 }, // указательный
	{ x: - 0.0095, z: - 0.049, len: [ 0.048, 0.03, 0.023 ], r: 0.0095 }, // средний
	{ x: 0.0095, z: - 0.047, len: [ 0.045, 0.028, 0.022 ], r: 0.009 }, // безымянный
	{ x: 0.027, z: - 0.042, len: [ 0.036, 0.022, 0.019 ], r: 0.0082 }, // мизинец
];
const CURL = [ 1.3, 1.6, 1.1 ]; // углы суставов при сжатом кулаке, рад

export type GadgetName = 'odm' | 'bat' | 'spider' | 'flight';

export interface HandLook {
	glove: number;
	cuff: number;
	gadget: GadgetName | null;
}

export const VEHICLE_LOOK: HandLook = { glove: 0x2d3138, cuff: 0x6d737b, gadget: null };

const GRIPPED: Record<GadgetName, boolean> = { odm: true, bat: true, spider: false, flight: false };
export const GADGETS = Object.keys( GRIPPED ) as GadgetName[];

function segment( len: number, r: number, mat: THREE.Material ) {

	const g = new THREE.CapsuleGeometry( r, Math.max( 0.002, len - r * 1.4 ), 3, 8 );
	g.rotateX( Math.PI / 2 );
	g.translate( 0, 0, - len / 2 );
	return new THREE.Mesh( g, mat );

}

function lambert( color: number, extra = {} ) {

	return new THREE.MeshLambertMaterial( { color, ...extra } );

}

export class HandModel {

	side: number;
	root: THREE.Group;
	pose: THREE.Group;
	gloveMat: THREE.MeshLambertMaterial;
	cuffMat: THREE.MeshLambertMaterial;
	fingers: THREE.Group[][];
	tip: THREE.Object3D;
	thumbBase: THREE.Group;
	thumb: THREE.Group[];
	ledMat: THREE.MeshBasicMaterial;
	screenMount: THREE.Group;
	gadgets: { odm: ReturnType<typeof makeOdmHandle>; bat: Gadget; spider: Gadget; flight: Gadget };
	gunHeld: boolean;
	curl: number[];
	thumbUp: number;
	gadget: GadgetName | null;
	holdMin: number;

	constructor( side: number ) {

		this.side = side; // 0 левая, 1 правая
		this.root = new THREE.Group();
		if ( side === 0 ) this.root.scale.x = - 1;
		this.pose = new THREE.Group();
		this.pose.quaternion.setFromAxisAngle( new THREE.Vector3( 1, 0, 0 ), POSE.tilt )
			.multiply( new THREE.Quaternion().setFromAxisAngle( new THREE.Vector3( 0, 0, 1 ), - Math.PI / 2 ) );
		this.pose.position.copy( POSE.offset );
		this.root.add( this.pose );
		this.root.visible = false;

		this.gloveMat = lambert( VEHICLE_LOOK.glove );
		this.cuffMat = lambert( VEHICLE_LOOK.cuff );

		const palm = new THREE.Mesh( new RoundedBoxGeometry( 0.086, 0.03, 0.095, 2, 0.012 ), this.gloveMat );
		this.pose.add( palm );

		// Пальцы: три фаланги на суставах
		this.fingers = FINGERS.map( ( f ) => {

			const joints: THREE.Group[] = [];
			let parent: THREE.Group = this.pose;
			let z = f.z;
			f.len.forEach( ( len, k ) => {

				const j = new THREE.Group();
				j.position.set( k === 0 ? f.x : 0, k === 0 ? 0.002 : 0, z );
				j.add( segment( len, f.r * ( 1 - k * 0.08 ), this.gloveMat ) );
				parent.add( j );
				joints.push( j );
				parent = j;
				z = - len;

			} );
			return joints;

		} );

		// Кончик указательного — им нажимаем кнопки на запястье
		this.tip = new THREE.Object3D();
		this.tip.position.z = - FINGERS[ 0 ].len[ 2 ];
		this.fingers[ 0 ][ 2 ].add( this.tip );

		// Большой палец
		this.thumbBase = new THREE.Group();
		this.thumbBase.position.set( - 0.036, - 0.008, 0.0 );
		this.pose.add( this.thumbBase );
		const t1 = new THREE.Group(), t2 = new THREE.Group();
		this.thumbBase.add( segment( 0.04, 0.0108, this.gloveMat ) );
		t1.position.z = - 0.04;
		this.thumbBase.add( t1 );
		t1.add( segment( 0.03, 0.0102, this.gloveMat ) );
		t2.position.z = - 0.03;
		t1.add( t2 );
		t2.add( segment( 0.024, 0.0095, this.gloveMat ) );
		this.thumb = [ t1, t2 ];

		// Манжета на запястье
		const cuffGeo = new THREE.CylinderGeometry( 0.038, 0.042, 0.065, 16 );
		cuffGeo.rotateX( Math.PI / 2 );
		cuffGeo.scale( 1, 0.72, 1 );
		const cuff = new THREE.Mesh( cuffGeo, this.cuffMat );
		cuff.position.set( 0, - 0.002, 0.082 );
		this.pose.add( cuff );

		// Индикатор на манжете: светодиодная полоска (на правой — «есть куда цепляться»)
		this.ledMat = new THREE.MeshBasicMaterial( { color: 0x334455 } );
		const led = new THREE.Mesh( new THREE.BoxGeometry( 0.05, 0.004, 0.012 ), this.ledMat );
		led.position.set( 0, 0.029, 0.062 );
		this.pose.add( led );

		// Точка крепления экрана на тыльной стороне запястья (смотрит из тыла, верх — к мизинцу)
		this.screenMount = new THREE.Group();
		this.screenMount.position.set( 0.0, 0.033, 0.086 );
		this.screenMount.quaternion.setFromAxisAngle( new THREE.Vector3( 0, 1, 0 ), - Math.PI / 2 )
			.multiply( new THREE.Quaternion().setFromAxisAngle( new THREE.Vector3( 1, 0, 0 ), - Math.PI / 2 ) );
		if ( side === 0 ) this.screenMount.scale.x = - 1; // отменяем зеркало, чтобы текст читался
		this.pose.add( this.screenMount );

		// Гаджеты живут в пространстве луча (не кисти): ствол строго по прицелу
		this.gadgets = { odm: makeOdmHandle(), bat: makeGrappleGun(), spider: makeWebShooter(), flight: makeFlightGlow() };
		for ( const g of Object.values( this.gadgets ) ) {

			g.group.visible = false;
			this.root.add( g.group );

		}

		this.gunHeld = false; // Ночной страж: крюкомёт в этой руке (иначе он на поясе)

		this.curl = [ 0.2, 0.2, 0.2, 0.2 ];
		this.thumbUp = 0;
		this.gadget = null;
		this.holdMin = 0;
		this.setLook( VEHICLE_LOOK );

	}

	setLook( look: HandLook ) {

		if ( look.gadget !== null && ! ( look.gadget in this.gadgets ) ) throw new Error( `нет гаджета «${look.gadget}»: есть ${Object.keys( this.gadgets ).join( ', ' )}` );
		this.gadget = look.gadget;
		this.gloveMat.color.set( look.glove );
		this.cuffMat.color.set( look.cuff );
		this.updateGadgets();

	}

	// Кончик клинка в мире (для рубки деревьев)
	bladeSegment( a: THREE.Vector3, b: THREE.Vector3 ) {

		const blade = this.gadgets.odm.blade;
		blade.updateWorldMatrix( true, false );
		a.set( 0, 0, - 0.05 ).applyMatrix4( blade.matrixWorld );
		b.set( 0, 0, - 0.85 ).applyMatrix4( blade.matrixWorld );
		return this.gadgets.odm.group.visible;

	}

	setGunHeld( v: boolean ) {

		if ( this.gunHeld === v ) return;
		this.gunHeld = v;
		this.updateGadgets();

	}

	updateGadgets() {

		for ( const [ k, g ] of Object.entries( this.gadgets ) ) g.group.visible = k === this.gadget && ( k !== 'bat' || this.gunHeld );
		// с устройством в руке пальцы не раскрываются полностью
		this.holdMin = this.gadget && GRIPPED[ this.gadget ] && this.gadgets[ this.gadget ].group.visible ? 0.5 : 0;

	}

	// Откуда вылетает трос/паутина этой руки (в мире)
	muzzleWorld( out: THREE.Vector3 ) {

		const g: Gadget | null = this.gadget ? this.gadgets[ this.gadget ] : null;
		if ( g && g.group.visible ) return g.muzzle.getWorldPosition( out );
		return this.root.getWorldPosition( out );

	}

	setIndicator( color: THREE.ColorRepresentation ) {

		this.ledMat.color.set( color );

	}

	// Поза пальцев по кнопкам: курок — указательный, хват — остальные, касание стика/кнопок — большой.
	update( dt: number, hand: Pick<Hand, 'trigger' | 'grip' | 'indexTouch' | 'thumbTouch'> ) {

		const k = 1 - Math.exp( - dt * 22 );
		const idx = Math.max( hand.trigger * 0.9, hand.indexTouch ? 0.32 : 0.1, this.holdMin );
		const rest = Math.max( 0.12 + hand.grip * 0.83, this.holdMin );
		const targets = [ idx, rest, rest, Math.min( 1, rest + 0.05 ) ];
		for ( let i = 0; i < 4; i ++ ) {

			this.curl[ i ] += ( targets[ i ] - this.curl[ i ] ) * k;
			const j = this.fingers[ i ];
			j[ 0 ].rotation.x = - CURL[ 0 ] * this.curl[ i ];
			j[ 1 ].rotation.x = - CURL[ 1 ] * this.curl[ i ];
			j[ 2 ].rotation.x = - CURL[ 2 ] * this.curl[ i ];

		}

		this.thumbUp += ( ( hand.thumbTouch ? 0 : 1 ) - this.thumbUp ) * k;
		const tu = this.thumbUp;
		this.thumbBase.rotation.set( - 0.35 + 0.2 * tu, 0.45 + 0.55 * tu, - 0.4 );
		this.thumb[ 0 ].rotation.x = - 0.25 * ( 1 - tu );
		this.thumb[ 1 ].rotation.x = - 0.3 * ( 1 - tu );

	}

}
