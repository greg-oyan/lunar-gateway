// Post-processing for the simulation: bloom, SMAA, ACES tone mapping and sRGB output.
// Same maths as EffectComposer's Render → UnrealBloom → SMAA → Output chain, but the last
// three full-screen steps run as one, and the Milky Way is added there too instead of being
// painted across the whole frame first. Integrated graphics chips struggle with full-screen writes.
import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js';

const finalVertex = `
  uniform mat4 unproject; uniform mat3 toSky;
  varying vec2 vUv; varying vec3 vRay;
  void main() {
    vUv = uv;
    vRay = toSky * (unproject * vec4(position.xy, 1.0, 1.0)).xyz;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }`;
const finalFragment = `
  uniform sampler2D sceneTex, bloomTex, weightTex, skyTex;
  uniform vec2 texel; uniform vec3 skyColor;
  varying vec2 vUv; varying vec3 vRay;
  vec3 colorAt(vec2 uv, vec3 sky) {
    vec4 drawn = texture2D(sceneTex, uv); // Alpha is how much of the sky is covered.
    return drawn.rgb + sky * (1.0 - clamp(drawn.a, 0.0, 1.0)) + texture2D(bloomTex, uv).rgb;
  }
  void main() {
    vec3 ray = normalize(vRay);
    vec2 skyUv = vec2(atan(ray.z, -ray.x) / 6.283185307, asin(clamp(ray.y, -1.0, 1.0)) / 3.141592654 + 0.5);
    vec3 sky = textureLod(skyTex, skyUv, 0.0).rgb * skyColor;
    vec3 color = colorAt(vUv, sky);
    // SMAA neighbourhood blending.
    vec4 a;
    a.xz = texture2D(weightTex, vUv).xz;
    a.y = texture2D(weightTex, vUv - vec2(0.0, texel.y)).g;
    a.w = texture2D(weightTex, vUv + vec2(texel.x, 0.0)).a;
    if (dot(a, vec4(1.0)) >= 1e-5) {
      vec2 offset = vec2(a.a > a.b ? a.a : -a.b, a.g > a.r ? -a.g : a.r);
      if (abs(offset.x) > abs(offset.y)) offset.y = 0.0; else offset.x = 0.0;
      vec3 other = colorAt(vUv + sign(offset) * texel, sky);
      color = pow(mix(pow(color, vec3(2.2)), pow(other, vec3(2.2)), max(abs(offset.x), abs(offset.y))), vec3(1.0 / 2.2));
    }
    gl_FragColor = vec4(color, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;

async function finished(gl) {
  const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  gl.flush();
  for (let waited = 0; waited < 5000; waited += 8) {
    const state = gl.clientWaitSync(fence, 0, 0);
    if (state !== gl.TIMEOUT_EXPIRED) break;
    await new Promise(resolve => setTimeout(resolve, 8));
  }
  gl.deleteSync(fence);
}

export function createCinematic(renderer, scene, camera, backdrop, { strength, radius, threshold }) {
  const size = renderer.getDrawingBufferSize(new THREE.Vector2());
  const frame = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType });
  const bloom = new UnrealBloomPass(size, strength, radius, threshold);
  // The final shader adds the bloom, so the pass does not need to blend it over the frame.
  bloom.blendMaterial.visible = false;
  const smaa = new SMAAPass(size.x, size.y);
  // Edges are 0 or 1 and weights come from an 8-bit table, so 8-bit targets hold them.
  smaa.edgesRT.texture.type = smaa.weightsRT.texture.type = THREE.UnsignedByteType;
  const material = new THREE.ShaderMaterial({
    uniforms: {
      sceneTex: { value: frame.texture }, bloomTex: { value: bloom.renderTargetsHorizontal[0].texture },
      weightTex: { value: smaa.weightsRT.texture }, texel: { value: new THREE.Vector2() },
      skyTex: { value: null }, skyColor: { value: backdrop.material.color },
      unproject: { value: new THREE.Matrix4() }, toSky: { value: new THREE.Matrix3() },
    },
    vertexShader: finalVertex, fragmentShader: finalFragment, depthTest: false, depthWrite: false,
  });
  const { uniforms } = material, toSky = new THREE.Matrix4();
  const quad = new FullScreenQuad(material);
  renderer.setClearColor(0x000000, 0);
  // Added light must not count as covering the sky.
  scene.traverse(({ material: own }) => {
    if (own?.blending !== THREE.AdditiveBlending) return;
    Object.assign(own, { blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneFactor,
      blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor });
  });
  const pass = (passMaterial, target) => {
    quad.material = passMaterial;
    renderer.setRenderTarget(target);
    if (target) renderer.clear();
    quad.render(renderer);
  };

  function resize() {
    renderer.getDrawingBufferSize(size);
    if (size.x === frame.width && size.y === frame.height && uniforms.texel.value.x) return;
    frame.setSize(size.x, size.y);
    bloom.setSize(size.x, size.y);
    smaa.setSize(size.x, size.y);
    uniforms.texel.value.set(1 / size.x, 1 / size.y);
  }
  resize();

  function render() {
    const shown = backdrop.visible;
    backdrop.visible = false;
    renderer.setRenderTarget(frame);
    renderer.render(scene, camera);
    backdrop.visible = shown;
    uniforms.skyTex.value = backdrop.material.map;
    uniforms.unproject.value.copy(camera.projectionMatrixInverse);
    toSky.copy(backdrop.matrixWorld).invert().multiply(camera.matrixWorld);
    uniforms.toSky.value.setFromMatrix4(toSky);
    bloom.render(renderer, null, frame, 0, false);
    smaa.uniformsEdges.tDiffuse.value = frame.texture;
    pass(smaa.materialEdges, smaa.edgesRT);
    pass(smaa.materialWeights, smaa.weightsRT);
    pass(material, null);
  }

  // Compile every shader and upload every texture behind the loading screen, including the
  // ones that are not in view yet, so nothing has to be prepared mid-flight.
  async function warmUp() {
    renderer.setRenderTarget(frame);
    const ready = renderer.compileAsync(scene, camera);
    renderer.setRenderTarget(null);
    await Promise.race([ready, new Promise(resolve => setTimeout(resolve, 8000))]);
    const saved = [];
    scene.traverse(item => {
      if (item.isLight) return;
      saved.push([item, item.visible, item.frustumCulled]);
      item.visible = true;
      item.frustumCulled = false;
    });
    render();
    for (const [item, visible, culled] of saved) { item.visible = visible; item.frustumCulled = culled; }
    // Commands only queue up; wait until the graphics card has worked through them.
    for (let i = 0; i < 3; i++) { render(); await finished(renderer.getContext()); }
  }

  return { render, resize, warmUp };
}
