export function makeOrbit(data) {
  const { samples, stepSeconds, periodSeconds, moonRadiusKm } = data;

  function sample(timeSeconds, position = [0, 0, 0], velocity = [0, 0, 0]) {
    const phase = ((timeSeconds % periodSeconds) + periodSeconds) % periodSeconds;
    const index = Math.min(Math.floor(phase / stepSeconds), samples.length - 1);
    const u = phase / stepSeconds - index;
    const a = samples[index];
    const b = samples[(index + 1) % samples.length];
    const u2 = u * u;
    const u3 = u2 * u;
    for (let k = 0; k < 3; k++) {
      const v0 = a[k + 3] * stepSeconds;
      const v1 = b[k + 3] * stepSeconds;
      position[k] = (2 * u3 - 3 * u2 + 1) * a[k] + (u3 - 2 * u2 + u) * v0
        + (-2 * u3 + 3 * u2) * b[k] + (u3 - u2) * v1;
      velocity[k] = ((6 * u2 - 6 * u) * (a[k] - b[k])
        + (3 * u2 - 4 * u + 1) * v0 + (3 * u2 - 2 * u) * v1) / stepSeconds;
    }
    return {
      position,
      velocity,
      altKm: Math.hypot(...position) - moonRadiusKm,
      speedKmS: Math.hypot(...velocity),
    };
  }

  return { ...data, sample };
}

export async function loadOrbit() {
  const response = await fetch(new URL('./data/gateway-nrho.json', import.meta.url));
  if (!response.ok) throw new Error('NRHO trajectory unavailable');
  return makeOrbit(await response.json());
}
