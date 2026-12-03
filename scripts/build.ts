#!/usr/bin/env bun
// Сборка игры в dist/ (её публикует GitHub Pages): bun run build
// Пути в сборке относительные — игра работает из любой папки сайта. Рядом кладётся licenses.md:
// лицензии библиотек, которые попали в сборку (Three.js, three-mesh-bvh).
import fs from 'node:fs';
import path from 'node:path';
import pkg from '../package.json';

const DIST = path.resolve( 'dist' );
fs.rmSync( DIST, { recursive: true, force: true } );

const result = await Bun.build( {
	entrypoints: [ './index.html', './mapmaker/index.html' ],
	outdir: DIST,
	target: 'browser',
	minify: true,
} );

for ( const log of result.logs ) console.warn( log );
if ( ! result.success ) process.exit( 1 );

// Лицензии зависимостей игры (dependencies из package.json — только они попадают в браузер)
const sections = Object.keys( pkg.dependencies ).sort().map( ( name ) => {

	const dir = path.resolve( 'node_modules', name );
	const meta = JSON.parse( fs.readFileSync( path.join( dir, 'package.json' ), 'utf8' ) );
	const file = fs.readdirSync( dir ).find( ( f ) => /^licen[cs]e/i.test( f ) );
	const text = file ? fs.readFileSync( path.join( dir, file ), 'utf8' ).trim() : '';
	return `## ${name} ${meta.version} (${meta.license})\n\n${text}\n`;

} );
fs.writeFileSync( path.join( DIST, 'licenses.md' ), `# Licenses\n\nThe game bundles these libraries:\n\n${sections.join( '\n' )}` );

const size = ( f: string ) => `${( fs.statSync( f ).size / 1024 ).toFixed( 0 )} KB`;
for ( const out of result.outputs ) console.log( `${path.relative( '.', out.path ).padEnd( 44 )} ${size( out.path ).padStart( 8 )}` );
console.log( `${'dist/licenses.md'.padEnd( 44 )} ${size( path.join( DIST, 'licenses.md' ) ).padStart( 8 )}` );
