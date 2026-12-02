// Синтезированный звук: ветер от скорости, шипение газа, выстрел троса, щелчок зацепа.
// Громкость по каналам 0..1
export interface Volumes { master: number; sfx: number; wind: number; engine: number }
// Шумовая петля: фильтр и громкость
interface NoiseLoop { f: BiquadFilterNode; g: GainNode }

export class GameAudio {

	ctx: AudioContext | null;
	vol: Volumes;
	// узлы создаются в start() по первому жесту пользователя; до этого методы ничего не делают (ctx === null)
	noise!: AudioBuffer;
	master!: GainNode;
	sfxBus!: GainNode;
	windBus!: GainNode;
	engBus!: GainNode;
	wind!: NoiseLoop;
	gas!: NoiseLoop;
	flap!: NoiseLoop;
	flapAm!: GainNode;
	flapLfo!: OscillatorNode;
	flapLfoGain!: GainNode;
	eng?: { osc: OscillatorNode; osc2: OscillatorNode; f: BiquadFilterNode; g: GainNode; lfo: OscillatorNode; lfoGain: GainNode; kind: string | null };

	constructor() {

		this.ctx = null;
		this.vol = { master: 0.8, sfx: 1, wind: 1, engine: 1 };

	}

	// Громкость по каналам 0..1: master — общая, sfx — выстрелы/щелчки/гудок, wind — ветер и газ, engine — моторы
	setVolumes( v: Partial<Volumes> ) {

		Object.assign( this.vol, v );
		if ( ! this.ctx ) return;
		const t = this.ctx.currentTime;
		this.master.gain.setTargetAtTime( this.vol.master, t, 0.05 );
		this.sfxBus.gain.setTargetAtTime( this.vol.sfx, t, 0.05 );
		this.windBus.gain.setTargetAtTime( this.vol.wind, t, 0.05 );
		this.engBus.gain.setTargetAtTime( this.vol.engine, t, 0.05 );

	}

	start() {

		if ( this.ctx ) {

			this.ctx.resume();
			return;

		}

		const AC = window.AudioContext || ( window as unknown as { webkitAudioContext?: typeof AudioContext } ).webkitAudioContext;
		if ( ! AC ) return;
		const ctx = this.ctx = new AC();
		const len = ctx.sampleRate * 2;
		const buf = ctx.createBuffer( 1, len, ctx.sampleRate );
		const d = buf.getChannelData( 0 );
		let b = 0;
		for ( let i = 0; i < len; i ++ ) {

			b = 0.97 * b + 0.03 * ( Math.random() * 2 - 1 );
			d[ i ] = b * 6 + ( Math.random() * 2 - 1 ) * 0.08;

		}

		this.noise = buf;
		this.master = ctx.createGain();
		this.master.gain.value = this.vol.master;
		this.master.connect( ctx.destination );
		const bus = ( v: number ) => {

			const g = ctx.createGain();
			g.gain.value = v;
			g.connect( this.master );
			return g;

		};
		this.sfxBus = bus( this.vol.sfx );
		this.windBus = bus( this.vol.wind );
		this.engBus = bus( this.vol.engine );

		const loop = ( filterType: BiquadFilterType, freq: number ) => {

			const src = ctx.createBufferSource();
			src.buffer = buf;
			src.loop = true;
			const f = ctx.createBiquadFilter();
			f.type = filterType;
			f.frequency.value = freq;
			const g = ctx.createGain();
			g.gain.value = 0;
			src.connect( f ).connect( g ).connect( this.windBus );
			src.start();
			return { f, g };

		};

		this.wind = loop( 'lowpass', 400 );
		this.gas = loop( 'highpass', 2500 );
		// хлопающая ткань плаща: полосовой шум с пульсацией громкости
		this.flap = loop( 'bandpass', 320 );
		this.flap.f.Q.value = 0.8;
		this.flapAm = ctx.createGain();
		this.flapAm.gain.value = 0;
		this.flap.g.disconnect();
		this.flap.g.connect( this.flapAm ).connect( this.windBus );
		this.flapLfo = ctx.createOscillator();
		this.flapLfo.frequency.value = 9;
		this.flapLfoGain = ctx.createGain();
		this.flapLfoGain.gain.value = 0;
		this.flapLfo.connect( this.flapLfoGain ).connect( this.flapAm.gain );
		this.flapLfo.start();

	}

	update( speed: number, gasOn: boolean ) {

		if ( ! this.ctx ) return;
		const t = this.ctx.currentTime;
		const w = Math.min( 1, ( speed / 55 ) ** 1.6 );
		this.wind.g.gain.setTargetAtTime( w * 0.9, t, 0.1 );
		this.wind.f.frequency.setTargetAtTime( 250 + speed * 22, t, 0.1 );
		this.gas.g.gain.setTargetAtTime( gasOn ? 0.25 : 0, t, 0.04 );

	}

	// Плащ: open — раскрыт, speed — м/с (чем быстрее, тем чаще и громче хлопает)
	cape( open: boolean, speed = 0 ) {

		if ( ! this.ctx ) return;
		const t = this.ctx.currentTime;
		const k = open ? Math.min( 1, 0.35 + speed / 40 ) : 0;
		this.flap.g.gain.setTargetAtTime( k * 0.55, t, 0.08 );
		this.flapAm.gain.setTargetAtTime( k * 0.6, t, 0.08 );
		this.flapLfoGain.gain.setTargetAtTime( k * 0.4, t, 0.08 );
		this.flapLfo.frequency.setTargetAtTime( 7 + speed * 0.35, t, 0.2 );
		this.flap.f.frequency.setTargetAtTime( 260 + speed * 9, t, 0.2 );

	}

	// Мотор транспорта: kind = 'car' | 'heli' | 'ufo' | null (тишина). rpm, load — 0..1
	engine( kind: string | null, rpm = 0, load = 0 ) {

		if ( ! this.ctx ) return;
		const ctx = this.ctx, t = ctx.currentTime;
		if ( ! this.eng ) {

			const osc = ctx.createOscillator(), osc2 = ctx.createOscillator();
			const f = ctx.createBiquadFilter();
			f.type = 'lowpass';
			const g = ctx.createGain(), am = ctx.createGain();
			const lfo = ctx.createOscillator(), lfoGain = ctx.createGain();
			g.gain.value = 0;
			am.gain.value = 1;
			lfoGain.gain.value = 0;
			lfo.connect( lfoGain ).connect( am.gain );
			osc.connect( f );
			osc2.connect( f );
			f.connect( am ).connect( g ).connect( this.engBus );
			osc.start();
			osc2.start();
			lfo.start();
			this.eng = { osc, osc2, f, g, lfo, lfoGain, kind: null };

		}

		const e = this.eng;
		if ( e.kind !== kind && kind ) {

			e.osc.type = kind === 'ufo' ? 'sine' : 'sawtooth';
			e.osc2.type = kind === 'ufo' ? 'triangle' : 'square';
			e.kind = kind;

		}

		const set = ( param: AudioParam, v: number, tc = 0.08 ) => param.setTargetAtTime( v, t, tc );
		if ( ! kind ) {

			set( e.g.gain, 0, 0.15 );
			return;

		}

		if ( kind === 'car' ) {

			set( e.osc.frequency, 42 + rpm * 150 );
			set( e.osc2.frequency, 21 + rpm * 75 );
			set( e.f.frequency, 350 + load * 1600 );
			set( e.g.gain, 0.05 + 0.09 * load + 0.03 * rpm );
			set( e.lfoGain.gain, 0 );

		} else if ( kind === 'heli' ) {

			// «хлопки» лопастей: модуляция громкости с частотой прохода лопастей
			set( e.osc.frequency, 34 + rpm * 10 );
			set( e.osc2.frequency, 68 + rpm * 20 );
			set( e.f.frequency, 180 + load * 500 );
			set( e.g.gain, 0.2 * rpm );
			set( e.lfo.frequency, 2 + rpm * 15 );
			set( e.lfoGain.gain, 0.85 * rpm );

		} else if ( kind === 'plane' ) {

			// поршневой мотор с винтом
			set( e.osc.frequency, 45 + rpm * 70 );
			set( e.osc2.frequency, 90 + rpm * 140 );
			set( e.f.frequency, 500 + load * 1500 );
			set( e.g.gain, 0.07 + 0.1 * rpm );
			set( e.lfo.frequency, 8 + rpm * 30 );
			set( e.lfoGain.gain, 0.3 );

		} else {

			set( e.osc.frequency, 70 + rpm * 90 );
			set( e.osc2.frequency, 140 + rpm * 180 );
			set( e.f.frequency, 700 + load * 1500 );
			set( e.g.gain, 0.07 + 0.05 * load );
			set( e.lfo.frequency, 5 );
			set( e.lfoGain.gain, 0.25 );

		}

	}

	horn() {

		if ( ! this.ctx ) return;
		const ctx = this.ctx, t = ctx.currentTime;
		for ( const fr of [ 392, 494 ] ) {

			const o = ctx.createOscillator();
			o.type = 'square';
			o.frequency.value = fr;
			const g = ctx.createGain();
			g.gain.setValueAtTime( 0.12, t );
			g.gain.setTargetAtTime( 0, t + 0.35, 0.05 );
			o.connect( g ).connect( this.sfxBus );
			o.start( t );
			o.stop( t + 0.6 );

		}

	}

	// Треск ломающегося ствола и глухой удар о землю
	crack( gain = 0.5 ) {

		this.burst( { freq: 2200, dur: 0.09, gain } );
		this.burst( { freq: 900, dur: 0.25, gain: gain * 0.7 } );
		this.click( 140, 0.18, gain * 0.6 );

	}

	thud( gain = 0.5 ) {

		this.burst( { freq: 160, dur: 0.45, gain, type: 'lowpass' } );
		this.burst( { freq: 2600, dur: 0.35, gain: gain * 0.25, type: 'highpass' } ); // шелест кроны

	}

	burst( { freq = 1800, dur = 0.12, gain = 0.4, type = 'bandpass' }: { freq?: number; dur?: number; gain?: number; type?: BiquadFilterType } = {} ) {

		if ( ! this.ctx ) return;
		const ctx = this.ctx, t = ctx.currentTime;
		const src = ctx.createBufferSource();
		src.buffer = this.noise;
		const f = ctx.createBiquadFilter();
		f.type = type;
		f.frequency.value = freq;
		const g = ctx.createGain();
		g.gain.setValueAtTime( gain, t );
		g.gain.exponentialRampToValueAtTime( 0.001, t + dur );
		src.connect( f ).connect( g ).connect( this.sfxBus );
		src.start( t, Math.random() );
		src.stop( t + dur + 0.05 );

	}

	click( freq = 900, dur = 0.05, gain = 0.35 ) {

		if ( ! this.ctx ) return;
		const ctx = this.ctx, t = ctx.currentTime;
		const o = ctx.createOscillator();
		o.frequency.setValueAtTime( freq, t );
		o.frequency.exponentialRampToValueAtTime( freq * 0.4, t + dur );
		const g = ctx.createGain();
		g.gain.setValueAtTime( gain, t );
		g.gain.exponentialRampToValueAtTime( 0.001, t + dur );
		o.connect( g ).connect( this.sfxBus );
		o.start( t );
		o.stop( t + dur + 0.02 );

	}

}
