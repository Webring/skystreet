import * as THREE from 'three';
import { composeImagery, canvasTexture, type TileSource } from './imagery.ts';
import type { HeightField } from '../physics/heightfield.ts';
import type { Frame } from './flymap/format.ts';

// Рельеф одним мешем, разбитым на K×K кусков (индексы идут кусок за куском). Вся карта — общая подложка,
// а ближайшие к камере куски получают свою текстуру с самого подробного уровня тайлов пакета.
// Куски с одинаковым материалом склеиваются в одну группу — лишних вызовов отрисовки почти нет.

const TEX_PX = 1024; // текстура куска
const BUDGET = 16; // сколько кусков держим подробными одновременно
const MAX_DIST = 900; // дальше подробность не нужна, хватает подложки (м)

// Делитель (res − 1), при котором кусок не больше want метров
function pickChunks( res: number, size: number, want: number ) {

	const cells = res - 1;
	for ( let k = 1; k <= cells; k ++ ) if ( cells % k === 0 && size / k <= want * 1.05 ) return k;
	return cells;

}

export function terrainGeometry( hf: Pick<HeightField, 'res' | 'data' | 'minX' | 'minZ' | 'step'>, K = 1 ) {

	const { res, data, minX, minZ, step } = hf;
	const pos = new Float32Array( res * res * 3 ), uv = new Float32Array( res * res * 2 );
	for ( let j = 0; j < res; j ++ ) for ( let i = 0; i < res; i ++ ) {

		const v = j * res + i;
		pos.set( [ minX + i * step, data[ v ], minZ + j * step ], v * 3 );
		uv.set( [ i / ( res - 1 ), 1 - j / ( res - 1 ) ], v * 2 );

	}

	const q = ( res - 1 ) / K;
	const index = new ( res * res > 65535 ? Uint32Array : Uint16Array )( ( res - 1 ) * ( res - 1 ) * 6 );
	let n = 0;
	for ( let cj = 0; cj < K; cj ++ ) for ( let ci = 0; ci < K; ci ++ ) {

		for ( let j = cj * q; j < ( cj + 1 ) * q; j ++ ) for ( let i = ci * q; i < ( ci + 1 ) * q; i ++ ) {

			const a = j * res + i, b = a + res, c = a + 1, d = b + 1;
			index[ n ++ ] = a; index[ n ++ ] = b; index[ n ++ ] = c;
			index[ n ++ ] = c; index[ n ++ ] = b; index[ n ++ ] = d;

		}

	}

	const g = new THREE.BufferGeometry();
	g.setAttribute( 'position', new THREE.BufferAttribute( pos, 3 ) );
	g.setAttribute( 'uv', new THREE.BufferAttribute( uv, 2 ) );
	g.setIndex( new THREE.BufferAttribute( index, 1 ) );
	g.computeVertexNormals();
	g.computeBoundingSphere();
	g.userData.chunk = q * q * 6; // индексов в куске
	return g;

}

export class GroundDetail {

	hf: HeightField;
	src: TileSource;
	frame: Frame;
	anisotropy: number;
	zoom: number;
	K: number;
	chunkM: number;
	geometry: THREE.BufferGeometry;
	materials: THREE.MeshLambertMaterial[];
	mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshLambertMaterial[]>;
	slotOf: Map<number, number>;
	loading: number | null;
	timer: number;
	disposed: boolean;
	enabled: boolean;

	// src — источник тайлов пакета с maxzoom выше, чем у подложки
	constructor( { hf, baseMat, src, frame, anisotropy = 8 }: { hf: HeightField; baseMat: THREE.MeshLambertMaterial; src: TileSource; frame: Frame; anisotropy?: number } ) {

		this.hf = hf;
		this.src = src;
		this.frame = frame;
		this.anisotropy = anisotropy;
		this.zoom = src.maxzoom;
		const want = TEX_PX * frame.metersPerPixel( this.zoom, src.tileSize );
		this.K = pickChunks( hf.res, hf.size, want );
		this.chunkM = hf.size / this.K;
		this.geometry = terrainGeometry( hf, this.K );
		// слот 0 — подложка, остальные — подробные куски (тот же оттенок/шейдер, своя текстура)
		this.materials = [ baseMat ];
		for ( let i = 0; i < BUDGET; i ++ ) {

			const m = new THREE.MeshLambertMaterial( { color: 0xffffff } );
			m.userData.tint = baseMat.userData.tint;
			m.userData.craters = baseMat.userData.craters;
			m.customProgramCacheKey = baseMat.customProgramCacheKey;
			m.onBeforeCompile = baseMat.onBeforeCompile;
			this.materials.push( m );

		}

		this.mesh = new THREE.Mesh( this.geometry, this.materials );
		this.mesh.name = 'terrain';
		this.slotOf = new Map(); // кусок → слот
		this.loading = null;
		this.timer = 0;
		this.disposed = false;
		this.enabled = true;
		this.regroup();

	}

	center( c: number, out: THREE.Vector3 ) {

		const ci = c % this.K, cj = Math.floor( c / this.K );
		const x = this.hf.minX + ( ci + 0.5 ) * this.chunkM, z = this.hf.minZ + ( cj + 0.5 ) * this.chunkM;
		return out.set( x, this.hf.at( x, z ), z );

	}

	// расстояние от камеры до куска (до ближайшей точки квадрата, с высотой)
	dist( c: number, p: THREE.Vector3 ) {

		const ci = c % this.K, cj = Math.floor( c / this.K );
		const x0 = this.hf.minX + ci * this.chunkM, z0 = this.hf.minZ + cj * this.chunkM;
		const dx = Math.max( x0 - p.x, 0, p.x - x0 - this.chunkM ), dz = Math.max( z0 - p.z, 0, p.z - z0 - this.chunkM );
		const dy = p.y - this.hf.at( THREE.MathUtils.clamp( p.x, x0, x0 + this.chunkM ), THREE.MathUtils.clamp( p.z, z0, z0 + this.chunkM ) );
		return Math.hypot( dx, dy, dz );

	}

	regroup() {

		const g = this.geometry, n = g.userData.chunk;
		g.clearGroups();
		let start = 0, mat = - 1;
		for ( let c = 0; c < this.K * this.K; c ++ ) {

			const m = this.slotOf.get( c ) ?? 0;
			if ( m !== mat ) {

				if ( mat >= 0 ) g.addGroup( start * n, ( c - start ) * n, mat );
				start = c;
				mat = m;

			}

		}

		g.addGroup( start * n, ( this.K * this.K - start ) * n, mat );

	}

	// cam — позиция камеры
	update( cam: THREE.Vector3 | null | undefined, dt: number ) {

		if ( this.disposed || ! this.enabled || ! cam ) return;
		this.timer -= dt;
		if ( this.timer > 0 || this.loading ) return;
		this.timer = 0.3;
		const p = cam;
		// нужные куски: ближайшие в пределах MAX_DIST
		const want: [ number, number ][] = [];
		for ( let c = 0; c < this.K * this.K; c ++ ) {

			const d = this.dist( c, p );
			if ( d < MAX_DIST ) want.push( [ d, c ] );

		}

		want.sort( ( a, b ) => a[ 0 ] - b[ 0 ] );
		const keep = new Set( want.slice( 0, BUDGET ).map( ( w ) => w[ 1 ] ) );
		const next = want.slice( 0, BUDGET ).find( ( w ) => ! this.slotOf.has( w[ 1 ] ) );
		if ( ! next ) return;
		// свободный слот или самый дальний ненужный
		let slot = - 1;
		for ( let s = 1; s <= BUDGET; s ++ ) if ( ! [ ...this.slotOf.values() ].includes( s ) ) {

			slot = s;
			break;

		}

		if ( slot < 0 ) {

			let far = - 1, fd = - 1;
			for ( const [ c, s ] of this.slotOf ) {

				if ( keep.has( c ) ) continue;
				const d = this.dist( c, p );
				if ( d > fd ) {

					fd = d;
					far = c;
					slot = s;

				}

			}

			if ( far < 0 ) return;
			this.slotOf.delete( far );
			this.regroup();

		}

		this.load( next[ 1 ], slot );

	}

	async load( c: number, slot: number ) {

		const ci = c % this.K, cj = Math.floor( c / this.K );
		const rect = { minX: this.hf.minX + ci * this.chunkM, minZ: this.hf.minZ + cj * this.chunkM, size: this.chunkM };
		this.loading = c;
		try {

			const { canvas } = await composeImagery( this.src, this.frame, rect, { maxPx: TEX_PX, zoom: this.zoom, workers: 4 } );
			if ( this.disposed || ! this.enabled ) return;
			const tex = canvasTexture( canvas, this.anisotropy );
			// UV рельефа общие на всю карту: растягиваем текстуру на свой кусок
			tex.repeat.set( this.K, this.K );
			tex.offset.set( - ci, - ( this.K - 1 - cj ) );
			const m = this.materials[ slot ];
			m.map?.dispose();
			m.map = tex;
			m.needsUpdate = true;
			this.slotOf.set( c, slot );
			this.regroup();

		} catch ( e ) {

			console.warn( 'Подробный спутник не загрузился', e );

		} finally {

			this.loading = null;

		}

	}

	get detailCount() {

		return this.slotOf.size;

	}

	setEnabled( on: boolean ) {

		if ( this.enabled === on ) return;
		this.enabled = on;
		if ( on ) return;
		for ( const m of this.materials.slice( 1 ) ) {

			m.map?.dispose();
			m.map = null;
			m.needsUpdate = true;

		}

		this.slotOf.clear();
		this.regroup();

	}

	dispose() {

		this.disposed = true;
		for ( const m of this.materials.slice( 1 ) ) {

			m.map?.dispose();
			m.dispose();

		}

	}

}
