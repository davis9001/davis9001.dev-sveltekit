/**
 * Reads the shape of a hand from MediaPipe's 21 landmarks: which fingers are up, the number the
 * hand shows, the letter of the ASL fingerspelling alphabet it shows, and a few other signs.
 * No camera and no network here: points in, names out, so every rule runs on a made-up hand.
 *
 * Fingers and numbers come from rules you can read below. Letters come from a small linear model
 * (`letterModel.ts`) over the measurements in `letterFeatures`, because the fist letters (A, E, M,
 * N, S, T) differ by where the thumb sits, and no short rule holds for all of them.
 *
 * Landmarks: 0 wrist; 1-4 thumb; 5-8 index; 9-12 middle; 13-16 ring; 17-20 little finger. Each
 * finger runs from its knuckle to its tip.
 *
 * The points must be MediaPipe's image landmarks in units that are square: x times the image
 * width, y times the image height, z times the image width. y grows downward, as in the picture.
 * Distances are measured against the palm, so the size of the hand does not matter, and the
 * measurements ignore left and right, so both hands and a mirrored picture read the same.
 */
import { LETTER_MODEL } from './letterModel';

export interface Vec3 {
	x: number;
	y: number;
	z: number;
}

export type FingerState = 'open' | 'curved' | 'closed';
export type Extra = 'Rock' | 'Spock' | 'ILY' | 'OK' | 'Call';

export interface HandShape {
	/** A to Y without J and Z, which are movements (see `motionSigns.ts`). Null when unsure. */
	letter: string | null;
	/** 0..1, how sure the letter is. */
	confidence: number;
	/** 0 to 9: raised fingers, or the ASL 7, 8 or 9 where the thumb touches a fingertip. */
	number: number;
	/** Raised fingers, thumb included, 0 to 5. */
	count: number;
	extra: Extra | null;
	/** Index, middle, ring, little finger. */
	fingers: FingerState[];
	thumbOut: boolean;
}

/** A finger bent less than this at its two outer joints, in degrees, is open. */
export const OPEN_BEND = 45;
/** Bent more than this, it is closed. Between the two it is curved, as in a C. */
export const CLOSED_BEND = 95;
/** A fingertip this near the thumb tip, in palm lengths, touches it. */
export const TOUCH = 0.36;
/** A letter needs at least this share of the model's belief. */
export const MIN_CONFIDENCE = 0.5;

const sub = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a: Vec3, b: Vec3): Vec3 => ({
	x: a.y * b.z - a.z * b.y,
	y: a.z * b.x - a.x * b.z,
	z: a.x * b.y - a.y * b.x
});
const len = (a: Vec3) => Math.sqrt(dot(a, a));
const dist = (a: Vec3, b: Vec3) => len(sub(a, b));
const unit = (a: Vec3): Vec3 => {
	const l = len(a) || 1;
	return { x: a.x / l, y: a.y / l, z: a.z / l };
};
const angle = (a: Vec3, b: Vec3) =>
	(Math.acos(Math.min(1, Math.max(-1, dot(unit(a), unit(b))))) * 180) / Math.PI;

/** The hand's own axes, and its size. */
interface Frame {
	palm: number;
	width: number;
	/** Wrist to the middle knuckle. */
	up: Vec3;
	/** Index knuckle to the little finger's knuckle. */
	side: Vec3;
	/** Out of the palm, the way the fingers curl. */
	normal: Vec3;
}

function frameOf(p: readonly Vec3[]): Frame | null {
	if (p.length < 21) return null;
	const palm = dist(p[9], p[0]);
	const width = dist(p[17], p[5]);
	if (!(palm > 0) || !(width > 0)) return null;
	const up = unit(sub(p[9], p[0]));
	const side = unit(sub(p[17], p[5]));
	const n = unit(cross(side, up));
	// Fingers and the thumb can only leave the plane of the palm on its inner side. That tells the
	// palm from the back of the hand with no need to know whether it is a left or a right hand.
	let lean = dot(sub(p[4], p[5]), n);
	for (let f = 0; f < 4; f++) lean += dot(sub(p[8 + f * 4], p[5 + f * 4]), n);
	const normal = lean < 0 ? { x: -n.x, y: -n.y, z: -n.z } : n;
	return { palm, width, up, side, normal };
}

/** How much each of the four fingers bends at its two outer joints, in degrees. */
function bends(p: readonly Vec3[]): number[] {
	return [0, 1, 2, 3].map((f) => {
		const k = 5 + f * 4;
		const a = sub(p[k + 1], p[k]);
		const b = sub(p[k + 2], p[k + 1]);
		const c = sub(p[k + 3], p[k + 2]);
		return angle(a, b) + angle(b, c);
	});
}

/** The measurements the letter model reads, in the order of `FEATURE_NAMES`. */
export function letterFeatures(p: readonly Vec3[]): number[] | null {
	const frame = frameOf(p);
	if (!frame) return null;
	const { palm, width, up, side, normal } = frame;
	const out: number[] = [];
	const bend = bends(p);
	for (let f = 0; f < 4; f++) {
		const k = 5 + f * 4;
		const reach = sub(p[k + 3], p[k]);
		out.push(
			bend[f] / 180,
			angle(up, sub(p[k + 1], p[k])) / 90,
			dot(reach, normal) / palm,
			dot(reach, up) / palm
		);
	}
	const tip = p[4];
	const fromIndex = sub(tip, p[5]);
	const thumb = sub(tip, p[2]);
	out.push(
		dot(fromIndex, side) / width,
		dot(fromIndex, up) / palm,
		dot(fromIndex, normal) / palm,
		angle(thumb, up) / 90,
		angle(sub(p[3], p[2]), sub(tip, p[3])) / 90
	);
	for (const k of [8, 12, 16, 20, 6, 10, 14, 18, 5, 9, 13, 17]) out.push(dist(tip, p[k]) / palm);
	const dir = [0, 1, 2, 3].map((f) => sub(p[8 + f * 4], p[5 + f * 4]));
	out.push(
		angle(dir[0], dir[1]) / 45,
		angle(dir[1], dir[2]) / 45,
		angle(dir[2], dir[3]) / 45,
		dot(sub(p[8], p[12]), side) / width,
		dist(p[8], p[12]) / palm
	);
	// Where the hand and the index finger point in the picture. G and Q, K and P, H and U are the
	// same shape turned another way. The sideways parts are taken without their sign.
	const index = unit(dir[0]);
	out.push(
		-up.y,
		Math.abs(up.x),
		up.z,
		-index.y,
		Math.abs(index.x),
		index.z,
		-normal.y,
		Math.abs(normal.x),
		normal.z
	);
	return out;
}

export const FEATURE_NAMES: readonly string[] = [
	...['index', 'middle', 'ring', 'little'].flatMap((f) => [
		`${f} bend`,
		`${f} knuckle`,
		`${f} tip forward`,
		`${f} tip up`
	]),
	...['across', 'up', 'forward', 'angle', 'bend'].map((n) => `thumb ${n}`),
	...['index tip', 'middle tip', 'ring tip', 'little tip'].map((n) => `thumb to ${n}`),
	...['index', 'middle', 'ring', 'little'].map((n) => `thumb to ${n} joint`),
	...['index', 'middle', 'ring', 'little'].map((n) => `thumb to ${n} knuckle`),
	'spread index-middle',
	'spread middle-ring',
	'spread ring-little',
	'index over middle',
	'index tip to middle tip',
	...['hand', 'index', 'palm'].flatMap((n) => [`${n} up`, `${n} sideways`, `${n} away`])
];

/** The model's belief in each letter, most likely first. */
export function letterScores(features: readonly number[]): { letter: string; p: number }[] {
	const { letters, mean, scale, weights, bias } = LETTER_MODEL;
	const x = features.map((v, i) => (v - mean[i]) / scale[i]);
	const raw = letters.map((_, c) => {
		let sum = bias[c];
		const w = weights[c];
		for (let i = 0; i < x.length; i++) sum += w[i] * x[i];
		return sum;
	});
	const top = Math.max(...raw);
	const e = raw.map((v) => Math.exp(v - top));
	const total = e.reduce((a, b) => a + b, 0);
	return letters.map((letter, c) => ({ letter, p: e[c] / total })).sort((a, b) => b.p - a.p);
}

/** Reads a hand. Returns null when there are not 21 points or the hand has no size. */
export function readHand(p: readonly Vec3[]): HandShape | null {
	const frame = frameOf(p);
	if (!frame) return null;
	const { palm, width, side } = frame;

	const fingers = bends(p).map(
		(b): FingerState => (b < OPEN_BEND ? 'open' : b > CLOSED_BEND ? 'closed' : 'curved')
	);
	const [index, middle, ring, little] = fingers.map((s) => s === 'open');

	const tip = p[4];
	// The thumb is out when its tip is past the index side of the hand and clear of the fingers.
	const across = dot(sub(tip, p[5]), side) / width;
	const gap = Math.min(...[5, 6, 9, 10, 13, 14].map((k) => dist(tip, p[k]))) / palm;
	const thumbOut = across < -0.55 && gap > 0.62;
	const touch = [8, 12, 16, 20].map((k) => dist(tip, p[k]) / palm < TOUCH);

	const count = fingers.filter((s) => s === 'open').length + (thumbOut ? 1 : 0);
	let number = count;
	let extra: Extra | null = null;
	// The thumb on one fingertip with the other three fingers up: the ASL 9, 8 and 7. The ASL 6
	// (thumb on the little finger) is left as a 3, because that is how most people show three.
	if (touch[0] && !index && middle && ring && little) {
		number = 9;
		extra = 'OK';
	} else if (touch[1] && !middle && index && ring && little) number = 8;
	else if (touch[2] && !ring && index && middle && little) number = 7;
	else if (index && little && !middle && !ring) extra = thumbOut ? 'ILY' : 'Rock';
	else if (little && thumbOut && !index && !middle && !ring) extra = 'Call';
	else if (index && middle && ring && little) {
		// A gap between the middle and ring fingers, with the fingers on each side held together.
		const dir = [0, 1, 2, 3].map((f) => sub(p[8 + f * 4], p[5 + f * 4]));
		if (angle(dir[1], dir[2]) > 20 && angle(dir[0], dir[1]) < 12 && angle(dir[2], dir[3]) < 12)
			extra = 'Spock';
	}

	const best = letterScores(letterFeatures(p) as number[])[0];
	// All five fingers out is no letter. The model has only seen letters and would call it a B.
	const sure = best.p >= MIN_CONFIDENCE && count < 5;
	return {
		letter: sure ? best.letter : null,
		confidence: best.p,
		number,
		count,
		extra,
		fingers,
		thumbOut
	};
}

/** One key for a shape, to tell whether two frames show the same thing. */
export const shapeKey = (s: HandShape | null | undefined) =>
	s ? `${s.letter ?? ''}|${s.number}|${s.extra ?? ''}` : '';

/**
 * The number two hands show together. One hand: its own number, which may be an ASL 7 to 9.
 * Two hands: the raised fingers of both, 0 to 10.
 */
export function totalNumber(shapes: readonly (HandShape | null | undefined)[]): number | null {
	const seen = shapes.filter((s): s is HandShape => !!s);
	if (seen.length === 0) return null;
	if (seen.length === 1) return seen[0].number;
	return seen.reduce((sum, s) => sum + s.count, 0);
}
