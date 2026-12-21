/**
 * The Lorenz system: three equations for a layer of air heated from below. Two paths that start
 * a hair apart stay together for a while and then part for good, which is why a weather forecast
 * has a horizon.
 *
 *   dx/dt = sigma (y - x)
 *   dy/dt = x (rho - z) - y
 *   dz/dt = x y - beta z
 */
export interface LorenzParams {
	sigma: number;
	rho: number;
	beta: number;
}
export type Vec3 = [number, number, number];

export const CLASSIC: LorenzParams = { sigma: 10, rho: 28, beta: 8 / 3 };

export function derivative([x, y, z]: Vec3, { sigma, rho, beta }: LorenzParams): Vec3 {
	return [sigma * (y - x), x * (rho - z) - y, x * y - beta * z];
}

/** One step of the fourth-order Runge-Kutta method. */
export function step(p: Vec3, dt: number, params: LorenzParams = CLASSIC): Vec3 {
	const add = (a: Vec3, b: Vec3, k: number): Vec3 => [
		a[0] + b[0] * k,
		a[1] + b[1] * k,
		a[2] + b[2] * k
	];
	const k1 = derivative(p, params);
	const k2 = derivative(add(p, k1, dt / 2), params);
	const k3 = derivative(add(p, k2, dt / 2), params);
	const k4 = derivative(add(p, k3, dt), params);
	return [
		p[0] + (dt / 6) * (k1[0] + 2 * k2[0] + 2 * k3[0] + k4[0]),
		p[1] + (dt / 6) * (k1[1] + 2 * k2[1] + 2 * k3[1] + k4[1]),
		p[2] + (dt / 6) * (k1[2] + 2 * k2[2] + 2 * k3[2] + k4[2])
	];
}

export const distance = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** `count` points of the path from `start`, `dt` apart. The first is `start`. */
export function trajectory(
	start: Vec3,
	count: number,
	dt: number,
	params: LorenzParams = CLASSIC
): Vec3[] {
	const out: Vec3[] = [];
	let p = start;
	for (let i = 0; i < count; i++) {
		out.push(p);
		p = step(p, dt, params);
	}
	return out;
}
