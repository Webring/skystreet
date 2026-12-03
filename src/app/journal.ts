const MAX_LINES = 20000;
const SUMMARY_MS = 5000;

type GL = WebGLRenderingContext | WebGL2RenderingContext;

function clock( d = new Date() ) {

	const p = ( n: number, w = 2 ) => String( n ).padStart( w, '0' );
	return `${p( d.getHours() )}:${p( d.getMinutes() )}:${p( d.getSeconds() )}.${p( d.getMilliseconds(), 3 )}`;

}

function stamp( d = new Date() ) {

	const p = ( n: number ) => String( n ).padStart( 2, '0' );
	return `${d.getFullYear()}-${p( d.getMonth() + 1 )}-${p( d.getDate() )}-${p( d.getHours() )}${p( d.getMinutes() )}`;

}

function describe( v: unknown ) {

	if ( v instanceof Error ) return `${v.name}: ${v.message}`;
	return String( v ).slice( 0, 500 );

}

interface Totals {
	frames: number;
	long: number;
	upd: number;
	updMax: number;
	rnd: number;
	rndMax: number;
	gapMax: number;
	uploads: number;
	px: number;
	since: number;
}

const zero = ( since: number ): Totals => ( { frames: 0, long: 0, upd: 0, updMax: 0, rnd: 0, rndMax: 0, gapMax: 0, uploads: 0, px: 0, since } );

export class Journal {

	on: boolean;
	lines: string[];
	dropped: number;
	startedAt: Date | null;
	uploads: number;
	px: number;
	last: number;
	prev: { upd: number; rnd: number; uploads: number; px: number } | null;
	totals: Totals;
	hookedGl: GL | null;
	hookedErrors: boolean;

	constructor() {

		this.on = false;
		this.lines = [];
		this.dropped = 0;
		this.startedAt = null;
		this.uploads = 0;
		this.px = 0;
		this.last = 0;
		this.prev = null;
		this.totals = zero( 0 );
		this.hookedGl = null;
		this.hookedErrors = false;

	}

	start( gl: GL, header: string[] ) {

		if ( this.on ) return;
		this.hookGl( gl );
		this.hookErrors();
		this.on = true;
		this.startedAt ??= new Date();
		this.last = 0;
		this.prev = null;
		this.totals = zero( performance.now() );
		this.add( '--- запись начата ---' );
		for ( const h of header ) this.add( h );

	}

	stop() {

		if ( ! this.on ) return;
		this.add( '--- запись остановлена ---' );
		this.on = false;

	}

	clear() {

		this.lines = [];
		this.dropped = 0;
		this.startedAt = this.on ? new Date() : null;

	}

	add( msg: string ) {

		if ( ! this.on ) return;
		this.lines.push( `${clock()} ${msg}` );
		if ( this.lines.length > MAX_LINES ) {

			const cut = this.lines.length - MAX_LINES + 1000;
			this.lines.splice( 0, cut );
			this.dropped += cut;

		}

	}

	beginFrame( time: number, hz: number | null, context: () => string ) {

		if ( ! this.on ) return;
		const gap = this.last ? time - this.last : 0;
		this.last = time;
		const p = this.prev;
		if ( ! p || ! gap ) return;
		const t = this.totals;
		t.frames ++;
		t.upd += p.upd;
		t.rnd += p.rnd;
		t.updMax = Math.max( t.updMax, p.upd );
		t.rndMax = Math.max( t.rndMax, p.rnd );
		t.gapMax = Math.max( t.gapMax, gap );
		t.uploads += p.uploads;
		t.px += p.px;
		const limit = 1.5 * 1000 / ( hz || 60 );
		if ( gap > limit ) {

			t.long ++;
			this.add( `кадр ${gap.toFixed( 0 )} мс | update ${p.upd.toFixed( 1 )} | render ${p.rnd.toFixed( 1 )} | текстур ${p.uploads} (${( p.px / 1e6 ).toFixed( 2 )} Мпикс) | ${context()} | ${hz ? `VR ${hz} Гц` : 'ПК'}` );

		}

		const now = performance.now();
		if ( now - t.since >= SUMMARY_MS ) {

			const sec = ( now - t.since ) / 1000;
			this.add( `сводка ${sec.toFixed( 0 )} с: кадров ${t.frames} (${( t.frames / sec ).toFixed( 1 )}/с), долгих ${t.long}, самый долгий ${t.gapMax.toFixed( 0 )} мс | update ср ${( t.upd / Math.max( 1, t.frames ) ).toFixed( 1 )} макс ${t.updMax.toFixed( 1 )} | render ср ${( t.rnd / Math.max( 1, t.frames ) ).toFixed( 1 )} макс ${t.rndMax.toFixed( 1 )} | текстур ${t.uploads} (${( t.px / 1e6 ).toFixed( 1 )} Мпикс)` );
			this.totals = zero( now );

		}

	}

	endFrame( upd: number, rnd: number ) {

		if ( ! this.on ) return;
		this.prev = { upd, rnd, uploads: this.uploads, px: this.px };
		this.uploads = 0;
		this.px = 0;

	}

	text() {

		const head = this.dropped ? [ `(первые ${this.dropped} строк не поместились и выброшены)` ] : [];
		return [ ...head, ...this.lines ].join( '\n' ) + '\n';

	}

	fileName() {

		return `skystreet-log-${stamp( this.startedAt ?? new Date() )}.txt`;

	}

	hookGl( gl: GL ) {

		if ( this.hookedGl === gl ) return;
		if ( this.hookedGl ) throw new Error( 'журнал: контекст WebGL сменился, счётчик текстур уже стоит на старом' );
		this.hookedGl = gl;
		const g = gl as unknown as Record<string, ( ...a: unknown[] ) => unknown>;
		for ( const name of [ 'texImage2D', 'texSubImage2D', 'compressedTexImage2D' ] ) {

			const orig = g[ name ].bind( gl );
			g[ name ] = ( ...a: unknown[] ) => {

				if ( this.on ) {

					this.uploads ++;
					const src = a[ a.length - 1 ] as { width?: number; height?: number } | null;
					if ( src && src.width && src.height ) this.px += src.width * src.height;

				}

				return orig( ...a );

			};

		}

	}

	hookErrors() {

		if ( this.hookedErrors ) return;
		this.hookedErrors = true;
		window.addEventListener( 'error', ( e: ErrorEvent ) => this.add( `ошибка: ${e.message} (${e.filename}:${e.lineno}:${e.colno})` ) );
		window.addEventListener( 'unhandledrejection', ( e: PromiseRejectionEvent ) => this.add( `ошибка в промисе: ${describe( e.reason )}` ) );
		for ( const level of [ 'warn', 'error' ] as const ) {

			const orig = console[ level ];
			console[ level ] = ( ...a: unknown[] ) => {

				this.add( `${level === 'warn' ? 'предупреждение' : 'ошибка'}: ${a.map( describe ).join( ' ' )}` );
				orig.apply( console, a );

			};

		}

	}

}
