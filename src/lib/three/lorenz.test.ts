import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { CLASSIC, derivative, distance, step, trajectory, type Vec3 } from './lorenz';
import { primeGaps, primesUpTo, sacksCoords } from './primes';

const start = fc.tuple(
	fc.double({ min: -30, max: 30, noNaN: true }),
	fc.double({ min: -30, max: 30, noNaN: true }),
	fc.double({ min: 0, max: 50, noNaN: true })
) as fc.Arbitrary<Vec3>;

describe('lorenz', () => {
	it('is still at the origin when rho is under 1', () => {
		expect(derivative([0, 0, 0], { ...CLASSIC, rho: 0.5 })).toEqual([0, 0, 0]);
		expect(step([0, 0, 0], 0.01, { ...CLASSIC, rho: 0.5 })).toEqual([0, 0, 0]);
	});

	it('does not move in no time', () => {
		fc.assert(
			fc.property(start, (p) => {
				// Equal, but a -0 and a 0 are the same place.
				step(p, 0).forEach((v, i) => expect(v).toBeCloseTo(p[i], 12));
			})
		);
	});

	it('turns half way round the z axis when x and y change sign', () => {
		fc.assert(
			fc.property(start, (p) => {
				const a = step(p, 0.01);
				const b = step([-p[0], -p[1], p[2]], 0.01);
				expect(b[0]).toBeCloseTo(-a[0], 9);
				expect(b[1]).toBeCloseTo(-a[1], 9);
				expect(b[2]).toBeCloseTo(a[2], 9);
			})
		);
	});

	it('stays in a box for the classic values, from anywhere near it', () => {
		fc.assert(
			fc.property(start, (p) => {
				const path = trajectory(p, 3000, 0.005);
				for (const [x, y, z] of path) {
					expect(Math.abs(x)).toBeLessThan(60);
					expect(Math.abs(y)).toBeLessThan(80);
					expect(z).toBeGreaterThan(-25);
					expect(z).toBeLessThan(90);
				}
			}),
			{ numRuns: 12 }
		);
	});

	it('is the same path every time', () => {
		expect(trajectory([1, 1, 1], 50, 0.01)).toEqual(trajectory([1, 1, 1], 50, 0.01));
		expect(trajectory([1, 1, 1], 0, 0.01)).toEqual([]);
		expect(trajectory([1, 1, 1], 3, 0.01)[0]).toEqual([1, 1, 1]);
	});

	it('parts two paths that started a hair apart', () => {
		const a = trajectory([1, 1, 1], 6000, 0.005);
		const b = trajectory([1 + 1e-6, 1, 1], 6000, 0.005);
		expect(distance(a[0], b[0])).toBeLessThan(1e-5);
		expect(distance(a[5999], b[5999])).toBeGreaterThan(5);
	});
});

describe('sacksCoords', () => {
	it('puts every perfect square on the same ray', () => {
		for (let k = 0; k < 40; k++) {
			const [x, z] = sacksCoords(k * k);
			expect(x).toBeCloseTo(k, 6);
			expect(Math.abs(z)).toBeLessThan(1e-6 * (k + 1) * 10);
		}
	});

	it('is at radius sqrt(n)', () => {
		fc.assert(
			fc.property(fc.integer({ min: 0, max: 200000 }), (n) => {
				const [x, z] = sacksCoords(n);
				expect(Math.hypot(x, z)).toBeCloseTo(Math.sqrt(n), 6);
			})
		);
	});

	it('refuses a negative number', () => {
		expect(() => sacksCoords(-1)).toThrow(RangeError);
	});
});

describe('primeGaps', () => {
	it('is the difference to the next prime', () => {
		expect(primeGaps([2, 3, 5, 7, 11])).toEqual([1, 2, 2, 4, 2]);
		expect(primeGaps([])).toEqual([]);
	});

	it('has one gap for every prime, all even after 3', () => {
		const primes = primesUpTo(5000);
		const gaps = primeGaps(primes);
		expect(gaps).toHaveLength(primes.length);
		gaps.slice(2, -1).forEach((g) => expect(g % 2).toBe(0));
	});
});
