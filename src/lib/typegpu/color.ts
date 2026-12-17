/**
 * Reads the colour a browser reports for an element (`rgb(12, 34, 56)`, `rgba(12 34 56 / 0.5)`)
 * as three numbers 0..1. Returns null for anything else, such as `transparent` or a named colour.
 */
export function parseRgb(css: string): [number, number, number] | null {
	const m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)\s*(?:[,/]\s*([\d.]+%?)\s*)?\)$/i.exec(
		css.trim()
	);
	if (!m) return null;
	if (m[4] !== undefined && parseFloat(m[4]) === 0) return null;
	const channel = (s: string) => Math.min(Math.max(parseFloat(s) / 255, 0), 1);
	return [channel(m[1]), channel(m[2]), channel(m[3])];
}
