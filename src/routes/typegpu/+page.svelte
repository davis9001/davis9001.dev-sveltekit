<script lang="ts">
	import { onMount } from 'svelte';
	import { base } from '$app/paths';
	import SocialLinks from '$lib/components/SocialLinks.svelte';
	import SEO from '$lib/components/SEO.svelte';
	import type { GlyphMark, ParticleField, HandPull } from '$lib/typegpu/particleField';
	import type { AudioSource, CameraSource } from '$lib/typegpu/media';
	import type { Instrument } from '$lib/typegpu/instrument';
	import type { HandTracker, Point } from '$lib/typegpu/handTracker';
	import type { ClipRecorder } from '$lib/typegpu/recorder';
	import { describeMediaError } from '$lib/typegpu/mediaErrors';
	import { AudioAnalyzer } from '$lib/typegpu/audioAnalysis';
	import { CameraField, gridFor } from '$lib/typegpu/cameraField';
	import { HandStabilizer, type Hands, type Role } from '$lib/typegpu/gestures';
	import { VirtualHands } from '$lib/typegpu/virtualHands';
	import { DIALS, DIAL_LABEL } from '$lib/typegpu/conductor';
	import { AutoQuality, DEFAULT_COUNT, TIERS } from '$lib/typegpu/quality';
	import { parseRgb } from '$lib/typegpu/color';
	import {
		Performance,
		laneNotes,
		melodySteps,
		midiName,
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
	type Busy = '' | 'mic' | 'demo' | 'camera' | 'play';
	let audioKind: '' | 'mic' | 'demo' | 'hands' = '';
	let cameraOn = false;
	/** The instrument is on. Touch, the mouse and the keys play it from the first moment. */
	let playing = false;
	/** The camera reads the hands: it comes in a moment after the instrument, if there is one. */
	let tracking: 'off' | 'starting' | 'on' | 'none' = 'off';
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
	let hud: { hands: Hands; music: PerformanceState | null } = {
		hands: { lead: null, support: null },
		music: null
	};
	/** The second hand, then the first: the order they are in on the screen when they come in together. */
	const ROLES: readonly Role[] = ['support', 'lead'];
	/** What one hand does now, in a word or two: the label beside the hand and in the corner. */
	function doing(role: Role, h: Hands, m: PerformanceState): string {
		const voice = m.voices[role];
		if (!h[role]) return '';
		if (voice.gate) return midiName(voice.note);
		if (voice.arp) return `${midiName(voice.note)} ${'♪'.repeat(voice.arp)}`;
		return 'rest';
	}
	/** One line that says what to try next. It changes as the visitor finds things. */
	function coach(h: Hands, m: PerformanceState, camera: boolean): string {
		const seen = (h.lead ? 1 : 0) + (h.support ? 1 : 0);
		const total = m.total ?? 0;
		if (seen === 0) return camera ? 'Show a hand' : 'Press and drag, or type';
		if (m.freeze) return 'Open both hands for the drop';
		if (m.grabbed.length) return 'Raise or lower your hand';
		if (total === 0) return camera ? 'Open your hand' : 'Press to sing';
		if (seen === 1)
			return total < 4 ? 'More fingers, more music' : camera ? 'Bring in your other hand' : '';
		if (total < 10) return 'All ten fingers: the full band';
		return camera ? 'Pinch and hold to conduct' : 'Hold Shift to conduct';
	}

	let toast = '';
	let toastTimer = 0;
	let toastKey = 0;

	// Recording a clip.
	let canRecord = false;
	let clip: ClipRecorder | null = null;
	let clipSeconds = 0;
	let clipTimer = 0;
	const CLIP_MAX_SECONDS = 30;

	// With the camera or the instrument on, the particles follow you more than the wandering target.
	$: calm = cameraOn || playing;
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

	function showToast(text: string) {
		toast = text;
		toastKey++;
		window.clearTimeout(toastTimer);
		toastTimer = window.setTimeout(() => (toast = ''), 1600);
	}

	function stopPlaying() {
		session++;
		tracker?.close();
		tracker = null;
		playing = false;
		tracking = 'off';
		stabilizer.reset();
		virtual.reset();
		hud = { hands: { lead: null, support: null }, music: null };
		field?.setHands([]);
		field?.setSkeletons([]);
		field?.setGlyphs([]);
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
		if (cameraOn || tracking === 'on' || tracking === 'starting') return;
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

	/** Counts the starts and stops, so a camera that arrives after a stop is not kept. */
	let session = 0;

	/** Starts the music at once, then brings the camera in for the hands if there is one. */
	async function togglePlay() {
		if (busy) return;
		message = '';
		const was = playing;
		stopAudio();
		if (was) return;
		busy = 'play';
		try {
			const inst = await loadInstrument();
			performance_ = new Performance();
			instrument = inst;
			audioSource = inst;
			audioKind = 'hands';
			playing = true;
			// The keys go to the field, so give it the keyboard.
			frameEl?.focus({ preventScroll: true });
		} catch (err) {
			console.error('The instrument failed to start', err);
			message = 'The sound could not start. The console has the error.';
			return;
		} finally {
			busy = '';
		}
		void startTracking(session);
	}

	async function startTracking(mine: number) {
		tracking = 'starting';
		try {
			await ensureCamera();
			const made = await import('$lib/typegpu/handTracker').then((m) => m.createHandTracker(base));
			if (mine !== session) {
				made.close();
				return;
			}
			tracker = made;
			tracking = 'on';
		} catch (err) {
			if (mine !== session) return;
			console.warn('No hand tracking', err);
			tracking = 'none';
			releaseCamera();
			message = 'No camera here, so play with touch, a mouse or the keyboard.';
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
		/** The landmarks of each hand the camera sees. */
		skeletons: Record<Role, Point[] | null>;
		hands: Hands;
		music: PerformanceState;
	}

	/** Each hand has its colour, on the stage and in the particles: warm for the first, cool for the second. */
	const HAND_RGB: Record<Role, { dark: string; light: string }> = {
		lead: { dark: '255,196,120', light: '166,72,0' },
		support: { dark: '130,210,255', light: '0,84,170' }
	};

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
		const { hands, music } = stage;
		const ink = dark ? '255,255,255' : '20,20,60';
		const paper = dark ? '8,8,20' : '255,255,255';
		const tint = (role: Role) => (dark ? HAND_RGB[role].dark : HAND_RGB[role].light);
		const px = (p: Point) => ((p.x + 1) / 2) * w;
		const py = (p: Point) => ((1 - p.y) / 2) * h;
		const sans = 'ui-sans-serif, system-ui, sans-serif';
		/** Text that stays readable over the particles. */
		const write = (text: string, x: number, y: number, colour: string) => {
			g.lineJoin = 'round';
			g.lineWidth = 4 * ratio;
			g.strokeStyle = `rgba(${paper},0.75)`;
			g.strokeText(text, x, y);
			g.fillStyle = colour;
			g.fillText(text, x, y);
		};

		// The note of each column. Each hand lights its own column in its own colour.
		const notes = laneNotes(performance_.scale, 0);
		const lane = w / notes.length;
		const lit = new Set<number>();
		for (const role of ROLES) {
			const voice = music.voices[role];
			if (!voice.present) continue;
			const live = voice.gate || voice.arp > 0;
			lit.add(voice.lane);
			const band = g.createLinearGradient(0, h * 0.25, 0, h);
			band.addColorStop(0, `rgba(${tint(role)},0)`);
			band.addColorStop(1, `rgba(${tint(role)},${live ? 0.34 : 0.1})`);
			g.fillStyle = band;
			g.fillRect(voice.lane * lane, 0, lane, h);
		}
		g.font = `600 ${Math.round(11 * ratio)}px ${sans}`;
		g.textAlign = 'center';
		g.textBaseline = 'bottom';
		notes.forEach((midi, i) => {
			const root = (midi - notes[0]) % 12 === 0;
			g.fillStyle = `rgba(${ink},${lit.has(i) ? 1 : root ? 0.7 : 0.4})`;
			// Two hands play two octaves of the same columns, so the columns carry no octave number.
			g.fillText(midiName(midi).replace(/-?\d+$/, ''), (i + 0.5) * lane, h - 5 * ratio);
		});

		// What has been spelled or typed.
		if (music.word) {
			g.font = `700 ${Math.round(Math.min(34, w / ratio / 11) * ratio)}px ui-monospace, monospace`;
			g.textBaseline = 'top';
			write(music.word.replace(/ /g, '_'), w / 2, 12 * ratio, `rgba(${ink},0.95)`);
		}

		// The dials of the conductor, shown while a hand pinches. The one a hand holds is lit.
		if (hands.lead?.pinch || hands.support?.pinch || music.grabbed.length) {
			const col = w / DIALS.length;
			DIALS.forEach((dial, i) => {
				const on = music.grabbed.includes(dial);
				if (on) {
					const lit = g.createLinearGradient(0, 0, 0, h);
					lit.addColorStop(0, `rgba(${tint('lead')},0.3)`);
					lit.addColorStop(1, `rgba(${tint('lead')},0)`);
					g.fillStyle = lit;
					g.fillRect(i * col, 0, col, h);
				}
				g.textAlign = 'center';
				g.textBaseline = 'top';
				g.font = `700 ${Math.round(12 * ratio)}px ${sans}`;
				write(DIAL_LABEL[dial], (i + 0.5) * col, 50 * ratio, `rgba(${ink},${on ? 1 : 0.6})`);
				g.font = `600 ${Math.round(11 * ratio)}px ${sans}`;
				write(music.dials[dial], (i + 0.5) * col, 66 * ratio, `rgba(${ink},${on ? 1 : 0.5})`);
			});
		}

		// The thread between the two hands. Its length is the echo, and it says how full the band is.
		const { lead, support } = hands;
		if (lead && support) {
			const far = Math.hypot(lead.x - support.x, lead.y - support.y);
			const thread = g.createLinearGradient(px(support), py(support), px(lead), py(lead));
			const alpha = music.freeze ? 0.95 : 0.25 + Math.min(far, 1.6) * 0.2;
			thread.addColorStop(0, `rgba(${tint('support')},${alpha})`);
			thread.addColorStop(1, `rgba(${tint('lead')},${alpha})`);
			g.strokeStyle = thread;
			g.lineCap = 'round';
			g.lineWidth = (music.freeze ? 4 : 1.5) * ratio;
			if (!music.freeze) g.setLineDash([1, 9 * ratio]);
			g.beginPath();
			g.moveTo(px(support), py(support));
			g.lineTo(px(lead), py(lead));
			g.stroke();
			g.setLineDash([]);
			g.font = `800 ${Math.round(15 * ratio)}px ${sans}`;
			g.textBaseline = 'bottom';
			write(
				music.freeze ? 'FREEZE' : `${music.total} / 10`,
				(px(support) + px(lead)) / 2,
				(py(support) + py(lead)) / 2 - 8 * ratio,
				`rgba(${ink},1)`
			);
		}

		// The hands: faint bones under the particles that draw them, and a word for what each does.
		for (const role of ROLES) {
			const hand = hands[role];
			if (!hand) continue;
			const bones = stage.skeletons[role];
			const voice = music.voices[role];
			const live = voice.gate || voice.arp > 0;
			if (bones) {
				g.lineCap = 'round';
				g.lineWidth = 1.5 * ratio;
				g.strokeStyle = `rgba(${tint(role)},0.45)`;
				g.beginPath();
				for (const [a, b] of BONES) {
					g.moveTo(px(bones[a]), py(bones[a]));
					g.lineTo(px(bones[b]), py(bones[b]));
				}
				g.stroke();
			} else {
				g.strokeStyle = `rgba(${tint(role)},${live ? 1 : 0.6})`;
				g.lineWidth = (live ? 3 : 1.5) * ratio;
				g.beginPath();
				g.arc(px(hand), py(hand), (live ? 17 : 12) * ratio, 0, Math.PI * 2);
				g.stroke();
			}
			// A letter is already written beside its hand, in particles.
			const label = voice.letter ? '' : doing(role, hands, music);
			if (!label || !live) continue;
			g.font = `700 ${Math.round(16 * ratio)}px ${sans}`;
			g.textBaseline = 'middle';
			// Under the hand, or over it when the hand is at the bottom.
			const under = py({ x: 0, y: hand.y - (bones ? 0.36 : 0.16) });
			const y = under < h - 34 * ratio ? under : py({ x: 0, y: hand.y + (bones ? 0.4 : 0.18) });
			write(
				label,
				Math.min(Math.max(px(hand), 40 * ratio), w - 40 * ratio),
				y,
				`rgba(${tint(role)},1)`
			);
		}
	}

	/**
	 * Where the particles write: a letter over the hand that holds it, or under it when the hand is
	 * high, and a typed letter large in the middle.
	 */
	const above: Record<Role, boolean> = { lead: true, support: true };
	function placeMarks(hands: Hands, music: PerformanceState, aspect: number) {
		const marks: GlyphMark[] = [];
		for (const mark of music.marks) {
			let x = 0;
			let y = 0.08;
			let height = Math.min(1.15, aspect * 1.5);
			const hand = mark.by === 'both' ? null : hands[mark.by];
			if (mark.by !== 'both' && hand) {
				// The side changes only when the hand has moved well past the middle, so it does not flutter.
				if (hand.y > 0.3) above[mark.by] = false;
				else if (hand.y < 0.05) above[mark.by] = true;
				height = Math.min(0.55, aspect * 0.9);
				x = hand.x;
				y = hand.y + (above[mark.by] ? 0.62 : -0.62);
			}
			// Keep all of it on the stage. A glyph is two thirds as wide as it is tall.
			const half = height / 3 / Math.max(aspect, 0.01);
			x = Math.min(Math.max(x, -1 + half + 0.03), 1 - half - 0.03);
			y = Math.min(Math.max(y, -1 + height / 2 + 0.12), 1 - height / 2 - 0.05);
			marks.push({ text: mark.text, x, y, height, by: mark.by });
		}
		return marks;
	}

	function onKeyDown(e: KeyboardEvent) {
		if (!playing || e.ctrlKey || e.metaKey || e.altKey) return;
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
					if (!playing) return;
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
					if (!playing) return;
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
				let skeletons: Record<Role, Point[] | null> = { lead: null, support: null };
				let seen: Hands = { lead: null, support: null };
				let bones: Record<Role, Point[] | null> = { lead: null, support: null };
				let staged = false;
				const loop = (now: number) => {
					raf = requestAnimationFrame(loop);
					// Off the screen, nothing is drawn. The instrument plays on, so the buttons under the
					// field still work when the field has scrolled out of view.
					if (document.hidden || (!visible && !playing)) {
						last = now;
						return;
					}
					const dt = (now - last) / 1000;
					last = now;
					if (dt > 0 && visible) smoothed += (1 / dt - smoothed) * 0.05;
					if (now - shown > 500) {
						fps = Math.round(smoothed);
						shown = now;
					}
					const aspect = canvas.clientWidth / Math.max(canvas.clientHeight, 1);

					// As many particles as the GPU keeps smooth, unless the visitor chose a number.
					if (visible) f.setCount(Number(quality) > 0 ? Number(quality) : auto.update(dt));
					if (f.count !== count) count = f.count;

					// The instrument: read the hands, play, and tell the particles.
					const inst = instrument;
					if (playing && inst) {
						if (tracker && cameraSource) {
							const frame = tracker.detect(cameraSource.video, aspect);
							if (frame) {
								seen = stabilizer.update(frame.hands);
								const of = (i: number | null) => (i === null ? null : frame.landmarks[i]);
								bones = {
									lead: of(stabilizer.indexes.lead),
									support: of(stabilizer.indexes.support)
								};
							}
						}
						// Hands in front of the camera play. With none there, touch and the keys do.
						virtual.setLanes(melodySteps(performance_.scale));
						const touched = virtual.hands(now / 1000);
						const viaCamera = !!tracker && (!!seen.lead || !!seen.support);
						hands = viaCamera ? seen : touched;
						skeletons = viaCamera ? bones : { lead: null, support: null };
						const { state: music, events } = performance_.update(hands, now / 1000, inst.bar);
						inst.apply(music);
						for (const key of virtual.takeCommands()) {
							if (key === 'erase') performance_.erase();
							else events.push(...performance_.type(key, now / 1000));
						}
						for (const e of events) {
							inst.trigger(e);
							if (e.type === 'combo') showToast(e.label.toUpperCase());
						}
						const pulls: HandPull[] = [];
						for (const role of ROLES) {
							const h = hands[role];
							if (h)
								pulls.push({
									x: h.x,
									y: h.y,
									strength: (h.gesture === 'Closed_Fist' ? 0.5 : 1) * (skeletons[role] ? 0.6 : 1)
								});
						}
						f.setHands(pulls);
						// The second hand first: its particles are the cool ones.
						f.setSkeletons([skeletons.support, skeletons.lead]);
						f.setGlyphs(placeMarks(hands, music, aspect));
						f.setEffects({
							boost: music.boost,
							freeze: music.freeze,
							hueSpin: music.hueSpin,
							warp: music.warp,
							playing: true
						});
						drawStage({ skeletons, hands, music }, isDark());
						staged = true;
						if (now - hudAt > 100) {
							hud = { hands, music };
							hudAt = now;
						}
					} else if (staged) {
						staged = false;
						hands = { lead: null, support: null };
						skeletons = { lead: null, support: null };
						seen = { lead: null, support: null };
						bones = { lead: null, support: null };
						f.setGlyphs([]);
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
					if (hovering && !playing) f.setTarget(px, py);
					else f.setTarget(Math.cos(orbit) * 0.55, Math.sin(orbit * 1.375) * 0.45);
					f.setDark(isDark());
					if (visible) f.frame(reduced ? dt * 0.3 : dt);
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
	description="Up to a million particles on the GPU, written in TypeScript with TypeGPU, and an instrument you play with your hands in front of the webcam, or with touch, a mouse or the keyboard. The music runs by itself and your hands shape it: fingers, gestures and the ASL alphabet all work together."
	path="/typegpu"
/>

<div class="px-6 sm:px-8 py-2 bg-background text-foreground min-h-screen overflow-x-hidden">
	<div class="px-2 sm:p-9 flex-1 near-top">
		<div class="mx-auto max-w-5xl">
			<h1 class="text-2xl sm:text-3xl font-bold heading-title">TypeGPU</h1>
			<!-- The field takes the keyboard while the instrument is on. -->
			<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
			<div
				class="frame"
				class:playing
				bind:this={frameEl}
				tabindex={playing ? 0 : -1}
				role={playing ? 'application' : undefined}
				aria-label="Particle field{playing
					? '. The instrument is on: drag on it, or use the keys listed under How to play.'
					: ''}"
				on:keydown={onKeyDown}
				on:keyup={onKeyUp}
			>
				<canvas bind:this={canvas} class:hidden={state !== 'running'} aria-hidden="true"></canvas>
				<canvas bind:this={overlay} class="overlay" aria-hidden="true"></canvas>
				{#if toast}
					{#key toastKey}
						<p class="toast combo" role="status">{toast}</p>
					{/key}
				{/if}
				{#if clip}
					<p class="rec" role="status">
						<span class="dot" aria-hidden="true"></span> REC {clock(clipSeconds)}
					</p>
				{/if}
				{#if state === 'running' && !playing}
					<button type="button" class="start" disabled={busy !== ''} on:click={togglePlay}>
						<span class="start-go">{busy === 'play' ? 'Starting…' : 'Play'}</span>
						<span class="start-how">with your hands, touch or the keyboard</span>
					</button>
				{/if}
				{#if playing && hud.music}
					{@const tip = coach(hud.hands, hud.music, tracking === 'on')}
					<div class="stage-hud" aria-live="off">
						<span class="voices">
							{#each ROLES as role}
								{#if hud.hands[role]}
									{@const voice = hud.music.voices[role]}
									<span class="voice {role}" class:live={voice.gate || voice.arp > 0}>
										<i aria-hidden="true"></i>
										<span class="who">{role === 'lead' ? 'First hand' : 'Second hand'}</span>
										<b>{voice.letter ?? doing(role, hud.hands, hud.music)}</b>
										{#if voice.octave !== 0}
											<small>octave {voice.octave > 0 ? 'up' : 'down'}</small>
										{/if}
									</span>
								{/if}
							{/each}
							{#if tip}<span class="what">{tip}</span>{/if}
						</span>
						<span class="chips">
							{#if tracking === 'starting'}<span>camera starting…</span>{/if}
							{#if hud.music.drive}<span class="lit">drive</span>{/if}
							{#if hud.music.swing}<span class="lit">swing</span>{/if}
							<span>{hud.music.chordName} · {hud.music.scaleName}</span>
							<span>Key {hud.music.keyName} · {hud.music.bpm} bpm</span>
							<span class="band" title="How full the band is: all the fingers that are up">
								<span class="sr">Band {Math.round(hud.music.energy * 10)} of 10</span>
								{#each Array(10) as _, i}
									<i class:on={hud.music.energy * 10 > i + 0.5} aria-hidden="true"></i>
								{/each}
							</span>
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
				<div class="sources" role="group" aria-label="The instrument">
					<button
						type="button"
						class="source primary"
						class:on={playing}
						aria-pressed={playing}
						disabled={busy !== ''}
						on:click={togglePlay}
					>
						{busy === 'play' ? 'Starting…' : playing ? 'Stop' : 'Play'}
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
					{#if hud.music?.conducted}
						<button type="button" class="source" on:click={() => performance_.resetDials()}>
							Reset the dials
						</button>
					{/if}
					<button type="button" class="source" on:click={goFullscreen}>Fullscreen</button>
				</div>
				<p class="message" role="status" aria-live="polite">{message}</p>

				<section class="guide" aria-labelledby="how">
					<h2 id="how">How to play</h2>
					<p class="idea">
						The music runs by itself. Your hands shape it, and what they show now is what you hear
						now. Your <span class="swatch lead">first hand</span> is the high voice and your
						<span class="swatch support">second hand</span> is the low one.
					</p>
					<ul class="legend">
						<li><b>Move a hand</b>: across is the pitch, up is brighter</li>
						<li>
							<b>Fingers</b>: an open hand sings. One, two or three fingers play runs of notes,
							faster with each finger. A fist rests
						</li>
						<li><b>All ten fingers</b>: the more fingers are up, the fuller the band</li>
						<li>
							<b>Two hands</b>: apart is more echo. Clap for a clap. Both fists freeze it, and
							opening both hands is the drop
						</li>
						<li>
							<b>Conducting</b>: pinch and hold over a name at the top, then raise or lower your
							hand. Drums, bass, keys and strings come in and go out. Tempo, volume, key and mood
							change. With a mouse, hold Shift and move
						</li>
						<li>
							<b>Signs</b>: thumb up or down for an octave, pinch to pluck, I-love-you for hype,
							horns for drive, shaka for swing, the Vulcan salute for warp, two victory signs for
							prism
						</li>
						<li>
							<b>Sign language</b>: hold a letter of the
							<a
								class="text-accent-link"
								href="https://en.wikipedia.org/wiki/American_manual_alphabet"
								target="_blank"
								rel="noopener noreferrer">ASL alphabet</a
							>
							and it is written and rings its own note
						</li>
						<li>
							<b>No camera</b>: press and drag, with one finger or two. Type to write.
							<kbd>1</kbd> to <kbd>0</kbd> hold up fingers, <kbd>←</kbd> <kbd>→</kbd> move,
							<kbd>↑</kbd> <kbd>↓</kbd> are the thumbs, <kbd>Enter</kbd> is both fists
						</li>
					</ul>
				</section>

				<details class="more">
					<summary>Picture and sound settings</summary>
					<div class="sources" role="group" aria-label="Other sound and the camera picture">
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
									: 'Dance to the microphone'}
						</button>
						<button
							type="button"
							class="source"
							class:on={audioKind === 'demo'}
							aria-pressed={audioKind === 'demo'}
							disabled={busy !== ''}
							on:click={() => toggleAudio('demo')}
						>
							{audioKind === 'demo' ? 'Stop the demo beat' : 'Dance to a demo beat'}
						</button>
						<button
							type="button"
							class="source"
							class:on={cameraOn}
							aria-pressed={cameraOn}
							disabled={busy !== ''}
							on:click={toggleCamera}
						>
							{busy === 'camera'
								? 'Waiting for permission…'
								: cameraOn
									? 'Camera picture on'
									: 'Paint with the camera picture'}
						</button>
						{#if audioKind}
							<div class="meters" aria-hidden="true" title="Bass, mid, treble">
								<span style="--v:{meter.bass}"></span>
								<span style="--v:{meter.mid}"></span>
								<span style="--v:{meter.treble}"></span>
							</div>
						{/if}
					</div>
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
				</details>
				<p class="stats" aria-live="off">
					{count.toLocaleString()} particles · {fps} fps{adapter ? ` · ${adapter}` : ''}
				</p>
			{/if}

			<p class="text-lg intro">
				<a class="text-accent-link" href="https://docs.swmansion.com/TypeGPU/">TypeGPU</a> lets you write
				WebGPU shaders in TypeScript. This page runs from 50,000 to a million particles on your GPU, as
				many as it keeps smooth. A compute shader moves them and render shaders draw them, add the glow
				and fold the kaleidoscope, and all of them are TypeScript functions that TypeGPU turns into WGSL.
			</p>
			<p class="text-lg intro">
				It is also an instrument. Press Play and hold your hands in front of the webcam: the
				particles draw your hands and move to the music you make. It reads your fingers, your
				gestures and the ASL alphabet at the same time. With no camera, touch, a mouse or the
				keyboard play it.
			</p>
			<p class="privacy">
				The microphone, the camera and the hand tracking all run in this tab only. Nothing is sent
				anywhere, and they stay off until you press a button. "Record a clip" saves a video to your
				device: the particles as you see them and the page's own music, never the camera picture or
				the microphone.
			</p>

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
	/* The field comes first on this page, so the space over the title is small. */
	.near-top {
		padding-top: 0.75rem;
	}
	.heading-title {
		margin: 0.5rem 0 0.6rem;
	}
	.intro {
		max-width: 46rem;
		margin-top: 1.25rem;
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
	.stage-hud .voices {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.3rem 0.5rem;
	}
	.voice {
		display: inline-flex;
		align-items: baseline;
		gap: 0.4rem;
		padding: 0.15rem 0.7rem 0.15rem 0.5rem;
		border-radius: 999px;
		background: hsla(var(--background), 0.78);
		border: 2px solid var(--hand);
		font-size: 0.85rem;
	}
	.voice.lead,
	.swatch.lead {
		--hand: #a64800;
	}
	.voice.support,
	.swatch.support {
		--hand: #0054aa;
	}
	:global([data-theme='dark']) .voice.lead,
	:global([data-theme='dark']) .swatch.lead {
		--hand: #ffc478;
	}
	:global([data-theme='dark']) .voice.support,
	:global([data-theme='dark']) .swatch.support {
		--hand: #82d2ff;
	}
	.voice .who {
		font-size: 0.8rem;
		opacity: 0.85;
	}
	@media (max-width: 560px) {
		.voice .who {
			position: absolute;
			width: 1px;
			height: 1px;
			overflow: hidden;
			clip-path: inset(50%);
			white-space: nowrap;
		}
	}
	.voice i {
		align-self: center;
		width: 0.6rem;
		height: 0.6rem;
		border-radius: 50%;
		background: var(--hand);
		opacity: 0.45;
	}
	.voice.live i {
		opacity: 1;
		box-shadow: 0 0 8px var(--hand);
	}
	.voice b {
		min-width: 2.4ch;
		font-size: 1.15rem;
		font-weight: 800;
		line-height: 1.2;
	}
	.voice small {
		opacity: 0.8;
	}
	.stage-hud .what {
		font-size: 0.9rem;
		font-weight: 600;
		text-shadow:
			0 0 6px hsl(var(--background)),
			0 0 2px hsl(var(--background));
	}
	.swatch {
		font-weight: 700;
		color: var(--hand);
	}
	.idea {
		margin: 0.6rem 0 0;
		max-width: 62ch;
		font-size: 0.95rem;
	}
	@media (max-width: 480px) {
		.stage-hud .chips {
			margin-left: 0;
		}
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
		margin-top: 0.75rem;
	}
	.guide h2 {
		font-size: 1.15rem;
		font-weight: 700;
	}
	.legend {
		margin: 0.6rem 0 0;
		padding: 0;
		list-style: none;
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(19rem, 1fr));
		gap: 0.45rem 2rem;
		font-size: 0.93rem;
		line-height: 1.5;
	}
	.more {
		margin-top: 1.25rem;
	}
	.more summary {
		cursor: pointer;
		font-weight: 600;
	}
	/* The one thing to press, in the middle of the stage. */
	.start {
		position: absolute;
		left: 50%;
		top: 50%;
		transform: translate(-50%, -50%);
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 0.25rem;
		padding: 1.1rem 2.4rem;
		border-radius: 1.25rem;
		cursor: pointer;
		color: #fff;
		background: rgba(10, 10, 30, 0.72);
		border: 2px solid rgba(255, 255, 255, 0.7);
		backdrop-filter: blur(6px);
		transition:
			transform 0.15s ease,
			background 0.15s ease;
	}
	.start:hover:not(:disabled) {
		background: rgba(10, 10, 30, 0.86);
		transform: translate(-50%, -50%) scale(1.04);
	}
	.start:focus-visible {
		outline: 3px solid var(--color-primary);
		outline-offset: 3px;
	}
	.start-go {
		font-size: clamp(1.8rem, 6vw, 3rem);
		font-weight: 800;
		line-height: 1.1;
	}
	.start-how {
		font-size: 0.95rem;
		opacity: 0.9;
	}
	@media (prefers-reduced-motion: reduce) {
		.start {
			transition: none;
		}
	}
	/* How full the band is: ten small lights. */
	.stage-hud .chips .band {
		display: inline-flex;
		align-items: center;
		gap: 3px;
		padding: 0.1rem 0.55rem;
	}
	.stage-hud .chips .band i {
		width: 5px;
		height: 0.85rem;
		border-radius: 2px;
		background: hsla(var(--foreground), 0.22);
	}
	.stage-hud .chips .band i.on {
		background: hsl(var(--foreground));
	}
	.stage-hud .chips .band .sr {
		position: absolute;
		width: 1px;
		height: 1px;
		padding: 0;
		border: 0;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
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
