# Swell

A browser game. You shape a coast and send it a swell. A small wave model works out where and how it breaks. Then you paddle out and surf whatever it made.

Three.js for both views, a 2D canvas on top for the HUD. Vite serves it.

```
npm install
npm run dev      # play, with hot reload
npm test         # headless: simulate every preset, autopilot the best peak
npm run build    # static bundle in dist/
```

## The look

Stylized, like a hand-painted surf shop sign come to life, set in Northern California: flat bands of colour for depth, hard-edged whitewater, ink outlines on rocks, trees and figures (inside-out black hulls), a sunburst over the sea, craggy cliffs (dark rock below, ochre above) topped with wind-swept Monterey cypress, a leaning shack and a white dog on the beach, slate paint and cobalt tile in the sidebar, orange-to-red lettering. In `mapview.js` the `cut()` helper makes those hard edges. The physics and the numbers stay real; only the paint is cartoon. The ride view (`ride3d.js`) is still the older semi-realistic look. It is a homage, drawn from scratch. No real shop's name or logo goes in the game.

## Layout

- `model.js` — all the math, no DOM. UMD on purpose: the browser gets `window.Swell`, node tests use `require`. Three parts:
  - **Coast**: `buildDepth` turns the coast into a depth grid (`GRID`, 160 x 128 cells of 2.5 m). The coast is `inputs.shore`, a list of `{x, y, slope}` points sorted by x (the two ends are pinned to the map edges), plus `inputs.features`, a list of placed reefs, sandbars and rocks (all rotatable ellipses; `FEATURE_DEFAULTS` documents their fields), plus whole-beach rhythmic bars and tide.
  - **Swell**: `solveSwell` runs one swell train over that grid. See below.
  - **Riding**: `createRide` / `stepRide`, fed by `rideCondAt(sim, x, y, m)`, which reads wave size, peel angle, hollowness and ride length off the simulated fields at one spot.
- `mapview.js` — the lineup map, a tilted 3D scene. Two meshes on one grid: ground (seabed, sand, hills, rocks) and a water surface pushed up by the simulated swell. Both read the fields from two float textures. Its `mult()` must match `setMult()` in `model.js`. Heights are exaggerated (`VEX`, `VEX_LAND`) and the hills are decoration. The bluff and hills come from `landEl()` in the shader, which the cypress instances also call so they stand on the ground. The shack and dog are placed on dry sand by `placeProps` each time the coast changes. The thrown lip of a breaking wave is a third mesh, a ribbon rebuilt every frame by `updateLips`: it walks the grid for crests (contours of travel time), and wherever one is close to breaking it wraps a spiral of geometry forward off the top. How far round it goes follows the break multiplier, and how big it is follows the Iribarren number (bed slope against wave steepness), so steep reefs barrel and gentle sand crumbles. The water shader stands the face up into a wall under it. `waterLift` in `game.js` repeats that wave shape so the paddler sits on it. Speed: the frame is spent on the graphics chip, in noise (`fbm`, `blobs`), not in JavaScript. So the sea is drawn before the ground (hidden seabed is never shaded), each pattern in the water and ground shaders is only computed where its weight is not zero, and trees are planted once per coast by `plantTrees`, which asks the chip which of 3200 candidate spots hold a tree and reads the answer back. The paddler is a small rigged figure in the same scene (`setSurfer`). `project` / `unproject` turn world meters at sea level into pixels and back, and `game.js` uses them for every handle and every mouse click.
- **The ride happens in the lineup scene.** A good pop-up calls `startRideWorld` in `game.js`. `createRideWorld` / `stepRideWorld` in `model.js` wrap the board physics so the wave's size, hollowness and distance to the curl are read every step off the simulated cove under the board, and the ride carries a world position (`r.wx, r.wy`). It ends where the place says: foam, closeout, rocks, beach, the wave fading, a kickout. `rideCam` puts the camera out in front toward the beach looking back at the surfer, and `setSurfer` takes a `riding` pose. Afterward you are left where the wave left you.
- `ride3d.js` — the old 3D ride view, no longer reached from the game (`startRide` still exists). Due for deletion. Draws only. The wave mesh is built once per ride (`buildFace`) and slid along X. It always draws a right-hander. Lefts are the same picture flipped with CSS.
- `index.html` / `style.css` — the sidebar, plus three small HTML panels floating over the map: the mode tag, the key hints (`KEYS` in `game.js`) and the camera panel.
- `game.js` — the camera (`cam`: either circling the surfer with tilt, yaw and zoom, or a first-person fly camera at `px, py, ph`; camera mode, toggled with C, gives WASD to `flyBy` and two-finger scroll to `lookBy`), sliders, keys, coast editing (drag, double-click to add a point, wheel, the inspector panel, square shape handles on the selected feature, four ways to delete), lineup logic, HUD.
- `test/model.test.js` — read the output. Point, reef and cove presets should be makeable. "Victory at sea" should not.

## The swell model in one paragraph

For each swell, `solveSwell` solves an eikonal equation for the travel time `T` of the wave front to every cell, using the local wave speed from the dispersion relation. That gives refraction and wrapping around headlands for free. Wave fronts are contours of `T`. Energy flux is then marched shoreward row by row along the ray directions (shoaling plus refraction, with a little sideways leak standing in for diffraction), giving the unbroken height `Hs`. A wave breaks when height reaches 0.78 of depth, so `M = 0.78 h / Hs` is the smallest set multiplier that is whitewater at a cell, carried shoreward so broken waves stay broken. Sets are a per-wave multiplier `setMult(n)`, plus the second swell beating against the first. **Peel angle** is the angle between the crest and the contour of `M`. Straight beaches with parallel depth contours close out, as in life. Peeling waves need bars, reefs, or a coast that bends away.

## Looking at it without playing

`?auto` sits on the best peak, stands up on the first wave that will have it, and lets an autopilot surf the real wave. `&preset=reef` picks conditions (`mendo`, which is the default and is traced from Hare Creek Beach in Fort Bragg at about 80% scale with west up the grid, `glassy`, `reef`, `bars`, `cove`, `big`, `victory`). `&t=5` fast-forwards five seconds. Without `auto`, `?preset=reef&clock=40` shows the map with the swell at second 40. `&inputs=<url-encoded JSON>` overrides any inputs, including `shore` and `features`. `&select=s2` or `&select=f0` selects a shoreline point or feature. `&zoom=6` zooms in on the surfer. Scenery is life size at every zoom. Zoomed out, the surfer is drawn up to `BIG` (2.1) times life size so they can be seen. The waves gain only a fifth of that extra. Waves are also always drawn `TALL` (1.6) times life height, or they read as flat. That eases down to 1 by zoom `REACH` (4), so at the default view the surfer is about twice life size. `&at=40,120,30` parks a fly camera at x, y and height in meters instead of following the surfer. Catching a wave happens in the surfer view. You steer like a board there: `A` and `D` turn you, `W` goes the way you point, and the camera stays behind you. Hold `W` to build paddle speed (`me.v`; only the part of it toward the beach, `me.vb`, counts), press Space on the face, and `popUp` in `model.js` rules on it (too early, too late, too slow, over the falls, or up and riding). The test sweeps it at the home peak. `&surf` starts in the surfer view (`F` in the game: the camera sits behind the surfer's shoulder facing the beach, `surfCam` in `game.js`), and `&surf=back` looks back out to sea as holding `Q` does. `&fps` shows the frame time. `&hide=trees,ground` leaves layers of the map out (`ground`, `crest`, `water`, `lips`, `trees`, `sky`), and `window.__layers` switches them from the console, which is how to find out what is slow. Headless Chrome draws in software, so time frames in a real browser. `&tilt=40` sets the camera tilt (90 is straight down) and `&yaw=-30` turns it left. Headless Chrome can screenshot that:

```
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --enable-unsafe-swiftshader \
  --window-size=1400,820 --virtual-time-budget=25000 --screenshot=out.png "http://localhost:5173/?auto&preset=reef&t=5"
```

Headless barely advances animation time, so use `t=` to reach mid-ride. Tests cannot judge looks or feel. Screenshots can judge looks. Only a person can judge feel.

## The physics in one paragraph

The ride is simulated in a frame that moves with the wave. In that frame water flows up the face at the wave speed `c`. The board slides through the water along heading `th` at speed `q`, so over the face it moves `(q cos th, c + q sin th)`. To hold height you must point downhill, and gravity pays you for it. The curl advances at `c / tan(peel angle)`. If that is faster than you can go, the wave is a closeout.
