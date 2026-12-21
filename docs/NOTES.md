# Notes

What the commit history does not say. The history (`git log`) records what was done and why. `CLAUDE.md` records how the thing works. This file records what is still wrong, what nobody has checked, what might come next, and what was decided.

Keep it short. When something here gets fixed or built, delete the line: the commit is the record.

## Known problems

- **Big River is too good.** The test autopilot gets about 18 seconds and 3 seconds of barrel. Guides call the real place soft. The bar has not been searched again since the coast was redrawn.
- **Hare Creek's wave is short.** About 12 to 20 seconds, no barrel. The cove is drawn at 68% scale, so there is not much room.
- **Popping over the top at speed cannot be saved.** A rider who shoots over the crest is carried too far to turn back in. A slow drift over should be saveable and has not been tested.
- **A small teal fin** sometimes stands up from the crest line beside the rider in the ride view. Probably a stray end of the lip ribbon. Not looked into.
- **The wake is thin**, and may still sink into the face in places.
- **Big River simulates slowly**: 70 to 130 ms against about 35 ms for the other coasts. Cause not found.
- **The star rating flatters.** Big River and Hare Creek both get five stars or close.
- **"Offshore reef" brags** "hollow and clean" and draws almost no barrel.
- **The pier at Point Arena** ends about 3 m above the sand where it meets the bluff.
- **The best-peak marker** can wander at some tides.
- **A river's current** does not push a rider who is up and riding.
- **Duck dives ignore size.** A 3 ft wave and a 10 ft wave go over you the same.
- **The publish workflow warns** that its actions target an old Node version. Harmless for now.

## Limits of the map

- A shoreline is one position for each step along the coast. It cannot double back, so hooks and overhangs are faked with steep ramps.
- Nothing exists past the edges. The last row is repeated for ever, so land or a shoal at the top edge becomes a wall or a trench running out to sea. Big River and Hare Creek ask for a deep edge (`deepEdge`) to avoid it. Switching that on for the older coasts changes their waves.
- The back of the map is about 110 m behind Hare Creek's waterline. The upper sand and the Highway 1 bridge there are off it.

## Not yet checked by a person

Stills and an autopilot have seen these. Nobody has played them.

- Point Arena and Big River as places to surf
- The duck dive: its timing against real whitewater, and how it looks in motion
- Spray, wake, and the arms and legs in turns, in motion
- Riding out ahead of the pocket and stalling back into it
- Frame rate on a real graphics chip with the pier, the bridge and spray on screen
- Which side the turn spray flies (worked out from the code and from held stills, never seen in a real turn)

## Ideas

- The satellite picture as a faded layer under the map in shaping mode, to trace a coast instead of guessing it
- A switch in shaping mode to make a shore point a sea cliff or not
- Panning the shaping view without leaving it
- A key to paddle straight back to the peak
- Harder duck dives under bigger waves
- Waves losing energy as they break
- Splitting `game.js`, which is the biggest file
- A ramp or stairs where the pier meets the bluff
- A licence, if reuse by strangers turns out to be welcome

## Decisions

- **Look:** a hand-painted surf shop sign come to life. A homage, drawn from scratch. No real shop's name or logo.
- **Physics stay real, paint is cartoon.**
- **Real places are sketches** at reduced scale, traced from satellite pictures, west up and north to the right.
- **The old Hare Creek is kept** as "Mendo beach". It surfs well and the pop-up test is tuned on it.
- **Tide changes the depth of the water only**, never the shoreline.
- **Leaving the wave costs speed, not the ride.**
- **No licence for now** (2026-12-21): the code can be read but not reused. Easy to add later, hard to take back.
- **Published** at https://tobykafin.github.io/swell/ from a public repo. Every push to `main` republishes.
