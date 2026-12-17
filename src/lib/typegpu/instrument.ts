/**
 * The synth the hands play. `apply` takes the latest `PerformanceState` each frame and moves the
 * sound toward it; `trigger` plays the one-off sounds for chord changes and combos. Everything goes
 * through an analyser, so the particles hear exactly what the visitor hears.
 */
import type { AudioSource } from './media';
import { Looper, type LoopState } from './looper';
import { midiToHz, type PerformanceEvent, type PerformanceState } from './performance';

export interface Instrument extends AudioSource {
	kind: 'hands';
	apply(state: PerformanceState): void;
	trigger(event: PerformanceEvent): void;
	/** Where the two-bar loop is: off, waiting for the bar, recording (with progress 0..1) or playing. */
	readonly loop: { state: LoopState; progress: number };
}

const ARP_PATTERN = [0, 1, 2, 1, 0, 2, 1, 2];
/** The bass under the drums, one entry per sixteenth: semitones above the chord's root, or null. */
const BASS_PATTERN = [0, null, null, 0, null, null, 12, null, 0, null, 7, null, null, 0, null, 12];

export async function startInstrument(): Promise<Instrument> {
	const Ctor =
		window.AudioContext ??
		(window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
	const ctx = new Ctor();
	await ctx.resume();

	// Output: bus -> master -> compressor -> analyser -> speakers.
	const analyser = ctx.createAnalyser();
	analyser.fftSize = 2048;
	analyser.smoothingTimeConstant = 0.45;
	analyser.minDecibels = -90;
	analyser.maxDecibels = -20;
	const compressor = ctx.createDynamicsCompressor();
	compressor.threshold.value = -14;
	compressor.ratio.value = 6;
	const master = ctx.createGain();
	master.gain.value = 0;
	master.connect(compressor).connect(analyser).connect(ctx.destination);
	const bus = ctx.createGain();
	bus.connect(master);
	// For a recording of the page: the same sound the speakers get.
	const tap = ctx.createMediaStreamDestination();
	analyser.connect(tap);
	// The melody, the chord and the bass go through this gain. Each kick drum pushes it down for a
	// moment, which makes room for the kick and gives the music its pump.
	const duck = ctx.createGain();
	duck.connect(bus);
	const pan = (node: AudioNode, where: number, into: AudioNode) => {
		if (!ctx.createStereoPanner || where === 0) return node.connect(into);
		const p = ctx.createStereoPanner();
		p.pan.value = Math.max(-1, Math.min(1, where));
		return node.connect(p).connect(into);
	};

	// Echo: a delay that feeds itself.
	const delay = ctx.createDelay(2);
	delay.delayTime.value = 0.4;
	const feedback = ctx.createGain();
	feedback.gain.value = 0.3;
	const echoWet = ctx.createGain();
	echoWet.gain.value = 0;
	bus.connect(delay);
	delay.connect(feedback).connect(delay);
	delay.connect(echoWet).connect(master);

	// Reverb: decaying noise as the room.
	const room = ctx.createBuffer(2, Math.floor(ctx.sampleRate * 2.2), ctx.sampleRate);
	for (let c = 0; c < 2; c++) {
		const data = room.getChannelData(c);
		for (let i = 0; i < data.length; i++)
			data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / data.length, 3);
	}
	const reverb = ctx.createConvolver();
	reverb.buffer = room;
	const reverbWet = ctx.createGain();
	reverbWet.gain.value = 0.15;
	bus.connect(reverb).connect(reverbWet).connect(master);

	// Drive: the melody pushed into a curve that flattens its peaks, mixed in beside the clean one.
	const driveShape = ctx.createWaveShaper();
	const curve = new Float32Array(1024);
	for (let i = 0; i < curve.length; i++)
		curve[i] = Math.tanh(((i / (curve.length - 1)) * 2 - 1) * 9);
	driveShape.curve = curve;
	driveShape.oversample = '2x';
	const driveGain = ctx.createGain();
	driveGain.gain.value = 0;
	driveShape.connect(driveGain).connect(duck);
	// A slow wobble of the pitch, so a held note is alive.
	const vibrato = ctx.createOscillator();
	vibrato.frequency.value = 5.2;
	const vibratoDepth = ctx.createGain();
	vibratoDepth.gain.value = 7;
	vibrato.connect(vibratoDepth);
	vibrato.start();

	// A voice for each hand: two detuned oscillators through a resonant low-pass. Its sound comes
	// from where the hand is across the screen.
	const makeVoice = (where: number) => {
		const filter = ctx.createBiquadFilter();
		filter.type = 'lowpass';
		filter.Q.value = 5;
		filter.frequency.value = 1200;
		const gain = ctx.createGain();
		gain.gain.value = 0;
		filter.connect(gain);
		const place = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
		if (place) {
			place.pan.value = where;
			gain.connect(place).connect(duck);
		} else gain.connect(duck);
		gain.connect(driveShape);
		const saw = ctx.createOscillator();
		saw.type = 'sawtooth';
		saw.detune.value = -6;
		const square = ctx.createOscillator();
		square.type = 'square';
		square.detune.value = 7;
		const squareGain = ctx.createGain();
		squareGain.gain.value = 0.5;
		saw.connect(filter);
		square.connect(squareGain).connect(filter);
		vibratoDepth.connect(saw.detune);
		vibratoDepth.connect(square.detune);
		saw.start();
		square.start();
		return { filter, gain, saw, square, place };
	};
	const voices = { lead: makeVoice(0.3), support: makeVoice(-0.3) };
	const ROLES = ['lead', 'support'] as const;

	// Pad: the chord, always underneath while a hand is in view.
	const padFilter = ctx.createBiquadFilter();
	padFilter.type = 'lowpass';
	padFilter.frequency.value = 900;
	const padGain = ctx.createGain();
	padGain.gain.value = 0;
	padFilter.connect(padGain).connect(duck);
	const padVoices = [0, 1, 2].map(() => {
		const o = ctx.createOscillator();
		o.type = 'sawtooth';
		o.detune.value = (Math.random() - 0.5) * 12;
		o.connect(padFilter);
		o.start();
		return o;
	});

	const noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
	const samples = noise.getChannelData(0);
	for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;

	const kick = (t: number, peak = 1) => {
		const o = ctx.createOscillator();
		const g = ctx.createGain();
		o.frequency.setValueAtTime(150, t);
		o.frequency.exponentialRampToValueAtTime(42, t + 0.14);
		g.gain.setValueAtTime(peak, t);
		g.gain.exponentialRampToValueAtTime(0.001, t + 0.34);
		o.connect(g).connect(bus);
		o.start(t);
		o.stop(t + 0.36);
		duck.gain.cancelScheduledValues(t);
		duck.gain.setValueAtTime(0.4, t);
		duck.gain.linearRampToValueAtTime(1, t + 0.24);
	};
	const hiss = (t: number, hz: number, type: BiquadFilterType, peak: number, len: number) => {
		const src = ctx.createBufferSource();
		src.buffer = noise;
		const f = ctx.createBiquadFilter();
		f.type = type;
		f.frequency.value = hz;
		const g = ctx.createGain();
		g.gain.setValueAtTime(peak, t);
		g.gain.exponentialRampToValueAtTime(0.001, t + len);
		src.connect(f).connect(g).connect(bus);
		src.start(t);
		src.stop(t + len + 0.02);
	};
	const pluck = (
		t: number,
		midi: number,
		len: number,
		type: OscillatorType,
		peak: number,
		lp: number,
		where = 0
	) => {
		const o = ctx.createOscillator();
		o.type = type;
		o.frequency.value = midiToHz(midi);
		const f = ctx.createBiquadFilter();
		f.type = 'lowpass';
		f.frequency.setValueAtTime(lp, t);
		f.frequency.exponentialRampToValueAtTime(Math.max(lp * 0.2, 90), t + len);
		const g = ctx.createGain();
		g.gain.setValueAtTime(peak, t);
		g.gain.exponentialRampToValueAtTime(0.001, t + len);
		pan(o.connect(f).connect(g), where, duck);
		o.start(t);
		o.stop(t + len + 0.02);
	};
	// A struck note: a sine with a quieter one two octaves up that dies sooner, like a small bell.
	const bell = (t: number, midi: number, peak: number, where = 0) => {
		for (const [ratio, level, len] of [
			[1, 1, 1.1],
			[4, 0.28, 0.35]
		]) {
			const o = ctx.createOscillator();
			o.type = 'sine';
			o.frequency.value = midiToHz(midi) * ratio;
			const g = ctx.createGain();
			g.gain.setValueAtTime(0.0001, t);
			g.gain.exponentialRampToValueAtTime(peak * level, t + 0.006);
			g.gain.exponentialRampToValueAtTime(0.001, t + len);
			pan(o.connect(g), where, bus);
			o.start(t);
			o.stop(t + len + 0.02);
		}
	};
	const clap = (t: number) => {
		for (const [at, peak] of [
			[0, 0.5],
			[0.012, 0.4],
			[0.026, 0.7]
		])
			hiss(t + at, 1500, 'bandpass', peak, 0.11);
	};
	const sweep = (t: number, from: number, to: number, len: number, peak: number) => {
		const o = ctx.createOscillator();
		o.type = 'sawtooth';
		o.frequency.setValueAtTime(from, t);
		o.frequency.exponentialRampToValueAtTime(to, t + len);
		const f = ctx.createBiquadFilter();
		f.type = 'bandpass';
		f.Q.value = 2;
		f.frequency.setValueAtTime(from * 2, t);
		f.frequency.exponentialRampToValueAtTime(to * 2, t + len);
		const g = ctx.createGain();
		g.gain.setValueAtTime(0.001, t);
		g.gain.exponentialRampToValueAtTime(peak, t + len * 0.9);
		g.gain.exponentialRampToValueAtTime(0.001, t + len);
		o.connect(f).connect(g).connect(bus);
		o.start(t);
		o.stop(t + len + 0.02);
	};

	// The latest state, read by the step scheduler.
	let cur: PerformanceState | null = null;
	const looper = new Looper();
	// Notes struck since the last step, for the looper to write down.
	let struck: number[] = [];

	// Sixteenth-note scheduler for the drums and the arpeggio.
	let step = 0;
	let next = ctx.currentTime + 0.1;
	const schedule = () => {
		if (!cur) {
			next = Math.max(next, ctx.currentTime + 0.05);
			return;
		}
		const sixteenth = 60 / cur.bpm / 4;
		while (next < ctx.currentTime + 0.15) {
			const s = step % 16;
			// Swing: every second sixteenth comes late. `next` stays on the straight grid.
			const at = next + (cur.swing && s % 2 === 1 ? sixteenth * 0.34 : 0);
			if (cur.drums) {
				if (s % 4 === 0) kick(at);
				if (s === 4 || s === 12) hiss(at, 1800, 'bandpass', 0.6, 0.16);
				hiss(at, 8000, 'highpass', s % 2 === 0 ? 0.1 : 0.24, 0.05);
				const semis = BASS_PATTERN[s];
				if (semis !== null)
					pluck(at, cur.chord[0] - 12 + semis, sixteenth * 2.4, 'sawtooth', 0.42, 520);
			}
			for (const role of ROLES) {
				const voice = cur.voices[role];
				if (!voice.arp) continue;
				const tone =
					cur.chord[ARP_PATTERN[step % ARP_PATTERN.length] % cur.chord.length] +
					(role === 'lead' ? 24 : 12) +
					voice.octave * 12;
				const side = Math.max(-0.7, Math.min(0.7, voice.x * 0.7));
				pluck(
					at,
					tone,
					sixteenth * 2.2,
					'triangle',
					0.3,
					1500 + voice.cutoff * 5000,
					step % 2 === 0 ? side : side * 0.5
				);
				struck.push(tone);
			}
			// The loop: write down what the hands play, or play back what it wrote.
			const singing = cur.freeze ? undefined : ROLES.find((role) => cur?.voices[role].gate);
			const live = singing ? cur.voices[singing].note : null;
			for (const note of looper.step(step, live, struck))
				pluck(at, note, sixteenth * 3.2, 'square', 0.13, 2600, -0.3);
			struck = [];
			next += sixteenth;
			step++;
		}
	};
	const timer = window.setInterval(schedule, 25);

	const aim = (param: AudioParam, value: number, tau = 0.05) =>
		param.setTargetAtTime(value, ctx.currentTime, tau);

	return {
		kind: 'hands',
		sampleRate: ctx.sampleRate,
		binCount: analyser.frequencyBinCount,
		spectrum(into) {
			analyser.getByteFrequencyData(into as Uint8Array<ArrayBuffer>);
			return into;
		},
		apply(s) {
			cur = s;
			const now = ctx.currentTime;
			// With no hand in view the drums and the loop play on, so a groove can be left running.
			const alive = s.active || s.drums || looper.state === 'playing';
			aim(master.gain, alive ? s.volume * 0.85 : 0, alive ? 0.05 : 0.4);

			// The two voices. A fist or a freeze lets go of the note; the echo carries what is left.
			for (const role of ROLES) {
				const voice = s.voices[role];
				const node = voices[role];
				const sounding = voice.gate && !s.freeze;
				aim(node.gain.gain, sounding ? 0.2 : 0, sounding ? 0.02 : 0.12);
				node.saw.frequency.setTargetAtTime(midiToHz(voice.note), now, 0.035);
				node.square.frequency.setTargetAtTime(midiToHz(voice.note), now, 0.035);
				const bright = 300 * Math.pow(2, (voice.cutoff + s.boost * 0.5) * 5);
				aim(node.filter.frequency, Math.min(bright, 12000), 0.05);
				if (node.place) aim(node.place.pan, Math.max(-0.7, Math.min(0.7, voice.x * 0.7)), 0.08);
			}
			aim(driveGain.gain, s.drive ? 0.5 : 0, 0.05);

			// Pad: the chord an octave up, softer when frozen.
			aim(padGain.gain, s.active ? (s.freeze ? 0.05 : 0.15) : 0, 0.3);
			s.chord.forEach((m, i) =>
				padVoices[i].frequency.setTargetAtTime(midiToHz(m + 12), now, 0.08)
			);
			const cutoff = Math.max(
				s.voices.lead.cutoff,
				s.voices.support.present ? s.voices.support.cutoff : 0
			);
			aim(padFilter.frequency, s.freeze ? 350 : 700 + cutoff * 1400, 0.2);

			// Echo and room. Freeze turns the echo into a loop that does not die; swell opens everything.
			delay.delayTime.setTargetAtTime((60 / s.bpm) * 0.75, now, 0.1);
			aim(
				echoWet.gain,
				Math.min(1, 0.05 + s.echo * 0.55 + s.swell * 0.4 + (s.freeze ? 0.4 : 0)),
				0.1
			);
			aim(
				feedback.gain,
				s.freeze ? 0.95 : Math.min(0.82, 0.25 + s.echo * 0.4 + s.swell * 0.25),
				0.1
			);
			aim(reverbWet.gain, 0.12 + s.swell * 0.7 + s.boost * 0.2, 0.15);
		},
		get loop() {
			return { state: looper.state, progress: looper.progress };
		},
		stream() {
			return tap.stream;
		},
		trigger(e) {
			const t = ctx.currentTime + 0.01;
			if (
				(e.type === 'pluck' || e.type === 'number' || e.type === 'letter') &&
				e.note !== undefined
			) {
				// Each hand's notes come from its own side.
				bell(t, e.note, 0.5, e.role === 'support' ? -0.45 : e.role === 'lead' ? 0.45 : 0);
				struck.push(e.note);
				return;
			}
			if (e.type === 'clap') {
				clap(t);
				return;
			}
			if (e.type === 'loop') {
				looper.toggle();
				return;
			}
			if (e.type === 'chord' && cur) {
				cur.chord.forEach((m, i) => pluck(t + i * 0.02, m + 24, 0.7, 'triangle', 0.22, 3200));
				return;
			}
			if (e.type !== 'combo') return;
			switch (e.combo) {
				case 'Drop':
					kick(t, 1.2);
					hiss(t, 3000, 'highpass', 0.7, 0.9);
					break;
				case 'Rise':
					sweep(t, 180, 1800, 0.7, 0.5);
					break;
				case 'Prism':
					for (let i = 0; i < 10 && cur; i++)
						pluck(
							t + i * 0.07,
							cur.chord[i % 3] + 24 + Math.floor(i / 3) * 12,
							0.45,
							'triangle',
							0.25,
							4200
						);
					break;
				case 'Hype':
					kick(t, 1.2);
					hiss(t, 2200, 'highpass', 0.6, 0.6);
					cur?.chord.forEach((m) => pluck(t, m + 12, 0.5, 'sawtooth', 0.14, 3000));
					break;
				case 'Freeze':
					hiss(t, 500, 'lowpass', 0.5, 0.5);
					break;
				case 'Warp':
					sweep(t, 90, 2400, 1.1, 0.4);
					sweep(t + 0.05, 2400, 140, 1.6, 0.25);
					break;
				default:
					break;
			}
		},
		stop() {
			window.clearInterval(timer);
			void ctx.close();
		}
	};
}
