/// <reference types="@webgpu/types" />
import tgpu, { d, std, common } from 'typegpu';
import { seedParticles } from './seed';

export const PARTICLE_COUNT = 100_000;
const WORKGROUP = 64;

export interface FieldControls {
	/** Strength of the pull toward the target. */
	pull: number;
	/** Strength of the sideways push that makes particles orbit the target. */
	swirl: number;
	/** Particle quad size, in screen-height units. */
	size: number;
}

export interface ParticleField {
	/** Where the particles are pulled to, in -1..1 on both axes. */
	setTarget(x: number, y: number): void;
	setControls(c: FieldControls): void;
	setDark(dark: boolean): void;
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
	const Params = d.struct({
		focus: d.vec2f,
		dt: d.f32,
		aspect: d.f32,
		pull: d.f32,
		swirl: d.f32,
		size: d.f32,
		dark: d.f32
	});

	const particleBuffer = root.createBuffer(d.arrayOf(Particle, PARTICLE_COUNT)).$usage('storage');
	const simulated = particleBuffer.as('mutable');
	const drawn = particleBuffer.as('readonly');
	const params = root.createUniform(Params);

	// One thread per particle: accelerate toward the target, add a sideways push,
	// damp, move, and bounce off the walls.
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
		const pull = params.$.pull / r2;
		const side = params.$.swirl * inv;
		let vx = d.f32(p.vel.x);
		let vy = d.f32(p.vel.y);
		const dt = params.$.dt;
		vx += (dirX * pull - dirY * side) * dt;
		vy += (dirY * pull + dirX * side) * dt;
		const damp = 1 - 0.18 * dt;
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

	// Each particle is a camera-facing quad drawn as a 4-vertex strip.
	const makePipeline = (additive: boolean) =>
		root.createRenderPipeline({
			vertex: ({ $vertexIndex: vid, $instanceIndex: iid }) => {
				'use gpu';
				const p = drawn.$[iid];
				const cx = d.f32(vid % 2) * 2 - 1;
				const cy = d.f32(std.intdiv(vid, 2)) * 2 - 1;
				const speed = std.length(p.vel);
				const half = params.$.size * (0.6 + std.clamp(speed, 0, 1.5) * 0.4);
				return {
					$position: d.vec4f((p.pos.x + cx * half) / params.$.aspect, p.pos.y + cy * half, 0, 1),
					uv: d.vec2f(cx, cy),
					speed
				};
			},
			fragment: ({ uv, speed }) => {
				'use gpu';
				const d2 = uv.x * uv.x + uv.y * uv.y;
				const soft = 1 - std.smoothstep(0, 1, d2);
				const t = std.clamp(speed * 0.9, 0, 1);
				const dark = params.$.dark;
				// Dark page: hot and glowing. Light page: deep colours that read on lavender.
				const slowC = std.mix(d.vec3f(0.1, 0.18, 0.75), d.vec3f(0.35, 0.8, 1), dark);
				const fastC = std.mix(d.vec3f(0.78, 0.1, 0.2), d.vec3f(1, 0.55, 0.2), dark);
				const rgb = std.mix(slowC, fastC, t);
				const alpha = soft * std.mix(0.55, 0.09, dark);
				return d.vec4f(std.mul(rgb, alpha), alpha);
			},
			primitive: { topology: 'triangle-strip' },
			targets: {
				format,
				blend: additive
					? {
							color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
							alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' }
						}
					: {
							color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
							alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' }
						}
			}
		});
	const glow = makePipeline(true);
	const solid = makePipeline(false);

	let aspect = canvas.clientWidth / Math.max(canvas.clientHeight, 1) || 1;
	const resizer = common.attachAutoResizer({
		root,
		canvas,
		onResize: () => {
			aspect = canvas.clientWidth / Math.max(canvas.clientHeight, 1) || 1;
		}
	});

	let controls: FieldControls = { pull: 1.2, swirl: 1.0, size: 0.008 };
	let target = { x: 0, y: 0 };
	let dark = true;
	const writeParams = (dt: number) =>
		params.write({
			focus: d.vec2f(target.x, target.y),
			dt,
			aspect,
			pull: controls.pull,
			swirl: controls.swirl,
			size: controls.size,
			dark: dark ? 1 : 0
		});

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
		reset,
		frame(dt) {
			writeParams(Math.min(dt, 1 / 30));
			updatePipeline.dispatchWorkgroups(Math.ceil(PARTICLE_COUNT / WORKGROUP));
			(dark ? glow : solid)
				.withColorAttachment({ view: context, clearValue: [0, 0, 0, 0] })
				.draw(4, PARTICLE_COUNT);
		},
		wgsl,
		adapter,
		destroy() {
			resizer.detach();
			particleBuffer.destroy();
			root.destroy();
		}
	};
}
