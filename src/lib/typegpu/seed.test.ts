import { describe, expect, it } from 'vitest';
import { mulberry32, seedParticles } from './seed';

describe('mulberry32', () => {
	it('is deterministic and stays in [0, 1)', () => {
		const a = mulberry32(42);
		const b = mulberry32(42);
		for (let i = 0; i < 1000; i++) {
			const v = a();
			expect(v).toBe(b());
			expect(v).toBeGreaterThanOrEqual(0);
			expect(v).toBeLessThan(1);
		}
	});

	it('differs between seeds', () => {
		expect(mulberry32(1)()).not.toBe(mulberry32(2)());
	});
});

describe('seedParticles', () => {
	it('returns four floats per particle', () => {
		expect(seedParticles(0, 1.5)).toHaveLength(0);
		expect(seedParticles(10, 1.5)).toHaveLength(40);
	});

	it('is the same every time for one seed, and different across seeds', () => {
		expect(seedParticles(50, 1.6, 5)).toEqual(seedParticles(50, 1.6, 5));
		expect(seedParticles(50, 1.6, 5)).not.toEqual(seedParticles(50, 1.6, 6));
	});

	it('keeps every particle inside the walls, for any aspect', () => {
		for (const aspect of [0.5, 1, 1.78, 3]) {
			const p = seedParticles(2000, aspect);
			for (let i = 0; i < 2000; i++) {
				const x = p[i * 4];
				const y = p[i * 4 + 1];
				expect(Math.abs(x)).toBeLessThanOrEqual(aspect);
				expect(Math.abs(y)).toBeLessThanOrEqual(1);
				// inside the ellipse, too
				expect((x / aspect) ** 2 + y ** 2).toBeLessThanOrEqual(0.95 ** 2 + 1e-6);
			}
		}
	});

	it('spins the field clockwise', () => {
		const p = seedParticles(500, 1.5);
		for (let i = 0; i < 500; i++) {
			const [x, y, vx, vy] = [p[i * 4], p[i * 4 + 1], p[i * 4 + 2], p[i * 4 + 3]];
			// cross product of position and velocity is negative for clockwise motion
			expect(x * vy - y * vx).toBeLessThanOrEqual(1e-6);
		}
	});

	it('rejects bad input', () => {
		expect(() => seedParticles(-1, 1)).toThrow(RangeError);
		expect(() => seedParticles(1.5, 1)).toThrow(RangeError);
		expect(() => seedParticles(10, 0)).toThrow(RangeError);
		expect(() => seedParticles(10, Number.NaN)).toThrow(RangeError);
	});
});
