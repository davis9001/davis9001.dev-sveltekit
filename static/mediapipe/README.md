# MediaPipe assets

Used by the hand instrument on `/typegpu`. Served from this site so the camera image is never sent to a third party.

- `gesture_recognizer.task`: Google's MediaPipe gesture recogniser model (float16, v1), from
  https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task
  Apache License 2.0.
- `wasm/`: the `@mediapipe/tasks-vision` runtime (Apache License 2.0). Not committed: `scripts/sync-mediapipe.cjs`
  copies it from `node_modules` before `dev` and `build`.
