// Recognises work whose result cannot differ from the previous frame. Every check
// is exact or far below one 8-bit colour step, so skipping never changes the image.

const FIELDS = ['elevation','azimuth','coverage','exposure','wind','rain','snow','night','density','height','fog','blizzard'];
const RATE = 1.25, SETTLED = 1e-6;

// Eases the visible weather towards its target and returns whether anything moved.
// An exponential never arrives by itself; the last millionth is closed at once so
// that finished transitions really reach full night, zero rain or a clear sky.
export function approach(current, target, seconds) {
  const blend = 1 - Math.exp(-RATE * seconds);
  let moved = false;
  for (let i = 0; i < FIELDS.length; i++) {
    const field = FIELDS[i], goal = target[field];
    if (current[field] === goal) continue;
    const next = (1 - blend) * current[field] + blend * goal;
    current[field] = Math.abs(goal - next) <= SETTLED * Math.max(1, Math.abs(goal)) ? goal : next;
    moved = true;
  }
  return moved;
}

// Without coverage the cloud raymarch returns nothing. Its history refreshes every
// pixel within 16 frames; two rounds later the whole pass only copies its input.
const CLOUDLESS = 1e-6, HISTORY_FRAMES = 32;
export function createCloudGate() {
  let empty = 0;
  return coverage => {
    empty = coverage > CLOUDLESS ? 0 : Math.min(empty + 1, HISTORY_FRAMES + 1);
    return empty <= HISTORY_FRAMES;
  };
}

// Draw while something is animated, plus one frame to show the final state.
export function createDrawGate() {
  let wasActive = true;
  return active => {
    const draw = active || wasActive;
    wasActive = active;
    return draw;
  };
}

// True when any of the values differs from the previous call.
export function createChangeCheck() {
  let last = null;
  return (...values) => {
    const changed = last === null || values.length !== last.length || values.some((value, i) => !Object.is(value, last[i]));
    last = values;
    return changed;
  };
}
