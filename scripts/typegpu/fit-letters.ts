/**
 * Fits the letter model of the /typegpu page: a softmax regression from the measurements in
 * `letterFeatures` (src/lib/typegpu/handshape.ts) to the 24 still letters of the ASL alphabet.
 *
 *   bun scripts/typegpu/fit-letters.ts hands.json [more.json ...] [--holdout 5] [--write]
 *
 * Each input is a JSON array of labelled hands:
 *   { "label": "A", "w": 640, "h": 480, "image": [[x, y, z], ... 21 MediaPipe image landmarks] }
 * Rows with `"missing": true` (no hand found) are skipped, and so are J and Z, which are movements.
 * To make such a file, run MediaPipe's gesture recogniser or hand landmarker in IMAGE mode on
 * labelled photographs and keep `landmarks[0]`. The photographs are not part of this repository.
 *
 * With --holdout N, every Nth hand (by the number in its `file` name) is kept out of the fit and
 * used to measure it. With --write it replaces src/lib/typegpu/letterModel.ts; without it, it only
 * prints the accuracy. Measure with --holdout, then write the model from all the hands.
 * The fit is deterministic: the same inputs give the same model.
 */
import fs from 'node:fs';
import path from 'node:path';
import { FEATURE_NAMES, letterFeatures, type Vec3 } from '../../src/lib/typegpu/handshape';

interface Row {
	label: string;
	w: number;
	h: number;
	image: number[][];
	missing?: boolean;
	file?: string;
}

const args = process.argv.slice(2);
const write = args.includes('--write');
const holdAt = args.indexOf('--holdout');
const holdout = holdAt >= 0 ? Number(args[holdAt + 1]) : 0;
const files = args.filter((a, i) => !a.startsWith('--') && (holdAt < 0 || i !== holdAt + 1));

const SKIP = new Set(['J', 'Z']);
const load = (files: string[]): Row[] =>
	files
		.flatMap((f) => JSON.parse(fs.readFileSync(f, 'utf8')) as Row[])
		.filter((r) => !r.missing && !SKIP.has(r.label));
const points = (r: Row): Vec3[] =>
	r.image.map(([x, y, z]) => ({ x: x * r.w, y: y * r.h, z: z * r.w }));

/** A small seeded generator, so a fit can be repeated. */
function mulberry32(seed: number) {
	return () => {
		seed = (seed + 0x6d2b79f5) | 0;
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}
const random = mulberry32(9001);
const gauss = () => Math.sqrt(-2 * Math.log(random() + 1e-12)) * Math.cos(2 * Math.PI * random());

/** The same hand turned a little and with a little noise on each point. */
function vary(p: Vec3[]): Vec3[] {
	const rz = ((random() * 2 - 1) * 18 * Math.PI) / 180;
	const rx = ((random() * 2 - 1) * 10 * Math.PI) / 180;
	const ry = ((random() * 2 - 1) * 10 * Math.PI) / 180;
	const palm = Math.hypot(p[9].x - p[0].x, p[9].y - p[0].y, p[9].z - p[0].z);
	const noise = palm * 0.012;
	const mirror = random() < 0.5 ? -1 : 1;
	return p.map((q) => {
		let { x, y, z } = q;
		x *= mirror;
		[x, y] = [x * Math.cos(rz) - y * Math.sin(rz), x * Math.sin(rz) + y * Math.cos(rz)];
		[y, z] = [y * Math.cos(rx) - z * Math.sin(rx), y * Math.sin(rx) + z * Math.cos(rx)];
		[x, z] = [x * Math.cos(ry) + z * Math.sin(ry), -x * Math.sin(ry) + z * Math.cos(ry)];
		return { x: x + gauss() * noise, y: y + gauss() * noise, z: z + gauss() * noise };
	});
}

const COPIES = 10;
const all = load(files);
const held = (r: Row) =>
	holdout > 0 && Number(/(\d+)/.exec(r.file ?? '')?.[1] ?? 1) % holdout === 0;
const train = all.filter((r) => !held(r));
const test = all.filter(held);
const letters = [...new Set(train.map((r) => r.label))].sort();
const X: number[][] = [];
const Y: number[] = [];
for (const r of train) {
	const p = points(r);
	const c = letters.indexOf(r.label);
	for (let i = 0; i <= COPIES; i++) {
		const f = letterFeatures(i === 0 ? p : vary(p));
		if (!f) continue;
		X.push(f);
		Y.push(c);
	}
}
const F = X[0].length;
if (F !== FEATURE_NAMES.length) throw new Error(`features ${F}, names ${FEATURE_NAMES.length}`);
const C = letters.length;
const N = X.length;

const mean = Array.from({ length: F }, (_, i) => X.reduce((s, x) => s + x[i], 0) / N);
const scale = Array.from({ length: F }, (_, i) =>
	Math.max(1e-3, Math.sqrt(X.reduce((s, x) => s + (x[i] - mean[i]) ** 2, 0) / N))
);
const Z = X.map((x) => x.map((v, i) => (v - mean[i]) / scale[i]));

// Softmax regression with a pull toward small weights, by Adam on the whole set.
const W = Array.from({ length: C }, () => new Float64Array(F));
const B = new Float64Array(C);
const L2 = 2e-3;
const mW = W.map(() => new Float64Array(F));
const vW = W.map(() => new Float64Array(F));
const mB = new Float64Array(C);
const vB = new Float64Array(C);
const scores = (z: number[]) => {
	const raw = W.map((w, c) => {
		let s = B[c];
		for (let i = 0; i < F; i++) s += w[i] * z[i];
		return s;
	});
	const top = Math.max(...raw);
	const e = raw.map((v) => Math.exp(v - top));
	const total = e.reduce((a, b) => a + b, 0);
	return e.map((v) => v / total);
};
for (let step = 1; step <= 400; step++) {
	const gW = W.map((w) => Float64Array.from(w, (v) => v * L2));
	const gB = new Float64Array(C);
	for (let n = 0; n < N; n++) {
		const p = scores(Z[n]);
		for (let c = 0; c < C; c++) {
			const d = (p[c] - (Y[n] === c ? 1 : 0)) / N;
			gB[c] += d;
			const g = gW[c];
			const z = Z[n];
			for (let i = 0; i < F; i++) g[i] += d * z[i];
		}
	}
	const lr = 0.05;
	const fix = Math.sqrt(1 - 0.999 ** step) / (1 - 0.9 ** step);
	for (let c = 0; c < C; c++) {
		for (let i = 0; i < F; i++) {
			mW[c][i] = 0.9 * mW[c][i] + 0.1 * gW[c][i];
			vW[c][i] = 0.999 * vW[c][i] + 0.001 * gW[c][i] ** 2;
			W[c][i] -= (lr * fix * mW[c][i]) / (Math.sqrt(vW[c][i]) + 1e-8);
		}
		mB[c] = 0.9 * mB[c] + 0.1 * gB[c];
		vB[c] = 0.999 * vB[c] + 0.001 * gB[c] ** 2;
		B[c] -= (lr * fix * mB[c]) / (Math.sqrt(vB[c]) + 1e-8);
	}
}

function report(name: string, rows: Row[]) {
	if (!rows.length) return;
	let right = 0;
	let sure = 0;
	let sureRight = 0;
	const miss: Record<string, Record<string, number>> = {};
	const per: Record<string, [number, number]> = {};
	for (const r of rows) {
		const f = letterFeatures(points(r));
		if (!f) continue;
		const p = scores(f.map((v, i) => (v - mean[i]) / scale[i]));
		const best = p.indexOf(Math.max(...p));
		const got = letters[best];
		(per[r.label] ??= [0, 0])[1]++;
		if (got === r.label) {
			right++;
			per[r.label][0]++;
		} else (miss[r.label] ??= {})[got] = (miss[r.label][got] ?? 0) + 1;
		if (p[best] >= 0.5) {
			sure++;
			if (got === r.label) sureRight++;
		}
	}
	console.log(
		`${name}: ${right}/${rows.length} = ${((100 * right) / rows.length).toFixed(1)}%;` +
			` when sure (${sure}): ${((100 * sureRight) / sure).toFixed(1)}%`
	);
	console.log(
		Object.keys(per)
			.sort()
			.map((l) => {
				const wrong = Object.entries(miss[l] ?? {})
					.map(([g, n]) => `${g}${n}`)
					.join(',');
				return `${l} ${per[l][0]}/${per[l][1]}${wrong ? ` (${wrong})` : ''}`;
			})
			.join('  ')
	);
}
report('train', train);
report('held out', test);

if (write) {
	const r3 = (v: number) => Math.round(v * 1000) / 1000;
	const out =
		`/**\n * The letter model of the /typegpu page. Made by scripts/typegpu/fit-letters.ts: do not edit by hand.\n` +
		` * Fitted on ${train.length} labelled hands. One row of weights for each letter, one weight for each\n` +
		` * measurement of \`letterFeatures\`.\n */\n` +
		`export const LETTER_MODEL: {\n\tletters: string[];\n\tmean: number[];\n\tscale: number[];\n\tweights: number[][];\n\tbias: number[];\n} = ${JSON.stringify(
			{
				letters,
				mean: mean.map(r3),
				scale: scale.map(r3),
				weights: W.map((w) => Array.from(w, r3)),
				bias: Array.from(B, r3)
			}
		)};\n`;
	const file = path.join(import.meta.dir, '../../src/lib/typegpu/letterModel.ts');
	fs.writeFileSync(file, out);
	console.log('wrote', file);
}
