/// <reference types="@webgpu/types" />
import tgpu, { d, std, common } from 'typegpu';
import { seedParticles } from './seed';
import { CELL_FLOATS, MAX_CELLS } from './cameraField';
import type { AudioFeatures } from './audioAnalysis';
import { DEFAULT_COUNT, TIERS } from './quality';
import { GLYPH_PIECES, glyphPieces } from './glyphs';

/** Particles at the start. `setCount` changes it, up to `MAX_PARTICLES`. */
export const PARTICLE_COUNT = DEFAULT_COUNT;
export const MAX_PARTICLES = TIERS[TIERS.length - 1];
/** Landmarks MediaPipe gives for one hand. */
export const JOINTS = 21;
const WORKGROUP = 64;
const TRAIL_FORMAT = 'rgba16float' as const;
/** The glow is blurred at this fraction of the canvas size. */
const BLOOM_SCALE = 4;

export interface FieldControls {
	/** Strength of the pull toward the target. */
	pull: number;
	/** Strength of the sideways push that makes particles orbit the target. */
	swirl: number;
	/** Particle quad size, in screen-height units. */
	size: number;
	/** Seconds a trail takes to fade to half. 0 turns trails off. */
	trail: number;
	/** How strongly the sound moves the particles. 0 ignores it. */
	reactivity: number;
	/** Strength of the flow field that folds the particles into streams. */
	turbulence: number;
	/** Strength of the glow round bright places. Dark page only. */
	glow: number;
	/** Number of mirror segments of the kaleidoscope. 0 turns it off. */
	mirrors: number;
}

export interface FieldPoint {
	x: number;
	y: number;
}

/** A webcam frame turned into a field: see `CameraField`. */
export interface CameraFrame {
	cols: number;
	rows: number;
	/** `cols * rows` cells of `CELL_FLOATS` floats. */
	data: Float32Array;
}

/** A hand that pulls the particles. x and y are -1..1, `strength` 0..1. */
export interface HandPull {
	x: number;
	y: number;
	strength: number;
}

/** Looks the page can ask for on top of the sound and the camera. */
export interface FieldEffects {
	/** 0..1, a burst: harder shock wave and brighter particles. Fades by itself on the page's side. */
	boost: number;
	/** The particles hold still. */
	freeze: boolean;
	/** Spin the colour wheel. */
	hueSpin: boolean;
	/** A performer is playing, so use the vivid palette. */
	playing: boolean;
	/** 0..1, the flow runs wild and the colours race. */
	warp?: number;
}

/** Something for the particles to write. */
export interface GlyphMark {
	text: string;
	/** Where its middle is, in -1..1 on both axes. */
	x: number;
	y: number;
	/** How tall it is, in the same units (the field is 2 tall). */
	height: number;
	/** Whose it is. It takes that hand's colour: cool for the second hand, warm for the first. */
	by: 'support' | 'lead' | 'both';
}
/** The second hand, the first hand, and both: the order of the slots in the engine. */
const MARK_SLOTS = ['support', 'lead', 'both'] as const;

export interface ParticleField {
	/** Where the particles are pulled to, in -1..1 on both axes. */
	setTarget(x: number, y: number): void;
	setControls(c: FieldControls): void;
	setDark(dark: boolean): void;
	/** Sound features for this frame, or null when nothing is listening. */
	setAudio(a: AudioFeatures | null): void;
	/** Up to two hands that pull the particles. */
	setHands(hands: HandPull[]): void;
	/**
	 * The second hand and the first hand, in that order, as their 21 landmarks each in -1..1, or
	 * null for a hand that is not there. A share of the particles leaves the
	 * field and draws them: fingers, joints and palm.
	 */
	setSkeletons(hands: readonly (readonly FieldPoint[] | null | undefined)[]): void;
	/**
	 * Up to three things for the particles to write, each in its own place: one for the second hand,
	 * one for the first hand, and one for both. An empty list lets the particles go.
	 */
	setGlyphs(marks: readonly GlyphMark[]): void;
	/** How many particles to run, up to `MAX_PARTICLES`. */
	setCount(count: number): void;
	readonly count: number;
	/** Paint this colour (0..1 each) behind the particles, or null to leave the canvas see-through. */
	setBackdrop(rgb: [number, number, number] | null): void;
	setEffects(e: FieldEffects): void;
	/** The latest camera field, or null when the camera is off. */
	setCamera(frame: CameraFrame | null): void;
	/** Put the particles back where they started. */
	reset(): void;
	/** Advance by `dt` seconds and draw. */
	frame(dt: number): void;
	/** The WGSL that TypeGPU generated for the update pass. */
	wgsl: string;
	/** Name of the GPU adapter, when the browser shares it. */
	adapter: string;
	destroy(): void;
}

export async function createParticleField(canvas: HTMLCanvasElement): Promise<ParticleField> {
	const root = await tgpu.init();
	const context = root.configureContext({ canvas, alphaMode: 'premultiplied' });
	const format = navigator.gpu.getPreferredCanvasFormat();

	const Particle = d.struct({ pos: d.vec2f, vel: d.vec2f });
	// One cell of the camera field. Must match `CELL_FLOATS` (8 floats, 32 bytes).
	const Cell = d.struct({
		color: d.vec3f,
		presence: d.f32,
		grad: d.vec2f,
		luma: d.f32,
		pad: d.f32
	});
	const Params = d.struct({
		focus: d.vec2f,
		dt: d.f32,
		time: d.f32,
		aspect: d.f32,
		pull: d.f32,
		swirl: d.f32,
		size: d.f32,
		dark: d.f32,
		// Sound.
		bass: d.f32,
		mid: d.f32,
		treble: d.f32,
		beat: d.f32,
		hue: d.f32,
		vivid: d.f32,
		// Camera.
		cam: d.f32,
		cols: d.f32,
		rows: d.f32,
		// Trails.
		fade: d.f32,
		gain: d.f32,
		// Hands (x, y, strength) and effects.
		handA: d.vec3f,
		handB: d.vec3f,
		boost: d.f32,
		freeze: d.f32,
		hueShift: d.f32,
		// How many particles run, and what that does to their size and brightness.
		count: d.u32,
		sizeScale: d.f32,
		alphaScale: d.f32,
		turbulence: d.f32,
		// 0..1 for each of the two hand skeletons: is it there to be drawn.
		bound: d.vec2f,
		// 1 while there is a number or a letter to write.
		glyph: d.vec3f,
		// Glow and kaleidoscope.
		bloom: d.f32,
		mirror: d.f32,
		kaleido: d.f32,
		// One texel of the canvas (xy) and of the glow texture (zw).
		texel: d.vec4f,
		// Colour behind the particles (rgb) and whether to paint it (w).
		backdrop: d.vec4f
	});
	// The landmarks of hand A in xy and of hand B in zw, in field units.
	const Skeleton = d.struct({ joints: d.arrayOf(d.vec4f, JOINTS) });
	// The lines of the number or letter to write: one end in xy, the other in zw, in field units.
	const Glyph = d.struct({ pieces: d.arrayOf(d.vec4f, GLYPH_PIECES * MARK_SLOTS.length) });

	const particleBuffer = root.createBuffer(d.arrayOf(Particle, MAX_PARTICLES)).$usage('storage');
	const simulated = particleBuffer.as('mutable');
	const drawn = particleBuffer.as('readonly');
	const cellBuffer = root.createBuffer(d.arrayOf(Cell, MAX_CELLS)).$usage('storage');
	const cells = cellBuffer.as('readonly');
	const params = root.createUniform(Params);
	const skeleton = root.createUniform(Skeleton);
	const glyph = root.createUniform(Glyph);

	/** Index of the camera cell under a point of the field. Row 0 is the top. */
	const cellAt = (x: number, y: number) => {
		'use gpu';
		const u = std.clamp((x / params.$.aspect) * 0.5 + 0.5, 0, 0.9999);
		const v = std.clamp(0.5 - y * 0.5, 0, 0.9999);
		const cx = d.u32(std.floor(u * params.$.cols));
		const cy = d.u32(std.floor(v * params.$.rows));
		return cy * d.u32(params.$.cols) + cx;
	};

	const hash = (n: number) => {
		'use gpu';
		return std.fract(std.sin(n * 12.9898) * 43758.5453);
	};

	/**
	 * A flow that never piles particles up: the curl of a sum of waves, so it has no sources and no
	 * sinks. The waves are bent first, which breaks the regular pattern into streams and eddies.
	 */
	const flow = (x: number, y: number, t: number) => {
		'use gpu';
		const wx = x + 0.3 * std.sin(y * 1.7 + t * 0.21);
		const wy = y + 0.3 * std.cos(x * 1.3 - t * 0.17);
		const a1 = std.cos(2.1 * wx + 1.3 * wy + t * 0.31) * 0.4;
		const a2 = std.cos(-1.7 * wx + 2.9 * wy - t * 0.23) * 0.3;
		const a3 = std.cos(4.3 * wx - 3.1 * wy + t * 0.47) * 0.19;
		const a4 = std.cos(-5.9 * wx - 4.7 * wy - t * 0.61) * 0.13;
		return d.vec2f(
			a1 * 1.3 + a2 * 2.9 - a3 * 3.1 - a4 * 4.7,
			-(a1 * 2.1 - a2 * 1.7 + a3 * 4.3 - a4 * 5.9)
		);
	};

	/**
	 * 1 when particle `index` belongs to hand A, 2 for hand B, 3 when it writes the number or letter,
	 * 0 when it is free. One in eight for each hand, one in four for the writing.
	 */
	const handOf = (index: number) => {
		'use gpu';
		const slot = index % 8;
		let hand = d.u32(0);
		if (slot === 0 && params.$.bound.x > 0.5) {
			hand = 1;
		}
		if (slot === 4 && params.$.bound.y > 0.5) {
			hand = 2;
		}
		if (slot % 4 === 2) {
			const mark = std.intdiv(index, 4) % 3;
			if (mark === 0 && params.$.glyph.x > 0.5) {
				hand = 3;
			}
			if (mark === 1 && params.$.glyph.y > 0.5) {
				hand = 4;
			}
			if (mark === 2 && params.$.glyph.z > 0.5) {
				hand = 5;
			}
		}
		return hand;
	};

	// One thread per particle: accelerate toward the target, ride the flow, follow the camera's
	// slope, kick on the beat, add a sideways push, damp, move, and bounce off the walls. A particle
	// that belongs to a hand is pulled to its own place on that hand instead.
	const update = tgpu.computeFn({
		workgroupSize: [WORKGROUP],
		in: { gid: d.builtin.globalInvocationId }
	})(({ gid }) => {
		'use gpu';
		if (gid.x >= params.$.count) {
			return;
		}
		const p = simulated.$[gid.x];
		const dx = params.$.focus.x * params.$.aspect - p.pos.x;
		const dy = params.$.focus.y - p.pos.y;
		const r2 = dx * dx + dy * dy + 0.03;
		const inv = 1 / std.sqrt(r2);
		const dirX = dx * inv;
		const dirY = dy * inv;
		const pull = (params.$.pull * (1 + params.$.bass * 1.6)) / r2;
		const side = params.$.swirl * (1 + params.$.mid * 2.2) * inv;
		let vx = d.f32(p.vel.x);
		let vy = d.f32(p.vel.y);
		const dt = params.$.dt;
		const idx = d.f32(gid.x);

		// A particle of a hand: find its place on a finger bone or on the palm, and spring to it.
		const hand = handOf(gid.x);
		let free = d.f32(1);
		let grip = d.f32(0);
		if (hand >= 3) {
			// A particle of the writing: its own piece of a line, and its own place along it.
			const which =
				(hand - 3) * GLYPH_PIECES + d.u32(std.floor(hash(idx * 0.731 + 3.1) * GLYPH_PIECES));
			const piece = glyph.$.pieces[which];
			const along = hash(idx * 1.913 + 7.7);
			const tx = std.mix(piece.x, piece.z, along) + (hash(idx * 3.119 + 5.9) - 0.5) * 0.028;
			const ty = std.mix(piece.y, piece.w, along) + (hash(idx * 2.377 + 1.3) - 0.5) * 0.028;
			vx += (tx - p.pos.x) * 200 * dt;
			vy += (ty - p.pos.y) * 200 * dt;
			free = 0.1;
			grip = 14;
		}
		if (hand === 1 || hand === 2) {
			const h1 = hash(idx * 0.731 + 3.1);
			const f5 = hash(idx * 1.913 + 7.7) * 5;
			const s3 = hash(idx * 2.377 + 1.3) * 3;
			const h4 = hash(idx * 3.119 + 5.9);
			// Three landmarks and their weights. A finger bone uses two; the palm uses the wrist and
			// the knuckles of the index and little fingers.
			let ia = d.u32(0);
			let ib = d.u32(5);
			let ic = d.u32(17);
			const spread = std.sqrt(std.fract(s3));
			let wa = 1 - spread;
			let wb = spread * (1 - std.fract(f5));
			let wc = spread * std.fract(f5);
			if (h1 < 0.72) {
				ia = 1 + d.u32(std.floor(f5)) * 4 + d.u32(std.floor(s3));
				ib = ia + 1;
				ic = 0;
				wb = std.fract(s3);
				wa = 1 - wb;
				wc = 0;
			}
			const mixed = std.add(
				std.add(std.mul(wa, skeleton.$.joints[ia]), std.mul(wb, skeleton.$.joints[ib])),
				std.mul(wc, skeleton.$.joints[ic])
			);
			const span = std.sub(skeleton.$.joints[9], skeleton.$.joints[0]);
			let place = d.vec2f(mixed.xy);
			let size = std.length(span.xy);
			if (hand === 2) {
				place = d.vec2f(mixed.zw);
				size = std.length(span.zw);
			}
			// Spread across the width of the finger, so the hand has some flesh.
			const tx = place.x + (h4 - 0.5) * size * 0.2;
			const ty = place.y + (std.fract(f5 * 7.31) - 0.5) * size * 0.2;
			vx += (tx - p.pos.x) * 260 * dt;
			vy += (ty - p.pos.y) * 260 * dt;
			free = 0.12;
			grip = 16;
		}

		let ax = dirX * pull - dirY * side;
		let ay = dirY * pull + dirX * side;

		// The flow field. Mid tones stir it harder.
		const stream = flow(p.pos.x, p.pos.y, params.$.time);
		const stir = params.$.turbulence * (1 + params.$.mid * 1.5) * 0.6;
		ax += stream.x * stir;
		ay += stream.y * stir;

		// Bass hit: a shock wave that pushes outward from the focus. It is strongest a little way out
		// and dies with distance, so it reads as a ripple and does not empty the middle of the field.
		const shock = std.max(params.$.beat, params.$.boost) * 30 * std.exp(-r2 * 2.2) * inv;
		ax -= dirX * shock * r2;
		ay -= dirY * shock * r2;

		// A soft edge: past most of the way out, a pull back to the middle. It keeps the particles
		// together as one body with dark space round it, in place of a field that fills the frame.
		const qx = p.pos.x / params.$.aspect;
		const out = std.sqrt(qx * qx + p.pos.y * p.pos.y);
		const hold = std.smoothstep(0.5, 1, out) * 2.4;
		ax -= p.pos.x * hold;
		ay -= p.pos.y * hold;

		// Treble: every particle shivers a little.
		const jx = hash(idx + params.$.time * 61.7) - 0.5;
		const jy = hash(idx * 1.37 + params.$.time * 43.1) - 0.5;
		ax += jx * params.$.treble * 5;
		ay += jy * params.$.treble * 5;

		// Hands: each one is another attractor with its own swirl.
		const ha = params.$.handA;
		if (ha.z > 0) {
			const hx = ha.x * params.$.aspect - p.pos.x;
			const hy = ha.y - p.pos.y;
			const hr2 = hx * hx + hy * hy + 0.02;
			const hinv = 1 / std.sqrt(hr2);
			ax += (hx * hinv * (2.6 / hr2) - hy * hinv * 1.1) * ha.z;
			ay += (hy * hinv * (2.6 / hr2) + hx * hinv * 1.1) * ha.z;
		}
		const hb = params.$.handB;
		if (hb.z > 0) {
			const hx = hb.x * params.$.aspect - p.pos.x;
			const hy = hb.y - p.pos.y;
			const hr2 = hx * hx + hy * hy + 0.02;
			const hinv = 1 / std.sqrt(hr2);
			ax += (hx * hinv * (2.6 / hr2) - hy * hinv * 1.1) * hb.z;
			ay += (hy * hinv * (2.6 / hr2) + hx * hinv * 1.1) * hb.z;
		}

		// Camera: climb the slope of presence, and slow down where there is something to sit on.
		let settle = d.f32(0);
		if (params.$.cam > 0) {
			const cell = cells.$[cellAt(p.pos.x, p.pos.y)];
			ax += cell.grad.x * 150 * params.$.cam;
			ay += cell.grad.y * 150 * params.$.cam;
			settle = cell.presence * params.$.cam;
		}
		vx += ax * free * dt;
		vy += ay * free * dt;

		const damp = std.max(1 - (0.18 + settle * 3.2 + params.$.freeze * 5 + grip) * dt, 0);
		vx *= damp;
		vy *= damp;
		let x = d.f32(p.pos.x + vx * dt);
		let y = d.f32(p.pos.y + vy * dt);
		const wall = params.$.aspect;
		if (x > wall || x < -wall) {
			x = std.clamp(x, -wall, wall);
			vx *= -0.5;
		}
		if (y > 1 || y < -1) {
			y = std.clamp(y, -1, 1);
			vy *= -0.5;
		}
		p.pos = d.vec2f(x, y);
		p.vel = d.vec2f(vx, vy);
	});

	const updatePipeline = root.createComputePipeline({ compute: update });

	const additive = {
		color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
		alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' }
	} as const;
	const over = {
		color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
		alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' }
	} as const;

	// Each particle is a quad drawn as a 4-vertex strip into the trail texture. The quad is turned
	// to face the way the particle moves and stretched with its speed, so fast particles are streaks.
	const makeParticlePipeline = (blend: typeof additive | typeof over) =>
		root.createRenderPipeline({
			vertex: ({ $vertexIndex: vid, $instanceIndex: iid }) => {
				'use gpu';
				const p = drawn.$[iid];
				const cx = d.f32(vid % 2) * 2 - 1;
				const cy = d.f32(std.intdiv(vid, 2)) * 2 - 1;
				const speed = std.length(p.vel);
				const kind = handOf(iid);
				const held = std.min(d.f32(kind), 1);
				// Whose particle it is: 0 for the second hand and its writing, 1 for the first hand and
				// its writing, and half way for what both hands write together.
				let written = d.f32(0);
				let side = d.f32(0);
				if (kind === 2 || kind === 4) {
					side = 1;
				}
				if (kind >= 3) {
					written = 1;
				}
				if (kind === 5) {
					side = 0.5;
				}
				const half =
					params.$.size *
					params.$.sizeScale *
					(0.7 + std.clamp(speed, 0, 1.5) * 0.2) *
					(1 + params.$.treble * 0.5) *
					(1 + held * 0.1);
				let dirX = d.f32(1);
				let dirY = d.f32(0);
				if (speed > 0.0001) {
					dirX = p.vel.x / speed;
					dirY = p.vel.y / speed;
				}
				const stretch = 1 + std.clamp(speed * 1.5, 0, 2.5) * (1 - held);
				const ox = dirX * cx * half * stretch - dirY * cy * half;
				const oy = dirY * cx * half * stretch + dirX * cy * half;
				// What the camera sees under this particle (rgb) and how much it matters (w).
				let seen = d.vec4f(0, 0, 0, 0);
				if (params.$.cam > 0) {
					const cell = cells.$[cellAt(p.pos.x, p.pos.y)];
					seen = d.vec4f(cell.color, std.clamp(0.25 + cell.presence, 0, 1) * params.$.cam);
				}
				return {
					$position: d.vec4f((p.pos.x + ox) / params.$.aspect, p.pos.y + oy, 0, 1),
					uv: d.vec2f(cx, cy),
					speed,
					tint: d.f32(iid % 997) / 997,
					// How far out the particle is: the colour turns with it, so the body has bands.
					ring: std.sqrt(
						(p.pos.x * p.pos.x) / (params.$.aspect * params.$.aspect) + p.pos.y * p.pos.y
					),
					held,
					written,
					side,
					// A streak covers more of the screen, so each part of it is dimmer by as much.
					thin: 1 / stretch,
					seen
				};
			},
			fragment: ({ uv, speed, tint, ring, held, written, side, thin, seen }) => {
				'use gpu';
				const d2 = uv.x * uv.x + uv.y * uv.y;
				const soft = 1 - std.smoothstep(0, 1, d2);
				const t = std.clamp(speed * 0.9, 0, 1);
				const dark = params.$.dark;
				// Plain look: slow blue to fast orange (dark page), deep blue to red (light page).
				const slowC = std.mix(d.vec3f(0.1, 0.18, 0.75), d.vec3f(0.35, 0.8, 1), dark);
				const fastC = std.mix(d.vec3f(0.78, 0.1, 0.2), d.vec3f(1, 0.55, 0.2), dark);
				const plain = std.mix(slowC, fastC, t);
				// Vivid look: a cosine palette that the sound's brightness steers round the colour wheel.
				const phase = params.$.hue + params.$.hueShift + t * 0.3 + tint * 0.12 - ring * 0.3;
				const angle = std.mul(6.28318, std.add(d.vec3f(phase), d.vec3f(0, 0.33, 0.67)));
				const wheel = std.add(d.vec3f(0.5), std.mul(0.5, std.cos(angle)));
				const vivid = std.mul(wheel, std.mix(0.78, 1, dark));
				let rgb = std.mix(plain, vivid, params.$.vivid);
				rgb = std.mix(rgb, std.mix(seen.xyz, rgb, 0.25), std.clamp(seen.w, 0, 1));
				// The particles of a hand, and what it writes, take that hand's colour, so two hands read
				// as two players: cool for the second hand and warm for the first.
				const cool = std.mix(d.vec3f(0, 0.26, 0.62), d.vec3f(0.5, 0.86, 1), dark);
				const warm = std.mix(d.vec3f(0.62, 0.2, 0), d.vec3f(1, 0.8, 0.5), dark);
				const own = std.mix(cool, warm, side);
				rgb = std.mix(rgb, own, held * 0.75);
				// The writing is lit plainer still: toward white on a dark page, toward black on a light one.
				const ink = std.mix(d.vec3f(0.05, 0.03, 0.12), d.vec3f(1, 1, 1), dark);
				rgb = std.mix(rgb, ink, written * 0.45);
				// Scaled by the frame time so the picture is as bright at 144 fps as at 30.
				const alpha =
					soft *
					thin *
					std.mix(0.3, 0.05, dark) *
					params.$.alphaScale *
					std.clamp(params.$.dt * 30, 0.05, 2) *
					(1 + params.$.boost * 0.8) *
					(1 + held * 2.2);
				return d.vec4f(std.mul(rgb, alpha), alpha);
			},
			primitive: { topology: 'triangle-strip' },
			targets: { format: TRAIL_FORMAT, blend }
		});
	const glow = makeParticlePipeline(additive);
	const solid = makeParticlePipeline(over);

	// Fade the trail a little each frame by scaling what is already there.
	const fadePipeline = root.createRenderPipeline({
		vertex: common.fullScreenTriangle,
		fragment: () => {
			'use gpu';
			return d.vec4f(0, 0, 0, params.$.fade);
		},
		targets: {
			format: TRAIL_FORMAT,
			blend: {
				color: { srcFactor: 'zero', dstFactor: 'one-minus-src-alpha', operation: 'add' },
				alpha: { srcFactor: 'zero', dstFactor: 'one-minus-src-alpha', operation: 'add' }
			}
		}
	});

	// Mirrored at the edges: the kaleidoscope reads a little past them in the corners.
	const sampler = root.createSampler({
		magFilter: 'linear',
		minFilter: 'linear',
		addressModeU: 'mirror-repeat',
		addressModeV: 'mirror-repeat'
	});

	/**
	 * Overlaps add up in the trail texture, so on the dark page bring the sum back under 1 without
	 * washing the colour out to white: scale the colour by the same curve as the alpha. The curve
	 * rises fast at first, so a single streak shows, and then flattens slowly, so a crowd of
	 * particles still has light and shade in it.
	 */
	const tone = (c: d.v4f) => {
		'use gpu';
		const a = c.w;
		const lifted = std.pow(std.max(a, 0), 0.8);
		const mapped = lifted / (lifted + params.$.gain);
		const scale = std.mix(1, mapped / std.max(a, 0.0001), params.$.dark);
		return d.vec4f(std.mul(c.xyz, scale), std.mix(a, mapped, params.$.dark));
	};

	// Glow, step 1: shrink the picture and keep its bright places.
	const sourceLayout = tgpu.bindGroupLayout({ src: { texture: d.texture2d(d.f32) } });
	const brightPipeline = root.createRenderPipeline({
		vertex: common.fullScreenTriangle,
		fragment: ({ uv }) => {
			'use gpu';
			const o = params.$.texel.xy;
			// Four taps cover the 4 x 4 block of the canvas that lands on one texel here.
			let sum = std.textureSampleLevel(sourceLayout.$.src, sampler.$, std.add(uv, o), 0);
			sum = std.add(sum, std.textureSampleLevel(sourceLayout.$.src, sampler.$, std.sub(uv, o), 0));
			sum = std.add(
				sum,
				std.textureSampleLevel(sourceLayout.$.src, sampler.$, std.add(uv, d.vec2f(o.x, -o.y)), 0)
			);
			sum = std.add(
				sum,
				std.textureSampleLevel(sourceLayout.$.src, sampler.$, std.add(uv, d.vec2f(-o.x, o.y)), 0)
			);
			const c = tone(std.mul(0.25, sum));
			const keep = std.smoothstep(0.3, 0.9, std.max(c.x, std.max(c.y, c.z)));
			return d.vec4f(std.mul(c.xyz, keep), c.w * keep);
		},
		targets: { format: TRAIL_FORMAT }
	});

	// Glow, step 2: blur it, across and then down. Five taps between texels do the work of nine.
	const makeBlur = (dx: number, dy: number, reach: number) =>
		root.createRenderPipeline({
			vertex: common.fullScreenTriangle,
			fragment: ({ uv }) => {
				'use gpu';
				const step = std.mul(d.vec2f(dx * reach, dy * reach), params.$.texel.zw);
				const near = std.mul(1.384615, step);
				const far = std.mul(3.230769, step);
				let sum = std.mul(0.227027, std.textureSampleLevel(sourceLayout.$.src, sampler.$, uv, 0));
				sum = std.add(
					sum,
					std.mul(
						0.316216,
						std.add(
							std.textureSampleLevel(sourceLayout.$.src, sampler.$, std.add(uv, near), 0),
							std.textureSampleLevel(sourceLayout.$.src, sampler.$, std.sub(uv, near), 0)
						)
					)
				);
				sum = std.add(
					sum,
					std.mul(
						0.07027,
						std.add(
							std.textureSampleLevel(sourceLayout.$.src, sampler.$, std.add(uv, far), 0),
							std.textureSampleLevel(sourceLayout.$.src, sampler.$, std.sub(uv, far), 0)
						)
					)
				);
				return sum;
			},
			targets: { format: TRAIL_FORMAT }
		});
	const blurs = [
		{ across: makeBlur(1, 0, 1), down: makeBlur(0, 1, 1) },
		{ across: makeBlur(1, 0, 2.4), down: makeBlur(0, 1, 2.4) }
	];

	// Put the picture on the canvas: trails plus glow, through the kaleidoscope when it is on.
	const showLayout = tgpu.bindGroupLayout({
		trail: { texture: d.texture2d(d.f32) },
		bloom: { texture: d.texture2d(d.f32) }
	});
	const scene = (uv: d.v2f) => {
		'use gpu';
		const c = tone(std.textureSampleLevel(showLayout.$.trail, sampler.$, uv, 0));
		const b = std.textureSampleLevel(showLayout.$.bloom, sampler.$, uv, 0);
		// Screen blend: the glow lights the dark around a bright place, and cannot burn it to white.
		const lit = std.clamp(std.mul(b.xyz, params.$.bloom), d.vec3f(0), d.vec3f(1));
		const rgb = std.sub(d.vec3f(1), std.mul(std.sub(d.vec3f(1), c.xyz), std.sub(d.vec3f(1), lit)));
		// The canvas is premultiplied, so the alpha must cover the brightest channel.
		const a = std.clamp(std.max(c.w, std.max(rgb.x, std.max(rgb.y, rgb.z))), 0, 1);
		return d.vec4f(rgb, a);
	};
	const showPipeline = root.createRenderPipeline({
		vertex: common.fullScreenTriangle,
		fragment: ({ uv }) => {
			'use gpu';
			let c = scene(uv);
			if (params.$.kaleido > 0.001) {
				// Fold the angle round the centre into one wedge and mirror it, like two mirrors.
				const px = (uv.x - 0.5) * params.$.aspect;
				const py = uv.y - 0.5;
				const r = std.sqrt(px * px + py * py);
				const wedge = 6.28318 / std.max(params.$.mirror, 1);
				let a = std.atan2(py, px);
				a = a - wedge * std.floor(a / wedge);
				a = std.abs(a - wedge * 0.5) + params.$.time * 0.07;
				const folded = d.vec2f((r * std.cos(a)) / params.$.aspect + 0.5, r * std.sin(a) + 0.5);
				c = std.mix(c, scene(folded), params.$.kaleido);
			}
			const k = params.$.backdrop.w;
			return d.vec4f(
				std.add(c.xyz, std.mul(params.$.backdrop.xyz, (1 - c.w) * k)),
				std.mix(c.w, 1, k)
			);
		},
		targets: { format }
	});

	// The trail texture is the size of the canvas; the two glow textures are a quarter of it.
	function makeTargets() {
		const width = Math.max(canvas.width, 2);
		const height = Math.max(canvas.height, 2);
		const small: [number, number] = [
			Math.max(Math.ceil(width / BLOOM_SCALE), 2),
			Math.max(Math.ceil(height / BLOOM_SCALE), 2)
		];
		const make = (size: [number, number]) => {
			const texture = root
				.createTexture({ size, format: TRAIL_FORMAT })
				.$usage('sampled', 'render');
			texture.clear();
			return texture;
		};
		const trail = make([width, height]);
		const bloomA = make(small);
		const bloomB = make(small);
		return {
			trail,
			bloomA,
			bloomB,
			fromTrail: root.createBindGroup(sourceLayout, { src: trail }),
			fromA: root.createBindGroup(sourceLayout, { src: bloomA }),
			fromB: root.createBindGroup(sourceLayout, { src: bloomB }),
			show: root.createBindGroup(showLayout, { trail, bloom: bloomA }),
			texel: d.vec4f(1 / width, 1 / height, 1 / small[0], 1 / small[1])
		};
	}
	let targets: ReturnType<typeof makeTargets> | null = null;
	const rebuildTargets = () => {
		const old = targets;
		targets = makeTargets();
		old?.trail.destroy();
		old?.bloomA.destroy();
		old?.bloomB.destroy();
	};

	let aspect = canvas.clientWidth / Math.max(canvas.clientHeight, 1) || 1;
	const pieces = Array.from({ length: GLYPH_PIECES * MARK_SLOTS.length }, () =>
		d.vec4f(0, 0, 0, 0)
	);
	const glyphOn = [0, 0, 0];

	const resizer = common.attachAutoResizer({
		root,
		canvas,
		onResize: () => {
			aspect = canvas.clientWidth / Math.max(canvas.clientHeight, 1) || 1;
			rebuildTargets();
		}
	});
	if (!targets) rebuildTargets();

	let controls: FieldControls = {
		pull: 1.2,
		swirl: 1,
		size: 0.008,
		trail: 0.3,
		reactivity: 1,
		turbulence: 0.6,
		glow: 0.7,
		mirrors: 0
	};
	let target = { x: 0, y: 0 };
	let dark = true;
	let wasDark = dark;
	let audio: AudioFeatures | null = null;
	let camera: CameraFrame | null = null;
	let time = 0;
	let count: number = PARTICLE_COUNT;
	// Eased so that switching the mic or camera on and off fades the look rather than snapping it.
	let vivid = 0;
	let camStrength = 0;
	let hue = 0.6;
	let hands: HandPull[] = [];
	let effects: FieldEffects = { boost: 0, freeze: false, hueSpin: false, playing: false };
	let spin = 0;
	let freezeAmount = 0;
	let kaleido = 0;
	let segments = 6;
	let backdrop: [number, number, number] | null = null;
	const cellScratch = new Float32Array(MAX_CELLS * CELL_FLOATS);
	// Hand landmarks, and for how many frames each hand has been missing.
	const joints = Array.from({ length: JOINTS }, () => d.vec4f(0, 0, 0, 0));
	const bound = [0, 0];
	const handVec = (h?: HandPull) => (h ? d.vec3f(h.x, h.y, h.strength) : d.vec3f(0, 0, 0));
	const writeParams = (dt: number) => {
		const k = controls.reactivity;
		const a = audio;
		const ease = 1 - Math.exp(-dt / 0.5);
		vivid += ((a || camera || effects.playing ? 1 : 0) - vivid) * ease;
		freezeAmount += ((effects.freeze ? 1 : 0) - freezeAmount) * (1 - Math.exp(-dt / 0.15));
		if (effects.hueSpin) spin += dt * 0.35;
		const warp = effects.warp ?? 0;
		spin += dt * warp * 0.9;
		camStrength += ((camera ? 1 : 0) - camStrength) * ease;
		if (a) hue += (a.centroid * 0.9 + 0.55 - hue) * (1 - Math.exp(-dt / 0.35));
		// The kaleidoscope: the visitor's own setting, or six mirrors for as long as the colours spin.
		const wanted = controls.mirrors > 0 ? controls.mirrors : effects.hueSpin ? 6 : 0;
		if (wanted > 0) segments = wanted;
		kaleido += ((wanted > 0 ? 1 : 0) - kaleido) * (1 - Math.exp(-dt / 0.3));
		// Fade per frame from a half-life in seconds: after `trail` seconds a mark is half as bright.
		const fade = controls.trail > 0 ? 1 - Math.pow(0.5, dt / controls.trail) : 1;
		// More particles: each one smaller and dimmer, so the picture keeps its weight.
		const density = PARTICLE_COUNT / count;
		params.write({
			focus: d.vec2f(target.x, target.y),
			dt,
			time,
			aspect,
			pull: controls.pull,
			swirl: controls.swirl,
			size: controls.size,
			dark: dark ? 1 : 0,
			bass: (a?.bass ?? 0) * k,
			mid: (a?.mid ?? 0) * k,
			treble: (a?.treble ?? 0) * k,
			beat: (a?.beat ?? 0) * k,
			hue,
			vivid,
			cam: camStrength,
			cols: camera?.cols ?? 1,
			rows: camera?.rows ?? 1,
			fade,
			gain: 1.1,
			handA: handVec(hands[0]),
			handB: handVec(hands[1]),
			boost: effects.boost,
			freeze: freezeAmount,
			hueShift: spin,
			count,
			sizeScale: Math.pow(density, 0.22),
			alphaScale: Math.pow(density, 0.62),
			turbulence: controls.turbulence * (1 + warp * 5),
			bound: d.vec2f(bound[0], bound[1]),
			glyph: d.vec3f(glyphOn[0], glyphOn[1], glyphOn[2]),
			bloom: dark ? controls.glow : 0,
			mirror: segments,
			kaleido,
			texel: targets?.texel ?? d.vec4f(1, 1, 1, 1),
			backdrop: backdrop ? d.vec4f(backdrop[0], backdrop[1], backdrop[2], 1) : d.vec4f(0, 0, 0, 0)
		});
	};

	const reset = () =>
		particleBuffer.write(seedParticles(MAX_PARTICLES, aspect).buffer as ArrayBuffer);
	reset();

	let wgsl = '';
	try {
		wgsl = tgpu.resolve([update]);
	} catch {
		wgsl = '';
	}
	let adapter = '';
	try {
		const info = root.device.adapterInfo;
		adapter = [info.vendor, info.architecture, info.description].filter(Boolean).join(' ');
	} catch {
		adapter = '';
	}

	return {
		setTarget(x, y) {
			target = { x, y };
		},
		setControls(c) {
			controls = c;
		},
		setDark(v) {
			dark = v;
		},
		setAudio(a) {
			audio = a;
		},
		setHands(h) {
			hands = h.slice(0, 2);
		},
		setSkeletons(list) {
			for (let h = 0; h < 2; h++) {
				const points = list[h];
				const there = !!points && points.length >= JOINTS;
				bound[h] = there ? 1 : 0;
				if (!there) continue;
				for (let j = 0; j < JOINTS; j++) {
					const x = points[j].x * aspect;
					if (h === 0) {
						joints[j].x = x;
						joints[j].y = points[j].y;
					} else {
						joints[j].z = x;
						joints[j].w = points[j].y;
					}
				}
			}
			skeleton.write({ joints });
		},
		setGlyphs(marks) {
			const was = glyphOn.join();
			MARK_SLOTS.forEach((by, slot) => {
				const mark = marks.find((m) => m.by === by);
				const lines = mark ? glyphPieces(mark.text, mark.height) : [];
				glyphOn[slot] = lines.length === GLYPH_PIECES ? 1 : 0;
				if (!mark || !glyphOn[slot]) return;
				lines.forEach((line, i) => {
					const piece = pieces[slot * GLYPH_PIECES + i];
					piece.x = line.x0 + mark.x * aspect;
					piece.y = line.y0 + mark.y;
					piece.z = line.x1 + mark.x * aspect;
					piece.w = line.y1 + mark.y;
				});
			});
			if (glyphOn.some((on) => on) || was !== glyphOn.join()) glyph.write({ pieces });
		},
		setCount(n) {
			count = Math.round(Math.min(Math.max(n, 1000), MAX_PARTICLES));
		},
		get count() {
			return count;
		},
		setBackdrop(rgb) {
			backdrop = rgb;
		},
		setEffects(e) {
			effects = e;
		},
		setCamera(frame) {
			camera = frame;
			if (frame) {
				const n = frame.cols * frame.rows * CELL_FLOATS;
				cellScratch.set(frame.data.subarray(0, n));
				cellBuffer.write(cellScratch.buffer as ArrayBuffer);
			}
		},
		reset,
		frame(dt) {
			const step = Math.min(dt, 1 / 30);
			time += step;
			const t = targets;
			if (!t) return;
			if (dark !== wasDark) {
				// The two looks blend differently, so old trails would show the wrong colours.
				t.trail.clear();
				wasDark = dark;
			}
			writeParams(step);

			// The whole frame goes to the GPU as one list of commands.
			const encoder = root.createCommandEncoder();
			updatePipeline.with(encoder).dispatchWorkgroups(Math.ceil(count / WORKGROUP));

			const keep = controls.trail > 0;
			const draw = encoder.beginRenderPass({
				colorAttachments: {
					view: t.trail,
					loadOp: keep ? 'load' : 'clear',
					clearValue: [0, 0, 0, 0]
				}
			});
			if (keep) fadePipeline.with(draw).draw(3);
			(dark ? glow : solid).with(draw).draw(4, count);
			draw.end();

			if (dark && controls.glow > 0) {
				brightPipeline
					.with(encoder)
					.with(t.fromTrail)
					.withColorAttachment({ view: t.bloomA })
					.draw(3);
				for (const blur of blurs) {
					blur.across.with(encoder).with(t.fromA).withColorAttachment({ view: t.bloomB }).draw(3);
					blur.down.with(encoder).with(t.fromB).withColorAttachment({ view: t.bloomA }).draw(3);
				}
			}

			showPipeline
				.with(encoder)
				.with(t.show)
				.withColorAttachment({ view: context, clearValue: [0, 0, 0, 0] })
				.draw(3);
			encoder.submit();
		},
		wgsl,
		adapter,
		destroy() {
			resizer.detach();
			targets?.trail.destroy();
			targets?.bloomA.destroy();
			targets?.bloomB.destroy();
			particleBuffer.destroy();
			cellBuffer.destroy();
			root.destroy();
		}
	};
}
