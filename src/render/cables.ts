import * as THREE from 'three';

const _dir = new THREE.Vector3();
const _up = new THREE.Vector3( 0, 1, 0 );

// Трос как тонкий цилиндр между двумя точками + «наконечник».
export class Cable {

	line: THREE.Mesh<THREE.CylinderGeometry, THREE.MeshBasicMaterial>;
	tip: THREE.Mesh<THREE.OctahedronGeometry, THREE.MeshBasicMaterial>;
	group: THREE.Group;

	constructor( { color = 0x333333, radius = 0.015, tipColor = 0x999999, tipSize = 0.07 } = {} ) {

		const geo = new THREE.CylinderGeometry( radius, radius, 1, 6, 1, true );
		geo.translate( 0, 0.5, 0 );
		this.line = new THREE.Mesh( geo, new THREE.MeshBasicMaterial( { color } ) );
		this.line.frustumCulled = false;
		this.tip = new THREE.Mesh( new THREE.OctahedronGeometry( tipSize, 0 ), new THREE.MeshBasicMaterial( { color: tipColor } ) );
		this.group = new THREE.Group();
		this.group.add( this.line, this.tip );
		this.group.visible = false;

	}

	setStyle( { color, tipColor, radius }: { color?: THREE.ColorRepresentation; tipColor?: THREE.ColorRepresentation; radius?: number } ) {

		if ( color !== undefined ) this.line.material.color.set( color );
		if ( tipColor !== undefined ) this.tip.material.color.set( tipColor );
		if ( radius !== undefined ) this.line.scale.x = this.line.scale.z = radius / 0.015;

	}

	// visible = false — спрятать (from и to тогда не нужны)
	update( from: THREE.Vector3 | null, to: THREE.Vector3 | null, visible = true ) {

		this.group.visible = visible;
		if ( ! visible ) return;
		_dir.subVectors( to!, from! );
		const len = _dir.length();
		if ( len < 1e-4 ) {

			this.group.visible = false;
			return;

		}

		this.line.position.copy( from! );
		this.line.quaternion.setFromUnitVectors( _up, _dir.divideScalar( len ) );
		this.line.scale.y = len;
		this.tip.position.copy( to! );

	}

}
