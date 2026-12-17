import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import type { GestureName, Hand, Hands } from './gestures';
import {
	BPM_MAX,
	BPM_MIN,
	KEY_ROOT,
	LEAD_BASE,
	OCTAVE_MAX,
	OCTAVE_MIN,
	Performance,
	SCALES,
	laneAt,
	laneNotes,
	melodySteps,
	midiName,
	midiToHz,
	quantizeToScale,
	type PerformanceEvent
} from './performance';

const hand = (gesture: GestureName, x = 0, y = 0): Hand => ({ gesture, x, y });
const lead = (gesture: GestureName, x = 0, y = 0): Hands => ({
	lead: hand(gesture, x, y),
	support: null
});
const both = (l: GestureName, s: GestureName, lx = 0.5, sx = -0.5): Hands => ({
	lead: hand(l, lx),
	support: hand(s, sx)
});

/** Plays a list of [hands, seconds-since-last] steps and collects every event. */
function play(p: Performance, steps: Array<[Hands, number]>, start = 0) {
	let t = start;
	const events: PerformanceEvent[] = [];
	let state = p.update({ lead: null, support: null }, t).state;
	for (const [hands, dt] of steps) {
		t += dt;
		const r = p.update(hands, t);
		events.push(...r.events);
		state = r.state;
	}
	return { events, state, t };
}
const none: Hands = { lead: null, support: null };
/** `seconds` of the same hands, in 0.1 s steps (one step is capped at 0.25 s, as on a stalled tab). */
const hold = (hands: Hands, seconds: number): Array<[Hands, number]> =>
	Array.from({ length: Math.round(seconds * 10) }, () => [hands, 0.1]);
const combos = (events: PerformanceEvent[]) =>
	events.filter((e) => e.type === 'combo').map((e) => e.combo);

describe('quantizeToScale', () => {
	it('starts on the root and ends on the top root', () => {
		for (const scale of SCALES) {
			expect(quantizeToScale(0, scale)).toBe(0);
			expect(quantizeToScale(1, scale)).toBe(24);
		}
	});

	it('handles junk input', () => {
		expect(quantizeToScale(NaN, SCALES[0])).toBe(0);
		expect(quantizeToScale(-5, SCALES[0])).toBe(0);
		expect(quantizeToScale(9, SCALES[0])).toBe(24);
	});

	it('property: always a note of the scale, never falling as x rises', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 0, max: SCALES.length - 1 }),
				fc.double({ min: 0, max: 1, noNaN: true }),
				fc.double({ min: 0, max: 1, noNaN: true }),
				(si, a, b) => {
					const scale = SCALES[si];
					const lo = quantizeToScale(Math.min(a, b), scale);
					const hi = quantizeToScale(Math.max(a, b), scale);
					const inScale = scale.semis.includes(hi % 12) || hi === 24;
					return inScale && lo <= hi && hi <= 24;
				}
			)
		);
	});

	it('uses every step of the width', () => {
		const scale = SCALES[0];
		const seen = new Set<number>();
		const steps = melodySteps(scale);
		for (let i = 0; i < steps; i++) seen.add(quantizeToScale((i + 0.5) / steps, scale));
		expect(seen.size).toBe(steps);
	});
});

describe('note names and pitch', () => {
	it('knows A4 is 440 Hz and A2 is the key root', () => {
		expect(midiToHz(69)).toBeCloseTo(440, 6);
		expect(midiName(69)).toBe('A4');
		expect(midiName(KEY_ROOT)).toBe('A2');
		expect(midiName(61)).toBe('C#4');
	});
});

describe('Performance: playing', () => {
	it('is idle with no hands, and speaks softly by default', () => {
		const { state } = play(new Performance(), [[none, 0.016]]);
		expect(state.active).toBe(false);
		expect(state.gate).toBe(false);
		expect(state.volume).toBe(0.75);
		expect(state.chordName).toBe('Am');
		expect(state.scaleName).toBe('Minor pentatonic');
	});

	it('sounds the melody on an open palm only', () => {
		const p = new Performance();
		expect(play(p, [[lead('Open_Palm'), 0.016]]).state.gate).toBe(true);
		expect(play(p, [[lead('Closed_Fist'), 0.016]]).state.gate).toBe(false);
		expect(play(p, [[lead('Victory'), 0.016]]).state.gate).toBe(false);
	});

	it('arpeggiates on pointing up', () => {
		const { state } = play(new Performance(), [[lead('Pointing_Up'), 0.016]]);
		expect(state.arp).toBe(true);
		expect(state.gate).toBe(false);
	});

	it('maps the lead hand to pitch and brightness', () => {
		const p = new Performance();
		const low = play(p, [[lead('Open_Palm', -1, -1), 0.016]]).state;
		const high = play(p, [[lead('Open_Palm', 1, 1), 0.016]]).state;
		expect(low.note).toBe(LEAD_BASE);
		expect(high.note).toBe(LEAD_BASE + 24);
		expect(low.cutoff).toBe(0);
		expect(high.cutoff).toBe(1);
	});

	it('maps the support hand to volume and echo', () => {
		const p = new Performance();
		const quiet = play(p, [
			[{ lead: hand('Open_Palm'), support: hand('Open_Palm', -1, -1) }, 0.016]
		]).state;
		const loud = play(p, [
			[{ lead: hand('Open_Palm'), support: hand('Open_Palm', 1, 1) }, 0.016]
		]).state;
		expect(quiet.volume).toBeLessThan(0.2);
		expect(loud.volume).toBe(1);
		expect(quiet.echo).toBe(0);
		expect(loud.echo).toBe(1);
	});
});

describe('Performance: single gestures', () => {
	it('victory on the lead hand moves to the next chord, wrapping round', () => {
		const p = new Performance();
		const names: string[] = [];
		for (let i = 0; i < 5; i++) {
			const r = play(p, [
				[lead('Victory'), 0.1],
				[lead('Open_Palm'), 0.1]
			]);
			names.push(r.state.chordName);
		}
		expect(names).toEqual(['F', 'C', 'G', 'Am', 'F']);
	});

	it('fires an action once per gesture, not every frame', () => {
		const p = new Performance();
		const r = play(
			p,
			Array.from({ length: 20 }, () => [lead('Victory'), 0.016] as [Hands, number])
		);
		expect(r.events.filter((e) => e.type === 'chord')).toHaveLength(1);
	});

	it('builds chords from the key root', () => {
		const { state } = play(new Performance(), [[lead('Open_Palm'), 0.016]]);
		expect(state.chord).toEqual([KEY_ROOT, KEY_ROOT + 3, KEY_ROOT + 7]);
	});

	it('thumbs move the octave, within limits', () => {
		const p = new Performance();
		let state = play(p, [[none, 0.1]]).state;
		for (let i = 0; i < 4; i++)
			state = play(p, [
				[lead('Thumb_Up'), 0.5],
				[lead('Open_Palm'), 0.5]
			]).state;
		expect(state.octave).toBe(OCTAVE_MAX);
		for (let i = 0; i < 6; i++)
			state = play(p, [
				[lead('Thumb_Down'), 0.5],
				[lead('Open_Palm'), 0.5]
			]).state;
		expect(state.octave).toBe(OCTAVE_MIN);
	});

	it('the support hand changes scale and tempo', () => {
		const p = new Performance();
		const a = play(p, [
			[{ lead: hand('Open_Palm'), support: hand('Victory', -0.5) }, 0.1],
			[{ lead: hand('Open_Palm'), support: hand('Open_Palm', -0.5) }, 0.1]
		]);
		expect(a.state.scaleName).toBe('Major pentatonic');
		expect(a.events.some((e) => e.type === 'scale')).toBe(true);
		const b = play(
			p,
			[
				[{ lead: hand('Open_Palm'), support: hand('Thumb_Up', -0.5) }, 0.1],
				[{ lead: hand('Open_Palm'), support: hand('Open_Palm', -0.5) }, 0.1]
			],
			1
		);
		expect(b.state.bpm).toBe(120);
		const c = play(
			p,
			[
				[{ lead: hand('Open_Palm'), support: hand('Thumb_Down', -0.5) }, 0.1],
				[{ lead: hand('Open_Palm'), support: hand('Open_Palm', -0.5) }, 0.1]
			],
			2
		);
		expect(c.state.bpm).toBe(110);
	});

	it('tempo stays within its limits', () => {
		const p = new Performance();
		let bpm = 0;
		for (let i = 0; i < 12; i++)
			bpm = play(p, [
				[{ lead: null, support: hand('Thumb_Up') }, 0.3],
				[{ lead: null, support: hand('Open_Palm') }, 0.3]
			]).state.bpm;
		expect(bpm).toBe(BPM_MAX);
		for (let i = 0; i < 20; i++)
			bpm = play(p, [
				[{ lead: null, support: hand('Thumb_Down') }, 0.3],
				[{ lead: null, support: hand('Open_Palm') }, 0.3]
			]).state.bpm;
		expect(bpm).toBe(BPM_MIN);
	});

	it('I-love-you toggles the drums from either hand', () => {
		const p = new Performance();
		expect(play(p, [[lead('ILoveYou'), 0.1]]).state.drums).toBe(true);
		play(p, [[lead('Open_Palm'), 0.1]]);
		expect(play(p, [[{ lead: null, support: hand('ILoveYou') }, 0.1]]).state.drums).toBe(false);
	});

	it('keeps the chord position valid when the scale changes', () => {
		const p = new Performance();
		for (let i = 0; i < 3; i++)
			play(p, [
				[lead('Victory'), 0.1],
				[lead('Open_Palm'), 0.1]
			]);
		for (let i = 0; i < SCALES.length; i++)
			play(p, [
				[{ lead: hand('Open_Palm'), support: hand('Victory') }, 0.1],
				[{ lead: hand('Open_Palm'), support: hand('Open_Palm') }, 0.1]
			]);
		expect(p.update(lead('Open_Palm'), 99).state.chord).toHaveLength(3);
	});
});

describe('Performance: combos', () => {
	it('Drop: a fist, then an open palm on the lead hand', () => {
		const r = play(new Performance(), [
			[lead('Closed_Fist'), 0.5],
			[lead('None'), 0.1],
			[lead('Open_Palm'), 0.1]
		]);
		expect(combos(r.events)).toEqual(['Drop']);
		expect(r.state.boost).toBeGreaterThan(0.8);
	});

	it('Drop does not fire if the fist ended long ago', () => {
		const r = play(new Performance(), [
			[lead('Closed_Fist'), 0.2],
			[none, 2],
			[lead('Open_Palm'), 0.1]
		]);
		expect(combos(r.events)).toEqual([]);
	});

	it('Rise: thumb up twice in quick succession', () => {
		const r = play(new Performance(), [
			[lead('Thumb_Up'), 0.1],
			[lead('Open_Palm'), 0.2],
			[lead('Thumb_Up'), 0.2]
		]);
		expect(combos(r.events)).toEqual(['Rise']);
	});

	it('Rise needs the two thumbs close together', () => {
		const r = play(new Performance(), [
			[lead('Thumb_Up'), 0.1],
			[lead('Open_Palm'), 2.5],
			[lead('Thumb_Up'), 0.2]
		]);
		expect(combos(r.events)).toEqual([]);
	});

	it('Prism: point, victory, open palm, and the colours spin for a while', () => {
		const p = new Performance();
		const r = play(p, [
			[lead('Pointing_Up'), 0.1],
			[lead('None'), 0.2],
			[lead('Victory'), 0.2],
			[lead('None'), 0.2],
			[lead('Open_Palm'), 0.2]
		]);
		expect(combos(r.events)).toEqual(['Prism']);
		expect(r.state.hueSpin).toBe(true);
		expect(play(p, hold(lead('Open_Palm'), 6), r.t).state.hueSpin).toBe(false);
	});

	it('Prism does not fire when the steps are too slow', () => {
		const r = play(new Performance(), [
			[lead('Pointing_Up'), 0.1],
			[lead('None'), 0.2],
			[lead('Victory'), 3.5],
			[lead('None'), 0.2],
			[lead('Open_Palm'), 0.2]
		]);
		expect(combos(r.events)).not.toContain('Prism');
	});

	it('Hype: I-love-you with both hands turns the drums on', () => {
		const r = play(new Performance(), [
			[{ lead: hand('ILoveYou'), support: null }, 0.1],
			[{ lead: hand('ILoveYou'), support: hand('ILoveYou', -0.5) }, 0.1]
		]);
		expect(combos(r.events)).toEqual(['Hype']);
		expect(r.state.drums).toBe(true);
	});

	it('Freeze: both fists, held, and it ends when they open', () => {
		const p = new Performance();
		const r = play(p, [[both('Closed_Fist', 'Closed_Fist'), 0.1]]);
		expect(combos(r.events)).toEqual(['Freeze']);
		expect(r.state.freeze).toBe(true);
		expect(play(p, [[both('Open_Palm', 'Closed_Fist'), 0.1]], r.t).state.freeze).toBe(false);
	});

	it('Swell: two open palms, the wider apart the bigger', () => {
		const p = new Performance();
		const nearHands = both('Open_Palm', 'Open_Palm', 0.1, -0.1);
		const farHands = both('Open_Palm', 'Open_Palm', 0.9, -0.9);
		const close = play(p, hold(nearHands, 3));
		const wide = play(p, hold(farHands, 3), close.t);
		expect(close.state.swell).toBeLessThan(0.05);
		expect(wide.state.swell).toBeGreaterThan(0.8);
		expect(combos(close.events)).toEqual(['Swell']);
		const after = play(p, hold(lead('Open_Palm'), 3), wide.t);
		expect(after.state.swell).toBeLessThan(0.05);
	});

	it('does not repeat the same combo inside its cooldown', () => {
		const r = play(new Performance(), [
			[lead('Closed_Fist'), 0.1],
			[lead('Open_Palm'), 0.1],
			[lead('Closed_Fist'), 0.1],
			[lead('Open_Palm'), 0.1]
		]);
		expect(combos(r.events)).toEqual(['Drop']);
	});

	it('the boost fades away', () => {
		const p = new Performance();
		const r = play(p, [
			[lead('Closed_Fist'), 0.1],
			[lead('Open_Palm'), 0.1]
		]);
		expect(play(p, hold(lead('Open_Palm'), 8), r.t).state.boost).toBeLessThan(0.01);
	});
});

describe('Performance: properties', () => {
	const gestureArb = fc.constantFrom<GestureName>(
		'None',
		'Closed_Fist',
		'Open_Palm',
		'Pointing_Up',
		'Thumb_Down',
		'Thumb_Up',
		'Victory',
		'ILoveYou'
	);
	const handArb = fc.option(
		fc.record({
			gesture: gestureArb,
			x: fc.double({ min: -1, max: 1, noNaN: true }),
			y: fc.double({ min: -1, max: 1, noNaN: true })
		}),
		{ nil: null }
	);

	it('whatever the hands do, the state stays musical', () => {
		fc.assert(
			fc.property(
				fc.array(fc.tuple(handArb, handArb, fc.double({ min: 0, max: 0.5, noNaN: true })), {
					minLength: 1,
					maxLength: 120
				}),
				(frames) => {
					const p = new Performance();
					let t = 0;
					for (const [l, s, dt] of frames) {
						t += dt;
						const { state } = p.update({ lead: l, support: s }, t);
						const ok =
							state.note >= LEAD_BASE + OCTAVE_MIN * 12 &&
							state.note <= LEAD_BASE + OCTAVE_MAX * 12 + 24 &&
							state.bpm >= BPM_MIN &&
							state.bpm <= BPM_MAX &&
							state.octave >= OCTAVE_MIN &&
							state.octave <= OCTAVE_MAX &&
							state.chord.length === 3 &&
							[state.cutoff, state.volume, state.echo, state.swell, state.boost].every(
								(v) => v >= 0 && v <= 1 && Number.isFinite(v)
							);
						if (!ok) return false;
					}
					return true;
				}
			)
		);
	});
});

describe('lanes', () => {
	it('cuts the screen into one column per melody note', () => {
		for (const scale of SCALES) {
			const steps = melodySteps(scale);
			expect(laneAt(0, scale)).toBe(0);
			expect(laneAt(1, scale)).toBe(steps - 1);
			expect(laneAt(0.5, scale)).toBe(Math.floor(steps / 2));
			expect(laneAt(NaN, scale)).toBe(0);
			expect(laneAt(-3, scale)).toBe(0);
			expect(laneAt(7, scale)).toBe(steps - 1);
		}
	});

	it('names the note of every column, rising, from the root to the root two octaves up', () => {
		for (const scale of SCALES) {
			const notes = laneNotes(scale, 0);
			expect(notes).toHaveLength(melodySteps(scale));
			expect(notes[0]).toBe(LEAD_BASE);
			expect(notes[notes.length - 1]).toBe(LEAD_BASE + 24);
			for (let i = 1; i < notes.length; i++) expect(notes[i]).toBeGreaterThan(notes[i - 1]);
			expect(laneNotes(scale, 1)).toEqual(notes.map((n) => n + 12));
		}
	});

	it('agrees with the note the performance plays', () => {
		fc.assert(
			fc.property(fc.double({ min: -1, max: 1, noNaN: true }), (x) => {
				const p = new Performance();
				const { state } = p.update(lead('Open_Palm', x), 0);
				return laneNotes(p.scale, state.octave)[state.lane] === state.note;
			})
		);
	});
});

describe('pinch, clap and loop', () => {
	const pinching = (x: number): Hands => ({
		lead: { gesture: 'None', x, y: 0, pinch: true },
		support: null
	});

	it('plucks the note under the lead hand, once per pinch', () => {
		const p = new Performance();
		const { events } = play(p, [
			[lead('None', 0.3), 0.1],
			[pinching(0.3), 0.1],
			[pinching(0.3), 0.1],
			[pinching(0.3), 0.1],
			[lead('None', 0.3), 0.1],
			[pinching(-1), 0.1]
		]);
		const plucks = events.filter((e) => e.type === 'pluck');
		expect(plucks).toHaveLength(2);
		expect(plucks[0].note).toBe(LEAD_BASE + quantizeToScale(0.65, SCALES[0]));
		expect(plucks[0].label).toBe(midiName(plucks[0].note!));
		expect(plucks[1].note).toBe(LEAD_BASE);
	});

	it('plucks in the octave the lead is in', () => {
		const p = new Performance();
		const { events } = play(p, [
			[lead('Thumb_Up', -1), 0.1],
			[lead('None', -1), 0.1],
			[pinching(-1), 0.1]
		]);
		expect(events.find((e) => e.type === 'pluck')?.note).toBe(LEAD_BASE + 12);
	});

	it('claps when the support hand pinches', () => {
		const p = new Performance();
		const hands = (pinch: boolean): Hands => ({
			lead: hand('None', 0.5),
			support: { gesture: 'None', x: -0.5, y: 0, pinch }
		});
		const { events } = play(p, [
			[hands(false), 0.1],
			[hands(true), 0.1],
			[hands(true), 0.1],
			[hands(false), 0.1],
			[hands(true), 0.1]
		]);
		expect(events.map((e) => e.type)).toEqual(['clap', 'clap']);
	});

	it('does not pluck again when a pinching hand comes back after it left', () => {
		const p = new Performance();
		const { events } = play(p, [
			[pinching(0), 0.1],
			[none, 0.1],
			[pinching(0), 0.1]
		]);
		expect(events.filter((e) => e.type === 'pluck')).toHaveLength(2);
	});

	it('asks for the loop when the support hand points up, and not when the lead does', () => {
		const p = new Performance();
		const { events } = play(p, [
			[both('Open_Palm', 'None'), 0.1],
			[both('Open_Palm', 'Pointing_Up'), 0.1],
			[both('Open_Palm', 'Pointing_Up'), 0.1],
			[both('Pointing_Up', 'None'), 0.1],
			[both('None', 'Pointing_Up'), 0.1]
		]);
		expect(events.filter((e) => e.type === 'loop')).toHaveLength(2);
	});
});
