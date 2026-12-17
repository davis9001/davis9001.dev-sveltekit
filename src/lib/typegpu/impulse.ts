/**
 * The room the instrument plays in, as numbers: the impulse response for a convolution reverb.
 * A real room answers a click with a few separate echoes from the walls, then a wash that gets
 * quieter at a steady rate and duller as it goes, because air and walls take the high sound first.
 * This makes that: early echoes, then noise that fades by the same number of decibels each second
 * through a filter that closes. Left and right are different noise, so the room has width.
 */
import { mulberry32 } from './seed';

/** Silence before the first echo, seconds: the distance to the nearest wall. */
export const PRE_DELAY = 0.012;
const EARLY_ECHOES = 8;
/** The filter on the wash goes from this cutoff to the second one over the length of the room. */
const BRIGHT_HZ = 9000;
const DULL_HZ = 1400;

/**
 * Left and right channels of a room `seconds` long. Each channel has an energy (sum of squares)
 * of 1, so the reverb is as loud as what goes into it, for any length and any sample rate.
 */
export function roomImpulse(
	sampleRate: number,
	seconds: number,
	seed = 9001
): [Float32Array, Float32Array] {
	if (!(sampleRate > 0)) throw new RangeError('sampleRate must be positive');
	if (!(seconds > PRE_DELAY * 2)) throw new RangeError('seconds is too short for a room');
	const length = Math.floor(sampleRate * seconds);
	const pre = Math.floor(sampleRate * PRE_DELAY);
	// 60 dB down a little before the end, and a short fade so the last sample is 0.
	const decay = 6.91 / (seconds * 0.8);
	const fade = Math.floor(sampleRate * 0.05);
	const closing = Math.log(BRIGHT_HZ / DULL_HZ) / seconds;
	const channel = (rand: () => number) => {
		const data = new Float32Array(length);
		let low = 0;
		for (let i = pre; i < length; i++) {
			const t = (i - pre) / sampleRate;
			const cutoff = BRIGHT_HZ * Math.exp(-t * closing);
			low += (1 - Math.exp((-2 * Math.PI * cutoff) / sampleRate)) * (rand() * 2 - 1 - low);
			// The wash takes a moment to build up behind the early echoes.
			const build = 0.3 + 0.7 * Math.min(1, t / 0.04);
			data[i] = low * build * Math.exp(-t * decay) * Math.min(1, (length - 1 - i) / fade);
		}
		let energy = 0;
		for (let i = 0; i < length; i++) energy += data[i] * data[i];
		const wash = 1 / Math.sqrt(energy);
		for (let i = 0; i < length; i++) data[i] *= wash;
		for (let k = 0; k < EARLY_ECHOES; k++) {
			const at = pre + Math.floor(sampleRate * (0.004 + rand() * 0.07));
			if (at < length - fade)
				data[at] += (rand() < 0.5 ? -1 : 1) * 0.09 * (1 - k / (EARLY_ECHOES + 2));
		}
		energy = 0;
		for (let i = 0; i < length; i++) energy += data[i] * data[i];
		const all = 1 / Math.sqrt(energy);
		for (let i = 0; i < length; i++) data[i] *= all;
		return data;
	};
	return [channel(mulberry32(seed)), channel(mulberry32(seed + 7919))];
}
