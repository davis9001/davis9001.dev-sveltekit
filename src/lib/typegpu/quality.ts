/**
 * How many particles to run. The page starts in the middle and moves between the tiers from the
 * frame rate it measures: down when the picture stutters, up when there is room.
 */

export const TIERS = [50_000, 100_000, 250_000, 500_000, 1_000_000] as const;
export const DEFAULT_COUNT = 100_000;

/** Below this many frames a second the picture stutters. */
export const SLOW_FPS = 48;
/** Above this the GPU has room for more. */
export const FAST_FPS = 57;
/** Seconds of stutter before the count goes down. */
export const SLOW_SECONDS = 1.5;
/** Seconds of headroom before the count goes up. */
export const FAST_SECONDS = 3;
/** Seconds to wait after a change, so the measurement is of the new count. */
export const SETTLE_SECONDS = 1;

/** The tier nearest to `count`. */
export function nearestTier(count: number): number {
	let best: number = TIERS[0];
	for (const t of TIERS) if (Math.abs(t - count) < Math.abs(best - count)) best = t;
	return best;
}

export class AutoQuality {
	private index: number;
	/** Highest tier still allowed. A tier that stuttered once is not tried again. */
	private ceiling = TIERS.length - 1;
	private smoothed = 1 / 60;
	private slow = 0;
	private fast = 0;
	private settle = SETTLE_SECONDS;

	constructor(start: number = DEFAULT_COUNT) {
		this.index = TIERS.indexOf(nearestTier(start) as (typeof TIERS)[number]);
	}

	get count(): number {
		return TIERS[this.index];
	}

	/** Feed one frame time in seconds. Returns the particle count to use from now on. */
	update(dt: number): number {
		// A stalled or hidden tab says nothing about the GPU.
		if (!(dt > 0) || dt > 0.25) return this.count;
		this.smoothed += (dt - this.smoothed) * 0.1;
		if (this.settle > 0) {
			this.settle -= dt;
			return this.count;
		}
		const fps = 1 / this.smoothed;
		this.slow = fps < SLOW_FPS ? this.slow + dt : 0;
		this.fast = fps > FAST_FPS ? this.fast + dt : 0;
		if (this.slow >= SLOW_SECONDS && this.index > 0) {
			this.index--;
			this.ceiling = this.index;
			this.changed();
		} else if (this.fast >= FAST_SECONDS && this.index < this.ceiling) {
			this.index++;
			this.changed();
		}
		return this.count;
	}

	private changed(): void {
		this.slow = 0;
		this.fast = 0;
		this.settle = SETTLE_SECONDS;
	}
}
