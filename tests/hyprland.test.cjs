'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const {
  resolveHyprlandSockets,
  computeWorkspaceVisibility,
  createHyprlandMonitor,
} = require('../devshell/hyprland.js');

function waitFor(predicate, timeoutMs = 1500) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      if (predicate()) return resolve();
      if (Date.now() - start > timeoutMs) return reject(new Error('Timed out waiting for condition'));
      setTimeout(check, 15);
    };
    check();
  });
}

test('computeWorkspaceVisibility handles regular, moved, special, hidden, and missing clients', () => {
  const monitors = [
    { id: 0, activeWorkspace: { id: 1, name: '1' }, specialWorkspace: { id: 0, name: '' } },
    { id: 1, activeWorkspace: { id: 3, name: '3' }, specialWorkspace: { id: -98, name: 'special:scratch' } },
  ];

  // Same workspace, different focused app stays visible.
  assert.deepEqual(
    computeWorkspaceVisibility(
      [{ pid: 4242, monitor: 0, mapped: true, hidden: false, workspace: { id: 1, name: '1' } }],
      monitors,
      { pid: 4242 },
    ),
    { found: true, visible: true, workspaceId: 1, workspaceName: '1' },
  );

  // Regular workspace no longer active -> hidden.
  assert.deepEqual(
    computeWorkspaceVisibility(
      [{ pid: 4242, monitor: 0, mapped: true, hidden: false, workspace: { id: 2, name: '2' } }],
      monitors,
      { pid: 4242 },
    ),
    { found: true, visible: false, workspaceId: 2, workspaceName: '2' },
  );

  // Special workspace visible only when active on that monitor.
  assert.equal(
    computeWorkspaceVisibility(
      [{ pid: 4242, monitor: 1, mapped: true, hidden: false, workspace: { id: -98, name: 'special:scratch' } }],
      monitors,
      { pid: 4242 },
    ).visible,
    true,
  );
  assert.equal(
    computeWorkspaceVisibility(
      [{ pid: 4242, monitor: 0, mapped: true, hidden: false, workspace: { id: -98, name: 'special:scratch' } }],
      monitors,
      { pid: 4242 },
    ).visible,
    false,
  );

  // Hidden/unmapped client -> not visible.
  assert.equal(
    computeWorkspaceVisibility(
      [{ pid: 4242, monitor: 0, mapped: false, hidden: false, workspace: { id: 1, name: '1' } }],
      monitors,
      { pid: 4242 },
    ).visible,
    false,
  );

  // Unknown PID fails open (never matches generic 'electron' class).
  assert.deepEqual(
    computeWorkspaceVisibility(
      [{ pid: 9999, class: 'electron', monitor: 0, mapped: true, hidden: false, workspace: { id: 2, name: '2' } }],
      monitors,
      { pid: 4242 },
    ),
    { found: false, visible: true, workspaceId: null, workspaceName: null },
  );
});

test('missing Hyprland environment returns unavailable fail-open state without throwing', async () => {
  assert.equal(resolveHyprlandSockets({}), null);
  const monitor = createHyprlandMonitor({ pid: 1234, env: {} });
  assert.deepEqual(monitor.getState(), {
    available: false,
    visible: true,
    workspaceId: null,
    workspaceName: null,
  });
  monitor.start();
  const refreshed = await monitor.refresh();
  assert.equal(refreshed.visible, true);
  assert.equal(refreshed.available, false);
  monitor.stop();
});

test('Unix domain socket emulation tracks workspace switches, moves, and ignores activewindow events', async (t) => {
  const dir = fs.mkdtempSync('/tmp/hw-hypr-');
  const socket1 = path.join(dir, '.socket.sock');
  const socket2 = path.join(dir, '.socket2.sock');

  let clients = [
    { pid: 7777, monitor: 0, mapped: true, hidden: false, workspace: { id: 1, name: '1' } },
  ];
  let monitors = [
    { id: 0, activeWorkspace: { id: 1, name: '1' }, specialWorkspace: { id: 0, name: '' } },
  ];
  let queryCount = 0;
  let eventClient = null;
  let holdMonitors = false;
  let replyToMonitors = null;

  const server1 = net.createServer((sock) => {
    sock.setEncoding('utf8');
    sock.on('data', (raw) => {
      queryCount += 1;
      const cmd = raw.trim();
      if (cmd === 'j/clients') sock.end(JSON.stringify(clients));
      else if (cmd === 'j/monitors') {
        const reply = () => sock.end(JSON.stringify(monitors));
        if (holdMonitors) replyToMonitors = reply;
        else reply();
      } else sock.end('[]');
    });
  });

  const server2 = net.createServer((sock) => {
    eventClient = sock;
  });

  t.after(() => {
    if (eventClient) eventClient.destroy();
    server1.close();
    server2.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await new Promise((resolve) => server1.listen(socket1, resolve));
  await new Promise((resolve) => server2.listen(socket2, resolve));

  const changes = [];
  const monitor = createHyprlandMonitor({
    pid: 7777,
    socketPaths: { socket1, socket2 },
    debounceMs: 10,
    onChange: (state) => changes.push(state),
  });
  t.after(() => monitor.stop());

  monitor.start();
  // Receiving both commands does not mean the client has parsed both replies.
  await waitFor(() => eventClient !== null && changes.length > 0);
  assert.equal(queryCount, 2);
  assert.equal(monitor.getState().visible, true);
  assert.equal(monitor.getState().workspaceId, 1);

  // activewindowv2 must not trigger IPC queries or mute.
  const countBeforeFocus = queryCount;
  eventClient.write('activewindowv2>>0xabc123\nactivewindow>>kitty,shell\n');
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(queryCount, countBeforeFocus);
  assert.equal(monitor.getState().visible, true);

  // Switch monitor active workspace from 1 -> 2.
  monitors = [{ id: 0, activeWorkspace: { id: 2, name: '2' }, specialWorkspace: { id: 0, name: '' } }];
  eventClient.write('workspacev2>>2,2\n');
  await waitFor(() => monitor.getState().visible === false);
  assert.equal(changes[changes.length - 1].visible, false);

  // Switch back 2 -> 1.
  monitors = [{ id: 0, activeWorkspace: { id: 1, name: '1' }, specialWorkspace: { id: 0, name: '' } }];
  eventClient.write('workspacev2>>1,1\n');
  await waitFor(() => monitor.getState().visible === true);

  // Move window to workspace 3.
  clients = [{ pid: 7777, monitor: 0, mapped: true, hidden: false, workspace: { id: 3, name: '3' } }];
  eventClient.write('movewindowv2>>0x1,3,3\n');
  await waitFor(() => monitor.getState().visible === false && monitor.getState().workspaceId === 3);

  // Losing the event stream fails open, even if a stale query finishes later.
  holdMonitors = true;
  const pending = monitor.refresh();
  await waitFor(() => replyToMonitors !== null);
  eventClient.destroy();
  await waitFor(() => monitor.getState().visible);
  replyToMonitors();
  await pending;
  assert.equal(monitor.getState().visible, true);

  monitor.stop();
});
