# /typegpu

A 100,000-particle simulation on the GPU, written in TypeScript with TypeGPU. It reacts to the
microphone and the webcam, both opt-in.

## Files

- `src/routes/typegpu/+page.svelte`: the page, buttons, sliders and the animation loop.
- `src/lib/typegpu/particleField.ts`: the compute shader (move), the render shader (draw), the trail
  texture and the final pass to the canvas. Needs a WebGPU device, so it is excluded from coverage.
- `src/lib/typegpu/audioAnalysis.ts`: spectrum to bass / mid / treble / centroid, auto gain, beat finder.
- `src/lib/typegpu/cameraField.ts`: webcam frame to a grid of colour, presence (motion plus edges) and slope.
- `src/lib/typegpu/media.ts`: `getUserMedia`, WebAudio and the demo beat. Excluded from coverage.
- `src/lib/typegpu/mediaErrors.ts`: permission errors turned into plain sentences.

## How the input moves the particles

- Bass pulls harder, and a bass hit sends a shock wave out from the focus.
- Mid tones raise the swirl. Treble makes the particles shiver and grow a little.
- The brightness of the sound (spectral centroid) steers the colour wheel.
- With the camera on, particles climb the slope of "presence", so they gather on edges and on motion,
  slow down there, and take the colour of the camera cell under them.

## Privacy

The microphone feeds an analyser only: it is never connected to the speakers. The camera frame is
drawn into a small canvas (about 40 rows) and read back in the same tab. Nothing is recorded or sent.
Both stay off until a visitor presses a button, and both are stopped when the page closes.

## Checking it without a screen

Headless Chrome with `--use-webgpu-adapter=swiftshader --use-angle=swiftshader --enable-features=Vulkan
--use-vulkan=swiftshader` runs WebGPU. Add `--use-fake-device-for-media-stream
--use-fake-ui-for-media-stream` for a fake camera and microphone. Run the demo beat inside
`test-sink run --` so it stays off the speakers.
