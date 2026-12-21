import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import type { GestureName, Hand, Hands, Role } from './gestures';
import {
	BARS_PER_CHORD,
	BPM,
	CHORDS_PER_SCALE,
	CLAP_FAR,
	CLAP_NEAR,
	CLAP_SECONDS,
	DROP_SECONDS,
	FREEZE_HOLD,
	KEY_ROOT,
	LEAD_BASE,
	LETTER_HOLD,
	Performance,
	SCALES,
	SECOND_SHIFT,
	TYPED_SECONDS,
	WARP_SECONDS,
	WORD_MAX,
	WORD_SECONDS,
	fingersOf,
	harmonyAt,
	laneAt,
	laneNotes,
	melodySteps,
	midiName,
	midiToHz,
	quantizeToScale,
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
const none: Hands = { lead: null, support: null };

/** Plays a list of [hands, seconds-since-last] steps in one bar and collects every event. */
function play(p: Performance, steps: Array<[Hands, number]>, start = 0, bar = 0) {
	let t = start;
	const events: PerformanceEvent[] = [];
	let state = p.update(none, t, bar).state;
	for (const [hands, dt] of steps) {
		t += dt;
		const r = p.update(hands, t, bar);
		events.push(...r.events);
		state = r.state;
	}
	return { events, state, t };
}
/** `seconds` of the same hands, in 0.1 s steps (one step is capped at 0.25 s, as on a stalled tab). */
const hold = (hands: Hands, seconds: number): Array<[Hands, number]> =>
	Array.from({ length: Math.round(seconds * 10) }, () => [hands, 0.1]);
const combos = (events: PerformanceEvent[]) =>
	events.filter((e) => e.type === 'combo').map((e) => e.combo);
const only = (role: Role, h: Hand): Hands =>
	role === 'lead' ? { lead: h, support: null } : { lead: null, support: h };
const of = (events: PerformanceEvent[], type: PerformanceEvent['type']) =>
	events.filter((e) => e.type === type);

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
const fingersUp = (count: number) => shaped({ number: count, count });
const letter = (l: string, count = 0) => shaped({ letter: l, count });
const OPEN_HAND = fingersUp(5);
const RELAXED = shaped({ count: 4 });
const showing = (shape: HandShape | null, x = 0, y = 0, gesture: GestureName = 'None'): Hand => ({
	gesture,
	x,
	y,
	shape
});
const signed = (extra: Extra, count = 2): Hand => showing(shaped({ extra, count }));
const ALL_GESTURES: GestureName[] = [
	'None',
	'Closed_Fist',
	'Open_Palm',
	'Pointing_Up',
	'Thumb_Down',
	'Thumb_Up',
	'Victory',
	'ILoveYou'
];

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
});

describe('harmonyAt: the music moves on by itself', () => {
	it('starts on A minor in the minor pentatonic', () => {
		const h = harmonyAt(0);
		expect(h.scale).toBe(SCALES[0]);
		expect(h.chord.name).toBe('Am9');
		expect(h.notes).toEqual([KEY_ROOT, KEY_ROOT + 3, KEY_ROOT + 7]);
	});

	it('holds a chord for two bars, and goes round the four of the scale', () => {
		const names = Array.from({ length: 10 }, (_, bar) => harmonyAt(bar).chord.name);
		expect(names).toEqual([
			'Am9',
			'Am9',
			'Fmaj9',
			'Fmaj9',
			'Cmaj9',
			'Cmaj9',
			'G6/9',
			'G6/9',
			'Am9',
			'Am9'
		]);
		expect(BARS_PER_CHORD).toBe(2);
	});

	it('changes the scale after eight chords, to one that shares most of its notes', () => {
		const every = BARS_PER_CHORD * CHORDS_PER_SCALE;
		const names = Array.from({ length: 5 }, (_, i) => harmonyAt(i * every).scale.name);
		expect(names).toEqual([
			'Minor pentatonic',
			'Dorian',
			'Major pentatonic',
			'Lydian',
			'Minor pentatonic'
		]);
		expect(harmonyAt(every - 1).scale.name).toBe('Minor pentatonic');
	});

	it('takes a bar that is no bar as the first one', () => {
		for (const bar of [NaN, -3, Infinity, -Infinity]) expect(harmonyAt(bar)).toEqual(harmonyAt(0));
		expect(harmonyAt(2.9)).toEqual(harmonyAt(2));
	});

	it('property: always a chord of its scale, the same for both bars of a pair, and it comes round', () => {
		const round = BARS_PER_CHORD * CHORDS_PER_SCALE * SCALES.length;
		fc.assert(
			fc.property(fc.integer({ min: 0, max: 5000 }), (bar) => {
				const h = harmonyAt(bar);
				expect(h.scale.progression).toContain(h.chord);
				expect(h.notes).toHaveLength(3);
				expect(h.notes[0]).toBe(KEY_ROOT + h.chord.rootOffset);
				expect(harmonyAt(bar - (bar % BARS_PER_CHORD) + 1)).toEqual(h);
				expect(harmonyAt(bar + round)).toEqual(h);
			})
		);
	});
});

describe('fingersOf', () => {
	it('counts the fingers of the shape when the hand could be read', () => {
		for (let n = 0; n <= 5; n++) expect(fingersOf(showing(fingersUp(n)))).toBe(n);
		expect(fingersOf(showing(fingersUp(2), 0, 0, 'Open_Palm'))).toBe(2);
	});

	it('goes by the gesture when there is no shape, and takes an unknown hand as open', () => {
		const expected = [5, 0, 5, 1, 1, 1, 2, 3];
		expect(ALL_GESTURES.map((g) => fingersOf(hand(g)))).toEqual(expected);
	});

	it('counts a thumb up or down as one finger at least', () => {
		expect(fingersOf(showing(fingersUp(0), 0, 0, 'Thumb_Up'))).toBe(1);
		expect(fingersOf(showing(fingersUp(0), 0, 0, 'Thumb_Down'))).toBe(1);
		expect(fingersOf(showing(fingersUp(2), 0, 0, 'Thumb_Up'))).toBe(2);
	});
});

describe('Performance: a hand is a voice', () => {
	it('is idle with no hands, and the music is still there', () => {
		const { state, events } = new Performance().update(none, 0);
		expect(state.active).toBe(false);
		expect(state.voices.lead.present || state.voices.support.present).toBe(false);
		expect(state.voices.lead.gate || state.voices.support.gate).toBe(false);
		expect(state.voices.lead.fingers).toBeNull();
		expect(state.total).toBeNull();
		expect(state.energy).toBe(0);
		expect(state.volume).toBe(0.8);
		expect(state.echo).toBe(0.25);
		expect(state.bpm).toBe(BPM);
		expect(state.chordName).toBe('Am9');
		expect(state.scaleName).toBe('Minor pentatonic');
		expect(state.word).toBe('');
		expect(state.marks).toEqual([]);
		expect(events).toEqual([]);
	});

	it('sings with an open hand, plays runs with one to three fingers, and rests as a fist', () => {
		const p = new Performance();
		const voice = (n: number) =>
			play(p, [
				[lead('None'), 0.1],
				[only('lead', showing(fingersUp(n))), 0.1]
			]).state.voices.lead;
		expect([0, 1, 2, 3, 4, 5].map((n) => voice(n).arp)).toEqual([0, 1, 2, 3, 0, 0]);
		expect([0, 1, 2, 3, 4, 5].map((n) => voice(n).gate)).toEqual([
			false,
			false,
			false,
			false,
			true,
			true
		]);
		expect(voice(3).fingers).toBe(3);
	});

	it('maps a hand to pitch, brightness and place', () => {
		const p = new Performance();
		const low = play(p, [[lead('Open_Palm', -1, -1), 0.016]]).state.voices.lead;
		const high = play(p, [[lead('Open_Palm', 1, 1), 0.016]]).state.voices.lead;
		expect(low.note).toBe(LEAD_BASE);
		expect(high.note).toBe(LEAD_BASE + 24);
		expect(low.cutoff).toBe(0);
		expect(high.cutoff).toBe(1);
		expect(low.x).toBe(-1);
		expect(high.x).toBe(1);
	});

	it('puts a voice with no hand on its own side, at rest', () => {
		const { voices } = new Performance().update(none, 0).state;
		expect(voices.lead.x).toBeGreaterThan(0);
		expect(voices.support.x).toBeLessThan(0);
		expect(voices.lead.cutoff).toBe(0.5);
	});

	it('runs up from the note of the hand and back, and stays on the top note at the edge', () => {
		const p = new Performance();
		const notes = laneNotes(p.scale, 0);
		const low = play(p, [[lead('Victory', -1), 0.1]]).state.voices.lead;
		expect(low.run).toEqual([notes[0], notes[2], notes[4], notes[2]]);
		const top = play(p, [[lead('Victory', 1), 0.1]]).state.voices.lead;
		expect(top.run).toEqual(Array(4).fill(notes[notes.length - 1]));
	});

	it('gives the second hand its own voice, an octave lower', () => {
		const { state } = play(new Performance(), [
			[{ lead: hand('Closed_Fist', 0.5), support: hand('Open_Palm', -1) }, 0.1]
		]);
		expect(state.voices.support.gate).toBe(true);
		expect(state.voices.lead.gate).toBe(false);
		expect(state.voices.support.note).toBe(LEAD_BASE + SECOND_SHIFT);
		expect(SECOND_SHIFT).toBe(-12);
	});

	it('moves a voice an octave with the thumb, for as long as the thumb is held', () => {
		const p = new Performance();
		const up = play(p, [[lead('Thumb_Up', -1), 0.1]]).state.voices.lead;
		expect(up.octave).toBe(1);
		expect(up.note).toBe(LEAD_BASE + 12);
		expect(up.arp).toBe(1);
		const down = play(p, [[only('support', hand('Thumb_Down', -1)), 0.1]]).state.voices.support;
		expect(down.octave).toBe(-1);
		expect(down.note).toBe(LEAD_BASE + SECOND_SHIFT - 12);
		expect(play(p, [[lead('Open_Palm', -1), 0.1]]).state.voices.lead.octave).toBe(0);
	});

	it('makes the echo from the space between the hands', () => {
		const p = new Performance();
		const near = play(p, [[both('None', 'None', 0.1, -0.1), 0.1]]).state.echo;
		const mid = play(p, [[both('None', 'None', 0.5, -0.5), 0.1]]).state.echo;
		const far = play(p, [[both('None', 'None', 1, -1), 0.1]]).state.echo;
		expect(near).toBe(0);
		expect(mid).toBeGreaterThan(near);
		expect(far).toBeGreaterThan(mid);
		expect(far).toBeLessThanOrEqual(0.9);
	});

	it('swells when two open hands are far apart, and not when one closes', () => {
		const p = new Performance();
		const near = play(p, hold(both('Open_Palm', 'Open_Palm', 0.1, -0.1), 2));
		const wide = play(p, hold(both('Open_Palm', 'Open_Palm', 0.9, -0.9), 2), near.t);
		expect(wide.state.swell).toBeGreaterThan(near.state.swell);
		expect(wide.state.swell).toBeLessThanOrEqual(1);
		const closed = play(p, hold(both('Closed_Fist', 'Open_Palm', 0.9, -0.9), 3), wide.t);
		expect(closed.state.swell).toBeLessThan(0.01);
	});

	it('follows the chord and the scale of the bar it is given', () => {
		const p = new Performance();
		const later = BARS_PER_CHORD * CHORDS_PER_SCALE + BARS_PER_CHORD;
		const { state } = p.update(lead('Open_Palm', 1), 0, later);
		expect(state.scaleName).toBe('Dorian');
		expect(state.chordName).toBe('Em7');
		expect(state.chord).toEqual(harmonyAt(later).notes);
		expect(p.scale).toBe(SCALES[2]);
		expect(state.voices.lead.lane).toBe(melodySteps(SCALES[2]) - 1);
	});
});

describe('Performance: the fingers are how full the band is', () => {
	it('fills up to the share of ten fingers that are up', () => {
		const one = play(new Performance(), hold(lead('Open_Palm'), 10)).state;
		expect(one.total).toBe(5);
		expect(one.energy).toBeCloseTo(0.5, 2);
		const two = play(new Performance(), hold(both('Open_Palm', 'Open_Palm'), 10)).state;
		expect(two.total).toBe(10);
		expect(two.energy).toBeCloseTo(1, 2);
		const three = play(new Performance(), hold(both('Victory', 'Pointing_Up'), 10)).state;
		expect(three.total).toBe(3);
		expect(three.energy).toBeCloseTo(0.3, 2);
	});

	it('fills up faster than it thins out, and thins out to nothing with no hand', () => {
		const p = new Performance();
		const up = play(p, hold(both('Open_Palm', 'Open_Palm'), 1));
		expect(up.state.energy).toBeGreaterThan(0.6);
		const down = play(p, hold(none, 1), up.t);
		expect(down.state.energy).toBeGreaterThan(up.state.energy * 0.5);
		expect(down.state.total).toBeNull();
		expect(play(p, hold(none, 20), down.t).state.energy).toBeLessThan(0.01);
	});

	it('counts two fists as no fingers', () => {
		const { state } = play(new Performance(), hold(both('Closed_Fist', 'Closed_Fist'), 1));
		expect(state.total).toBe(0);
		expect(state.energy).toBe(0);
	});
});

describe('Performance: signs', () => {
	it('fires Hype on I love you, from the recogniser or from the shape, once while it is held', () => {
		for (const sign of [hand('ILoveYou'), signed('ILY', 3)]) {
			const r = play(new Performance(), hold(only('lead', sign), 1));
			expect(r.events).toEqual([{ type: 'combo', label: 'Hype', combo: 'Hype' }]);
			expect(r.state.boost).toBeGreaterThan(0);
		}
	});

	it('fires Hype again when the sign is made again, but not inside its cooldown', () => {
		const p = new Performance();
		const quick = play(p, [
			[lead('ILoveYou'), 0.1],
			[lead('None'), 0.1],
			[lead('ILoveYou'), 0.1]
		]);
		expect(combos(quick.events)).toEqual(['Hype']);
		const later = play(p, [[lead('ILoveYou'), 0.1]], quick.t + 2);
		expect(combos(later.events)).toEqual(['Hype']);
	});

	it('fires Warp on the Vulcan salute of either hand, and lets it fade', () => {
		for (const role of ['lead', 'support'] as const) {
			const p = new Performance();
			const r = play(p, [[only(role, signed('Spock', 5)), 0.1]]);
			expect(combos(r.events)).toEqual(['Warp']);
			expect(r.state.warp).toBeGreaterThan(0.9);
			const half = play(p, [[none, WARP_SECONDS / 2]], r.t);
			expect(half.state.warp).toBeGreaterThan(0.3);
			expect(half.state.warp).toBeLessThan(0.7);
			expect(play(p, [[none, WARP_SECONDS]], half.t).state.warp).toBe(0);
		}
	});

	it('does not fire Warp again inside its cooldown, and leaves the first one running', () => {
		const r = play(new Performance(), [
			[only('lead', signed('Spock', 5)), 0.1],
			[none, 0.1],
			[only('lead', signed('Spock', 5)), 0.1]
		]);
		expect(combos(r.events)).toEqual(['Warp']);
		expect(r.state.warp).toBeGreaterThan(0.8);
	});

	it('drives while the horns are held, and swings while the shaka is held, on either hand', () => {
		const p = new Performance();
		const horns = play(p, hold(only('lead', signed('Rock')), 0.3));
		expect(horns.state.drive).toBe(true);
		expect(horns.state.swing).toBe(false);
		expect(horns.events).toEqual([]);
		const shaka = play(p, hold(only('support', signed('Call')), 0.3), horns.t);
		expect(shaka.state.drive).toBe(false);
		expect(shaka.state.swing).toBe(true);
		const rest = play(p, hold(lead('Open_Palm'), 0.3), shaka.t);
		expect(rest.state.drive || rest.state.swing).toBe(false);
	});

	it('does nothing more for a sign that has no job', () => {
		expect(play(new Performance(), hold(only('lead', signed('OK', 3)), 0.5)).events).toEqual([]);
	});

	it('Freeze: both fists, for as long as they are held', () => {
		const p = new Performance();
		const frozen = play(p, hold(both('Closed_Fist', 'Closed_Fist'), 0.5));
		expect(combos(frozen.events)).toEqual(['Freeze']);
		expect(frozen.state.freeze).toBe(true);
		const after = play(p, [[both('Closed_Fist', 'Pointing_Up'), 0.1]], frozen.t);
		expect(after.state.freeze).toBe(false);
		expect(after.events).toEqual([]);
	});

	it('does not freeze for fists that are there for one reading only', () => {
		const fists = both('Closed_Fist', 'Closed_Fist');
		const flicker: Array<[Hands, number]> = [
			[both('Pointing_Up', 'Pointing_Up'), 0.1],
			[fists, 0.05],
			[both('Open_Palm', 'Pointing_Up'), 0.05],
			[fists, 0.05],
			[fists, FREEZE_HOLD - 0.1]
		];
		const short = play(new Performance(), flicker);
		expect(short.events).toEqual([]);
		expect(short.state.freeze).toBe(false);
		const held = play(new Performance(), [...flicker, [fists, 0.15]]);
		expect(combos(held.events)).toEqual(['Freeze']);
		expect(held.state.freeze).toBe(true);
	});

	it('does not freeze for one fist, with or without another hand', () => {
		const p = new Performance();
		expect(play(p, hold(lead('Closed_Fist'), 0.5)).state.freeze).toBe(false);
		expect(play(p, hold(both('Closed_Fist', 'Open_Palm'), 0.5), 5).state.freeze).toBe(false);
	});

	it('Drop: both hands open soon after both fists', () => {
		const p = new Performance();
		const frozen = play(p, hold(both('Closed_Fist', 'Closed_Fist'), 0.5));
		const r = play(
			p,
			[
				[both('Closed_Fist', 'Pointing_Up'), 0.1],
				[both('Open_Palm', 'Open_Palm'), 0.1],
				[both('Open_Palm', 'Open_Palm'), 0.1]
			],
			frozen.t
		);
		expect(combos(r.events)).toEqual(['Drop']);
		expect(r.state.boost).toBeGreaterThan(0.5);
	});

	it('has no Drop when the hands open too late, when only one opens, or with no Freeze before', () => {
		const p = new Performance();
		const frozen = play(p, hold(both('Closed_Fist', 'Closed_Fist'), 0.5));
		const late = play(
			p,
			[
				...hold(both('Victory', 'Victory'), DROP_SECONDS + 0.2),
				[both('Open_Palm', 'Open_Palm'), 0.1]
			],
			frozen.t
		);
		expect(combos(late.events)).not.toContain('Drop');
		const q = new Performance();
		const again = play(q, hold(both('Closed_Fist', 'Closed_Fist'), 0.5));
		expect(play(q, hold(both('Open_Palm', 'Closed_Fist'), 0.5), again.t).events).toEqual([]);
		expect(play(new Performance(), hold(both('Open_Palm', 'Open_Palm'), 0.5)).events).toEqual([]);
	});

	it('Prism: a victory sign on both hands, and the colours spin for a while', () => {
		const p = new Performance();
		expect(play(p, hold(both('Victory', 'Open_Palm'), 0.3)).events).toEqual([]);
		const r = play(p, hold(both('Victory', 'Victory'), 0.5), 5);
		expect(combos(r.events)).toEqual(['Prism']);
		expect(r.state.hueSpin).toBe(true);
		expect(play(p, [[none, 5]], r.t).state.hueSpin).toBe(false);
	});

	it('does not repeat Prism inside its cooldown', () => {
		const r = play(new Performance(), [
			[both('Victory', 'Victory'), 0.1],
			[both('Victory', 'None'), 0.1],
			[both('Victory', 'Victory'), 0.1]
		]);
		expect(combos(r.events)).toEqual(['Prism']);
	});

	it('the boost fades away', () => {
		const p = new Performance();
		const { t } = play(p, [[lead('ILoveYou'), 0.1]]);
		expect(play(p, hold(lead('ILoveYou'), 6), t).state.boost).toBeLessThan(0.01);
	});
});

describe('pinch and clap', () => {
	const pinching = (role: Role, x: number): Hands =>
		only(role, { gesture: 'None', x, y: 0, pinch: true });

	it('plucks the note under the hand, once per pinch', () => {
		const { events } = play(new Performance(), [
			[pinching('lead', -1), 0.1],
			[pinching('lead', -1), 0.1],
			[lead('None', -1), 0.1],
			[pinching('lead', 1), 0.1]
		]);
		expect(events).toEqual([
			{ type: 'pluck', label: midiName(LEAD_BASE), note: LEAD_BASE, role: 'lead' },
			{ type: 'pluck', label: midiName(LEAD_BASE + 24), note: LEAD_BASE + 24, role: 'lead' }
		]);
	});

	it('plucks an octave lower on the second hand', () => {
		const { events } = play(new Performance(), [[pinching('support', -1), 0.1]]);
		expect(events).toEqual([
			{
				type: 'pluck',
				label: midiName(LEAD_BASE + SECOND_SHIFT),
				note: LEAD_BASE + SECOND_SHIFT,
				role: 'support'
			}
		]);
	});

	it('plucks again when a pinching hand comes back after it left', () => {
		const { events } = play(new Performance(), [
			[pinching('lead', 0), 0.1],
			[none, 0.1],
			[pinching('lead', 0), 0.1]
		]);
		expect(of(events, 'pluck')).toHaveLength(2);
	});

	const apart = (gap: number): Hands => both('None', 'None', gap / 2, -gap / 2);

	it('claps when the hands come together quickly, once', () => {
		const { events } = play(new Performance(), [
			[apart(CLAP_FAR + 0.2), 0.1],
			[apart(0.5), 0.1],
			[apart(CLAP_NEAR - 0.1), 0.1],
			[apart(CLAP_NEAR - 0.2), 0.1],
			[apart(0.1), 0.1]
		]);
		expect(events).toEqual([{ type: 'clap', label: 'Clap' }]);
	});

	it('claps again after the hands went apart again', () => {
		const once: Array<[Hands, number]> = [
			[apart(1), 0.1],
			[apart(0.1), 0.1]
		];
		expect(play(new Performance(), [...once, ...once]).events).toHaveLength(2);
	});

	it('does not clap when the hands come together slowly', () => {
		const { events } = play(new Performance(), [
			[apart(1), 0.1],
			...hold(apart(0.5), CLAP_SECONDS + 0.2),
			[apart(0.1), 0.1]
		]);
		expect(events).toEqual([]);
	});

	it('does not clap for hands that were never apart, or when one hand left between', () => {
		expect(play(new Performance(), hold(apart(0.1), 1)).events).toEqual([]);
		const left = play(new Performance(), [
			[apart(1), 0.1],
			[lead('None', 0.5), 0.1],
			[apart(0.1), 0.1]
		]);
		expect(left.events).toEqual([]);
	});
});

describe('Performance: letters', () => {
	/** Spells with one hand: each letter held, with the hand relaxed for a moment between. */
	const spell = (text: string, role: Role = 'lead'): Array<[Hands, number]> =>
		[...text].flatMap((ch) => [
			...hold(only(role, showing(ch === ' ' ? OPEN_HAND : letter(ch))), 0.7),
			...hold(only(role, showing(RELAXED)), 0.7)
		]);

	it('writes each letter that is held, and rings its note', () => {
		const p = new Performance();
		const notes = laneNotes(p.scale, 0);
		const r = play(p, spell('CAB'));
		expect(r.state.word).toBe('CAB');
		expect(r.events).toEqual([
			{ type: 'letter', label: 'C', note: notes[2], role: 'lead' },
			{ type: 'letter', label: 'A', note: notes[0], role: 'lead' },
			{ type: 'letter', label: 'B', note: notes[1], role: 'lead' }
		]);
	});

	it('shows the letter beside its hand while it is held', () => {
		const p = new Performance();
		const held = play(p, hold(only('lead', showing(letter('B'))), 0.7));
		expect(held.state.voices.lead.letter).toBe('B');
		expect(held.state.marks).toEqual([{ text: 'B', by: 'lead' }]);
		const after = play(p, hold(only('lead', showing(RELAXED)), 0.7), held.t);
		expect(after.state.voices.lead.letter).toBeNull();
		expect(after.state.marks).toEqual([]);
		expect(after.state.word).toBe('B');
	});

	it('works together with the fingers: a V is the letter and a run of notes at once', () => {
		const r = play(new Performance(), hold(only('lead', showing(letter('V', 2))), 0.7));
		expect(r.state.voices.lead.arp).toBe(2);
		expect(r.state.voices.lead.letter).toBe('V');
		expect(r.state.word).toBe('V');
		expect(r.state.total).toBe(2);
	});

	it('spells with the second hand, an octave lower', () => {
		const p = new Performance();
		const notes = laneNotes(p.scale, 0);
		const r = play(p, spell('AB', 'support'));
		expect(r.state.word).toBe('AB');
		expect(of(r.events, 'letter').map((e) => [e.role, e.note])).toEqual([
			['support', notes[0] + SECOND_SHIFT],
			['support', notes[1] + SECOND_SHIFT]
		]);
	});

	it('writes two letters that come at once from left to right', () => {
		const pair = (leadX: number): Hands => ({
			lead: showing(letter('I', 1), leadX),
			support: showing(letter('H', 2), -leadX)
		});
		const right = play(new Performance(), hold(pair(0.5), 0.7));
		expect(right.state.word).toBe('HI');
		expect(right.state.marks).toEqual([
			{ text: 'I', by: 'lead' },
			{ text: 'H', by: 'support' }
		]);
		expect(play(new Performance(), hold(pair(-0.5), 0.7)).state.word).toBe('IH');
	});

	it('goes round the notes of the scale as the alphabet goes on', () => {
		const p = new Performance();
		const notes = laneNotes(p.scale, 0);
		const r = play(p, hold(only('lead', showing(letter('Y'))), 0.7));
		expect(r.events[0].note).toBe(notes[24 % notes.length]);
	});

	it('does not write a letter the hand only passes through', () => {
		const r = play(new Performance(), [
			...hold(only('lead', showing(letter('A'))), 0.7),
			[only('lead', showing(letter('S'))), 0.1],
			[only('lead', showing(letter('E'))), 0.2],
			...hold(only('lead', showing(letter('B'))), 0.7)
		]);
		expect(r.state.word).toBe('AB');
		expect(LETTER_HOLD).toBeGreaterThan(0.2);
	});

	it('does not write a letter twice when the reading drops out for a moment', () => {
		const r = play(new Performance(), [
			...hold(only('lead', showing(letter('A'))), 0.7),
			[only('lead', showing(RELAXED)), 0.1],
			...hold(only('lead', showing(letter('A'))), 0.7)
		]);
		expect(r.state.word).toBe('A');
	});

	it('writes a double letter when the hand lets go between the two', () => {
		expect(play(new Performance(), spell('LL')).state.word).toBe('LL');
	});

	it('writes a space for an open hand, once, and never first', () => {
		const p = new Performance();
		const first = play(p, hold(only('lead', showing(OPEN_HAND)), 0.7));
		expect(first.state.word).toBe('');
		const r = play(p, [...spell('A'), ...spell(' '), ...spell(' '), ...spell('B')], first.t);
		expect(r.state.word).toBe('A B');
		expect(of(r.events, 'letter').map((e) => e.label)).toEqual(['A', 'B']);
	});

	it('keeps the last characters when the word gets long', () => {
		const text = 'ABCDEFGHIKLMNOPQRSTUVWXY';
		expect(play(new Performance(), spell(text)).state.word).toBe(text.slice(-WORD_MAX));
	});

	it('lets the word go some time after the last letter', () => {
		const p = new Performance();
		const r = play(p, spell('HI'));
		expect(play(p, [[none, 0.1]], r.t + WORD_SECONDS - 2).state.word).toBe('HI');
		expect(play(p, [[none, 0.1]], r.t + WORD_SECONDS + 1).state.word).toBe('');
	});

	it('does not write the letter of a fist while both fists freeze the music', () => {
		const fists = { lead: showing(letter('S')), support: showing(letter('A'), -0.5) };
		const r = play(new Performance(), hold(fists, 1));
		expect(r.state.freeze).toBe(true);
		expect(r.state.word).toBe('');
		expect(r.state.marks).toEqual([]);
		const one = play(new Performance(), hold(only('lead', showing(letter('S'))), 1));
		expect(one.state.word).toBe('S');
	});

	it('reads no letter from a hand with no shape', () => {
		expect(play(new Performance(), hold(lead('Victory'), 1)).state.word).toBe('');
	});

	const pointing = shaped({ letter: 'D', fingers: ['open', 'closed', 'closed', 'closed'] });
	const pinky = shaped({ letter: 'I', fingers: ['closed', 'closed', 'closed', 'open'] });
	const traced = (shape: HandShape, x: number, y: number, role: Role = 'lead'): Hands =>
		only(role, {
			gesture: 'None',
			x: 0,
			y: 0,
			shape,
			trace: { index: { x: x * 0.2, y: y * 0.2 }, little: { x: x * 0.2, y: y * 0.2 }, size: 0.2 }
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

	it('turns the D into a Z when the index finger draws one, on either hand', () => {
		for (const role of ['lead', 'support'] as const) {
			const p = new Performance();
			const still = play(p, hold(traced(pointing, 0, 0, role), 0.7));
			expect(still.state.word).toBe('D');
			const r = play(
				p,
				zPath.map(([x, y]) => [traced(pointing, x, y, role), 0.05]),
				still.t
			);
			expect(of(r.events, 'letter').map((e) => [e.label, e.role])).toEqual([['Z', role]]);
			expect(r.state.word).toBe('Z');
			expect(r.state.voices[role].letter).toBe('Z');
			expect(r.state.marks).toEqual([{ text: 'Z', by: role }]);
		}
	});

	it('turns the I into a J when the little finger draws the hook', () => {
		const p = new Performance();
		const still = play(p, [...spell('H'), ...hold(traced(pinky, 0, 0), 0.7)]);
		expect(still.state.word).toBe('HI');
		const r = play(
			p,
			jPath.map(([x, y]) => [traced(pinky, x, y), 0.05]),
			still.t
		);
		expect(r.state.word).toBe('HJ');
	});

	it('writes a Z drawn straight away, before the still letter was written', () => {
		const r = play(
			new Performance(),
			zPath.map(([x, y]) => [traced(pointing, x, y), 0.04])
		);
		expect(r.state.word).toBe('Z');
	});

	it('adds the Z after a letter that was written long before', () => {
		const p = new Performance();
		const still = play(p, hold(traced(pointing, 0, 0), 3.4));
		const r = play(
			p,
			zPath.map(([x, y]) => [traced(pointing, x, y), 0.05]),
			still.t
		);
		expect(r.state.word).toBe('DZ');
	});

	it('adds the Z after a letter that no moving finger makes, and after one that was taken off', () => {
		const p = new Performance();
		const { t } = play(p, spell('A'));
		const r = play(
			p,
			zPath.map(([x, y]) => [traced(shaped({ fingers: pointing.fingers }), x, y), 0.05]),
			t
		);
		expect(r.state.word).toBe('AZ');
		const q = new Performance();
		const still = play(q, [...spell('A'), ...hold(traced(pointing, 0, 0), 0.7)]);
		expect(still.state.word).toBe('AD');
		expect(q.erase()).toBe(true);
		const s = play(
			q,
			zPath.map(([x, y]) => [traced(pointing, x, y), 0.05]),
			still.t
		);
		expect(s.state.word).toBe('AZ');
	});

	it('property: writes only what was held, in order, whichever hand spells', () => {
		fc.assert(
			fc.property(
				fc.array(
					fc.tuple(
						fc.constantFrom(...'ABCDEFGHIKLMNOPQRSTUVWXY'),
						fc.constantFrom<Role>('lead', 'support')
					),
					{ minLength: 1, maxLength: 8 }
				),
				(chars) => {
					const p = new Performance();
					const r = play(
						p,
						chars.flatMap(([ch, role]) => spell(ch, role))
					);
					expect(r.state.word).toBe(chars.map(([ch]) => ch).join(''));
					const notes = laneNotes(p.scale, 0);
					const written = of(r.events, 'letter');
					expect(written.map((e) => e.role)).toEqual(chars.map(([, role]) => role));
					for (const e of written)
						expect(notes).toContain((e.note as number) - (e.role === 'support' ? SECOND_SHIFT : 0));
				}
			)
		);
	});
});

describe('Performance: typing', () => {
	it('writes a typed letter at once, rings its note, and shows it large for a moment', () => {
		const p = new Performance();
		const notes = laneNotes(p.scale, 0);
		expect(p.type('c', 1)).toEqual([{ type: 'letter', label: 'C', note: notes[2] }]);
		const now = p.update(none, 1.1).state;
		expect(now.word).toBe('C');
		expect(now.marks).toEqual([{ text: 'C', by: 'both' }]);
		expect(p.update(none, 1 + TYPED_SECONDS + 0.1).state.marks).toEqual([]);
	});

	it('types a space once, and never first, and ignores what is no letter', () => {
		const p = new Performance();
		expect(p.type(' ', 0)).toEqual([]);
		for (const key of ['H', 'I', ' ', ' ', '7', 'ab', '', 'U']) p.type(key, 1);
		expect(p.update(none, 1).state.word).toBe('HI U');
	});

	it('takes the last character off', () => {
		const p = new Performance();
		expect(p.erase()).toBe(false);
		p.type('A', 0);
		p.type('B', 0);
		expect(p.erase()).toBe(true);
		expect(p.update(none, 0).state.word).toBe('A');
	});
});

describe('Performance: properties', () => {
	const handArb = fc.option(
		fc.record({
			gesture: fc.constantFrom(...ALL_GESTURES),
			x: fc.double({ min: -1, max: 1, noNaN: true }),
			y: fc.double({ min: -1, max: 1, noNaN: true }),
			pinch: fc.boolean(),
			shape: fc.option(
				fc
					.record({
						count: fc.integer({ min: 0, max: 5 }),
						letter: fc.option(fc.constantFrom(...'ABDILVWY'), { nil: null }),
						extra: fc.option(fc.constantFrom<Extra>('Rock', 'Spock', 'ILY', 'OK', 'Call'), {
							nil: null
						})
					})
					.map((s) => shaped(s)),
				{ nil: undefined }
			)
		}),
		{ nil: null }
	);

	it('whatever the hands do, the state stays musical', () => {
		fc.assert(
			fc.property(
				fc.array(
					fc.tuple(
						handArb,
						handArb,
						fc.double({ min: 0, max: 0.5, noNaN: true }),
						fc.integer({ min: 0, max: 80 })
					),
					{ minLength: 1, maxLength: 120 }
				),
				(frames) => {
					const p = new Performance();
					let t = 0;
					for (const [l, s, dt, bar] of frames) {
						t += dt;
						const { state, events } = p.update({ lead: l, support: s }, t, bar);
						const notes = laneNotes(p.scale, 0);
						for (const role of ['lead', 'support'] as const) {
							const voice = state.voices[role];
							const shift = (role === 'support' ? SECOND_SHIFT : 0) + voice.octave * 12;
							expect(voice.present).toBe(role === 'lead' ? !!l : !!s);
							// A voice sings, or runs, or rests: never two at once.
							expect(voice.gate && voice.arp > 0).toBe(false);
							if (!voice.present) expect(voice.gate || voice.arp > 0).toBe(false);
							expect(notes[voice.lane]).toBe(voice.note - shift);
							for (const note of voice.run) expect(notes).toContain(note - shift);
							expect(Math.abs(voice.octave)).toBeLessThanOrEqual(1);
						}
						expect(state.chord).toEqual(harmonyAt(bar).notes);
						expect(state.word.length).toBeLessThanOrEqual(WORD_MAX);
						for (const v of [
							state.energy,
							state.volume,
							state.echo,
							state.swell,
							state.boost,
							state.warp
						]) {
							expect(Number.isFinite(v)).toBe(true);
							expect(v).toBeGreaterThanOrEqual(0);
							expect(v).toBeLessThanOrEqual(1);
						}
						for (const e of events)
							if (e.note !== undefined) expect(Number.isFinite(e.note)).toBe(true);
					}
				}
			)
		);
	});

	it('property: more fingers never make the band thinner', () => {
		const counts = fc.integer({ min: 0, max: 5 });
		fc.assert(
			fc.property(counts, counts, counts, (a, b, more) => {
				const settle = (x: number, y: number) =>
					play(
						new Performance(),
						hold({ lead: showing(fingersUp(x)), support: showing(fingersUp(y), -0.5) }, 8)
					).state.energy;
				expect(settle(Math.min(5, a + more), b)).toBeGreaterThanOrEqual(settle(a, b) - 1e-9);
			}),
			{ numRuns: 40 }
		);
	});

	it('property: the second hand plays what the first would, an octave lower', () => {
		fc.assert(
			fc.property(fc.double({ min: -1, max: 1, noNaN: true }), (x) => {
				const first = new Performance().update(only('lead', hand('Open_Palm', x)), 0).state;
				const second = new Performance().update(only('support', hand('Open_Palm', x)), 0).state;
				return (
					second.voices.support.note === first.voices.lead.note + SECOND_SHIFT &&
					second.voices.support.lane === first.voices.lead.lane
				);
			})
		);
	});
});

describe('the conductor in the performance', () => {
	const pinching = (x: number, y: number): Hands => ({
		lead: { gesture: 'None', x, y, pinch: true },
		support: null
	});
	/** Pinch over `x`, hold until it takes the dial, then move to `y` and stay there. */
	function conduct(p: Performance, x: number, y: number, t0 = 0) {
		const steps: Array<[Hands, number]> = [
			[pinching(x, 0), 0.1],
			[pinching(x, 0), 0.6],
			[pinching(x, y), 0.1]
		];
		return play(p, steps, t0);
	}

	it('starts with the whole band, at its own tempo, in A', () => {
		const { state } = play(new Performance(), [[none, 0.1]]);
		expect(state.bpm).toBe(BPM);
		expect(state.transpose).toBe(0);
		expect(state.keyName).toBe('A');
		expect(state.sections).toEqual({ drums: 1, bass: 1, keys: 1, strings: 1 });
		expect(state.grabbed).toEqual([]);
	});

	it('takes a section out when the held hand is lowered over it', () => {
		const { state } = conduct(new Performance(), -0.9, -1);
		expect(state.grabbed).toEqual(['drums']);
		expect(state.sections.drums).toBeLessThan(0.5);
		expect(state.sections.bass).toBe(1);
		expect(state.dials.drums).toMatch(/%$/);
	});

	it('speeds the band up when the tempo hand is raised', () => {
		const { state } = conduct(new Performance(), 0.1, 1);
		expect(state.bpm).toBeGreaterThan(BPM);
		expect(state.dials.tempo).toBe(`${state.bpm} bpm`);
	});

	it('moves the key: chord tones, chord name and melody go up together', () => {
		const p = new Performance();
		const before = play(p, [[none, 0.1]]).state;
		const { state } = conduct(p, 0.6, 0.6);
		expect(state.transpose).toBeGreaterThan(0);
		expect(state.chord[0] - before.chord[0]).toBe(state.transpose);
		expect(state.chordName).not.toBe(before.chordName);
		expect(state.keyName).not.toBe('A');
	});

	it('moves along the scales with the mood dial', () => {
		const p = new Performance();
		const before = play(p, [[none, 0.1]]).state.scaleName;
		const { state } = conduct(p, 0.9, 0.8);
		expect(state.mood).toBeGreaterThan(0);
		expect(state.scaleName).not.toBe(before);
		expect(state.dials.mood).toBe(state.scaleName);
	});

	it('does not play a note with the hand that conducts', () => {
		const { state } = conduct(new Performance(), 0.1, 0.5);
		expect(state.voices.lead.gate).toBe(false);
		expect(state.voices.lead.arp).toBe(0);
	});

	it('lets go of the dial and keeps the value when the pinch opens', () => {
		const p = new Performance();
		const { t } = conduct(p, 0.1, 1);
		const { state } = play(p, [[lead('Open_Palm'), 0.4]], t);
		expect(state.grabbed).toEqual([]);
		expect(state.bpm).toBeGreaterThan(BPM);
	});

	it('still plucks on a quick pinch', () => {
		const { events } = play(new Performance(), [
			[none, 0.1],
			[pinching(0, 0), 0.1],
			[lead('Open_Palm'), 0.1]
		]);
		expect(events.filter((e) => e.type === 'pluck')).toHaveLength(1);
	});

	it('moves the mood by the same number of scales whatever the bar', () => {
		fc.assert(
			fc.property(fc.nat(500), fc.integer({ min: -9, max: 9 }), (bar, mood) => {
				const a = harmonyAt(bar, mood);
				const b = harmonyAt(bar, mood + 4);
				expect(b.scale.name).toBe(a.scale.name);
				expect(SCALES).toContain(a.scale);
			})
		);
	});
});
