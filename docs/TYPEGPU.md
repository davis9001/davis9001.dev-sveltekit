# /typegpu

From 50,000 to 1,000,000 particles on the GPU, written in TypeScript with TypeGPU. It is an instrument:
play it with hand gestures in front of the webcam, or with touch, a mouse or the keyboard. It also
reacts to the microphone and the webcam. All opt-in.

## Files

- `src/routes/typegpu/+page.svelte`: the page, buttons, controls, the stage overlay and the animation loop.
- `src/lib/typegpu/particleField.ts`: every shader and the frame. Needs a WebGPU device, so it is excluded from coverage.
- `src/lib/typegpu/quality.ts`: the particle-count tiers and `AutoQuality`, which picks a tier from the frame rate.
- `src/lib/typegpu/audioAnalysis.ts`: spectrum to bass / mid / treble / centroid, auto gain, beat finder.
- `src/lib/typegpu/cameraField.ts`: webcam frame to a grid of colour, presence (motion plus edges) and slope.
- `src/lib/typegpu/media.ts`: `getUserMedia`, WebAudio and the demo beat. Excluded from coverage.
- `src/lib/typegpu/gestures.ts`: gesture names, camera-to-screen mapping, lead / support hand roles, `pinchGap`, and the stabiliser that turns jumpy per-frame guesses into gestures (and pinches) that hold.
- `src/lib/typegpu/virtualHands.ts`: hands made from pointers and keys. It produces the same `Hands` as the camera tracker, so the rules do not know the difference.
- `src/lib/typegpu/performance.ts`: the rules of the instrument (no audio, no camera): hands in, musical state and events out. Scales, chords, lanes, edge-triggered actions and the combos.
- `src/lib/typegpu/looper.ts`: the two-bar loop, as a state machine stepped once per sixteenth note.
- `src/lib/typegpu/handTracker.ts`: MediaPipe gesture recogniser (wasm + model served from `static/mediapipe`). Excluded from coverage.
- `src/lib/typegpu/instrument.ts`: the WebAudio synth that plays a `PerformanceState`: lead, pad, arpeggio, drums and bass, bell, clap, loop playback, echo, reverb. Excluded from coverage.
- `src/lib/typegpu/recorder.ts`: canvas plus the page's sound to a video file with `MediaRecorder`. Excluded from coverage.
- `src/lib/typegpu/color.ts`: reads a CSS `rgb()` string, for the backdrop of a recording.
- `src/lib/typegpu/mediaErrors.ts`: permission errors turned into plain sentences.

## The frame

One command encoder per frame, in this order:

1. **Update** (compute): one thread per particle. Pull to the focus, swirl, the flow field, the beat's
   shock wave, treble jitter, hand attractors, the camera's slope, a soft pull back from the edge, then
   damp, move and bounce.
2. **Trails**: fade the trail texture (`rgba16float`, canvas size), then draw every particle into it.
   Each particle is a quad turned to face its velocity and stretched with its speed, so fast ones are
   streaks.
3. **Glow** (dark page only): keep the bright places at a quarter of the size, then blur across and
   down, twice.
4. **Show**: tone-map the trails, add the glow with a screen blend, fold the picture through the
   kaleidoscope when it is on, and put it on the canvas.

The flow field is the curl of a sum of bent sine waves, so it has no sources and no sinks: particles
stream and eddy and do not pile up. Its derivative is written out by hand, so it costs a few `cos`.

**Hands drawn in particles.** With the camera tracker on, one particle in eight belongs to each hand.
Its index picks a place on a finger bone or on the palm (from three landmarks and their weights), and a
spring pulls it there. The 21 landmarks of both hands go to the GPU in one uniform (`vec4f` each: hand A
in `xy`, hand B in `zw`). When a hand leaves, its particles go back to the field.

**Particle count.** The buffer holds a million. `setCount` chooses how many are simulated and drawn;
size and brightness scale so the picture keeps its weight. On "Auto" the page uses `AutoQuality`: below
48 fps for 1.5 s it steps down a tier, above 57 fps for 3 s it steps up, and it never returns to a tier
that stuttered.

## How the input moves the particles

- Bass pulls harder, and a bass hit sends a ripple out from the focus.
- Mid tones raise the swirl and stir the flow field. Treble makes the particles shiver and grow a little.
- The brightness of the sound (spectral centroid) steers the colour wheel. The colour also turns with
  speed and with distance from the middle.
- With the camera on, particles climb the slope of "presence", so they gather on edges and on motion,
  slow down there, and take the colour of the camera cell under them.

## The instrument

The lead hand is the one on the right of the screen (or the only hand); the support hand is on the left.

| Lead hand | |
|---|---|
| left / right | pitch, snapped to the scale (two octaves). The stage shows the note of each column |
| up / down | brightness |
| open palm | play the melody |
| fist | silence |
| pointing up | arpeggiate the current chord |
| pinch (thumb to index, middle finger out) | pluck one note |
| victory | next chord (Am F C G in minor scales, A E F#m D in major) |
| thumb up / down | octave up / down |
| I love you | drums on / off |

| Support hand | |
|---|---|
| height | volume |
| left / right | echo |
| pointing up | loop: record two bars of the lead from the next bar; again to clear |
| pinch | clap |
| victory | next scale (minor pentatonic, major pentatonic, Dorian, Lydian; key of A) |
| thumb up / down | tempo +10 / -10 bpm (70 to 160) |
| I love you | drums on / off |

Combos: **Drop** (lead fist, then open palm), **Rise** (lead thumb up twice within 1.2 s), **Prism**
(point, victory, open palm within 3 s; the colours spin and the picture is a kaleidoscope for 4 s),
**Hype** (I love you with both hands), **Freeze** (both fists: the echo loops and the particles hold
still), **Swell** (both palms open; the wider apart, the more echo and room).

Without a camera ("Play with touch or keys"), `VirtualHands` makes the same hands:

| | |
|---|---|
| press and drag | lead hand, open palm. A second finger is the support hand |
| `Z` hold / `A` hold | play / arpeggio (the arrow keys move the note) |
| `←` `→` / `↑` `↓` | one note down or up / octave |
| `X` / `V` | pluck / clap |
| `C` `S` `D` | chord, scale, drums |
| `[` `]` / `L` | tempo / loop |
| `Space` `P` `H` / `F` hold | Drop, Prism, Hype / Freeze |

A tapped key holds its gesture for 0.1 s and at least two frames, so the rules see it at any frame rate.
The keys only act while this mode is on and the field has the keyboard.

Hands also pull the particles directly. The synth feeds the same analyser as the microphone, so the
particles react to what it plays. The kick drum ducks the melody, the chord and the bass for a moment
(sidechain). The drums and the loop play on when no hand is in view. To change a rule, change
`performance.ts` and its tests; the page and the synth only read its state.

The tracker needs `static/mediapipe/wasm`, which `scripts/sync-mediapipe.cjs` copies from `node_modules`
(run by `predev` and `prebuild`). The model is committed. See `static/mediapipe/README.md`.

## Recording a clip

"Record a clip" captures the WebGPU canvas (`captureStream`) and the page's own sound (a
`MediaStreamDestination` after the analyser) with `MediaRecorder`, for at most 30 seconds, and hands the
file to the browser's download. While it records, the show pass paints the page's colour behind the
particles, because a video has no see-through parts. The microphone has no `stream()`, so it is never in
a clip. The stage overlay (note names, bones) is a second canvas and is not in the clip.

## Privacy

The microphone feeds an analyser only: it is never connected to the speakers. The camera frame is
drawn into a small canvas (about 40 rows) and read back in the same tab. Nothing is sent anywhere.
A clip is made only when the visitor asks, and is saved on their device: it holds the particles as
drawn and the page's own music, never the camera picture or the microphone.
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

SwiftShader draws on the CPU. On a busy machine the page drops to a few frames a second, and anything
timed in real time (a toast, a tapped key) arrives late: wait for a selector, not for a fixed time, and
use a small viewport and the 50,000 tier. With `--use-angle=vulkan` and no SwiftShader flags the canvas
stays blank, in screenshots and in `toDataURL`. Playwright's `download` event receives a recorded clip;
`ffprobe` shows its `vp9` and `opus` tracks.
