import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import type { GestureName, Hands } from './gestures';
import { Performance, type PerformanceEvent } from './performance';
import { BESIDE, PULSE_SECONDS, SUPPORT_REST, VirtualHands, digitOf } from './virtualHands';

/** Reads the hands every 1/60 s for `seconds`, starting at `from`. */
function watch(v: VirtualHands, seconds: number, from = 0): { frames: Hands[]; t: number } {
	const frames: Hands[] = [];
	let t = from;
	for (let i = 0; i < Math.round(seconds * 60); i++) {
		t += 1 / 60;
		frames.push(v.hands(t));
	}
	return { frames, t };
}
const leadGestures = (frames: Hands[]) => {
	const out: GestureName[] = [];
	for (const f of frames) {
		const g = f.lead?.gesture ?? 'None';
		if (out[out.length - 1] !== g) out.push(g);
	}
	return out;
};

/** Plays the virtual hands through the real rules and collects what happened. */
function perform(v: VirtualHands, p: Performance, seconds: number, from = 0) {
	const events: PerformanceEvent[] = [];
	let t = from;
	// As the page does: the hands go through the rules, then the commands of the keys.
	const step = () => {
		const r = p.update(v.hands(t), t);
		events.push(...r.events);
		for (const command of v.takeCommands()) events.push(...p.press(command));
		return r.state;
	};
	let state = step();
	for (let i = 0; i < Math.round(seconds * 60); i++) {
		t += 1 / 60;
		step();
	}
	state = p.update(v.hands(t), t).state;
	return { events, state, t };
}

describe('VirtualHands: pointers', () => {
	it('has no hands until something touches it', () => {
		expect(new VirtualHands().hands(0)).toEqual({ lead: null, support: null });
	});

	it('plays while a pointer is down, where the pointer is', () => {
		const v = new VirtualHands();
		v.pointerDown(1, 0.4, -0.2);
		expect(v.hands(0).lead).toEqual({ gesture: 'Open_Palm', x: 0.4, y: -0.2, pinch: false });
		v.pointerMove(1, -0.5, 0.9);
		expect(v.hands(0.1).lead).toMatchObject({ gesture: 'Open_Palm', x: -0.5, y: 0.9 });
		v.pointerUp(1);
		expect(v.hands(0.2).lead).toBeNull();
	});

	it('keeps a pointer inside the field', () => {
		const v = new VirtualHands();
		v.pointerDown(1, 7, -7);
		expect(v.hands(0).lead).toMatchObject({ x: 1, y: -1 });
		v.pointerMove(1, -3, 3);
		expect(v.hands(0).lead).toMatchObject({ x: -1, y: 1 });
		v.hover(9, 9);
		v.pointerUp(1);
		expect(v.hands(0).lead).toMatchObject({ x: 1, y: 1 });
	});

	it('ignores a move of a pointer that is not down', () => {
		const v = new VirtualHands();
		v.pointerMove(5, 0.5, 0.5);
		expect(v.hands(0).lead).toBeNull();
	});

	it('shows a silent hand under a hovering mouse', () => {
		const v = new VirtualHands();
		v.hover(0.2, 0.3);
		expect(v.hands(0).lead).toEqual({ gesture: 'None', x: 0.2, y: 0.3, pinch: false });
		v.leave();
		expect(v.hands(0).lead).toBeNull();
	});

	it('makes the right finger of two the lead and the left one the support', () => {
		const v = new VirtualHands();
		v.pointerDown(1, 0.6, 0);
		v.pointerDown(2, -0.6, 0.5);
		let h = v.hands(0);
		expect(h.lead).toMatchObject({ gesture: 'Open_Palm', x: 0.6 });
		expect(h.support).toMatchObject({ gesture: 'Open_Palm', x: -0.6, y: 0.5 });
		// They cross over.
		v.pointerMove(1, -0.9, 0);
		h = v.hands(0);
		expect(h.lead).toMatchObject({ x: -0.6 });
		expect(h.support).toMatchObject({ x: -0.9 });
	});

	it('takes no third finger', () => {
		const v = new VirtualHands();
		v.pointerDown(1, 0.6, 0);
		v.pointerDown(2, -0.6, 0);
		v.pointerDown(3, 0, 0.9);
		v.pointerUp(3);
		const h = v.hands(0);
		expect(h.lead).toMatchObject({ x: 0.6 });
		expect(h.support).toMatchObject({ x: -0.6 });
	});
});

describe('VirtualHands: keys', () => {
	it('says which keys it uses', () => {
		const v = new VirtualHands();
		for (const code of [
			'KeyZ',
			'KeyA',
			'KeyF',
			'KeyX',
			'KeyV',
			'KeyC',
			'KeyS',
			'KeyD',
			'KeyL',
			'KeyP',
			'KeyH',
			'Space',
			'ArrowLeft',
			'ArrowRight',
			'ArrowUp',
			'ArrowDown',
			'BracketLeft',
			'BracketRight',
			'Minus',
			'Equal'
		])
			expect(v.keyDown(code)).toBe(true);
		for (const code of ['KeyQ', 'Tab', 'Escape', 'Enter', 'F5'])
			expect(v.keyDown(code)).toBe(false);
	});

	it('puts the lead under the keyboard when a key is pressed with no pointer', () => {
		const v = new VirtualHands();
		v.setLanes(11);
		v.keyDown('KeyZ');
		const lead = v.hands(0).lead;
		expect(lead?.gesture).toBe('Open_Palm');
		expect(lead?.x).toBeCloseTo(-1 + 1 / 11, 6);
		v.keyUp('KeyZ');
		expect(v.hands(0.1).lead?.gesture).toBe('None');
	});

	it('steps one column per arrow press, and stops at the ends', () => {
		const v = new VirtualHands();
		v.setLanes(5);
		const xs: number[] = [];
		for (let i = 0; i < 7; i++) {
			v.keyDown('ArrowRight', i > 2);
			xs.push(v.hands(i).lead!.x);
		}
		expect(xs.slice(0, 4).map((x) => +x.toFixed(2))).toEqual([-0.4, 0, 0.4, 0.8]);
		expect(xs[6]).toBeCloseTo(0.8, 6);
		for (let i = 0; i < 9; i++) v.keyDown('ArrowLeft');
		expect(v.hands(9).lead!.x).toBeCloseTo(-0.8, 6);
	});

	it('keeps its place across the screen when the number of columns changes', () => {
		const v = new VirtualHands();
		v.setLanes(11);
		for (let i = 0; i < 10; i++) v.keyDown('ArrowRight');
		v.setLanes(15);
		expect(v.hands(0).lead!.x).toBeCloseTo(1 - 1 / 15, 6);
		v.setLanes(0);
		expect(v.hands(0).lead!.x).toBe(0);
	});

	it('gives the pointer the lead back when it returns', () => {
		const v = new VirtualHands();
		v.keyDown('KeyZ');
		v.keyUp('KeyZ');
		v.hover(0.5, 0.5);
		expect(v.hands(0).lead).toMatchObject({ x: 0.5, y: 0.5 });
		v.leave();
		expect(v.hands(0).lead).toBeNull();
	});

	it('holds A for the arpeggio and F for both fists', () => {
		const v = new VirtualHands();
		v.keyDown('KeyA');
		expect(v.hands(0).lead?.gesture).toBe('Pointing_Up');
		expect(v.hands(0).support).toBeNull();
		v.keyDown('KeyF');
		v.keyDown('KeyF', true);
		const h = v.hands(0);
		expect(h.lead?.gesture).toBe('Closed_Fist');
		expect(h.support).toMatchObject({ gesture: 'Closed_Fist', y: h.lead!.y });
		expect(Math.abs(h.lead!.x - h.support!.x)).toBeCloseTo(BESIDE, 6);
		v.keyUp('KeyF');
		v.keyUp('KeyA');
		expect(v.hands(0)).toMatchObject({ lead: { gesture: 'None' }, support: null });
	});

	it('taps a gesture for a moment and then lets go', () => {
		const v = new VirtualHands();
		v.hover(0, 0);
		v.keyDown('ArrowUp');
		const { frames } = watch(v, 0.5);
		expect(leadGestures(frames)).toEqual(['Thumb_Up', 'None']);
		const held = frames.filter((f) => f.lead?.gesture === 'Thumb_Up').length / 60;
		expect(held).toBeGreaterThanOrEqual(PULSE_SECONDS - 0.02);
		expect(held).toBeLessThan(PULSE_SECONDS + 0.05);
	});

	it('shows a tap for at least two reads, however slow the frames are', () => {
		const v = new VirtualHands();
		v.hover(0, 0);
		v.keyDown('ArrowUp');
		expect(v.hands(0).lead?.gesture).toBe('Thumb_Up');
		expect(v.hands(5).lead?.gesture).toBe('Thumb_Up');
		expect(v.hands(10).lead?.gesture).toBe('None');
	});

	it('ignores the repeats of a held tap key', () => {
		const v = new VirtualHands();
		v.hover(0, 0);
		v.keyDown('ArrowUp');
		for (let i = 0; i < 20; i++) expect(v.keyDown('ArrowUp', true)).toBe(true);
		expect(leadGestures(watch(v, 1).frames)).toEqual(['Thumb_Up', 'None']);
	});

	it('puts a gap between two taps of the same key, so both are seen', () => {
		const v = new VirtualHands();
		v.hover(0, 0);
		v.keyDown('ArrowUp');
		v.keyDown('ArrowUp');
		expect(leadGestures(watch(v, 1).frames)).toEqual(['Thumb_Up', 'None', 'Thumb_Up', 'None']);
	});

	it('plays a run of gestures without gaps', () => {
		const v = new VirtualHands();
		v.hover(0, 0);
		v.keyDown('KeyP');
		expect(leadGestures(watch(v, 1).frames)).toEqual([
			'Pointing_Up',
			'Victory',
			'Open_Palm',
			'None'
		]);
	});

	it('brings in the second hand for a key of both hands, beside the first, and takes it away again', () => {
		const v = new VirtualHands();
		v.hover(0.3, 0.2);
		v.keyDown('KeyH');
		const first = v.hands(0);
		expect(first.support).toEqual({
			gesture: 'ILoveYou',
			x: 0.3 - BESIDE,
			y: 0.2,
			pinch: false,
			shape: undefined
		});
		expect(first.lead?.gesture).toBe('ILoveYou');
		expect(watch(v, 0.5).frames.at(-1)!.support).toBeNull();
	});

	it('puts the borrowed hand on the side that has room', () => {
		const v = new VirtualHands();
		v.hover(-0.9, 0);
		v.keyDown('KeyF');
		expect(v.hands(0).support?.x).toBeCloseTo(-0.9 + BESIDE, 6);
	});

	it('rests the second hand at its own place when there is no first hand', () => {
		const v = new VirtualHands();
		v.keyDown('KeyH');
		v.hover(0, 0);
		v.leave();
		expect(v.hands(0).lead).toBeNull();
		expect(v.hands(0).support).toMatchObject(SUPPORT_REST);
	});

	it('pinches with X', () => {
		const v = new VirtualHands();
		v.hover(0.3, 0);
		v.keyDown('KeyX');
		expect(v.hands(0).lead).toMatchObject({ gesture: 'None', pinch: true });
		const { frames } = watch(v, 0.5, 0.01);
		expect(frames.at(-1)).toMatchObject({ lead: { pinch: false }, support: null });
	});

	it('hands the keys of the band over as commands, once per press', () => {
		const v = new VirtualHands();
		const keys = {
			KeyC: 'chord',
			KeyS: 'scale',
			KeyD: 'drums',
			KeyL: 'loop',
			KeyV: 'clap',
			BracketRight: 'faster',
			Equal: 'faster',
			BracketLeft: 'slower',
			Minus: 'slower'
		};
		for (const [code, command] of Object.entries(keys)) {
			expect(v.keyDown(code)).toBe(true);
			expect(v.keyDown(code, true)).toBe(true);
			expect(v.takeCommands()).toEqual([command]);
			expect(v.takeCommands()).toEqual([]);
		}
		expect(v.hands(0)).toEqual({ lead: null, support: null });
		v.keyDown('KeyC');
		v.reset();
		expect(v.takeCommands()).toEqual([]);
	});

	it('lets go of everything on reset', () => {
		const v = new VirtualHands();
		v.pointerDown(1, 0, 0);
		v.keyDown('KeyF');
		v.keyDown('ArrowUp');
		v.reset();
		expect(v.hands(0)).toEqual({ lead: null, support: null });
		v.hover(0, 0);
		expect(v.hands(0).lead?.gesture).toBe('None');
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
	const types = (events: PerformanceEvent[]) => events.map((e) => e.combo ?? e.type);

	it('changes chord, scale, octave, tempo and drums with one key each', () => {
		const { v, p } = setup();
		let t = 0;
		const press = (code: string) => {
			v.keyDown(code);
			v.keyUp(code);
			const r = perform(v, p, 0.5, t);
			t = r.t;
			return r;
		};
		expect(types(press('KeyC').events)).toEqual(['chord']);
		expect(press('KeyS').state.scaleName).toBe('Major pentatonic');
		expect(press('ArrowDown').state.voices.lead.octave).toBe(-1);
		expect(press('BracketRight').state.bpm).toBe(120);
		expect(press('Minus').state.bpm).toBe(110);
		expect(press('KeyD').state.drums).toBe(true);
		expect(types(press('KeyL').events)).toEqual(['loop']);
		expect(types(press('KeyX').events)).toEqual(['pluck']);
		expect(types(press('KeyV').events)).toEqual(['clap']);
	});

	it('fires Drop with Space, Prism with P, Hype with H and Rise with Up twice', () => {
		for (const [keys, combo] of [
			[['Space'], 'Drop'],
			[['KeyP'], 'Prism'],
			[['KeyH'], 'Hype'],
			[['ArrowUp', 'ArrowUp'], 'Rise']
		] as const) {
			const { v, p } = setup();
			for (const k of keys) v.keyDown(k);
			expect(types(perform(v, p, 1).events)).toContain(combo);
		}
	});

	it('freezes while F is held', () => {
		const { v, p } = setup();
		v.keyDown('KeyF');
		const on = perform(v, p, 0.3);
		expect(types(on.events)).toContain('Freeze');
		expect(on.state.freeze).toBe(true);
		v.keyUp('KeyF');
		expect(perform(v, p, 0.3, on.t).state.freeze).toBe(false);
	});

	it('swells when two fingers are down', () => {
		const { v, p } = setup();
		v.pointerDown(1, 0.8, 0);
		v.pointerDown(2, -0.8, 0);
		const r = perform(v, p, 1);
		expect(types(r.events)).toContain('Swell');
		expect(r.state.swell).toBeGreaterThan(0.5);
	});

	it('leaves the echo alone when a key borrows the second hand, and does not clap', () => {
		const { v, p } = setup();
		const before = perform(v, p, 0.1).state;
		v.keyDown('KeyH');
		const during = p.update(v.hands(0.2), 0.2);
		expect(during.state.voices.support.present).toBe(true);
		expect(during.state.echo).toBeCloseTo(before.echo, 6);
		expect(types(perform(v, p, 1, 0.2).events)).not.toContain('clap');
	});

	it('plays a second voice under a second finger', () => {
		const { v, p } = setup();
		v.pointerDown(1, 0.8, 0);
		v.pointerDown(2, -0.2, 0.5);
		const { voices } = perform(v, p, 0.2).state;
		expect(voices.lead.gate && voices.support.gate).toBe(true);
		expect(voices.support.note).toBeLessThan(voices.lead.note);
	});

	it('never puts a hand outside the field, whatever is pressed', () => {
		const action = fc.oneof(
			fc.record({
				kind: fc.constant('down' as const),
				id: fc.nat(3),
				x: fc.double({ min: -3, max: 3, noNaN: true }),
				y: fc.double({ min: -3, max: 3, noNaN: true })
			}),
			fc.record({ kind: fc.constant('up' as const), id: fc.nat(3) }),
			fc.record({
				kind: fc.constant('key' as const),
				code: fc.constantFrom('KeyZ', 'KeyF', 'KeyC', 'KeyX', 'ArrowLeft', 'ArrowRight', 'KeyH')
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
					else if (a.kind === 'hover') v.hover(a.x, a.y);
					else v.leave();
					t += 0.016;
					const h = v.hands(t);
					for (const hand of [h.lead, h.support]) {
						if (hand && (Math.abs(hand.x) > 1 || Math.abs(hand.y) > 1)) return false;
					}
					if (h.lead && h.support && h.support.x > h.lead.x && a.kind === 'down') return false;
				}
				return true;
			})
		);
	});
});

describe('VirtualHands: numbers mode', () => {
	const numbers = () => {
		const v = new VirtualHands();
		v.setMode('numbers');
		return v;
	};

	it('knows the number of a digit key, and that 0 is ten', () => {
		expect(digitOf('Digit1')).toBe(1);
		expect(digitOf('Digit9')).toBe(9);
		expect(digitOf('Digit0')).toBe(10);
		expect(digitOf('Numpad7')).toBe(7);
		expect(digitOf('KeyA')).toBeNull();
		expect(digitOf('Digit10')).toBeNull();
	});

	it('holds the number of a key while the key is down', () => {
		const v = numbers();
		expect(v.keyDown('Digit3')).toBe(true);
		expect(v.hands(0).lead?.shape).toMatchObject({ number: 3, count: 3, letter: null });
		v.keyUp('Digit3');
		expect(v.hands(0.1).lead?.shape).toBeNull();
	});

	it('shows the newest key, and goes back to the older one when it is let go', () => {
		const v = numbers();
		v.keyDown('Digit2');
		v.keyDown('Digit8');
		expect(v.hands(0).lead?.shape?.number).toBe(8);
		expect(v.hands(0).lead?.shape?.count).toBe(5);
		// A key that repeats while held does not jump the queue.
		expect(v.keyDown('Digit2', true)).toBe(true);
		expect(v.hands(0).lead?.shape?.number).toBe(8);
		v.keyUp('Digit8');
		expect(v.hands(0.1).lead?.shape?.number).toBe(2);
	});

	it('takes the number from where the field is pressed: 1 on the left, 10 on the right', () => {
		const v = numbers();
		v.pointerDown(1, -1, 0);
		expect(v.hands(0).lead?.shape?.number).toBe(1);
		v.pointerMove(1, 0.01, 0);
		expect(v.hands(0).lead?.shape?.number).toBe(6);
		v.pointerMove(1, 1, 0);
		expect(v.hands(0).lead?.shape?.number).toBe(10);
		v.pointerUp(1);
		v.hover(0.5, 0);
		expect(v.hands(0).lead?.shape).toBeNull();
	});

	it('ignores the digit keys in the gestures mode', () => {
		const v = new VirtualHands();
		expect(v.keyDown('Digit3')).toBe(false);
		v.keyDown('KeyZ');
		expect(v.hands(0).lead?.shape).toBeUndefined();
	});

	it('lets go of the keys when the mode changes and on reset', () => {
		const v = numbers();
		v.keyDown('Digit3');
		v.setMode('numbers');
		expect(v.hands(0).lead?.shape).toBeNull();
		v.keyDown('Digit4');
		v.reset();
		v.keyDown('ArrowLeft');
		expect(v.hands(0).lead?.shape).toBeNull();
	});

	it('plays the number through the rules of the instrument', () => {
		const v = numbers();
		const p = new Performance();
		p.setMode('numbers');
		v.keyDown('Digit4');
		const r = perform(v, p, 0.5);
		expect(r.events.filter((e) => e.type === 'number').map((e) => e.label)).toEqual(['4']);
		expect(r.state.marks).toEqual([{ text: '4', by: 'lead' }]);
		expect(r.state.voices.lead.gate).toBe(true);
		v.keyUp('Digit4');
		expect(perform(v, p, 0.5, r.t).state.voices.lead.gate).toBe(false);
	});

	it('shows the number of the last key pressed, whatever is typed', () => {
		fc.assert(
			fc.property(
				fc.array(fc.integer({ min: 0, max: 9 }), { minLength: 1, maxLength: 8 }),
				(digits) => {
					const v = numbers();
					const p = new Performance();
					p.setMode('numbers');
					let t = 0;
					let state = p.update(v.hands(t), t).state;
					for (const d of digits) {
						v.keyDown(`Digit${d}`);
						({ state, t } = perform(v, p, 0.3, t));
						expect(state.number).toBe(d === 0 ? 10 : d);
						v.keyUp(`Digit${d}`);
					}
					expect(perform(v, p, 0.3, t).state.number).toBeNull();
				}
			)
		);
	});
});

describe('VirtualHands: letters mode', () => {
	const letters = () => {
		const v = new VirtualHands();
		v.setMode('letters');
		return v;
	};

	it('holds the letter of a key, also the keys that are gestures in the other mode', () => {
		const v = letters();
		for (const code of ['KeyQ', 'KeyZ', 'KeyA', 'KeyF', 'KeyX', 'KeyC']) {
			expect(v.keyDown(code)).toBe(true);
			const lead = v.hands(0).lead;
			expect(lead?.shape?.letter).toBe(code.slice(3));
			expect(lead?.gesture).toBe('None');
			expect(lead?.pinch).toBe(false);
			v.keyUp(code);
		}
		expect(v.hands(1).lead?.shape).toBeNull();
	});

	it('shows an open hand for the space bar', () => {
		const v = letters();
		expect(v.keyDown('Space')).toBe(true);
		expect(v.hands(0).lead?.shape).toMatchObject({ letter: null, count: 5 });
		expect(v.hands(0).lead?.gesture).toBe('None');
	});

	it('takes the letter from where the field is pressed: A on the left, Z on the right', () => {
		const v = letters();
		v.pointerDown(1, -1, 0);
		expect(v.hands(0).lead?.shape?.letter).toBe('A');
		v.pointerMove(1, 1, 0);
		expect(v.hands(0).lead?.shape?.letter).toBe('Z');
		v.pointerMove(1, 0.001, 0);
		expect(v.hands(0).lead?.shape?.letter).toBe('N');
	});

	it('spells a word through the rules of the instrument, and clears it', () => {
		const v = letters();
		const p = new Performance();
		p.setMode('letters');
		let t = 0;
		for (const code of ['KeyH', 'KeyI', 'Space', 'KeyJ']) {
			v.keyDown(code);
			({ t } = perform(v, p, 0.5, t));
			v.keyUp(code);
			({ t } = perform(v, p, 0.5, t));
		}
		expect(perform(v, p, 0.1, t).state.word).toBe('HI J');
		// Backspace takes one character off, and repeats while it is held. Escape and Delete clear.
		expect(v.keyDown('Backspace')).toBe(true);
		expect(v.keyDown('Backspace', true)).toBe(true);
		const erased = perform(v, p, 0.3, t);
		expect(erased.events.filter((e) => e.type === 'word').map((e) => e.label)).toEqual([
			'Erased',
			'Erased'
		]);
		expect(erased.state.word).toBe('HI');
		expect(v.keyDown('Escape', true)).toBe(true);
		expect(perform(v, p, 0.1, t).state.word).toBe('HI');
		expect(v.keyDown('Delete')).toBe(true);
		const cleared = perform(v, p, 0.3, t);
		expect(cleared.events.map((e) => e.label)).toEqual(['Cleared']);
		expect(cleared.state.word).toBe('');
		expect(v.keyDown('Escape')).toBe(true);
		expect(perform(v, p, 0.3, t).events).toEqual([]);
	});

	it('spells a second letter under a second finger, by its place across', () => {
		const v = letters();
		v.pointerDown(1, 0.99, 0);
		v.pointerDown(2, -0.99, 0);
		const h = v.hands(0);
		expect(h.lead?.shape?.letter).toBe('Z');
		expect(h.support?.shape?.letter).toBe('A');
		// A key is one letter: it does not put its letter on the second finger too.
		v.keyDown('KeyQ');
		expect(v.hands(0).lead?.shape?.letter).toBe('Q');
		expect(v.hands(0).support?.shape?.letter).toBe('A');
	});

	it('keeps the tempo keys, and the band keys in the numbers mode', () => {
		const v = letters();
		const p = new Performance();
		p.setMode('letters');
		expect(v.keyDown('BracketRight')).toBe(true);
		expect(perform(v, p, 0.5).state.bpm).toBe(120);
		v.setMode('numbers');
		p.setMode('numbers');
		v.keyDown('KeyS');
		expect(perform(v, p, 0.5, 5).state.scaleName).toBe('Major pentatonic');
	});

	it('does not clear with Backspace in the other modes', () => {
		expect(new VirtualHands().keyDown('Backspace')).toBe(false);
	});
});
