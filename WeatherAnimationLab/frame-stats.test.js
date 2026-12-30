import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFrameStats } from './frame-stats.js';

// A driver whose timer results arrive two frames later, as real ones do.
function driver({ supported = true } = {}) {
  const gl = {
    QUERY_RESULT_AVAILABLE: 1, QUERY_RESULT: 2, open: 0, live: 0, created: 0, delay: 2, disjoint: false, elapsed: 5e6,
    isContextLost: () => false,
    getExtension: () => supported ? { TIME_ELAPSED_EXT: 3, GPU_DISJOINT_EXT: 4 } : null,
    createQuery() { gl.live++; gl.created++; return { age: 0 }; },
    deleteQuery() { gl.live--; },
    beginQuery() { assert.equal(gl.open++, 0, 'timer queries cannot nest'); },
    endQuery() { gl.open--; },
    getParameter: () => gl.disjoint,
    getQueryParameter: (query, name) => name === gl.QUERY_RESULT_AVAILABLE ? ++query.age > gl.delay : gl.elapsed,
  };
  let now = 0;
  return { gl, stats: createFrameStats(gl, () => now), work(ms) { now += ms; } };
}

test('metrics separate drawn frames, skipped frames, CPU and GPU time', () => {
  const { gl, stats, work } = driver();
  for (let i = 0; i < 30; i++) { stats.begin(); work(2); stats.end(true); }
  const before = gl.created;
  for (let i = 0; i < 10; i++) { work(50); stats.end(false); }
  assert.equal(gl.created, before, 'skipped frames never open GPU timers');
  const read = stats.read();
  assert.equal(read.rendered, 30);
  assert.equal(read.skipped, 10);
  assert.equal(read.cpuMs, 2);
  assert.equal(read.gpuMs, 5);
  assert.ok(gl.live <= 1, 'results are collected, not piled up');
  assert.ok(gl.created < 40);
});

test('unusable timings are ignored and a missing extension is fine', () => {
  const broken = driver();
  broken.gl.disjoint = true;
  for (let i = 0; i < 20; i++) { broken.stats.begin(); broken.stats.end(true); }
  assert.equal(broken.stats.read().gpuMs, null);

  const { gl, stats } = driver({ supported: false });
  stats.begin(); stats.end(true);
  assert.deepEqual(stats.read(), { rendered: 1, skipped: 0, cpuMs: 0, gpuMs: null });
  assert.equal(gl.created, 0);
});

test('pausing discards outstanding timings and a restored context can measure again', () => {
  const { gl, stats } = driver();
  stats.begin();
  stats.discard();
  assert.equal(gl.open, 0);
  assert.equal(gl.live, 0);
  stats.begin(); stats.end(true);
  stats.discard(); stats.discard();
  assert.equal(gl.live, 0);

  stats.begin(); stats.end(true);
  gl.live = 0; // Context loss invalidates all GL objects at once.
  gl.isContextLost = () => true;
  stats.discard();
  assert.equal(gl.live, 0, 'no operations on an invalid query');
  gl.isContextLost = () => false;
  gl.getExtension = () => null;
  stats.restore();
  stats.begin(); stats.end(true);
  assert.equal(gl.live, 0, 'the restored context may lack the extension');
  assert.equal(stats.read().rendered, 3);
});
