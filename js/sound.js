/*
 * Procedural Web Audio weather soundscape (Stages 5 & 7).
 *
 * Synthesizes seamless stereo rain, drizzle, downpour, hail, wind gusts,
 * snow hush/blizzard rush, and lightning-synchronized stereo thunder with
 * outdoor diffuse reverb. Audio reacts to the renderer's live weather state
 * (including hidden arrow-key previews) without muting on window blur.
 */
(function (root) {
  'use strict';

  var STORE_KEY = 'weatherapp.sound.v1';
  var DEFAULT_PREFS = Object.freeze({
    volume: 0.62,
    muted: false,
    muteOnOtherWorkspaces: false,
  });

  var MAX_ACTIVE_THUNDER = 3;
  var MOD_INTERVAL_MS = 250;
  // Allow the slowest mute ramp (80 ms time constant) to decay before
  // freezing the audio clock. A new demand cancels this one-shot timer.
  var SUSPEND_DELAY_MS = 800;

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function finite(value, fallback) {
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  }

  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function normalizePrefs(raw) {
    var src = raw && typeof raw === 'object' ? raw : {};
    var vol = finite(src.volume, DEFAULT_PREFS.volume);
    return {
      volume: clamp(vol, 0, 1),
      muted: typeof src.muted === 'boolean' ? src.muted : DEFAULT_PREFS.muted,
      muteOnOtherWorkspaces: typeof src.muteOnOtherWorkspaces === 'boolean'
        ? src.muteOnOtherWorkspaces
        : DEFAULT_PREFS.muteOnOtherWorkspaces,
    };
  }

  function perceptualGain(volume) {
    var v = clamp(finite(volume, 0), 0, 1);
    if (v <= 0) return 0;
    return Math.pow(v, 1.65);
  }

  function computeEffectiveGain(params) {
    var p = params || {};
    var muted = Boolean(p.muted);
    var muteOnOther = Boolean(p.muteOnOtherWorkspaces);
    var workspaceVisible = p.workspaceVisible;
    var userGain = muted ? 0 : perceptualGain(p.volume);
    var workspaceGain = (muteOnOther && workspaceVisible === false) ? 0 : 1;
    return {
      userGain: userGain,
      workspaceGain: workspaceGain,
      finalGain: userGain * workspaceGain,
      workspaceMuted: workspaceGain === 0,
    };
  }

  function computeAudioMix(state) {
    var s = state && typeof state === 'object' ? state : {};
    var rain = clamp(finite(s.rain, 0), 0, 1);
    var snow = clamp(finite(s.snow, 0), 0, 1);
    var blizzard = clamp(finite(s.blizzard, 0), 0, 1);
    var hail = clamp(finite(s.hail, 0), 0, 1);
    var lightning = clamp(finite(s.lightning, 0), 0, 1);
    var wind = clamp(finite(s.wind, 0), 0, 180);

    var effectiveWind = Math.max(wind, blizzard * 38);
    var windLevel = clamp((effectiveWind - 14) / 56, 0, 1);

    if (rain <= 0.001 && snow <= 0.001 && windLevel <= 0.001 && lightning <= 0.001) {
      return {
        active: false,
        rainWashGain: 0,
        rainBodyGain: 0,
        rainDropsGain: 0,
        rainWashLowpass: 3200,
        rainWashHighpass: 500,
        dropletRate: 0,
        hailRate: 0,
        windLowGain: 0,
        windWhistleGain: 0,
        windBaseFreq: 260,
        windGustDepth: 0,
        snowAirGain: 0,
        layers: [],
      };
    }

    var rainWashGain = 0;
    var rainBodyGain = 0;
    var rainDropsGain = 0;
    var rainWashLowpass = 3200;
    var rainWashHighpass = 500;
    var dropletRate = 0;
    var hailRate = 0;

    if (rain > 0.001) {
      rainWashGain = 0.07 + 0.34 * Math.pow(rain, 0.82);
      rainBodyGain = 0.24 * Math.pow(Math.max(0, rain - 0.15) / 0.85, 1.25);
      rainDropsGain = 0.07 + 0.28 * Math.pow(rain, 0.72);
      rainWashLowpass = 2800 + 3400 * Math.pow(rain, 0.8);
      rainWashHighpass = 620 - 480 * Math.pow(rain, 0.7);
      dropletRate = 1.5 + 15 * Math.pow(rain, 1.1);
      hailRate = hail > 0.001 ? 4 + 16 * hail : 0;
    }

    var windLowGain = 0;
    var windWhistleGain = 0;
    var windBaseFreq = 260;
    var windGustDepth = 0;

    if (windLevel > 0.001) {
      windLowGain = 0.34 * Math.pow(windLevel, 1.15);
      windWhistleGain = 0.15 * Math.pow(Math.max(0, windLevel - 0.12) / 0.88, 1.4);
      windBaseFreq = 240 + 360 * windLevel;
      windGustDepth = 0.25 + 0.45 * windLevel;
    }

    var snowAirGain = 0;
    if (snow > 0.001 || blizzard > 0.001) {
      snowAirGain = (snow > 0.35 ? 0.025 * snow : 0) + 0.11 * blizzard;
    }

    var layers = [];
    if (rain > 0.001) layers.push('Rain');
    if (windLevel > 0.001) layers.push('Wind');
    if (lightning > 0.001) layers.push('Thunder');
    if (snow > 0.001) layers.push('Snow');

    return {
      active: true,
      rainWashGain: rainWashGain,
      rainBodyGain: rainBodyGain,
      rainDropsGain: rainDropsGain,
      rainWashLowpass: rainWashLowpass,
      rainWashHighpass: rainWashHighpass,
      dropletRate: dropletRate,
      hailRate: hailRate,
      windLowGain: windLowGain,
      windWhistleGain: windWhistleGain,
      windBaseFreq: windBaseFreq,
      windGustDepth: windGustDepth,
      snowAirGain: snowAirGain,
      layers: layers,
    };
  }

  function computeThunderParams(event, random) {
    var ev = event && typeof event === 'object' ? event : {};
    var r = typeof random === 'function' ? random : Math.random;
    var lateral = Boolean(ev.lateral);
    var x = finite(ev.x, 0.5);
    var x0 = finite(ev.x0, x);
    var x1 = finite(ev.x1, x);
    var strength = clamp(finite(ev.strength, 1), 0.2, 1.2);
    var branches = clamp(finite(ev.branches, 1), 1, 8);

    var delay = lateral ? 0.55 + r() * 0.62 : 0.22 + r() * 0.38;
    var proximity = clamp(1 - (delay - 0.18) / 1.15, 0.38, 1.0);
    var panStart = clamp((x0 - 0.5) * 1.4, -0.75, 0.75);
    var panEnd = lateral
      ? clamp((x1 - 0.5) * 1.4, -0.75, 0.75)
      : clamp(panStart + (r() - 0.5) * 0.28, -0.75, 0.75);
    var duration = clamp(4.2 + r() * 2.4 + (lateral ? 0.6 : 0), 4.2, 7.2);
    var intensity = clamp(0.65 + proximity * 0.22 + Math.min(branches - 1, 4) * 0.025 + (strength - 0.8) * 0.15, 0.65, 1.0);

    return {
      delay: delay,
      proximity: proximity,
      panStart: panStart,
      panEnd: panEnd,
      duration: duration,
      intensity: intensity,
      lateral: lateral,
    };
  }

  function removeDCAndNormalize(left, right, targetPeak) {
    var n = left.length;
    if (!n) return;
    var sumL = 0;
    var sumR = 0;
    for (var i = 0; i < n; i++) {
      sumL += left[i];
      sumR += right[i];
    }
    var meanL = sumL / n;
    var meanR = sumR / n;
    var peak = 0;
    for (var j = 0; j < n; j++) {
      left[j] -= meanL;
      right[j] -= meanR;
      var aL = Math.abs(left[j]);
      var aR = Math.abs(right[j]);
      if (aL > peak) peak = aL;
      if (aR > peak) peak = aR;
    }
    if (peak > 0) {
      var scale = targetPeak / peak;
      for (var k = 0; k < n; k++) {
        left[k] *= scale;
        right[k] *= scale;
      }
    }
  }

  function applyEqualPowerCrossfade(raw, length, fade) {
    var out = new Float32Array(length);
    for (var i = 0; i < length; i++) {
      out[i] = raw[i];
    }
    for (var j = 0; j < fade; j++) {
      var t = j / fade;
      var wHead = Math.sin(t * Math.PI * 0.5);
      var wTail = Math.cos(t * Math.PI * 0.5);
      out[j] = out[j] * wHead + raw[length + j] * wTail;
    }
    return out;
  }

  function fillPinkChannel(total, rand) {
    var out = new Float32Array(total);
    var b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (var i = 0; i < total; i++) {
      var white = rand() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      out[i] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362;
      b6 = white * 0.115926;
    }
    return out;
  }

  function fillBrownChannel(total, rand) {
    var out = new Float32Array(total);
    var state = 0;
    var b0 = 0, b1 = 0, b2 = 0;
    for (var i = 0; i < total; i++) {
      var white = rand() * 2 - 1;
      state = 0.985 * state + white * 0.14;
      b0 = 0.997 * b0 + white * 0.05;
      b1 = 0.980 * b1 + white * 0.12;
      b2 = 0.890 * b2 + white * 0.25;
      var pink = (b0 + b1 + b2) * 0.22;
      out[i] = state * 0.82 + pink * 0.18;
    }
    return out;
  }

  function fillPatterChannel(length, sampleRate, seconds, rand) {
    var out = new Float32Array(length);
    var grainCount = Math.max(12, Math.round(seconds * 190));
    for (var g = 0; g < grainCount; g++) {
      var start = Math.floor(rand() * length);
      var amp = Math.pow(rand(), 1.9);
      var freq = 1100 + rand() * 5100;
      var decaySec = 0.003 + rand() * 0.013;
      var grainLen = Math.min(length, Math.max(16, Math.round(decaySec * 4.5 * sampleRate)));
      var omega = (2 * Math.PI * freq) / sampleRate;
      var decayRate = 1 / (decaySec * sampleRate);
      var clickAmp = (0.35 + rand() * 0.45) * amp;

      for (var i = 0; i < grainLen; i++) {
        var idx = (start + i) % length;
        var env = Math.exp(-i * decayRate);
        var ping = Math.sin(i * omega) * env;
        var click = i < 6 ? (rand() * 2 - 1) * (1 - i / 6) * clickAmp : 0;
        out[idx] += (ping * 0.72 + click * 0.28) * amp;
      }
    }
    return out;
  }

  function generateSeamlessNoiseBuffer(sampleRate, seconds, kind, seed) {
    var sr = Math.max(8000, finite(sampleRate, 44100));
    var sec = Math.max(0.25, finite(seconds, 4));
    var length = Math.round(sr * sec);
    var fade = Math.min(sr, Math.floor(length / 4));
    var baseSeed = (seed == null ? 101 : seed) >>> 0;
    var randL = mulberry32(baseSeed ^ 0x9e3779b9);
    var randR = mulberry32(baseSeed ^ 0x85ebca6b);

    var left;
    var right;
    if (kind === 'patter') {
      // Independent grain streams per ear yield wide, seamless stereo patter.
      left = fillPatterChannel(length, sr, sec, randL);
      right = fillPatterChannel(length, sr, sec, randR);
      removeDCAndNormalize(left, right, 0.54);
    } else if (kind === 'brown') {
      left = applyEqualPowerCrossfade(fillBrownChannel(length + fade, randL), length, fade);
      right = applyEqualPowerCrossfade(fillBrownChannel(length + fade, randR), length, fade);
      removeDCAndNormalize(left, right, 0.5);
    } else {
      left = applyEqualPowerCrossfade(fillPinkChannel(length + fade, randL), length, fade);
      right = applyEqualPowerCrossfade(fillPinkChannel(length + fade, randR), length, fade);
      removeDCAndNormalize(left, right, 0.5);
    }

    return { left: left, right: right };
  }

  function generateThunderIR(sampleRate, seconds, seed) {
    var sr = Math.max(8000, finite(sampleRate, 44100));
    var sec = Math.max(0.5, finite(seconds, 3.0));
    var length = Math.round(sr * sec);
    var baseSeed = (seed == null ? 701 : seed) >>> 0;
    var randL = mulberry32(baseSeed ^ 0x27d4eb2d);
    var randR = mulberry32(baseSeed ^ 0x165667b1);
    var left = new Float32Array(length);
    var right = new Float32Array(length);

    var lpL = 0;
    var lpR = 0;
    var scatterSamples = Math.round(0.22 * sr);
    for (var i = 0; i < length; i++) {
      var t = i / length;
      var attack = i < 96 ? i / 96 : 1;
      var earlyBoost = i < scatterSamples ? 1 + 0.65 * (1 - i / scatterSamples) : 1;
      var env = attack * earlyBoost * Math.exp(-t * 3.8);
      // Progressive low-pass simulates high-frequency air absorption over distance.
      var alpha = clamp(0.62 - t * 0.56, 0.04, 0.62);
      var wL = (randL() * 2 - 1) * env;
      var wR = (randR() * 2 - 1) * env;
      lpL += alpha * (wL - lpL);
      lpR += alpha * (wR - lpR);
      left[i] = lpL;
      right[i] = lpR;
    }

    var sumL = 0;
    var sumR = 0;
    for (var j = 0; j < length; j++) {
      sumL += left[j];
      sumR += right[j];
    }
    var meanL = sumL / length;
    var meanR = sumR / length;
    var sq = 0;
    for (var k = 0; k < length; k++) {
      left[k] -= meanL;
      right[k] -= meanR;
      sq += (left[k] * left[k] + right[k] * right[k]) * 0.5;
    }
    var rms = Math.sqrt(sq / length) || 1;
    var gain = 0.048 / rms;
    for (var m = 0; m < length; m++) {
      left[m] = clamp(left[m] * gain, -0.85, 0.85);
      right[m] = clamp(right[m] * gain, -0.85, 0.85);
    }

    return { left: left, right: right };
  }

  function makeTanhCurve(amount) {
    var samples = 512;
    var curve = new Float32Array(samples);
    for (var i = 0; i < samples; i++) {
      var x = (i * 2) / (samples - 1) - 1;
      curve[i] = Math.tanh(x * amount);
    }
    return curve;
  }

  function createStorageAdapter(override) {
    if (override && typeof override.get === 'function' && typeof override.set === 'function') {
      return override;
    }
    if (root && root.appStore) {
      return {
        get: function (k) { return root.appStore.get(k); },
        set: function (k, v) { root.appStore.set(k, v); },
      };
    }
    return {
      get: function (k) {
        try {
          if (typeof localStorage === 'undefined') return null;
          var raw = localStorage.getItem(k);
          return raw ? JSON.parse(raw) : null;
        } catch (err) {
          return null;
        }
      },
      set: function (k, v) {
        try {
          if (typeof localStorage === 'undefined') return;
          if (v === null || v === undefined) localStorage.removeItem(k);
          else localStorage.setItem(k, JSON.stringify(v));
        } catch (err) {
          // Ignore storage quota or sandbox errors.
        }
      },
    };
  }

  function resolveAudioContextCtor(override) {
    if (override) return override;
    if (root && typeof root.AudioContext === 'function') return root.AudioContext;
    if (root && typeof root.webkitAudioContext === 'function') return root.webkitAudioContext;
    return null;
  }

  function fillAudioBuffer(ctx, stereo) {
    var buffer = ctx.createBuffer(2, stereo.left.length, ctx.sampleRate);
    buffer.copyToChannel(stereo.left, 0);
    buffer.copyToChannel(stereo.right, 1);
    return buffer;
  }

  function setParam(param, value, now, tau) {
    if (!param) return;
    if (typeof param.setTargetAtTime === 'function') {
      param.setTargetAtTime(value, now, tau);
    } else {
      param.value = value;
    }
  }

  function safeDisconnect(node) {
    if (!node || typeof node.disconnect !== 'function') return;
    try { node.disconnect(); } catch (err) { /* already disconnected */ }
  }

  function createSoundEngine(options) {
    var opts = options || {};
    var storage = createStorageAdapter(opts.store);
    var AudioCtxCtor = resolveAudioContextCtor(opts.AudioContext);
    var random = typeof opts.random === 'function' ? opts.random : Math.random;
    var setTimeoutFn = opts.setTimeout || setTimeout;
    var clearTimeoutFn = opts.clearTimeout || clearTimeout;
    var setIntervalFn = opts.setInterval || setInterval;
    var clearIntervalFn = opts.clearInterval || clearInterval;

    var prefs = normalizePrefs(storage.get(STORE_KEY));
    var workspace = {
      available: false,
      visible: true,
      workspaceId: null,
      workspaceName: null,
    };
    var mix = computeAudioMix({});

    var ctx = null;
    var graph = null;
    var buffers = null;
    var modTimer = null;
    var suspendTimer = null;
    var transition = null;
    var modPhase = 0;
    var destroyed = false;
    var unavailable = !AudioCtxCtor;
    var gestureAttached = false;
    var listeners = new Set();
    var pendingThunderTimers = new Set();
    var activeThunder = new Set();

    function persistPrefs() {
      storage.set(STORE_KEY, {
        volume: prefs.volume,
        muted: prefs.muted,
        muteOnOtherWorkspaces: prefs.muteOnOtherWorkspaces,
      });
    }

    function effective() {
      return computeEffectiveGain({
        volume: prefs.volume,
        muted: prefs.muted,
        muteOnOtherWorkspaces: prefs.muteOnOtherWorkspaces,
        workspaceVisible: workspace.visible,
      });
    }

    function wantsAudio() {
      return !destroyed && !unavailable && effective().finalGain > 0.0001 &&
        (mix.active || pendingThunderTimers.size > 0);
    }

    function getState() {
      var eff = effective();
      var needsGesture = Boolean(ctx && ctx.state === 'suspended' && wantsAudio());
      return {
        prefs: { ...prefs },
        volume: prefs.volume,
        muted: prefs.muted,
        muteOnOtherWorkspaces: prefs.muteOnOtherWorkspaces,
        workspace: { ...workspace },
        workspaceMuted: eff.workspaceMuted,
        userGain: eff.userGain,
        workspaceGain: eff.workspaceGain,
        finalGain: eff.finalGain,
        audible: Boolean(ctx && ctx.state === 'running' && wantsAudio()),
        activeLayers: mix.layers.slice(),
        mix: { ...mix, layers: mix.layers.slice() },
        needsGesture: needsGesture,
        contextState: ctx ? ctx.state : (destroyed ? 'closed' : unavailable ? 'unavailable' : 'idle'),
        suspendPending: suspendTimer !== null || transition?.method === 'suspend',
        pendingThunder: pendingThunderTimers.size,
        available: !unavailable,
      };
    }

    function emit() {
      var snapshot = getState();
      listeners.forEach(function (fn) {
        try { fn(snapshot); } catch (err) { /* keep other listeners working */ }
      });
    }

    function detachGestureListener() {
      if (!gestureAttached || !root || typeof root.removeEventListener !== 'function') return;
      gestureAttached = false;
      root.removeEventListener('pointerdown', onUserGesture, true);
      root.removeEventListener('keydown', onUserGesture, true);
    }

    function onUserGesture() {
      if (!ctx || ctx.state !== 'suspended' || !wantsAudio()) {
        detachGestureListener();
        return;
      }
      // Browsers can leave the first resume promise pending until a gesture.
      if (transition?.method !== 'suspend') changeContext('resume');
    }

    function attachGestureListener() {
      if (gestureAttached || !root || typeof root.addEventListener !== 'function') return;
      gestureAttached = true;
      root.addEventListener('pointerdown', onUserGesture, { capture: true, passive: true });
      root.addEventListener('keydown', onUserGesture, { capture: true, passive: true });
    }

    function buildGraph() {
      var weatherBus = ctx.createGain();
      weatherBus.gain.value = 1;

      var compressor = ctx.createDynamicsCompressor();
      if (compressor.threshold) compressor.threshold.value = -8;
      if (compressor.knee) compressor.knee.value = 12;
      if (compressor.ratio) compressor.ratio.value = 4;
      if (compressor.attack) compressor.attack.value = 0.005;
      if (compressor.release) compressor.release.value = 0.22;

      var userGainNode = ctx.createGain();
      var workspaceGainNode = ctx.createGain();
      var eff = effective();
      userGainNode.gain.value = eff.userGain;
      workspaceGainNode.gain.value = eff.workspaceGain;

      weatherBus.connect(compressor);
      compressor.connect(userGainNode);
      userGainNode.connect(workspaceGainNode);
      workspaceGainNode.connect(ctx.destination);

      function makeLoop(buffer) {
        var src = ctx.createBufferSource();
        src.buffer = buffer;
        src.loop = true;
        src.start(0);
        return src;
      }

      // Rain wash (pink noise -> HP -> LP -> gain)
      var rainWashSrc = makeLoop(buffers.pink);
      var rainWashHP = ctx.createBiquadFilter();
      rainWashHP.type = 'highpass';
      rainWashHP.frequency.value = mix.rainWashHighpass || 500;
      var rainWashLP = ctx.createBiquadFilter();
      rainWashLP.type = 'lowpass';
      rainWashLP.frequency.value = mix.rainWashLowpass || 3200;
      var rainWashGain = ctx.createGain();
      rainWashGain.gain.value = 0;
      rainWashSrc.connect(rainWashHP);
      rainWashHP.connect(rainWashLP);
      rainWashLP.connect(rainWashGain);
      rainWashGain.connect(weatherBus);

      // Rain body (brown noise -> LP 480Hz -> gain)
      var rainBodySrc = makeLoop(buffers.brown);
      var rainBodyLP = ctx.createBiquadFilter();
      rainBodyLP.type = 'lowpass';
      rainBodyLP.frequency.value = 480;
      var rainBodyGain = ctx.createGain();
      rainBodyGain.gain.value = 0;
      rainBodySrc.connect(rainBodyLP);
      rainBodyLP.connect(rainBodyGain);
      rainBodyGain.connect(weatherBus);

      // Rain patter (droplet grain buffer -> HP 750Hz -> LP 6800Hz -> gain)
      var rainPatterSrc = makeLoop(buffers.patter);
      var rainPatterHP = ctx.createBiquadFilter();
      rainPatterHP.type = 'highpass';
      rainPatterHP.frequency.value = 750;
      var rainPatterLP = ctx.createBiquadFilter();
      rainPatterLP.type = 'lowpass';
      rainPatterLP.frequency.value = 6800;
      var rainDropsGain = ctx.createGain();
      rainDropsGain.gain.value = 0;
      rainPatterSrc.connect(rainPatterHP);
      rainPatterHP.connect(rainPatterLP);
      rainPatterLP.connect(rainDropsGain);
      rainDropsGain.connect(weatherBus);

      // Wind low rumble + stereo sweeping whistle bands
      var windSrc = makeLoop(buffers.brown);
      var windLowLP = ctx.createBiquadFilter();
      windLowLP.type = 'lowpass';
      windLowLP.frequency.value = 175;
      var windLowGain = ctx.createGain();
      windLowGain.gain.value = 0;
      windSrc.connect(windLowLP);
      windLowLP.connect(windLowGain);
      windLowGain.connect(weatherBus);

      var windWhistleL = ctx.createBiquadFilter();
      windWhistleL.type = 'bandpass';
      windWhistleL.frequency.value = 260;
      if (windWhistleL.Q) windWhistleL.Q.value = 3.1;
      var windWhistleR = ctx.createBiquadFilter();
      windWhistleR.type = 'bandpass';
      windWhistleR.frequency.value = 310;
      if (windWhistleR.Q) windWhistleR.Q.value = 3.3;

      var panL = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
      var panR = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
      if (panL) panL.pan.value = -0.55;
      if (panR) panR.pan.value = 0.55;

      var windWhistleGain = ctx.createGain();
      windWhistleGain.gain.value = 0;
      windSrc.connect(windWhistleL);
      windSrc.connect(windWhistleR);
      if (panL && panR) {
        windWhistleL.connect(panL);
        panL.connect(windWhistleGain);
        windWhistleR.connect(panR);
        panR.connect(windWhistleGain);
      } else {
        windWhistleL.connect(windWhistleGain);
        windWhistleR.connect(windWhistleGain);
      }
      windWhistleGain.connect(weatherBus);

      // Snow air hush / blizzard rush (shared pink noise -> BP 1400Hz -> gain)
      var snowSrc = makeLoop(buffers.pink);
      var snowBP = ctx.createBiquadFilter();
      snowBP.type = 'bandpass';
      snowBP.frequency.value = 1400;
      if (snowBP.Q) snowBP.Q.value = 0.8;
      var snowAirGain = ctx.createGain();
      snowAirGain.gain.value = 0;
      snowSrc.connect(snowBP);
      snowBP.connect(snowAirGain);
      snowAirGain.connect(weatherBus);

      // Thunder bus -> dry (0.78) + outdoor atmospheric convolver (0.55)
      var thunderBus = ctx.createGain();
      thunderBus.gain.value = 1;
      var thunderDry = ctx.createGain();
      thunderDry.gain.value = 0.78;
      var thunderWet = ctx.createGain();
      thunderWet.gain.value = 0.55;
      thunderBus.connect(thunderDry);
      thunderDry.connect(weatherBus);

      var convolver = ctx.createConvolver ? ctx.createConvolver() : null;
      if (convolver) {
        convolver.normalize = false;
        convolver.buffer = buffers.thunderIR;
        thunderBus.connect(convolver);
        convolver.connect(thunderWet);
        thunderWet.connect(weatherBus);
      }

      return {
        weatherBus: weatherBus,
        compressor: compressor,
        userGainNode: userGainNode,
        workspaceGainNode: workspaceGainNode,
        rainWashSrc: rainWashSrc,
        rainWashHP: rainWashHP,
        rainWashLP: rainWashLP,
        rainWashGain: rainWashGain,
        rainBodySrc: rainBodySrc,
        rainBodyLP: rainBodyLP,
        rainBodyGain: rainBodyGain,
        rainPatterSrc: rainPatterSrc,
        rainPatterHP: rainPatterHP,
        rainPatterLP: rainPatterLP,
        rainDropsGain: rainDropsGain,
        windSrc: windSrc,
        windLowLP: windLowLP,
        windLowGain: windLowGain,
        windWhistleL: windWhistleL,
        windWhistleR: windWhistleR,
        windWhistleGain: windWhistleGain,
        snowSrc: snowSrc,
        snowBP: snowBP,
        snowAirGain: snowAirGain,
        thunderBus: thunderBus,
        thunderDry: thunderDry,
        thunderWet: thunderWet,
        convolver: convolver,
        panL: panL,
        panR: panR,
        thunderCurve: makeTanhCurve(2.2),
      };
    }

    function ensureContext() {
      if (destroyed || unavailable) return false;
      if (ctx) return true;
      try {
        ctx = new AudioCtxCtor();
        var sr = ctx.sampleRate || 44100;
        var seedBase = 0x51a7c3;
        buffers = {
          pink: fillAudioBuffer(ctx, generateSeamlessNoiseBuffer(sr, 4.5, 'pink', seedBase + 1)),
          brown: fillAudioBuffer(ctx, generateSeamlessNoiseBuffer(sr, 5.5, 'brown', seedBase + 2)),
          patter: fillAudioBuffer(ctx, generateSeamlessNoiseBuffer(sr, 4.0, 'patter', seedBase + 3)),
          thunderIR: fillAudioBuffer(ctx, generateThunderIR(sr, 3.0, 701)),
        };
        graph = buildGraph();
        ctx.addEventListener?.('statechange', onContextStateChange);
        return true;
      } catch (err) {
        unavailable = true;
        closeContext();
        graph = null;
        buffers = null;
        return false;
      }
    }

    function closeContext() {
      if (!ctx) return;
      ctx.removeEventListener?.('statechange', onContextStateChange);
      if (ctx.state !== 'closed' && typeof ctx.close === 'function') {
        try { Promise.resolve(ctx.close()).catch(function () {}); } catch (err) { /* already closed */ }
      }
      ctx = null;
    }

    function cancelSuspend() {
      if (suspendTimer !== null) clearTimeoutFn(suspendTimer);
      suspendTimer = null;
    }

    function changeContext(method) {
      var request = { method: method };
      transition = request;
      function settled() {
        if (destroyed || transition !== request) return;
        transition = null;
        // Re-read demand after each asynchronous operation. An opposite
        // request may have arrived in flight. Never spin on a rejected call.
        syncContext(method);
        emit();
      }
      try { Promise.resolve(ctx[method]()).then(settled, settled); }
      catch (err) { settled(); }
    }

    function syncContext(lastAttempt) {
      if (destroyed || !ctx) return;
      if (ctx.state === 'closed') { destroy(); return; }
      var wanted = wantsAudio();
      if (wanted || ctx.state !== 'running') cancelSuspend();
      if (wanted && ctx.state === 'suspended') {
        attachGestureListener();
        if (!transition && lastAttempt !== 'resume') changeContext('resume');
      } else {
        detachGestureListener();
      }
      if (!wanted && ctx.state === 'running' && !transition && lastAttempt !== 'suspend' &&
          suspendTimer === null && typeof ctx.suspend === 'function') {
        suspendTimer = setTimeoutFn(function () {
          suspendTimer = null;
          if (!ctx || ctx.state !== 'running' || wantsAudio()) return;
          activeThunder.forEach(function (cleanup) { cleanup(); });
          changeContext('suspend');
        }, SUSPEND_DELAY_MS);
      }
      syncModTimer();
    }

    function onContextStateChange() {
      if (destroyed) return;
      syncContext();
      emit();
    }

    function syncAudio() {
      if (!mix.layers.includes('Thunder') || effective().finalGain <= 0.0001) clearPendingThunder();
      if (wantsAudio()) ensureContext();
      if (ctx && ctx.state !== 'closed') applyMixAndGains();
      syncContext();
      emit();
    }

    function applyMixAndGains() {
      if (!ctx || !graph) return;
      var now = ctx.currentTime || 0;
      var eff = effective();

      // Also fade any remaining thunder tail when the last layer disappears.
      setParam(graph.weatherBus.gain, mix.active ? 1 : 0, now, 0.08);
      setParam(graph.userGainNode.gain, eff.userGain, now, 0.045);
      setParam(graph.workspaceGainNode.gain, eff.workspaceGain, now, 0.08);

      setParam(graph.rainWashGain.gain, mix.rainWashGain, now, 0.25);
      setParam(graph.rainBodyGain.gain, mix.rainBodyGain, now, 0.25);
      setParam(graph.rainDropsGain.gain, mix.rainDropsGain, now, 0.22);
      setParam(graph.rainWashLP.frequency, mix.rainWashLowpass, now, 0.3);
      setParam(graph.rainWashHP.frequency, mix.rainWashHighpass, now, 0.3);

      setParam(graph.windLowGain.gain, mix.windLowGain, now, 0.35);
      setParam(graph.windWhistleGain.gain, mix.windWhistleGain, now, 0.35);
      setParam(graph.snowAirGain.gain, mix.snowAirGain, now, 0.35);
    }

    function scheduleDroplet(offsetSec, isHail) {
      if (!ctx || !graph || !ctx.createOscillator) return;
      var t0 = (ctx.currentTime || 0) + offsetSec;
      var dur = isHail ? 0.018 + random() * 0.022 : 0.026 + random() * 0.04;
      var startFreq = isHail ? 2400 + random() * 2600 : 880 + random() * 1950;
      var endFreq = isHail ? Math.max(400, startFreq * 0.52) : Math.max(220, startFreq * (0.48 + random() * 0.2));
      var peak = isHail ? 0.06 + random() * 0.06 : 0.032 + random() * 0.038;

      var osc = ctx.createOscillator();
      osc.type = isHail ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(startFreq, t0);
      if (typeof osc.frequency.exponentialRampToValueAtTime === 'function') {
        osc.frequency.exponentialRampToValueAtTime(endFreq, t0 + dur);
      }

      var gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, t0);
      if (typeof gain.gain.linearRampToValueAtTime === 'function') {
        gain.gain.linearRampToValueAtTime(peak, t0 + 0.0025);
      } else {
        gain.gain.value = peak;
      }
      setParam(gain.gain, 0, t0 + 0.004, dur * 0.28);

      var panner = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
      if (panner) {
        panner.pan.value = (random() * 2 - 1) * 0.82;
        osc.connect(gain);
        gain.connect(panner);
        panner.connect(graph.weatherBus);
      } else {
        osc.connect(gain);
        gain.connect(graph.weatherBus);
      }

      osc.onended = function () {
        safeDisconnect(osc);
        safeDisconnect(gain);
        safeDisconnect(panner);
      };
      osc.start(t0);
      osc.stop(t0 + dur + 0.03);
    }

    function modulationTick() {
      if (destroyed || !ctx || !graph) return;
      var eff = effective();
      if (ctx.state !== 'running' || !mix.active || eff.finalGain <= 0.0001) {
        stopModTimer();
        return;
      }

      var now = ctx.currentTime || 0;
      modPhase += MOD_INTERVAL_MS / 1000;

      // Incommensurate wave blend keeps gusts organic and never obviously looped.
      var gust = (
        Math.sin(modPhase * 0.37) * 0.5 +
        Math.sin(modPhase * 0.83 + 1.4) * 0.32 +
        Math.sin(modPhase * 1.41 + 3.1) * 0.18
      );
      var gustFactor = 1 + gust * mix.windGustDepth * 0.48;

      if (mix.windLowGain > 0) {
        setParam(graph.windLowGain.gain, mix.windLowGain * clamp(gustFactor, 0.45, 1.55), now, 0.18);
      }
      if (mix.windWhistleGain > 0) {
        setParam(graph.windWhistleGain.gain, mix.windWhistleGain * clamp(gustFactor * 1.04, 0.35, 1.65), now, 0.18);
        var sweepL = mix.windBaseFreq * (0.9 + 0.22 * Math.sin(modPhase * 0.52));
        var sweepR = mix.windBaseFreq * (1.12 + 0.24 * Math.sin(modPhase * 0.41 + 2.0));
        setParam(graph.windWhistleL.frequency, sweepL, now, 0.22);
        setParam(graph.windWhistleR.frequency, sweepR, now, 0.22);
      }
      if (mix.rainWashGain > 0) {
        var breath = 1 + 0.08 * Math.sin(modPhase * 0.29 + 0.7);
        setParam(graph.rainWashLP.frequency, mix.rainWashLowpass * breath, now, 0.25);

        var expectedDrops = mix.dropletRate * (MOD_INTERVAL_MS / 1000);
        var dropCount = Math.min(4, Math.floor(expectedDrops) + (random() < (expectedDrops % 1) ? 1 : 0));
        for (var i = 0; i < dropCount; i++) {
          scheduleDroplet(random() * (MOD_INTERVAL_MS / 1000), false);
        }
        if (mix.hailRate > 0) {
          var expectedHail = mix.hailRate * (MOD_INTERVAL_MS / 1000);
          var hailCount = Math.min(3, Math.floor(expectedHail) + (random() < (expectedHail % 1) ? 1 : 0));
          for (var j = 0; j < hailCount; j++) {
            scheduleDroplet(random() * (MOD_INTERVAL_MS / 1000), true);
          }
        }
      }
    }

    function stopModTimer() {
      if (modTimer !== null) {
        clearIntervalFn(modTimer);
        modTimer = null;
      }
    }

    function syncModTimer() {
      var eff = effective();
      var shouldRun = !destroyed && ctx?.state === 'running' && graph && mix.active && eff.finalGain > 0.0001;
      if (shouldRun && modTimer === null) {
        modTimer = setIntervalFn(modulationTick, MOD_INTERVAL_MS);
      } else if (!shouldRun && modTimer !== null) {
        stopModTimer();
      }
    }

    function clearPendingThunder() {
      pendingThunderTimers.forEach(function (timer) {
        clearTimeoutFn(timer);
      });
      pendingThunderTimers.clear();
    }

    function playThunderNow(params) {
      if (destroyed || ctx?.state !== 'running' || !graph || activeThunder.size >= MAX_ACTIVE_THUNDER) return;
      var eff = effective();
      if (eff.finalGain <= 0.0001) return;

      var now = ctx.currentTime || 0;
      var dur = params.duration;
      var outNodes = [];

      var panner = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
      var bus = ctx.createGain();
      bus.gain.value = params.intensity;
      if (panner) {
        panner.pan.setValueAtTime(params.panStart, now);
        if (typeof panner.pan.linearRampToValueAtTime === 'function') {
          panner.pan.linearRampToValueAtTime(params.panEnd, now + dur * 0.72);
        }
        bus.connect(panner);
        panner.connect(graph.thunderBus);
        outNodes.push(panner);
      } else {
        bus.connect(graph.thunderBus);
      }
      outNodes.push(bus);

      var cleanupTimer = null;
      function cleanup() {
        if (!activeThunder.delete(cleanup)) return;
        if (rumble) rumble.onended = null;
        if (cleanupTimer !== null) {
          clearTimeoutFn(cleanupTimer);
          cleanupTimer = null;
        }
        outNodes.forEach(safeDisconnect);
      }
      activeThunder.add(cleanup);
      cleanupTimer = setTimeoutFn(cleanup, Math.ceil((dur + 0.6) * 1000));

      // 1. Sub shockwave punch for close strikes
      if (params.proximity > 0.45 && ctx.createOscillator) {
        var subOsc = ctx.createOscillator();
        subOsc.type = 'sine';
        subOsc.frequency.setValueAtTime(92, now);
        if (typeof subOsc.frequency.exponentialRampToValueAtTime === 'function') {
          subOsc.frequency.exponentialRampToValueAtTime(32, now + 0.52);
        }
        var subGain = ctx.createGain();
        var subAmp = 0.36 * params.proximity;
        subGain.gain.setValueAtTime(0.0001, now);
        if (typeof subGain.gain.linearRampToValueAtTime === 'function') {
          subGain.gain.linearRampToValueAtTime(subAmp, now + 0.025);
        } else {
          subGain.gain.value = subAmp;
        }
        setParam(subGain.gain, 0, now + 0.09, 0.22);
        subOsc.connect(subGain);
        subGain.connect(bus);
        subOsc.start(now);
        subOsc.stop(now + 1.05);
        outNodes.push(subOsc, subGain);
      }

      // 2. Staggered crack/rip bursts
      var crackOffsets = params.lateral ? [0, 0.14, 0.29] : [0, 0.12, 0.25];
      crackOffsets.forEach(function (offset, idx) {
        var src = ctx.createBufferSource();
        src.buffer = buffers.pink;
        src.loop = true;
        var bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = 750 + random() * 1100;
        if (bp.Q) bp.Q.value = 0.9 + idx * 0.25;
        var shaper = ctx.createWaveShaper ? ctx.createWaveShaper() : null;
        if (shaper) shaper.curve = graph.thunderCurve;
        var cg = ctx.createGain();
        var cStart = now + offset;
        var cPeak = (0.58 - idx * 0.12) * params.proximity;
        cg.gain.setValueAtTime(0.0001, cStart);
        if (typeof cg.gain.linearRampToValueAtTime === 'function') {
          cg.gain.linearRampToValueAtTime(cPeak, cStart + 0.012);
        } else {
          cg.gain.value = cPeak;
        }
        setParam(cg.gain, 0, cStart + 0.035, 0.09 + idx * 0.03);
        src.connect(bp);
        if (shaper) {
          bp.connect(shaper);
          shaper.connect(cg);
          outNodes.push(shaper);
        } else {
          bp.connect(cg);
        }
        cg.connect(bus);
        var bufDur = (buffers.pink && buffers.pink.duration) || 4;
        src.start(cStart, random() * Math.max(0.1, bufDur - 0.5));
        src.stop(cStart + 0.55);
        outNodes.push(src, bp, cg);
      });

      // 3. Multi-surge rolling rumble tail
      var rumble = ctx.createBufferSource();
      rumble.buffer = buffers.brown;
      rumble.loop = true;
      var lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(460, now);
      if (typeof lp.frequency.exponentialRampToValueAtTime === 'function') {
        lp.frequency.exponentialRampToValueAtTime(95, now + dur);
      }
      var rg = ctx.createGain();
      rg.gain.setValueAtTime(0.0001, now);
      var surgeCount = 4 + (random() < 0.5 ? 1 : 0);
      var cursor = now + 0.08;
      for (var s = 0; s < surgeCount; s++) {
        var frac = s / surgeCount;
        var target = (0.78 - frac * 0.42) * (0.72 + random() * 0.35);
        if (typeof rg.gain.linearRampToValueAtTime === 'function') {
          rg.gain.linearRampToValueAtTime(target, cursor);
        } else {
          rg.gain.value = target;
        }
        cursor += (dur * 0.68) / surgeCount;
        if (s < surgeCount - 1 && typeof rg.gain.linearRampToValueAtTime === 'function') {
          rg.gain.linearRampToValueAtTime(target * (0.42 + random() * 0.2), cursor - 0.12);
        }
      }
      setParam(rg.gain, 0, now + dur * 0.68, dur * 0.11);

      rumble.connect(lp);
      lp.connect(rg);
      rg.connect(bus);
      rumble.onended = cleanup;
      var brownDur = (buffers.brown && buffers.brown.duration) || 4;
      rumble.start(now, random() * Math.max(0.1, brownDur - 1));
      rumble.stop(now + dur + 0.25);
      outNodes.push(rumble, lp, rg);
    }

    function setWeather(state) {
      if (destroyed) return;
      mix = computeAudioMix(state);
      syncAudio();
    }

    function triggerThunder(event) {
      if (!wantsAudio() || !mix.layers.includes('Thunder') || !ctx) return false;
      var params = computeThunderParams(event, random);
      var timer = setTimeoutFn(function () {
        if (!pendingThunderTimers.delete(timer)) return;
        playThunderNow(params);
      }, Math.round(params.delay * 1000));
      pendingThunderTimers.add(timer);
      return true;
    }

    function setVolume(volume) {
      if (destroyed) return;
      var nextVol = clamp(finite(volume, prefs.volume), 0, 1);
      prefs.volume = nextVol;
      if (nextVol > 0 && prefs.muted) prefs.muted = false;
      persistPrefs();
      syncAudio();
    }

    function setMuted(muted) {
      if (destroyed) return;
      prefs.muted = Boolean(muted);
      persistPrefs();
      syncAudio();
    }

    function toggleMute() {
      setMuted(!prefs.muted);
    }

    function setMuteOnOtherWorkspaces(enabled) {
      if (destroyed) return;
      prefs.muteOnOtherWorkspaces = Boolean(enabled);
      persistPrefs();
      syncAudio();
    }

    function setWorkspaceState(next) {
      if (destroyed) return;
      var src = next && typeof next === 'object' ? next : {};
      workspace = {
        available: Boolean(src.available),
        visible: src.visible !== false,
        workspaceId: src.workspaceId != null ? src.workspaceId : null,
        workspaceName: src.workspaceName != null ? src.workspaceName : null,
      };
      syncAudio();
    }

    function subscribe(listener) {
      if (destroyed || typeof listener !== 'function') return function () {};
      listeners.add(listener);
      listener(getState());
      return function () { listeners.delete(listener); };
    }

    function destroy() {
      if (destroyed) return;
      destroyed = true;
      transition = null;
      cancelSuspend();
      stopModTimer();
      clearPendingThunder();
      activeThunder.forEach(function (cleanup) { cleanup(); });
      detachGestureListener();
      if (graph) {
        [graph.rainWashSrc, graph.rainBodySrc, graph.rainPatterSrc, graph.windSrc, graph.snowSrc].forEach(function (src) {
          try { src && src.stop && src.stop(); } catch (err) { /* ignore */ }
          safeDisconnect(src);
        });
        Object.keys(graph).forEach(function (k) {
          if (k !== 'thunderCurve') safeDisconnect(graph[k]);
        });
        graph = null;
      }
      closeContext();
      buffers = null;
      listeners.clear();
    }

    return {
      setWeather: setWeather,
      triggerThunder: triggerThunder,
      setVolume: setVolume,
      setMuted: setMuted,
      toggleMute: toggleMute,
      setMuteOnOtherWorkspaces: setMuteOnOtherWorkspaces,
      setWorkspaceState: setWorkspaceState,
      getState: getState,
      subscribe: subscribe,
      destroy: destroy,
    };
  }

  var api = {
    create: createSoundEngine,
    createSoundEngine: createSoundEngine,
    DEFAULT_PREFS: DEFAULT_PREFS,
    STORE_KEY: STORE_KEY,
    perceptualGain: perceptualGain,
    computeEffectiveGain: computeEffectiveGain,
    computeAudioMix: computeAudioMix,
    computeThunderParams: computeThunderParams,
    generateSeamlessNoiseBuffer: generateSeamlessNoiseBuffer,
    generateThunderIR: generateThunderIR,
  };

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }

  if (root && typeof root.document !== 'undefined') {
    var instance = createSoundEngine();
    root.WeatherSound = Object.assign(instance, api);
    root.addEventListener('pagehide', function (event) {
      if (!event.persisted) instance.destroy();
    });
  }
}(typeof window !== 'undefined' ? window : globalThis));
