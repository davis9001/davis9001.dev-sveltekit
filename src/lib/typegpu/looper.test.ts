import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { BAR_STEPS, LOOP_STEPS, Looper, MAX_NOTES_PER_STEP } from './looper';

/** Records `notes` (index = step in the loop, value = struck notes) starting at bar `startBar`. */
function record(l: Looper, notes: Record<number, number[]>, startBar = 0): number {
	l.toggle();
	const start = startBar * BAR_STEPS;
	for (let i = 0; i < LOOP_STEPS; i++) l.step(start + i, null, notes[i] ?? []);
	return start + LOOP_STEPS;
}

describe('Looper', () => {
	it('starts off and silent', () => {
		const l = new Looper();
		expect(l.state).toBe('off');
		expect(l.progress).toBe(0);
		expect(l.step(0, 60)).toEqual([]);
		expect(l.state).toBe('off');
	});

	it('waits for the bar before it records', () => {
		const l = new Looper();
		expect(l.toggle()).toBe('armed');
		for (let i = 1; i < BAR_STEPS; i++) {
			expect(l.step(i, 60)).toEqual([]);
			expect(l.state).toBe('armed');
		}
		l.step(BAR_STEPS, 60);
		expect(l.state).toBe('recording');
		expect(l.progress).toBeCloseTo(1 / LOOP_STEPS);
	});

	it('records two bars and plays them back in time, round and round', () => {
		const l = new Looper();
		const next = record(l, { 0: [60], 5: [62, 65], 31: [67] });
		expect(l.state).toBe('recording');
		expect(l.progress).toBe(1);
		expect(l.step(next, null)).toEqual([60]);
		expect(l.state).toBe('playing');
		expect(l.progress).toBe(1);
		expect(l.noteCount).toBe(4);
		expect(l.step(next + 5, null)).toEqual([62, 65]);
		expect(l.step(next + 31, null)).toEqual([67]);
		expect(l.step(next + 32, null)).toEqual([60]);
		expect(l.step(next + 3, null)).toEqual([]);
	});

	it('is silent while it records', () => {
		const l = new Looper();
		l.toggle();
		for (let i = 0; i < LOOP_STEPS; i++) expect(l.step(i, 60, [72])).toEqual([]);
	});

	it('writes a held note once, where it starts, and again when it changes', () => {
		const l = new Looper();
		l.toggle();
		const held = [60, 60, 60, 62, 62, null, 62];
		for (let i = 0; i < LOOP_STEPS; i++) l.step(i, held[i] ?? null);
		const heard = Array.from({ length: 8 }, (_, i) => l.step(LOOP_STEPS + i, null));
		expect(heard).toEqual([[60], [], [], [62], [], [], [62], []]);
	});

	it('keeps a struck note and a held note on the same step, without doubles', () => {
		const l = new Looper();
		l.toggle();
		l.step(0, 60, [60, 64, 64]);
		for (let i = 1; i < LOOP_STEPS; i++) l.step(i, 60);
		expect(l.step(LOOP_STEPS, null)).toEqual([60, 64]);
	});

	it('keeps at most a few notes on one step', () => {
		const l = new Looper();
		record(l, { 0: [60, 61, 62, 63, 64, 65, 66] });
		expect(l.step(LOOP_STEPS, null)).toHaveLength(MAX_NOTES_PER_STEP);
	});

	it('throws an empty recording away', () => {
		const l = new Looper();
		const next = record(l, {});
		expect(l.step(next, null)).toEqual([]);
		expect(l.state).toBe('off');
	});

	it('clears with the same control, from any state', () => {
		const armed = new Looper();
		armed.toggle();
		expect(armed.toggle()).toBe('off');

		const recording = new Looper();
		recording.toggle();
		recording.step(0, 60);
		expect(recording.toggle()).toBe('off');
		expect(recording.progress).toBe(0);

		const playing = new Looper();
		const next = record(playing, { 0: [60] });
		playing.step(next, null);
		expect(playing.toggle()).toBe('off');
		expect(playing.noteCount).toBe(0);
		expect(playing.step(next + 32, null)).toEqual([]);
	});

	it('can record again after a clear', () => {
		const l = new Looper();
		let next = record(l, { 0: [60] });
		l.step(next, null);
		l.toggle();
		l.toggle();
		for (let i = 0; i < LOOP_STEPS; i++) l.step(next + 16 + i, null, i === 2 ? [70] : []);
		next += 16 + LOOP_STEPS;
		expect(l.step(next, null)).toEqual([]);
		expect(l.step(next + 2, null)).toEqual([70]);
	});

	it('plays back exactly what was struck, at any bar it started on', () => {
		fc.assert(
			fc.property(
				fc.array(fc.array(fc.integer({ min: 30, max: 100 }), { maxLength: 3 }), {
					minLength: LOOP_STEPS,
					maxLength: LOOP_STEPS
				}),
				fc.integer({ min: 0, max: 50 }),
				fc.integer({ min: 0, max: 5 }),
				(pattern, startBar, laps) => {
					fc.pre(pattern.some((s) => s.length > 0));
					const l = new Looper();
					const next = record(l, Object.fromEntries(pattern.entries()), startBar);
					for (let i = 0; i < LOOP_STEPS; i++) {
						const heard = l.step(next + laps * LOOP_STEPS + i, null);
						const want = [...new Set(pattern[i])];
						if (heard.length !== want.length || heard.some((n, k) => n !== want[k])) return false;
					}
					return true;
				}
			)
		);
	});
});
