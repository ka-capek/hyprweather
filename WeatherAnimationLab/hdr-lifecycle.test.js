import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HDRLightning } from './hdr-lightning.js';

const attribute = { getX: () => 0, getY: () => 0 };
const bolt = { meshes: [{ geometry: { index: { count: 3, array: [0, 1, 2] }, attributes: { position: attribute, uv: attribute, strength: attribute } } }] };

// An HDR display with a working WebGPU device that records what reaches the GPU.
function display({ requestDevice } = {}) {
  const seen = { submits: 0, writes: 0, hidden: 0, destroyed: 0, removed: 0, unconfigured: 0, deviceListeners: new Set(), listeners: new Set() };
  const pass = new Proxy({}, { get: () => () => {} });
  const device = {
    createShaderModule: () => ({}), createRenderPipelineAsync: async () => ({ getBindGroupLayout: () => ({}) }),
    createBuffer: () => ({ destroy() {} }), createBindGroup: () => ({}), lost: new Promise(() => {}),
    addEventListener: (type, listener) => seen.deviceListeners.add(listener),
    removeEventListener: (type, listener) => seen.deviceListeners.delete(listener),
    createCommandEncoder: () => ({ beginRenderPass: () => pass, finish: () => ({}) }),
    queue: { submit() { seen.submits++; }, writeBuffer() { seen.writes++; } }, destroy() { seen.destroyed++; },
  };
  const context = { configure() {}, unconfigure() { seen.unconfigured++; }, getConfiguration: () => ({ toneMapping: { mode: 'extended' } }), getCurrentTexture: () => ({ createView() {} }) };
  globalThis.matchMedia = () => ({ matches: true,
    addEventListener: (type, listener) => seen.listeners.add(listener), removeEventListener: (type, listener) => seen.listeners.delete(listener) });
  globalThis.GPUBufferUsage = { UNIFORM: 1, COPY_DST: 2, VERTEX: 4 };
  globalThis.document = { createElement: () => {
    let hidden = false;
    return { style: {}, setAttribute() {}, getContext: () => context, remove() { seen.removed++; }, get hidden() { return hidden; }, set hidden(value) { hidden = value; seen.hidden++; } };
  } };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { gpu: { requestAdapter: async () => ({ requestDevice: requestDevice || (async () => device) }) } } });
  return { seen, device };
}

test('the HDR canvas is idle between strikes', async () => {
  const { seen } = display();
  const hdr = new HDRLightning({ append() {} });
  await hdr.pending;
  assert.equal(hdr.enabled, true);
  hdr.render(bolt, 1, 64, 64); hdr.render(bolt, .5, 64, 64);
  assert.equal(seen.submits, 2);
  assert.equal(hdr.canvas.hidden, false);
  hdr.render(bolt, 0, 64, 64);
  assert.equal(hdr.canvas.hidden, true);
  const idle = { ...seen };
  for (let i = 0; i < 600; i++) hdr.render(bolt, 0, 64, 64);
  assert.deepEqual({ ...seen }, idle, 'no submit, upload or DOM write without a flash');
});

test('a pause removes the bolt without drawing', async () => {
  const { seen } = display();
  const hdr = new HDRLightning({ append() {} });
  hdr.hide();
  await hdr.pending;
  hdr.render(bolt, 1, 64, 64);
  const before = seen.submits;
  hdr.hide(); hdr.hide();
  assert.equal(hdr.canvas.hidden, true);
  assert.equal(seen.submits, before);
  hdr.render(bolt, 1, 64, 64);
  assert.equal(hdr.canvas.hidden, false, 'the next strike shows again');
});

test('disposing releases the device, canvas and display listener', async () => {
  const { seen } = display();
  const hdr = new HDRLightning({ append() {} });
  await hdr.pending;
  assert.equal(seen.listeners.size, 1);
  assert.equal(seen.deviceListeners.size, 1);
  hdr.dispose();
  hdr.dispose();
  assert.equal(seen.deviceListeners.size, 0);
  assert.equal(seen.unconfigured, 1);
  assert.equal(seen.listeners.size, 0);
  assert.equal(seen.destroyed, 1);
  assert.equal(seen.removed, 1);
  hdr.refresh();
  hdr.render(bolt, 1, 64, 64);
  assert.equal(hdr.pending, null, 'no second device is requested');
  assert.equal(seen.submits, 0);
});

test('disposing during startup leaves no device behind', async () => {
  let deliver;
  const { seen, device } = display({ requestDevice: () => new Promise(resolve => { deliver = resolve; }) });
  const early = new HDRLightning({ append() { assert.fail('a disposed layer must not appear'); } });
  while (!deliver) await Promise.resolve();
  const { pending } = early;
  early.dispose();
  deliver(device);
  await pending;
  assert.equal(seen.destroyed, 1);
  assert.equal(early.enabled, false);

  const late = display();
  let compile;
  late.device.createRenderPipelineAsync = () => new Promise(resolve => { compile = resolve; });
  const hdr = new HDRLightning({ append() { assert.fail('a disposed layer must not appear'); } });
  while (!compile) await Promise.resolve();
  const starting = hdr.pending;
  hdr.dispose();
  compile({ getBindGroupLayout: () => ({}) });
  await starting;
  assert.equal(late.seen.destroyed, 1);
  assert.equal(hdr.enabled, false);
});
