// The maps on the start screen, in order. Each one lives in maps/<id>/ with:
//   route.json  the route and map data (route: [[lat, lon], ...], name, attribution, ...)
//   world.js    its renderer (see README, "Adding a map")
//   thumb.png   the start screen picture
// A saved run is kept per map, under the key '<id>-run-v1'.
export const MAPS = [
  {
    id: 'sedona',
    name: 'Sedona',
    place: 'Sedona, Arizona',   // shown before the date on the Share image ('' for none)
    length: 6610,               // route length in metres, for the start screen
    zoomMax: 1500,              // widest view in metres, near the big landmarks
    ground: '#c25f36',          // fill behind chunks that are still drawing
    share: { bg: '#2b1b14', bar: '#b9673a', text: '#fff4e0', label: '#d9a77a', note: '#a07a5c' },
  },
  {
    id: 'ottawa',
    name: 'Ottawa',
    place: '',
    length: 4338,
    zoomMax: 700,
    ground: '#536e2e',
    share: { bg: '#152229', bar: '#4f9a86', text: '#f4f1e8', label: '#a9c4c4', note: '#7f9a9c' },
  },
];
