# /typegpu

From 50,000 to 1,000,000 particles on the GPU, written in TypeScript with TypeGPU. It is an instrument:
play it with hand gestures in front of the webcam, or with touch, a mouse or the keyboard. It reads
the numbers you show on your fingers and the ASL fingerspelling alphabet, and the particles write
them. It also reacts to the microphone and the webcam. All opt-in.

## Files

- `src/routes/typegpu/+page.svelte`: the page, buttons, controls, the stage overlay and the animation loop.
- `src/lib/typegpu/particleField.ts`: every shader and the frame. Needs a WebGPU device, so it is excluded from coverage.
- `src/lib/typegpu/quality.ts`: the particle-count tiers and `AutoQuality`, which picks a tier from the frame rate.
- `src/lib/typegpu/audioAnalysis.ts`: spectrum to bass / mid / treble / centroid, auto gain, beat finder.
- `src/lib/typegpu/cameraField.ts`: webcam frame to a grid of colour, presence (motion plus edges) and slope.
- `src/lib/typegpu/media.ts`: `getUserMedia`, WebAudio and the demo beat. Excluded from coverage.
- `src/lib/typegpu/gestures.ts`: gesture names, camera-to-screen mapping, which hand is the first and which the second (`keepRoles`), `pinchGap`, and the stabiliser that turns jumpy per-frame guesses into gestures (and pinches) that hold.
- `src/lib/typegpu/virtualHands.ts`: hands made from pointers and keys. It produces the same `Hands` as the camera tracker, so the rules do not know the difference. The keys of the band are handed over as commands for `Performance.press`.
- `src/lib/typegpu/performance.ts`: the rules of the instrument (no audio, no camera): hands in, musical state and events out. Two voices, scales, chords, lanes, edge-triggered actions and the combos.
- `src/lib/typegpu/handshape.ts`: reads the shape of a hand from its 21 landmarks: which fingers are up, the number, the ASL letter, and signs such as the horns and the Vulcan salute.
- `src/lib/typegpu/letterModel.ts`: the weights of the letter model. Made by `scripts/typegpu/fit-letters.ts`; do not edit it by hand.
- `src/lib/typegpu/motionSigns.ts`: J and Z, the two letters that are movements, read from the path of a fingertip.
- `src/lib/typegpu/glyphs.ts`: a stroke font (digits and capitals) cut into equal pieces for the particles to write.
- `src/lib/typegpu/testing/hand.ts`: a made-up hand for the tests. Excluded from coverage.
- `src/lib/typegpu/looper.ts`: the two-bar loop, as a state machine stepped once per sixteenth note.
- `src/lib/typegpu/handTracker.ts`: MediaPipe gesture recogniser (wasm + model served from `static/mediapipe`). Excluded from coverage.
- `src/lib/typegpu/instrument.ts`: the WebAudio synth that plays a `PerformanceState`: a voice for each hand, pad, arpeggio, drums and bass, bell, clap, loop playback, echo, reverb. Excluded from coverage.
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

Two hands are two voices. The first hand (`lead` in the code) is the first one to come into view, and
the second hand (`support`) is the one that joins it. The second plays an octave lower. A hand keeps
its role for as long as it stays in view, on either side and when the other hand leaves
(`keepRoles`). Two hands that come into view in the same frame are told apart by their side: the one
on the right of the screen is the first. Each hand has its colour on the stage and in the particles:
warm for the first, cool for the second.

One grammar covers all of it: **one hand changes its own voice, and both hands in the same gesture
change the whole band.**

| Gesture                                   | One hand                                                     | Both hands together                                         |
| ----------------------------------------- | ------------------------------------------------------------ | ----------------------------------------------------------- |
| open palm                                 | sing: left / right is the pitch, up / down is the brightness | **Swell**: the wider apart, the more room                   |
| fist                                      | silence                                                      | **Freeze**: the echo loops and the particles hold still     |
| pointing up                               | arpeggiate the current chord                                 | loop: record two bars from the next bar; again to clear     |
| victory                                   | next chord (Am F C G in minor scales, A E F#m D in major)    | next scale (minor / major pentatonic, Dorian, Lydian; in A) |
| thumb up / down                           | that hand's octave up / down                                 | tempo +10 / -10 bpm (70 to 160)                             |
| I love you                                | drums on / off                                               | **Hype**                                                    |
| pinch (thumb to index, middle finger out) | pluck one note                                               | (clap the hands for a clap)                                 |

- The pitch snaps to the scale over two octaves. The stage shows the note of each column, and each
  hand lights its own column.
- With both hands in view, a victory, a thumb or an I-love-you on one hand waits 0.25 s
  (`JOIN_SECONDS`) for the other hand to join it. So both hands together change the band and do not
  also change the voice of the hand that got there first. With one hand in view there is no wait.
- The space between the hands is the echo: close together is dry, far apart rings on. A thread on the
  stage joins the hands, and it lights up and names the change when both hold the same gesture.
- A clap is the hands coming from 0.7 apart to within 0.35 (in screen units) in less than 0.45 s.
- The sound of a voice comes from where its hand is across the screen.

Combos in a row, on one hand: **Drop** (fist, then open palm), **Rise** (thumb up twice within
1.2 s), **Prism** (point, victory, open palm within 3 s; the colours spin and the picture is a
kaleidoscope for 4 s).

Under the field, the band has buttons for the same changes (chord, scale, drums, loop, slower,
faster), because a touch screen has no gestures. They and the keys of the band go through
`Performance.press`, so they work in every mode.

Without a camera ("Play with touch or keys"), `VirtualHands` makes the same hands:

|                            |                                                                |
| -------------------------- | -------------------------------------------------------------- |
| press and drag             | the first hand, open palm. A second finger is the second voice |
| `Z` hold / `A` hold        | sing / arpeggio (the arrow keys move the note)                 |
| `←` `→` / `↑` `↓`          | one note down or up / octave                                   |
| `X` / `V`                  | pluck / clap                                                   |
| `C` `S` `D`                | chord, scale, drums                                            |
| `[` `]` / `L`              | tempo / loop                                                   |
| `Space` `P` `H` / `F` hold | Drop, Prism, Hype / Freeze                                     |

A tapped key holds its gesture for 0.1 s and at least two frames, so the rules see it at any frame rate.
Hype and Freeze show their gesture on both hands: the second hand is put beside the first, at the
distance where the echo does not change. The keys only act while this mode is on and the field has the
keyboard.

More signs in the gestures mode, read by `handshape.ts` and not by MediaPipe's recogniser:

| Sign (either hand)                        |                                                                     |
| ----------------------------------------- | ------------------------------------------------------------------- |
| horns (index and little finger, thumb in) | drive on / off: the voices through a soft clipper                   |
| shaka (thumb and little finger)           | swing on / off: every second sixteenth comes late                   |
| Vulcan salute                             | **Warp**: the flow runs wild and the colours race for three seconds |

### Numbers and letters

The page has three modes, `Performance.setMode`: `gestures` (all of the above), `numbers` and `letters`.
The music (scale, chord, tempo, drums) stays as it is when the mode changes.

**Numbers.** The raised fingers of one hand or both, thumb included, are a number from 0 to 10. A number
that holds for 0.12 s plays that step of the scale (1 is the root) and the particles write it. Zero is
silence. One hand also reads the ASL 7, 8 and 9 (thumb on the ring, middle or index fingertip, the other
three fingers up). Three fingers with the thumb on the little finger is the ASL 6, but most people
show three that way, so it reads as 3. Two hands add up, and the particles write the sum between
them; one hand writes its number beside itself. All gestures rest in this mode. Keys: `1` to `9`, and
`0` for ten. A press on the field picks the number by its place across.

**Letters.** Either hand spells in the ASL alphabet, or both at once. A letter that holds for 0.3 s is
written on the stage, plays its own note (A is the root, and the alphabet goes round the columns of
the scale; the second hand an octave lower) and the particles write it beside that hand. J and Z are
movements: the little finger draws a hook, the index finger draws the letter. One open hand is a
space, and both hands open wipe the word. To write the same letter twice, let go of it for a moment. A
hand held low, under the dotted line on the stage (`REST_LINE`), rests: it is not read, so a hand
that hangs at your side writes nothing. All gestures rest in this mode. Keys: the letters, `Space`,
`Backspace` to take one letter off, and `Esc` to clear. A press on the field picks the letter by its
place across, and a second finger spells a second letter.

**How a hand is read.** `handshape.ts` takes MediaPipe's image landmarks in square units (x and z times
the video width, y times its height). It measures everything against the palm and ignores left and
right, so the size of the hand and which hand it is do not matter.

- Fingers and numbers are rules. A finger is open when its two outer joints bend less than 45 degrees
  in total, closed past 95, curved between. The thumb is out when its tip is past the index side of the
  hand and clear of the fingers.
- Letters are a softmax regression over 47 measurements (`letterFeatures`): the bend of each finger,
  where the thumb tip is and how far it is from each fingertip, joint and knuckle, the spread of the
  fingers, and which way the hand, the index finger and the palm point in the picture. G and Q, K and P,
  H and U are the same shape turned another way, which is why the direction is in.
- A letter is given only when the model puts at least half of its belief in it. The stabiliser then
  holds letter, number and sign each for three frames, and the rules add the hold times above.

**The letter model.** `scripts/typegpu/fit-letters.ts` fits it from labelled hand landmarks and writes
`letterModel.ts`. The shipped model was fitted on 902 hands from a public set of ASL alphabet
photographs (MediaPipe found a hand in about four photographs of five). With every fourth hand kept out
of the fit, it named 94% of the kept-out hands right (199 of 211), and 96% of those it was sure of.
The photographs and their landmarks are not in this repository, because the set states no licence. The
photographs come from few people, so expect a lower number on your own hand, and more so for the fist
letters A, E, M, N, S and T, which differ only by where the thumb sits. To improve it, add landmarks
of more hands and run the script again. J and Z are not in the model: `motionSigns.ts` reads them.

**The particles write.** `glyphs.ts` holds each digit and capital as a few straight lines and cuts the
word to draw into 32 pieces of about equal length. The engine has three places to write
(`setGlyphs`): one for each hand and one for both. One particle in four is for the writing, shared
between the three places, and each springs to its own place on its own piece while that place has
something to write. The page decides where (`placeMarks`): a letter over its hand, or under it when
the hand is high, and the sum of two hands between them.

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
