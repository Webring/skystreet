import * as THREE from 'three';
import { chooseZoom, composeImagery, canvasTexture, type TileSource } from './imagery.ts';
import type { HeightField } from '../physics/heightfield.ts';
import type { Frame } from './flymap/format.ts';

// Рельеф одним мешем, разбитым на K×K кусков (индексы идут кусок за куском). Вся карта — общая подложка,
// а ближайшие к камере куски получают свою текстуру с самого подробного уровня тайлов пакета.
// Для больших карт (overviewZoom <= 15) добавляется среднее кольцо детализации (midZoom) до ~1800 м.
// Геометрические группы строятся только для видимых кусков в пределах fogFar, убирая O(K²) и лишние треугольники.

const TEX_PX = 1024; // текстура куска
const BUDGET = 16; // сколько ближних кусков держим подробными одновременно
const MID_BUDGET = 20; // сколько средних кусков (midZoom) держим одновременно
const MAX_DIST = 600; // радиус ближнего кольца (maxzoom, м)
const MID_DIST = 1800; // радиус среднего кольца (midZoom, м)

// Делитель (res − 1), при котором кусок не больше want метров
function pickChunks( res: number, size: number, want: number ) {

	const cells = res - 1;
	for ( let k = 1; k <= cells; k ++ ) if ( cells % k === 0 && size / k <= want * 1.05 ) return k;
	return cells;

}

function pickMidFactor( K: number, chunkM: number, wantMid: number ) {

	let best = 1;
	for ( let m = 2; m <= K; m ++ ) {

		if ( K % m === 0 && m * chunkM <= wantMid * 1.15 ) best = m;

	}

	return best;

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

// Добавляет группу к геометрии или расширяет последнюю, если диапазон индексов и материал смежны
function pushGroup( g: THREE.BufferGeometry, start: number, count: number, materialIndex: number ) {

	const last = g.groups[ g.groups.length - 1 ];
	if ( last && last.start + last.count === start && last.materialIndex === materialIndex ) {

		last.count += count;

	} else {

		g.addGroup( start, count, materialIndex );

	}

}

// Отсечение кусков рельефа по дальности тумана без спутниковой детализации (для больших карт без fine-источника)
export class TerrainCuller {

	hf: HeightField;
	K: number;
	chunkM: number;
	fogFar: number;
	geometry: THREE.BufferGeometry;
	mesh: THREE.Mesh;
	private lastCi: number;
	private lastCj: number;

	constructor( hf: HeightField, mat: THREE.Material, fogFar = 2800 ) {

		this.hf = hf;
		this.fogFar = fogFar;
		this.K = pickChunks( hf.res, hf.size, 320 );
		this.chunkM = hf.size / this.K;
		this.geometry = terrainGeometry( hf, this.K );
		this.mesh = new THREE.Mesh( this.geometry, mat );
		this.mesh.name = 'terrain';
		this.lastCi = Infinity;
		this.lastCj = Infinity;

	}

	update( cam: THREE.Vector3 | null | undefined ) {

		if ( ! cam ) return;
		const ci = Math.floor( ( cam.x - this.hf.minX ) / this.chunkM );
		const cj = Math.floor( ( cam.z - this.hf.minZ ) / this.chunkM );
		if ( ci === this.lastCi && cj === this.lastCj ) return;
		this.lastCi = ci;
		this.lastCj = cj;

		const g = this.geometry, n = g.userData.chunk as number;
		const r = Math.ceil( this.fogFar / this.chunkM ) + 1;
		const i0 = Math.max( 0, ci - r ), i1 = Math.min( this.K - 1, ci + r );
		const j0 = Math.max( 0, cj - r ), j1 = Math.min( this.K - 1, cj + r );
		g.clearGroups();
		for ( let y = j0; y <= j1; y ++ ) {

			let start = - 1;
			for ( let x = i0; x <= i1; x ++ ) {

				const x0 = this.hf.minX + x * this.chunkM, z0 = this.hf.minZ + y * this.chunkM;
				const dx = Math.max( x0 - cam.x, 0, cam.x - x0 - this.chunkM );
				const dz = Math.max( z0 - cam.z, 0, cam.z - z0 - this.chunkM );
				const vis = Math.hypot( dx, dz ) <= this.fogFar;
				const c = y * this.K + x;
				if ( vis && start < 0 ) start = c;
				else if ( ! vis && start >= 0 ) {

					pushGroup( g, start * n, ( c - start ) * n, 0 );
					start = - 1;

				}

			}

			if ( start >= 0 ) pushGroup( g, start * n, ( y * this.K + i1 + 1 - start ) * n, 0 );

		}

		if ( ! g.groups.length ) g.addGroup( 0, 0, 0 );

	}

}

export class GroundDetail {

	hf: HeightField;
	src: TileSource;
	frame: Frame;
	anisotropy: number;
	zoom: number;
	overviewZoom: number;
	midZoom: number | null;
	K: number;
	M: number;
	Kmid: number;
	chunkM: number;
	midChunkM: number;
	fogFar: number;
	geometry: THREE.BufferGeometry;
	materials: THREE.MeshLambertMaterial[];
	mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshLambertMaterial[]>;
	slotOf: Map<number, number>;
	midSlotOf: Map<number, number>;
	loading: { kind: 'fine' | 'mid'; id: number } | null;
	timer: number;
	disposed: boolean;
	enabled: boolean;
	private lastCam: THREE.Vector3 | null;
	private lastVisCi: number;
	private lastVisCj: number;

	// src — источник тайлов пакета с maxzoom выше, чем у подложки
	constructor( { hf, baseMat, src, frame, anisotropy = 8, overviewZoom, fogFar = 2800 }: {
		hf: HeightField;
		baseMat: THREE.MeshLambertMaterial;
		src: TileSource;
		frame: Frame;
		anisotropy?: number;
		overviewZoom?: number;
		fogFar?: number;
	} ) {

		this.hf = hf;
		this.src = src;
		this.frame = frame;
		this.anisotropy = anisotropy;
		this.zoom = src.maxzoom;
		this.overviewZoom = overviewZoom ?? chooseZoom( src, frame, hf.size, 4096 );
		this.fogFar = fogFar;

		const want = TEX_PX * frame.metersPerPixel( this.zoom, src.tileSize );
		this.K = pickChunks( hf.res, hf.size, want );
		this.chunkM = hf.size / this.K;

		// Среднее кольцо для больших карт, где обзорная 4096-подложка грубая (<= 15)
		const candidateMid = Math.min( src.maxzoom - 1, this.overviewZoom + 2 );
		if ( this.overviewZoom <= 15 && candidateMid > this.overviewZoom && candidateMid < src.maxzoom ) {

			this.midZoom = candidateMid;
			const wantMid = TEX_PX * frame.metersPerPixel( this.midZoom, src.tileSize );
			this.M = pickMidFactor( this.K, this.chunkM, wantMid );

		} else {

			this.midZoom = null;
			this.M = 1;

		}

		this.Kmid = this.K / this.M;
		this.midChunkM = this.chunkM * this.M;

		this.geometry = terrainGeometry( hf, this.K );
		// слот 0 — подложка, 1..BUDGET — ближние куски, BUDGET+1..BUDGET+MID_BUDGET — среднее кольцо
		this.materials = [ baseMat ];
		const extraSlots = BUDGET + ( this.midZoom !== null ? MID_BUDGET : 0 );
		for ( let i = 0; i < extraSlots; i ++ ) {

			const m = new THREE.MeshLambertMaterial( { color: 0xffffff } );
			m.userData.tint = baseMat.userData.tint;
			m.userData.craters = baseMat.userData.craters;
			m.customProgramCacheKey = baseMat.customProgramCacheKey;
			m.onBeforeCompile = baseMat.onBeforeCompile;
			this.materials.push( m );

		}

		this.mesh = new THREE.Mesh( this.geometry, this.materials );
		this.mesh.name = 'terrain';
		this.slotOf = new Map(); // ближний кусок → слот 1..BUDGET
		this.midSlotOf = new Map(); // средний кусок → слот BUDGET+1..BUDGET+MID_BUDGET
		this.loading = null;
		this.timer = 0;
		this.disposed = false;
		this.enabled = true;
		this.lastCam = null;
		this.lastVisCi = Infinity;
		this.lastVisCj = Infinity;
		this.regroup();

	}

	center( c: number, out: THREE.Vector3 ) {

		const ci = c % this.K, cj = Math.floor( c / this.K );
		const x = this.hf.minX + ( ci + 0.5 ) * this.chunkM, z = this.hf.minZ + ( cj + 0.5 ) * this.chunkM;
		return out.set( x, this.hf.at( x, z ), z );

	}

	private boxDist( x0: number, z0: number, size: number, p: THREE.Vector3 ) {

		const dx = Math.max( x0 - p.x, 0, p.x - x0 - size ), dz = Math.max( z0 - p.z, 0, p.z - z0 - size );
		const dy = p.y - this.hf.at( THREE.MathUtils.clamp( p.x, x0, x0 + size ), THREE.MathUtils.clamp( p.z, z0, z0 + size ) );
		return Math.hypot( dx, dy, dz );

	}

	// расстояние от камеры до куска (до ближайшей точки квадрата, с высотой)
	dist( c: number, p: THREE.Vector3 ) {

		const ci = c % this.K, cj = Math.floor( c / this.K );
		return this.boxDist( this.hf.minX + ci * this.chunkM, this.hf.minZ + cj * this.chunkM, this.chunkM, p );

	}

	private midDist( mc: number, p: THREE.Vector3 ) {

		const mi = mc % this.Kmid, mj = Math.floor( mc / this.Kmid );
		return this.boxDist( this.hf.minX + mi * this.midChunkM, this.hf.minZ + mj * this.midChunkM, this.midChunkM, p );

	}

	private slotFor( ci: number, cj: number ) {

		const c = cj * this.K + ci;
		const fine = this.slotOf.get( c );
		if ( fine !== undefined ) return fine;
		if ( this.midSlotOf.size ) {

			const mc = Math.floor( cj / this.M ) * this.Kmid + Math.floor( ci / this.M );
			const mid = this.midSlotOf.get( mc );
			if ( mid !== undefined ) return mid;

		}

		return 0;

	}

	regroup( cam: THREE.Vector3 | null = this.lastCam ) {

		const g = this.geometry, n = g.userData.chunk as number;
		g.clearGroups();
		if ( ! cam ) {

			g.addGroup( 0, this.K * this.K * n, 0 );
			return;

		}

		if ( cam !== this.lastCam ) {

			if ( ! this.lastCam ) this.lastCam = cam.clone();
			else this.lastCam.copy( cam );

		}

		const visR = this.fogFar + this.chunkM;
		const ci0 = Math.max( 0, Math.floor( ( cam.x - visR - this.hf.minX ) / this.chunkM ) );
		const ci1 = Math.min( this.K - 1, Math.floor( ( cam.x + visR - this.hf.minX ) / this.chunkM ) );
		const cj0 = Math.max( 0, Math.floor( ( cam.z - visR - this.hf.minZ ) / this.chunkM ) );
		const cj1 = Math.min( this.K - 1, Math.floor( ( cam.z + visR - this.hf.minZ ) / this.chunkM ) );

		for ( let cj = cj0; cj <= cj1; cj ++ ) {

			let start = - 1, mat = - 1;
			for ( let ci = ci0; ci <= ci1; ci ++ ) {

				const x0 = this.hf.minX + ci * this.chunkM, z0 = this.hf.minZ + cj * this.chunkM;
				const dx = Math.max( x0 - cam.x, 0, cam.x - x0 - this.chunkM );
				const dz = Math.max( z0 - cam.z, 0, cam.z - z0 - this.chunkM );
				const vis = Math.hypot( dx, dz ) <= visR;
				const c = cj * this.K + ci;
				if ( ! vis ) {

					if ( mat >= 0 ) pushGroup( g, start * n, ( c - start ) * n, mat );
					start = - 1;
					mat = - 1;
					continue;

				}

				const m = this.slotFor( ci, cj );
				if ( m !== mat ) {

					if ( mat >= 0 ) pushGroup( g, start * n, ( c - start ) * n, mat );
					start = c;
					mat = m;

				}

			}

			if ( mat >= 0 ) pushGroup( g, start * n, ( cj * this.K + ci1 + 1 - start ) * n, mat );

		}

		if ( ! g.groups.length ) g.addGroup( 0, 0, 0 );

	}

	private pickRange( p: THREE.Vector3, radius: number, stepM: number, limit: number ) {

		const i0 = Math.max( 0, Math.floor( ( p.x - radius - this.hf.minX ) / stepM ) );
		const i1 = Math.min( limit - 1, Math.floor( ( p.x + radius - this.hf.minX ) / stepM ) );
		const j0 = Math.max( 0, Math.floor( ( p.z - radius - this.hf.minZ ) / stepM ) );
		const j1 = Math.min( limit - 1, Math.floor( ( p.z + radius - this.hf.minZ ) / stepM ) );
		return [ i0, i1, j0, j1 ];

	}

	private freeSlot( map: Map<number, number>, startSlot: number, count: number ) {

		const used = new Set( map.values() );
		for ( let s = startSlot; s < startSlot + count; s ++ ) if ( ! used.has( s ) ) return s;
		return - 1;

	}

	// cam — позиция камеры
	update( cam: THREE.Vector3 | null | undefined, dt: number ) {

		if ( this.disposed || ! cam ) return;
		if ( ! this.lastCam ) this.lastCam = cam.clone();
		else this.lastCam.copy( cam );
		const visCi = Math.floor( ( cam.x - this.hf.minX ) / this.chunkM );
		const visCj = Math.floor( ( cam.z - this.hf.minZ ) / this.chunkM );
		if ( visCi !== this.lastVisCi || visCj !== this.lastVisCj ) {

			this.lastVisCi = visCi;
			this.lastVisCj = visCj;
			this.regroup( cam );

		}

		if ( ! this.enabled ) return;
		this.timer -= dt;
		if ( this.timer > 0 || this.loading !== null ) return;
		this.timer = 0.25;
		const p = cam;

		// 1. Сначала ближние куски (maxzoom) в пределах MAX_DIST
		const [ ci0, ci1, cj0, cj1 ] = this.pickRange( p, MAX_DIST, this.chunkM, this.K );
		const wantFine: [ number, number ][] = [];
		for ( let cj = cj0; cj <= cj1; cj ++ ) for ( let ci = ci0; ci <= ci1; ci ++ ) {

			const c = cj * this.K + ci;
			const d = this.dist( c, p );
			if ( d < MAX_DIST ) wantFine.push( [ d, c ] );

		}

		wantFine.sort( ( a, b ) => a[ 0 ] - b[ 0 ] );
		const keepFine = new Set( wantFine.slice( 0, BUDGET ).map( ( w ) => w[ 1 ] ) );
		const nextFine = wantFine.slice( 0, BUDGET ).find( ( w ) => ! this.slotOf.has( w[ 1 ] ) );
		if ( nextFine ) {

			let slot = this.freeSlot( this.slotOf, 1, BUDGET );
			if ( slot < 0 ) {

				let far = - 1, fd = - 1;
				for ( const [ c, s ] of this.slotOf ) {

					if ( keepFine.has( c ) ) continue;
					const d = this.dist( c, p );
					if ( d > fd ) {

						fd = d;
						far = c;
						slot = s;

					}

				}

				if ( far < 0 ) return;
				this.slotOf.delete( far );
				this.regroup( p );

			}

			this.load( 'fine', nextFine[ 1 ], slot );
			return;

		}

		// 2. Если ближнее кольцо готово и карта большая — подгружаем среднее кольцо (midZoom) до MID_DIST
		if ( this.midZoom === null ) return;
		const [ mi0, mi1, mj0, mj1 ] = this.pickRange( p, MID_DIST, this.midChunkM, this.Kmid );
		const wantMid: [ number, number ][] = [];
		for ( let mj = mj0; mj <= mj1; mj ++ ) for ( let mi = mi0; mi <= mi1; mi ++ ) {

			const mc = mj * this.Kmid + mi;
			const d = this.midDist( mc, p );
			if ( d < MID_DIST ) wantMid.push( [ d, mc ] );

		}

		wantMid.sort( ( a, b ) => a[ 0 ] - b[ 0 ] );
		const keepMid = new Set( wantMid.slice( 0, MID_BUDGET ).map( ( w ) => w[ 1 ] ) );
		const nextMid = wantMid.slice( 0, MID_BUDGET ).find( ( w ) => ! this.midSlotOf.has( w[ 1 ] ) );
		if ( ! nextMid ) return;

		let slot = this.freeSlot( this.midSlotOf, 1 + BUDGET, MID_BUDGET );
		if ( slot < 0 ) {

			let far = - 1, fd = - 1;
			for ( const [ mc, s ] of this.midSlotOf ) {

				if ( keepMid.has( mc ) ) continue;
				const d = this.midDist( mc, p );
				if ( d > fd ) {

					fd = d;
					far = mc;
					slot = s;

				}

			}

			if ( far < 0 ) return;
			this.midSlotOf.delete( far );
			this.regroup( p );

		}

		this.load( 'mid', nextMid[ 1 ], slot );

	}

	async load( kind: 'fine' | 'mid', id: number, slot: number ) {

		const isFine = kind === 'fine';
		const gridK = isFine ? this.K : this.Kmid;
		const sizeM = isFine ? this.chunkM : this.midChunkM;
		const zoom = isFine ? this.zoom : this.midZoom!;
		const ci = id % gridK, cj = Math.floor( id / gridK );
		const rect = { minX: this.hf.minX + ci * sizeM, minZ: this.hf.minZ + cj * sizeM, size: sizeM };
		this.loading = { kind, id };
		try {

			const { canvas } = await composeImagery( this.src, this.frame, rect, { maxPx: TEX_PX, zoom, workers: 4 } );
			if ( this.disposed || ! this.enabled ) return;
			const tex = canvasTexture( canvas, this.anisotropy );
			// UV рельефа общие на всю карту: растягиваем текстуру на свой кусок
			tex.repeat.set( gridK, gridK );
			tex.offset.set( - ci, - ( gridK - 1 - cj ) );
			const m = this.materials[ slot ];
			m.map?.dispose();
			m.map = tex;
			m.needsUpdate = true;
			if ( isFine ) this.slotOf.set( id, slot );
			else this.midSlotOf.set( id, slot );
			this.regroup();

		} catch ( e ) {

			console.warn( 'Подробный спутник не загрузился', e );

		} finally {

			this.loading = null;

		}

	}

	get detailCount() {

		return this.slotOf.size + this.midSlotOf.size;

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
		this.midSlotOf.clear();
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
