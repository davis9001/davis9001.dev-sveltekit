/**
 * A stroke font for the particles: the digits and the capital letters as a few straight lines each,
 * and a way to cut a word into a fixed number of pieces of about the same length. The engine gives
 * each piece the same share of particles, so the line is as dense everywhere.
 */

/** Each glyph is drawn in a box 4 wide and 6 high, y up. A glyph is a list of strokes. */
const STROKES: Record<string, string> = {
	'0': '1,0 3,0 4,1 4,5 3,6 1,6 0,5 0,1 1,0',
	'1': '1,5 2,6 2,0|1,0 3,0',
	'2': '0,5 1,6 3,6 4,5 4,4 0,0 4,0',
	'3': '0,5 1,6 3,6 4,5 4,4 3,3 1.5,3|3,3 4,2 4,1 3,0 1,0 0,1',
	'4': '3,0 3,6 0,2 4,2',
	'5': '4,6 0,6 0,3.5 3,3.5 4,2.5 4,1 3,0 1,0 0,1',
	'6': '4,5 3,6 1,6 0,5 0,1 1,0 3,0 4,1 4,2.5 3,3.5 0,3.5',
	'7': '0,6 4,6 1.5,0',
	'8': '1,3 0,4 0,5 1,6 3,6 4,5 4,4 3,3 1,3 0,2 0,1 1,0 3,0 4,1 4,2 3,3',
	'9': '0,1 1,0 3,0 4,1 4,5 3,6 1,6 0,5 0,3.5 1,2.5 4,2.5',
	A: '0,0 2,6 4,0|0.8,2.2 3.2,2.2',
	B: '0,0 0,6 3,6 4,5 4,4 3,3 0,3|3,3 4,2 4,1 3,0 0,0',
	C: '4,5 3,6 1,6 0,5 0,1 1,0 3,0 4,1',
	D: '0,0 0,6 2.5,6 4,4.5 4,1.5 2.5,0 0,0',
	E: '4,6 0,6 0,0 4,0|0,3 3,3',
	F: '4,6 0,6 0,0|0,3 3,3',
	G: '4,5 3,6 1,6 0,5 0,1 1,0 3,0 4,1 4,3 2.2,3',
	H: '0,0 0,6|4,0 4,6|0,3 4,3',
	I: '2,0 2,6|1,0 3,0|1,6 3,6',
	J: '1.5,6 4,6|3,6 3,1 2,0 1,0 0,1',
	K: '0,0 0,6|4,6 0,2.5|1.3,3.6 4,0',
	L: '0,6 0,0 4,0',
	M: '0,0 0,6 2,2.5 4,6 4,0',
	N: '0,0 0,6 4,0 4,6',
	O: '1,0 3,0 4,1 4,5 3,6 1,6 0,5 0,1 1,0',
	P: '0,0 0,6 3,6 4,5 4,4 3,3 0,3',
	Q: '1,0 3,0 4,1 4,5 3,6 1,6 0,5 0,1 1,0|2.5,1.5 4,0',
	R: '0,0 0,6 3,6 4,5 4,4 3,3 0,3|2,3 4,0',
	S: '4,5 3,6 1,6 0,5 0,4 1,3 3,3 4,2 4,1 3,0 1,0 0,1',
	T: '0,6 4,6|2,6 2,0',
	U: '0,6 0,1 1,0 3,0 4,1 4,6',
	V: '0,6 2,0 4,6',
	W: '0,6 1,0 2,4 3,0 4,6',
	X: '0,0 4,6|0,6 4,0',
	Y: '0,6 2,3 4,6|2,3 2,0',
	Z: '0,6 4,6 0,0 4,0'
};

export interface Segment {
	x0: number;
	y0: number;
	x1: number;
	y1: number;
}

/** Pieces the engine holds for the word it writes. */
export const GLYPH_PIECES = 32;
const BOX_WIDTH = 4;
const BOX_HEIGHT = 6;
/** Space between two glyphs, in box units. */
const GAP = 1.4;

export const hasGlyph = (char: string) => Object.hasOwn(STROKES, char);

/** The lines of a word, centred on 0,0, `height` tall, y up. Characters with no glyph leave a gap. */
export function glyphLines(text: string, height = 1): Segment[] {
	const chars = [...text.toUpperCase()];
	const total = chars.length * BOX_WIDTH + Math.max(0, chars.length - 1) * GAP;
	const k = height / BOX_HEIGHT;
	const lines: Segment[] = [];
	chars.forEach((char, i) => {
		if (!hasGlyph(char)) return;
		const left = i * (BOX_WIDTH + GAP) - total / 2;
		for (const stroke of STROKES[char].split('|')) {
			const points = stroke.split(' ').map((pair) => pair.split(',').map(Number));
			for (let j = 1; j < points.length; j++)
				lines.push({
					x0: (left + points[j - 1][0]) * k,
					y0: (points[j - 1][1] - BOX_HEIGHT / 2) * k,
					x1: (left + points[j][0]) * k,
					y1: (points[j][1] - BOX_HEIGHT / 2) * k
				});
		}
	});
	return lines;
}

/**
 * The same lines cut into exactly `pieces` parts of about the same length: a long line is cut into
 * several, and when there are more lines than pieces the shortest are left out. Returns an empty
 * list when there is nothing to draw.
 */
export function glyphPieces(text: string, height = 1, pieces = GLYPH_PIECES): Segment[] {
	const length = (s: Segment) => Math.hypot(s.x1 - s.x0, s.y1 - s.y0);
	let lines = glyphLines(text, height).filter((s) => length(s) > 0);
	if (lines.length === 0 || pieces < 1) return [];
	if (lines.length > pieces)
		lines = [...lines].sort((a, b) => length(b) - length(a)).slice(0, pieces);
	// Every line gets one piece. The pieces left over go, one at a time, to the line whose pieces
	// are the longest.
	const cuts = lines.map(() => 1);
	for (let spare = pieces - lines.length; spare > 0; spare--) {
		let longest = 0;
		for (let i = 1; i < lines.length; i++)
			if (length(lines[i]) / cuts[i] > length(lines[longest]) / cuts[longest]) longest = i;
		cuts[longest]++;
	}
	return lines.flatMap((s, i) =>
		Array.from({ length: cuts[i] }, (_, j) => ({
			x0: s.x0 + ((s.x1 - s.x0) * j) / cuts[i],
			y0: s.y0 + ((s.y1 - s.y0) * j) / cuts[i],
			x1: s.x0 + ((s.x1 - s.x0) * (j + 1)) / cuts[i],
			y1: s.y0 + ((s.y1 - s.y0) * (j + 1)) / cuts[i]
		}))
	);
}
