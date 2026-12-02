import * as THREE from 'three';
import { colors, font, shape, parseHints, drawHints } from '../ui/m3.ts';

// Всплывающая табличка перед глазами (смена режима, подсказки). Экран на запястье — wristPanel.ts.
export class Banner {

	canvas: HTMLCanvasElement;
	ctx: CanvasRenderingContext2D;
	tex: THREE.CanvasTexture;
	mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
	timer: number;

	constructor() {

		this.canvas = document.createElement( 'canvas' );
		this.canvas.width = 1024;
		this.canvas.height = 256;
		this.ctx = this.canvas.getContext( '2d' )!;
		this.tex = new THREE.CanvasTexture( this.canvas );
		this.tex.colorSpace = THREE.SRGBColorSpace;
		this.mesh = new THREE.Mesh(
			new THREE.PlaneGeometry( 1.2, 0.3 ),
			new THREE.MeshBasicMaterial( { map: this.tex, transparent: true, depthTest: false, opacity: 0 } ),
		);
		this.mesh.renderOrder = 11;
		this.mesh.position.set( 0, 0.15, - 2 );
		this.timer = 0;

	}

	show( title: string, subtitle = '', seconds = 2.5 ) {

		const c = this.ctx, m = colors();
		c.clearRect( 0, 0, 1024, 256 );
		c.fillStyle = m.surfaceContainerHigh;
		shape( c, 4, 4, 1016, 248, 72 );
		c.fill();
		c.textAlign = 'center';
		c.textBaseline = 'middle';
		font( c, 72, 800, 'semi-expanded' );
		c.fillStyle = m.onSurface;
		const hints = parseHints( subtitle );
		const asKeys = hints.some( ( h ) => h.key );
		c.fillText( title, 512, subtitle ? ( asKeys ? 74 : 98 ) : 128, 960 );
		if ( subtitle && asKeys ) drawHints( c, hints, 48, 126, 928, { size: 28, gap: 12, align: 'center' } );
		else if ( subtitle ) {

			font( c, 38, 500 );
			c.fillStyle = m.onSurfaceVariant;
			c.fillText( subtitle, 512, 182, 960 );

		}

		this.tex.needsUpdate = true;
		this.timer = seconds;

	}

	update( dt: number ) {

		this.timer = Math.max( 0, this.timer - dt );
		this.mesh.material.opacity = Math.min( 1, this.timer * 2 );
		this.mesh.visible = this.timer > 0;

	}

}
