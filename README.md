# Pixel Trails

A treadmill companion that replays real trails as you run, drawn in isometric pixel art. Your
Zwift RunPod (or any Bluetooth Running Speed and Cadence footpod), or a Bluetooth treadmill, moves
an arrow along the route, and the part you have run turns blue. The view shows about 400 m
across and zooms out smoothly near the big landmarks so they fit on screen. The arrow stays in
the middle and the scenery scrolls under it, always with north up.

Plain HTML, CSS, JS and canvas. No framework, no build step, no backend. Works in Chrome on Android
(Web Bluetooth needs HTTPS, which GitHub Pages provides): https://astrowaximus.github.io/sedona/

## Maps

- **Sedona** (6.61 km): the Courthouse Butte and Bell Rock Loop in Sedona, Arizona,
  counterclockwise from the Bell Rock Vista Trailhead. Big Park Loop along the south side of
  Courthouse Butte, Courthouse Butte Loop around the east and north, and Bell Rock Pathway past the
  west side of Bell Rock. Red rock terrain from the OSM rock, cliff and wash outlines.
- **Ottawa** (4.34 km): a clockwise loop over the Ottawa River, starting on the Sentier des
  Voyageurs in front of the Canadian Museum of History. Over the Alexandra Bridge, past the
  National Gallery, Parliament Hill and the Library of Parliament, then back over the Portage
  Bridge. Buildings come from OSM footprints with their height, levels, roof shape and colour tags.

Geometry comes from OpenStreetMap and is committed as static files. All art is drawn
procedurally from that data. Landmark shapes and colours were matched by eye against photos on
Wikimedia Commons; no photos are included or used in the art.

Map data © OpenStreetMap contributors, available under the
[Open Database License](https://www.openstreetmap.org/copyright).

## Using it

Hold the phone in landscape (portrait shows a "rotate your phone" message).

1. Open the page in Chrome on Android, with Bluetooth on, and pick a map. The app remembers it and
   opens it directly next time. **Back** (top left) returns to the maps; it is hidden while a run
   is in progress (running or paused).
2. **Connect** pairs the pod or the treadmill (first time: pick it in the chooser). Its dot shows
   the status: green when connected, red when the connection was lost. It stays connected when you
   change maps.
3. **Play/pause** (bottom left) starts the run, pauses it and resumes it. It stays disabled until
   the pod or treadmill is connected. Movement while paused is ignored.
4. **Stop** (square, bottom left) ends the run after a second confirming tap. A stopped run cannot
   be resumed; pace becomes average pace.
5. Once the run is stopped or the loop is finished, **Share** and **Restart** appear on the right.
   Share makes a PNG of the whole loop with the part you ran in blue, your time and average pace
   (Android share sheet, or a download where sharing files is not supported). Restart resets the
   run after a second confirming tap.
6. **km / mi** (bottom right) switches units for the screen and the shared image. The choice is
   remembered. Metric is the default.

At the full distance the run finishes and the stats freeze. The screen stays awake while you run.
Each map keeps its own run saved locally, so an accidental reload or a visit to another map does not
lose it. If the pod disconnects the run pauses (Connect shows Reconnect). There is no audio.

## Full screen and home screen

In Chrome on Android, open the menu and choose **Add to Home screen** (or **Install app**). The
installed app opens full screen in landscape, with no address bar, navigation bar or status bar.
In a normal Chrome tab, the first tap asks for full screen, and the next tap asks again if you
leave it. Buttons stay clear of the camera cutout.

The small service worker (`sw.js`) caches nothing: every file is fetched from the network and
revalidated, so the installed app always runs the latest version after a push. It needs a
connection to load.

## Pod or treadmill

**Connect** opens one Bluetooth chooser that lists both footpods and treadmills; pick either.

- **Footpod** (e.g. Zwift RunPod): Running Speed and Cadence service `0x1814`, measurement
  characteristic `0x2A53`. Distance is the change in the pod's total distance since Start; if the
  pod does not send it, speed is integrated over time.
- **Treadmill** (e.g. Domyos Run 100 E): Fitness Machine service `0x1826`, Treadmill Data
  characteristic `0x2ACD`. Distance is the belt speed integrated over time (the treadmill's own
  distance counter is ignored, since some models only step it every 100 m). Split records, some
  without a speed field, are handled. The app only listens. It never writes to the treadmill's
  control point, so it cannot start, stop or change the speed of the belt.

If the footpod reads long or short against your treadmill, change `CALIBRATION` at the top of
`js/app.js` (default `1.0`, applied to footpod speed and distance only, never to treadmill data).

## Testing without running

Add `?sim=1` to fake the pod at a steady 10 km/h, e.g. `https://astrowaximus.github.io/sedona/?sim=1`.
`?sim=10` runs 10 times faster (up to about 60). `?map=ottawa` opens a map directly. `?view=600`
fixes the zoom (metres across) instead of zooming automatically. With a simulated pod, play works
without connecting first.

To run locally: `python3 -m http.server` in this folder, then open `http://localhost:8000/?sim=1`
(Web Bluetooth also works on `localhost`).

## Files

- `index.html`, `css/style.css`: the start screen and the run screen.
- `js/app.js`: the app shared by every map: start screen, controls, stats, Bluetooth, units,
  saved run, share, and the map view.
- `js/maps.js`: the list of maps.
- `js/pod.js`: footpod and treadmill (read only), plus the simulated pod.
- `js/worker.js`: loads a map's renderer in a Web Worker and draws its chunks and share picture.
- `js/util.js`: shared helpers (noise, distances, polygon rasterising, distance fields).
- `maps/<id>/`: one folder per map, with `route.json` (data), `world.js` (renderer) and
  `thumb.png` (start screen picture). Sedona's whole-loop share picture is drawn by
  `maps/sedona/overview.js`.

## Adding a map

1. Make a folder `maps/<id>/` with:
   - `route.json`: at least `name` (shown on the share image), `attribution` and
     `route: [[lat, lon], ...]`, the loop in running order, plus whatever the renderer needs.
   - `world.js`: an ES module, pure JS with no DOM, that runs in the worker. It exports:
     - `CHUNK` (256).
     - `buildWorld(data)`, which returns the world `W` with `W.total` (metres) and
       `W.samples = { x, y, a, o? }`: the route every 0.5 m in world pixels (`a` is the distance
       along it, `o` optionally marks hidden samples, drawn dashed).
     - `makeSprites()`.
     - `renderChunk(W, SP, cx, cy, 256, 256, out, lod)`, which fills `out` (`Uint32Array`, RGBA)
       with chunk `cx, cy`; at `lod` L the chunk covers `256 << L` world pixels.
     - `zoomProfile(W)`, which returns `{ hy }`, the half height in world pixels to keep in view at
       each sample (0 for the normal 400 m view).
     - `shareMap(W, SP, data, { dist, total, showArrow })`, which returns `{ w, h, pixels }`,
       the whole-loop picture (at most 1080 px wide) with the part run drawn.
     
     Use the same camera as the other maps: X = east × 4.525, Y = −north × 4.525 / 2 − height × 2.7
     (world pixels, metres). `maps/ottawa/world.js` is the general example; Sedona's uses tiles.
   - `thumb.png`: a 16:9 picture for the start screen (e.g. 640 × 360 rendered from the map).
2. Add one entry to `MAPS` in `js/maps.js`: `id` (the folder name), `name`, `place` (shown before
   the date on the share image, or `''`), `length` (route length in metres, for the start screen),
   `zoomMax` (widest view in metres), `ground` (the colour shown while chunks draw) and `share`
   (the share image colours).

Runs are saved per map under `<id>-run-v1` in local storage.
