/**
 * The two letters of the ASL alphabet that are movements. J is the I hand (little finger up)
 * drawing a hook: down, then round to the side. Z is the index finger drawing the letter: across,
 * back down on a slant, and across again.
 *
 * Feed it the fingertip each frame while the hand holds the shape. It answers once per movement.
 */
import type { HandShape } from './handshape';
import type { Trace } from './gestures';

/** Seconds of path the reader looks back over. */
export const WINDOW_SECONDS = 1.6;
/** The path is dropped when the shape has been gone this long. */
export const GAP_SECONDS = 0.3;
/** A stroke must be at least this long, in palm lengths, to count. */
export const STROKE = 0.45;

interface Sample {
	t: number;
	x: number;
	y: number;
}

type Finger = 'index' | 'little';

/** The finger that would draw, from which fingers are up. */
export function drawingFinger(shape: HandShape | null | undefined): Finger | null {
	if (!shape || shape.fingers.length < 4) return null;
	const [index, middle, ring, little] = shape.fingers.map((s) => s === 'open');
	if (middle || ring) return null;
	if (index && !little) return 'index';
	if (little && !index && !shape.thumbOut) return 'little';
	return null;
}

export class MotionReader {
	private path: Sample[] = [];
	private finger: Finger | null = null;
	private lastSeen = -Infinity;

	reset(): void {
		this.path = [];
		this.finger = null;
	}

	/** Returns 'J' or 'Z' in the frame the movement is complete, and null in every other frame. */
	update(
		t: number,
		shape: HandShape | null | undefined,
		trace: Trace | undefined
	): 'J' | 'Z' | null {
		const finger = drawingFinger(shape);
		if (!finger || !trace || !(trace.size > 0)) {
			if (t - this.lastSeen > GAP_SECONDS) this.reset();
			return null;
		}
		if (finger !== this.finger) {
			this.reset();
			this.finger = finger;
		}
		this.lastSeen = t;
		const tip = trace[finger];
		// In palm lengths, so the same movement reads the same near the camera and far from it.
		this.path.push({ t, x: tip.x / trace.size, y: tip.y / trace.size });
		this.path = this.path.filter((s) => t - s.t <= WINDOW_SECONDS);
		const found = finger === 'little' ? isHook(this.path) : isZigzag(this.path);
		if (!found) return null;
		this.path = [];
		return finger === 'little' ? 'J' : 'Z';
	}
}

/** Down by a stroke or more, then sideways from the lowest point without coming back up. */
export function isHook(path: readonly { x: number; y: number }[]): boolean {
	if (path.length < 3) return false;
	let low = 0;
	for (let i = 1; i < path.length; i++) if (path[i].y < path[low].y) low = i;
	let top = 0;
	for (let i = 1; i <= low; i++) if (path[i].y > path[top].y) top = i;
	const end = path[path.length - 1];
	const drop = path[top].y - path[low].y;
	const drift = Math.abs(path[low].x - path[top].x);
	const hook = Math.abs(end.x - path[low].x);
	const rise = end.y - path[low].y;
	return drop >= STROKE * 1.4 && drift <= drop * 0.7 && hook >= STROKE * 0.7 && rise <= drop * 0.8;
}

/**
 * Three strokes: across, back the other way while going down, across again the first way.
 * The path is cut where it turns round sideways.
 */
export function isZigzag(path: readonly { x: number; y: number }[]): boolean {
	if (path.length < 4) return false;
	const turns = [path[0]];
	let direction = 0;
	let extreme = path[0];
	for (const point of path) {
		if (direction === 0) {
			if (Math.abs(point.x - extreme.x) >= STROKE * 0.4) {
				direction = Math.sign(point.x - extreme.x);
				extreme = point;
			}
		} else if ((point.x - extreme.x) * direction > 0) {
			extreme = point;
		} else if ((extreme.x - point.x) * direction >= STROKE * 0.4) {
			turns.push(extreme);
			direction = -direction;
			extreme = point;
		}
	}
	turns.push(extreme);
	if (turns.length < 4) return false;
	const [a, b, c, d] = turns.slice(-4);
	const first = b.x - a.x;
	const second = c.x - b.x;
	const third = d.x - c.x;
	return (
		Math.abs(first) >= STROKE &&
		Math.abs(second) >= STROKE &&
		Math.abs(third) >= STROKE &&
		first * second < 0 &&
		second * third < 0 &&
		// The slant goes down, and the two bars are flatter than they are long.
		b.y - c.y >= STROKE * 0.6 &&
		Math.abs(b.y - a.y) <= Math.abs(first) * 0.6 &&
		Math.abs(d.y - c.y) <= Math.abs(third) * 0.6
	);
}
