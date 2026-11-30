// World-owned descriptor for the first extracted legacy landform.
export const MOUNTAIN_ID = "Terrain_Mountain_01";
const PATH = "World/Terrain/" + MOUNTAIN_ID;
const KEYS = new Set(["position", "rotation", "scale", "seed", "elevation"]);
const finite = (v, fallback = 0) => Number.isFinite(Number(v)) ? Number(v) : fallback;

function record(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new TypeError(label + " must be an object");
}
function number(value, label, positive = false) {
  if (typeof value !== "number" || !Number.isFinite(value) || (positive && value <= 0)) throw new RangeError("Invalid " + label);
  return value;
}
export function mergeMountainConfig(current = {}, patch = {}) {
  record(patch, "mountain configuration");
  for (const key of Object.keys(patch)) if (!KEYS.has(key)) throw new Error("Unknown mountain property: " + key);
  const next = { ...current, ...patch };
  if (Object.hasOwn(patch, "position")) {
    record(patch.position, "position");
    for (const key of Object.keys(patch.position)) {
      if (!["x", "y", "z"].includes(key)) throw new Error("Unknown position axis: " + key);
      number(patch.position[key], "position." + key);
    }
    next.position = Object.freeze({ ...current.position, ...patch.position });
  }
  if (Object.hasOwn(next, "rotation")) number(next.rotation, "rotation");
  if (Object.hasOwn(next, "scale")) number(next.scale, "scale", true);
  if (Object.hasOwn(next, "elevation")) number(next.elevation, "elevation", true);
  if (Object.hasOwn(next, "seed") && (typeof next.seed !== "string" || !next.seed.trim())) throw new TypeError("Invalid seed");
  return Object.freeze(next);
}
export function createMountainTerrain(area = {}, atmosphere, overrides = {}) {
  const config = mergeMountainConfig({}, overrides);
  const hill = atmosphere?.hills?.[0];
  if (!atmosphere?.enabled || !hill) return null;
  const hillY = finite(hill.y, 0.4);
  const legacyElevation = 7 + (1 - hillY) * 6;
  const position = Object.freeze({
    x: finite(area.anchor?.x),
    y: finite(area.anchor?.y) - 0.04,
    z: finite(area.anchor?.z) + finite(area.depth, 110) * 0.62,
    ...config.position
  });
  return Object.freeze({
    id: MOUNTAIN_ID,
    path: PATH,
    type: "procedural-terrain-landform",
    position,
    rotation: config.rotation ?? 0, // radians around Y
    scale: config.scale ?? 1,       // uniform
    seed: config.seed ?? "legacy",
    elevation: config.elevation ?? legacyElevation,
    visuals: Object.freeze({ mesh: Object.freeze({
      path: PATH + "/Visuals/Mesh",
      generator: "ridge-heightfield-v2",
      halfWidth: finite(area.width, 90) * 1.45,
      depth: 24,
      frontOffset: -20,
      depthSegments: 10,
      segments: 32,
      color: hill.color,
      crestDepth: 16
    }) })
  });
}

function seedPhase(seed, channel) {
  if (seed === "legacy") return 0;
  let hash = 2166136261;
  for (const c of seed + ":" + channel) hash = Math.imul(hash ^ c.charCodeAt(0), 16777619);
  return (hash >>> 0) / 4294967295 * Math.PI * 2;
}

// A continuous heightfield with front slope, crest, rear slope and tapered ends.
export function buildMountainQuads(object) {
  const { position: p, rotation, scale, seed, elevation } = object;
  const { halfWidth, depth, depthSegments, segments, crestDepth, frontOffset } = object.visuals.mesh;
  const phaseA = seedPhase(seed, "a"), phaseB = seedPhase(seed, "b");
  const c = Math.cos(rotation), s = Math.sin(rotation);
  const smooth = (t) => t * t * (3 - 2 * t);
  function vertex(i, j) {
    const u = i / segments, z = j / depthSegments * depth;
    const x = (u * 2 - 1) * halfWidth;
    const endFade = smooth(Math.min(1, u * 8, (1 - u) * 8));
    const wave = Math.sin(i * 0.73 + phaseA) * 1.7 + Math.sin(i * 0.21 + 0.4 + phaseB) * 0.9;
    const ridge = elevation + wave * Math.min(1, elevation / 2.6);
    const slope = smooth(z <= crestDepth ? z / crestDepth : (depth - z) / (depth - crestDepth));
    // Lower the foot beneath the legacy ground to avoid coplanar edges.
    const y = -0.24 + (ridge + 0.24) * endFade * slope;
    const localZ = z + frontOffset;
    return [p.x + (x * c - localZ * s) * scale, p.y + y * scale, p.z + (x * s + localZ * c) * scale];
  }
  const quads = [];
  for (let j = 0; j < depthSegments; j++) {
    for (let i = 0; i < segments; i++) {
      // Upward winding matches the heightfield surface normal.
      quads.push([vertex(i, j), vertex(i, j + 1), vertex(i + 1, j + 1), vertex(i + 1, j)]);
    }
  }
  return quads;
}
