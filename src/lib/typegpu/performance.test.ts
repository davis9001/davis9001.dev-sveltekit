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
	LETTER_HOLD,
	NUMBER_HOLD,
	WARP_SECONDS,
	WORD_MAX,
	type PerformanceEvent
} from './performance';
import type { Extra, HandShape } from './handshape';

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

const shaped = (over: Partial<HandShape>): HandShape => ({
	letter: null,
	confidence: 1,
	number: 0,
	count: 0,
	extra: null,
	fingers: [],
	thumbOut: false,
	...over
});
const fingersUp = (number: number, count = Math.min(number, 5)) => shaped({ number, count });
const letter = (l: string) => shaped({ letter: l });
const OPEN_HAND = shaped({ number: 5, count: 5 });
/** A lead hand with a shape, and maybe a support hand. */
const signing = (shape: HandShape | null, support: Hand | null = null, y = 0): Hands => ({
	lead: { gesture: 'None', x: 0, y, shape },
	support
});
const signed = (extra: Extra, gesture: GestureName = 'None'): Hand => ({
	gesture,
	x: 0,
	y: 0,
	shape: shaped({ extra })
});
const of = (events: PerformanceEvent[], type: PerformanceEvent['type']) =>
	events.filter((e) => e.type === type);

describe('Performance: more signs in the gestures mode', () => {
	it('turns the drive on and off with the horns of the lead hand', () => {
		const p = new Performance();
		const horns: Hands = { lead: signed('Rock'), support: null };
		// Holding it does nothing more.
		const a = play(p, [[horns, 0.1], ...hold(horns, 1)]);
		expect(of(a.events, 'drive').map((e) => e.label)).toEqual(['Drive on']);
		expect(a.events).toHaveLength(1);
		expect(a.state.drive).toBe(true);
		const b = play(
			p,
			[
				[lead('None'), 0.1],
				[horns, 0.1]
			],
			a.t + 1
		);
		expect(of(b.events, 'drive').map((e) => e.label)).toEqual(['Drive off']);
		expect(b.state.drive).toBe(false);
	});

	it('turns the swing on and off with the shaka of the lead hand', () => {
		const p = new Performance();
		const shaka: Hands = { lead: signed('Call'), support: null };
		const a = play(p, [[shaka, 0.1]]);
		expect(of(a.events, 'swing').map((e) => e.label)).toEqual(['Swing on']);
		expect(a.state.swing).toBe(true);
		const b = play(
			p,
			[
				[lead('None'), 0.1],
				[shaka, 0.1]
			],
			a.t
		);
		expect(of(b.events, 'swing').map((e) => e.label)).toEqual(['Swing off']);
	});

	it('leaves the drive and the swing to the lead hand', () => {
		const p = new Performance();
		const r = play(p, [
			[{ lead: hand('None'), support: signed('Rock') }, 0.1],
			[{ lead: hand('None'), support: signed('Call') }, 0.1]
		]);
		expect(r.events).toEqual([]);
	});

	it('fires Warp on the Vulcan salute of either hand, and lets it fade', () => {
		for (const hands of [
			{ lead: signed('Spock'), support: null },
			{ lead: hand('None'), support: signed('Spock') }
		] as Hands[]) {
			const p = new Performance();
			const r = play(p, [[hands, 0.1]]);
			expect(combos(r.events)).toEqual(['Warp']);
			expect(r.state.warp).toBeCloseTo(1, 5);
			const q = new Performance();
			const half = play(q, [[hands, 0.1], ...hold(hands, WARP_SECONDS / 2)]);
			expect(half.state.warp).toBeCloseTo(0.5, 5);
			const done = play(new Performance(), [[hands, 0.1], ...hold(hands, WARP_SECONDS + 0.5)]);
			expect(combos(done.events)).toEqual(['Warp']);
			expect(done.state.warp).toBe(0);
		}
	});

	it('does nothing for the signs that have no job', () => {
		const p = new Performance();
		const r = play(p, [
			[{ lead: signed('OK'), support: null }, 0.1],
			[{ lead: signed('ILY'), support: null }, 0.1]
		]);
		expect(r.events).toEqual([]);
		expect(r.state.warp).toBe(0);
	});

	it('starts in the gestures mode with nothing written', () => {
		const { state } = new Performance().update(lead('Open_Palm'), 0);
		expect(state.mode).toBe('gestures');
		expect(state.number).toBeNull();
		expect(state.letter).toBeNull();
		expect(state.word).toBe('');
		expect(state.glyph).toBe('');
	});
});

describe('Performance: numbers mode', () => {
	const numbers = () => {
		const p = new Performance();
		p.setMode('numbers');
		return p;
	};

	it('plays the step of the scale the fingers show', () => {
		const p = numbers();
		const notes = laneNotes(p.scale, 0);
		for (let n = 1; n <= 5; n++) {
			const r = play(p, hold(signing(fingersUp(n)), 0.4), n * 10);
			expect(of(r.events, 'number').map((e) => [e.label, e.note])).toEqual([
				[String(n), notes[n - 1]]
			]);
			expect(r.state.gate).toBe(true);
			expect(r.state.note).toBe(notes[n - 1]);
			expect(r.state.lane).toBe(n - 1);
			expect(r.state.number).toBe(n);
			expect(r.state.glyph).toBe(String(n));
			expect(r.state.mode).toBe('numbers');
		}
	});

	it('adds the fingers of both hands, up to ten', () => {
		const p = numbers();
		const two = (a: number, b: number): Hands =>
			signing(fingersUp(a), { gesture: 'None', x: -0.5, y: 0, shape: fingersUp(b) });
		const r = play(p, hold(two(5, 2), 0.4));
		expect(of(r.events, 'number').map((e) => e.label)).toEqual(['7']);
		const ten = play(p, hold(two(5, 5), 0.4), r.t);
		expect(of(ten.events, 'number').map((e) => e.label)).toEqual(['10']);
		expect(ten.state.glyph).toBe('10');
		expect(ten.state.note).toBe(laneNotes(p.scale, 0)[9]);
	});

	it('reads an ASL 8 on one hand as 8, and counts it as three fingers beside another hand', () => {
		const p = numbers();
		const r = play(p, hold(signing(fingersUp(8, 3)), 0.4));
		expect(r.state.number).toBe(8);
		const withSupport: Hands = signing(fingersUp(8, 3), {
			gesture: 'None',
			x: -0.5,
			y: 0,
			shape: fingersUp(1)
		});
		expect(play(p, hold(withSupport, 0.4), r.t).state.number).toBe(4);
	});

	it('is silent at zero, and shows the zero', () => {
		const p = numbers();
		const r = play(p, hold(signing(fingersUp(0)), 0.4));
		expect(r.events).toEqual([]);
		expect(r.state.gate).toBe(false);
		expect(r.state.number).toBe(0);
		expect(r.state.glyph).toBe('0');
	});

	it('shows nothing with no hand, and nothing for a hand it cannot read', () => {
		const p = numbers();
		expect(play(p, hold(none, 0.4)).state.glyph).toBe('');
		const r = play(p, hold(signing(null), 0.4), 1);
		expect(r.state.number).toBeNull();
		expect(r.state.gate).toBe(false);
	});

	it('waits for a number to hold before it sounds, so a passing count is not played', () => {
		const p = numbers();
		const r = play(p, [
			...hold(signing(fingersUp(2)), 0.4),
			// On the way from two to five the hand shows three and four for a frame each.
			[signing(fingersUp(3)), 0.03],
			[signing(fingersUp(4)), 0.03],
			...hold(signing(fingersUp(5)), 0.4)
		]);
		expect(of(r.events, 'number').map((e) => e.label)).toEqual(['2', '5']);
		expect(NUMBER_HOLD).toBeGreaterThan(0.06);
	});

	it('plays a number again after the hand closed', () => {
		const p = numbers();
		const r = play(p, [
			...hold(signing(fingersUp(3)), 0.4),
			...hold(signing(fingersUp(0)), 0.4),
			...hold(signing(fingersUp(3)), 0.4)
		]);
		expect(of(r.events, 'number').map((e) => e.label)).toEqual(['3', '3']);
	});

	it('stays on the top note for a number past the end of the scale', () => {
		const p = numbers();
		const r = play(p, hold(signing(fingersUp(40, 5)), 0.4));
		const notes = laneNotes(p.scale, 0);
		expect(r.state.note).toBe(notes[notes.length - 1]);
	});

	it('lets the gestures rest: no chord, octave, drums, combo or pluck', () => {
		const p = numbers();
		const busy = (g: GestureName, pinch = false): Hands => ({
			lead: { gesture: g, x: 0.3, y: 0, pinch, shape: fingersUp(2) },
			support: { gesture: g, x: -0.5, y: 0, pinch, shape: fingersUp(1) }
		});
		const r = play(p, [
			[busy('Victory'), 0.2],
			[busy('Thumb_Up'), 0.2],
			[busy('ILoveYou'), 0.2],
			[busy('Closed_Fist'), 0.2],
			[busy('Open_Palm', true), 0.2],
			[busy('Pointing_Up'), 0.2]
		]);
		expect(r.events.filter((e) => e.type !== 'number')).toEqual([]);
		expect(r.state.freeze).toBe(false);
		expect(r.state.arp).toBe(false);
		expect(r.state.chordName).toBe('Am');
		expect(r.state.octave).toBe(0);
		expect(r.state.drums).toBe(false);
	});

	it('still takes brightness from the lead hand and volume from the support hand', () => {
		const p = numbers();
		const hands = signing(fingersUp(1), { gesture: 'None', x: -0.5, y: 1, shape: fingersUp(0) }, 1);
		const { state } = p.update(hands, 0);
		expect(state.cutoff).toBe(1);
		expect(state.volume).toBe(1);
	});

	it('always plays a note of the scale', () => {
		fc.assert(
			fc.property(
				fc.array(fc.tuple(fc.integer({ min: 0, max: 5 }), fc.integer({ min: 0, max: 5 })), {
					minLength: 1,
					maxLength: 12
				}),
				(counts) => {
					const p = numbers();
					const notes = laneNotes(p.scale, 0);
					let t = 0;
					for (const [a, b] of counts) {
						const hands = signing(fingersUp(a), {
							gesture: 'None',
							x: -0.5,
							y: 0,
							shape: fingersUp(b)
						});
						const r = play(p, hold(hands, 0.3), t);
						t = r.t;
						expect(r.state.number).toBe(a + b);
						expect(r.state.gate).toBe(a + b >= 1);
						if (a + b >= 1) expect(r.state.note).toBe(notes[a + b - 1]);
						for (const e of of(r.events, 'number')) expect(notes).toContain(e.note);
					}
				}
			)
		);
	});
});

describe('Performance: letters mode', () => {
	const letters = () => {
		const p = new Performance();
		p.setMode('letters');
		return p;
	};
	/** Spells with the lead hand: each letter held, with the hand let go for a moment between. */
	const spell = (text: string): Array<[Hands, number]> =>
		[...text].flatMap((ch) => [
			...hold(signing(ch === ' ' ? OPEN_HAND : letter(ch)), 0.5),
			...hold(signing(shaped({})), 0.5)
		]);

	it('writes each letter that is held, and plays its note', () => {
		const p = letters();
		const r = play(p, spell('HI'));
		expect(of(r.events, 'letter').map((e) => e.label)).toEqual(['H', 'I']);
		expect(r.state.word).toBe('HI');
		const notes = laneNotes(p.scale, 0);
		expect(of(r.events, 'letter').map((e) => e.note)).toEqual([notes[7], notes[8]]);
	});

	it('sounds the letter and shows it while it is held', () => {
		const p = letters();
		const r = play(p, hold(signing(letter('C')), 0.5));
		expect(r.state.gate).toBe(true);
		expect(r.state.letter).toBe('C');
		expect(r.state.glyph).toBe('C');
		expect(r.state.lane).toBe(2);
		expect(r.state.note).toBe(laneNotes(p.scale, 0)[2]);
		const after = play(p, hold(signing(shaped({})), 0.5), r.t);
		expect(after.state.gate).toBe(false);
		expect(after.state.letter).toBeNull();
		expect(after.state.glyph).toBe('');
		expect(after.state.word).toBe('C');
	});

	it('goes round the notes of the scale as the alphabet goes on', () => {
		const p = letters();
		const steps = melodySteps(p.scale);
		const r = play(p, spell('AZ'));
		const notes = laneNotes(p.scale, 0);
		expect(of(r.events, 'letter').map((e) => e.note)).toEqual([notes[0], notes[25 % steps]]);
	});

	it('does not write a letter the hand only passes through', () => {
		const p = letters();
		const r = play(p, [
			...hold(signing(letter('A')), 0.5),
			[signing(letter('S')), 0.1],
			[signing(letter('E')), 0.1],
			...hold(signing(letter('B')), 0.5)
		]);
		expect(r.state.word).toBe('AB');
		expect(LETTER_HOLD).toBeGreaterThan(0.1);
	});

	it('does not write a letter twice when the reading drops out for a moment', () => {
		const p = letters();
		const r = play(p, [
			...hold(signing(letter('A')), 0.5),
			[signing(shaped({})), 0.1],
			...hold(signing(letter('A')), 0.5)
		]);
		expect(r.state.word).toBe('A');
	});

	it('writes a double letter when the hand lets go between the two', () => {
		const p = letters();
		expect(play(p, spell('LL')).state.word).toBe('LL');
	});

	it('writes a space for an open hand, once, and never first', () => {
		const p = letters();
		const first = play(p, hold(signing(OPEN_HAND), 0.6));
		expect(first.state.word).toBe('');
		expect(first.events).toEqual([]);
		const r = play(
			p,
			[
				...spell('A'),
				...hold(signing(OPEN_HAND), 0.5),
				...hold(signing(shaped({})), 0.4),
				...hold(signing(OPEN_HAND), 0.5),
				...spell('B')
			],
			first.t
		);
		expect(r.state.word).toBe('A B');
		expect(of(r.events, 'word').map((e) => e.label)).toEqual(['Space']);
	});

	it('is silent on a space', () => {
		const p = letters();
		const r = play(p, [...spell('A'), ...hold(signing(OPEN_HAND), 0.5)]);
		expect(r.state.gate).toBe(false);
		expect(r.state.glyph).toBe('');
	});

	it('keeps the last characters when the word gets long', () => {
		const p = letters();
		const r = play(p, spell('ABCDEFGHIJKLMNOPQRST'));
		expect(r.state.word).toHaveLength(WORD_MAX);
		expect(r.state.word).toBe('ABCDEFGHIJKLMNOPQRST'.slice(-WORD_MAX));
	});

	it('clears the word on a fist of the support hand', () => {
		const p = letters();
		const a = play(p, spell('HI'));
		const fist: Hands = signing(shaped({}), { gesture: 'Closed_Fist', x: -0.5, y: 0 });
		const r = play(p, [[fist, 0.1]], a.t);
		expect(of(r.events, 'word').map((e) => e.label)).toEqual(['Cleared']);
		expect(r.state.word).toBe('');
		// With nothing written, a fist has nothing to clear.
		const again = play(
			p,
			[
				[signing(shaped({})), 0.1],
				[fist, 0.1]
			],
			r.t
		);
		expect(of(again.events, 'word')).toEqual([]);
	});

	it('keeps the support hand at work: scale, tempo, loop, clap, volume', () => {
		const p = letters();
		const support = (gesture: GestureName, pinch = false): Hands =>
			signing(letter('A'), { gesture, x: -0.5, y: 1, pinch });
		const r = play(p, [
			[support('Victory'), 0.2],
			[support('Thumb_Up'), 0.2],
			[support('Pointing_Up'), 0.2],
			[support('None', true), 0.2]
		]);
		expect(r.events.filter((e) => e.type !== 'letter').map((e) => e.type)).toEqual([
			'scale',
			'tempo',
			'loop',
			'clap'
		]);
		expect(r.state.volume).toBe(1);
	});

	it('does not let the lead hand change the chord, the octave or the drums', () => {
		const p = letters();
		const r = play(p, [
			[
				{
					lead: { gesture: 'Victory', x: 0, y: 0, pinch: true, shape: letter('V') },
					support: null
				},
				0.2
			],
			[{ lead: { gesture: 'Thumb_Up', x: 0, y: 0, shape: letter('A') }, support: null }, 0.2],
			[
				{
					lead: { gesture: 'ILoveYou', x: 0, y: 0, shape: shaped({ extra: 'Rock' }) },
					support: null
				},
				0.2
			]
		]);
		expect(r.events).toEqual([]);
		expect(r.state.arp).toBe(false);
	});

	it('has no Freeze and no Swell, which need the gestures of both hands', () => {
		const p = letters();
		const r = play(p, [
			[both('Closed_Fist', 'Closed_Fist'), 0.2],
			[both('Open_Palm', 'Open_Palm', 0.9, -0.9), 0.5]
		]);
		expect(combos(r.events)).toEqual([]);
		expect(r.state.freeze).toBe(false);
		expect(r.state.swell).toBe(0);
	});

	const pointing = shaped({ letter: 'D', fingers: ['open', 'closed', 'closed', 'closed'] });
	const pinky = shaped({ letter: 'I', fingers: ['closed', 'closed', 'closed', 'open'] });
	const traced = (shape: HandShape, x: number, y: number): Hands => ({
		lead: {
			gesture: 'None',
			x: 0,
			y: 0,
			shape,
			trace: { index: { x: x * 0.2, y: y * 0.2 }, little: { x: x * 0.2, y: y * 0.2 }, size: 0.2 }
		},
		support: null
	});
	const zPath: [number, number][] = [
		...[0, 0.25, 0.5, 0.75, 1].map((x): [number, number] => [x, 0]),
		...[0.75, 0.5, 0.25, 0].map((x): [number, number] => [x, x - 1]),
		...[0.25, 0.5, 0.75, 1].map((x): [number, number] => [x, -1])
	];
	const jPath: [number, number][] = [
		[0, 0],
		[0, -0.4],
		[0, -0.8],
		[0, -1.1],
		[-0.2, -1.3],
		[-0.45, -1.25],
		[-0.7, -1.05]
	];

	it('turns the D into a Z when the index finger draws one', () => {
		const p = letters();
		const still = play(p, hold(traced(pointing, 0, 0), 0.5));
		expect(still.state.word).toBe('D');
		const r = play(
			p,
			zPath.map(([x, y]) => [traced(pointing, x, y), 0.05]),
			still.t
		);
		expect(of(r.events, 'letter').map((e) => e.label)).toEqual(['Z']);
		expect(r.state.word).toBe('Z');
		expect(r.state.letter).toBe('Z');
		expect(r.state.glyph).toBe('Z');
	});

	it('turns the I into a J when the little finger draws the hook', () => {
		const p = letters();
		const still = play(p, [...spell('H'), ...hold(traced(pinky, 0, 0), 0.5)]);
		expect(still.state.word).toBe('HI');
		const r = play(
			p,
			jPath.map(([x, y]) => [traced(pinky, x, y), 0.05]),
			still.t
		);
		expect(r.state.word).toBe('HJ');
	});

	it('writes a Z drawn straight away, before the still letter was written', () => {
		const p = letters();
		const r = play(
			p,
			zPath.map(([x, y]) => [traced(pointing, x, y), 0.04])
		);
		expect(r.state.word).toBe('Z');
	});

	it('adds the Z after a letter that was written long before', () => {
		const p = letters();
		const still = play(p, hold(traced(pointing, 0, 0), 3.2));
		const r = play(
			p,
			zPath.map(([x, y]) => [traced(pointing, x, y), 0.05]),
			still.t
		);
		expect(r.state.word).toBe('DZ');
	});

	it('adds the Z after a letter that no moving finger makes', () => {
		const p = letters();
		const a = play(p, hold(signing(letter('B')), 0.5));
		const r = play(
			p,
			zPath.map(([x, y]) => [traced({ ...pointing, letter: 'B' }, x, y), 0.03]),
			a.t
		);
		expect(r.state.word).toBe('BZ');
	});

	it('forgets the word and the letter when the mode changes', () => {
		const p = letters();
		play(p, spell('HI'));
		p.setMode('letters');
		expect(p.update(none, 100).state.word).toBe('HI');
		p.setMode('gestures');
		const { state } = p.update(none, 101);
		expect(state.word).toBe('');
		expect(state.mode).toBe('gestures');
		expect(p.mode).toBe('gestures');
	});

	it('keeps the music when the mode changes', () => {
		const p = new Performance();
		play(p, [
			[lead('ILoveYou'), 0.1],
			[lead('None'), 0.1],
			[lead('Victory'), 0.1],
			[both('None', 'Thumb_Up'), 0.1]
		]);
		p.setMode('numbers');
		const { state } = p.update(none, 10);
		expect(state.drums).toBe(true);
		expect(state.chordName).toBe('F');
		expect(state.bpm).toBe(120);
	});

	it('writes only what was held, in order, whatever is spelled', () => {
		fc.assert(
			fc.property(
				fc.array(fc.constantFrom(...'ABCDEFGHIKLMNOPQRSTUVWXY'), {
					minLength: 1,
					maxLength: WORD_MAX
				}),
				(chars) => {
					const p = letters();
					const r = play(p, spell(chars.join('')));
					expect(r.state.word).toBe(chars.join(''));
					const notes = laneNotes(p.scale, 0);
					for (const e of of(r.events, 'letter')) expect(notes).toContain(e.note);
				}
			)
		);
	});
});
