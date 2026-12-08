import type * as THREE from 'three';
import type { Config } from '../config.ts';
import type { Mode } from '../modes/mode.ts';
import type { Hook } from '../physics/hook.ts';
import type { Input } from '../physics/input.ts';
import type { Simulation } from '../physics/sim.ts';
import type { Belt } from '../render/belt.ts';
import type { HandLook, HandModel } from '../render/handModel.ts';
import type { VehicleManager } from '../vehicles/manager.ts';
import type { Vehicle } from '../vehicles/vehicles.ts';
import type { GameWorld } from '../world/world.ts';

export interface Hints {
	vr: string;
	pc: string;
}

export interface CableStyle {
	color: number;
	tipColor: number;
	radius: number;
}

export interface HeroSettings {
	web: { range: number; len: number };
}

export interface HeroFrame {
	dt: number;
	vr: boolean;
	seated: boolean;
	sim: Simulation;
	mode: Mode;
	input: Input;
	world: GameWorld;
	hands: HandModel[];
	belt: Belt;
	haptic( side: number, value: number, ms: number ): void;
}

export interface HeroGear {
	belt: 'odm' | 'bat' | null;
	holsterGun: boolean;
	holsterGlow: boolean;
	gunHand: number;
	cape: boolean;
	gas: boolean;
	leftLed: number | null;
}

export interface HeroDef {
	id: string;
	name: string;
	tagline: string;
	icon: string;
	hints: Hints;
	look: HandLook;
	cable?: CableStyle;
	desktop?: 'odm';
	create( cfg: Config ): Mode;
	prepare?( mode: Mode, vr: boolean ): void;
	settings?( mode: Mode, s: HeroSettings ): void;
	turnLocked?( mode: Mode ): boolean;
	cables?( mode: Mode ): { hook: Hook; hand: number }[];
	cableOrigin?( f: HeroFrame, hand: number, out: THREE.Vector3 ): THREE.Vector3 | null;
	gear?( f: HeroFrame, gear: HeroGear ): void;
	frame?( f: HeroFrame ): void;
}

export interface VehicleSpawn {
	id: string;
	label: string;
	icon: string;
}

export interface VehicleDef {
	id: string;
	label: string;
	icon: string;
	hints: Hints;
	spawns?: VehicleSpawn[];
	create( cfg: Config ): Vehicle;
	spawn?( m: VehicleManager, v: Vehicle, feet: THREE.Vector3, yaw: number, variant: string ): void;
}

export interface SkinDef {
	id: string;
	name: string;
	icon?: string;
	helmet: string;
	suit: string;
	colors: string[];
}

export function spawnsOf( def: VehicleDef ): VehicleSpawn[] {

	return def.spawns ?? [ { id: def.id, label: def.label, icon: def.icon } ];

}
