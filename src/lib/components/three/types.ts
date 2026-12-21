import type * as ThreeNS from 'three';

export type Three = typeof ThreeNS;

/** How the visitor has turned and zoomed the scene. A scene adds it to its own motion. */
export interface Orbit {
	/** Radians about the vertical axis. */
	yaw: number;
	/** Radians about the horizontal axis, kept between -1.2 and 1.2. */
	pitch: number;
	/** 1 is the scene as built. The canvas applies it to the camera. */
	zoom: number;
}

export interface SceneContext {
	THREE: Three;
	scene: ThreeNS.Scene;
	camera: ThreeNS.PerspectiveCamera;
	renderer: ThreeNS.WebGLRenderer;
	/** Pointer position over the canvas, -1..1 on both axes (0,0 when idle). */
	pointer: { x: number; y: number };
	/** Dragging, the keys and a pinch turn and zoom this. Add it to the scene's own rotation. */
	orbit: Orbit;
	/** True while the page is in dark mode. Read it each frame; it can change. */
	dark: () => boolean;
	/** The visitor asked for less motion. The canvas starts paused, and Play is still theirs to press. */
	reducedMotion: boolean;
}

/** A knob under the scene. The scene says what it has; the canvas draws it. */
export type Control =
	| {
			kind: 'range';
			id: string;
			label: string;
			min: number;
			max: number;
			step: number;
			value: number;
	  }
	| {
			kind: 'choice';
			id: string;
			label: string;
			options: { value: string; label: string }[];
			value: string;
	  }
	| { kind: 'button'; id: string; label: string };

export interface SceneHandle {
	/**
	 * Called every frame while the canvas is on screen. `t` is seconds of running time: it stops
	 * while the scene is paused. `dt` is the real time since the last frame.
	 */
	update: (t: number, dt: number) => void;
	dispose?: () => void;
	/** The most pixels per CSS pixel this scene should be drawn with. A heavy shader asks for less. */
	pixelRatioCap?: number;
	controls?: Control[];
	/** A knob moved (or a button was pressed). */
	set?: (id: string, value: number | string) => void;
	/**
	 * What lies under the pointer, as a line of text, or null. Called after the frame is drawn.
	 * `x` and `y` are the pointer, -1..1.
	 */
	hover?: (x: number, y: number) => string | null;
}

export type SceneBuilder = (ctx: SceneContext) => SceneHandle;
