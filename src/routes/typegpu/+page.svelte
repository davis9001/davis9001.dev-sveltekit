<script lang="ts">
	import { onMount } from 'svelte';
	import { base } from '$app/paths';
	import ThemeSwitcher from '$lib/components/ThemeSwitcher.svelte';
	import SocialLinks from '$lib/components/SocialLinks.svelte';
	import Footer from '$lib/components/Footer.svelte';
	import SEO from '$lib/components/SEO.svelte';
	import type { ParticleField, HandPull } from '$lib/typegpu/particleField';
	import type { AudioSource, CameraSource } from '$lib/typegpu/media';
	import type { Instrument } from '$lib/typegpu/instrument';
	import type { HandTracker, Point } from '$lib/typegpu/handTracker';
	import { describeMediaError } from '$lib/typegpu/mediaErrors';
	import { AudioAnalyzer } from '$lib/typegpu/audioAnalysis';
	import { CameraField, gridFor } from '$lib/typegpu/cameraField';
	import { GESTURE_LABEL, HandStabilizer, type Hand } from '$lib/typegpu/gestures';
	import {
		Performance,
		SCALES,
		midiName,
		type PerformanceEvent,
		type PerformanceState
	} from '$lib/typegpu/performance';

	$: homeHref = base || '/';

	let canvas: HTMLCanvasElement;
	let overlay: HTMLCanvasElement;
	let frameEl: HTMLDivElement;
	let state: 'loading' | 'running' | 'unsupported' | 'failed' = 'loading';
	let fps = 0;
	let count = 0;
	let adapter = '';
	let wgsl = '';

	let pull = 1.2;
	let swirl = 1.0;
	let size = 0.008;
	let trail = 0.3;
	let reactivity = 1;
	let field: ParticleField | null = null;

	// Sound and camera. All of it is off until the visitor turns it on.
	type Busy = '' | 'mic' | 'demo' | 'camera' | 'hands';
	let audioKind: '' | 'mic' | 'demo' | 'hands' = '';
	let cameraOn = false;
	let handsOn = false;
	let busy: Busy = '';
	let message = '';
	let meter = { bass: 0, mid: 0, treble: 0 };
	let audioSource: AudioSource | null = null;
	let cameraSource: CameraSource | null = null;
	const analyzer = new AudioAnalyzer();
	const cameraField = new CameraField();
	let media: typeof import('$lib/typegpu/media') | null = null;

	// The hand instrument.
	let instrument: Instrument | null = null;
	let tracker: HandTracker | null = null;
	let landmarks: Point[][] = [];
	const stabilizer = new HandStabilizer();
	const performance_ = new Performance();
	let hud: {
		lead: Hand | null;
		support: Hand | null;
		music: PerformanceState | null;
	} = { lead: null, support: null, music: null };
	let toast = '';
	let toastKind: 'combo' | 'action' = 'action';
	let toastTimer = 0;
	let toastKey = 0;

	// With the camera or the hands on, the particles follow you more than the wandering target.
	$: calm = cameraOn || handsOn;
	$: field?.setControls({ pull: calm ? pull * 0.35 : pull, swirl, size, trail, reactivity });

	const loadMedia = async () => (media ??= await import('$lib/typegpu/media'));

	function showToast(text: string, kind: 'combo' | 'action') {
		toast = text;
		toastKind = kind;
		toastKey++;
		window.clearTimeout(toastTimer);
		toastTimer = window.setTimeout(() => (toast = ''), kind === 'combo' ? 1600 : 1000);
	}

	function stopHands() {
		tracker?.close();
		tracker = null;
		handsOn = false;
		landmarks = [];
		stabilizer.reset();
		hud = { lead: null, support: null, music: null };
		field?.setHands([]);
		field?.setEffects({ boost: 0, freeze: false, hueSpin: false, playing: false });
		instrument = null;
		if (!cameraOn) releaseCamera();
	}

	function stopAudio() {
		const wasHands = audioKind === 'hands';
		audioSource?.stop();
		audioSource = null;
		audioKind = '';
		analyzer.reset();
		field?.setAudio(null);
		meter = { bass: 0, mid: 0, treble: 0 };
		if (wasHands) stopHands();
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
		if (cameraOn || handsOn) return;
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

	async function toggleHands() {
		if (busy) return;
		message = '';
		if (handsOn) {
			stopAudio();
			return;
		}
		stopAudio();
		busy = 'hands';
		try {
			await ensureCamera();
			const [inst, trk] = await Promise.all([
				import('$lib/typegpu/instrument').then((m) => m.startInstrument()),
				import('$lib/typegpu/handTracker').then((m) => m.createHandTracker(base))
			]);
			instrument = inst;
			tracker = trk;
			audioSource = inst;
			audioKind = 'hands';
			handsOn = true;
		} catch (err) {
			console.error('Hand instrument failed to start', err);
			message =
				err instanceof DOMException ||
				(err instanceof Error && /permission|denied|not.?found/i.test(err.message))
					? describeMediaError(err, 'camera')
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

	function goFullscreen() {
		if (document.fullscreenElement) void document.exitFullscreen();
		else void frameEl?.requestFullscreen?.();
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

	function drawHands(points: Point[][], dark: boolean) {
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
		const line = dark ? 'rgba(255,255,255,0.75)' : 'rgba(20,20,60,0.75)';
		g.lineWidth = 2 * ratio;
		g.lineCap = 'round';
		points.forEach((hand, i) => {
			g.strokeStyle = i === 0 ? line : line;
			g.fillStyle = dark ? '#ffd166' : '#b3261e';
			const px = (p: Point) => ((p.x + 1) / 2) * w;
			const py = (p: Point) => ((1 - p.y) / 2) * h;
			g.beginPath();
			for (const [a, b] of BONES) {
				g.moveTo(px(hand[a]), py(hand[a]));
				g.lineTo(px(hand[b]), py(hand[b]));
			}
			g.stroke();
			for (const p of hand) {
				g.beginPath();
				g.arc(px(p), py(p), 3 * ratio, 0, Math.PI * 2);
				g.fill();
			}
		});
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
				count = mod.PARTICLE_COUNT;
				adapter = f.adapter;
				wgsl = f.wgsl;
				state = 'running';

				const root = document.documentElement;
				const isDark = () => root.getAttribute('data-theme') === 'dark';
				const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

				let hovering = false;
				let px = 0;
				let py = 0;
				const onMove = (e: PointerEvent) => {
					const r = canvas.getBoundingClientRect();
					px = ((e.clientX - r.left) / r.width) * 2 - 1;
					py = -(((e.clientY - r.top) / r.height) * 2 - 1);
					hovering = true;
				};
				const onLeave = () => (hovering = false);
				canvas.addEventListener('pointermove', onMove);
				canvas.addEventListener('pointerleave', onLeave);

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
				let hands: { lead: Hand | null; support: Hand | null } = { lead: null, support: null };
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

					// Hands: look, steady the guesses, play, and tell the particles.
					if (handsOn && tracker && cameraSource && instrument) {
						const seen = tracker.detect(cameraSource.video, aspect);
						if (seen) {
							hands = stabilizer.update(seen.hands);
							landmarks = seen.landmarks;
							drawHands(landmarks, isDark());
						}
						const { state: music, events } = performance_.update(hands, now / 1000);
						instrument.apply(music);
						for (const e of events as PerformanceEvent[]) {
							instrument.trigger(e);
							if (e.type === 'combo') showToast(e.label.toUpperCase(), 'combo');
							else showToast(e.label, 'action');
						}
						const pulls: HandPull[] = [];
						for (const h of [hands.lead, hands.support]) {
							if (h)
								pulls.push({ x: h.x, y: h.y, strength: h.gesture === 'Closed_Fist' ? 0.5 : 1 });
						}
						f.setHands(pulls);
						f.setEffects({
							boost: music.boost,
							freeze: music.freeze,
							hueSpin: music.hueSpin,
							playing: music.active
						});
						if (now - hudAt > 100) {
							hud = { lead: hands.lead, support: hands.support, music };
							hudAt = now;
						}
					} else if (overlay && landmarks.length) {
						landmarks = [];
						drawHands([], isDark());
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
					if (hovering) f.setTarget(px, py);
					else f.setTarget(Math.cos(orbit) * 0.55, Math.sin(orbit * 1.375) * 0.45);
					f.setDark(isDark());
					f.frame(reduced ? dt * 0.3 : dt);
				};
				raf = requestAnimationFrame(loop);

				cleanup = () => {
					cancelAnimationFrame(raf);
					io.disconnect();
					canvas.removeEventListener('pointermove', onMove);
					canvas.removeEventListener('pointerleave', onLeave);
					window.clearTimeout(toastTimer);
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

	const scaleName = (m: PerformanceState | null) => m?.scaleName ?? SCALES[0].name;
</script>

<SEO
	title="TypeGPU"
	description="A 100,000-particle simulation on the GPU, written in TypeScript with TypeGPU. It moves to your music through the microphone and gathers on your outline through the webcam."
	path="/typegpu"
/>

<div class="px-6 sm:px-8 py-2 bg-background text-foreground min-h-screen overflow-x-hidden">
	<header class="flex justify-between items-center p-2 sm:p-4 mx-auto z-50 relative gap-2">
		<nav class="flex-shrink-0">
			<a href={homeHref} class="internal-button text-sm px-3 py-2">« davis9001.dev</a>
		</nav>
		<div class="flex items-center gap-4">
			<ThemeSwitcher variant="inline" simpleToggle={true} />
		</div>
	</header>

	<main class="px-2 sm:p-9 flex-1">
		<div class="mx-auto max-w-5xl">
			<h1 class="text-3xl sm:text-4xl lg:text-5xl font-bold heading-title">TypeGPU</h1>
			<p class="text-lg intro">
				<a class="text-accent-link" href="https://docs.swmansion.com/TypeGPU/">TypeGPU</a> lets you write
				WebGPU shaders in TypeScript. This page runs 100,000 particles on your GPU. A compute shader moves
				them and a render shader draws them, and both are TypeScript functions that TypeGPU turns into
				WGSL. Move the pointer over the field to pull them along. Turn on the microphone and they dance
				to what they hear. Turn on the camera and they gather on your outline. Or play the page with your
				hands: your gestures make the music, and the particles follow your hands and the sound.
			</p>
			<p class="privacy">
				The microphone, the camera and the hand tracking all run in this tab only. Nothing is
				recorded or sent anywhere, and they stay off until you press a button.
			</p>
		</div>

		<div class="mx-auto max-w-5xl py-6">
			<div class="frame" bind:this={frameEl}>
				<canvas bind:this={canvas} class:hidden={state !== 'running'} aria-hidden="true"></canvas>
				<canvas bind:this={overlay} class="overlay" aria-hidden="true"></canvas>
				{#if toast}
					{#key toastKey}
						<p class="toast" class:combo={toastKind === 'combo'} role="status">{toast}</p>
					{/key}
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
				<div class="sources" role="group" aria-label="Sound, camera and hands">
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
					<button type="button" class="source" on:click={goFullscreen}>Fullscreen</button>
					{#if audioKind}
						<div class="meters" aria-hidden="true" title="Bass, mid, treble">
							<span style="--v:{meter.bass}"></span>
							<span style="--v:{meter.mid}"></span>
							<span style="--v:{meter.treble}"></span>
						</div>
					{/if}
				</div>
				<p class="message" role="status" aria-live="polite">{message}</p>

				{#if handsOn}
					<div class="hud" aria-live="off">
						<div>
							<h2>Lead hand <small>right side</small></h2>
							<p>
								{hud.lead ? GESTURE_LABEL[hud.lead.gesture] : 'show a hand'}
								{#if hud.lead && hud.music}· {midiName(hud.music.note)}{/if}
							</p>
						</div>
						<div>
							<h2>Support hand <small>left side</small></h2>
							<p>
								{hud.support ? GESTURE_LABEL[hud.support.gesture] : 'optional'}
								{#if hud.support && hud.music}· volume {Math.round(hud.music.volume * 100)}%{/if}
							</p>
						</div>
						<div>
							<h2>Music</h2>
							<p>
								{scaleName(hud.music)} · {hud.music?.chordName ?? 'Am'} · {hud.music?.bpm ?? 110} bpm
								· octave {hud.music?.octave ?? 0} · drums {hud.music?.drums ? 'on' : 'off'}
							</p>
						</div>
					</div>
				{/if}

				<details class="guide" open={!handsOn}>
					<summary>Hand gestures and combos</summary>
					<div class="guide-grid">
						<div>
							<h3>Lead hand (right side, or your only hand)</h3>
							<ul>
								<li><b>Move left and right</b>: pitch, snapped to the scale</li>
								<li><b>Move up and down</b>: brightness</li>
								<li><b>Open palm</b>: play the melody</li>
								<li><b>Fist</b>: silence</li>
								<li><b>Point up</b>: arpeggiate the chord</li>
								<li><b>Victory</b>: next chord</li>
								<li><b>Thumb up / down</b>: octave up / down</li>
								<li><b>I love you</b> (thumb, index and pinky out): drums on or off</li>
							</ul>
						</div>
						<div>
							<h3>Support hand (left side)</h3>
							<ul>
								<li><b>Height</b>: volume</li>
								<li><b>Left and right</b>: echo</li>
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
								<li><b>Prism</b>: point, then victory, then open palm, within three seconds</li>
								<li><b>Hype</b>: I love you with both hands</li>
								<li>
									<b>Freeze</b>: both fists. The sound loops in the echo and the particles hold
									still
								</li>
								<li><b>Swell</b>: both palms open. Pull your hands apart to open up the room</li>
							</ul>
						</div>
					</div>
				</details>

				<p class="stats" aria-live="off">
					{count.toLocaleString()} particles · {fps} fps{adapter ? ` · ${adapter}` : ''}
				</p>

				<div class="controls">
					<label>
						<span>Pull <output>{pull.toFixed(2)}</output></span>
						<input type="range" min="0" max="2" step="0.01" bind:value={pull} />
					</label>
					<label>
						<span>Swirl <output>{swirl.toFixed(2)}</output></span>
						<input type="range" min="0" max="2" step="0.01" bind:value={swirl} />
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
	</main>

	<SocialLinks />
	<Footer />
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
	.hud {
		margin-top: 1rem;
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr));
		gap: 0.75rem 1.5rem;
		padding: 0.75rem 1rem;
		border-radius: 0.5rem;
		background: hsla(var(--foreground), 0.06);
		border: 1px solid hsla(var(--foreground), 0.15);
	}
	.hud h2 {
		font-size: 0.8rem;
		font-weight: 700;
		text-transform: uppercase;
		letter-spacing: 0.05em;
		color: hsla(var(--foreground), 0.85);
	}
	.hud h2 small {
		font-weight: 400;
		text-transform: none;
		letter-spacing: 0;
	}
	.hud p {
		margin-top: 0.15rem;
		font-size: 1rem;
		font-variant-numeric: tabular-nums;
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
		min-width: 12rem;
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
