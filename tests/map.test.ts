import { test } from 'bun:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as THREE from 'three';
import { CollisionWorld } from '../src/physics/collision.ts';
import { Simulation } from '../src/physics/sim.ts';
import { BUILTIN_HEROES } from '../src/builtin/index.ts';
import { makeInput, makeEdgeState, updateEdges } from '../src/physics/input.ts';
import { buildBuildingGeometry } from '../src/world/buildings.ts';
import { prepareOsmBuildings, osmHeightField, readPackageData } from '../src/world/osmWorld.ts';
import { openFlymap } from '../src/world/flymap/package.ts';

// Настоящие карты из папки maps/ (собираются scripts/build-osm-map.ts): каждая открывается,
// геометрия без NaN, на старте стоим (на крыше или на земле), с крыши есть за что цепляться.
const DIR = new URL( '../maps/', import.meta.url );
const files = fs.existsSync( DIR ) ? fs.readdirSync( DIR ).filter( ( f ) => f.endsWith( '.flymap' ) ).sort() : [];
if ( ! files.length ) test.skip( 'карты из maps/ (их нет — собери: bun run map --name … --lat … --lon …)', () => {} );

for ( const file of files ) test( `карта ${file}: геометрия собирается, без NaN, на старте стоим`, async () => {

	const pkg = await openFlymap( await fs.openAsBlob( new URL( file, DIR ) ) );
	const data = await readPackageData( pkg );
	const hf = osmHeightField( data );
	const blds = prepareOsmBuildings( data, hf );
	const geo = buildBuildingGeometry( blds );
	const pos = geo.collision.attributes.position.array;
	for ( let i = 0; i < pos.length; i ++ ) assert.ok( Number.isFinite( pos[ i ] ), 'нет NaN в геометрии' );
	for ( let i = 0; i < hf.data.length; i ++ ) assert.ok( Number.isFinite( hf.data[ i ] ), 'нет NaN в рельефе' );

	const world = new CollisionWorld();
	if ( pos.length ) world.addStaticGeometry( geo.collision );
	world.ground = hf;

	const sb = data.spawn.building >= 0 ? blds[ data.spawn.building ] : null;
	if ( data.spawn.building >= 0 ) assert.ok( sb, 'здание старта есть в слое buildings' );
	const top = sb ? sb.top : hf.at( data.spawn.x, data.spawn.z );
	const sim = new Simulation( world, undefined, BUILTIN_HEROES );
	sim.setSpawn( new THREE.Vector3( data.spawn.x, top + 0.05, data.spawn.z ) );
	sim.respawn();
	const input = makeInput(), edges = makeEdgeState();
	for ( let i = 0; i < 72 * 3; i ++ ) {

		updateEdges( input, edges );
		sim.step( input, 1 / 72 );

	}

	const feet = sim.player.pos.y - 0.9;
	assert.ok( Math.abs( feet - top ) < 0.15, `стоим на старте: ступни ${feet.toFixed( 2 )}, опора ${top.toFixed( 2 )}` );

	// в городе с крыши есть за что зацепиться гарпуном: лучи по кругу находят здания
	if ( sb && blds.length >= 100 ) {

		let hits = 0;
		for ( let i = 0; i < 24; i ++ ) {

			const a = ( i / 24 ) * Math.PI * 2;
			const d = new THREE.Vector3( Math.sin( a ), - 0.05, Math.cos( a ) ).normalize();
			if ( world.raycast( sim.player.pos, d, 90 ) ) hits ++;

		}

		assert.ok( hits >= 3, `целей для гарпуна вокруг: ${hits}/24` );

	}

} );
