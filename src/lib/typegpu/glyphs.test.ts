import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { GLYPH_PIECES, glyphLines, glyphPieces, hasGlyph, type Segment } from './glyphs';

const length = (s: Segment) => Math.hypot(s.x1 - s.x0, s.y1 - s.y0);
const total = (list: Segment[]) => list.reduce((sum, s) => sum + length(s), 0);
const CHARS = [...'0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'];

describe('glyphs', () => {
	it('has every digit and every capital letter', () => {
		for (const char of CHARS) expect(hasGlyph(char)).toBe(true);
		expect(hasGlyph(' ')).toBe(false);
		expect(hasGlyph('a')).toBe(false);
		expect(hasGlyph('toString')).toBe(false);
	});

	it('draws each glyph inside its box, centred, at the height asked for', () => {
		for (const char of CHARS) {
			const lines = glyphLines(char, 2);
			expect(lines.length).toBeGreaterThan(0);
			for (const s of lines) {
				for (const x of [s.x0, s.x1]) expect(Math.abs(x)).toBeLessThanOrEqual(2 / 3 + 1e-9);
				for (const y of [s.y0, s.y1]) expect(Math.abs(y)).toBeLessThanOrEqual(1 + 1e-9);
			}
			const ys = lines.flatMap((s) => [s.y0, s.y1]);
			expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(2, 9);
		}
	});

	it('takes small letters as capitals and leaves a gap for what it cannot draw', () => {
		expect(glyphLines('a')).toEqual(glyphLines('A'));
		expect(glyphLines(' ')).toEqual([]);
		expect(glyphLines('')).toEqual([]);
		const xs = glyphLines('1 1').flatMap((s) => [s.x0, s.x1]);
		// The two 1s sit on each side of the gap.
		expect(xs.some((x) => x < -0.5)).toBe(true);
		expect(xs.some((x) => x > 0.5)).toBe(true);
		expect(xs.some((x) => Math.abs(x) < 0.3)).toBe(false);
	});

	it('puts two characters side by side', () => {
		const ten = glyphLines('10');
		const one = glyphLines('1');
		const zero = glyphLines('0');
		expect(ten).toHaveLength(one.length + zero.length);
		expect(Math.max(...ten.slice(0, one.length).flatMap((s) => [s.x0, s.x1]))).toBeLessThan(
			Math.min(...ten.slice(one.length).flatMap((s) => [s.x0, s.x1]))
		);
	});

	it('cuts a word into exactly the pieces asked for, and keeps all of its line', () => {
		for (const text of [...CHARS, '10', 'HI']) {
			const pieces = glyphPieces(text);
			expect(pieces).toHaveLength(GLYPH_PIECES);
			expect(total(pieces)).toBeCloseTo(total(glyphLines(text)), 9);
		}
	});

	it('makes the pieces about the same length', () => {
		for (const char of CHARS) {
			const lengths = glyphPieces(char).map(length);
			expect(Math.max(...lengths)).toBeLessThanOrEqual(Math.min(...lengths) * 4);
		}
	});

	it('has nothing to cut when there is nothing to draw', () => {
		expect(glyphPieces('')).toEqual([]);
		expect(glyphPieces(' ')).toEqual([]);
		expect(glyphPieces('A', 1, 0)).toEqual([]);
	});

	it('keeps the longest lines when there are more lines than pieces', () => {
		const pieces = glyphPieces('8', 1, 4);
		expect(pieces).toHaveLength(4);
		const all = glyphLines('8')
			.map(length)
			.sort((a, b) => b - a);
		expect(Math.min(...pieces.map(length))).toBeCloseTo(all[3], 9);
	});

	it('returns the number of pieces asked for, for any text it can draw', () => {
		fc.assert(
			fc.property(
				fc.array(fc.constantFrom(...CHARS), { minLength: 1, maxLength: 4 }),
				fc.integer({ min: 1, max: 80 }),
				fc.double({ min: 0.1, max: 3, noNaN: true }),
				(chars, pieces, height) => {
					const cut = glyphPieces(chars.join(''), height, pieces);
					expect(cut).toHaveLength(pieces);
					for (const s of cut) expect(length(s)).toBeGreaterThan(0);
					for (const s of cut)
						for (const y of [s.y0, s.y1])
							expect(Math.abs(y)).toBeLessThanOrEqual(height / 2 + 1e-9);
				}
			)
		);
	});
});
