import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import type { Hands } from './gestures';
import { DROP_SECONDS, Performance, type PerformanceEvent } from './performance';
import { BESIDE, PULSE_READS, PULSE_SECONDS, VirtualHands, digitOf } from './virtualHands';

const fingers = (h: Hands) => [h.support?.shape?.count ?? null, h.lead?.shape?.count ?? null];

/** Plays the virtual hands through the real rules, as the page does, and collects what happened. */
function perform(v: VirtualHands, p: Performance, seconds: number, from = 0) {
	const events: PerformanceEvent[] = [];
	let t = from;
	const step = () => {
		const r = p.update(v.hands(t), t);
		events.push(...r.events);
		for (const key of v.takeCommands()) {
			if (key === 'erase') p.erase();
			else events.push(...p.type(key, t));
		}
		return r.state;
	};
	let state = step();
	for (let i = 0; i < Math.round(seconds * 60); i++) {
		t += 1 / 60;
		state = step();
	}
	return { events, state, t };
}

describe('VirtualHands: pointers', () => {
	it('has no hands until something touches it', () => {
		expect(new VirtualHands().hands(0)).toEqual({ lead: null, support: null });
	});

	it('is an open hand while a pointer is down, where the pointer is', () => {
		const v = new VirtualHands();
		v.pointerDown(1, 0.4, -0.2);
		expect(v.hands(0).lead).toMatchObject({ gesture: 'Open_Palm', x: 0.4, y: -0.2, pinch: false });
		expect(fingers(v.hands(0))).toEqual([null, 5]);
		v.pointerMove(1, -0.5, 0.9);
		expect(v.hands(0.1).lead).toMatchObject({ gesture: 'Open_Palm', x: -0.5, y: 0.9 });
		v.pointerUp(1);
		expect(v.hands(0.2).lead).toBeNull();
	});

	it('keeps a pointer inside the field', () => {
		const v = new VirtualHands();
		v.pointerDown(1, 7, -7);
		expect(v.hands(0).lead).toMatchObject({ x: 1, y: -1 });
		v.hover(-9, 9);
		v.pointerUp(1);
		expect(v.hands(0).lead).toMatchObject({ x: -1, y: 1 });
	});

	it('ignores a move of a pointer that is not down', () => {
		const v = new VirtualHands();
		v.pointerMove(1, 0, 0);
		expect(v.hands(0).lead).toBeNull();
	});

	it('shows a quiet hand under a hovering mouse, and none when the mouse leaves', () => {
		const v = new VirtualHands();
		v.hover(0.2, 0.3);
		expect(v.hands(0).lead).toMatchObject({ gesture: 'None', x: 0.2, y: 0.3 });
		expect(fingers(v.hands(0))).toEqual([null, 0]);
		v.leave();
		expect(v.hands(0).lead).toBeNull();
	});

	it('makes the right finger of two the first hand and the left one the second', () => {
		const v = new VirtualHands();
		v.pointerDown(1, 0.6, 0);
		v.pointerDown(2, -0.6, 0.5);
		let h = v.hands(0);
		expect(h.lead).toMatchObject({ x: 0.6 });
		expect(h.support).toMatchObject({ gesture: 'Open_Palm', x: -0.6, y: 0.5 });
		expect(fingers(h)).toEqual([5, 5]);
		v.pointerMove(1, -0.9, 0);
		h = v.hands(0);
		expect(h.lead).toMatchObject({ x: -0.6 });
		expect(h.support).toMatchObject({ x: -0.9 });
	});

	it('takes no third finger', () => {
		const v = new VirtualHands();
		v.pointerDown(1, 0.6, 0);
		v.pointerDown(2, -0.6, 0);
		v.pointerDown(3, 0, 0);
		v.pointerUp(1);
		expect(v.hands(0).lead).toMatchObject({ x: -0.6 });
		expect(v.hands(0).support).toBeNull();
	});
});

describe('VirtualHands: keys', () => {
	it('says which keys it uses', () => {
		const v = new VirtualHands();
		for (const code of [
			'KeyA',
			'KeyZ',
			'Space',
			'Backspace',
			'Digit1',
			'Digit0',
			'Numpad7',
			'ArrowLeft',
			'ArrowRight',
			'ArrowUp',
			'ArrowDown',
			'Enter',
			'NumpadEnter',
			'ShiftLeft',
			'ShiftRight'
		])
			expect(v.keyDown(code)).toBe(true);
		for (const code of ['Tab', 'Escape', 'F5', 'BracketLeft']) expect(v.keyDown(code)).toBe(false);
	});

	it('knows the number of a digit key, and that 0 is ten', () => {
		expect(digitOf('Digit1')).toBe(1);
		expect(digitOf('Digit9')).toBe(9);
		expect(digitOf('Digit0')).toBe(10);
		expect(digitOf('Numpad4')).toBe(4);
		expect(digitOf('KeyA')).toBeNull();
	});

	it('puts a hand in the middle when a key is pressed with no pointer', () => {
		const v = new VirtualHands();
		v.keyDown('Digit5');
		const h = v.hands(0);
		expect(h.lead?.x).toBeCloseTo(0, 6);
		expect(h.lead?.y).toBe(0);
		expect(fingers(h)).toEqual([null, 5]);
		v.keyUp('Digit5');
		expect(fingers(v.hands(0))).toEqual([null, 0]);
	});

	it('holds up the fingers of a digit key, and brings in the second hand past five', () => {
		const v = new VirtualHands();
		v.hover(0.3, 0.1);
		const shown = (code: string) => {
			v.keyDown(code);
			const h = v.hands(0);
			v.keyUp(code);
			return fingers(h);
		};
		expect(shown('Digit1')).toEqual([null, 1]);
		expect(shown('Digit3')).toEqual([null, 3]);
		expect(shown('Digit5')).toEqual([null, 5]);
		expect(shown('Digit6')).toEqual([1, 5]);
		expect(shown('Digit9')).toEqual([4, 5]);
		expect(shown('Digit0')).toEqual([5, 5]);
		expect(v.hands(0).support).toBeNull();
	});

	it('shows the newest digit, and goes back to the older one when it is let go', () => {
		const v = new VirtualHands();
		v.keyDown('Digit2');
		v.keyDown('Digit4');
		v.keyDown('Digit4', true);
		expect(fingers(v.hands(0))).toEqual([null, 4]);
		v.keyUp('Digit4');
		expect(fingers(v.hands(0))).toEqual([null, 2]);
	});

	it('lets a digit decide the fingers of a pressed pointer, and of a second finger', () => {
		const v = new VirtualHands();
		v.pointerDown(1, 0.5, 0);
		v.pointerDown(2, -0.5, 0);
		v.keyDown('Digit2');
		expect(fingers(v.hands(0))).toEqual([0, 2]);
		v.keyUp('Digit2');
		expect(fingers(v.hands(0))).toEqual([5, 5]);
	});

	it('steps one column per arrow press, and stops at the ends', () => {
		const v = new VirtualHands();
		v.setLanes(11);
		v.keyDown('ArrowRight');
		const x0 = v.hands(0).lead!.x;
		v.keyDown('ArrowRight');
		expect(v.hands(0).lead!.x - x0).toBeCloseTo(2 / 11, 6);
		for (let i = 0; i < 40; i++) v.keyDown('ArrowLeft', true);
		expect(v.hands(0).lead!.x).toBeCloseTo(-1 + 1 / 11, 6);
		for (let i = 0; i < 40; i++) v.keyDown('ArrowRight');
		expect(v.hands(0).lead!.x).toBeCloseTo(1 - 1 / 11, 6);
	});

	it('keeps its place across the screen when the number of columns changes', () => {
		const v = new VirtualHands();
		v.setLanes(11);
		for (let i = 0; i < 40; i++) v.keyDown('ArrowRight');
		v.setLanes(15);
		v.setLanes(15);
		expect(v.hands(0).lead!.x).toBeGreaterThan(0.8);
		v.setLanes(0);
		expect(v.hands(0).lead!.x).toBe(0);
	});

	it('gives the pointer the hand back when it returns', () => {
		const v = new VirtualHands();
		v.keyDown('ArrowRight');
		v.pointerDown(1, -0.7, 0.2);
		expect(v.hands(0).lead).toMatchObject({ x: -0.7, y: 0.2 });
		v.pointerUp(1);
		expect(v.hands(0).lead).toBeNull();
	});

	it('holds a thumb up or down with the up and down arrows: one finger', () => {
		const v = new VirtualHands();
		v.keyDown('ArrowUp');
		expect(v.hands(0).lead).toMatchObject({ gesture: 'Thumb_Up' });
		expect(fingers(v.hands(0))).toEqual([null, 1]);
		v.keyDown('ArrowDown');
		expect(v.hands(0).lead?.gesture).toBe('Thumb_Down');
		v.keyUp('ArrowDown');
		v.keyUp('ArrowUp');
		expect(v.hands(0).lead?.gesture).toBe('None');
	});

	it('holds both fists with Enter, beside each other, then opens both hands for a moment', () => {
		const v = new VirtualHands();
		v.hover(0.3, 0.2);
		v.keyDown('Enter');
		const frozen = v.hands(0);
		expect(frozen.lead?.gesture).toBe('Closed_Fist');
		expect(frozen.support).toMatchObject({ gesture: 'Closed_Fist', x: 0.3 - BESIDE, y: 0.2 });
		expect(fingers(frozen)).toEqual([0, 0]);
		v.keyUp('Enter');
		const open = v.hands(1);
		expect(open.lead?.gesture).toBe('Open_Palm');
		expect(fingers(open)).toEqual([5, 5]);
		expect(fingers(v.hands(1 + PULSE_SECONDS / 2))).toEqual([5, 5]);
		const after = v.hands(1 + PULSE_SECONDS + 0.01);
		expect(after.support).toBeNull();
		expect(fingers(after)).toEqual([null, 0]);
	});

	it('shows the open hands for at least two reads, however slow the frames are', () => {
		const v = new VirtualHands();
		v.hover(0, 0);
		v.keyDown('Enter');
		v.keyUp('Enter');
		for (let i = 0; i < PULSE_READS; i++) expect(fingers(v.hands(i * 5))).toEqual([5, 5]);
		expect(fingers(v.hands(PULSE_READS * 5))).toEqual([null, 0]);
	});

	it('keeps the fists while either Enter key is still down, and opens no hand for another key', () => {
		const v = new VirtualHands();
		v.hover(0, 0);
		v.keyDown('Enter');
		v.keyDown('NumpadEnter');
		v.keyUp('Enter');
		expect(fingers(v.hands(0))).toEqual([0, 0]);
		v.keyUp('NumpadEnter');
		expect(fingers(v.hands(0))).toEqual([5, 5]);
		const w = new VirtualHands();
		w.hover(0, 0);
		w.keyDown('Digit3');
		w.keyUp('Digit3');
		expect(fingers(w.hands(0))).toEqual([null, 0]);
	});

	it('puts the borrowed hand on the side that has room', () => {
		const v = new VirtualHands();
		v.hover(-0.9, 0);
		v.keyDown('Enter');
		expect(v.hands(0).support?.x).toBeCloseTo(-0.9 + BESIDE, 6);
	});

	it('drops the open hands when there is no hand to show them on', () => {
		const v = new VirtualHands();
		v.hover(0, 0);
		v.keyDown('Enter');
		v.keyUp('Enter');
		v.leave();
		expect(v.hands(0)).toEqual({ lead: null, support: null });
	});

	it('hands letters, the space and Backspace over as commands', () => {
		const v = new VirtualHands();
		v.keyDown('KeyH');
		v.keyDown('KeyH', true);
		v.keyDown('KeyI');
		v.keyDown('Space');
		v.keyDown('Space', true);
		v.keyDown('Backspace');
		v.keyDown('Backspace', true);
		expect(v.takeCommands()).toEqual(['H', 'I', ' ', 'erase', 'erase']);
		expect(v.takeCommands()).toEqual([]);
		// Typing is no hand.
		expect(v.hands(0)).toEqual({ lead: null, support: null });
	});

	it('lets go of everything on reset', () => {
		const v = new VirtualHands();
		v.pointerDown(1, 0, 0);
		v.keyDown('Enter');
		v.keyDown('KeyA');
		v.keyUp('Enter');
		v.reset();
		expect(v.hands(0)).toEqual({ lead: null, support: null });
		expect(v.takeCommands()).toEqual([]);
		v.hover(0, 0);
		expect(fingers(v.hands(0))).toEqual([null, 0]);
	});
});

describe('VirtualHands through the rules of the instrument', () => {
	const setup = () => {
		const v = new VirtualHands();
		const p = new Performance();
		v.hover(0, 0);
		p.update(v.hands(0), 0);
		return { v, p };
	};
	const combos = (events: PerformanceEvent[]) => events.map((e) => e.combo ?? e.type);

	it('rests under a hovering mouse and sings under a press', () => {
		const { v, p } = setup();
		expect(perform(v, p, 0.2).state.voices.lead.gate).toBe(false);
		v.pointerDown(1, 0, 0);
		const r = perform(v, p, 0.2, 1);
		expect(r.state.voices.lead.gate).toBe(true);
		expect(r.events).toEqual([]);
	});

	it('plays a second voice under a second finger, and fills the band', () => {
		const { v, p } = setup();
		v.pointerDown(1, 0.8, 0);
		v.pointerDown(2, -0.2, 0.5);
		const { state } = perform(v, p, 6);
		expect(state.voices.lead.gate && state.voices.support.gate).toBe(true);
		expect(state.voices.support.note).toBeLessThan(state.voices.lead.note);
		expect(state.total).toBe(10);
		expect(state.energy).toBeGreaterThan(0.95);
	});

	it('plays runs of notes for the digit keys, and an octave up under the up arrow', () => {
		const { v, p } = setup();
		v.keyDown('Digit2');
		expect(perform(v, p, 0.2).state.voices.lead.arp).toBe(2);
		v.keyUp('Digit2');
		v.keyDown('ArrowUp');
		const up = perform(v, p, 0.2, 1).state.voices.lead;
		expect(up.octave).toBe(1);
		expect(up.arp).toBe(1);
	});

	it('freezes while Enter is held, and drops when it is let go', () => {
		const { v, p } = setup();
		v.keyDown('Enter');
		const on = perform(v, p, 0.3);
		expect(combos(on.events)).toEqual(['Freeze']);
		expect(on.state.freeze).toBe(true);
		v.keyUp('Enter');
		const off = perform(v, p, 0.5, on.t);
		expect(combos(off.events)).toEqual(['Drop']);
		expect(off.state.freeze).toBe(false);
		expect(PULSE_SECONDS).toBeLessThan(DROP_SECONDS);
	});

	it('leaves the echo alone when a key borrows the second hand, and does not clap', () => {
		const { v, p } = setup();
		const before = perform(v, p, 0.1).state;
		v.keyDown('Enter');
		const during = p.update(v.hands(0.2), 0.2);
		expect(during.state.voices.support.present).toBe(true);
		expect(during.state.echo).toBeCloseTo(before.echo, 6);
		v.keyUp('Enter');
		expect(combos(perform(v, p, 1, 0.2).events)).not.toContain('clap');
	});

	it('writes what is typed, and takes it off again', () => {
		const { v, p } = setup();
		let t = 0;
		for (const code of ['KeyH', 'KeyI', 'Space', 'KeyU', 'KeyX', 'Backspace']) {
			v.keyDown(code);
			v.keyUp(code);
			({ t } = perform(v, p, 0.1, t));
		}
		const r = perform(v, p, 0.1, t);
		expect(r.state.word).toBe('HI U');
		expect(r.state.voices.lead.gate).toBe(false);
	});

	it('property: never puts a hand outside the field, and its fingers are 0 to 5', () => {
		const action = fc.oneof(
			fc.record({
				kind: fc.constant('down' as const),
				id: fc.nat(3),
				x: fc.double({ min: -3, max: 3, noNaN: true }),
				y: fc.double({ min: -3, max: 3, noNaN: true })
			}),
			fc.record({ kind: fc.constant('up' as const), id: fc.nat(3) }),
			fc.record({
				kind: fc.constantFrom('key' as const, 'keyup' as const),
				code: fc.constantFrom(
					'Enter',
					'Digit3',
					'Digit8',
					'Digit0',
					'ArrowLeft',
					'ArrowRight',
					'ArrowUp',
					'KeyQ'
				)
			}),
			fc.record({
				kind: fc.constant('hover' as const),
				x: fc.double({ min: -3, max: 3, noNaN: true }),
				y: fc.double({ min: -3, max: 3, noNaN: true })
			}),
			fc.record({ kind: fc.constant('leave' as const) })
		);
		fc.assert(
			fc.property(fc.array(action, { maxLength: 40 }), (actions) => {
				const v = new VirtualHands();
				let t = 0;
				for (const a of actions) {
					if (a.kind === 'down') v.pointerDown(a.id, a.x, a.y);
					else if (a.kind === 'up') v.pointerUp(a.id);
					else if (a.kind === 'key') v.keyDown(a.code);
					else if (a.kind === 'keyup') v.keyUp(a.code);
					else if (a.kind === 'hover') v.hover(a.x, a.y);
					else v.leave();
					t += 0.016;
					const h = v.hands(t);
					if (h.support) expect(h.lead).not.toBeNull();
					for (const hand of [h.lead, h.support]) {
						if (!hand) continue;
						expect(Math.abs(hand.x)).toBeLessThanOrEqual(1);
						expect(Math.abs(hand.y)).toBeLessThanOrEqual(1);
						expect(hand.shape!.count).toBeGreaterThanOrEqual(0);
						expect(hand.shape!.count).toBeLessThanOrEqual(5);
					}
				}
			})
		);
	});

	it('property: a digit key shows that many fingers in all', () => {
		fc.assert(
			fc.property(fc.integer({ min: 0, max: 9 }), (d) => {
				const v = new VirtualHands();
				v.keyDown(`Digit${d}`);
				const [second, first] = fingers(v.hands(0));
				expect((second ?? 0) + (first ?? 0)).toBe(d === 0 ? 10 : d);
			})
		);
	});
});

describe('VirtualHands: Shift is the pinch', () => {
	it('pinches while Shift is down and lets go when it is up', () => {
		const v = new VirtualHands();
		v.pointerDown(1, 0.2, 0.1);
		expect(v.hands(0).lead?.pinch).toBe(false);
		expect(v.keyDown('ShiftLeft')).toBe(true);
		expect(v.hands(0).lead?.pinch).toBe(true);
		v.keyUp('ShiftLeft');
		expect(v.hands(0).lead?.pinch).toBe(false);
	});

	it('conducts through the real rules: hold Shift, move the pointer up, the tempo rises', () => {
		const v = new VirtualHands();
		const p = new Performance();
		v.pointerDown(1, 0.1, 0);
		v.keyDown('ShiftLeft');
		perform(v, p, 0.7);
		v.pointerMove(1, 0.1, 0.8);
		const { state } = perform(v, p, 0.2, 0.7);
		expect(state.grabbed).toEqual(['tempo']);
		expect(state.bpm).toBeGreaterThan(110);
		expect(state.conducted).toBe(true);
		p.resetDials();
		expect(perform(v, p, 0.1, 1).state.bpm).toBe(110);
	});
});
