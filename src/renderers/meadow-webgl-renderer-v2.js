import { buildMeadowMeshData } from "./meadow-mesh-builder-v2.js";
import { MEADOW_RENDER_PLAN_SCHEMA } from "../render-contract/meadow-render-plan-v2.js";

export const MEADOW_WEBGL_RENDERER_V2_VERSION = "0.2.1";
const SHADOW_SIZE = 2048;
const SHADOW_AMBIENT = 0.42;
const SHADOW_BIAS = 0.00065;
const SHADOW_SLOPE_BIAS = 0.0024;
const SHADOW_RADIUS = 1.15;

function finite(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function clamp(value, min = 0, max = 1) {
  return Math.min(max, Math.max(min, finite(value, min)));
}

function hex(color, fallback = "#ffffff") {
  const source = /^#[0-9a-f]{6}$/i.test(String(color)) ? String(color) : fallback;
  const value = source.slice(1);
  return [0, 2, 4].map((index) => parseInt(value.slice(index, index + 2), 16) / 255);
}

function subtract(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function cross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0]
  ];
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function normalize(vector, fallback = [0, 1, 0]) {
  const magnitude = Math.hypot(vector[0], vector[1], vector[2]);
  return magnitude > 0.00001 ? vector.map((component) => component / magnitude) : fallback;
}

function perspective(fov, aspect, near, far) {
  const scale = 1 / Math.tan((fov * Math.PI / 180) / 2);
  const range = 1 / (near - far);
  return [
    scale / aspect, 0, 0, 0,
    0, scale, 0, 0,
    0, 0, (far + near) * range, -1,
    0, 0, 2 * far * near * range, 0
  ];
}

function lookAt(eye, center, up) {
  const z = normalize(subtract(eye, center), [0, 0, 1]);
  const x = normalize(cross(up, z), [1, 0, 0]);
  const y = cross(z, x);
  return [
    x[0], y[0], z[0], 0,
    x[1], y[1], z[1], 0,
    x[2], y[2], z[2], 0,
    -dot(x, eye), -dot(y, eye), -dot(z, eye), 1
  ];
}

function multiplyMatrices(a, b) {
  const output = Array(16).fill(0);
  for (let row = 0; row < 4; row += 1) {
    for (let column = 0; column < 4; column += 1) {
      for (let index = 0; index < 4; index += 1) {
        output[column * 4 + row] += a[index * 4 + row] * b[column * 4 + index];
      }
    }
  }
  return output;
}

// Fit an orthographic light volume to every actual scene vertex's bounding box.
// The matrix is camera-independent, so walking cannot move the shadow texels.
function shadowMatrix(mesh, lightDirection) {
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < mesh.positions.length; i += 3) {
    for (let axis = 0; axis < 3; axis++) {
      low[axis] = Math.min(low[axis], mesh.positions[i + axis]);
      high[axis] = Math.max(high[axis], mesh.positions[i + axis]);
    }
  }
  const center = low.map((value, axis) => (value + high[axis]) * 0.5);
  const direction = normalize(lightDirection);
  const distance = Math.hypot(...subtract(high, low)) + 10;
  const eye = center.map((value, axis) => value + direction[axis] * distance);
  const up = Math.abs(direction[1]) > 0.98 ? [0, 0, 1] : [0, 1, 0];
  const view = lookAt(eye, center, up);
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const x of [low[0], high[0]]) for (const y of [low[1], high[1]]) for (const z of [low[2], high[2]]) {
    const v = [x, y, z];
    for (let axis = 0; axis < 3; axis++) {
      const value = v[0] * view[axis] + v[1] * view[4 + axis] + v[2] * view[8 + axis] + view[12 + axis];
      min[axis] = Math.min(min[axis], value);
      max[axis] = Math.max(max[axis], value);
    }
  }
  // Reserve space for procedural wind and filter taps at the boundary.
  const left = min[0] - 3, right = max[0] + 3;
  const bottom = min[1] - 3, top = max[1] + 3;
  const near = -max[2] - 3, far = -min[2] + 3;
  return new Float32Array(multiplyMatrices([
    2 / (right - left), 0, 0, 0,
    0, 2 / (top - bottom), 0, 0,
    0, 0, -2 / (far - near), 0,
    -(right + left) / (right - left), -(top + bottom) / (top - bottom), -(far + near) / (far - near), 1
  ], view));
}

const WIND_GLSL = `
    highp vec3 windPosition() {
      highp float phase = uTime * (1.18 + uWindGust * 0.34) + aWind.y * 6.2831853 + (aPosition.x + aPosition.z) * 0.052;
      highp float gust = sin(phase) * 0.72 + sin(phase * 0.47 + 1.7) * 0.28;
      highp vec3 windOffset = vec3(uWindDirection.x, 0.0, uWindDirection.y) * gust * uWindStrength * aWind.x;
      return aPosition + windOffset;
    }
`;

function createShader(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const message = gl.getShaderInfoLog(shader) || "unknown shader compile error";
    gl.deleteShader(shader);
    throw new Error(message);
  }
  return shader;
}

function createProgram(gl) {
  const vertexSource = `
    attribute highp vec3 aPosition;
    attribute vec3 aNormal;
    attribute vec3 aColor;
    attribute float aOutline;
    attribute highp vec2 aWind;

    uniform highp mat4 uViewProjection;
    uniform highp mat4 uShadowMatrix;
    uniform highp float uTime;
    uniform highp vec2 uWindDirection;
    uniform highp float uWindStrength;
    uniform highp float uWindGust;
    uniform float uOutlinePass;
    uniform float uOutlineWidth;

    varying vec3 vNormal;
    varying vec3 vColor;
    varying float vOutlineWeight;
    varying highp float vDepth;
    varying highp vec4 vShadowClip;

    ${WIND_GLSL}
    void main() {
      highp vec3 position = windPosition();
      vShadowClip = uShadowMatrix * vec4(position, 1.0);
      if (uOutlinePass > 0.5) {
        position += normalize(aNormal) * aOutline * uOutlineWidth;
      }
      highp vec4 clip = uViewProjection * vec4(position, 1.0);
      gl_Position = clip;
      vNormal = aNormal;
      vColor = aColor;
      vOutlineWeight = aOutline;
      vDepth = clip.w;
    }
  `;

  const fragmentSource = `
    precision mediump float;

    varying vec3 vNormal;
    varying vec3 vColor;
    varying float vOutlineWeight;
    varying highp float vDepth;
    varying highp vec4 vShadowClip;

    uniform vec3 uLightDirection;
    uniform vec3 uRimColor;
    uniform vec3 uOutlineColor;
    uniform vec3 uFogColor;
    uniform float uRimStrength;
    uniform float uOutlinePass;
    uniform highp sampler2D uShadowMap;
    uniform highp vec3 uShadowPlaneX;
    uniform highp vec3 uShadowPlaneY;
    uniform highp vec3 uShadowPlaneZ;
    uniform highp float uShadowTexel;

    highp float readDepth(highp vec2 uv) {
      highp vec2 encoded = texture2D(uShadowMap, uv).rg;
      return encoded.x + encoded.y / 255.0;
    }
    float shadowVisibility(vec3 normal) {
      highp vec3 coord = vShadowClip.xyz / vShadowClip.w * 0.5 + 0.5;
      if (coord.x <= 0.0 || coord.x >= 1.0 || coord.y <= 0.0 || coord.y >= 1.0 || coord.z <= 0.0 || coord.z >= 1.0) return 1.0;
      highp float bias = ${SHADOW_BIAS} + ${SHADOW_SLOPE_BIAS} * (1.0 - abs(dot(normal, normalize(uLightDirection))));
      // Correct the comparison depth at each sample's texel center on the receiver plane.
      // This prevents false occlusion on sloped surfaces without excessive global bias.
      highp vec3 plane = vec3(dot(normal, uShadowPlaneX), dot(normal, uShadowPlaneY), dot(normal, uShadowPlaneZ));
      highp vec2 slope = abs(plane.z) > 0.001 ? clamp(-plane.xy / plane.z, -4.0, 4.0) : vec2(0.0);
      float visibility = 0.0;
      for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) {
        highp vec2 offset = vec2(float(x), float(y)) * uShadowTexel * ${SHADOW_RADIUS.toFixed(2)};
        highp vec2 uv = (floor((coord.xy + offset) / uShadowTexel) + 0.5) * uShadowTexel;
        highp float receiverDepth = coord.z + dot(slope, uv - coord.xy);
        visibility += step(receiverDepth - bias, readDepth(uv));
      }
      return visibility / 9.0;
    }

    void main() {
      if (uOutlinePass > 0.5) {
        if (vOutlineWeight < 0.006) discard;
        gl_FragColor = vec4(uOutlineColor, 1.0);
        return;
      }

      vec3 normal = normalize(vNormal);
      float light = dot(normal, normalize(uLightDirection)) * 0.5 + 0.5;
      float cel = light < 0.2 ? 0.48 : light < 0.47 ? 0.72 : light < 0.76 ? 0.98 : 1.15;
      float rim = smoothstep(0.28, 0.92, 1.0 - abs(normal.z)) * uRimStrength;
      float visibility = shadowVisibility(normal);
      float illumination = mix(${SHADOW_AMBIENT}, 1.0, visibility);
      vec3 shaded = (vColor * cel + uRimColor * rim) * illumination;
      float fog = smoothstep(12.0, 120.0, vDepth) * 0.34;
      gl_FragColor = vec4(mix(shaded, uFogColor, fog), 1.0);
    }
  `;

  return linkProgram(gl, vertexSource, fragmentSource);
}

function linkProgram(gl, vertexSource, fragmentSource) {
  const vertexShader = createShader(gl, gl.VERTEX_SHADER, vertexSource);
  const fragmentShader = createShader(gl, gl.FRAGMENT_SHADER, fragmentSource);
  const program = gl.createProgram();
  gl.attachShader(program, vertexShader);
  gl.attachShader(program, fragmentShader);
  gl.linkProgram(program);
  gl.deleteShader(vertexShader);
  gl.deleteShader(fragmentShader);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const message = gl.getProgramInfoLog(program) || "unknown program link error";
    gl.deleteProgram(program);
    throw new Error(message);
  }
  return program;
}

function createShadowPass(gl) {
  const size = Math.min(SHADOW_SIZE, gl.getParameter(gl.MAX_TEXTURE_SIZE), gl.getParameter(gl.MAX_RENDERBUFFER_SIZE));
  if (size < 1) throw new Error("Shadow map dimensions unavailable");
  const program = linkProgram(gl, `
    attribute highp vec3 aPosition;
    attribute highp vec2 aWind;
    uniform highp mat4 uShadowMatrix;
    uniform highp float uTime;
    uniform highp vec2 uWindDirection;
    uniform highp float uWindStrength;
    uniform highp float uWindGust;
    ${WIND_GLSL}
    void main() { gl_Position = uShadowMatrix * vec4(windPosition(), 1.0); }
  `, `
    precision mediump float;
    void main() {
      // Portable WebGL 1/2 depth map: two eight-bit channels plus hardware depth test.
      highp float depth = clamp(gl_FragCoord.z, 0.0, 1.0);
      highp float scaled = depth * 255.0;
      gl_FragColor = vec4(floor(scaled) / 255.0, fract(scaled), 0.0, 1.0);
    }
  `);
  const texture = gl.createTexture(), framebuffer = gl.createFramebuffer(), depth = gl.createRenderbuffer();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
  gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
  gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, size, size);
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
  const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.bindRenderbuffer(gl.RENDERBUFFER, null);
  gl.bindTexture(gl.TEXTURE_2D, null);
  if (status !== gl.FRAMEBUFFER_COMPLETE) {
    gl.deleteTexture(texture); gl.deleteFramebuffer(framebuffer); gl.deleteRenderbuffer(depth); gl.deleteProgram(program);
    throw new Error("Incomplete meadow shadow framebuffer: " + status);
  }
  return { size, program, texture, framebuffer, depth,
    position: gl.getAttribLocation(program, "aPosition"), wind: gl.getAttribLocation(program, "aWind"),
    matrixLocation: gl.getUniformLocation(program, "uShadowMatrix"), time: gl.getUniformLocation(program, "uTime"),
    windDirection: gl.getUniformLocation(program, "uWindDirection"), windStrength: gl.getUniformLocation(program, "uWindStrength"),
    windGust: gl.getUniformLocation(program, "uWindGust"), matrixKey: null, frameKey: null, rebuilds: 0, hits: 0 };
}

function bindAttribute(gl, buffer, location, size) {
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.enableVertexAttribArray(location);
  gl.vertexAttribPointer(location, size, gl.FLOAT, false, 0, 0);
}

function createAttributeBuffer(gl, location, size, values) {
  if (location < 0) throw new Error("required renderer attribute is unavailable");
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(values), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(location);
  gl.vertexAttribPointer(location, size, gl.FLOAT, false, 0, 0);
  return buffer;
}

export function createMeadowWebglRendererV2(config = {}) {
  const canvas = config.canvas;
  if (!canvas) throw new Error("createMeadowWebglRendererV2 requires a canvas");
  const gl = canvas.getContext("webgl2", { antialias: config.antialias !== false, alpha: false })
    ?? canvas.getContext("webgl", { antialias: config.antialias !== false, alpha: false });
  if (!gl) throw new Error("WebGL is required for IntoTheMeadow renderer v2");

  const program = createProgram(gl);
  const shadow = createShadowPass(gl);
  const attributes = Object.freeze({
    position: gl.getAttribLocation(program, "aPosition"),
    normal: gl.getAttribLocation(program, "aNormal"),
    color: gl.getAttribLocation(program, "aColor"),
    outline: gl.getAttribLocation(program, "aOutline"),
    wind: gl.getAttribLocation(program, "aWind")
  });
  const uniforms = Object.freeze({
    viewProjection: gl.getUniformLocation(program, "uViewProjection"),
    time: gl.getUniformLocation(program, "uTime"),
    windDirection: gl.getUniformLocation(program, "uWindDirection"),
    windStrength: gl.getUniformLocation(program, "uWindStrength"),
    windGust: gl.getUniformLocation(program, "uWindGust"),
    outlinePass: gl.getUniformLocation(program, "uOutlinePass"),
    outlineWidth: gl.getUniformLocation(program, "uOutlineWidth"),
    lightDirection: gl.getUniformLocation(program, "uLightDirection"),
    rimColor: gl.getUniformLocation(program, "uRimColor"),
    outlineColor: gl.getUniformLocation(program, "uOutlineColor"),
    fogColor: gl.getUniformLocation(program, "uFogColor"),
    rimStrength: gl.getUniformLocation(program, "uRimStrength"),
    shadowMatrix: gl.getUniformLocation(program, "uShadowMatrix"),
    shadowMap: gl.getUniformLocation(program, "uShadowMap"),
    shadowTexel: gl.getUniformLocation(program, "uShadowTexel"),
    shadowPlaneX: gl.getUniformLocation(program, "uShadowPlaneX"),
    shadowPlaneY: gl.getUniformLocation(program, "uShadowPlaneY"),
    shadowPlaneZ: gl.getUniformLocation(program, "uShadowPlaneZ")
  });

  let buffers = [];
  let cache = {
    topologyKey: null,
    mesh: null,
    rebuildCount: 0,
    cacheHitCount: 0
  };
  let snapshot = Object.freeze({
    id: "meadow-webgl-renderer-v2",
    version: MEADOW_WEBGL_RENDERER_V2_VERSION,
    topologyKey: null,
    vertexCount: 0,
    rebuildCount: 0,
    cacheHitCount: 0
  });

  function disposeBuffers() {
    for (const buffer of buffers) gl.deleteBuffer(buffer);
    buffers = [];
  }

  function bindMesh(mesh) {
    disposeBuffers();
    buffers.push(
      createAttributeBuffer(gl, attributes.position, 3, mesh.positions),
      createAttributeBuffer(gl, attributes.normal, 3, mesh.normals),
      createAttributeBuffer(gl, attributes.color, 3, mesh.colors),
      createAttributeBuffer(gl, attributes.outline, 1, mesh.outlines),
      createAttributeBuffer(gl, attributes.wind, 2, mesh.wind)
    );
  }

  function ensureMesh(renderPlan) {
    const topologyKey = renderPlan.contract?.topologyKey;
    if (!topologyKey) throw new Error("render plan topology key missing");
    if (cache.topologyKey === topologyKey && cache.mesh) {
      cache = { ...cache, cacheHitCount: cache.cacheHitCount + 1 };
      return cache.mesh;
    }
    const mesh = buildMeadowMeshData(renderPlan);
    bindMesh(mesh);
    cache = {
      topologyKey,
      mesh,
      rebuildCount: cache.rebuildCount + 1,
      cacheHitCount: cache.cacheHitCount
    };
    return mesh;
  }

  function renderShadow(mesh, renderPlan, direction, windDirection, windStrength, windGust) {
    const matrixKey = JSON.stringify([mesh.topologyKey, direction]);
    if (matrixKey !== shadow.matrixKey) {
      shadow.matrix = shadowMatrix(mesh, direction);
      shadow.planes = [0, 1, 2].map((axis) => {
        const row = [shadow.matrix[axis], shadow.matrix[axis + 4], shadow.matrix[axis + 8]];
        const lengthSquared = dot(row, row);
        return new Float32Array(row.map((component) => component / lengthSquared));
      });
      shadow.matrixKey = matrixKey;
      shadow.frameKey = null;
    }
    const frameKey = JSON.stringify([matrixKey, windStrength > 0 ? finite(renderPlan.time) : 0, Array.from(windDirection), windStrength, windGust]);
    if (frameKey === shadow.frameKey) { shadow.hits++; return; }
    gl.bindFramebuffer(gl.FRAMEBUFFER, shadow.framebuffer);
    gl.viewport(0, 0, shadow.size, shadow.size);
    gl.clearColor(1, 1, 1, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.disable(gl.CULL_FACE); gl.disable(gl.DITHER);
    gl.useProgram(shadow.program);
    bindAttribute(gl, buffers[0], shadow.position, 3);
    bindAttribute(gl, buffers[4], shadow.wind, 2);
    gl.uniformMatrix4fv(shadow.matrixLocation, false, shadow.matrix);
    gl.uniform1f(shadow.time, finite(renderPlan.time));
    gl.uniform2fv(shadow.windDirection, windDirection);
    gl.uniform1f(shadow.windStrength, windStrength);
    gl.uniform1f(shadow.windGust, windGust);
    gl.drawArrays(gl.TRIANGLES, 0, mesh.vertexCount);
    gl.disableVertexAttribArray(shadow.position); gl.disableVertexAttribArray(shadow.wind);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.enable(gl.DITHER);
    shadow.frameKey = frameKey; shadow.rebuilds++;
  }

  function resize() {
    const ratio = Math.min(2, Math.max(1, finite(globalThis.devicePixelRatio, 1)));
    const width = Math.max(1, Math.floor((canvas.clientWidth || globalThis.innerWidth || 1) * ratio));
    const height = Math.max(1, Math.floor((canvas.clientHeight || globalThis.innerHeight || 1) * ratio));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    return { width, height, ratio };
  }

  function render(renderPlan = {}) {
    if (renderPlan.schema !== MEADOW_RENDER_PLAN_SCHEMA) {
      throw new Error(`renderer v2 requires ${MEADOW_RENDER_PLAN_SCHEMA}`);
    }
    if (!renderPlan.contract?.validation?.passed) {
      throw new Error(`render plan validation failed: ${(renderPlan.contract?.validation?.failures ?? []).join("; ")}`);
    }

    const viewport = resize();
    const mesh = ensureMesh(renderPlan);
    const light = renderPlan.style?.light ?? {};
    const wind = renderPlan.effects?.wind ?? {};
    const windDirection = wind.direction ?? { x: 0.72, z: 0.34 };
    const directionMagnitude = Math.hypot(finite(windDirection.x, 0.72), finite(windDirection.z, 0.34)) || 1;
    const sunDirection = normalize([finite(light.direction?.x, -0.48), finite(light.direction?.y, 0.82), finite(light.direction?.z, -0.3)]);
    const windVector = new Float32Array([finite(windDirection.x, 0.72) / directionMagnitude, finite(windDirection.z, 0.34) / directionMagnitude]);
    const windStrength = clamp(finite(wind.strength, 0.32), 0, 1.4);
    const windGust = clamp(finite(wind.gust, 0.14), 0, 1);
    renderShadow(mesh, renderPlan, sunDirection, windVector, windStrength, windGust);
    gl.useProgram(program);
    for (const [index, [name, size]] of [["position", 3], ["normal", 3], ["color", 3], ["outline", 1], ["wind", 2]].entries()) {
      bindAttribute(gl, buffers[index], attributes[name], size);
    }
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, shadow.texture);
    gl.uniform1i(uniforms.shadowMap, 0);
    gl.uniform1f(uniforms.shadowTexel, 1 / shadow.size);
    gl.uniformMatrix4fv(uniforms.shadowMatrix, false, shadow.matrix);
    gl.uniform3fv(uniforms.shadowPlaneX, shadow.planes[0]);
    gl.uniform3fv(uniforms.shadowPlaneY, shadow.planes[1]);
    gl.uniform3fv(uniforms.shadowPlaneZ, shadow.planes[2]);
    gl.viewport(0, 0, viewport.width, viewport.height);

    const sky = renderPlan.style?.materials?.sky ?? {};
    const skyColor = hex(sky.base ?? "#7fb2dc");
    gl.clearColor(skyColor[0], skyColor[1], skyColor[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);

    const camera = renderPlan.style?.camera ?? {};
    const cameraPosition = camera.position ?? { x: 0, y: 5.4, z: -52 };
    const cameraTarget = camera.target ?? { x: 0, y: 5.2, z: 24 };
    const projection = perspective(
      finite(camera.fov, 46),
      viewport.width / viewport.height,
      Math.max(0.01, finite(camera.near, 0.1)),
      Math.max(20, finite(camera.far, 180))
    );
    const view = lookAt(
      [finite(cameraPosition.x), finite(cameraPosition.y), finite(cameraPosition.z)],
      [finite(cameraTarget.x), finite(cameraTarget.y), finite(cameraTarget.z)],
      [0, 1, 0]
    );
    const viewProjection = multiplyMatrices(projection, view);

    gl.uniformMatrix4fv(uniforms.viewProjection, false, new Float32Array(viewProjection));
    gl.uniform1f(uniforms.time, finite(renderPlan.time));
    gl.uniform2fv(uniforms.windDirection, windVector);
    gl.uniform1f(uniforms.windStrength, windStrength);
    gl.uniform1f(uniforms.windGust, windGust);
    gl.uniform3fv(uniforms.lightDirection, new Float32Array(sunDirection));
    gl.uniform3fv(uniforms.rimColor, new Float32Array(hex(light.rimColor ?? "#ffd37a")));
    gl.uniform3fv(uniforms.outlineColor, new Float32Array(hex(light.outlineColor ?? "#152013")));
    gl.uniform3fv(uniforms.fogColor, new Float32Array(hex(sky.highlight ?? "#efd39a")));
    gl.uniform1f(uniforms.rimStrength, clamp(finite(light.rimStrength, 0.24), 0, 0.65));
    gl.uniform1f(uniforms.outlineWidth, clamp(finite(light.outlineWidth, 0.052), 0, 0.09));

    gl.uniform1f(uniforms.outlinePass, 1);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.FRONT);
    // The expanded outline is a color-only underlay; it must not occlude the surface.
    gl.depthMask(false);
    gl.drawArrays(gl.TRIANGLES, 0, mesh.vertexCount);
    gl.depthMask(true);

    gl.uniform1f(uniforms.outlinePass, 0);
    gl.disable(gl.CULL_FACE);
    gl.drawArrays(gl.TRIANGLES, 0, mesh.vertexCount);

    gl.bindTexture(gl.TEXTURE_2D, null);
    snapshot = Object.freeze({
      id: "meadow-webgl-renderer-v2",
      version: MEADOW_WEBGL_RENDERER_V2_VERSION,
      planId: renderPlan.id ?? null,
      schema: renderPlan.schema,
      topologyKey: cache.topologyKey,
      vertexCount: mesh.vertexCount,
      triangleCount: mesh.triangleCount,
      primitiveFallbackCount: mesh.primitiveFallbackCount,
      descriptorCounts: mesh.descriptorCounts,
      rebuildCount: cache.rebuildCount,
      cacheHitCount: cache.cacheHitCount,
      cacheState: cache.rebuildCount === 1 && cache.cacheHitCount > 0 ? "persistent" : "warming",
      postProcessMode: "inline-cel-fog",
      shadows: Object.freeze({ resolution: shadow.size, rebuildCount: shadow.rebuilds, cacheHitCount: shadow.hits, casterVertices: mesh.vertexCount, ambient: SHADOW_AMBIENT }),
      validation: renderPlan.contract.validation
    });
    return snapshot;
  }

  function dispose() {
    disposeBuffers();
    gl.deleteTexture(shadow.texture); gl.deleteFramebuffer(shadow.framebuffer); gl.deleteRenderbuffer(shadow.depth); gl.deleteProgram(shadow.program);
    gl.deleteProgram(program);
    cache = { topologyKey: null, mesh: null, rebuildCount: cache.rebuildCount, cacheHitCount: cache.cacheHitCount };
  }

  return Object.freeze({
    id: "meadow-webgl-renderer-v2",
    version: MEADOW_WEBGL_RENDERER_V2_VERSION,
    render,
    resize,
    dispose,
    getSnapshot: () => snapshot,
    snapshot: () => snapshot
  });
}

export default createMeadowWebglRendererV2;
