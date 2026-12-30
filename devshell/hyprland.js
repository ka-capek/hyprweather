'use strict';

const fs = require('fs');
const net = require('net');
const path = require('path');

const WORKSPACE_EVENTS = new Set([
  'workspace',
  'workspacev2',
  'focusedmon',
  'focusedmonv2',
  'activespecial',
  'activespecialv2',
  'movewindow',
  'movewindowv2',
  'openwindow',
  'closewindow',
  'monitoradded',
  'monitorremoved',
]);

const DEFAULT_DEBOUNCE_MS = 25;
const DEFAULT_QUERY_TIMEOUT_MS = 1500;
const RECONNECT_DELAY_MS = 2000;
const MAX_RECONNECT_ATTEMPTS = 10;

function resolveHyprlandSockets(env = process.env, fsImpl = fs) {
  const signature = env && typeof env.HYPRLAND_INSTANCE_SIGNATURE === 'string'
    ? env.HYPRLAND_INSTANCE_SIGNATURE.trim()
    : '';
  if (!signature) return null;

  const candidates = [];
  if (env.XDG_RUNTIME_DIR) {
    candidates.push(path.join(env.XDG_RUNTIME_DIR, 'hypr', signature));
  }
  candidates.push(path.join('/tmp', 'hypr', signature));

  for (const dir of candidates) {
    const socket1 = path.join(dir, '.socket.sock');
    const socket2 = path.join(dir, '.socket2.sock');
    try {
      if (fsImpl.existsSync(socket1) && fsImpl.existsSync(socket2)) {
        return { socket1, socket2 };
      }
    } catch (err) {
      // Ignore unreadable candidate path and continue checking fallback.
    }
  }
  return null;
}

function findTargetClient(clients, target) {
  if (!Array.isArray(clients) || !target) return null;
  const pid = target.pid;
  const className = typeof target.className === 'string' && target.className
    ? target.className.toLowerCase()
    : 'hyprweather';

  if (Number.isInteger(pid)) {
    const byPid = clients.filter((c) => c && c.pid === pid);
    if (byPid.length) {
      const visibleCandidate = byPid.find((c) => c.mapped !== false && c.hidden !== true);
      return visibleCandidate || byPid[0];
    }
  }

  const byClass = clients.filter((c) => {
    if (!c) return false;
    const cls = typeof c.class === 'string' ? c.class.toLowerCase() : '';
    const initialCls = typeof c.initialClass === 'string' ? c.initialClass.toLowerCase() : '';
    return cls === className || initialCls === className;
  });
  if (byClass.length) {
    const visibleCandidate = byClass.find((c) => c.mapped !== false && c.hidden !== true);
    return visibleCandidate || byClass[0];
  }

  return null;
}

function computeWorkspaceVisibility(clients, monitors, target = {}) {
  const client = findTargetClient(clients, target);
  if (!client) {
    return { found: false, visible: true, workspaceId: null, workspaceName: null };
  }

  const ws = client.workspace && typeof client.workspace === 'object' ? client.workspace : null;
  const workspaceId = ws && Number.isInteger(ws.id) ? ws.id : null;
  const workspaceName = ws && typeof ws.name === 'string' ? ws.name : null;

  if (client.mapped === false || client.hidden === true) {
    return { found: true, visible: false, workspaceId, workspaceName };
  }

  const monitor = Array.isArray(monitors)
    ? monitors.find((m) => m && m.id === client.monitor)
    : null;
  if (!monitor) {
    return { found: true, visible: true, workspaceId, workspaceName };
  }

  let visible = true;
  if (workspaceId !== null && workspaceId < 0) {
    visible = Boolean(monitor.specialWorkspace && monitor.specialWorkspace.id === workspaceId);
  } else if (workspaceId !== null) {
    visible = Boolean(monitor.activeWorkspace && monitor.activeWorkspace.id === workspaceId);
  }

  return { found: true, visible, workspaceId, workspaceName };
}

function createHyprlandMonitor(options = {}) {
  const pid = Number.isInteger(options.pid) ? options.pid : process.pid;
  const className = options.className || 'hyprweather';
  const env = options.env || process.env;
  const onChange = typeof options.onChange === 'function' ? options.onChange : null;
  const sockets = options.socketPaths || resolveHyprlandSockets(env);
  const queryTimeoutMs = options.queryTimeoutMs || DEFAULT_QUERY_TIMEOUT_MS;
  const debounceMs = options.debounceMs != null ? options.debounceMs : DEFAULT_DEBOUNCE_MS;
  const reconnectDelayMs = options.reconnectDelayMs != null ? options.reconnectDelayMs : RECONNECT_DELAY_MS;
  const maxReconnectAttempts = options.maxReconnectAttempts != null ? options.maxReconnectAttempts : MAX_RECONNECT_ATTEMPTS;

  const state = {
    available: Boolean(sockets),
    visible: true,
    workspaceId: null,
    workspaceName: null,
  };

  if (!sockets) {
    return {
      start() {},
      stop() {},
      refresh() { return Promise.resolve({ ...state }); },
      getState() { return { ...state }; },
    };
  }

  let started = false;
  let stopped = false;
  let eventSocket = null;
  let buffer = '';
  let debounceTimer = null;
  let reconnectTimer = null;
  let reconnectAttempts = 0;
  let refreshing = false;
  let queuedRefresh = false;

  function updateState(next) {
    const changed = (
      state.available !== next.available ||
      state.visible !== next.visible ||
      state.workspaceId !== next.workspaceId ||
      state.workspaceName !== next.workspaceName
    );
    state.available = next.available;
    state.visible = next.visible;
    state.workspaceId = next.workspaceId;
    state.workspaceName = next.workspaceName;
    if (changed && onChange) {
      onChange({ ...state });
    }
  }

  function query(command) {
    return new Promise((resolve, reject) => {
      let settled = false;
      let data = '';
      const client = net.createConnection(sockets.socket1);

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        client.destroy();
        reject(new Error(`Hyprland query timed out: ${command}`));
      }, queryTimeoutMs);

      function finish(err, value) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) reject(err);
        else resolve(value);
      }

      client.setEncoding('utf8');
      client.on('connect', () => {
        client.write(command);
      });
      client.on('data', (chunk) => {
        data += chunk;
      });
      client.on('end', () => {
        try {
          finish(null, JSON.parse(data));
        } catch (err) {
          finish(err);
        }
      });
      client.on('error', (err) => {
        finish(err);
      });
    });
  }

  async function refresh() {
    if (stopped || (started && !eventSocket)) return { ...state };
    if (refreshing) {
      queuedRefresh = true;
      return { ...state };
    }
    refreshing = true;
    const stream = eventSocket;
    try {
      const [clients, monitors] = await Promise.all([
        query('j/clients'),
        query('j/monitors'),
      ]);
      // The event stream can disconnect while a command socket is still open.
      // Never undo the fail-open state with a reply from an old connection.
      if (stopped || stream !== eventSocket) return { ...state };
      const vis = computeWorkspaceVisibility(clients, monitors, { pid, className });
      updateState({
        available: true,
        visible: vis.visible,
        workspaceId: vis.workspaceId,
        workspaceName: vis.workspaceName,
      });
    } catch (err) {
      if (!stopped && stream === eventSocket) {
        // Fail-open on transient IPC error so audio is never stuck muted.
        updateState({
          available: state.available,
          visible: true,
          workspaceId: state.workspaceId,
          workspaceName: state.workspaceName,
        });
      }
    } finally {
      refreshing = false;
      if (queuedRefresh && !stopped) {
        queuedRefresh = false;
        refresh();
      }
    }
    return { ...state };
  }

  function scheduleRefresh() {
    if (stopped) return;
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      refresh();
    }, debounceMs);
  }

  function scheduleReconnect() {
    if (stopped || reconnectTimer || reconnectAttempts >= maxReconnectAttempts) return;
    reconnectAttempts += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (!stopped) connectEvents();
    }, reconnectDelayMs);
  }

  function handleLine(line) {
    if (!line) return;
    const sep = line.indexOf('>>');
    const eventName = sep === -1 ? line.trim() : line.slice(0, sep).trim();
    if (WORKSPACE_EVENTS.has(eventName)) {
      scheduleRefresh();
    }
  }

  function connectEvents() {
    if (stopped) return;
    buffer = '';
    const sock = net.createConnection(sockets.socket2);
    eventSocket = sock;
    sock.setEncoding('utf8');

    sock.on('connect', () => {
      reconnectAttempts = 0;
      refresh();
    });

    sock.on('data', (chunk) => {
      buffer += chunk;
      let idx = buffer.indexOf('\n');
      while (idx !== -1) {
        handleLine(buffer.slice(0, idx));
        buffer = buffer.slice(idx + 1);
        idx = buffer.indexOf('\n');
      }
    });

    sock.on('error', () => {
      // Handled via close event below to avoid double reconnect logic.
    });

    sock.on('close', () => {
      if (eventSocket === sock) eventSocket = null;
      if (stopped) return;
      clearTimeout(debounceTimer);
      debounceTimer = null;
      queuedRefresh = false;
      updateState({
        available: state.available,
        visible: true,
        workspaceId: state.workspaceId,
        workspaceName: state.workspaceName,
      });
      scheduleReconnect();
    });
  }

  return {
    start() {
      if (started || stopped) return;
      started = true;
      connectEvents();
    },
    stop() {
      stopped = true;
      clearTimeout(debounceTimer);
      debounceTimer = null;
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
      if (eventSocket) {
        eventSocket.removeAllListeners();
        eventSocket.destroy();
        eventSocket = null;
      }
    },
    refresh,
    getState() { return { ...state }; },
  };
}

module.exports = {
  resolveHyprlandSockets,
  computeWorkspaceVisibility,
  createHyprlandMonitor,
  WORKSPACE_EVENTS,
};
