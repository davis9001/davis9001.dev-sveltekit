import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { CameraField, CELL_FLOATS, FIELD_ROWS, MAX_COLS, MIN_COLS, gridFor } from './cameraField';

const COLS = 32;
const ROWS = 24;

/** A grey frame with an optional bright square at (x0..x1, y0..y1). */
function frame(square?: [number, number, number, number], grey = 40): Uint8ClampedArray {
	const out = new Uint8ClampedArray(COLS * ROWS * 4);
	for (let y = 0; y < ROWS; y++) {
		for (let x = 0; x < COLS; x++) {
			const inside = square && x >= square[0] && x < square[2] && y >= square[1] && y < square[3];
			const v = inside ? 255 : grey;
			const i = (y * COLS + x) * 4;
			out[i] = v;
			out[i + 1] = v;
			out[i + 2] = v;
			out[i + 3] = 255;
		}
	}
	return out;
}

const cell = (f: CameraField, x: number, y: number, k: number) =>
	f.data[(y * f.cols + x) * CELL_FLOATS + k];

describe('gridFor', () => {
	it('keeps the rows fixed and follows the aspect ratio', () => {
		expect(gridFor(1)).toEqual({ cols: FIELD_ROWS, rows: FIELD_ROWS });
		expect(gridFor(16 / 9).cols).toBe(Math.round((FIELD_ROWS * 16) / 9));
	});

	it('clamps extreme and invalid aspect ratios', () => {
		expect(gridFor(100).cols).toBe(MAX_COLS);
		expect(gridFor(0.01).cols).toBe(MIN_COLS);
		expect(gridFor(NaN).cols).toBe(FIELD_ROWS);
		expect(gridFor(-3).cols).toBe(FIELD_ROWS);
	});

	it('property: cols always within the allowed range', () => {
		fc.assert(
			fc.property(fc.double({ noNaN: false }), (a) => {
				const { cols } = gridFor(a);
				return cols >= MIN_COLS && cols <= MAX_COLS;
			})
		);
	});
});

describe('CameraField', () => {
	it('rejects a frame that is too small', () => {
		expect(() => new CameraField().update(new Uint8ClampedArray(8), COLS, ROWS, 1 / 30)).toThrow(
			RangeError
		);
	});

	it('sees nothing in a flat, still scene', () => {
		const f = new CameraField();
		for (let i = 0; i < 5; i++) f.update(frame(), COLS, ROWS, 1 / 30);
		expect(f.activity).toBeCloseTo(0, 5);
		expect(cell(f, 5, 5, 3)).toBeCloseTo(0, 5);
	});

	it('copies the cell colour and luma', () => {
		const f = new CameraField();
		f.update(frame(), COLS, ROWS, 1 / 30);
		expect(cell(f, 0, 0, 0)).toBeCloseTo(40 / 255, 5);
		expect(cell(f, 0, 0, 6)).toBeCloseTo(40 / 255, 5);
	});

	it('marks the edge of a still object as present, and the middle of a flat area as not', () => {
		const f = new CameraField();
		for (let i = 0; i < 4; i++) f.update(frame([10, 8, 20, 16]), COLS, ROWS, 1 / 30);
		expect(cell(f, 10, 12, 3)).toBeGreaterThan(0.3);
		expect(cell(f, 2, 2, 3)).toBeLessThan(0.05);
	});

	it('marks a moving object, and the gradient points up toward it', () => {
		const f = new CameraField();
		f.update(frame(), COLS, ROWS, 1 / 30);
		f.update(frame([20, 10, 28, 14]), COLS, ROWS, 1 / 30);
		const near = cell(f, 17, 12, 3);
		expect(near).toBeGreaterThan(0.1);
		// A cell just left of the square: the slope points right (+x), toward it.
		expect(cell(f, 17, 12, 4)).toBeGreaterThan(0);
		// A cell just above it (smaller row index): the slope points down the screen (-y).
		expect(cell(f, 24, 7, 5)).toBeLessThan(0);
	});

	it('lets motion fade once the scene is still again', () => {
		const f = new CameraField();
		f.update(frame(), COLS, ROWS, 1 / 30);
		f.update(frame(undefined, 220), COLS, ROWS, 1 / 30);
		const flash = f.activity;
		for (let i = 0; i < 60; i++) f.update(frame(undefined, 220), COLS, ROWS, 1 / 30);
		expect(flash).toBeGreaterThan(0.3);
		expect(f.activity).toBeLessThan(0.01);
	});

	it('restarts cleanly when the grid size changes', () => {
		const f = new CameraField();
		f.update(frame(), COLS, ROWS, 1 / 30);
		f.update(frame([4, 4, 12, 12]), COLS, ROWS, 1 / 30);
		const small = new Uint8ClampedArray(16 * 12 * 4).fill(90);
		f.update(small, 16, 12, 1 / 30);
		expect(f.cols).toBe(16);
		expect(f.activity).toBeCloseTo(0, 5);
	});

	it('reset clears everything', () => {
		const f = new CameraField();
		f.update(frame(), COLS, ROWS, 1 / 30);
		f.update(frame([4, 4, 12, 12]), COLS, ROWS, 1 / 30);
		f.reset();
		expect(f.activity).toBe(0);
		expect(f.data.every((v) => v === 0)).toBe(true);
	});

	it('property: presence stays in 0..1 and nothing is NaN for any frame', () => {
		fc.assert(
			fc.property(
				fc.uint8Array({ minLength: 8 * 6 * 4, maxLength: 8 * 6 * 4 }),
				fc.uint8Array({ minLength: 8 * 6 * 4, maxLength: 8 * 6 * 4 }),
				(a, b) => {
					const f = new CameraField();
					f.update(a, 8, 6, 1 / 30);
					f.update(b, 8, 6, 1 / 30);
					for (let i = 0; i < 48; i++) {
						const p = f.data[i * CELL_FLOATS + 3];
						if (!(p >= 0 && p <= 1)) return false;
						if (!Number.isFinite(f.data[i * CELL_FLOATS + 4])) return false;
					}
					return f.activity >= 0 && f.activity <= 1;
				}
			)
		);
	});
});
