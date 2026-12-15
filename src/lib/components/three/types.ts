import type * as ThreeNS from 'three';

export type Three = typeof ThreeNS;

export interface SceneContext {
	THREE: Three;
	scene: ThreeNS.Scene;
	camera: ThreeNS.PerspectiveCamera;
	renderer: ThreeNS.WebGLRenderer;
	/** Pointer position over the canvas, -1..1 on both axes (0,0 when idle). */
	pointer: { x: number; y: number };
	/** True while the page is in dark mode. Read it each frame; it can change. */
	dark: () => boolean;
	reducedMotion: boolean;
}

export interface SceneHandle {
	/** Called every frame while the canvas is on screen. t and dt are in seconds. */
	update: (t: number, dt: number) => void;
	dispose?: () => void;
}

export type SceneBuilder = (ctx: SceneContext) => SceneHandle;
