# /typegpu

A 100,000-particle simulation on the GPU, written in TypeScript with TypeGPU. It reacts to the
microphone and the webcam, and it can be played as an instrument with hand gestures. All opt-in.

## Files

- `src/routes/typegpu/+page.svelte`: the page, buttons, sliders and the animation loop.
- `src/lib/typegpu/particleField.ts`: the compute shader (move), the render shader (draw), the trail
  texture and the final pass to the canvas. Needs a WebGPU device, so it is excluded from coverage.
- `src/lib/typegpu/audioAnalysis.ts`: spectrum to bass / mid / treble / centroid, auto gain, beat finder.
- `src/lib/typegpu/cameraField.ts`: webcam frame to a grid of colour, presence (motion plus edges) and slope.
- `src/lib/typegpu/media.ts`: `getUserMedia`, WebAudio and the demo beat. Excluded from coverage.
- `src/lib/typegpu/gestures.ts`: gesture names, camera-to-screen mapping, lead / support hand roles, and the stabiliser that turns jumpy per-frame guesses into gestures that hold.
- `src/lib/typegpu/performance.ts`: the rules of the instrument (no audio, no camera): hands in, musical state and events out. Scales, chords, edge-triggered actions and the combos.
- `src/lib/typegpu/handTracker.ts`: MediaPipe gesture recogniser (wasm + model served from `static/mediapipe`). Excluded from coverage.
- `src/lib/typegpu/instrument.ts`: the WebAudio synth that plays a `PerformanceState`: lead, pad, arpeggio, drums, echo, reverb. Excluded from coverage.
- `src/lib/typegpu/mediaErrors.ts`: permission errors turned into plain sentences.

## How the input moves the particles

- Bass pulls harder, and a bass hit sends a shock wave out from the focus.
- Mid tones raise the swirl. Treble makes the particles shiver and grow a little.
- The brightness of the sound (spectral centroid) steers the colour wheel.
- With the camera on, particles climb the slope of "presence", so they gather on edges and on motion,
  slow down there, and take the colour of the camera cell under them.

## Hand instrument

The lead hand is the one on the right of the screen (or the only hand); the support hand is on the left.

| Lead hand | |
|---|---|
| left / right | pitch, snapped to the scale (two octaves) |
| up / down | brightness |
| open palm | play the melody |
| fist | silence |
| pointing up | arpeggiate the current chord |
| victory | next chord (Am F C G in minor scales, A E F#m D in major) |
| thumb up / down | octave up / down |
| I love you | drums on / off |

| Support hand | |
|---|---|
| height | volume |
| left / right | echo |
| victory | next scale (minor pentatonic, major pentatonic, Dorian, Lydian; key of A) |
| thumb up / down | tempo +10 / -10 bpm (70 to 160) |
| I love you | drums on / off |

Combos: **Drop** (lead fist, then open palm), **Rise** (lead thumb up twice within 1.2 s), **Prism**
(point, victory, open palm within 3 s; the colours spin for 4 s), **Hype** (I love you with both hands),
**Freeze** (both fists: the echo loops and the particles hold still), **Swell** (both palms open; the
wider apart, the more echo and room).

Hands also pull the particles directly. The synth feeds the same analyser as the microphone, so the
particles react to what it plays. To change a rule, change `performance.ts` and its tests; the page and
the synth only read its state.

The tracker needs `static/mediapipe/wasm`, which `scripts/sync-mediapipe.cjs` copies from `node_modules`
(run by `predev` and `prebuild`). The model is committed. See `static/mediapipe/README.md`.

## Privacy

The microphone feeds an analyser only: it is never connected to the speakers. The camera frame is
drawn into a small canvas (about 40 rows) and read back in the same tab. Nothing is recorded or sent.
Hand tracking runs in the tab too: the wasm runtime and the model are served from this site, so no
third party sees the camera. Everything stays off until a visitor presses a button, and it is all
stopped when the page closes.

## Checking it without a screen

Headless Chrome with `--use-webgpu-adapter=swiftshader --use-angle=swiftshader --enable-features=Vulkan
--use-vulkan=swiftshader` runs WebGPU. Add `--use-fake-device-for-media-stream
--use-fake-ui-for-media-stream` for a fake camera and microphone, and
`--use-file-for-fake-video-capture=hand.y4m` to feed it a photo of a hand (MediaPipe's sample
images `thumb_up.jpg`, `victory.jpg`, `pointing_up.jpg`, `fist.jpg` work; convert with ffmpeg). Run the demo beat inside
`test-sink run --` so it stays off the speakers.
