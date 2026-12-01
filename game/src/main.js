// Entry point for EMBER ISLE v4. Boots the simulation, the flat 2D canvas
// renderer and the HUD, and runs the fixed-step loop. With ?shot=<name> it instead plays
// the scripted playthrough for that dossier frame, renders it once, and stops
// — the same code path a player uses, driven by the autopilot.
import { CLOCK } from './config.js';
import { createGame, stepGame, clockString } from './sim.js';
import { updateHUD, setShotOverlay, takeBoonPick, takeCraftPick } from './ui.js';
import { makeShot } from './shots.js';
import { Renderer } from './render.js';
import { createInput, bindInput } from './input.js';

const params = new URLSearchParams(location.search);
const shotName = params.get('shot');
const canvas = document.getElementById('game');
const status = document.getElementById('status');

function fitCanvas() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(canvas.clientWidth * dpr);
  canvas.height = Math.round(canvas.clientHeight * dpr);
}

async function boot() {
  fitCanvas();
  const renderer = new Renderer(canvas);
  const input = createInput();
  bindInput(input, canvas, () => { paused = !paused; });

  if (shotName) {
    // Dossier mode: scripted playthrough, one frozen frame.
    document.body.classList.add('shot');
    const { state, cam, overlay } = makeShot(shotName);
    renderer.buildStatic(state.world);
    setShotOverlay(overlay);
    // The win screen is driven by state.rescued; the ledger needs its numbers.
    updateHUD(state, renderer);
    renderer.render(state, cam);
    updateHUD(state, renderer); // second pass: labels need the first render's matrices
    renderer.render(state, cam);
    window.__shotReady = true;
    document.title = 'SHOT READY';
    window.__game = state;
    return;
  }

  // Play mode (flat 2D: the side-view tiny-planet camera follows the
  // castaway round the rim).
  const state = createGame(7);
  renderer.buildStatic(state.world);
  window.__game = state;
  let paused = false;
  let last = performance.now();
  let acc = 0;
  const STEP = 1 / 60;
  const cam = { dist: 13.5, height: 11, panX: 0, panZ: 0 };

  function frame(now) {
    requestAnimationFrame(frame);
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (paused) return;
    acc += dt;
    while (acc >= STEP) {
      // Mouse picks from the HUD (boon chooser, quick craft, catalog).
      const bp = takeBoonPick();
      if (bp !== null) input.boon = bp;
      const cp = takeCraftPick();
      if (cp !== null) input.craft = cp;
      stepGame(state, input, STEP);
      // Edge actions are consumed once per step.
      input.gather = false; input.eat = false; input.thrust = false;
      input.feed = false; input.feedBeacon = false; input.flare = false;
      input.bandage = false; input.waterskin = false;
      input.use = null; input.craft = null; input.boon = null; input.turn = 0;
      acc -= STEP;
      if (state.dead || state.rescued) break;
    }
    cam.panX = input.panX || 0;
    cam.panZ = input.panZ || 0;
    renderer.render(state, cam);
    updateHUD(state, renderer);
    status.textContent = `Day ${Math.min(state.day, CLOCK.nightsToWin)} of ${CLOCK.nightsToWin}, ${clockString(state)}, score ${state.score}` +
      (state.dead ? ` — died: ${state.deathCause}` : state.rescued ? ' — rescued!' : '');
  }
  requestAnimationFrame(frame);
}

boot().catch((err) => {
  document.title = `ERROR: ${err.message}`;
  window.__shotError = String(err && err.stack || err);
  throw err;
});
