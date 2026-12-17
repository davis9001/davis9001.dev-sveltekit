import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import {
	GESTURES,
	HandStabilizer,
	PINCH_OFF,
	PINCH_ON,
	assignRoles,
	isGesture,
	keepRoles,
	pinchGap,
	videoToScreen,
	type RawHand
} from './gestures';
import type { HandShape } from './handshape';

const raw = (gesture: RawHand['gesture'], x = 0, y = 0, score = 0.9): RawHand => ({
	gesture,
	score,
	x,
	y
});

describe('isGesture', () => {
	it('knows the recogniser names and nothing else', () => {
		for (const g of GESTURES) expect(isGesture(g)).toBe(true);
		expect(isGesture('Wave')).toBe(false);
		expect(isGesture('')).toBe(false);
	});
});

describe('videoToScreen', () => {
	it('puts the centre of the image at the centre of the screen', () => {
		const p = videoToScreen(0.5, 0.5, 4 / 3, 16 / 9);
		expect(p.x).toBeCloseTo(0, 6);
		expect(p.y).toBeCloseTo(0, 6);
	});

	it('mirrors: a hand on the left of the image is on the right of the screen', () => {
		expect(videoToScreen(0.1, 0.5, 4 / 3, 4 / 3).x).toBeGreaterThan(0.5);
		expect(videoToScreen(0.9, 0.5, 4 / 3, 4 / 3).x).toBeLessThan(-0.5);
	});

	it('has y up', () => {
		expect(videoToScreen(0.5, 0.1, 4 / 3, 4 / 3).y).toBeGreaterThan(0.5);
		expect(videoToScreen(0.5, 0.9, 4 / 3, 4 / 3).y).toBeLessThan(-0.5);
	});

	it('undoes the crop of a wide screen over a narrower video', () => {
		// A 16:9 screen shows the middle 75% of a 4:3 video from top to bottom.
		const top = videoToScreen(0.5, 0.125, 4 / 3, 16 / 9);
		expect(top.y).toBeCloseTo(1, 6);
		const below = videoToScreen(0.5, 0.0, 4 / 3, 16 / 9);
		expect(below.y).toBe(1);
	});

	it('undoes the crop of a tall screen over a wider video', () => {
		const left = videoToScreen(0.125 + 0.0, 0.5, 4 / 3, 1 / 2);
		expect(left.x).toBeLessThanOrEqual(1);
		expect(left.x).toBeGreaterThan(0);
	});

	it('treats a bad aspect ratio as square', () => {
		expect(videoToScreen(0.5, 0.5, 0, NaN)).toEqual({ x: 0, y: 0 });
	});

	it('property: always inside -1..1', () => {
		fc.assert(
			fc.property(
				fc.double({ min: -2, max: 3, noNaN: true }),
				fc.double({ min: -2, max: 3, noNaN: true }),
				fc.double({ min: 0.2, max: 5, noNaN: true }),
				fc.double({ min: 0.2, max: 5, noNaN: true }),
				(u, v, va, sa) => {
					const p = videoToScreen(u, v, va, sa);
					return p.x >= -1 && p.x <= 1 && p.y >= -1 && p.y <= 1;
				}
			)
		);
	});
});

describe('assignRoles', () => {
	it('has nobody for no hands', () => {
		expect(assignRoles([])).toEqual({ lead: null, support: null });
	});

	it('makes a single hand the lead wherever it is', () => {
		const left = raw('Open_Palm', -0.8);
		expect(assignRoles([left])).toEqual({ lead: left, support: null });
	});

	it('gives the lead to the hand on the right of the screen', () => {
		const a = raw('Open_Palm', -0.5);
		const b = raw('Victory', 0.4);
		expect(assignRoles([a, b])).toEqual({ lead: b, support: a });
		expect(assignRoles([b, a])).toEqual({ lead: b, support: a });
	});

	it('keeps the two most confident hands', () => {
		const sure1 = raw('Open_Palm', -0.5, 0, 0.95);
		const sure2 = raw('Victory', 0.5, 0, 0.9);
		const unsure = raw('Thumb_Up', 0.9, 0, 0.2);
		const r = assignRoles([unsure, sure1, sure2]);
		expect(r.lead).toBe(sure2);
		expect(r.support).toBe(sure1);
	});
});

describe('keepRoles', () => {
	const at = (x: number, y = 0) => ({ x, y });
	const nobody = { lead: null, support: null };

	it('is the same as assignRoles when no hand is known', () => {
		const hands = [raw('None', -0.5), raw('None', 0.5)];
		expect(keepRoles(hands, nobody)).toEqual(assignRoles(hands));
		expect(keepRoles([], nobody)).toEqual(nobody);
		expect(keepRoles([], { lead: at(0), support: at(1) })).toEqual(nobody);
	});

	it('makes a hand that joins the second hand, on whichever side it comes in', () => {
		const first = raw('None', -0.3);
		for (const x of [-0.9, 0.9]) {
			const second = raw('None', x);
			expect(keepRoles([second, first], { lead: at(-0.3), support: null })).toEqual({
				lead: first,
				support: second
			});
		}
	});

	it('keeps the second hand the second hand when the first one leaves, and when one comes back', () => {
		const second = raw('None', -0.5);
		const known = { lead: null, support: at(-0.5) };
		expect(keepRoles([second], known)).toEqual({ lead: null, support: second });
		const back = raw('None', 0.4);
		expect(keepRoles([back, second], known)).toEqual({ lead: back, support: second });
		expect(keepRoles([second, back], known)).toEqual({ lead: back, support: second });
	});

	it('keeps one hand the first hand', () => {
		const hand = raw('None', 0.2);
		expect(keepRoles([hand], { lead: at(0.3), support: null })).toEqual({
			lead: hand,
			support: null
		});
	});

	it('follows two hands that cross over', () => {
		const a = raw('None', -0.1);
		const b = raw('None', 0.1);
		// The first hand was on the right and has moved to the left of the second.
		expect(keepRoles([a, b], { lead: at(0), support: at(0.2) })).toEqual({ lead: a, support: b });
		expect(keepRoles([a, b], { lead: at(0.2), support: at(-0.2) })).toEqual({
			lead: b,
			support: a
		});
	});

	it('gives a single hand to the nearer of two known places', () => {
		const hand = raw('None', 0.4);
		const known = { lead: at(0.5), support: at(-0.5) };
		expect(keepRoles([hand], known)).toEqual({ lead: hand, support: null });
		expect(keepRoles([raw('None', -0.4)], known).lead).toBeNull();
	});

	it('property: uses each hand once, and never leaves a seen hand without a role', () => {
		const point = fc.record({
			x: fc.double({ min: -1, max: 1, noNaN: true }),
			y: fc.double({ min: -1, max: 1, noNaN: true })
		});
		fc.assert(
			fc.property(
				fc.array(point, { maxLength: 3 }),
				fc.option(point, { nil: null }),
				fc.option(point, { nil: null }),
				(points, lead, support) => {
					const hands = points.map((p, i) => raw('None', p.x, p.y, 0.9 - i * 0.1));
					const roles = keepRoles(hands, { lead, support });
					const given = [roles.lead, roles.support].filter((h) => h !== null);
					expect(given).toHaveLength(Math.min(hands.length, 2));
					expect(new Set(given).size).toBe(given.length);
					for (const h of given) expect(hands.slice(0, 2)).toContain(h);
				}
			)
		);
	});

	it('property: two hands that move a little keep their roles', () => {
		const coord = fc.double({ min: -1, max: 1, noNaN: true });
		const nudge = fc.double({ min: -0.05, max: 0.05, noNaN: true });
		fc.assert(
			fc.property(coord, coord, coord, coord, nudge, nudge, (ax, ay, bx, by, dx, dy) => {
				fc.pre(Math.hypot(ax - bx, ay - by) > 0.3);
				const a = raw('None', ax + dx, ay + dy);
				const b = raw('None', bx - dx, by - dy);
				expect(keepRoles([b, a], { lead: at(ax, ay), support: at(bx, by) })).toEqual({
					lead: a,
					support: b
				});
			})
		);
	});
});

describe('HandStabilizer', () => {
	it('keeps the first hand the first hand when a second one comes in on its right', () => {
		const s = new HandStabilizer({ confirmFrames: 1, follow: 1 });
		s.update([raw('Open_Palm', -0.2)]);
		expect(s.indexes).toEqual({ lead: 0, support: null });
		const hands = s.update([raw('Victory', 0.7), raw('Open_Palm', -0.2)]);
		expect(hands.lead).toMatchObject({ gesture: 'Open_Palm', x: -0.2 });
		expect(hands.support).toMatchObject({ gesture: 'Victory', x: 0.7 });
		// Which of the hands it was given has each role: the page pairs the landmarks with it.
		expect(s.indexes).toEqual({ lead: 1, support: 0 });
		s.reset();
		expect(s.indexes).toEqual({ lead: null, support: null });
	});

	it('needs a gesture to hold before it counts', () => {
		const s = new HandStabilizer({ confirmFrames: 3 });
		expect(s.update([raw('Open_Palm')]).lead?.gesture).toBe('None');
		expect(s.update([raw('Open_Palm')]).lead?.gesture).toBe('None');
		expect(s.update([raw('Open_Palm')]).lead?.gesture).toBe('Open_Palm');
	});

	it('ignores a one-frame flicker', () => {
		const s = new HandStabilizer({ confirmFrames: 3 });
		for (let i = 0; i < 3; i++) s.update([raw('Open_Palm')]);
		expect(s.update([raw('Closed_Fist')]).lead?.gesture).toBe('Open_Palm');
		expect(s.update([raw('Open_Palm')]).lead?.gesture).toBe('Open_Palm');
	});

	it('switches once the new gesture holds', () => {
		const s = new HandStabilizer({ confirmFrames: 2 });
		for (let i = 0; i < 2; i++) s.update([raw('Open_Palm')]);
		s.update([raw('Victory')]);
		expect(s.update([raw('Victory')]).lead?.gesture).toBe('Victory');
	});

	it('reads a low-confidence guess as no gesture', () => {
		const s = new HandStabilizer({ confirmFrames: 1, minScore: 0.6 });
		expect(s.update([raw('Victory', 0, 0, 0.3)]).lead?.gesture).toBe('None');
	});

	it('keeps a hand through a short dropout, then lets it go', () => {
		const s = new HandStabilizer({ confirmFrames: 1, dropFrames: 2 });
		s.update([raw('Open_Palm', 0.3, 0.2)]);
		expect(s.update([]).lead?.gesture).toBe('Open_Palm');
		expect(s.update([]).lead?.gesture).toBe('Open_Palm');
		expect(s.update([]).lead).toBeNull();
		expect(s.update([]).lead).toBeNull();
	});

	it('smooths position toward where the hand is', () => {
		const s = new HandStabilizer({ confirmFrames: 1, follow: 0.5 });
		s.update([raw('Open_Palm', 0, 0)]);
		const h = s.update([raw('Open_Palm', 1, 1)]).lead;
		expect(h?.x).toBeCloseTo(0.5, 6);
		expect(h?.y).toBeCloseTo(0.5, 6);
	});

	it('tracks two hands as lead and support', () => {
		const s = new HandStabilizer({ confirmFrames: 1 });
		const h = s.update([raw('Open_Palm', -0.5), raw('Victory', 0.5)]);
		expect(h.lead?.gesture).toBe('Victory');
		expect(h.support?.gesture).toBe('Open_Palm');
	});

	it('reset forgets the hands', () => {
		const s = new HandStabilizer({ confirmFrames: 1 });
		s.update([raw('Open_Palm')]);
		s.reset();
		expect(s.update([]).lead).toBeNull();
	});

	it('uses safe defaults for odd options', () => {
		const s = new HandStabilizer({ confirmFrames: 0, follow: 5 });
		expect(s.update([raw('Open_Palm', 0.2)]).lead?.gesture).toBe('Open_Palm');
	});
});

/**
 * A hand of 21 points, wrist at the origin and the palm 100 units long. `gap` is the distance from
 * thumb tip to index tip; `middle` is how far the middle fingertip is from the wrist.
 */
function landmarks(gap: number, middle = 190, scale = 1, dx = 0, dy = 0) {
	const points = Array.from({ length: 21 }, () => ({ x: 0, y: 0 }));
	points[9] = { x: 0, y: -100 };
	points[12] = { x: 0, y: -middle };
	points[8] = { x: -30, y: -120 };
	points[4] = { x: -30 + gap, y: -120 };
	return points.map((p) => ({ x: p.x * scale + dx, y: p.y * scale + dy }));
}

describe('pinchGap', () => {
	it('is the thumb-to-index distance as a share of the palm', () => {
		expect(pinchGap(landmarks(50))).toBeCloseTo(0.5, 6);
		expect(pinchGap(landmarks(0))).toBe(0);
	});

	it('cannot measure a hand with points missing or with no size', () => {
		expect(pinchGap([])).toBeNull();
		expect(pinchGap(landmarks(10).slice(0, 20))).toBeNull();
		expect(pinchGap(Array.from({ length: 21 }, () => ({ x: 3, y: 3 })))).toBeNull();
	});

	it('does not call a fist a pinch: the middle finger must be out', () => {
		expect(pinchGap(landmarks(5, 90))).toBeNull();
		expect(pinchGap(landmarks(5, 129))).toBeNull();
		expect(pinchGap(landmarks(5, 131))).not.toBeNull();
	});

	it('does not depend on how big the hand is or where it is', () => {
		fc.assert(
			fc.property(
				fc.double({ min: 0, max: 150, noNaN: true }),
				fc.double({ min: 0.05, max: 20, noNaN: true }),
				fc.double({ min: -500, max: 500, noNaN: true }),
				fc.double({ min: -500, max: 500, noNaN: true }),
				(gap, scale, dx, dy) => {
					const a = pinchGap(landmarks(gap))!;
					const b = pinchGap(landmarks(gap, 190, scale, dx, dy))!;
					return Math.abs(a - b) < 1e-6;
				}
			)
		);
	});
});

describe('HandStabilizer: pinch', () => {
	const seen = (pinch: number | null | undefined): RawHand[] => [
		{ gesture: 'None', score: 0.9, x: 0, y: 0, pinch }
	];

	it('closes below one line and opens above another, and holds in between', () => {
		const s = new HandStabilizer();
		expect(s.update(seen(0.6)).lead?.pinch).toBe(false);
		expect(s.update(seen((PINCH_ON + PINCH_OFF) / 2)).lead?.pinch).toBe(false);
		expect(s.update(seen(PINCH_ON - 0.05)).lead?.pinch).toBe(true);
		expect(s.update(seen((PINCH_ON + PINCH_OFF) / 2)).lead?.pinch).toBe(true);
		expect(s.update(seen(PINCH_OFF + 0.05)).lead?.pinch).toBe(false);
	});

	it('opens when the gap cannot be measured', () => {
		const s = new HandStabilizer();
		s.update(seen(0.1));
		expect(s.update(seen(0.1)).lead?.pinch).toBe(true);
		expect(s.update(seen(null)).lead?.pinch).toBe(false);
		s.update(seen(0.1));
		expect(s.update(seen(undefined)).lead?.pinch).toBe(false);
	});

	it('keeps the pinch through a frame or two with no hand', () => {
		const s = new HandStabilizer();
		s.update(seen(0.1));
		expect(s.update([]).lead?.pinch).toBe(true);
	});

	it('does not flutter when the gap wobbles round one line', () => {
		fc.assert(
			fc.property(
				fc.array(fc.double({ min: PINCH_ON, max: PINCH_OFF, noNaN: true }), { maxLength: 50 }),
				fc.boolean(),
				(gaps, startClosed) => {
					const s = new HandStabilizer();
					const first = s.update(seen(startClosed ? 0 : 1)).lead!.pinch;
					return gaps.every((g) => s.update(seen(g)).lead!.pinch === first);
				}
			)
		);
	});
});

describe('HandStabilizer: the shape of the hand', () => {
	const shape = (
		letter: string | null,
		number: number,
		extra: HandShape['extra'] = null
	): HandShape => ({
		letter,
		confidence: 0.9,
		number,
		count: Math.min(number, 5),
		extra,
		fingers: ['open', 'closed', 'closed', 'closed'],
		thumbOut: false
	});
	const seen = (s: HandShape | null): RawHand[] => [{ ...raw('None'), shape: s }];

	it('takes a letter, a number and a sign only after they hold for a few frames', () => {
		const s = new HandStabilizer({ confirmFrames: 3 });
		const first = s.update(seen(shape('V', 2, 'Rock'))).lead?.shape;
		expect(first).toMatchObject({ letter: null, number: 0, extra: null });
		s.update(seen(shape('V', 2, 'Rock')));
		expect(s.update(seen(shape('V', 2, 'Rock'))).lead?.shape).toMatchObject({
			letter: 'V',
			number: 2,
			count: 2,
			extra: 'Rock'
		});
	});

	it('gives a new hand the fingers it shows at once, so it is not a fist for its first frames', () => {
		const s = new HandStabilizer({ confirmFrames: 3 });
		expect(s.update(seen(shape(null, 4))).lead?.shape?.count).toBe(4);
		// After that, the count holds like the rest of the reading.
		expect(s.update(seen(shape(null, 0))).lead?.shape?.count).toBe(4);
		s.update(seen(shape(null, 0)));
		expect(s.update(seen(shape(null, 0))).lead?.shape?.count).toBe(0);
	});

	it('starts a hand that could not be read at no fingers, until it can be', () => {
		const s = new HandStabilizer({ confirmFrames: 2 });
		expect(s.update(seen(null)).lead?.shape).toBeNull();
		expect(s.update(seen(shape(null, 3))).lead?.shape?.count).toBe(0);
		expect(s.update(seen(shape(null, 3))).lead?.shape?.count).toBe(3);
	});

	it('holds each part of the reading on its own', () => {
		const s = new HandStabilizer({ confirmFrames: 2 });
		s.update(seen(shape('V', 2)));
		s.update(seen(shape('V', 2)));
		// The letter flickers. The number does not.
		expect(s.update(seen(shape('U', 2))).lead?.shape).toMatchObject({ letter: 'V', number: 2 });
		expect(s.update(seen(shape('V', 2))).lead?.shape).toMatchObject({ letter: 'V', number: 2 });
		s.update(seen(shape('V', 3)));
		expect(s.update(seen(shape('V', 3))).lead?.shape).toMatchObject({ letter: 'V', number: 3 });
	});

	it('passes on the fingers as they are in this frame', () => {
		const s = new HandStabilizer({ confirmFrames: 3 });
		const out = s.update(seen(shape('D', 1))).lead?.shape;
		expect(out?.fingers).toEqual(['open', 'closed', 'closed', 'closed']);
		expect(out?.confidence).toBe(0.9);
	});

	it('has no shape for a hand that could not be read', () => {
		const s = new HandStabilizer({ confirmFrames: 1 });
		expect(s.update(seen(shape('A', 0))).lead?.shape?.letter).toBe('A');
		expect(s.update(seen(null)).lead?.shape).toBeNull();
		expect(s.update([raw('None')]).lead?.shape).toBeNull();
	});

	it('keeps the last shape and fingertips while a hand is out of view for a moment', () => {
		const s = new HandStabilizer({ confirmFrames: 1, dropFrames: 2 });
		const trace = { index: { x: 1, y: 2 }, little: { x: 3, y: 4 }, size: 0.5 };
		expect(s.update([{ ...raw('None'), shape: shape('L', 2), trace }]).lead?.trace).toEqual(trace);
		const gone = s.update([]).lead;
		expect(gone?.shape?.letter).toBe('L');
		expect(gone?.trace).toEqual(trace);
	});
});
