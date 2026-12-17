/**
 * A two-bar loop of what the lead played. The synth's clock calls `step` once per sixteenth note;
 * the looper records the notes that start on that step, and later hands them back in time.
 *
 *   off -> armed (waits for the next bar) -> recording (two bars) -> playing -> off
 */

export type LoopState = 'off' | 'armed' | 'recording' | 'playing';

/** Sixteenth notes in one bar. */
export const BAR_STEPS = 16;
/** Length of the loop: two bars. */
export const LOOP_STEPS = BAR_STEPS * 2;
/** Notes kept on one step. */
export const MAX_NOTES_PER_STEP = 4;

export class Looper {
	private current: LoopState = 'off';
	private steps: number[][] = [];
	private start = 0;
	private recorded = 0;
	private lastLive: number | null = null;

	get state(): LoopState {
		return this.current;
	}

	/** 0..1 through the recording; 1 once it plays; 0 when off or armed. */
	get progress(): number {
		if (this.current === 'playing') return 1;
		if (this.current === 'recording') return this.recorded / LOOP_STEPS;
		return 0;
	}

	/** Number of notes in the loop. */
	get noteCount(): number {
		return this.steps.reduce((n, s) => n + s.length, 0);
	}

	/** The one control: start a recording when off, and stop or clear it otherwise. */
	toggle(): LoopState {
		if (this.current === 'off') {
			this.current = 'armed';
		} else {
			this.clear();
		}
		return this.current;
	}

	clear(): void {
		this.current = 'off';
		this.steps = [];
		this.recorded = 0;
		this.lastLive = null;
	}

	/**
	 * One sixteenth note. `index` counts steps from the start of the song. `live` is the note the
	 * lead is holding (MIDI) or null. `struck` is the notes hit since the last step.
	 * Returns the notes the loop plays on this step.
	 */
	step(index: number, live: number | null, struck: readonly number[] = []): number[] {
		if (this.current === 'armed' && index % BAR_STEPS === 0) {
			this.current = 'recording';
			this.start = index;
			this.steps = Array.from({ length: LOOP_STEPS }, () => []);
			this.recorded = 0;
			this.lastLive = null;
		}

		if (this.current === 'recording') {
			const pos = index - this.start;
			if (pos < LOOP_STEPS) {
				const notes = [...struck];
				// A held note is recorded once, where it starts.
				if (live !== null && live !== this.lastLive) notes.push(live);
				this.lastLive = live;
				this.steps[pos] = [...new Set(notes)].slice(0, MAX_NOTES_PER_STEP);
				this.recorded = pos + 1;
				return [];
			}
			// Two bars are in. An empty recording is thrown away.
			if (this.noteCount === 0) {
				this.clear();
				return [];
			}
			this.current = 'playing';
		}

		if (this.current === 'playing') {
			const pos = (((index - this.start) % LOOP_STEPS) + LOOP_STEPS) % LOOP_STEPS;
			return this.steps[pos];
		}
		return [];
	}
}
