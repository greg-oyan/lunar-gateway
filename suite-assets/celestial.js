// Sun, Earth, Moon and star rendering for the Gateway simulation.
// Orbit math lives in nrho.js; nothing here changes positions or timing.
import * as THREE from 'three';

const TEXTURES = './suite-assets/vendor/textures/';
const OUTPUT = '#include <tonemapping_fragment>\n#include <colorspace_fragment>';

// ── Textures: 2K first so the scene opens quickly, then sharper maps ──────
const bitmapLoader = new THREE.ImageBitmapLoader();
bitmapLoader.setOptions({ imageOrientation: 'flipY', colorSpaceConversion: 'none', premultiplyAlpha: 'none' });

async function loadMap(file, { srgb = false, single = false, anisotropy = 1 } = {}) {
  const image = await bitmapLoader.loadAsync(TEXTURES + file);
  const map = new THREE.Texture(image);
  map.flipY = false;
  map.wrapS = THREE.RepeatWrapping;
  map.anisotropy = anisotropy;
  map.generateMipmaps = true;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  if (srgb) map.colorSpace = THREE.SRGBColorSpace;
  if (single) map.format = THREE.RedFormat;
  map.needsUpdate = true;
  return map;
}

const pixel = (r, g, b, srgb) => {
  const map = new THREE.DataTexture(new Uint8Array([r, g, b, 255]), 1, 1);
  if (srgb) map.colorSpace = THREE.SRGBColorSpace;
  map.needsUpdate = true;
  return map;
};

// ── Sky: NASA Milky Way plus catalogued stars, in ecliptic orientation ─────
const starVertex = `
  attribute vec2 star;
  uniform float pixelRatio;
  varying vec3 vColor;
  vec3 starColor(float bv) {
    vec3 blue = vec3(0.62, 0.75, 1.0), white = vec3(1.0, 0.98, 0.95);
    vec3 yellow = vec3(1.0, 0.87, 0.66), red = vec3(1.0, 0.69, 0.42);
    return bv < 0.3 ? mix(blue, white, smoothstep(-0.3, 0.3, bv))
      : bv < 0.9 ? mix(white, yellow, smoothstep(0.3, 0.9, bv))
      : mix(yellow, red, smoothstep(0.9, 1.9, bv));
  }
  void main() {
    float mag = star.x * 10.0 - 1.5;
    float bright = clamp((8.0 - mag) / 9.5, 0.0, 1.0);
    vColor = starColor(star.y * 2.4 - 0.4) * (0.26 + 3.6 * pow(bright, 2.2));
    gl_PointSize = (2.1 + 5.0 * pow(bright, 2.4)) * pixelRatio;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position * 5800.0, 1.0);
  }`;
const starFragment = `
  varying vec3 vColor;
  void main() {
    float d = length(gl_PointCoord - 0.5) * 2.0;
    float glow = exp(-d * d * 4.5) * smoothstep(1.0, 0.7, d);
    gl_FragColor = vec4(vColor * glow, 1.0);
    ${OUTPUT}
  }`;

export async function createSky({ pixelRatio, low }) {
  const group = new THREE.Group();
  const [milkyWay, buffer] = await Promise.all([
    loadMap('milkyway_2k.webp', { srgb: true }).catch(() => null),
    fetch(TEXTURES + 'stars.bin').then(r => { if (!r.ok) throw Error('stars'); return r.arrayBuffer(); }).catch(() => null),
  ]);
  const backdrop = new THREE.Mesh(
    new THREE.SphereGeometry(6200, 48, 24),
    new THREE.MeshBasicMaterial({ map: milkyWay, color: milkyWay ? 0xa4a8b8 : 0x020308, side: THREE.BackSide, depthWrite: false }),
  );
  backdrop.renderOrder = -3;
  group.add(backdrop);
  if (buffer) {
    // Sorted by brightness: int16 direction (x, y, z), uint8 magnitude, uint8 colour index.
    const count = low ? 15000 : buffer.byteLength / 8;
    const packed = new THREE.InterleavedBuffer(new Int16Array(buffer), 4);
    const bytes = new THREE.InterleavedBuffer(new Uint8Array(buffer), 8);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.InterleavedBufferAttribute(packed, 3, 0, true));
    geometry.setAttribute('star', new THREE.InterleavedBufferAttribute(bytes, 2, 6, true));
    geometry.setDrawRange(0, Math.min(count, buffer.byteLength / 8));
    const stars = new THREE.Points(geometry, new THREE.ShaderMaterial({
      uniforms: { pixelRatio: { value: pixelRatio } },
      vertexShader: starVertex, fragmentShader: starFragment,
      transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    stars.frustumCulled = false;
    stars.renderOrder = -2;
    group.add(stars);
  }
  return {
    group,
    setPixelRatio(ratio) { group.traverse(item => { if (item.isPoints) item.material.uniforms.pixelRatio.value = ratio; }); },
    async sharpen(load) {
      const map = await load('milkyway_4k.webp', { srgb: true });
      const old = backdrop.material.map;
      backdrop.material.map = map;
      if (!old) backdrop.material.needsUpdate = true;
      old?.dispose();
    },
  };
}

// ── Sun: true angular size, with the glare a camera would record ──────────
const discFragment = `
  varying vec2 vUv;
  void main() {
    float r = length(vUv - 0.5) * 2.0;
    float mu = sqrt(max(0.0, 1.0 - r * r));
    vec3 limb = vec3(1.0) - vec3(0.42, 0.58, 0.78) * (1.0 - mu);
    float edge = 1.0 - smoothstep(0.94, 1.0, r);
    gl_FragColor = vec4(vec3(1.0, 0.95, 0.86) * limb * 14.0, edge);
    ${OUTPUT}
  }`;
const clipVertex = `
  uniform vec2 center, size;
  varying vec2 vP;
  void main() { vP = position.xy; gl_Position = vec4(center + position.xy * size, 0.0, 1.0); }`;
const glareFragment = `
  uniform float strength;
  varying vec2 vP;
  float hash(float n) { return fract(sin(n * 127.1) * 43758.5453); }
  float rays(float a, float n, float seed) {
    float x = a * n, i = floor(x), f = fract(x);
    return mix(hash(mod(i, n) + seed), hash(mod(i + 1.0, n) + seed), f * f * (3.0 - 2.0 * f));
  }
  void main() {
    float r = length(vP), a = atan(vP.y, vP.x) / 6.2831853 + 0.5;
    float fade = smoothstep(1.0, 0.25, r);
    float core = 0.0030 / (r * r + 0.00042);
    float halo = 0.46 * exp(-r * 7.0);
    float veil = 0.085 * exp(-r * 2.6);
    float ray = pow(rays(a, 26.0, 3.0) * rays(a, 61.0, 9.0), 2.2) * 0.50 * exp(-r * 5.0);
    float streak = exp(-abs(vP.y) * 230.0) * exp(-abs(vP.x) * 4.2) * 0.55;
    vec3 color = vec3(1.0, 0.95, 0.86) * core + vec3(1.0, 0.64, 0.32) * halo
      + vec3(1.0, 0.56, 0.28) * veil + vec3(1.0, 0.84, 0.62) * ray + vec3(1.0, 0.86, 0.68) * streak;
    gl_FragColor = vec4(color * fade * strength, 1.0);
    ${OUTPUT}
  }`;
const ghostFragment = `
  uniform float strength; uniform vec3 tint; uniform float ring;
  varying vec2 vP;
  void main() {
    float r = length(vP);
    float body = smoothstep(1.0, 0.82, r) * mix(0.55, 1.0, r);
    float rim = smoothstep(0.7, 0.95, r) * smoothstep(1.0, 0.95, r);
    gl_FragColor = vec4(tint * mix(body, rim, ring) * strength, 1.0);
    ${OUTPUT}
  }`;

export function createSun() {
  const distance = 5000;
  const group = new THREE.Group();
  const disc = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: discFragment, transparent: true, depthWrite: false,
  }));
  disc.scale.setScalar(distance * Math.tan(THREE.MathUtils.degToRad(0.2665)));
  disc.renderOrder = -1;
  group.add(disc);

  const overlay = (fragmentShader, uniforms) => {
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      uniforms: { center: { value: new THREE.Vector2() }, size: { value: new THREE.Vector2() }, strength: { value: 0 }, ...uniforms },
      vertexShader: clipVertex, fragmentShader,
      transparent: true, blending: THREE.AdditiveBlending, depthTest: false, depthWrite: false,
    }));
    mesh.frustumCulled = false;
    mesh.renderOrder = 50;
    group.add(mesh);
    return mesh;
  };
  const glare = overlay(glareFragment, {});
  const ghosts = [
    [0.45, 0.030, 0x86a8e0, 0.050, 0], [0.62, 0.014, 0xffffff, 0.045, 0],
    [1.28, 0.052, 0xffb46a, 0.026, 0], [1.62, 0.105, 0x7fb6ff, 0.016, 1], [1.95, 0.034, 0xffd9a0, 0.030, 0],
  ].map(([along, size, color, power, ring]) => ({ along, size, power,
    mesh: overlay(ghostFragment, { tint: { value: new THREE.Color(color) }, ring: { value: ring } }) }));

  const ndc = new THREE.Vector3(), toSun = new THREE.Vector3(), toBody = new THREE.Vector3(), forward = new THREE.Vector3();
  const caster = new THREE.Raycaster();
  let visible = 1, stationBlocks = false, lastCast = -Infinity;

  return {
    group, disc,
    // bodies: [{ position, radius }]; station: hides the glare when a module covers the Sun.
    update(camera, direction, bodies, station, now, dt) {
      group.position.set(0, 0, 0);
      disc.position.copy(camera.position).addScaledVector(direction, distance);
      disc.quaternion.copy(camera.quaternion);
      camera.updateMatrixWorld();
      toSun.copy(direction);
      let clear = 1;
      for (const { position, radius } of bodies) {
        toBody.subVectors(position, camera.position);
        const range = toBody.length();
        if (range <= radius) continue;
        const separation = toBody.divideScalar(range).angleTo(toSun);
        const angular = Math.asin(radius / range);
        clear *= THREE.MathUtils.smoothstep(separation, angular - 0.0048, angular + 0.0048);
      }
      if (now - lastCast > 90) {
        lastCast = now;
        stationBlocks = false;
        if (station?.visible && station.position.distanceToSquared(camera.position) < 100) {
          caster.set(camera.position, toSun);
          caster.camera = camera;
          stationBlocks = caster.intersectObject(station, true).some(hit => hit.object.isMesh && hit.object.visible);
        }
      }
      if (stationBlocks) clear *= 0.05;
      visible += (clear - visible) * Math.min(1, (dt || 0.016) * 14);
      camera.getWorldDirection(forward);
      const facing = forward.dot(toSun);
      ndc.copy(disc.position).project(camera);
      const edge = Math.max(Math.abs(ndc.x), Math.abs(ndc.y));
      const onScreen = facing > 0 ? 1 - THREE.MathUtils.smoothstep(edge, 1.0, 1.55) : 0;
      const zoom = Math.min(2.4, Math.tan(THREE.MathUtils.degToRad(27.5)) / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)));
      const show = visible * onScreen;
      glare.visible = show > 0.003;
      glare.material.uniforms.center.value.set(ndc.x, ndc.y);
      glare.material.uniforms.size.value.set(0.92 * zoom / camera.aspect, 0.92 * zoom);
      glare.material.uniforms.strength.value = show;
      const ghostShow = visible * (facing > 0 ? 1 - THREE.MathUtils.smoothstep(edge, 0.75, 1.05) : 0);
      for (const { mesh, along, size, power } of ghosts) {
        mesh.visible = ghostShow > 0.01;
        mesh.material.uniforms.center.value.set(ndc.x * (1 - along), ndc.y * (1 - along));
        mesh.material.uniforms.size.value.set(size / camera.aspect, size);
        mesh.material.uniforms.strength.value = ghostShow * power;
      }
    },
  };
}

// ── Earth: surface, clouds with shadows, city lights and atmosphere ───────
const earthVertex = `
  varying vec2 vUv; varying vec3 vN, vPos;
  void main() {
    vUv = uv;
    vN = normalize(mat3(modelMatrix) * normal);
    vec4 world = modelMatrix * vec4(position, 1.0);
    vPos = world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
  }`;
const earthFragment = `
  uniform sampler2D dayTex, nightTex, cloudTex, surfaceTex;
  uniform vec3 sunDir; uniform float cloudOff; uniform vec2 cloudTexel;
  varying vec2 vUv; varying vec3 vN, vPos;
  float hash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
  float noise(vec3 x) {
    vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x), mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
      mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x), mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z);
  }
  float cloudAt(vec2 uv) { return texture2D(cloudTex, uv + vec2(cloudOff, 0.0)).r; }
  void main() {
    vec3 N = normalize(vN), V = normalize(cameraPosition - vPos), L = sunDir;
    vec3 east = normalize(cross(vec3(0.0, 1.0, 0.0), N) + vec3(1e-5, 0.0, 0.0)), north = cross(N, east);
    float ndl = dot(N, L), ndv = max(dot(N, V), 0.0);
    float cosLat = max(0.08, sqrt(max(0.0, 1.0 - N.y * N.y)));

    vec3 surf = texture2D(surfaceTex, vUv).rgb;
    float ocean = surf.b;
    vec3 ground = texture2D(dayTex, vUv).rgb;
    ground = mix(ground * 0.92, vec3(0.008, 0.026, 0.066) + ground * 0.16, ocean);

    // Clouds: shape, a little sub-pixel detail when close, and soft relief.
    float raw = cloudAt(vUv);
    vec3 wp = N * 340.0 + vec3(cloudOff * 900.0, 0.0, 0.0);
    vec2 step2 = vec2(min(fwidth(vUv.x), fwidth(fract(vUv.x + 0.5))), fwidth(vUv.y));
    float texels = length(step2 / cloudTexel);
    float close = 1.0 - smoothstep(0.25, 0.9, texels);
    float detail = close > 0.0 ? (noise(wp) * 0.6 + noise(wp * 2.7) * 0.4 - 0.5) * close : 0.0;
    float cloud = smoothstep(0.03, 0.88, raw + detail * 0.22 * smoothstep(0.02, 0.4, raw));
    vec2 st = cloudTexel * max(1.0, texels);
    vec2 slope = vec2((cloudAt(vUv + vec2(st.x, 0.0)) - cloudAt(vUv - vec2(st.x, 0.0))) , cloudAt(vUv + vec2(0.0, st.y)) - cloudAt(vUv - vec2(0.0, st.y)));
    float far = smoothstep(2.0, 12.0, texels);
    vec3 cloudN = normalize(N - (east * slope.x + north * slope.y) * 0.9 * (1.0 - far));

    // Cloud shadows fall away from the Sun, longer near the terminator.
    vec2 away = vec2(dot(L, east) / cosLat, dot(L, north) * 2.0) / 6.2831853;
    float shadow = smoothstep(0.05, 0.9, cloudAt(vUv + away * 0.0075 / max(0.16, ndl)));

    vec3 groundN = normalize(N + (east * (surf.r - 0.502) + north * (surf.g - 0.502)) * 1.4 * (1.0 - ocean));
    float lightGround = max(0.0, dot(groundN, L)) * smoothstep(-0.02, 0.10, ndl);
    float lightCloud = max(0.0, dot(cloudN, L) * 0.86 + 0.14) * smoothstep(-0.10, 0.12, ndl);
    vec3 sunlight = mix(vec3(1.0, 0.42, 0.17), vec3(1.0, 0.975, 0.94), smoothstep(-0.04, 0.34, ndl)) * 1.22;

    vec3 H = normalize(L + V);
    float glint = pow(max(dot(N, H), 0.0), 420.0) * 0.55 + pow(max(dot(N, H), 0.0), 60.0) * 0.10;
    vec3 color = ground * sunlight * lightGround * (1.0 - 0.62 * shadow);
    color += sunlight * glint * ocean * (1.0 - cloud) * smoothstep(0.0, 0.2, ndl);
    vec3 cloudColor = vec3(0.80, 0.83, 0.87) * sunlight * lightCloud * mix(0.80, 1.0, cloud);
    color = mix(color, cloudColor, cloud * 0.94);

    // Night side: city lights only, dimmed under cloud.
    float night = 1.0 - smoothstep(-0.16, 0.05, ndl);
    vec3 city = texture2D(nightTex, vUv).rgb;
    city = max(vec3(0.0), city - 0.020) * vec3(1.0, 0.80, 0.52);
    color += city * 2.6 * night * (1.0 - cloud * 0.8);
    color += vec3(0.0050, 0.0072, 0.0125) * (0.35 + cloud);

    // Air scatters blue light toward the limb and warms along the terminator.
    float limb = pow(1.0 - ndv, 2.6);
    float lit = smoothstep(-0.16, 0.42, ndl);
    vec3 air = mix(vec3(0.62, 0.27, 0.13), vec3(0.20, 0.44, 0.98), smoothstep(-0.08, 0.26, ndl));
    color = color * (1.0 - 0.45 * limb * lit) + air * lit * (0.030 + 0.62 * limb);
    gl_FragColor = vec4(color, 1.0);
    ${OUTPUT}
  }`;
const airFragment = `
  uniform vec3 sunDir, center; uniform float inner, outer;
  varying vec3 vPos;
  void main() {
    vec3 ray = normalize(vPos - cameraPosition), toC = center - cameraPosition;
    vec3 nearest = cameraPosition + ray * dot(toC, ray) - center;
    // The depth buffer cannot separate the shell from Earth at lunar distance, so cut it here.
    if (length(nearest) < inner) discard;
    float h = clamp((length(nearest) - inner) / (outer - inner), 0.0, 1.0);
    float ndl = dot(normalize(nearest), sunDir);
    float density = exp(-h * 4.6) * (1.0 - h) * (1.0 - h);
    float lit = smoothstep(-0.26, 0.30, ndl);
    vec3 tint = mix(vec3(1.0, 0.40, 0.15), vec3(0.25, 0.53, 1.0), smoothstep(-0.14, 0.24, ndl + h * 0.22));
    float forward = pow(max(dot(ray, sunDir), 0.0), 10.0);
    vec3 color = tint * density * lit * (0.95 + 1.9 * forward);
    gl_FragColor = vec4(color, 1.0);
    ${OUTPUT}
  }`;

export async function createEarth({ radius, sunDirection, anisotropy, low }) {
  const options = { anisotropy };
  const [day, night, clouds, surface] = await Promise.all([
    loadMap('earth_day_2k.webp', { ...options, srgb: true }).catch(() => pixel(24, 58, 108, true)),
    loadMap('earth_night_2k.webp', { ...options, srgb: true }).catch(() => pixel(0, 0, 0, true)),
    loadMap('earth_clouds_2k.webp', { ...options, single: true }).catch(() => pixel(0, 0, 0)),
    loadMap('earth_surface_2k.webp', options).catch(() => pixel(128, 128, 0)),
  ]);
  const uniforms = {
    dayTex: { value: day }, nightTex: { value: night }, cloudTex: { value: clouds }, surfaceTex: { value: surface },
    sunDir: { value: sunDirection }, cloudOff: { value: 0 }, cloudTexel: { value: new THREE.Vector2(1 / 2048, 1 / 1024) },
  };
  const mesh = new THREE.Mesh(
    new THREE.SphereGeometry(radius, low ? 96 : 192, low ? 48 : 96),
    new THREE.ShaderMaterial({ uniforms, vertexShader: earthVertex, fragmentShader: earthFragment }),
  );
  const outer = radius * 1.028;
  const air = new THREE.Mesh(
    new THREE.SphereGeometry(outer * 1.004, low ? 96 : 192, low ? 48 : 96),
    new THREE.ShaderMaterial({
      uniforms: { sunDir: { value: sunDirection }, center: { value: mesh.position }, inner: { value: radius * 0.999 }, outer: { value: outer } },
      vertexShader: 'varying vec3 vPos; void main() { vec4 w = modelMatrix * vec4(position, 1.0); vPos = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
      fragmentShader: airFragment, side: THREE.BackSide, transparent: true,
      blending: THREE.AdditiveBlending, depthWrite: false,
    }),
  );
  mesh.add(air);
  const swap = (name, map) => { uniforms[name].value.dispose(); uniforms[name].value = map; };
  return {
    mesh, uniforms,
    async sharpen(load, maxSize) {
      swap('dayTex', await load('earth_day_4k.webp', { ...options, srgb: true }));
      swap('nightTex', await load('earth_night_4k.webp', { ...options, srgb: true }));
      const size = maxSize >= 8192 ? 8 : 4;
      const map = await load(`earth_clouds_${size}k.webp`, { ...options, single: true });
      swap('cloudTex', map);
      uniforms.cloudTexel.value.set(1 / (size * 1024), 1 / (size * 512));
    },
  };
}

// ── Moon: NASA LRO colour and laser-altimeter relief ──────────────────────
export async function createMoon({ radius, anisotropy, low }) {
  const [map, normalMap] = await Promise.all([
    loadMap('moon_color_2k.webp', { anisotropy, srgb: true }).catch(() => null),
    loadMap('moon_normal_2k.webp', { anisotropy }).catch(() => null),
  ]);
  const material = new THREE.MeshStandardMaterial({
    map, normalMap, normalScale: new THREE.Vector2(1.25, 1.25), color: map ? 0xd3d6de : 0x8c8a86, roughness: 1, metalness: 0,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(radius, low ? 96 : 192, low ? 48 : 96), material);
  mesh.rotation.y = Math.PI; // The near side always faces Earth, which sits on −X.
  return {
    mesh,
    async sharpen(load) {
      const maps = {
        map: await load('moon_color_4k.webp', { anisotropy, srgb: true }),
        normalMap: await load('moon_normal_4k.webp', { anisotropy }),
      };
      for (const [name, map] of Object.entries(maps)) {
        const old = material[name];
        material[name] = map;
        if (!old) material.needsUpdate = true;
        old?.dispose();
      }
    },
  };
}

// ── Station fill: soft reflections of sunlit Moon, Earth and Sun ───────────
export function lightStation(renderer, station, sunDirection) {
  const scene = new THREE.Scene();
  const add = (geometry, color, power, position) => {
    const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(power), side: THREE.DoubleSide }));
    mesh.position.copy(position);
    scene.add(mesh);
  };
  add(new THREE.SphereGeometry(60, 24, 12), 0x141a26, 0.55, new THREE.Vector3());
  add(new THREE.SphereGeometry(4.5, 24, 12), 0xfff1dc, 34, sunDirection.clone().multiplyScalar(40));
  add(new THREE.SphereGeometry(13, 24, 12), 0xa8a59f, 0.75, new THREE.Vector3(6, -34, -10));
  add(new THREE.SphereGeometry(5, 24, 12), 0x6da2e6, 1.6, new THREE.Vector3(-42, 6, 0));
  const generator = new THREE.PMREMGenerator(renderer);
  const target = generator.fromScene(scene, 0.035);
  generator.dispose();
  scene.traverse(item => { item.geometry?.dispose(); item.material?.dispose(); });
  station.traverse(item => {
    for (const material of [item.material].flat()) {
      if (material?.isMeshStandardMaterial) { material.envMap = target.texture; material.envMapIntensity = 0.62; material.needsUpdate = true; }
    }
  });
}

// ── Sharper maps, one after another, without interrupting the animation ───
export function reserveSharpMaps(stream, maxSize, anisotropy) {
  const globe = { anisotropy }, color = { anisotropy, srgb: true };
  const maps = { 'moon_color_4k.webp': color, 'moon_normal_4k.webp': globe, 'milkyway_4k.webp': { srgb: true },
    'earth_day_4k.webp': color, 'earth_night_4k.webp': color };
  for (const [file, options] of Object.entries(maps)) stream.reserve(TEXTURES + file, 4096, 2048, options);
  const size = maxSize >= 8192 ? 8 : 4;
  stream.reserve(`${TEXTURES}earth_clouds_${size}k.webp`, size * 1024, size * 512, { anisotropy, single: true });
}

export async function sharpenAll({ moon, sky, earth }, stream, maxSize) {
  // Without a worker or readable canvas, fall back to sending each map whole.
  const load = (file, options) => stream.load(TEXTURES + file, options).catch(() => loadMap(file, options));
  await moon.sharpen(load);
  await sky.sharpen(load);
  await earth.sharpen(load, maxSize);
  stream.close();
}
