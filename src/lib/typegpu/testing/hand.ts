/**
 * A made-up hand for the tests: 21 landmarks from a few numbers, in the layout MediaPipe uses.
 * It is flat on the picture with the fingers up, the palm to the camera, and about 100 units tall.
 */
import type { Vec3 } from '../handshape';

export type Curl = 'open' | 'curved' | 'closed' | 'hook';
export type ThumbPose = 'out' | 'tucked' | 'side' | 0 | 1 | 2 | 3;

export interface HandSpec {
	/** Index, middle, ring, little finger. */
	fingers: [Curl, Curl, Curl, Curl];
	/** A pose, or the number of the finger whose tip the thumb touches. */
	thumb: ThumbPose;
	/** Degrees each finger leans away from straight up, toward the little-finger side. */
	lean?: [number, number, number, number];
}

/** Bend at the knuckle and at the two outer joints, in degrees. */
const BENDS: Record<Curl, [number, number, number]> = {
	open: [0, 4, 4],
	curved: [20, 40, 30],
	closed: [75, 95, 60],
	hook: [5, 75, 55]
};
const KNUCKLES: [number, number][] = [
	[-30, 95],
	[-5, 100],
	[20, 93],
	[42, 80]
];
const LENGTHS = [1, 1.1, 1, 0.8];
const BONES = [45, 28, 22];
const rad = (deg: number) => (deg * Math.PI) / 180;

/** The landmarks, in picture units: y grows downward and a smaller z is nearer the camera. */
export function makeHand(spec: HandSpec): Vec3[] {
	const p: Vec3[] = Array.from({ length: 21 }, () => ({ x: 0, y: 0, z: 0 }));
	spec.fingers.forEach((curl, f) => {
		const lean = rad(spec.lean?.[f] ?? 0);
		let at: Vec3 = { x: KNUCKLES[f][0], y: KNUCKLES[f][1], z: 0 };
		let bend = 0;
		p[5 + f * 4] = at;
		BENDS[curl].forEach((step, j) => {
			bend += rad(step);
			const length = BONES[j] * LENGTHS[f];
			// A finger bends forward, out of the palm, which is toward the camera here.
			at = {
				x: at.x + Math.sin(lean) * Math.cos(bend) * length,
				y: at.y + Math.cos(lean) * Math.cos(bend) * length,
				z: at.z - Math.sin(bend) * length
			};
			p[6 + f * 4 + j] = at;
		});
	});
	const base: Vec3 = { x: -28, y: 25, z: -4 };
	const tip: Vec3 =
		spec.thumb === 'out'
			? { x: -105, y: 70, z: -6 }
			: spec.thumb === 'tucked'
				? { x: 12, y: 62, z: -24 }
				: spec.thumb === 'side'
					? { x: -44, y: 96, z: -10 }
					: p[8 + spec.thumb * 4];
	for (let j = 0; j < 4; j++) {
		const k = j / 3;
		p[1 + j] = {
			x: base.x + (tip.x - base.x) * k,
			y: base.y + (tip.y - base.y) * k,
			z: base.z + (tip.z - base.z) * k
		};
	}
	// To the picture: y down.
	return p.map((q) => ({ x: q.x, y: -q.y, z: q.z }));
}
