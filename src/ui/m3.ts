// Material 3 Expressive для интерфейсов, нарисованных на canvas (меню в VR, экран на запястье, табличка).
// Цвета берутся из тех же CSS-токенов, что и у страницы (src/style.css), — одна схема на всё.

export const FONT = '"Roboto Flex", system-ui, sans-serif';
export const ICONS = '"Material Symbols Rounded"';

const FALLBACK = {
	primary: '#ffb59a', onPrimary: '#5b1b00', primaryContainer: '#812900', onPrimaryContainer: '#ffdbcf',
	secondaryContainer: '#663c2c', onSecondaryContainer: '#ffdbcf',
	tertiary: '#a0c9ff', tertiaryContainer: '#00497e', onTertiaryContainer: '#d2e4ff',
	error: '#ffb4ab', errorContainer: '#93000a', onErrorContainer: '#ffdad6',
	surface: '#11131a', surfaceContainerLow: '#191b23', surfaceContainer: '#1d1f27', surfaceContainerHigh: '#282a31',
	surfaceContainerHighest: '#32343c', onSurface: '#e1e2ec', onSurfaceVariant: '#c1c6d9', outline: '#8b90a2', outlineVariant: '#414656',
};

export type Colors = typeof FALLBACK;

let cached: Colors | null = null;

// Токены цвета: { primary, onPrimary, surfaceContainerHigh, … }
export function colors() {

	if ( cached ) return cached;
	const out = { ...FALLBACK };
	try {

		const cs = getComputedStyle( document.documentElement );
		for ( const k of Object.keys( out ) ) {

			const v = cs.getPropertyValue( '--md-sys-color-' + k.replace( /[A-Z]/g, ( m ) => '-' + m.toLowerCase() ) ).trim();
			if ( v ) out[ k as keyof Colors ] = v;

		}

	} catch ( e ) { /* вне браузера — запасные значения */ }

	cached = out;
	return out;

}

// Прозрачность поверх цвета: '#rrggbb' → rgba
export function alpha( hex: string, a: number ) {

	const n = parseInt( hex.slice( 1 ), 16 );
	return `rgba(${( n >> 16 ) & 255},${( n >> 8 ) & 255},${n & 255},${a})`;

}

// Шрифт для canvas: вес по шкале Material (400 — обычный, 600–800 — выделенный, как в Expressive)
export function font( c: CanvasRenderingContext2D, px: number, weight = 400, stretch: CanvasFontStretch = 'normal' ) {

	c.font = `${weight} ${px}px ${FONT}`;
	if ( 'fontStretch' in c ) c.fontStretch = stretch;

}

// Шрифты подгружаются один раз; когда готовы — перерисовать всё, что нарисовали раньше
const waiting: ( () => void )[] = [];
export const fontsReady = ( typeof document !== 'undefined' && document.fonts ? Promise.all( [
	document.fonts.load( `400 24px ${FONT}`, 'Аа' ),
	document.fonts.load( `700 24px ${FONT}`, 'Аа' ),
	document.fonts.load( `800 24px ${FONT}`, 'Аа' ),
	document.fonts.load( `24px ${ICONS}`, 'menu' ),
] ) : Promise.resolve() ).catch( () => {} ).then( () => {

	for ( const f of waiting ) f();

} );
export function onFonts( fn: () => void ) {

	waiting.push( fn );

}

// Иконка Material Symbols по имени (лигатура)
export function icon( c: CanvasRenderingContext2D, name: string, x: number, y: number, size: number, color: string ) {

	c.save();
	c.font = `${size}px ${ICONS}`;
	c.fillStyle = color;
	c.textAlign = 'center';
	c.textBaseline = 'middle';
	c.fillText( name, x, y );
	c.restore();

}

// Прямоугольник со скруглением (число или [tl, tr, br, bl]); r ≥ h/2 — «таблетка»
export function shape( c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number | number[] ) {

	c.beginPath();
	c.roundRect( x, y, w, h, Array.isArray( r ) ? r.map( ( v ) => Math.min( v, h / 2, w / 2 ) ) : Math.min( r, h / 2, w / 2 ) );

}

// «Клавиша — действие · Клавиша — действие» → [{ key, text }]
export interface Hint { key: string | null; text: string }

export function parseHints( str = '' ) {

	return str.split( ' · ' ).map( ( s ) => s.trim() ).filter( Boolean ).map( ( s ): Hint => {

		const i = s.search( / [—-] / );
		return i > 0 && i < 40 ? { key: s.slice( 0, i ), text: s.slice( i + 3 ) } : { key: null, text: s };

	} );

}

// Подсказки как «клавиша-плашка + действие», с переносом по ширине. Возвращает высоту.
export function drawHints( c: CanvasRenderingContext2D, items: Hint[], x: number, y: number, maxW: number, { size = 24, gap = 14, align = 'left' } = {} ) {

	const m = colors();
	const lineH = size * 1.75, padX = size * 0.45;
	// раскладываем по строкам
	const lines: number[][] = [ [] ];
	let lw = 0;
	const widths = items.map( ( it ) => {

		font( c, size, 700 );
		const kw = it.key ? c.measureText( it.key ).width + padX * 2 : 0;
		font( c, size, 400 );
		const tw = c.measureText( it.text ).width;
		return { kw, tw, w: kw + ( kw ? size * 0.4 : 0 ) + tw };

	} );
	items.forEach( ( it, i ) => {

		const w = widths[ i ].w;
		if ( lw > 0 && lw + gap * 2 + w > maxW ) {

			lines.push( [] );
			lw = 0;

		}

		lines[ lines.length - 1 ].push( i );
		lw += ( lw > 0 ? gap * 2 : 0 ) + w;

	} );
	c.textBaseline = 'middle';
	lines.forEach( ( line, li ) => {

		const total = line.reduce( ( s, i, k ) => s + widths[ i ].w + ( k ? gap * 2 : 0 ), 0 );
		let cx = align === 'center' ? x + ( maxW - total ) / 2 : align === 'right' ? x + maxW - total : x;
		const cy = y + li * lineH + lineH / 2;
		for ( const i of line ) {

			const it = items[ i ], wd = widths[ i ];
			if ( it.key ) {

				c.fillStyle = m.surfaceContainerHighest;
				shape( c, cx, cy - size * 0.72, wd.kw, size * 1.44, size * 0.35 );
				c.fill();
				font( c, size, 700 );
				c.fillStyle = m.onSurface;
				c.textAlign = 'center';
				c.fillText( it.key, cx + wd.kw / 2, cy + 1 );
				cx += wd.kw + size * 0.4;

			}

			font( c, size, 400 );
			c.fillStyle = m.onSurfaceVariant;
			c.textAlign = 'left';
			c.fillText( it.text, cx, cy + 1 );
			cx += wd.tw + gap * 2;

		}

	} );
	return lines.length * lineH;

}
