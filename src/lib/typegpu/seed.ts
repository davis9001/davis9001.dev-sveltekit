/** Small seeded generator (mulberry32), so the same seed always gives the same particles. */
export function mulberry32(seed: number): () => number {
	let a = seed | 0;
	return () => {
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/**
 * Starting state for `count` particles, as a flat Float32Array of [x, y, vx, vy] quads.
 * Positions fill an ellipse that touches the walls at x = ±aspect and y = ±1, spread evenly
 * by area. Each particle starts with a gentle clockwise spin.
 */
export function seedParticles(count: number, aspect: number, seed = 9001): Float32Array {
	if (!Number.isInteger(count) || count < 0)
		throw new RangeError('count must be a non-negative integer');
	if (!(aspect > 0)) throw new RangeError('aspect must be positive');
	const rnd = mulberry32(seed);
	const out = new Float32Array(count * 4);
	for (let i = 0; i < count; i++) {
		const r = Math.sqrt(rnd()) * 0.95;
		const a = rnd() * Math.PI * 2;
		const x = Math.cos(a) * r * aspect;
		const y = Math.sin(a) * r;
		out[i * 4] = x;
		out[i * 4 + 1] = y;
		out[i * 4 + 2] = (y / aspect) * 0.25;
		out[i * 4 + 3] = -(x / aspect) * 0.25;
	}
	return out;
}
