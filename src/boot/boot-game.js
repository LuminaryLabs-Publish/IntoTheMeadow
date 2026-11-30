const canvas = document.querySelector("#scene");
const hud = document.querySelector("#hud");
const statusEl = document.querySelector("#status");
const loadingEl = document.querySelector("#loading");
const stageEl = document.querySelector("#loading-stage");
const progressEl = document.querySelector("#loading-progress");
const percentEl = document.querySelector("#loading-percent");
const retryEl = document.querySelector("#loading-retry");
const params = new URLSearchParams(location.search);
const debug = params.has("debug");
const observation = debug && params.get("editor-observation") === "1";

function onLoading(progress, message, state = "loading") {
  if (progress != null) {
    progressEl.value = progress;
    percentEl.textContent = `${progress}%`;
  }
  stageEl.textContent = message;
  loadingEl.dataset.state = state;
  loadingEl.setAttribute("aria-busy", String(state === "loading"));
  loadingEl.setAttribute("aria-hidden", String(state === "ready"));
  retryEl.hidden = state !== "error";
}
retryEl.addEventListener("click", () => location.reload());

async function boot() {
  const { startWebHost } = await import("../hosts/web-host.js?v=0.4.1-terrain-loading");
  await startWebHost({ canvas, hud, statusEl, onLoading, debug, observation });
}
boot().catch((error) => {
  if (hud) hud.hidden = false;
  if (statusEl) statusEl.textContent = String(error?.stack ?? error?.message ?? error);
  onLoading(null, `failed to boot IntoTheMeadow: ${error?.message ?? error}`, "error");
  console.error(error);
});
