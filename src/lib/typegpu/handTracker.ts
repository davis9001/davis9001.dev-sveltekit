/**
 * Hand tracking with MediaPipe's gesture recogniser. The wasm runtime and the model are served from
 * this site (see scripts/sync-mediapipe.cjs and static/mediapipe), so the video never leaves the page
 * and no third party is contacted.
 */
import { isGesture, pinchGap, videoToScreen, type RawHand } from './gestures';
import { readHand } from './handshape';

export interface Point {
	x: number;
	y: number;
}

export interface TrackedFrame {
	hands: RawHand[];
	/** The 21 landmarks of each hand, in the same -1..1 screen space as `hands`. */
	landmarks: Point[][];
}

export interface HandTracker {
	/** Look at the current video frame. Returns null when there is no new frame yet. */
	detect(video: HTMLVideoElement, screenAspect: number): TrackedFrame | null;
	/** `GPU` or `CPU`, whichever MediaPipe ended up running on. */
	delegate: string;
	close(): void;
}

/** Wrist and the knuckles of the four fingers: a steady stand-in for the middle of the palm. */
const PALM = [0, 5, 9, 13, 17];

export async function createHandTracker(baseUrl: string): Promise<HandTracker> {
	const { FilesetResolver, GestureRecognizer } = await import('@mediapipe/tasks-vision');
	const vision = await FilesetResolver.forVisionTasks(`${baseUrl}/mediapipe/wasm`);

	const make = (delegate: 'GPU' | 'CPU') =>
		GestureRecognizer.createFromOptions(vision, {
			baseOptions: { modelAssetPath: `${baseUrl}/mediapipe/gesture_recognizer.task`, delegate },
			runningMode: 'VIDEO',
			numHands: 2,
			minHandDetectionConfidence: 0.5,
			minHandPresenceConfidence: 0.5,
			minTrackingConfidence: 0.5
		});

	let delegate = 'GPU';
	let recognizer;
	try {
		recognizer = await make('GPU');
	} catch {
		delegate = 'CPU';
		recognizer = await make('CPU');
	}

	let lastVideoTime = -1;
	let lastStamp = 0;

	return {
		delegate,
		detect(video, screenAspect) {
			if (video.readyState < 2 || !video.videoWidth) return null;
			if (video.currentTime === lastVideoTime) return null;
			lastVideoTime = video.currentTime;
			// MediaPipe wants strictly rising timestamps.
			lastStamp = Math.max(performance.now(), lastStamp + 1);
			const result = recognizer.recognizeForVideo(video, lastStamp);
			const videoAspect = video.videoWidth / video.videoHeight;

			const hands: RawHand[] = [];
			const landmarks: Point[][] = [];
			result.landmarks.forEach((points, i) => {
				const mapped = points.map((p) => videoToScreen(p.x, p.y, videoAspect, screenAspect));
				landmarks.push(mapped);
				const palm = PALM.reduce(
					(sum, k) => ({
						x: sum.x + mapped[k].x / PALM.length,
						y: sum.y + mapped[k].y / PALM.length
					}),
					{ x: 0, y: 0 }
				);
				const top = result.gestures[i]?.[0];
				let name = top && isGesture(top.categoryName) ? top.categoryName : 'None';
				// In pixels of the video, where the units are square. z has the scale of x.
				const shape = readHand(
					points.map((p) => ({
						x: p.x * video.videoWidth,
						y: p.y * video.videoHeight,
						z: p.z * video.videoWidth
					}))
				);
				// The recogniser has no name for the horns and the shaka, and calls them "I love you" or a
				// thumb up or down. The shape of the hand is the better witness for these two.
				if (shape?.extra === 'Rock' || shape?.extra === 'Call') name = 'None';
				const square = (k: number) => ({ x: mapped[k].x * screenAspect, y: mapped[k].y });
				const wrist = square(0);
				const knuckle = square(9);
				const trace = {
					index: square(8),
					little: square(20),
					size: Math.hypot(knuckle.x - wrist.x, knuckle.y - wrist.y)
				};
				// Measured in pixels of the video, where the units are square.
				const pinch = pinchGap(
					points.map((p) => ({ x: p.x * video.videoWidth, y: p.y * video.videoHeight }))
				);
				hands.push({
					gesture: name,
					score: top?.score ?? 0,
					x: palm.x,
					y: palm.y,
					pinch,
					shape,
					trace
				});
			});
			return { hands, landmarks };
		},
		close() {
			recognizer.close();
		}
	};
}
