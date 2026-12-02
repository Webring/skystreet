import * as THREE from 'three';
import { BELT } from '../physics/bodyPose.ts';
import { makeGrappleGun } from './gadgets.ts';

const lam = ( color: number ) => new THREE.MeshLambertMaterial( { color } );

// Пояс на талии: у Разведчика — лебёдки на бёдрах и баллоны сзади, у Ночного стража — подсумки и кобура с крюкомётом.
// Поворачивается за головой с запаздыванием (как корпус).
export class Belt {

	group: THREE.Group;
	buckle: THREE.Mesh;
	odm: THREE.Group;
	bat: THREE.Group;
	holster: THREE.Group;
	holsterGun: THREE.Group;
	glow: THREE.Mesh;
	yaw: number | null;

	constructor() {

		this.group = new THREE.Group();
		this.group.visible = false;
		const strap = new THREE.Mesh( new THREE.TorusGeometry( 0.17, 0.022, 6, 32 ).rotateX( Math.PI / 2 ), lam( 0x3a3026 ) );
		strap.scale.set( 1.12, 1, 0.82 );
		this.group.add( strap );
		this.buckle = new THREE.Mesh( new THREE.BoxGeometry( 0.06, 0.045, 0.02 ), lam( 0x8a8f96 ) );
		this.buckle.position.set( 0, 0, - 0.145 );
		this.group.add( this.buckle );

		// Разведчик: лебёдки на бёдрах, баллоны сзади
		this.odm = new THREE.Group();
		for ( const s of [ - 1, 1 ] ) {

			const box = new THREE.Mesh( new THREE.BoxGeometry( 0.08, 0.13, 0.2 ), lam( 0x5d636b ) );
			box.position.set( s * BELT.launcher, - 0.04, 0.0 );
			this.odm.add( box );
			const reel = new THREE.Mesh( new THREE.CylinderGeometry( 0.045, 0.045, 0.03, 14 ).rotateZ( Math.PI / 2 ), lam( 0x9aa0a8 ) );
			reel.position.set( s * ( BELT.launcher + 0.05 ), - 0.04, 0.0 );
			this.odm.add( reel );
			const tank = new THREE.Mesh( new THREE.CylinderGeometry( 0.04, 0.04, 0.32, 12 ).rotateZ( Math.PI / 2 ), lam( 0xa8adb3 ) );
			tank.position.set( s * 0.17, - 0.02, 0.15 );
			tank.rotation.y = s * 0.5;
			this.odm.add( tank );

		}

		this.group.add( this.odm );

		// Ночной страж: подсумки и кобура
		this.bat = new THREE.Group();
		for ( let k = 0; k < 6; k ++ ) {

			const a = - 2.2 + k * 0.7;
			if ( Math.abs( a - 1.25 ) < 0.4 ) continue; // место под кобуру
			const pouch = new THREE.Mesh( new THREE.BoxGeometry( 0.05, 0.06, 0.035 ), lam( 0x2b2b30 ) );
			pouch.position.set( Math.sin( a ) * 0.19, - 0.01, - Math.cos( a ) * 0.14 );
			pouch.rotation.y = - a;
			this.bat.add( pouch );

		}

		this.holster = new THREE.Group();
		const [ hx, hy, hz ] = BELT.holster;
		this.holster.position.set( hx, hy, - hz );
		// кобура: чехол под ствол чуть ниже ремня, сверху торчит рукоять
		const sleeve = new THREE.Mesh( new THREE.BoxGeometry( 0.052, 0.165, 0.072 ), lam( 0x2a2a30 ) );
		sleeve.position.set( 0, - 0.17, - 0.01 ); // снизу из чехла видна «кошка»
		this.holster.add( sleeve );
		const loop = new THREE.Mesh( new THREE.BoxGeometry( 0.006, 0.11, 0.03 ), lam( 0x3a3026 ) ); // ремешок к поясу
		loop.position.set( 0.028, - 0.05, - 0.01 );
		this.holster.add( loop );
		this.holsterGun = makeGrappleGun().group;
		// в кобуре ствол смотрит вниз, рукоять — назад и вверх, под руку (как пистолет на бедре)
		this.holsterGun.rotation.set( - Math.PI / 2 - 0.25, 0, 0 );
		this.holsterGun.position.set( 0, - 0.06, 0 );
		this.holster.add( this.holsterGun );
		this.glow = new THREE.Mesh( new THREE.SphereGeometry( 0.06, 12, 8 ), new THREE.MeshBasicMaterial( { color: 0x7fdcff, transparent: true, opacity: 0.25, depthWrite: false } ) );
		this.glow.visible = false;
		this.holster.add( this.glow );
		this.bat.add( this.holster );
		this.group.add( this.bat );

		this.yaw = null;

	}

	// head — позиция глаз, yaw — куда смотрит голова
	update( dt: number, head: THREE.Vector3, headYaw: number, mode: string, gunInHolster: boolean, handNear: boolean ) {

		const show = mode === 'odm' || mode === 'bat';
		this.group.visible = show;
		if ( ! show ) return;
		if ( this.yaw === null ) this.yaw = headYaw;
		// корпус догоняет голову (голову можно крутить, не крутя пояс)
		let d = headYaw - this.yaw;
		d = Math.atan2( Math.sin( d ), Math.cos( d ) );
		if ( Math.abs( d ) > 0.6 ) this.yaw += d - Math.sign( d ) * 0.6;
		this.yaw += d * Math.min( 1, dt * 2 );
		const fx = - Math.sin( this.yaw ), fz = - Math.cos( this.yaw );
		this.group.position.set( head.x - fx * BELT.back, head.y - BELT.drop, head.z - fz * BELT.back );
		this.group.rotation.set( 0, this.yaw, 0 );
		this.odm.visible = mode === 'odm';
		this.bat.visible = mode === 'bat';
		this.holsterGun.visible = gunInHolster;
		this.glow.visible = gunInHolster && handNear;
		this.group.updateMatrixWorld( true );

	}

	// Откуда выходят тросы Разведчика
	launcher( side: number, out: THREE.Vector3 ) {

		return out.set( ( side === 0 ? - 1 : 1 ) * ( BELT.launcher + 0.05 ), - 0.04, 0 ).applyMatrix4( this.group.matrixWorld );

	}

}
