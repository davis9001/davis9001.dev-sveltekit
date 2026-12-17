/**
 * Hand input, before it becomes music: gesture names, mapping the camera image onto the screen,
 * deciding which hand is which, and steadying the noisy per-frame guesses of the recogniser.
 */
import type { Extra, HandShape } from './handshape';

/** The names MediaPipe's gesture recogniser reports. */
export const GESTURES = [
	'None',
	'Closed_Fist',
	'Open_Palm',
	'Pointing_Up',
	'Thumb_Down',
	'Thumb_Up',
	'Victory',
	'ILoveYou'
] as const;
export type GestureName = (typeof GESTURES)[number];

export function isGesture(name: string): name is GestureName {
	return (GESTURES as readonly string[]).includes(name);
}

/** Plain words for the HUD. */
export const GESTURE_LABEL: Record<GestureName, string> = {
	None: 'no gesture',
	Closed_Fist: 'fist',
	Open_Palm: 'open palm',
	Pointing_Up: 'pointing up',
	Thumb_Down: 'thumb down',
	Thumb_Up: 'thumb up',
	Victory: 'victory',
	ILoveYou: 'I love you'
};

/** One hand as the recogniser saw it in one frame. x and y are -1..1, y up, x already mirrored. */
export interface RawHand {
	gesture: GestureName;
	score: number;
	x: number;
	y: number;
	/** `pinchGap` of this hand, or null when it could not be measured. */
	pinch?: number | null;
	/** What `readHand` made of the landmarks: letter, number and other signs. */
	shape?: HandShape | null;
	trace?: Trace;
}

/**
 * Where two fingertips are, for the letters that are movements (J and Z). In units that are square
 * (x of the screen times its aspect), y up. `size` is the length of the palm in the same units.
 */
export interface Trace {
	index: { x: number; y: number };
	little: { x: number; y: number };
	size: number;
}

/** One hand after steadying. */
export interface Hand {
	gesture: GestureName;
	x: number;
	y: number;
	/** Thumb and index finger are touching. */
	pinch?: boolean;
	/** The steadied reading of the hand's shape. Its letter, number and sign each hold still. */
	shape?: HandShape | null;
	trace?: Trace;
}

export type Role = 'lead' | 'support';
export interface Hands {
	lead: Hand | null;
	support: Hand | null;
}

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/**
 * Maps a point of the camera image (u, v in 0..1, origin top left) to the field the particles live in:
 * -1..1 on both axes, y up, mirrored so it moves like a mirror. The camera image is shown cropped to
 * fill the canvas, so the crop is undone here. Points outside the crop land on the edge.
 */
export function videoToScreen(
	u: number,
	v: number,
	videoAspect: number,
	screenAspect: number
): { x: number; y: number } {
	const va = videoAspect > 0 ? videoAspect : 1;
	const sa = screenAspect > 0 ? screenAspect : 1;
	let fu = 1;
	let fv = 1;
	if (va > sa) fu = sa / va;
	else fv = va / sa;
	const uu = (u - (1 - fu) / 2) / fu;
	const vv = (v - (1 - fv) / 2) / fv;
	return { x: clamp((1 - uu) * 2 - 1, -1, 1), y: clamp(1 - vv * 2, -1, 1) };
}

/** The gap closes below this, as a share of the palm's length. */
export const PINCH_ON = 0.3;
/** And opens again above this. The space between the two stops a flutter at the edge. */
export const PINCH_OFF = 0.45;

/**
 * How far apart the tips of the thumb and the index finger are, as a share of the palm's length
 * (wrist to the middle knuckle), from MediaPipe's 21 landmarks. Small means pinched.
 * Returns null when the hand cannot be measured, or when the middle finger is curled: a fist also
 * brings the thumb to the index finger, and a fist is not a pinch.
 * The points must be in a space with square units (pixels, not 0..1 of a non-square image).
 */
export function pinchGap(points: readonly { x: number; y: number }[]): number | null {
	if (points.length < 21) return null;
	const dist = (a: number, b: number) =>
		Math.hypot(points[a].x - points[b].x, points[a].y - points[b].y);
	const palm = dist(0, 9);
	if (!(palm > 0)) return null;
	if (dist(0, 12) < palm * 1.3) return null;
	return dist(4, 8) / palm;
}

/**
 * Roles for hands that come into view together: the one on the right of the screen is the first
 * hand (`lead`, the higher voice) and the one on the left is the second (`support`, the lower
 * voice). A single hand leads.
 */
export function assignRoles(raw: readonly RawHand[]): {
	lead: RawHand | null;
	support: RawHand | null;
} {
	if (raw.length === 0) return { lead: null, support: null };
	const best = [...raw].sort((a, b) => b.score - a.score).slice(0, 2);
	if (best.length === 1) return { lead: best[0], support: null };
	const [left, right] = best[0].x <= best[1].x ? [best[0], best[1]] : [best[1], best[0]];
	return { lead: right, support: left };
}

/**
 * The same, but a hand that is in view keeps its role: `known` is where the hand of each role was
 * last. So the first hand to come into view leads for as long as it stays, and a hand that joins
 * it is the second hand, on whichever side it comes in. Only two hands that come into view in the
 * same frame are told apart by their side.
 */
export function keepRoles(
	raw: readonly RawHand[],
	known: Record<Role, { x: number; y: number } | null>
): { lead: RawHand | null; support: RawHand | null } {
	const best = [...raw].sort((a, b) => b.score - a.score).slice(0, 2);
	const { lead, support } = known;
	if (best.length === 0 || (!lead && !support)) return assignRoles(best);
	const far = (hand: RawHand, at: { x: number; y: number }) =>
		Math.hypot(hand.x - at.x, hand.y - at.y);
	const [a, b] = best;
	if (lead && support) {
		if (!b)
			return far(a, lead) <= far(a, support)
				? { lead: a, support: null }
				: { lead: null, support: a };
		const straight = far(a, lead) + far(b, support) <= far(b, lead) + far(a, support);
		return straight ? { lead: a, support: b } : { lead: b, support: a };
	}
	const at = (lead ?? support) as { x: number; y: number };
	const [same, other] = !b || far(a, at) <= far(b, at) ? [a, b ?? null] : [b, a];
	return lead ? { lead: same, support: other } : { lead: other, support: same };
}

/** Holds a value until a new one has been seen a few frames in a row. */
class Steady<T> {
	private candidate: T;
	private count = 0;
	constructor(
		public value: T,
		private readonly frames: number
	) {
		this.candidate = value;
	}
	push(seen: T): T {
		if (seen === this.candidate) this.count++;
		else {
			this.candidate = seen;
			this.count = 1;
		}
		if (this.count >= this.frames) this.value = seen;
		return this.value;
	}
}

interface Slot {
	letter: Steady<string | null>;
	number: Steady<number>;
	fingers: Steady<number>;
	extra: Steady<Extra | null>;
	shape: HandShape | null;
	trace?: Trace;
	gesture: GestureName;
	candidate: GestureName;
	count: number;
	missing: number;
	x: number;
	y: number;
	pinch: boolean;
}

export interface StabilizerOptions {
	/** Frames a new gesture must hold before it counts. */
	confirmFrames?: number;
	/** Frames a hand may vanish before it is gone. */
	dropFrames?: number;
	/** Recogniser confidence below this reads as "no gesture". */
	minScore?: number;
	/** 0..1, how much of the new position to take each frame. */
	follow?: number;
}

/** Turns jumpy per-frame guesses into gestures that hold still long enough to act on. */
export class HandStabilizer {
	private slots: Record<Role, Slot | null> = { lead: null, support: null };
	private readonly confirmFrames: number;
	private readonly dropFrames: number;
	private readonly minScore: number;
	private readonly follow: number;

	constructor(options: StabilizerOptions = {}) {
		this.confirmFrames = Math.max(1, options.confirmFrames ?? 3);
		this.dropFrames = Math.max(0, options.dropFrames ?? 5);
		this.minScore = options.minScore ?? 0.5;
		this.follow = clamp(options.follow ?? 0.55, 0.01, 1);
	}

	/** Which of the hands last given to `update` has each role: its place in that list, or null. */
	indexes: Record<Role, number | null> = { lead: null, support: null };

	reset(): void {
		this.slots = { lead: null, support: null };
		this.indexes = { lead: null, support: null };
	}

	update(raw: readonly RawHand[]): Hands {
		const roles = keepRoles(raw, this.slots);
		const indexOf = (hand: RawHand | null) => (hand ? raw.indexOf(hand) : null);
		this.indexes = { lead: indexOf(roles.lead), support: indexOf(roles.support) };
		return {
			lead: this.step('lead', roles.lead),
			support: this.step('support', roles.support)
		};
	}

	private step(role: Role, seen: RawHand | null): Hand | null {
		let slot = this.slots[role];
		if (!seen) {
			if (!slot) return null;
			slot.missing++;
			if (slot.missing > this.dropFrames) {
				this.slots[role] = null;
				return null;
			}
			return {
				gesture: slot.gesture,
				x: slot.x,
				y: slot.y,
				pinch: slot.pinch,
				shape: slot.shape,
				trace: slot.trace
			};
		}
		const guess: GestureName = seen.score >= this.minScore ? seen.gesture : 'None';
		if (!slot) {
			slot = {
				gesture: 'None',
				candidate: guess,
				count: 1,
				missing: 0,
				x: seen.x,
				y: seen.y,
				pinch: false,
				letter: new Steady<string | null>(null, this.confirmFrames),
				number: new Steady(0, this.confirmFrames),
				// A new hand starts with the fingers it shows. Zero is a fist, and a fist means something.
				fingers: new Steady(seen.shape?.count ?? 0, this.confirmFrames),
				extra: new Steady<Extra | null>(null, this.confirmFrames),
				shape: null
			};
			this.slots[role] = slot;
		} else {
			slot.missing = 0;
			slot.x += (seen.x - slot.x) * this.follow;
			slot.y += (seen.y - slot.y) * this.follow;
			if (guess === slot.candidate) slot.count++;
			else {
				slot.candidate = guess;
				slot.count = 1;
			}
		}
		if (slot.count >= this.confirmFrames) slot.gesture = slot.candidate;
		const gap = seen.pinch;
		if (gap === null || gap === undefined || gap > PINCH_OFF) slot.pinch = false;
		else if (gap < PINCH_ON) slot.pinch = true;
		const shape = seen.shape;
		slot.shape = shape
			? {
					...shape,
					letter: slot.letter.push(shape.letter),
					number: slot.number.push(shape.number),
					count: slot.fingers.push(shape.count),
					extra: slot.extra.push(shape.extra)
				}
			: null;
		slot.trace = seen.trace;
		return {
			gesture: slot.gesture,
			x: slot.x,
			y: slot.y,
			pinch: slot.pinch,
			shape: slot.shape,
			trace: slot.trace
		};
	}
}
