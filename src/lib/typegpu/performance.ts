import type { GestureName, Hands, Role } from './gestures';

/**
 * The rules of the hand instrument, with no audio and no camera in them: hands in, musical state out.
 *
 * Lead hand (right side of the screen, or the only hand)
 *   left-right = pitch, snapped to the scale   up-down = brightness
 *   open palm plays, fist is silence, pointing up arpeggiates the chord,
 *   victory = next chord, thumb up / down = octave, I-love-you = drums on / off,
 *   pinch (thumb to index finger, other fingers open) = pluck one note
 * Support hand (left side)
 *   height = volume   left-right = echo
 *   victory = next scale, thumb up / down = tempo, I-love-you = drums on / off,
 *   pointing up = record a loop (again to clear it), pinch = clap
 * Combos
 *   Drop    lead fist, then open palm        Rise   thumb up twice
 *   Prism   point, victory, open palm        Hype   I-love-you with both hands
 *   Freeze  both fists (held)                Swell  both palms open, hands apart (continuous)
 */

export interface Chord {
	name: string;
	/** Semitones above the key's root. */
	rootOffset: number;
	intervals: number[];
}

export interface Scale {
	name: string;
	/** Semitones above the root, ascending, within one octave. */
	semis: number[];
	progression: Chord[];
}

const minorTriad = [0, 3, 7];
const majorTriad = [0, 4, 7];

const MINOR_PROGRESSION: Chord[] = [
	{ name: 'Am', rootOffset: 0, intervals: minorTriad },
	{ name: 'F', rootOffset: -4, intervals: majorTriad },
	{ name: 'C', rootOffset: 3, intervals: majorTriad },
	{ name: 'G', rootOffset: -2, intervals: majorTriad }
];
const MAJOR_PROGRESSION: Chord[] = [
	{ name: 'A', rootOffset: 0, intervals: majorTriad },
	{ name: 'E', rootOffset: 7, intervals: majorTriad },
	{ name: 'F#m', rootOffset: 9, intervals: minorTriad },
	{ name: 'D', rootOffset: 5, intervals: majorTriad }
];

/** The root of every scale is A. MIDI 45 is A2. */
export const KEY_ROOT = 45;
/** The melody starts two octaves above the root. */
export const LEAD_BASE = KEY_ROOT + 24;
export const OCTAVE_MIN = -1;
export const OCTAVE_MAX = 1;
export const BPM_MIN = 70;
export const BPM_MAX = 160;

export const SCALES: readonly Scale[] = [
	{ name: 'Minor pentatonic', semis: [0, 3, 5, 7, 10], progression: MINOR_PROGRESSION },
	{ name: 'Major pentatonic', semis: [0, 2, 4, 7, 9], progression: MAJOR_PROGRESSION },
	{ name: 'Dorian', semis: [0, 2, 3, 5, 7, 9, 10], progression: MINOR_PROGRESSION },
	{ name: 'Lydian', semis: [0, 2, 4, 6, 7, 9, 11], progression: MAJOR_PROGRESSION }
];

/** Number of melody notes the width of the screen is cut into: two octaves plus the top root. */
export const MELODY_OCTAVES = 2;
export const melodySteps = (scale: Scale) => scale.semis.length * MELODY_OCTAVES + 1;

/** Semitones above the scale's root for a position across the screen, 0..1. */
export function quantizeToScale(x01: number, scale: Scale): number {
	return laneSemis(laneAt(x01, scale), scale);
}

/** The column of the screen a position 0..1 is in: 0 on the left, `melodySteps - 1` on the right. */
export function laneAt(x01: number, scale: Scale): number {
	const steps = melodySteps(scale);
	const x = Number.isFinite(x01) ? Math.min(Math.max(x01, 0), 1) : 0;
	return Math.min(steps - 1, Math.floor(x * steps));
}

const laneSemis = (lane: number, scale: Scale) => {
	const n = scale.semis.length;
	return Math.floor(lane / n) * 12 + scale.semis[lane % n];
};

/** The note of every column, left to right, MIDI. */
export function laneNotes(scale: Scale, octave: number): number[] {
	return Array.from(
		{ length: melodySteps(scale) },
		(_, lane) => LEAD_BASE + octave * 12 + laneSemis(lane, scale)
	);
}

export type ComboName = 'Drop' | 'Rise' | 'Prism' | 'Hype' | 'Freeze' | 'Swell';

export interface PerformanceEvent {
	type: 'chord' | 'scale' | 'octave' | 'tempo' | 'drums' | 'combo' | 'pluck' | 'clap' | 'loop';
	label: string;
	combo?: ComboName;
	/** For `pluck`: the note, MIDI. */
	note?: number;
}

export interface PerformanceState {
	/** A hand is in view. */
	active: boolean;
	/** The melody is sounding. */
	gate: boolean;
	arp: boolean;
	/** Melody note, MIDI. */
	note: number;
	/** Which of the `melodySteps` columns across the screen the lead is in. */
	lane: number;
	/** Chord tones, MIDI, in the octave of the key's root. */
	chord: number[];
	chordName: string;
	scaleName: string;
	octave: number;
	bpm: number;
	drums: boolean;
	/** 0..1 */
	cutoff: number;
	volume: number;
	echo: number;
	swell: number;
	freeze: boolean;
	/** 1 at a combo, fading to 0 over about a second. */
	boost: number;
	/** The colours spin for a few seconds after Prism. */
	hueSpin: boolean;
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

interface Entry {
	t: number;
	role: Role;
	gesture: GestureName;
}

const COOLDOWN = 0.8;
const HISTORY_SECONDS = 4;

export class Performance {
	private chordIndex = 0;
	private scaleIndex = 0;
	private octave = 0;
	private bpm = 110;
	private drums = false;
	private boost = 0;
	private spinUntil = -1;
	private swell = 0;
	private previous: Record<Role, GestureName> = { lead: 'None', support: 'None' };
	private pinched: Record<Role, boolean> = { lead: false, support: false };
	private lastSeen: Record<Role, Partial<Record<GestureName, number>>> = { lead: {}, support: {} };
	private history: Entry[] = [];
	private cooldown: Partial<Record<ComboName, number>> = {};
	private bothFists = false;
	private bothPalms = false;
	private lastT: number | null = null;

	get scale(): Scale {
		return SCALES[this.scaleIndex];
	}

	/** Advance to time `t` (seconds) with the hands seen now. Returns the state and what just happened. */
	update(hands: Hands, t: number): { state: PerformanceState; events: PerformanceEvent[] } {
		const events: PerformanceEvent[] = [];
		const dt = this.lastT === null ? 0 : Math.min(Math.max(t - this.lastT, 0), 0.25);
		this.lastT = t;
		this.boost *= Math.exp(-dt / 0.8);

		for (const role of ['lead', 'support'] as const) {
			const hand = hands[role];
			const now: GestureName = hand ? hand.gesture : 'None';
			const before = this.previous[role];
			if (now !== 'None') this.lastSeen[role][now] = t;
			if (now !== before) {
				this.previous[role] = now;
				if (now !== 'None') this.onEdge(role, before, now, t, events);
			}
			const pinch = !!hand?.pinch;
			if (hand && pinch && !this.pinched[role]) {
				if (role === 'lead') {
					const note = this.noteAt(hand.x);
					events.push({ type: 'pluck', label: midiName(note), note });
				} else {
					events.push({ type: 'clap', label: 'Clap' });
				}
			}
			this.pinched[role] = pinch;
		}

		const { lead, support } = hands;
		const fists =
			!!lead && !!support && lead.gesture === 'Closed_Fist' && support.gesture === 'Closed_Fist';
		if (fists && !this.bothFists) this.fire('Freeze', t, events, 0.4);
		this.bothFists = fists;

		const palms =
			!!lead && !!support && lead.gesture === 'Open_Palm' && support.gesture === 'Open_Palm';
		if (palms && !this.bothPalms) this.fire('Swell', t, events, 0.2);
		this.bothPalms = palms;
		const swellTarget = palms ? clamp01((Math.abs(lead.x - support.x) - 0.2) / 1.2) : 0;
		this.swell += (swellTarget - this.swell) * (1 - Math.exp(-dt / 0.25));

		return { state: this.snapshot(hands, t), events };
	}

	/** The melody note under a hand at `x` (-1..1), in the current scale and octave. */
	private noteAt(x: number): number {
		return LEAD_BASE + this.octave * 12 + quantizeToScale(clamp01((x + 1) / 2), this.scale);
	}

	private snapshot(hands: Hands, t: number): PerformanceState {
		const { lead, support } = hands;
		const scale = this.scale;
		const chord = scale.progression[this.chordIndex % scale.progression.length];
		const x01 = lead ? clamp01((lead.x + 1) / 2) : 0.5;
		const gesture = lead?.gesture ?? 'None';
		return {
			active: !!lead || !!support,
			gate: gesture === 'Open_Palm',
			arp: gesture === 'Pointing_Up',
			note: LEAD_BASE + this.octave * 12 + quantizeToScale(x01, scale),
			lane: laneAt(x01, scale),
			chord: chord.intervals.map((i) => KEY_ROOT + chord.rootOffset + i),
			chordName: chord.name,
			scaleName: scale.name,
			octave: this.octave,
			bpm: this.bpm,
			drums: this.drums,
			cutoff: lead ? clamp01((lead.y + 1) / 2) : 0.5,
			volume: support ? 0.15 + 0.85 * clamp01((support.y + 1) / 2) : 0.75,
			echo: support ? clamp01(((support.x + 1) / 2) * 1.6) : 0.25,
			swell: this.swell,
			freeze: this.bothFists,
			boost: this.boost,
			hueSpin: t < this.spinUntil
		};
	}

	private onEdge(
		role: Role,
		from: GestureName,
		to: GestureName,
		t: number,
		events: PerformanceEvent[]
	): void {
		this.history.push({ t, role, gesture: to });
		this.history = this.history.filter((e) => t - e.t <= HISTORY_SECONDS);
		const scale = this.scale;

		if (to === 'ILoveYou') {
			this.drums = !this.drums;
			events.push({ type: 'drums', label: this.drums ? 'Drums on' : 'Drums off' });
		}

		if (role === 'lead') {
			if (to === 'Victory') {
				this.chordIndex = (this.chordIndex + 1) % scale.progression.length;
				events.push({ type: 'chord', label: scale.progression[this.chordIndex].name });
			} else if (to === 'Thumb_Up' && this.octave < OCTAVE_MAX) {
				this.octave++;
				events.push({
					type: 'octave',
					label: `Octave ${this.octave > 0 ? '+' : ''}${this.octave}`
				});
			} else if (to === 'Thumb_Down' && this.octave > OCTAVE_MIN) {
				this.octave--;
				events.push({
					type: 'octave',
					label: `Octave ${this.octave > 0 ? '+' : ''}${this.octave}`
				});
			}
		} else if (to === 'Pointing_Up') {
			events.push({ type: 'loop', label: 'Loop' });
		} else if (to === 'Victory') {
			this.scaleIndex = (this.scaleIndex + 1) % SCALES.length;
			// Keep the chord position, but it now comes from the new scale's progression.
			this.chordIndex %= this.scale.progression.length;
			events.push({ type: 'scale', label: this.scale.name });
		} else if (to === 'Thumb_Up' && this.bpm < BPM_MAX) {
			this.bpm = Math.min(BPM_MAX, this.bpm + 10);
			events.push({ type: 'tempo', label: `${this.bpm} bpm` });
		} else if (to === 'Thumb_Down' && this.bpm > BPM_MIN) {
			this.bpm = Math.max(BPM_MIN, this.bpm - 10);
			events.push({ type: 'tempo', label: `${this.bpm} bpm` });
		}

		this.checkCombos(role, from, to, t, events);
	}

	private checkCombos(
		role: Role,
		_from: GestureName,
		to: GestureName,
		t: number,
		events: PerformanceEvent[]
	): void {
		const other: Role = role === 'lead' ? 'support' : 'lead';

		if (to === 'ILoveYou' && this.previous[other] === 'ILoveYou') {
			this.drums = true;
			this.fire('Hype', t, events, 1);
			return;
		}

		if (to === 'Open_Palm') {
			// Point, then victory, then open palm, each within a few seconds of the last.
			const victory = [...this.history].reverse().find((e) => e.gesture === 'Victory' && e.t < t);
			const point = victory
				? [...this.history]
						.reverse()
						.find((e) => e.gesture === 'Pointing_Up' && e.t < victory.t && t - e.t <= 3)
				: undefined;
			if (victory && point) {
				if (this.fire('Prism', t, events, 1)) {
					this.spinUntil = t + 4;
					this.history = [];
					return;
				}
			}
			if (role === 'lead') {
				const fistAt = this.lastSeen.lead.Closed_Fist;
				if (fistAt !== undefined && t - fistAt < 0.8) this.fire('Drop', t, events, 1);
			}
		}

		if (to === 'Thumb_Up') {
			const earlier = this.history.filter(
				(e) => e.role === role && e.gesture === 'Thumb_Up' && e.t < t
			);
			const last = earlier[earlier.length - 1];
			if (last && t - last.t <= 1.2) this.fire('Rise', t, events, 0.7);
		}
	}

	/** Announces a combo, unless the same one just fired. Returns whether it did. */
	private fire(name: ComboName, t: number, events: PerformanceEvent[], boost: number): boolean {
		const last = this.cooldown[name];
		if (last !== undefined && t - last < COOLDOWN) return false;
		this.cooldown[name] = t;
		this.boost = Math.max(this.boost, boost);
		events.push({ type: 'combo', label: name, combo: name });
		return true;
	}
}

/** MIDI note number to frequency in Hz (A4 = 69 = 440 Hz). */
export const midiToHz = (midi: number) => 440 * Math.pow(2, (midi - 69) / 12);

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const midiName = (midi: number) =>
	`${NOTE_NAMES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;
