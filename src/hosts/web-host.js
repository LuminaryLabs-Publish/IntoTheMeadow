import { GAME_MANIFEST } from "../content/game-manifest.js";
import { createIntoTheMeadowGame } from "../game/create-into-the-meadow-game.js";
import { exposeGameHost } from "../boot/expose-game-host.js";
import { createRenderPlanEnhancer } from "../game/enhance-render-plan.js";
import { createMeadowWebglRendererV2 } from "../renderers/meadow-webgl-renderer-v2-compatible.js?v=0.3.0-headless-editor";
import { installIntoTheMeadowEditorBridge } from "../editor/install-editor-bridge.js?v=0.3.0-headless-editor";
import { applyMeadowWorldUpgrade, getMeadowWorldUpgradeDiagnostics } from "../world/meadow-world-upgrade.js?v=0.5.0";
import { sampleMeadowTerrain } from "../renderers/meadow-mesh-builder-v2.js";

async function loadExternalKits() {
  const meadowAreaEntry = GAME_MANIFEST.externalKits.find((entry) => entry.id === "meadow-area-kit");
  if (!meadowAreaEntry?.url) throw new Error("GAME_MANIFEST is missing meadow-area-kit URL");
  let timeout;
  const meadowAreaModule = await Promise.race([
    import(meadowAreaEntry.url),
    new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error("Meadow dependencies timed out; retry loading.")), 20000); })
  ]).finally(() => clearTimeout(timeout));
  if (typeof meadowAreaModule.createMeadowAreaKit !== "function") {
    throw new Error("meadow-area-kit did not expose createMeadowAreaKit");
  }
  return Object.freeze({ createMeadowAreaKit: meadowAreaModule.createMeadowAreaKit });
}

// Yield without requiring animation frames: hidden or headless tabs may pause rAF.
const nextPaint = () => new Promise((resolve) => setTimeout(resolve, 16));

export async function startWebHost({ canvas, hud, statusEl, onLoading = () => {}, debug = false, observation = false } = {}) {
  if (!canvas) throw new Error("IntoTheMeadow web host requires a canvas.");
  const externalKits = await loadExternalKits();
  onLoading(25, "Dependencies loaded");
  await nextPaint();
  const game = await createIntoTheMeadowGame({ externalKits });
  game.load();
  onLoading(50, "World initialized");
  await nextPaint();
  const renderer = createMeadowWebglRendererV2({ canvas });
  const planEnhancer = createRenderPlanEnhancer();
  const initialRawPlan = game.getRenderPlan(0);
  const stableCamera = initialRawPlan.style.camera;
  const initialEnhancedPlan = planEnhancer.enhance({ ...initialRawPlan, style: { ...initialRawPlan.style, camera: stableCamera } });
  const initialPlan = applyMeadowWorldUpgrade({ ...initialEnhancedPlan, style: { ...initialEnhancedPlan.style, camera: initialRawPlan.style.camera } });
  if (!initialPlan.contract?.validation?.passed) throw new Error(`meadow render contract failed: ${initialPlan.contract?.validation?.failures?.join("; ")}`);
  onLoading(75, "Terrain composed; rendering meadow...");
  await nextPaint();
  let lastPlan = null;
  let lastRender = null;
  let stopped = false;
  let firstFrame = true;
  const keys = Object.create(null);
  let lookX = 0;
  let lookY = 0;
  let eventMessage = "";
  const onKey = (event) => {
    if (["KeyW", "KeyA", "KeyS", "KeyD", "ShiftLeft", "ShiftRight", "KeyE"].includes(event.code)) event.preventDefault();
    keys[event.code] = event.type === "keydown";
    if (event.type === "keydown" && event.code === "KeyE") { const next = game.interact(); eventMessage = next.lastEvent?.text ?? ""; game.save(); }
  };
  const onMouseMove = (event) => { if (document.pointerLockElement === canvas) { lookX += event.movementX; lookY += event.movementY; } };
  const onCanvasClick = () => canvas.requestPointerLock?.();
  addEventListener("keydown", onKey); addEventListener("keyup", onKey); addEventListener("mousemove", onMouseMove); canvas.addEventListener("click", onCanvasClick);

  const gameHost = exposeGameHost({
    ...game,
    renderer,
    planEnhancer,
    getRenderPlan: () => lastPlan ?? planEnhancer.enhance(game.getRenderPlan(0)),
    getRenderSnapshot: () => lastRender ?? renderer.getSnapshot(),
    getRenderEnhancerSnapshot: () => planEnhancer.getSnapshot(),
    getSnapshot: () => ({
      ...game.getSnapshot(),
      enhancedRenderPlan: lastPlan,
      render: lastRender ?? renderer.getSnapshot(),
      renderEnhancer: planEnhancer.getSnapshot()
    })
  });
  const editorBridge = installIntoTheMeadowEditorBridge({ gameHost, canvas });

  if (hud) hud.hidden = !debug;

  function showFatal(error) {
    stopped = true;
    if (hud) hud.hidden = false;
    if (statusEl) statusEl.textContent = String(error?.stack ?? error?.message ?? error);
    onLoading(null, `IntoTheMeadow renderer stopped: ${error?.message ?? error}`, "error");
    console.error(error);
  }

  function frame(now) {
    if (stopped) return;
    try {
      const time = now / 1000;
      game.tick({ time, dt: 1 / 60, keys, lookX, lookY, sprint: keys.ShiftLeft || keys.ShiftRight });
      lookX = 0; lookY = 0;
      const rawPlan = game.getRenderPlan(time);
      // Keep camera motion out of the static enhancer key; only the chunk window changes topology.
      const enhanced = planEnhancer.enhance({ ...rawPlan, style: { ...rawPlan.style, camera: stableCamera } });
      const streamed = applyMeadowWorldUpgrade({ ...enhanced, style: { ...enhanced.style, camera: rawPlan.style.camera } });
      const player = game.getState().player;
      const groundY = sampleMeadowTerrain(streamed, player.position.x, player.position.z).position[1];
      const targetX = player.position.x + Math.sin(player.yaw) * 12;
      const targetZ = player.position.z + Math.cos(player.yaw) * 12;
      const targetY = sampleMeadowTerrain(streamed, targetX, targetZ).position[1];
      const camera = Object.freeze({
        ...rawPlan.style.camera,
        position: Object.freeze({ ...rawPlan.style.camera.position, y: groundY + 2.05 }),
        target: Object.freeze({ ...rawPlan.style.camera.target, y: targetY + 2.05 + Math.sin(player.pitch) * 12 })
      });
      const plan = Object.freeze({ ...streamed, style: Object.freeze({ ...streamed.style, camera }) });
      if (!plan.contract?.validation?.passed) {
        throw new Error(`meadow render contract failed: ${plan.contract?.validation?.failures?.join("; ")}`);
      }
      lastPlan = plan;
      lastRender = renderer.render(plan);
      if (firstFrame) {
        if (!lastRender.vertexCount) throw new Error("First meadow frame contains no geometry");
        firstFrame = false;
        onLoading(100, "Meadow ready", "ready");
      }

      if (debug && statusEl) {
        const diagnostics = game.getDiagnostics();
        const counts = plan.contract.descriptorCounts;
        const worldDiagnostics = getMeadowWorldUpgradeDiagnostics(plan);
        statusEl.textContent = [
          diagnostics.validation.passed ? "ok" : "bad",
          `schema:v${plan.schemaVersion}`,
          `grass:${counts.grassInstances}`,
          `flowers:${counts.flowerClusters}`,
          `rocks:${counts.rocks}`,
          `chunks:${worldDiagnostics.chunks}`,
          `lod:${worldDiagnostics.lod.near}/${worldDiagnostics.lod.mid}/${worldDiagnostics.lod.far}`,
          `tree:${worldDiagnostics.treeSegments}/${worldDiagnostics.leafClusters}`,
          `vertices:${lastRender.vertexCount}`,
          `gpu:${lastRender.cacheState}`,
          `plan:${plan.runtime?.enhancerCache?.state ?? "warming"}`,
          `editor:${editorBridge.protocol}`
        ].join(" · ");
      }
      if (!debug && hud) {
        const state = game.getState();
        const nearTree = Math.hypot(state.player.position.x, state.player.position.z - 24) < 8;
        hud.hidden = false;
        statusEl.textContent = eventMessage || (nearTree ? "Press E to inspect the God Tree" : state.progression.activeObjectiveId === "inspect-tree" ? "Find the old tree" : "Follow the meadow path");
      }
      // CI captures the genuine first frame and diagnostics without a continuous GPU workload.
      if (observation) stopped = true;
      else requestAnimationFrame(frame);
    } catch (error) {
      showFatal(error);
    }
  }

  // Render the first frame even when the browser has not started animation callbacks.
  frame(performance.now());
  return Object.freeze({
    game,
    renderer,
    planEnhancer,
    editorBridge,
    stop() { stopped = true; },
    start() {
      if (!stopped) return;
      stopped = false;
      requestAnimationFrame(frame);
    },
    dispose() { removeEventListener("keydown", onKey); removeEventListener("keyup", onKey); removeEventListener("mousemove", onMouseMove); canvas.removeEventListener("click", onCanvasClick); }
  });
}
