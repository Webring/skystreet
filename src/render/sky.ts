import * as THREE from 'three';

// Градиентное небо + солнце. Цвет горизонта совпадает с туманом.
export function createSky( { top = 0x3f7fd0, horizon = 0xc8dcef, bottom = 0x9fb3c2, sunDir = new THREE.Vector3( 0.4, 0.55, - 0.6 ) } = {} ) {

	const geo = new THREE.SphereGeometry( 6000, 32, 16 );
	const mat = new THREE.ShaderMaterial( {
		side: THREE.BackSide,
		depthWrite: false,
		fog: false,
		uniforms: {
			top: { value: new THREE.Color( top ) },
			horizon: { value: new THREE.Color( horizon ) },
			bottom: { value: new THREE.Color( bottom ) },
			sunDir: { value: sunDir.clone().normalize() },
		},
		vertexShader: /* glsl */`
			varying vec3 vDir;
			void main() {
				vDir = normalize( position );
				vec4 p = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
				gl_Position = p.xyww;
			}`,
		fragmentShader: /* glsl */`
			uniform vec3 top; uniform vec3 horizon; uniform vec3 bottom; uniform vec3 sunDir;
			varying vec3 vDir;
			void main() {
				float h = vDir.y;
				vec3 c = h > 0.0 ? mix( horizon, top, pow( clamp( h, 0.0, 1.0 ), 0.55 ) ) : mix( horizon, bottom, clamp( -h * 4.0, 0.0, 1.0 ) );
				float s = max( dot( vDir, sunDir ), 0.0 );
				c += vec3( 1.0, 0.9, 0.7 ) * ( pow( s, 900.0 ) * 3.0 + pow( s, 12.0 ) * 0.25 );
				gl_FragColor = vec4( c, 1.0 );
				#include <colorspace_fragment>
			}`,
	} );
	const sky = new THREE.Mesh( geo, mat );
	sky.frustumCulled = false;
	sky.renderOrder = - 1;
	sky.name = 'sky';
	return sky;

}
