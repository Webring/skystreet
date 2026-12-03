import * as THREE from 'three';
import { CFG, type Config } from '../config.ts';
import type { CarPhysics, FlyCarPhysics, HeliPhysics, AeroPhysics, UfoPhysics, VehicleControls } from './physics.ts';
import { GRAB, type GrabControl, type PokeButton } from './controls.ts';
import { makeLabel, type Screen } from './parts.ts';
import { FlightState, type makePanel } from './instruments.ts';
import type { CollisionWorld } from '../physics/collision.ts';
import type { Input } from '../physics/input.ts';

export type VehiclePhysics = CarPhysics | FlyCarPhysics | HeliPhysics | AeroPhysics | UfoPhysics;
export type Panel = ReturnType<typeof makePanel>;
export type EngineSound = 'car' | 'heli' | 'plane' | 'ufo';
export interface EngineState { sound: EngineSound; rpm: number; load: number }

export interface VehicleParts {
	group: THREE.Group;
	controls: GrabControl[];
	buttons?: PokeButton[];
	screen: Screen;
	seatEye: THREE.Vector3;
	exitPoint: THREE.Vector3;
	entry: THREE.Vector3;
	labelY: number;
	gauges?: Panel;
	cluster?: Panel;
	dash?: Screen;
}

export interface VehicleFx {
	banner( title: string, subtitle: string, seconds: number ): void;
	click( freq: number, dur: number, gain: number ): void;
	burst( opts: { freq: number; dur: number; gain: number; type?: BiquadFilterType } ): void;
	kick( side: number, value: number ): void;
	both( value: number ): void;
}

export interface Spot {
	x: number;
	z: number;
	top: number;
}

const _hand = new THREE.Vector3();

// Транспорт целиком: физика + модель с кабиной + органы управления + приборы.
// Модели процедурные, гражданские: хэтчбек, летающая машина с выдвижными крыльями,
// лёгкий вертолёт, лёгкий самолёт, прогулочная «тарелка».
export class Vehicle {

	kind: string;
	label: string;
	cfg: Config;
	phys: VehiclePhysics;
	group: THREE.Group;
	controls: GrabControl[];
	buttons: PokeButton[];
	screen: Screen;
	seatEye: THREE.Vector3;
	exitPoint: THREE.Vector3;
	entry: THREE.Vector3;
	labelY: number;
	gauges?: Panel;
	cluster?: Panel;
	dash?: Screen;
	occupied: boolean;
	held: ( GrabControl | null )[];
	ctl: VehicleControls;
	prompt: THREE.Sprite;
	screenTimer: number;
	time: number;
	flight: FlightState;
	altM?: number; // высота над землёй (считает VehicleManager)
	runway?: number; // самолёт на земле: сколько метров свободно для разбега
	fx: VehicleFx | null;
	horn: 'a' | 'x' | null;
	reach: number;
	spawnDist: number;
	groundFirst: boolean;

	constructor( phys: VehiclePhysics, parts: VehicleParts, cfg: Config = CFG ) {

		this.kind = '';
		this.label = '';
		this.cfg = cfg;
		this.phys = phys;
		this.group = parts.group;
		this.controls = parts.controls;
		this.buttons = parts.buttons ?? [];
		this.screen = parts.screen;
		this.seatEye = parts.seatEye;
		this.exitPoint = parts.exitPoint;
		this.entry = parts.entry;
		this.labelY = parts.labelY;
		this.gauges = parts.gauges;
		this.cluster = parts.cluster;
		this.dash = parts.dash;
		this.group.matrixAutoUpdate = true;
		this.occupied = false;
		this.held = [ null, null ];
		this.ctl = {};
		this.prompt = makeLabel( 'B — сесть' );
		this.prompt.position.y = this.labelY;
		this.group.add( this.prompt );
		this.screenTimer = 0;
		this.time = 0;
		this.flight = new FlightState(); // для стрелочных приборов
		this.fx = null;
		this.horn = null;
		this.reach = 1.2; // у вертолёта и тарелки дверь дальше от центра
		this.spawnDist = 8.5;
		this.groundFirst = false;

	}

	get car(): CarPhysics | null {

		return null;

	}

	get flying() {

		return false;

	}

	place( pos: THREE.Vector3, yaw: number, airborne = false, speed = 0 ) {

		( this.phys as AeroPhysics ).place( pos, yaw, airborne, speed ); // машине и НЛО лишние аргументы не нужны
		this.placed( airborne );
		this.sync( 0 );

	}

	placed( _airborne: boolean ) {}

	restHeight( spot: Spot, drop: number, feet: THREE.Vector3 ) {

		return { y: drop < 4 ? spot.top + 1.8 : feet.y + 1.5, airborne: false };

	}

	// Точки в мире
	worldPoint( local: THREE.Vector3, out: THREE.Vector3 ) {

		return out.copy( local ).applyMatrix4( this.group.matrixWorld );

	}

	enter() {

		this.occupied = true;
		this.prompt.visible = false;
		this.entered();

	}

	entered() {}

	exit() {

		this.occupied = false;
		for ( let s = 0; s < 2; s ++ ) this.releaseHand( s );
		this.exited();
		this.ctl = {};

	}

	exited() {}

	enterBanner( hint: string ): [ string, string, number ] {

		return [ this.label, hint, 4 ];

	}

	releaseHand( side: number ) {

		const c = this.held[ side ];
		if ( ! c ) return;
		c.release( side );
		this.held[ side ] = null;

	}

	// Хватаемся за ручки в кабине (только VR)
	updateGrabs( input: Input ) {

		for ( let s = 0; s < 2; s ++ ) {

			const h = input.hands[ s ];
			if ( ! h.connected ) {

				this.releaseHand( s );
				continue;

			}

			this.group.worldToLocal( _hand.copy( h.pos ) );
			if ( this.held[ s ] ) {

				if ( h.grip < 0.35 ) this.releaseHand( s );
				else this.held[ s ]!.drag( s, _hand );

			} else if ( h.gripDown ) {

				let best: GrabControl | null = null, bestD = GRAB.radius;
				for ( const c of this.controls ) {

					const d = c.distance( _hand );
					if ( d < bestD ) {

						bestD = d;
						best = c;

					}

				}

				if ( best ) {

					best.grab( s, _hand );
					this.held[ s ] = best;
					this.fx?.kick( s, 0.3 );

				}

			}

		}

	}

	// Кнопки в кабине нажимаем кончиком пальца (tips — мировые позиции кончиков указательных)
	updatePokes( tips: ( THREE.Vector3 | null )[], dt: number ) {

		for ( const b of this.buttons ) {

			let pressed = false;
			for ( const t of tips ) {

				if ( ! t ) continue;
				this.group.worldToLocal( _hand.copy( t ) );
				if ( b.poke( _hand, dt ) ) pressed = true;

			}

			if ( pressed ) {

				this.press( b );
				this.fx?.kick( 1, 0.4 );

			}

		}

	}

	press( _b: PokeButton ) {}

	// Собрать управление: руки на ручках (VR) → стики контроллеров → клавиатура.
	// keys — нажатые клавиши (на ПК), в шлеме — null
	readControls( _input: Input, _dt: number, _keys: Set<string> | null ) {

		throw new Error( `транспорт «${this.kind}»: нет readControls()` );

	}

	idleControls( _dt: number ) {

		this.ctl = {};

	}

	step( world: CollisionWorld, dt: number ) {

		this.phys.step( world, this.ctl, dt );

	}

	animate( _dt: number ) {}

	gaugeBody(): { quat: THREE.Quaternion; vel: THREE.Vector3 } {

		return this.phys;

	}

	gaugeRpm() {

		return this.car?.rpm ?? 0;

	}

	drawDash() {}

	sync( dt: number ) {

		const p = this.phys;
		this.time += dt;
		this.group.position.copy( p.pos );
		this.group.quaternion.copy( p.quat );
		this.animate( dt );

		// стрелочные приборы — каждый кадр (двигаются только стрелки)
		if ( ( this.gauges || this.cluster ) && this.occupied ) {

			const state = this.flight.read( this.gaugeBody(), this.altM ?? 0, dt, this.gaugeRpm() );
			this.gauges?.update( state );
			this.cluster?.update( state );
			if ( this.dash ) this.drawDash();

		}

		this.group.updateMatrixWorld( true );
		this.screenTimer -= dt;
		if ( this.screenTimer <= 0 && this.occupied ) {

			this.screenTimer = 0.1;
			this.drawScreen();

		}

	}

	engine(): EngineState {

		return { sound: 'ufo', rpm: Math.min( 1, this.phys.speed / 60 ), load: this.ctl.throttle || 0 };

	}

	treeRadius() {

		return 3.4;

	}

	rumble() {

		return 0.02;

	}

	handRumble( _side: number ) {

		return 0;

	}

	altitude( world: CollisionWorld ) {

		const g = world.ground ? world.ground.at( this.phys.pos.x, this.phys.pos.z ) : 0;
		return this.phys.pos.y - g;

	}

	screenLines( _vario: string ): string[] {

		return [];

	}

	drawScreen() {

		const { ctx: c, canvas, tex } = this.screen;
		const W = canvas.width, H = canvas.height, p = this.phys;
		c.fillStyle = '#0b1016';
		c.fillRect( 0, 0, W, H );
		c.fillStyle = '#7fdcff';
		c.font = 'bold 30px sans-serif';
		c.textBaseline = 'top';
		c.fillText( this.label.toUpperCase(), 18, 12 );
		c.fillStyle = '#ffffff';
		c.font = 'bold 74px sans-serif';
		const kmh = Math.round( p.speed * 3.6 );
		const kw = c.measureText( `${kmh}` ).width;
		c.fillText( `${kmh}`, 18, 52 );
		c.font = '28px sans-serif';
		c.fillStyle = '#b8c4d0';
		c.fillText( 'км/ч', 26 + kw, 92 );
		const lines = this.screenLines( `${p.vel.y >= 0 ? '+' : ''}${p.vel.y.toFixed( 1 )} м/с` );
		c.font = '28px sans-serif';
		c.fillStyle = lines.some( ( l ) => l.includes( '!' ) ) ? '#ff6b5a' : '#ffd36b';
		lines.forEach( ( l, i ) => c.fillText( l, 250, 22 + i * 40, W - 260 ) );
		c.fillStyle = '#ffffff';
		c.font = 'bold 34px sans-serif';
		c.fillText( `↑ ${Math.round( this.altM ?? 0 )} м`, 250, H - 50 );
		tex.needsUpdate = true;

	}

}
