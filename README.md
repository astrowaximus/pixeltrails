# Sedona Loop

A treadmill companion that replays the **Courthouse Butte and Bell Rock Loop** in Sedona, Arizona
as you run. Your Zwift RunPod (or any Bluetooth Running Speed and Cadence footpod) moves an arrow
across an isometric pixel-art landscape, and the part you have run turns blue. The view shows about
400 m across, and zooms out smoothly (up to 1.5 km) while the trail passes Bell Rock and Courthouse
Butte so they fit on screen. The arrow stays in the middle and the scenery scrolls under it,
always with north up.

Plain HTML, CSS, JS and canvas. No framework, no build step, no backend. Works in Chrome on Android
(Web Bluetooth needs HTTPS, which GitHub Pages provides).

## The route

- **Start/finish:** Bell Rock Vista Trailhead, the south trailhead off SR 179 (Village of Oak Creek).
- **Direction:** counterclockwise. A short stretch of Bell Rock Pathway and the Bell Rock Pathway Spur,
  then Big Park Loop east along the south side of Courthouse Butte, Courthouse Butte Loop around
  the east and north, a few metres of Llama Trail, and Bell Rock Pathway south past the west side
  of Bell Rock back to the trailhead.
- **Length:** 6.61 km (4.11 mi).

Geometry comes from OpenStreetMap and is committed as a static file, `data/trail.json`, together
with the OSM outlines of Bell Rock, Courthouse Butte and Baby Bell Rock, the Courthouse Butte cliff
line, washes, vegetation, SR 179 and the trailhead parking lot. The terrain and all art are drawn
procedurally from that data: `js/world.js` builds the 5 m isometric tile world and draws it in
chunks inside a Web Worker (`js/worker.js`); `js/overview.js` draws the whole-loop picture used by
Share. Heights are approximate. The shapes, rock layers and colours of Bell Rock and Courthouse
Butte were matched by eye against photos on Wikimedia Commons; no photos are included or used in
the art.

Map data © OpenStreetMap contributors, available under the
[Open Database License](https://www.openstreetmap.org/copyright).

## Using it

Hold the phone in landscape (portrait shows a "rotate your phone" message). Distance is at the
top, pace and time at the bottom.

1. Open the page in Chrome on Android, with Bluetooth on.
2. **Connect** (top left) pairs the pod or the treadmill (first time: pick it in the chooser). Its
   dot shows the status: green when connected, red when the connection was lost.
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

At the full distance the run finishes and the stats freeze. The screen stays awake while you run,
the run is saved locally so an accidental reload does not lose it, and if the pod disconnects the
run pauses (Connect shows Reconnect). There is no audio.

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
  characteristic `0x2A53`.
- **Treadmill** (e.g. Domyos Run 100 E): Fitness Machine service `0x1826`, Treadmill Data
  characteristic `0x2ACD`. The app only listens. It never writes to the treadmill's control point,
  so it cannot start, stop or change the speed of the belt.

Distance is the change in the device's total distance since Start; if the device does not send
it, speed is integrated over time. Treadmills may split one record over several packets, some
without a speed field; those are handled.

If the footpod reads long or short against your treadmill, change `CALIBRATION` at the top of
`js/app.js` (default `1.0`, applied to footpod speed and distance only, never to treadmill data).

## Testing without running

Add `?sim=1` to fake the pod at a steady 10 km/h, e.g. `https://astrowaximus.github.io/sedona/?sim=1`.
`?sim=10` runs 10 times faster. `?view=600` fixes the zoom (metres across) instead of zooming
automatically. With a simulated pod, play works without connecting first.

To run locally: `python3 -m http.server` in this folder, then open `http://localhost:8000/?sim=1`
(Web Bluetooth also works on `localhost`).
