import type { SceneBuilder } from './types';
import { primesUpTo, ulamCoords } from '$lib/three/primes';

/** Ease a value toward a target, frame-rate independent. */
const damp = (cur: number, target: number, rate: number, dt: number) =>
	cur + (target - cur) * (1 - Math.exp(-rate * dt));

/** The first primes laid out on an Ulam spiral, lifted by the gap to the next prime. */
export const primeSpiral: SceneBuilder = ({
	THREE,
	scene,
	camera,
	pointer,
	dark,
	reducedMotion
}) => {
	const primes = primesUpTo(90000);
	const pos = new Float32Array(primes.length * 3);
	const gaps = new Float32Array(primes.length);
	let maxGap = 1;
	for (let i = 0; i < primes.length; i++) {
		const gap = (primes[i + 1] ?? primes[i] + 2) - primes[i];
		gaps[i] = gap;
		if (gap > maxGap) maxGap = gap;
		const [x, z] = ulamCoords(primes[i]);
		pos[i * 3] = x;
		pos[i * 3 + 1] = Math.log2(gap) * 2.2;
		pos[i * 3 + 2] = z;
	}
	const colors = new Float32Array(primes.length * 3);
	const geo = new THREE.BufferGeometry();
	geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
	geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
	const mat = new THREE.PointsMaterial({ size: 2.6, vertexColors: true, sizeAttenuation: true });
	const points = new THREE.Points(geo, mat);
	const group = new THREE.Group();
	group.add(points);
	scene.add(group);

	let paintedDark: boolean | null = null;
	const paint = (isDark: boolean) => {
		const c = new THREE.Color();
		for (let i = 0; i < primes.length; i++) {
			const t = Math.log2(gaps[i]) / Math.log2(maxGap);
			// Small gaps cool, big gaps warm. Light mode uses deeper tones for contrast.
			c.setHSL(0.62 - t * 0.62, 1, isDark ? 0.6 : 0.26);
			colors[i * 3] = c.r;
			colors[i * 3 + 1] = c.g;
			colors[i * 3 + 2] = c.b;
		}
		(geo.getAttribute('color') as import('three').BufferAttribute).needsUpdate = true;
		paintedDark = isDark;
	};

	camera.position.set(0, 330, 200);
	let tiltX = 0;
	let tiltY = 0;
	return {
		update(t, dt) {
			if (paintedDark !== dark()) paint(dark());
			tiltX = damp(tiltX, pointer.y * 0.35, 4, dt);
			tiltY = damp(tiltY, pointer.x * 0.5, 4, dt);
			group.rotation.y = (reducedMotion ? 0 : t * 0.08) + tiltY;
			group.rotation.x = tiltX;
			camera.lookAt(0, 0, 0);
		}
	};
};

/** A glossy torus knot lit by two lights that chase the pointer. */
export const torusKnot: SceneBuilder = ({ THREE, scene, camera, pointer, dark, reducedMotion }) => {
	const geo = new THREE.TorusKnotGeometry(1.2, 0.38, 320, 48, 2, 3);
	const mat = new THREE.MeshPhysicalMaterial({
		color: 0x7c3aed,
		metalness: 0.1,
		roughness: 0.25,
		clearcoat: 1,
		clearcoatRoughness: 0.1,
		iridescence: 1,
		iridescenceIOR: 1.6
	});
	const knot = new THREE.Mesh(geo, mat);
	scene.add(knot);
	scene.add(new THREE.AmbientLight(0xffffff, 0.55));
	const warm = new THREE.PointLight(0xffa04d, 70, 0, 1.6);
	const cool = new THREE.PointLight(0x4dd0ff, 70, 0, 1.6);
	scene.add(warm, cool);
	camera.position.set(0, 0, 6);

	let lx = 0;
	let ly = 0;
	return {
		update(t, dt) {
			lx = damp(lx, pointer.x * 4, 5, dt);
			ly = damp(ly, pointer.y * 3, 5, dt);
			warm.position.set(lx + 2, ly + 2, 3);
			cool.position.set(-lx - 2, -ly - 1, 3);
			if (!reducedMotion) {
				knot.rotation.x = t * 0.2;
				knot.rotation.y = t * 0.3;
			}
			mat.color.set(dark() ? 0x8b5cf6 : 0x5b21b6);
		}
	};
};

/** A field of instanced columns riding three crossing waves. */
export const waveField: SceneBuilder = ({ THREE, scene, camera, pointer, dark, reducedMotion }) => {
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
	camera.position.set(0, 7, 11);

	const m = new THREE.Matrix4();
	const q = new THREE.Quaternion();
	const p = new THREE.Vector3();
	const s = new THREE.Vector3();
	const c = new THREE.Color();
	let tiltX = 0;
	let tiltY = 0;
	return {
		update(t, dt) {
			const time = reducedMotion ? 0 : t;
			const isDark = dark();
			let i = 0;
			for (let ix = 0; ix < N; ix++) {
				for (let iz = 0; iz < N; iz++) {
					const x = (ix - N / 2) * spacing;
					const z = (iz - N / 2) * spacing;
					const h =
						Math.sin(x * 1.3 + time * 1.2) * 0.5 +
						Math.sin(z * 1.7 - time * 0.9) * 0.4 +
						Math.sin((x + z) * 0.9 + time * 0.6) * 0.3;
					const height = 0.9 + h;
					p.set(x, height / 2, z);
					s.set(1, Math.max(height, 0.05), 1);
					m.compose(p, q, s);
					mesh.setMatrixAt(i, m);
					const k = (h + 1.2) / 2.4;
					c.setHSL(0.55 + k * 0.25, 0.8, isDark ? 0.35 + k * 0.3 : 0.25 + k * 0.2);
					mesh.setColorAt(i, c);
					i++;
				}
			}
			mesh.instanceMatrix.needsUpdate = true;
			if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
			tiltX = damp(tiltX, pointer.y * 0.25, 4, dt);
			tiltY = damp(tiltY, pointer.x * 0.6, 4, dt);
			group.rotation.y = tiltY;
			group.rotation.x = tiltX;
			camera.lookAt(0, 0.5, 0);
		}
	};
};

/** A few tens of thousands of points in four spiral arms. */
export const galaxy: SceneBuilder = ({ THREE, scene, camera, pointer, dark, reducedMotion }) => {
	const COUNT = 30000;
	const ARMS = 4;
	const R = 5;
	const pos = new Float32Array(COUNT * 3);
	const hue = new Float32Array(COUNT);
	const rnd = (() => {
		// Small deterministic generator so the galaxy looks the same every visit.
		let a = 0x9e3779b9;
		return () => {
			a = (a + 0x6d2b79f5) | 0;
			let t = Math.imul(a ^ (a >>> 15), 1 | a);
			t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
			return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
		};
	})();
	for (let i = 0; i < COUNT; i++) {
		const radius = Math.pow(rnd(), 1.6) * R;
		const arm = ((i % ARMS) / ARMS) * Math.PI * 2;
		const angle = arm + radius * 1.1;
		const spread = (0.12 + radius * 0.07) * (rnd() + rnd() + rnd() - 1.5);
		pos[i * 3] = Math.cos(angle) * radius + spread * (rnd() - 0.5) * 3;
		pos[i * 3 + 1] = (rnd() - 0.5) * 0.35 * (1 - radius / R + 0.2);
		pos[i * 3 + 2] = Math.sin(angle) * radius + spread * (rnd() - 0.5) * 3;
		hue[i] = radius / R;
	}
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
		(geo.getAttribute('color') as import('three').BufferAttribute).needsUpdate = true;
		// Additive glow reads on a dark page; on a light page it would vanish.
		mat.blending = isDark ? THREE.AdditiveBlending : THREE.NormalBlending;
		mat.opacity = isDark ? 0.9 : 0.85;
		mat.needsUpdate = true;
		paintedDark = isDark;
	};

	camera.position.set(0, 4.2, 7.5);
	let tiltX = 0;
	let tiltY = 0;
	return {
		update(t, dt) {
			if (paintedDark !== dark()) paint(dark());
			tiltX = damp(tiltX, pointer.y * 0.4, 4, dt);
			tiltY = damp(tiltY, pointer.x * 0.5, 4, dt);
			group.rotation.y = (reducedMotion ? 0 : t * 0.1) + tiltY;
			group.rotation.x = tiltX;
			camera.lookAt(0, 0, 0);
		}
	};
};
