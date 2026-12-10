# Sedona Loop

A treadmill companion that replays the **Courthouse Butte and Bell Rock Loop** in Sedona, Arizona
as you run. Your Zwift RunPod (or any Bluetooth Running Speed and Cadence footpod) moves an arrow
around an isometric pixel-art map, and the part you have run turns blue.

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
procedurally from that data in `js/map.js`; heights are approximate.

Map data © OpenStreetMap contributors, available under the
[Open Database License](https://www.openstreetmap.org/copyright).

## Using it

1. Open the page in Chrome on Android, with Bluetooth on.
2. **Start** connects the pod (first time: pick it in the chooser), then starts or resumes.
3. **Stop** pauses. Movement while paused is ignored.
4. **Restart** resets the run after a second confirming tap.
5. **Share** makes a PNG of the map with distance, time and average pace (Android share sheet,
   or a download where sharing files is not supported).
6. The small **km / mi** button switches units for the screen and the shared image. The choice is
   remembered. Metric is the default.

At the full distance the run finishes and the stats freeze (pace becomes average pace). The screen
stays awake while you run, the run is saved locally so an accidental reload does not lose it, and if
the pod disconnects the run pauses and Start reconnects. There is no audio.

## Pod

Running Speed and Cadence service `0x1814`, measurement characteristic `0x2A53`. Distance is the
change in the pod's total distance field since Start; if the pod does not send it, speed is
integrated over time.

If the app reads long or short against your treadmill, change `CALIBRATION` at the top of
`js/app.js` (default `1.0`, applied to speed and distance).

## Testing without running

Add `?sim=1` to fake the pod, e.g. `https://astrowaximus.github.io/sedona/?sim=1`.
Add `&x=20` to make the fake runner 20 times faster.

To run locally: `python3 -m http.server` in this folder, then open `http://localhost:8000/?sim=1`
(Web Bluetooth also works on `localhost`).
