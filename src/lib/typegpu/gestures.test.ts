import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import {
	GESTURES,
	HandStabilizer,
	assignRoles,
	isGesture,
	videoToScreen,
	type RawHand
} from './gestures';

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

describe('HandStabilizer', () => {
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
