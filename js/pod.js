// Footpod over Web Bluetooth: Running Speed and Cadence service (0x1814),
// RSC Measurement characteristic (0x2A53). Also a simulated pod for ?sim=1.

export const RSC_SERVICE = 0x1814;
export const RSC_MEASUREMENT = 0x2a53;

// byte 0 flags; bytes 1-2 speed (uint16 LE, 1/256 m/s); byte 3 cadence (1/min);
// then stride length (uint16 LE, 1/100 m) if flags bit 0; then total distance
// (uint32 LE, 1/10 m) if flags bit 1.
export function parseRSC(dv) {
  const flags = dv.getUint8(0);
  const speed = dv.getUint16(1, true) / 256;
  const cadence = dv.getUint8(3);
  let o = 4, stride = null, total = null;
  if (flags & 1) { stride = dv.getUint16(o, true) / 100; o += 2; }
  if (flags & 2 && dv.byteLength >= o + 4) total = dv.getUint32(o, true) / 10;
  return { speed, cadence, stride, total, running: !!(flags & 4) };
}

export class Pod {
  constructor(onData, onState) {
    this.onData = onData;
    this.onState = onState; // ('connected' | 'disconnected')
    this.device = null;
    this.char = null;
    this.connected = false;
    this._onValue = (ev) => this.onData(parseRSC(ev.target.value), performance.now());
    this._onDisconnect = () => { this.connected = false; this.char = null; this.onState('disconnected'); };
  }

  static available() { return !!(navigator.bluetooth && navigator.bluetooth.requestDevice); }

  // Must be called from a user gesture the first time (shows the device chooser).
  async connect() {
    if (this.connected) return;
    if (!this.device) {
      this.device = await navigator.bluetooth.requestDevice({ filters: [{ services: [RSC_SERVICE] }] });
      this.device.addEventListener('gattserverdisconnected', this._onDisconnect);
    }
    const server = await this.device.gatt.connect();
    const service = await server.getPrimaryService(RSC_SERVICE);
    this.char = await service.getCharacteristic(RSC_MEASUREMENT);
    this.char.addEventListener('characteristicvaluechanged', this._onValue);
    await this.char.startNotifications();
    this.connected = true;
    this.onState('connected');
  }
}

// Fake pod: sends RSC packets (with total distance) twice a second.
// ?sim=1 runs at about 5:20 /km; add &x=20 to speed everything up 20 times.
export class SimPod {
  constructor(onData, onState, factor = 1) {
    this.onData = onData;
    this.onState = onState;
    this.factor = factor;
    this.connected = false;
    this.total = 1234.5; // pods report a running total, not zero at connect
    this.timer = null;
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
      const speed = (3.1 + 0.25 * Math.sin(now / 9000)) * this.factor;
      this.total += speed * dt;
      const buf = new DataView(new ArrayBuffer(10));
      buf.setUint8(0, 0b111);
      buf.setUint16(1, Math.min(65535, Math.round(speed * 256)), true);
      buf.setUint8(3, 172);
      buf.setUint16(4, 105, true);
      buf.setUint32(6, Math.round(this.total * 10) >>> 0, true);
      this.onData(parseRSC(buf), now);
    }, 500);
  }
  disconnect() { // for testing reconnect: window.__pod.disconnect()
    clearInterval(this.timer);
    this.connected = false;
    this.onState('disconnected');
  }
}
