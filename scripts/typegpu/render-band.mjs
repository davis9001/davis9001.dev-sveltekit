/**
 * Renders the /typegpu band to a WAV file faster than real time, and measures it. For tuning the
 * mix without speakers. It needs the dev server (`bun run dev`) and Chrome.
 *
 *   node scripts/typegpu/render-band.mjs <scenario> <out-dir> [part|all] [raw]
 *
 * scenario  idle (no hand), mid, full, runs, or ramp (the band fills up over 24 s)
 * part      drums, bass, pad, keys, voices, plucks or fx alone
 * raw       the mix before the compressor and the limiter
 *
 * It prints, for each six seconds: peak and RMS in dBFS, width (side energy over mid energy) and
 * the level of each octave band. DEV_URL and CHROME change the server and the browser.
 */
import { chromium } from 'playwright';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [scenario = 'ramp', outDir = '.', solo = '', raw = ''] = process.argv.slice(2);
const DEV_URL = process.env.DEV_URL ?? 'http://127.0.0.1:4243';
const b = await chromium.launch({
	executablePath: process.env.CHROME ?? '/usr/bin/google-chrome-stable',
	headless: true
});
const p = await (await b.newContext()).newPage();
p.on('pageerror', (e) => console.log('pageerror:', String(e).slice(0, 300)));
// Any page of the dev server will do: it is only there so the modules can be loaded.
await p.goto(DEV_URL + '/about', { waitUntil: 'load' }).catch(() => {});
const out = await p.evaluate(
	async ({ scenario, solo, raw }) => {
		const inst = await import('/src/lib/typegpu/instrument.ts');
		const perf = await import('/src/lib/typegpu/performance.ts');
		const SR = 48000;
		const scenarios = {
			// Nobody there: the band alone.
			idle: { seconds: 18, at: () => ({ energy: 0 }) },
			// The band fills up over 30 s, a hand sings from 8 s, runs from 20 s.
			ramp: {
				seconds: 36,
				at: (t) => ({
					energy: Math.min(1, t / 24),
					active: t > 8,
					lead:
						t > 8 && t < 20
							? { gate: true, lane: Math.floor(t / 1.1) % 9, cutoff: 0.55 }
							: t >= 20
								? { arp: 2, lane: 3 + (Math.floor(t / 2) % 4), cutoff: 0.6 }
								: null
				})
			},
			full: {
				seconds: 18,
				at: (t) => ({
					energy: 1,
					active: true,
					lead: { gate: true, lane: Math.floor(t / 0.9) % 8, cutoff: 0.6 }
				})
			},
			mid: { seconds: 18, at: () => ({ energy: 0.5, active: true }) },
			// The conductor: all in, then no drums, then up three semitones and faster, then keys alone.
			conduct: {
				seconds: 24,
				at: (t) => ({
					energy: 0.9,
					active: false,
					sections: {
						drums: t >= 6 && t < 12 ? 0 : 1,
						bass: t >= 18 ? 0 : 1,
						keys: 1,
						strings: t >= 18 ? 0 : 1
					},
					transpose: t >= 12 ? 3 : 0,
					bpm: t >= 12 ? 130 : 110
				})
			},
			runs: {
				seconds: 18,
				at: (t) => ({
					energy: 1,
					active: true,
					lead: { arp: 3, lane: 2 + (Math.floor(t / 2) % 5), cutoff: 0.6 }
				})
			}
		};
		const sc = scenarios[scenario];
		const off = new OfflineAudioContext(2, SR * sc.seconds, SR);
		const band = await inst.buildBand(off, {
			solo: solo && solo !== 'all' ? solo : undefined,
			raw: raw === 'raw'
		});
		band.out.connect(off.destination);
		const rules = new perf.Performance();
		const stateAt = (t) => {
			const want = sc.at(t);
			const { state } = rules.update({ lead: null, support: null }, t, band.bar);
			const harmony = perf.harmonyAt(band.bar);
			const lanes = perf.laneNotes(harmony.scale, 0);
			state.energy = want.energy;
			state.active = !!want.active;
			if (want.sections) state.sections = want.sections;
			if (want.transpose !== undefined) state.transpose = want.transpose;
			if (want.bpm) state.bpm = want.bpm;
			if (want.lead) {
				const v = state.voices.lead;
				v.present = true;
				v.gate = !!want.lead.gate;
				v.arp = want.lead.arp ?? 0;
				v.lane = want.lead.lane;
				v.note = lanes[want.lead.lane];
				v.run = [0, 2, 4, 2].map((d) => lanes[Math.min(lanes.length - 1, want.lead.lane + d)]);
				v.cutoff = want.lead.cutoff;
				v.x = (want.lead.lane / lanes.length) * 2 - 1;
			}
			return state;
		};
		const tick = 0.05;
		const go = (t) => {
			if (t >= sc.seconds) return;
			off.suspend(t).then(() => {
				band.apply(stateAt(t));
				band.scheduleUntil(t + 0.15);
				go(t + tick);
				off.resume();
			});
		};
		band.apply(stateAt(0));
		band.scheduleUntil(0.15);
		go(tick);
		const started = performance.now();
		const buf = await off.startRendering();
		const L = buf.getChannelData(0),
			R = buf.getChannelData(1);
		const n = L.length;
		const wav = new DataView(new ArrayBuffer(44 + n * 4));
		const str = (o, s) => [...s].forEach((c, i) => wav.setUint8(o + i, c.charCodeAt(0)));
		str(0, 'RIFF');
		wav.setUint32(4, 36 + n * 4, true);
		str(8, 'WAVEfmt ');
		wav.setUint32(16, 16, true);
		wav.setUint16(20, 1, true);
		wav.setUint16(22, 2, true);
		wav.setUint32(24, SR, true);
		wav.setUint32(28, SR * 4, true);
		wav.setUint16(32, 4, true);
		wav.setUint16(34, 16, true);
		str(36, 'data');
		wav.setUint32(40, n * 4, true);
		let over = 0;
		for (let i = 0; i < n; i++) {
			if (Math.abs(L[i]) > 1 || Math.abs(R[i]) > 1) over++;
			wav.setInt16(44 + i * 4, Math.max(-1, Math.min(1, L[i])) * 32767, true);
			wav.setInt16(46 + i * 4, Math.max(-1, Math.min(1, R[i])) * 32767, true);
		}
		const bytes = new Uint8Array(wav.buffer);
		let bin = '';
		for (let i = 0; i < bytes.length; i += 32768)
			bin += String.fromCharCode(...bytes.subarray(i, i + 32768));
		return { b64: btoa(bin), over, ms: Math.round(performance.now() - started), bars: band.bar };
	},
	{ scenario, solo, raw }
);
const name = join(outDir, scenario + (solo ? '-' + solo : '') + (raw ? '-raw' : '') + '.wav');
writeFileSync(name, Buffer.from(out.b64, 'base64'));
await b.close();
console.log(
	name,
	'| samples over full scale:',
	out.over,
	'| rendered in',
	out.ms,
	'ms | bars:',
	out.bars
);

const buf = readFileSync(name);
const sr = buf.readUInt32LE(24);
const n = (buf.length - 44) / 4;
const L = new Float32Array(n),
	R = new Float32Array(n);
for (let i = 0; i < n; i++) {
	L[i] = buf.readInt16LE(44 + i * 4) / 32768;
	R[i] = buf.readInt16LE(46 + i * 4) / 32768;
}
const N = 8192;
const fft = (re, im) => {
	for (let i = 1, j = 0; i < N; i++) {
		let bit = N >> 1;
		for (; j & bit; bit >>= 1) j ^= bit;
		j ^= bit;
		if (i < j) {
			[re[i], re[j]] = [re[j], re[i]];
			[im[i], im[j]] = [im[j], im[i]];
		}
	}
	for (let len = 2; len <= N; len <<= 1) {
		const ang = (-2 * Math.PI) / len;
		for (let i = 0; i < N; i += len)
			for (let k = 0; k < len / 2; k++) {
				const c = Math.cos(ang * k),
					s = Math.sin(ang * k);
				const a = i + k,
					b = a + len / 2;
				const xr = re[b] * c - im[b] * s,
					xi = re[b] * s + im[b] * c;
				re[b] = re[a] - xr;
				im[b] = im[a] - xi;
				re[a] += xr;
				im[a] += xi;
			}
	}
};
const centres = [31.5, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
const db = (x) => (x > 0 ? (10 * Math.log10(x)).toFixed(1).padStart(6) : '  -inf');
const slice = 6 * sr;
console.log(
	'time      peak   rms  width |' +
		centres.map((c) => String(c >= 1000 ? c / 1000 + 'k' : c).padStart(6)).join('')
);
for (let start = 0; start < n; start += slice) {
	const end = Math.min(n, start + slice);
	let peak = 0,
		sum = 0,
		mm = 0,
		ss = 0;
	for (let i = start; i < end; i++) {
		peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
		sum += (L[i] * L[i] + R[i] * R[i]) / 2;
		const m = (L[i] + R[i]) / 2,
			s = (L[i] - R[i]) / 2;
		mm += m * m;
		ss += s * s;
	}
	const bands = new Float64Array(centres.length);
	let frames = 0;
	for (let at = start; at + N <= end; at += N / 2) {
		const re = new Float64Array(N),
			im = new Float64Array(N);
		for (let i = 0; i < N; i++)
			re[i] = ((L[at + i] + R[at + i]) / 2) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
		fft(re, im);
		for (let k = 1; k < N / 2; k++) {
			const hz = (k * sr) / N;
			const b = Math.round(Math.log2(hz / 31.5));
			if (b >= 0 && b < centres.length)
				bands[b] += (((re[k] * re[k] + im[k] * im[k]) / (N * N)) * 8) / 1.5;
		}
		frames++;
	}
	console.log(
		`${String(Math.round(start / sr)).padStart(3)}-${String(Math.round(end / sr)).padEnd(3)} ${(20 * Math.log10(peak || 1e-9)).toFixed(1).padStart(6)} ${db(sum / (end - start))} ${(ss / (mm || 1e-12)).toFixed(2).padStart(6)} |` +
			[...bands].map((b) => db(b / (frames || 1))).join('')
	);
}
