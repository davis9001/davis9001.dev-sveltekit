/**
 * Browser glue for the sound and the camera. Everything stays in the page: the microphone and the
 * camera are read locally and nothing is recorded or sent anywhere.
 */

export type AudioSourceKind = 'mic' | 'hands';

export interface AudioSource {
	kind: AudioSourceKind;
	sampleRate: number;
	/** Fill `into` with the current spectrum (bytes, 0..255) and return it. */
	spectrum(into: Uint8Array): Uint8Array;
	binCount: number;
	/** The sound as a stream, for a recording of the page. The microphone does not offer one. */
	stream?(): MediaStream;
	stop(): void;
}

export interface CameraSource {
	/** The live video, for the hand tracker. Not attached to the page. */
	video: HTMLVideoElement;
	/** Draw the latest video frame into a `cols * rows` grid, mirrored and cropped to that shape. */
	sample(cols: number, rows: number): Uint8ClampedArray | null;
	stop(): void;
}

function makeAudioContext(): AudioContext {
	const Ctor =
		window.AudioContext ??
		(window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
	return new Ctor();
}

function analyserFor(ctx: AudioContext): AnalyserNode {
	const analyser = ctx.createAnalyser();
	analyser.fftSize = 2048;
	analyser.smoothingTimeConstant = 0.45;
	analyser.minDecibels = -90;
	analyser.maxDecibels = -20;
	return analyser;
}

export async function startMicrophone(): Promise<AudioSource> {
	if (!navigator.mediaDevices?.getUserMedia) throw new DOMException('no media', 'NotFoundError');
	const stream = await navigator.mediaDevices.getUserMedia({
		// Music through a laptop mic gets flattened by the usual speech processing, so ask for it raw.
		audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
		video: false
	});
	const ctx = makeAudioContext();
	await ctx.resume();
	const analyser = analyserFor(ctx);
	// The microphone goes to the analyser only. It is never connected to the speakers.
	ctx.createMediaStreamSource(stream).connect(analyser);
	return {
		kind: 'mic',
		sampleRate: ctx.sampleRate,
		binCount: analyser.frequencyBinCount,
		spectrum(into) {
			analyser.getByteFrequencyData(into as Uint8Array<ArrayBuffer>);
			return into;
		},
		stop() {
			for (const t of stream.getTracks()) t.stop();
			void ctx.close();
		}
	};
}

export async function startCamera(): Promise<CameraSource> {
	if (!navigator.mediaDevices?.getUserMedia) throw new DOMException('no media', 'NotFoundError');
	const stream = await navigator.mediaDevices.getUserMedia({
		video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
		audio: false
	});
	const video = document.createElement('video');
	video.muted = true;
	video.playsInline = true;
	video.srcObject = stream;
	try {
		await video.play();
	} catch (err) {
		for (const t of stream.getTracks()) t.stop();
		throw err;
	}

	const scratch = document.createElement('canvas');
	const g = scratch.getContext('2d', { willReadFrequently: true });
	return {
		video,
		sample(cols, rows) {
			if (!g || video.readyState < 2 || !video.videoWidth) return null;
			if (scratch.width !== cols || scratch.height !== rows) {
				scratch.width = cols;
				scratch.height = rows;
			}
			// Crop the video to the grid's shape (cover), and mirror it so it moves like a mirror.
			const vw = video.videoWidth;
			const vh = video.videoHeight;
			const want = cols / rows;
			let sw = vw;
			let sh = vw / want;
			if (sh > vh) {
				sh = vh;
				sw = vh * want;
			}
			g.setTransform(-1, 0, 0, 1, cols, 0);
			g.drawImage(video, (vw - sw) / 2, (vh - sh) / 2, sw, sh, 0, 0, cols, rows);
			g.setTransform(1, 0, 0, 1, 0, 0);
			return g.getImageData(0, 0, cols, rows).data;
		},
		stop() {
			for (const t of stream.getTracks()) t.stop();
			video.srcObject = null;
		}
	};
}
