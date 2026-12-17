import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import type { GestureName, Hand, Hands, Role } from './gestures';
import {
	BPM_MAX,
	BPM_MIN,
	CLAP_FAR,
	CLAP_NEAR,
	CLAP_SECONDS,
	JOIN_SECONDS,
	KEY_ROOT,
	LEAD_BASE,
	LETTER_HOLD,
	NUMBER_HOLD,
	OCTAVE_MAX,
	OCTAVE_MIN,
	Performance,
	REST_LINE,
	SCALES,
	SECOND_SHIFT,
	WARP_SECONDS,
	WORD_MAX,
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

const only = (role: Role, h: Hand): Hands =>
	role === 'lead' ? { lead: h, support: null } : { lead: null, support: h };
const types = (events: PerformanceEvent[]) => events.map((e) => e.type);

describe('Performance: two voices', () => {
	it('is idle with no hands', () => {
		const { state, events } = new Performance().update(none, 0);
		expect(state.active).toBe(false);
		expect(state.voices.lead.present).toBe(false);
		expect(state.voices.support.present).toBe(false);
		expect(state.voices.lead.gate || state.voices.support.gate).toBe(false);
		expect(state.volume).toBe(0.8);
		expect(state.echo).toBe(0.25);
		expect(state.marks).toEqual([]);
		expect(events).toEqual([]);
	});

	it('sings on an open palm only', () => {
		const p = new Performance();
		expect(play(p, [[lead('Open_Palm'), 0.016]]).state.voices.lead.gate).toBe(true);
		expect(play(p, [[lead('Closed_Fist'), 0.016]]).state.voices.lead.gate).toBe(false);
		expect(play(p, [[lead('Victory'), 0.016]]).state.voices.lead.gate).toBe(false);
	});

	it('arpeggiates on pointing up', () => {
		const { state } = play(new Performance(), [[lead('Pointing_Up'), 0.016]]);
		expect(state.voices.lead.arp).toBe(true);
		expect(state.voices.lead.gate).toBe(false);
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

	it('gives the second hand its own voice, an octave lower', () => {
		const p = new Performance();
		const { state } = play(p, [[{ lead: hand('None', 0.5), support: hand('Open_Palm', -1) }, 0.1]]);
		expect(state.voices.support.gate).toBe(true);
		expect(state.voices.lead.gate).toBe(false);
		expect(state.voices.support.note).toBe(LEAD_BASE + SECOND_SHIFT);
		expect(SECOND_SHIFT).toBe(-12);
	});

	it('lets one hand sing while the other arpeggiates', () => {
		const { state } = play(new Performance(), [[both('Open_Palm', 'Pointing_Up'), 0.1]]);
		expect(state.voices.lead.gate).toBe(true);
		expect(state.voices.support.arp).toBe(true);
		expect(state.voices.support.gate).toBe(false);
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
});

describe('Performance: one hand changes its own voice', () => {
	it('victory moves to the next chord, wrapping round', () => {
		const p = new Performance();
		const names: string[] = [];
		for (let i = 0; i < SCALES[0].progression.length; i++) {
			const { events } = play(p, [
				[lead('Victory'), 0.1],
				[lead('None'), 0.1]
			]);
			names.push(events.find((e) => e.type === 'chord')!.label);
		}
		expect(names[names.length - 1]).toBe(SCALES[0].progression[0].name);
	});

	it('says which hand did it', () => {
		for (const role of ['lead', 'support'] as const) {
			const { events } = play(new Performance(), [[only(role, hand('Victory')), 0.1]]);
			expect(events).toEqual([{ type: 'chord', label: 'F', role }]);
		}
	});

	it('acts once per gesture, not every frame', () => {
		const { events } = play(new Performance(), hold(lead('Victory'), 1));
		expect(events.filter((e) => e.type === 'chord')).toHaveLength(1);
	});

	it('builds chords from the key root', () => {
		const { state } = new Performance().update(none, 0);
		expect(state.chord).toEqual([KEY_ROOT, KEY_ROOT + 3, KEY_ROOT + 7]);
	});

	it('thumbs move the octave of that hand only, within limits', () => {
		for (const role of ['lead', 'support'] as const) {
			const other = role === 'lead' ? 'support' : 'lead';
			const p = new Performance();
			let state = p.update(none, 0).state;
			for (let i = 0; i < 6; i++)
				state = play(
					p,
					[
						[only(role, hand('Thumb_Up')), 0.1],
						[only(role, hand('None')), 2]
					],
					i * 10
				).state;
			expect(state.voices[role].octave).toBe(OCTAVE_MAX);
			expect(state.voices[other].octave).toBe(0);
			for (let i = 0; i < 6; i++)
				state = play(
					p,
					[
						[only(role, hand('Thumb_Down')), 0.1],
						[only(role, hand('None')), 2]
					],
					100 + i * 10
				).state;
			expect(state.voices[role].octave).toBe(OCTAVE_MIN);
		}
	});

	it('I-love-you turns the drums on and off, from either hand', () => {
		const p = new Performance();
		expect(play(p, [[lead('ILoveYou'), 0.1]]).state.drums).toBe(true);
		expect(play(p, [[only('support', hand('ILoveYou')), 0.1]], 5).state.drums).toBe(false);
	});

	it('waits a moment for the other hand when it is in view', () => {
		const p = new Performance();
		const first = play(p, [[both('Victory', 'None'), 0.1]]);
		expect(first.events).toEqual([]);
		const later = play(p, hold(both('Victory', 'None'), JOIN_SECONDS + 0.1), first.t);
		expect(types(later.events)).toEqual(['chord']);
	});

	it('still counts a short gesture that ended inside the wait', () => {
		const r = play(new Performance(), [
			[both('None', 'Victory'), 0.1],
			...hold(both('None', 'None'), JOIN_SECONDS + 0.1)
		]);
		expect(r.events).toEqual([{ type: 'chord', label: 'F', role: 'support' }]);
	});

	it('does not wait with one hand in view', () => {
		expect(types(play(new Performance(), [[lead('Victory'), 0.016]]).events)).toEqual(['chord']);
	});
});

describe('Performance: both hands change the band', () => {
	/** Both hands go to the gesture in the same frame, hold it, and let go. */
	const together = (gesture: GestureName, seconds = 0.5): Array<[Hands, number]> => [
		...hold(both(gesture, gesture), seconds),
		[both('None', 'None'), 0.1]
	];

	it('victory with both hands moves to the next scale, and leaves the chord', () => {
		const p = new Performance();
		const { events, state } = play(p, together('Victory'));
		expect(events).toEqual([{ type: 'scale', label: SCALES[1].name }]);
		expect(state.scaleName).toBe(SCALES[1].name);
		expect(state.chordName).toBe(SCALES[1].progression[0].name);
	});

	it('takes the other hand joining inside the wait as both hands', () => {
		const r = play(new Performance(), [
			[both('Victory', 'None'), 0.1],
			...hold(both('Victory', 'Victory'), 0.6)
		]);
		expect(types(r.events)).toEqual(['scale']);
	});

	it('lets a hand join a gesture the other already holds', () => {
		const r = play(new Performance(), [
			...hold(lead('Victory'), 0.5),
			...hold(both('Victory', 'Victory'), 0.6)
		]);
		expect(types(r.events)).toEqual(['chord', 'scale']);
	});

	it('thumbs with both hands change the tempo, and no octave', () => {
		const p = new Performance();
		const up = play(p, together('Thumb_Up'));
		expect(up.events).toEqual([{ type: 'tempo', label: '120 bpm' }]);
		const down = play(p, together('Thumb_Down'), 10);
		expect(down.state.bpm).toBe(110);
		expect(down.state.voices.lead.octave).toBe(0);
		expect(down.state.voices.support.octave).toBe(0);
	});

	it('keeps the tempo within its limits', () => {
		const p = new Performance();
		let state = p.update(none, 0).state;
		for (let i = 0; i < 12; i++) state = play(p, together('Thumb_Up'), i * 10).state;
		expect(state.bpm).toBe(BPM_MAX);
		for (let i = 0; i < 20; i++) state = play(p, together('Thumb_Down'), 200 + i * 10).state;
		expect(state.bpm).toBe(BPM_MIN);
	});

	it('keeps the chord position valid when the scale changes', () => {
		const p = new Performance();
		let t = 0;
		for (let i = 0; i < 3; i++)
			t = play(
				p,
				[
					[lead('Victory'), 0.1],
					[lead('None'), 0.1]
				],
				t
			).t;
		for (let i = 0; i < SCALES.length * 2; i++) {
			const r = play(p, together('Victory'), t + 5);
			t = r.t;
			expect(r.state.chord).toHaveLength(3);
			expect(r.state.chordName).toBeTruthy();
		}
	});

	it('Hype: I-love-you with both hands turns the drums on', () => {
		const p = new Performance();
		const { events, state } = play(p, together('ILoveYou'));
		expect(combos(events)).toEqual(['Hype']);
		expect(types(events)).toEqual(['combo']);
		expect(state.drums).toBe(true);
		expect(state.boost).toBeGreaterThan(0);
	});

	it('asks for the loop when both hands point up, and not when one does', () => {
		const p = new Performance();
		expect(types(play(p, hold(lead('Pointing_Up'), 0.5)).events)).toEqual([]);
		expect(play(p, together('Pointing_Up'), 5).events).toEqual([{ type: 'loop', label: 'Loop' }]);
	});

	it('Freeze: both fists, held, and it ends when they open', () => {
		const p = new Performance();
		const frozen = play(p, hold(both('Closed_Fist', 'Closed_Fist'), 0.5));
		expect(combos(frozen.events)).toEqual(['Freeze']);
		expect(frozen.state.freeze).toBe(true);
		expect(play(p, [[both('Closed_Fist', 'None'), 0.1]], frozen.t).state.freeze).toBe(false);
	});

	it('Swell: two open palms, the wider apart the bigger', () => {
		const p = new Performance();
		const near = play(p, hold(both('Open_Palm', 'Open_Palm', 0.1, -0.1), 2));
		expect(combos(near.events)).toEqual(['Swell']);
		const wide = play(p, hold(both('Open_Palm', 'Open_Palm', 0.9, -0.9), 2), near.t);
		expect(wide.state.swell).toBeGreaterThan(near.state.swell);
		expect(wide.state.swell).toBeLessThanOrEqual(1);
		const closed = play(p, hold(both('Closed_Fist', 'Open_Palm', 0.9, -0.9), 3), wide.t);
		expect(closed.state.swell).toBeLessThan(0.01);
	});

	it('property: one hand alone never changes the scale, the tempo or the loop', () => {
		const gestures = fc.constantFrom<GestureName>(
			'None',
			'Closed_Fist',
			'Open_Palm',
			'Pointing_Up',
			'Thumb_Down',
			'Thumb_Up',
			'Victory',
			'ILoveYou'
		);
		fc.assert(
			fc.property(
				fc.constantFrom<Role>('lead', 'support'),
				fc.array(fc.tuple(gestures, fc.double({ min: 0.01, max: 0.5, noNaN: true })), {
					maxLength: 60
				}),
				(role, frames) => {
					const p = new Performance();
					const r = play(
						p,
						frames.map(([gesture, dt]) => [only(role, hand(gesture)), dt])
					);
					const band = ['scale', 'tempo', 'loop', 'clap'];
					expect(r.events.filter((e) => band.includes(e.type))).toEqual([]);
					expect(combos(r.events).filter((c) => ['Hype', 'Freeze', 'Swell'].includes(c!))).toEqual(
						[]
					);
					expect(r.state.scaleName).toBe(SCALES[0].name);
					expect(r.state.bpm).toBe(110);
				}
			)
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

describe('Performance: the buttons of the page', () => {
	it('makes the same changes as the gestures', () => {
		const p = new Performance();
		expect(p.press('chord')).toEqual([{ type: 'chord', label: 'F' }]);
		expect(p.press('scale')).toEqual([{ type: 'scale', label: SCALES[1].name }]);
		expect(p.press('faster')).toEqual([{ type: 'tempo', label: '120 bpm' }]);
		expect(p.press('slower')).toEqual([{ type: 'tempo', label: '110 bpm' }]);
		expect(p.press('drums')).toEqual([{ type: 'drums', label: 'Drums on' }]);
		expect(p.press('drums')).toEqual([{ type: 'drums', label: 'Drums off' }]);
		expect(p.press('loop')).toEqual([{ type: 'loop', label: 'Loop' }]);
		expect(p.press('clap')).toEqual([{ type: 'clap', label: 'Clap' }]);
		const { state } = p.update(none, 0);
		expect(state.scaleName).toBe(SCALES[1].name);
		expect(state.bpm).toBe(110);
	});

	it('stops at the limits of the tempo', () => {
		const p = new Performance();
		for (let i = 0; i < 20; i++) p.press('faster');
		expect(p.press('faster')).toEqual([]);
		expect(p.update(none, 0).state.bpm).toBe(BPM_MAX);
	});
});

describe('Performance: combos in a row', () => {
	it('Drop: a fist, then an open palm, on either hand', () => {
		for (const role of ['lead', 'support'] as const) {
			const { events, state } = play(new Performance(), [
				[only(role, hand('Closed_Fist')), 0.1],
				[only(role, hand('Closed_Fist')), 0.3],
				[only(role, hand('Open_Palm')), 0.1]
			]);
			expect(combos(events)).toEqual(['Drop']);
			expect(state.boost).toBeGreaterThan(0.5);
		}
	});

	it('Drop does not fire if the fist ended long ago', () => {
		const { events } = play(new Performance(), [
			[lead('Closed_Fist'), 0.1],
			[lead('None'), 2],
			[lead('Open_Palm'), 0.1]
		]);
		expect(combos(events)).toEqual([]);
	});

	it('Rise: thumb up twice in quick succession', () => {
		const { events } = play(new Performance(), [
			[lead('Thumb_Up'), 0.1],
			[lead('None'), 0.3],
			[lead('Thumb_Up'), 0.3]
		]);
		expect(combos(events)).toEqual(['Rise']);
	});

	it('Rise needs the two thumbs close together, on the same hand', () => {
		const slow = play(new Performance(), [
			[lead('Thumb_Up'), 0.1],
			[lead('None'), 1],
			[lead('Thumb_Up'), 1]
		]);
		expect(combos(slow.events)).toEqual([]);
		const split = play(new Performance(), [
			[both('Thumb_Up', 'None'), 0.1],
			[both('None', 'None'), 0.3],
			[both('None', 'Thumb_Up'), 0.3]
		]);
		expect(combos(split.events)).toEqual([]);
	});

	it('Prism: point, victory, open palm, and the colours spin for a while', () => {
		const p = new Performance();
		const { events, state, t } = play(p, [
			[lead('Pointing_Up'), 0.1],
			[lead('Victory'), 0.6],
			[lead('Open_Palm'), 0.6]
		]);
		expect(combos(events)).toEqual(['Prism']);
		expect(state.hueSpin).toBe(true);
		expect(play(p, [[lead('Open_Palm'), 5]], t).state.hueSpin).toBe(false);
	});

	it('Prism does not fire when the steps are too slow', () => {
		const { events } = play(new Performance(), [
			[lead('Pointing_Up'), 0.1],
			[lead('None'), 2],
			[lead('Victory'), 1.5],
			[lead('Open_Palm'), 0.5]
		]);
		expect(combos(events)).not.toContain('Prism');
	});

	it('Prism does not fire again from the same steps inside its cooldown', () => {
		const p = new Performance();
		const steps: Array<[Hands, number]> = [
			[lead('Pointing_Up'), 0.05],
			[lead('Victory'), 0.05],
			[lead('Open_Palm'), 0.05]
		];
		const first = play(p, steps);
		const second = play(p, steps, first.t);
		expect(combos([...first.events, ...second.events])).toEqual(['Prism']);
	});

	it('does not repeat the same combo inside its cooldown', () => {
		const { events } = play(new Performance(), [
			[lead('Closed_Fist'), 0.1],
			[lead('Open_Palm'), 0.1],
			[lead('Closed_Fist'), 0.1],
			[lead('Open_Palm'), 0.1]
		]);
		expect(combos(events)).toEqual(['Drop']);
	});

	it('the boost fades away', () => {
		const p = new Performance();
		const { t } = play(p, [
			[lead('Closed_Fist'), 0.1],
			[lead('Open_Palm'), 0.1]
		]);
		expect(play(p, hold(lead('Open_Palm'), 6), t).state.boost).toBeLessThan(0.01);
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
			y: fc.double({ min: -1, max: 1, noNaN: true }),
			pinch: fc.boolean()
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
						const { state, events } = p.update({ lead: l, support: s }, t);
						for (const role of ['lead', 'support'] as const) {
							const voice = state.voices[role];
							const base = LEAD_BASE + (role === 'support' ? SECOND_SHIFT : 0);
							expect(voice.note).toBeGreaterThanOrEqual(base + OCTAVE_MIN * 12);
							expect(voice.note).toBeLessThanOrEqual(base + OCTAVE_MAX * 12 + 24);
							expect(voice.octave).toBeGreaterThanOrEqual(OCTAVE_MIN);
							expect(voice.octave).toBeLessThanOrEqual(OCTAVE_MAX);
							expect(voice.present).toBe(role === 'lead' ? !!l : !!s);
							expect(voice.gate && voice.arp).toBe(false);
							expect(laneNotes(p.scale, voice.octave)[voice.lane] - LEAD_BASE).toBe(
								voice.note - base
							);
						}
						expect(state.bpm).toBeGreaterThanOrEqual(BPM_MIN);
						expect(state.bpm).toBeLessThanOrEqual(BPM_MAX);
						expect(state.chord).toHaveLength(3);
						for (const v of [state.volume, state.echo, state.swell, state.boost, state.warp]) {
							expect(Number.isFinite(v)).toBe(true);
							expect(v).toBeGreaterThanOrEqual(0);
							expect(v).toBeLessThanOrEqual(1);
						}
						for (const e of events) if (e.type === 'pluck') expect(e.role).toBeDefined();
					}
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
});

describe('pinch and clap', () => {
	const pinching = (role: Role, x: number): Hands =>
		only(role, { gesture: 'None', x, y: 0, pinch: true });

	it('plucks the note under the hand, once per pinch', () => {
		const p = new Performance();
		const { events } = play(p, [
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

	it('plucks an octave lower on the second hand, and in the octave the hand is in', () => {
		const p = new Performance();
		play(p, [
			[only('support', hand('Thumb_Up')), 0.1],
			[only('support', hand('None')), 0.1]
		]);
		const { events } = play(p, [[pinching('support', -1), 0.1]], 5);
		expect(events).toEqual([
			{ type: 'pluck', label: midiName(LEAD_BASE), note: LEAD_BASE, role: 'support' }
		]);
	});

	it('plucks again when a pinching hand comes back after it left', () => {
		const { events } = play(new Performance(), [
			[pinching('lead', 0), 0.1],
			[none, 0.1],
			[pinching('lead', 0), 0.1]
		]);
		expect(events.filter((e) => e.type === 'pluck')).toHaveLength(2);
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
const RELAXED = shaped({});
const showing = (shape: HandShape | null, x = 0, y = 0): Hand => ({ gesture: 'None', x, y, shape });
/** The first hand with a shape, and maybe a second hand. */
const signing = (shape: HandShape | null, support: Hand | null = null, y = 0): Hands => ({
	lead: showing(shape, 0, y),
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
	it('turns the drive on and off with the horns, on either hand', () => {
		const p = new Performance();
		// Held for a while: it counts once.
		const on = play(p, hold(only('lead', signed('Rock')), 0.6));
		expect(on.events).toEqual([{ type: 'drive', label: 'Drive on' }]);
		expect(on.state.drive).toBe(true);
		const off = play(p, [[only('support', signed('Rock')), 0.1]], on.t);
		expect(off.events).toEqual([{ type: 'drive', label: 'Drive off' }]);
		expect(off.state.drive).toBe(false);
	});

	it('turns the swing on and off with the shaka', () => {
		const p = new Performance();
		const on = play(p, [[only('support', signed('Call')), 0.1]]);
		expect(on.events).toEqual([{ type: 'swing', label: 'Swing on' }]);
		expect(on.state.swing).toBe(true);
		const off = play(
			p,
			[
				[none, 0.1],
				[only('lead', signed('Call')), 0.1]
			],
			on.t
		);
		expect(off.state.swing).toBe(false);
	});

	it('fires Warp on the Vulcan salute of either hand, and lets it fade', () => {
		for (const role of ['lead', 'support'] as const) {
			const p = new Performance();
			const r = play(p, [[only(role, signed('Spock')), 0.1]]);
			expect(combos(r.events)).toEqual(['Warp']);
			expect(r.state.warp).toBeGreaterThan(0.9);
			const half = play(p, [[none, WARP_SECONDS / 2]], r.t);
			expect(half.state.warp).toBeGreaterThan(0.3);
			expect(half.state.warp).toBeLessThan(0.7);
			expect(play(p, [[none, WARP_SECONDS]], half.t).state.warp).toBe(0);
		}
	});

	it('does not fire Warp again inside its cooldown', () => {
		const r = play(new Performance(), [
			[only('lead', signed('Spock')), 0.1],
			[none, 0.1],
			[only('lead', signed('Spock')), 0.1]
		]);
		expect(combos(r.events)).toEqual(['Warp']);
	});

	it('does nothing for the signs that have no job', () => {
		const r = play(new Performance(), [
			[only('lead', signed('OK')), 0.1],
			[none, 0.1],
			[only('lead', signed('ILY')), 0.1]
		]);
		expect(r.events).toEqual([]);
	});

	it('starts in the gestures mode with nothing written', () => {
		const p = new Performance();
		const { state } = p.update(none, 0);
		expect(p.mode).toBe('gestures');
		expect(state.mode).toBe('gestures');
		expect(state.number).toBeNull();
		expect(state.word).toBe('');
		expect(state.marks).toEqual([]);
		expect(state.voices.lead.letter).toBeNull();
		expect(state.voices.lead.resting).toBe(false);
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
			const r = play(new Performance(), []);
			expect(r.state.number).toBeNull();
			const q = numbers();
			const { state, events } = play(q, hold(signing(fingersUp(n)), 0.3));
			expect(state.number).toBe(n);
			expect(state.voices.lead.gate).toBe(true);
			expect(state.voices.lead.note).toBe(notes[n - 1]);
			expect(state.voices.lead.lane).toBe(n - 1);
			expect(state.marks).toEqual([{ text: String(n), by: 'lead' }]);
			expect(of(events, 'number')).toEqual([
				{ type: 'number', label: String(n), note: notes[n - 1], role: 'lead' }
			]);
		}
	});

	it('adds the fingers of both hands, up to ten, and writes the sum between them', () => {
		const p = numbers();
		const notes = laneNotes(p.scale, 0);
		const { state, events } = play(
			p,
			hold(signing(fingersUp(5), showing(fingersUp(2), -0.5)), 0.3)
		);
		expect(state.number).toBe(7);
		expect(state.voices.lead.note).toBe(notes[6]);
		expect(state.voices.support.gate).toBe(false);
		expect(state.marks).toEqual([{ text: '7', by: 'both' }]);
		expect(of(events, 'number')[0].role).toBeUndefined();
		const ten = play(numbers(), hold(signing(fingersUp(5), showing(fingersUp(5))), 0.3));
		expect(ten.state.number).toBe(10);
		expect(ten.state.marks[0].text).toBe('10');
	});

	it('reads an ASL 8 on one hand as 8, and counts it as three fingers beside another hand', () => {
		const eight = fingersUp(8, 3);
		expect(play(numbers(), hold(signing(eight), 0.3)).state.number).toBe(8);
		expect(play(numbers(), hold(signing(eight, showing(fingersUp(1))), 0.3)).state.number).toBe(4);
	});

	it('plays on the second hand when it is the only one, an octave lower', () => {
		const p = numbers();
		const notes = laneNotes(p.scale, 0);
		const { state, events } = play(p, hold(only('support', showing(fingersUp(3))), 0.3));
		expect(state.voices.support.gate).toBe(true);
		expect(state.voices.lead.gate).toBe(false);
		expect(state.voices.support.note).toBe(notes[2] + SECOND_SHIFT);
		expect(state.marks).toEqual([{ text: '3', by: 'support' }]);
		expect(of(events, 'number')[0].role).toBe('support');
	});

	it('is silent at zero, and shows the zero', () => {
		const { state, events } = play(numbers(), hold(signing(fingersUp(0)), 0.3));
		expect(state.number).toBe(0);
		expect(state.voices.lead.gate).toBe(false);
		expect(state.marks).toEqual([{ text: '0', by: 'lead' }]);
		expect(of(events, 'number')).toEqual([]);
	});

	it('shows nothing with no hand, and nothing for a hand it cannot read', () => {
		const p = numbers();
		expect(play(p, hold(none, 0.3)).state.number).toBeNull();
		const unread = play(p, hold(signing(null), 0.3), 5).state;
		expect(unread.number).toBeNull();
		expect(unread.marks).toEqual([]);
	});

	it('waits for a number to hold before it sounds, so a passing count is not played', () => {
		const r = play(numbers(), [
			[signing(fingersUp(1)), 0.05],
			[signing(fingersUp(2)), 0.05],
			...hold(signing(fingersUp(3)), 0.3)
		]);
		expect(of(r.events, 'number').map((e) => e.label)).toEqual(['3']);
		expect(NUMBER_HOLD).toBeGreaterThan(0.05);
	});

	it('plays a number again after the hand closed', () => {
		const r = play(numbers(), [
			...hold(signing(fingersUp(2)), 0.3),
			...hold(signing(fingersUp(0)), 0.3),
			...hold(signing(fingersUp(2)), 0.3)
		]);
		expect(of(r.events, 'number').map((e) => e.label)).toEqual(['2', '2']);
	});

	it('stays on the top note for a number past the end of the scale', () => {
		const p = numbers();
		const steps = melodySteps(p.scale);
		const r = play(p, hold(signing(fingersUp(5), showing(fingersUp(5))), 0.3));
		expect(r.state.voices.lead.lane).toBe(Math.min(10, steps) - 1);
	});

	it('lets the gestures rest: no chord, octave, drums, combo, pluck or clap', () => {
		const p = numbers();
		const noisy = (gesture: GestureName, x: number): Hand => ({
			gesture,
			x,
			y: 0,
			pinch: true,
			shape: fingersUp(1)
		});
		const r = play(p, [
			[{ lead: noisy('Victory', 0.6), support: noisy('Victory', -0.6) }, 0.3],
			[{ lead: noisy('ILoveYou', 0.05), support: noisy('ILoveYou', -0.05) }, 0.3],
			[{ lead: noisy('Closed_Fist', 0.6), support: noisy('Closed_Fist', -0.6) }, 0.3],
			[{ lead: noisy('Open_Palm', 0.6), support: noisy('Open_Palm', -0.6) }, 0.3]
		]);
		expect(types(r.events)).toEqual(['number']);
		expect(r.state.freeze).toBe(false);
		expect(r.state.drums).toBe(false);
		expect(r.state.swell).toBe(0);
		expect(r.state.voices.lead.arp).toBe(false);
	});

	it('still takes the brightness from the height of the hand', () => {
		const { state } = play(numbers(), hold(signing(fingersUp(2), null, 1), 0.3));
		expect(state.voices.lead.cutoff).toBe(1);
	});

	it('property: always plays a note of the scale', () => {
		fc.assert(
			fc.property(
				fc.array(
					fc.tuple(fc.integer({ min: 0, max: 5 }), fc.option(fc.integer({ min: 0, max: 5 }))),
					{ minLength: 1, maxLength: 20 }
				),
				(frames) => {
					const p = numbers();
					const notes = laneNotes(p.scale, 0);
					const r = play(
						p,
						frames.flatMap(([a, b]) =>
							hold(signing(fingersUp(a), b === null ? null : showing(fingersUp(b))), 0.2)
						)
					);
					for (const e of of(r.events, 'number')) {
						expect(notes).toContain(e.note);
						expect(Number(e.label)).toBeGreaterThanOrEqual(1);
						expect(Number(e.label)).toBeLessThanOrEqual(10);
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
	/** Spells with one hand: each letter held, with the hand let go for a moment between. */
	const spell = (text: string, role: Role = 'lead'): Array<[Hands, number]> =>
		[...text].flatMap((ch) => [
			...hold(only(role, showing(ch === ' ' ? OPEN_HAND : letter(ch))), 0.5),
			...hold(only(role, showing(RELAXED)), 0.5)
		]);

	it('writes each letter that is held, and plays its note', () => {
		const p = letters();
		const notes = laneNotes(p.scale, 0);
		const r = play(p, spell('CAB'));
		expect(r.state.word).toBe('CAB');
		expect(of(r.events, 'letter')).toEqual([
			{ type: 'letter', label: 'C', note: notes[2], role: 'lead' },
			{ type: 'letter', label: 'A', note: notes[0], role: 'lead' },
			{ type: 'letter', label: 'B', note: notes[1], role: 'lead' }
		]);
	});

	it('sounds the letter and shows it while it is held', () => {
		const p = letters();
		const held = play(p, hold(signing(letter('B')), 0.5));
		expect(held.state.voices.lead.gate).toBe(true);
		expect(held.state.voices.lead.letter).toBe('B');
		expect(held.state.voices.lead.lane).toBe(1);
		expect(held.state.marks).toEqual([{ text: 'B', by: 'lead' }]);
		const after = play(p, hold(signing(RELAXED), 0.5), held.t);
		expect(after.state.voices.lead.gate).toBe(false);
		expect(after.state.voices.lead.letter).toBeNull();
		expect(after.state.marks).toEqual([]);
		expect(after.state.word).toBe('B');
	});

	it('spells with the second hand, an octave lower', () => {
		const p = letters();
		const notes = laneNotes(p.scale, 0);
		const r = play(p, spell('AB', 'support'));
		expect(r.state.word).toBe('AB');
		expect(of(r.events, 'letter').map((e) => [e.role, e.note])).toEqual([
			['support', notes[0] + SECOND_SHIFT],
			['support', notes[1] + SECOND_SHIFT]
		]);
	});

	it('takes a letter from each hand at once: two notes and two marks', () => {
		const p = letters();
		const r = play(p, hold({ lead: showing(letter('H')), support: showing(letter('I')) }, 0.5));
		expect(r.state.word).toBe('HI');
		expect(r.state.voices.lead.gate && r.state.voices.support.gate).toBe(true);
		expect(r.state.voices.support.note).toBe(
			r.state.voices.lead.note +
				SECOND_SHIFT +
				(laneNotes(p.scale, 0)[8] - laneNotes(p.scale, 0)[7])
		);
		expect(r.state.marks).toEqual([
			{ text: 'H', by: 'lead' },
			{ text: 'I', by: 'support' }
		]);
	});

	it('writes two letters that come at once from left to right', () => {
		const pair = (leadX: number): Hands => ({
			lead: showing(letter('I'), leadX),
			support: showing(letter('H'), -leadX)
		});
		expect(play(letters(), hold(pair(0.5), 0.5)).state.word).toBe('HI');
		expect(play(letters(), hold(pair(-0.5), 0.5)).state.word).toBe('IH');
	});

	it('goes round the notes of the scale as the alphabet goes on', () => {
		const p = letters();
		const steps = melodySteps(p.scale);
		const r = play(p, hold(signing(letter('Y')), 0.5));
		expect(r.state.voices.lead.lane).toBe(24 % steps);
	});

	it('does not write a letter the hand only passes through', () => {
		const r = play(letters(), [
			...hold(signing(letter('A')), 0.5),
			[signing(letter('S')), 0.1],
			[signing(letter('E')), 0.1],
			...hold(signing(letter('B')), 0.5)
		]);
		expect(r.state.word).toBe('AB');
		expect(LETTER_HOLD).toBeGreaterThan(0.1);
	});

	it('does not write a letter twice when the reading drops out for a moment', () => {
		const r = play(letters(), [
			...hold(signing(letter('A')), 0.5),
			[signing(RELAXED), 0.1],
			...hold(signing(letter('A')), 0.5)
		]);
		expect(r.state.word).toBe('A');
	});

	it('writes a double letter when the hand lets go between the two', () => {
		expect(play(letters(), spell('LL')).state.word).toBe('LL');
	});

	it('writes a space for an open hand, once, and never first', () => {
		const p = letters();
		const first = play(p, hold(signing(OPEN_HAND), 0.5));
		expect(first.state.word).toBe('');
		const r = play(p, [...spell('A'), ...spell(' '), ...spell(' '), ...spell('B')], first.t);
		expect(r.state.word).toBe('A B');
		expect(of(r.events, 'word')).toEqual([{ type: 'word', label: 'Space', role: 'lead' }]);
	});

	it('is silent on a space', () => {
		const p = letters();
		const { t } = play(p, spell('A'));
		const r = play(p, hold(signing(OPEN_HAND), 0.5), t);
		expect(r.state.voices.lead.gate).toBe(false);
		expect(r.state.marks).toEqual([]);
	});

	it('keeps the last characters when the word gets long', () => {
		const text = 'ABCDEFGHIKLMNOPQRSTUVWXY';
		const r = play(letters(), spell(text));
		expect(r.state.word).toBe(text.slice(-WORD_MAX));
	});

	it('wipes the word when both hands open, once', () => {
		const p = letters();
		const { t } = play(p, spell('HI'));
		const open = { lead: showing(OPEN_HAND), support: showing(OPEN_HAND) };
		const r = play(p, hold(open, 1), t);
		expect(r.state.word).toBe('');
		expect(of(r.events, 'word').map((e) => e.label)).toEqual(['Space', 'Cleared']);
		const again = play(p, hold(open, 1), r.t);
		expect(again.events).toEqual([]);
	});

	it('says nothing when both hands open over an empty word', () => {
		const open = { lead: showing(OPEN_HAND), support: showing(OPEN_HAND) };
		expect(play(letters(), hold(open, 1)).events).toEqual([]);
	});

	it('does not read a hand that rests below the line', () => {
		const p = letters();
		const low = REST_LINE - 0.1;
		const r = play(
			p,
			hold({ lead: showing(letter('A'), 0, 0), support: showing(letter('B'), 0, low) }, 0.5)
		);
		expect(r.state.word).toBe('A');
		expect(r.state.voices.support.resting).toBe(true);
		expect(r.state.voices.lead.resting).toBe(false);
		expect(r.state.voices.support.gate).toBe(false);
		const raised = play(
			p,
			hold({ lead: showing(RELAXED), support: showing(letter('B'), 0, REST_LINE) }, 0.5),
			r.t
		);
		expect(raised.state.word).toBe('AB');
	});

	it('takes the last letter off, or the whole word, for the keys', () => {
		const p = letters();
		expect(p.press('erase')).toEqual([]);
		expect(p.press('clear')).toEqual([]);
		const { t } = play(p, spell('CAB'));
		expect(p.press('erase')).toEqual([{ type: 'word', label: 'Erased' }]);
		expect(p.update(none, t + 1).state.word).toBe('CA');
		expect(p.press('clear')).toEqual([{ type: 'word', label: 'Cleared' }]);
		expect(p.update(none, t + 2).state.word).toBe('');
	});

	it('lets the gestures rest', () => {
		const p = letters();
		const noisy = (gesture: GestureName, x: number): Hand => ({
			gesture,
			x,
			y: 0,
			pinch: true,
			shape: RELAXED
		});
		const r = play(p, [
			[{ lead: noisy('Victory', 0.6), support: noisy('Victory', -0.6) }, 0.3],
			[{ lead: noisy('Closed_Fist', 0.05), support: noisy('Closed_Fist', -0.05) }, 0.3],
			[{ lead: noisy('Open_Palm', 0.6), support: noisy('Open_Palm', -0.6) }, 0.3]
		]);
		expect(r.events).toEqual([]);
		expect(r.state.freeze).toBe(false);
		expect(r.state.swell).toBe(0);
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
			const p = letters();
			const still = play(p, hold(traced(pointing, 0, 0, role), 0.5));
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
		const r = play(
			letters(),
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

	it('adds the Z after a letter that no moving finger makes, and after one that was taken off', () => {
		const p = letters();
		const { t } = play(p, spell('A'));
		const r = play(
			p,
			zPath.map(([x, y]) => [traced(shaped({ fingers: pointing.fingers }), x, y), 0.05]),
			t
		);
		expect(r.state.word).toBe('AZ');
		const q = letters();
		const still = play(q, [...spell('A'), ...hold(traced(pointing, 0, 0), 0.5)]);
		expect(still.state.word).toBe('AD');
		q.press('erase');
		const s = play(
			q,
			zPath.map(([x, y]) => [traced(pointing, x, y), 0.05]),
			still.t
		);
		expect(s.state.word).toBe('AZ');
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
			[lead('None'), 0.1],
			[lead('Thumb_Up'), 0.1]
		]);
		p.press('faster');
		p.setMode('numbers');
		const { state } = p.update(none, 10);
		expect(state.drums).toBe(true);
		expect(state.chordName).toBe('F');
		expect(state.bpm).toBe(120);
		expect(state.voices.lead.octave).toBe(1);
	});

	it('property: writes only what was held, in order, whichever hand spells', () => {
		fc.assert(
			fc.property(
				fc.array(
					fc.tuple(
						fc.constantFrom(...'ABCDEFGHIKLMNOPQRSTUVWXY'),
						fc.constantFrom<Role>('lead', 'support')
					),
					{ minLength: 1, maxLength: WORD_MAX }
				),
				(chars) => {
					const p = letters();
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
