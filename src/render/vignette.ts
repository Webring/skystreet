import * as THREE from 'three';

// Комфорт-виньетка: затемняет периферию на скорости и при резких ускорениях — меньше укачивает.
export class Vignette {

	mat: THREE.ShaderMaterial;
	mesh: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>;
	enabled: boolean;
	value: number;

	constructor() {

		this.mat = new THREE.ShaderMaterial( {
			transparent: true,
			depthTest: false,
			depthWrite: false,
			side: THREE.BackSide,
			uniforms: { strength: { value: 0 } },
			vertexShader: /* glsl */`
				varying vec3 vDir;
				void main() {
					vDir = normalize( position );
					gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
				}`,
			fragmentShader: /* glsl */`
				uniform float strength;
				varying vec3 vDir;
				void main() {
					float ang = acos( clamp( -vDir.z, -1.0, 1.0 ) );
					float inner = mix( 1.6, 0.55, strength );
					float a = smoothstep( inner, inner + 0.35, ang ) * min( 1.0, strength * 1.4 );
					gl_FragColor = vec4( 0.0, 0.0, 0.0, a );
				}`,
		} );
		this.mesh = new THREE.Mesh( new THREE.SphereGeometry( 0.3, 24, 12 ), this.mat );
		this.mesh.renderOrder = 9;
		this.mesh.frustumCulled = false;
		this.enabled = true;
		this.value = 0;

	}

	update( dt: number, speed: number, accel: number, turning: boolean ) {

		let target = 0;
		if ( this.enabled ) target = THREE.MathUtils.clamp( ( speed - 10 ) / 50, 0, 0.6 ) + THREE.MathUtils.clamp( ( accel - 12 ) / 40, 0, 0.4 ) + ( turning ? 0.3 : 0 );
		target = Math.min( target, 0.85 );
		this.value += ( target - this.value ) * Math.min( 1, dt * ( target > this.value ? 6 : 2 ) );
		this.mat.uniforms.strength.value = this.value;
		this.mesh.visible = this.value > 0.01;

	}

}
