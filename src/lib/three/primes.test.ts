import { describe, expect, it } from 'vitest';
import { primesUpTo, ulamCoords } from './primes';

describe('primesUpTo', () => {
	it('matches known counts', () => {
		expect(primesUpTo(100)).toHaveLength(25);
		expect(primesUpTo(1000)).toHaveLength(168);
		expect(primesUpTo(10000)).toHaveLength(1229);
	});

	it('returns nothing below 2 and handles bad input', () => {
		expect(primesUpTo(1)).toEqual([]);
		expect(primesUpTo(-5)).toEqual([]);
		expect(primesUpTo(Number.NaN)).toEqual([]);
		expect(primesUpTo(2)).toEqual([2]);
	});

	it('every result is prime and every prime is present', () => {
		const limit = 3000;
		const found = new Set(primesUpTo(limit));
		for (let n = 2; n <= limit; n++) {
			let isPrime = true;
			for (let d = 2; d * d <= n; d++) {
				if (n % d === 0) {
					isPrime = false;
					break;
				}
			}
			expect(found.has(n)).toBe(isPrime);
		}
	});
});

describe('ulamCoords', () => {
	it('starts at the origin and winds the usual way', () => {
		expect(ulamCoords(1)).toEqual([0, 0]);
		expect(ulamCoords(2)).toEqual([1, 0]);
		expect(ulamCoords(3)).toEqual([1, 1]);
		expect(ulamCoords(4)).toEqual([0, 1]);
		expect(ulamCoords(5)).toEqual([-1, 1]);
		expect(ulamCoords(6)).toEqual([-1, 0]);
		expect(ulamCoords(7)).toEqual([-1, -1]);
		expect(ulamCoords(8)).toEqual([0, -1]);
		expect(ulamCoords(9)).toEqual([1, -1]);
		expect(ulamCoords(10)).toEqual([2, -1]);
	});

	it('gives every integer its own cell, and neighbours touch', () => {
		const seen = new Set<string>();
		let prev = ulamCoords(1);
		seen.add(prev.join(','));
		for (let n = 2; n <= 5000; n++) {
			const c = ulamCoords(n);
			const key = c.join(',');
			expect(seen.has(key)).toBe(false);
			seen.add(key);
			expect(Math.abs(c[0] - prev[0]) + Math.abs(c[1] - prev[1])).toBe(1);
			prev = c;
		}
	});

	it('rejects n < 1', () => {
		expect(() => ulamCoords(0)).toThrow(RangeError);
	});
});
