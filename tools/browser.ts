// Запуск headless-браузера с программным WebGL (SwiftShader) для инструментов в tools/.
import fs from 'node:fs';
import puppeteer from 'puppeteer-core';

const CHROME_CANDIDATES = [
	'/usr/bin/google-chrome',
	'/usr/bin/google-chrome-stable',
	'/usr/bin/chromium',
	'/usr/bin/chromium-browser',
	'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
	'/Applications/Chromium.app/Contents/MacOS/Chromium',
];

export function findChrome(): string | null {

	if ( process.env.CHROME ) return process.env.CHROME;
	for ( const p of CHROME_CANDIDATES ) if ( fs.existsSync( p ) ) return p;
	return null;

}

export async function launchBrowser( extraArgs: string[] = [] ) {

	const chrome = findChrome();
	if ( chrome ) {

		const ciArgs = process.env.CI ? [ '--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage' ] : [];
		return puppeteer.launch( {
			executablePath: chrome,
			headless: true,
			acceptInsecureCerts: true,
			args: [ '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', ...ciArgs, ...extraArgs ],
		} );

	}

	if ( fs.existsSync( '/usr/bin/firefox' ) ) {

		return puppeteer.launch( { browser: 'firefox', executablePath: '/usr/bin/firefox', headless: true, acceptInsecureCerts: true } );

	}

	throw new Error( 'Браузер не найден: задай CHROME=/путь/к/chrome' );

}
