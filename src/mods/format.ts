// Формат пользовательских модов .flymod (версия 1) — общие правила для игры (браузер) и скриптов (Bun).

export const FORMAT = 'flymod';
export const VERSION = 2;
export const MANIFEST = 'manifest.json';
export const ID_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;

export interface ModManifest {
	format: typeof FORMAT;
	version: number;
	id: string;
	title: string;
	description?: string;
	author?: string;
	modVersion?: string;
	entry: string;
}

const str = ( v: unknown ): v is string => typeof v === 'string' && v.length > 0;

// Проверка manifest.json. Возвращает { errors, warnings }; мод годится, если errors пуст.
// files — множество путей внутри пакета (если известно): проверяем, что entry есть в архиве.
export function validateModManifest( m: any, files: Set<string> | null = null ) {

	const errors: string[] = [], warnings: string[] = [];
	const need = ( ok: unknown, msg: string ) => ok || errors.push( msg );
	if ( ! m || typeof m !== 'object' || Array.isArray( m ) ) return { errors: [ 'manifest.json — не объект JSON' ], warnings };
	need( m.format === FORMAT, `format должен быть "${FORMAT}"` );
	need( Number.isInteger( m.version ) && m.version >= 1, 'version — целое число ≥ 1' );
	if ( Number.isInteger( m.version ) && m.version > VERSION ) errors.push( `мод версии ${m.version}, а игра понимает до ${VERSION} — обнови игру` );
	need( str( m.id ) && ID_RE.test( m.id ), 'id — латиница, цифры, - и _, до 40 знаков, с маленькой буквы или цифры' );
	need( str( m.title ), 'title — название мода' );
	need( str( m.entry ), 'entry — главный JS-файл мода' );
	if ( str( m.entry ) ) {

		if ( m.entry.startsWith( '/' ) || m.entry.includes( '..' ) || m.entry.includes( '\\' ) ) {

			errors.push( 'entry — относительный путь внутри пакета без ..' );

		}

		if ( ! /\.(mjs|js)$/i.test( m.entry ) ) errors.push( 'entry — файл должен оканчиваться на .js или .mjs' );
		if ( files && ! files.has( m.entry ) ) errors.push( `нет файла ${m.entry}` );

	}

	if ( m.description !== undefined && typeof m.description !== 'string' ) warnings.push( 'description должен быть строкой' );
	if ( m.author !== undefined && typeof m.author !== 'string' ) warnings.push( 'author должен быть строкой' );
	if ( m.modVersion !== undefined && typeof m.modVersion !== 'string' ) warnings.push( 'modVersion должен быть строкой' );
	return { errors, warnings };

}
