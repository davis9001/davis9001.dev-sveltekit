/** Primes up to and including `limit`, by the sieve of Eratosthenes. */
export function primesUpTo(limit: number): number[] {
	if (!Number.isFinite(limit) || limit < 2) return [];
	const n = Math.floor(limit);
	const composite = new Uint8Array(n + 1);
	const out: number[] = [];
	for (let i = 2; i <= n; i++) {
		if (composite[i]) continue;
		out.push(i);
		for (let j = i * i; j <= n; j += i) composite[j] = 1;
	}
	return out;
}

/**
 * Ulam spiral coordinates for the integer n (n >= 1): 1 sits at the origin and
 * the walk winds outward, right, up, left, down. Every n gets its own cell.
 */
export function ulamCoords(n: number): [number, number] {
	if (n < 1) throw new RangeError('ulamCoords needs n >= 1');
	if (n === 1) return [0, 0];
	// Ring k holds the odd squares: (2k-1)^2 < n <= (2k+1)^2.
	const k = Math.ceil((Math.sqrt(n) - 1) / 2);
	const side = 2 * k;
	const start = (2 * k - 1) ** 2; // last number of the inner ring
	const offset = n - start; // 1 .. 8k
	const seg = Math.ceil(offset / side); // 1..4
	const along = offset - (seg - 1) * side; // 1..side
	switch (seg) {
		case 1:
			return [k, -k + along]; // right edge, going up
		case 2:
			return [k - along, k]; // top edge, going left
		case 3:
			return [-k, k - along]; // left edge, going down
		default:
			return [-k + along, -k]; // bottom edge, going right
	}
}

/**
 * The Sacks spiral: the integer n sits at radius sqrt(n) and at angle 2*pi*sqrt(n), so every perfect
 * square lies on one ray out of the origin. The primes then bend into curves. Returns [x, z].
 */
export function sacksCoords(n: number): [number, number] {
	if (n < 0) throw new RangeError('sacksCoords needs n >= 0');
	const r = Math.sqrt(n);
	const a = 2 * Math.PI * r;
	return [r * Math.cos(a), r * Math.sin(a)];
}

/** The gap from each prime to the next one. The last prime gets the gap to the next odd number. */
export function primeGaps(primes: readonly number[]): number[] {
	return primes.map((p, i) => (primes[i + 1] ?? p + 2) - p);
}
