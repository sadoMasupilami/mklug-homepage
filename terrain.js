/*
 * Relief map of the Villach region, drawn with plain WebGL2.
 *
 * assets/terrain.bin (gzip) holds, in this order:
 *   - the route Villach → Dobratsch as grid coordinates × 20 (uint16 pairs)
 *   - elevations on a 640 × 527 grid in 3 m steps, as zigzag residuals
 *   - the signed distance to the nearest water, as horizontal deltas
 * Source: Copernicus DEM GLO-30. The route is a least-cost path over that model.
 */

const GRID_W = 640;
const GRID_H = 527;
const ROUTE_POINTS = 260;
const BASE = 0.438;
const STEP = 0.003;
const SIZE_X = 45.88;
const SIZE_Z = 37.81;
const LIFT = 1.55; /* vertical exaggeration */

/* ----- Data ---------------------------------------------------------------- */

const loadTerrain = async (url) => {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`terrain: HTTP ${response.status}`);
  const stream = response.body.pipeThrough(new DecompressionStream("gzip"));
  const raw = await new Response(stream).arrayBuffer();

  const count = GRID_W * GRID_H;
  const routeBytes = ROUTE_POINTS * 4;
  const packed = new Uint16Array(raw, 0, ROUTE_POINTS * 2);
  const residual = new Uint8Array(raw, routeBytes, count);
  const shore = new Uint8Array(raw, routeBytes + count, count);

  const steps = new Int16Array(count);
  const water = new Uint8Array(count);
  for (let y = 0, i = 0; y < GRID_H; y += 1) {
    let level = 0;
    for (let x = 0; x < GRID_W; x += 1, i += 1) {
      const z = residual[i];
      const delta = z & 1 ? -(z + 1) / 2 : z / 2;
      let guess = 0;
      if (y && x) guess = steps[i - 1] + steps[i - GRID_W] - steps[i - GRID_W - 1];
      else if (x) guess = steps[i - 1];
      else if (y) guess = steps[i - GRID_W];
      steps[i] = guess + delta;
      level = (level + shore[i]) & 255;
      water[i] = level * 17;
    }
  }

  /* A light blur removes the 3 m quantisation from slopes and contour lines. */
  const height = new Float32Array(count);
  for (let y = 0, i = 0; y < GRID_H; y += 1) {
    const up = y ? -GRID_W : 0;
    const down = y < GRID_H - 1 ? GRID_W : 0;
    for (let x = 0; x < GRID_W; x += 1, i += 1) {
      const l = x ? -1 : 0;
      const r = x < GRID_W - 1 ? 1 : 0;
      const sum =
        4 * steps[i] +
        2 * (steps[i + l] + steps[i + r] + steps[i + up] + steps[i + down]) +
        steps[i + up + l] +
        steps[i + up + r] +
        steps[i + down + l] +
        steps[i + down + r];
      height[i] = BASE + (sum / 16) * STEP;
    }
  }

  const route = [];
  for (let i = 0; i < ROUTE_POINTS; i += 1) {
    route.push([packed[i * 2] / 20, packed[i * 2 + 1] / 20]);
  }
  return { height, water, route };
};

/* ----- Tiny matrix helpers (column-major) ----------------------------------- */

const multiply = (a, b) => {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c += 1)
    for (let r = 0; r < 4; r += 1)
      out[c * 4 + r] =
        a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  return out;
};

const normalize = (v) => {
  const l = Math.hypot(...v) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/* ----- Shaders --------------------------------------------------------------- */

const COMMON = `#version 300 es
precision highp float;
precision highp sampler2D;
const vec2 GRID = vec2(${GRID_W}.0, ${GRID_H}.0);
const vec2 SIZE = vec2(${SIZE_X}, ${SIZE_Z});
const float LIFT = ${LIFT.toFixed(2)};
`;

const TERRAIN_VS = `${COMMON}
uniform mat4 uMatrix;
uniform sampler2D uHeight;
uniform int uStride, uCols;
out vec2 vUv;
out vec3 vWorld;
void main() {
  ivec2 cell = min(ivec2(gl_VertexID % uCols, gl_VertexID / uCols) * uStride, ivec2(GRID) - 1);
  float h = texelFetch(uHeight, cell, 0).r;
  vUv = (vec2(cell) + 0.5) / GRID;
  vec2 p = (vec2(cell) / (GRID - 1.0) - 0.5) * SIZE;
  vWorld = vec3(p.x, h * LIFT, p.y);
  gl_Position = uMatrix * vec4(vWorld, 1.0);
}`;

const TERRAIN_FS = `${COMMON}
uniform sampler2D uHeight, uSurface;
uniform vec3 uEye, uValley, uSlope, uPeak, uShade, uSun, uLine, uWater, uShore;
uniform vec2 uHaze;
uniform float uLineAlpha, uPx;
in vec2 vUv;
in vec3 vWorld;
out vec4 outColor;

/* Bicubic B-spline lookup, so contour lines stay smooth between grid points. */
float heightAt(vec2 uv) {
  vec2 st = uv * GRID - 0.5, i = floor(st), f = st - i;
  vec2 w0 = (1.0 - f) * (1.0 - f) * (1.0 - f) / 6.0;
  vec2 w1 = (4.0 - 6.0 * f * f + 3.0 * f * f * f) / 6.0;
  vec2 w3 = f * f * f / 6.0, w2 = 1.0 - w0 - w1 - w3;
  vec2 g0 = w0 + w1, g1 = w2 + w3;
  vec2 a = (i - 0.5 + w1 / g0) / GRID, b = (i + 1.5 + w3 / g1) / GRID;
  return g0.y * (g0.x * texture(uHeight, a).r + g1.x * texture(uHeight, vec2(b.x, a.y)).r)
       + g1.y * (g0.x * texture(uHeight, vec2(a.x, b.y)).r + g1.x * texture(uHeight, b).r);
}

float contour(float f, float width) {
  float w = fwidth(f);
  float d = abs(fract(f - 0.5) - 0.5) / max(w, 1e-5);
  return (1.0 - smoothstep(width - 0.5, width + 0.7, d)) * (1.0 - smoothstep(0.22, 0.5, w));
}

void main() {
  float h = heightAt(vUv);
  vec4 s = texture(uSurface, vUv);
  vec3 n = normalize(vec3(s.r * 2.0 - 1.0, 0.42, s.g * 2.0 - 1.0));
  float light = dot(n, normalize(vec3(-0.62, 0.62, -0.48)));

  vec3 tint = mix(uValley, uSlope, smoothstep(0.52, 1.25, h));
  tint = mix(tint, uPeak, smoothstep(1.25, 2.1, h));
  float shade = smoothstep(0.62, -0.25, light);
  vec3 color = mix(tint, uShade, shade * 0.78);
  color = mix(color, uSun, smoothstep(0.72, 1.0, light) * 0.55);

  float lines = max(contour(h * 10.0, 0.45 * uPx) * 0.55, contour(h * 2.0, 0.85 * uPx) * 0.95);
  lines *= smoothstep(0.004, 0.03, length(s.rg * 2.0 - 1.0));
  color = mix(color, uLine, lines * uLineAlpha);

  float edge = s.b - 0.43, soft = max(fwidth(s.b), 0.004);
  float water = smoothstep(-soft, soft, edge);
  float shore = 1.0 - smoothstep(0.0, 1.6 * uPx, abs(edge) / soft);
  color = mix(color, uWater, water);
  color = mix(color, uShore, shore * 0.8);

  vec2 q = vWorld.xz / (SIZE * 0.5);
  float rim = smoothstep(1.0, 0.82, length(q * vec2(0.98, 0.98)));
  float haze = exp(-pow(max(distance(uEye, vWorld) - uHaze.x, 0.0) / uHaze.y, 1.6));
  float alpha = rim * haze;
  outColor = vec4(color * alpha, alpha);
}`;

const LINE_VS = `${COMMON}
uniform mat4 uMatrix;
uniform vec2 uViewport;
uniform float uWidth;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNext;
layout(location = 2) in vec3 aSide; /* side, position along the line 0..1, steepness */
out vec3 vSide;
void main() {
  vec4 p = uMatrix * vec4(aPos, 1.0), q = uMatrix * vec4(aNext, 1.0);
  vec2 dir = (q.xy / q.w - p.xy / p.w) * uViewport;
  dir = normalize(dir + vec2(1e-5, 0.0));
  p.xy += vec2(-dir.y, dir.x) * aSide.x * uWidth / uViewport * p.w;
  p.z -= 0.0016 * p.w;
  vSide = aSide;
  gl_Position = p;
}`;

const LINE_FS = `${COMMON}
uniform vec4 uColor;
uniform float uProgress, uDash;
in vec3 vSide;
out vec4 outColor;
void main() {
  if (vSide.y > uProgress) discard;
  if (uDash > 0.0 && fract(vSide.y * uDash) > 0.58) discard;
  float a = uColor.a * (1.0 - smoothstep(0.78, 1.0, abs(vSide.x)));
  outColor = vec4(uColor.rgb * a, a);
}`;

const DOT_VS = `${COMMON}
uniform mat4 uMatrix;
uniform float uWidth;
layout(location = 0) in vec3 aPos;
void main() {
  gl_Position = uMatrix * vec4(aPos, 1.0);
  gl_Position.z -= 0.003 * gl_Position.w;
  gl_PointSize = uWidth;
}`;

const DOT_FS = `${COMMON}
uniform vec4 uColor, uRing;
out vec4 outColor;
void main() {
  float r = length(gl_PointCoord - 0.5) * 2.0;
  float a = (1.0 - smoothstep(0.86, 1.0, r)) * uColor.a;
  outColor = vec4(mix(uColor.rgb, uRing.rgb, smoothstep(0.52, 0.64, r)) * a, a);
}`;

const PALETTES = {
  light: {
    valley: "#d3e5b4", slope: "#eef0dc", peak: "#fbfaf6", shade: "#6f8a9a", sun: "#fff3c4",
    line: "#9a5f2c", water: "#8cc6e6", shore: "#2a7cb0", route: "#d0121f", casing: "#ffffff",
    direct: "#13231c", lineAlpha: 0.72,
  },
  dark: {
    valley: "#17382e", slope: "#234840", peak: "#52706c", shade: "#07120f", sun: "#7f9f8a",
    line: "#a9c9a4", water: "#1f6b96", shore: "#7cc7ee", route: "#ff4a4f", casing: "#07120f",
    direct: "#f2f6ee", lineAlpha: 0.42,
  },
};

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);

/* ----- Renderer --------------------------------------------------------------- */

const compile = (gl, vs, fs) => {
  const program = gl.createProgram();
  [
    [gl.VERTEX_SHADER, vs],
    [gl.FRAGMENT_SHADER, fs],
  ].forEach(([type, source]) => {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  });
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(program) || "terrain: shader link failed");
  }
  const uniforms = {};
  const total = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < total; i += 1) {
    const { name } = gl.getActiveUniform(program, i);
    uniforms[name] = gl.getUniformLocation(program, name);
  }
  return { program, uniforms };
};

export const createTerrain = async (canvas, { url, coarse = false, theme = "light" }) => {
  const gl = canvas.getContext("webgl2", {
    alpha: true,
    antialias: true,
    powerPreference: "low-power",
  });
  if (!gl || typeof DecompressionStream === "undefined") throw new Error("terrain: unsupported");

  const { height, water, route } = await loadTerrain(url);

  const sample = (col, row) => {
    const x = Math.min(Math.max(col, 0), GRID_W - 1.001);
    const y = Math.min(Math.max(row, 0), GRID_H - 1.001);
    const i = Math.floor(y) * GRID_W + Math.floor(x);
    const fx = x % 1;
    const fy = y % 1;
    return (
      (height[i] * (1 - fx) + height[i + 1] * fx) * (1 - fy) +
      (height[i + GRID_W] * (1 - fx) + height[i + GRID_W + 1] * fx) * fy
    );
  };
  const toWorld = (col, row, above = 0) => [
    (col / (GRID_W - 1) - 0.5) * SIZE_X,
    (sample(col, row) + above) * LIFT,
    (row / (GRID_H - 1) - 0.5) * SIZE_Z,
  ];

  /* Slope (r, g) and distance to water (b), filtered linearly on the GPU. */
  const surface = new Uint8Array(GRID_W * GRID_H * 4);
  const cell = SIZE_X / (GRID_W - 1);
  for (let y = 0, i = 0; y < GRID_H; y += 1) {
    for (let x = 0; x < GRID_W; x += 1, i += 1) {
      const dx = height[i - (x ? 1 : 0)] - height[i + (x < GRID_W - 1 ? 1 : 0)];
      const dz = height[i - (y ? GRID_W : 0)] - height[i + (y < GRID_H - 1 ? GRID_W : 0)];
      const scale = 0.42 / (2 * cell);
      surface[i * 4] = Math.round((Math.max(-1, Math.min(1, dx * scale * 1.5)) * 0.5 + 0.5) * 255);
      surface[i * 4 + 1] = Math.round((Math.max(-1, Math.min(1, dz * scale * 1.5)) * 0.5 + 0.5) * 255);
      surface[i * 4 + 2] = water[i];
      surface[i * 4 + 3] = 255;
    }
  }

  const texture = (unit, internal, format, type, data) => {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, GRID_W, GRID_H, 0, format, type, data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  };
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  texture(0, gl.R16F, gl.RED, gl.FLOAT, height);
  texture(1, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, surface);

  /* Terrain mesh: positions come from gl_VertexID, only the index list is uploaded. */
  const stride = coarse ? 2 : 1;
  const cols = Math.ceil((GRID_W - 1) / stride) + 1;
  const rows = Math.ceil((GRID_H - 1) / stride) + 1;
  const indices = new Uint32Array((cols - 1) * (rows - 1) * 6);
  for (let y = 0, k = 0; y < rows - 1; y += 1) {
    for (let x = 0; x < cols - 1; x += 1, k += 6) {
      const a = y * cols + x;
      indices.set([a, a + cols, a + 1, a + 1, a + cols, a + cols + 1], k);
    }
  }
  const mesh = gl.createVertexArray();
  gl.bindVertexArray(mesh);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);

  const buildLine = (points, above) => {
    const world = points.map(([c, r]) => toWorld(c, r, above));
    const lengths = [0];
    for (let i = 1; i < world.length; i += 1) {
      lengths.push(
        lengths[i - 1] + Math.hypot(world[i][0] - world[i - 1][0], world[i][2] - world[i - 1][2]),
      );
    }
    const data = [];
    world.forEach((p, i) => {
      const last = i === world.length - 1;
      const next = last ? p.map((v, k) => 2 * v - world[i - 1][k]) : world[i + 1];
      const along = lengths[i] / lengths[lengths.length - 1];
      [-1, 1].forEach((side) => data.push(...p, ...next, side, along, 0));
    });
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
    [0, 1, 2].forEach((slot) => {
      gl.enableVertexAttribArray(slot);
      gl.vertexAttribPointer(slot, 3, gl.FLOAT, false, 36, slot * 12);
    });
    return { vao, count: world.length * 2, world, lengths };
  };

  const start = route[0];
  const end = route[ROUTE_POINTS - 1];
  const direct = Array.from({ length: 200 }, (_, i) => {
    const t = i / 199;
    return [start[0] + (end[0] - start[0]) * t, start[1] + (end[1] - start[1]) * t];
  });
  const routeLine = buildLine(route, 0.02);
  const directLine = buildLine(direct, 0.02);

  const dotBuffer = gl.createBuffer();
  const dots = gl.createVertexArray();
  gl.bindVertexArray(dots);
  gl.bindBuffer(gl.ARRAY_BUFFER, dotBuffer);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);

  const terrainProgram = compile(gl, TERRAIN_VS, TERRAIN_FS);
  const lineProgram = compile(gl, LINE_VS, LINE_FS);
  const dotProgram = compile(gl, DOT_VS, DOT_FS);

  let palette = PALETTES[theme];
  let matrix = null;
  let eye = [0, 0, 0];
  let width = 1;
  let height_ = 1;
  let ratio = 1;

  const pointOnRoute = (t) => {
    const { lengths, world } = routeLine;
    const goal = Math.max(0, Math.min(1, t)) * lengths[lengths.length - 1];
    let i = 1;
    while (i < lengths.length - 1 && lengths[i] < goal) i += 1;
    const f = (goal - lengths[i - 1]) / (lengths[i] - lengths[i - 1] || 1);
    return world[i].map((v, k) => world[i - 1][k] + (v - world[i - 1][k]) * f);
  };

  /*
   * camera: { x, z, y } target in km from the map centre, dist (km), azimuth and
   * pitch in degrees (azimuth = compass direction the camera looks at), fov,
   * and shiftX / shiftY to move the picture away from the text.
   */
  const setCamera = (camera) => {
    const az = (camera.azimuth * Math.PI) / 180;
    const pitch = (camera.pitch * Math.PI) / 180;
    const forward = [Math.sin(az) * Math.cos(pitch), -Math.sin(pitch), -Math.cos(az) * Math.cos(pitch)];
    const target = [camera.x, camera.y ?? 1, camera.z];
    eye = target.map((v, k) => v - forward[k] * camera.dist);
    const right = normalize([Math.cos(az), 0, Math.sin(az)]);
    const up = cross(right, forward);
    const view = new Float32Array([
      right[0], up[0], -forward[0], 0,
      right[1], up[1], -forward[1], 0,
      right[2], up[2], -forward[2], 0,
      -dot(right, eye), -dot(up, eye), dot(forward, eye), 1,
    ]);
    const near = Math.max(1, camera.dist * 0.12);
    const far = camera.dist + 60;
    const f = 1 / Math.tan((camera.fov * Math.PI) / 360);
    const projection = new Float32Array([
      f / (width / height_), 0, 0, 0,
      0, f, 0, 0,
      -(camera.shiftX || 0), -(camera.shiftY || 0), (far + near) / (near - far), -1,
      0, 0, (2 * far * near) / (near - far), 0,
    ]);
    matrix = multiply(projection, view);
    eye.dist = camera.dist;
  };

  const project = (p) => {
    const m = matrix;
    const w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15];
    const x = (m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12]) / w;
    const y = (m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13]) / w;
    return { x: ((x + 1) / 2) * width, y: ((1 - y) / 2) * height_, front: w > 0 };
  };

  /* March from a point to the camera and check whether a ridge is in between. */
  const isVisible = (p) => {
    for (let i = 1; i <= 40; i += 1) {
      const t = (i / 40) ** 2 * 0.7;
      const x = p[0] + (eye[0] - p[0]) * t;
      const y = p[1] + (eye[1] - p[1]) * t;
      const z = p[2] + (eye[2] - p[2]) * t;
      const col = (x / SIZE_X + 0.5) * (GRID_W - 1);
      const row = (z / SIZE_Z + 0.5) * (GRID_H - 1);
      if (col < 0 || row < 0 || col > GRID_W - 1 || row > GRID_H - 1) return true;
      if (sample(col, row) * LIFT > y + 0.12) return false;
    }
    return true;
  };

  const resize = (maxRatio = 2) => {
    const rect = canvas.getBoundingClientRect();
    width = Math.max(1, rect.width);
    height_ = Math.max(1, rect.height);
    /* At most about 4.5 million pixels, so large high-density screens stay smooth. */
    ratio = Math.min(window.devicePixelRatio || 1, maxRatio, Math.sqrt(4.5e6 / (width * height_)));
    const columns = Math.round(width * ratio);
    const rows = Math.round(height_ * ratio);
    /* Setting the size clears the canvas, so only do it when it changes. */
    if (canvas.width !== columns) canvas.width = columns;
    if (canvas.height !== rows) canvas.height = rows;
  };

  const drawLine = (line, options) => {
    if (options.alpha <= 0.001 || options.progress <= 0) return;
    const { uniforms: u } = lineProgram;
    gl.useProgram(lineProgram.program);
    gl.uniformMatrix4fv(u.uMatrix, false, matrix);
    gl.uniform2f(u.uViewport, canvas.width, canvas.height);
    gl.uniform1f(u.uWidth, options.width * ratio);
    gl.uniform1f(u.uProgress, options.progress);
    gl.uniform1f(u.uDash, options.dash || 0);
    gl.uniform4f(u.uColor, ...rgb(options.color), options.alpha);
    gl.bindVertexArray(line.vao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, line.count);
  };

  const drawDots = (points, size, color, ring, alpha) => {
    if (!points.length || alpha <= 0.001) return;
    const { uniforms: u } = dotProgram;
    gl.useProgram(dotProgram.program);
    gl.uniformMatrix4fv(u.uMatrix, false, matrix);
    gl.uniform1f(u.uWidth, size * ratio);
    gl.uniform4f(u.uColor, ...rgb(color), alpha);
    gl.uniform4f(u.uRing, ...rgb(ring), 1);
    gl.bindVertexArray(dots);
    gl.bindBuffer(gl.ARRAY_BUFFER, dotBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(points.flat()), gl.DYNAMIC_DRAW);
    gl.drawArrays(gl.POINTS, 0, points.length);
  };

  const render = ({ route: routeProgress = 1, direct: directProgress = 0, walkers = [], walkerAlpha = 0 }) => {
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    const { uniforms: u } = terrainProgram;
    gl.useProgram(terrainProgram.program);
    gl.uniformMatrix4fv(u.uMatrix, false, matrix);
    gl.uniform1i(u.uHeight, 0);
    gl.uniform1i(u.uSurface, 1);
    gl.uniform1i(u.uStride, stride);
    gl.uniform1i(u.uCols, cols);
    gl.uniform3f(u.uEye, eye[0], eye[1], eye[2]);
    gl.uniform2f(u.uHaze, eye.dist * 1.05, 24);
    gl.uniform1f(u.uPx, ratio);
    gl.uniform1f(u.uLineAlpha, palette.lineAlpha);
    [
      ["uValley", "valley"], ["uSlope", "slope"], ["uPeak", "peak"], ["uShade", "shade"],
      ["uSun", "sun"], ["uLine", "line"], ["uWater", "water"], ["uShore", "shore"],
    ].forEach(([name, key]) => gl.uniform3f(u[name], ...rgb(palette[key])));
    gl.bindVertexArray(mesh);
    gl.drawElements(gl.TRIANGLES, indices.length, gl.UNSIGNED_INT, 0);

    /* Lines are tested against the terrain but not against each other. */
    gl.depthMask(false);
    drawLine(directLine, { width: 3, color: palette.direct, alpha: 1, progress: directProgress, dash: 46 });
    drawLine(routeLine, { width: 6.4, color: palette.casing, alpha: 1, progress: routeProgress });
    drawLine(routeLine, { width: 3.8, color: palette.route, alpha: 1, progress: routeProgress });
    drawDots(walkers.map(pointOnRoute), 15, palette.route, palette.casing, walkerAlpha);
    gl.depthMask(true);
  };

  return {
    resize,
    setCamera,
    render,
    project,
    isVisible,
    toWorld,
    setTheme: (name) => {
      palette = PALETTES[name] ?? PALETTES.light;
    },
    /* Latitude / longitude to a world position on the ground. */
    locate: (lat, lon, above = 0) =>
      toWorld(((lon - 13.52) / 0.6) * (GRID_W - 1), ((46.78 - lat) / 0.34) * (GRID_H - 1), above),
  };
};
