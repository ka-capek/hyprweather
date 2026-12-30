const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
export const mix = (a, b, t) => a + (b - a) * t;
export function smooth(a, b, value) {
  const t = clamp((value - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

// Lab art direction, not astronomy. Both lenses keep every ray above the horizon.
export function framingSettings(mode) {
  const fov = mode === 'wide' ? 58 : 38;
  return { fov, tilt: fov / 2 + 12 };
}

// The render loop passes its own `out`, so a frame creates no garbage.
export function lightComposition(elevation, azimuth, night, blizzard, snow, out = { lightColor: [] }) {
  const progress = clamp((elevation + 14) / 49, 0, 1);
  // Stay off the central temperature column. A continuous arc, never random jumps.
  const side = Math.tanh(azimuth / 7);
  const x = .5 + side * (.18 + .1 * progress);
  const y = .72 + .09 * Math.sin(progress * Math.PI);
  const warmth = 1 - smooth(0, 18, elevation);
  const visibility = (1 - blizzard) * (1 - snow * .45);
  out.x = x; out.y = y; out.warmth = warmth;
  out.sun = (1 - night) * smooth(-12, -3, elevation) * visibility;
  out.moon = night * (1 - blizzard);
  out.haze = mix(.14, .96, blizzard) * smooth(0, .2, snow);
  out.extinction = mix(.009, .065, blizzard);
  out.lightColor[0] = mix(.79, 1, warmth);
  out.lightColor[1] = mix(.86, .81, warmth);
  out.lightColor[2] = mix(.97, .61, warmth);
  return out;
}
