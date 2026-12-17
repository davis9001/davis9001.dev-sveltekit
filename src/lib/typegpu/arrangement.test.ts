import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
	BARS_PER_SCALE,
	BASS_DRIVES,
	BASS_LOW,
	BASS_MOVES,
	DRUM_ENTERS,
	GROOVE,
	KEYS_STAB,
	STEPS_PER_BAR,
	STEPS_PER_CHORD,
	SWING,
	TUNE_HIGH,
	TUNE_LOW,
	VOICING_LOW,
	bassNote,
	bassRoot,
	chordClasses,
	drumHits,
	hash01,
	keysAt,
	swingDelay,
	transitionAt,
	tuneFor,
	voicing,
	type Drum
} from './arrangement';
import { KEY_ROOT, SCALES, harmonyAt, type Chord } from './performance';

const mod12 = (n: number) => ((n % 12) + 12) % 12;
const everyChord = SCALES.flatMap((scale) => scale.progression.map((chord) => ({ scale, chord })));
const anyChord = fc.constantFrom(...everyChord.map((c) => c.chord));
const anyStep = fc.integer({ min: 0, max: 20000 });
const anyEnergy = fc.double({ min: 0, max: 1, noNaN: true });
const notANumber = [NaN, -1, -Infinity, Infinity];

describe('the chords fit their scales', () => {
	it('every chord uses only notes of its scale', () => {
		for (const { scale, chord } of everyChord) {
			// The pentatonic scales are played over the seven-note scale they come from.
			const full =
				scale.semis.length === 5
					? scale.semis.includes(3)
						? [0, 2, 3, 5, 7, 8, 10]
						: [0, 2, 4, 5, 7, 9, 11]
					: scale.semis;
			const allowed = full.map((s) => mod12(KEY_ROOT + s));
			for (const pc of chordClasses(chord))
				expect(allowed, `${chord.name} in ${scale.name}`).toContain(pc);
		}
	});

	it('every chord shares a note with the scale the melody plays', () => {
		for (const { scale, chord } of everyChord) {
			const melody = scale.semis.map((s) => mod12(KEY_ROOT + s));
			expect(chordClasses(chord).some((pc) => melody.includes(pc))).toBe(true);
		}
	});
});

describe('voicing: the chord without its root, in one fixed octave', () => {
	it('plays Am9 as G B C E', () => {
		expect(voicing(SCALES[0].progression[0])).toEqual([55, 59, 60, 64]);
	});

	it('property: every note is a chord tone inside the octave, lowest first, none twice', () => {
		fc.assert(
			fc.property(anyChord, (chord) => {
				const notes = voicing(chord);
				const classes = chordClasses(chord);
				expect(notes.length).toBeGreaterThanOrEqual(3);
				expect(new Set(notes).size).toBe(notes.length);
				expect([...notes].sort((a, b) => a - b)).toEqual(notes);
				for (const n of notes) {
					expect(n).toBeGreaterThanOrEqual(VOICING_LOW);
					expect(n).toBeLessThan(VOICING_LOW + 12);
					expect(classes).toContain(mod12(n));
				}
			})
		);
	});

	it('property: a note two chords share does not move', () => {
		fc.assert(
			fc.property(anyChord, anyChord, (a, b) => {
				const second = voicing(b);
				for (const n of voicing(a))
					if (second.some((m) => mod12(m) === mod12(n))) expect(second).toContain(n);
			})
		);
	});

	it('leaves the root to the bass, unless the root is also a colour note', () => {
		const odd: Chord = { name: 'x', rootOffset: 0, intervals: [0, 4, 7], colour: [12] };
		expect(voicing(odd).map(mod12)).toContain(mod12(KEY_ROOT));
		for (const { chord } of everyChord)
			expect(voicing(chord).map(mod12)).not.toContain(mod12(KEY_ROOT + chord.rootOffset));
	});
});

describe('bass: the root, its fifth and its octave', () => {
	it('property: the root is in the bass octave and is the chord root', () => {
		fc.assert(
			fc.property(anyChord, (chord) => {
				const root = bassRoot(chord);
				expect(root).toBeGreaterThanOrEqual(BASS_LOW);
				expect(root).toBeLessThan(BASS_LOW + 12);
				expect(mod12(root)).toBe(mod12(KEY_ROOT + chord.rootOffset));
			})
		);
	});

	it('property: every note is the root, a fifth or an octave over it, and fits before the bar ends', () => {
		fc.assert(
			fc.property(anyStep, anyEnergy, anyChord, (step, energy, chord) => {
				const n = bassNote(step, energy, chord);
				if (!n) return;
				expect([0, 7, 12]).toContain(n.note - bassRoot(chord));
				expect(n.vel).toBeGreaterThan(0);
				expect(n.vel).toBeLessThanOrEqual(1);
				expect(n.steps).toBeGreaterThan(0);
				expect((step % STEPS_PER_BAR) + n.steps).toBeLessThanOrEqual(STEPS_PER_BAR);
			})
		);
	});

	it('is one long root a bar while the band is quiet', () => {
		const chord = SCALES[0].progression[0];
		const bar = Array.from({ length: STEPS_PER_BAR }, (_, s) => bassNote(s, BASS_MOVES, chord));
		expect(bar.filter(Boolean)).toHaveLength(1);
		expect(bar[0]).toEqual({ note: bassRoot(chord), vel: 0.5, steps: 13 });
	});

	it('plays more notes as the band fills up, and always starts the bar on the root', () => {
		const chord = SCALES[0].progression[1];
		const count = (energy: number, from: number) =>
			Array.from({ length: STEPS_PER_BAR }, (_, s) => bassNote(from + s, energy, chord)).filter(
				Boolean
			).length;
		for (const from of [0, STEPS_PER_BAR]) {
			expect(count(0.1, from)).toBeLessThan(count(0.4, from));
			expect(count(0.4, from)).toBeLessThan(count(BASS_DRIVES + 0.1, from));
			for (const energy of [0, 0.4, 1])
				expect(bassNote(from, energy, chord)?.note).toBe(bassRoot(chord));
		}
	});

	it('does not play two notes at once', () => {
		const chord = SCALES[0].progression[0];
		for (const energy of [0.1, 0.4, 1]) {
			let free = 0;
			for (let step = 0; step < STEPS_PER_BAR * 2; step++) {
				const n = bassNote(step, energy, chord);
				if (!n) continue;
				expect(step, `energy ${energy}, step ${step}`).toBeGreaterThanOrEqual(free);
				free = step + n.steps;
			}
		}
	});
});

describe('drums: each one comes in at its own energy and stays', () => {
	const drumsOf = (step: number, energy: number) => drumHits(step, energy).map((h) => h.drum);

	it('is silent with no energy', () => {
		for (let step = 0; step < STEPS_PER_BAR * 8; step++) expect(drumHits(step, 0)).toEqual([]);
	});

	it('puts the kick on every beat once it is in', () => {
		for (let step = 0; step < STEPS_PER_BAR * 8; step += 4)
			expect(drumsOf(step, DRUM_ENTERS.kick + 0.01)).toEqual(['kick']);
	});

	it('puts the clap on beats two and four', () => {
		const claps = Array.from({ length: STEPS_PER_BAR }, (_, s) => s).filter((s) =>
			drumsOf(s, 0.6).includes('clap')
		);
		expect(claps).toEqual([4, 12]);
	});

	it('property: a drum does not play under the energy it comes in at', () => {
		fc.assert(
			fc.property(anyStep, anyEnergy, (step, energy) => {
				for (const h of drumHits(step, energy)) {
					expect(energy).toBeGreaterThan(DRUM_ENTERS[h.drum]);
					expect(h.vel).toBeGreaterThan(0);
					expect(h.vel).toBeLessThanOrEqual(1);
				}
			})
		);
	});

	it('property: more energy never takes a drum away from a step', () => {
		fc.assert(
			fc.property(anyStep, anyEnergy, anyEnergy, (step, a, b) => {
				const [low, high] = a < b ? [a, b] : [b, a];
				const more = new Set<Drum>(drumsOf(step, high));
				for (const drum of drumsOf(step, low)) expect(more.has(drum)).toBe(true);
			})
		);
	});

	it('rolls the snare, louder and louder, at the end of every eight bars', () => {
		const lastBar = 7 * STEPS_PER_BAR;
		const roll = [8, 9, 10, 11, 13, 14, 15].map(
			(s) => drumHits(lastBar + s, 1).find((h) => h.drum === 'snare')?.vel ?? 0
		);
		for (let i = 1; i < roll.length; i++) expect(roll[i]).toBeGreaterThan(roll[i - 1]);
		// No roll in a bar that is not the last of eight.
		expect(drumsOf(8, 1)).not.toContain('snare');
	});

	it('adds a kick before the third beat of every second bar when the band is full', () => {
		expect(drumsOf(STEPS_PER_BAR + 7, 1)).toContain('kick');
		expect(drumsOf(7, 1)).not.toContain('kick');
		expect(drumsOf(STEPS_PER_BAR + 7, 0.7)).not.toContain('kick');
	});

	it('takes an energy or a step that is no number as 0', () => {
		for (const bad of notANumber.slice(0, 3)) {
			expect(drumHits(4, bad as number)).toEqual([]);
			expect(drumHits(bad as number, 1)).toEqual(drumHits(0, 1));
		}
		expect(drumHits(4, 7)).toEqual(drumHits(4, 1));
	});
});

describe('keys: ring the new chord, stab off the beat', () => {
	it('rings on the first step of every chord, at any energy', () => {
		for (const energy of [0, 0.5, 1])
			for (let chord = 0; chord < 6; chord++)
				expect(keysAt(chord * STEPS_PER_CHORD, energy)).toEqual({ vel: 0.7, long: true });
	});

	it('stabs only once the band is in, and never on a beat', () => {
		for (let step = 1; step < STEPS_PER_CHORD; step++) {
			expect(keysAt(step, KEYS_STAB)).toBeNull();
			const stab = keysAt(step, 1);
			if (stab) {
				expect(stab.long).toBe(false);
				expect(step % 4).not.toBe(0);
			}
		}
		expect(keysAt(3, 1)).toEqual({ vel: 0.75, long: false });
	});
});

describe('the tune that plays with no hand in view', () => {
	it('property: every note is in the scale and in range, and the first is a chord tone', () => {
		fc.assert(
			fc.property(fc.integer({ min: 0, max: 4000 }), (chordIndex) => {
				const harmony = harmonyAt(chordIndex * 2);
				const tune = tuneFor(chordIndex, harmony);
				const scale = harmony.scale.semis.map((s) => mod12(KEY_ROOT + s));
				expect(tune.size).toBeGreaterThanOrEqual(5);
				const starts = [...tune.keys()];
				expect([...starts].sort((a, b) => a - b)).toEqual(starts);
				starts.forEach((at, i) => {
					const n = tune.get(at)!;
					expect(at).toBeLessThan(STEPS_PER_CHORD);
					expect(scale).toContain(mod12(n.note));
					expect(n.note).toBeGreaterThanOrEqual(TUNE_LOW);
					expect(n.note).toBeLessThanOrEqual(TUNE_HIGH);
					expect(n.vel).toBeGreaterThan(0);
					expect(n.vel).toBeLessThanOrEqual(1);
					// A note ends before the next one starts, and before the chord does.
					expect(at + n.steps).toBeLessThanOrEqual(starts[i + 1] ?? STEPS_PER_CHORD);
				});
				expect(chordClasses(harmony.chord)).toContain(mod12(tune.get(starts[0])!.note));
			})
		);
	});

	it('is the same tune for the same chord, and not one tune for every chord', () => {
		const harmony = harmonyAt(0);
		expect(tuneFor(3, harmony)).toEqual(tuneFor(3, harmony));
		const tunes = new Set(
			Array.from({ length: 12 }, (_, i) =>
				JSON.stringify([...tuneFor(i, harmonyAt(i * 2)).entries()])
			)
		);
		expect(tunes.size).toBeGreaterThan(6);
	});

	it('property: it moves by one or two steps of the scale', () => {
		fc.assert(
			fc.property(fc.integer({ min: 0, max: 4000 }), (chordIndex) => {
				const notes = [...tuneFor(chordIndex, harmonyAt(chordIndex * 2)).values()].map(
					(n) => n.note
				);
				for (let i = 1; i < notes.length; i++) {
					const jump = Math.abs(notes[i] - notes[i - 1]);
					expect(jump).toBeGreaterThan(0);
					// Two steps of a pentatonic scale are at most a fifth.
					expect(jump).toBeLessThanOrEqual(7);
				}
			})
		);
	});

	it('starts on the first column for a chord that has no note of the scale', () => {
		const harmony = harmonyAt(0);
		const outside: Chord = { name: 'x', rootOffset: 1, intervals: [0], colour: [] };
		const tune = tuneFor(0, { ...harmony, chord: outside });
		expect(tune.values().next().value?.note).toBe(TUNE_LOW);
	});
});

describe('hash01', () => {
	it('property: 0 or more, under 1, and the same for the same numbers', () => {
		fc.assert(
			fc.property(fc.integer(), fc.integer(), (a, b) => {
				const h = hash01(a, b);
				expect(h).toBeGreaterThanOrEqual(0);
				expect(h).toBeLessThan(1);
				expect(hash01(a, b)).toBe(h);
			})
		);
	});

	it('spreads its values', () => {
		const values = Array.from({ length: 400 }, (_, i) => hash01(i, 1));
		const mean = values.reduce((a, b) => a + b, 0) / values.length;
		expect(mean).toBeGreaterThan(0.4);
		expect(mean).toBeLessThan(0.6);
		expect(new Set(values.map((v) => Math.floor(v * 10))).size).toBe(10);
	});
});

describe('transitions: a rise before the scale changes, a hit when it does', () => {
	it('hits on the first step of each scale and rises two bars before', () => {
		expect(transitionAt(0)).toBe('impact');
		expect(transitionAt(BARS_PER_SCALE * STEPS_PER_BAR)).toBe('impact');
		expect(transitionAt((BARS_PER_SCALE - 2) * STEPS_PER_BAR)).toBe('riser');
		expect(transitionAt(STEPS_PER_BAR)).toBeNull();
		expect(transitionAt(1)).toBeNull();
	});

	it('property: the scale changes exactly where the hit is', () => {
		fc.assert(
			fc.property(fc.integer({ min: 1, max: 2000 }), (bar) => {
				const changed = harmonyAt(bar).scale !== harmonyAt(bar - 1).scale;
				expect(transitionAt(bar * STEPS_PER_BAR) === 'impact').toBe(changed);
			})
		);
	});
});

describe('swing', () => {
	it('property: only the off sixteenths are late, and by less than half a sixteenth', () => {
		fc.assert(
			fc.property(
				anyStep,
				fc.double({ min: 0.05, max: 0.5, noNaN: true }),
				fc.boolean(),
				(step, sixteenth, swing) => {
					const late = swingDelay(step, sixteenth, swing);
					if (step % 2 === 0) expect(late).toBe(0);
					else expect(late).toBeCloseTo(sixteenth * (swing ? SWING : GROOVE), 10);
					expect(late).toBeLessThan(sixteenth / 2);
				}
			)
		);
	});
});
