import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { Geodetic, Ellipsoid } from '@takram/three-geospatial';
import { CelestialSky } from './celestial.js';
import { lightComposition } from './composition.js';

const camera = new THREE.PerspectiveCamera(38, 1316 / 1396, 1, 1e9);
camera.position.copy(new Geodetic(14.42 * Math.PI / 180, 50.08 * Math.PI / 180, 180).toECEF());
camera.up.copy(Ellipsoid.WGS84.getSurfaceNormal(camera.position));
camera.lookAt(camera.position.clone().add(camera.up)); camera.updateMatrixWorld();
const now = Date.parse('2026-09-21T20:00:00Z');

function sky() {
  const celestial = new CelestialSky(new THREE.Scene(), 123, null, null);
  let ephemerides = 0;
  const update = celestial.lunar.update.bind(celestial.lunar);
  celestial.lunar.update = (...args) => { ephemerides++; update(...args); };
  return {
    celestial, uniforms: celestial.material.uniforms, count: () => ephemerides,
    show(night, elevation = 12, { snow = 0, blizzard = 0 } = {}, time = 0) {
      celestial.update(time, { night, snow, blizzard }, lightComposition(elevation, 14, night, blizzard, snow), camera, now + time * 1000);
    },
  };
}

test('daylight draws the sun without any lunar work', () => {
  const { celestial, uniforms, count, show } = sky();
  for (let i = 0; i < 60; i++) show(0, 12, { snow: .28 }, i / 60);
  assert.equal(celestial.mesh.visible, true);
  assert.ok(uniforms.sunAmount.value > .8);
  assert.equal(uniforms.snowAmount.value, .28);
  assert.equal(uniforms.moonAmount.value, 0);
  assert.equal(count(), 0);
});

test('the plane is hidden exactly when it has nothing to draw', () => {
  const { celestial, show } = sky();
  const visible = (...args) => { show(...args); return celestial.mesh.visible; };
  assert.equal(visible(0, 12), true);
  assert.equal(visible(0, 12, { snow: 1, blizzard: 1 }), false, 'a blizzard hides the sun');
  assert.equal(visible(0, -13), false, 'the sun has set and the night has not begun');
  assert.equal(visible(1e-5, -13), true, 'the first hint of night brings the stars back');
  assert.equal(visible(1, -13, { snow: 1, blizzard: 1 }), true, 'a night blizzard still needs its dark sky');
});

test('dusk brings back a complete Moon that keeps moving smoothly', () => {
  const { celestial, uniforms, count, show } = sky();
  show(0);
  show(.01, -4, {}, 1);
  assert.equal(count(), 1);
  assert.ok(uniforms.moonFraction.value > 0 && uniforms.moonRadius.value > .009);
  assert.ok(Math.abs(uniforms.moonDirection.value.length() - 1) < 1e-12);
  let previous = uniforms.sidereal.value;
  for (let i = 1; i <= 30; i++) {
    show(1, -12, {}, 1 + i / 60);
    const step = uniforms.sidereal.value - previous;
    assert.ok(step > 0 && step < 3e-6, 'the sky turns on every frame, not once a minute');
    previous = uniforms.sidereal.value;
  }
  assert.equal(uniforms.time.value, 1.5);
  assert.equal(celestial.mesh.visible, true);
});
