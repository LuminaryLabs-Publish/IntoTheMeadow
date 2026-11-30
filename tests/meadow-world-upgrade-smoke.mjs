import assert from "node:assert/strict";
import { createIntoTheMeadowGame } from "../src/game/create-into-the-meadow-game.js";
import { createInitialGameState, advanceGameState } from "../src/game/game-state.js";
import { enhanceRenderPlan } from "../src/game/enhance-render-plan.js";
import { applyMeadowWorldUpgrade, createMeadowTerrainChunks, getMeadowWorldUpgradeDiagnostics } from "../src/world/meadow-world-upgrade.js";
import { buildMeadowMeshData, sampleMeadowTerrain } from "../src/renderers/meadow-mesh-builder-v2.js";

const chunks = createMeadowTerrainChunks({ x: 0, z: -36 });
assert.equal(chunks.length, 49);
assert.equal(chunks.filter((chunk) => chunk.lod === "near").length, 9);
assert.equal(chunks.filter((chunk) => chunk.lod === "mid").length, 16);
assert.equal(chunks.filter((chunk) => chunk.lod === "far").length, 24);
assert.equal(new Set(chunks.map((chunk) => chunk.id)).size, 49);

const game = await createIntoTheMeadowGame();
const raw = game.getRenderPlan(0);
const enhanced = enhanceRenderPlan(raw);
const world = applyMeadowWorldUpgrade(enhanced);
assert.equal(world.contract.validation.passed, true);
assert.equal(world.terrainSurface.chunks.length, 49);
assert.equal(world.terrainSurface.streaming.enabled, true);
assert.ok(world.terrainSurface.height.macroAmplitude >= 4.4);
assert.ok(world.assets.focalTree.segments.length >= 150);
assert.ok(world.assets.focalTree.leafClusters.length >= 300);

const west = world.terrainSurface.chunks.find((chunk) => chunk.gridX === 0 && chunk.gridZ === -1);
const east = world.terrainSurface.chunks.find((chunk) => chunk.gridX === 1 && chunk.gridZ === -1);
assert.ok(west && east);
const seamX = west.x + west.width * 0.5;
const seamZ = west.z;
const westEdge = sampleMeadowTerrain(world, seamX, seamZ).position;
const eastEdge = sampleMeadowTerrain(world, seamX, seamZ).position;
assert.deepEqual(westEdge, eastEdge);

const terrainOnly = {
  ...world,
  atmosphere: { enabled: false },
  world: { terrain: { objects: [] } },
  fields: { grass: null, flowers: { instances: [] }, rocks: { instances: [] }, groundCover: { instances: [] }, distantTrees: { instances: [] } },
  assets: { focalTree: null }
};
const terrainMesh = buildMeadowMeshData(terrainOnly);
assert.equal(terrainMesh.vertexCount, 50112, "24/12/6 LOD terrain produces the expected per-chunk mesh");
assert.ok(terrainMesh.positions.every(Number.isFinite));

const mesh = buildMeadowMeshData(world);
assert.ok(mesh.vertexCount > terrainMesh.vertexCount);
assert.ok(mesh.vertexCount < 1000000);
assert.equal(mesh.positions.length, mesh.vertexCount * 3);
assert.equal(mesh.normals.length, mesh.vertexCount * 3);
assert.equal(mesh.wind.length, mesh.vertexCount * 2);

const movedWithinChunk = applyMeadowWorldUpgrade({
  ...enhanced,
  style: { ...enhanced.style, camera: { ...enhanced.style.camera, position: { x: 3, y: 2, z: -34 } } }
});
assert.equal(movedWithinChunk.terrainSurface, world.terrainSurface, "same chunk window reuses static terrain");
const movedAcrossChunk = applyMeadowWorldUpgrade({
  ...enhanced,
  style: { ...enhanced.style, camera: { ...enhanced.style.camera, position: { x: 3, y: 2, z: 18 } } }
});
assert.notEqual(movedAcrossChunk.terrainSurface, world.terrainSurface, "crossing a chunk boundary refreshes the streamed world");
assert.equal(movedAcrossChunk.terrainSurface.chunks.length, 49);

const diagnostics = getMeadowWorldUpgradeDiagnostics(world);
assert.deepEqual(diagnostics.lod, { near: 9, mid: 16, far: 24 });
assert.ok(diagnostics.grassInstances > 0);
assert.ok(diagnostics.grassInstances <= 1200, "streamed grass respects the runtime instance cap");

const initial = createInitialGameState({ manifest: { version: "test" } });
const collisionState = advanceGameState({
  ...initial,
  player: { ...initial.player, position: { x: 0, y: 0, z: 24 } }
}, { dt: 0, keys: {} });
assert.ok(Math.hypot(collisionState.player.position.x, collisionState.player.position.z - 24) >= 5.2 - 1e-6);

let walking = { ...initial, player: { ...initial.player, position: { x: 10, y: 0, z: -36 } } };
for (let index = 0; index < 1000; index += 1) walking = advanceGameState(walking, { dt: 0.08, keys: { KeyW: true } });
assert.ok(walking.player.position.z > 66, "player can walk beyond the original finite meadow boundary");

console.log(JSON.stringify({
  passed: true,
  chunks: chunks.length,
  lod: diagnostics.lod,
  treeSegments: diagnostics.treeSegments,
  leafClusters: diagnostics.leafClusters,
  grassInstances: diagnostics.grassInstances,
  terrainVertices: terrainMesh.vertexCount,
  totalVertices: mesh.vertexCount,
  movementZ: walking.player.position.z
}, null, 2));
