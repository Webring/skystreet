// Просмотр моделей без шлема (для tools/models-shot.ts): /tools/models.html?view=сцена
//   odm, odm-bare, odm-fp — рукоять Разведчика сбоку в руке / крупно без руки / от первого лица
//   holster      — пояс Ночного стража с крюкомётом в кобуре
//   plane, plane-side — кабина самолёта с места пилота / сбоку
//   car          — руль машины
import * as THREE from 'three';
import { HandModel } from '../src/render/handModel.ts';
import { BUILTIN_HEROES } from '../src/builtin/index.ts';
import { Belt } from '../src/render/belt.ts';
import { buildPlane } from '../src/vehicles/planeModel.ts';

declare global {
	interface Window { __ready?: boolean } // кадр готов — можно снимать
}

const renderer = new THREE.WebGLRenderer( { antialias: true } );
renderer.setPixelRatio( 1 );
renderer.setSize( innerWidth, innerHeight );
document.body.appendChild( renderer.domElement );
const scene = new THREE.Scene();
scene.background = new THREE.Color( 0x9fb4c8 );
scene.add( new THREE.HemisphereLight( 0xdde8ff, 0x55504a, 1.6 ) );
const sun = new THREE.DirectionalLight( 0xffffff, 1.6 );
sun.position.set( 2, 4, 3 );
scene.add( sun );
const camera = new THREE.PerspectiveCamera( 60, innerWidth / innerHeight, 0.01, 200 );
const params = new URLSearchParams( location.search );
const view = params.get( 'view' ) || location.hash.slice( 1 ) || 'odm';

function hand( side: number, mode: string ) {

	const h = new HandModel( side );
	h.root.visible = true;
	h.setLook( BUILTIN_HEROES.find( ( b ) => b.id === mode )!.look );
	h.update( 1, { trigger: 0, grip: 1, indexTouch: true, thumbTouch: true } );
	scene.add( h.root );
	return h;

}

if ( view === 'odm' || view === 'odm-bare' ) {

	const h = hand( 1, 'odm' );
	if ( view === 'odm-bare' ) {

		// рукоять крупно, без перчатки
		h.pose.visible = false;
		camera.position.set( 0.42, 0.06, - 0.02 );
		camera.lookAt( 0, 0.05, - 0.03 );

	} else {

		camera.position.set( 0.75, 0.25, 0.1 );
		camera.lookAt( 0, 0.25, - 0.15 );

	}

} else if ( view === 'odm-fp' ) {

	// контроллеры перед грудью, луч чуть вниз — как держишь в шлеме
	for ( const s of [ 0, 1 ] ) {

		const h = hand( s, 'odm' );
		h.root.position.set( s ? 0.2 : - 0.2, - 0.35, - 0.35 );
		h.root.rotation.set( - 0.35, s ? - 0.15 : 0.15, 0, 'YXZ' );

	}

	camera.position.set( 0, 0, 0 );
	camera.lookAt( 0, - 0.12, - 1 );

} else if ( view === 'holster' ) {

	const belt = new Belt();
	belt.update( 1, new THREE.Vector3( 0, 1.6, 0 ), 0, 'bat', true, false );
	scene.add( belt.group );
	// справа сбоку, на уровне бедра
	camera.position.set( 0.6, 0.95, - 0.4 );
	camera.lookAt( 0.19, 0.78, 0.02 );

} else if ( view.startsWith( 'plane' ) ) {

	const p = buildPlane();
	scene.add( p.group );
	for ( const c of p.controls ) c.update?.( 0.016, 0 );
	p.group.updateMatrixWorld( true );
	const eye = p.seatEye.clone();
	if ( view === 'plane' ) {

		camera.position.copy( eye ).add( new THREE.Vector3( 0, 0, - 0.08 ) );
		camera.lookAt( eye.x + 0.15, eye.y - 0.42, eye.z - 1 );
		camera.fov = 90;

	} else {

		camera.position.set( eye.x + 0.75, eye.y - 0.05, eye.z - 0.3 );
		camera.lookAt( eye.x, eye.y - 0.4, eye.z - 0.45 );

	}

	camera.updateProjectionMatrix();

}

renderer.render( scene, camera );
window.__ready = true;
