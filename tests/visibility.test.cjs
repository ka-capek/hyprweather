'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function run(file, context) {
  vm.runInNewContext(readFileSync(path.join(__dirname, '..', file), 'utf8'), context, { filename: file });
}

test('Electron combines window and workspace state but only sends raw workspace changes to audio', async () => {
  const app = Object.assign(new EventEmitter(), {
    commandLine: { appendSwitch() {} }, whenReady: () => Promise.resolve(), getPath: () => '.',
  });
  const ipcMain = new EventEmitter();
  const ipcRenderer = new EventEmitter();
  ipcRenderer.sendSync = (channel) => {
    const event = {};
    ipcMain.emit(channel, event);
    return event.returnValue;
  };
  const exposed = {};
  const win = Object.assign(new EventEmitter(), {
    webContents: Object.assign(new EventEmitter(), {
      send: (channel, state) => ipcRenderer.emit(channel, {}, state),
    }),
    shown: true, minimized: false,
    isVisible: () => win.shown, isMinimized: () => win.minimized, isDestroyed: () => false,
    loadURL() {},
  });
  let publish, started = false;
  const modules = {
    electron: { app, ipcMain, ipcRenderer, BrowserWindow: function () { return win; },
      contextBridge: { exposeInMainWorld: (name, value) => { exposed[name] = value; } },
      protocol: { handle() {}, registerSchemesAsPrivileged() {} } },
    './hyprland.js': { createHyprlandMonitor({ onChange }) {
      publish = (visible) => onChange({ available: true, visible });
      return { getState: () => ({ available: true, visible: false }), refresh() {}, stop() {},
        start() { started = true; } };
    } },
    fs: { readFileSync: () => '{}' },
  };
  const env = { require: (name) => modules[name] || require(name), process: { argv: [], pid: 7 }, __dirname, clearTimeout };
  run('devshell/main.js', { ...env });
  await Promise.resolve();
  run('devshell/preload.js', { ...env });
  assert.equal(started, true);
  const visibility = [], audio = [];
  const unsubscribe = exposed.appVisibility.onChange((visible) => visibility.push(visible));
  exposed.hyprland.onState((state) => audio.push(state.visible));
  assert.deepEqual(visibility, [false], 'replay the initially hidden workspace');
  publish(true);
  win.emit('blur');
  win.minimized = true; win.emit('minimize');
  win.shown = false; win.emit('hide');
  win.minimized = false; win.emit('restore');
  assert.deepEqual(visibility, [false, true, false], 'restore cannot override hide');
  win.shown = true; win.emit('show');
  publish(false);
  win.shown = false; win.emit('hide');
  win.shown = true; win.emit('show');
  assert.deepEqual(visibility, [false, true, false, true, false], 'show cannot override the workspace');
  assert.deepEqual(audio, [true, false]);
  unsubscribe();
  publish(true);
  assert.equal(visibility.length, 5);
  win.emit('closed');
});

function scene(protocol = 'app:', search = '?perf') {
  const window = new EventEmitter(), document = new EventEmitter(), frame = new EventEmitter();
  for (const target of [window, document, frame]) target.addEventListener = target.on;
  const messages = [], weather = [], frames = new Map();
  const child = { postMessage: (data, origin) => messages.push([data.type, data.visible, origin]) };
  let reads = 0, gradients = 0, nextId = 0;
  const noop = () => {};
  const context = {
    setTransform: noop, clearRect: noop, save: noop, restore: noop, translate: noop, scale: noop,
    beginPath: noop, arc: noop, ellipse: noop, fill: noop, stroke: noop,
    createRadialGradient() { gradients++; return { addColorStop: noop }; },
  };
  const canvas = { setAttribute: noop, getContext: () => context };
  const surface = { getBoundingClientRect() { reads++; return { left: 80, right: 960, top: 500 }; } };
  const host = {
    append(el) { if (el === frame) frame.contentWindow = child; }, closest: () => host,
    getBoundingClientRect() { reads++; return { width: 1000, height: 900, left: 0, top: 0 }; },
    querySelectorAll: () => [surface],
  };
  let setShellVisible;
  frame.setAttribute = noop;
  document.querySelector = () => host;
  document.createElement = (tag) => tag === 'canvas' ? canvas : frame;
  window.appVisibility = { onChange(fn) { setShellVisible = fn; fn(false); } };
  window.WeatherSound = { setWeather: (state) => weather.push(state), getState: () => ({ contextState: 'idle' }) };
  window.ResizeObserver = class {
    constructor(fn) { window.on('observe', fn); }
    observe() {}
  };
  const env = {
    window, document, URLSearchParams, ResizeObserver: window.ResizeObserver,
    location: { protocol, host: 'local', origin: protocol === 'file:' ? 'null' : 'app://local', search },
    Math: Object.assign(Object.create(Math), { random: () => 0.2 }),
    requestAnimationFrame(fn) { const id = nextId++; frames.set(id, fn); return id; },
    cancelAnimationFrame(id) { frames.delete(id); },
  };
  run('js/weather-contacts.js', env);
  env.WeatherContacts = window.WeatherContacts;
  run('js/atmosphere.js', env);
  return {
    window, document, frame, canvas, frames, messages, weather, setShellVisible,
    reads: () => reads, gradients: () => gradients,
    send(type, state, origin = env.location.origin, source = child) {
      window.emit('message', { source, origin, data: { type, state } });
    },
    tick(time) {
      assert.equal(frames.size, 1);
      const [id, fn] = frames.entries().next().value;
      frames.delete(id);
      fn(time);
    },
  };
}

test('hidden startup, iframe reload, document visibility and cached contact geometry share one lifecycle', () => {
  const s = scene();
  const hidden = ['hyprweather:visibility', false, 'app://local'];
  s.frame.emit('load');
  s.send('atmosphere-ready', null, 'https://other.invalid');
  s.send('atmosphere-ready', null, 'app://local', {});
  assert.deepEqual(s.messages, [hidden]);
  s.send('atmosphere-ready');
  s.frame.emit('load');
  assert.deepEqual(s.messages, [hidden, hidden, hidden]);
  s.send('atmosphere-state', { rain: 1 });
  assert.equal(s.weather.length, 1, 'hidden visual state must not suppress weather audio');
  assert.equal(s.frames.size, 0);
  assert.equal(s.reads(), 0);
  s.setShellVisible(true);
  s.send('atmosphere-state', { rain: 1 });
  assert.deepEqual(s.messages.at(-1), ['hyprweather:visibility', true, 'app://local']);
  assert.equal(s.frames.size, 1);
  assert.equal(s.reads(), 2);
  for (let i = 0; i < 60; i++) s.tick(i * 16);
  assert.equal(s.reads(), 2, 'animation does not read DOM rectangles');
  assert.equal(s.gradients(), 1, 'reuse the glass bead gradient across frames');
  for (const event of ['observe', 'resize', 'scroll']) s.window.emit(event);
  assert.equal(s.reads(), 8);
  assert.equal(s.window.hyprweatherPerf().contacts.active, 1);
  assert.equal(s.window.hyprweatherPerf().audio.contextState, 'idle');
  s.document.hidden = true;
  s.document.emit('visibilitychange');
  assert.equal(s.frames.size, 0);
  assert.deepEqual(s.messages.at(-1), hidden);
  s.setShellVisible(false);
  s.document.hidden = false;
  s.document.emit('visibilitychange');
  s.window.emit('resize');
  assert.equal(s.frames.size, 0);
  assert.equal(s.reads(), 8);
  s.setShellVisible(true);
  s.tick(500000);
  assert.equal(s.window.hyprweatherPerf().contacts.active, 1);
  s.send('atmosphere-state', {});
  assert.equal(s.canvas.hidden, true);
  assert.equal(s.window.hyprweatherPerf().contacts.active, 0);
  assert.equal(s.frames.size, 0);
  s.send('atmosphere-state', { snow: 0.9 });
  assert.equal(s.frames.size, 1);
  s.setShellVisible(false);
  assert.equal(s.frames.size, 0);
  s.send('atmosphere-state', {});
  s.setShellVisible(true);
  assert.equal(s.frames.size, 0);
});

test('file previews target the opaque frame and diagnostics stay opt-in', () => {
  const s = scene('file:', '');
  s.frame.emit('load');
  s.send('atmosphere-ready', null, 'null', {});
  s.send('atmosphere-ready', null, 'https://other.invalid');
  assert.deepEqual(s.messages, [['hyprweather:visibility', false, '*']]);
  s.send('atmosphere-ready');
  assert.equal(s.messages.length, 2);
  assert.equal(s.window.hyprweatherPerf, undefined);
  assert.doesNotMatch(s.frame.src, /perf/);
});
