import { readFileSync, writeFileSync } from 'node:fs';

const mu = 0.0121505856;
const distanceKm = 384400;
const moonRadiusKm = 1737.4;
const siderealDays = 27.321661;
const synodicDays = 29.530588;
const periodDays = 2 * synodicDays / 9;
const timeUnitSeconds = siderealDays * 86400 / (2 * Math.PI);
const periodSeconds = periodDays * 86400;
const halfPeriod = periodSeconds / timeUnitSeconds / 2;
const correctionSteps = 16384;
const segments = 2048;
const seed = [1.02134, -0.18162, -0.10178];
const initial = ([x, z, vy]) => [x, 0, z, 0, vy, 0];

function derivative([x, y, z, vx, vy, vz]) {
  const e = (1 - mu) / Math.hypot(x + mu, y, z) ** 3;
  const m = mu / Math.hypot(x - 1 + mu, y, z) ** 3;
  return [vx, vy, vz, 2 * vy + x - e * (x + mu) - m * (x - 1 + mu),
    -2 * vx + y * (1 - e - m), -z * (e + m)];
}

function propagate(state, duration, steps) {
  const h = duration / steps;
  for (let i = 0; i < steps; i++) {
    const a = derivative(state);
    const b = derivative(state.map((v, j) => v + h * a[j] / 2));
    const c = derivative(state.map((v, j) => v + h * b[j] / 2));
    const d = derivative(state.map((v, j) => v + h * c[j]));
    state = state.map((v, j) => v + h * (a[j] + 2 * b[j] + 2 * c[j] + d[j]) / 6);
  }
  return state;
}

function solve(matrix, rhs) {
  const rows = matrix.map((row, i) => [...row, rhs[i]]);
  for (let i = 0; i < 3; i++) {
    let pivot = i;
    for (let j = i + 1; j < 3; j++) {
      if (Math.abs(rows[j][i]) > Math.abs(rows[pivot][i])) pivot = j;
    }
    [rows[i], rows[pivot]] = [rows[pivot], rows[i]];
    const divisor = rows[i][i];
    if (Math.abs(divisor) < 1e-14) throw new Error('Singular differential correction');
    rows[i] = rows[i].map(v => v / divisor);
    for (let j = 0; j < 3; j++) {
      if (j !== i) rows[j] = rows[j].map((v, k) => v - rows[j][i] * rows[i][k]);
    }
  }
  return rows.map(row => row[3]);
}

// Two perpendicular crossings of y=0 give a full periodic orbit by reflection.
function residual(guess) {
  const [, y, , vx, , vz] = propagate(initial(guess), halfPeriod, correctionSteps);
  return [y, vx, vz];
}

let corrected = seed;
const epsilon = 1e-7;
for (let i = 0; i < 10; i++) {
  const error = residual(corrected);
  if (Math.hypot(...error) < 1e-12) break;
  const columns = corrected.map((_, j) => {
    const shifted = sign => residual(corrected.map((v, k) => k === j ? v + sign * epsilon : v));
    const plus = shifted(1);
    const minus = shifted(-1);
    return plus.map((v, k) => (v - minus[k]) / (2 * epsilon));
  });
  const delta = solve(error.map((_, j) => columns.map(column => column[j])), error);
  corrected = corrected.map((v, j) => v - delta[j]);
}
const correctionError = Math.hypot(...residual(corrected));
if (correctionError > 1e-12) throw new Error('Orbit correction did not converge');

const apo = initial(corrected);
const peri = propagate(apo, halfPeriod, correctionSteps * 2);
const roundTrip = propagate(apo, 2 * halfPeriod, correctionSteps * 4);
const closureKm = distanceKm * Math.hypot(...roundTrip.slice(0, 3).map((v, j) => v - apo[j]));
if (closureKm > 0.01) throw new Error(`Closure error: ${closureKm} km`);

const half = [];
let state = apo;
for (let i = 0; i <= segments / 2; i++) {
  half.push(i === segments / 2 ? [peri[0], 0, peri[2], 0, peri[4], 0] : state);
  if (i < segments / 2) state = propagate(state, 2 * halfPeriod / segments, 32);
}
const reflect = ([x, y, z, vx, vy, vz]) => [x, -y, z, -vx, vy, -vz];
const speedUnit = distanceKm / timeUnitSeconds;
const samples = [...half.slice(1).reverse().map(reflect), ...half.slice(0, -1)].map(
  ([x, y, z, vx, vy, vz]) => [(x - (1 - mu)) * distanceKm, z * distanceKm, -y * distanceKm,
    vx * speedUnit, vz * speedUnit, -vy * speedUnit].map(v => Number(v.toFixed(10))),
);
const altitude = row => Math.hypot(...row.slice(0, 3)) - moonRadiusKm;
const latitude = row => Math.atan2(row[1], Math.hypot(row[0], row[2])) * 180 / Math.PI;
const periluneKm = altitude(samples[0]);
const apoluneKm = altitude(samples[segments / 2]);
if (periluneKm < 1450 || periluneKm > 1510 || Math.abs(apoluneKm - 69500) > 500
    || latitude(samples[0]) < 75 || latitude(samples[segments / 2]) > -75) {
  throw new Error(`Unexpected orbital geometry: ${periluneKm} / ${apoluneKm} km`);
}

const metadata = {
  frame: 'Moon-centered Earth–Moon rotating frame, +X away from Earth, +Y north',
  columns: ['xKm', 'yKm', 'zKm', 'vxKmS', 'vyKmS', 'vzKmS'],
  mu, distanceKm, moonRadiusKm, siderealDays, synodicDays, periodSeconds, periodDays,
  segments, stepSeconds: periodSeconds / segments,
  apoluneSeed: seed, apoluneInitialState: apo, correctionSteps, correctionError, closureKm,
  periluneKm, apoluneKm,
  periluneLatitudeDeg: latitude(samples[0]), apoluneLatitudeDeg: latitude(samples[segments / 2]),
};
const output = `${JSON.stringify(metadata, null, 2).slice(0, -2)},\n  "samples": [\n${samples.map(row => `    ${JSON.stringify(row)}`).join(',\n')}\n  ]\n}\n`;
const destination = new URL('../suite-assets/data/gateway-nrho.json', import.meta.url);
if (process.argv.includes('--check')) {
  if (output !== readFileSync(destination, 'utf8')) throw new Error('NRHO table differs; regenerate without --check');
} else {
  writeFileSync(destination, output);
}
console.log(`NRHO: ${periodDays.toFixed(6)} days; perilune ${periluneKm.toFixed(2)} km / ${metadata.periluneLatitudeDeg.toFixed(2)}°; apolune ${apoluneKm.toFixed(2)} km / ${metadata.apoluneLatitudeDeg.toFixed(2)}°; closure ${(closureKm * 1000).toFixed(3)} m; ${segments} samples`);
