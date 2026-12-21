/**
 * Hands made from a mouse, fingers on a touch screen, and the keyboard, so the instrument can be
 * played without a camera. It produces the same `Hands` the camera tracker does, so the rules in
 * `performance.ts` do not know the difference.
 *
 *   Press and drag            an open hand: it sings. Across = pitch, up-down = brightness
 *   Second finger (touch)     a second open hand: the second voice
 *   1 to 5                    hold up that many fingers. 6 to 9 and 0 (ten) bring in the other hand
 *   Left / Right              move one note
 *   Up / Down (hold)          thumb up / thumb down: an octave up / down
 *   Enter (hold)              both fists: Freeze. Let go for the Drop
 *
 * Letters and the space bar are not hands. They are handed over as commands (`takeCommands`) and
 * the page gives them to `Performance.type`, so a typed letter is written at once. Backspace is
 * the command to take the last one off.
 */
import type { GestureName, Hand, Hands } from './gestures';
import type { HandShape } from './handshape';

/**
 * How far to the left of the first hand a borrowed second hand is put. At this distance the echo
 * is what it is with one hand, so a key that shows both hands does not move the echo.
 */
export const BESIDE = 0.3 + (0.25 * 1.4) / 0.9;
/** Seconds both hands stay open after Enter is let go, so the rules see the Drop. */
export const PULSE_SECONDS = 0.1;
/** The open hands are also held for this many reads, so a slow frame rate cannot skip them. */
export const PULSE_READS = 2;
/** What a key asks for that is not a hand: a character to type, or `erase`. */
export type Command = string;

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
// Shift is the pinch: with a pointer it holds a dial of the conductor, as a pinch of the fingers does.
const HOLDS = new Set(['ArrowUp', 'ArrowDown', 'Enter', 'NumpadEnter', 'ShiftLeft', 'ShiftRight']);

/** The number a digit key stands for. The 0 key is ten. */
export function digitOf(code: string): number | null {
	const m = /^(?:Digit|Numpad)(\d)$/.exec(code);
	if (!m) return null;
	return m[1] === '0' ? 10 : Number(m[1]);
}

/** A hand shape as the camera would report it, with `count` fingers up. */
const shapeOf = (count: number): HandShape => ({
	letter: null,
	confidence: 1,
	number: count,
	count,
	extra: null,
	fingers: [],
	thumbOut: false
});

export class VirtualHands {
	private pointers = new Map<number, { x: number; y: number }>();
	private hoverAt: { x: number; y: number } | null = null;
	/** The keys that are down, oldest first. The newest of a kind is the one that shows. */
	private held: string[] = [];
	private keyboard = false;
	private laneCount = 11;
	/** The column of the hand the keys move. It starts in the middle. */
	private lane = 5;
	private commands: Command[] = [];
	/** The open hands after Enter was let go. */
	private pulse: { until: number | null; reads: number } | null = null;

	/** The commands the keys gave since the last call. */
	takeCommands(): Command[] {
		const out = this.commands;
		this.commands = [];
		return out;
	}

	/** How many columns the width is cut into, so the arrow keys step one note at a time. */
	setLanes(count: number): void {
		const next = Math.max(1, Math.floor(count));
		if (next === this.laneCount) return;
		// Keep the same place across the screen.
		this.lane = Math.min(next - 1, Math.round((this.lane / this.laneCount) * next));
		this.laneCount = next;
	}

	pointerDown(id: number, x: number, y: number): void {
		if (this.pointers.size >= 2 && !this.pointers.has(id)) return;
		this.pointers.set(id, { x: clamp(x, -1, 1), y: clamp(y, -1, 1) });
		this.keyboard = false;
	}

	pointerMove(id: number, x: number, y: number): void {
		if (this.pointers.has(id)) this.pointerDown(id, x, y);
	}

	pointerUp(id: number): void {
		this.pointers.delete(id);
	}

	/** A mouse that is over the field but not pressed: a quiet hand the particles follow. */
	hover(x: number, y: number): void {
		this.hoverAt = { x: clamp(x, -1, 1), y: clamp(y, -1, 1) };
		this.keyboard = false;
	}

	leave(): void {
		this.hoverAt = null;
	}

	/** Returns true when the key means something here, so the page can keep it from scrolling. */
	keyDown(code: string, repeat = false): boolean {
		if (code === 'Backspace') {
			// Backspace repeats while it is held, as in a text field.
			this.commands.push('erase');
			return true;
		}
		const typed = code === 'Space' ? ' ' : /^Key[A-Z]$/.test(code) ? code.slice(3) : null;
		if (typed) {
			if (!repeat) this.commands.push(typed);
			return true;
		}
		if (code === 'ArrowLeft' || code === 'ArrowRight') {
			this.wake();
			this.lane = clamp(this.lane + (code === 'ArrowRight' ? 1 : -1), 0, this.laneCount - 1);
			return true;
		}
		if (!HOLDS.has(code) && digitOf(code) === null) return false;
		if (!repeat) {
			this.wake();
			this.held = [...this.held.filter((c) => c !== code), code];
		}
		return true;
	}

	keyUp(code: string): void {
		const was = this.freezing();
		this.held = this.held.filter((c) => c !== code);
		if (was && !this.freezing()) this.pulse = { until: null, reads: PULSE_READS };
	}

	/** Let go of everything, as when the field loses the keyboard or the instrument stops. */
	reset(): void {
		this.pointers.clear();
		this.hoverAt = null;
		this.held = [];
		this.commands = [];
		this.pulse = null;
		this.keyboard = false;
	}

	/** The hands at time `t`, in seconds. Call once per frame. */
	hands(t: number): Hands {
		const fingers = [...this.pointers.values()];
		let leadAt: { x: number; y: number } | null = null;
		let supportAt: { x: number; y: number } | null = null;
		if (fingers.length === 2) {
			[supportAt, leadAt] = fingers[0].x <= fingers[1].x ? fingers : [fingers[1], fingers[0]];
		} else if (fingers.length === 1) {
			leadAt = fingers[0];
		} else if (this.hoverAt) {
			leadAt = this.hoverAt;
		} else if (this.keyboard) {
			leadAt = { x: ((this.lane + 0.5) / this.laneCount) * 2 - 1, y: 0 };
		}
		const opening = this.opening(t);
		if (!leadAt) return { lead: null, support: null };

		const freeze = this.freezing();
		const digit = this.newest((code) => digitOf(code) !== null);
		const count = digit ? (digitOf(digit) as number) : null;
		const thumb = this.newest((code) => code === 'ArrowUp' || code === 'ArrowDown');
		// What the keys say comes first, then the pointer. A hand that only hovers is a quiet fist.
		const hand = (at: { x: number; y: number }, shown: number | null, down: boolean): Hand => {
			let gesture: GestureName = 'None';
			let up = 0;
			if (freeze) gesture = 'Closed_Fist';
			else if (opening) [gesture, up] = ['Open_Palm', 5];
			else if (shown !== null) up = shown;
			else if (thumb) [gesture, up] = [thumb === 'ArrowUp' ? 'Thumb_Up' : 'Thumb_Down', 1];
			else if (down) [gesture, up] = ['Open_Palm', 5];
			return { gesture, x: at.x, y: at.y, pinch: this.pinching(), shape: shapeOf(up) };
		};
		const lead = hand(leadAt, count === null ? null : Math.min(count, 5), fingers.length > 0);
		// The second hand comes in under a second finger, for both fists, and for more than five.
		const more = count !== null && count > 5 ? count - 5 : null;
		let support: Hand | null = null;
		if (supportAt || freeze || opening || more !== null) {
			// Beside the first hand, on the side that has room.
			const beside = { x: leadAt.x + (leadAt.x - BESIDE >= -1 ? -BESIDE : BESIDE), y: leadAt.y };
			support = hand(supportAt ?? beside, count === null ? null : (more ?? 0), !!supportAt);
		}
		return { lead, support };
	}

	private pinching(): boolean {
		return this.held.includes('ShiftLeft') || this.held.includes('ShiftRight');
	}

	private freezing(): boolean {
		return this.held.includes('Enter') || this.held.includes('NumpadEnter');
	}

	/** The newest key that is down and passes the test. */
	private newest(test: (code: string) => boolean): string | null {
		for (let i = this.held.length - 1; i >= 0; i--) if (test(this.held[i])) return this.held[i];
		return null;
	}

	/** Whether the hands are held open after Enter. Counts one read. */
	private opening(t: number): boolean {
		const pulse = this.pulse;
		if (!pulse) return false;
		pulse.until ??= t + PULSE_SECONDS;
		if (t >= pulse.until && pulse.reads <= 0) {
			this.pulse = null;
			return false;
		}
		pulse.reads--;
		return true;
	}

	/** A key with no pointer on the field puts the first hand under the keyboard's control. */
	private wake(): void {
		if (this.pointers.size === 0 && !this.hoverAt) this.keyboard = true;
	}
}
