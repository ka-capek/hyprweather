import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MathUtils } from 'three';
import { approach, createChangeCheck, createCloudGate, createDrawGate } from './steady-state.js';
import { weatherScene } from './weather-scene.js';

const place = { latitude: 50.08, longitude: 14.42 }, noon = Date.parse('2026-06-21T11:00:00Z');
const clear = weatherScene({ weatherCode: 0, isDay: true, cloudCover: 0, windSpeed: 9 }, place, noon);
const stormy = weatherScene({ weatherCode: 95, isDay: false, cloudCover: 88, windSpeed: 52 }, place, noon);
const snowy = weatherScene({ weatherCode: 75, isDay: true, cloudCover: 100, windSpeed: 20 }, place, noon);
const fields = ['elevation', 'azimuth', 'coverage', 'exposure', 'wind', 'rain', 'snow', 'night', 'density', 'height', 'fog', 'blizzard'];

test('weather eases exactly like the original damping until it arrives', () => {
  for (const [from, to] of [[clear, stormy], [stormy, clear], [snowy, stormy], [clear, snowy]]) {
    const current = { ...from }, reference = { ...from };
    for (let frame = 0; frame < 3000; frame++) {
      const dt = [1 / 60, 1 / 144, .08, 0][frame % 4];
      approach(current, to, dt);
      for (const field of fields) {
        reference[field] = MathUtils.damp(reference[field], to[field], 1.25, dt);
        if (current[field] !== to[field]) assert.equal(current[field], reference[field], field);
        else assert.ok(Math.abs(reference[field] - to[field]) <= 1e-6 * Math.max(1, Math.abs(to[field])), field);
      }
    }
    for (const field of fields) assert.equal(current[field], to[field], `${field} reaches its target exactly`);
  }
});

test('settled weather reports no movement and stays untouched', () => {
  const current = { ...stormy };
  assert.equal(approach(current, { ...stormy }, 1 / 60), false, 'equal values from a new message are not a change');
  assert.deepEqual(current, stormy);
  let frames = 0;
  while (approach(current, clear, 1 / 60)) frames++;
  assert.ok(frames > 300 && frames < 1200, `a transition takes seconds, not forever: ${frames} frames`);
  assert.equal(current.night, 0);
  assert.equal(current.rain, 0);
  assert.equal(current.coverage, 0);
  assert.equal(approach(current, clear, 1 / 60), false);
  assert.equal(approach(current, { ...clear, elevation: clear.elevation + .1 }, 1 / 60), true, 'the minute tick moves the sun');
});

test('clouds render until their history is empty and return at once', () => {
  const visible = createCloudGate();
  for (let i = 0; i < 100; i++) assert.equal(visible(.01), true, 'one percent of cover is still a sky with clouds');
  for (let i = 0; i < 32; i++) assert.equal(visible(0), true, 'the last clouds leave the history first');
  for (let i = 0; i < 100; i++) assert.equal(visible(0), false);
  assert.equal(visible(2e-6), true);
  for (let i = 0; i < 32; i++) assert.equal(visible(1e-6), true, 'every return restarts the count');
  assert.equal(visible(0), false);
});

test('a still image is drawn once more and then left alone', () => {
  const draw = createDrawGate();
  assert.equal(draw(false), true, 'the first frame always appears');
  assert.deepEqual([false, false].map(draw), [false, false]);
  assert.deepEqual([true, true, false, false, false].map(draw), [true, true, true, false, false]);
});

test('change checks fire on any difference and stay quiet otherwise', () => {
  const size = createChangeCheck();
  assert.equal(size(800, 600, 1), true);
  assert.equal(size(800, 600, 1), false);
  assert.equal(size(800, 600, 1.5), true, 'another monitor changes only the pixel ratio');
  assert.equal(size(801, 600, 1.5), true);
  assert.equal(size(801, 600, 1.5), false);
  const state = createChangeCheck();
  assert.equal(state(undefined, NaN), true);
  assert.equal(state(undefined, NaN), false);
  assert.equal(state(undefined), true);
});
