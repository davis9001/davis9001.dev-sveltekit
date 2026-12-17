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
	import type { LoopState } from '$lib/typegpu/looper';
	import { describeMediaError } from '$lib/typegpu/mediaErrors';
	import { AudioAnalyzer } from '$lib/typegpu/audioAnalysis';
	import { CameraField, gridFor } from '$lib/typegpu/cameraField';
	import {
		GESTURE_LABEL,
		HandStabilizer,
		type GestureName,
		type Hands,
		type Role
	} from '$lib/typegpu/gestures';
	import type { Extra } from '$lib/typegpu/handshape';
	import { VirtualHands } from '$lib/typegpu/virtualHands';
	import { AutoQuality, DEFAULT_COUNT, TIERS } from '$lib/typegpu/quality';
	import { parseRgb } from '$lib/typegpu/color';
	import {
		Performance,
		REST_LINE,
		laneNotes,
		melodySteps,
		midiName,
		type Action,
		type HandMode,
		type PerformanceEvent,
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
			hint: 'Each hand is a voice. One hand changes its own voice. Both hands in the same gesture change the whole band.'
		},
		{
			id: 'numbers',
			label: 'Numbers',
			hint: 'Hold up fingers, on one hand or both. 1 to 10 play the steps of the scale, and the particles write the number.'
		},
		{
			id: 'letters',
			label: 'Letters (ASL)',
			hint: 'Spell with the ASL alphabet, on either hand or both. Each letter plays its own note, and the particles write it beside your hand.'
		}
	];
	const SIGN_LABEL: Record<Extra, string> = {
		Rock: 'horns',
		Spock: 'Vulcan salute',
		ILY: 'I love you',
		OK: 'OK',
		Call: 'shaka'
	};
	/** The second hand, then the first: the order they are in on the screen when they come in together. */
	const ROLES: readonly Role[] = ['support', 'lead'];
	/** What both hands in one gesture do, for the thread between them. */
	const TOGETHER: Partial<Record<GestureName, string>> = {
		Open_Palm: 'swell',
		Closed_Fist: 'freeze',
		Pointing_Up: 'loop',
		Victory: 'next scale',
		Thumb_Up: 'faster',
		Thumb_Down: 'slower',
		ILoveYou: 'hype'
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
	/** The gesture both hands hold together, if they do. */
	function together(h: Hands, m: PerformanceState): GestureName | null {
		if (m.mode !== 'gestures' || !h.lead || !h.support) return null;
		const gesture = h.lead.gesture;
		return gesture !== 'None' && gesture === h.support.gesture ? gesture : null;
	}
	/** What one hand does now, in a word or two: the label beside the hand and in the corner. */
	function doing(role: Role, h: Hands, m: PerformanceState): string {
		const hand = h[role];
		const voice = m.voices[role];
		if (!hand) return '';
		if (m.mode === 'numbers') {
			const shape = hand.shape;
			if (!shape) return '';
			return String(h.lead && h.support ? shape.count : shape.number);
		}
		if (m.mode === 'letters') {
			if (voice.resting) return 'resting';
			if (voice.letter) return voice.letter;
			return hand.shape?.count === 5 ? 'space' : '…';
		}
		if (voice.gate) return midiName(voice.note);
		if (voice.arp) return 'arpeggio';
		if (hand.gesture === 'Closed_Fist') return 'silent';
		if (hand.gesture !== 'None') return GESTURE_LABEL[hand.gesture];
		const sign = hand.shape?.extra;
		return sign ? SIGN_LABEL[sign] : '';
	}
	/** One line that says what to try next. It changes as the visitor finds things. */
	function coach(h: Hands, m: PerformanceState, camera: boolean): string {
		const seen = (h.lead ? 1 : 0) + (h.support ? 1 : 0);
		if (m.mode === 'numbers') {
			if (m.number !== null && m.number > 0) return seen === 2 ? 'Both hands add up' : '';
			return camera ? 'Hold up your fingers' : 'Press 1 to 9, 0 for ten, or the field';
		}
		if (m.mode === 'letters') {
			if (m.word) return camera ? 'Both hands open wipe the word' : 'Backspace takes a letter off';
			return camera ? 'Spell with either hand' : 'Type, or press the field';
		}
		if (seen === 0) return camera ? 'Show a hand' : 'Press the field, or hold Z';
		if (seen === 2) return together(h, m) ? '' : 'The same gesture on both hands changes the band';
		const voice = m.voices[h.lead ? 'lead' : 'support'];
		if (voice.gate || voice.arp)
			return camera
				? 'Bring in your other hand for a second voice'
				: 'A second finger is a second voice';
		return camera ? 'Open your palm to sing' : 'Press and drag to sing';
	}
	/** Runs one of the band's buttons: the same change the gesture makes. */
	function band(action: Action) {
		pressed.push(...performance_.press(action));
		if (playMode === 'pointer') frameEl?.focus({ preventScroll: true });
	}
	/** What the buttons did since the last frame. The frame loop plays and shows it. */
	const pressed: PerformanceEvent[] = [];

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
	const QUIET_LABELS = new Set(['Space', 'Erased']);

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
		/** The landmarks of each hand the camera sees. */
		skeletons: Record<Role, Point[] | null>;
		hands: Hands;
		music: PerformanceState;
		loop: LoopState;
		loopProgress: number;
		/** The pointer plays: draw a ring where each hand is, since it has no skeleton. */
		pointer: boolean;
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
		const mode = music.mode;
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
		const first = music.voices.lead.present || !music.voices.support.present ? 'lead' : 'support';
		const notes = laneNotes(performance_.scale, music.voices[first].octave);
		const lane = w / notes.length;
		const lit = new Set<number>();
		for (const role of ROLES) {
			const voice = music.voices[role];
			// In the numbers and letters modes the shape of the hand picks the column, not its place.
			if (!voice.present || (mode !== 'gestures' && !voice.gate)) continue;
			lit.add(voice.lane);
			const band = g.createLinearGradient(0, h * 0.25, 0, h);
			band.addColorStop(0, `rgba(${tint(role)},0)`);
			band.addColorStop(1, `rgba(${tint(role)},${voice.gate || voice.arp ? 0.34 : 0.12})`);
			g.fillStyle = band;
			g.fillRect(voice.lane * lane, 0, lane, h);
		}
		g.lineWidth = ratio;
		g.strokeStyle = `rgba(${ink},0.1)`;
		g.beginPath();
		for (let i = 1; i < notes.length; i++) {
			g.moveTo(Math.round(i * lane) + 0.5, h * 0.55);
			g.lineTo(Math.round(i * lane) + 0.5, h);
		}
		g.stroke();
		g.font = `600 ${Math.round(11 * ratio)}px ${sans}`;
		g.textAlign = 'center';
		g.textBaseline = 'bottom';
		notes.forEach((midi, i) => {
			const root = (midi - notes[0]) % 12 === 0;
			g.fillStyle = `rgba(${ink},${lit.has(i) ? 1 : root ? 0.8 : 0.5})`;
			// Two hands play two octaves of the same columns, so the columns carry no octave number.
			g.fillText(midiName(midi).replace(/-?\d+$/, ''), (i + 0.5) * lane, h - 5 * ratio);
		});

		// The loop: a bar across the top that fills while it records.
		if (stage.loop === 'recording' || stage.loop === 'armed') {
			g.fillStyle = dark ? 'rgba(255,90,90,0.9)' : 'rgba(179,38,30,0.9)';
			g.fillRect(0, 0, w * (stage.loop === 'armed' ? 0.01 : stage.loopProgress), 4 * ratio);
		}

		// Without a camera, a press on the field picks a number or a letter by its place across.
		let top = 10 * ratio;
		if (stage.pointer && mode !== 'gestures') {
			const keys =
				mode === 'numbers'
					? Array.from({ length: 10 }, (_, i) => String(i + 1))
					: [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
			const now = music.marks.map((mark) => mark.text);
			g.textBaseline = 'top';
			keys.forEach((key, i) => {
				g.fillStyle = `rgba(${ink},${now.includes(key) ? 1 : 0.45})`;
				g.fillText(key, ((i + 0.5) * w) / keys.length, top);
			});
			top += 20 * ratio;
		}
		if (mode === 'letters') {
			// The word spelled so far.
			const word = music.word.replace(/ /g, '_');
			g.font = `700 ${Math.round(Math.min(34, w / ratio / 11) * ratio)}px ui-monospace, monospace`;
			g.textBaseline = 'top';
			g.fillStyle = `rgba(${ink},${word ? 0.95 : 0.4})`;
			g.fillText(word || 'spell a word', w / 2, top);
			// Below this line a hand rests: it can hang there and write nothing.
			if (!stage.pointer) {
				const y = Math.round(py({ x: 0, y: REST_LINE })) + 0.5;
				g.setLineDash([2 * ratio, 7 * ratio]);
				g.lineWidth = ratio;
				g.strokeStyle = `rgba(${ink},0.3)`;
				g.beginPath();
				g.moveTo(0, y);
				g.lineTo(w, y);
				g.stroke();
				g.setLineDash([]);
				g.font = `500 ${Math.round(11 * ratio)}px ${sans}`;
				g.textBaseline = 'bottom';
				g.fillStyle = `rgba(${ink},0.6)`;
				g.fillText('a hand below this line rests', w / 2, y - 3 * ratio);
			}
		}

		// The thread between the two hands. Its length is the echo. It lights up, and says what it
		// does, when both hands hold the same gesture.
		const { lead, support } = hands;
		if (lead && support) {
			const joined = together(hands, music);
			const far = Math.hypot(lead.x - support.x, lead.y - support.y);
			const thread = g.createLinearGradient(px(support), py(support), px(lead), py(lead));
			const alpha = joined ? 0.95 : 0.25 + Math.min(far, 1.6) * 0.2;
			thread.addColorStop(0, `rgba(${tint('support')},${alpha})`);
			thread.addColorStop(1, `rgba(${tint('lead')},${alpha})`);
			g.strokeStyle = thread;
			g.lineCap = 'round';
			g.lineWidth = (joined ? 4 : 1.5) * ratio;
			if (!joined) g.setLineDash([1, 9 * ratio]);
			g.beginPath();
			g.moveTo(px(support), py(support));
			g.lineTo(px(lead), py(lead));
			g.stroke();
			g.setLineDash([]);
			const label = joined
				? TOGETHER[joined]
				: mode === 'numbers' && music.number !== null
					? `= ${music.number}`
					: '';
			if (label) {
				g.font = `800 ${Math.round(15 * ratio)}px ${sans}`;
				g.textBaseline = 'bottom';
				write(
					label.toUpperCase(),
					(px(support) + px(lead)) / 2,
					(py(support) + py(lead)) / 2 - 8 * ratio,
					`rgba(${ink},1)`
				);
			}
		}

		// The hands: faint bones under the particles that draw them, and a word for what each does.
		for (const role of ROLES) {
			const hand = hands[role];
			if (!hand) continue;
			const bones = stage.skeletons[role];
			const voice = music.voices[role];
			const live = voice.gate || voice.arp;
			if (bones) {
				g.lineCap = 'round';
				g.lineWidth = 1.5 * ratio;
				g.strokeStyle = `rgba(${tint(role)},${voice.resting ? 0.2 : 0.45})`;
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
			if (!label) continue;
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
	 * Where the particles write: a letter over its own hand, or under it when the hand is high, and
	 * a number that both hands show between them. With no camera there is room, so it is written
	 * large in the middle.
	 */
	const above: Record<Role, boolean> = { lead: true, support: true };
	function placeMarks(hands: Hands, music: PerformanceState, aspect: number, camera: boolean) {
		const marks: GlyphMark[] = [];
		for (const mark of music.marks) {
			const wide = mark.text.length;
			let x = 0;
			let y = 0.08;
			let height = Math.min(1.15, (aspect * 1.5) / wide);
			const { lead, support } = hands;
			if (mark.by === 'both' && lead && support) {
				x = (lead.x + support.x) / 2;
				y = Math.max(lead.y, support.y) + 0.15;
				height = Math.min(0.8, (aspect * 1.2) / wide);
			} else if (camera && mark.by !== 'both' && hands[mark.by]) {
				const hand = hands[mark.by] as { x: number; y: number };
				// The side changes only when the hand has moved well past the middle, so it does not flutter.
				if (hand.y > 0.3) above[mark.by] = false;
				else if (hand.y < 0.05) above[mark.by] = true;
				height = Math.min(0.55, (aspect * 0.9) / wide);
				x = hand.x;
				y = hand.y + (above[mark.by] ? 0.62 : -0.62);
			} else if (!camera && lead && support && mark.by !== 'both') {
				// Two fingers on a touch screen: each letter in its own half.
				height = Math.min(0.9, (aspect * 0.8) / wide);
				x = mark.by === 'lead' ? 0.5 : -0.5;
			}
			// Keep all of it on the stage. A glyph is two thirds as wide as it is tall.
			const half = (height * wide) / 3 / Math.max(aspect, 0.01);
			x = Math.min(Math.max(x, -1 + half + 0.03), 1 - half - 0.03);
			y = Math.min(Math.max(y, -1 + height / 2 + 0.12), 1 - height / 2 - 0.05);
			marks.push({ text: mark.text, x, y, height, by: mark.by });
		}
		return marks;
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
				let skeletons: Record<Role, Point[] | null> = { lead: null, support: null };
				let loopWas: LoopState = 'off';
				let staged = false;
				const loop = (now: number) => {
					raf = requestAnimationFrame(loop);
					// Off the screen, nothing is drawn. The instrument plays on, so the buttons under the
					// field still work when the field has scrolled out of view.
					if (document.hidden || (!visible && playMode === '')) {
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
					if (playMode !== '' && inst) {
						if (playMode === 'camera' && tracker && cameraSource) {
							const seen = tracker.detect(cameraSource.video, aspect);
							if (seen) {
								hands = stabilizer.update(seen.hands);
								const of = (i: number | null) => (i === null ? null : seen.landmarks[i]);
								skeletons = {
									lead: of(stabilizer.indexes.lead),
									support: of(stabilizer.indexes.support)
								};
							}
						} else if (playMode === 'pointer') {
							virtual.setLanes(melodySteps(performance_.scale));
							hands = virtual.hands(now / 1000);
							skeletons = { lead: null, support: null };
						}
						const { state: music, events } = performance_.update(hands, now / 1000);
						inst.apply(music);
						// What the keys and the buttons asked for, with what the hands did.
						for (const command of virtual.takeCommands())
							events.push(...performance_.press(command));
						events.push(...pressed.splice(0));
						for (const e of events) {
							inst.trigger(e);
							if (e.type === 'combo') showToast(e.label.toUpperCase(), 'combo');
							else if (!QUIET.has(e.type) && !QUIET_LABELS.has(e.label))
								showToast(e.label, 'action');
						}
						const looping = inst.loop;
						if (looping.state !== loopWas) {
							showToast(LOOP_TOAST[looping.state], 'action');
							loopWas = looping.state;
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
						f.setGlyphs(placeMarks(hands, music, aspect, playMode === 'camera'));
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
								pointer: playMode === 'pointer'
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
						skeletons = { lead: null, support: null };
						loopWas = 'off';
						pressed.length = 0;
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
					if (hovering && playMode !== 'pointer') f.setTarget(px, py);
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
					{@const tip = coach(hud.hands, hud.music, handsOn)}
					<div class="stage-hud" aria-live="off">
						<span class="voices">
							{#each ROLES as role}
								{#if hud.hands[role]}
									{@const voice = hud.music.voices[role]}
									<span class="voice {role}" class:live={voice.gate || voice.arp}>
										<i aria-hidden="true"></i>
										<span class="who">{role === 'lead' ? 'First hand' : 'Second hand'}</span>
										<b>{doing(role, hud.hands, hud.music) || '–'}</b>
										{#if voice.octave !== 0}
											<small>octave {voice.octave > 0 ? '+' : ''}{voice.octave}</small>
										{/if}
									</span>
								{/if}
							{/each}
							{#if tip}<span class="what">{tip}</span>{/if}
						</span>
						<span class="chips">
							{#if hud.music.drive}<span class="lit">drive</span>{/if}
							{#if hud.music.swing}<span class="lit">swing</span>{/if}
							<span>{hud.music.scaleName}</span>
							<span>{hud.music.chordName}</span>
							<span>{hud.music.bpm} bpm</span>
							{#if hud.music.drums}<span class="lit">drums</span>{/if}
							{#if hud.loop === 'playing'}<span class="lit">loop</span>{/if}
							{#if hud.loop === 'armed'}<span class="hot">loop ready</span>{/if}
							{#if hud.loop === 'recording'}
								<span class="hot">loop rec {Math.round(hud.loopProgress * 100)}%</span>
							{/if}
							{#if hud.hands.lead && hud.hands.support}
								<span>echo {Math.round(hud.music.echo * 100)}%</span>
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
				{#if playMode !== '' && hud.music}
					<div class="modes" role="group" aria-label="The band">
						<span class="modes-label">The band</span>
						<button type="button" class="mode" on:click={() => band('chord')}>Next chord</button>
						<button type="button" class="mode" on:click={() => band('scale')}>Next scale</button>
						<button
							type="button"
							class="mode"
							class:on={hud.music.drums}
							aria-pressed={hud.music.drums}
							on:click={() => band('drums')}
						>
							Drums
						</button>
						<button
							type="button"
							class="mode"
							class:on={hud.loop !== 'off'}
							aria-pressed={hud.loop !== 'off'}
							on:click={() => band('loop')}
						>
							Loop
						</button>
						<button type="button" class="mode" on:click={() => band('slower')}>Slower</button>
						<button type="button" class="mode" on:click={() => band('faster')}>Faster</button>
						{#if handMode === 'letters'}
							<button
								type="button"
								class="mode"
								disabled={!hud.music.word}
								on:click={() => band('erase')}
							>
								Take a letter off
							</button>
							<button
								type="button"
								class="mode"
								disabled={!hud.music.word}
								on:click={() => band('clear')}
							>
								Clear the word
							</button>
						{/if}
					</div>
				{/if}
				<p class="message" role="status" aria-live="polite">{message}</p>

				<details class="guide" open={playMode === ''}>
					<summary>How to play: two hands, numbers, letters, keys and combos</summary>
					<p class="idea">
						Each hand is a voice, and each has its colour: <span class="swatch lead">warm</span>
						for your first hand and <span class="swatch support">cool</span> for the second, which plays
						an octave lower. One hand changes its own voice. Both hands in the same gesture change the
						whole band.
					</p>
					<div class="guide-grid">
						<div class="pairs">
							<h3>One hand, and both hands together</h3>
							<table>
								<thead>
									<tr
										><th scope="col">Gesture</th><th scope="col">One hand</th><th scope="col"
											>Both hands</th
										></tr
									>
								</thead>
								<tbody>
									<tr>
										<th scope="row">Open palm</th>
										<td>Sing. Across is the pitch, up is brighter</td>
										<td><b>Swell</b>: pull your hands apart to open up the room</td>
									</tr>
									<tr>
										<th scope="row">Fist</th>
										<td>Silence</td>
										<td><b>Freeze</b>: the sound holds in the echo and the particles stand still</td
										>
									</tr>
									<tr>
										<th scope="row">Point up</th>
										<td>Arpeggio of the chord</td>
										<td>
											<b>Loop</b>: records two bars of what you play, from the next bar. Again to
											clear it
										</td>
									</tr>
									<tr>
										<th scope="row">Victory</th>
										<td>Next chord</td>
										<td>Next scale</td>
									</tr>
									<tr>
										<th scope="row">Thumb up / down</th>
										<td>That hand's octave up / down</td>
										<td>Faster / slower</td>
									</tr>
									<tr>
										<th scope="row">I love you</th>
										<td>Drums on or off</td>
										<td><b>Hype</b></td>
									</tr>
									<tr>
										<th scope="row">Pinch</th>
										<td>Pluck one note (thumb to index, other fingers open)</td>
										<td>Clap your hands for a clap</td>
									</tr>
								</tbody>
							</table>
						</div>
						<div>
							<h3>More to find</h3>
							<ul>
								<li><b>The space between your hands</b> is the echo: close is dry, far rings on</li>
								<li><b>Horns</b> (index and pinky out, thumb in): drive on or off</li>
								<li><b>Shaka</b> (thumb and pinky out): swing on or off</li>
								<li>
									<b>Warp</b>: the Vulcan salute. The flow runs wild for three seconds
								</li>
								<li><b>Drop</b>: a fist, then an open palm</li>
								<li><b>Rise</b>: thumb up twice, quickly</li>
								<li>
									<b>Prism</b>: point, then victory, then open palm, within three seconds. The
									colours spin and the picture turns into a kaleidoscope
								</li>
								<li>
									A hand keeps its voice and its colour for as long as it stays in view, on either
									side
								</li>
							</ul>
						</div>
						<div>
							<h3>Numbers</h3>
							<ul>
								<li>Choose <b>Numbers</b> above. The gestures rest while it is on</li>
								<li>
									<b>Hold up fingers</b>, thumb included, on one hand or both: 1 to 10. Each number
									plays that step of the scale. Two hands add up, and the particles write the sum
									between them
								</li>
								<li><b>No fingers</b>: silence</li>
								<li>
									<b>One hand, 7 to 9</b>, the ASL way: touch your thumb to the ring finger (7), the
									middle finger (8) or the index finger (9), with the other fingers up
								</li>
								<li>Keys: <kbd>1</kbd> to <kbd>9</kbd>, and <kbd>0</kbd> for ten</li>
							</ul>
						</div>
						<div>
							<h3>Letters (the ASL alphabet)</h3>
							<ul>
								<li>
									Choose <b>Letters (ASL)</b> above, and spell with either hand, or with both.
									Wikipedia has
									<a
										class="text-accent-link"
										href="https://en.wikipedia.org/wiki/American_manual_alphabet"
										target="_blank"
										rel="noopener noreferrer">a chart of the alphabet</a
									>
								</li>
								<li>
									<b>Hold a letter</b> for a moment. It plays its own note, joins the word at the top,
									and the particles write it beside your hand
								</li>
								<li><b>Two letters at once</b>, one on each hand, are two notes</li>
								<li>
									<b>J and Z</b> are movements: draw them with the little finger and the index finger
								</li>
								<li><b>One open hand</b>: a space. <b>Both hands open</b>: wipe the word</li>
								<li><b>For a double letter</b>, relax your hand for a moment between the two</li>
								<li><b>A hand held low</b>, under the dotted line, rests and writes nothing</li>
								<li>
									Keys: type the letters. <kbd>Space</kbd>: space · <kbd>Backspace</kbd>: one letter
									off · <kbd>Esc</kbd>: clear
								</li>
							</ul>
						</div>
						<div>
							<h3>Without a camera</h3>
							<ul>
								<li><b>Press and drag</b> on the field: sing. Across is pitch, up is brighter</li>
								<li><b>A second finger</b> (touch): the second voice</li>
								<li>
									<b>The band buttons</b> under the field change chord, scale, drums, loop and tempo,
									and take letters off the word
								</li>
								<li><kbd>Z</kbd> hold: sing · <kbd>A</kbd> hold: arpeggio</li>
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
	.pairs {
		grid-column: 1 / -1;
	}
	.pairs table {
		width: 100%;
		border-collapse: collapse;
		font-size: 0.9rem;
	}
	.pairs th,
	.pairs td {
		padding: 0.3rem 0.6rem 0.3rem 0;
		text-align: left;
		vertical-align: top;
		border-bottom: 1px solid hsla(var(--foreground), 0.12);
	}
	.pairs thead th {
		font-size: 0.8rem;
		font-weight: 600;
		opacity: 0.75;
	}
	.pairs tbody th {
		font-weight: 700;
		white-space: nowrap;
	}
	@media (max-width: 480px) {
		.pairs tbody th {
			white-space: normal;
		}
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
	.mode:disabled {
		opacity: 0.45;
		cursor: default;
	}
	.mode:hover:not(:disabled) {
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
