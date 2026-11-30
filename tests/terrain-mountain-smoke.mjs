import assert from "node:assert/strict";
import { createIntoTheMeadowGame } from "../src/game/create-into-the-meadow-game.js";
import { createRenderPlanEnhancer } from "../src/game/enhance-render-plan.js";
import { buildMeadowMeshData } from "../src/renderers/meadow-mesh-builder-v2.js";
import { buildMountainQuads, MOUNTAIN_ID } from "../src/content/world/terrain/terrain-mountain-01.js";

const game = await createIntoTheMeadowGame();
const enhancer = createRenderPlanEnhancer({ performance: { maxGrassInstances: 20 } });
const getPlan = () => enhancer.enhance(game.getRenderPlan(0));
const getMountain = (plan) => plan.world.terrain.objects.find((object) => object.id === MOUNTAIN_ID);
const originalState = game.getState();
const base = getPlan(), mountain = getMountain(base), mesh = buildMeadowMeshData(base);
assert.equal(mountain.path, "World/Terrain/Terrain_Mountain_01");
assert.equal(mountain.visuals.mesh.path, mountain.path + "/Visuals/Mesh");
assert.equal(base.world.terrain.objects.length, 2);
const quads = buildMountainQuads(mountain);
const { segments, depthSegments, depth, crestDepth, frontOffset } = mountain.visuals.mesh;
assert.equal(quads.length, segments * depthSegments);
assert.ok(depth > crestDepth && crestDepth > 0);
const vertices = quads.flat();
assert.ok(vertices.some(p => p[1] > mountain.position.y + 1));
assert.ok(vertices.filter(p => Math.abs(p[2] - mountain.position.z - frontOffset - depth) < 1e-9).every(p => Math.abs(p[1] - mountain.position.y + 0.24) < 1e-9));
const moved = game.setTerrainMountain({ position: { x: mountain.position.x + 12 } });
const next = getPlan(), nextMesh = buildMeadowMeshData(next);
assert.equal(moved.position.x, mountain.position.x + 12);
assert.notEqual(next.contract.topologyKey, base.contract.topologyKey);
assert.notEqual(nextMesh.meshKey, mesh.meshKey);
assert.equal(nextMesh.vertexCount, mesh.vertexCount);
assert.equal(game.getState(), originalState);
const cutoff = quads.length * 6;
for (const [key, stride] of [["positions", 3], ["normals", 3], ["colors", 3], ["outlines", 1], ["wind", 2]]) {
  const start = cutoff * stride;
  assert.equal(nextMesh[key].length, mesh[key].length);
  for (let i = start; i < mesh[key].length; i++) assert.equal(nextMesh[key][i], mesh[key][i], key + " changed outside the mountain");
}
for (let i = 0; i < cutoff * 3; i += 3) {
  assert.ok(Math.abs(nextMesh.positions[i] - mesh.positions[i] - 12) < 1e-9);
  assert.equal(nextMesh.positions[i + 1], mesh.positions[i + 1]);
  assert.equal(nextMesh.positions[i + 2], mesh.positions[i + 2]);
}
let last = getMountain(next);
for (const patch of [{ rotation: 0.5 }, { scale: 1.25 }, { seed: "ridge-two" }, { elevation: 28 }]) {
  const current = game.setTerrainMountain(patch);
  assert.notDeepEqual(buildMountainQuads(last), buildMountainQuads(current));
  assert.deepEqual(buildMountainQuads(current), buildMountainQuads(current));
  last = current;
}
assert.throws(() => game.setTerrainMountain({ scale: 0 }));
assert.throws(() => game.setTerrainMountain({ position: { x: NaN } }));
assert.deepEqual(getMountain(getPlan()), last);
const timed = enhancer.enhance(game.getRenderPlan(2));
assert.equal(timed.contract.topologyKey, getPlan().contract.topologyKey);
assert.equal(game.getState(), originalState);
console.log(`terrain mountain smoke ok · quads:${quads.length} · vertices:${cutoff}`);
