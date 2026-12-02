// Проверка карт .flymap в настоящем браузере: установка по ссылке, загрузка,
// спутник (из пакета — подложка и подробные куски у камеры), страница карт в меню, удаление.
// bun tools/maps.ts https://localhost:5173 [id карты …]   (без id — все карты из maps/)
import puppeteer from 'puppeteer-core';

// Код в page.evaluate выполняется в браузере и работает с внутренностями игры (window.__game) — там без строгих типов
declare const window: Window & { __game: any; __ready?: boolean };
const [ base = 'https://localhost:5173', ...ids ] = process.argv.slice( 2 );
let maps = ids;
const out = process.env.SHOTS || 'tools/shots';
const browser = await puppeteer.launch( { executablePath: process.env.CHROME, headless: true, acceptInsecureCerts: true, args: [ '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist' ] } );
const page = await browser.newPage();
await page.setViewport( { width: 1280, height: 720 } );
const errors = [];
page.on( 'pageerror', ( e ) => errors.push( ( e as Error ).message ) );
page.on( 'console', ( m ) => {

	if ( m.type() === 'error' && ! /Failed to load resource/.test( m.text() ) ) errors.push( m.text() );

} );
// функция выполняется в браузере (с window.__game), результат — что угодно
const ev = ( fn: ( arg?: any ) => unknown, arg?: unknown ): Promise<any> => page.evaluate( fn, arg );
const sleep = ( ms ) => new Promise( ( r ) => setTimeout( r, ms ) );
const R: Record<string, any> = {};

await page.goto( `${base}/?world=test`, { waitUntil: 'load' } );
if ( ! maps.length ) maps = await ev( async () => ( await ( await fetch( 'maps/index.json' ) ).json() ).filter( ( c ) => c.id ).map( ( c ) => c.file.replace( /\.flymap$/, '' ) ) );
if ( ! maps.length ) throw new Error( 'в maps/ нет карт .flymap' );
await page.waitForFunction( () => window.__game?.sim, { timeout: 60000 } );
R.addOpen = await ev( () => ( document.getElementById( 'map-add' ) as HTMLDetailsElement ).open ); // карт нет — «Добавить карту» раскрыт
R.installedBefore = await ev( () => [ ...document.querySelectorAll( '#worlds .installed' ) ].length );
await page.screenshot( { path: `${out}/maps-start.png` } );

const ids2 = [];
for ( const file of maps ) {

	const m = await ev( ( u ) => window.__game.installMapFromUrl( u ), `maps/${file}.flymap` );
	if ( ! m ) throw new Error( 'не установилась ' + file + ': ' + await ev( () => document.getElementById( 'status' ).textContent ) );
	const id = m.id;
	ids2.push( id );
	await ev( ( i ) => window.__game.switchWorld( i ), id );
	const w = await ev( async () => {

		const g = window.__game, w = g.world || null;
		return { name: g.sim && document.getElementById( 'status' ).textContent };

	} );
	await page.waitForFunction( ( i ) => new URL( location.href ).searchParams.get( 'world' ) === i && ( ( st ) => /зданий/.test( st.textContent ) && ! st.classList.contains( 'busy' ) )( document.getElementById( 'status' ) ), { timeout: 120000 }, id );
	// ждём спутник
	await page.waitForFunction( () => /спутник загружен/.test( document.getElementById( 'status' ).textContent ), { timeout: 120000 } ).catch( () => {} );
	await ev( () => {

		const g = window.__game;
		g.setPlaying( true );
		g.manual = true;

	} );
	// зависаем в 150 м над стартом (режим полёта) и смотрим вниз-вперёд; даём подробным кускам подгрузиться
	await ev( () => {

		const g = window.__game;
		g.sim.setMode( 'flight' );
		g.sim.player.pos.y += 150;
		g.sim.player.vel.set( 0, 0, 0 );
		g.forceView = { yaw: 0.6, pitch: - 0.75 };

	} );
	for ( let k = 0; k < 40; k ++ ) {

		await ev( () => window.__game.advance( 24 ) );
		await sleep( 150 );

	}

	R[ id ] = { ...w, ...await ev( () => {

		const g = window.__game, s = document.getElementById( 'status' ).textContent;
		const d = g.worldInfo?.();
		return { status: s, url: location.search, ...d };

	} ) };
	await page.screenshot( { path: `${out}/maps-${id}.png` } );
	await ev( () => {

		window.__game.forceView = null;

	} );

}

// страница карт в меню (на ПК то же меню, что и в шлеме)
await ev( () => {

	window.__game.forceView = { yaw: 0.6, pitch: 0 };

} );
await ev( () => window.__game.advance( 2 ) );
await ev( () => window.__game.openMenu() );
await ev( () => window.__game.advance( 4 ) );
await ev( () => {

	const m = window.__game.menu;
	m.page = 'maps';
	m.setState( m.state, true );

} );
await ev( () => window.__game.advance( 4 ) );
R.menuMaps = await ev( () => window.__game.menu.buttons.filter( ( b ) => b.id?.startsWith( 'map:' ) ).map( ( b ) => `${b.label}${b.active ? ' ✓' : ''}` ) );
await page.screenshot( { path: `${out}/maps-menu.png` } );
await ev( () => window.__game.closeMenu() );

// перезагрузка: карта берётся из браузера, без сети
const last = ids2[ ids2.length - 1 ];
await page.goto( `${base}/?world=${last}`, { waitUntil: 'load' } );
await page.waitForFunction( () => ( ( st ) => !! st && /зданий/.test( st.textContent ) && ! st.classList.contains( 'busy' ) )( document.getElementById( 'status' ) ), { timeout: 120000 } );
R.afterReload = await ev( () => ( { status: document.getElementById( 'status' ).textContent, installed: [ ...document.querySelectorAll( '#worlds .installed' ) ].map( ( a ) => ( a as HTMLElement ).dataset.world ) } ) );

// не установленная карта — открывается тестовый город с объяснением
await page.goto( `${base}/?world=nope`, { waitUntil: 'load' } );
await page.waitForFunction( () => /тестовый город/.test( document.getElementById( 'status' )?.textContent || '' ), { timeout: 60000 } );
R.missing = await ev( () => document.getElementById( 'status' ).textContent );
await page.screenshot( { path: `${out}/maps-list.png` } );

console.log( JSON.stringify( R, null, 1 ) );
console.log( errors.length ? 'ошибки:\n' + errors.join( '\n' ) : 'ошибок нет' );
await browser.close();
