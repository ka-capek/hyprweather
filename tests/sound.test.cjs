'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  createSoundEngine,
  DEFAULT_PREFS,
  STORE_KEY,
  perceptualGain,
  computeEffectiveGain,
  computeAudioMix,
  computeThunderParams,
  generateSeamlessNoiseBuffer,
  generateThunderIR,
} = require('../js/sound.js');

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function stats(arr) {
  let sum = 0;
  let peak = 0;
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i];
    assert.ok(Number.isFinite(v), 'sample must be finite');
    sum += v;
    const a = Math.abs(v);
    if (a > peak) peak = a;
  }
  return { mean: sum / arr.length, peak };
}

function correlation(left, right) {
  let sL = 0, sR = 0, sLL = 0, sRR = 0, sLR = 0;
  const n = left.length;
  for (let i = 0; i < n; i++) {
    const l = left[i];
    const r = right[i];
    sL += l; sR += r;
    sLL += l * l; sRR += r * r;
    sLR += l * r;
  }
  const num = n * sLR - sL * sR;
  const den = Math.sqrt((n * sLL - sL * sL) * (n * sRR - sR * sR));
  return den === 0 ? 0 : num / den;
}

function createFakeAudioContext() {
  const createdNodes = [];
  const makeParam = (initial = 0) => {
    const param = {
      value: initial,
      calls: [],
      setValueAtTime(v, t) { this.value = v; this.calls.push(['set', v, t]); },
      linearRampToValueAtTime(v, t) { this.value = v; this.calls.push(['lin', v, t]); },
      exponentialRampToValueAtTime(v, t) {
        if (v <= 0) throw new RangeError('exponentialRampToValueAtTime target must be positive');
        this.value = v;
        this.calls.push(['exp', v, t]);
      },
      setTargetAtTime(v, t, tau) { this.value = v; this.calls.push(['target', v, t, tau]); },
    };
    return param;
  };
  const makeBaseNode = (type) => {
    const node = {
      type,
      connected: [],
      disconnected: false,
      connect(target) { this.connected.push(target); return target; },
      disconnect() { this.disconnected = true; },
    };
    createdNodes.push(node);
    return node;
  };

  class FakeAudioContext {
    constructor() {
      this.sampleRate = 8000;
      this.currentTime = 0;
      this.state = 'running';
      this.destination = makeBaseNode('destination');
      this.listeners = new Map();
      FakeAudioContext.lastInstance = this;
      this.gains = [];
      this.sources = [];
      this.oscillators = [];
    }
    addEventListener(name, fn) {
      if (!this.listeners.has(name)) this.listeners.set(name, []);
      this.listeners.get(name).push(fn);
    }
    removeEventListener(name, fn) {
      this.listeners.set(name, this.listeners.get(name).filter((listener) => listener !== fn));
    }
    suspend() { this.state = 'suspended'; return Promise.resolve(); }
    resume() { this.state = 'running'; return Promise.resolve(); }
    close() { this.state = 'closed'; return Promise.resolve(); }
    createBuffer(channels, length, sampleRate) {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      return {
        numberOfChannels: channels,
        length,
        sampleRate,
        duration: length / sampleRate,
        copyToChannel(src, ch) { data[ch].set(src); },
      };
    }
    createGain() {
      const node = makeBaseNode('gain');
      node.gain = makeParam(1);
      this.gains.push(node);
      return node;
    }
    createBiquadFilter() {
      const node = makeBaseNode('biquad');
      node.frequency = makeParam(350);
      node.Q = makeParam(1);
      return node;
    }
    createBufferSource() {
      const node = makeBaseNode('bufferSource');
      node.buffer = null;
      node.loop = false;
      node.started = false;
      node.stopped = false;
      node.start = () => { node.started = true; };
      node.stop = () => { node.stopped = true; };
      this.sources.push(node);
      return node;
    }
    createOscillator() {
      const node = makeBaseNode('oscillator');
      node.frequency = makeParam(440);
      node.start = () => {};
      node.stop = () => {};
      this.oscillators.push(node);
      return node;
    }
    createStereoPanner() {
      const node = makeBaseNode('panner');
      node.pan = makeParam(0);
      return node;
    }
    createConvolver() {
      const node = makeBaseNode('convolver');
      node.normalize = true;
      node.buffer = null;
      return node;
    }
    createDynamicsCompressor() {
      const node = makeBaseNode('compressor');
      node.threshold = makeParam(-24);
      node.knee = makeParam(30);
      node.ratio = makeParam(12);
      node.attack = makeParam(0.003);
      node.release = makeParam(0.25);
      return node;
    }
    createWaveShaper() {
      const node = makeBaseNode('waveShaper');
      node.curve = null;
      return node;
    }
  }
  return { FakeAudioContext, createdNodes };
}

function createMemoryStore(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    get(k) { return map.has(k) ? map.get(k) : null; },
    set(k, v) { if (v == null) map.delete(k); else map.set(k, v); },
    dump() { return Object.fromEntries(map.entries()); },
  };
}

test('default prefs start audible with workspace mute disabled', () => {
  assert.equal(DEFAULT_PREFS.volume, 0.62);
  assert.equal(DEFAULT_PREFS.muted, false);
  assert.equal(DEFAULT_PREFS.muteOnOtherWorkspaces, false);
  assert.equal(perceptualGain(0), 0);
  assert.ok(perceptualGain(0.62) > 0.3 && perceptualGain(0.62) < 0.65);
  assert.equal(perceptualGain(1), 1);
});

test('clear calm weather is completely silent; windy clear activates wind only', () => {
  const calm = computeAudioMix({ rain: 0, snow: 0, wind: 8, lightning: 0, blizzard: 0 });
  assert.equal(calm.active, false);
  assert.equal(calm.rainWashGain, 0);
  assert.equal(calm.rainBodyGain, 0);
  assert.equal(calm.rainDropsGain, 0);
  assert.equal(calm.windLowGain, 0);
  assert.equal(calm.windWhistleGain, 0);
  assert.equal(calm.snowAirGain, 0);
  assert.deepEqual(calm.layers, []);

  const windy = computeAudioMix({ rain: 0, snow: 0, wind: 42, lightning: 0 });
  assert.equal(windy.active, true);
  assert.equal(windy.rainWashGain, 0);
  assert.equal(windy.snowAirGain, 0);
  assert.ok(windy.windLowGain > 0);
  assert.ok(windy.windWhistleGain > 0);
  assert.deepEqual(windy.layers, ['Wind']);
});

test('drizzle, rain, and heavy storm scale monotonically and hail sets hailRate', () => {
  const drizzle = computeAudioMix({ rain: 0.2, wind: 10 });
  const rain = computeAudioMix({ rain: 0.55, wind: 16 });
  const storm = computeAudioMix({ rain: 1, wind: 40, lightning: 1, hail: 0.5 });

  assert.ok(drizzle.rainWashGain < rain.rainWashGain && rain.rainWashGain < storm.rainWashGain);
  assert.ok(drizzle.rainBodyGain < rain.rainBodyGain && rain.rainBodyGain < storm.rainBodyGain);
  assert.ok(drizzle.rainDropsGain < rain.rainDropsGain && rain.rainDropsGain < storm.rainDropsGain);
  assert.ok(drizzle.rainWashLowpass < rain.rainWashLowpass && rain.rainWashLowpass < storm.rainWashLowpass);
  assert.ok(drizzle.rainWashHighpass > rain.rainWashHighpass && rain.rainWashHighpass > storm.rainWashHighpass);
  assert.equal(drizzle.hailRate, 0);
  assert.ok(storm.hailRate > 0);
  assert.deepEqual(storm.layers, ['Rain', 'Wind', 'Thunder']);
});

test('manual mute and workspace mute remain independent across all 8 combinations', () => {
  const vol = 0.7;
  const expectedUser = perceptualGain(vol);
  for (const muted of [false, true]) {
    for (const muteOnOtherWorkspaces of [false, true]) {
      for (const workspaceVisible of [false, true]) {
        const eff = computeEffectiveGain({ volume: vol, muted, muteOnOtherWorkspaces, workspaceVisible });
        const expectedWs = (muteOnOtherWorkspaces && !workspaceVisible) ? 0 : 1;
        assert.equal(eff.userGain, muted ? 0 : expectedUser);
        assert.equal(eff.workspaceGain, expectedWs);
        assert.equal(eff.workspaceMuted, expectedWs === 0);
        assert.equal(eff.finalGain, (muted ? 0 : expectedUser) * expectedWs);
      }
    }
  }
});

test('procedural noise buffers and thunder IR are finite, unclipped, DC-centered, decorrelated, and seamless', () => {
  for (const kind of ['pink', 'brown', 'patter']) {
    const buf = generateSeamlessNoiseBuffer(16000, 1.5, kind, 42);
    const sL = stats(buf.left);
    const sR = stats(buf.right);
    assert.ok(sL.peak > 0.05 && sL.peak < 0.9, `${kind} L peak out of bounds: ${sL.peak}`);
    assert.ok(sR.peak > 0.05 && sR.peak < 0.9, `${kind} R peak out of bounds: ${sR.peak}`);
    assert.ok(Math.abs(sL.mean) < 0.015, `${kind} L DC offset too large: ${sL.mean}`);
    assert.ok(Math.abs(sR.mean) < 0.015, `${kind} R DC offset too large: ${sR.mean}`);
    const corr = correlation(buf.left, buf.right);
    assert.ok(Math.abs(corr) < 0.25, `${kind} L/R correlation too high: ${corr}`);

    // Verify smooth circular wrap step (end -> start) is comparable to interior step.
    if (kind !== 'patter') {
      const wrapJumpL = Math.abs(buf.left[0] - buf.left[buf.left.length - 1]);
      let maxInterior = 0;
      for (let i = 1; i < buf.left.length; i++) {
        const d = Math.abs(buf.left[i] - buf.left[i - 1]);
        if (d > maxInterior) maxInterior = d;
      }
      assert.ok(wrapJumpL <= maxInterior * 1.1, `${kind} seam discontinuity: ${wrapJumpL} > ${maxInterior}`);
    }
  }

  const ir = generateThunderIR(16000, 1.5, 701);
  const irL = stats(ir.left);
  const irR = stats(ir.right);
  assert.ok(irL.peak > 0 && irL.peak < 0.9);
  assert.ok(irR.peak > 0 && irR.peak < 0.9);
  assert.ok(Math.abs(irL.mean) < 0.015);
  assert.ok(Math.abs(irR.mean) < 0.015);
  assert.ok(Math.abs(correlation(ir.left, ir.right)) < 0.25);
});

test('computeThunderParams bounds delay and sweeps stereo pan across lateral bolts', () => {
  const rand = mulberry32(99);
  const vertical = computeThunderParams({ x: 0.1, x0: 0.1, x1: 0.1, lateral: false, branches: 3 }, rand);
  assert.ok(vertical.delay >= 0.22 && vertical.delay <= 0.6);
  assert.ok(vertical.panStart < -0.4);
  assert.ok(vertical.duration >= 4.2 && vertical.duration <= 7.2);

  const lateral = computeThunderParams({ x: 0.5, x0: 0.05, x1: 0.95, lateral: true, branches: 4 }, rand);
  assert.ok(lateral.delay >= 0.55 && lateral.delay <= 1.17);
  assert.ok(lateral.panStart < -0.5);
  assert.ok(lateral.panEnd > 0.5);
});

test('runtime engine persists prefs, separates workspace mute, cancels thunder timers, and degrades safely', () => {
  const store = createMemoryStore();
  const { FakeAudioContext } = createFakeAudioContext();
  const scheduled = new Map();
  let nextId = 1;
  const fakeSetTimeout = (fn, ms) => { const id = nextId++; scheduled.set(id, { fn, ms }); return id; };
  const fakeClearTimeout = (id) => { scheduled.delete(id); };
  let intervalCount = 0;
  const fakeSetInterval = () => { intervalCount++; return intervalCount; };
  const fakeClearInterval = () => {};

  const engine = createSoundEngine({
    store,
    AudioContext: FakeAudioContext,
    random: mulberry32(7),
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    setInterval: fakeSetInterval,
    clearInterval: fakeClearInterval,
  });

  // Storm enables thunder trigger and schedules delayed playback.
  engine.setWeather({ rain: 0.9, wind: 38, lightning: 1, hail: 0.2 });
  assert.equal(engine.getState().audible, true);
  assert.equal(engine.triggerThunder({ x: 0.4, x0: 0.2, x1: 0.8, lateral: true }), true);
  assert.equal(scheduled.size, 1);

  // Leaving storm clears pending thunder timer immediately.
  engine.setWeather({ rain: 0, wind: 5, lightning: 0 });
  assert.equal(engine.getState().pendingThunder, 0);
  assert.equal(scheduled.size, 1, 'only the fade-out timer remains');
  assert.equal(engine.getState().audible, false);

  // Return to rain, test workspace mute separation and persistence.
  engine.setWeather({ rain: 0.7, wind: 25 });
  assert.equal(scheduled.size, 0, 'returning rain cancels suspension');
  engine.setMuteOnOtherWorkspaces(true);
  engine.setWorkspaceState({ available: true, visible: false, workspaceId: 1, workspaceName: '1' });
  assert.equal(engine.getState().workspaceMuted, true);
  assert.equal(engine.getState().muted, false);
  assert.equal(engine.getState().finalGain, 0);

  engine.setWorkspaceState({ available: true, visible: true, workspaceId: 1, workspaceName: '1' });
  assert.equal(engine.getState().workspaceMuted, false);
  assert.ok(engine.getState().finalGain > 0);

  // Manual mute persists across workspace visibility changes; raising volume > 0 unmutes.
  engine.setMuted(true);
  engine.setWorkspaceState({ available: true, visible: false, workspaceId: 1, workspaceName: '1' });
  engine.setWorkspaceState({ available: true, visible: true, workspaceId: 1, workspaceName: '1' });
  assert.equal(engine.getState().muted, true);
  engine.setVolume(0.8);
  assert.equal(engine.getState().muted, false);
  assert.equal(engine.getState().volume, 0.8);

  // Persisted values survive a fresh instance.
  const persisted = store.dump()[STORE_KEY];
  assert.equal(persisted.volume, 0.8);
  assert.equal(persisted.muted, false);
  assert.equal(persisted.muteOnOtherWorkspaces, true);
  engine.destroy();

  const reloaded = createSoundEngine({
    store,
    AudioContext: FakeAudioContext,
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    setInterval: fakeSetInterval,
    clearInterval: fakeClearInterval,
  });
  assert.equal(reloaded.getState().volume, 0.8);
  assert.equal(reloaded.getState().muteOnOtherWorkspaces, true);
  reloaded.destroy();

  // Missing AudioContext degrades cleanly with zero errors.
  const degraded = createSoundEngine({ store: createMemoryStore(), AudioContext: null });
  degraded.setWeather({ rain: 1, wind: 40, lightning: 1 });
  assert.equal(degraded.getState().available, false);
  assert.equal(degraded.triggerThunder({ x: 0.5 }), false);
  degraded.destroy();
});

function audioHarness(t) {
  const { FakeAudioContext } = createFakeAudioContext();
  const timers = new Map(), intervals = new Set();
  let nextId = 0;
  const engine = createSoundEngine({
    AudioContext: FakeAudioContext, store: createMemoryStore(), random: mulberry32(7),
    setTimeout(fn, ms) { const id = nextId++; timers.set(id, { fn, ms }); return id; },
    clearTimeout(id) { timers.delete(id); },
    setInterval() { const id = nextId++; intervals.add(id); return id; },
    clearInterval(id) { intervals.delete(id); },
  });
  t.after(() => engine.destroy());
  function fireNext() {
    assert.ok(timers.size > 0, 'expected a timeout');
    const [id, timer] = [...timers].sort((a, b) => a[1].ms - b[1].ms)[0];
    timers.delete(id);
    timer.fn();
  }
  return { engine, timers, intervals, fireNext, context: () => FakeAudioContext.lastInstance };
}

test('silent startup stays idle and weather, volume, manual and workspace mute share one fade timer', async (t) => {
  const { engine, timers, intervals, fireNext, context } = audioHarness(t);
  engine.setWeather({ wind: 5 });
  engine.setMuted(true);
  engine.setWeather({ rain: 1 });
  assert.equal(context(), undefined, 'muted startup should not allocate noise buffers');
  engine.setMuted(false);
  const ctx = context();
  assert.equal(ctx.state, 'running');
  assert.equal(intervals.size, 1);
  engine.setWorkspaceState({ available: true, visible: false });
  assert.equal(timers.size, 0, 'other workspaces keep playing by default');
  engine.setMuteOnOtherWorkspaces(true);
  assert.equal(intervals.size, 0);
  assert.equal(engine.getState().suspendPending, true);
  assert.equal(ctx.state, 'running', 'fade the workspace gain before stopping Web Audio');
  engine.setMuted(true);
  assert.equal(timers.size, 1);
  fireNext();
  await Promise.resolve();
  assert.equal(ctx.state, 'suspended');
  assert.equal(engine.getState().needsGesture, false);
  assert.equal(timers.size, 0);
  engine.setWorkspaceState({ available: true, visible: true });
  assert.equal(ctx.state, 'suspended', 'workspace return respects manual mute');
  engine.setMuted(false);
  await Promise.resolve();
  assert.equal(ctx.state, 'running');
  assert.equal(intervals.size, 1);
  engine.setVolume(0);
  fireNext();
  await Promise.resolve();
  assert.equal(ctx.state, 'suspended');
  engine.setVolume(0.7);
  await Promise.resolve();
  assert.equal(ctx.state, 'running');
  engine.setWeather({});
  fireNext();
  await Promise.resolve();
  assert.equal(ctx.state, 'suspended');
  assert.equal(engine.getState().needsGesture, false);
  assert.equal(intervals.size, 0);
  assert.equal(timers.size, 0);
  engine.setWeather({ wind: 40 });
  await Promise.resolve();
  assert.equal(context(), ctx);
  assert.equal(ctx.state, 'running');
  assert.equal(intervals.size, 1);
});

test('in-flight suspend and resume follow the latest mute and weather state', async (t) => {
  const { engine, timers, intervals, fireNext, context } = audioHarness(t);
  engine.setWeather({ wind: 40 });
  const ctx = context();
  const suspend = Promise.withResolvers(), resume = Promise.withResolvers();
  let suspendCalls = 0, resumeCalls = 0;
  ctx.suspend = () => { suspendCalls++; return suspend.promise; };
  ctx.resume = () => { resumeCalls++; return resume.promise; };
  engine.setMuted(true);
  engine.setMuted(false);
  assert.equal(timers.size, 0, 'a brief mute never suspends the context');
  engine.setMuted(true);
  fireNext();
  engine.setMuted(false);
  engine.setWeather({ rain: 1 });
  assert.equal(suspendCalls, 1);
  ctx.state = 'suspended';
  suspend.resolve();
  await Promise.resolve();
  assert.equal(resumeCalls, 1);
  assert.equal(intervals.size, 0);
  engine.setWeather({});
  engine.setWeather({ wind: 25 });
  engine.setWeather({});
  assert.equal(resumeCalls, 1);
  ctx.state = 'running';
  resume.resolve();
  await Promise.resolve();
  assert.equal(intervals.size, 0);
  assert.equal(timers.size, 1, 'silence during resume still suspends after the ramp');
  delete ctx.suspend;
  fireNext();
  await Promise.resolve();
  assert.equal(ctx.state, 'suspended');
  assert.equal(timers.size, 0);
});

test('rejected resume can be retried and close ignores late promises and cancels all timers', async (t) => {
  const { engine, timers, intervals, fireNext, context } = audioHarness(t);
  engine.setWeather({ rain: 1 });
  const ctx = context();
  engine.setMuted(true);
  fireNext();
  await Promise.resolve();
  ctx.resume = () => Promise.reject(new Error('autoplay blocked'));
  engine.setMuted(false);
  await Promise.resolve();
  assert.equal(engine.getState().needsGesture, true);
  assert.equal(intervals.size, 0);
  delete ctx.resume;
  engine.setWeather({ wind: 40 });
  await Promise.resolve();
  assert.equal(ctx.state, 'running');
  const pending = Promise.withResolvers();
  ctx.suspend = () => pending.promise;
  ctx.close = () => { ctx.state = 'closed'; return Promise.reject(new Error('already closed')); };
  engine.setMuted(true);
  fireNext();
  engine.setMuted(false);
  engine.destroy();
  pending.reject(new Error('closed during suspension'));
  await Promise.resolve();
  engine.setWeather({ rain: 1 });
  assert.equal(engine.getState().contextState, 'closed');
  assert.equal(engine.getState().audible, false);
  assert.equal(ctx.listeners.get('statechange').length, 0);
  assert.equal(timers.size + intervals.size, 0);
});

test('muting storms cancels pending thunder and disposal releases active thunder cleanup timers', async (t) => {
  const { engine, timers, intervals, fireNext, context } = audioHarness(t);
  engine.setWeather({ rain: 1, lightning: 1 });
  assert.ok(engine.triggerThunder({}));
  engine.setMuted(true);
  assert.equal(engine.getState().pendingThunder, 0);
  assert.equal(engine.triggerThunder({}), false);
  fireNext();
  await Promise.resolve();
  assert.equal(context().state, 'suspended');
  engine.setMuted(false);
  await Promise.resolve();
  assert.ok(engine.triggerThunder({}));
  fireNext();
  assert.equal(timers.size, 1, 'active thunder has a fallback cleanup timer');
  assert.ok(engine.triggerThunder({}));
  assert.equal(timers.size, 2);
  engine.destroy();
  assert.equal(timers.size + intervals.size, 0);
  assert.equal(context().state, 'closed');
  assert.equal(context().sources.at(-1).onended, null);
});
