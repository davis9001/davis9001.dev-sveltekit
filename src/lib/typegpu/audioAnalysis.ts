/** What the particle field reacts to. Every value is 0..1 unless noted. */
export interface AudioFeatures {
	/** Overall loudness, after automatic gain. */
	level: number;
	/** 20-150 Hz. */
	bass: number;
	/** 150-2000 Hz. */
	mid: number;
	/** 2-12 kHz. */
	treble: number;
	/** Brightness of the sound: the spectral centroid on a log scale, low (dark) to high (bright). */
	centroid: number;
	/** Jumps to 1 on a bass hit and falls back over about a fifth of a second. */
	beat: number;
	/** True on the one update where a new bass hit was found. */
	onset: boolean;
}

export const SILENCE: AudioFeatures = Object.freeze({
	level: 0,
	bass: 0,
	mid: 0,
	treble: 0,
	centroid: 0,
	beat: 0,
	onset: false
});

const BANDS = {
	bass: [20, 150],
	mid: [150, 2000],
	treble: [2000, 12000]
} as const;

/** Mean magnitude (0..1) of the bins that fall between `lo` and `hi` Hz. */
export function bandEnergy(
	spectrum: ArrayLike<number>,
	sampleRate: number,
	lo: number,
	hi: number
): number {
	const n = spectrum.length;
	if (n === 0 || !(sampleRate > 0)) return 0;
	const binHz = sampleRate / 2 / n;
	const from = Math.max(0, Math.floor(lo / binHz));
	const to = Math.min(n - 1, Math.ceil(hi / binHz));
	if (to < from) return 0;
	let sum = 0;
	for (let i = from; i <= to; i++) sum += spectrum[i];
	return sum / (to - from + 1) / 255;
}

/** Spectral centroid in Hz, or 0 for a silent spectrum. */
export function centroidHz(spectrum: ArrayLike<number>, sampleRate: number): number {
	const n = spectrum.length;
	if (n === 0 || !(sampleRate > 0)) return 0;
	const binHz = sampleRate / 2 / n;
	let weighted = 0;
	let total = 0;
	for (let i = 1; i < n; i++) {
		weighted += i * binHz * spectrum[i];
		total += spectrum[i];
	}
	return total > 0 ? weighted / total : 0;
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * Turns analyser output into smooth features and finds bass hits.
 *
 * Microphones differ a lot in level, so the bands are divided by a slow automatic gain: the loudest
 * recent band sets 1.0, and the gain relaxes over a few seconds. A bass hit is a bass value well
 * above its own slow average, with a short refractory period so one kick is one beat.
 */
export class AudioAnalyzer {
	private smooth = { level: 0, bass: 0, mid: 0, treble: 0, centroid: 0 };
	private gain = 0.25;
	private bassAverage = 0;
	private bassRecent = 0;
	private beatEnvelope = 0;
	private sinceBeat = 10;

	reset(): void {
		this.smooth = { level: 0, bass: 0, mid: 0, treble: 0, centroid: 0 };
		this.gain = 0.25;
		this.bassAverage = 0;
		this.bassRecent = 0;
		this.beatEnvelope = 0;
		this.sinceBeat = 10;
	}

	/** `spectrum` is analyser byte data (0..255 per bin); `dt` is the time since the last call, in seconds. */
	update(spectrum: ArrayLike<number>, sampleRate: number, dt: number): AudioFeatures {
		const step = Math.min(Math.max(dt, 0), 0.25);
		const raw = {
			bass: bandEnergy(spectrum, sampleRate, ...BANDS.bass),
			mid: bandEnergy(spectrum, sampleRate, ...BANDS.mid),
			treble: bandEnergy(spectrum, sampleRate, ...BANDS.treble)
		};
		const loudest = Math.max(raw.bass, raw.mid, raw.treble);
		// Fast to rise, slow to relax (about 6 s), never below a floor so a quiet room stays quiet.
		this.gain = Math.max(loudest, this.gain * Math.exp(-step / 6), 0.2);

		const target = {
			bass: clamp01(raw.bass / this.gain),
			mid: clamp01(raw.mid / this.gain),
			treble: clamp01(raw.treble / this.gain),
			level: clamp01(((raw.bass + raw.mid + raw.treble) / 3 / this.gain) * 1.4),
			centroid: 0
		};
		const hz = centroidHz(spectrum, sampleRate);
		target.centroid = hz > 0 ? clamp01(Math.log2(hz / 100) / Math.log2(8000 / 100)) : 0;

		const ease = (current: number, to: number, attack: number, release: number) =>
			current + (to - current) * (1 - Math.exp(-step / (to > current ? attack : release)));
		const s = this.smooth;
		s.bass = ease(s.bass, target.bass, 0.015, 0.14);
		s.mid = ease(s.mid, target.mid, 0.02, 0.12);
		s.treble = ease(s.treble, target.treble, 0.01, 0.09);
		s.level = ease(s.level, target.level, 0.03, 0.2);
		s.centroid = ease(s.centroid, target.centroid, 0.4, 0.8);

		// Beat: bass that is well above both its slow average and its last tenth of a second.
		this.sinceBeat += step;
		const spike = target.bass;
		let onset = false;
		const sharp = spike > this.bassRecent * 1.25 + 0.06;
		if (spike > 0.35 && sharp && spike > this.bassAverage * 1.3 + 0.08 && this.sinceBeat > 0.2) {
			onset = true;
			this.sinceBeat = 0;
			this.beatEnvelope = 1;
		} else {
			this.beatEnvelope *= Math.exp(-step / 0.18);
		}
		this.bassAverage += (spike - this.bassAverage) * (1 - Math.exp(-step / 0.8));
		this.bassRecent += (spike - this.bassRecent) * (1 - Math.exp(-step / 0.12));

		return { ...s, beat: this.beatEnvelope, onset };
	}
}
