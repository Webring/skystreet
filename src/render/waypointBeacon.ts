import * as THREE from 'three';

// 3D-маяк цели (вертикальный столб света + пульсирующее кольцо на поверхности/крыше)
export class WaypointBeacon {

	group: THREE.Group;
	private outerBeam: THREE.Mesh<THREE.CylinderGeometry, THREE.MeshBasicMaterial>;
	private innerBeam: THREE.Mesh<THREE.CylinderGeometry, THREE.MeshBasicMaterial>;
	private baseRing: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;
	private pulseRing: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;
	private time = 0;

	constructor() {

		this.group = new THREE.Group();
		this.group.visible = false;

		const height = 520;
		const outerGeo = new THREE.CylinderGeometry( 1.1, 1.8, height, 20, 1, true );
		outerGeo.translate( 0, height * 0.5, 0 );
		const outerMat = new THREE.MeshBasicMaterial( {
			color: 0xffb59a,
			transparent: true,
			opacity: 0.22,
			blending: THREE.AdditiveBlending,
			side: THREE.DoubleSide,
			depthWrite: false,
			fog: false,
		} );
		this.outerBeam = new THREE.Mesh( outerGeo, outerMat );
		this.outerBeam.renderOrder = 6;
		this.outerBeam.frustumCulled = false;

		const innerGeo = new THREE.CylinderGeometry( 0.28, 0.36, height, 12, 1, true );
		innerGeo.translate( 0, height * 0.5, 0 );
		const innerMat = new THREE.MeshBasicMaterial( {
			color: 0xffdbcf,
			transparent: true,
			opacity: 0.42,
			blending: THREE.AdditiveBlending,
			side: THREE.DoubleSide,
			depthWrite: false,
			fog: false,
		} );
		this.innerBeam = new THREE.Mesh( innerGeo, innerMat );
		this.innerBeam.renderOrder = 6;
		this.innerBeam.frustumCulled = false;

		const baseGeo = new THREE.RingGeometry( 1.4, 2.2, 36 );
		baseGeo.rotateX( - Math.PI / 2 );
		const baseMat = new THREE.MeshBasicMaterial( {
			color: 0xffb59a,
			transparent: true,
			opacity: 0.78,
			side: THREE.DoubleSide,
			depthWrite: false,
			fog: false,
		} );
		this.baseRing = new THREE.Mesh( baseGeo, baseMat );
		this.baseRing.position.y = 0.14;
		this.baseRing.renderOrder = 6;

		const pulseGeo = new THREE.RingGeometry( 2.3, 2.9, 36 );
		pulseGeo.rotateX( - Math.PI / 2 );
		const pulseMat = new THREE.MeshBasicMaterial( {
			color: 0xffb59a,
			transparent: true,
			opacity: 0.55,
			side: THREE.DoubleSide,
			depthWrite: false,
			fog: false,
		} );
		this.pulseRing = new THREE.Mesh( pulseGeo, pulseMat );
		this.pulseRing.position.y = 0.16;
		this.pulseRing.renderOrder = 6;

		this.group.add( this.outerBeam, this.innerBeam, this.baseRing, this.pulseRing );

	}

	update( dt: number, waypoint: { x: number; z: number } | null, playerPos: THREE.Vector3, surfaceY: number ) {

		if ( ! waypoint ) {

			this.group.visible = false;
			return;

		}

		this.group.visible = true;
		this.group.position.set( waypoint.x, surfaceY, waypoint.z );
		this.time += dt;

		const phase = ( this.time * 0.75 ) % 1;
		const s = 1 + phase * 0.65;
		this.pulseRing.scale.set( s, 1, s );
		this.pulseRing.material.opacity = 0.58 * ( 1 - phase );

		const dist = Math.hypot( playerPos.x - waypoint.x, playerPos.z - waypoint.z );
		const nearFade = Math.min( 1, Math.max( 0.45, dist / 35 ) );
		const shimmer = 0.88 + 0.12 * Math.sin( this.time * 3.2 );
		this.outerBeam.material.opacity = 0.22 * nearFade * shimmer;
		this.innerBeam.material.opacity = 0.42 * nearFade * shimmer;

	}

	dispose() {

		this.outerBeam.geometry.dispose();
		this.outerBeam.material.dispose();
		this.innerBeam.geometry.dispose();
		this.innerBeam.material.dispose();
		this.baseRing.geometry.dispose();
		this.baseRing.material.dispose();
		this.pulseRing.geometry.dispose();
		this.pulseRing.material.dispose();

	}

}
