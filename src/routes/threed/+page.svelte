<script lang="ts">
	import { base } from '$app/paths';
	import ThemeSwitcher from '$lib/components/ThemeSwitcher.svelte';
	import SocialLinks from '$lib/components/SocialLinks.svelte';
	import Footer from '$lib/components/Footer.svelte';
	import SEO from '$lib/components/SEO.svelte';
	import ThreeCanvas from '$lib/components/three/ThreeCanvas.svelte';
	import {
		primeSpiral,
		torusKnot,
		waveField,
		galaxy,
		lorenz,
		mandelbulb
	} from '$lib/components/three/scenes';

	$: homeHref = base || '/';

	const scenes = [
		{
			id: 'bulb',
			title: 'Mandelbulb',
			build: mandelbulb,
			label: 'A glowing ember-coloured Mandelbulb fractal, turning slowly',
			blurb:
				'The Mandelbrot set has a three-dimensional cousin. For each pixel a ray walks toward the shape, and a distance estimate tells it how far it may step without touching the surface. Nothing here is a mesh: the whole fractal is one fragment shader. The power is the exponent in z to the power n plus c. At 8 you get the classic bulb. Move it, and the shape grows and folds. It draws at a lower resolution than your screen, so it stays smooth on a laptop.'
		},
		{
			id: 'primes',
			title: 'Primes on a spiral',
			build: primeSpiral,
			label:
				'Prime numbers plotted on a square spiral, each point lifted by the gap to the next prime',
			blurb:
				'Write the integers in a square spiral and mark the primes. They fall along diagonal lines that nobody expected. Each prime is lifted by the gap to the next one, and coloured from cool (a small gap) to warm (a large one). There are about 8,700 of them. Switch to the Sacks spiral and the same primes bend into curves. Move the pointer over a point to read its number.'
		},
		{
			id: 'knot',
			title: 'Torus knot',
			build: torusKnot,
			label: 'A glossy purple torus knot lit by an orange and a blue light that follow the pointer',
			blurb:
				'A torus knot with an iridescent clear-coat material, and two point lights, one warm and one cool, that follow your pointer across it. The two numbers say how many times it winds the long way and the short way round the torus. Try the other knots.'
		},
		{
			id: 'waves',
			title: 'Wave field',
			build: waveField,
			label: 'A grid of columns whose heights follow three crossing sine waves',
			blurb:
				'1,936 columns drawn as one instanced mesh. Three sine waves cross, and each column takes its height and colour from where it sits on them.'
		},
		{
			id: 'galaxy',
			title: 'Galaxy',
			build: galaxy,
			label: 'Thirty thousand points arranged in four spiral arms',
			blurb:
				'30,000 points in spiral arms, warm at the core and cool at the rim. The positions come from a small seeded random generator, so the galaxy is the same every time you load the page, whatever the number of arms.'
		},
		{
			id: 'lorenz',
			title: 'Lorenz attractor',
			build: lorenz,
			label:
				'Three glowing paths of the Lorenz system that start a millionth apart, and part after a few seconds',
			blurb:
				'Three paths of the Lorenz equations, a model of air heated from below, start one millionth apart. For a few seconds they ride on top of each other and you see one path. Then they part, and each draws its own wing of the butterfly. Weather forecasts have a horizon for this reason. Turn the heat down and the path settles into a loop, or into one point. Move the pointer over the scene to read how far apart red and blue are.'
		}
	];
</script>

<SEO
	title="Three.js"
	description="Six Three.js scenes by David Monaghan that you can turn, zoom and change: primes on a spiral, a torus knot, a wave field, a galaxy, the Lorenz attractor and a ray-marched Mandelbulb."
	path="/threed"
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
			<h1 class="text-3xl sm:text-4xl lg:text-5xl font-bold heading-title">Three.js</h1>
			<p class="text-lg intro">
				Six small scenes. Each one is a single canvas, it is built only when you scroll to it, and
				it runs only while it is on screen.
			</p>
			<p class="text-base intro how">
				Drag a scene to turn it. Pinch, or hold Ctrl and scroll, to zoom. With the keyboard, Tab to
				a scene, then use the arrow keys, plus and minus, space to pause and 0 to put it back. The
				knobs under each scene change what it shows. If your system asks for reduced motion, the
				scenes start paused.
			</p>
		</div>

		<nav class="mx-auto max-w-5xl jump" aria-label="Scenes">
			{#each scenes as s (s.id)}
				<a href="#h-{s.id}" class="internal-button text-sm px-3 py-1.5">{s.title}</a>
			{/each}
		</nav>

		<div class="mx-auto grid max-w-6xl grid-cols-1 gap-10 lg:grid-cols-2 py-6">
			{#each scenes as s, i (s.id)}
				<section class="scene" class:wide={i < 2} aria-labelledby="h-{s.id}">
					<h2 id="h-{s.id}" class="text-2xl font-bold">{s.title}</h2>
					<ThreeCanvas
						build={s.build}
						label={s.label}
						name={s.id}
						height={i === 0 ? 520 : i === 1 ? 480 : 380}
					/>
					<p class="blurb">{s.blurb}</p>
				</section>
			{/each}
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
	.how {
		margin-top: 0.5rem;
		color: hsla(var(--foreground), 0.75);
	}
	.jump {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
		margin-top: 1rem;
	}
	.scene {
		scroll-margin-top: 1rem;
		display: flex;
		flex-direction: column;
		gap: 0.75rem;
	}
	.wide {
		grid-column: 1 / -1;
	}
	.blurb {
		line-height: 1.6;
		color: hsla(var(--foreground), 0.85);
		max-width: 46rem;
	}
</style>
