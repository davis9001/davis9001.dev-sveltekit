/// <reference types="@webgpu/types" />
import tgpu, { d, std, common } from 'typegpu';
import { seedParticles } from './seed';
import { CELL_FLOATS, MAX_CELLS } from './cameraField';
import type { AudioFeatures } from './audioAnalysis';

export const PARTICLE_COUNT = 100_000;
const WORKGROUP = 64;
const TRAIL_FORMAT = 'rgba16float' as const;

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
}

export interface ParticleField {
	/** Where the particles are pulled to, in -1..1 on both axes. */
	setTarget(x: number, y: number): void;
	setControls(c: FieldControls): void;
	setDark(dark: boolean): void;
	/** Sound features for this frame, or null when nothing is listening. */
	setAudio(a: AudioFeatures | null): void;
	/** Up to two hands that pull the particles. */
	setHands(hands: HandPull[]): void;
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
		hueShift: d.f32
	});

	const particleBuffer = root.createBuffer(d.arrayOf(Particle, PARTICLE_COUNT)).$usage('storage');
	const simulated = particleBuffer.as('mutable');
	const drawn = particleBuffer.as('readonly');
	const cellBuffer = root.createBuffer(d.arrayOf(Cell, MAX_CELLS)).$usage('storage');
	const cells = cellBuffer.as('readonly');
	const params = root.createUniform(Params);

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

	// One thread per particle: accelerate toward the target, follow the camera's slope, kick on the
	// beat, add a sideways push, damp, move, and bounce off the walls.
	const update = tgpu.computeFn({
		workgroupSize: [WORKGROUP],
		in: { gid: d.builtin.globalInvocationId }
	})(({ gid }) => {
		'use gpu';
		if (gid.x >= PARTICLE_COUNT) {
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
		vx += (dirX * pull - dirY * side) * dt;
		vy += (dirY * pull + dirX * side) * dt;

		// Bass hit: a shock wave that pushes everything away from the focus.
		const shock = std.max(params.$.beat, params.$.boost) * 11 * dt * inv;
		vx -= dirX * shock * r2;
		vy -= dirY * shock * r2;

		// Treble: every particle shivers a little.
		const jx = hash(idx + params.$.time * 61.7) - 0.5;
		const jy = hash(idx * 1.37 + params.$.time * 43.1) - 0.5;
		vx += jx * params.$.treble * 5 * dt;
		vy += jy * params.$.treble * 5 * dt;

		// Hands: each one is another attractor with its own swirl.
		const ha = params.$.handA;
		if (ha.z > 0) {
			const hx = ha.x * params.$.aspect - p.pos.x;
			const hy = ha.y - p.pos.y;
			const hr2 = hx * hx + hy * hy + 0.02;
			const hinv = 1 / std.sqrt(hr2);
			vx += (hx * hinv * (2.6 / hr2) - hy * hinv * 1.1) * ha.z * dt;
			vy += (hy * hinv * (2.6 / hr2) + hx * hinv * 1.1) * ha.z * dt;
		}
		const hb = params.$.handB;
		if (hb.z > 0) {
			const hx = hb.x * params.$.aspect - p.pos.x;
			const hy = hb.y - p.pos.y;
			const hr2 = hx * hx + hy * hy + 0.02;
			const hinv = 1 / std.sqrt(hr2);
			vx += (hx * hinv * (2.6 / hr2) - hy * hinv * 1.1) * hb.z * dt;
			vy += (hy * hinv * (2.6 / hr2) + hx * hinv * 1.1) * hb.z * dt;
		}

		// Camera: climb the slope of presence, and slow down where there is something to sit on.
		let settle = d.f32(0);
		if (params.$.cam > 0) {
			const cell = cells.$[cellAt(p.pos.x, p.pos.y)];
			vx += cell.grad.x * 150 * params.$.cam * dt;
			vy += cell.grad.y * 150 * params.$.cam * dt;
			settle = cell.presence * params.$.cam;
		}

		const damp = 1 - (0.18 + settle * 3.2 + params.$.freeze * 5) * dt;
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

	// Each particle is a camera-facing quad drawn as a 4-vertex strip, into the trail texture.
	const makeParticlePipeline = (blend: typeof additive | typeof over) =>
		root.createRenderPipeline({
			vertex: ({ $vertexIndex: vid, $instanceIndex: iid }) => {
				'use gpu';
				const p = drawn.$[iid];
				const cx = d.f32(vid % 2) * 2 - 1;
				const cy = d.f32(std.intdiv(vid, 2)) * 2 - 1;
				const speed = std.length(p.vel);
				const half =
					params.$.size * (0.6 + std.clamp(speed, 0, 1.5) * 0.4) * (1 + params.$.treble * 0.5);
				// What the camera sees under this particle (rgb) and how much it matters (w).
				let seen = d.vec4f(0, 0, 0, 0);
				if (params.$.cam > 0) {
					const cell = cells.$[cellAt(p.pos.x, p.pos.y)];
					seen = d.vec4f(cell.color, std.clamp(0.25 + cell.presence, 0, 1) * params.$.cam);
				}
				return {
					$position: d.vec4f((p.pos.x + cx * half) / params.$.aspect, p.pos.y + cy * half, 0, 1),
					uv: d.vec2f(cx, cy),
					speed,
					tint: d.f32(iid % 997) / 997,
					seen
				};
			},
			fragment: ({ uv, speed, tint, seen }) => {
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
				const phase = params.$.hue + params.$.hueShift + t * 0.22 + tint * 0.18;
				const angle = std.mul(6.28318, std.add(d.vec3f(phase), d.vec3f(0, 0.33, 0.67)));
				const wheel = std.add(d.vec3f(0.5), std.mul(0.5, std.cos(angle)));
				const vivid = std.mul(wheel, std.mix(0.78, 1, dark));
				let rgb = std.mix(plain, vivid, params.$.vivid);
				rgb = std.mix(rgb, std.mix(seen.xyz, rgb, 0.25), std.clamp(seen.w, 0, 1));
				// Scaled by the frame time so the picture is as bright at 144 fps as at 30.
				const alpha =
					soft *
					std.mix(0.3, 0.05, dark) *
					std.clamp(params.$.dt * 30, 0.05, 2) *
					(1 + params.$.boost * 0.8);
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

	// Put the trail texture on the canvas.
	const showLayout = tgpu.bindGroupLayout({ trail: { texture: d.texture2d(d.f32) } });
	const sampler = root.createSampler({ magFilter: 'linear', minFilter: 'linear' });
	const showPipeline = root.createRenderPipeline({
		vertex: common.fullScreenTriangle,
		fragment: ({ uv }) => {
			'use gpu';
			const c = std.textureSampleLevel(showLayout.$.trail, sampler.$, uv, 0);
			// Overlaps add up, so on the dark page bring the sum back under 1 without washing the
			// colour out to white: scale the colour by the same curve as the alpha.
			const a = c.w;
			const mapped = 1 - std.exp(-a * params.$.gain);
			const scale = std.mix(1, mapped / std.max(a, 0.0001), params.$.dark);
			return d.vec4f(std.mul(c.xyz, scale), std.mix(a, mapped, params.$.dark));
		},
		targets: { format }
	});

	let trailTexture: ReturnType<typeof makeTrail>['texture'] | null = null;
	let showGroup: ReturnType<typeof makeTrail>['group'] | null = null;
	function makeTrail() {
		const width = Math.max(canvas.width, 2);
		const height = Math.max(canvas.height, 2);
		const texture = root
			.createTexture({ size: [width, height], format: TRAIL_FORMAT })
			.$usage('sampled', 'render');
		texture.clear();
		const group = root.createBindGroup(showLayout, { trail: texture });
		return { texture, group };
	}
	const rebuildTrail = () => {
		trailTexture?.destroy();
		({ texture: trailTexture, group: showGroup } = makeTrail());
	};

	let aspect = canvas.clientWidth / Math.max(canvas.clientHeight, 1) || 1;
	const resizer = common.attachAutoResizer({
		root,
		canvas,
		onResize: () => {
			aspect = canvas.clientWidth / Math.max(canvas.clientHeight, 1) || 1;
			rebuildTrail();
		}
	});
	if (!trailTexture) rebuildTrail();

	let controls: FieldControls = { pull: 1.2, swirl: 1, size: 0.008, trail: 0.3, reactivity: 1 };
	let target = { x: 0, y: 0 };
	let dark = true;
	let wasDark = dark;
	let audio: AudioFeatures | null = null;
	let camera: CameraFrame | null = null;
	let time = 0;
	// Eased so that switching the mic or camera on and off fades the look rather than snapping it.
	let vivid = 0;
	let camStrength = 0;
	let hue = 0.6;
	let hands: HandPull[] = [];
	let effects: FieldEffects = { boost: 0, freeze: false, hueSpin: false, playing: false };
	let spin = 0;
	let freezeAmount = 0;
	const cellScratch = new Float32Array(MAX_CELLS * CELL_FLOATS);

	const handVec = (h?: HandPull) => (h ? d.vec3f(h.x, h.y, h.strength) : d.vec3f(0, 0, 0));
	const writeParams = (dt: number) => {
		const k = controls.reactivity;
		const a = audio;
		const ease = 1 - Math.exp(-dt / 0.5);
		vivid += ((a || camera || effects.playing ? 1 : 0) - vivid) * ease;
		freezeAmount += ((effects.freeze ? 1 : 0) - freezeAmount) * (1 - Math.exp(-dt / 0.15));
		if (effects.hueSpin) spin += dt * 0.35;
		camStrength += ((camera ? 1 : 0) - camStrength) * ease;
		if (a) hue += (a.centroid * 0.9 + 0.55 - hue) * (1 - Math.exp(-dt / 0.35));
		// Fade per frame from a half-life in seconds: after `trail` seconds a mark is half as bright.
		const fade = controls.trail > 0 ? 1 - Math.pow(0.5, dt / controls.trail) : 1;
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
			gain: 1.6,
			handA: handVec(hands[0]),
			handB: handVec(hands[1]),
			boost: effects.boost,
			freeze: freezeAmount,
			hueShift: spin
		});
	};

	const reset = () =>
		particleBuffer.write(seedParticles(PARTICLE_COUNT, aspect).buffer as ArrayBuffer);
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
			if (dark !== wasDark) {
				// The two looks blend differently, so old trails would show the wrong colours.
				trailTexture?.clear();
				wasDark = dark;
			}
			writeParams(step);
			updatePipeline.dispatchWorkgroups(Math.ceil(PARTICLE_COUNT / WORKGROUP));
			if (!trailTexture || !showGroup) return;
			if (controls.trail > 0) {
				fadePipeline.withColorAttachment({ view: trailTexture, loadOp: 'load' }).draw(3);
			} else {
				trailTexture.clear();
			}
			(dark ? glow : solid)
				.withColorAttachment({ view: trailTexture, loadOp: 'load' })
				.draw(4, PARTICLE_COUNT);
			showPipeline
				.with(showGroup)
				.withColorAttachment({ view: context, clearValue: [0, 0, 0, 0] })
				.draw(3);
		},
		wgsl,
		adapter,
		destroy() {
			resizer.detach();
			trailTexture?.destroy();
			particleBuffer.destroy();
			cellBuffer.destroy();
			root.destroy();
		}
	};
}
