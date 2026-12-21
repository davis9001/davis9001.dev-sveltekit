import type * as ThreeNS from 'three';
import type { SceneBuilder } from './types';
import { primeGaps, primesUpTo, sacksCoords, ulamCoords } from '$lib/three/primes';
import { CLASSIC, distance, step, trajectory, type Vec3 } from '$lib/three/lorenz';

/** Ease a value toward a target, frame-rate independent. */
const damp = (cur: number, target: number, rate: number, dt: number) =>
	cur + (target - cur) * (1 - Math.exp(-rate * dt));

/** The running time that passed since the last call. It is 0 while the scene is paused. */
const ticker = () => {
	let last = 0;
	return (t: number) => {
		const d = Math.max(0, t - last);
		last = t;
		return d;
	};
};

const smooth = (x: number) => x * x * (3 - 2 * x);

/** The first primes laid out on a spiral, lifted by the gap to the next prime. */
export const primeSpiral: SceneBuilder = ({ THREE, scene, camera, pointer, orbit, dark }) => {
	const primes = primesUpTo(90000);
	const gaps = primeGaps(primes);
	const maxGap = Math.max(...gaps);
	const n = primes.length;
	// Two layouts. The Sacks spiral is drawn at half size, so both fill the same space.
	const ulam = new Float32Array(n * 2);
	const sacks = new Float32Array(n * 2);
	const pos = new Float32Array(n * 3);
	for (let i = 0; i < n; i++) {
		const [ux, uz] = ulamCoords(primes[i]);
		const [sx, sz] = sacksCoords(primes[i]);
		ulam[i * 2] = ux;
		ulam[i * 2 + 1] = uz;
		sacks[i * 2] = sx * 0.5;
		sacks[i * 2 + 1] = sz * 0.5;
		pos[i * 3] = ux;
		pos[i * 3 + 1] = Math.log2(gaps[i]) * 2.2;
		pos[i * 3 + 2] = uz;
	}
	const colors = new Float32Array(n * 3);
	const geo = new THREE.BufferGeometry();
	geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
	geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
	geo.computeBoundingSphere();
	const mat = new THREE.PointsMaterial({ size: 3.8, vertexColors: true, sizeAttenuation: true });
	const points = new THREE.Points(geo, mat);
	const marker = new THREE.Mesh(
		new THREE.SphereGeometry(2.6, 16, 12),
		new THREE.MeshBasicMaterial({ color: 0xffffff })
	);
	marker.visible = false;
	const group = new THREE.Group();
	group.add(points, marker);
	scene.add(group);

	let paintedDark: boolean | null = null;
	const paint = (isDark: boolean) => {
		const c = new THREE.Color();
		for (let i = 0; i < n; i++) {
			const t = Math.log2(gaps[i]) / Math.log2(maxGap);
			// Small gaps cool, big gaps warm. Light mode uses deeper tones for contrast.
			c.setHSL(0.62 - t * 0.62, 1, isDark ? 0.6 : 0.26);
			colors[i * 3] = c.r;
			colors[i * 3 + 1] = c.g;
			colors[i * 3 + 2] = c.b;
		}
		(geo.getAttribute('color') as ThreeNS.BufferAttribute).needsUpdate = true;
		(marker.material as ThreeNS.MeshBasicMaterial).color.set(isDark ? 0xffffff : 0x111111);
		paintedDark = isDark;
	};

	let target = 0;
	let mix = 0;
	let settled = true;
	let lift = 0.5;
	const lay = () => {
		const e = smooth(mix);
		for (let i = 0; i < n; i++) {
			pos[i * 3] = ulam[i * 2] + (sacks[i * 2] - ulam[i * 2]) * e;
			pos[i * 3 + 2] = ulam[i * 2 + 1] + (sacks[i * 2 + 1] - ulam[i * 2 + 1]) * e;
		}
		(geo.getAttribute('position') as ThreeNS.BufferAttribute).needsUpdate = true;
	};

	const ray = new THREE.Raycaster();
	ray.params.Points = { threshold: 2.4 };
	const at = new THREE.Vector2();

	camera.position.set(0, 440, 150);
	const tick = ticker();
	let auto = 0;
	let tiltX = 0;
	let tiltY = 0;
	return {
		controls: [
			{
				kind: 'choice',
				id: 'layout',
				label: 'Spiral',
				value: 'ulam',
				options: [
					{ value: 'ulam', label: 'Ulam (square)' },
					{ value: 'sacks', label: 'Sacks (round)' }
				]
			},
			{ kind: 'range', id: 'lift', label: 'Lift by gap', min: 0, max: 2, step: 0.05, value: lift }
		],
		set(id, value) {
			if (id === 'layout') {
				target = value === 'sacks' ? 1 : 0;
				settled = false;
			} else if (id === 'lift') lift = Number(value);
		},
		update(t, dt) {
			auto += tick(t) * 0.08;
			if (paintedDark !== dark()) paint(dark());
			if (mix !== target) {
				mix = damp(mix, target, 3.2, dt);
				if (Math.abs(mix - target) < 0.002) mix = target;
				lay();
				if (mix === target) {
					geo.computeBoundingSphere();
					settled = true;
				}
			}
			group.scale.y = damp(group.scale.y, lift, 8, dt);
			tiltX = damp(tiltX, pointer.y * 0.35, 4, dt);
			tiltY = damp(tiltY, pointer.x * 0.5, 4, dt);
			group.rotation.y = auto + tiltY + orbit.yaw;
			group.rotation.x = tiltX + orbit.pitch;
			camera.lookAt(0, 0, 0);
		},
		hover(x, y) {
			if (!settled) {
				marker.visible = false;
				return null;
			}
			at.set(x, y);
			ray.setFromCamera(at, camera);
			const hits = ray.intersectObject(points);
			let best: (typeof hits)[number] | null = null;
			for (const h of hits)
				if (h.index !== undefined && (!best || (h.distanceToRay ?? 0) < (best.distanceToRay ?? 0)))
					best = h;
			if (!best || best.index === undefined) {
				marker.visible = false;
				return null;
			}
			const i = best.index;
			marker.position.set(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
			marker.visible = true;
			const twin = gaps[i] === 2 || gaps[i - 1] === 2;
			return `Prime ${primes[i].toLocaleString('en-US')}, number ${(i + 1).toLocaleString('en-US')} · next gap ${gaps[i]}${twin ? ' · twin prime' : ''}`;
		}
	};
};

const KNOTS: Record<string, [number, number]> = {
	'2,3': [2, 3],
	'2,5': [2, 5],
	'3,4': [3, 4],
	'3,7': [3, 7]
};

/** A glossy torus knot lit by two lights that chase the pointer. */
export const torusKnot: SceneBuilder = ({ THREE, scene, camera, pointer, orbit, dark }) => {
	let kind = '2,3';
	let tube = 0.38;
	const make = () => {
		const [p, q] = KNOTS[kind];
		return new THREE.TorusKnotGeometry(1.2, tube, 360, 48, p, q);
	};
	const mat = new THREE.MeshPhysicalMaterial({
		color: 0x7c3aed,
		metalness: 0.1,
		roughness: 0.25,
		clearcoat: 1,
		clearcoatRoughness: 0.1,
		iridescence: 1,
		iridescenceIOR: 1.6
	});
	const knot = new THREE.Mesh(make(), mat);
	const group = new THREE.Group();
	group.add(knot);
	scene.add(group);
	scene.add(new THREE.AmbientLight(0xffffff, 0.55));
	const warm = new THREE.PointLight(0xffa04d, 70, 0, 1.6);
	const cool = new THREE.PointLight(0x4dd0ff, 70, 0, 1.6);
	scene.add(warm, cool);
	camera.position.set(0, 0, 6);

	const tick = ticker();
	let spin = 1;
	let a = 0;
	let b = 0;
	let lx = 0;
	let ly = 0;
	return {
		controls: [
			{
				kind: 'choice',
				id: 'knot',
				label: 'Knot (turns, loops)',
				value: kind,
				options: [
					{ value: '2,3', label: 'Trefoil (2, 3)' },
					{ value: '2,5', label: 'Cinquefoil (2, 5)' },
					{ value: '3,4', label: 'Three by four (3, 4)' },
					{ value: '3,7', label: 'Three by seven (3, 7)' }
				]
			},
			{
				kind: 'range',
				id: 'tube',
				label: 'Thickness',
				min: 0.12,
				max: 0.6,
				step: 0.01,
				value: tube
			},
			{ kind: 'range', id: 'spin', label: 'Spin', min: 0, max: 3, step: 0.05, value: spin }
		],
		set(id, value) {
			if (id === 'spin') {
				spin = Number(value);
				return;
			}
			if (id === 'knot') kind = String(value);
			else if (id === 'tube') tube = Number(value);
			knot.geometry.dispose();
			knot.geometry = make();
		},
		update(t, dt) {
			const d = tick(t) * spin;
			a += d * 0.2;
			b += d * 0.3;
			lx = damp(lx, pointer.x * 4, 5, dt);
			ly = damp(ly, pointer.y * 3, 5, dt);
			warm.position.set(lx + 2, ly + 2, 3);
			cool.position.set(-lx - 2, -ly - 1, 3);
			knot.rotation.x = a;
			knot.rotation.y = b;
			group.rotation.y = orbit.yaw;
			group.rotation.x = orbit.pitch;
			mat.color.set(dark() ? 0x8b5cf6 : 0x5b21b6);
		}
	};
};

const PALETTES: Record<string, [number, number]> = {
	ocean: [0.55, 0.25],
	ember: [0.98, 0.15],
	forest: [0.22, 0.2]
};

/** A field of instanced columns riding three crossing waves. */
export const waveField: SceneBuilder = ({ THREE, scene, camera, pointer, orbit, dark }) => {
	const N = 44;
	const spacing = 0.42;
	const geo = new THREE.BoxGeometry(0.32, 1, 0.32);
	const mat = new THREE.MeshStandardMaterial({ roughness: 0.5, metalness: 0.05 });
	const mesh = new THREE.InstancedMesh(geo, mat, N * N);
	mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
	const group = new THREE.Group();
	group.add(mesh);
	scene.add(group);
	scene.add(new THREE.AmbientLight(0xffffff, 0.8));
	const sun = new THREE.DirectionalLight(0xffffff, 2.2);
	sun.position.set(4, 8, 5);
	scene.add(sun);
	camera.position.set(0, 8, 13);

	const m = new THREE.Matrix4();
	const q = new THREE.Quaternion();
	const p = new THREE.Vector3();
	const s = new THREE.Vector3();
	const c = new THREE.Color();
	const tick = ticker();
	let speed = 1;
	let tall = 1;
	let palette = 'ocean';
	let phase = 0;
	let tiltX = 0;
	let tiltY = 0;
	return {
		controls: [
			{ kind: 'range', id: 'speed', label: 'Speed', min: 0, max: 3, step: 0.05, value: speed },
			{ kind: 'range', id: 'tall', label: 'Height', min: 0.2, max: 2, step: 0.05, value: tall },
			{
				kind: 'choice',
				id: 'palette',
				label: 'Colour',
				value: palette,
				options: [
					{ value: 'ocean', label: 'Ocean' },
					{ value: 'ember', label: 'Ember' },
					{ value: 'forest', label: 'Forest' }
				]
			}
		],
		set(id, value) {
			if (id === 'speed') speed = Number(value);
			else if (id === 'tall') tall = Number(value);
			else if (id === 'palette') palette = String(value);
		},
		update(t, dt) {
			phase += tick(t) * speed;
			const isDark = dark();
			const [base, span] = PALETTES[palette];
			let i = 0;
			for (let ix = 0; ix < N; ix++) {
				for (let iz = 0; iz < N; iz++) {
					const x = (ix - N / 2) * spacing;
					const z = (iz - N / 2) * spacing;
					const h =
						(Math.sin(x * 1.3 + phase * 1.2) * 0.5 +
							Math.sin(z * 1.7 - phase * 0.9) * 0.4 +
							Math.sin((x + z) * 0.9 + phase * 0.6) * 0.3) *
						tall;
					const height = 0.9 * tall + h;
					p.set(x, height / 2, z);
					s.set(1, Math.max(height, 0.05), 1);
					m.compose(p, q, s);
					mesh.setMatrixAt(i, m);
					const k = Math.min(1, Math.max(0, (h / tall + 1.2) / 2.4));
					c.setHSL(base + k * span, 0.8, isDark ? 0.35 + k * 0.3 : 0.25 + k * 0.2);
					mesh.setColorAt(i, c);
					i++;
				}
			}
			mesh.instanceMatrix.needsUpdate = true;
			if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
			tiltX = damp(tiltX, pointer.y * 0.25, 4, dt);
			tiltY = damp(tiltY, pointer.x * 0.6, 4, dt);
			group.rotation.y = tiltY + orbit.yaw;
			group.rotation.x = tiltX + orbit.pitch;
			camera.lookAt(0, 0.5, 0);
		}
	};
};

/** Tens of thousands of points in spiral arms, round a glowing core. */
export const galaxy: SceneBuilder = ({ THREE, scene, camera, pointer, orbit, dark }) => {
	const COUNT = 30000;
	const R = 5;
	let arms = 4;
	let twist = 1.1;
	const pos = new Float32Array(COUNT * 3);
	const hue = new Float32Array(COUNT);
	const layout = () => {
		// Small deterministic generator so the galaxy looks the same every visit.
		let a = 0x9e3779b9;
		const rnd = () => {
			a = (a + 0x6d2b79f5) | 0;
			let t = Math.imul(a ^ (a >>> 15), 1 | a);
			t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
			return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
		};
		for (let i = 0; i < COUNT; i++) {
			const radius = Math.pow(rnd(), 1.6) * R;
			const arm = ((i % arms) / arms) * Math.PI * 2;
			const angle = arm + radius * twist;
			const spread = (0.12 + radius * 0.07) * (rnd() + rnd() + rnd() - 1.5);
			pos[i * 3] = Math.cos(angle) * radius + spread * (rnd() - 0.5) * 3;
			pos[i * 3 + 1] = (rnd() - 0.5) * 0.35 * (1 - radius / R + 0.2);
			pos[i * 3 + 2] = Math.sin(angle) * radius + spread * (rnd() - 0.5) * 3;
			hue[i] = radius / R;
		}
	};
	layout();
	const colors = new Float32Array(COUNT * 3);
	const geo = new THREE.BufferGeometry();
	geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
	geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
	const mat = new THREE.PointsMaterial({
		size: 0.035,
		vertexColors: true,
		transparent: true,
		depthWrite: false
	});
	const points = new THREE.Points(geo, mat);
	const group = new THREE.Group();
	group.add(points);
	scene.add(group);

	// The glow of the core: a soft disc made on a small canvas.
	const glowCanvas = document.createElement('canvas');
	glowCanvas.width = glowCanvas.height = 128;
	const gg = glowCanvas.getContext('2d');
	if (gg) {
		const grad = gg.createRadialGradient(64, 64, 0, 64, 64, 64);
		grad.addColorStop(0, 'rgba(255,220,170,1)');
		grad.addColorStop(0.25, 'rgba(255,170,90,0.45)');
		grad.addColorStop(1, 'rgba(255,140,60,0)');
		gg.fillStyle = grad;
		gg.fillRect(0, 0, 128, 128);
	}
	const glowTex = new THREE.CanvasTexture(glowCanvas);
	const glow = new THREE.Sprite(
		new THREE.SpriteMaterial({
			map: glowTex,
			transparent: true,
			depthWrite: false,
			blending: THREE.AdditiveBlending
		})
	);
	glow.scale.setScalar(2.6);
	scene.add(glow);

	let paintedDark: boolean | null = null;
	const paint = (isDark: boolean) => {
		const c = new THREE.Color();
		for (let i = 0; i < COUNT; i++) {
			// Warm core, cool rim.
			c.setHSL(0.08 + hue[i] * 0.55, 0.9, isDark ? 0.65 : 0.3);
			colors[i * 3] = c.r;
			colors[i * 3 + 1] = c.g;
			colors[i * 3 + 2] = c.b;
		}
		(geo.getAttribute('color') as ThreeNS.BufferAttribute).needsUpdate = true;
		// Additive glow reads on a dark page; on a light page it would vanish.
		mat.blending = isDark ? THREE.AdditiveBlending : THREE.NormalBlending;
		mat.opacity = isDark ? 0.9 : 0.85;
		mat.needsUpdate = true;
		glow.visible = isDark;
		paintedDark = isDark;
	};

	camera.position.set(0, 4.2, 7.5);
	const tick = ticker();
	let spin = 1;
	let auto = 0;
	let tiltX = 0;
	let tiltY = 0;
	return {
		controls: [
			{ kind: 'range', id: 'arms', label: 'Arms', min: 2, max: 7, step: 1, value: arms },
			{ kind: 'range', id: 'twist', label: 'Twist', min: 0.3, max: 2.4, step: 0.05, value: twist },
			{ kind: 'range', id: 'spin', label: 'Spin', min: 0, max: 4, step: 0.05, value: spin }
		],
		set(id, value) {
			if (id === 'spin') {
				spin = Number(value);
				return;
			}
			if (id === 'arms') arms = Math.round(Number(value));
			else if (id === 'twist') twist = Number(value);
			layout();
			(geo.getAttribute('position') as ThreeNS.BufferAttribute).needsUpdate = true;
		},
		update(t, dt) {
			auto += tick(t) * 0.1 * spin;
			if (paintedDark !== dark()) paint(dark());
			tiltX = damp(tiltX, pointer.y * 0.4, 4, dt);
			tiltY = damp(tiltY, pointer.x * 0.5, 4, dt);
			group.rotation.y = auto + tiltY + orbit.yaw;
			group.rotation.x = tiltX + orbit.pitch;
			camera.lookAt(0, 0, 0);
		},
		dispose() {
			glowTex.dispose();
			(glow.material as ThreeNS.SpriteMaterial).dispose();
		}
	};
};

/** Three paths of the Lorenz system that start a millionth apart, and the day they part. */
export const lorenz: SceneBuilder = ({ THREE, scene, camera, pointer, orbit, dark }) => {
	const TRAIL = 2200;
	const H = 0.005;
	const PATHS = 3;
	const HUES = [0.02, 0.55, 0.83];
	let rho = CLASSIC.rho;
	let speed = 2;
	const params = () => ({ ...CLASSIC, rho });

	const starts = (): Vec3[] => [
		[1, 1, 1],
		[1 + 1e-6, 1, 1],
		[1, 1 + 1e-6, 1]
	];
	const heads: Vec3[] = starts();
	const pos = Array.from({ length: PATHS }, () => new Float32Array(TRAIL * 3));
	const col = Array.from({ length: PATHS }, () => new Float32Array(TRAIL * 4));
	const write = (k: number, i: number, p: Vec3) => {
		// The attractor stands on its z axis; the scene's up is y.
		pos[k][i * 3] = p[0];
		pos[k][i * 3 + 1] = p[2] - 25;
		pos[k][i * 3 + 2] = p[1];
	};
	const refill = () => {
		const s = starts();
		for (let k = 0; k < PATHS; k++) {
			const path = trajectory(s[k], TRAIL, H, params());
			for (let i = 0; i < TRAIL; i++) write(k, i, path[i]);
			heads[k] = step(path[TRAIL - 1], H, params());
		}
	};

	const group = new THREE.Group();
	group.scale.setScalar(0.13);
	scene.add(group);
	const lines: ThreeNS.Line[] = [];
	const tips = new THREE.BufferGeometry();
	const tipPos = new Float32Array(PATHS * 3);
	const tipCol = new Float32Array(PATHS * 3);
	tips.setAttribute('position', new THREE.BufferAttribute(tipPos, 3));
	tips.setAttribute('color', new THREE.BufferAttribute(tipCol, 3));
	const dotCanvas = document.createElement('canvas');
	dotCanvas.width = dotCanvas.height = 64;
	const dg = dotCanvas.getContext('2d');
	if (dg) {
		const grad = dg.createRadialGradient(32, 32, 0, 32, 32, 32);
		grad.addColorStop(0, 'rgba(255,255,255,1)');
		grad.addColorStop(0.35, 'rgba(255,255,255,0.9)');
		grad.addColorStop(1, 'rgba(255,255,255,0)');
		dg.fillStyle = grad;
		dg.fillRect(0, 0, 64, 64);
	}
	const dotTex = new THREE.CanvasTexture(dotCanvas);
	const tipMat = new THREE.PointsMaterial({
		size: 18,
		map: dotTex,
		sizeAttenuation: false,
		vertexColors: true,
		transparent: true,
		depthWrite: false
	});
	group.add(new THREE.Points(tips, tipMat));
	const lineMat = new THREE.LineBasicMaterial({
		vertexColors: true,
		transparent: true,
		depthWrite: false
	});
	for (let k = 0; k < PATHS; k++) {
		const g = new THREE.BufferGeometry();
		g.setAttribute('position', new THREE.BufferAttribute(pos[k], 3));
		g.setAttribute('color', new THREE.BufferAttribute(col[k], 4));
		const line = new THREE.Line(g, lineMat);
		line.frustumCulled = false;
		group.add(line);
		lines.push(line);
	}
	tips.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1000);

	let paintedDark: boolean | null = null;
	const paint = (isDark: boolean) => {
		const c = new THREE.Color();
		for (let k = 0; k < PATHS; k++) {
			c.setHSL(HUES[k], 0.95, isDark ? 0.62 : 0.4);
			for (let i = 0; i < TRAIL; i++) {
				// The oldest part of a path is faint and the newest is bright.
				const age = i / (TRAIL - 1);
				col[k][i * 4] = c.r;
				col[k][i * 4 + 1] = c.g;
				col[k][i * 4 + 2] = c.b;
				col[k][i * 4 + 3] = Math.pow(age, 1.8);
			}
			(lines[k].geometry.getAttribute('color') as ThreeNS.BufferAttribute).needsUpdate = true;
			tipCol[k * 3] = c.r;
			tipCol[k * 3 + 1] = c.g;
			tipCol[k * 3 + 2] = c.b;
		}
		(tips.getAttribute('color') as ThreeNS.BufferAttribute).needsUpdate = true;
		lineMat.blending = isDark ? THREE.AdditiveBlending : THREE.NormalBlending;
		lineMat.needsUpdate = true;
		tipMat.blending = isDark ? THREE.AdditiveBlending : THREE.NormalBlending;
		tipMat.needsUpdate = true;
		paintedDark = isDark;
	};

	const place = () => {
		for (let k = 0; k < PATHS; k++) {
			const i = TRAIL - 1;
			tipPos[k * 3] = pos[k][i * 3];
			tipPos[k * 3 + 1] = pos[k][i * 3 + 1];
			tipPos[k * 3 + 2] = pos[k][i * 3 + 2];
			(lines[k].geometry.getAttribute('position') as ThreeNS.BufferAttribute).needsUpdate = true;
		}
		(tips.getAttribute('position') as ThreeNS.BufferAttribute).needsUpdate = true;
	};
	refill();
	place();

	camera.position.set(0, 0.4, 9.5);
	const tick = ticker();
	let acc = 0;
	let auto = 0;
	let tiltX = 0;
	let tiltY = 0;
	return {
		controls: [
			{ kind: 'range', id: 'rho', label: 'Heat (rho)', min: 8, max: 40, step: 0.5, value: rho },
			{ kind: 'range', id: 'speed', label: 'Speed', min: 0.2, max: 6, step: 0.1, value: speed },
			{ kind: 'button', id: 'restart', label: 'Start again' }
		],
		set(id, value) {
			if (id === 'rho') rho = Number(value);
			else if (id === 'speed') speed = Number(value);
			else if (id === 'restart') {
				refill();
				place();
			}
		},
		update(t, dt) {
			if (paintedDark !== dark()) paint(dark());
			const d = tick(t);
			auto += d * 0.12;
			acc += d * speed;
			const n = Math.min(Math.floor(acc / H), 60);
			acc -= Math.floor(acc / H) * H;
			if (n > 0) {
				for (let k = 0; k < PATHS; k++) {
					pos[k].copyWithin(0, n * 3);
					for (let j = 0; j < n; j++) {
						write(k, TRAIL - n + j, heads[k]);
						heads[k] = step(heads[k], H, params());
					}
				}
				place();
			}
			tiltX = damp(tiltX, pointer.y * 0.25, 4, dt);
			tiltY = damp(tiltY, pointer.x * 0.4, 4, dt);
			group.rotation.y = auto + tiltY + orbit.yaw;
			group.rotation.x = tiltX + orbit.pitch;
			camera.lookAt(0, 0, 0);
		},
		dispose() {
			dotTex.dispose();
		},
		hover() {
			const apart = distance(heads[0], heads[1]);
			const word = apart < 0.01 ? 'still together' : apart < 1 ? 'starting to part' : 'far apart';
			return `Red and blue are ${apart < 0.01 ? apart.toExponential(1) : apart.toFixed(1)} apart: ${word}`;
		}
	};
};

const BULB_VERTEX = /* glsl */ `
	varying vec2 vUv;
	void main() {
		vUv = position.xy;
		gl_Position = vec4(position.xy, 0.0, 1.0);
	}
`;

// A Mandelbulb, drawn by marching a ray for each pixel. The fractal is the set of points that stay
// finite when z becomes z^n + c in three dimensions. The distance estimate tells each ray how far
// it can step without touching the surface.
const BULB_FRAGMENT = /* glsl */ `
	precision highp float;
	varying vec2 vUv;
	uniform vec2 uRes;
	uniform float uPower;
	uniform float uYaw;
	uniform float uPitch;
	uniform float uDist;
	uniform float uDark;
	uniform vec3 uTint;

	float de(vec3 p, out float trap) {
		vec3 z = p;
		float dr = 1.0;
		float r = 0.0;
		trap = 1e9;
		for (int i = 0; i < 7; i++) {
			r = length(z);
			if (r > 2.0) break;
			float theta = acos(clamp(z.z / r, -1.0, 1.0)) * uPower;
			float phi = atan(z.y, z.x) * uPower;
			dr = pow(r, uPower - 1.0) * uPower * dr + 1.0;
			float zr = pow(r, uPower);
			z = zr * vec3(sin(theta) * cos(phi), sin(phi) * sin(theta), cos(theta)) + p;
			trap = min(trap, dot(z, z));
		}
		return 0.5 * log(max(r, 1e-4)) * r / dr;
	}

	vec3 palette(float t) {
		return 0.5 + 0.5 * cos(6.28318 * (t * vec3(1.0) + uTint));
	}

	void main() {
		vec2 uv = vUv * vec2(uRes.x / uRes.y, 1.0);
		vec3 ro = uDist * vec3(cos(uPitch) * sin(uYaw), sin(uPitch), cos(uPitch) * cos(uYaw));
		vec3 fw = normalize(-ro);
		vec3 rt = normalize(cross(fw, vec3(0.0, 1.0, 0.0)));
		vec3 up = cross(rt, fw);
		vec3 rd = normalize(fw * 1.6 + rt * uv.x + up * uv.y);

		float t = 0.0;
		float trap = 0.0;
		float steps = 0.0;
		bool hit = false;
		for (int i = 0; i < 72; i++) {
			float tr;
			float d = de(ro + rd * t, tr);
			trap = tr;
			steps = float(i);
			if (d < 0.0006 * t) { hit = true; break; }
			t += d;
			if (t > 6.0) break;
		}

		vec4 outColor = vec4(0.0);
		if (hit) {
			vec3 p = ro + rd * t;
			float e = 0.0012 * t;
			float a, b, c, d2, f, g;
			vec3 n = normalize(vec3(
				de(p + vec3(e, 0, 0), a) - de(p - vec3(e, 0, 0), b),
				de(p + vec3(0, e, 0), c) - de(p - vec3(0, e, 0), d2),
				de(p + vec3(0, 0, e), f) - de(p - vec3(0, 0, e), g)
			));
			vec3 key = normalize(vec3(0.6, 0.8, 0.5));
			float diff = clamp(dot(n, key), 0.0, 1.0);
			float rim = pow(1.0 - clamp(dot(n, -rd), 0.0, 1.0), 3.0);
			// Rays that took many steps passed close to the surface: the crevices are darker.
			float ao = 1.0 - clamp(steps / 72.0, 0.0, 1.0) * 1.1;
			vec3 base = palette(0.02 + 0.3 * sqrt(clamp(trap, 0.0, 1.0)));
			vec3 col = base * (0.32 + 1.2 * diff) * (0.5 + 0.5 * ao) + rim * 0.5 * palette(0.14);
			// On a light page the surface is kept darker so that it reads on white.
			col *= mix(0.85, 1.0, uDark);
			outColor = vec4(col, 1.0);
		} else {
			// A soft halo where rays passed close, so the shape has a glow and no hard edge.
			float glow = pow(clamp(steps / 72.0, 0.0, 1.0), 2.2);
			outColor = vec4(palette(0.1) * mix(0.55, 1.0, uDark), glow * mix(0.45, 0.7, uDark));
		}
		gl_FragColor = outColor;
	}
`;

const BULB_TINTS: Record<string, [number, number, number]> = {
	ember: [0.0, 0.12, 0.25],
	ice: [0.5, 0.15, 0.0],
	acid: [0.3, 0.0, 0.45]
};

/** A Mandelbulb, ray-marched in a fragment shader. */
export const mandelbulb: SceneBuilder = ({ THREE, scene, renderer, pointer, orbit, dark }) => {
	const uniforms = {
		uRes: { value: new THREE.Vector2(1, 1) },
		uPower: { value: 8 },
		uYaw: { value: 0.6 },
		uPitch: { value: 0.35 },
		uDist: { value: 2.6 },
		uDark: { value: 1 },
		uTint: { value: new THREE.Vector3(...BULB_TINTS.ember) }
	};
	const mat = new THREE.ShaderMaterial({
		vertexShader: BULB_VERTEX,
		fragmentShader: BULB_FRAGMENT,
		uniforms,
		transparent: true,
		depthTest: false,
		depthWrite: false
	});
	const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
	quad.frustumCulled = false;
	scene.add(quad);

	const tick = ticker();
	const size = new THREE.Vector2();
	let auto = 0;
	let breathe = 1;
	let basePower = 8;
	let phase = 0;
	let tiltX = 0;
	let tiltY = 0;
	return {
		// A ray-marcher is heavy: it is drawn with fewer pixels than the screen has.
		pixelRatioCap: 1.25,
		controls: [
			{ kind: 'range', id: 'power', label: 'Power', min: 2, max: 12, step: 0.1, value: basePower },
			{
				kind: 'range',
				id: 'breathe',
				label: 'Breathing',
				min: 0,
				max: 1,
				step: 0.05,
				value: breathe
			},
			{
				kind: 'choice',
				id: 'tint',
				label: 'Colour',
				value: 'ember',
				options: [
					{ value: 'ember', label: 'Ember' },
					{ value: 'ice', label: 'Ice' },
					{ value: 'acid', label: 'Acid' }
				]
			}
		],
		set(id, value) {
			if (id === 'power') basePower = Number(value);
			else if (id === 'breathe') breathe = Number(value);
			else if (id === 'tint') uniforms.uTint.value.set(...BULB_TINTS[String(value)]);
		},
		update(t, dt) {
			const d = tick(t);
			auto += d * 0.18;
			phase += d * 0.35;
			// The power drifts up and down a little, and the shape grows and folds as it does.
			uniforms.uPower.value = basePower + Math.sin(phase) * 1.4 * breathe;
			tiltX = damp(tiltX, pointer.y * 0.25, 4, dt);
			tiltY = damp(tiltY, pointer.x * 0.4, 4, dt);
			uniforms.uYaw.value = auto + tiltY + orbit.yaw + 0.6;
			uniforms.uPitch.value = Math.max(-1.35, Math.min(1.35, 0.35 + tiltX + orbit.pitch));
			uniforms.uDist.value = 2.6 / orbit.zoom;
			uniforms.uDark.value = dark() ? 1 : 0;
			// The drawing buffer's size in pixels gives the aspect of the picture.
			renderer.getDrawingBufferSize(size);
			uniforms.uRes.value.copy(size);
		}
	};
};
