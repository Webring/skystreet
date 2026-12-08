import type { SkinDef } from '../content/types.ts';

export interface SkinSpec {
	id: string;
	helmet: string;
	suit: string;
	colors: string[];
}

export interface SkinPart {
	id: string;
	label: string;
}

export const HELMETS: SkinPart[] = [
	{ id: 'dome', label: 'Купол' },
	{ id: 'visor', label: 'Забрало' },
	{ id: 'crest', label: 'Гребень' },
	{ id: 'mask', label: 'Маска' },
	{ id: 'hood', label: 'Капюшон' },
	{ id: 'cap', label: 'Кепка' },
];

export const SUITS: SkinPart[] = [
	{ id: 'plain', label: 'Однотонный' },
	{ id: 'stripe', label: 'Полоса' },
	{ id: 'chevron', label: 'Шеврон' },
	{ id: 'split', label: 'Кокетка' },
	{ id: 'belt', label: 'Ремни' },
];

export const COLOR_SLOTS = [ 'Костюм', 'Акцент', 'Визор' ];

export const SKIN_PALETTE = [
	'#ff7a1a', '#d33a2c', '#ff3df0', '#8a4dff', '#5b6cff', '#2f7dd1', '#39c6ff', '#39ff88',
	'#5d6b3f', '#c9a46a', '#f2c14e', '#ffd166', '#f4f4f4', '#8b90a2', '#2b2f3a', '#16181f',
];

export const BUILTIN_SKINS: SkinDef[] = [
	{ id: 'courier', name: 'Курьер', icon: 'local_shipping', helmet: 'dome', suit: 'stripe', colors: [ '#ff7a1a', '#2b2f3a', '#9fd8ff' ] },
	{ id: 'pilot', name: 'Пилот', icon: 'flight', helmet: 'visor', suit: 'chevron', colors: [ '#5d6b3f', '#d9c38c', '#ffb000' ] },
	{ id: 'midnight', name: 'Полночь', icon: 'dark_mode', helmet: 'mask', suit: 'plain', colors: [ '#1d2030', '#5b6cff', '#8fe3ff' ] },
	{ id: 'neon', name: 'Неон', icon: 'bolt', helmet: 'crest', suit: 'split', colors: [ '#16181f', '#39ff88', '#ff3df0' ] },
	{ id: 'rescue', name: 'Спасатель', icon: 'emergency', helmet: 'dome', suit: 'belt', colors: [ '#d33a2c', '#f4f4f4', '#ffd166' ] },
	{ id: 'glacier', name: 'Ледник', icon: 'ac_unit', helmet: 'visor', suit: 'split', colors: [ '#e8f1f8', '#2f7dd1', '#1c2b3a' ] },
	{ id: 'dune', name: 'Дюна', icon: 'landscape', helmet: 'hood', suit: 'belt', colors: [ '#c9a46a', '#6b4f2a', '#2a2a2a' ] },
	{ id: 'classic', name: 'Классика', icon: 'sports_motorsports', helmet: 'cap', suit: 'plain', colors: [ '#3a6ea5', '#f2c14e', '#333333' ] },
];

const TOKEN_RE = /^[A-Za-z0-9_.:-]+$/;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export function specOf( def: SkinDef ): SkinSpec {

	return { id: def.id, helmet: def.helmet, suit: def.suit, colors: def.colors.slice( 0, 3 ).map( ( c ) => c.toLowerCase() ) };

}

export const DEFAULT_SKIN: SkinSpec = specOf( BUILTIN_SKINS[ 0 ] );

export function isToken( s: unknown, max: number ): s is string {

	return typeof s === 'string' && s.length > 0 && s.length <= max && TOKEN_RE.test( s );

}

export function isColor( s: unknown ): s is string {

	return typeof s === 'string' && COLOR_RE.test( s );

}

export function partLabel( parts: SkinPart[], id: string ) {

	return parts.find( ( p ) => p.id === id )?.label ?? id;

}

export function knownPart( parts: SkinPart[], id: string ) {

	return parts.some( ( p ) => p.id === id ) ? id : parts[ 0 ].id;

}

export function skinColors( spec: SkinSpec ): [ string, string, string ] {

	const c = spec.colors;
	return [ c[ 0 ] ?? DEFAULT_SKIN.colors[ 0 ], c[ 1 ] ?? c[ 0 ] ?? DEFAULT_SKIN.colors[ 1 ], c[ 2 ] ?? DEFAULT_SKIN.colors[ 2 ] ];

}

export function readSkin( raw: unknown ): SkinSpec | null {

	if ( ! raw || typeof raw !== 'object' ) return null;
	const r = raw as Record<string, unknown>;
	if ( ! isToken( r.id, 48 ) || ! isToken( r.helmet, 24 ) || ! isToken( r.suit, 24 ) ) return null;
	if ( ! Array.isArray( r.colors ) || ! r.colors.length || r.colors.length > 4 || ! r.colors.every( isColor ) ) return null;
	return { id: r.id, helmet: r.helmet, suit: r.suit, colors: ( r.colors as string[] ).map( ( c ) => c.toLowerCase() ) };

}

export function sameSkin( a: SkinSpec, b: SkinSpec ) {

	return a.id === b.id && a.helmet === b.helmet && a.suit === b.suit && a.colors.join() === b.colors.join();

}

export function checkSkin( def: SkinDef ) {

	const what = `скин «${def?.id}»`;
	if ( ! def || ! isToken( def.id, 48 ) ) throw new Error( `${what}: id должен состоять из латиницы, цифр и знаков _ - . :, до 48 знаков` );
	if ( typeof def.name !== 'string' || ! def.name.trim() ) throw new Error( `${what}: нужно name` );
	if ( def.icon !== undefined && typeof def.icon !== 'string' ) throw new Error( `${what}: icon должен быть строкой` );
	if ( ! isToken( def.helmet, 24 ) ) throw new Error( `${what}: helmet должен быть одним из ${HELMETS.map( ( h ) => h.id ).join( ', ' )}` );
	if ( ! isToken( def.suit, 24 ) ) throw new Error( `${what}: suit должен быть одним из ${SUITS.map( ( s ) => s.id ).join( ', ' )}` );
	if ( ! Array.isArray( def.colors ) || def.colors.length < 1 || def.colors.length > 3 || ! def.colors.every( isColor ) ) throw new Error( `${what}: в colors нужно от 1 до 3 цветов вида #rrggbb` );

}
