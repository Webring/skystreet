import { test, beforeAll, afterAll } from 'bun:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as THREE from 'three';
import { CFG } from '../src/config.ts';
import { GameAudio } from '../src/audio.ts';
import { ModManager, type ModHost } from '../src/mods/manager.ts';
import { openFlymod } from '../src/mods/package.ts';
import { packModDir } from '../scripts/lib/flymod.ts';
import { BUILTIN_MODS, BUILTIN_HEROES, BUILTIN_VEHICLES } from '../src/builtin/index.ts';
import { spawnsOf } from '../src/content/types.ts';
import { Simulation } from '../src/physics/sim.ts';
import { CollisionWorld } from '../src/physics/collision.ts';
import { HeightField } from '../src/physics/heightfield.ts';
import { makeInput, makeEdgeState, updateEdges } from '../src/physics/input.ts';
import { VehicleManager } from '../src/vehicles/manager.ts';
import type { Banner } from '../src/render/hud.ts';
import type { VRMenu } from '../src/render/vrMenu.ts';

const tmp = fs.mkdtempSync( path.join( os.tmpdir(), 'content-test-' ) );
let prevDoc: unknown;

beforeAll( () => {

	const store: Record<string | symbol, unknown> = {};
	const ctx = new Proxy( store, {
		get( t, k ) {

			if ( k in t ) return t[ k ];
			if ( k === 'measureText' ) return () => ( { width: 10 } );
			if ( k === 'createLinearGradient' || k === 'createRadialGradient' ) return () => ( { addColorStop() {} } );
			if ( k === 'getImageData' || k === 'createImageData' ) return ( ...a: number[] ) => ( { data: new Uint8ClampedArray( 4 * ( a[ 2 ] ?? a[ 0 ] ) * ( a[ 3 ] ?? a[ 1 ] ) ) } );
			return () => {};

		},
		set( t, k, v ) {

			t[ k ] = v;
			return true;

		},
	} );
	prevDoc = ( globalThis as { document?: unknown } ).document;
	( globalThis as { document: unknown } ).document = {
		createElement: ( tag: string ) => tag === 'canvas' ? { width: 0, height: 0, getContext: () => ctx } : {},
	};

} );

afterAll( () => {

	if ( prevDoc === undefined ) delete ( globalThis as { document?: unknown } ).document;
	else ( globalThis as { document: unknown } ).document = prevDoc;

} );

function makeHost( prefs = new Map<string, string>() ) {

	const banners: string[] = [];
	const host: ModHost = {
		scene: new THREE.Scene(),
		renderer: {} as THREE.WebGLRenderer,
		camera: new THREE.PerspectiveCamera(),
		menu: {} as VRMenu,
		audio: new GameAudio(),
		banner: { show: ( t: string, s = '' ) => banners.push( `${t}|${s}` ) } as unknown as Banner,
		CFG,
		getWorld: () => null,
		getSim: () => null,
		getVehicles: () => null,
		getSeated: () => null,
		getLookDirection: ( out ) => out.set( 0, 0, - 1 ),
		getGame: () => null,
		prefs: { get: ( k ) => prefs.get( k ) ?? null, set: ( k, v ) => prefs.set( k, v ) },
	};
	return { host, banners, prefs };

}

async function packMod( id: string, version: number, code: string ) {

	const dir = path.join( tmp, id );
	fs.mkdirSync( dir, { recursive: true } );
	fs.writeFileSync( path.join( dir, 'manifest.json' ), JSON.stringify( { format: 'flymod', version, id, title: id, entry: 'mod.js' } ) );
	fs.writeFileSync( path.join( dir, 'mod.js' ), code );
	const file = path.join( tmp, `${id}.flymod` );
	packModDir( dir, file );
	return openFlymod( await fs.openAsBlob( file ) );

}

function flatWorld() {

	const world = new CollisionWorld();
	world.ground = HeightField.flat( 0 );
	world.bounds = { minX: - 5000, maxX: 5000, minZ: - 5000, maxZ: 5000, maxY: 1500 };
	return world;

}

test( 'встроенные моды: герои, транспорт и скины в прежнем порядке', async () => {

	const mgr = new ModManager( makeHost().host, BUILTIN_MODS );
	await mgr.startup();
	assert.deepEqual( mgr.heroes.list().map( ( h ) => h.id ), [ 'odm', 'spider', 'flight', 'bat' ] );
	assert.deepEqual( mgr.vehicles.list().map( ( v ) => v.id ), [ 'car', 'manual', 'flycar', 'heli', 'plane', 'ufo' ] );
	assert.deepEqual( mgr.vehicles.list().flatMap( spawnsOf ).map( ( s ) => s.id ), [ 'car', 'manual', 'flycar', 'heli', 'plane', 'plane-air', 'ufo' ] );
	assert.deepEqual( mgr.skins.list().map( ( s ) => s.id ), [ 'courier', 'pilot', 'midnight', 'neon', 'rescue', 'glacier', 'dune', 'classic' ] );
	const builtin = mgr.list().filter( ( m ) => m.builtin );
	assert.equal( builtin.length, 11 );
	assert.ok( builtin.every( ( m ) => m.enabled && m.active ) );
	mgr.disposeAll();
	assert.equal( mgr.heroes.list().length, 0 );
	assert.equal( mgr.vehicles.list().length, 0 );
	assert.equal( mgr.skins.list().length, 0 );

} );

test( 'встроенный мод выключается, включается на прежнее место и помнит выбор', async () => {

	const { host, prefs } = makeHost();
	const mgr = new ModManager( host, BUILTIN_MODS );
	await mgr.startup();
	await mgr.setEnabled( 'builtin-heli', false );
	assert.ok( ! mgr.vehicles.has( 'heli' ) );
	assert.equal( prefs.get( 'builtinOff' ), '["builtin-heli"]' );
	await mgr.setEnabled( 'builtin-heli', true );
	assert.deepEqual( mgr.vehicles.list().map( ( v ) => v.id ), [ 'car', 'manual', 'flycar', 'heli', 'plane', 'ufo' ] );
	await mgr.setEnabled( 'builtin-ufo', false );
	await mgr.setEnabled( 'builtin-spider', false );
	mgr.disposeAll();

	const again = new ModManager( makeHost( prefs ).host, BUILTIN_MODS );
	await again.startup();
	assert.ok( ! again.vehicles.has( 'ufo' ) );
	assert.deepEqual( again.heroes.list().map( ( h ) => h.id ), [ 'odm', 'flight', 'bat' ] );
	assert.equal( again.list().find( ( m ) => m.id === 'builtin-ufo' )!.enabled, false );
	again.disposeAll();

} );

test( 'последний мод с героями не выключается, встроенный не удаляется', async () => {

	const mgr = new ModManager( makeHost().host, BUILTIN_MODS );
	await mgr.startup();
	for ( const id of [ 'builtin-odm', 'builtin-spider', 'builtin-flight' ] ) await mgr.setEnabled( id, false );
	assert.equal( mgr.canDisable( 'builtin-bat' ), false );
	await assert.rejects( mgr.setEnabled( 'builtin-bat', false ), /последний/ );
	assert.deepEqual( mgr.heroes.list().map( ( h ) => h.id ), [ 'bat' ] );
	await assert.rejects( mgr.uninstall( 'builtin-car' ), /встроенный/ );
	mgr.disposeAll();

} );

test( 'мод версии 2 добавляет героя и транспорт, выключение их убирает', async () => {

	const mgr = new ModManager( makeHost().host, BUILTIN_MODS );
	await mgr.startup();
	const pkg = await packMod( 'taxi-pack', 2, `
		export function activate( api ) {
			const L = api.lib;
			api.registerHero( { ...L.heroes.flight, id: 'rocket', name: 'Ракетчик', tagline: 'Тест', create: ( cfg ) => new L.modes.FlightMode( cfg ) } );
			class Taxi extends L.CarVehicle {
				screenLines() { return [ 'ТАКСИ' ]; }
			}
			api.registerVehicle( { ...L.vehicles.car, id: 'taxi', label: 'Такси', create: ( cfg ) => new Taxi( cfg ) } );
		}
	` );
	assert.equal( await mgr.activatePackage( pkg ), true );
	assert.deepEqual( mgr.heroes.list().map( ( h ) => h.id ), [ 'odm', 'spider', 'flight', 'bat', 'rocket' ] );
	assert.equal( mgr.vehicles.list().at( - 1 )!.id, 'taxi' );

	const world = flatWorld();
	const sim = new Simulation( world, CFG, mgr.heroes.list() );
	sim.setMode( 'rocket' );
	assert.equal( sim.mode.label, 'Ракетчик' );
	assert.equal( sim.mode.name, 'rocket' );

	const vm = new VehicleManager( new THREE.Scene(), world, CFG );
	const taxi = vm.spawn( mgr.vehicles.get( 'taxi' )!, 'taxi', new THREE.Vector3(), 0 );
	assert.equal( taxi.kind, 'taxi' );
	assert.equal( taxi.label, 'Такси' );
	assert.deepEqual( taxi.screenLines( '' ), [ 'ТАКСИ' ] );
	assert.equal( taxi.engine().sound, 'car' );

	mgr.deactivateMod( 'taxi-pack' );
	assert.ok( ! mgr.heroes.has( 'rocket' ) );
	assert.ok( ! mgr.vehicles.has( 'taxi' ) );
	sim.removeHero( 'rocket' );
	assert.equal( sim.modeName, 'odm' );
	mgr.disposeAll();

} );

test( 'мод добавляет скин, кривой скин не регистрируется', async () => {

	const mgr = new ModManager( makeHost().host, BUILTIN_MODS );
	await mgr.startup();
	const pkg = await packMod( 'skin-pack', 2, `
		export function activate( api ) {
			api.registerSkin( { id: 'zebra', name: 'Зебра', icon: 'pets', helmet: 'crest', suit: 'stripe', colors: [ '#ffffff', '#000000', '#ff0000' ] } );
		}
	` );
	assert.equal( await mgr.activatePackage( pkg ), true );
	assert.equal( mgr.skins.list().at( - 1 )!.id, 'zebra' );
	assert.equal( mgr.skins.owner( 'zebra' ), 'skin-pack' );

	const bad = await packMod( 'bad-skin', 2, `export function activate( api ) { api.registerSkin( { id: 'x', name: 'X', helmet: 'dome', suit: 'plain', colors: [ 'red' ] } ); }` );
	assert.equal( await mgr.activatePackage( bad ), false );
	assert.match( mgr.errors.get( 'bad-skin' )!, /colors/ );
	const dup = await packMod( 'dup-skin', 2, `export function activate( api ) { api.registerSkin( { id: 'pilot', name: 'Ещё пилот', helmet: 'dome', suit: 'plain', colors: [ '#ffffff' ] } ); }` );
	assert.equal( await mgr.activatePackage( dup ), false );
	assert.match( mgr.errors.get( 'dup-skin' )!, /уже есть/ );

	mgr.deactivateMod( 'skin-pack' );
	assert.ok( ! mgr.skins.has( 'zebra' ) );
	mgr.disposeAll();

} );

test( 'регистрация: нужна версия 2, id не повторяются, builtin-* занят', async () => {

	const mgr = new ModManager( makeHost().host, BUILTIN_MODS );
	await mgr.startup();
	const v1 = await packMod( 'old-hero', 1, `export function activate( api ) { api.registerHero( { ...api.lib.heroes.flight, id: 'x' } ); }` );
	assert.equal( await mgr.activatePackage( v1 ), false );
	assert.match( mgr.errors.get( 'old-hero' )!, /"version": 2/ );

	const dup = await packMod( 'dup-hero', 2, `export function activate( api ) { api.registerHero( { ...api.lib.heroes.flight } ); }` );
	assert.equal( await mgr.activatePackage( dup ), false );
	assert.match( mgr.errors.get( 'dup-hero' )!, /уже есть/ );

	const spawn = await packMod( 'dup-spawn', 2, `export function activate( api ) { api.registerVehicle( { ...api.lib.vehicles.car, id: 'jet', spawns: [ { id: 'plane-air', label: 'X', icon: 'flight' } ] } ); }` );
	assert.equal( await mgr.activatePackage( spawn ), false );
	assert.match( mgr.errors.get( 'dup-spawn' )!, /plane-air/ );

	const bad = await packMod( 'bad-hero', 2, `export function activate( api ) { api.registerHero( { id: 'nohints', name: 'Без подсказок', icon: 'star', create: () => null } ); }` );
	assert.equal( await mgr.activatePackage( bad ), false );
	assert.match( mgr.errors.get( 'bad-hero' )!, /hints/ );
	assert.deepEqual( mgr.heroes.list().map( ( h ) => h.id ), [ 'odm', 'spider', 'flight', 'bat' ] );

	const dir = path.join( tmp, 'builtin-evil' );
	fs.mkdirSync( dir, { recursive: true } );
	fs.writeFileSync( path.join( dir, 'manifest.json' ), JSON.stringify( { format: 'flymod', version: 2, id: 'builtin-evil', title: 'x', entry: 'mod.js' } ) );
	fs.writeFileSync( path.join( dir, 'mod.js' ), 'export function activate() {}' );
	packModDir( dir, path.join( tmp, 'builtin-evil.flymod' ) );
	await assert.rejects( mgr.installBlob( await fs.openAsBlob( path.join( tmp, 'builtin-evil.flymod' ) ) ), /builtin-/ );
	mgr.disposeAll();

} );

test( 'Simulation: снятый текущий герой меняется на следующего, последнего снять нельзя', () => {

	assert.throws( () => new Simulation( flatWorld(), CFG, [] ), /один герой/ );
	const sim = new Simulation( flatWorld(), CFG, BUILTIN_HEROES );
	assert.deepEqual( sim.order, [ 'odm', 'spider', 'flight', 'bat' ] );
	sim.setMode( 'flight' );
	const events: string[] = [];
	sim.on( ( type, data ) => {

		if ( type === 'mode' ) events.push( ( data as { name: string } ).name );

	} );
	sim.removeHero( 'flight' );
	assert.equal( sim.modeName, 'odm' );
	assert.deepEqual( events, [ 'odm' ] );
	sim.removeHero( 'spider' );
	sim.removeHero( 'bat' );
	assert.throws( () => sim.removeHero( 'odm' ), /последнего/ );
	sim.addHero( BUILTIN_HEROES[ 3 ] );
	assert.deepEqual( sim.order, [ 'odm', 'bat' ] );
	assert.throws( () => sim.addHero( BUILTIN_HEROES[ 3 ] ), /уже есть/ );

} );

test( 'встроенный транспорт: появление, управление и параметры как раньше', () => {

	const world = flatWorld();
	const vm = new VehicleManager( new THREE.Scene(), world, CFG );
	const feet = new THREE.Vector3( 0, 0, 0 );
	const expect: Record<string, { sound: string; tree: number; horn: string | null; reach: number; dist: number }> = {
		car: { sound: 'car', tree: 1.3, horn: 'a', reach: 0, dist: 4.5 },
		manual: { sound: 'car', tree: 1.3, horn: 'a', reach: 0, dist: 4.5 },
		flycar: { sound: 'car', tree: 1.3, horn: 'x', reach: 1.2, dist: 4.5 },
		heli: { sound: 'heli', tree: 3.5, horn: null, reach: 1.2, dist: 8.5 },
		plane: { sound: 'plane', tree: 5, horn: null, reach: 1.2, dist: 30 },
		'plane-air': { sound: 'plane', tree: 5, horn: null, reach: 1.2, dist: 30 },
		ufo: { sound: 'ufo', tree: 3.4, horn: null, reach: 1.2, dist: 8.5 },
	};
	const input = makeInput(), edges = makeEdgeState();
	for ( const def of BUILTIN_VEHICLES ) for ( const s of spawnsOf( def ) ) {

		const v = vm.spawn( def, s.id, feet, 0 );
		const e = expect[ s.id ];
		assert.equal( v.kind, def.id );
		assert.equal( v.label, def.label );
		assert.equal( v.treeRadius(), e.tree, s.id );
		assert.equal( v.horn, e.horn, s.id );
		assert.equal( v.reach, e.reach, s.id );
		assert.equal( v.spawnDist, e.dist, s.id );
		if ( s.id === 'plane-air' || s.id === 'plane' ) assert.ok( v.phys.pos.y > 30, `${s.id} в небе без полосы` );
		else assert.ok( v.phys.pos.y < 3, `${s.id} на земле` );
		v.enter();
		for ( let i = 0; i < 40; i ++ ) {

			input.hands[ 1 ].trigger = 1;
			updateEdges( input, edges );
			v.readControls( input, 1 / 72, i % 2 ? null : new Set( [ 'KeyW' ] ) );
			v.step( world, 1 / 72 );
			v.altM = v.altitude( world );
			v.sync( 1 / 72 );

		}

		assert.equal( v.engine().sound, e.sound, s.id );
		assert.ok( Number.isFinite( v.rumble() ) && Number.isFinite( v.phys.pos.length() ), s.id );
		v.exit();
		v.idleControls( 1 / 72 );
		assert.equal( vm.list.filter( ( q ) => q.kind === def.id ).length, 1, 'один экземпляр на вид' );

	}

	vm.removeKind( 'car' );
	assert.ok( ! vm.list.some( ( v ) => v.kind === 'car' ) );

} );
