import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFrameLoop, frameStep, messageChannel, readVisibility } from './lifecycle.js';

// A browser-like animation frame queue with a clock the test moves by hand.
function rig(conditions = { document: true, host: true }, onFrame = () => {}) {
  const queue = new Map(), steps = [], calls = { start: 0, stop: 0, requested: 0 };
  let now = 1000, next = 1;
  const loop = createFrameLoop({
    conditions,
    frame(time, step) { steps.push(step); onFrame(loop, steps.length); },
    request(callback) { calls.requested++; queue.set(next, callback); return next++; },
    cancel(id) { queue.delete(id); },
    clock: () => now,
    onStart() { calls.start++; },
    onStop() { calls.stop++; },
  });
  return {
    loop, queue, steps, calls,
    wait(ms) { now += ms; },
    paint(ms = 16) {
      now += ms;
      const due = [...queue];
      for (const [id, callback] of due) if (queue.delete(id)) callback(now);
    },
  };
}

test('a frame step is never negative and never a jump', () => {
  assert.ok(Math.abs(frameStep(1016.7, 1000) - .0167) < 1e-12);
  assert.equal(frameStep(1000 + 600000, 1000), .08, 'ten minutes asleep advance one long frame');
  assert.equal(frameStep(990, 1000), 0, 'a frame stamped before the restart');
  assert.equal(frameStep(1000, 1000), 0);
  assert.equal(frameStep(NaN, 1000), 0);
  assert.equal(frameStep(Infinity, 1000), .08);
});

test('frames run only while every condition holds', () => {
  const sky = rig({ ready: false, document: true, host: true });
  assert.equal(sky.queue.size, 0, 'nothing is requested before the renderer is ready');
  sky.loop.set('ready', true);
  assert.equal(sky.queue.size, 1);
  sky.paint(); sky.paint();
  assert.equal(sky.steps.length, 2);

  sky.loop.set('host', false);
  assert.equal(sky.queue.size, 0, 'hiding cancels the frame that was already requested');
  sky.loop.set('document', false);
  sky.loop.set('host', true);
  assert.equal(sky.loop.running, false, 'the shell cannot show a hidden document');
  for (let i = 0; i < 5; i++) sky.paint();
  assert.equal(sky.steps.length, 2, 'no work while hidden');
  sky.loop.set('document', true);
  assert.equal(sky.loop.running, true);
  assert.deepEqual(sky.calls, { start: 2, stop: 1, requested: 4 });
});

test('resuming continues where it paused instead of catching up', () => {
  const sky = rig();
  for (let i = 0; i < 10; i++) sky.paint();
  const before = sky.steps.reduce((a, b) => a + b, 0);
  sky.loop.set('host', false);
  sky.wait(3600000);
  sky.loop.set('host', true);
  sky.paint(4);
  assert.ok(Math.abs(sky.steps.at(-1) - .004) < 1e-12, 'only the time since the resume counts');
  assert.ok(sky.steps.reduce((a, b) => a + b, 0) - before < .005);
});

test('rapid toggles never leave more than one frame requested', () => {
  const sky = rig();
  for (let i = 0; i < 200; i++) {
    sky.loop.set(i % 3 ? 'host' : 'document', i % 2 === 0);
    assert.ok(sky.queue.size <= 1);
    assert.equal(sky.queue.size, sky.loop.running ? 1 : 0);
  }
  sky.loop.set('document', true); sky.loop.set('host', true);
  sky.loop.set('host', true); sky.loop.set('host', true);
  assert.equal(sky.queue.size, 1);
  const before = sky.steps.length;
  sky.paint(); sky.paint(); sky.paint();
  assert.equal(sky.steps.length - before, 3, 'one frame per paint, not a second loop');
});

test('toggling inside a frame neither doubles nor loses the loop', () => {
  const toggled = rig(undefined, (loop, count) => {
    if (count === 2) { loop.set('host', false); loop.set('host', true); loop.set('host', false); loop.set('host', true); }
  });
  for (let i = 0; i < 6; i++) toggled.paint();
  assert.equal(toggled.steps.length, 6);
  assert.equal(toggled.queue.size, 1);

  const hidden = rig(undefined, (loop, count) => { if (count === 2) loop.set('host', false); });
  for (let i = 0; i < 6; i++) hidden.paint();
  assert.equal(hidden.steps.length, 2);
  assert.equal(hidden.queue.size, 0);
});

test('a frame that throws stops the loop until conditions change', () => {
  const sky = rig(undefined, (loop, count) => { if (count === 2) throw new Error('driver'); });
  sky.paint();
  assert.throws(() => sky.paint(), /driver/);
  assert.equal(sky.loop.running, false);
  assert.equal(sky.queue.size, 0, 'a broken frame is not repeated');
  sky.loop.set('host', true);
  assert.equal(sky.queue.size, 1);
  sky.paint();
  assert.equal(sky.steps.length, 3);
});

test('a disposed loop stays stopped', () => {
  const sky = rig();
  sky.loop.dispose(); sky.loop.dispose();
  assert.equal(sky.queue.size, 0);
  assert.equal(sky.calls.stop, 1);
  sky.loop.set('host', false); sky.loop.set('host', true);
  assert.equal(sky.loop.running, false);
  assert.equal(sky.loop.disposed, true);
  assert.equal(sky.calls.requested, 1);
});

test('visibility accepts booleans only', () => {
  const type = 'hyprweather:visibility';
  assert.equal(readVisibility({ type, visible: true }), true);
  assert.equal(readVisibility({ type, visible: false }), false);
  for (const visible of [undefined, null, 0, 1, '', 'false', {}, []]) assert.equal(readVisibility({ type, visible }), null);
  for (const data of [undefined, null, 0, 'hyprweather:visibility', [], {}, { visible: false }, { type: 'visibility', visible: false }]) {
    assert.equal(readVisibility(data), null);
  }
});

test('messages stay within the shared origin and still work in a file preview', () => {
  const app = messageChannel({ protocol: 'app:', origin: 'app://local' });
  assert.equal(app.target, 'app://local');
  assert.equal(app.accepts('app://local'), true);
  for (const origin of ['null', 'file://', 'https://other.invalid', 'app://other', '']) assert.equal(app.accepts(origin), false);

  const file = messageChannel({ protocol: 'file:', origin: 'file://' });
  assert.equal(file.target, '*', 'an opaque origin cannot be addressed');
  assert.equal(file.accepts('null'), true);
  assert.equal(file.accepts('file://'), true);
  assert.equal(file.accepts('https://other.invalid'), false);
});

test('app messages use the same host as the shell even when origin serializes as null', () => {
  const app = messageChannel({ protocol: 'app:', host: 'local', origin: 'null' });
  assert.equal(app.target, 'app://local');
  assert.equal(app.accepts('app://local'), true);
  assert.equal(app.accepts('null'), false);
  assert.equal(app.accepts('file://'), false);

  const file = messageChannel({ protocol: 'file:', host: '', origin: 'null' });
  assert.equal(file.target, '*');
  assert.equal(file.accepts('null'), true);
  assert.equal(file.accepts('app://local'), false);
});

test('a restored WebGL context waits for the shell before restarting', () => {
  const sky = rig({ context: true, host: true });
  sky.paint();
  sky.loop.set('context', false);
  sky.wait(30000);
  assert.equal(sky.queue.size, 0);
  sky.loop.set('host', false);
  sky.loop.set('context', true);
  assert.equal(sky.queue.size, 0);
  sky.loop.set('host', true);
  sky.paint(8);
  assert.deepEqual(sky.steps, [.016, .008]);
  assert.equal(sky.queue.size, 1);
});
