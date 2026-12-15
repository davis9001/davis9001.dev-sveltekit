import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { AudioAnalyzer, SILENCE, bandEnergy, centroidHz } from './audioAnalysis';

const RATE = 48000;
const BINS = 1024;
const binHz = RATE / 2 / BINS;

/** A spectrum with energy only between `lo` and `hi` Hz. */
function tone(lo: number, hi: number, magnitude = 200): Uint8Array {
	const s = new Uint8Array(BINS);
	for (let i = 0; i < BINS; i++) if (i * binHz >= lo && i * binHz <= hi) s[i] = magnitude;
	return s;
}

describe('bandEnergy', () => {
	it('is zero for empty input or a bad sample rate', () => {
		expect(bandEnergy([], RATE, 20, 150)).toBe(0);
		expect(bandEnergy(tone(0, 20000), 0, 20, 150)).toBe(0);
	});

	it('is zero when the band lies above every bin', () => {
		expect(bandEnergy(new Uint8Array(4).fill(255), 100, 5000, 9000)).toBe(0);
	});

	it('reads a full-scale band as 1', () => {
		expect(bandEnergy(tone(0, 24000, 255), RATE, 20, 150)).toBeCloseTo(1, 5);
	});

	it('property: always within 0..1 for byte data', () => {
		fc.assert(
			fc.property(fc.uint8Array({ minLength: 1, maxLength: 256 }), (spectrum) => {
				const v = bandEnergy(spectrum, RATE, 20, 12000);
				return v >= 0 && v <= 1;
			})
		);
	});
});

describe('centroidHz', () => {
	it('is zero for silence, empty input or a bad sample rate', () => {
		expect(centroidHz(new Uint8Array(BINS), RATE)).toBe(0);
		expect(centroidHz([], RATE)).toBe(0);
		expect(centroidHz(tone(0, 20000), -1)).toBe(0);
	});

	it('sits near a single narrow tone', () => {
		const hz = centroidHz(tone(1000, 1000 + binHz), RATE);
		expect(hz).toBeGreaterThan(900);
		expect(hz).toBeLessThan(1200);
	});
});

describe('AudioAnalyzer', () => {
	it('reports nothing for silence', () => {
		const a = new AudioAnalyzer();
		const f = a.update(new Uint8Array(BINS), RATE, 1 / 60);
		expect(f).toMatchObject({
			level: 0,
			bass: 0,
			mid: 0,
			treble: 0,
			centroid: 0,
			beat: 0,
			onset: false
		});
		expect(SILENCE.level).toBe(0);
	});

	it('puts bass energy in the bass band, not the treble band', () => {
		const a = new AudioAnalyzer();
		let f = SILENCE;
		for (let i = 0; i < 30; i++) f = a.update(tone(30, 140), RATE, 1 / 60);
		expect(f.bass).toBeGreaterThan(0.8);
		expect(f.treble).toBeLessThan(0.05);
	});

	it('puts treble energy in the treble band', () => {
		const a = new AudioAnalyzer();
		let f = SILENCE;
		for (let i = 0; i < 30; i++) f = a.update(tone(3000, 10000), RATE, 1 / 60);
		expect(f.treble).toBeGreaterThan(0.8);
		expect(f.bass).toBeLessThan(0.05);
	});

	it('a brighter sound has a higher centroid', () => {
		const dark = new AudioAnalyzer();
		const bright = new AudioAnalyzer();
		let d = SILENCE;
		let b = SILENCE;
		for (let i = 0; i < 120; i++) {
			d = dark.update(tone(60, 200), RATE, 1 / 60);
			b = bright.update(tone(4000, 9000), RATE, 1 / 60);
		}
		expect(b.centroid).toBeGreaterThan(d.centroid + 0.3);
	});

	it('finds a kick after a quiet stretch, once, then lets the beat fall away', () => {
		const a = new AudioAnalyzer();
		for (let i = 0; i < 60; i++) a.update(tone(30, 140, 10), RATE, 1 / 60);
		const hit = a.update(tone(30, 140, 250), RATE, 1 / 60);
		expect(hit.onset).toBe(true);
		expect(hit.beat).toBe(1);
		// The very next frames are inside the refractory period, so no second onset.
		const next = a.update(tone(30, 140, 250), RATE, 1 / 60);
		expect(next.onset).toBe(false);
		expect(next.beat).toBeLessThan(1);
		let f = next;
		for (let i = 0; i < 90; i++) f = a.update(tone(30, 140, 10), RATE, 1 / 60);
		expect(f.beat).toBeLessThan(0.01);
	});

	it('does not call a steady loud bass a series of beats', () => {
		const a = new AudioAnalyzer();
		let onsets = 0;
		for (let i = 0; i < 600; i++) if (a.update(tone(30, 140, 220), RATE, 1 / 60).onset) onsets++;
		expect(onsets).toBeLessThanOrEqual(1);
	});

	it('copes with a huge or negative dt', () => {
		const a = new AudioAnalyzer();
		const f = a.update(tone(30, 140), RATE, 1e9);
		const g = a.update(tone(30, 140), RATE, -5);
		for (const v of [f.bass, g.bass, f.beat, g.beat]) expect(Number.isFinite(v)).toBe(true);
	});

	it('reset forgets the past', () => {
		const a = new AudioAnalyzer();
		for (let i = 0; i < 30; i++) a.update(tone(30, 140), RATE, 1 / 60);
		a.reset();
		const f = a.update(new Uint8Array(BINS), RATE, 1 / 60);
		expect(f.bass).toBe(0);
		expect(f.beat).toBe(0);
	});

	it('property: every feature stays within 0..1', () => {
		fc.assert(
			fc.property(
				fc.array(fc.uint8Array({ minLength: BINS, maxLength: BINS }), {
					minLength: 1,
					maxLength: 6
				}),
				fc.double({ min: 0.001, max: 0.2, noNaN: true }),
				(frames, dt) => {
					const a = new AudioAnalyzer();
					for (const frame of frames) {
						const f = a.update(frame, RATE, dt);
						for (const v of [f.level, f.bass, f.mid, f.treble, f.centroid, f.beat]) {
							if (!(v >= 0 && v <= 1)) return false;
						}
					}
					return true;
				}
			)
		);
	});
});
