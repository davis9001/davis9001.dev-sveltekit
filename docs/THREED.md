# /threed

Six Three.js scenes. Each one is a canvas the visitor can turn, zoom, pause, change with knobs and
save as a picture.

## Files

- `src/routes/threed/+page.svelte`: the page: the six scenes, their text, and the links between them.
- `src/lib/components/three/ThreeCanvas.svelte`: one canvas and everything round it (see below).
- `src/lib/components/three/types.ts`: `SceneBuilder`, `SceneHandle`, `Orbit` and `Control`.
- `src/lib/components/three/scenes.ts`: the scenes. They need a GPU, so they are excluded from coverage and checked in a browser.
- `src/lib/three/primes.ts`: the sieve, the Ulam spiral, the Sacks spiral and the gaps. Tested.
- `src/lib/three/lorenz.ts`: the Lorenz equations (fourth-order Runge-Kutta). Tested.

## The scenes

| scene            | what it shows                                                                                             | knobs                      |
| ---------------- | --------------------------------------------------------------------------------------------------------- | -------------------------- |
| Mandelbulb       | A fractal ray-marched in one fragment shader.                                                             | power, breathing, colour   |
| Primes           | The primes on an Ulam or a Sacks spiral, lifted by the gap to the next one. Hover a point for its number. | spiral, lift               |
| Torus knot       | A clear-coat knot lit by two lights that follow the pointer.                                              | knot, thickness, spin      |
| Wave field       | 1,936 instanced columns on three crossing sine waves.                                                     | speed, height, colour      |
| Galaxy           | 30,000 seeded points in spiral arms round a glowing core.                                                 | arms, twist, spin          |
| Lorenz attractor | Three paths that start a millionth apart, and part.                                                       | heat (rho), speed, restart |

Switching the primes between the two spirals moves every point along a smooth path. While it moves,
the hover is off, because the raycaster's bounding sphere is made again only when the points stop.

## What the canvas does

- **Lazy.** The scene (and `three` itself) loads when the canvas is within 300 px of the screen.
  A page of six scenes starts with one.
- **Runs only on screen.** It does not draw while it is off screen or the tab is hidden.
- **Turn and zoom.** A drag turns the scene, and it coasts to a stop. Two fingers pinch; Ctrl or
  Cmd and the wheel zoom. A plain wheel scrolls the page, as it should. The turn is an `Orbit`
  (`yaw`, `pitch`, `zoom`) that each scene adds to its own motion.
- **Keys.** Tab to a scene. Arrow keys turn, plus and minus zoom, space pauses, 0 puts it back.
- **Pause.** The scene gets `t`, the seconds it has run. `t` stops while it is paused, and `dt` does
  not, so a paused scene still answers the pointer. With `prefers-reduced-motion` the scene starts paused.
- **Knobs.** A scene lists its `controls` (range, choice, button) and gets `set(id, value)`. The canvas draws them.
- **Hover.** A scene can give `hover(x, y)`, which returns a line of text (or null) after each frame is drawn.
- **Save picture.** Draws, then copies the canvas onto the page's background colour, in the same task, and downloads a PNG.
- **Full screen.** For the canvas and its knobs.
- **Slow devices.** If frames take more than about 32 ms, the pixel ratio falls by a quarter every two seconds, down to 1.
  A scene can also ask for a lower cap (`pixelRatioCap`): the Mandelbulb asks for 1.25.
- **Narrow frames.** The field of view widens when the frame is narrower than 1.8:1, so nothing is cut off at the sides.
- **Lost context.** If the graphics card drops the WebGL context, the canvas says so and builds the scene again when it returns.
- **Touch.** The buttons sit under the scene (not over it) on screens with no hover, and the canvas keeps `touch-action: pan-y`, so a drag along the page still scrolls.

## Checking it without a screen

Headless Chrome runs WebGL with `--use-angle=swiftshader --use-gl=angle --enable-unsafe-swiftshader`.
Everything above (drag, keys, knobs, hover, save, full screen, lost context, reduced motion, a phone
width) was checked that way with Playwright against the dev server.
