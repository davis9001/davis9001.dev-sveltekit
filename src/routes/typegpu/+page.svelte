<script lang="ts">
	import { onMount } from 'svelte';
	import { base } from '$app/paths';
	import SocialLinks from '$lib/components/SocialLinks.svelte';
	import SEO from '$lib/components/SEO.svelte';
	import type { ParticleField, HandPull } from '$lib/typegpu/particleField';
	import type { AudioSource, CameraSource } from '$lib/typegpu/media';
	import type { Instrument } from '$lib/typegpu/instrument';
	import type { HandTracker, Point } from '$lib/typegpu/handTracker';
	import type { ClipRecorder } from '$lib/typegpu/recorder';
	import type { LoopState } from '$lib/typegpu/looper';
	import { describeMediaError } from '$lib/typegpu/mediaErrors';
	import { AudioAnalyzer } from '$lib/typegpu/audioAnalysis';
	import { CameraField, gridFor } from '$lib/typegpu/cameraField';
	import { GESTURE_LABEL, HandStabilizer, type Hand, type Hands } from '$lib/typegpu/gestures';
	import type { Extra } from '$lib/typegpu/handshape';
	import { VirtualHands } from '$lib/typegpu/virtualHands';
	import { AutoQuality, DEFAULT_COUNT, TIERS } from '$lib/typegpu/quality';
	import { parseRgb } from '$lib/typegpu/color';
	import {
		Performance,
		laneNotes,
		melodySteps,
		midiName,
		type HandMode,
		type PerformanceState
	} from '$lib/typegpu/performance';

	let canvas: HTMLCanvasElement;
	let overlay: HTMLCanvasElement;
	let frameEl: HTMLDivElement;
	let state: 'loading' | 'running' | 'unsupported' | 'failed' = 'loading';
	let fps = 0;
	let count = DEFAULT_COUNT;
	let adapter = '';
	let wgsl = '';

	let pull = 1.2;
	let swirl = 1.0;
	let size = 0.008;
	let trail = 0.3;
	let reactivity = 1;
	let turbulence = 0.6;
	let glow = 0.7;
	let mirrors = 0;
	/** 0 lets the page choose from the frame rate. */
	let quality = 0;
	let field: ParticleField | null = null;

	// Sound and camera. All of it is off until the visitor turns it on.
	type Busy = '' | 'mic' | 'demo' | 'camera' | 'hands' | 'pointer';
	/** How the instrument is being played: with hands in the camera, or with a pointer and keys. */
	type PlayMode = '' | 'camera' | 'pointer';
	let audioKind: '' | 'mic' | 'demo' | 'hands' = '';
	let cameraOn = false;
	let playMode: PlayMode = '';
	let busy: Busy = '';
	let message = '';
	let meter = { bass: 0, mid: 0, treble: 0 };
	let audioSource: AudioSource | null = null;
	let cameraSource: CameraSource | null = null;
	const analyzer = new AudioAnalyzer();
	const cameraField = new CameraField();
	let media: typeof import('$lib/typegpu/media') | null = null;

	// The instrument.
	let instrument: Instrument | null = null;
	let tracker: HandTracker | null = null;
	const stabilizer = new HandStabilizer();
	const virtual = new VirtualHands();
	let performance_ = new Performance();
	let hud: { hands: Hands; music: PerformanceState | null; loop: LoopState; loopProgress: number } =
		{ hands: { lead: null, support: null }, music: null, loop: 'off', loopProgress: 0 };
	/** What the hands mean: gestures, numbers, or the letters of the ASL alphabet. */
	let handMode: HandMode = 'gestures';
	const MODES: { id: HandMode; label: string; hint: string }[] = [
		{
			id: 'gestures',
			label: 'Gestures',
			hint: 'Move and shape your hands to play. The guide below lists every gesture and combo.'
		},
		{
			id: 'numbers',
			label: 'Numbers',
			hint: 'Hold up fingers, on one hand or both. 1 to 10 play the steps of the scale, and the particles write the number.'
		},
		{
			id: 'letters',
			label: 'Letters (ASL)',
			hint: 'Spell with the ASL alphabet on your lead hand. Each letter plays its own note, and the particles write it.'
		}
	];
	const SIGN_LABEL: Record<Extra, string> = {
		Rock: 'horns',
		Spock: 'Vulcan salute',
		ILY: 'I love you',
		OK: 'OK',
		Call: 'shaka'
	};
	$: applyMode(performance_, handMode);
	function applyMode(p: Performance, mode: HandMode) {
		p.setMode(mode);
		virtual.setMode(mode);
	}
	function chooseMode(mode: HandMode) {
		handMode = mode;
		// The keys go to the field, so give the keyboard back to it.
		if (playMode === 'pointer') frameEl?.focus({ preventScroll: true });
	}
	/** The line of the stage that says what the lead hand does now. */
	function what(h: Hands, m: PerformanceState, camera: boolean): string {
		if (m.mode === 'numbers') {
			if (m.number !== null) return `number ${m.number}`;
			return camera ? 'hold up your fingers' : 'press 1 to 9, 0 for ten, or the field';
		}
		if (m.mode === 'letters') {
			if (m.letter) return `letter ${m.letter}`;
			return camera ? 'spell with your lead hand' : 'type, or press the field';
		}
		if (!h.lead) return camera ? 'show a hand' : 'touch the field, or press a key';
		if (h.lead.gesture !== 'None') return GESTURE_LABEL[h.lead.gesture];
		const sign = h.lead.shape?.extra;
		if (sign) return SIGN_LABEL[sign];
		return camera ? GESTURE_LABEL.None : 'press to play';
	}
	/** What the hand-shape reader makes of a hand, for the label beside it. */
	function reading(hand: Hand, mode: HandMode, both: boolean): string {
		const shape = hand.shape;
		if (!shape) return '';
		if (mode === 'numbers') return String(both ? shape.count : shape.number);
		if (mode === 'letters') return shape.count === 5 ? 'space' : (shape.letter ?? '?');
		return shape.extra ? SIGN_LABEL[shape.extra] : '';
	}

	let toast = '';
	let toastKind: 'combo' | 'action' = 'action';
	let toastTimer = 0;
	let toastKey = 0;

	// Recording a clip.
	let canRecord = false;
	let clip: ClipRecorder | null = null;
	let clipSeconds = 0;
	let clipTimer = 0;
	const CLIP_MAX_SECONDS = 30;

	$: handsOn = playMode === 'camera';
	$: pointerOn = playMode === 'pointer';
	// With the camera or the instrument on, the particles follow you more than the wandering target.
	$: calm = cameraOn || playMode !== '';
	$: field?.setControls({
		pull: calm ? pull * 0.35 : pull,
		swirl,
		size,
		trail,
		reactivity,
		turbulence,
		glow,
		mirrors: Number(mirrors)
	});

	const loadMedia = async () => (media ??= await import('$lib/typegpu/media'));

	const LOOP_TOAST: Record<LoopState, string> = {
		off: 'Loop off',
		armed: 'Loop: starts on the bar',
		recording: 'Recording the loop',
		playing: 'Loop on'
	};

	/** Events that show themselves on the stage and need no words. */
	const QUIET = new Set(['pluck', 'clap', 'loop', 'number', 'letter']);

	function showToast(text: string, kind: 'combo' | 'action') {
		toast = text;
		toastKind = kind;
		toastKey++;
		window.clearTimeout(toastTimer);
		toastTimer = window.setTimeout(() => (toast = ''), kind === 'combo' ? 1600 : 1000);
	}

	function stopPlaying() {
		tracker?.close();
		tracker = null;
		playMode = '';
		stabilizer.reset();
		virtual.reset();
		hud = { hands: { lead: null, support: null }, music: null, loop: 'off', loopProgress: 0 };
		field?.setHands([]);
		field?.setSkeletons([]);
		field?.setGlyph('');
		field?.setEffects({ boost: 0, freeze: false, hueSpin: false, playing: false });
		instrument = null;
		if (!cameraOn) releaseCamera();
	}

	function stopAudio() {
		const wasPlaying = audioKind === 'hands';
		audioSource?.stop();
		audioSource = null;
		audioKind = '';
		analyzer.reset();
		field?.setAudio(null);
		meter = { bass: 0, mid: 0, treble: 0 };
		if (wasPlaying) stopPlaying();
	}

	async function toggleAudio(kind: 'mic' | 'demo') {
		if (busy) return;
		message = '';
		const same = audioKind === kind;
		stopAudio();
		if (same) return;
		busy = kind;
		try {
			const m = await loadMedia();
			audioSource = kind === 'mic' ? await m.startMicrophone() : await m.startDemoBeat();
			audioKind = kind;
		} catch (err) {
			message = describeMediaError(err, 'microphone');
		} finally {
			busy = '';
		}
	}

	function releaseCamera() {
		if (cameraOn || playMode === 'camera') return;
		cameraSource?.stop();
		cameraSource = null;
	}

	async function ensureCamera() {
		if (cameraSource) return;
		const m = await loadMedia();
		cameraSource = await m.startCamera();
		cameraField.reset();
	}

	async function toggleCamera() {
		if (busy) return;
		message = '';
		if (cameraOn) {
			cameraOn = false;
			cameraField.reset();
			field?.setCamera(null);
			releaseCamera();
			return;
		}
		busy = 'camera';
		try {
			await ensureCamera();
			cameraOn = true;
		} catch (err) {
			message = describeMediaError(err, 'camera');
		} finally {
			busy = '';
		}
	}

	const loadInstrument = () => import('$lib/typegpu/instrument').then((m) => m.startInstrument());

	async function toggleHands() {
		if (busy) return;
		message = '';
		const was = playMode;
		stopAudio();
		if (was === 'camera') return;
		busy = 'hands';
		try {
			await ensureCamera();
			const [inst, trk] = await Promise.all([
				loadInstrument(),
				import('$lib/typegpu/handTracker').then((m) => m.createHandTracker(base))
			]);
			performance_ = new Performance();
			instrument = inst;
			tracker = trk;
			audioSource = inst;
			audioKind = 'hands';
			playMode = 'camera';
		} catch (err) {
			console.error('Hand instrument failed to start', err);
			message =
				err instanceof DOMException ||
				(err instanceof Error && /permission|denied|not.?found/i.test(err.message))
					? describeMediaError(err, 'camera') +
						' You can play with touch, a mouse or the keyboard instead.'
					: 'Hand tracking could not start. The console has the error.';
			instrument?.stop();
			instrument = null;
			tracker?.close();
			tracker = null;
			releaseCamera();
		} finally {
			busy = '';
		}
	}

	async function togglePointer() {
		if (busy) return;
		message = '';
		const was = playMode;
		stopAudio();
		if (was === 'pointer') return;
		busy = 'pointer';
		try {
			const inst = await loadInstrument();
			performance_ = new Performance();
			instrument = inst;
			audioSource = inst;
			audioKind = 'hands';
			playMode = 'pointer';
			// The keys go to the field, so give it the keyboard.
			frameEl?.focus({ preventScroll: true });
		} catch (err) {
			console.error('The instrument failed to start', err);
			message = 'The sound could not start. The console has the error.';
		} finally {
			busy = '';
		}
	}

	function goFullscreen() {
		if (document.fullscreenElement) void document.exitFullscreen();
		else void frameEl?.requestFullscreen?.();
	}

	function stopClip() {
		clip?.stop();
	}

	async function toggleClip() {
		if (clip) return stopClip();
		if (!field) return;
		message = '';
		const { startClip, saveFile } = await import('$lib/typegpu/recorder');
		// A video has no see-through parts, so paint the page's own colour behind the particles.
		const dark = document.documentElement.getAttribute('data-theme') === 'dark';
		const page = parseRgb(getComputedStyle(document.body).backgroundColor);
		field.setBackdrop(dark ? [0.03, 0.03, 0.06] : (page ?? [1, 1, 1]));
		clipSeconds = 0;
		clipTimer = window.setInterval(() => clipSeconds++, 1000);
		try {
			clip = startClip({
				canvas,
				audio: audioSource?.stream?.() ?? null,
				maxSeconds: CLIP_MAX_SECONDS,
				onDone(file) {
					window.clearInterval(clipTimer);
					clip = null;
					field?.setBackdrop(null);
					if (file) {
						saveFile(file);
						message = `Saved ${file.name} to your downloads.`;
					} else {
						message = 'The recording was empty.';
					}
				}
			});
		} catch (err) {
			console.error('Recording failed to start', err);
			window.clearInterval(clipTimer);
			field.setBackdrop(null);
			message = 'This browser could not record the canvas.';
		}
	}

	// Joints to join, for drawing a hand.
	const BONES = [
		[0, 1],
		[1, 2],
		[2, 3],
		[3, 4],
		[0, 5],
		[5, 6],
		[6, 7],
		[7, 8],
		[5, 9],
		[9, 10],
		[10, 11],
		[11, 12],
		[9, 13],
		[13, 14],
		[14, 15],
		[15, 16],
		[13, 17],
		[17, 18],
		[18, 19],
		[19, 20],
		[0, 17]
	];

	/** What is drawn over the particles while the instrument is on. */
	interface Stage {
		skeletons: Point[][];
		hands: Hands;
		music: PerformanceState;
		loop: LoopState;
		loopProgress: number;
		/** Draw a ring where each hand is: for the pointer, which has no skeleton. */
		rings: boolean;
	}

	function drawStage(stage: Stage | null, dark: boolean) {
		const ratio = Math.min(window.devicePixelRatio || 1, 2);
		const w = Math.round(overlay.clientWidth * ratio);
		const h = Math.round(overlay.clientHeight * ratio);
		if (overlay.width !== w || overlay.height !== h) {
			overlay.width = w;
			overlay.height = h;
		}
		const g = overlay.getContext('2d');
		if (!g) return;
		g.clearRect(0, 0, w, h);
		if (!stage) return;
		const ink = dark ? '255,255,255' : '20,20,60';
		const px = (p: Point) => ((p.x + 1) / 2) * w;
		const py = (p: Point) => ((1 - p.y) / 2) * h;

		// The note of each column, with the lead's column lit.
		const notes = laneNotes(performance_.scale, stage.music.octave);
		const lane = w / notes.length;
		const sounding = stage.music.gate || stage.music.arp;
		const mode = stage.music.mode;
		// In the numbers and letters modes the shape of the hand picks the column, not its place.
		const inLane = !!stage.hands.lead && (mode === 'gestures' || stage.music.gate);
		if (inLane) {
			const x = stage.music.lane * lane;
			const band = g.createLinearGradient(0, 0, 0, h);
			band.addColorStop(0, `rgba(${ink},0)`);
			band.addColorStop(1, `rgba(${ink},${sounding ? 0.22 : 0.1})`);
			g.fillStyle = band;
			g.fillRect(x, 0, lane, h);
		}
		g.lineWidth = ratio;
		g.strokeStyle = `rgba(${ink},0.1)`;
		g.beginPath();
		for (let i = 1; i < notes.length; i++) {
			g.moveTo(Math.round(i * lane) + 0.5, h * 0.55);
			g.lineTo(Math.round(i * lane) + 0.5, h);
		}
		g.stroke();
		g.font = `600 ${Math.round(11 * ratio)}px ui-sans-serif, system-ui, sans-serif`;
		g.textAlign = 'center';
		g.textBaseline = 'bottom';
		const roomy = lane > 34 * ratio;
		notes.forEach((midi, i) => {
			const name = midiName(midi);
			const here = inLane && i === stage.music.lane;
			const root = (midi - notes[0]) % 12 === 0;
			g.fillStyle = `rgba(${ink},${here ? 1 : root ? 0.8 : 0.5})`;
			g.fillText(roomy ? name : name.replace(/-?\d+$/, ''), (i + 0.5) * lane, h - 5 * ratio);
		});

		// The loop: a bar across the top that fills while it records.
		if (stage.loop === 'recording' || stage.loop === 'armed') {
			g.fillStyle = dark ? 'rgba(255,90,90,0.9)' : 'rgba(179,38,30,0.9)';
			g.fillRect(0, 0, w * (stage.loop === 'armed' ? 0.01 : stage.loopProgress), 4 * ratio);
		}

		// Without a camera, a press on the field picks a number or a letter by its place across.
		let top = 10 * ratio;
		if (stage.rings && mode !== 'gestures') {
			const keys =
				mode === 'numbers'
					? Array.from({ length: 10 }, (_, i) => String(i + 1))
					: [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
			const now = mode === 'numbers' ? String(stage.music.number ?? '') : stage.music.letter;
			g.textBaseline = 'top';
			keys.forEach((key, i) => {
				g.fillStyle = `rgba(${ink},${key === now ? 1 : 0.45})`;
				g.fillText(key, ((i + 0.5) * w) / keys.length, top);
			});
			top += 20 * ratio;
		}
		// The word spelled so far.
		if (mode === 'letters') {
			const word = stage.music.word.replace(/ /g, '_');
			g.font = `700 ${Math.round(Math.min(34, w / ratio / 11) * ratio)}px ui-monospace, monospace`;
			g.textBaseline = 'top';
			g.fillStyle = `rgba(${ink},${word ? 0.95 : 0.4})`;
			g.fillText(word || 'spell a word', w / 2, top);
		}
		// What the reader makes of each hand, under the hand.
		if (stage.skeletons.length > 0) {
			const both = !!stage.hands.lead && !!stage.hands.support;
			g.font = `700 ${Math.round(17 * ratio)}px ui-sans-serif, system-ui, sans-serif`;
			g.textBaseline = 'middle';
			for (const hand of [stage.hands.lead, stage.hands.support]) {
				if (!hand || (mode === 'letters' && hand !== stage.hands.lead)) continue;
				const label = reading(hand, mode, both);
				if (!label) continue;
				g.fillStyle = `rgba(${ink},0.9)`;
				g.fillText(label, px(hand), Math.min(py({ x: 0, y: hand.y - 0.36 }), h - 30 * ratio));
			}
		}

		// The hands: faint bones under the particles that draw them.
		g.lineCap = 'round';
		g.lineWidth = 1.5 * ratio;
		g.strokeStyle = `rgba(${ink},0.28)`;
		for (const hand of stage.skeletons) {
			g.beginPath();
			for (const [a, b] of BONES) {
				g.moveTo(px(hand[a]), py(hand[a]));
				g.lineTo(px(hand[b]), py(hand[b]));
			}
			g.stroke();
		}
		if (stage.rings) {
			for (const hand of [stage.hands.lead, stage.hands.support]) {
				if (!hand) continue;
				const on = hand.gesture !== 'None';
				g.strokeStyle = `rgba(${ink},${on ? 0.9 : 0.45})`;
				g.lineWidth = (on ? 2.5 : 1.5) * ratio;
				g.beginPath();
				g.arc(px(hand), py(hand), (on ? 16 : 11) * ratio, 0, Math.PI * 2);
				g.stroke();
			}
		}
	}

	function onKeyDown(e: KeyboardEvent) {
		if (playMode !== 'pointer' || e.ctrlKey || e.metaKey || e.altKey) return;
		if (virtual.keyDown(e.code, e.repeat)) e.preventDefault();
	}
	function onKeyUp(e: KeyboardEvent) {
		virtual.keyUp(e.code);
	}

	onMount(() => {
		let disposed = false;
		let raf = 0;
		let cleanup = () => {};

		(async () => {
			if (!('gpu' in navigator) || !navigator.gpu) {
				state = 'unsupported';
				return;
			}
			try {
				const mod = await import('$lib/typegpu/particleField');
				const f = await mod.createParticleField(canvas);
				if (disposed) {
					f.destroy();
					return;
				}
				field = f;
				count = f.count;
				adapter = f.adapter;
				wgsl = f.wgsl;
				state = 'running';
				canRecord = (await import('$lib/typegpu/recorder')).canRecordClips();

				const root = document.documentElement;
				const isDark = () => root.getAttribute('data-theme') === 'dark';
				const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
				const auto = new AutoQuality(DEFAULT_COUNT);

				// The pointer pulls the particles; with the instrument on, it also plays.
				let hovering = false;
				let px = 0;
				let py = 0;
				const at = (e: PointerEvent) => {
					const r = canvas.getBoundingClientRect();
					return {
						x: ((e.clientX - r.left) / r.width) * 2 - 1,
						y: -(((e.clientY - r.top) / r.height) * 2 - 1)
					};
				};
				const onDown = (e: PointerEvent) => {
					if (playMode !== 'pointer') return;
					const p = at(e);
					virtual.pointerDown(e.pointerId, p.x, p.y);
					canvas.setPointerCapture?.(e.pointerId);
					e.preventDefault();
					frameEl?.focus({ preventScroll: true });
				};
				const onMove = (e: PointerEvent) => {
					const p = at(e);
					px = p.x;
					py = p.y;
					hovering = true;
					if (playMode !== 'pointer') return;
					virtual.pointerMove(e.pointerId, p.x, p.y);
					if (e.pointerType === 'mouse') virtual.hover(p.x, p.y);
				};
				const onUp = (e: PointerEvent) => virtual.pointerUp(e.pointerId);
				const onLeave = (e: PointerEvent) => {
					hovering = false;
					if (e.pointerType === 'mouse') virtual.leave();
				};
				const onBlur = () => virtual.reset();
				canvas.addEventListener('pointerdown', onDown);
				canvas.addEventListener('pointermove', onMove);
				canvas.addEventListener('pointerup', onUp);
				canvas.addEventListener('pointercancel', onUp);
				canvas.addEventListener('pointerleave', onLeave);
				frameEl.addEventListener('blur', onBlur);

				let visible = true;
				const io = new IntersectionObserver(([e]) => (visible = e.isIntersecting));
				io.observe(canvas);

				let spectrum = new Uint8Array(0);
				let last = performance.now();
				let smoothed = 60;
				let shown = 0;
				let metered = 0;
				let camAt = 0;
				let orbit = 0;
				let hudAt = 0;
				let hands: Hands = { lead: null, support: null };
				let skeletons: Point[][] = [];
				let loopWas: LoopState = 'off';
				let staged = false;
				const loop = (now: number) => {
					raf = requestAnimationFrame(loop);
					if (!visible || document.hidden) {
						last = now;
						return;
					}
					const dt = (now - last) / 1000;
					last = now;
					if (dt > 0) smoothed += (1 / dt - smoothed) * 0.05;
					if (now - shown > 500) {
						fps = Math.round(smoothed);
						shown = now;
					}
					const aspect = canvas.clientWidth / Math.max(canvas.clientHeight, 1);

					// As many particles as the GPU keeps smooth, unless the visitor chose a number.
					f.setCount(Number(quality) > 0 ? Number(quality) : auto.update(dt));
					if (f.count !== count) count = f.count;

					// The instrument: read the hands, play, and tell the particles.
					const inst = instrument;
					if (playMode !== '' && inst) {
						if (playMode === 'camera' && tracker && cameraSource) {
							const seen = tracker.detect(cameraSource.video, aspect);
							if (seen) {
								hands = stabilizer.update(seen.hands);
								// Left hand first, so a hand keeps its particles from frame to frame.
								skeletons = [...seen.landmarks].sort((a, b) => a[9].x - b[9].x);
							}
						} else if (playMode === 'pointer') {
							virtual.setLanes(melodySteps(performance_.scale));
							hands = virtual.hands(now / 1000);
							skeletons = [];
						}
						const { state: music, events } = performance_.update(hands, now / 1000);
						inst.apply(music);
						for (const e of events) {
							inst.trigger(e);
							if (e.type === 'combo') showToast(e.label.toUpperCase(), 'combo');
							else if (!QUIET.has(e.type) && e.label !== 'Space') showToast(e.label, 'action');
						}
						const looping = inst.loop;
						if (looping.state !== loopWas) {
							showToast(LOOP_TOAST[looping.state], 'action');
							loopWas = looping.state;
						}
						const drawn = skeletons.length > 0;
						const pulls: HandPull[] = [];
						for (const h of [hands.lead, hands.support]) {
							if (h)
								pulls.push({
									x: h.x,
									y: h.y,
									strength: (h.gesture === 'Closed_Fist' ? 0.5 : 1) * (drawn ? 0.6 : 1)
								});
						}
						f.setHands(pulls);
						f.setSkeletons(skeletons);
						f.setGlyph(music.glyph);
						f.setEffects({
							boost: music.boost,
							freeze: music.freeze,
							hueSpin: music.hueSpin,
							warp: music.warp,
							playing: music.active || music.drums || looping.state === 'playing'
						});
						drawStage(
							{
								skeletons,
								hands,
								music,
								loop: looping.state,
								loopProgress: looping.progress,
								rings: playMode === 'pointer'
							},
							isDark()
						);
						staged = true;
						if (now - hudAt > 100) {
							hud = { hands, music, loop: looping.state, loopProgress: looping.progress };
							hudAt = now;
						}
					} else if (staged) {
						staged = false;
						hands = { lead: null, support: null };
						skeletons = [];
						loopWas = 'off';
						f.setGlyph('');
						drawStage(null, isDark());
					}

					let level = 0;
					if (audioSource) {
						if (spectrum.length !== audioSource.binCount)
							spectrum = new Uint8Array(audioSource.binCount);
						const feats = analyzer.update(
							audioSource.spectrum(spectrum),
							audioSource.sampleRate,
							dt
						);
						level = feats.level;
						f.setAudio(feats);
						if (now - metered > 90) {
							meter = { bass: feats.bass, mid: feats.mid, treble: feats.treble };
							metered = now;
						}
					}

					if (cameraOn && cameraSource && now - camAt > 33) {
						camAt = now;
						const { cols, rows } = gridFor(aspect);
						const rgba = cameraSource.sample(cols, rows);
						if (rgba) {
							cameraField.update(rgba, cols, rows, 0.033);
							f.setCamera({ cols, rows, data: cameraField.data });
						}
					}

					orbit += Math.max(dt, 0) * (0.4 + level * 1.4);
					// While the pointer plays, it is already a hand: no second pull from the target.
					if (hovering && playMode !== 'pointer') f.setTarget(px, py);
					else f.setTarget(Math.cos(orbit) * 0.55, Math.sin(orbit * 1.375) * 0.45);
					f.setDark(isDark());
					f.frame(reduced ? dt * 0.3 : dt);
				};
				raf = requestAnimationFrame(loop);

				cleanup = () => {
					cancelAnimationFrame(raf);
					io.disconnect();
					canvas.removeEventListener('pointerdown', onDown);
					canvas.removeEventListener('pointermove', onMove);
					canvas.removeEventListener('pointerup', onUp);
					canvas.removeEventListener('pointercancel', onUp);
					canvas.removeEventListener('pointerleave', onLeave);
					frameEl?.removeEventListener('blur', onBlur);
					window.clearTimeout(toastTimer);
					window.clearInterval(clipTimer);
					stopClip();
					stopAudio();
					cameraOn = false;
					cameraField.reset();
					releaseCamera();
					f.destroy();
				};
			} catch (err) {
				console.error('TypeGPU failed to start', err);
				state = 'failed';
			}
		})();

		return () => {
			disposed = true;
			cleanup();
		};
	});

	const clock = (s: number) => `0:${String(s).padStart(2, '0')}`;
	const countLabel = (n: number) => (n >= 1_000_000 ? '1 million' : `${n / 1000},000`);
</script>

<SEO
	title="TypeGPU"
	description="Up to a million particles on the GPU, written in TypeScript with TypeGPU. Play them as an instrument with your hands in front of the webcam, or with touch, a mouse or the keyboard. It reads finger numbers and the ASL alphabet, and the particles write them. They also dance to the microphone."
	path="/typegpu"
/>

<div class="px-6 sm:px-8 py-2 bg-background text-foreground min-h-screen overflow-x-hidden">
	<div class="px-2 sm:p-9 flex-1">
		<div class="mx-auto max-w-5xl">
			<h1 class="text-3xl sm:text-4xl lg:text-5xl font-bold heading-title">TypeGPU</h1>
			<p class="text-lg intro">
				<a class="text-accent-link" href="https://docs.swmansion.com/TypeGPU/">TypeGPU</a> lets you write
				WebGPU shaders in TypeScript. This page runs from 50,000 to a million particles on your GPU, as
				many as it keeps smooth. A compute shader moves them and render shaders draw them, add the glow
				and fold the kaleidoscope, and all of them are TypeScript functions that TypeGPU turns into WGSL.
			</p>
			<p class="text-lg intro">
				It is also an instrument. Play it with your hands in front of the webcam: your gestures make
				the music, and the particles draw your hands and move to the sound. No camera? Play it with
				touch, a mouse or the keyboard. It also reads the numbers you show on your fingers and the
				ASL alphabet: count to ten or spell a word, and the particles write it. Or turn on the
				microphone and let the particles dance to your own music.
			</p>
			<p class="privacy">
				The microphone, the camera and the hand tracking all run in this tab only. Nothing is sent
				anywhere, and they stay off until you press a button. "Record a clip" saves a video to your
				device: the particles as you see them and the page's own music, never the camera picture or
				the microphone.
			</p>
		</div>

		<div class="mx-auto max-w-5xl py-6">
			<!-- The field takes the keyboard while the instrument is played with keys. -->
			<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
			<div
				class="frame"
				class:playing={pointerOn}
				bind:this={frameEl}
				tabindex={pointerOn ? 0 : -1}
				role={pointerOn ? 'application' : undefined}
				aria-label="Particle field{pointerOn
					? '. The instrument is on: the keys listed under Without a camera play it.'
					: ''}"
				on:keydown={onKeyDown}
				on:keyup={onKeyUp}
			>
				<canvas bind:this={canvas} class:hidden={state !== 'running'} aria-hidden="true"></canvas>
				<canvas bind:this={overlay} class="overlay" aria-hidden="true"></canvas>
				{#if toast}
					{#key toastKey}
						<p class="toast" class:combo={toastKind === 'combo'} role="status">{toast}</p>
					{/key}
				{/if}
				{#if clip}
					<p class="rec" role="status">
						<span class="dot" aria-hidden="true"></span> REC {clock(clipSeconds)}
					</p>
				{/if}
				{#if playMode !== '' && hud.music}
					<div class="stage-hud" aria-live="off">
						<span class="note">
							{hud.music.mode === 'gestures'
								? hud.hands.lead
									? midiName(hud.music.note)
									: '—'
								: hud.music.gate
									? midiName(hud.music.note)
									: '—'}
						</span>
						<span class="what">{what(hud.hands, hud.music, handsOn)}</span>
						<span class="chips">
							{#if handsOn && hud.hands.lead?.shape}
								<span title="What the hand-shape reader sees on your lead hand">
									reads {hud.hands.lead.shape.letter ?? '–'} · {hud.hands.lead.shape.number}
								</span>
							{/if}
							{#if hud.music.drive}<span class="lit">drive</span>{/if}
							{#if hud.music.swing}<span class="lit">swing</span>{/if}
							<span>{hud.music.scaleName}</span>
							<span>{hud.music.chordName}</span>
							<span>{hud.music.bpm} bpm</span>
							{#if hud.music.octave !== 0}
								<span>octave {hud.music.octave > 0 ? '+' : ''}{hud.music.octave}</span>
							{/if}
							{#if hud.music.drums}<span class="lit">drums</span>{/if}
							{#if hud.loop === 'playing'}<span class="lit">loop</span>{/if}
							{#if hud.loop === 'armed'}<span class="hot">loop ready</span>{/if}
							{#if hud.loop === 'recording'}
								<span class="hot">loop rec {Math.round(hud.loopProgress * 100)}%</span>
							{/if}
							{#if hud.hands.support}
								<span>volume {Math.round(hud.music.volume * 100)}%</span>
							{/if}
						</span>
					</div>
				{/if}
				{#if state === 'loading'}
					<p class="notice">Starting the GPU…</p>
				{:else if state === 'unsupported'}
					<p class="notice">
						This browser does not have WebGPU. Recent Chrome, Edge and Safari do. Firefox has it on
						some systems.
					</p>
				{:else if state === 'failed'}
					<p class="notice">
						WebGPU is there, but the particle field could not start. The console has the error.
					</p>
				{/if}
			</div>

			{#if state === 'running'}
				<div class="sources" role="group" aria-label="Instrument, sound and camera">
					<button
						type="button"
						class="source primary"
						class:on={handsOn}
						aria-pressed={handsOn}
						disabled={busy !== ''}
						on:click={toggleHands}
					>
						{busy === 'hands'
							? 'Loading hand tracking…'
							: handsOn
								? 'Hands on: stop'
								: 'Play with your hands'}
					</button>
					<button
						type="button"
						class="source primary"
						class:on={pointerOn}
						aria-pressed={pointerOn}
						disabled={busy !== ''}
						on:click={togglePointer}
					>
						{pointerOn ? 'Touch and keys on: stop' : 'Play with touch or keys'}
					</button>
					<button
						type="button"
						class="source"
						class:on={audioKind === 'mic'}
						aria-pressed={audioKind === 'mic'}
						disabled={busy !== ''}
						on:click={() => toggleAudio('mic')}
					>
						{busy === 'mic'
							? 'Waiting for permission…'
							: audioKind === 'mic'
								? 'Microphone on'
								: 'Use microphone'}
					</button>
					<button
						type="button"
						class="source"
						class:on={cameraOn}
						aria-pressed={cameraOn}
						disabled={busy !== ''}
						on:click={toggleCamera}
					>
						{busy === 'camera' ? 'Waiting for permission…' : cameraOn ? 'Camera on' : 'Use camera'}
					</button>
					<button
						type="button"
						class="source"
						class:on={audioKind === 'demo'}
						aria-pressed={audioKind === 'demo'}
						disabled={busy !== ''}
						on:click={() => toggleAudio('demo')}
					>
						{audioKind === 'demo' ? 'Stop the demo beat' : 'Play a demo beat'}
					</button>
					{#if canRecord}
						<button
							type="button"
							class="source"
							class:recording={!!clip}
							aria-pressed={!!clip}
							on:click={toggleClip}
						>
							{clip ? `Stop and save (${clock(clipSeconds)})` : 'Record a clip'}
						</button>
					{/if}
					<button type="button" class="source" on:click={goFullscreen}>Fullscreen</button>
					{#if audioKind}
						<div class="meters" aria-hidden="true" title="Bass, mid, treble">
							<span style="--v:{meter.bass}"></span>
							<span style="--v:{meter.mid}"></span>
							<span style="--v:{meter.treble}"></span>
						</div>
					{/if}
				</div>
				<div class="modes" role="group" aria-label="What your hands mean">
					<span class="modes-label">Your hands speak in</span>
					{#each MODES as m}
						<button
							type="button"
							class="mode"
							class:on={handMode === m.id}
							aria-pressed={handMode === m.id}
							on:click={() => chooseMode(m.id)}
						>
							{m.label}
						</button>
					{/each}
					<p class="modes-hint">{MODES.find((m) => m.id === handMode)?.hint}</p>
				</div>
				<p class="message" role="status" aria-live="polite">{message}</p>

				<details class="guide" open={playMode === ''}>
					<summary>How to play: gestures, numbers, letters, keys and combos</summary>
					<div class="guide-grid">
						<div>
							<h3>Lead hand (right side, or your only hand)</h3>
							<ul>
								<li><b>Move left and right</b>: pitch, snapped to the scale</li>
								<li><b>Move up and down</b>: brightness</li>
								<li><b>Open palm</b>: play the melody</li>
								<li><b>Fist</b>: silence</li>
								<li><b>Point up</b>: arpeggiate the chord</li>
								<li><b>Pinch</b> (thumb to index, other fingers open): pluck one note</li>
								<li><b>Victory</b>: next chord</li>
								<li><b>Thumb up / down</b>: octave up / down</li>
								<li><b>I love you</b> (thumb, index and pinky out): drums on or off</li>
								<li><b>Horns</b> (index and pinky out, thumb in): drive on or off</li>
								<li><b>Shaka</b> (thumb and pinky out): swing on or off</li>
							</ul>
						</div>
						<div>
							<h3>Support hand (left side)</h3>
							<ul>
								<li><b>Height</b>: volume</li>
								<li><b>Left and right</b>: echo</li>
								<li>
									<b>Point up</b>: record a loop. It starts on the next bar and takes two bars of
									what the lead plays. Point again to clear it
								</li>
								<li><b>Pinch</b>: clap</li>
								<li><b>Victory</b>: next scale</li>
								<li><b>Thumb up / down</b>: faster / slower</li>
								<li><b>I love you</b>: drums on or off</li>
							</ul>
						</div>
						<div>
							<h3>Combos</h3>
							<ul>
								<li><b>Drop</b>: lead fist, then open palm</li>
								<li><b>Rise</b>: lead thumb up twice, quickly</li>
								<li>
									<b>Prism</b>: point, then victory, then open palm, within three seconds. The
									colours spin and the picture turns into a kaleidoscope
								</li>
								<li><b>Hype</b>: I love you with both hands</li>
								<li>
									<b>Freeze</b>: both fists. The sound loops in the echo and the particles hold
									still
								</li>
								<li><b>Swell</b>: both palms open. Pull your hands apart to open up the room</li>
								<li>
									<b>Warp</b>: the Vulcan salute, with either hand. The flow runs wild for three
									seconds
								</li>
							</ul>
						</div>
						<div>
							<h3>Numbers</h3>
							<ul>
								<li>Choose <b>Numbers</b> above. The gestures rest while it is on</li>
								<li>
									<b>Hold up fingers</b>, thumb included, on one hand or both: 1 to 10. Each number
									plays that step of the scale, and the particles write it
								</li>
								<li><b>No fingers</b>: silence</li>
								<li>
									<b>One hand, 6 to 9</b>, the ASL way: with three fingers up, touch your thumb to
									the little finger (6), the ring finger (7), the middle finger (8) or the index
									finger (9)
								</li>
								<li>The lead hand's height is still the brightness</li>
								<li>Keys: <kbd>1</kbd> to <kbd>9</kbd>, and <kbd>0</kbd> for ten</li>
							</ul>
						</div>
						<div>
							<h3>Letters (the ASL alphabet)</h3>
							<ul>
								<li>
									Choose <b>Letters (ASL)</b> above, and spell with your lead hand. Wikipedia has
									<a
										class="text-accent-link"
										href="https://en.wikipedia.org/wiki/American_manual_alphabet"
										target="_blank"
										rel="noopener noreferrer">a chart of the alphabet</a
									>
								</li>
								<li>
									<b>Hold a letter</b> for a moment. It plays its own note, joins the word at the top,
									and the particles write it
								</li>
								<li>
									<b>J and Z</b> are movements: draw them with the little finger and the index finger
								</li>
								<li><b>Open hand</b>, all five fingers: a space</li>
								<li><b>For a double letter</b>, relax your hand for a moment between the two</li>
								<li>
									<b>Support hand</b>: a fist clears the word. Its other gestures work as before
								</li>
								<li>
									Keys: type the letters. <kbd>Space</kbd>: space · <kbd>Backspace</kbd>: clear
								</li>
							</ul>
						</div>
						<div>
							<h3>Without a camera</h3>
							<ul>
								<li><b>Press and drag</b> on the field: play. Across is pitch, up is brighter</li>
								<li><b>Second finger</b> (touch): the support hand</li>
								<li><kbd>Z</kbd> hold: play · <kbd>A</kbd> hold: arpeggio</li>
								<li><kbd>←</kbd> <kbd>→</kbd>: one note down or up</li>
								<li>
									<kbd>↑</kbd> <kbd>↓</kbd>: octave · <kbd>X</kbd>: pluck · <kbd>V</kbd>: clap
								</li>
								<li><kbd>C</kbd>: chord · <kbd>S</kbd>: scale · <kbd>D</kbd>: drums</li>
								<li><kbd>[</kbd> <kbd>]</kbd>: tempo · <kbd>L</kbd>: loop</li>
								<li>
									<kbd>Space</kbd>: Drop · <kbd>P</kbd>: Prism · <kbd>H</kbd>: Hype ·
									<kbd>F</kbd> hold: Freeze
								</li>
							</ul>
						</div>
					</div>
				</details>

				<p class="stats" aria-live="off">
					{count.toLocaleString()} particles · {fps} fps{adapter ? ` · ${adapter}` : ''}
				</p>

				<div class="controls">
					<label>
						<span>Particles</span>
						<select bind:value={quality}>
							<option value={0}>Auto</option>
							{#each TIERS as tier}
								<option value={tier}>{countLabel(tier)}</option>
							{/each}
						</select>
					</label>
					<label>
						<span>Pull <output>{pull.toFixed(2)}</output></span>
						<input type="range" min="0" max="2" step="0.01" bind:value={pull} />
					</label>
					<label>
						<span>Swirl <output>{swirl.toFixed(2)}</output></span>
						<input type="range" min="0" max="2" step="0.01" bind:value={swirl} />
					</label>
					<label>
						<span>Turbulence <output>{turbulence.toFixed(2)}</output></span>
						<input type="range" min="0" max="2" step="0.01" bind:value={turbulence} />
					</label>
					<label>
						<span>Particle size <output>{size.toFixed(3)}</output></span>
						<input type="range" min="0.004" max="0.03" step="0.001" bind:value={size} />
					</label>
					<label>
						<span>Trails <output>{trail === 0 ? 'off' : trail.toFixed(2) + ' s'}</output></span>
						<input type="range" min="0" max="1.5" step="0.05" bind:value={trail} />
					</label>
					<label>
						<span>Glow <output>{glow === 0 ? 'off' : glow.toFixed(2)}</output></span>
						<input type="range" min="0" max="1.5" step="0.05" bind:value={glow} />
					</label>
					<label>
						<span>Mirrors</span>
						<select bind:value={mirrors}>
							<option value={0}>Off</option>
							{#each [3, 4, 6, 8, 12] as n}
								<option value={n}>{n}</option>
							{/each}
						</select>
					</label>
					<label>
						<span>Sound reaction <output>{reactivity.toFixed(2)}</output></span>
						<input type="range" min="0" max="2" step="0.01" bind:value={reactivity} />
					</label>
					<button
						type="button"
						class="internal-button px-3 py-2 text-sm"
						on:click={() => field?.reset()}
					>
						Reset
					</button>
				</div>
			{/if}

			{#if wgsl}
				<details class="wgsl">
					<summary>The WGSL TypeGPU generated for the update pass</summary>
					<pre><code>{wgsl}</code></pre>
				</details>
			{/if}
		</div>
	</div>

	<SocialLinks />
</div>

<style>
	.heading-title {
		margin: 2rem 0 1rem;
	}
	.intro {
		max-width: 46rem;
		line-height: 1.6;
		color: hsla(var(--foreground), 0.9);
	}
	.privacy {
		max-width: 46rem;
		margin-top: 0.5rem;
		font-size: 0.9rem;
		color: hsla(var(--foreground), 0.85);
	}
	.sources {
		margin-top: 1rem;
		display: flex;
		flex-wrap: wrap;
		gap: 0.6rem;
		align-items: center;
	}
	.source {
		padding: 0.5rem 0.9rem;
		border-radius: 999px;
		font-size: 0.9rem;
		font-weight: 600;
		cursor: pointer;
		color: hsl(var(--foreground));
		background: hsla(var(--foreground), 0.06);
		border: 1px solid hsla(var(--foreground), 0.25);
	}
	.source:hover:not(:disabled) {
		background: hsla(var(--foreground), 0.12);
	}
	.source:focus-visible {
		outline: 2px solid var(--color-primary);
		outline-offset: 2px;
	}
	.source:disabled {
		cursor: progress;
		opacity: 0.7;
	}
	.source.primary {
		border-width: 2px;
		border-color: var(--color-primary);
	}
	.overlay {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		pointer-events: none;
	}
	.toast {
		position: absolute;
		left: 50%;
		top: 12%;
		transform: translateX(-50%);
		margin: 0;
		padding: 0.35rem 0.9rem;
		border-radius: 999px;
		font-weight: 700;
		letter-spacing: 0.04em;
		pointer-events: none;
		color: #fff;
		background: rgba(10, 10, 30, 0.72);
		animation: toast-in 0.25s ease-out;
	}
	.toast.combo {
		top: 8%;
		font-size: clamp(1.6rem, 5vw, 3rem);
		padding: 0.3rem 1.4rem;
		background: linear-gradient(90deg, #7b2ff7, #f107a3);
		animation: toast-pop 0.4s cubic-bezier(0.2, 1.6, 0.4, 1);
	}
	@keyframes toast-in {
		from {
			opacity: 0;
			transform: translateX(-50%) translateY(-6px);
		}
	}
	@keyframes toast-pop {
		from {
			opacity: 0;
			transform: translateX(-50%) scale(0.6);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.toast,
		.toast.combo {
			animation: none;
		}
	}
	.frame:focus-visible {
		outline: 2px solid var(--color-primary);
		outline-offset: 2px;
	}
	.frame.playing canvas {
		touch-action: none;
		cursor: crosshair;
	}
	.stage-hud {
		position: absolute;
		left: 0.6rem;
		right: 0.6rem;
		bottom: 1.7rem;
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 0.3rem 0.7rem;
		pointer-events: none;
		font-variant-numeric: tabular-nums;
		color: hsl(var(--foreground));
	}
	.stage-hud .note {
		min-width: 3.2ch;
		font-size: clamp(1.5rem, 4vw, 2.4rem);
		font-weight: 800;
		line-height: 1;
		text-shadow: 0 0 12px hsl(var(--background));
	}
	.stage-hud .what {
		font-size: 0.95rem;
		font-weight: 600;
		text-shadow: 0 0 8px hsl(var(--background));
	}
	.stage-hud .chips {
		display: flex;
		flex-wrap: wrap;
		gap: 0.3rem;
		margin-left: auto;
	}
	.stage-hud .chips span {
		padding: 0.1rem 0.55rem;
		border-radius: 999px;
		font-size: 0.8rem;
		font-weight: 600;
		background: hsla(var(--background), 0.72);
		border: 1px solid hsla(var(--foreground), 0.2);
	}
	.stage-hud .chips .lit {
		background: hsl(var(--foreground));
		color: hsl(var(--background));
	}
	.stage-hud .chips .hot,
	.rec {
		background: #b3261e;
		border-color: #b3261e;
		color: #fff;
	}
	.rec {
		position: absolute;
		top: 0.6rem;
		right: 0.6rem;
		margin: 0;
		display: flex;
		align-items: center;
		gap: 0.4rem;
		padding: 0.15rem 0.6rem;
		border-radius: 999px;
		font-size: 0.8rem;
		font-weight: 700;
		font-variant-numeric: tabular-nums;
		pointer-events: none;
	}
	.rec .dot {
		width: 0.55rem;
		height: 0.55rem;
		border-radius: 50%;
		background: #fff;
		animation: blink 1s steps(2, start) infinite;
	}
	@keyframes blink {
		to {
			visibility: hidden;
		}
	}
	.source.recording {
		background: #b3261e;
		border-color: #b3261e;
		color: #fff;
	}
	kbd {
		display: inline-block;
		min-width: 1.5em;
		padding: 0 0.35em;
		border-radius: 0.3em;
		text-align: center;
		font: inherit;
		font-size: 0.85em;
		font-weight: 600;
		background: hsla(var(--foreground), 0.08);
		border: 1px solid hsla(var(--foreground), 0.3);
	}
	.controls select {
		padding: 0.3rem 0.5rem;
		border-radius: 0.4rem;
		font: inherit;
		color: hsl(var(--foreground));
		background: hsl(var(--background));
		border: 1px solid hsla(var(--foreground), 0.3);
	}
	@media (prefers-reduced-motion: reduce) {
		.rec .dot {
			animation: none;
		}
	}
	.guide {
		margin-top: 1rem;
	}
	.guide summary {
		cursor: pointer;
		font-weight: 600;
	}
	.guide-grid {
		margin-top: 0.75rem;
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(17rem, 1fr));
		gap: 1rem 2rem;
		font-size: 0.92rem;
		line-height: 1.5;
	}
	.guide h3 {
		font-size: 1rem;
		line-height: 1.4;
		font-weight: 700;
		margin-bottom: 0.25rem;
	}
	.guide li {
		margin: 0.15rem 0;
	}
	.source.on {
		background: hsl(var(--foreground));
		border-color: hsl(var(--foreground));
		color: hsl(var(--background));
	}
	.meters {
		display: flex;
		align-items: end;
		gap: 3px;
		height: 1.6rem;
		margin-left: 0.4rem;
	}
	.meters span {
		width: 6px;
		height: calc(12% + var(--v) * 88%);
		border-radius: 2px;
		background: var(--color-primary);
	}
	.modes {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem;
		margin-top: 0.9rem;
	}
	.modes-label {
		font-size: 0.9rem;
		opacity: 0.8;
		margin-right: 0.25rem;
	}
	.mode {
		padding: 0.35rem 0.85rem;
		border-radius: 999px;
		font-size: 0.9rem;
		font-weight: 600;
		cursor: pointer;
		color: hsl(var(--foreground));
		background: hsla(var(--foreground), 0.06);
		border: 1px solid hsla(var(--foreground), 0.25);
	}
	.mode:hover {
		background: hsla(var(--foreground), 0.12);
	}
	.mode.on {
		color: hsl(var(--background));
		background: hsl(var(--foreground));
	}
	.mode:focus-visible {
		outline: 2px solid var(--color-primary);
		outline-offset: 2px;
	}
	.modes-hint {
		flex-basis: 100%;
		font-size: 0.875rem;
		opacity: 0.8;
		margin: 0;
	}
	.message {
		min-height: 1.4rem;
		margin-top: 0.5rem;
		font-size: 0.9rem;
		color: hsla(var(--foreground), 0.9);
	}
	.frame:fullscreen {
		height: 100vh;
		border-radius: 0;
		border: 0;
	}
	@media (prefers-reduced-motion: reduce) {
		.meters span {
			transition: none;
		}
	}
	.text-accent-link {
		color: var(--color-primary);
		text-decoration: underline;
	}
	.frame {
		position: relative;
		width: 100%;
		height: min(70vh, 560px);
		min-height: 320px;
		border-radius: 0.75rem;
		overflow: hidden;
		background: hsla(var(--foreground), 0.05);
		border: 1px solid hsla(var(--foreground), 0.12);
	}
	canvas {
		display: block;
		width: 100%;
		height: 100%;
		touch-action: pan-y;
	}
	.hidden {
		display: none;
	}
	.notice {
		position: absolute;
		inset: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		padding: 1rem;
		text-align: center;
		color: hsla(var(--foreground), 0.9);
	}
	.stats {
		margin-top: 0.75rem;
		font-size: 0.9rem;
		color: hsla(var(--foreground), 0.85);
	}
	.controls {
		margin-top: 1rem;
		display: flex;
		flex-wrap: wrap;
		gap: 1rem 2rem;
		align-items: end;
	}
	.controls label {
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
		min-width: 10rem;
		font-size: 0.9rem;
	}
	.controls output {
		font-variant-numeric: tabular-nums;
		margin-left: 0.4rem;
		color: hsla(var(--foreground), 0.85);
	}
	.wgsl {
		margin-top: 1.5rem;
	}
	.wgsl summary {
		cursor: pointer;
		font-weight: 600;
	}
	.wgsl pre {
		margin-top: 0.75rem;
		padding: 1rem;
		overflow-x: auto;
		max-height: 28rem;
		border-radius: 0.5rem;
		font-size: 0.8rem;
		line-height: 1.5;
		background: hsla(var(--foreground), 0.07);
		border: 1px solid hsla(var(--foreground), 0.12);
	}
</style>
