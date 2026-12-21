import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
	BPM,
	BPM_MAX,
	BPM_MIN,
	Conductor,
	DIALS,
	GRAB_DRIFT,
	GRAB_GRACE,
	GRAB_HOLD,
	KEY_MAX,
	KEY_MIN,
	dialAt,
	dialColumn,
	keyName,
	transposeName
} from './conductor';

const at = (x: number, y = 0) => ({ x, y });

/** A hand that pinches at (x, y) for a while, then is let go. Returns the conductor, grabbed. */
function grabbed(x: number, y = 0) {
	const c = new Conductor();
	c.update('lead', at(x, y), 0);
	expect(c.update('lead', at(x, y), GRAB_HOLD)).toBe(dialAt(x));
	return c;
}

describe('dialAt', () => {
	it('puts the eight dials left to right across the stage', () => {
		DIALS.forEach((dial, i) => expect(dialAt(-1 + (i + 0.5) * 0.25)).toBe(dial));
		expect(dialColumn('drums')).toBe(0);
		expect(dialColumn('mood')).toBeCloseTo(7 / 8);
	});

	it('always names a dial, for any x', () => {
		fc.assert(
			fc.property(fc.double({ noNaN: false }), (x) => {
				expect(DIALS).toContain(dialAt(x));
			})
		);
	});
});

describe('a held pinch', () => {
	it('is only a pluck before it has held', () => {
		const c = new Conductor();
		expect(c.update('lead', at(0), 0)).toBeNull();
		expect(c.update('lead', at(0), GRAB_HOLD - 0.1)).toBeNull();
	});

	it('takes the dial it stands over, and keeps it until let go', () => {
		const c = grabbed(-0.9);
		expect(c.update('lead', at(-0.9, 0.2), 1)).toBe('drums');
		// Moving sideways does not change the dial.
		expect(c.update('lead', at(0.9, 0.2), 1.1)).toBe('drums');
		expect(c.update('lead', null, 1.2)).toBe('drums');
		expect(c.update('lead', null, 2)).toBeNull();
	});

	it('is not taken by a hand that moves a lot while it pinches', () => {
		const c = new Conductor();
		c.update('lead', at(-0.5), 0);
		expect(c.update('lead', at(-0.5 + GRAB_DRIFT * 2, 0), GRAB_HOLD + 0.1)).toBeNull();
	});

	it('raises a dial with the hand and lowers it, and keeps it after', () => {
		const c = grabbed(0.1); // tempo
		c.update('lead', at(0.1, 0.5), 1);
		expect(c.bpm).toBeGreaterThan(BPM);
		c.update('lead', null, 2);
		const kept = c.bpm;
		expect(kept).toBeGreaterThan(BPM);
		// A new grab starts from the value it has: the number does not jump.
		c.update('lead', at(0.1, 0.9), 3);
		c.update('lead', at(0.1, 0.9), 3.6);
		expect(c.bpm).toBe(kept);
	});

	it('lets each hand hold its own dial', () => {
		const c = new Conductor();
		for (const t of [0, GRAB_HOLD]) {
			c.update('lead', at(-0.9), t);
			c.update('support', at(0.4), t);
		}
		c.update('lead', at(-0.9, -0.8), 1);
		c.update('support', at(0.4, -0.8), 1);
		expect(c.sections().drums).toBeLessThan(1);
		expect(c.value('volume')).toBeLessThan(0.8);
	});

	it('never takes any dial outside its range', () => {
		fc.assert(
			fc.property(
				fc.double({ min: -1, max: 1, noNaN: true }),
				fc.array(fc.double({ min: -1, max: 1, noNaN: true }), { minLength: 1, maxLength: 30 }),
				(x, ys) => {
					const c = grabbed(x);
					ys.forEach((y, i) => c.update('lead', at(x, y), 1 + i * 0.1));
					const s = c.sections();
					for (const v of [s.drums, s.bass, s.keys, s.strings, c.value('volume')]) {
						expect(v).toBeGreaterThanOrEqual(0);
						expect(v).toBeLessThanOrEqual(1);
					}
					expect(c.bpm).toBeGreaterThanOrEqual(BPM_MIN);
					expect(c.bpm).toBeLessThanOrEqual(BPM_MAX);
					expect(c.transpose).toBeGreaterThanOrEqual(KEY_MIN);
					expect(c.transpose).toBeLessThanOrEqual(KEY_MAX);
					expect(Number.isInteger(c.transpose)).toBe(true);
					expect([0, 1, 2, 3]).toContain(c.mood);
					expect(c.value('volume')).toBeGreaterThan(0);
				}
			)
		);
	});

	it('goes back to the start on reset', () => {
		const c = grabbed(0.1);
		c.update('lead', at(0.1, 0.9), 1);
		c.reset();
		expect(c.bpm).toBe(BPM);
		expect(c.sections().drums).toBe(1);
	});
});

describe('a dropped pinch', () => {
	it('keeps the dial through a read the camera misses, and lets go after the grace', () => {
		const c = grabbed(0.1);
		expect(c.update('lead', null, 1)).toBe('tempo');
		expect(c.update('lead', null, 1 + GRAB_GRACE / 2)).toBe('tempo');
		expect(c.update('lead', null, 1 + GRAB_GRACE * 2)).toBeNull();
		// A new pinch must hold again before it takes anything.
		expect(c.update('lead', at(0.1), 2)).toBeNull();
	});

	it('does not join two quick taps into one long pinch', () => {
		const c = new Conductor();
		c.update('lead', at(0.1), 0);
		c.update('lead', null, 0.1);
		expect(c.update('lead', at(0.1), 0.2)).toBeNull();
		expect(c.update('lead', at(0.1), 0.2 + GRAB_HOLD - 0.1)).toBeNull();
	});

	it('says when a dial is away from its start', () => {
		const c = grabbed(0.1);
		expect(c.changed).toBe(false);
		c.update('lead', at(0.1, 0.5), 1);
		expect(c.changed).toBe(true);
		c.reset();
		expect(c.changed).toBe(false);
	});
});

describe('names', () => {
	it('names the key from A', () => {
		expect(keyName(0)).toBe('A');
		expect(keyName(3)).toBe('C');
		expect(keyName(-3)).toBe('F#');
	});

	it('moves a chord name with the key and keeps its colour', () => {
		expect(transposeName('Am9', 3)).toBe('Cm9');
		expect(transposeName('F#m11', 2)).toBe('G#m11');
		expect(transposeName('G6/9', 0)).toBe('G6/9');
		expect(transposeName('???', 2)).toBe('???');
	});

	it('comes back to the same chord after twelve semitones', () => {
		fc.assert(
			fc.property(fc.integer({ min: -30, max: 30 }), (k) => {
				expect(transposeName('Fmaj9', k + 12)).toBe(transposeName('Fmaj9', k));
			})
		);
	});
});

describe('reset', () => {
	it('lets go of a dial that is held, so it is not turned up again at once', () => {
		const c = grabbed(0.1);
		c.update('lead', at(0.1, 0.8), 1);
		c.reset();
		expect(c.update('lead', at(0.1, 0.9), 1.1)).toBeNull();
		expect(c.bpm).toBe(BPM);
	});
});
