import * as THREE from 'three';
import { colors, alpha, font, icon } from '../ui/m3.ts';
import type { RegisteredModAction } from '../mods/api.ts';

const W = 768;
const H = 768;
const CX = W / 2;
const CY = H / 2;
const SIZE = 0.9;
const DIST = 1.35;
const R_DISC = 368;
const R_OUT = 342;
const R_OUT_HOVER = 356;
const R_IN = 136;
const R_HUB = 124;
const MAX_ACTIONS = 8;

const _fwd = new THREE.Vector3();

export interface WheelSector {
	angle: number;
	halfSpan: number;
}

// Углы и полуширина секторов (в координатах canvas: -π/2 — вверх, 0 — вправо, π — влево, π/2 — вниз)
export function wheelSectorAngles( count: number ): WheelSector[] {

	if ( count <= 0 ) return [];
	if ( count === 1 ) return [ { angle: - Math.PI / 2, halfSpan: Math.PI / 3 } ];
	if ( count <= 4 ) {

		const slots = [ - Math.PI / 2, 0, Math.PI, Math.PI / 2 ];
		return slots.slice( 0, count ).map( ( angle ) => ( { angle, halfSpan: Math.PI / 4 } ) );

	}

	const step = ( Math.PI * 2 ) / count;
	return Array.from( { length: count }, ( _, i ) => ( { angle: - Math.PI / 2 + i * step, halfSpan: step / 2 } ) );

}

// Выбор сектора по стику (stickX > 0 — вправо, stickY > 0 — вверх). Возвращает -1 в центре или пустой зоне.
export function pickWheelIndex( count: number, stickX: number, stickY: number, deadzone = 0.35 ): number {

	if ( count <= 0 ) return - 1;
	if ( Math.hypot( stickX, stickY ) < deadzone ) return - 1;
	const sectors = wheelSectorAngles( count );
	// На canvas ось Y направлена вниз, поэтому вверх (stickY > 0) соответствует углу -π/2
	const a = Math.atan2( - stickY, stickX );
	let best = - 1;
	let bestDist = Infinity;
	for ( let i = 0; i < sectors.length; i ++ ) {

		const s = sectors[ i ];
		const d = Math.abs( Math.atan2( Math.sin( a - s.angle ), Math.cos( a - s.angle ) ) );
		if ( d <= s.halfSpan + 1e-6 && d < bestDist ) {

			best = i;
			bestDist = d;

		}

	}

	return best;

}

function fitText( c: CanvasRenderingContext2D, text: string, maxW: number, px: number, weight: number ) {

	let size = px;
	font( c, size, weight );
	while ( size > 15 && c.measureText( text ).width > maxW ) font( c, -- size, weight );
	return size;

}

function drawSectorPath( c: CanvasRenderingContext2D, a0: number, a1: number, rIn: number, rOut: number ) {

	c.beginPath();
	c.arc( CX, CY, rOut, a0, a1, false );
	c.arc( CX, CY, rIn, a1, a0, true );
	c.closePath();

}

// Радиальное колесо действий модов в VR (удерживаем Y + отклоняем стик).
export class ActionWheel {

	canvas: HTMLCanvasElement;
	ctx: CanvasRenderingContext2D;
	tex: THREE.CanvasTexture;
	mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
	open: boolean;
	actions: RegisteredModAction[];
	selected: number;
	stickX: number;
	stickY: number;
	lastKey: string;

	constructor() {

		this.canvas = document.createElement( 'canvas' );
		this.canvas.width = W;
		this.canvas.height = H;
		this.ctx = this.canvas.getContext( '2d' )!;
		this.tex = new THREE.CanvasTexture( this.canvas );
		this.tex.colorSpace = THREE.SRGBColorSpace;
		this.tex.anisotropy = 4;
		this.mesh = new THREE.Mesh(
			new THREE.PlaneGeometry( SIZE, SIZE ),
			new THREE.MeshBasicMaterial( { map: this.tex, transparent: true, depthTest: false, fog: false } ),
		);
		this.mesh.renderOrder = 11;
		this.mesh.visible = false;
		this.open = false;
		this.actions = [];
		this.selected = - 1;
		this.stickX = 0;
		this.stickY = 0;
		this.lastKey = '';

	}

	openFor( actions: RegisteredModAction[], localPos: THREE.Vector3, localQuat: THREE.Quaternion ) {

		this.actions = actions.slice( 0, MAX_ACTIONS );
		if ( ! this.actions.length ) {

			this.cancel();
			return;

		}

		_fwd.set( 0, 0, - 1 ).applyQuaternion( localQuat );
		this.mesh.position.copy( localPos ).addScaledVector( _fwd, DIST );
		this.mesh.quaternion.copy( localQuat );
		this.open = true;
		this.mesh.visible = true;
		this.selected = - 1;
		this.stickX = 0;
		this.stickY = 0;
		this.draw( true );

	}

	updateStick( stickX: number, stickY: number ): { changed: boolean; selected: number } {

		if ( ! this.open ) return { changed: false, selected: - 1 };
		const prev = this.selected;
		const next = pickWheelIndex( this.actions.length, stickX, stickY );
		this.stickX = stickX;
		this.stickY = stickY;
		this.selected = next;
		this.draw();
		return { changed: next !== prev, selected: next };

	}

	close(): RegisteredModAction | null {

		const chosen = this.open && this.selected >= 0 && this.selected < this.actions.length
			? this.actions[ this.selected ]
			: null;
		this.cancel();
		return chosen;

	}

	cancel() {

		this.open = false;
		this.mesh.visible = false;
		this.selected = - 1;
		this.stickX = 0;
		this.stickY = 0;
		this.actions = [];
		this.lastKey = '';

	}

	draw( force = false ) {

		const mag = Math.hypot( this.stickX, this.stickY );
		const pointerKey = mag > 0.15 ? Math.round( Math.atan2( - this.stickY, this.stickX ) * 60 ) : 'idle';
		const key = JSON.stringify( [
			this.selected,
			pointerKey,
			this.actions.map( ( a ) => `${a.fullId}:${a.label}:${a.icon || ''}` ),
		] );
		if ( ! force && key === this.lastKey ) return;
		this.lastKey = key;

		const c = this.ctx, m = colors();
		c.clearRect( 0, 0, W, H );

		// Подложка-диск с мягкой кромкой
		c.beginPath();
		c.arc( CX, CY, R_DISC, 0, Math.PI * 2 );
		c.fillStyle = alpha( m.surfaceContainer, 0.92 );
		c.fill();
		c.strokeStyle = alpha( m.outlineVariant, 0.65 );
		c.lineWidth = 3;
		c.stroke();

		// Лёгкая направляющая окружность (подчёркивает пустую зону отмены, когда действий мало)
		c.beginPath();
		c.arc( CX, CY, ( R_IN + R_OUT ) / 2, 0, Math.PI * 2 );
		c.strokeStyle = alpha( m.outlineVariant, 0.16 );
		c.lineWidth = 2;
		c.stroke();

		const sectors = wheelSectorAngles( this.actions.length );
		const pad = this.actions.length > 1 ? 0.032 : 0;

		for ( let i = 0; i < sectors.length; i ++ ) {

			const s = sectors[ i ];
			const act = this.actions[ i ];
			const hovered = i === this.selected;
			const rOut = hovered ? R_OUT_HOVER : R_OUT;
			const a0 = s.angle - s.halfSpan + pad;
			const a1 = s.angle + s.halfSpan - pad;

			drawSectorPath( c, a0, a1, R_IN, rOut );
			c.fillStyle = hovered ? m.primary : m.secondaryContainer;
			c.fill();
			if ( hovered ) {

				c.strokeStyle = alpha( m.primary, 0.42 );
				c.lineWidth = 8;
				c.stroke();

			}

			const rMid = ( R_IN + rOut ) / 2;
			const sx = CX + Math.cos( s.angle ) * rMid;
			const sy = CY + Math.sin( s.angle ) * rMid;
			const ink = hovered ? m.onPrimary : m.onSecondaryContainer;

			icon( c, act.icon || 'play_arrow', sx, sy - 20, hovered ? 48 : 42, ink );

			const chord = 2 * rMid * Math.sin( Math.min( s.halfSpan, Math.PI / 3 ) );
			const maxW = THREE.MathUtils.clamp( chord - 34, 110, 210 );
			fitText( c, act.label, maxW, hovered ? 24 : 22, 700 );
			c.fillStyle = ink;
			c.textAlign = 'center';
			c.textBaseline = 'middle';
			c.fillText( act.label, sx, sy + 24, maxW );

		}

		// Центральный хаб
		c.beginPath();
		c.arc( CX, CY, R_HUB, 0, Math.PI * 2 );
		c.fillStyle = m.surfaceContainerHigh;
		c.fill();
		c.strokeStyle = this.selected >= 0 ? m.primary : alpha( m.outlineVariant, 0.7 );
		c.lineWidth = this.selected >= 0 ? 4 : 2;
		c.stroke();

		c.textAlign = 'center';
		c.textBaseline = 'middle';
		const active = this.selected >= 0 ? this.actions[ this.selected ] : null;
		if ( active ) {

			icon( c, active.icon || 'play_arrow', CX, CY - 32, 44, m.primary );
			const hubMaxW = R_HUB * 1.65;
			const size = fitText( c, active.label, hubMaxW, 24, 700 );
			c.fillStyle = m.onSurface;
			if ( c.measureText( active.label ).width > hubMaxW && active.label.includes( ' ' ) ) {

				const words = active.label.split( ' ' );
				const mid = Math.ceil( words.length / 2 );
				const l1 = words.slice( 0, mid ).join( ' ' );
				const l2 = words.slice( mid ).join( ' ' );
				fitText( c, l1.length > l2.length ? l1 : l2, hubMaxW, size, 700 );
				c.fillText( l1, CX, CY + 12, hubMaxW );
				c.fillText( l2, CX, CY + 36, hubMaxW );

			} else {

				c.fillText( active.label, CX, CY + 22, hubMaxW );

			}

		} else {

			font( c, 28, 800, 'semi-expanded' );
			c.fillStyle = m.onSurface;
			c.fillText( 'Действия', CX, CY - 14 );
			font( c, 20, 500 );
			c.fillStyle = m.onSurfaceVariant;
			c.fillText( 'Стик · отмена', CX, CY + 22 );

		}

		// Точка-индикатор направления стика на ободе центрального круга
		if ( mag > 0.15 ) {

			const dx = this.stickX / mag;
			const dy = - this.stickY / mag;
			const px = CX + dx * R_HUB;
			const py = CY + dy * R_HUB;
			c.beginPath();
			c.arc( px, py, 9, 0, Math.PI * 2 );
			c.fillStyle = this.selected >= 0 ? m.primary : m.onSurface;
			c.fill();
			c.strokeStyle = m.surfaceContainer;
			c.lineWidth = 3;
			c.stroke();

		}

		this.tex.needsUpdate = true;

	}

}
