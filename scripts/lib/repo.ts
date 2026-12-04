// Сборка и проверка каталогов карт и модов (repo.json + .flymap / .flymod) для GitHub-репозиториев.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
	REPO_FORMAT,
	REPO_MANIFEST,
	REPO_VERSION,
	validateRepoManifest,
	type RepoItem,
	type RepoManifest,
} from '../../src/repos/format.ts';
import { RESERVED_IDS, validateManifest } from '../../src/world/flymap/format.ts';
import { validateModManifest } from '../../src/mods/format.ts';
import { packMapDir, readPackage } from './flymap.ts';
import { packModDir, readModPackage } from './flymod.ts';

export interface BuildRepoOptions {
	srcDir: string;
	outDir: string;
	title?: string;
	description?: string;
}

export interface RepoConfig {
	title?: string;
	description?: string;
}

function sha256File( file: string ): string {

	return crypto.createHash( 'sha256' ).update( fs.readFileSync( file ) ).digest( 'hex' );

}

function readRepoConfig( srcDir: string ): RepoConfig {

	const cfgPath = path.join( srcDir, 'repo.config.json' );
	if ( ! fs.existsSync( cfgPath ) ) return {};
	const raw = JSON.parse( fs.readFileSync( cfgPath, 'utf8' ) );
	if ( ! raw || typeof raw !== 'object' || Array.isArray( raw ) ) {

		throw new Error( `${cfgPath}: ожидался объект JSON` );

	}

	const cfg = raw as Record<string, unknown>;
	if ( cfg.title !== undefined && typeof cfg.title !== 'string' ) throw new Error( `${cfgPath}: title должен быть строкой` );
	if ( cfg.description !== undefined && typeof cfg.description !== 'string' ) throw new Error( `${cfgPath}: description должен быть строкой` );
	return {
		title: cfg.title,
		description: cfg.description,
	};

}

function isSameOrInside( child: string, parent: string ): boolean {

	const rel = path.relative( parent, child );
	return rel === '' || ( rel !== '..' && ! rel.startsWith( '..' + path.sep ) && ! path.isAbsolute( rel ) );

}

export async function buildRepo( { srcDir, outDir, title, description }: BuildRepoOptions ) {

	const absSrc = path.resolve( srcDir );
	const absOut = path.resolve( outDir );
	if ( ! fs.existsSync( absSrc ) || ! fs.statSync( absSrc ).isDirectory() ) {

		throw new Error( `папка исходников не найдена: ${srcDir}` );

	}

	const mapsDir = path.join( absSrc, 'maps' );
	const modsDir = path.join( absSrc, 'mods' );
	if ( isSameOrInside( absSrc, absOut ) || isSameOrInside( absOut, mapsDir ) || isSameOrInside( absOut, modsDir ) ) {

		throw new Error( `папка вывода ${outDir} не может совпадать с исходниками, содержать их или находиться внутри maps/mods` );

	}

	const config = readRepoConfig( absSrc );
	const finalTitle = ( title?.trim() || config.title?.trim() || '' );
	const finalDescription = ( description?.trim() || config.description?.trim() || '' );

	fs.rmSync( absOut, { recursive: true, force: true } );
	fs.mkdirSync( absOut, { recursive: true } );

	const items: RepoItem[] = [];
	const seenMapIds = new Set<string>();
	const seenModIds = new Set<string>();

	if ( fs.existsSync( mapsDir ) && fs.statSync( mapsDir ).isDirectory() ) {

		const entries = fs.readdirSync( mapsDir, { withFileTypes: true } ).sort( ( a, b ) => a.name.localeCompare( b.name ) );
		const outMapsDir = path.join( absOut, 'maps' );
		for ( const entry of entries ) {

			if ( entry.name.startsWith( '.' ) ) continue;
			const full = path.join( mapsDir, entry.name );
			let outFile: string;
			let manifest;

			if ( entry.isDirectory() ) {

				fs.mkdirSync( outMapsDir, { recursive: true } );
				const tmpOut = path.join( outMapsDir, `.tmp-${entry.name}.flymap` );
				const packed = packMapDir( full, tmpOut );
				manifest = packed.manifest;
				outFile = path.join( outMapsDir, `${manifest.id}.flymap` );
				if ( seenMapIds.has( manifest.id ) ) {

					fs.rmSync( tmpOut, { force: true } );
					throw new Error( `дубликат id карты "${manifest.id}"` );

				}

				fs.renameSync( tmpOut, outFile );

			} else if ( entry.isFile() && entry.name.endsWith( '.flymap' ) ) {

				const pkg = await readPackage( full );
				const { errors } = validateManifest( pkg.manifest, new Set( pkg.index.keys() ) );
				if ( errors.length ) throw new Error( `${full}: ${errors.join( '; ' )}` );
				manifest = pkg.manifest;
				if ( seenMapIds.has( manifest.id ) ) throw new Error( `дубликат id карты "${manifest.id}"` );
				fs.mkdirSync( outMapsDir, { recursive: true } );
				outFile = path.join( outMapsDir, `${manifest.id}.flymap` );
				fs.copyFileSync( full, outFile );

			} else {

				continue;

			}

			if ( RESERVED_IDS.includes( manifest.id ) ) {

				throw new Error( `id карты "${manifest.id}" занят встроенной картой` );

			}

			seenMapIds.add( manifest.id );
			const size = fs.statSync( outFile ).size;
			const sha256 = sha256File( outFile );
			items.push( {
				type: 'map',
				id: manifest.id,
				title: manifest.title,
				...( manifest.description ? { description: manifest.description } : {} ),
				formatVersion: manifest.version,
				size,
				sha256,
				file: `maps/${manifest.id}.flymap`,
			} );

		}

	}

	if ( fs.existsSync( modsDir ) && fs.statSync( modsDir ).isDirectory() ) {

		const entries = fs.readdirSync( modsDir, { withFileTypes: true } ).sort( ( a, b ) => a.name.localeCompare( b.name ) );
		const outModsDir = path.join( absOut, 'mods' );
		for ( const entry of entries ) {

			if ( entry.name.startsWith( '.' ) ) continue;
			const full = path.join( modsDir, entry.name );
			let outFile: string;
			let manifest;

			if ( entry.isDirectory() ) {

				fs.mkdirSync( outModsDir, { recursive: true } );
				const tmpOut = path.join( outModsDir, `.tmp-${entry.name}.flymod` );
				const packed = packModDir( full, tmpOut );
				manifest = packed.manifest;
				outFile = path.join( outModsDir, `${manifest.id}.flymod` );
				if ( seenModIds.has( manifest.id ) ) {

					fs.rmSync( tmpOut, { force: true } );
					throw new Error( `дубликат id мода "${manifest.id}"` );

				}

				fs.renameSync( tmpOut, outFile );

			} else if ( entry.isFile() && entry.name.endsWith( '.flymod' ) ) {

				const pkg = await readModPackage( full );
				const { errors } = validateModManifest( pkg.manifest, new Set( pkg.index.keys() ) );
				if ( errors.length ) throw new Error( `${full}: ${errors.join( '; ' )}` );
				manifest = pkg.manifest;
				if ( seenModIds.has( manifest.id ) ) throw new Error( `дубликат id мода "${manifest.id}"` );
				fs.mkdirSync( outModsDir, { recursive: true } );
				outFile = path.join( outModsDir, `${manifest.id}.flymod` );
				fs.copyFileSync( full, outFile );

			} else {

				continue;

			}

			if ( manifest.id.startsWith( 'builtin-' ) ) {

				throw new Error( `id мода "${manifest.id}": имена builtin-* заняты встроенными модами` );

			}

			seenModIds.add( manifest.id );
			const size = fs.statSync( outFile ).size;
			const sha256 = sha256File( outFile );
			items.push( {
				type: 'mod',
				id: manifest.id,
				title: manifest.title,
				...( manifest.description ? { description: manifest.description } : {} ),
				...( manifest.author ? { author: manifest.author } : {} ),
				...( manifest.modVersion ? { modVersion: manifest.modVersion } : {} ),
				formatVersion: manifest.version,
				size,
				sha256,
				file: `mods/${manifest.id}.flymod`,
			} );

		}

	}

	const repoManifest: RepoManifest = {
		format: REPO_FORMAT,
		version: REPO_VERSION,
		...( finalTitle ? { title: finalTitle } : {} ),
		...( finalDescription ? { description: finalDescription } : {} ),
		generated: new Date().toISOString(),
		items,
	};

	const { errors, warnings } = validateRepoManifest( repoManifest );
	if ( errors.length ) throw new Error( `repo.json не прошёл проверку:\n  ${errors.join( '\n  ' )}` );
	fs.writeFileSync( path.join( absOut, REPO_MANIFEST ), JSON.stringify( repoManifest, null, '\t' ) + '\n' );

	return { manifest: repoManifest, outDir: absOut, warnings };

}

export async function checkRepo( target: string ) {

	if ( ! fs.existsSync( target ) ) throw new Error( `путь не найден: ${target}` );
	const stat = fs.statSync( target );
	const baseDir = stat.isDirectory() ? target : path.dirname( target );
	const manifestPath = stat.isDirectory() ? path.join( target, REPO_MANIFEST ) : target;
	if ( ! fs.existsSync( manifestPath ) ) throw new Error( `не найден файл ${manifestPath}` );

	const raw = JSON.parse( fs.readFileSync( manifestPath, 'utf8' ) ) as unknown;
	const { errors, warnings } = validateRepoManifest( raw );
	const manifest = raw as RepoManifest;

	if ( manifest && typeof manifest === 'object' && Array.isArray( manifest.items ) ) {

		for ( let i = 0; i < manifest.items.length; i ++ ) {

			const item = manifest.items[ i ];
			if ( ! item || typeof item !== 'object' || typeof item.file !== 'string' ) continue;
			if ( item.file.startsWith( '/' ) || item.file.includes( '..' ) || item.file.includes( '\\' ) || item.file.includes( '://' ) ) continue;

			const filePath = path.join( baseDir, item.file );
			if ( ! fs.existsSync( filePath ) || ! fs.statSync( filePath ).isFile() ) {

				errors.push( `items[${i}]: не найден файл ${item.file}` );
				continue;

			}

			const actualSize = fs.statSync( filePath ).size;
			if ( actualSize !== item.size ) {

				errors.push( `items[${i}] (${item.file}): размер ${actualSize} Б, в repo.json указано ${item.size} Б` );

			}

			const actualHash = sha256File( filePath );
			if ( actualHash !== item.sha256 ) {

				errors.push( `items[${i}] (${item.file}): sha256 не совпадает` );

			}

			try {

				if ( item.type === 'map' ) {

					const pkg = await readPackage( filePath );
					const v = validateManifest( pkg.manifest, new Set( pkg.index.keys() ) );
					for ( const w of v.warnings ) warnings.push( `${item.file}: ${w}` );
					for ( const e of v.errors ) errors.push( `${item.file}: ${e}` );
					if ( pkg.manifest.id !== item.id ) errors.push( `${item.file}: id в пакете "${pkg.manifest.id}", а в repo.json "${item.id}"` );

				} else if ( item.type === 'mod' ) {

					const pkg = await readModPackage( filePath );
					const v = validateModManifest( pkg.manifest, new Set( pkg.index.keys() ) );
					for ( const w of v.warnings ) warnings.push( `${item.file}: ${w}` );
					for ( const e of v.errors ) errors.push( `${item.file}: ${e}` );
					if ( pkg.manifest.id !== item.id ) errors.push( `${item.file}: id в пакете "${pkg.manifest.id}", а в repo.json "${item.id}"` );

				}

			} catch ( e ) {

				errors.push( `${item.file}: ${( e as Error ).message}` );

			}

		}

	}

	return { manifest, errors, warnings };

}

function listFiles( root: string, dir = root, out: string[] = [] ): string[] {

	for ( const entry of fs.readdirSync( dir, { withFileTypes: true } ) ) {

		if ( entry.name === '.git' ) continue;
		const full = path.join( dir, entry.name );
		if ( entry.isDirectory() ) listFiles( root, full, out );
		else if ( entry.isFile() ) out.push( path.relative( root, full ).split( path.sep ).join( '/' ) );

	}

	return out.sort();

}

function canonicalJson( value: unknown ): string {

	if ( Array.isArray( value ) ) return `[${value.map( canonicalJson ).join( ',' )}]`;
	if ( value && typeof value === 'object' ) {

		const obj = value as Record<string, unknown>;
		const keys = Object.keys( obj ).filter( ( k ) => obj[ k ] !== undefined ).sort();
		return `{${keys.map( ( k ) => `${JSON.stringify( k )}:${canonicalJson( obj[ k ] )}` ).join( ',' )}}`;

	}

	return JSON.stringify( value );

}

// Возвращает true, если состав и содержимое каталога в nextDir полностью совпадают с prevDir
// (игнорируя только метку времени generated в repo.json).
export function isCatalogUnchanged( prevDir: string, nextDir: string ): boolean {

	if ( ! fs.existsSync( prevDir ) || ! fs.statSync( prevDir ).isDirectory() ) return false;
	if ( ! fs.existsSync( nextDir ) || ! fs.statSync( nextDir ).isDirectory() ) return false;

	const prevFiles = listFiles( prevDir );
	const nextFiles = listFiles( nextDir );
	if ( prevFiles.length !== nextFiles.length ) return false;
	for ( let i = 0; i < prevFiles.length; i ++ ) if ( prevFiles[ i ] !== nextFiles[ i ] ) return false;
	if ( ! nextFiles.includes( REPO_MANIFEST ) ) return false;

	try {

		const prevRaw = JSON.parse( fs.readFileSync( path.join( prevDir, REPO_MANIFEST ), 'utf8' ) ) as Record<string, unknown>;
		const nextRaw = JSON.parse( fs.readFileSync( path.join( nextDir, REPO_MANIFEST ), 'utf8' ) ) as Record<string, unknown>;
		if ( ! prevRaw || typeof prevRaw !== 'object' || Array.isArray( prevRaw ) ) return false;
		if ( ! nextRaw || typeof nextRaw !== 'object' || Array.isArray( nextRaw ) ) return false;
		const { generated: _pg, ...prevNorm } = prevRaw;
		const { generated: _ng, ...nextNorm } = nextRaw;
		if ( canonicalJson( prevNorm ) !== canonicalJson( nextNorm ) ) return false;

	} catch {

		return false;

	}

	for ( const rel of nextFiles ) {

		if ( rel === REPO_MANIFEST ) continue;
		const a = path.join( prevDir, rel );
		const b = path.join( nextDir, rel );
		if ( fs.statSync( a ).size !== fs.statSync( b ).size ) return false;
		if ( sha256File( a ) !== sha256File( b ) ) return false;

	}

	return true;

}
