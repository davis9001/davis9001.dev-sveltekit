# /typegpu

From 50,000 to 1,000,000 particles on the GPU, written in TypeScript with TypeGPU. It is an instrument:
the music runs by itself, and your hands shape it in front of the webcam, or touch, a mouse or the
keyboard do. It reads your fingers, your gestures and the ASL fingerspelling alphabet at the same
time, and the particles write the letters. It also reacts to the microphone and the webcam. All opt-in.

The page puts the field first: a short title, the field with one Play button, then how to play. The
microphone, the camera picture, the demo beat and the sliders are in one closed section under that.

## Files

- `src/routes/typegpu/+page.svelte`: the page, buttons, controls, the stage overlay and the animation loop.
- `src/lib/typegpu/particleField.ts`: every shader and the frame. Needs a WebGPU device, so it is excluded from coverage.
- `src/lib/typegpu/quality.ts`: the particle-count tiers and `AutoQuality`, which picks a tier from the frame rate.
- `src/lib/typegpu/audioAnalysis.ts`: spectrum to bass / mid / treble / centroid, auto gain, beat finder.
- `src/lib/typegpu/cameraField.ts`: webcam frame to a grid of colour, presence (motion plus edges) and slope.
- `src/lib/typegpu/media.ts`: `getUserMedia`, WebAudio and the demo beat. Excluded from coverage.
- `src/lib/typegpu/gestures.ts`: gesture names, camera-to-screen mapping, which hand is the first and which the second (`keepRoles`), `pinchGap`, and the stabiliser that turns jumpy per-frame guesses into gestures (and pinches) that hold.
- `src/lib/typegpu/virtualHands.ts`: hands made from pointers and keys. It produces the same `Hands` as the camera tracker, so the rules do not know the difference. Typed letters are handed over as commands for `Performance.type`.
- `src/lib/typegpu/performance.ts`: the rules of the instrument (no audio, no camera): hands in, musical state and events out. The harmony that moves on by itself, two voices, fingers, signs and letters.
- `src/lib/typegpu/handshape.ts`: reads the shape of a hand from its 21 landmarks: which fingers are up, the number, the ASL letter, and signs such as the horns and the Vulcan salute.
- `src/lib/typegpu/letterModel.ts`: the weights of the letter model. Made by `scripts/typegpu/fit-letters.ts`; do not edit it by hand.
- `src/lib/typegpu/motionSigns.ts`: J and Z, the two letters that are movements, read from the path of a fingertip.
- `src/lib/typegpu/glyphs.ts`: a stroke font (digits and capitals) cut into equal pieces for the particles to write.
- `src/lib/typegpu/testing/hand.ts`: a made-up hand for the tests. Excluded from coverage.
- `src/lib/typegpu/handTracker.ts`: MediaPipe gesture recogniser (wasm + model served from `static/mediapipe`). Excluded from coverage.
- `src/lib/typegpu/instrument.ts`: the WebAudio synth that plays a `PerformanceState`: a voice for each hand, pad, runs of notes, drums and bass that fill up with `energy`, bell, clap, echo, reverb. Excluded from coverage.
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

The page has one button, Play. The music then runs by itself, and the hands shape it. There are no
modes and no switches that a gesture turns on and leaves on: **what the hands show now is what you
hear now.** Fingers, gestures and letters are all read at the same time, so any of them can go with
any other.

**The music moves on by itself** (`harmonyAt(bar)`). The tempo is 110 bpm. A chord lasts two bars and
the four chords of the scale go round (Am F C G in the minor scales, A E F#m D in the major ones).
After eight chords the scale changes: minor pentatonic, Dorian, major pentatonic, Lydian, all in A,
and then round again. So no gesture can put the music in a bad place.

**Two hands are two voices.** The first hand (`lead` in the code) is the first one to come into view,
and the second hand (`support`) is the one that joins it. The second plays an octave lower. A hand
keeps its role for as long as it stays in view, on either side and when the other hand leaves
(`keepRoles`). Two hands that come into view in the same frame are told apart by their side: the one
on the right of the screen is the first. Each hand has its colour on the stage and in the particles:
warm for the first, cool for the second.

**A hand.** Left / right is the pitch, snapped to the scale over two octaves. Up / down is the
brightness. The stage shows the note of each column, and each hand lights its own column. The sound of
a voice comes from where its hand is across the screen. The fingers that are up (`fingersOf`) decide
how the voice plays:

| Fingers up | The voice                                                                      |
| ---------- | ------------------------------------------------------------------------------ |
| 4 or 5     | sings one held note                                                            |
| 1, 2 or 3  | plays a run of notes up from the hand's note and back, faster with each finger |
| 0 (a fist) | rests                                                                          |

A hand whose fingers the page cannot count is taken as open, so a hand in view always makes a sound
unless it is a fist.

**All the fingers together are the band.** `energy` follows the number of fingers that are up on both
hands, out of ten. It rises in about a second and falls more slowly. The synth adds parts as it goes
up: a long bass note, then the kick, a moving bass line, hats, the snare, and at the top an open hat.
With no hand in view the band thins out to the pad and the long bass note, and the chords go on.

**Two hands.**

- The space between the hands is the echo: close together is dry, far apart rings on. A thread on the
  stage joins the hands and shows the number of fingers that are up.
- Both hands open and far apart is a swell: more room.
- A clap is the hands coming from 0.7 apart to within 0.35 (in screen units) in less than 0.45 s.
- Both fists, held for 0.2 s, is **Freeze**, for as long as they are held: the echo holds what it has, the band stops
  and the particles hold still. Both hands open within 0.8 s after it is the **Drop**.
- A victory sign on both hands is **Prism**: the colours spin and the picture is a kaleidoscope for 4 s.

**Signs, on either hand.** Each acts while it is held or once when it is made. None changes a setting.

| Sign                                      |                                                                     |
| ----------------------------------------- | ------------------------------------------------------------------- |
| thumb up / down                           | that voice an octave up / down, while held                          |
| pinch (thumb to index, middle finger out) | pluck one note                                                      |
| I love you                                | **Hype**: a rise and a hit                                          |
| horns (index and little finger, thumb in) | drive, while held: the voices through a soft clipper                |
| shaka (thumb and little finger)           | swing, while held: every second sixteenth comes late                |
| Vulcan salute                             | **Warp**: the flow runs wild and the colours race for three seconds |

The thumb, the pinch and I-love-you come from MediaPipe's recogniser. `handshape.ts` reads the others.

**Letters.** Either hand spells in the ASL alphabet, or both at once, while everything above goes on.
A letter that holds for 0.5 s is written at the top of the stage, rings its own note (A is the root,
and the alphabet goes round the columns of the scale; the second hand an octave lower) and the
particles write it beside that hand. J and Z are movements: the little finger draws a hook, the index
finger draws the letter. A hand with all five fingers up, held, is a space. To write the same letter
twice, let go of it for a moment. Two fists are the Freeze and write nothing. The word goes away 12 s
after its last letter.

**Without a camera**, or before the camera sees a hand, `VirtualHands` makes the same hands from
pointers and keys. The page uses the camera's hands whenever it sees one, and these otherwise.

|                  |                                                                         |
| ---------------- | ----------------------------------------------------------------------- |
| press and drag   | an open hand. A second finger is the second hand                        |
| mouse over       | a fist: it shows where the hand is and makes no sound                   |
| `1` to `5`, held | that many fingers up                                                    |
| `6` to `9`, `0`  | the second hand comes in beside the first: six to ten fingers           |
| `←` `→`          | move the hand one column                                                |
| `↑` `↓`, held    | thumb up / down                                                         |
| `Enter`, held    | both fists (Freeze). Let go for the Drop                                |
| letters, `Space` | written at once, with the note of the letter. `Backspace` takes one off |

A hand that a key brings in is put beside the first at the distance where the echo does not change.
When `Enter` is let go, both hands are open for 0.1 s and at least two reads, so the rules see the
Drop at any frame rate. The keys act only while the instrument is on and the field has the keyboard.

### How a hand is read

`handshape.ts` takes MediaPipe's image landmarks in square units (x and z times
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
  holds letter, number and sign each for three frames, and the rules add the hold time above.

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
the hand is high, and a typed letter in the middle.

Hands also pull the particles directly. The synth feeds the same analyser as the microphone, so the
particles react to what it plays. The kick drum ducks the melody, the chord and the bass for a moment
(sidechain). To change a rule, change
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
