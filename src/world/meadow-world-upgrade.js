import { stableHash } from "../render-contract/meadow-render-plan-v2.js";

export const MEADOW_WORLD_UPGRADE_VERSION = "0.5.0";
export const MEADOW_TERRAIN_CHUNK_SIZE = 48;
const CHUNK_RADIUS = 3;
const NEAR_SEGMENTS = 24;
const MID_SEGMENTS = 12;
const FAR_SEGMENTS = 6;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const treeCache = new Map();
const worldCache = new Map();

function finite(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}
function hashUnit(value) {
  let hash = 2166136261;
  for (const character of String(value)) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
  return (hash >>> 0) / 4294967295;
}
function freeze(value) {
  if (Array.isArray(value)) return Object.freeze(value.map(freeze));
  if (value && typeof value === "object") return Object.freeze(Object.fromEntries(Object.entries(value).map(([key, child]) => [key, freeze(child)])));
  return value;
}
function pathDistance(x, z, points = []) {
  let best = Infinity;
  for (let index = 0; index < points.length - 1; index += 1) {
    const a = points[index], b = points[index + 1];
    const dx = finite(b.x) - finite(a.x), dz = finite(b.z) - finite(a.z);
    const lengthSquared = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((x - finite(a.x)) * dx + (z - finite(a.z)) * dz) / lengthSquared));
    best = Math.min(best, Math.hypot(x - (finite(a.x) + dx * t), z - (finite(a.z) + dz * t)));
  }
  return best;
}

export function createMeadowTerrainChunks(camera = {}, options = {}) {
  const size = Math.max(16, finite(options.chunkSize, MEADOW_TERRAIN_CHUNK_SIZE));
  const radius = Math.max(1, Math.min(5, Math.floor(finite(options.radius, CHUNK_RADIUS))));
  const centerX = Math.floor(finite(camera.x) / size);
  const centerZ = Math.floor(finite(camera.z) / size);
  const chunks = [];
  for (let dz = -radius; dz <= radius; dz += 1) for (let dx = -radius; dx <= radius; dx += 1) {
    const ring = Math.max(Math.abs(dx), Math.abs(dz));
    const lod = ring <= 1 ? "near" : ring === 2 ? "mid" : "far";
    const segments = lod === "near" ? NEAR_SEGMENTS : lod === "mid" ? MID_SEGMENTS : FAR_SEGMENTS;
    const gridX = centerX + dx, gridZ = centerZ + dz;
    chunks.push(Object.freeze({
      id: "meadow-chunk-" + gridX + "-" + gridZ,
      gridX, gridZ,
      x: gridX * size + size * 0.5,
      z: gridZ * size + size * 0.5,
      width: size, depth: size,
      xSegments: segments, zSegments: segments,
      edgeSegments: NEAR_SEGMENTS,
      lod, ring
    }));
  }
  return Object.freeze(chunks);
}

function extendGodTree(tree, seed) {
  if (!tree || tree.__worldUpgrade === MEADOW_WORLD_UPGRADE_VERSION) return tree;
  const key = stableHash({ id: tree.id, seed, segments: tree.segments?.length, leaves: tree.leafClusters?.length });
  if (treeCache.has(key)) return treeCache.get(key);
  const segments = [...(tree.segments ?? [])];
  const leaves = (tree.leafClusters ?? []).map((cluster, index) => ({
    ...cluster,
    position: { ...(cluster.position ?? {}), y: finite(cluster.position?.y) + 1.8 + (hashUnit(seed + ":leaf-lift:" + index) - 0.5) * 0.8 },
    radius: finite(cluster.radius, 1.8) * 1.14,
    cardCount: Math.min(12, Math.max(8, finite(cluster.cardCount, 8)))
  }));
  const trunkHeight = Math.max(12, ...segments.filter((part) => part.kind === "trunk").map((part) => finite(part.end?.y)));
  const crownRadius = Math.max(18, finite(tree.shadowRadius, 9) * 2.05);

  for (let index = 0; index < 36; index += 1) {
    const t = 0.25 + hashUnit(seed + ":branch-height:" + index) * 0.58;
    const angle = index * GOLDEN_ANGLE + (hashUnit(seed + ":branch-angle:" + index) - 0.5) * 0.5;
    const start = { x: Math.sin(t * 2) * 0.35, y: trunkHeight * t, z: Math.cos(t * 1.4) * 0.25 };
    const reach = crownRadius * (0.48 + hashUnit(seed + ":branch-reach:" + index) * 0.34);
    const rise = reach * (0.2 + hashUnit(seed + ":branch-rise:" + index) * 0.3);
    const middle = { x: start.x + Math.cos(angle) * reach * 0.48, y: start.y + rise * 0.55, z: start.z + Math.sin(angle) * reach * 0.48 };
    const end = { x: start.x + Math.cos(angle + 0.1) * reach, y: start.y + rise, z: start.z + Math.sin(angle + 0.1) * reach };
    const radius = 0.54 * (1 - t * 0.3);
    segments.push(
      { id: "god-branch-" + index + "-a", kind: "branch", start, end: middle, startRadius: radius, endRadius: radius * 0.66 },
      { id: "god-branch-" + index + "-b", kind: "branch", start: middle, end, startRadius: radius * 0.66, endRadius: radius * 0.18 }
    );
    for (let twig = 0; twig < 2; twig += 1) {
      const twigAngle = angle + (twig ? 1 : -1) * (0.62 + hashUnit(seed + ":twig-angle:" + index + ":" + twig) * 0.42);
      const twigLength = reach * (0.2 + hashUnit(seed + ":twig-length:" + index + ":" + twig) * 0.18);
      const twigStart = { x: middle.x, y: middle.y, z: middle.z };
      const twigEnd = { x: twigStart.x + Math.cos(twigAngle) * twigLength, y: twigStart.y + twigLength * 0.3, z: twigStart.z + Math.sin(twigAngle) * twigLength };
      segments.push({ id: "god-twig-" + index + "-" + twig, kind: "branch", start: twigStart, end: twigEnd, startRadius: radius * 0.32, endRadius: radius * 0.07 });
      leaves.push({
        id: "god-twig-leaf-" + index + "-" + twig, type: "leaf-card-cluster",
        position: twigEnd, radius: crownRadius * 0.1, cardCount: 10,
        windPhase: hashUnit(seed + ":twig-wind:" + index + ":" + twig), tint: 0.96
      });
    }
    for (let cluster = 0; cluster < 2; cluster += 1) {
      const offsetAngle = angle + cluster * Math.PI + hashUnit(seed + ":canopy-angle:" + index + ":" + cluster) * 0.5;
      const offset = crownRadius * (0.06 + hashUnit(seed + ":canopy-offset:" + index + ":" + cluster) * 0.08);
      const along = 0.7 + hashUnit(seed + ":canopy-along:" + index + ":" + cluster) * 0.24;
      leaves.push({
        id: "god-canopy-" + index + "-" + cluster, type: "leaf-card-cluster",
        position: {
          x: middle.x + (end.x - middle.x) * along + Math.cos(offsetAngle) * offset,
          y: middle.y + (end.y - middle.y) * along + offset * 0.22,
          z: middle.z + (end.z - middle.z) * along + Math.sin(offsetAngle) * offset
        },
        radius: crownRadius * 0.12, cardCount: 11,
        windPhase: hashUnit(seed + ":canopy-wind:" + index + ":" + cluster), tint: 0.94
      });
    }
  }

  for (let index = 0; index < 72; index += 1) {
    const angle = index * GOLDEN_ANGLE + hashUnit(seed + ":crown-angle:" + index) * 0.5;
    const radial = crownRadius * Math.sqrt(hashUnit(seed + ":crown-radius:" + index)) * 0.78;
    const y = trunkHeight * (0.52 + hashUnit(seed + ":crown-height:" + index) * 0.62);
    leaves.push({
      id: "god-crown-fill-" + index, type: "leaf-card-cluster",
      position: { x: Math.cos(angle) * radial, y, z: Math.sin(angle) * radial * 0.82 },
      radius: 3.4 + hashUnit(seed + ":crown-size:" + index) * 2.2,
      cardCount: 10, windPhase: hashUnit(seed + ":crown-wind:" + index), tint: 0.9
    });
  }

  for (let index = 0; index < 18; index += 1) {
    const angle = index / 18 * Math.PI * 2 + hashUnit(seed + ":root-angle:" + index) * 0.12;
    const length = 3.8 + hashUnit(seed + ":root-length:" + index) * 3.8;
    const x = Math.cos(angle) * length, z = Math.sin(angle) * length;
    // Keep the approach corridor clear while allowing roots to emerge around the trunk.
    if (z < -1 && Math.abs(x) < 5.2) continue;
    const radius = 0.34 + hashUnit(seed + ":root-width:" + index) * 0.22;
    segments.push({
      id: "god-root-" + index, kind: "root",
      start: { x: 0, y: 0.08, z: 0 }, end: { x, y: -0.22, z },
      startRadius: radius * 2.8, endRadius: 0.13
    });
  }

  const upgraded = freeze({
    ...tree,
    __worldUpgrade: MEADOW_WORLD_UPGRADE_VERSION,
    archetypeId: "into-the-meadow-god-tree-v1",
    segments, leafClusters: leaves,
    shadowRadius: Math.max(20, crownRadius),
    outlineWeight: 0.045,
    canopy: { width: crownRadius * 2.1, depth: crownRadius * 1.85, layered: true }
  });
  treeCache.set(key, upgraded);
  return upgraded;
}

function extendVegetation(fields = {}, chunks = [], area = {}, seed = "meadow", path = {}) {
  const grass = fields.grass ?? {};
  const batches = grass.staticBatches ?? [];
  const groups = new Map();
  for (const group of grass.drawGroups ?? []) groups.set(group.batchId, { ...group, instances: [...(group.instances ?? [])] });
  let totalGrass = [...groups.values()].reduce((sum, group) => sum + group.instances.length, 0);
  const flowers = [...(fields.flowers?.instances ?? [])];
  const rocks = [...(fields.rocks?.instances ?? [])];
  const cover = [...(fields.groundCover?.instances ?? [])];
  const distantTrees = [...(fields.distantTrees?.instances ?? [])];
  const halfWidth = finite(area.width, 90) * 0.5;
  const halfDepth = finite(area.depth, 110) * 0.5;
  const anchorX = finite(area.anchor?.x), anchorZ = finite(area.anchor?.z);
  const pathPoints = path.points ?? [];
  const pathWidth = finite(path.width, 3.5);

  const addGrass = (chunk, index, x, z) => {
    if (totalGrass >= 1200) return;
    const lodBatches = batches.filter((batch) => batch.lod === chunk.lod);
    if (!lodBatches.length) return;
    const batch = lodBatches[Math.floor(hashUnit(seed + ":" + chunk.id + ":grass-batch:" + index) * lodBatches.length)];
    if (!groups.has(batch.id)) groups.set(batch.id, {
      batchId: batch.id, material: batch.material, lod: batch.lod, cardCount: batch.cardCount, instances: []
    });
    const group = groups.get(batch.id);
    group.instances.push({
      x, z,
      rotation: hashUnit(seed + ":" + chunk.id + ":grass-r:" + index) * Math.PI * 2,
      scale: 0.7 + hashUnit(seed + ":" + chunk.id + ":grass-s:" + index) * 0.65,
      tint: [0.72 + hashUnit(seed + ":grass-tr:" + index) * 0.18, 0.78 + hashUnit(seed + ":grass-tg:" + index) * 0.14, 0.42 + hashUnit(seed + ":grass-tb:" + index) * 0.18],
      windPhase: hashUnit(seed + ":" + chunk.id + ":grass-w:" + index),
      patchId: chunk.id
    });
    totalGrass += 1;
  };

  for (const chunk of chunks) {
    const grassCount = chunk.lod === "near" ? 16 : chunk.lod === "mid" ? 9 : 4;
    for (let index = 0; index < grassCount; index += 1) {
      const x = chunk.x + (hashUnit(seed + ":" + chunk.id + ":gx:" + index) - 0.5) * chunk.width * 0.9;
      const z = chunk.z + (hashUnit(seed + ":" + chunk.id + ":gz:" + index) - 0.5) * chunk.depth * 0.9;
      if (Math.abs(x - anchorX) < halfWidth && Math.abs(z - anchorZ) < halfDepth) continue;
      if (pathDistance(x, z, pathPoints) < pathWidth * 0.5 + 3.5) continue;
      addGrass(chunk, index, x, z);
    }

    const flowerCount = chunk.lod === "near" ? 3 : chunk.lod === "mid" ? 2 : 1;
    for (let index = 0; index < flowerCount; index += 1) {
      const x = chunk.x + (hashUnit(seed + ":" + chunk.id + ":fx:" + index) - 0.5) * chunk.width * 0.76;
      const z = chunk.z + (hashUnit(seed + ":" + chunk.id + ":fz:" + index) - 0.5) * chunk.depth * 0.76;
      if ((Math.abs(x - anchorX) < halfWidth && Math.abs(z - anchorZ) < halfDepth) || pathDistance(x, z, pathPoints) < pathWidth * 0.5 + 4) continue;
      flowers.push({
        id: chunk.id + "-flower-" + index, type: "wildflower-cluster-instance",
        archetypeId: index % 2 ? "wildflower-cluster-pink-b" : "wildflower-cluster-pink-a",
        position: { x, y: 0, z }, rotation: hashUnit(seed + ":" + chunk.id + ":fr:" + index) * Math.PI * 2,
        scale: 0.8 + hashUnit(seed + ":" + chunk.id + ":fs:" + index) * 0.42,
        spread: 0.75, flowerCount: 5 + Math.floor(hashUnit(seed + ":" + chunk.id + ":fn:" + index) * 4),
        color: index % 2 ? "#d58ca8" : "#e6b2a8", accent: "#e8d39a",
        windPhase: hashUnit(seed + ":" + chunk.id + ":fw:" + index)
      });
    }

    if (chunk.ring >= 1 && chunk.ring <= 2) {
      const x = chunk.x + (hashUnit(seed + ":" + chunk.id + ":rx") - 0.5) * chunk.width * 0.68;
      const z = chunk.z + (hashUnit(seed + ":" + chunk.id + ":rz") - 0.5) * chunk.depth * 0.68;
      if (!(Math.abs(x - anchorX) < halfWidth && Math.abs(z - anchorZ) < halfDepth) && pathDistance(x, z, pathPoints) > pathWidth * 0.5 + 4) {
        rocks.push({
          id: chunk.id + "-rock", type: "rock-instance",
          archetypeId: ["meadow-rock-a", "meadow-rock-b", "meadow-rock-c", "meadow-rock-d"][Math.floor(hashUnit(seed + ":" + chunk.id + ":rk") * 4)],
          position: { x, y: 0, z }, rotation: hashUnit(seed + ":" + chunk.id + ":rr") * Math.PI * 2,
          scale: 0.5 + hashUnit(seed + ":" + chunk.id + ":rs") * 0.6,
          color: "#737d6d", accent: "#b1b79b", moss: 0.35
        });
      }
    }

    const coverCount = chunk.lod === "near" ? 3 : chunk.lod === "mid" ? 2 : 1;
    for (let index = 0; index < coverCount; index += 1) {
      const x = chunk.x + (hashUnit(seed + ":" + chunk.id + ":cx:" + index) - 0.5) * chunk.width * 0.8;
      const z = chunk.z + (hashUnit(seed + ":" + chunk.id + ":cz:" + index) - 0.5) * chunk.depth * 0.8;
      if (!(Math.abs(x - anchorX) < halfWidth && Math.abs(z - anchorZ) < halfDepth) && pathDistance(x, z, pathPoints) > pathWidth * 0.5 + 3) {
        cover.push({
          id: chunk.id + "-cover-" + index, type: "ground-cover-instance",
          archetypeId: index % 2 ? "broadleaf-cover-b" : "broadleaf-cover-a",
          position: { x, y: 0, z }, rotation: hashUnit(seed + ":" + chunk.id + ":cr:" + index) * Math.PI * 2,
          scale: 0.72 + hashUnit(seed + ":" + chunk.id + ":cs:" + index) * 0.62,
          windPhase: hashUnit(seed + ":" + chunk.id + ":cw:" + index)
        });
      }
    }

    if (chunk.ring >= 2) {
      const x = chunk.x + (hashUnit(seed + ":" + chunk.id + ":tx") - 0.5) * chunk.width * 0.52;
      const z = chunk.z + (hashUnit(seed + ":" + chunk.id + ":tz") - 0.5) * chunk.depth * 0.52;
      if (!(Math.abs(x - anchorX) < halfWidth && Math.abs(z - anchorZ) < halfDepth)) {
        distantTrees.push({
          id: chunk.id + "-distant-tree", type: "distant-tree-instance",
          archetypeId: ["distant-tree-columnar", "distant-tree-wide", "distant-tree-sparse"][Math.floor(hashUnit(seed + ":" + chunk.id + ":tk") * 3)],
          position: { x, y: 0, z }, rotation: hashUnit(seed + ":" + chunk.id + ":tr") * Math.PI * 2,
          scale: 0.9 + hashUnit(seed + ":" + chunk.id + ":ts") * 0.55,
          windPhase: hashUnit(seed + ":" + chunk.id + ":tw"), color: "#1e3829", accent: "#54734a"
        });
      }
    }
  }

  const drawGroups = [...groups.values()].map((group) => freeze({
    ...group,
    instanceCount: group.instances.length,
    instances: group.instances
  }));
  return freeze({
    ...fields,
    grass: { ...grass, drawGroups },
    flowers: { ...(fields.flowers ?? {}), instances: flowers },
    rocks: { ...(fields.rocks ?? {}), instances: rocks },
    groundCover: { ...(fields.groundCover ?? {}), instances: cover },
    distantTrees: { ...(fields.distantTrees ?? {}), instances: distantTrees }
  });
}

export function applyMeadowWorldUpgrade(plan = {}) {
  const camera = plan.style?.camera?.position ?? { x: 0, z: -36 };
  const chunks = createMeadowTerrainChunks(camera);
  const chunkSize = MEADOW_TERRAIN_CHUNK_SIZE;
  const centerX = Math.floor(finite(camera.x) / chunkSize) * chunkSize + chunkSize * 0.5;
  const centerZ = Math.floor(finite(camera.z) / chunkSize) * chunkSize + chunkSize * 0.5;
  const cacheKey = stableHash({
    source: plan.contract?.topologyKey,
    chunks: chunks.map((chunk) => chunk.id)
  });
  const cached = worldCache.get(cacheKey);
  if (cached) return Object.freeze({ ...cached, style: plan.style, time: plan.time });

  const tree = extendGodTree(plan.assets?.focalTree, plan.seed ?? plan.id ?? "meadow");
  const path = plan.terrainSurface?.path ?? plan.pathSurface ?? {};
  const fields = extendVegetation(plan.fields, chunks, plan.area, plan.seed ?? plan.id ?? "meadow", path);
  const span = chunkSize * (CHUNK_RADIUS * 2 + 1);
  const oldSurface = plan.terrainSurface ?? {};
  const oldHeight = oldSurface.height ?? {};
  const oldMaterial = oldSurface.material ?? {};
  const terrainObjects = (plan.world?.terrain?.objects ?? []).map((object) => object.id === "Terrain_Mountain_01"
    ? freeze({
        ...object,
        position: { ...object.position, x: centerX, z: centerZ + 178 },
        elevation: Math.max(34, finite(object.elevation, 0)),
        visuals: { ...object.visuals, mesh: {
          ...object.visuals?.mesh,
          halfWidth: chunkSize * 5.2,
          depth: 96,
          frontOffset: -54,
          depthSegments: 18,
          segments: 96,
          crestDepth: 48
        } }
      })
    : object);
  const terrainSurface = freeze({
    ...oldSurface,
    bounds: { x: centerX, y: finite(oldSurface.bounds?.y), z: centerZ, width: span, depth: span },
    resolution: { xSegments: NEAR_SEGMENTS, zSegments: NEAR_SEGMENTS },
    chunks,
    height: {
      ...oldHeight,
      macroAmplitude: Math.max(4.4, finite(oldHeight.macroAmplitude, 0)),
      macroScale: 0.017,
      microAmplitude: Math.max(0.65, finite(oldHeight.microAmplitude, 0)),
      microScale: 0.085,
      pathFlatten: 0.24,
      rutDepth: 0.075
    },
    material: { ...oldMaterial, variation: Math.max(0.58, finite(oldMaterial.variation, 0)) },
    streaming: {
      enabled: true, chunkSize, radius: CHUNK_RADIUS, activeChunks: chunks.length,
      nearSegments: NEAR_SEGMENTS, midSegments: MID_SEGMENTS, farSegments: FAR_SEGMENTS,
      unloadOutsideRadius: true
    }
  });
  const oldHills = plan.atmosphere?.hills ?? [];
  const atmosphere = plan.atmosphere ? freeze({
    ...plan.atmosphere,
    hills: [
      oldHills[0] ?? { id: "hero-ridge", y: 0.72, color: "#788d76", alpha: 0.5 },
      { id: "middle-ridge", y: 0.7, color: "#71867b", alpha: 0.36 },
      { id: "far-ridge", y: 0.58, color: "#536e78", alpha: 0.28 }
    ]
  }) : plan.atmosphere;
  const area = freeze({
    ...plan.area,
    anchor: { ...plan.area?.anchor, x: centerX, z: centerZ },
    width: span, depth: span
  });
  const descriptorCounts = Object.freeze({
    ...(plan.contract?.descriptorCounts ?? {}),
    terrainChunks: chunks.length,
    terrainNearChunks: chunks.filter((chunk) => chunk.lod === "near").length,
    terrainMidChunks: chunks.filter((chunk) => chunk.lod === "mid").length,
    terrainFarChunks: chunks.filter((chunk) => chunk.lod === "far").length,
    treeSegments: tree?.segments?.length ?? 0,
    leafClusters: tree?.leafClusters?.length ?? 0,
    grassInstances: fields.grass?.drawGroups?.reduce((sum, group) => sum + (group.instances?.length ?? 0), 0) ?? 0,
    flowerClusters: fields.flowers?.instances?.length ?? 0,
    rocks: fields.rocks?.instances?.length ?? 0,
    groundCover: fields.groundCover?.instances?.length ?? 0,
    distantTrees: fields.distantTrees?.instances?.length ?? 0
  });
  const topologyKey = stableHash({
    source: plan.contract?.topologyKey, chunks: chunks.map((chunk) => chunk.id),
    tree: [tree?.segments?.length ?? 0, tree?.leafClusters?.length ?? 0],
    population: [descriptorCounts.grassInstances, descriptorCounts.flowerClusters, descriptorCounts.rocks, descriptorCounts.groundCover, descriptorCounts.distantTrees]
  });
  const upgraded = Object.freeze({
    ...plan,
    area, atmosphere, terrainSurface, fields,
    world: Object.freeze({
      ...(plan.world ?? {}),
      terrain: Object.freeze({ ...(plan.world?.terrain ?? {}), objects: Object.freeze(terrainObjects) })
    }),
    assets: Object.freeze({ ...(plan.assets ?? {}), focalTree: tree }),
    contract: Object.freeze({
      ...(plan.contract ?? {}),
      topologyKey, descriptorCounts,
      worldUpgrade: Object.freeze({
        version: MEADOW_WORLD_UPGRADE_VERSION,
        activeChunks: chunks.length,
        activeCenter: Object.freeze({ x: centerX, z: centerZ })
      })
    }),
    stats: Object.freeze({
      ...(plan.stats ?? {}),
      terrainChunkCount: chunks.length,
      godTreeSegments: tree?.segments?.length ?? 0,
      godTreeLeafClusters: tree?.leafClusters?.length ?? 0
    })
  });
  worldCache.set(cacheKey, upgraded);
  while (worldCache.size > 4) worldCache.delete(worldCache.keys().next().value);
  return upgraded;
}

export function getMeadowWorldUpgradeDiagnostics(plan = {}) {
  return Object.freeze({
    version: MEADOW_WORLD_UPGRADE_VERSION,
    chunks: plan.terrainSurface?.chunks?.length ?? 0,
    lod: Object.freeze({
      near: plan.contract?.descriptorCounts?.terrainNearChunks ?? 0,
      mid: plan.contract?.descriptorCounts?.terrainMidChunks ?? 0,
      far: plan.contract?.descriptorCounts?.terrainFarChunks ?? 0
    }),
    treeSegments: plan.assets?.focalTree?.segments?.length ?? 0,
    leafClusters: plan.assets?.focalTree?.leafClusters?.length ?? 0,
    grassInstances: plan.contract?.descriptorCounts?.grassInstances ?? 0
  });
}
