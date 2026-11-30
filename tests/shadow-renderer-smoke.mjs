import assert from "node:assert/strict";
import { createIntoTheMeadowGame } from "../src/game/create-into-the-meadow-game.js";
import { createRenderPlanEnhancer } from "../src/game/enhance-render-plan.js";
import { createMeadowWebglRendererV2 } from "../src/renderers/meadow-webgl-renderer-v2-compatible.js";

// Command-contract test; real shader compilation and framebuffer pixels are tested separately.
let currentFramebuffer = null, currentTexture = null, drawCalls = [], uploads = 0, deleted = [], next = 0;
const constants = new Map(), attributes = new Map();
const gl = new Proxy({
  getParameter: () => 4096,
  checkFramebufferStatus: () => gl.FRAMEBUFFER_COMPLETE,
  getShaderParameter: () => true, getProgramParameter: () => true,
  getAttribLocation: (_, name) => { if (!attributes.has(name)) attributes.set(name, attributes.size); return attributes.get(name); },
  getUniformLocation: (_, name) => ({ name }),
  bindFramebuffer: (_, target) => { currentFramebuffer = target; },
  bindTexture: (_, target) => { currentTexture = target; },
  bufferData: () => { uploads++; },
  drawArrays: (_, first, count) => { assert.equal(first, 0); assert.ok(count > 0); if (currentFramebuffer) assert.equal(currentTexture, null); drawCalls.push({ shadow: !!currentFramebuffer, count }); },
}, { get(target, name) {
  if (name in target) return target[name];
  if (/^[A-Z_0-9]+$/.test(name)) { if (!constants.has(name)) constants.set(name, constants.size + 1); return constants.get(name); }
  if (name.startsWith("create")) return () => ({ id: ++next });
  if (name.startsWith("delete")) return (value) => deleted.push([name, value]);
  return () => {};
} });
const canvas = { width: 320, height: 180, clientWidth: 320, clientHeight: 180, getContext: () => gl };
const game = await createIntoTheMeadowGame();
const enhance = createRenderPlanEnhancer();
const renderer = createMeadowWebglRendererV2({ canvas });
const plan = enhance.enhance(game.getRenderPlan(0));
const first = renderer.render(plan);
assert.equal(first.shadows.resolution, 2048);
assert.equal(first.shadows.casterVertices, first.vertexCount);
assert.deepEqual(drawCalls.map(d => d.shadow), [true, false, false]);
assert.equal(uploads, 5);
const second = renderer.render({ ...plan, style: { ...plan.style, camera: { ...plan.style.camera, position: { x: 2, y: 3, z: -32 } } } });
assert.equal(second.shadows.cacheHitCount, 1);
assert.equal(second.shadows.rebuildCount, 1);
assert.equal(uploads, 5);
const third = renderer.render({ ...plan, time: 1 });
assert.equal(third.shadows.rebuildCount, 2);
assert.equal(uploads, 5);
const fourth = renderer.render({ ...plan, time: 1, style: { ...plan.style, light: { ...plan.style.light, direction: { x: 1, y: 1, z: 0 } } } });
assert.equal(fourth.shadows.rebuildCount, 3);
assert.equal(uploads, 5);
game.setTerrainMountain({ position: { x: 12 } });
const moved = renderer.render(enhance.enhance(game.getRenderPlan(1)));
assert.equal(moved.rebuildCount, 2);
assert.equal(moved.shadows.rebuildCount, 4);
assert.equal(uploads, 10);
assert.equal(currentFramebuffer, null);
assert.equal(currentTexture, null);
renderer.dispose();
for (const resource of ["deleteTexture", "deleteFramebuffer", "deleteRenderbuffer", "deleteProgram"]) assert.ok(deleted.some(([name]) => name === resource), resource);
console.log("shadow renderer smoke ok · cache, wind, light, topology and resource lifecycle");
