// Скриншоты интерфейса: стартовая страница (целиком и мобильная), меню и запястье VR, HUD на ПК.
// bun tools/ui-shot.ts https://localhost:5173
import puppeteer from 'puppeteer-core';

// Код в page.evaluate выполняется в браузере и работает с внутренностями игры (window.__game) — там без строгих типов
declare const window: Window & { __game: any; __ready?: boolean };
const base = process.argv[ 2 ] || 'https://localhost:5173';
const out = process.env.SHOTS || 'tools/shots';
const browser = await puppeteer.launch( { executablePath: process.env.CHROME, headless: true, acceptInsecureCerts: true, args: [ '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist' ] } );
const page = await browser.newPage();
const errors = [];
page.on( 'pageerror', ( e ) => errors.push( ( e as Error ).message ) );
page.on( 'console', ( m ) => {

	if ( m.type() === 'error' ) errors.push( m.text() );

} );
// функция выполняется в браузере (с window.__game), результат — что угодно
const ev = ( fn: ( arg?: any ) => unknown, arg?: unknown ): Promise<any> => page.evaluate( fn, arg );
await page.setViewport( { width: 1280, height: 900 } );
await page.goto( `${base}/?world=test`, { waitUntil: 'load' } );
await page.waitForFunction( () => window.__game?.sim && document.fonts.status === 'loaded', { timeout: 60000 } );
await new Promise( ( r ) => setTimeout( r, 800 ) );
await page.screenshot( { path: `${out}/ui-start.png` } );
// вся страница: раскрываем блоки и снимаем лист целиком
await ev( () => document.querySelectorAll( 'details' ).forEach( ( d ) => ( d.open = true ) ) );
const tall = await ev( () => document.querySelector( '.sheet' ).scrollHeight + 48 );
await page.setViewport( { width: 1280, height: tall } );
await new Promise( ( r ) => setTimeout( r, 400 ) );
await page.screenshot( { path: `${out}/ui-sheet.png`, clip: { x: 0, y: 0, width: 820, height: tall } } );
await page.setViewport( { width: 1280, height: 900 } );
// холсты VR: меню (главная и настройки), запястье, табличка
const grab = async ( name, fn ) => {

	const url = await ev( fn );
	const b64 = url.split( ',' )[ 1 ];
	( await import( 'node:fs' ) ).writeFileSync( `${out}/${name}.png`, Buffer.from( b64, 'base64' ) );

};
await ev( () => {

	const g = window.__game;
	g.setPlaying( true );
	g.manual = true;
	g.openMenu();

} );
await ev( () => window.__game.advance( 3 ) );
await grab( 'ui-vrmenu', () => window.__game.menu.canvas.toDataURL() );
await ev( () => {

	const m = window.__game.menu;
	m.hover = m.buttons.find( ( b ) => b.id === 'spawn:heli' );
	m.page = 'main';
	m.state = { ...m.state, vr: true };
	m.layout();
	m.hover = m.buttons.find( ( b ) => b.id === 'spawn:heli' );
	m.draw( true );

} );
await grab( 'ui-vrmenu-vr', () => window.__game.menu.canvas.toDataURL() );
await ev( () => {

	const m = window.__game.menu;
	m.page = 'settings';
	m.setState( m.state, true );

} );
await grab( 'ui-vrmenu-settings', () => window.__game.menu.canvas.toDataURL() );
await ev( () => {

	const g = window.__game;
	g.closeMenu();
	g.wrist.setInfo( { mode: 'Разведчик', speed: 87, alt: 42, gas: 0.62, state: 'B — сесть: Машина', hint: '' }, 'odm' );

} );
await grab( 'ui-wrist', () => window.__game.wrist.canvas.toDataURL() );
await ev( () => window.__game.banner?.show?.( 'Стенолаз', 'Курок — паутина · Хват — подтянуться · Хват у стены — ползти · A — прыжок', 3 ) );
await grab( 'ui-banner', () => window.__game.banner ? window.__game.banner.canvas.toDataURL() : 'data:,' ).catch( () => {} );
// HUD на ПК
await ev( () => window.__game.advance( 30 ) );
await page.setViewport( { width: 1280, height: 720 } );
await new Promise( ( r ) => setTimeout( r, 300 ) );
await page.screenshot( { path: `${out}/ui-hud.png` } );
// мобильная ширина
await ev( () => window.__game.setPlaying( false ) );
await page.setViewport( { width: 412, height: 900 } );
await new Promise( ( r ) => setTimeout( r, 300 ) );
await page.screenshot( { path: `${out}/ui-mobile.png` } );
console.log( errors.length ? 'ошибки:\n' + errors.join( '\n' ) : 'ошибок нет' );
await browser.close();
