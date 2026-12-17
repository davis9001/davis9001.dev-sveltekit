import type { GestureName, Hand, Hands, Role } from './gestures';
import { totalNumber, type Extra } from './handshape';
import { MotionReader } from './motionSigns';

/**
 * The rules of the hand instrument, with no audio and no camera in them: hands in, musical state out.
 *
 * Two hands are two voices. The first hand (`lead`: the one on the right of the screen, or the only
 * one) and the second hand (`support`: the one on the left) follow the same rules, and the second
 * plays an octave lower. One grammar covers everything:
 *
 *   One hand changes its own voice.              Both hands together change the whole band.
 *   open palm    sing: across = pitch,           open palms    Swell: pull them apart to open the room
 *                up-down = brightness
 *   fist         silence                         fists         Freeze
 *   point up     arpeggio of the chord           point up      record a loop (again to clear it)
 *   pinch        pluck one note                  clap          a clap
 *   victory      next chord                      victory       next scale
 *   thumb up /   its octave up / down            thumbs up /   faster / slower
 *   down                                         down
 *   I love you   drums on / off                  I love you    Hype
 *
 * Either hand: horns = drive, shaka = swing, Vulcan salute = Warp.
 * In a row on one hand: fist then palm = Drop, thumb up twice = Rise, point, victory, palm = Prism.
 * With both hands in view, the space between them is the echo.
 *
 * That is the `gestures` mode. Two more modes read the shape of the hands instead (`handshape.ts`):
 *   numbers   the fingers held up, on one hand or both, play that step of the scale: 1 to 10
 *   letters   each hand spells in the ASL alphabet. A letter plays its own note and joins the word.
 *             An open hand is a space, both hands open wipe the word, and a hand held low rests.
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
/**
 * Seconds a gesture of one hand waits for the other hand to join it, when the other hand is in
 * view. With one hand in view there is nothing to wait for.
 */
export const JOIN_SECONDS = 0.25;
/** The second hand plays this many semitones under the first, so two hands are two registers. */
export const SECOND_SHIFT = -12;
/** In the letters mode a hand lower than this (-1..1) rests: it is not read. */
export const REST_LINE = -0.55;
/** A clap: the hands were at least `CLAP_FAR` apart, and come within `CLAP_NEAR` in `CLAP_SECONDS`. */
export const CLAP_NEAR = 0.35;
export const CLAP_FAR = 0.7;
export const CLAP_SECONDS = 0.45;
/** Seconds after a letter in which a J or Z movement replaces it, not follows it. */
const REPLACE_SECONDS = 2.5;
/** The letters whose hand can go on to draw a J or a Z. */
const DRAWS: Record<'J' | 'Z', string> = { J: 'I', Z: 'DGLXQ' };
const ROLES = ['lead', 'support'] as const;
const otherOf = (role: Role): Role => (role === 'lead' ? 'support' : 'lead');
/** Gestures that mean one thing on one hand and another on both: the one hand waits for the other. */
const WAITS: readonly GestureName[] = ['Victory', 'Thumb_Up', 'Thumb_Down', 'ILoveYou'];
const JOINS: readonly GestureName[] = [...WAITS, 'Pointing_Up', 'Closed_Fist', 'Open_Palm'];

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
	/** The hand that did it, when one hand did. */
	role?: Role;
}

/** What one hand plays. */
export interface Voice {
	/** The hand is in view. */
	present: boolean;
	/** Its note is sounding. */
	gate: boolean;
	arp: boolean;
	/** Its note, MIDI. */
	note: number;
	/** Which of the `melodySteps` columns across the screen the note is in. */
	lane: number;
	/** Where the hand is across the screen, -1..1. The sound comes from there. */
	x: number;
	/** 0..1, brightness. */
	cutoff: number;
	octave: number;
	/** Letters mode: the letter this hand holds now. */
	letter: string | null;
	/** Letters mode: the hand is below the rest line and is not read. */
	resting: boolean;
}

/** What `Performance.press` takes. */
export type Action =
	| 'chord'
	| 'scale'
	| 'faster'
	| 'slower'
	| 'drums'
	| 'loop'
	| 'clap'
	| 'erase'
	| 'clear';

/** Something for the particles to write: by one hand, beside it, or by both, between them. */
export interface Mark {
	text: string;
	by: Role | 'both';
}

export interface PerformanceState {
	/** A hand is in view. */
	active: boolean;
	voices: Record<Role, Voice>;
	/** Chord tones, MIDI, in the octave of the key's root. */
	chord: number[];
	chordName: string;
	scaleName: string;
	bpm: number;
	drums: boolean;
	/** 0..1 */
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
	/** Letters mode: what has been spelled. */
	word: string;
	marks: Mark[];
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
const per = <T>(make: () => T): Record<Role, T> => ({ lead: make(), support: make() });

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
	private octave: Record<Role, number> = { lead: 0, support: 0 };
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
	/** Gestures both hands hold now. */
	private joined: Partial<Record<GestureName, boolean>> = {};
	/** A gesture of one hand that waits to see whether the other hand joins it. */
	private waiting: Record<Role, { gesture: GestureName; due: number } | null> = per(() => null);
	private apartAt: number | null = null;
	private lastT: number | null = null;
	private handMode: HandMode = 'gestures';
	private drive = false;
	private swing = false;
	private warpUntil = -1;
	private sign: Record<Role, Extra | null> = { lead: null, support: null };
	private numberHold = new Held<number | null>(null, NUMBER_HOLD);
	private number: number | null = null;
	private numberRole: Role = 'lead';
	private letterHold = per(() => new Held<string | null>(null, LETTER_HOLD));
	private heldLetter: Record<Role, string | null> = per(() => null);
	private letter: Record<Role, string | null> = per(() => null);
	private motion = per(() => new MotionReader());
	private word = '';
	private wiped = false;
	private lastTyped: { letter: string; t: number } | null = null;

	get mode(): HandMode {
		return this.handMode;
	}

	/** Changes what the hands mean. The music (scale, chord, tempo, drums, octaves) stays as it is. */
	setMode(mode: HandMode): void {
		if (mode === this.handMode) return;
		this.handMode = mode;
		this.previous = { lead: 'None', support: 'None' };
		this.pinched = { lead: false, support: false };
		this.sign = { lead: null, support: null };
		this.history = [];
		this.joined = {};
		this.waiting = per(() => null);
		this.apartAt = null;
		this.numberHold = new Held<number | null>(null, NUMBER_HOLD);
		this.number = null;
		this.letterHold = per(() => new Held<string | null>(null, LETTER_HOLD));
		this.heldLetter = per(() => null);
		this.letter = per(() => null);
		this.motion = per(() => new MotionReader());
		this.word = '';
		this.wiped = false;
		this.lastTyped = null;
	}

	get scale(): Scale {
		return SCALES[this.scaleIndex];
	}

	/**
	 * What a button of the page or a key asks for directly: the same changes the gestures make, for
	 * touch screens, and for the modes in which the gestures rest. Returns what happened, to be
	 * played and shown like the events of `update`.
	 */
	press(action: Action): PerformanceEvent[] {
		const events: PerformanceEvent[] = [];
		if (action === 'clap') events.push({ type: 'clap', label: 'Clap' });
		else if (action === 'erase' || action === 'clear') {
			// Backspace takes the last character off the word, and Escape empties it.
			if (this.word !== '') {
				this.word = action === 'erase' ? this.word.slice(0, -1) : '';
				this.lastTyped = null;
				events.push({ type: 'word', label: action === 'erase' ? 'Erased' : 'Cleared' });
			}
		} else if (action === 'chord') this.onOne('lead', 'Victory', events);
		else if (action === 'drums') this.onOne('lead', 'ILoveYou', events);
		else if (action === 'scale') this.onBoth('Victory', 0, events);
		else if (action === 'faster') this.onBoth('Thumb_Up', 0, events);
		else if (action === 'slower') this.onBoth('Thumb_Down', 0, events);
		else this.onBoth('Pointing_Up', 0, events);
		return events.map(({ role: _role, ...event }) => event);
	}

	/** Advance to time `t` (seconds) with the hands seen now. Returns the state and what just happened. */
	update(hands: Hands, t: number): { state: PerformanceState; events: PerformanceEvent[] } {
		const events: PerformanceEvent[] = [];
		const dt = this.lastT === null ? 0 : Math.min(Math.max(t - this.lastT, 0), 0.25);
		this.lastT = t;
		this.boost *= Math.exp(-dt / 0.8);

		// Gestures mean something only in the gestures mode. In the other two the shape is read.
		const playing = this.handMode === 'gestures';
		const seen: Hands = playing ? hands : { lead: null, support: null };
		const now: Record<Role, GestureName> = {
			lead: seen.lead?.gesture ?? 'None',
			support: seen.support?.gesture ?? 'None'
		};

		// Both hands in the same gesture change the whole band.
		for (const gesture of JOINS) {
			const both = now.lead === gesture && now.support === gesture;
			if (both && !this.joined[gesture]) this.onBoth(gesture, t, events);
			this.joined[gesture] = both;
		}

		// One hand changes its own voice.
		for (const role of ROLES) {
			const hand = seen[role];
			const before = this.previous[role];
			if (now[role] !== 'None') this.lastSeen[role][now[role]] = t;
			if (now[role] !== before) {
				this.previous[role] = now[role];
				if (now[role] !== 'None') this.onEdge(role, now[role], !!seen[otherOf(role)], t, events);
			}
			const pinch = !!hand?.pinch;
			if (hand && pinch && !this.pinched[role]) {
				const note = this.laneNote(role, laneAt(clamp01((hand.x + 1) / 2), this.scale));
				events.push({ type: 'pluck', label: midiName(note), note, role });
			}
			this.pinched[role] = pinch;
			const sign = hand?.shape?.extra ?? null;
			if (sign !== this.sign[role]) {
				this.sign[role] = sign;
				if (sign) this.onSign(sign, t, events);
			}
		}
		for (const role of ROLES) {
			const wait = this.waiting[role];
			if (wait && t >= wait.due) {
				this.waiting[role] = null;
				this.onOne(role, wait.gesture, events);
			}
		}

		const { lead, support } = seen;
		const apart = lead && support ? Math.hypot(lead.x - support.x, lead.y - support.y) : null;
		if (apart === null) this.apartAt = null;
		else {
			if (apart >= CLAP_FAR) this.apartAt = t;
			if (apart < CLAP_NEAR && this.apartAt !== null && t - this.apartAt <= CLAP_SECONDS) {
				this.apartAt = null;
				events.push({ type: 'clap', label: 'Clap' });
			}
		}
		const open = !!this.joined.Open_Palm && apart !== null;
		const swellTarget = open ? clamp01(((apart as number) - 0.2) / 1.2) : 0;
		this.swell += (swellTarget - this.swell) * (1 - Math.exp(-dt / 0.25));

		if (this.handMode === 'numbers') this.readNumber(hands, t, events);
		if (this.handMode === 'letters') {
			// Two letters that come at the same moment are written as they are read: left to right.
			const leftFirst = !!hands.lead && !!hands.support && hands.support.x < hands.lead.x;
			for (const role of leftFirst ? (['support', 'lead'] as const) : ROLES)
				this.readLetter(role, hands[role], t, events);
			// Both hands open wipes the word.
			const wipe = this.heldLetter.lead === ' ' && this.heldLetter.support === ' ';
			if (wipe && !this.wiped) events.push(...this.press('clear'));
			this.wiped = wipe;
		}

		return { state: this.snapshot(hands, t), events };
	}

	/** The note of a column for one hand: the second hand is a register lower. */
	private laneNote(role: Role, lane: number): number {
		return (
			LEAD_BASE +
			(role === 'support' ? SECOND_SHIFT : 0) +
			this.octave[role] * 12 +
			laneSemis(lane, this.scale)
		);
	}

	/** The column a number plays: 1 is the first note of the scale. Past the last column it stays there. */
	private numberLane(n: number): number {
		return Math.min(Math.max(n, 1), melodySteps(this.scale)) - 1;
	}

	/** The column a letter plays: A is the first note, and the alphabet goes round the columns. */
	private letterLane(letter: string): number {
		return (letter.charCodeAt(0) - 65) % melodySteps(this.scale);
	}

	/** A gesture one hand just made. */
	private onEdge(
		role: Role,
		to: GestureName,
		otherInView: boolean,
		t: number,
		events: PerformanceEvent[]
	): void {
		this.history.push({ t, role, gesture: to });
		this.history = this.history.filter((e) => t - e.t <= HISTORY_SECONDS);
		if (WAITS.includes(to) && !this.joined[to]) {
			if (otherInView) this.waiting[role] = { gesture: to, due: t + JOIN_SECONDS };
			else this.onOne(role, to, events);
		}
		this.checkCombos(role, to, t, events);
	}

	/** One hand, alone in its gesture: it changes its own voice, or the chord, or the drums. */
	private onOne(role: Role, gesture: GestureName, events: PerformanceEvent[]): void {
		if (gesture === 'Victory') {
			const progression = this.scale.progression;
			this.chordIndex = (this.chordIndex + 1) % progression.length;
			events.push({ type: 'chord', label: progression[this.chordIndex].name, role });
		} else if (gesture === 'ILoveYou') {
			this.drums = !this.drums;
			events.push({ type: 'drums', label: this.drums ? 'Drums on' : 'Drums off', role });
		} else {
			const step = gesture === 'Thumb_Up' ? 1 : -1;
			const octave = this.octave[role] + step;
			if (octave < OCTAVE_MIN || octave > OCTAVE_MAX) return;
			this.octave[role] = octave;
			events.push({ type: 'octave', label: `Octave ${octave > 0 ? '+' : ''}${octave}`, role });
		}
	}

	/** Both hands, in the same gesture: it changes the whole band. */
	private onBoth(gesture: GestureName, t: number, events: PerformanceEvent[]): void {
		for (const role of ROLES)
			if (this.waiting[role]?.gesture === gesture) this.waiting[role] = null;
		if (gesture === 'Victory') {
			this.scaleIndex = (this.scaleIndex + 1) % SCALES.length;
			// Keep the chord position, but it now comes from the new scale's progression.
			this.chordIndex %= this.scale.progression.length;
			events.push({ type: 'scale', label: this.scale.name });
		} else if (gesture === 'Thumb_Up' || gesture === 'Thumb_Down') {
			const bpm = this.bpm + (gesture === 'Thumb_Up' ? 10 : -10);
			if (bpm < BPM_MIN || bpm > BPM_MAX) return;
			this.bpm = bpm;
			events.push({ type: 'tempo', label: `${bpm} bpm` });
		} else if (gesture === 'ILoveYou') {
			this.drums = true;
			this.fire('Hype', t, events, 1);
		} else if (gesture === 'Pointing_Up') events.push({ type: 'loop', label: 'Loop' });
		else if (gesture === 'Closed_Fist') this.fire('Freeze', t, events, 0.4);
		else this.fire('Swell', t, events, 0.2);
	}

	/** Signs the recogniser has no name for, read from the shape of the hand. */
	private onSign(sign: Extra, t: number, events: PerformanceEvent[]): void {
		if (sign === 'Spock') {
			if (this.fire('Warp', t, events, 0.8)) this.warpUntil = t + WARP_SECONDS;
		} else if (sign === 'Rock') {
			this.drive = !this.drive;
			events.push({ type: 'drive', label: this.drive ? 'Drive on' : 'Drive off' });
		} else if (sign === 'Call') {
			this.swing = !this.swing;
			events.push({ type: 'swing', label: this.swing ? 'Swing on' : 'Swing off' });
		}
	}

	private checkCombos(role: Role, to: GestureName, t: number, events: PerformanceEvent[]): void {
		if (to === 'Open_Palm') {
			// Point, then victory, then open palm, each within a few seconds of the last.
			const victory = [...this.history].reverse().find((e) => e.gesture === 'Victory' && e.t < t);
			const point = victory
				? [...this.history]
						.reverse()
						.find((e) => e.gesture === 'Pointing_Up' && e.t < victory.t && t - e.t <= 3)
				: undefined;
			if (victory && point && this.fire('Prism', t, events, 1)) {
				this.spinUntil = t + 4;
				this.history = [];
				return;
			}
			const fistAt = this.lastSeen[role].Closed_Fist;
			if (fistAt !== undefined && t - fistAt < 0.8) this.fire('Drop', t, events, 1);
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

	private readNumber(hands: Hands, t: number, events: PerformanceEvent[]): void {
		if (hands.lead || hands.support) this.numberRole = hands.lead ? 'lead' : 'support';
		const seen = totalNumber([hands.lead?.shape, hands.support?.shape]);
		const held = this.numberHold.push(seen, t);
		if (held === this.number) return;
		this.number = held;
		if (held !== null && held >= 1)
			events.push({
				type: 'number',
				label: String(held),
				note: this.laneNote(this.numberRole, this.numberLane(held)),
				role: hands.lead && hands.support ? undefined : this.numberRole
			});
	}

	private readLetter(role: Role, hand: Hand | null, t: number, events: PerformanceEvent[]): void {
		const reading = hand && hand.y >= REST_LINE ? hand : null;
		const shape = reading?.shape;
		// An open hand, all five fingers out, is the space between words.
		const seen = shape ? (shape.count === 5 ? ' ' : shape.letter) : null;
		const held = this.letterHold[role].push(seen, t);
		if (held !== this.heldLetter[role]) {
			this.heldLetter[role] = held;
			this.letter[role] = null;
			if (held === ' ') {
				if (this.word !== '' && !this.word.endsWith(' ')) {
					this.word += ' ';
					events.push({ type: 'word', label: 'Space', role });
				}
			} else if (held) this.write(role, held, t, events);
		}
		const moved = this.motion[role].update(t, shape, reading?.trace);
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
			this.write(role, moved, t, events);
		}
	}

	private write(role: Role, letter: string, t: number, events: PerformanceEvent[]): void {
		this.word = (this.word + letter).slice(-WORD_MAX);
		this.letter[role] = letter;
		this.lastTyped = { letter, t };
		events.push({
			type: 'letter',
			label: letter,
			note: this.laneNote(role, this.letterLane(letter)),
			role
		});
	}

	private voice(role: Role, hand: Hand | null): Voice {
		const mode = this.handMode;
		const gesture = mode === 'gestures' ? (hand?.gesture ?? 'None') : 'None';
		// In the numbers and letters modes the shape of the hand picks the note, not where the hand is.
		let lane = laneAt(hand ? clamp01((hand.x + 1) / 2) : 0.5, this.scale);
		let gate = gesture === 'Open_Palm';
		const letter = mode === 'letters' ? this.letter[role] : null;
		if (mode === 'numbers') {
			// One voice plays the number: the first hand's, or the second hand's when it is alone.
			gate = role === this.numberRole && this.number !== null && this.number >= 1;
			if (gate) lane = this.numberLane(this.number as number);
		} else if (mode === 'letters') {
			gate = letter !== null;
			if (letter !== null) lane = this.letterLane(letter);
		}
		return {
			present: !!hand,
			gate,
			arp: gesture === 'Pointing_Up',
			note: this.laneNote(role, lane),
			lane,
			x: hand ? hand.x : role === 'lead' ? 0.4 : -0.4,
			cutoff: hand ? clamp01((hand.y + 1) / 2) : 0.5,
			octave: this.octave[role],
			letter,
			resting: mode === 'letters' && !!hand && hand.y < REST_LINE
		};
	}

	private snapshot(hands: Hands, t: number): PerformanceState {
		const { lead, support } = hands;
		const scale = this.scale;
		const chord = scale.progression[this.chordIndex % scale.progression.length];
		const mode = this.handMode;
		const voices = { lead: this.voice('lead', lead), support: this.voice('support', support) };
		const marks: Mark[] = [];
		if (mode === 'numbers' && this.number !== null)
			marks.push({ text: String(this.number), by: lead && support ? 'both' : this.numberRole });
		if (mode === 'letters')
			for (const role of ROLES) {
				const letter = voices[role].letter;
				if (letter) marks.push({ text: letter, by: role });
			}
		// The space between the hands is the room: close together is dry, far apart rings on.
		const apart = lead && support ? Math.hypot(lead.x - support.x, lead.y - support.y) : null;
		return {
			active: !!lead || !!support,
			voices,
			chord: chord.intervals.map((i) => KEY_ROOT + chord.rootOffset + i),
			chordName: chord.name,
			scaleName: scale.name,
			bpm: this.bpm,
			drums: this.drums,
			volume: 0.8,
			echo: apart === null ? 0.25 : clamp01((apart - 0.3) / 1.4) * 0.9,
			swell: this.swell,
			freeze: !!this.joined.Closed_Fist,
			boost: this.boost,
			hueSpin: t < this.spinUntil,
			mode,
			drive: this.drive,
			swing: this.swing,
			warp: clamp01((this.warpUntil - t) / WARP_SECONDS),
			number: mode === 'numbers' ? this.number : null,
			word: this.word,
			marks
		};
	}
}

/** MIDI note number to frequency in Hz (A4 = 69 = 440 Hz). */
export const midiToHz = (midi: number) => 440 * Math.pow(2, (midi - 69) / 12);

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const midiName = (midi: number) =>
	`${NOTE_NAMES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;
