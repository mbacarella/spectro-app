// Spectro PWA — Web Bluetooth control for Spectro LED spectrogram

const NUS_SERVICE   = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
const NUS_RX        = '6e400002-b5a3-f393-e0a9-e50e24dcca9e'; // write
const NUS_TX        = '6e400003-b5a3-f393-e0a9-e50e24dcca9e'; // notify

const DEBOUNCE_MS = 80;

// ---- BLE state ----
let device = null;
let rxChar = null;
let txChar = null;
let rxBuffer = '';
let connected = false;
let populatingState = false;

// ---- Debounce timers (keyed by slot id) ----
const debounceTimers = {};

// ---- Colors ----
const currentColors = [
  0x0000FF, 0x3000FF, 0x6000FF, 0x9000FF,
  0xC000FF, 0xFF00FF, 0xFF0080, 0xFF0000
];

// ---- Presets ----
const PRESETS = [
  { name: 'Classic',   colors: [0x00FF00, 0x33FF00, 0x88FF00, 0xCCFF00, 0xFFFF00, 0xFF9900, 0xFF3300, 0xFF0000] },
  { name: 'Cyberpunk', colors: [0x0000FF, 0x3000FF, 0x6000FF, 0x9000FF, 0xC000FF, 0xFF00FF, 0xFF0080, 0xFF0000] },
  { name: 'Ocean',     colors: [0x000080, 0x0000CC, 0x0044FF, 0x0088FF, 0x00CCFF, 0x00FFEE, 0x66FFCC, 0xCCFFFF] },
  { name: 'Lava',      colors: [0x330000, 0x660000, 0xCC0000, 0xFF2200, 0xFF5500, 0xFF8800, 0xFFBB00, 0xFFFF00] },
  { name: 'Forest',    colors: [0x003300, 0x005500, 0x008800, 0x00AA22, 0x22CC22, 0x66DD00, 0xAAEE00, 0xCCFF33] },
  { name: 'Sunset',    colors: [0x2E0854, 0x6B1488, 0xCC2288, 0xFF3366, 0xFF5533, 0xFF7722, 0xFF9933, 0xFFCC22] },
  { name: 'Miami',     colors: [0x00CCD6, 0x00AACC, 0x2266AA, 0x6633AA, 0xCC2288, 0xFF1493, 0xFF6699, 0xFFAACC] },
  { name: 'Rainbow',   colors: [0xCC0022, 0xDD6600, 0xCCAA00, 0x22AA22, 0x0077CC, 0x2244CC, 0x6622CC, 0x9900AA] },
  { name: 'Oregon',    colors: [0x006B3F, 0x00994D, 0x33BB66, 0x66CC88, 0x99DDAA, 0xBBDDCC, 0xCCDDEE, 0xEEF4F8] },
  { name: 'Matrix',    colors: [0x001100, 0x003300, 0x005500, 0x008800, 0x00BB00, 0x00DD00, 0x00FF00, 0x88FF88] },
  { name: 'Tokyo Night', colors: [0x3D59A1, 0x7AA2F7, 0x7DCFFF, 0x73DACA, 0x9ECE6A, 0xFF966C, 0xFF757F, 0xC099FF] },
  { name: 'Unix',      colors: [0x331A00, 0x663300, 0x995500, 0xBB7700, 0xDD9900, 0xFFAA00, 0xFFCC00, 0xFFDD33] },
];

// ---- DOM refs ----
const $ = id => document.getElementById(id);

const ui = {};

function initUI() {
  ui.status = $('status');
  ui.deviceName = $('device-name');
  ui.btnConnect = $('btn-connect');
  ui.btnDisconnect = $('btn-disconnect');
  ui.controls = $('controls');
  ui.seekBrightness = $('seek-brightness');
  ui.seekGain = $('seek-gain');
  ui.seekAttack = $('seek-attack');
  ui.seekRelease = $('seek-release');
  ui.seekNoise = $('seek-noise');
  ui.seekHeadroom = $('seek-headroom');
  ui.valBrightness = $('val-brightness');
  ui.valGain = $('val-gain');
  ui.valAttack = $('val-attack');
  ui.valRelease = $('val-release');
  ui.valNoise = $('val-noise');
  ui.valHeadroom = $('val-headroom');
  ui.switchPeak = $('switch-peak');
  ui.swatches = $('color-swatches');
  ui.presets = $('presets');
  ui.btnGradient = $('btn-gradient');

  // Check Web Bluetooth support
  if (!navigator.bluetooth) {
    const banner = document.createElement('div');
    banner.className = 'no-ble-banner';
    banner.textContent = 'Web Bluetooth is not supported in this browser. Use Chrome, Edge, or Opera on desktop/Android.';
    document.body.insertBefore(banner, document.body.firstChild);
    ui.btnConnect.disabled = true;
  }

  ui.btnConnect.addEventListener('click', onConnect);
  ui.btnDisconnect.addEventListener('click', onDisconnect);

  setupSliders();
  setupPeakHold();
  setupColorSwatches();
  setupPresets();
}

// ---- BLE Connection ----

async function onConnect() {
  try {
    setStatus('Scanning...');
    device = await navigator.bluetooth.requestDevice({
      filters: [{ services: [NUS_SERVICE] }],
    });
    device.addEventListener('gattserverdisconnected', onGattDisconnected);

    setStatus('Connecting...');
    const server = await device.gatt.connect();

    setStatus('Discovering services...');
    const service = await server.getPrimaryService(NUS_SERVICE);
    rxChar = await service.getCharacteristic(NUS_RX);
    txChar = await service.getCharacteristic(NUS_TX);

    await txChar.startNotifications();
    txChar.addEventListener('characteristicvaluechanged', onTxNotify);

    connected = true;
    setStatus('Connected');
    ui.deviceName.textContent = device.name || 'Unknown';
    ui.deviceName.hidden = false;
    updateConnectionUI();

    // Query device state
    await sendCommand('?');
  } catch (err) {
    if (err.name !== 'NotFoundError') { // user cancelled picker
      setStatus('Error: ' + err.message);
    } else {
      setStatus('Disconnected');
    }
    connected = false;
    updateConnectionUI();
  }
}

function onDisconnect() {
  if (device && device.gatt.connected) {
    device.gatt.disconnect();
  }
  connected = false;
  setStatus('Disconnected');
  ui.deviceName.hidden = true;
  updateConnectionUI();
}

function onGattDisconnected() {
  connected = false;
  rxChar = null;
  txChar = null;
  setStatus('Disconnected');
  ui.deviceName.hidden = true;
  updateConnectionUI();
}

function setStatus(text) {
  ui.status.textContent = text;
}

function updateConnectionUI() {
  ui.btnConnect.hidden = connected;
  ui.btnDisconnect.hidden = !connected;
  ui.controls.classList.toggle('disabled', !connected);
}

// ---- BLE Send / Receive ----

async function sendCommand(cmd) {
  if (!rxChar) return;
  const encoder = new TextEncoder();
  try {
    await rxChar.writeValueWithoutResponse(encoder.encode(cmd));
  } catch (err) {
    console.error('BLE write failed:', err);
  }
}

function debounceSend(slot, cmd) {
  if (populatingState) return;
  clearTimeout(debounceTimers[slot]);
  debounceTimers[slot] = setTimeout(() => sendCommand(cmd), DEBOUNCE_MS);
}

function onTxNotify(event) {
  const decoder = new TextDecoder();
  const chunk = decoder.decode(event.target.value);
  rxBuffer += chunk;

  // Check if we have a complete state response
  if (rxBuffer.includes('B=') && rxBuffer.includes('C7=') && rxBuffer.endsWith('\n')) {
    parseState(rxBuffer);
    rxBuffer = '';
  }
}

function parseState(text) {
  const state = {};
  for (const line of text.split('\n')) {
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    state[line.substring(0, eq)] = line.substring(eq + 1);
  }

  populatingState = true;

  // Brightness
  if (state.B !== undefined) {
    const b = parseInt(state.B);
    ui.seekBrightness.value = b;
    ui.valBrightness.textContent = b;
  }

  // Gain: 0.1-50.0 → 0-1000
  if (state.G !== undefined) {
    const g = parseFloat(state.G);
    ui.seekGain.value = Math.round(((g - 0.1) / 49.9) * 1000);
    ui.valGain.textContent = g.toFixed(1);
  }

  // Attack: 0.01-1.0 → 0-1000
  if (state.A !== undefined) {
    const a = parseFloat(state.A);
    ui.seekAttack.value = Math.round(((a - 0.01) / 0.99) * 1000);
    ui.valAttack.textContent = a.toFixed(2);
  }

  // Release: 0.001-0.5 → 0-1000
  if (state.R !== undefined) {
    const r = parseFloat(state.R);
    ui.seekRelease.value = Math.round(((r - 0.001) / 0.499) * 1000);
    ui.valRelease.textContent = r.toFixed(3);
  }

  // Noise Margin: 0.0-0.5 → 0-1000
  if (state.N !== undefined) {
    const n = parseFloat(state.N);
    ui.seekNoise.value = Math.round(n * 2000);
    ui.valNoise.textContent = n.toFixed(3);
  }

  // Headroom: 1.0-5.0 → 0-1000
  if (state.H !== undefined) {
    const h = parseFloat(state.H);
    ui.seekHeadroom.value = Math.round(((h - 1.0) / 4.0) * 1000);
    ui.valHeadroom.textContent = h.toFixed(1);
  }

  // Peak Hold
  if (state.M !== undefined) {
    ui.switchPeak.checked = state.M.trim() === '1';
  }

  // Colors
  for (let i = 0; i < 8; i++) {
    const key = 'C' + i;
    if (state[key] !== undefined) {
      const rgb = parseInt(state[key], 16);
      currentColors[i] = rgb;
      setSwatchColor(i, rgb);
    }
  }

  populatingState = false;
}

// ---- Sliders ----

function setupSliders() {
  // Brightness: 0-255 direct
  ui.seekBrightness.addEventListener('input', () => {
    const v = parseInt(ui.seekBrightness.value);
    ui.valBrightness.textContent = v;
    debounceSend('brightness', 'B' + v);
  });

  // Gain: 0-1000 → 0.1-50.0
  ui.seekGain.addEventListener('input', () => {
    const p = parseInt(ui.seekGain.value);
    const v = 0.1 + (p / 1000) * 49.9;
    ui.valGain.textContent = v.toFixed(1);
    debounceSend('gain', 'G' + v.toFixed(2));
  });

  // Attack: 0-1000 → 0.01-1.0
  ui.seekAttack.addEventListener('input', () => {
    const p = parseInt(ui.seekAttack.value);
    const v = 0.01 + (p / 1000) * 0.99;
    ui.valAttack.textContent = v.toFixed(2);
    debounceSend('attack', 'A' + v.toFixed(3));
  });

  // Release: 0-1000 → 0.001-0.5
  ui.seekRelease.addEventListener('input', () => {
    const p = parseInt(ui.seekRelease.value);
    const v = 0.001 + (p / 1000) * 0.499;
    ui.valRelease.textContent = v.toFixed(3);
    debounceSend('release', 'R' + v.toFixed(4));
  });

  // Noise Margin: 0-1000 → 0.0-0.5
  ui.seekNoise.addEventListener('input', () => {
    const p = parseInt(ui.seekNoise.value);
    const v = p / 2000;
    ui.valNoise.textContent = v.toFixed(3);
    debounceSend('noise', 'N' + v.toFixed(4));
  });

  // Headroom: 0-1000 → 1.0-5.0
  ui.seekHeadroom.addEventListener('input', () => {
    const p = parseInt(ui.seekHeadroom.value);
    const v = 1.0 + (p / 1000) * 4.0;
    ui.valHeadroom.textContent = v.toFixed(1);
    debounceSend('headroom', 'H' + v.toFixed(2));
  });
}

// ---- Peak Hold ----

function setupPeakHold() {
  ui.switchPeak.addEventListener('change', () => {
    if (populatingState) return;
    sendCommand('M' + (ui.switchPeak.checked ? '1' : '0'));
  });
}

// ---- Color Swatches ----

function rgbToHex6(rgb) {
  return ('000000' + (rgb & 0xFFFFFF).toString(16).toUpperCase()).slice(-6);
}

function setSwatchColor(index, rgb) {
  currentColors[index] = rgb;
  const el = ui.swatches.children[index];
  if (el) el.style.backgroundColor = '#' + rgbToHex6(rgb);
}

function setupColorSwatches() {
  for (let i = 0; i < 8; i++) {
    const el = document.createElement('div');
    el.className = 'swatch';
    el.style.backgroundColor = '#' + rgbToHex6(currentColors[i]);
    const idx = i;
    el.addEventListener('click', () => openColorPicker(idx));
    ui.swatches.appendChild(el);
  }

  ui.btnGradient.addEventListener('click', applyGradient);
}

// ---- Gradient ----

function rgbToHsv(rgb) {
  const r = ((rgb >> 16) & 0xFF) / 255;
  const g = ((rgb >> 8) & 0xFF) / 255;
  const b = (rgb & 0xFF) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const d = max - min;
  let h = 0, s = max === 0 ? 0 : d / max, v = max;
  if (d !== 0) {
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
    else if (max === g) h = ((b - r) / d + 2) / 6;
    else h = ((r - g) / d + 4) / 6;
  }
  return [h * 360, s, v];
}

function hsvToRgb(h, s, v) {
  h = ((h % 360) + 360) % 360;
  const c = v * s, x = c * (1 - Math.abs((h / 60) % 2 - 1)), m = v - c;
  let r, g, b;
  if (h < 60)       { r = c; g = x; b = 0; }
  else if (h < 120) { r = x; g = c; b = 0; }
  else if (h < 180) { r = 0; g = c; b = x; }
  else if (h < 240) { r = 0; g = x; b = c; }
  else if (h < 300) { r = x; g = 0; b = c; }
  else              { r = c; g = 0; b = x; }
  return ((Math.round((r + m) * 255) << 16) |
          (Math.round((g + m) * 255) << 8) |
           Math.round((b + m) * 255));
}

function applyGradient() {
  if (!connected) return;
  const hsvStart = rgbToHsv(currentColors[0]);
  const hsvEnd = rgbToHsv(currentColors[7]);

  let hDiff = hsvEnd[0] - hsvStart[0];
  if (hDiff > 180) hDiff -= 360;
  if (hDiff < -180) hDiff += 360;

  for (let i = 0; i < 8; i++) {
    const t = i / 7;
    let h = hsvStart[0] + hDiff * t;
    if (h < 0) h += 360;
    if (h >= 360) h -= 360;
    const s = hsvStart[1] + (hsvEnd[1] - hsvStart[1]) * t;
    const v = hsvStart[2] + (hsvEnd[2] - hsvStart[2]) * t;
    const rgb = hsvToRgb(h, s, v);
    setSwatchColor(i, rgb);
    const idx = i, c = rgb;
    setTimeout(() => sendCommand('C' + idx + rgbToHex6(c)), i * 50);
  }
}

// ---- Presets ----

function setupPresets() {
  for (const preset of PRESETS) {
    const btn = document.createElement('button');
    btn.className = 'preset-btn';
    btn.textContent = preset.name;
    btn.addEventListener('click', () => applyPreset(preset.colors));
    ui.presets.appendChild(btn);
  }
}

function applyPreset(colors) {
  if (!connected) return;
  for (let i = 0; i < 8; i++) {
    setSwatchColor(i, colors[i]);
    const idx = i, c = colors[i];
    setTimeout(() => sendCommand('C' + idx + rgbToHex6(c)), i * 50);
  }
}

// ---- Color Picker ----

let pickerIndex = 0;
let pickerHue = 0, pickerSat = 1, pickerVal = 1;
let pickerDragging = null; // 'sv' or 'hue'
let pickerSavedColor = 0;

function openColorPicker(index) {
  if (!connected) return;
  pickerIndex = index;
  pickerSavedColor = currentColors[index];
  const hsv = rgbToHsv(currentColors[index]);
  pickerHue = hsv[0]; pickerSat = hsv[1]; pickerVal = hsv[2];

  $('picker-title').textContent = 'Level ' + index + ' color';
  $('picker-overlay').classList.add('open');

  const canvas = $('picker-canvas');
  // Set actual pixel dimensions based on displayed size
  const rect = canvas.getBoundingClientRect();
  canvas.width = rect.width * devicePixelRatio;
  canvas.height = rect.height * devicePixelRatio;

  drawPicker();

  // Event handlers
  canvas.onpointerdown = pickerPointerDown;
  canvas.onpointermove = pickerPointerMove;
  canvas.onpointerup = pickerPointerUp;
  canvas.onpointercancel = pickerPointerUp;

  $('picker-ok').onclick = () => { $('picker-overlay').classList.remove('open'); };
  $('picker-cancel').onclick = () => {
    currentColors[pickerIndex] = pickerSavedColor;
    setSwatchColor(pickerIndex, pickerSavedColor);
    sendCommand('C' + pickerIndex + rgbToHex6(pickerSavedColor));
    $('picker-overlay').classList.remove('open');
  };
}

function getPickerLayout() {
  const canvas = $('picker-canvas');
  const w = canvas.width;
  const gap = 12 * devicePixelRatio;
  const hueBarH = 32 * devicePixelRatio;
  const svSize = w;
  const svBottom = canvas.height - gap - hueBarH;
  return { w, svSize: svBottom, svBottom, gap, hueBarH, hueTop: svBottom + gap };
}

function drawPicker() {
  const canvas = $('picker-canvas');
  const ctx = canvas.getContext('2d');
  const { w, svBottom, gap, hueBarH, hueTop } = getPickerLayout();
  const cursorR = 9 * devicePixelRatio;

  ctx.clearRect(0, 0, canvas.width, canvas.height);

  // SV square
  const hueRgb = hsvToRgb(pickerHue, 1, 1);
  const hueHex = '#' + rgbToHex6(hueRgb);

  // Horizontal: white → hue color
  const gradH = ctx.createLinearGradient(0, 0, w, 0);
  gradH.addColorStop(0, '#FFFFFF');
  gradH.addColorStop(1, hueHex);
  ctx.fillStyle = gradH;
  ctx.fillRect(0, 0, w, svBottom);

  // Vertical: transparent → black
  const gradV = ctx.createLinearGradient(0, 0, 0, svBottom);
  gradV.addColorStop(0, 'rgba(0,0,0,0)');
  gradV.addColorStop(1, '#000000');
  ctx.fillStyle = gradV;
  ctx.fillRect(0, 0, w, svBottom);

  // SV cursor
  const cx = pickerSat * w;
  const cy = (1 - pickerVal) * svBottom;
  const curColor = hsvToRgb(pickerHue, pickerSat, pickerVal);
  ctx.beginPath(); ctx.arc(cx, cy, cursorR, 0, Math.PI * 2);
  ctx.fillStyle = '#' + rgbToHex6(curColor); ctx.fill();
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 2 * devicePixelRatio; ctx.stroke();

  // Hue bar
  const hueGrad = ctx.createLinearGradient(0, 0, w, 0);
  for (let i = 0; i <= 6; i++) {
    hueGrad.addColorStop(i / 6, '#' + rgbToHex6(hsvToRgb(i * 60, 1, 1)));
  }
  ctx.fillStyle = hueGrad;
  ctx.fillRect(0, hueTop, w, hueBarH);

  // Hue cursor
  const hx = (pickerHue / 360) * w;
  const hy = hueTop + hueBarH / 2;
  ctx.beginPath(); ctx.arc(hx, hy, cursorR, 0, Math.PI * 2);
  ctx.fillStyle = '#' + rgbToHex6(hsvToRgb(pickerHue, 1, 1)); ctx.fill();
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 2 * devicePixelRatio; ctx.stroke();
}

function canvasCoords(e) {
  const canvas = $('picker-canvas');
  const rect = canvas.getBoundingClientRect();
  return {
    x: (e.clientX - rect.left) * (canvas.width / rect.width),
    y: (e.clientY - rect.top) * (canvas.height / rect.height),
  };
}

function pickerPointerDown(e) {
  e.preventDefault();
  $('picker-canvas').setPointerCapture(e.pointerId);
  const { x, y } = canvasCoords(e);
  const { svBottom, hueTop, gap } = getPickerLayout();
  if (y >= hueTop - gap / 2) {
    pickerDragging = 'hue';
    updatePickerHue(x);
  } else {
    pickerDragging = 'sv';
    updatePickerSV(x, y);
  }
}

function pickerPointerMove(e) {
  if (!pickerDragging) return;
  e.preventDefault();
  const { x, y } = canvasCoords(e);
  if (pickerDragging === 'hue') updatePickerHue(x);
  else updatePickerSV(x, y);
}

function pickerPointerUp(e) {
  pickerDragging = null;
}

function updatePickerHue(x) {
  const { w } = getPickerLayout();
  pickerHue = Math.max(0, Math.min(360, (x / w) * 360));
  pickerChanged();
}

function updatePickerSV(x, y) {
  const { w, svBottom } = getPickerLayout();
  pickerSat = Math.max(0, Math.min(1, x / w));
  pickerVal = Math.max(0, Math.min(1, 1 - y / svBottom));
  pickerChanged();
}

function pickerChanged() {
  drawPicker();
  const rgb = hsvToRgb(pickerHue, pickerSat, pickerVal);
  setSwatchColor(pickerIndex, rgb);
  debounceSend('color', 'C' + pickerIndex + rgbToHex6(rgb));
}

// ---- Service Worker ----

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js');
}

// ---- Init ----

document.addEventListener('DOMContentLoaded', initUI);
