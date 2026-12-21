import type { GestureName, Hand, Hands, Role } from './gestures';
import {
	BPM,
	Conductor,
	DIALS,
	keyName,
	transposeName,
	type Dial,
	type Section
} from './conductor';
import { MotionReader } from './motionSigns';

/**
 * The rules of the hand instrument, with no audio and no camera in them: hands in, musical state out.
 *
 * There are no modes and nothing to switch on. What the hands show now is what is heard now:
 *
 *   The music runs by itself. The chord moves on every two bars, and the scale after eight chords.
 *   A hand in view is a voice. Across is its pitch, up is its brightness. The first hand in view
 *   is the higher voice, and a second hand is a voice an octave lower.
 *   The fingers of a hand say how it plays:
 *     open hand (4 or 5 fingers)   it sings one long note
 *     1, 2 or 3 fingers            it plays runs of notes: more fingers, faster
 *     fist                         it rests
 *   All the fingers that are up, on both hands, are how full the band is: 0 is the chord alone,
 *   10 is everything.
 *
 *   thumb up / down      that voice an octave up / down, while it is held
 *   pinch                pluck one note
 *   pinch, held          take a dial (`conductor.ts`): drums, bass, keys, strings, tempo, volume, key, mood
 *   I love you           Hype                Vulcan salute    Warp
 *   horns                drive, while held   shaka            swing, while held
 *   two hands            the space between them is the echo. Open hands far apart swell the room.
 *   clap                 a clap
 *   both fists           Freeze. Open both hands again for the Drop.
 *   victory, both hands  Prism
 *
 * A hand that holds a letter of the ASL alphabet also writes it and rings its note (`handshape.ts`
 * reads the letter, `motionSigns.ts` reads J and Z). So signs, counts and letters work together:
 * a V is two fingers and the letter V at the same time.
 */
export interface Chord {
	name: string;
	/** Semitones above the key's root. */
	rootOffset: number;
	/** The triad, as semitones above the chord's root. */
	intervals: number[];
	/** The notes that colour it, the same way: a seventh, a ninth, a sixth, an eleventh. */
	colour: number[];
}

export interface Scale {
	name: string;
	/** Semitones above the root, ascending, within one octave. */
	semis: number[];
	progression: Chord[];
}

const minorTriad = [0, 3, 7];
const majorTriad = [0, 4, 7];
const chordOf = (
	name: string,
	rootOffset: number,
	intervals: number[],
	colour: number[]
): Chord => ({
	name,
	rootOffset,
	intervals,
	colour
});

// Every chord uses only notes of the scales it is played under, so no melody note fights it.
// A minor (A B C D E F G), for the minor pentatonic.
const MINOR_PROGRESSION = [
	chordOf('Am9', 0, minorTriad, [10, 14]),
	chordOf('Fmaj9', -4, majorTriad, [11, 14]),
	chordOf('Cmaj9', 3, majorTriad, [11, 14]),
	chordOf('G6/9', -2, majorTriad, [9, 14])
];
// A Dorian (A B C D E F# G): its own chords, because the F of A minor is not in it.
const DORIAN_PROGRESSION = [
	chordOf('Am9', 0, minorTriad, [10, 14]),
	chordOf('Em7', -5, minorTriad, [10]),
	chordOf('Cmaj9', 3, majorTriad, [11, 14]),
	chordOf('D6/9', 5, majorTriad, [9, 14])
];
// A major (A B C# D E F# G#), for the major pentatonic.
const MAJOR_PROGRESSION = [
	chordOf('Amaj9', 0, majorTriad, [11, 14]),
	chordOf('E6/9', -5, majorTriad, [9, 14]),
	chordOf('F#m11', -3, minorTriad, [10, 17]),
	chordOf('Dmaj9', 5, majorTriad, [11, 14])
];
// A Lydian (A B C# D# E F# G#): its own chords, because the D of A major is not in it.
const LYDIAN_PROGRESSION = [
	chordOf('Amaj9', 0, majorTriad, [11, 14]),
	chordOf('B6/9', 2, majorTriad, [9, 14]),
	chordOf('C#m9', 4, minorTriad, [10, 14]),
	chordOf('B6/9', 2, majorTriad, [9, 14])
];

/** The root of every scale is A. MIDI 45 is A2. */
export const KEY_ROOT = 45;
/** The melody starts two octaves above the root. */
export const LEAD_BASE = KEY_ROOT + 24;
export const OCTAVE_MIN = -1;
export const OCTAVE_MAX = 1;

export const SCALES: readonly Scale[] = [
	{ name: 'Minor pentatonic', semis: [0, 3, 5, 7, 10], progression: MINOR_PROGRESSION },
	{ name: 'Major pentatonic', semis: [0, 2, 4, 7, 9], progression: MAJOR_PROGRESSION },
	{ name: 'Dorian', semis: [0, 2, 3, 5, 7, 9, 10], progression: DORIAN_PROGRESSION },
	{ name: 'Lydian', semis: [0, 2, 4, 6, 7, 9, 11], progression: LYDIAN_PROGRESSION }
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

/** The tempo the piece starts at. The conductor's tempo dial moves it. */
export { BPM };
export const BARS_PER_CHORD = 2;
/** The scale changes after this many chords: twice round its four. */
export const CHORDS_PER_SCALE = 8;
/** The order the scales come in. Neighbours share most of their notes, so the change is gentle. */
const MOODS = [0, 2, 1, 3];

export interface Harmony {
	scale: Scale;
	chord: Chord;
	/** The chord's tones, MIDI, in the octave of the key's root. */
	notes: number[];
}

/** The scale and the chord of a bar, counted from 0, `mood` scales along. The music follows this by itself. */
export function harmonyAt(bar: number, mood = 0): Harmony {
	const chords = Math.floor((Number.isFinite(bar) && bar > 0 ? bar : 0) / BARS_PER_CHORD);
	// The mood dial moves the piece along its scales, the way time would.
	const along =
		Math.floor(chords / CHORDS_PER_SCALE) + (Number.isFinite(mood) ? Math.round(mood) : 0);
	const scale = SCALES[MOODS[((along % MOODS.length) + MOODS.length) % MOODS.length]];
	const chord = scale.progression[chords % scale.progression.length];
	return { scale, chord, notes: chord.intervals.map((i) => KEY_ROOT + chord.rootOffset + i) };
}

/** The fingers a gesture shows, for a hand whose shape could not be read. An unknown hand is open. */
const GESTURE_FINGERS: Record<GestureName, number> = {
	None: 5,
	Open_Palm: 5,
	Closed_Fist: 0,
	Pointing_Up: 1,
	Victory: 2,
	ILoveYou: 3,
	Thumb_Up: 1,
	Thumb_Down: 1
};

/** How many fingers a hand holds up, thumb included: 0 to 5. */
export function fingersOf(hand: Hand): number {
	if (!hand.shape) return GESTURE_FINGERS[hand.gesture];
	// A thumb that points up or down is one finger, also when it is not out to the side.
	const thumb = hand.gesture === 'Thumb_Up' || hand.gesture === 'Thumb_Down';
	return thumb ? Math.max(hand.shape.count, 1) : hand.shape.count;
}

export type ComboName = 'Drop' | 'Freeze' | 'Hype' | 'Prism' | 'Warp';

/** The stage keeps this many of the last characters spelled. */
export const WORD_MAX = 14;
/** Seconds a letter must hold before it is written. The fingers pass through other letters on the way. */
export const LETTER_HOLD = 0.5;
/** Seconds after the last letter until the word is gone. */
export const WORD_SECONDS = 12;
/** Seconds a typed letter stays written in particles. */
export const TYPED_SECONDS = 1.2;
/** Seconds the Warp lasts. */
export const WARP_SECONDS = 3;
/** Seconds both fists must hold before the Freeze. */
export const FREEZE_HOLD = 0.2;
/** Seconds after both fists open in which two open hands are the Drop. */
export const DROP_SECONDS = 0.8;
/** The second hand plays this many semitones under the first, so two hands are two registers. */
export const SECOND_SHIFT = -12;
/** A clap: the hands were at least `CLAP_FAR` apart, and come within `CLAP_NEAR` in `CLAP_SECONDS`. */
export const CLAP_NEAR = 0.35;
export const CLAP_FAR = 0.7;
export const CLAP_SECONDS = 0.45;
/** Seconds the band takes to fill up, and to thin out again. */
export const ENERGY_RISE = 0.8;
export const ENERGY_FALL = 2;
/** Seconds after a letter in which a J or Z movement replaces it, not follows it. */
const REPLACE_SECONDS = 2.5;
/** The letters whose hand can go on to draw a J or a Z. */
const DRAWS: Record<'J' | 'Z', string> = { J: 'I', Z: 'DGLXQ' };
/** The columns a run of notes steps through, counted from the column of the hand. */
const RUN = [0, 2, 4, 2];
const ROLES = ['lead', 'support'] as const;

export interface PerformanceEvent {
	type: 'combo' | 'pluck' | 'clap' | 'letter';
	label: string;
	combo?: ComboName;
	/** For `pluck` and `letter`: the note, MIDI. */
	note?: number;
	/** The hand that did it, when one hand did. */
	role?: Role;
}

/** What one hand plays. */
export interface Voice {
	/** The hand is in view. */
	present: boolean;
	/** It sings: one long note. */
	gate: boolean;
	/** It plays a run of notes: 1 a note each beat, 2 two, 3 four. 0 when it does not. */
	arp: 0 | 1 | 2 | 3;
	/** Its note, MIDI. */
	note: number;
	/** Which of the `melodySteps` columns across the screen the note is in. */
	lane: number;
	/** The notes of its run, MIDI: up from its own note and back. */
	run: number[];
	/** Where the hand is across the screen, -1..1. The sound comes from there. */
	x: number;
	/** 0..1, brightness. */
	cutoff: number;
	/** 1 under a thumb up, -1 under a thumb down. */
	octave: number;
	/** The fingers it holds up, or null with no hand. */
	fingers: number | null;
	/** The letter this hand holds now. */
	letter: string | null;
}

/** Something for the particles to write: by one hand, beside it, or in the middle. */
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
	/** Semitones the key is moved from A, and its name. */
	transpose: number;
	keyName: string;
	/** How many scales the mood dial has moved the piece along, 0..3. */
	mood: number;
	/** The level of each section of the band, 0..1. */
	sections: Record<Section, number>;
	/** What each dial reads, as text. */
	dials: Record<Dial, string>;
	/** Some dial is away from where the piece starts. */
	conducted: boolean;
	/** The dials the hands hold now. */
	grabbed: Dial[];
	/** 0..1, how full the band is: the share of ten fingers that are up. */
	energy: number;
	/** 0..1 */
	volume: number;
	echo: number;
	swell: number;
	freeze: boolean;
	/** 1 at a combo, fading to 0 over about a second. */
	boost: number;
	/** The colours spin for a few seconds after Prism. */
	hueSpin: boolean;
	/** The voices are driven hard: a rougher, louder tone. */
	drive: boolean;
	/** The off-beats come late. */
	swing: boolean;
	/** 1 at a Warp, falling to 0 over `WARP_SECONDS`. */
	warp: number;
	/** All the fingers that are up, or null with no hand in view. */
	total: number | null;
	/** What has been spelled. */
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
const COOLDOWN = 0.8;

export class Performance {
	private conductor = new Conductor();
	private grabbed: Record<Role, Dial | null> = per(() => null);
	private harmony = harmonyAt(0);
	private boost = 0;
	private energy = 0;
	private swell = 0;
	private spinUntil = -1;
	private warpUntil = -1;
	private pinched: Record<Role, boolean> = per(() => false);
	private sign: Record<Role, ComboName | null> = per(() => null);
	private frozen = false;
	private fistsSince: number | null = null;
	private thawedAt: number | null = null;
	private prism = false;
	private apartAt: number | null = null;
	private cooldown: Partial<Record<ComboName, number>> = {};
	private lastT: number | null = null;
	private letterHold = per(() => new Held<string | null>(null, LETTER_HOLD));
	private heldLetter: Record<Role, string | null> = per(() => null);
	private letter: Record<Role, string | null> = per(() => null);
	private motion = per(() => new MotionReader());
	private word = '';
	private wroteAt = 0;
	private lastTyped: { letter: string; t: number } | null = null;
	private typed: { text: string; until: number } | null = null;

	/** The scale of the bar last given to `update`. */
	get scale(): Scale {
		return this.harmony.scale;
	}

	/** A letter or a space from the keyboard: written at once, as if a hand had held it. */
	type(char: string, t: number): PerformanceEvent[] {
		const events: PerformanceEvent[] = [];
		const c = char.toUpperCase();
		if (c === ' ') this.space(t);
		else if (/^[A-Z]$/.test(c)) {
			this.typed = { text: c, until: t + TYPED_SECONDS };
			this.write(null, c, t, events);
		}
		return events;
	}

	/** Takes the last character off the word. Returns whether there was one. */
	erase(): boolean {
		if (this.word === '') return false;
		this.word = this.word.slice(0, -1);
		this.lastTyped = null;
		return true;
	}

	/**
	 * Advance to time `t` (seconds) with the hands seen now, in bar number `bar` of the music.
	 * Returns the state and what just happened.
	 */
	update(
		hands: Hands,
		t: number,
		bar = 0
	): { state: PerformanceState; events: PerformanceEvent[] } {
		const events: PerformanceEvent[] = [];
		const dt = this.lastT === null ? 0 : Math.min(Math.max(t - this.lastT, 0), 0.25);
		this.lastT = t;
		this.boost *= Math.exp(-dt / 0.8);
		// A pinch that holds takes a dial: the hand conducts until it lets go. This comes first,
		// so the scale and the key of this frame are the ones the dials give now.
		for (const role of ROLES) {
			const h = hands[role];
			this.grabbed[role] = this.conductor.update(role, h?.pinch ? h : null, t);
		}
		this.harmony = harmonyAt(bar, this.conductor.mood);
		const { lead, support } = hands;
		const fingers = {
			lead: lead ? fingersOf(lead) : null,
			support: support ? fingersOf(support) : null
		};

		for (const role of ROLES) {
			const hand = hands[role];
			const pinch = !!hand?.pinch;
			if (hand && pinch && !this.pinched[role]) {
				const note = this.laneNote(role, laneAt(clamp01((hand.x + 1) / 2), this.scale), 0);
				events.push({ type: 'pluck', label: midiName(note), note, role });
			}
			this.pinched[role] = pinch;
			// The two signs that are one burst each. They count once, when the hand makes them.
			const extra = hand?.shape?.extra;
			const sign: ComboName | null =
				extra === 'Spock'
					? 'Warp'
					: hand?.gesture === 'ILoveYou' || extra === 'ILY'
						? 'Hype'
						: null;
			if (sign !== this.sign[role]) {
				this.sign[role] = sign;
				if (sign === 'Hype') this.fire('Hype', t, events, 1);
				else if (sign && this.fire('Warp', t, events, 0.8)) this.warpUntil = t + WARP_SECONDS;
			}
		}

		// Both fists hold everything still. Both hands open again, soon after, is the Drop.
		const open = (fingers.lead ?? 0) >= 4 && (fingers.support ?? 0) >= 4;
		// Both fists must hold for a moment, so that one bad reading of the camera does not stop the band.
		const fists = fingers.lead === 0 && fingers.support === 0;
		if (!fists) this.fistsSince = null;
		else this.fistsSince ??= t;
		const frozen = this.fistsSince !== null && t - this.fistsSince >= FREEZE_HOLD;
		if (frozen && !this.frozen) this.fire('Freeze', t, events, 0.4);
		if (!frozen && this.frozen) this.thawedAt = t;
		this.frozen = frozen;
		if (this.thawedAt !== null) {
			if (t - this.thawedAt > DROP_SECONDS) this.thawedAt = null;
			else if (open) {
				this.thawedAt = null;
				this.fire('Drop', t, events, 1);
			}
		}
		const prism = lead?.gesture === 'Victory' && support?.gesture === 'Victory';
		if (prism && !this.prism && this.fire('Prism', t, events, 1)) this.spinUntil = t + 4;
		this.prism = prism;

		const apart = lead && support ? Math.hypot(lead.x - support.x, lead.y - support.y) : null;
		if (apart === null) this.apartAt = null;
		else {
			if (apart >= CLAP_FAR) this.apartAt = t;
			if (apart < CLAP_NEAR && this.apartAt !== null && t - this.apartAt <= CLAP_SECONDS) {
				this.apartAt = null;
				events.push({ type: 'clap', label: 'Clap' });
			}
		}
		const swellTarget = open && apart !== null ? clamp01((apart - 0.2) / 1.2) : 0;
		this.swell += (swellTarget - this.swell) * (1 - Math.exp(-dt / 0.25));
		// The band fills up fast and thins out slowly, so a hand that changes shape does not stop it.
		const total = lead || support ? (fingers.lead ?? 0) + (fingers.support ?? 0) : null;
		const full = (total ?? 0) / 10;
		this.energy +=
			(full - this.energy) * (1 - Math.exp(-dt / (full > this.energy ? ENERGY_RISE : ENERGY_FALL)));

		// Two letters that come at the same moment are written as they are read: left to right.
		const leftFirst = !!lead && !!support && support.x < lead.x;
		for (const role of leftFirst ? (['support', 'lead'] as const) : ROLES)
			// Two fists are the Freeze. They are not also the letter a fist stands for.
			this.readLetter(role, fists || this.grabbed[role] ? null : hands[role], t, events);
		if (this.word !== '' && t - this.wroteAt > WORD_SECONDS) this.word = '';

		const marks: Mark[] = [];
		for (const role of ROLES) {
			const letter = this.letter[role];
			if (letter) marks.push({ text: letter, by: role });
		}
		if (this.typed && t < this.typed.until) marks.push({ text: this.typed.text, by: 'both' });
		const signs = [lead?.shape?.extra, support?.shape?.extra];
		const state: PerformanceState = {
			active: !!lead || !!support,
			voices: {
				lead: this.voice('lead', lead, fingers.lead),
				support: this.voice('support', support, fingers.support)
			},
			chord: this.harmony.notes.map((n) => n + this.conductor.transpose),
			chordName: transposeName(this.harmony.chord.name, this.conductor.transpose),
			scaleName: this.scale.name,
			transpose: this.conductor.transpose,
			keyName: keyName(this.conductor.transpose),
			mood: this.conductor.mood,
			sections: this.conductor.sections(),
			dials: this.readouts(),
			conducted: this.conductor.changed,
			grabbed: ROLES.flatMap((role) => {
				const dial = this.grabbed[role];
				return dial ? [dial] : [];
			}),
			bpm: this.conductor.bpm,
			energy: this.energy,
			volume: this.conductor.value('volume'),
			// The space between the hands is the room: close together is dry, far apart rings on.
			echo: apart === null ? 0.25 : clamp01((apart - 0.3) / 1.4) * 0.9,
			swell: this.swell,
			freeze: frozen,
			boost: this.boost,
			hueSpin: t < this.spinUntil,
			drive: signs.includes('Rock'),
			swing: signs.includes('Call'),
			warp: clamp01((this.warpUntil - t) / WARP_SECONDS),
			total,
			word: this.word,
			marks
		};
		return { state, events };
	}

	/** Every dial back to where the piece starts. */
	resetDials(): void {
		this.conductor.reset();
	}

	/** What each dial says now, for the stage to print. */
	private readouts(): Record<Dial, string> {
		const out = {} as Record<Dial, string>;
		for (const d of DIALS) out[d] = `${Math.round(this.conductor.value(d) * 100)}%`;
		out.tempo = `${this.conductor.bpm} bpm`;
		out.key = keyName(this.conductor.transpose);
		out.mood = this.scale.name.split(' ')[0];
		return out;
	}

	/** The note of a column for one hand: the second hand is a register lower. */
	private laneNote(role: Role, lane: number, octave: number): number {
		return (
			LEAD_BASE +
			this.conductor.transpose +
			(role === 'support' ? SECOND_SHIFT : 0) +
			octave * 12 +
			laneSemis(lane, this.scale)
		);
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

	private readLetter(role: Role, hand: Hand | null, t: number, events: PerformanceEvent[]): void {
		const shape = hand?.shape;
		// An open hand, all five fingers out, is the space between words.
		const seen = shape ? (shape.count === 5 ? ' ' : shape.letter) : null;
		const held = this.letterHold[role].push(seen, t);
		if (held !== this.heldLetter[role]) {
			this.heldLetter[role] = held;
			this.letter[role] = null;
			if (held === ' ') this.space(t);
			else if (held) this.write(role, held, t, events);
		}
		const moved = this.motion[role].update(t, shape, hand?.trace);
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

	/** A space, once, and never first. */
	private space(t: number): void {
		if (this.word === '' || this.word.endsWith(' ')) return;
		this.word += ' ';
		this.wroteAt = t;
	}

	private write(role: Role | null, letter: string, t: number, events: PerformanceEvent[]): void {
		this.word = (this.word + letter).slice(-WORD_MAX);
		if (role) this.letter[role] = letter;
		this.lastTyped = { letter, t };
		this.wroteAt = t;
		// A is the first note, and the alphabet goes round the columns.
		const lane = (letter.charCodeAt(0) - 65) % melodySteps(this.scale);
		const event: PerformanceEvent = {
			type: 'letter',
			label: letter,
			note: this.laneNote(role ?? 'lead', lane, 0)
		};
		if (role) event.role = role;
		events.push(event);
	}

	private voice(role: Role, hand: Hand | null, fingers: number | null): Voice {
		const n = fingers ?? 0;
		const octave = hand?.gesture === 'Thumb_Up' ? 1 : hand?.gesture === 'Thumb_Down' ? -1 : 0;
		const lane = laneAt(hand ? clamp01((hand.x + 1) / 2) : 0.5, this.scale);
		const top = melodySteps(this.scale) - 1;
		return {
			present: !!hand,
			// A hand that holds a dial conducts: it does not also play.
			gate: n >= 4 && !this.grabbed[role],
			arp: n >= 1 && n <= 3 && !this.grabbed[role] ? (n as 1 | 2 | 3) : 0,
			note: this.laneNote(role, lane, octave),
			lane,
			run: RUN.map((up) => this.laneNote(role, Math.min(lane + up, top), octave)),
			x: hand ? hand.x : role === 'lead' ? 0.4 : -0.4,
			cutoff: hand ? clamp01((hand.y + 1) / 2) : 0.5,
			octave,
			fingers,
			letter: this.letter[role]
		};
	}
}

/** MIDI note number to frequency in Hz (A4 = 69 = 440 Hz). */
export const midiToHz = (midi: number) => 440 * Math.pow(2, (midi - 69) / 12);

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const midiName = (midi: number) =>
	`${NOTE_NAMES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;
