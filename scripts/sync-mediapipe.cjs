// Copies the MediaPipe wasm runtime from node_modules into static/mediapipe/wasm, so the hand
// tracker loads it from this site and nothing about the camera goes to a third party.
// The model (static/mediapipe/gesture_recognizer.task) is committed; the wasm is not (15 MB).
const fs = require('fs');
const path = require('path');

const from = path.join(__dirname, '..', 'node_modules', '@mediapipe', 'tasks-vision', 'wasm');
const to = path.join(__dirname, '..', 'static', 'mediapipe', 'wasm');
const files = ['vision_wasm_internal.js', 'vision_wasm_internal.wasm'];

if (!fs.existsSync(from)) {
	console.warn('sync-mediapipe: @mediapipe/tasks-vision is not installed, skipping');
	process.exit(0);
}
fs.mkdirSync(to, { recursive: true });
for (const f of files) {
	const src = path.join(from, f);
	const dst = path.join(to, f);
	if (fs.existsSync(dst) && fs.statSync(dst).size === fs.statSync(src).size) continue;
	fs.copyFileSync(src, dst);
	console.log('sync-mediapipe: copied', f);
}
