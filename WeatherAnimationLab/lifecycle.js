// Decides when the sky may spend a frame. Knows nothing about the DOM or WebGL,
// so pausing, resuming and message checks all run under plain Node tests.

const MAX_STEP = .08;

// Seconds to advance the animation. A stall or a pause never becomes a jump, and
// a frame stamped before the loop (re)started never runs time backwards.
export function frameStep(now, previous) {
  const seconds = (now - previous) / 1000;
  return seconds > 0 ? Math.min(seconds, MAX_STEP) : 0;
}

// Calls frame(now, step) while every condition holds. At most one animation frame
// is ever requested, and none while any condition is false.
export function createFrameLoop({ conditions, frame, request, cancel, clock, onStart, onStop }) {
  const state = { ...conditions };
  let handle = null, running = false, disposed = false, previous = 0, pauses = 0;

  function schedule() {
    if (running && handle === null) handle = request(tick);
  }
  function start() {
    running = true;
    previous = clock();
    onStart?.();
    schedule();
  }
  function stop() {
    running = false;
    if (handle !== null) cancel(handle);
    handle = null;
    pauses++;
    onStop?.();
  }
  function tick(now) {
    handle = null;
    const step = frameStep(now, previous);
    previous = now;
    let finished = false;
    // A frame that throws stops the loop instead of failing 60 times a second.
    // The next change of conditions tries again.
    try { frame(now, step); finished = true; } finally { if (!finished && running) stop(); }
    schedule();
  }
  function sync() {
    const next = !disposed && Object.values(state).every(Boolean);
    if (next !== running) (next ? start : stop)();
  }
  sync();
  return {
    set(name, value) { state[name] = value; sync(); },
    dispose() { disposed = true; sync(); },
    get running() { return running; },
    get disposed() { return disposed; },
    get pauses() { return pauses; },
    get conditions() { return { ...state }; },
  };
}

// The visibility the shell asks for, or null when the message is not a valid one.
export function readVisibility(data) {
  return data?.type === 'hyprweather:visibility' && typeof data.visible === 'boolean' ? data.visible : null;
}

// http:// and app:// frames share an origin with their parent. A file:// page has an
// opaque one: its messages arrive as "null" and only a wildcard target reaches it.
export function messageChannel({ protocol, host, origin }) {
  const localFile = protocol === 'file:';
  const target = protocol === 'app:' && host ? 'app://' + host : origin;
  return {
    target: localFile ? '*' : target,
    accepts: from => localFile ? from === 'null' || from === 'file://' : from === target,
  };
}
