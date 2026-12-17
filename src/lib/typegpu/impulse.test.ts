import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { PRE_DELAY, roomImpulse } from './impulse';

const energy = (data: Float32Array, from = 0, to = data.length) => {
	let sum = 0;
	for (let i = from; i < to; i++) sum += data[i] * data[i];
	return sum;
};
/** How often the signal changes sign, per sample: more for a brighter sound. */
const crossings = (data: Float32Array, from: number, to: number) => {
	let count = 0;
	for (let i = from + 1; i < to; i++) if (data[i] > 0 !== data[i - 1] > 0) count++;
	return count / (to - from);
};

describe('roomImpulse: the room as numbers', () => {
	const rate = 24000;
	const [left, right] = roomImpulse(rate, 2);

	it('is as long as asked, on both sides', () => {
		expect(left.length).toBe(rate * 2);
		expect(right.length).toBe(rate * 2);
	});

	it('is silent before the first echo, and ends at 0', () => {
		const pre = Math.floor(rate * PRE_DELAY);
		expect(energy(left, 0, pre)).toBe(0);
		expect(left[left.length - 1]).toBe(0);
		expect(right[right.length - 1]).toBe(0);
	});

	it('gets quieter all the way: each quarter has less energy than the one before', () => {
		const quarter = left.length / 4;
		const parts = [0, 1, 2, 3].map((q) => energy(left, q * quarter, (q + 1) * quarter));
		for (let q = 1; q < 4; q++) expect(parts[q]).toBeLessThan(parts[q - 1] * 0.2);
	});

	it('gets duller as it goes', () => {
		const n = left.length;
		expect(crossings(left, Math.floor(n * 0.6), Math.floor(n * 0.8))).toBeLessThan(
			crossings(left, Math.floor(n * 0.05), Math.floor(n * 0.25)) * 0.8
		);
	});

	it('is different on the left and on the right, so the room has width', () => {
		let dot = 0;
		for (let i = 0; i < left.length; i++) dot += left[i] * right[i];
		// Both sides have an energy of 1, so this is their correlation.
		expect(Math.abs(dot)).toBeLessThan(0.1);
	});

	it('is the same room for the same seed, and another for another', () => {
		expect(roomImpulse(rate, 2)[0]).toEqual(left);
		expect(roomImpulse(rate, 2, 5)[0]).not.toEqual(left);
	});

	it('refuses a rate or a length that makes no room', () => {
		expect(() => roomImpulse(0, 2)).toThrow(RangeError);
		expect(() => roomImpulse(NaN, 2)).toThrow(RangeError);
		expect(() => roomImpulse(rate, PRE_DELAY)).toThrow(RangeError);
		expect(() => roomImpulse(rate, NaN)).toThrow(RangeError);
	});

	it('property: every sample is a number, and each side has an energy of 1', () => {
		fc.assert(
			fc.property(
				fc.constantFrom(8000, 11025, 16000),
				fc.double({ min: 0.3, max: 1.5, noNaN: true }),
				fc.integer({ min: 1, max: 100000 }),
				(sampleRate, seconds, seed) => {
					for (const side of roomImpulse(sampleRate, seconds, seed)) {
						expect(side.every(Number.isFinite)).toBe(true);
						expect(energy(side)).toBeCloseTo(1, 3);
					}
				}
			),
			{ numRuns: 25 }
		);
	});
});
