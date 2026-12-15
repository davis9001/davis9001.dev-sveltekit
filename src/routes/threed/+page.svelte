<script lang="ts">
	import { base } from '$app/paths';
	import ThemeSwitcher from '$lib/components/ThemeSwitcher.svelte';
	import SocialLinks from '$lib/components/SocialLinks.svelte';
	import Footer from '$lib/components/Footer.svelte';
	import SEO from '$lib/components/SEO.svelte';
	import ThreeCanvas from '$lib/components/three/ThreeCanvas.svelte';
	import { primeSpiral, torusKnot, waveField, galaxy } from '$lib/components/three/scenes';

	$: homeHref = base || '/';

	const scenes = [
		{
			id: 'primes',
			title: 'Primes on a spiral',
			build: primeSpiral,
			label:
				'Prime numbers plotted on a square spiral, each point lifted by the gap to the next prime',
			blurb:
				'Write the integers in a square spiral and mark the primes. They fall along diagonal lines that nobody expected. Here each prime is also lifted by the gap to the next one, and coloured from cool (a small gap) to warm (a large one). There are about 8,700 of them.'
		},
		{
			id: 'knot',
			title: 'Torus knot',
			build: torusKnot,
			label: 'A glossy purple torus knot lit by an orange and a blue light that follow the pointer',
			blurb:
				'A (2,3) torus knot with an iridescent clear-coat material, and two point lights, one warm and one cool, that follow your pointer across it.'
		},
		{
			id: 'waves',
			title: 'Wave field',
			build: waveField,
			label: 'A grid of columns whose heights follow three crossing sine waves',
			blurb:
				'1,936 columns drawn as one instanced mesh. Three sine waves cross, and each column takes its height and colour from where it sits on them. Move the pointer to turn the field.'
		},
		{
			id: 'galaxy',
			title: 'Galaxy',
			build: galaxy,
			label: 'Thirty thousand points arranged in four spiral arms',
			blurb:
				'30,000 points in four spiral arms, warm at the core and cool at the rim. The positions come from a small seeded random generator, so the galaxy is the same every time you load the page.'
		}
	];
</script>

<SEO
	title="Three.js"
	description="Four small Three.js scenes by David Monaghan: primes on a spiral, a torus knot, a wave field and a galaxy."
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
				Four small scenes. Each one is a single canvas, and each runs only while it is on screen.
				Move the pointer over a scene to tilt it. If your system asks for reduced motion, they hold
				still.
			</p>
		</div>

		<div class="mx-auto grid max-w-6xl grid-cols-1 gap-10 lg:grid-cols-2 py-6">
			{#each scenes as s, i (s.id)}
				<section class="scene" class:wide={i === 0} aria-labelledby="h-{s.id}">
					<h2 id="h-{s.id}" class="text-2xl font-bold">{s.title}</h2>
					<ThreeCanvas build={s.build} label={s.label} height={i === 0 ? 460 : 360} />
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
	.scene {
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
