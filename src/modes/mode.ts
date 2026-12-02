import type * as THREE from 'three';
import type { Simulation } from '../physics/sim.ts';
import type { Input } from '../physics/input.ts';
import type { Hook } from '../physics/hook.ts';
import type { HeroId } from './heroes.ts';

// Что режим показывает на HUD: состояние словами и запас газа (у Разведчика)
export interface ModeStatus { state: string; gas?: number }

// Режим героя. Simulation зовёт update раз в кадр, а forces и constraints — на каждом подшаге физики.
export interface Mode {
	name: HeroId;
	label: string;
	hooks: Hook[]; // тросы для отрисовки
	allowJump: boolean;
	jumpSpeed?: number;
	allowWalk?: boolean;
	airControlScale?: number; // доля управления стиком в воздухе
	canCrawl?: boolean; // хват у стены — лазание (WallCrawl)
	crawlGrip?( input: Input, i: number ): boolean; // может ли рука i держаться за стену
	enter( sim: Simulation ): void;
	exit( sim: Simulation ): void;
	gravityScale( sim: Simulation, input: Input ): number;
	update( sim: Simulation, input: Input, dt: number ): void;
	// true — режим сам считает сопротивление воздуха
	forces( sim: Simulation, input: Input, h: number, acc: THREE.Vector3 ): boolean;
	constraints( sim: Simulation, input: Input, h: number ): void;
	status( sim?: Simulation ): ModeStatus;
}
