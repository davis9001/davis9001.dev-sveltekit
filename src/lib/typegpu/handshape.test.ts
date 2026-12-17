import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import {
	FEATURE_NAMES,
	MIN_CONFIDENCE,
	letterFeatures,
	letterScores,
	readHand,
	shapeKey,
	totalNumber,
	type HandShape,
	type Vec3
} from './handshape';
import { LETTER_MODEL } from './letterModel';
import { makeHand, type Curl, type HandSpec, type ThumbPose } from './testing/hand';

const o: Curl = 'open';
const c: Curl = 'closed';
const u: Curl = 'curved';
const read = (spec: HandSpec) => readHand(makeHand(spec)) as HandShape;
const SPREAD: [number, number, number, number] = [-12, -4, 6, 16];

const CURLS: Curl[] = ['open', 'curved', 'closed', 'hook'];
const THUMBS: ThumbPose[] = ['out', 'tucked', 'side', 0, 1, 2, 3];
const EVERY: HandSpec[] = CURLS.flatMap((a) =>
	CURLS.flatMap((b) =>
		CURLS.flatMap((cc) =>
			CURLS.flatMap((dd) => THUMBS.map((thumb): HandSpec => ({ fingers: [a, b, cc, dd], thumb })))
		)
	)
);

describe('readHand: fingers and numbers', () => {
	it.each<[string, HandSpec, number, number]>([
		['an open hand', { fingers: [o, o, o, o], thumb: 'out', lean: SPREAD }, 5, 5],
		['four fingers, thumb in', { fingers: [o, o, o, o], thumb: 'tucked', lean: SPREAD }, 4, 4],
		['index, middle and ring', { fingers: [o, o, o, c], thumb: 'tucked' }, 3, 3],
		['thumb, index and middle', { fingers: [o, o, c, c], thumb: 'out' }, 3, 3],
		['index and middle', { fingers: [o, o, c, c], thumb: 'tucked' }, 2, 2],
		['thumb and index', { fingers: [o, c, c, c], thumb: 'out' }, 2, 2],
		['the index finger', { fingers: [o, c, c, c], thumb: 'tucked' }, 1, 1],
		['the little finger', { fingers: [c, c, c, o], thumb: 'tucked' }, 1, 1],
		['the thumb alone', { fingers: [c, c, c, c], thumb: 'out' }, 1, 1],
		['a fist', { fingers: [c, c, c, c], thumb: 'tucked' }, 0, 0],
		['a fist with the thumb at its side', { fingers: [c, c, c, c], thumb: 'side' }, 0, 0],
		['a curved hand', { fingers: [u, u, u, u], thumb: 'tucked' }, 0, 0]
	])('counts %s', (_name, spec, count, number) => {
		const shape = read(spec);
		expect(shape.count).toBe(count);
		expect(shape.number).toBe(number);
	});

	it('reads the ASL 7, 8 and 9: the thumb on one fingertip, the other three fingers up', () => {
		expect(read({ fingers: [o, o, u, o], thumb: 2 }).number).toBe(7);
		expect(read({ fingers: [o, u, o, o], thumb: 1 }).number).toBe(8);
		expect(read({ fingers: [u, o, o, o], thumb: 0 }).number).toBe(9);
		// They still count three raised fingers, for when two hands are added up.
		expect(read({ fingers: [o, o, u, o], thumb: 2 }).count).toBe(3);
	});

	it('leaves three fingers with the thumb on the little finger as a 3', () => {
		expect(read({ fingers: [o, o, o, u], thumb: 3 }).number).toBe(3);
	});

	it('tells which fingers are open, curved and closed', () => {
		const shape = read({ fingers: [o, u, c, 'hook'], thumb: 'out' });
		expect(shape.fingers).toEqual(['open', 'curved', 'closed', 'closed']);
		expect(shape.thumbOut).toBe(true);
		expect(read({ fingers: [o, o, o, o], thumb: 'tucked' }).thumbOut).toBe(false);
		expect(read({ fingers: [c, c, c, c], thumb: 'side' }).thumbOut).toBe(false);
	});

	it('names the signs that are no letter and no number', () => {
		expect(read({ fingers: [o, c, c, o], thumb: 'tucked' }).extra).toBe('Rock');
		expect(read({ fingers: [o, c, c, o], thumb: 'out' }).extra).toBe('ILY');
		expect(read({ fingers: [c, c, c, o], thumb: 'out' }).extra).toBe('Call');
		expect(read({ fingers: [u, o, o, o], thumb: 0 }).extra).toBe('OK');
		expect(read({ fingers: [o, o, o, o], thumb: 'tucked', lean: [-14, -12, 12, 14] }).extra).toBe(
			'Spock'
		);
	});

	it('has no sign for a plain hand', () => {
		expect(read({ fingers: [o, o, o, o], thumb: 'out', lean: SPREAD }).extra).toBeNull();
		expect(read({ fingers: [o, o, o, o], thumb: 'tucked' }).extra).toBeNull();
		expect(read({ fingers: [c, c, c, o], thumb: 'tucked' }).extra).toBeNull();
		expect(read({ fingers: [c, c, c, c], thumb: 'tucked' }).extra).toBeNull();
	});

	it('reads nothing from a hand it cannot measure', () => {
		const hand = makeHand({ fingers: [o, o, o, o], thumb: 'out' });
		expect(readHand(hand.slice(0, 20))).toBeNull();
		expect(readHand(hand.map(() => ({ x: 1, y: 2, z: 3 })))).toBeNull();
		const flat = hand.map((p, i) => (i === 17 ? hand[5] : p));
		expect(readHand(flat)).toBeNull();
		expect(letterFeatures(hand.slice(0, 3))).toBeNull();
	});
});

describe('readHand: letters', () => {
	it('has a model for the 24 letters that hold still', () => {
		expect(LETTER_MODEL.letters).toHaveLength(24);
		expect(LETTER_MODEL.letters).not.toContain('J');
		expect(LETTER_MODEL.letters).not.toContain('Z');
		const features = letterFeatures(makeHand({ fingers: [o, o, o, o], thumb: 'out' })) as number[];
		expect(features).toHaveLength(FEATURE_NAMES.length);
		expect(LETTER_MODEL.mean).toHaveLength(features.length);
		expect(LETTER_MODEL.scale).toHaveLength(features.length);
		expect(LETTER_MODEL.weights).toHaveLength(24);
		for (const row of LETTER_MODEL.weights) expect(row).toHaveLength(features.length);
		expect(LETTER_MODEL.bias).toHaveLength(24);
		for (const s of LETTER_MODEL.scale) expect(s).toBeGreaterThan(0);
	});

	it.each<[string, HandSpec]>([
		['L', { fingers: [o, c, c, c], thumb: 'out' }],
		['W', { fingers: [o, o, o, c], thumb: 'tucked', lean: [-12, 0, 12, 0] }],
		['Y', { fingers: [c, c, c, o], thumb: 'out' }],
		['C', { fingers: [u, u, u, u], thumb: 'out' }],
		['F', { fingers: [u, o, o, o], thumb: 0 }]
	])('reads %s', (letter, spec) => {
		const shape = read(spec);
		expect(shape.letter).toBe(letter);
		expect(shape.confidence).toBeGreaterThanOrEqual(MIN_CONFIDENCE);
	});

	it('gives no letter to an open hand, which is the space between words', () => {
		const shape = read({ fingers: [o, o, o, o], thumb: 'out', lean: SPREAD });
		expect(shape.count).toBe(5);
		expect(shape.letter).toBeNull();
	});

	it('names a letter only when it is sure of it', () => {
		const shapes = EVERY.map(read);
		for (const s of shapes) {
			expect(s.confidence).toBeGreaterThan(0);
			expect(s.confidence).toBeLessThanOrEqual(1);
			if (s.confidence < MIN_CONFIDENCE) expect(s.letter).toBeNull();
			if (s.letter !== null) expect(LETTER_MODEL.letters).toContain(s.letter);
		}
		expect(shapes.some((s) => s.letter !== null)).toBe(true);
		expect(shapes.some((s) => s.confidence < MIN_CONFIDENCE)).toBe(true);
	});

	it('gives every letter a share of belief, and the shares add up to 1', () => {
		fc.assert(
			fc.property(
				fc.array(fc.double({ min: -3, max: 3, noNaN: true }), {
					minLength: FEATURE_NAMES.length,
					maxLength: FEATURE_NAMES.length
				}),
				(features) => {
					const scores = letterScores(features);
					expect(scores).toHaveLength(24);
					expect(scores.reduce((sum, s) => sum + s.p, 0)).toBeCloseTo(1, 9);
					for (let i = 1; i < scores.length; i++)
						expect(scores[i].p).toBeLessThanOrEqual(scores[i - 1].p);
				}
			)
		);
	});
});

const spec = fc.record({
	fingers: fc.tuple(
		fc.constantFrom(...CURLS),
		fc.constantFrom(...CURLS),
		fc.constantFrom(...CURLS),
		fc.constantFrom(...CURLS)
	),
	thumb: fc.constantFrom(...THUMBS),
	lean: fc.tuple(
		fc.double({ min: -15, max: 0, noNaN: true }),
		fc.double({ min: -6, max: 6, noNaN: true }),
		fc.double({ min: -6, max: 12, noNaN: true }),
		fc.double({ min: 0, max: 18, noNaN: true })
	)
});
const turn = fc.double({ min: -Math.PI, max: Math.PI, noNaN: true });
const move = fc.record({
	scale: fc.double({ min: 0.2, max: 6, noNaN: true }),
	dx: fc.double({ min: -500, max: 500, noNaN: true }),
	dy: fc.double({ min: -500, max: 500, noNaN: true }),
	dz: fc.double({ min: -500, max: 500, noNaN: true }),
	mirror: fc.boolean(),
	rx: turn,
	ry: turn,
	rz: turn
});
type Move = {
	scale: number;
	dx: number;
	dy: number;
	dz: number;
	mirror: boolean;
	rx: number;
	ry: number;
	rz: number;
};

/** The same hand somewhere else: bigger or smaller, moved, turned, or as its mirror image. */
function moved(points: Vec3[], m: Move, turned: boolean): Vec3[] {
	return points.map((q) => {
		let x = q.x * (m.mirror ? -1 : 1);
		let { y, z } = q;
		if (turned) {
			[x, y] = [x * Math.cos(m.rz) - y * Math.sin(m.rz), x * Math.sin(m.rz) + y * Math.cos(m.rz)];
			[y, z] = [y * Math.cos(m.rx) - z * Math.sin(m.rx), y * Math.sin(m.rx) + z * Math.cos(m.rx)];
			[x, z] = [x * Math.cos(m.ry) + z * Math.sin(m.ry), -x * Math.sin(m.ry) + z * Math.cos(m.ry)];
		}
		return { x: x * m.scale + m.dx, y: y * m.scale + m.dy, z: z * m.scale + m.dz };
	});
}

describe('readHand: properties', () => {
	it('counts the same fingers wherever the hand is, however it is turned, and for either hand', () => {
		fc.assert(
			fc.property(spec, move, (s, m) => {
				const here = makeHand(s as HandSpec);
				const a = readHand(here) as HandShape;
				const b = readHand(moved(here, m, true)) as HandShape;
				expect(b.fingers).toEqual(a.fingers);
				expect(b.thumbOut).toBe(a.thumbOut);
				expect(b.count).toBe(a.count);
				expect(b.number).toBe(a.number);
				expect(b.extra).toBe(a.extra);
			})
		);
	});

	it('keeps the count from 0 to 5 and the number from 0 to 9', () => {
		fc.assert(
			fc.property(spec, (s) => {
				const shape = read(s as HandSpec);
				expect(shape.count).toBeGreaterThanOrEqual(0);
				expect(shape.count).toBeLessThanOrEqual(5);
				expect(shape.number).toBeGreaterThanOrEqual(0);
				expect(shape.number).toBeLessThanOrEqual(9);
				if (shape.number !== shape.count) expect([7, 8, 9]).toContain(shape.number);
			})
		);
	});

	it('measures a hand the same at any size and place, and as its mirror image', () => {
		fc.assert(
			fc.property(spec, move, (s, m) => {
				const here = makeHand(s as HandSpec);
				const a = letterFeatures(here) as number[];
				const b = letterFeatures(moved(here, m, false)) as number[];
				a.forEach((v, i) => expect(b[i]).toBeCloseTo(v, 6));
			})
		);
	});

	it('reads the same letter for a left hand as for a right hand', () => {
		for (const s of EVERY) {
			const here = makeHand(s);
			const mirror = here.map((q) => ({ x: -q.x, y: q.y, z: q.z }));
			expect(readHand(mirror)?.letter).toBe(readHand(here)?.letter);
		}
	});
});

describe('shapeKey and totalNumber', () => {
	const shape = (number: number, count = Math.min(number, 5), letter: string | null = null) =>
		({
			letter,
			confidence: 1,
			number,
			count,
			extra: null,
			fingers: [],
			thumbOut: false
		}) as HandShape;

	it('gives one key to one reading', () => {
		expect(shapeKey(null)).toBe('');
		expect(shapeKey(undefined)).toBe('');
		expect(shapeKey(shape(2, 2, 'V'))).toBe('V|2|');
		expect(shapeKey({ ...shape(2), extra: 'Rock' })).toBe('|2|Rock');
		expect(shapeKey(shape(2, 2, 'V'))).not.toBe(shapeKey(shape(2, 2, 'U')));
	});

	it('has no number with no hand', () => {
		expect(totalNumber([])).toBeNull();
		expect(totalNumber([null, undefined])).toBeNull();
	});

	it('takes one hand at its own number, so an ASL 8 is 8', () => {
		expect(totalNumber([shape(8, 3)])).toBe(8);
		expect(totalNumber([null, shape(4)])).toBe(4);
	});

	it('adds the raised fingers of two hands', () => {
		expect(totalNumber([shape(5), shape(5)])).toBe(10);
		expect(totalNumber([shape(5), shape(1)])).toBe(6);
		expect(totalNumber([shape(0), shape(0)])).toBe(0);
		// Two hands are counted, not read as ASL numbers.
		expect(totalNumber([shape(8, 3), shape(2)])).toBe(5);
	});

	it('gives two hands a number from 0 to 10', () => {
		fc.assert(
			fc.property(fc.integer({ min: 0, max: 5 }), fc.integer({ min: 0, max: 5 }), (a, b) => {
				expect(totalNumber([shape(a), shape(b)])).toBe(a + b);
			})
		);
	});
});
