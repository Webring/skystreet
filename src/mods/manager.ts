import * as THREE from 'three';
import type { CFG } from '../config.ts';
import type { GameAudio } from '../audio.ts';
import type { Simulation } from '../physics/sim.ts';
import type { Banner } from '../render/hud.ts';
import type { VRMenu } from '../render/vrMenu.ts';
import type { VehicleManager } from '../vehicles/manager.ts';
import type { Vehicle } from '../vehicles/vehicles.ts';
import type { GameWorld } from '../world/world.ts';
import { VERSION, type ModManifest } from './format.ts';
import { openFlymod, type Flymod } from './package.ts';
import { listMods, getMod, installMod, setModEnabled, deleteMod, downloadMod, type ModSummary } from './store.ts';
import type { BuiltinMod, ModActionOptions, ModApi, ModMapMarkerOptions, ModWorldApi, RegisteredModAction } from './api.ts';
import type { MapMarker } from '../render/worldMap.ts';
import { MOD_LIB } from './lib.ts';
import { Registry } from '../content/registry.ts';
import { spawnsOf, type HeroDef, type SkinDef, type VehicleDef } from '../content/types.ts';
import { GADGETS } from '../render/handModel.ts';
import { checkSkin } from '../skins/skins.ts';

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
	builtin: boolean;
	icon: string;
	sha256?: string;
	sourceRepo?: string;
}

export interface ModPrefs {
	get( key: string ): string | null;
	set( key: string, value: string ): void;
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
	prefs?: ModPrefs;
	onModsChange?: () => void;
	map?: {
		addMarker( marker: MapMarker ): () => void;
	};
}

interface ActionEntry extends RegisteredModAction {
	run: () => void | Promise<void>;
}

interface ModRuntime {
	id: string;
	title: string;
	manifest: ModManifest;
	pkg: Flymod | null;
	builtin: boolean;
	rank: number;
	updates: { fn: ( dt: number ) => void; dead: boolean }[];
	worldLoads: ( ( world: ModWorldApi ) => void )[];
	worldUnloads: ( () => void )[];
	disposes: ( () => void )[];
	actions: ActionEntry[];
	markers: Map<string, { marker: MapMarker; disposeHost?: () => void }>;
	assetUrls: string[];
	error: string | null;
}

const _zeroVec = new THREE.Vector3();
const BUILTIN_OFF = 'builtinOff';

function requireFn( def: object, key: string, what: string ) {

	if ( typeof ( def as Record<string, unknown> )[ key ] !== 'function' ) throw new Error( `${what}: нужна функция ${key}()` );

}

function requireStr( def: object, key: string, what: string ) {

	const v = ( def as Record<string, unknown> )[ key ];
	if ( typeof v !== 'string' || ! v ) throw new Error( `${what}: нужна строка ${key}` );

}

function checkHero( def: HeroDef ) {

	const what = `герой «${def?.id}»`;
	requireStr( def, 'id', what );
	requireStr( def, 'name', what );
	requireStr( def, 'icon', what );
	requireFn( def, 'create', what );
	if ( ! def.hints || typeof def.hints.vr !== 'string' || typeof def.hints.pc !== 'string' ) throw new Error( `${what}: нужны hints.vr и hints.pc` );
	if ( ! def.look || typeof def.look.glove !== 'number' || typeof def.look.cuff !== 'number' ) throw new Error( `${what}: нужен look { glove, cuff, gadget }` );
	if ( def.look.gadget !== null && ! GADGETS.includes( def.look.gadget ) ) throw new Error( `${what}: look.gadget должен быть null или одним из ${GADGETS.join( ', ' )}` );

}

function checkVehicle( def: VehicleDef ) {

	const what = `транспорт «${def?.id}»`;
	requireStr( def, 'id', what );
	requireStr( def, 'label', what );
	requireStr( def, 'icon', what );
	requireFn( def, 'create', what );
	if ( ! def.hints || typeof def.hints.vr !== 'string' || typeof def.hints.pc !== 'string' ) throw new Error( `${what}: нужны hints.vr и hints.pc` );
	if ( def.spawns && ( ! Array.isArray( def.spawns ) || ! def.spawns.length ) ) throw new Error( `${what}: spawns должен быть непустым списком` );

}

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
	builtins: BuiltinMod[];
	builtinOff: Set<string>;
	heroes: Registry<HeroDef>;
	vehicles: Registry<VehicleDef>;
	skins: Registry<SkinDef>;
	seq: number;

	constructor( host: ModHost, builtins: BuiltinMod[] = [] ) {

		this.host = host;
		this.runtimes = new Map();
		this.installed = [];
		this.errors = new Map();
		this.safeMode = false;
		this.builtins = builtins;
		this.builtinOff = new Set();
		this.heroes = new Registry( 'Герой' );
		this.vehicles = new Registry( 'Транспорт' );
		this.skins = new Registry( 'Скин' );
		this.seq = 0;

	}

	isBuiltin( id: string ) {

		return this.builtins.some( ( b ) => b.id === id );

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
		const modId = rt.manifest.id;
		const pkg = () => {

			if ( ! rt.pkg ) throw new Error( `у встроенного мода ${modId} нет файлов` );
			return rt.pkg;

		};
		const needV2 = ( what: string ) => {

			if ( rt.manifest.version < 2 ) throw new Error( `${what}: в manifest.json нужен "version": 2` );

		};

		return {
			THREE,
			id: modId,
			manifest: rt.manifest,
			readText: ( path: string ) => pkg().text( path ),
			readBytes: ( path: string ) => pkg().bytes( path ),
			async assetUrl( path: string, mime?: string ) {

				const u = await pkg().assetUrl( path, mime );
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
			map: {
				addMarker( opts: ModMapMarkerOptions ) {

					const fullId = `${modId}:${opts.id}`;
					const prev = rt.markers.get( fullId );
					if ( prev ) {

						prev.disposeHost?.();
						rt.markers.delete( fullId );

					}

					const marker: MapMarker = {
						id: fullId,
						x: opts.x,
						z: opts.z,
						label: opts.label,
						color: opts.color,
						icon: opts.icon,
					};
					const disposeHost = host.map?.addMarker( marker );
					rt.markers.set( fullId, { marker, disposeHost } );
					let disposed = false;
					const dispose = () => {

						if ( disposed ) return;
						disposed = true;
						const cur = rt.markers.get( fullId );
						if ( cur?.marker !== marker ) return;
						cur.disposeHost?.();
						rt.markers.delete( fullId );

					};
					return dispose;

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
			lib: MOD_LIB,
			registerHero( def: HeroDef ) {

				needV2( 'registerHero' );
				checkHero( def );
				const off = self.heroes.add( def, modId, rt.rank );
				rt.disposes.push( off );
				return off;

			},
			registerVehicle( def: VehicleDef ) {

				needV2( 'registerVehicle' );
				checkVehicle( def );
				const taken = new Set( self.vehicles.list().flatMap( ( v ) => [ v.id, ...spawnsOf( v ).map( ( s ) => s.id ) ] ) );
				for ( const s of spawnsOf( def ) ) if ( s.id !== def.id && taken.has( s.id ) ) throw new Error( `транспорт «${def.id}»: вариант «${s.id}» уже занят` );
				const off = self.vehicles.add( def, modId, rt.rank );
				rt.disposes.push( off );
				return off;

			},
			registerSkin( def: SkinDef ) {

				needV2( 'registerSkin' );
				checkSkin( def );
				const off = self.skins.add( { ...def, colors: [ ...def.colors ] }, modId, rt.rank );
				rt.disposes.push( off );
				return off;

			},
		};

	}

	async activatePackage( pkg: Flymod ): Promise<boolean> {

		return this.activate( pkg.manifest, pkg, false, 1000 + this.seq ++, async () => {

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
			return fn as ( api: ModApi ) => unknown;

		} );

	}

	activateBuiltin( b: BuiltinMod ) {

		const manifest: ModManifest = { format: 'flymod', version: VERSION, id: b.id, title: b.title, description: b.description, author: 'Skystreet', entry: 'builtin' };
		return this.activate( manifest, null, true, this.builtins.indexOf( b ), async () => ( api: ModApi ) => b.activate( api ) );

	}

	private async activate( manifest: ModManifest, pkg: Flymod | null, builtin: boolean, rank: number, load: () => Promise<( api: ModApi ) => unknown> ): Promise<boolean> {

		const id = manifest.id;
		const title = manifest.title;
		this.deactivateMod( id );
		this.errors.delete( id );

		const rt: ModRuntime = {
			id,
			title,
			manifest,
			pkg,
			builtin,
			rank,
			updates: [],
			worldLoads: [],
			worldUnloads: [],
			disposes: [],
			actions: [],
			markers: new Map(),
			assetUrls: [],
			error: null,
		};
		this.runtimes.set( id, rt );

		try {

			const fn = await load();
			const api = this.createApi( rt );
			const res = await fn( api );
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

		for ( const entry of rt.markers.values() ) {

			try {

				entry.disposeHost?.();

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
		rt.markers.clear();
		rt.assetUrls.length = 0;
		this.host.onModsChange?.();

	}

	mapMarkers(): MapMarker[] {

		const out: MapMarker[] = [];
		for ( const rt of this.runtimes.values() ) {

			for ( const entry of rt.markers.values() ) out.push( entry.marker );

		}

		return out;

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

		const own: ModListItem[] = this.installed.map( ( m ) => ( {
			id: m.id,
			title: m.title,
			description: m.description,
			author: m.author,
			modVersion: m.modVersion,
			size: m.size,
			enabled: ! this.safeMode && m.enabled,
			active: this.runtimes.has( m.id ),
			error: this.errors.get( m.id ) || null,
			builtin: false,
			icon: 'hub',
			...( m.sha256 ? { sha256: m.sha256 } : {} ),
			...( m.sourceRepo ? { sourceRepo: m.sourceRepo } : {} ),
		} ) ).sort( ( a, b ) => a.title.localeCompare( b.title, 'ru' ) );
		const builtin: ModListItem[] = this.builtins.map( ( b ) => ( {
			id: b.id,
			title: b.title,
			description: b.description,
			author: 'Skystreet',
			modVersion: '',
			size: 0,
			enabled: ! this.builtinOff.has( b.id ),
			active: this.runtimes.has( b.id ),
			error: this.errors.get( b.id ) || null,
			builtin: true,
			icon: b.icon,
		} ) );
		return [ ...builtin, ...own ];

	}

	canDisable( id: string ) {

		const heroes = this.heroes.list();
		return ! heroes.length || heroes.some( ( h ) => this.heroes.owner( h.id ) !== id );

	}

	private assertCanDisable( id: string ) {

		if ( ! this.canDisable( id ) ) throw new Error( 'это последний мод с героями: без героя играть нельзя' );

	}

	private saveBuiltinOff() {

		this.host.prefs?.set( BUILTIN_OFF, JSON.stringify( [ ...this.builtinOff ] ) );

	}

	private loadBuiltinOff() {

		const raw = this.host.prefs?.get( BUILTIN_OFF );
		if ( ! raw ) return;
		let ids: unknown;
		try {

			ids = JSON.parse( raw );

		} catch ( e ) {

			console.warn( 'Список выключенных встроенных модов не читается, все включены', e );
			return;

		}

		if ( Array.isArray( ids ) ) for ( const id of ids ) if ( this.isBuiltin( id ) ) this.builtinOff.add( id );

	}

	async installBlob( blob: Blob, opts?: { enabled?: boolean; sha256?: string; sourceRepo?: string; expectedId?: string } ): Promise<ModManifest> {

		const head = await openFlymod( blob );
		if ( opts?.expectedId !== undefined && head.manifest.id !== opts.expectedId ) {

			throw new Error( `id мода в архиве («${head.manifest.id}») не совпадает с каталогом («${opts.expectedId}»)` );

		}

		if ( head.manifest.id.startsWith( 'builtin-' ) ) throw new Error( `id «${head.manifest.id}»: имена builtin-* заняты встроенными модами` );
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

		if ( ! enabled ) this.assertCanDisable( id );
		const b = this.builtins.find( ( q ) => q.id === id );
		if ( b ) {

			if ( enabled ) this.builtinOff.delete( id );
			else this.builtinOff.add( id );
			this.saveBuiltinOff();
			if ( enabled ) await this.activateBuiltin( b );
			else this.deactivateMod( id );
			this.host.onModsChange?.();
			return true;

		}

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

		if ( this.isBuiltin( id ) ) throw new Error( 'встроенный мод не удаляется, его можно только выключить' );
		this.assertCanDisable( id );
		this.deactivateMod( id );
		this.errors.delete( id );
		await deleteMod( id );
		await this.refreshInstalled();

	}

	async startup( { safeMode = false }: { safeMode?: boolean } = {} ) {

		this.safeMode = safeMode;
		this.loadBuiltinOff();
		for ( const b of this.builtins ) if ( ! this.builtinOff.has( b.id ) ) await this.activateBuiltin( b );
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
