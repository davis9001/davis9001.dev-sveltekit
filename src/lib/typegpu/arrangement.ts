/**
 * What the band plays, with no audio in it: which notes and which drums fall on a sixteenth, for a
 * given chord and a given `energy`. `instrument.ts` asks these rules at every step and makes the
 * sound. A step is a sixteenth note counted from 0 when the music starts; 16 steps are a bar.
 *
 *   The chord is played without its root, each note at its one place in a fixed octave. So a note
 *   that two chords share stays where it is, and the others move by a step or two.
 *   The bass has the root, and only the root, its fifth and its octave.
 *   A part that has come in stays in as `energy` goes up. Nothing drops out on the way up.
 *   With no hand in view, a short tune plays from the notes of the scale. It starts each chord on
 *   one of the chord's own notes.
 */
import {
	BARS_PER_CHORD,
	CHORDS_PER_SCALE,
	KEY_ROOT,
	LEAD_BASE,
	laneNotes,
	type Chord,
	type Harmony
} from './performance';

export const STEPS_PER_BAR = 16;
export const STEPS_PER_CHORD = STEPS_PER_BAR * BARS_PER_CHORD;
/** The scale changes after this many bars. */
export const BARS_PER_SCALE = BARS_PER_CHORD * CHORDS_PER_SCALE;

const mod = (n: number, m: number) => ((n % m) + m) % m;
const clamp01 = (v: number) => (Number.isFinite(v) ? Math.min(Math.max(v, 0), 1) : 0);
/** A whole step number, 0 or more, from any number. */
const stepOf = (step: number) => (Number.isFinite(step) && step > 0 ? Math.floor(step) : 0);

/** The lowest note of the chord's octave: G3. Every chord note is in the twelve semitones from here. */
export const VOICING_LOW = 55;
/** The lowest note the bass plays: E1. Every root is in the twelve semitones from here. */
export const BASS_LOW = 28;

/** Every tone of a chord, the root included, as pitch classes 0..11 (0 is C). */
export function chordClasses(chord: Chord): number[] {
	return [...chord.intervals, ...chord.colour].map((i) => mod(KEY_ROOT + chord.rootOffset + i, 12));
}

/**
 * The chord as the keys and the pad play it: no root, lowest note first. Each tone has one place
 * in the octave above `VOICING_LOW`, so the chords lead into each other.
 */
export function voicing(chord: Chord): number[] {
	const tones = [...chord.intervals.slice(1), ...chord.colour];
	const notes = tones.map(
		(i) => VOICING_LOW + mod(KEY_ROOT + chord.rootOffset + i - VOICING_LOW, 12)
	);
	return [...new Set(notes)].sort((a, b) => a - b);
}

/** The root of a chord, where the bass plays it. */
export function bassRoot(chord: Chord): number {
	return BASS_LOW + mod(KEY_ROOT + chord.rootOffset - BASS_LOW, 12);
}

export type Drum = 'kick' | 'clap' | 'snare' | 'hat' | 'openHat' | 'shaker' | 'rim';
export interface DrumHit {
	drum: Drum;
	/** 0..1, how hard. */
	vel: number;
}

/** The energy at which each drum comes in. */
export const DRUM_ENTERS: Record<Drum, number> = {
	kick: 0.12,
	hat: 0.3,
	rim: 0.4,
	clap: 0.55,
	snare: 0.55,
	shaker: 0.65,
	openHat: 0.8
};

const HAT_SIXTEENTHS = [0.38, 0.2, 0.9, 0.3];
const SHAKER_SIXTEENTHS = [0.55, 0.25, 0.75, 0.35];

/**
 * The drums of one step. Each drum comes in at its own energy and stays. The last half bar of
 * every eight bars is a fill: a roll on the snare that gets louder.
 */
export function drumHits(step: number, energy: number): DrumHit[] {
	const at = stepOf(step);
	const s = at % STEPS_PER_BAR;
	const bar = Math.floor(at / STEPS_PER_BAR);
	const e = clamp01(energy);
	const on = (drum: Drum) => e > DRUM_ENTERS[drum];
	const hits: DrumHit[] = [];
	if (on('kick')) {
		if (s % 4 === 0) hits.push({ drum: 'kick', vel: 0.8 + e * 0.2 });
		// A push into the third beat, every second bar, once the band is full.
		else if (e > 0.75 && bar % 2 === 1 && s === 7) hits.push({ drum: 'kick', vel: 0.6 });
	}
	if (on('hat')) {
		// Off the beat at first, then every sixteenth.
		if (s % 4 === 2) hits.push({ drum: 'hat', vel: 0.9 });
		else if (e > 0.45) hits.push({ drum: 'hat', vel: HAT_SIXTEENTHS[s % 4] });
	}
	if (on('rim')) {
		if (s === 4 || s === 12) hits.push({ drum: 'rim', vel: 0.7 });
		else if (e > 0.65 && (s === 7 || (s === 14 && bar % 2 === 1)))
			hits.push({ drum: 'rim', vel: 0.5 });
	}
	if (on('clap') && (s === 4 || s === 12)) {
		hits.push({ drum: 'clap', vel: 0.9 });
		hits.push({ drum: 'snare', vel: 0.6 });
	}
	if (on('shaker')) hits.push({ drum: 'shaker', vel: SHAKER_SIXTEENTHS[s % 4] });
	if (on('openHat') && s % 4 === 2) hits.push({ drum: 'openHat', vel: 0.7 });
	if (on('snare') && bar % 8 === 7 && s >= 8 && s !== 12)
		hits.push({ drum: 'snare', vel: 0.25 + ((s - 8) / 8) * 0.65 });
	return hits;
}

export interface Note {
	/** MIDI. */
	note: number;
	/** 0..1, how hard. */
	vel: number;
	/** How long it is held, in sixteenths. */
	steps: number;
}

/** Bass lines of one bar: step -> [semitones above the root, length in sixteenths, how hard]. */
type BassBar = Record<number, [number, number, number]>;
const BASS_WALK: BassBar[] = [
	{
		0: [0, 3, 1],
		3: [0, 2, 0.7],
		6: [12, 2, 0.8],
		8: [0, 2, 0.9],
		10: [7, 2, 0.7],
		13: [0, 2, 0.8]
	},
	{
		0: [0, 3, 1],
		3: [0, 2, 0.7],
		6: [12, 2, 0.8],
		8: [0, 2, 0.9],
		11: [7, 2, 0.75],
		14: [12, 2, 0.85]
	}
];
const BASS_DRIVE: BassBar[] = [
	{
		0: [0, 2, 1],
		2: [0, 1, 0.6],
		3: [0, 2, 0.8],
		6: [12, 1, 0.85],
		7: [0, 2, 0.7],
		10: [0, 1, 0.8],
		11: [7, 2, 0.75],
		14: [12, 1, 0.85],
		15: [0, 1, 0.6]
	},
	{
		0: [0, 2, 1],
		2: [0, 1, 0.6],
		3: [0, 2, 0.8],
		6: [12, 1, 0.85],
		7: [0, 2, 0.7],
		10: [7, 1, 0.8],
		11: [12, 2, 0.8],
		14: [7, 1, 0.8],
		15: [12, 1, 0.7]
	}
];
/** The energy above which the bass moves, and above which it drives. */
export const BASS_MOVES = 0.2;
export const BASS_DRIVES = 0.6;

/** The bass note that starts on a step, or null. With the band quiet it is one long root a bar. */
export function bassNote(step: number, energy: number, chord: Chord): Note | null {
	const at = stepOf(step);
	const s = at % STEPS_PER_BAR;
	const bar = Math.floor(at / STEPS_PER_BAR);
	const e = clamp01(energy);
	const root = bassRoot(chord);
	if (e <= BASS_MOVES) return s === 0 ? { note: root, vel: 0.5, steps: 13 } : null;
	const line = (e > BASS_DRIVES ? BASS_DRIVE : BASS_WALK)[bar % 2][s];
	return line ? { note: root + line[0], vel: line[2], steps: line[1] } : null;
}

export interface Stab {
	/** 0..1, how hard. */
	vel: number;
	/** True for the chord that rings when the harmony changes; false for a short stab. */
	long: boolean;
}

/** The steps of a bar the keys stab on, off the beat, and how hard. */
const STABS: Record<number, number> = { 3: 0.75, 6: 0.55, 10: 0.8, 14: 0.5 };
export const KEYS_STAB = 0.3;

/** What the keys do on a step: ring the new chord, stab it, or nothing. */
export function keysAt(step: number, energy: number): Stab | null {
	const at = stepOf(step);
	if (at % STEPS_PER_CHORD === 0) return { vel: 0.7, long: true };
	const vel = STABS[at % STEPS_PER_BAR];
	return clamp01(energy) > KEYS_STAB && vel !== undefined ? { vel, long: false } : null;
}

/** A number 0..1 made from two whole numbers: the same in, the same out. */
export function hash01(a: number, b: number): number {
	let h = Math.imul(a | 0, 0x9e3779b1) ^ Math.imul((b | 0) + 0x7f4a7c15, 0x85ebca6b);
	h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
	h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
	return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

/** Where the notes of a tune fall in the two bars of a chord, in sixteenths. */
const TUNE_RHYTHMS = [
	[0, 3, 6, 10, 16, 22],
	[2, 6, 8, 14, 19, 22, 24],
	[0, 4, 7, 12, 20, 26],
	[0, 6, 11, 14, 18, 24, 27]
];
const TUNE_MOVES = [-2, -1, -1, 1, 1, 2];
/** The tune stays in the columns from 0 to this one: an octave and a little more. */
const TUNE_TOP_LANE = 7;

/**
 * The tune that plays while no hand is in view: the notes of the two bars of one chord, by the
 * step they start on. It walks up and down the scale from a note of the chord.
 */
export function tuneFor(chordIndex: number, harmony: Harmony): Map<number, Note> {
	const index = stepOf(chordIndex);
	const lanes = laneNotes(harmony.scale, 0).slice(0, TUNE_TOP_LANE + 1);
	const classes = chordClasses(harmony.chord);
	const home = lanes.map((_, i) => i).filter((i) => classes.includes(mod(lanes[i], 12)));
	// A scale always shares a note with a chord of its own progression. This is for a chord that
	// is not from the scale.
	const starts = home.length ? home : [0];
	const rhythm = TUNE_RHYTHMS[Math.floor(hash01(index, 1) * TUNE_RHYTHMS.length)];
	const tune = new Map<number, Note>();
	let lane = starts[Math.floor(hash01(index, 2) * starts.length)];
	rhythm.forEach((at, i) => {
		if (i > 0) {
			const move = TUNE_MOVES[Math.floor(hash01(index, 10 + i) * TUNE_MOVES.length)];
			const to = lane + move;
			// At the top or the bottom it turns round.
			lane = to < 0 || to >= lanes.length ? lane - move : to;
		}
		const until = rhythm[i + 1] ?? STEPS_PER_CHORD;
		tune.set(at, {
			note: lanes[lane],
			vel: 0.55 + hash01(index, 40 + i) * 0.35,
			steps: Math.min(until - at, 6)
		});
	});
	return tune;
}

/** The lowest and the highest note the tune can play. */
export const TUNE_LOW = LEAD_BASE;
export const TUNE_HIGH = LEAD_BASE + 24;

/** The moments that mark a change of scale. */
export type Transition = 'riser' | 'impact';

/** A rise for the two bars before the scale changes, and a hit when it does. */
export function transitionAt(step: number): Transition | null {
	const at = stepOf(step);
	if (at % STEPS_PER_BAR !== 0) return null;
	const bar = Math.floor(at / STEPS_PER_BAR) % BARS_PER_SCALE;
	return bar === 0 ? 'impact' : bar === BARS_PER_SCALE - 2 ? 'riser' : null;
}

/** How late the off sixteenths come when nobody asks for swing, as a share of a sixteenth. */
export const GROOVE = 0.1;
/** The same, under the shaka. */
export const SWING = 0.34;

/** How many seconds late a step sounds. Only the off sixteenths are late. */
export function swingDelay(step: number, sixteenth: number, swing: boolean): number {
	return stepOf(step) % 2 === 1 ? sixteenth * (swing ? SWING : GROOVE) : 0;
}
