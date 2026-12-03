export interface RegistryEntry<T> {
	def: T;
	owner: string;
	rank: number;
	seq: number;
}

export class Registry<T extends { id: string }> {

	what: string;
	entries: Map<string, RegistryEntry<T>>;
	listeners: ( () => void )[];
	seq: number;

	constructor( what: string ) {

		this.what = what;
		this.entries = new Map();
		this.listeners = [];
		this.seq = 0;

	}

	add( def: T, owner: string, rank: number ) {

		if ( ! def || typeof def.id !== 'string' || ! def.id ) throw new Error( `${this.what}: нужен id` );
		const prev = this.entries.get( def.id );
		if ( prev ) throw new Error( `${this.what} «${def.id}» уже есть (из ${prev.owner})` );
		const entry = { def, owner, rank, seq: this.seq ++ };
		this.entries.set( def.id, entry );
		this.emit();
		return () => {

			if ( this.entries.get( def.id ) === entry ) this.remove( def.id );

		};

	}

	remove( id: string ) {

		if ( ! this.entries.delete( id ) ) return false;
		this.emit();
		return true;

	}

	get( id: string ) {

		return this.entries.get( id )?.def;

	}

	has( id: string ) {

		return this.entries.has( id );

	}

	owner( id: string ) {

		return this.entries.get( id )?.owner;

	}

	list(): T[] {

		return [ ...this.entries.values() ].sort( ( a, b ) => a.rank - b.rank || a.seq - b.seq ).map( ( e ) => e.def );

	}

	ownedBy( owner: string ): T[] {

		return this.list().filter( ( d ) => this.entries.get( d.id )!.owner === owner );

	}

	onChange( fn: () => void ) {

		this.listeners.push( fn );
		return () => {

			const i = this.listeners.indexOf( fn );
			if ( i >= 0 ) this.listeners.splice( i, 1 );

		};

	}

	emit() {

		for ( const fn of [ ...this.listeners ] ) fn();

	}

}
