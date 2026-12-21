/**
 * The conductor. Pinch, and hold the pinch, over the name of a dial. The dial is yours until you
 * let go: raise your hand to turn it up, lower your hand to turn it down. Both hands can hold a
 * dial at the same time. Eight dials stand side by side across the stage, like the seats of an
 * orchestra: the four sections first, then the four things a composer decides.
 *
 *   drums bass keys strings    how loud each section plays; at zero it is out of the piece
 *   tempo                      the speed
 *   volume                     the whole band
 *   key                        up and down by semitones, from the key the piece starts in
 *   mood                       steps the piece along its scales: minor, Dorian, major, Lydian
 *
 * A dial keeps its value when the hand lets go. A quick pinch is still a pluck: the dial only
 * takes the hand after `GRAB_HOLD` seconds without a big move.
 */
import type { Role } from './gestures';

export const DIALS = [
	'drums',
	'bass',
	'keys',
	'strings',
	'tempo',
	'volume',
	'key',
	'mood'
] as const;
export type Dial = (typeof DIALS)[number];

export const DIAL_LABEL: Record<Dial, string> = {
	drums: 'Drums',
	bass: 'Bass',
	keys: 'Keys',
	strings: 'Strings',
	tempo: 'Tempo',
	volume: 'Volume',
	key: 'Key',
	mood: 'Mood'
};

/** The sections of the band, which are the first four dials. */
export const SECTIONS = ['drums', 'bass', 'keys', 'strings'] as const;
export type Section = (typeof SECTIONS)[number];

/** The speed the piece starts at, and the range of the tempo dial. */
export const BPM = 110;
export const BPM_MIN = 70;
export const BPM_MAX = 150;
/** The key can move this far, in semitones, either way. A tritone is the most that is useful. */
export const KEY_MIN = -5;
export const KEY_MAX = 6;
/** The mood dial counts in scales, up to this many either way. */
export const MOOD_RANGE = 12;
export const VOLUME_START = 0.8;
export const VOLUME_MIN = 0.1;

interface Spec {
	start: number;
	min: number;
	max: number;
	/** How much the value changes when the hand moves the whole height of the stage (2 units). */
	span: number;
}

const SPEC: Record<Dial, Spec> = {
	drums: { start: 1, min: 0, max: 1, span: 1.6 },
	bass: { start: 1, min: 0, max: 1, span: 1.6 },
	keys: { start: 1, min: 0, max: 1, span: 1.6 },
	strings: { start: 1, min: 0, max: 1, span: 1.6 },
	tempo: { start: BPM, min: BPM_MIN, max: BPM_MAX, span: 100 },
	volume: { start: VOLUME_START, min: VOLUME_MIN, max: 1, span: 1.6 },
	key: { start: 0, min: KEY_MIN, max: KEY_MAX, span: 14 },
	mood: { start: 0, min: -MOOD_RANGE, max: MOOD_RANGE, span: 8 }
};

/** Seconds a pinch must hold before it takes a dial. */
export const GRAB_HOLD = 0.5;
/** How far the hand may move during that time, in stage units (the stage is 2 across). */
export const GRAB_DRIFT = 0.25;

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/** The dial that stands at a place across the stage, x from -1 (left) to 1 (right). */
export function dialAt(x: number): Dial {
	const u = Number.isFinite(x) ? clamp((x + 1) / 2, 0, 1) : 0.5;
	return DIALS[Math.min(DIALS.length - 1, Math.floor(u * DIALS.length))];
}

/** The column of a dial across the stage, as a share of the width: 0..1. */
export const dialColumn = (dial: Dial) => DIALS.indexOf(dial) / DIALS.length;

/** Seconds a held dial survives a read in which the pinch is not seen. The camera drops frames. */
export const GRAB_GRACE = 0.25;

interface Pinch {
	since: number;
	/** The last time the pinch was seen, once it has been lost. */
	lostAt: number | null;
	x: number;
	y: number;
	grab: { dial: Dial; anchor: number; anchorY: number } | null;
}

export class Conductor {
	private raw: Record<Dial, number> = Object.fromEntries(
		DIALS.map((d) => [d, SPEC[d].start])
	) as Record<Dial, number>;
	private pinch: Record<Role, Pinch | null> = { lead: null, support: null };

	/** The value of a dial, in its own units. Key and mood are whole numbers. */
	value(dial: Dial): number {
		const v = this.raw[dial];
		return dial === 'key' || dial === 'mood' ? Math.round(v) : v;
	}

	get bpm(): number {
		return Math.round(this.raw.tempo);
	}

	get transpose(): number {
		return this.value('key');
	}

	/** How many scales the piece is moved along, 0 to 3. */
	get mood(): number {
		return ((this.value('mood') % 4) + 4) % 4;
	}

	/** The level of each section, 0..1. */
	sections(): Record<Section, number> {
		return {
			drums: this.raw.drums,
			bass: this.raw.bass,
			keys: this.raw.keys,
			strings: this.raw.strings
		};
	}

	/** Any dial is away from where the piece starts. */
	get changed(): boolean {
		return DIALS.some((d) => Math.abs(this.raw[d] - SPEC[d].start) > 1e-6);
	}

	/** Put every dial back to where the piece starts. */
	reset(): void {
		for (const d of DIALS) this.raw[d] = SPEC[d].start;
		// A hand that still holds a dial lets go of it, or the next frame would turn it up again.
		this.pinch = { lead: null, support: null };
	}

	/**
	 * One frame for one hand. `hand` is null when the hand is gone, or is not pinching.
	 * Returns the dial the hand holds now, or null.
	 */
	update(role: Role, hand: { x: number; y: number } | null, t: number): Dial | null {
		if (!hand) {
			const lost = this.pinch[role];
			// A dial that is held rides out a read or two in which the camera does not see the pinch.
			if (lost?.grab) {
				lost.lostAt ??= t;
				if (t - lost.lostAt <= GRAB_GRACE) return lost.grab.dial;
			}
			this.pinch[role] = null;
			return null;
		}
		const p = (this.pinch[role] ??= { since: t, lostAt: null, x: hand.x, y: hand.y, grab: null });
		// A pinch that came back after the grace is a new pinch: it must hold again.
		if (p.lostAt !== null && t - p.lostAt > GRAB_GRACE) {
			this.pinch[role] = null;
			return this.update(role, hand, t);
		}
		p.lostAt = null;
		if (!p.grab) {
			if (t - p.since < GRAB_HOLD - 1e-6) return null;
			if (Math.hypot(hand.x - p.x, hand.y - p.y) > GRAB_DRIFT) return null;
			const dial = dialAt(hand.x);
			p.grab = { dial, anchor: this.raw[dial], anchorY: hand.y };
			return dial;
		}
		const { dial, anchor, anchorY } = p.grab;
		const s = SPEC[dial];
		this.raw[dial] = clamp(anchor + ((hand.y - anchorY) / 2) * s.span, s.min, s.max);
		return dial;
	}
}

/** The name of a note of the key, 0 to 11 semitones above A. */
const NOTE_NAMES = ['A', 'A#', 'B', 'C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#'];
export const keyName = (transpose: number) => NOTE_NAMES[((transpose % 12) + 12) % 12];

/** A chord name that starts on a note of A's key, moved up by `transpose` semitones. */
export function transposeName(name: string, transpose: number): string {
	const m = /^([A-G]#?)(.*)$/.exec(name);
	if (!m) return name;
	const at = NOTE_NAMES.indexOf(m[1]);
	if (at < 0) return name;
	return NOTE_NAMES[(((at + transpose) % 12) + 12) % 12] + m[2];
}
