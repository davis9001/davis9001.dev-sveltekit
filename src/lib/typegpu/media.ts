/**
 * Browser glue for the sound and the camera. Everything stays in the page: the microphone and the
 * camera are read locally and nothing is recorded or sent anywhere.
 */

export type AudioSourceKind = 'mic' | 'demo' | 'hands';

export interface AudioSource {
	kind: AudioSourceKind;
	sampleRate: number;
	/** Fill `into` with the current spectrum (bytes, 0..255) and return it. */
	spectrum(into: Uint8Array): Uint8Array;
	binCount: number;
	/** The sound as a stream, for a recording of the page. The microphone does not offer one. */
	stream?(): MediaStream;
	stop(): void;
}

export interface CameraSource {
	/** The live video, for the hand tracker. Not attached to the page. */
	video: HTMLVideoElement;
	/** Draw the latest video frame into a `cols * rows` grid, mirrored and cropped to that shape. */
	sample(cols: number, rows: number): Uint8ClampedArray | null;
	stop(): void;
}

function makeAudioContext(): AudioContext {
	const Ctor =
		window.AudioContext ??
		(window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
	return new Ctor();
}

function analyserFor(ctx: AudioContext): AnalyserNode {
	const analyser = ctx.createAnalyser();
	analyser.fftSize = 2048;
	analyser.smoothingTimeConstant = 0.45;
	analyser.minDecibels = -90;
	analyser.maxDecibels = -20;
	return analyser;
}

export async function startMicrophone(): Promise<AudioSource> {
	if (!navigator.mediaDevices?.getUserMedia) throw new DOMException('no media', 'NotFoundError');
	const stream = await navigator.mediaDevices.getUserMedia({
		// Music through a laptop mic gets flattened by the usual speech processing, so ask for it raw.
		audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
		video: false
	});
	const ctx = makeAudioContext();
	await ctx.resume();
	const analyser = analyserFor(ctx);
	// The microphone goes to the analyser only. It is never connected to the speakers.
	ctx.createMediaStreamSource(stream).connect(analyser);
	return {
		kind: 'mic',
		sampleRate: ctx.sampleRate,
		binCount: analyser.frequencyBinCount,
		spectrum(into) {
			analyser.getByteFrequencyData(into as Uint8Array<ArrayBuffer>);
			return into;
		},
		stop() {
			for (const t of stream.getTracks()) t.stop();
			void ctx.close();
		}
	};
}

/** A short synthesized loop, so the page can react to sound on a device with no microphone. */
export async function startDemoBeat(): Promise<AudioSource> {
	const ctx = makeAudioContext();
	await ctx.resume();
	const analyser = analyserFor(ctx);
	const master = ctx.createGain();
	master.gain.value = 0.35;
	master.connect(analyser);
	analyser.connect(ctx.destination);
	const tap = ctx.createMediaStreamDestination();
	analyser.connect(tap);

	const noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
	const samples = noise.getChannelData(0);
	for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;

	const kick = (t: number) => {
		const o = ctx.createOscillator();
		const g = ctx.createGain();
		o.frequency.setValueAtTime(150, t);
		o.frequency.exponentialRampToValueAtTime(42, t + 0.14);
		g.gain.setValueAtTime(1, t);
		g.gain.exponentialRampToValueAtTime(0.001, t + 0.34);
		o.connect(g).connect(master);
		o.start(t);
		o.stop(t + 0.36);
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
		src.connect(f).connect(g).connect(master);
		src.start(t);
		src.stop(t + len + 0.02);
	};
	const tone = (
		t: number,
		hz: number,
		len: number,
		type: OscillatorType,
		peak: number,
		lp: number
	) => {
		const o = ctx.createOscillator();
		o.type = type;
		o.frequency.value = hz;
		const f = ctx.createBiquadFilter();
		f.type = 'lowpass';
		f.frequency.setValueAtTime(lp, t);
		f.frequency.exponentialRampToValueAtTime(Math.max(lp * 0.25, 80), t + len);
		const g = ctx.createGain();
		g.gain.setValueAtTime(peak, t);
		g.gain.exponentialRampToValueAtTime(0.001, t + len);
		o.connect(f).connect(g).connect(master);
		o.start(t);
		o.stop(t + len + 0.02);
	};

	// A minor, 120 bpm, sixteenth-note steps, two bars.
	const STEP = 60 / 120 / 4;
	const bass = [55, 0, 0, 55, 0, 0, 65.41, 0, 55, 0, 0, 82.41, 0, 73.42, 0, 65.41];
	const lead = [440, 0, 523.25, 0, 659.25, 0, 523.25, 0, 587.33, 0, 493.88, 0, 523.25, 0, 392, 0];
	let step = 0;
	let next = ctx.currentTime + 0.08;
	const schedule = () => {
		while (next < ctx.currentTime + 0.15) {
			const s = step % 16;
			if (s % 4 === 0) kick(next);
			if (s === 4 || s === 12) hiss(next, 1800, 'bandpass', 0.7, 0.16);
			hiss(next, 8000, 'highpass', s % 2 === 0 ? 0.12 : 0.28, 0.05);
			if (bass[s]) tone(next, bass[s], STEP * 2.6, 'sawtooth', 0.55, 700);
			if (lead[s] && step % 32 >= 16) tone(next, lead[s], STEP * 1.8, 'triangle', 0.22, 3200);
			next += STEP;
			step++;
		}
	};
	schedule();
	const timer = window.setInterval(schedule, 25);

	return {
		kind: 'demo',
		sampleRate: ctx.sampleRate,
		binCount: analyser.frequencyBinCount,
		stream() {
			return tap.stream;
		},
		spectrum(into) {
			analyser.getByteFrequencyData(into as Uint8Array<ArrayBuffer>);
			return into;
		},
		stop() {
			window.clearInterval(timer);
			void ctx.close();
		}
	};
}

export async function startCamera(): Promise<CameraSource> {
	if (!navigator.mediaDevices?.getUserMedia) throw new DOMException('no media', 'NotFoundError');
	const stream = await navigator.mediaDevices.getUserMedia({
		video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
		audio: false
	});
	const video = document.createElement('video');
	video.muted = true;
	video.playsInline = true;
	video.srcObject = stream;
	try {
		await video.play();
	} catch (err) {
		for (const t of stream.getTracks()) t.stop();
		throw err;
	}

	const scratch = document.createElement('canvas');
	const g = scratch.getContext('2d', { willReadFrequently: true });
	return {
		video,
		sample(cols, rows) {
			if (!g || video.readyState < 2 || !video.videoWidth) return null;
			if (scratch.width !== cols || scratch.height !== rows) {
				scratch.width = cols;
				scratch.height = rows;
			}
			// Crop the video to the grid's shape (cover), and mirror it so it moves like a mirror.
			const vw = video.videoWidth;
			const vh = video.videoHeight;
			const want = cols / rows;
			let sw = vw;
			let sh = vw / want;
			if (sh > vh) {
				sh = vh;
				sw = vh * want;
			}
			g.setTransform(-1, 0, 0, 1, cols, 0);
			g.drawImage(video, (vw - sw) / 2, (vh - sh) / 2, sw, sh, 0, 0, cols, rows);
			g.setTransform(1, 0, 0, 1, 0, 0);
			return g.getImageData(0, 0, cols, rows).data;
		},
		stop() {
			for (const t of stream.getTracks()) t.stop();
			video.srcObject = null;
		}
	};
}
