import * as THREE from 'three';
import type { CFG } from '../config.ts';
import type { GameAudio } from '../audio.ts';
import type { Simulation } from '../physics/sim.ts';
import type { Banner } from '../render/hud.ts';
import type { VRMenu } from '../render/vrMenu.ts';
import type { VehicleManager } from '../vehicles/manager.ts';
import type { Vehicle } from '../vehicles/vehicles.ts';
import type { GameWorld } from '../world/world.ts';
import type { ModManifest } from './format.ts';
import { openFlymod, type Flymod } from './package.ts';
import { listMods, getMod, installMod, setModEnabled, deleteMod, downloadMod, type ModSummary } from './store.ts';
import type { ModActionOptions, ModApi, ModWorldApi, RegisteredModAction } from './api.ts';

export interface ModListItem {
	id: string;
	title: string;
	description: string;
	author: string;
	modVersion: string;
	size: number;
	enabled: boolean;
	active: boolean;
	error: string | null;
}

export interface ModHost {
	scene: THREE.Scene;
	renderer: THREE.WebGLRenderer;
	camera: THREE.PerspectiveCamera;
	menu: VRMenu;
	audio: GameAudio;
	banner: Banner;
	CFG: typeof CFG;
	getWorld(): GameWorld | null;
	getSim(): Simulation | null;
	getVehicles(): VehicleManager | null;
	getSeated(): Vehicle | null;
	getLookDirection( out: THREE.Vector3 ): THREE.Vector3;
	getGame(): unknown;
	onModsChange?: () => void;
}

interface ActionEntry extends RegisteredModAction {
	run: () => void | Promise<void>;
}

interface ModRuntime {
	id: string;
	title: string;
	pkg: Flymod;
	updates: { fn: ( dt: number ) => void; dead: boolean }[];
	worldLoads: ( ( world: ModWorldApi ) => void )[];
	worldUnloads: ( () => void )[];
	disposes: ( () => void )[];
	actions: ActionEntry[];
	assetUrls: string[];
	error: string | null;
}

const _zeroVec = new THREE.Vector3();

async function importModuleCode( code: string ): Promise<Record<string, unknown>> {

	if ( typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' ) {

		const url = URL.createObjectURL( new Blob( [ code ], { type: 'text/javascript' } ) );
		try {

			return await import( /* @vite-ignore */ url );

		} catch {

			// В Bun dynamic import(blob:) не поддерживается — откатываемся на data: URL
		} finally {

			URL.revokeObjectURL( url );

		}

	}

	const bytes = new TextEncoder().encode( code );
	let bin = '';
	for ( let i = 0; i < bytes.length; i += 0x8000 ) {

		bin += String.fromCharCode( ...bytes.subarray( i, i + 0x8000 ) );

	}

	const dataUrl = `data:text/javascript;base64,${btoa( bin )}`;
	return await import( /* @vite-ignore */ dataUrl );

}

export class ModManager {

	host: ModHost;
	runtimes: Map<string, ModRuntime>;
	installed: ModSummary[];
	errors: Map<string, string>;
	safeMode: boolean;

	constructor( host: ModHost ) {

		this.host = host;
		this.runtimes = new Map();
		this.installed = [];
		this.errors = new Map();
		this.safeMode = false;

	}

	private reportError( id: string, title: string, err: unknown ) {

		const msg = err instanceof Error ? err.message : String( err );
		console.error( `[mod:${id}]`, err );
		this.errors.set( id, msg );
		const rt = this.runtimes.get( id );
		if ( rt ) rt.error = msg;
		try {

			this.host.banner?.show( `Ошибка мода: ${title}`, msg, 4 );

		} catch { /* игнор */ }

	}

	private makeWorldApi( world: GameWorld ): ModWorldApi {

		const scene = this.host.scene;
		return {
			heightAt( x: number, z: number ) {

				return world.collision.ground ? world.collision.ground.at( x, z ) : 0;

			},
			baseHeightAt( x: number, z: number ) {

				return world.collision.ground ? world.collision.ground.baseAt( x, z ) : 0;

			},
			get bounds() {

				if ( world.bounds ) return world.bounds;
				const b = world.collision.bounds;
				return b ? { minX: b.minX, maxX: b.maxX, minZ: b.minZ, maxZ: b.maxZ } : null;

			},
			get scene() {

				return scene;

			},
			get group() {

				return world.group;

			},
			get raw() {

				return world;

			},
			removeBuildingsInRadius( x: number, z: number, radius: number ) {

				return world.removeBuildingsInRadius( x, z, radius );

			},
			removeTreesInRadius( x: number, z: number, radius: number ) {

				return world.removeTreesInRadius( x, z, radius );

			},
			carveCrater( opts ) {

				return world.carveCrater( opts );

			},
		};

	}

	private createApi( rt: ModRuntime ): ModApi {

		const host = this.host;
		const self = this;
		const pkg = rt.pkg;
		const modId = pkg.manifest.id;

		return {
			THREE,
			id: modId,
			manifest: pkg.manifest,
			readText: ( path: string ) => pkg.text( path ),
			readBytes: ( path: string ) => pkg.bytes( path ),
			async assetUrl( path: string, mime?: string ) {

				const u = await pkg.assetUrl( path, mime );
				rt.assetUrls.push( u );
				return u;

			},
			onUpdate( fn: ( dt: number ) => void ) {

				const rec = { fn, dead: false };
				rt.updates.push( rec );
				return () => {

					rec.dead = true;
					const i = rt.updates.indexOf( rec );
					if ( i >= 0 ) rt.updates.splice( i, 1 );

				};

			},
			onWorldLoad( fn: ( world: ModWorldApi ) => void ) {

				rt.worldLoads.push( fn );
				const w = host.getWorld();
				if ( w ) {

					try {

						fn( self.makeWorldApi( w ) );

					} catch ( e ) {

						self.reportError( modId, rt.title, e );

					}

				}

				return () => {

					const i = rt.worldLoads.indexOf( fn );
					if ( i >= 0 ) rt.worldLoads.splice( i, 1 );

				};

			},
			onWorldUnload( fn: () => void ) {

				rt.worldUnloads.push( fn );
				return () => {

					const i = rt.worldUnloads.indexOf( fn );
					if ( i >= 0 ) rt.worldUnloads.splice( i, 1 );

				};

			},
			onDispose( fn: () => void ) {

				rt.disposes.push( fn );
				return () => {

					const i = rt.disposes.indexOf( fn );
					if ( i >= 0 ) rt.disposes.splice( i, 1 );

				};

			},
			addAction( opts: ModActionOptions ) {

				const fullId = `${modId}:${opts.id}`;
				const entry: ActionEntry = {
					id: opts.id,
					fullId,
					modId,
					label: opts.label,
					icon: opts.icon,
					key: opts.key,
					run: opts.run,
				};
				const prev = rt.actions.findIndex( ( a ) => a.id === opts.id );
				if ( prev >= 0 ) rt.actions[ prev ] = entry;
				else rt.actions.push( entry );
				host.onModsChange?.();
				return () => {

					const i = rt.actions.indexOf( entry );
					if ( i >= 0 ) {

						rt.actions.splice( i, 1 );
						host.onModsChange?.();

					}

				};

			},
			ui: {
				showBanner( title: string, subtitle = '', seconds = 2.5 ) {

					host.banner?.show( title, subtitle, seconds );

				},
			},
			get audio() {

				return host.audio;

			},
			get world() {

				const w = host.getWorld();
				return w ? self.makeWorldApi( w ) : null;

			},
			player: {
				get position() {

					return host.getSim()?.player.pos ?? _zeroVec;

				},
				get velocity() {

					const seated = host.getSeated();
					if ( seated ) return seated.phys.vel;
					return host.getSim()?.player.vel ?? _zeroVec;

				},
				lookDirection( out = new THREE.Vector3() ) {

					return host.getLookDirection( out );

				},
				applyImpulse( v: THREE.Vector3 ) {

					const seated = host.getSeated();
					if ( seated ) {

						seated.phys.vel.add( v );
						return;

					}

					const sim = host.getSim();
					if ( sim ) sim.player.vel.add( v );

				},
			},
			raw: {
				get game() {

					return host.getGame();

				},
				get CFG() {

					return host.CFG;

				},
				get THREE() {

					return THREE;

				},
				get scene() {

					return host.scene;

				},
				get renderer() {

					return host.renderer;

				},
				get camera() {

					return host.camera;

				},
				get sim() {

					return host.getSim();

				},
				get vehicles() {

					return host.getVehicles();

				},
				get menu() {

					return host.menu;

				},
				get audio() {

					return host.audio;

				},
				get banner() {

					return host.banner;

				},
			},
		};

	}

	async activatePackage( pkg: Flymod ): Promise<boolean> {

		const id = pkg.manifest.id;
		const title = pkg.manifest.title;
		this.deactivateMod( id );
		this.errors.delete( id );

		const rt: ModRuntime = {
			id,
			title,
			pkg,
			updates: [],
			worldLoads: [],
			worldUnloads: [],
			disposes: [],
			actions: [],
			assetUrls: [],
			error: null,
		};
		this.runtimes.set( id, rt );

		try {

			const code = await pkg.text( pkg.manifest.entry );
			const mod = await importModuleCode( code );
			const def = mod.default as { activate?: unknown } | ( ( api: ModApi ) => unknown ) | undefined;
			const fn = typeof mod.activate === 'function'
				? mod.activate
				: typeof def === 'function'
					? def
					: def && typeof def.activate === 'function'
						? def.activate.bind( def )
						: null;
			if ( ! fn ) throw new Error( `в ${pkg.manifest.entry} нет activate(api)` );
			const api = this.createApi( rt );
			const res = await ( fn as ( api: ModApi ) => unknown )( api );
			if ( typeof res === 'function' ) rt.disposes.push( res as () => void );
			else if ( res && typeof ( res as { dispose?: unknown } ).dispose === 'function' ) {

				rt.disposes.push( () => ( res as { dispose(): void } ).dispose() );

			}

			this.host.onModsChange?.();
			return true;

		} catch ( e ) {

			this.reportError( id, title, e );
			this.deactivateMod( id );
			this.host.onModsChange?.();
			return false;

		}

	}

	deactivateMod( id: string ) {

		const rt = this.runtimes.get( id );
		if ( ! rt ) return;
		this.runtimes.delete( id );

		for ( const fn of rt.disposes ) {

			try {

				fn();

			} catch ( e ) {

				this.reportError( id, rt.title, e );

			}

		}

		for ( const u of rt.assetUrls ) {

			try {

				URL.revokeObjectURL( u );

			} catch { /* игнор */ }

		}

		rt.updates.length = 0;
		rt.worldLoads.length = 0;
		rt.worldUnloads.length = 0;
		rt.disposes.length = 0;
		rt.actions.length = 0;
		rt.assetUrls.length = 0;
		this.host.onModsChange?.();

	}

	disposeAll() {

		for ( const id of [ ...this.runtimes.keys() ] ) this.deactivateMod( id );

	}

	update( dt: number ) {

		for ( const rt of [ ...this.runtimes.values() ] ) {

			for ( const rec of [ ...rt.updates ] ) {

				if ( rec.dead ) continue;
				try {

					rec.fn( dt );

				} catch ( e ) {

					rec.dead = true;
					this.reportError( rt.id, rt.title, e );

				}

			}

		}

	}

	notifyWorldLoad( world: GameWorld ) {

		const wApi = this.makeWorldApi( world );
		for ( const rt of [ ...this.runtimes.values() ] ) {

			for ( const fn of [ ...rt.worldLoads ] ) {

				try {

					fn( wApi );

				} catch ( e ) {

					this.reportError( rt.id, rt.title, e );

				}

			}

		}

	}

	notifyWorldUnload() {

		for ( const rt of [ ...this.runtimes.values() ] ) {

			for ( const fn of [ ...rt.worldUnloads ] ) {

				try {

					fn();

				} catch ( e ) {

					this.reportError( rt.id, rt.title, e );

				}

			}

		}

	}

	actions(): RegisteredModAction[] {

		const out: RegisteredModAction[] = [];
		for ( const rt of this.runtimes.values() ) {

			for ( const a of rt.actions ) {

				out.push( { id: a.id, fullId: a.fullId, modId: a.modId, label: a.label, icon: a.icon, key: a.key } );

			}

		}

		return out;

	}

	runAction( idOrFullId: string ): boolean {

		for ( const rt of this.runtimes.values() ) {

			const a = rt.actions.find( ( it ) => it.fullId === idOrFullId || it.id === idOrFullId );
			if ( ! a ) continue;
			try {

				const res = a.run();
				if ( res && typeof ( res as Promise<void> ).catch === 'function' ) {

					( res as Promise<void> ).catch( ( e ) => this.reportError( rt.id, rt.title, e ) );

				}

			} catch ( e ) {

				this.reportError( rt.id, rt.title, e );

			}

			return true;

		}

		return false;

	}

	runKey( code: string ): boolean {

		for ( const rt of this.runtimes.values() ) {

			const a = rt.actions.find( ( it ) => it.key === code );
			if ( a ) return this.runAction( a.fullId );

		}

		return false;

	}

	async refreshInstalled() {

		this.installed = await listMods();
		this.host.onModsChange?.();
		return this.installed;

	}

	list(): ModListItem[] {

		return this.installed.map( ( m ) => ( {
			id: m.id,
			title: m.title,
			description: m.description,
			author: m.author,
			modVersion: m.modVersion,
			size: m.size,
			enabled: ! this.safeMode && m.enabled,
			active: this.runtimes.has( m.id ),
			error: this.errors.get( m.id ) || null,
		} ) ).sort( ( a, b ) => a.title.localeCompare( b.title, 'ru' ) );

	}

	async installBlob( blob: Blob, opts?: { enabled?: boolean } ): Promise<ModManifest> {

		const m = await installMod( blob, opts );
		await this.refreshInstalled();
		if ( ! this.safeMode && ( opts?.enabled ?? true ) ) {

			const pkg = await openFlymod( blob );
			await this.activatePackage( pkg );

		}

		return m;

	}

	async installFromUrl( url: string, onProgress?: ( f: number ) => void ): Promise<ModManifest> {

		const blob = await downloadMod( url, onProgress );
		return this.installBlob( blob, { enabled: true } );

	}

	async setEnabled( id: string, enabled: boolean ): Promise<boolean> {

		const inDb = await setModEnabled( id, enabled ).catch( () => false );
		if ( ! inDb ) return false;

		await this.refreshInstalled();
		if ( enabled && ! this.safeMode ) {

			const rec = await getMod( id ).catch( () => undefined );
			if ( rec ) await this.activatePackage( await openFlymod( rec.blob ) );

		} else {

			this.deactivateMod( id );

		}

		this.host.onModsChange?.();
		return true;

	}

	async uninstall( id: string ) {

		this.deactivateMod( id );
		this.errors.delete( id );
		await deleteMod( id );
		await this.refreshInstalled();

	}

	async startup( { safeMode = false }: { safeMode?: boolean } = {} ) {

		this.safeMode = safeMode;
		await this.refreshInstalled();

		if ( ! safeMode ) {

			for ( const m of this.installed ) {

				if ( ! m.enabled ) continue;
				if ( this.runtimes.has( m.id ) ) continue;
				try {

					const rec = await getMod( m.id );
					if ( rec ) await this.activatePackage( await openFlymod( rec.blob ) );

				} catch ( e ) {

					this.reportError( m.id, m.title, e );

				}

			}

		}

		this.host.onModsChange?.();

	}

}
