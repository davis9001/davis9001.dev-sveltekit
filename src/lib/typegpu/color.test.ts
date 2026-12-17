import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { parseRgb } from './color';

describe('parseRgb', () => {
	it('reads the forms a browser reports', () => {
		expect(parseRgb('rgb(255, 0, 51)')).toEqual([1, 0, 0.2]);
		expect(parseRgb('rgba(0, 0, 0, 0.5)')).toEqual([0, 0, 0]);
		expect(parseRgb('  rgb(255 255 255)  ')).toEqual([1, 1, 1]);
		expect(parseRgb('rgb(255 255 255 / 80%)')).toEqual([1, 1, 1]);
		expect(parseRgb('RGB(51,51,51)')).toEqual([0.2, 0.2, 0.2]);
	});

	it('gives null for a colour that is not there or not rgb', () => {
		expect(parseRgb('rgba(0, 0, 0, 0)')).toBeNull();
		expect(parseRgb('transparent')).toBeNull();
		expect(parseRgb('#fff')).toBeNull();
		expect(parseRgb('')).toBeNull();
		expect(parseRgb('rgb(1, 2)')).toBeNull();
	});

	it('keeps every channel in 0..1', () => {
		expect(parseRgb('rgb(999, 0, 0)')).toEqual([1, 0, 0]);
		fc.assert(
			fc.property(fc.nat(255), fc.nat(255), fc.nat(255), (r, g, b) => {
				const c = parseRgb(`rgb(${r}, ${g}, ${b})`);
				return (
					!!c &&
					c.every((v) => v >= 0 && v <= 1) &&
					Math.round(c[0] * 255) === r &&
					Math.round(c[1] * 255) === g &&
					Math.round(c[2] * 255) === b
				);
			})
		);
	});
});
