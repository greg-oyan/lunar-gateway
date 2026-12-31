// Streams large maps to the graphics card a strip at a time. Sending an 8K map in one call
// stops the page for around a second; a strip per frame is not noticeable.
import * as THREE from 'three';

// Runs in a worker: decode the image and hand back rows of pixels, one strip per request.
function worker() {
  let canvas, context, bitmap, single, rows, y;
  const fail = error => postMessage({ error: String(error?.message || error) });
  async function open(job) {
    const response = await fetch(job.url);
    if (!response.ok) throw Error(`HTTP ${response.status}`);
    bitmap = await createImageBitmap(await response.blob(),
      { imageOrientation: 'flipY', colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    single = job.single;
    rows = Math.max(1, Math.floor(job.bytes / (bitmap.width * (single ? 1 : 4))));
    y = 0;
    canvas = new OffscreenCanvas(bitmap.width, rows);
    context = canvas.getContext('2d', { willReadFrequently: true });
    // Some privacy settings scramble canvas pixels; check before trusting them.
    context.fillStyle = 'rgb(18, 52, 86)';
    context.fillRect(0, 0, 8, 1);
    const probe = context.getImageData(0, 0, 8, 1).data;
    for (let i = 0; i < 32; i += 4) if (probe[i] !== 18 || probe[i + 1] !== 52 || probe[i + 2] !== 86) throw Error('canvas readback blocked');
    postMessage({ width: bitmap.width, height: bitmap.height });
  }
  function strip() {
    const { width, height } = bitmap;
    const count = Math.min(rows, height - y);
    context.drawImage(bitmap, 0, y, width, count, 0, 0, width, count);
    let data = new Uint8Array(context.getImageData(0, 0, width, count).data.buffer);
    if (single) {
      const red = new Uint8Array(width * count);
      for (let i = 0, j = 0; i < red.length; i++, j += 4) red[i] = data[j];
      data = red;
    }
    const start = y;
    y += count;
    if (y >= height) { bitmap.close(); bitmap = null; }
    postMessage({ data, start, count, last: y >= height }, [data.buffer]);
  }
  self.onmessage = ({ data: job }) => {
    if (job.url) open(job).catch(fail);
    else try { strip(); } catch (error) { fail(error); }
  };
}

export function createTextureStream(renderer) {
  const source = URL.createObjectURL(new Blob([`(${worker})()`], { type: 'text/javascript' }));
  const thread = new Worker(source);
  URL.revokeObjectURL(source);
  const waiting = [];
  let settle = null;
  const answer = (error, message) => { const next = settle; settle = null; next?.(error, message); };
  thread.onmessage = ({ data }) => answer(data.error && Error(data.error), data);
  thread.onerror = event => answer(Error(event.message || 'texture worker failed'));
  const ask = job => new Promise((resolve, reject) => {
    settle = (error, message) => { if (error) reject(error); else resolve(message); };
    thread.postMessage(job);
  });
  const reserved = new Map();
  function allocate(width, height, { srgb, single, anisotropy = 1 }) {
    const map = new THREE.FramebufferTexture(width, height); // Storage only; no pixels are sent.
    map.format = single ? THREE.RedFormat : THREE.RGBAFormat;
    map.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    map.wrapS = THREE.RepeatWrapping;
    map.magFilter = THREE.LinearFilter;
    map.minFilter = THREE.LinearMipmapLinearFilter;
    map.anisotropy = anisotropy;
    map.flipY = false;
    map.unpackAlignment = 1;
    renderer.initTexture(map);
    return map;
  }
  function fillMips(map) {
    const gl = renderer.getContext();
    renderer.state.bindTexture(gl.TEXTURE_2D, renderer.properties.get(map).__webglTexture);
    gl.generateMipmap(gl.TEXTURE_2D);
    renderer.state.unbindTexture();
  }
  const nextFrame = () => new Promise(resolve => waiting.push(resolve));

  return {
    // Called once per drawn frame.
    tick() { waiting.shift()?.(); },
    // The driver blanks a new texture when it is first touched, which can take a tenth of a
    // second at these sizes. Reserving behind the loading screen gets that over with.
    reserve(url, width, height, options) {
      const map = allocate(width, height, options);
      fillMips(map);
      reserved.set(url, map);
    },
    // One map at a time; resolves with a finished texture.
    async load(url, { srgb = false, single = false, anisotropy = 1, bytes = 2 ** 21 } = {}) {
      const { width, height } = await ask({ url: new URL(url, document.baseURI).href, single, bytes });
      const map = reserved.get(url) ?? allocate(width, height, { srgb, single, anisotropy });
      if (map.image.width !== width || map.image.height !== height) throw Error(`${url} is not the expected size`);
      const position = new THREE.Vector2();
      for (let last = false; !last;) {
        const strip = await ask({});
        await nextFrame();
        position.y = strip.start;
        renderer.copyTextureToTexture(position, new THREE.DataTexture(strip.data, width, strip.count, map.format), map);
        last = strip.last;
      }
      await nextFrame();
      fillMips(map);
      await nextFrame();
      return map;
    },
    close() { thread.terminate(); },
  };
}
