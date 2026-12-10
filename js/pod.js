// Read-only Bluetooth sensors: a footpod (Running Speed and Cadence, 0x1814 / 0x2A53) or a
// treadmill (Fitness Machine, 0x1826 / Treadmill Data 0x2ACD). Also a simulated pod for ?sim=1.
// Nothing is ever written to the device except the standard request to receive notifications;
// the FTMS control point is never touched.

export const RSC_SERVICE = 0x1814;
export const RSC_MEASUREMENT = 0x2a53;
export const FTMS_SERVICE = 0x1826;
export const TREADMILL_DATA = 0x2acd;

// Every parser returns { speed: m/s or null, total: metres or null, wrap: counter range }.

// RSC: byte 0 flags; bytes 1-2 speed (uint16 LE, 1/256 m/s); byte 3 cadence (1/min);
// then stride length (uint16 LE, 1/100 m) if flags bit 0; then total distance
// (uint32 LE, 1/10 m) if flags bit 1.
export function parseRSC(dv) {
  const flags = dv.getUint8(0);
  const speed = dv.getUint16(1, true) / 256;
  const cadence = dv.getUint8(3);
  let o = 4, stride = null, total = null;
  if (flags & 1) { stride = dv.getUint16(o, true) / 100; o += 2; }
  if (flags & 2 && dv.byteLength >= o + 4) total = dv.getUint32(o, true) / 10;
  return { speed, cadence, stride, total, wrap: 429496729.6, running: !!(flags & 4) };
}

// FTMS Treadmill Data: uint16 LE flags. Bit 0 clear: instantaneous speed (uint16, 0.01 km/h).
// Bit 1: average speed (uint16, 0.01 km/h). Bit 2: total distance (uint24, metres).
// Later fields are not needed. A packet may be one part of a split record and carry no speed.
export function parseTreadmill(dv) {
  if (dv.byteLength < 2) return { speed: null, total: null, wrap: 16777216 };
  const flags = dv.getUint16(0, true);
  let o = 2, speed = null, avg = null, total = null;
  if (!(flags & 1) && dv.byteLength >= o + 2) { speed = dv.getUint16(o, true) / 100 / 3.6; o += 2; }
  else if (!(flags & 1)) o += 2;
  if (flags & 2) { if (dv.byteLength >= o + 2) avg = dv.getUint16(o, true) / 100 / 3.6; o += 2; }
  if (flags & 4 && dv.byteLength >= o + 3) total = dv.getUint16(o, true) + (dv.getUint8(o + 2) << 16);
  return { speed, avg, total, wrap: 16777216 };
}

export class Pod {
  constructor(onData, onState) {
    this.onData = onData;   // (packet, time, kind)
    this.onState = onState; // ('connected' | 'disconnected')
    this.device = null;
    this.char = null;
    this.kind = null;       // 'pod' | 'treadmill'
    this.connected = false;
    this._onValue = (ev) => {
      const dv = ev.target.value;
      this.onData(this.kind === 'treadmill' ? parseTreadmill(dv) : parseRSC(dv), performance.now(), this.kind);
    };
    this._onDisconnect = () => { this.connected = false; this.char = null; this.onState('disconnected'); };
  }

  static available() { return !!(navigator.bluetooth && navigator.bluetooth.requestDevice); }

  // Must be called from a user gesture the first time (shows the device chooser, which lists
  // both treadmills and footpods).
  async connect() {
    if (this.connected) return;
    if (!this.device) {
      this.device = await navigator.bluetooth.requestDevice({
        filters: [{ services: [FTMS_SERVICE] }, { services: [RSC_SERVICE] }],
        optionalServices: [FTMS_SERVICE, RSC_SERVICE],
      });
      this.device.addEventListener('gattserverdisconnected', this._onDisconnect);
    }
    const server = await this.device.gatt.connect();
    let service;
    try { service = await server.getPrimaryService(FTMS_SERVICE); this.kind = 'treadmill'; }
    catch (e) { service = await server.getPrimaryService(RSC_SERVICE); this.kind = 'pod'; }
    this.char = await service.getCharacteristic(this.kind === 'treadmill' ? TREADMILL_DATA : RSC_MEASUREMENT);
    this.char.addEventListener('characteristicvaluechanged', this._onValue);
    await this.char.startNotifications();
    this.connected = true;
    this.onState('connected');
  }
}

// Fake pod: sends RSC packets (with total distance) twice a second.
// ?sim=1 runs at 10 km/h, ?sim=10 at 10 times that.
export const SIM_SPEED = 10 / 3.6;
export class SimPod {
  constructor(onData, onState, factor = 1) {
    this.onData = onData;
    this.onState = onState;
    this.factor = factor;
    this.connected = false;
    this.total = 1234.5; // pods report a running total, not zero at connect
    this.timer = null;
    this.kind = 'pod';
  }
  static available() { return true; }
  async connect() {
    if (this.connected) return;
    await new Promise((r) => setTimeout(r, 300));
    this.connected = true;
    this.onState('connected');
    let last = performance.now();
    this.timer = setInterval(() => {
      const now = performance.now(), dt = (now - last) / 1000; last = now;
      const speed = SIM_SPEED * this.factor;
      this.total += speed * dt;
      const buf = new DataView(new ArrayBuffer(10));
      buf.setUint8(0, 0b111);
      buf.setUint16(1, Math.min(65535, Math.round(speed * 256)), true);
      buf.setUint8(3, 172);
      buf.setUint16(4, 105, true);
      buf.setUint32(6, Math.round(this.total * 10) >>> 0, true);
      this.onData(parseRSC(buf), now, 'pod');
    }, 500);
  }
  disconnect() { // for testing reconnect: window.__pod.disconnect()
    clearInterval(this.timer);
    this.connected = false;
    this.onState('disconnected');
  }
}
