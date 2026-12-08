import type * as THREE from 'three';
import type { CFG } from '../config.ts';
import type { GameAudio } from '../audio.ts';
import type { CraterOptions } from '../physics/heightfield.ts';
import type { Simulation } from '../physics/sim.ts';
import type { Banner } from '../render/hud.ts';
import type { VRMenu } from '../render/vrMenu.ts';
import type { VehicleManager } from '../vehicles/manager.ts';
import type { GameWorld, RemovedBuildings, RemovedTrees, CarvedCrater } from '../world/world.ts';
import type { ModManifest } from './format.ts';
import type { HeroDef, SkinDef, VehicleDef } from '../content/types.ts';
import type { ModLib } from './lib.ts';

export interface ModActionOptions {
	id: string;
	label: string;
	icon?: string;
	key?: string;
	run: () => void | Promise<void>;
}

export interface RegisteredModAction {
	id: string;
	fullId: string;
	modId: string;
	label: string;
	icon?: string;
	key?: string;
}

export interface ModWorldApi {
	heightAt( x: number, z: number ): number;
	baseHeightAt( x: number, z: number ): number;
	readonly bounds: { minX: number; maxX: number; minZ: number; maxZ: number } | null;
	readonly scene: THREE.Scene;
	readonly group: THREE.Group;
	readonly raw: GameWorld;
	removeBuildingsInRadius( x: number, z: number, radius: number ): RemovedBuildings;
	removeTreesInRadius( x: number, z: number, radius: number ): RemovedTrees;
	carveCrater( opts: CraterOptions ): CarvedCrater;
}

export interface ModPlayerApi {
	readonly position: THREE.Vector3;
	readonly velocity: THREE.Vector3;
	lookDirection( out?: THREE.Vector3 ): THREE.Vector3;
	applyImpulse( v: THREE.Vector3 ): void;
}

export interface ModRawEscapeHatch {
	readonly game: unknown;
	readonly CFG: typeof CFG;
	readonly THREE: typeof THREE;
	readonly scene: THREE.Scene;
	readonly renderer: THREE.WebGLRenderer;
	readonly camera: THREE.PerspectiveCamera;
	readonly sim: Simulation | null;
	readonly vehicles: VehicleManager | null;
	readonly menu: VRMenu;
	readonly audio: GameAudio;
	readonly banner: Banner;
}

export interface ModMapMarkerOptions {
	id: string;
	x: number;
	z: number;
	label?: string;
	color?: string;
	icon?: string;
}

export interface ModMapApi {
	addMarker( opts: ModMapMarkerOptions ): () => void;
}

export interface ModApi {
	readonly THREE: typeof THREE;
	readonly id: string;
	readonly manifest: ModManifest;
	readText( path: string ): Promise<string>;
	readBytes( path: string ): Promise<Uint8Array<ArrayBuffer>>;
	assetUrl( path: string, mime?: string ): Promise<string>;
	onUpdate( fn: ( dt: number ) => void ): () => void;
	onWorldLoad( fn: ( world: ModWorldApi ) => void ): () => void;
	onWorldUnload( fn: () => void ): () => void;
	onDispose( fn: () => void ): () => void;
	addAction( opts: ModActionOptions ): () => void;
	readonly ui: {
		showBanner( title: string, subtitle?: string, seconds?: number ): void;
	};
	readonly map: ModMapApi;
	readonly audio: GameAudio;
	readonly world: ModWorldApi | null;
	readonly player: ModPlayerApi;
	readonly raw: ModRawEscapeHatch;
	readonly lib: ModLib;
	registerHero( def: HeroDef ): () => void;
	registerVehicle( def: VehicleDef ): () => void;
	registerSkin( def: SkinDef ): () => void;
}

export interface BuiltinMod {
	id: string;
	title: string;
	description: string;
	icon: string;
	activate( api: ModApi ): void;
}

const KEY_LABELS: Record<string, string> = {
	Space: 'Space',
	Enter: 'Enter',
	Escape: 'Esc',
	Backspace: 'Backspace',
	Tab: 'Tab',
	ArrowUp: '↑',
	ArrowDown: '↓',
	ArrowLeft: '←',
	ArrowRight: '→',
	ShiftLeft: 'Shift',
	ShiftRight: 'Shift',
	ControlLeft: 'Ctrl',
	ControlRight: 'Ctrl',
	AltLeft: 'Alt',
	AltRight: 'Alt',
	Backquote: '`',
	Minus: '-',
	Equal: '=',
	BracketLeft: '[',
	BracketRight: ']',
	Semicolon: ';',
	Quote: "'",
	Comma: ',',
	Period: '.',
	Slash: '/',
	Backslash: '\\',
};

// Короткая подпись клавиши для HUD по KeyboardEvent.code ('KeyU' → 'U', 'Digit5' → '5')
export function formatKeyLabel( code: string ): string {

	if ( code.startsWith( 'Key' ) && code.length === 4 ) return code.slice( 3 );
	if ( code.startsWith( 'Digit' ) && code.length === 6 ) return code.slice( 5 );
	if ( code.startsWith( 'Numpad' ) && code.length === 7 ) return 'Num' + code.slice( 6 );
	return KEY_LABELS[ code ] ?? code;

}
