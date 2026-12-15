<script lang="ts">
	import { onMount } from 'svelte';
	import { base } from '$app/paths';
	import ThemeSwitcher from '$lib/components/ThemeSwitcher.svelte';
	import SocialLinks from '$lib/components/SocialLinks.svelte';
	import Footer from '$lib/components/Footer.svelte';
	import SEO from '$lib/components/SEO.svelte';
	import type { ParticleField } from '$lib/typegpu/particleField';
	import type { AudioSource, CameraSource } from '$lib/typegpu/media';
	import { describeMediaError } from '$lib/typegpu/mediaErrors';
	import { AudioAnalyzer } from '$lib/typegpu/audioAnalysis';
	import { CameraField, gridFor } from '$lib/typegpu/cameraField';

	$: homeHref = base || '/';

	let canvas: HTMLCanvasElement;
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

	// Sound and camera. Both are off until the visitor turns them on.
	type Busy = '' | 'mic' | 'demo' | 'camera';
	let audioKind: '' | 'mic' | 'demo' = '';
	let cameraOn = false;
	let busy: Busy = '';
	let message = '';
	let meter = { bass: 0, mid: 0, treble: 0 };
	let audioSource: AudioSource | null = null;
	let cameraSource: CameraSource | null = null;
	const analyzer = new AudioAnalyzer();
	const cameraField = new CameraField();
	let media: typeof import('$lib/typegpu/media') | null = null;

	// With the camera on, the particles follow you more than the wandering target.
	$: field?.setControls({ pull: cameraOn ? pull * 0.35 : pull, swirl, size, trail, reactivity });

	const loadMedia = async () => (media ??= await import('$lib/typegpu/media'));

	function stopAudio() {
		audioSource?.stop();
		audioSource = null;
		audioKind = '';
		analyzer.reset();
		field?.setAudio(null);
		meter = { bass: 0, mid: 0, treble: 0 };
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

	function stopCamera() {
		cameraSource?.stop();
		cameraSource = null;
		cameraOn = false;
		cameraField.reset();
		field?.setCamera(null);
	}

	async function toggleCamera() {
		if (busy) return;
		message = '';
		if (cameraOn) return stopCamera();
		busy = 'camera';
		try {
			const m = await loadMedia();
			cameraSource = await m.startCamera();
			cameraField.reset();
			cameraOn = true;
		} catch (err) {
			message = describeMediaError(err, 'camera');
		} finally {
			busy = '';
		}
	}

	function goFullscreen() {
		if (document.fullscreenElement) void document.exitFullscreen();
		else void frameEl?.requestFullscreen?.();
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

					if (cameraSource && now - camAt > 33) {
						camAt = now;
						const { cols, rows } = gridFor(canvas.clientWidth / Math.max(canvas.clientHeight, 1));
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
					stopAudio();
					stopCamera();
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
				to what they hear: bass sends out a shock wave, mid tones make them swirl, treble makes them shimmer.
				Turn on the camera and they gather on your outline and on whatever moves.
			</p>
			<p class="privacy">
				The microphone and the camera are read in this tab only. Nothing is recorded or sent
				anywhere, and both stay off until you press a button.
			</p>
		</div>

		<div class="mx-auto max-w-5xl py-6">
			<div class="frame" bind:this={frameEl}>
				<canvas bind:this={canvas} class:hidden={state !== 'running'} aria-hidden="true"></canvas>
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
				<div class="sources" role="group" aria-label="Sound and camera">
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
	.source.on {
		background: var(--color-primary);
		border-color: var(--color-primary);
		color: #fff;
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
