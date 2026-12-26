# Hainan Coast — an infinite, photorealistic open-world coastline

A real-time Three.js recreation of a golden-hour photo of the granite boulder shore on Hainan island
(barnacle-crusted rocks in clear, turquoise water, a low sun breaking through heavy clouds, hazy mountains
on the far headland). The photo's scene is the spawn point; from there the world continues forever in
every direction: coconut beaches, boulder coves, cliffs, tropical woodland, grassland, rolling hills,
mountain ranges, islands and open sea.

```
npm install
npm start          # production build + server on http://localhost:8082
# or: npm run dev  # development server (hot reload) on port 8082
```

Use a desktop browser with WebGL 2 and hardware acceleration. The quality preset is chosen automatically
(High on desktop) and can be changed in the settings panel (Esc) or with `?q=low|medium|high|ultra`.

## Controls

**On foot**

| Key | Action |
| --- | --- |
| Click | start / capture the mouse |
| W A S D / arrows | move |
| Mouse | look (hold the right button to zoom like binoculars) |
| Shift | run (×4 speed in the free camera) |
| Space | jump / swim up / fly up |
| C | crouch (fly down in the free camera) |
| E | board the seaplane (when you stand next to it) |
| G | flight mode from anywhere: boards the seaplane, or brings it to the nearest open water (or into the air) |
| F | free camera (mouse wheel changes its speed) |

**Seaplane**

| Key | Action |
| --- | --- |
| Mouse | aim: the aircraft banks, pulls and coordinates itself toward the reticle |
| W / S, mouse wheel | throttle |
| A / D | roll (overrides the aim) |
| Arrow keys | pitch and rudder |
| F | flaps (up · take-off · landing) |
| Space | level off |
| C | camera: chase · cockpit (with live instruments) · cinematic |
| Right mouse | look around |
| L | landing light |
| E | step out (stopped on the water) — in the air, press twice to return to the jetty |
| R | reset to the last safe position |

Take-off: full throttle, take-off flaps, aim a little above the horizon; the floats get onto the step and the aircraft
lifts off at about 100 km/h. Landing: slow to ~130 km/h, landing flaps, a shallow descent onto calm water.

**Everywhere**

| Key | Action |
| --- | --- |
| M | map: shaded topography, discovered places, waypoints, fast travel |
| P | photo mode: free camera, focal length, roll, depth of field (autofocus or manual, f-stop), exposure, filters, time of day, PNG capture |
| T | time-lapse on/off |
| [ and ] | change the time of day by 15 minutes |
| H | hide the interface |
| ? | all controls |
| Esc | settings (pauses): quality, weather presets, time of day, clouds, haze, exposure, field of view, mouse sensitivity, sound, teleports |

## What is in it

**World generation (`src/world`)**: a deterministic, seeded height function (domain-warped fractal
continents, ridged mountain ranges, hills, dunes, cliffs and a gently shelving sea bed). Around the spawn point a
hand-authored coastline, ridge and boulder arrangement reproduce the photo's composition and blend
smoothly into the procedural world. Terrain chunks and object placement are generated in a pool of Web
Workers.

**Terrain (`src/world/Terrain.js`)**: CDLOD-style quadtree of 64×64 chunks (1 m detail near the camera, tens of
km of view distance), per-vertex geomorphing toward the parent level (no popping or cracks), skirts as a safety net. The
material blends seven photoscanned layers from texture arrays (dry/rippled/wet sand, two grasses, cliff
rock, laterite), using height-based blending, anti-tiling, triplanar cliffs, wet sand at the swash line,
a dark mottled sea bed with caustics and underwater light absorption, and a procedural woodland canopy at
distance.

**Sky (`src/sky`)**: physically based single-scattering atmosphere (Rayleigh, Mie, ozone) and raymarched
volumetric clouds (GPU-generated tileable Perlin-Worley / Worley 3D noise, weather map, multiple-scattering
approximation, silver linings). The sky is baked into an HDR cube map in small time-sliced strips, then
used for the background (with sun, moon and stars), image-based lighting (PMREM), water reflections and
aerial perspective. A cloud shadow map darkens the sunlight on land and sea.

**Ocean (`src/water/Ocean.js`)**: camera-centred polar grid with anti-aliased Gerstner swell (damped in
shallow water), a 64-wave detail field with correct dispersion that is re-synthesised on the GPU every
frame, refraction with Beer-Lambert absorption over the true water depth (from the depth buffer), Fresnel
sky reflection, a GGX sun glitter path, subsurface glow in backlit crests, and shoreline foam and whitecaps.

**Objects (`src/objects`)**:
- **Granite boulders:** procedurally sculpted, with joint planes, clefts and an egg-shaped variant. They use a photoscanned triplanar material, a procedural barnacle crust in the tidal band, algae and wet sheen. Each boulder has a height map so you can climb it.
- **Coconut palms:** curved leaning trunks, V-folded fronds from a canvas-painted leaflet atlas, coconuts, wind, translucent leaves and mip-stable alpha-to-coverage.
- **Tropical broadleaf trees.**
- **Grass:** GPU blades with toroidal wrapping and a biome map built by the workers.
- **Understory and life:** photoscanned ferns and calathea, fishing boats on the horizon, circling seabirds.

**Rendering (`src/render`)**: HDR pipeline with reversed-Z float depth, 4× MSAA, cascaded sun shadows
(three.js `SunLight`), screen-space ambient occlusion, GPU auto-exposure, physically based bloom, sun
shafts, photographic sun glare, AgX tone mapping with a punchy grade, vignette and grain. Planetary curvature
and a floating origin keep the infinite world stable.

**Seaplane (`src/vehicles`)**: a procedurally modelled single-engine floatplane (lofted fuselage, cambered high wing with
working ailerons and flaps, elevator and rudder, step floats, struts, three-blade propeller with a motion-blurred disc,
navigation lights, strobes and beacon, a cockpit with live instruments). The paint scheme, glass, panel lines and
weathering are evaluated in the shader. `FlightModel.js` is a six-degree-of-freedom model built on stability derivatives:
lift curve with a smooth stall, induced drag, sideslip, damping in all axes, power-limited propeller thrust with
slipstream over the tail, per-segment float buoyancy on the same ocean swell that is drawn, planing resistance with the
"hump", keel side force, water rudders, ground contact and crash detection. The mouse-aim autopilot banks toward the
target, flies a load factor for level turns, coordinates with the rudder, limits g and protects the stall.
`node tools/flighttest.mjs` flies a scripted take-off, climb, turns, stall and landing headless.

**Places (`src/world/sites.js`, `src/objects/Structures.js`)**: a weathered timber jetty with the moored seaplane, a
lighthouse with a keeper's cottage and a sweeping beam after dark, and three offshore islands blended into the world
generator (Twin Islets, Turtle Island, Coral Cay with its reef flat). Places are discovered by visiting them and appear
on the map and the compass.

**Effects (`src/fx`)**: spray and splash particles (lit with strong forward scattering), float spray and rooster tails,
propeller wash over the water, and a foam wake drawn by the ocean shader. A separate effects pass is depth tested
against both the opaque scene and the water.

**Sound (`src/audio`)**: procedural surf, wash and wind; a synthesised radial engine (firing harmonics, propeller,
wind and water rush, muffled in the cockpit); footsteps on sand, rock, timber, grass and water; splashes. No audio files.

**Refinements**: contrast-adaptive sharpening on the tone-mapped image; drifting patches of rougher and calmer
water from wind gusts (the sea reads right from the air); bright coral-sand bottoms that make reef flats and sandy
shallows glow turquoise away from the darker granite shore; a volumetric lighthouse beam (ray-to-axis in-scattering);
the composite pass now carries depth, so effects and depth of field see the water surface as well as the ground.

**Photo mode**: time stops and the camera is free. Focal length is mapped to a full-frame sensor, and depth of field
uses a physically based circle of confusion (focal length, f-number, focus distance or autofocus) as a scatter-as-gather
bokeh in HDR. Exposure, filters (vivid, golden, cool, faded film, black and white), vignette, roll, time of day and
clouds are adjustable, and you can capture the frame as a PNG.

**Photographic grade**: when you look into a low sun, the exposure meters for the bright sky around it,
the way a photographer would. Local tone mapping (driven by the bloom pyramid) then lifts the shadows the way the
processed reference photo does. Dynamic resolution keeps the frame rate smooth on slower GPUs.

## Development

- `npm run dev` gives hot reload on port 8082.
- `node tools/map.mjs out.png <x> <z> <size>` renders a top-down map of the procedural world.
- `node tools/shot.mjs "<url>?test=1&frames=3&cam=x,y,z,yaw,pitch&t=17.4" out.png` takes a headless screenshot of any
  viewpoint and time of day. It uses software WebGL through Google Chrome; `?pano=1` dumps the sky as a panorama.
- `node tools/walktest.mjs` simulates the player walking, climbing, swimming and flying from the spawn point.
- `node tools/flighttest.mjs` runs the seaplane flight model through take-off, climb, turns, a stall and a landing.
- `node tools/shots.mjs <outdir> <shots.json>` renders several viewpoints (on foot, in the air, any time of day) in one
  headless session.
- `node tools/maptest.mjs out.png <x> <z> <size> <px>` renders the in-game map.

## Assets

Photoscanned textures and plant models are from [Poly Haven](https://polyhaven.com) (CC0). Everything else
(terrain, rocks, palms, trees, sky, water, sound) is generated procedurally at runtime.
`npm run assets` re-downloads the sources and rebuilds the packed runtime textures in `public/assets`.
