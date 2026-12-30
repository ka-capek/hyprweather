import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Lightning } from './lightning.js';
import { createRandom } from './motion.js';

function storm() {
  const lightning = new Lightning(createRandom(17));
  lightning.resize(800, 600);
  return lightning;
}
// Every geometry a bolt creates has to be released again.
function track(lightning, live) {
  for (const { geometry } of lightning.meshes) {
    if (live.has(geometry)) continue;
    live.add(geometry);
    geometry.addEventListener('dispose', () => live.delete(geometry));
  }
}

test('strikes and resizes replace geometry without leaking it', () => {
  const lightning = storm(), live = new Set();
  for (let strike = 0; strike < 50; strike++) {
    lightning.trigger(); track(lightning, live);
    lightning.update(1);
    lightning.resize(800 + strike, 600); track(lightning, live);
    lightning.update(0);
    assert.equal(live.size, lightning.meshes.length);
    assert.equal(lightning.scene.children.length, lightning.meshes.length);
  }
  assert.ok(lightning.meshes.every(mesh => mesh.material === lightning.material), 'all bolts share one material');
});

test('resizing rebuilds a visible bolt only', () => {
  const lightning = storm();
  assert.equal(lightning.meshes.length, 0);
  lightning.trigger();
  const struck = lightning.meshes;
  lightning.resize(1000, 600);
  assert.notEqual(lightning.meshes, struck, 'a strike between two frames gets the new width');
  lightning.update(.5);
  const visible = lightning.meshes;
  lightning.resize(500, 600);
  assert.notEqual(lightning.meshes, visible);
  lightning.update(0);
  const finished = lightning.meshes;
  lightning.resize(900, 700);
  assert.equal(lightning.meshes, finished, 'a finished bolt is left alone');
  lightning.trigger();
  const width = mesh => { const p = mesh.geometry.attributes.position; return Math.hypot((p.getX(64) - p.getX(65)) * 900, (p.getY(64) - p.getY(65)) * 700); };
  assert.ok(Math.abs(width(lightning.meshes[0]) - 44 * (.85 + .15 * .5)) < .01, 'the next one still uses the latest size');
});
