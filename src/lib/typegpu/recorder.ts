/**
 * Records the canvas, with the page's own sound when there is one, into a video file that is saved
 * on the visitor's device. Nothing is uploaded. The microphone is never part of a recording.
 */

export interface ClipRecorder {
	/** Stop and save. Also happens by itself at `maxSeconds`. */
	stop(): void;
}

export interface ClipOptions {
	canvas: HTMLCanvasElement;
	/** The page's sound, or null for a silent clip. */
	audio: MediaStream | null;
	maxSeconds: number;
	/** Called once, with the finished file or with null when nothing was captured. */
	onDone(file: { blob: Blob; name: string } | null): void;
}

const TYPES = [
	'video/webm;codecs=vp9,opus',
	'video/webm;codecs=vp8,opus',
	'video/webm',
	'video/mp4'
];

export function canRecordClips(): boolean {
	return (
		typeof MediaRecorder !== 'undefined' &&
		typeof HTMLCanvasElement !== 'undefined' &&
		'captureStream' in HTMLCanvasElement.prototype
	);
}

export function startClip(options: ClipOptions): ClipRecorder {
	const video = options.canvas.captureStream(60);
	const tracks = [...video.getVideoTracks(), ...(options.audio?.getAudioTracks() ?? [])];
	const stream = new MediaStream(tracks);
	const mimeType = TYPES.find((t) => MediaRecorder.isTypeSupported(t));
	const recorder = new MediaRecorder(stream, {
		...(mimeType ? { mimeType } : {}),
		videoBitsPerSecond: 8_000_000
	});
	const chunks: Blob[] = [];
	recorder.ondataavailable = (e) => {
		if (e.data.size > 0) chunks.push(e.data);
	};
	let timer = 0;
	recorder.onstop = () => {
		window.clearTimeout(timer);
		// Only the canvas track is ours to end. The sound belongs to the synth, which goes on playing.
		for (const t of video.getVideoTracks()) t.stop();
		if (chunks.length === 0) return options.onDone(null);
		const type = recorder.mimeType || mimeType || 'video/webm';
		// The visitor's own clock, as 2026-12-16-22-23-03.
		const now = new Date();
		const two = (n: number) => String(n).padStart(2, '0');
		const stamp = [
			now.getFullYear(),
			two(now.getMonth() + 1),
			two(now.getDate()),
			two(now.getHours()),
			two(now.getMinutes()),
			two(now.getSeconds())
		].join('-');
		options.onDone({
			blob: new Blob(chunks, { type }),
			name: `typegpu-${stamp}.${type.includes('mp4') ? 'mp4' : 'webm'}`
		});
	};
	recorder.start(500);
	const stop = () => {
		if (recorder.state !== 'inactive') recorder.stop();
	};
	timer = window.setTimeout(stop, options.maxSeconds * 1000);
	return { stop };
}

/** Hands a file to the browser's own download. */
export function saveFile(file: { blob: Blob; name: string }): void {
	const url = URL.createObjectURL(file.blob);
	const a = document.createElement('a');
	a.href = url;
	a.download = file.name;
	document.body.appendChild(a);
	a.click();
	a.remove();
	window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
