<script lang="ts">
	import { onMount } from 'svelte';
	import type * as ThreeNS from 'three';
	import type { Control, Orbit, SceneBuilder, SceneHandle, Three } from './types';

	export let build: SceneBuilder;
	export let label: string;
	export let height = 380;
	/** The file name of a saved picture. */
	export let name = 'scene';

	let outer: HTMLDivElement;
	let frame: HTMLDivElement;
	let canvas: HTMLCanvasElement;
	let failed = false;
	let lost = false;
	let ready = false;
	let paused = false;
	let full = false;
	let controls: Control[] = [];
	let tip: { text: string; x: number; y: number } | null = null;
	let saved = '';
	let handle: SceneHandle | null = null;

	const orbit: Orbit = { yaw: 0, pitch: 0, zoom: 1 };
	const ZOOM_MIN = 0.5;
	const ZOOM_MAX = 3;
	const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
	/** What the zoom is moving toward; `orbit.zoom` follows it. */
	let zoomTarget = 1;
	let spin = { yaw: 0, pitch: 0 };

	function resetView() {
		orbit.yaw = 0;
		orbit.pitch = 0;
		zoomTarget = 1;
		spin = { yaw: 0, pitch: 0 };
	}

	function togglePause() {
		paused = !paused;
	}

	async function toggleFull() {
		if (document.fullscreenElement) await document.exitFullscreen();
		else await outer.requestFullscreen?.();
	}

	let grab: (() => Promise<Blob | null>) | null = null;
	async function savePicture() {
		const blob = await grab?.();
		if (!blob) return;
		const a = document.createElement('a');
		a.href = URL.createObjectURL(blob);
		a.download = `${name}.png`;
		a.click();
		URL.revokeObjectURL(a.href);
		saved = 'Saved';
		window.setTimeout(() => (saved = ''), 1500);
	}

	function move(c: Control, value: number | string) {
		if (c.kind === 'range') c.value = Number(value);
		else if (c.kind === 'choice') c.value = String(value);
		controls = controls;
		handle?.set?.(c.id, value);
	}

	function onKey(e: KeyboardEvent) {
		if (e.ctrlKey || e.metaKey || e.altKey) return;
		const turn = 0.18;
		switch (e.key) {
			case 'ArrowLeft':
				orbit.yaw -= turn;
				break;
			case 'ArrowRight':
				orbit.yaw += turn;
				break;
			case 'ArrowUp':
				orbit.pitch = clamp(orbit.pitch - turn * 0.7, -1.2, 1.2);
				break;
			case 'ArrowDown':
				orbit.pitch = clamp(orbit.pitch + turn * 0.7, -1.2, 1.2);
				break;
			case '+':
			case '=':
				zoomTarget = clamp(zoomTarget * 1.2, ZOOM_MIN, ZOOM_MAX);
				break;
			case '-':
				zoomTarget = clamp(zoomTarget / 1.2, ZOOM_MIN, ZOOM_MAX);
				break;
			case '0':
				resetView();
				break;
			case ' ':
				togglePause();
				break;
			default:
				return;
		}
		e.preventDefault();
	}

	onMount(() => {
		let disposed = false;
		let teardown = () => {};
		const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
		paused = reducedMotion;
		const onFull = () => (full = document.fullscreenElement === outer);
		document.addEventListener('fullscreenchange', onFull);

		async function start() {
			let THREE: Three;
			try {
				THREE = await import('three');
			} catch {
				failed = true;
				return;
			}
			if (disposed) return;

			let renderer: ThreeNS.WebGLRenderer;
			try {
				renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
			} catch {
				failed = true;
				return;
			}
			let ratio = Math.min(window.devicePixelRatio || 1, 2);
			renderer.setPixelRatio(ratio);
			renderer.setClearColor(0x000000, 0);

			const scene = new THREE.Scene();
			const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 500);
			const pointer = { x: 0, y: 0 };
			const root = document.documentElement;
			const dark = () => root.getAttribute('data-theme') === 'dark';

			const h = build({ THREE, scene, camera, renderer, pointer, orbit, dark, reducedMotion });
			handle = h;
			if (h.pixelRatioCap) {
				ratio = Math.min(ratio, h.pixelRatioCap);
				renderer.setPixelRatio(ratio);
			}
			controls = (h.controls ?? []).map((c) => ({ ...c }));

			const resize = () => {
				const w = canvas.clientWidth || 1;
				const ht = canvas.clientHeight || 1;
				renderer.setSize(w, ht, false);
				camera.aspect = w / ht;
				// A narrow frame sees less across, so it sees more up and down: nothing is cut off at the sides.
				camera.fov =
					(2 * Math.atan(Math.tan((25 * Math.PI) / 180) * Math.max(1, 1.8 / camera.aspect)) * 180) /
					Math.PI;
				camera.updateProjectionMatrix();
			};
			resize();
			const ro = new ResizeObserver(resize);
			ro.observe(canvas);

			// Pointers. One that is down turns the scene; two zoom it.
			const down = new Map<number, { x: number; y: number }>();
			let pinchFrom = 0;
			let overCanvas = false;
			const toPointer = (e: PointerEvent) => {
				const r = canvas.getBoundingClientRect();
				pointer.x = ((e.clientX - r.left) / r.width) * 2 - 1;
				pointer.y = -(((e.clientY - r.top) / r.height) * 2 - 1);
				return r;
			};
			let tipAt = { x: 0, y: 0 };
			const onDown = (e: PointerEvent) => {
				if (e.pointerType === 'mouse' && e.button !== 0) return;
				canvas.setPointerCapture(e.pointerId);
				down.set(e.pointerId, { x: e.clientX, y: e.clientY });
				spin = { yaw: 0, pitch: 0 };
				if (down.size === 2) {
					const [a, b] = [...down.values()];
					pinchFrom = Math.hypot(a.x - b.x, a.y - b.y);
				}
				tip = null;
			};
			const onMove = (e: PointerEvent) => {
				const r = toPointer(e);
				overCanvas = true;
				tipAt = { x: e.clientX - r.left, y: e.clientY - r.top };
				const was = down.get(e.pointerId);
				if (!was) return;
				const dx = e.clientX - was.x;
				const dy = e.clientY - was.y;
				down.set(e.pointerId, { x: e.clientX, y: e.clientY });
				if (down.size === 2) {
					const [a, b] = [...down.values()];
					const now = Math.hypot(a.x - b.x, a.y - b.y);
					if (pinchFrom > 0) zoomTarget = clamp(zoomTarget * (now / pinchFrom), ZOOM_MIN, ZOOM_MAX);
					pinchFrom = now;
					return;
				}
				orbit.yaw += dx * 0.008;
				orbit.pitch = clamp(orbit.pitch + dy * 0.006, -1.2, 1.2);
				// What is left of the drag keeps the scene turning for a moment after it lets go.
				spin = { yaw: dx * 0.008 * 60, pitch: dy * 0.006 * 60 };
			};
			const onUp = (e: PointerEvent) => {
				down.delete(e.pointerId);
				pinchFrom = 0;
			};
			const onLeave = (e: PointerEvent) => {
				if (down.has(e.pointerId)) return;
				overCanvas = false;
				pointer.x = 0;
				pointer.y = 0;
				tip = null;
			};
			// Scrolling the page must not zoom the scene by accident: only Ctrl or Cmd and the wheel do.
			const onWheel = (e: WheelEvent) => {
				if (!e.ctrlKey && !e.metaKey) return;
				e.preventDefault();
				zoomTarget = clamp(zoomTarget * Math.exp(-e.deltaY * 0.0015), ZOOM_MIN, ZOOM_MAX);
			};
			canvas.addEventListener('pointerdown', onDown);
			canvas.addEventListener('pointermove', onMove);
			canvas.addEventListener('pointerup', onUp);
			canvas.addEventListener('pointercancel', onUp);
			canvas.addEventListener('pointerleave', onLeave);
			canvas.addEventListener('wheel', onWheel, { passive: false });

			let visible = true;
			const io = new IntersectionObserver(([entry]) => (visible = entry.isIntersecting), {
				rootMargin: '80px'
			});
			io.observe(canvas);

			grab = async () => {
				// Draw, and copy in the same task: the picture is still in the buffer.
				renderer.render(scene, camera);
				const flat = document.createElement('canvas');
				flat.width = canvas.width;
				flat.height = canvas.height;
				const g = flat.getContext('2d');
				if (!g) return null;
				g.fillStyle = getComputedStyle(document.body).backgroundColor || '#000';
				g.fillRect(0, 0, flat.width, flat.height);
				g.drawImage(canvas, 0, 0);
				return new Promise((done) => flat.toBlob(done, 'image/png'));
			};

			let raf = 0;
			let last = performance.now();
			let running = 0;
			let slow = 0;
			let cooldown = 0;
			let hoverText: string | null = null;
			const frame_ = (now: number) => {
				raf = requestAnimationFrame(frame_);
				if (!visible || document.hidden) {
					last = now;
					return;
				}
				const dt = Math.min((now - last) / 1000, 0.1);
				last = now;
				if (!paused) running += dt;

				// Turn that was thrown fades out; the zoom eases to where it was asked to go.
				if (down.size === 0) {
					orbit.yaw += spin.yaw * dt;
					orbit.pitch = clamp(orbit.pitch + spin.pitch * dt, -1.2, 1.2);
					const k = Math.exp(-3.2 * dt);
					spin = { yaw: spin.yaw * k, pitch: spin.pitch * k };
				}
				const z = orbit.zoom + (zoomTarget - orbit.zoom) * (1 - Math.exp(-10 * dt));
				if (Math.abs(z - orbit.zoom) > 1e-4) {
					orbit.zoom = z;
					camera.zoom = z;
					camera.updateProjectionMatrix();
				}

				h.update(running, dt);
				renderer.render(scene, camera);

				// A slow device gets fewer pixels, not a slow page.
				slow = slow * 0.95 + dt * 0.05;
				cooldown -= dt;
				if (slow > 0.032 && ratio > 1 && cooldown <= 0) {
					ratio = Math.max(1, ratio - 0.25);
					renderer.setPixelRatio(ratio);
					resize();
					cooldown = 2;
				}

				if (h.hover && overCanvas && down.size === 0) {
					const text = h.hover(pointer.x, pointer.y);
					if (text !== hoverText) {
						hoverText = text;
						tip = text ? { text, x: tipAt.x, y: tipAt.y } : null;
					} else if (tip) {
						tip.x = tipAt.x;
						tip.y = tipAt.y;
						tip = tip;
					}
				}
			};
			raf = requestAnimationFrame(frame_);
			ready = true;

			teardown = () => {
				cancelAnimationFrame(raf);
				ro.disconnect();
				io.disconnect();
				canvas.removeEventListener('pointerdown', onDown);
				canvas.removeEventListener('pointermove', onMove);
				canvas.removeEventListener('pointerup', onUp);
				canvas.removeEventListener('pointercancel', onUp);
				canvas.removeEventListener('pointerleave', onLeave);
				canvas.removeEventListener('wheel', onWheel);
				h.dispose?.();
				scene.traverse((obj) => {
					const o = obj as ThreeNS.Mesh;
					o.geometry?.dispose?.();
					const m = o.material as ThreeNS.Material | ThreeNS.Material[] | undefined;
					if (Array.isArray(m)) m.forEach((x) => x.dispose());
					else m?.dispose?.();
				});
				renderer.dispose();
				grab = null;
				handle = null;
				ready = false;
			};
		}

		// The scene is only built when it is about to be seen, so a page of scenes starts fast.
		const first = new IntersectionObserver(
			([entry]) => {
				if (!entry.isIntersecting) return;
				first.disconnect();
				void start();
			},
			{ rootMargin: '300px' }
		);
		first.observe(canvas);

		// A lost WebGL context takes every buffer with it. The scene is built again when it returns.
		const onLost = (e: Event) => {
			e.preventDefault();
			lost = true;
			teardown();
		};
		const onRestored = () => {
			lost = false;
			void start();
		};
		canvas.addEventListener('webglcontextlost', onLost);
		canvas.addEventListener('webglcontextrestored', onRestored);

		return () => {
			disposed = true;
			first.disconnect();
			document.removeEventListener('fullscreenchange', onFull);
			canvas.removeEventListener('webglcontextlost', onLost);
			canvas.removeEventListener('webglcontextrestored', onRestored);
			teardown();
		};
	});
</script>

<div class="three" class:full bind:this={outer}>
	<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
	<div
		class="three-frame"
		bind:this={frame}
		role="application"
		aria-roledescription="3D scene"
		aria-label="{label}. Arrow keys turn it, plus and minus zoom it, space pauses it, 0 puts it back."
		tabindex="0"
		style={full ? '' : `height:${height}px`}
		on:keydown={onKey}
	>
		{#if failed}
			<p class="three-fallback">This scene needs WebGL, and the browser could not start it.</p>
		{:else if lost}
			<p class="three-fallback">The graphics card dropped this scene. It comes back by itself.</p>
		{:else if !ready}
			<p class="three-fallback quiet">Loading…</p>
		{/if}
		<canvas bind:this={canvas} aria-hidden="true" class:hidden={failed}></canvas>
		{#if tip}
			<div class="tip" style="left:{tip.x + 14}px;top:{tip.y + 14}px">{tip.text}</div>
		{/if}
	</div>
	{#if ready}
		<div class="tools">
			<button type="button" class="tb" on:click={togglePause} aria-pressed={paused}>
				{paused ? 'Play' : 'Pause'}
			</button>
			<button type="button" class="tb" on:click={resetView}>Reset view</button>
			<button type="button" class="tb" on:click={savePicture}>{saved || 'Save picture'}</button>
			<button type="button" class="tb" on:click={toggleFull}>
				{full ? 'Exit full screen' : 'Full screen'}
			</button>
		</div>
	{/if}
	{#if controls.length}
		<div class="controls" role="group" aria-label="Controls for {label}">
			{#each controls as c (c.id)}
				{#if c.kind === 'range'}
					<label class="knob">
						<span>{c.label}</span>
						<input
							type="range"
							min={c.min}
							max={c.max}
							step={c.step}
							value={c.value}
							on:input={(e) => move(c, e.currentTarget.value)}
						/>
					</label>
				{:else if c.kind === 'choice'}
					<label class="knob">
						<span>{c.label}</span>
						<select value={c.value} on:change={(e) => move(c, e.currentTarget.value)}>
							{#each c.options as o (o.value)}
								<option value={o.value}>{o.label}</option>
							{/each}
						</select>
					</label>
				{:else}
					<button type="button" class="tb solid" on:click={() => handle?.set?.(c.id, 1)}>
						{c.label}
					</button>
				{/if}
			{/each}
		</div>
	{/if}
</div>

<style>
	.three {
		position: relative;
		display: flex;
		flex-direction: column;
		gap: 0.6rem;
		background: hsl(var(--background));
	}
	.three-frame {
		position: relative;
		width: 100%;
		border-radius: 0.75rem;
		overflow: hidden;
		background: hsla(var(--foreground), 0.05);
		border: 1px solid hsla(var(--foreground), 0.12);
		cursor: grab;
	}
	.three-frame:active {
		cursor: grabbing;
	}
	.three-frame:focus-visible {
		outline: 2px solid hsl(var(--foreground));
		outline-offset: 2px;
	}
	.full {
		padding: 0.75rem;
		height: 100%;
	}
	.full .three-frame {
		flex: 1;
		min-height: 0;
	}
	canvas {
		display: block;
		width: 100%;
		height: 100%;
		/* A drag along the page turns the scene; a drag across it still scrolls the page. */
		touch-action: pan-y;
	}
	.hidden {
		display: none;
	}
	.three-fallback {
		position: absolute;
		inset: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		padding: 1rem;
		text-align: center;
		color: hsla(var(--foreground), 0.85);
	}
	.quiet {
		color: hsla(var(--foreground), 0.55);
	}
	.tip {
		position: absolute;
		pointer-events: none;
		padding: 0.25rem 0.5rem;
		font-size: 0.8rem;
		border-radius: 0.4rem;
		white-space: nowrap;
		background: hsla(var(--background), 0.92);
		border: 1px solid hsla(var(--foreground), 0.25);
		color: hsl(var(--foreground));
	}
	.tools {
		display: flex;
		flex-wrap: wrap;
		gap: 0.35rem;
	}
	.tb {
		font-size: 0.75rem;
		line-height: 1;
		padding: 0.45rem 0.6rem;
		border-radius: 0.45rem;
		cursor: pointer;
		color: hsl(var(--foreground));
		background: hsla(var(--background), 0.8);
		border: 1px solid hsla(var(--foreground), 0.22);
		backdrop-filter: blur(6px);
	}
	.tb:hover,
	.tb:focus-visible {
		border-color: hsla(var(--foreground), 0.6);
	}
	.tb.solid {
		align-self: flex-end;
	}
	/* With a mouse the buttons float over the scene and show when it is hovered or has focus.
	   On a touch screen they sit under it, where a thumb does not cover the picture. */
	@media (hover: hover) {
		.tools {
			position: absolute;
			top: 0.5rem;
			right: 0.5rem;
			justify-content: flex-end;
			opacity: 0;
			transition: opacity 0.15s;
		}
		.full .tools {
			top: 1.25rem;
			right: 1.25rem;
		}
		.three-frame:hover + .tools,
		.three-frame:focus-within + .tools,
		.tools:hover,
		.tools:focus-within {
			opacity: 1;
		}
	}
	.controls {
		display: flex;
		flex-wrap: wrap;
		gap: 0.6rem 1.25rem;
		align-items: flex-end;
		font-size: 0.85rem;
	}
	.knob {
		display: flex;
		flex-direction: column;
		gap: 0.2rem;
		min-width: 9rem;
		color: hsla(var(--foreground), 0.85);
	}
	.knob input[type='range'] {
		width: 100%;
		accent-color: hsl(var(--foreground));
	}
	.knob select {
		padding: 0.3rem 0.4rem;
		border-radius: 0.4rem;
		color: hsl(var(--foreground));
		background: hsla(var(--foreground), 0.06);
		border: 1px solid hsla(var(--foreground), 0.22);
	}
</style>
