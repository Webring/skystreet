#!/usr/bin/env bun
// Сборка и проверка каталога карт (.flymap) и модов (.flymod) для GitHub-репозитория:
//
//   bun run repo build [srcDir] [-o outDir] [--title "..."] [--description "..."]
//       собрать каталог из папок maps/ и mods/ (по умолчанию srcDir = ., outDir = dist-repo)
//   bun run repo check [dir-or-repo.json]
//       проверить repo.json, размеры, SHA-256 и пакеты (по умолчанию dist-repo)
//   bun run repo unchanged <prevDir> <nextDir>
//       код 0, если каталог не изменился (без учёта generated), иначе код 1
import fs from 'node:fs';
import { buildRepo, checkRepo, isCatalogUnchanged } from './lib/repo.ts';

const [ cmd, ...rest ] = process.argv.slice( 2 );
const pos: string[] = [];
let outFlag: string | undefined;
let titleFlag: string | undefined;
let descFlag: string | undefined;

for ( let i = 0; i < rest.length; i ++ ) {

	const a = rest[ i ];
	if ( a === '-o' || a === '--out' ) {

		outFlag = rest[ ++ i ];

	} else if ( a.startsWith( '--out=' ) ) {

		outFlag = a.slice( 6 );

	} else if ( a === '--title' ) {

		titleFlag = rest[ ++ i ];

	} else if ( a.startsWith( '--title=' ) ) {

		titleFlag = a.slice( 8 );

	} else if ( a === '--description' ) {

		descFlag = rest[ ++ i ];

	} else if ( a.startsWith( '--description=' ) ) {

		descFlag = a.slice( 14 );

	} else if ( ! a.startsWith( '-' ) ) {

		pos.push( a );

	} else {

		console.error( `✖ Неизвестный флаг: ${a}` );
		process.exit( 1 );

	}

}

const fmtSize = ( n: number ) => n > 1048576 ? `${( n / 1048576 ).toFixed( 1 )} МБ` : `${Math.max( 1, Math.round( n / 1024 ) )} КБ`;

function printHelp( code = 0 ) {

	const lines = fs.readFileSync( new URL( import.meta.url ), 'utf8' ).split( '\n' ).slice( 1 );
	console.log( lines.slice( 0, lines.findIndex( ( l ) => ! l.startsWith( '//' ) ) ).map( ( l ) => l.replace( /^\/\/ ?/, '' ) ).join( '\n' ) );
	process.exitCode = code;

}

try {

	if ( cmd === 'build' ) {

		const srcDir = pos[ 0 ] || '.';
		const outDir = outFlag || 'dist-repo';
		const { manifest, warnings } = await buildRepo( {
			srcDir,
			outDir,
			title: titleFlag,
			description: descFlag,
		} );
		for ( const w of warnings ) console.warn( '⚠ ' + w );
		const maps = manifest.items.filter( ( it ) => it.type === 'map' ).length;
		const mods = manifest.items.filter( ( it ) => it.type === 'mod' ).length;
		console.log( `Каталог собран → ${outDir}/repo.json (карт: ${maps}, модов: ${mods})` );
		for ( const it of manifest.items ) {

			console.log( `  [${it.type}] ${it.id.padEnd( 24 )} ${fmtSize( it.size ).padStart( 8 )}  ${it.file}` );

		}

	} else if ( cmd === 'check' ) {

		const target = pos[ 0 ] || 'dist-repo';
		const { manifest, errors, warnings } = await checkRepo( target );
		if ( manifest?.title ) console.log( `${manifest.title} (${manifest.items?.length ?? 0} пакетов)` );
		else console.log( `Каталог (${manifest?.items?.length ?? 0} пакетов)` );
		for ( const w of warnings ) console.warn( '⚠ ' + w );
		for ( const e of errors ) console.error( '✖ ' + e );
		if ( errors.length ) process.exitCode = 1;
		else console.log( 'OK' );

	} else if ( cmd === 'unchanged' && pos[ 0 ] && pos[ 1 ] ) {

		if ( isCatalogUnchanged( pos[ 0 ], pos[ 1 ] ) ) {

			console.log( 'Каталог не изменился' );

		} else {

			console.log( 'Каталог изменился' );
			process.exitCode = 1;

		}

	} else {

		printHelp( cmd ? 1 : 0 );

	}

} catch ( e ) {

	console.error( '✖ ' + ( e as Error ).message );
	process.exitCode = 1;

}
