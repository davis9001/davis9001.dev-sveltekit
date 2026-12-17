import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import {
	AutoQuality,
	DEFAULT_COUNT,
	FAST_SECONDS,
	SETTLE_SECONDS,
	SLOW_SECONDS,
	TIERS,
	nearestTier
} from './quality';

/** Runs `seconds` of frames at `fps` and returns the count at the end. */
function run(q: AutoQuality, fps: number, seconds: number): number {
	let count = q.count;
	for (let i = 0; i < Math.round(seconds * fps); i++) count = q.update(1 / fps);
	return count;
}

describe('nearestTier', () => {
	it('keeps a tier and rounds anything else to the closest one', () => {
		for (const t of TIERS) expect(nearestTier(t)).toBe(t);
		expect(nearestTier(0)).toBe(TIERS[0]);
		expect(nearestTier(120_000)).toBe(100_000);
		expect(nearestTier(9e9)).toBe(TIERS[TIERS.length - 1]);
	});
});

describe('AutoQuality', () => {
	it('starts at the default', () => {
		expect(new AutoQuality().count).toBe(DEFAULT_COUNT);
		expect(new AutoQuality(480_000).count).toBe(500_000);
	});

	it('holds still at a middling frame rate', () => {
		const q = new AutoQuality();
		expect(run(q, 50, 20)).toBe(DEFAULT_COUNT);
	});

	it('steps down when the picture stutters, and keeps stepping while it does', () => {
		const q = new AutoQuality(250_000);
		expect(run(q, 25, SETTLE_SECONDS + SLOW_SECONDS + 1)).toBe(100_000);
		expect(run(q, 25, 30)).toBe(TIERS[0]);
	});

	it('steps up when there is room', () => {
		const q = new AutoQuality(100_000);
		expect(run(q, 60, SETTLE_SECONDS + FAST_SECONDS + 1.5)).toBe(250_000);
	});

	it('reaches the top on a GPU that never slows down', () => {
		const q = new AutoQuality(TIERS[0]);
		expect(run(q, 120, 60)).toBe(TIERS[TIERS.length - 1]);
	});

	it('does not go back to a count that stuttered', () => {
		const q = new AutoQuality(100_000);
		run(q, 60, SETTLE_SECONDS + FAST_SECONDS + 1.5); // up to 250k
		expect(run(q, 20, SLOW_SECONDS + 0.7)).toBe(100_000); // 250k was too much
		expect(run(q, 60, 60)).toBe(100_000);
	});

	it('ignores a stalled tab and bad frame times', () => {
		const q = new AutoQuality();
		for (const dt of [0, -1, NaN, 0.3, 5, Infinity]) expect(q.update(dt)).toBe(DEFAULT_COUNT);
		run(q, 50, 3);
		for (let i = 0; i < 50; i++) q.update(2);
		expect(q.count).toBe(DEFAULT_COUNT);
	});

	it('does not judge the frame rate straight after a change', () => {
		const q = new AutoQuality(250_000);
		run(q, 25, SETTLE_SECONDS + SLOW_SECONDS + 0.5);
		expect(q.count).toBe(100_000);
		// Less than the settle time plus the slow time has passed since the step.
		expect(run(q, 25, SLOW_SECONDS)).toBe(100_000);
	});

	it('always returns a tier, whatever the frame times', () => {
		fc.assert(
			fc.property(
				fc.array(fc.double({ min: 0.001, max: 0.3, noNaN: true }), { maxLength: 400 }),
				(frames) => {
					const q = new AutoQuality();
					let before = TIERS.indexOf(q.count as (typeof TIERS)[number]);
					for (const dt of frames) {
						const now = TIERS.indexOf(q.update(dt) as (typeof TIERS)[number]);
						// One tier at a time.
						if (now < 0 || Math.abs(now - before) > 1) return false;
						before = now;
					}
					return true;
				}
			)
		);
	});
});
