import type { GestureName, Hand, Hands, Role } from './gestures';
import { totalNumber, type Extra } from './handshape';
import { MotionReader } from './motionSigns';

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
 *   Warp    the Vulcan salute, either hand
 * More signs of the lead hand
 *   horns (index and little finger) = drive on / off    shaka (thumb and little finger) = swing on / off
 *
 * That is the `gestures` mode. Two more modes read the shape of the hand instead (`handshape.ts`):
 *   numbers   the fingers you hold up, on one hand or both, play that step of the scale: 1 to 10
 *   letters   the lead hand spells in the ASL alphabet. Each letter plays its own note and is
 *             written on the stage. An open hand is a space. The support hand keeps its gestures,
 *             and its fist clears the word.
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

export type ComboName = 'Drop' | 'Rise' | 'Prism' | 'Hype' | 'Freeze' | 'Swell' | 'Warp';

export type HandMode = 'gestures' | 'numbers' | 'letters';
export const HAND_MODES: readonly HandMode[] = ['gestures', 'numbers', 'letters'];
/** The stage keeps this many of the last characters spelled. */
export const WORD_MAX = 14;
/** Seconds a letter must hold before it is written. The fingers pass through other letters on the way. */
export const LETTER_HOLD = 0.3;
/** Seconds a number must hold before it sounds. */
export const NUMBER_HOLD = 0.12;
/** Seconds the Warp lasts. */
export const WARP_SECONDS = 3;
/** Seconds after a letter in which a J or Z movement replaces it, not follows it. */
const REPLACE_SECONDS = 2.5;
/** The letters whose hand can go on to draw a J or a Z. */
const DRAWS: Record<'J' | 'Z', string> = { J: 'I', Z: 'DGLXQ' };

export interface PerformanceEvent {
	type:
		| 'chord'
		| 'scale'
		| 'octave'
		| 'tempo'
		| 'drums'
		| 'combo'
		| 'pluck'
		| 'clap'
		| 'loop'
		| 'drive'
		| 'swing'
		| 'number'
		| 'letter'
		| 'word';
	label: string;
	combo?: ComboName;
	/** For `pluck`, `number` and `letter`: the note, MIDI. */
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
	mode: HandMode;
	/** The melody is driven hard: a rougher, louder tone. */
	drive: boolean;
	/** The off-beats come late. */
	swing: boolean;
	/** 1 at a Warp, falling to 0 over `WARP_SECONDS`. */
	warp: number;
	/** Numbers mode: the number the hands show, or null with no hand in view. */
	number: number | null;
	/** Letters mode: the letter that sounds now. */
	letter: string | null;
	/** Letters mode: what has been spelled. */
	word: string;
	/** What the particles write: the number, the letter, or nothing. */
	glyph: string;
}

/** Holds a value until a new one has stayed for some seconds. */
class Held<T> {
	private candidate: T;
	private since = 0;
	constructor(
		public value: T,
		private readonly seconds: number
	) {
		this.candidate = value;
	}
	push(seen: T, t: number): T {
		if (seen !== this.candidate) {
			this.candidate = seen;
			this.since = t;
		}
		// The small allowance keeps a hold of exactly `seconds` from depending on rounding.
		if (t - this.since >= this.seconds - 1e-6) this.value = seen;
		return this.value;
	}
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
	private handMode: HandMode = 'gestures';
	private drive = false;
	private swing = false;
	private warpUntil = -1;
	private sign: Record<Role, Extra | null> = { lead: null, support: null };
	private numberHold = new Held<number | null>(null, NUMBER_HOLD);
	private number: number | null = null;
	private letterHold = new Held<string | null>(null, LETTER_HOLD);
	private heldLetter: string | null = null;
	private letter: string | null = null;
	private word = '';
	private lastTyped: { letter: string; t: number } | null = null;
	private motion = new MotionReader();

	get mode(): HandMode {
		return this.handMode;
	}

	/** Changes what the hands mean. The music (scale, chord, tempo, drums) stays as it is. */
	setMode(mode: HandMode): void {
		if (mode === this.handMode) return;
		this.handMode = mode;
		this.previous = { lead: 'None', support: 'None' };
		this.pinched = { lead: false, support: false };
		this.sign = { lead: null, support: null };
		this.history = [];
		this.bothFists = false;
		this.bothPalms = false;
		this.numberHold = new Held<number | null>(null, NUMBER_HOLD);
		this.number = null;
		this.letterHold = new Held<string | null>(null, LETTER_HOLD);
		this.heldLetter = null;
		this.letter = null;
		this.word = '';
		this.lastTyped = null;
		this.motion.reset();
	}

	/** Whether a hand's gestures mean something in the current mode. */
	private listens(role: Role): boolean {
		if (this.handMode === 'gestures') return true;
		return this.handMode === 'letters' && role === 'support';
	}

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
			const hand = this.listens(role) ? hands[role] : null;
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
			const sign = hand?.shape?.extra ?? null;
			if (sign !== this.sign[role]) {
				this.sign[role] = sign;
				if (sign) this.onSign(role, sign, t, events);
			}
		}
		if (this.handMode === 'numbers') this.readNumber(hands, t, events);
		if (this.handMode === 'letters') this.readLetter(hands.lead, t, events);

		const both = this.handMode === 'gestures';
		const lead = both ? hands.lead : null;
		const support = both ? hands.support : null;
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

	/** Signs the recogniser has no name for, read from the shape of the hand. */
	private onSign(role: Role, sign: Extra, t: number, events: PerformanceEvent[]): void {
		if (sign === 'Spock') {
			if (this.fire('Warp', t, events, 0.8)) this.warpUntil = t + WARP_SECONDS;
		} else if (role === 'lead' && sign === 'Rock') {
			this.drive = !this.drive;
			events.push({ type: 'drive', label: this.drive ? 'Drive on' : 'Drive off' });
		} else if (role === 'lead' && sign === 'Call') {
			this.swing = !this.swing;
			events.push({ type: 'swing', label: this.swing ? 'Swing on' : 'Swing off' });
		}
	}

	/** The column a number plays: 1 is the first note of the scale. Past the last column it stays there. */
	private numberLane(n: number): number {
		return Math.min(Math.max(n, 1), melodySteps(this.scale)) - 1;
	}

	/** The column a letter plays: A is the first note, and the alphabet goes round the columns. */
	private letterLane(letter: string): number {
		return (letter.charCodeAt(0) - 65) % melodySteps(this.scale);
	}

	private laneNote(lane: number): number {
		return LEAD_BASE + this.octave * 12 + laneSemis(lane, this.scale);
	}

	private readNumber(hands: Hands, t: number, events: PerformanceEvent[]): void {
		const seen = totalNumber([hands.lead?.shape, hands.support?.shape]);
		const held = this.numberHold.push(seen, t);
		if (held === this.number) return;
		this.number = held;
		if (held !== null && held >= 1)
			events.push({
				type: 'number',
				label: String(held),
				note: this.laneNote(this.numberLane(held))
			});
	}

	private readLetter(lead: Hand | null, t: number, events: PerformanceEvent[]): void {
		const shape = lead?.shape;
		// An open hand, all five fingers out, is the space between words.
		const seen = shape ? (shape.count === 5 ? ' ' : shape.letter) : null;
		const held = this.letterHold.push(seen, t);
		if (held !== this.heldLetter) {
			this.heldLetter = held;
			this.letter = null;
			if (held === ' ') {
				if (this.word !== '' && !this.word.endsWith(' ')) {
					this.word += ' ';
					events.push({ type: 'word', label: 'Space' });
				}
			} else if (held) this.write(held, t, events);
		}
		const moved = this.motion.update(t, shape, lead?.trace);
		if (moved) {
			// The hand was read as a still letter before it moved. The movement is the letter meant.
			const last = this.lastTyped;
			if (
				last &&
				DRAWS[moved].includes(last.letter) &&
				t - last.t <= REPLACE_SECONDS &&
				this.word.endsWith(last.letter)
			)
				this.word = this.word.slice(0, -1);
			this.write(moved, t, events);
		}
	}

	private write(letter: string, t: number, events: PerformanceEvent[]): void {
		this.word = (this.word + letter).slice(-WORD_MAX);
		this.letter = letter;
		this.lastTyped = { letter, t };
		events.push({ type: 'letter', label: letter, note: this.laneNote(this.letterLane(letter)) });
	}

	private snapshot(hands: Hands, t: number): PerformanceState {
		const { lead, support } = hands;
		const scale = this.scale;
		const chord = scale.progression[this.chordIndex % scale.progression.length];
		const x01 = lead ? clamp01((lead.x + 1) / 2) : 0.5;
		const mode = this.handMode;
		const gesture = mode === 'gestures' ? (lead?.gesture ?? 'None') : 'None';
		// In the other two modes the shape of the hand picks the note, not where the hand is.
		let lane = laneAt(x01, scale);
		let gate = gesture === 'Open_Palm';
		let glyph = '';
		if (mode === 'numbers') {
			gate = this.number !== null && this.number >= 1;
			if (gate) lane = this.numberLane(this.number as number);
			glyph = this.number === null ? '' : String(this.number);
		} else if (mode === 'letters') {
			gate = this.letter !== null;
			if (gate) lane = this.letterLane(this.letter as string);
			glyph = this.letter ?? '';
		}
		return {
			active: !!lead || !!support,
			gate,
			arp: gesture === 'Pointing_Up',
			note: this.laneNote(lane),
			lane,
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
			hueSpin: t < this.spinUntil,
			mode,
			drive: this.drive,
			swing: this.swing,
			warp: clamp01((this.warpUntil - t) / WARP_SECONDS),
			number: mode === 'numbers' ? this.number : null,
			letter: mode === 'letters' ? this.letter : null,
			word: this.word,
			glyph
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

		if (this.handMode === 'letters' && to === 'Closed_Fist' && this.word !== '') {
			this.word = '';
			this.lastTyped = null;
			events.push({ type: 'word', label: 'Cleared' });
		}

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
