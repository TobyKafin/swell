# Swell

A surfing game that runs in a web browser. You stand on a bluff over a cold Northern California cove, pick your spot, paddle out and ride what comes.

The surf is not scripted. A small wave model takes the shape of the coast, the swell, the wind and the tide, and works out where the waves break and how. Move a sandbar and the wave changes. Then you go and surf it.

**Play it:** https://tobykafin.github.io/swell/

What changed lately: [CHANGELOG.md](CHANGELOG.md).

It needs a computer with a keyboard. It will load on a phone and then there is nothing you can do with it.

![The lineup at Hare Creek](docs/hare-creek.png)

![On a wave](docs/riding.png)

## How to play

1. **Pick a spot.** The game opens on the lineup, the view down on the cove from the bluff. `W` `A` `S` `D` move you round it, or drag the surfer with the mouse. Sit just outside the dashed line, near the marker that says *best peak*. The box next to you says how big the next wave is and whether you are in the right place.
2. **Get in the water.** Press `F`.
3. **Catch a wave.** `A` and `D` turn you. Point at the beach, hold `W` to paddle as the wave arrives, and press `Space` when it lifts you. `Q` looks back at what is coming.
4. **Ride it.** `W` and `S` steer up and down the face. `A` or `D` slows you so the curl catches up. High on the face is fast. Stay ahead of the white water. On hollow days, slow down into the barrel.
5. **Paddle back out.** Point out to sea and press `Space` just before whitewater reaches you, to duck dive under it.

Press `H` in the game to see this again.

### All the keys

| Where | Key | What it does |
|---|---|---|
| On the bluff | `W` `A` `S` `D` | Move round the lineup |
| | Drag the surfer | Move them anywhere in the water |
| | `F` | Get in the water, and back out |
| | `C` | Fly the camera (`W` `A` `S` `D`, two fingers to look, `Space` up, `Shift` down) |
| | `E` | Shape the beach |
| In the water | `W` | Paddle the way you point |
| | `A` `D` | Turn |
| | `S` | Back up |
| | `Space` | Pop up. Facing out to sea: duck dive |
| | `Q` | Look back |
| On a wave | `W` `S` | Up and down the face |
| | `A` or `D` | Slow down |
| Any time | `G` | Goofy or regular |
| | `H` | How to play |

## The breaks

- **Hare Creek**: Fort Bragg. A small cove between rock walls, with the creek running down the sand.
- **Mendo beach**: a wider pocket beach with a long peeling wave.
- **Point Arena**: a rock ledge, a fast hollow right, a pier to stay away from.
- **Big River**: Mendocino Bay. A river mouth, a bridge, and a current that runs out through the lineup.
- The rest are made-up places for particular kinds of day, up to **Victory at sea**, which is what it sounds like.

The real places are drawn from maps and satellite pictures at reduced scale. They are sketches, not surveys.

## Looking around

Press `C` to fly the camera. `W` `A` `S` `D` move it, two fingers on the trackpad look around, a pinch goes closer or further, `Space` and `Shift` go up and down, and `Q` `E` turn. `C` again hands the keys back to the surfer.

The camera panel at the bottom right tilts, turns and zooms the view. **Save as default** makes the game open on the view you have, **Reset** goes back to it, and **Original** forgets yours.

## Shaping the beach

Press `E`, or the **Shape the beach** button, and the camera goes up over the cove.

- Drag the dots to move the shoreline. Double-click the line to add a dot. Right-click a dot to remove it.
- Scroll over a dot to make the seabed there steeper or gentler.
- Add sandbars, reefs and rocks from the panel on the left. Drag one to move it, drag its square handles to stretch and turn it, and scroll over it to make it bigger or smaller. Click one to change its depth and size with sliders.
- The surf is worked out again every time you let go.
- Undo is `Cmd` or `Ctrl` + `Z`. `E` again when you are done.
- To keep a beach, type a name in the box and press **Save as preset**. It appears under **Your beaches**, below the built-in breaks, and keeps the swell, wind, tide and fog you had too. Saving under a name you have used replaces that one. The **×** next to it deletes it, after asking once.
- To share one, press **Link** next to it and send what it copies. The whole beach travels inside the link, so no account or server is involved. Opening it starts the game on that beach and adds it to the friend's own **Your beaches**.

The sliders on the left set the swell, a second swell, the wind, the tide and the fog.

Your best score, your camera and the beaches you save are kept in your own browser. Nothing is sent anywhere, so a friend cannot see your beaches, and clearing the browser's site data loses them.

## Running it yourself

You need [Node.js](https://nodejs.org) 20 or newer.

```
npm install
npm run dev      # play at http://localhost:5173, with hot reload
npm test         # simulate every break and let an autopilot surf it
npm run build    # the finished site, in dist/
```

It is built with [Three.js](https://threejs.org) and [Vite](https://vite.dev). There is no server: the built game is a folder of static files.

`CLAUDE.md` describes how the code is laid out and how the wave model works, for anyone who wants to change it.

## Publishing

Every push to `main` runs the tests, builds the game and publishes it to GitHub Pages (`.github/workflows/pages.yml`). The one-time setup on GitHub is Settings, then Pages, then Source: "GitHub Actions".
