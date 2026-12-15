<script lang="ts">
	import { onMount } from 'svelte';
	import type * as ThreeNS from 'three';
	import type { SceneBuilder, Three } from './types';

	export let build: SceneBuilder;
	export let label: string;
	export let height = 380;

	let canvas: HTMLCanvasElement;
	let failed = false;

	onMount(() => {
		let disposed = false;
		let cleanup = () => {};

		(async () => {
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
			renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
			renderer.setClearColor(0x000000, 0);

			const scene = new THREE.Scene();
			const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 500);
			const pointer = { x: 0, y: 0 };
			const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
			const root = document.documentElement;
			const dark = () => root.getAttribute('data-theme') === 'dark';

			const handle = build({ THREE, scene, camera, renderer, pointer, dark, reducedMotion });

			const resize = () => {
				const w = canvas.clientWidth || 1;
				const h = canvas.clientHeight || 1;
				renderer.setSize(w, h, false);
				camera.aspect = w / h;
				camera.updateProjectionMatrix();
			};
			resize();
			const ro = new ResizeObserver(resize);
			ro.observe(canvas);

			const onMove = (e: PointerEvent) => {
				const r = canvas.getBoundingClientRect();
				pointer.x = ((e.clientX - r.left) / r.width) * 2 - 1;
				pointer.y = -(((e.clientY - r.top) / r.height) * 2 - 1);
			};
			const onLeave = () => {
				pointer.x = 0;
				pointer.y = 0;
			};
			canvas.addEventListener('pointermove', onMove);
			canvas.addEventListener('pointerleave', onLeave);

			let visible = true;
			const io = new IntersectionObserver(([entry]) => {
				visible = entry.isIntersecting;
			});
			io.observe(canvas);

			let raf = 0;
			let last = performance.now();
			const frame = (now: number) => {
				raf = requestAnimationFrame(frame);
				if (!visible || document.hidden) {
					last = now;
					return;
				}
				const dt = Math.min((now - last) / 1000, 0.1);
				last = now;
				handle.update(now / 1000, dt);
				renderer.render(scene, camera);
			};
			raf = requestAnimationFrame(frame);

			cleanup = () => {
				cancelAnimationFrame(raf);
				ro.disconnect();
				io.disconnect();
				canvas.removeEventListener('pointermove', onMove);
				canvas.removeEventListener('pointerleave', onLeave);
				handle.dispose?.();
				scene.traverse((obj) => {
					const o = obj as ThreeNS.Mesh;
					o.geometry?.dispose?.();
					const m = o.material as ThreeNS.Material | ThreeNS.Material[] | undefined;
					if (Array.isArray(m)) m.forEach((x) => x.dispose());
					else m?.dispose?.();
				});
				renderer.dispose();
			};
		})();

		return () => {
			disposed = true;
			cleanup();
		};
	});
</script>

<div class="three-frame" role="img" aria-label={label} style="height:{height}px">
	{#if failed}
		<p class="three-fallback">This scene needs WebGL, and the browser could not start it.</p>
	{/if}
	<canvas bind:this={canvas} aria-hidden="true" class:hidden={failed}></canvas>
</div>

<style>
	.three-frame {
		position: relative;
		width: 100%;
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
</style>
