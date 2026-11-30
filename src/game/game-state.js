export function createInitialGameState({ manifest, dskInstall, sceneId = "arrival-meadow" } = {}) {
  return Object.freeze({
    id: "into-the-meadow.state",
    version: manifest?.version ?? "0.1.0",
    frame: 0,
    activeSceneId: sceneId,
    activeSessionId: `${sceneId}:session-0`,
    player: Object.freeze({ position: Object.freeze({ x: 0, y: 0, z: -36 }), yaw: 0, pitch: 0, pathProgress: 0 }),
    world: Object.freeze({ meadowAreaId: sceneId, wind: Object.freeze({ strength: 0.38 }), creekUnlocked: false }),
    progression: Object.freeze({ activeObjectiveId: "walk-the-path", completedObjectiveIds: Object.freeze([]), storyBeatIds: Object.freeze(["arrival"]) }),
    dsk: dskInstall?.snapshot?.() ?? null
  });
}

export function advanceGameState(state, input = {}) {
  const dt = Math.min(0.08, Math.max(0, Number(input.dt ?? 1 / 60)));
  const keys = input.keys ?? {};
  // The renderer looks down +Z and its view basis points left on screen.
  // Keep the gameplay axes in player-facing terms so every control agrees:
  // W=forward, S=back, A=left, D=right.
  const forward = (keys.KeyW ? 1 : 0) - (keys.KeyS ? 1 : 0);
  const strafe = (keys.KeyD ? 1 : 0) - (keys.KeyA ? 1 : 0);
  const length = Math.hypot(forward, strafe) || 1;
  const yaw = state.player.yaw - Number(input.lookX ?? 0) * 0.0024;
  const pitch = Math.max(-0.95, Math.min(0.95, state.player.pitch - Number(input.lookY ?? 0) * 0.0024));
  const speed = Number(input.sprint ? 8.5 : 5.6);
  let x = state.player.position.x + ((Math.sin(yaw) * forward - Math.cos(yaw) * strafe) / length) * speed * dt;
  let z = state.player.position.z + ((Math.cos(yaw) * forward + Math.sin(yaw) * strafe) / length) * speed * dt;
  // The streamed world is unbounded; reject invalid coordinates without imposing the old meadow clamp.
  if (!Number.isFinite(x)) x = state.player.position.x;
  if (!Number.isFinite(z)) z = state.player.position.z;
  const treeDx = x;
  const treeDz = z - 24;
  const treeDistance = Math.hypot(treeDx, treeDz);
  if (treeDistance < 5.2) {
    if (treeDistance < 0.001) { x = 0; z = 18.8; }
    else {
      const push = (5.2 - treeDistance) / treeDistance;
      x += treeDx * push;
      z += treeDz * push;
    }
  }
  const pathProgress = Math.max(0, Math.min(1, (z + 43) / 67));
  const completed = new Set(state.progression.completedObjectiveIds); const story = new Set(state.progression.storyBeatIds);
  if (pathProgress >= 0.35) completed.add("walk-the-path");
  let creekUnlocked = state.world.creekUnlocked; let lastEvent = state.lastEvent ?? null;
  if (input.interact && treeDistance <= 8 && !completed.has("inspect-tree")) { completed.add("inspect-tree"); story.add("focal-tree"); creekUnlocked = true; lastEvent = Object.freeze({ id: "focal-tree-inspected", text: "The old tree remembers the way to the creek." }); }
  return Object.freeze({
    ...state,
    frame: state.frame + 1,
    player: Object.freeze({ position: Object.freeze({ x, y: 0, z }), yaw, pitch, pathProgress }),
    world: Object.freeze({ ...state.world, creekUnlocked }),
    progression: Object.freeze({ ...state.progression, activeObjectiveId: completed.has("inspect-tree") ? null : completed.has("walk-the-path") ? "inspect-tree" : "walk-the-path", completedObjectiveIds: Object.freeze([...completed]), storyBeatIds: Object.freeze([...story]) }),
    lastEvent,
    lastTick: Object.freeze({ dt, time: Number(input.time ?? 0) })
  });
}
