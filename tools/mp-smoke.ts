import fs from 'node:fs';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { launchBrowser } from './browser.ts';

declare const window: Window & { __game: any };

const outDir = process.env.SHOTS || 'tools/shots';
const MP_PORT = Number( process.env.MP_PORT ) || 17777;
const WEB_PORT = Number( process.env.WEB_PORT ) || 5199;
const base = `https://localhost:${WEB_PORT}`;
const room = `smoke-${Date.now() % 100000}`;
fs.mkdirSync( outDir, { recursive: true } );

const children: ChildProcess[] = [];
function run( cmd: string, args: string[], env: Record<string, string> = {}, log: string ) {

	const out = fs.openSync( path.join( outDir, log ), 'w' );
	const child = spawn( cmd, args, { env: { ...process.env, ...env }, stdio: [ 'ignore', out, out ] } );
	children.push( child );
	return child;

}

function stopAll() {

	for ( const c of children ) c.kill( 'SIGINT' );

}

async function waitFor( what: string, check: () => Promise<boolean>, ms: number ) {

	const until = Date.now() + ms;
	while ( Date.now() < until ) {

		if ( await check().catch( () => false ) ) return;
		await Bun.sleep( 250 );

	}

	throw new Error( `не дождались: ${what}` );

}

const checks: { name: string; ok: boolean; detail?: string }[] = [];
function check( name: string, ok: boolean, detail = '' ) {

	checks.push( { name, ok, detail } );
	console.log( `${ok ? '✓' : '✗'} ${name}${detail ? ` - ${detail}` : ''}` );

}

try {

	run( 'cargo', [ 'run', '--quiet', '--manifest-path', 'server/Cargo.toml', '--', '--listen', `127.0.0.1:${MP_PORT}` ], { RUST_LOG: 'info' }, 'mp-server.log' );
	run( 'bun', [ 'scripts/serve.ts' ], { PORT: String( WEB_PORT ), SKYSTREET_SERVER: `ws://127.0.0.1:${MP_PORT}/ws` }, 'mp-web.log' );
	await waitFor( 'сервер мультиплеера', async () => ( await fetch( `http://127.0.0.1:${MP_PORT}/status` ) ).ok, 240000 );
	await waitFor( 'страница игры', async () => ( await fetch( base, { tls: { rejectUnauthorized: false } } ) ).ok, 60000 );

	const open = async ( name: string, skin: Record<string, unknown> ) => {

		const browser = await launchBrowser( [ '--window-size=960,600' ] );
		const page = await browser.newPage();
		await page.setViewport( { width: 960, height: 600 } );
		const errors: string[] = [];
		page.on( 'pageerror', ( e ) => errors.push( ( e as Error ).message ) );
		page.on( 'console', ( m ) => {

			if ( m.type() === 'error' ) errors.push( m.text() );

		} );
		await page.evaluateOnNewDocument( ( n, s ) => {

			localStorage.setItem( 'flyvr.mp', JSON.stringify( { name: n, room: 'x', server: '', skin: s, auto: false } ) );

		}, name, skin );
		await page.goto( `${base}/?world=test&room=${encodeURIComponent( room )}`, { waitUntil: 'load' } );
		await page.waitForFunction( () => window.__game?.mp?.client.state === 'online', { timeout: 60000 } );
		return { browser, page, errors };

	};

	const a = await open( 'Аня', { id: 'neon', helmet: 'crest', suit: 'split', colors: [ '#16181f', '#39ff88', '#ff3df0' ] } );
	const b = await open( 'Боря', { id: 'rescue', helmet: 'dome', suit: 'belt', colors: [ '#d33a2c', '#f4f4f4', '#ffd166' ] } );
	check( 'оба в сети, комната из ссылки', true, room );

	await b.page.evaluate( () => window.__game.teleportTo( 30, 40 ) );
	await a.page.waitForFunction( () => {

		const p = window.__game.mp.remote.visible()[ 0 ];
		return p && Math.hypot( p.pose.head.x - 30, p.pose.head.z - 40 ) < 2;

	}, { timeout: 15000 } ).catch( () => undefined );
	const seen = await a.page.evaluate( () => {

		const p = window.__game.mp.remote.visible()[ 0 ];
		return { name: p.info.name, helmet: p.avatar.spec.helmet, x: p.pose.head.x, z: p.pose.head.z, colors: p.info.skin.colors };

	} );
	check( 'Аня видит Борю с его ником', seen.name === 'Боря', seen.name );
	check( 'скин Бори дошёл', seen.helmet === 'dome' && seen.colors[ 0 ] === '#d33a2c', `${seen.helmet} ${seen.colors.join( ' ' )}` );
	check( 'Боря там, куда телепортировался', Math.hypot( seen.x - 30, seen.z - 40 ) < 2, `${seen.x.toFixed( 1 )}, ${seen.z.toFixed( 1 )}` );
	const bSees = await b.page.evaluate( () => window.__game.mp.remote.visible().map( ( p: any ) => p.info.name ) );
	check( 'Боря видит Аню', bSees.join() === 'Аня', bSees.join() );

	await b.page.evaluate( () => {

		window.__game.sim.setMode( 'flight' );
		window.__game.mp.setSkin( { id: 'pilot', helmet: 'visor', suit: 'chevron', colors: [ '#5d6b3f', '#d9c38c', '#ffb000' ] } );

	} );
	await a.page.waitForFunction( () => {

		const p = window.__game.mp.remote.visible()[ 0 ];
		return p && p.info.hero === 'flight' && p.avatar.spec.helmet === 'visor';

	}, { timeout: 5000 } ).then( () => check( 'смена героя и скина видна сразу', true ), () => check( 'смена героя и скина видна сразу', false ) );

	await b.page.evaluate( () => window.__game.menuAction( 'spawn:heli' ) );
	await a.page.waitForFunction( () => {

		const p = window.__game.mp.remote.visible()[ 0 ];
		return p && p.pose.seated && p.vehicle && p.vehicle.group.visible && p.vehicle.kind === 'heli';

	}, { timeout: 5000 } ).then( () => check( 'Боря в вертолёте виден в вертолёте', true ), () => check( 'Боря в вертолёте виден в вертолёте', false ) );
	await b.page.evaluate( () => window.__game.exitVehicle() );

	const markers = await a.page.evaluate( () => window.__game.mp.markers().map( ( m: any ) => m.label ) );
	check( 'Боря на радаре Ани', markers.join() === 'Боря', markers.join() );

	await a.page.evaluate( async () => {

		const g = window.__game;
		const target = g.mp.remote.visible()[ 0 ].pose.head;
		g.teleportTo( target.x + 2.4, target.z + 3.2 );
		await new Promise( ( r ) => setTimeout( r, 400 ) );

	} );
	const aPos = await a.page.evaluate( () => window.__game.camera.getWorldPosition( window.__game.camera.position.clone() ).toArray() );
	await b.page.evaluate( ( p ) => {

		const g = window.__game;
		const me = g.camera.getWorldPosition( g.camera.position.clone() );
		g.forceView = { yaw: Math.atan2( - ( p[ 0 ] - me.x ), - ( p[ 2 ] - me.z ) ), pitch: 0 };

	}, aPos );
	await Bun.sleep( 7000 );
	await a.page.evaluate( async () => {

		const g = window.__game;
		const target = g.mp.remote.visible()[ 0 ].pose.head;
		document.getElementById( 'menu' )!.hidden = true;
		const me = g.camera.getWorldPosition( target.clone() );
		const dx = target.x - me.x, dz = target.z - me.z, dy = target.y - me.y;
		g.forceView = { yaw: Math.atan2( - dx, - dz ), pitch: Math.atan2( dy, Math.hypot( dx, dz ) ) };
		await new Promise( ( r ) => setTimeout( r, 800 ) );

	} );
	const shot = path.join( outDir, 'mp-anya-sees-borya.png' );
	await a.page.screenshot( { path: shot } );
	check( 'скриншот вида Ани', fs.existsSync( shot ), shot );

	const goto = await a.page.evaluate( async () => {

		const g = window.__game;
		const p = g.mp.remote.visible()[ 0 ];
		g.mp.goto( p.info.id );
		const me = g.sim.player.pos;
		return Math.hypot( me.x - p.pose.head.x, me.z - p.pose.head.z );

	} );
	check( '«К игроку» ставит рядом', goto < 4, `${goto.toFixed( 1 )} м` );

	await b.browser.close();
	await a.page.waitForFunction( () => window.__game.mp.remote.players.size === 0, { timeout: 8000 } )
		.then( () => check( 'уход Бори замечен', true ), () => check( 'уход Бори замечен', false ) );
	check( 'без ошибок в консоли', ! a.errors.length && ! b.errors.length, [ ...a.errors, ...b.errors ].join( ' | ' ) );
	await a.browser.close();

} catch ( e ) {

	check( 'прогон', false, ( e as Error ).message );

} finally {

	stopAll();

}

const failed = checks.filter( ( c ) => ! c.ok );
console.log( failed.length ? `\nПровалено: ${failed.length} из ${checks.length}` : `\nВсё в порядке: ${checks.length} проверок` );
process.exit( failed.length ? 1 : 0 );
