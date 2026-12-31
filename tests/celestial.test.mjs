import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import test from 'node:test';

const textures = new URL('../suite-assets/vendor/textures/', import.meta.url);

test('Every texture the simulation asks for is in the repository', async () => {
  const source = await readFile(new URL('../suite-assets/celestial.js', import.meta.url), 'utf8');
  const files = [...source.matchAll(/'([a-z_0-9]+\.(?:webp|bin))'/g)].map(match => match[1]);
  files.push('earth_clouds_4k.webp', 'earth_clouds_8k.webp');
  assert.ok(files.length > 14);
  for (const file of files) assert.ok((await stat(new URL(file, textures))).size > 1000, file);
});

test('The star catalogue starts with Sirius in its real position', async () => {
  const data = await readFile(new URL('stars.bin', textures));
  assert.equal(data.length / 8, 41411);
  const [x, y, z] = [0, 2, 4].map(offset => data.readInt16LE(offset) / 32767);
  const latitude = Math.asin(y) * 180 / Math.PI;
  const longitude = (Math.atan2(-z, x) * 180 / Math.PI + 360) % 360;
  assert.ok(Math.abs(latitude + 39.6) < 0.2, `ecliptic latitude ${latitude}`);
  assert.ok(Math.abs(longitude - 104.1) < 0.2, `ecliptic longitude ${longitude}`);
});
