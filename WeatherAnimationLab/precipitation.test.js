import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Color } from 'three';
import { Precipitation } from './precipitation.js';
import { createRandom } from './motion.js';
import { lightComposition } from './composition.js';

globalThis.innerWidth = 1316; globalThis.innerHeight = 1396;
const light = lightComposition(12, 14, 0, 0, 0), fog = new Color(.39, .44, .51);
function sky() {
  const renderer = { autoClear: true, renders: [], render() { this.renders.push(this.autoClear); } };
  const particles = new Precipitation(renderer, createRandom(17));
  const frame = (time, rain, snow, wind = 20) => particles.render(time, rain, snow, wind, 0, light, fog, 0);
  return { renderer, particles, frame };
}

test('dry weather submits nothing and hides both kinds of particles', () => {
  const { renderer, particles, frame } = sky();
  for (let i = 0; i < 100; i++) frame(i / 60, 0, 0);
  frame(2, .001, .001);
  assert.equal(renderer.renders.length, 0);
  assert.equal(particles.rainMesh.visible || particles.snowMesh.visible, false);
});

test('only the active kind is drawn and updated', () => {
  const { renderer, particles, frame } = sky();
  frame(1, .55, 0);
  assert.deepEqual([particles.rainMesh.visible, particles.snowMesh.visible], [true, false]);
  assert.equal(particles.rainMaterial.uniforms.amount.value, .55);
  assert.deepEqual(particles.rainMaterial.uniforms.lightColor.value.toArray(), light.lightColor);
  assert.equal(particles.snowMaterial.uniforms.time.value, 0);
  frame(2, 0, .3);
  assert.deepEqual([particles.rainMesh.visible, particles.snowMesh.visible], [false, true]);
  assert.equal(particles.rainMaterial.uniforms.time.value, 1);
  assert.deepEqual(renderer.renders, [false, false], 'particles blend over the finished sky');
  assert.equal(renderer.autoClear, true);
});

test('particles stay on the GPU: seeds are uploaded once', () => {
  const { particles, frame } = sky();
  const { attributes } = particles.rainMesh.geometry;
  const before = Object.values(attributes).map(attribute => attribute.version), first = attributes.seed.array.slice();
  for (let i = 0; i < 300; i++) frame(i / 60, i % 2, .4);
  assert.deepEqual(Object.values(attributes).map(attribute => attribute.version), before);
  assert.deepEqual(attributes.seed.array, first);
  assert.equal(particles.rainMesh.geometry, particles.snowMesh.geometry);
  assert.equal(particles.rainMesh.geometry.instanceCount, 6000);
});

test('wind blown while dry does not displace the next shower', () => {
  const steady = sky(), interrupted = sky();
  for (let i = 0; i <= 600; i++) {
    steady.frame(i / 60, .5, 0);
    interrupted.frame(i / 60, i > 100 && i < 500 ? 0 : .5, 0);
  }
  assert.equal(interrupted.particles.rainMaterial.uniforms.drift.value, steady.particles.rainMaterial.uniforms.drift.value);
});
