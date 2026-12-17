/**
 * Hands made from a mouse, fingers on a touch screen, and the keyboard, so the instrument can be
 * played without a camera. It produces the same `Hands` the camera tracker does, so every rule and
 * combo in `performance.ts` works the same way.
 *
 *   Pointer down and drag     play: across = pitch, up-down = brightness
 *   Second finger (touch)     support hand: height = volume, across = echo
 *   Z (hold)   play           A (hold)   arpeggio        X  pluck       V  clap
 *   Left / Right  move one note           Up / Down  octave
 *   C  next chord    S  next scale    D  drums    [ and ]  tempo    L  loop
 *   Space  Drop      P  Prism         H  Hype     F (hold)  Freeze
 *   Up twice quickly is Rise, as with the real gesture.
 *
 * In the numbers mode the keys 1 to 9 and 0 (ten) hold that number, and a press on the field holds
 * the number of its place across: 1 on the left, 10 on the right.
 * In the letters mode every letter key holds its letter, Space is the space, Backspace clears the
 * word, and a press on the field holds the letter of its place across: A on the left, Z on the right.
 */
import type { GestureName, Hand, Hands, Role } from './gestures';
import type { HandShape } from './handshape';
import type { HandMode } from './performance';

/** Where the support hand sits when only the keyboard asks for it: volume and echo stay as they were. */
export const SUPPORT_REST = { x: -0.6875, y: 0.412 };
/** Seconds a tapped key holds its gesture. */
export const PULSE_SECONDS = 0.1;
/** A pulse is also held for this many reads, so a slow frame rate cannot skip it. */
export const PULSE_READS = 2;

interface Pulse {
	/** The gesture to show, or null for a gap that lets the next pulse register as new. */
	gesture: GestureName | null;
	pinch: boolean;
	until: number | null;
	reads: number;
}

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/** Keys that tap out one gesture, or a short run of them, on one hand. */
const TAPS: Record<string, { role: Role; gestures: GestureName[] }[]> = {
	KeyC: [{ role: 'lead', gestures: ['Victory'] }],
	KeyS: [{ role: 'support', gestures: ['Victory'] }],
	KeyD: [{ role: 'lead', gestures: ['ILoveYou'] }],
	ArrowUp: [{ role: 'lead', gestures: ['Thumb_Up'] }],
	ArrowDown: [{ role: 'lead', gestures: ['Thumb_Down'] }],
	BracketRight: [{ role: 'support', gestures: ['Thumb_Up'] }],
	Equal: [{ role: 'support', gestures: ['Thumb_Up'] }],
	BracketLeft: [{ role: 'support', gestures: ['Thumb_Down'] }],
	Minus: [{ role: 'support', gestures: ['Thumb_Down'] }],
	KeyL: [{ role: 'support', gestures: ['Pointing_Up'] }],
	Space: [{ role: 'lead', gestures: ['Closed_Fist', 'Open_Palm'] }],
	KeyP: [{ role: 'lead', gestures: ['Pointing_Up', 'Victory', 'Open_Palm'] }],
	KeyH: [
		{ role: 'lead', gestures: ['ILoveYou'] },
		{ role: 'support', gestures: ['ILoveYou'] }
	]
};
const HOLDS = new Set(['KeyZ', 'KeyA', 'KeyF']);
const CLEARS = new Set(['Backspace', 'Delete', 'Escape']);

/** The number a digit key stands for. The 0 key is ten. */
export function digitOf(code: string): number | null {
	const m = /^(?:Digit|Numpad)(\d)$/.exec(code);
	if (!m) return null;
	return m[1] === '0' ? 10 : Number(m[1]);
}

/** A hand shape as the camera would report it, for a number or a letter that a key holds. */
const shapeOf = (letter: string | null, number: number): HandShape => ({
	letter,
	confidence: 1,
	number,
	count: Math.min(number, 5),
	extra: null,
	fingers: [],
	thumbOut: false
});

export class VirtualHands {
	private pointers = new Map<number, { x: number; y: number }>();
	private hoverAt: { x: number; y: number } | null = null;
	private held = new Set<string>();
	private queues: Record<Role, Pulse[]> = { lead: [], support: [] };
	private keyboard = false;
	private lane = 0;
	private laneCount = 11;
	private mode: HandMode = 'gestures';
	/** Number or letter keys that are down, oldest first. The newest one shows. */
	private signs: string[] = [];

	/** What the hands mean: see `Performance.setMode`. */
	setMode(mode: HandMode): void {
		this.mode = mode;
		this.signs = [];
	}

	/** Number of columns the arrow keys step through. Set it to the scale's `melodySteps`. */
	setLanes(count: number): void {
		const n = Math.max(1, Math.floor(count));
		// Keep the same place across the screen when the scale changes.
		this.lane = Math.min(
			n - 1,
			Math.round((this.lane / Math.max(1, this.laneCount - 1)) * (n - 1))
		);
		this.laneCount = n;
	}

	pointerDown(id: number, x: number, y: number): void {
		if (this.pointers.size >= 2 && !this.pointers.has(id)) return;
		this.pointers.set(id, { x: clamp(x, -1, 1), y: clamp(y, -1, 1) });
		this.keyboard = false;
	}

	pointerMove(id: number, x: number, y: number): void {
		const p = this.pointers.get(id);
		if (p) {
			p.x = clamp(x, -1, 1);
			p.y = clamp(y, -1, 1);
		}
	}

	pointerUp(id: number): void {
		this.pointers.delete(id);
	}

	/** A mouse over the field without a button down: the lead hand is there, and silent. */
	hover(x: number, y: number): void {
		this.hoverAt = { x: clamp(x, -1, 1), y: clamp(y, -1, 1) };
		this.keyboard = false;
	}

	leave(): void {
		this.hoverAt = null;
	}

	/** Returns true when the key means something here, so the page can keep it from scrolling. */
	keyDown(code: string, repeat = false): boolean {
		const letters = this.mode === 'letters';
		const sign =
			(this.mode === 'numbers' && digitOf(code) !== null) ||
			(letters && (/^Key[A-Z]$/.test(code) || code === 'Space'));
		if (sign) {
			if (!repeat) {
				this.wake();
				this.signs = [...this.signs.filter((c) => c !== code), code];
			}
			return true;
		}
		if (letters && CLEARS.has(code)) {
			if (!repeat) {
				this.wake();
				this.push('support', 'Closed_Fist', false);
			}
			return true;
		}
		if (code === 'ArrowLeft' || code === 'ArrowRight') {
			this.wake();
			this.lane = clamp(this.lane + (code === 'ArrowRight' ? 1 : -1), 0, this.laneCount - 1);
			return true;
		}
		if (HOLDS.has(code)) {
			if (!repeat) this.wake();
			this.held.add(code);
			return true;
		}
		const pinch = code === 'KeyX' ? 'lead' : code === 'KeyV' ? 'support' : null;
		const taps = TAPS[code];
		if (!pinch && !taps) return false;
		if (repeat) return true;
		this.wake();
		if (pinch) this.push(pinch, null, true);
		else for (const tap of taps) for (const g of tap.gestures) this.push(tap.role, g, false);
		return true;
	}

	keyUp(code: string): void {
		this.held.delete(code);
		this.signs = this.signs.filter((c) => c !== code);
	}

	/** Let go of everything, as when the field loses the keyboard or the mode is turned off. */
	reset(): void {
		this.pointers.clear();
		this.hoverAt = null;
		this.held.clear();
		this.signs = [];
		this.queues = { lead: [], support: [] };
		this.keyboard = false;
	}

	/** The hands at time `t`, in seconds. Call once per frame. */
	hands(t: number): Hands {
		const leadPulse = this.current('lead', t);
		const supportPulse = this.current('support', t);
		const fingers = [...this.pointers.values()];
		const freeze = this.held.has('KeyF');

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

		let lead: Hand | null = null;
		if (leadAt) {
			let gesture: GestureName = 'None';
			if (leadPulse?.gesture) gesture = leadPulse.gesture;
			else if (freeze) gesture = 'Closed_Fist';
			else if (this.held.has('KeyA')) gesture = 'Pointing_Up';
			else if (fingers.length > 0 || this.held.has('KeyZ')) gesture = 'Open_Palm';
			lead = {
				gesture,
				x: leadAt.x,
				y: leadAt.y,
				pinch: !!leadPulse?.pinch,
				shape: this.shape(fingers.length > 0 ? leadAt : null)
			};
		}

		let support: Hand | null = null;
		if (supportAt || supportPulse || (freeze && lead)) {
			const at = supportAt ?? SUPPORT_REST;
			let gesture: GestureName = 'None';
			if (supportPulse?.gesture) gesture = supportPulse.gesture;
			else if (freeze) gesture = 'Closed_Fist';
			else if (supportAt) gesture = 'Open_Palm';
			support = { gesture, x: at.x, y: at.y, pinch: !!supportPulse?.pinch };
		}
		return { lead, support };
	}

	/** The number or letter the lead hand shows: from the newest key, or else from a press on the field. */
	private shape(press: { x: number; y: number } | null): HandShape | null | undefined {
		if (this.mode === 'gestures') return undefined;
		const code = this.signs[this.signs.length - 1];
		const across = press ? clamp((press.x + 1) / 2, 0, 0.9999) : 0;
		if (this.mode === 'numbers') {
			const n = code ? digitOf(code) : press ? Math.floor(across * 10) + 1 : null;
			return n === null ? null : shapeOf(null, n);
		}
		if (code === 'Space') return shapeOf(null, 5);
		const letter = code
			? code.slice(3)
			: press
				? String.fromCharCode(65 + Math.floor(across * 26))
				: null;
		return letter ? shapeOf(letter, 0) : null;
	}

	/** A key with no pointer on the field puts the lead hand under the keyboard's control. */
	private wake(): void {
		if (this.pointers.size === 0 && !this.hoverAt) this.keyboard = true;
	}

	private push(role: Role, gesture: GestureName | null, pinch: boolean): void {
		const queue = this.queues[role];
		// A gap between two pulses of the same thing, so the second one is seen as new.
		const last = queue[queue.length - 1];
		if (last && last.gesture === gesture && last.pinch === pinch)
			queue.push({ gesture: null, pinch: false, until: null, reads: 0 });
		queue.push({ gesture, pinch, until: null, reads: 0 });
	}

	/** The pulse showing on a hand now. Finished pulses are dropped. */
	private current(role: Role, t: number): Pulse | null {
		const queue = this.queues[role];
		while (queue.length > 0) {
			const pulse = queue[0];
			pulse.until ??= t + PULSE_SECONDS;
			if (pulse.reads >= PULSE_READS && t >= pulse.until) {
				queue.shift();
				continue;
			}
			pulse.reads++;
			return pulse;
		}
		return null;
	}
}
