/**
 * Turns a small webcam frame into a force field for the particles.
 *
 * Each grid cell gets its colour, a "presence" value that is high where something moves or where
 * there is an edge, and the slope of that value. The GPU pulls particles up the slope, so they
 * gather on your outline and on whatever moves, and they take on the colour of the cell they sit in.
 */

/** Rows in the field grid. The columns follow the canvas aspect ratio. */
export const FIELD_ROWS = 40;
export const MIN_COLS = 20;
export const MAX_COLS = 160;
/** Floats per cell on the GPU: [r, g, b, presence, gradX, gradY, luma, pad]. */
export const CELL_FLOATS = 8;
export const MAX_CELLS = FIELD_ROWS * MAX_COLS;

export interface Grid {
	cols: number;
	rows: number;
}

/** Grid size for a canvas with the given width / height. */
export function gridFor(aspect: number): Grid {
	const a = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
	const cols = Math.round(FIELD_ROWS * a);
	return { cols: Math.min(MAX_COLS, Math.max(MIN_COLS, cols)), rows: FIELD_ROWS };
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

function boxBlur(src: Float32Array, dst: Float32Array, cols: number, rows: number): void {
	for (let y = 0; y < rows; y++) {
		for (let x = 0; x < cols; x++) {
			let sum = 0;
			let n = 0;
			for (let dy = -1; dy <= 1; dy++) {
				const yy = y + dy;
				if (yy < 0 || yy >= rows) continue;
				for (let dx = -1; dx <= 1; dx++) {
					const xx = x + dx;
					if (xx < 0 || xx >= cols) continue;
					sum += src[yy * cols + xx];
					n++;
				}
			}
			dst[y * cols + x] = sum / n;
		}
	}
}

export class CameraField {
	cols = 0;
	rows = 0;
	/** GPU-ready cells, `CELL_FLOATS` each, row 0 at the top. Only the first cols * rows cells are in use. */
	readonly data = new Float32Array(MAX_CELLS * CELL_FLOATS);
	/** Mean presence over the whole frame, 0..1. Handy for a "something is moving" readout. */
	activity = 0;

	private luma = new Float32Array(MAX_CELLS);
	private previous = new Float32Array(MAX_CELLS);
	private presence = new Float32Array(MAX_CELLS);
	private blurA = new Float32Array(MAX_CELLS);
	private blurB = new Float32Array(MAX_CELLS);
	private hasPrevious = false;

	/** Forget the last frame, e.g. when the camera restarts. */
	reset(): void {
		this.hasPrevious = false;
		this.presence.fill(0);
		this.data.fill(0);
		this.activity = 0;
	}

	/**
	 * `rgba` is a `cols * rows` frame of RGBA bytes, already mirrored and cropped to the canvas.
	 * `dt` is the time since the last frame, in seconds.
	 */
	update(rgba: ArrayLike<number>, cols: number, rows: number, dt: number): void {
		if (rgba.length < cols * rows * 4) throw new RangeError('frame is smaller than cols * rows');
		if (cols !== this.cols || rows !== this.rows) {
			this.cols = cols;
			this.rows = rows;
			this.reset();
		}
		const n = cols * rows;
		const { luma, previous, presence, data } = this;

		for (let i = 0; i < n; i++) {
			const r = rgba[i * 4] / 255;
			const g = rgba[i * 4 + 1] / 255;
			const b = rgba[i * 4 + 2] / 255;
			luma[i] = 0.299 * r + 0.587 * g + 0.114 * b;
			data[i * CELL_FLOATS] = r;
			data[i * CELL_FLOATS + 1] = g;
			data[i * CELL_FLOATS + 2] = b;
			data[i * CELL_FLOATS + 6] = luma[i];
		}

		// Raw presence: how much each cell changed since the last frame, plus its edge strength.
		const keep = Math.exp(-Math.min(Math.max(dt, 0), 0.25) / 0.12);
		for (let y = 0; y < rows; y++) {
			for (let x = 0; x < cols; x++) {
				const i = y * cols + x;
				const motion = this.hasPrevious ? clamp01((Math.abs(luma[i] - previous[i]) - 0.03) * 5) : 0;
				const xl = luma[y * cols + Math.max(x - 1, 0)];
				const xr = luma[y * cols + Math.min(x + 1, cols - 1)];
				const yu = luma[Math.max(y - 1, 0) * cols + x];
				const yd = luma[Math.min(y + 1, rows - 1) * cols + x];
				const edge = clamp01(Math.hypot(xr - xl, yd - yu) * 2.2);
				const raw = clamp01(motion + edge * 0.7);
				// Rise at once, fall over about a tenth of a second, so motion leaves a short wake.
				presence[i] = Math.max(raw, presence[i] * keep);
			}
		}
		previous.set(luma.subarray(0, n));
		this.hasPrevious = true;

		boxBlur(presence, this.blurA, cols, rows);
		boxBlur(this.blurA, this.blurB, cols, rows);
		const smooth = this.blurB;

		let total = 0;
		for (let y = 0; y < rows; y++) {
			for (let x = 0; x < cols; x++) {
				const i = y * cols + x;
				const gx =
					(smooth[y * cols + Math.min(x + 1, cols - 1)] - smooth[y * cols + Math.max(x - 1, 0)]) *
					0.5;
				const gy =
					(smooth[Math.max(y - 1, 0) * cols + x] - smooth[Math.min(y + 1, rows - 1) * cols + x]) *
					0.5;
				const value = clamp01(smooth[i] * 1.8);
				data[i * CELL_FLOATS + 3] = value;
				// Screen y points up, row 0 is the top, so "up the slope" is the row above.
				data[i * CELL_FLOATS + 4] = gx;
				data[i * CELL_FLOATS + 5] = gy;
				total += value;
			}
		}
		this.activity = total / n;
	}
}
