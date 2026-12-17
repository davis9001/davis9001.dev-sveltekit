import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import type { HandShape } from './handshape';
import { GAP_SECONDS, MotionReader, drawingFinger, isHook, isZigzag } from './motionSigns';

const shape = (fingers: string, thumbOut = false): HandShape => ({
	letter: null,
	confidence: 0,
	number: 0,
	count: 0,
	extra: null,
	fingers: [...fingers].map((ch) => (ch === 'o' ? 'open' : 'closed')),
	thumbOut
});
const INDEX = shape('occc');
const LITTLE = shape('ccco');
type P = [number, number];

/** Down, then round to the side: the hook of a J, in palm lengths. */
const J: P[] = [
	[0, 0],
	[0, -0.3],
	[0, -0.6],
	[0, -0.9],
	[0, -1.1],
	[-0.15, -1.25],
	[-0.35, -1.3],
	[-0.55, -1.2],
	[-0.7, -1.05]
];
/** Across, back down on a slant, across again. */
const Z: P[] = [
	...[0, 0.2, 0.4, 0.6, 0.8, 1].map((x): P => [x, 0]),
	...[0.8, 0.6, 0.4, 0.2, 0].map((x): P => [x, x - 1]),
	...[0.2, 0.4, 0.6, 0.8, 1].map((x): P => [x, -1])
];

interface Options {
	shape?: HandShape | null;
	size?: number;
	dt?: number;
	from?: number;
	dx?: number;
	dy?: number;
	mirror?: boolean;
}
/** Feeds a path to the reader, one point per frame, and returns what it answered. */
function draw(reader: MotionReader, path: P[], options: Options = {}) {
	const { size = 0.2, dt = 0.05, from = 0, dx = 0, dy = 0, mirror = false } = options;
	const hand = options.shape === undefined ? INDEX : options.shape;
	const out: (string | null)[] = [];
	path.forEach(([x, y], i) => {
		const tip = { x: (mirror ? -x : x) * size + dx, y: y * size + dy };
		out.push(reader.update(from + i * dt, hand, { index: tip, little: tip, size }));
	});
	return out;
}
const letters = (out: (string | null)[]) => out.filter((v) => v !== null);

describe('drawingFinger', () => {
	it('is the index finger when it is up alone, with or without the thumb', () => {
		expect(drawingFinger(INDEX)).toBe('index');
		expect(drawingFinger(shape('occc', true))).toBe('index');
	});

	it('is the little finger when it is up alone and the thumb is in', () => {
		expect(drawingFinger(LITTLE)).toBe('little');
		expect(drawingFinger(shape('ccco', true))).toBeNull();
	});

	it('is no finger for other hands', () => {
		for (const fingers of ['cccc', 'oocc', 'occo', 'oooo', 'coco', 'ccoc', 'ocoo'])
			expect(drawingFinger(shape(fingers))).toBeNull();
		expect(drawingFinger(null)).toBeNull();
		expect(drawingFinger(undefined)).toBeNull();
		expect(drawingFinger({ ...INDEX, fingers: [] })).toBeNull();
	});
});

describe('MotionReader', () => {
	it('reads a J from the little finger', () => {
		const out = draw(new MotionReader(), J, { shape: LITTLE });
		expect(letters(out)).toEqual(['J']);
		expect(out[out.length - 1]).toBe('J');
	});

	it('reads a Z from the index finger', () => {
		expect(letters(draw(new MotionReader(), Z))).toEqual(['Z']);
	});

	it('reads them drawn the other way round, as a left hand does', () => {
		expect(letters(draw(new MotionReader(), J, { shape: LITTLE, mirror: true }))).toEqual(['J']);
		expect(letters(draw(new MotionReader(), Z, { mirror: true }))).toEqual(['Z']);
	});

	it('does not read a J from the index finger', () => {
		expect(letters(draw(new MotionReader(), J))).toEqual([]);
	});

	it('reads the little finger as a J whatever it draws before the hook', () => {
		// The end of a Z is a stroke down and a stroke across, which is a hook.
		expect(letters(draw(new MotionReader(), Z, { shape: LITTLE }))).toEqual(['J']);
	});

	it('answers once, then waits for a new movement', () => {
		const reader = new MotionReader();
		expect(letters(draw(reader, Z))).toEqual(['Z']);
		expect(
			letters(
				draw(
					reader,
					[
						[1, -1],
						[1, -1],
						[1, -1]
					],
					{ from: 1 }
				)
			)
		).toEqual([]);
		expect(letters(draw(reader, Z, { from: 2 }))).toEqual(['Z']);
	});

	it('reads nothing from a straight line', () => {
		const down: P[] = Array.from({ length: 12 }, (_, i) => [0, -i * 0.2]);
		const across: P[] = Array.from({ length: 12 }, (_, i) => [i * 0.2, 0]);
		expect(letters(draw(new MotionReader(), down, { shape: LITTLE }))).toEqual([]);
		expect(letters(draw(new MotionReader(), across))).toEqual([]);
	});

	it('reads nothing from a wave that does not go down', () => {
		const wave: P[] = [0, 0.25, 0.5, 0.75, 1, 0.75, 0.5, 0.25, 0, 0.25, 0.5, 0.75, 1].map((x) => [
			x,
			0
		]);
		expect(letters(draw(new MotionReader(), wave))).toEqual([]);
	});

	it('reads nothing from a movement that is too slow', () => {
		expect(letters(draw(new MotionReader(), Z, { dt: 0.4 }))).toEqual([]);
		expect(letters(draw(new MotionReader(), J, { shape: LITTLE, dt: 0.5 }))).toEqual([]);
	});

	it('reads nothing without a fingertip to follow', () => {
		const reader = new MotionReader();
		expect(reader.update(0, INDEX, undefined)).toBeNull();
		expect(
			reader.update(0.1, INDEX, { index: { x: 0, y: 0 }, little: { x: 0, y: 0 }, size: 0 })
		).toBeNull();
		expect(
			reader.update(0.2, null, { index: { x: 0, y: 0 }, little: { x: 0, y: 0 }, size: 1 })
		).toBeNull();
	});

	it('keeps the path over a short loss of the shape, and drops it over a long one', () => {
		const half = 8;
		const short = new MotionReader();
		draw(short, Z.slice(0, half));
		short.update(half * 0.05, null, undefined);
		expect(letters(draw(short, Z.slice(half), { from: (half + 1) * 0.05 }))).toEqual(['Z']);

		const long = new MotionReader();
		draw(long, Z.slice(0, half));
		long.update(half * 0.05 + GAP_SECONDS + 0.1, null, undefined);
		expect(letters(draw(long, Z.slice(half), { from: half * 0.05 + GAP_SECONDS + 0.2 }))).toEqual(
			[]
		);
	});

	it('starts again when another finger takes over', () => {
		const reader = new MotionReader();
		draw(reader, Z.slice(0, 8));
		expect(letters(draw(reader, Z.slice(8), { shape: LITTLE, from: 0.4 }))).toEqual([]);
	});

	it('forgets the path on reset', () => {
		const reader = new MotionReader();
		draw(reader, Z.slice(0, 12));
		reader.reset();
		expect(letters(draw(reader, Z.slice(12), { from: 0.6 }))).toEqual([]);
	});

	it('reads the same movement at any size and anywhere on the screen', () => {
		fc.assert(
			fc.property(
				fc.double({ min: 0.03, max: 1.5, noNaN: true }),
				fc.double({ min: -3, max: 3, noNaN: true }),
				fc.double({ min: -3, max: 3, noNaN: true }),
				fc.boolean(),
				(size, dx, dy, mirror) => {
					expect(letters(draw(new MotionReader(), Z, { size, dx, dy, mirror }))).toEqual(['Z']);
					expect(
						letters(draw(new MotionReader(), J, { shape: LITTLE, size, dx, dy, mirror }))
					).toEqual(['J']);
				}
			)
		);
	});

	it('reads nothing from a hand that only trembles', () => {
		const tremble = fc.array(
			fc.tuple(
				fc.double({ min: -0.1, max: 0.1, noNaN: true }),
				fc.double({ min: -0.1, max: 0.1, noNaN: true })
			),
			{ minLength: 1, maxLength: 80 }
		);
		fc.assert(
			fc.property(tremble, fc.constantFrom(INDEX, LITTLE), (path, hand) => {
				expect(letters(draw(new MotionReader(), path as P[], { shape: hand }))).toEqual([]);
			})
		);
	});
});

describe('isHook and isZigzag', () => {
	const points = (path: P[]) => path.map(([x, y]) => ({ x, y }));
	it('need a few points', () => {
		expect(isHook(points(J.slice(0, 2)))).toBe(false);
		expect(isZigzag(points(Z.slice(0, 3)))).toBe(false);
	});

	it('know their own shapes', () => {
		expect(isHook(points(J))).toBe(true);
		expect(isZigzag(points(Z))).toBe(true);
		expect(isZigzag(points(J))).toBe(false);
	});

	it('do not take a V for a J', () => {
		const v: P[] = [
			[0, 0],
			[0.3, -0.6],
			[0.6, -1.2],
			[0.9, -0.6],
			[1.2, 0]
		];
		expect(isHook(points(v))).toBe(false);
	});

	it('do not take a stroke that slants too much for the bar of a Z', () => {
		const steep: P[] = [
			[0, 0],
			[0.5, 0.6],
			[1, 1.2],
			[0.5, 0.6],
			[0, 0],
			[0.5, 0],
			[1, 0]
		];
		expect(isZigzag(points(steep))).toBe(false);
	});
});
