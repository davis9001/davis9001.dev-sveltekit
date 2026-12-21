/**
 * The band the hands play. The music runs by itself: `arrangement.ts` says which notes and drums
 * fall on each sixteenth, and this file makes their sound. `apply` takes the latest
 * `PerformanceState` each frame and moves the sound toward it; `trigger` plays the one-off sounds.
 * Everything goes through an analyser, so the particles hear exactly what the visitor hears.
 *
 * The parts:
 *   keys     an electric piano made with FM: a sine whose pitch is shaken by a second sine. The
 *            shake is strong at the start of a note and dies away, so a note starts bright.
 *   pad      the same chord held on detuned saws, through a chorus.
 *   bass     a sine an octave under a filtered saw, one note at a time.
 *   drums    made once at the start (kick, clap, snare, hats, shaker, rim) and played as samples.
 *   voices   one for each hand: detuned saws through a low-pass, with a vibrato that comes in late.
 *   plucks   a mallet (FM) for the runs of notes and for the tune that plays with no hand in view.
 *   bell     an FM bell for a pinch and for a letter.
 * They meet in a room (a convolution reverb, `impulse.ts`) and an echo that goes from side to side.
 * The kick pushes the music down for a moment. One compressor and one limiter hold the whole mix.
 */
import {
	bassNote,
	drumHits,
	keysAt,
	STEPS_PER_BAR,
	STEPS_PER_CHORD,
	swingDelay,
	transitionAt,
	tuneFor,
	voicing,
	type Drum,
	type Note
} from './arrangement';
import { roomImpulse } from './impulse';
import type { AudioSource } from './media';
import { harmonyAt, midiToHz, type PerformanceEvent, type PerformanceState } from './performance';

export interface Instrument extends AudioSource {
	kind: 'hands';
	apply(state: PerformanceState): void;
	trigger(event: PerformanceEvent): void;
	/** The bar the music is in, counted from 0. Give it to `Performance.update`. */
	readonly bar: number;
}

/** The band on any audio context, so a test can render it faster than real time. */
export interface Band {
	/** The finished mix. Connect it to the speakers. */
	readonly out: AudioNode;
	apply(state: PerformanceState): void;
	trigger(event: PerformanceEvent): void;
	/** Put every note that starts before `horizon` (context time, seconds) on the clock. */
	scheduleUntil(horizon: number): void;
	readonly bar: number;
}

/** The parts of the mix. `solo` in `buildBand` plays one of them alone. */
export type Stem = 'drums' | 'bass' | 'pad' | 'keys' | 'voices' | 'plucks' | 'fx';

/** How many sixteenths apart the notes of a run are, by its rate: 1, 2 or 3. */
const RUN_STRIDE = [0, 4, 2, 1];
const ROLES = ['lead', 'support'] as const;
/** The six tones of a cymbal: they are not in tune with each other, which is the point. */
const METAL = [2, 3, 4.16, 5.43, 6.79, 8.21].map((r) => r * 40);

/**
 * How loud each part is in the mix. `MAKEUP` comes after the compressor: the browser's compressor
 * turns its own output up by about 6 dB at these settings, and this takes that back.
 */
const MIX: Record<Stem, number> = {
	drums: 1,
	bass: 0.27,
	pad: 1,
	keys: 1.6,
	voices: 1,
	plucks: 1.5,
	fx: 1
};
const MAKEUP = 0.7;

/** How loud each drum is among the drums. */
const DRUM_LEVEL: Record<Drum, number> = {
	kick: 0.9,
	clap: 0.5,
	snare: 0.34,
	hat: 0.5,
	openHat: 0.32,
	shaker: 0.3,
	rim: 0.26
};

const softClip = (drive: number) => {
	const curve = new Float32Array(1024);
	const top = Math.tanh(drive);
	for (let i = 0; i < curve.length; i++)
		curve[i] = Math.tanh(((i / (curve.length - 1)) * 2 - 1) * drive) / top;
	return curve;
};

const whiteNoise = (ctx: BaseAudioContext, seconds: number) => {
	const buffer = ctx.createBuffer(1, Math.floor(ctx.sampleRate * seconds), ctx.sampleRate);
	const data = buffer.getChannelData(0);
	for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
	return buffer;
};

/** Makes the drum sounds once. Each one is its own short render, then set to the same peak. */
async function renderDrums(sampleRate: number): Promise<Record<Drum | 'impact', AudioBuffer>> {
	const render = async (seconds: number, build: (c: OfflineAudioContext) => void) => {
		const c = new OfflineAudioContext(1, Math.ceil(seconds * sampleRate), sampleRate);
		build(c);
		const buffer = await c.startRendering();
		const data = buffer.getChannelData(0);
		let peak = 0;
		for (let i = 0; i < data.length; i++) peak = Math.max(peak, Math.abs(data[i]));
		const fade = Math.floor(sampleRate * 0.004);
		for (let i = 0; i < data.length; i++)
			data[i] *= (0.9 / (peak || 1)) * Math.min(1, (data.length - 1 - i) / fade);
		return buffer;
	};
	const noise = (c: OfflineAudioContext, into: AudioNode) => {
		const src = c.createBufferSource();
		src.buffer = whiteNoise(c, c.length / sampleRate);
		src.connect(into);
		src.start(0);
	};
	const filter = (c: OfflineAudioContext, type: BiquadFilterType, hz: number, q = 0.7) => {
		const f = c.createBiquadFilter();
		f.type = type;
		f.frequency.value = hz;
		f.Q.value = q;
		return f;
	};
	/** A gain that jumps to `peak` and falls away with the time constant `tau`. */
	const fall = (c: OfflineAudioContext, peak: number, tau: number, hold = 0.001) => {
		const g = c.createGain();
		g.gain.setValueAtTime(peak, 0);
		g.gain.setTargetAtTime(0, hold, tau);
		return g;
	};
	const metal = (c: OfflineAudioContext, into: AudioNode) => {
		for (const hz of METAL) {
			const o = c.createOscillator();
			o.type = 'square';
			o.frequency.value = hz;
			o.connect(into);
			o.start(0);
		}
	};
	const cymbal = (tau: number) => (c: OfflineAudioContext) => {
		const band = filter(c, 'bandpass', 10000, 0.8);
		// The tones all start at the same moment, which is a click. A short rise hides it.
		const g = c.createGain();
		g.gain.setValueAtTime(0, 0);
		g.gain.linearRampToValueAtTime(1, 0.0015);
		g.gain.setTargetAtTime(0, 0.0015, tau);
		band
			.connect(filter(c, 'highpass', 7000))
			.connect(g)
			.connect(c.destination);
		metal(c, band);
		// A little plain noise over the tones, for air.
		const air = fall(c, 0.5, tau * 0.7);
		const hiss = filter(c, 'highpass', 9000);
		noise(c, hiss);
		hiss.connect(air).connect(c.destination);
	};

	const [kick, clap, snare, hat, openHat, shaker, rim, impact] = await Promise.all([
		render(0.45, (c) => {
			// The body: a sine that falls fast from a knock to a low note, pushed into a soft clip.
			const o = c.createOscillator();
			o.frequency.setValueAtTime(175, 0);
			o.frequency.exponentialRampToValueAtTime(56, 0.055);
			o.frequency.exponentialRampToValueAtTime(42, 0.45);
			const shape = c.createWaveShaper();
			shape.curve = softClip(2.4);
			o.connect(fall(c, 1, 0.07, 0.05))
				.connect(shape)
				.connect(c.destination);
			o.start(0);
			// The click of the beater.
			const click = fall(c, 0.3, 0.003);
			const top = filter(c, 'highpass', 2500);
			noise(c, top);
			top.connect(click).connect(c.destination);
		}),
		render(0.5, (c) => {
			// Three fast bursts and a tail: several hands that do not land together.
			const g = c.createGain();
			for (const [at, peak] of [
				[0, 0.8],
				[0.011, 0.7],
				[0.022, 1]
			]) {
				g.gain.setValueAtTime(peak, at);
				g.gain.exponentialRampToValueAtTime(0.12, at + 0.009);
			}
			g.gain.setTargetAtTime(0, 0.032, 0.07);
			const band = filter(c, 'bandpass', 1250, 1.1);
			noise(c, band);
			band
				.connect(filter(c, 'highpass', 550))
				.connect(g)
				.connect(c.destination);
		}),
		render(0.4, (c) => {
			const o = c.createOscillator();
			o.type = 'triangle';
			o.frequency.setValueAtTime(215, 0);
			o.frequency.exponentialRampToValueAtTime(172, 0.05);
			o.connect(fall(c, 0.6, 0.045)).connect(c.destination);
			o.start(0);
			const wires = filter(c, 'highpass', 1100);
			noise(c, wires);
			wires.connect(fall(c, 0.75, 0.065)).connect(c.destination);
		}),
		render(0.2, cymbal(0.024)),
		render(0.7, cymbal(0.11)),
		render(0.16, (c) => {
			const g = c.createGain();
			g.gain.setValueAtTime(0, 0);
			g.gain.linearRampToValueAtTime(1, 0.012);
			g.gain.setTargetAtTime(0, 0.012, 0.022);
			const band = filter(c, 'bandpass', 6500, 1.2);
			noise(c, band);
			band.connect(g).connect(c.destination);
		}),
		render(0.12, (c) => {
			const out = filter(c, 'highpass', 400);
			out.connect(c.destination);
			for (const [hz, tau, type] of [
				[880, 0.012, 'triangle'],
				[1730, 0.006, 'sine']
			] as const) {
				const o = c.createOscillator();
				o.type = type;
				o.frequency.value = hz;
				o.connect(fall(c, 0.7, tau)).connect(out);
				o.start(0);
			}
		}),
		render(3.2, (c) => {
			// A cymbal wash over a low boom.
			const wash = filter(c, 'highpass', 2600);
			noise(c, wash);
			wash.connect(fall(c, 0.55, 0.6)).connect(c.destination);
			const band = filter(c, 'bandpass', 8000, 0.6);
			metal(c, band);
			band.connect(fall(c, 0.25, 0.45)).connect(c.destination);
			const boom = c.createOscillator();
			boom.frequency.setValueAtTime(75, 0);
			boom.frequency.exponentialRampToValueAtTime(36, 0.9);
			boom.connect(fall(c, 0.9, 0.35, 0.05)).connect(c.destination);
			boom.start(0);
		})
	]);
	return { kick, clap, snare, hat, openHat, shaker, rim, impact };
}

/** For a test: one part alone, or the mix before the compressor and the limiter. */
export interface BandOptions {
	solo?: Stem;
	raw?: boolean;
}

export async function buildBand(ctx: BaseAudioContext, options: BandOptions = {}): Promise<Band> {
	const heard = (stem: Stem) => (options.solo && options.solo !== stem ? 0 : 1);
	const drums = await renderDrums(ctx.sampleRate);
	const gain = (value: number) => {
		const g = ctx.createGain();
		g.gain.value = value;
		return g;
	};
	const biquad = (type: BiquadFilterType, hz: number, q = 0.7) => {
		const f = ctx.createBiquadFilter();
		f.type = type;
		f.frequency.value = hz;
		f.Q.value = q;
		return f;
	};
	const panner = (where: number) => {
		const p = ctx.createStereoPanner();
		p.pan.value = Math.max(-1, Math.min(1, where));
		return p;
	};
	const lfo = (hz: number, depth: number, to: AudioParam) => {
		const o = ctx.createOscillator();
		o.frequency.value = hz;
		const g = gain(depth);
		o.connect(g).connect(to);
		o.start();
		return g;
	};
	const wave = (level: (n: number) => number, harmonics = 40) => {
		const imag = new Float32Array(harmonics + 1);
		for (let n = 1; n <= harmonics; n++) imag[n] = level(n);
		return ctx.createPeriodicWave(new Float32Array(harmonics + 1), imag);
	};
	// A saw whose high harmonics are turned down, and a hollow tone with mostly odd harmonics.
	const warm = wave((n) => Math.exp(-n / 16) / n);
	const hollow = wave((n) => (n % 2 ? 1 : 0.18) / Math.pow(n, 1.15), 28);

	// The end of the line: a compressor that holds the mix together, then a limiter as a ceiling.
	const master = gain(0);
	const glue = ctx.createDynamicsCompressor();
	glue.threshold.value = -17;
	glue.knee.value = 12;
	glue.ratio.value = 2.5;
	glue.attack.value = 0.02;
	glue.release.value = 0.25;
	const limiter = ctx.createDynamicsCompressor();
	limiter.threshold.value = -2;
	limiter.knee.value = 0;
	limiter.ratio.value = 20;
	limiter.attack.value = 0.001;
	limiter.release.value = 0.08;
	const sum = gain(1);
	// A little air on top of everything.
	const air = biquad('highshelf', 4500);
	air.gain.value = 4.5;
	sum.connect(biquad('highpass', 28)).connect(air).connect(glue);
	glue.connect(gain(MAKEUP)).connect(limiter);
	(options.raw ? sum : limiter).connect(master);

	const stems = Object.fromEntries(
		(['drums', 'bass', 'pad', 'keys', 'voices', 'plucks', 'fx'] as const).map((name) => [
			name,
			gain(1)
		])
	) as Record<Stem, GainNode>;
	// The kick pushes these down for a moment, so it has the low end to itself when it lands.
	const duck = gain(1);
	const bassDuck = gain(1);
	duck.connect(sum);
	bassDuck.connect(sum);
	stems.drums.connect(sum);
	stems.bass.connect(bassDuck);
	for (const name of ['pad', 'keys', 'voices', 'plucks', 'fx'] as const) stems[name].connect(duck);

	// The room. What goes in has its low end cut, so the bass and the kick stay clear.
	const reverb = ctx.createConvolver();
	reverb.normalize = false;
	const [left, right] = roomImpulse(ctx.sampleRate, 3.4);
	const room = ctx.createBuffer(2, left.length, ctx.sampleRate);
	room.copyToChannel(left as Float32Array<ArrayBuffer>, 0);
	room.copyToChannel(right as Float32Array<ArrayBuffer>, 1);
	reverb.buffer = room;
	const toRoom = biquad('highpass', 240);
	const roomWet = gain(0.5);
	toRoom.connect(reverb).connect(roomWet).connect(sum);

	// The echo: left, then right, then left. Each trip round it loses its top and its bottom, the
	// way a tape echo does, and its speed drifts a little.
	const toEcho = gain(1);
	const echoLeft = ctx.createDelay(2);
	const echoRight = ctx.createDelay(2);
	const feedback = gain(0.3);
	const echoWet = gain(0);
	toEcho.connect(echoLeft);
	echoLeft.connect(biquad('lowpass', 3400)).connect(biquad('highpass', 320)).connect(echoRight);
	echoRight.connect(feedback).connect(echoLeft);
	echoLeft.connect(panner(-0.65)).connect(echoWet);
	echoRight.connect(panner(0.65)).connect(echoWet);
	echoWet.connect(sum);
	echoWet.connect(gain(0.25)).connect(toRoom);
	lfo(0.31, 0.0012, echoLeft.delayTime);
	lfo(0.23, 0.0012, echoRight.delayTime);

	// A chorus: two copies a few milliseconds late, each drifting at its own speed, one a side.
	const chorus = (into: AudioNode) => {
		const input = gain(1);
		input.connect(into);
		for (const [ms, hz, where] of [
			[17, 0.37, -0.75],
			[26, 0.53, 0.75]
		]) {
			const d = ctx.createDelay(0.1);
			d.delayTime.value = ms / 1000;
			lfo(hz, 0.0035, d.delayTime);
			input.connect(d).connect(panner(where)).connect(gain(0.55)).connect(into);
		}
		return input;
	};
	/** A bus for one instrument: into its stem, with a share to the room and to the echo. */
	const bus = (stem: Stem, toRoomLevel: number, toEchoLevel: number) => {
		const g = gain(MIX[stem] * heard(stem));
		g.connect(stems[stem]);
		if (toRoomLevel) g.connect(gain(toRoomLevel)).connect(toRoom);
		if (toEchoLevel) g.connect(gain(toEchoLevel)).connect(toEcho);
		return g;
	};

	// Drums.
	const drumBus = bus('drums', 0, 0);
	const drumRoom = gain(heard('drums'));
	drumRoom.connect(toRoom);
	const hit = (buffer: AudioBuffer, t: number, level: number, rate = 1, where = 0, wet = 0) => {
		const src = ctx.createBufferSource();
		src.buffer = buffer;
		src.playbackRate.value = rate;
		const g = gain(level);
		src.connect(g).connect(panner(where)).connect(drumBus);
		if (wet) g.connect(gain(wet)).connect(drumRoom);
		src.start(t);
	};
	// With the drums out of the piece the music does not pump either: nothing is hitting it.
	let drumsLevel = 1;
	const pump = (t: number, shown: number) => {
		const depth = shown * drumsLevel;
		duck.gain.setTargetAtTime(1 - depth, t, 0.006);
		duck.gain.setTargetAtTime(1, t + 0.06, 0.075);
		bassDuck.gain.setTargetAtTime(1 - depth, t, 0.006);
		bassDuck.gain.setTargetAtTime(1, t + 0.07, 0.06);
	};
	/** Where each drum sits from left to right, and how much of it goes to the room. */
	const DRUM_PLACE: Record<Drum, [number, number]> = {
		kick: [0, 0],
		clap: [0.08, 0.35],
		snare: [-0.05, 0.25],
		hat: [0.28, 0.05],
		openHat: [-0.3, 0.12],
		shaker: [-0.45, 0.08],
		rim: [0.4, 0.3]
	};
	const drum = (name: Drum, t: number, vel: number, energy: number) => {
		const [where, wet] = DRUM_PLACE[name];
		// No two hits are the same: a small change of loudness and of pitch each time.
		const human = name === 'kick' ? 1 : 0.9 + Math.random() * 0.2;
		const rate = name === 'kick' ? 1 : 0.985 + Math.random() * 0.03;
		hit(drums[name], t, DRUM_LEVEL[name] * vel * human, rate, where, wet);
		if (name === 'kick') pump(t, 0.5 + energy * 0.3);
	};

	// Bass: a sine with a filtered saw an octave over it, so it is heard on a small speaker too.
	const bassOut = ctx.createWaveShaper();
	bassOut.curve = softClip(1.6);
	bassOut.connect(gain(MIX.bass * heard('bass'))).connect(stems.bass);
	const bassAmp = gain(0);
	bassAmp.connect(bassOut);
	const sub = ctx.createOscillator();
	const growl = ctx.createOscillator();
	growl.setPeriodicWave(warm);
	const bassFilter = biquad('lowpass', 200, 2.5);
	sub.connect(gain(0.85)).connect(bassAmp);
	growl.connect(bassFilter).connect(gain(0.45)).connect(bassAmp);
	sub.start();
	growl.start();
	const bass = (t: number, n: Note, sixteenth: number, energy: number) => {
		sub.frequency.setTargetAtTime(midiToHz(n.note), t, 0.01);
		growl.frequency.setTargetAtTime(midiToHz(n.note + 12), t, 0.01);
		bassAmp.gain.setTargetAtTime(n.vel, t, 0.005);
		bassAmp.gain.setTargetAtTime(0, t + n.steps * sixteenth * 0.85, 0.035);
		bassFilter.frequency.setTargetAtTime(240 + energy * n.vel * 1500, t, 0.004);
		bassFilter.frequency.setTargetAtTime(170, t + 0.02, 0.11);
	};

	/** One FM note: a sine, with a second sine that shakes its pitch hard at first and then less. */
	interface Fm {
		/** The second sine's pitch, as a multiple of the note's. */
		ratio: number;
		/** How far it shakes the note at the start, and what share of that is left at the end. */
		index: number;
		rest: number;
		/** How fast the shake dies, and how fast the note does. Time constants, seconds. */
		indexTau: number;
		tau: number;
		attack: number;
		peak: number;
		where: number;
	}
	const fm = (t: number, midi: number, p: Fm, into: AudioNode) => {
		const hz = midiToHz(midi);
		const carrier = ctx.createOscillator();
		carrier.frequency.value = hz;
		const shaker = ctx.createOscillator();
		shaker.frequency.value = hz * p.ratio;
		const depth = ctx.createGain();
		depth.gain.setValueAtTime(p.index * hz, t);
		depth.gain.setTargetAtTime(p.index * hz * p.rest, t, p.indexTau);
		shaker.connect(depth).connect(carrier.frequency);
		const amp = ctx.createGain();
		amp.gain.setValueAtTime(0, t);
		amp.gain.linearRampToValueAtTime(p.peak, t + p.attack);
		amp.gain.setTargetAtTime(0, t + p.attack, p.tau);
		carrier.connect(amp).connect(panner(p.where)).connect(into);
		const end = t + p.attack + p.tau * 7;
		carrier.start(t);
		shaker.start(t);
		carrier.stop(end);
		shaker.stop(end);
	};

	// Keys: an electric piano. It moves slowly from side to side.
	const keysPan = panner(0);
	lfo(0.9, 0.3, keysPan.pan);
	keysPan.connect(bus('keys', 0.3, 0.22));
	const keysIn = chorus(keysPan);
	const keys = (t: number, notes: number[], vel: number, long: boolean) =>
		notes.forEach((m, i) => {
			// A long chord is spread like a hand that rolls on to the keys.
			const at = t + (long ? i * 0.022 : i * 0.004);
			const where = (i - (notes.length - 1) / 2) * 0.4;
			const peak = (long ? 0.085 : 0.075) * vel;
			// The body of the note, an octave over the pad.
			fm(
				at,
				m + 12,
				{
					ratio: 1,
					index: 1 + vel * 2,
					rest: 0.15,
					indexTau: long ? 0.5 : 0.12,
					tau: long ? 1.5 : 0.2,
					attack: 0.004,
					peak,
					where
				},
				keysIn
			);
			// The tine: a short high ring at the start, which is what makes it a struck bar.
			fm(
				at,
				m + 12,
				{
					ratio: 14,
					index: 0.5 + vel * 0.8,
					rest: 0,
					indexTau: 0.05,
					tau: 0.12,
					attack: 0.002,
					peak: peak * 0.8,
					where
				},
				keysIn
			);
		});

	// Pad: the chord on detuned saws, a note to each side, through a low-pass and the chorus.
	const padFilter = biquad('lowpass', 900, 0.9);
	lfo(0.07, 180, padFilter.frequency);
	const padGain = gain(0);
	padFilter.connect(padGain).connect(chorus(bus('pad', 0.4, 0.1)));
	const pad = (t: number, notes: number[], seconds: number) =>
		notes.forEach((m, i) => {
			for (const side of [-1, 1]) {
				const o = ctx.createOscillator();
				o.setPeriodicWave(warm);
				o.frequency.value = midiToHz(m);
				o.detune.value = side * (6 + i * 1.5);
				const g = ctx.createGain();
				g.gain.setValueAtTime(0, t);
				g.gain.setTargetAtTime(0.5, t, 0.3);
				g.gain.setTargetAtTime(0, t + seconds, 0.5);
				o.connect(g)
					.connect(panner(side * (i % 2 ? 0.7 : 0.35)))
					.connect(padFilter);
				o.start(t);
				o.stop(t + seconds + 4);
			}
		});

	// Plucks: a mallet. The runs of the hands and the tune that plays by itself use it.
	const pluckBus = bus('plucks', 0.32, 0.5);
	const pluck = (t: number, midi: number, vel: number, bright: number, where: number, tau = 0.3) =>
		fm(
			t,
			midi,
			{
				ratio: 3,
				index: 0.9 + bright * 2.2,
				rest: 0.03,
				indexTau: 0.05,
				tau,
				attack: 0.002,
				peak: 0.2 * vel,
				where
			},
			pluckBus
		);
	// The bell: the second sine is not in tune with the first, which is what makes metal.
	const bellBus = bus('plucks', 0.55, 0.3);
	const bell = (t: number, midi: number, where: number) => {
		fm(
			t,
			midi,
			{
				ratio: 3.5,
				index: 2.6,
				rest: 0.05,
				indexTau: 0.5,
				tau: 0.75,
				attack: 0.002,
				peak: 0.26,
				where
			},
			bellBus
		);
		fm(
			t,
			midi + 12,
			{
				ratio: 1.41,
				index: 1.4,
				rest: 0,
				indexTau: 0.2,
				tau: 0.3,
				attack: 0.002,
				peak: 0.07,
				where: -where
			},
			bellBus
		);
	};

	// A voice for each hand. The first hand has a full tone, the second a hollow one an octave
	// under it, so two hands are two instruments. The vibrato waits until a note has been held.
	const voiceBus = bus('voices', 0.3, 0.3);
	const drive = ctx.createWaveShaper();
	drive.curve = softClip(9);
	drive.oversample = '2x';
	const driveGain = gain(0);
	drive.connect(biquad('lowpass', 3600)).connect(driveGain).connect(voiceBus);
	const makeVoice = (shape: PeriodicWave, where: number, vibratoHz: number) => {
		const low = biquad('lowpass', 1200, 1.6);
		const lower = biquad('lowpass', 1200, 0.6);
		const amp = gain(0);
		const place = panner(where);
		low.connect(lower).connect(amp).connect(place).connect(voiceBus);
		amp.connect(drive);
		const vibrato = ctx.createOscillator();
		vibrato.frequency.value = vibratoHz;
		const vibratoDepth = gain(0);
		vibrato.connect(vibratoDepth);
		vibrato.start();
		// Three a little out of tune with each other, spread from left to right, so their beating is
		// movement across the speakers and not a wobble in loudness. A triangle an octave under them.
		const oscillators = [
			[-11, -0.6],
			[3, 0],
			[9, 0.6],
			[-1200, 0]
		].map(([cents, side], i) => {
			const o = ctx.createOscillator();
			if (i < 3) o.setPeriodicWave(shape);
			else o.type = 'triangle';
			o.detune.value = cents;
			vibratoDepth.connect(o.detune);
			o.connect(gain(i < 3 ? 0.45 : 0.5))
				.connect(panner(side))
				.connect(low);
			o.start();
			return o;
		});
		return { low, lower, amp, place, oscillators, vibratoDepth };
	};
	const voices = { lead: makeVoice(warm, 0.3, 5.3), support: makeVoice(hollow, -0.3, 4.7) };

	// One-off sounds.
	const fxBus = bus('fx', 0.5, 0.15);
	const noiseLoop = whiteNoise(ctx, 2);
	/** Noise through a filter that moves: a rise before a change, a fall after a hit. */
	const whoosh = (t: number, from: number, to: number, seconds: number, peak: number) => {
		const src = ctx.createBufferSource();
		src.buffer = noiseLoop;
		src.loop = true;
		const band = biquad('bandpass', from, 1.8);
		band.frequency.setValueAtTime(from, t);
		band.frequency.exponentialRampToValueAtTime(to, t + seconds);
		const g = ctx.createGain();
		g.gain.setValueAtTime(0.0001, t);
		g.gain.exponentialRampToValueAtTime(peak, t + seconds * 0.96);
		g.gain.linearRampToValueAtTime(0, t + seconds);
		src.connect(band).connect(g).connect(fxBus);
		src.start(t);
		src.stop(t + seconds + 0.05);
	};
	const sweep = (t: number, from: number, to: number, seconds: number, peak: number) => {
		const o = ctx.createOscillator();
		o.setPeriodicWave(warm);
		o.frequency.setValueAtTime(from, t);
		o.frequency.exponentialRampToValueAtTime(to, t + seconds);
		const band = biquad('bandpass', from * 2, 2);
		band.frequency.setValueAtTime(from * 2, t);
		band.frequency.exponentialRampToValueAtTime(to * 2, t + seconds);
		const g = ctx.createGain();
		g.gain.setValueAtTime(0.0001, t);
		g.gain.exponentialRampToValueAtTime(peak, t + seconds * 0.9);
		g.gain.linearRampToValueAtTime(0, t + seconds);
		o.connect(band).connect(g).connect(fxBus);
		o.start(t);
		o.stop(t + seconds + 0.05);
	};
	const impact = (t: number, level: number) => hit(drums.impact, t, level, 1, 0, 0.5);

	// The latest state, read by the step scheduler.
	let cur: PerformanceState | null = null;
	let step = 0;
	let next = ctx.currentTime + 0.1;
	let tune = new Map<number, Note>();
	let tuneMood = 0;

	const playStep = (state: PerformanceState, at: number, sixteenth: number) => {
		const energy = state.freeze ? 0 : state.energy;
		// The chord of this step, from the same rule the state uses, so a note put on the clock
		// ahead of the bar line is already in the new chord.
		const harmony = harmonyAt(Math.floor(step / STEPS_PER_BAR), state.mood);
		// The key dial moves everything the band plays. The bass stays low: it goes up, never down.
		const key = state.transpose;
		const bassKey = ((key % 12) + 12) % 12;
		const chord = voicing(harmony.chord).map((m) => m + key);
		const inChord = step % STEPS_PER_CHORD;
		if (inChord === 0) pad(at, chord, STEPS_PER_CHORD * sixteenth);
		// The tune is made from the scale, so a move of the mood makes it again at once.
		if (inChord === 0 || state.mood !== tuneMood) {
			tune = tuneFor(Math.floor(step / STEPS_PER_CHORD), harmony);
			tuneMood = state.mood;
		}
		if (state.freeze) return;

		for (const h of drumHits(step, energy)) drum(h.drum, at, h.vel, energy);
		const low = bassNote(step, energy, harmony.chord);
		if (low) bass(at, { ...low, note: low.note + bassKey }, sixteenth, energy);
		const stab = keysAt(step, energy);
		if (stab) keys(at, chord, stab.vel, stab.long);

		// With no hand in view the band plays its own tune.
		const own = state.active ? undefined : tune.get(inChord);
		if (own)
			pluck(at, own.note + key, own.vel, 0.35, inChord % 2 ? 0.3 : -0.3, 0.2 + own.steps * 0.07);
		for (const role of ROLES) {
			const voice = state.voices[role];
			const stride = RUN_STRIDE[voice.arp];
			if (!stride || step % stride !== 0) continue;
			const tone = voice.run[Math.floor(step / stride) % voice.run.length];
			const side = Math.max(-0.7, Math.min(0.7, voice.x * 0.7));
			// The first note of each beat is the strong one.
			const accent = step % 4 === 0 ? 1 : 0.75;
			pluck(
				at,
				tone,
				accent,
				voice.cutoff,
				step % 2 === 0 ? side : side * 0.5,
				0.16 + stride * 0.08
			);
		}

		const change = transitionAt(step);
		if (change === 'impact') impact(at, 0.16 + energy * 0.3);
		else if (change === 'riser' && energy > 0.25)
			whoosh(at, 500, 7000, STEPS_PER_BAR * 2 * sixteenth, 0.1 + energy * 0.14);
	};

	const aim = (param: AudioParam, value: number, tau = 0.05) =>
		param.setTargetAtTime(value, ctx.currentTime, tau);

	return {
		out: master,
		get bar() {
			return Math.floor(step / STEPS_PER_BAR);
		},
		scheduleUntil(horizon) {
			if (!cur) {
				next = Math.max(next, ctx.currentTime + 0.05);
				return;
			}
			const sixteenth = 60 / cur.bpm / 4;
			// A tab in the background wakes this up late. The steps that are already over are
			// counted and not played, so the music does not come back as a burst.
			while (next < ctx.currentTime - 0.05) {
				next += sixteenth;
				step++;
			}
			while (next < horizon) {
				playStep(cur, next + swingDelay(step, sixteenth, cur.swing), sixteenth);
				next += sixteenth;
				step++;
			}
		},
		apply(s) {
			cur = s;
			const now = ctx.currentTime;
			// The music plays for as long as the instrument is on, with or without a hand in view.
			aim(master.gain, s.volume, 0.2);
			// The sections the conductor brings in and takes out.
			drumsLevel = s.sections.drums;
			aim(stems.drums.gain, s.sections.drums, 0.15);
			aim(stems.bass.gain, s.sections.bass, 0.15);
			aim(stems.keys.gain, s.sections.keys, 0.15);
			aim(stems.pad.gain, s.sections.strings, 0.15);

			// The two voices. A fist or a freeze lets go of the note; the echo carries what is left.
			for (const role of ROLES) {
				const voice = s.voices[role];
				const node = voices[role];
				const sounding = voice.gate && !s.freeze;
				aim(node.amp.gain, sounding ? 0.24 : 0, sounding ? 0.03 : 0.14);
				// The vibrato comes in after the note has been held for a moment.
				aim(node.vibratoDepth.gain, sounding ? 9 : 0, sounding ? 0.7 : 0.05);
				for (const o of node.oscillators)
					o.frequency.setTargetAtTime(midiToHz(voice.note), now, 0.04);
				const bright = Math.min(280 * Math.pow(2, (voice.cutoff + s.boost * 0.5) * 5), 11000);
				aim(node.low.frequency, bright, 0.05);
				aim(node.lower.frequency, bright * 1.5, 0.05);
				aim(node.place.pan, Math.max(-0.7, Math.min(0.7, voice.x * 0.7)), 0.08);
			}
			aim(driveGain.gain, s.drive ? 0.4 : 0, 0.05);

			// The pad opens with the hand that is highest, and nearly shuts under a freeze.
			aim(padGain.gain, s.freeze ? 0.03 : 0.075, 0.3);
			const cutoff = Math.max(
				s.voices.lead.cutoff,
				s.voices.support.present ? s.voices.support.cutoff : 0
			);
			aim(padFilter.frequency, s.freeze ? 380 : 1800 + cutoff * 2600 + s.energy * 800, 0.25);

			// Echo and room. Freeze turns the echo into a loop that does not die; swell opens everything.
			const trip = (60 / s.bpm) * 0.75;
			echoLeft.delayTime.setTargetAtTime(trip, now, 0.1);
			echoRight.delayTime.setTargetAtTime(trip, now, 0.1);
			aim(
				echoWet.gain,
				Math.min(1, 0.3 + s.echo * 0.5 + s.swell * 0.3 + (s.freeze ? 0.3 : 0)),
				0.1
			);
			aim(
				feedback.gain,
				s.freeze ? 0.97 : Math.min(0.85, 0.3 + s.echo * 0.4 + s.swell * 0.25),
				0.1
			);
			aim(roomWet.gain, 0.5 + s.swell * 0.9 + s.boost * 0.25, 0.15);
		},
		trigger(e) {
			const t = ctx.currentTime + 0.01;
			if ((e.type === 'pluck' || e.type === 'letter') && e.note !== undefined) {
				// Each hand's notes come from its own side.
				bell(t, e.note, e.role === 'support' ? -0.45 : e.role === 'lead' ? 0.45 : 0);
				return;
			}
			if (e.type === 'clap') {
				hit(drums.clap, t, 0.5, 1, 0, 0.6);
				return;
			}
			if (e.type !== 'combo') return;
			const chord = cur
				? voicing(harmonyAt(Math.floor(step / STEPS_PER_BAR), cur.mood).chord).map(
						(m) => m + cur!.transpose
					)
				: [];
			switch (e.combo) {
				case 'Drop':
					hit(drums.kick, t, 1.1);
					pump(t, 0.7);
					impact(t, 0.6);
					sweep(t, 220, 40, 1.2, 0.3);
					break;
				case 'Prism':
					// The chord, note after note, up three octaves and from side to side.
					for (let i = 0; i < 12; i++)
						pluck(
							t + i * 0.065,
							chord[i % chord.length] + 12 + Math.floor(i / chord.length) * 12,
							0.9,
							0.6,
							Math.sin(i * 1.3) * 0.7,
							0.5
						);
					break;
				case 'Hype':
					hit(drums.kick, t, 1.1);
					pump(t, 0.6);
					impact(t, 0.45);
					keys(
						t,
						chord.map((m) => m + 12),
						1,
						true
					);
					break;
				case 'Freeze':
					whoosh(t, 4000, 200, 0.7, 0.3);
					break;
				case 'Warp':
					sweep(t, 90, 2400, 1.1, 0.3);
					sweep(t + 0.05, 2400, 140, 1.6, 0.2);
					break;
				default:
					break;
			}
		}
	};
}

export async function startInstrument(): Promise<Instrument> {
	const Ctor =
		window.AudioContext ??
		(window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
	const ctx = new Ctor();
	await ctx.resume();
	const band = await buildBand(ctx);

	const analyser = ctx.createAnalyser();
	analyser.fftSize = 2048;
	analyser.smoothingTimeConstant = 0.45;
	analyser.minDecibels = -90;
	analyser.maxDecibels = -20;
	band.out.connect(analyser).connect(ctx.destination);
	// For a recording of the page: the same sound the speakers get.
	const tap = ctx.createMediaStreamDestination();
	analyser.connect(tap);
	const timer = window.setInterval(() => band.scheduleUntil(ctx.currentTime + 0.15), 25);

	return {
		kind: 'hands',
		sampleRate: ctx.sampleRate,
		binCount: analyser.frequencyBinCount,
		spectrum(into) {
			analyser.getByteFrequencyData(into as Uint8Array<ArrayBuffer>);
			return into;
		},
		apply: (s) => band.apply(s),
		trigger: (e) => band.trigger(e),
		get bar() {
			return band.bar;
		},
		stream() {
			return tap.stream;
		},
		stop() {
			window.clearInterval(timer);
			void ctx.close();
		}
	};
}
