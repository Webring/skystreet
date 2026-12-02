#!/usr/bin/env bun
// Работа с пакетами модов .flymod:
//
//   bun run flymod pack <папка> [-o файл.flymod]  — собрать мод из папки (manifest.json + файлы)
//   bun run flymod info <файл.flymod>              — проверить и показать состав мода
import fs from 'node:fs';
import path from 'node:path';
import { validateModManifest } from '../src/mods/format.ts';
import { packModDir, readModPackage } from './lib/flymod.ts';

const [ cmd, ...rest ] = process.argv.slice( 2 );
const pos: string[] = [];
let outFlag: string | undefined;
for ( let i = 0; i < rest.length; i ++ ) {

	if ( rest[ i ] === '-o' || rest[ i ] === '--out' ) {

		outFlag = rest[ i + 1 ];
		i ++;

	} else if ( ! rest[ i ].startsWith( '-' ) ) {

		pos.push( rest[ i ] );

	}

}

const fmtSize = ( n: number ) => n > 1048576 ? `${( n / 1048576 ).toFixed( 1 )} МБ` : `${Math.max( 1, Math.round( n / 1024 ) )} КБ`;

async function info( file: string ) {

	const { manifest: m, index } = await readModPackage( file );
	const { errors, warnings } = validateModManifest( m, new Set( index.keys() ) );
	console.log( `${m.title}  (id: ${m.id}, формат ${m.format} v${m.version}, ${fmtSize( fs.statSync( file ).size )})` );
	if ( m.description ) console.log( m.description );
	if ( m.author || m.modVersion ) console.log( [ m.author ? `Автор: ${m.author}` : '', m.modVersion ? `Версия: ${m.modVersion}` : '' ].filter( Boolean ).join( ' · ' ) );
	console.log( `Точка входа: ${m.entry}` );
	console.log( 'Файлы:' );
	for ( const e of index.values() ) {

		console.log( `  ${e.name.padEnd( 28 )} ${fmtSize( e.csize ).padStart( 8 )} (без сжатия ${e.size} Б)` );

	}

	for ( const w of warnings ) console.log( '⚠ ' + w );
	for ( const e of errors ) console.log( '✖ ' + e );
	if ( errors.length ) process.exitCode = 1;

}

function pack( dir: string, out?: string ) {

	const cleanDir = dir.replace( /\/+$/, '' );
	const target = out || `${path.basename( cleanDir )}.flymod`;
	const { size, count, manifest } = packModDir( cleanDir, target );
	console.log( `${manifest.title} (${manifest.id}): ${count} файлов → ${target} (${fmtSize( size )})` );

}

try {

	if ( cmd === 'info' && pos[ 0 ] ) await info( pos[ 0 ] );
	else if ( cmd === 'pack' && pos[ 0 ] ) pack( pos[ 0 ], outFlag ?? pos[ 1 ] );
	else {

		const lines = fs.readFileSync( new URL( import.meta.url ), 'utf8' ).split( '\n' ).slice( 1 );
		console.log( lines.slice( 0, lines.findIndex( ( l ) => ! l.startsWith( '//' ) ) ).map( ( l ) => l.replace( /^\/\/ ?/, '' ) ).join( '\n' ) );
		process.exitCode = cmd ? 1 : 0;

	}

} catch ( e ) {

	console.error( '✖ ' + ( e as Error ).message );
	process.exitCode = 1;

}
