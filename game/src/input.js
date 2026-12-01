// Input for EMBER ISLE v3: keyboard + mouse + touch, all feeding one input
// object the simulation consumes each fixed step. Edge actions (gather, eat,
// craft, ...) are queued and cleared by the main loop after each step, so one
// keypress is exactly one action.
//
// The presentation is 2.5D: the camera holds one fixed oblique angle and
// never rotates, so movement is SCREEN-relative — W walks up-screen (north),
// S down-screen, A/D strafe. The held keys are folded into input.moveX/moveZ
// (a world-space direction) and the simulation turns the castaway to face
// the way they walk. The mouse never turns the world: dragging pans the
// camera's focus a few metres (clamped), and clicks drive the craft bar.
//
// Keys: E gather · Q eat · F thrust · R feed (the fire, or the beacon when
// you stand on it) · X flare · B bandage · V waterskin · G salve ·
// Z antidote · T tonic · H king's salve · U ash draught · J ash incense.
// Crafting is by mouse: the quick-craft bar and the catalog (C). The
// campaign panel is M.

export function createInput() {
  return {
    forward: false, back: false, left: false, right: false, sprint: false,
    turn: 0, // autopilot-only (the dossier pilot steers by facing)
    moveX: 0, moveZ: 0, // human 2.5D movement vector (world space)
    panX: 0, panZ: 0, // human camera pan, metres, clamped in bindInput
    gather: false, eat: false, thrust: false, feed: false,
    feedBeacon: false, flare: false, bandage: false, waterskin: false,
    use: null, craft: null, boon: null,
  };
}

// Screen-relative directions in world space. The camera always looks from
// the south, so up-screen is -z (north), down-screen is +z, left is -x.
const DIRS = {
  KeyW: [0, -1], ArrowUp: [0, -1],
  KeyS: [0, 1], ArrowDown: [0, 1],
  KeyA: [-1, 0], ArrowLeft: [-1, 0],
  KeyD: [1, 0], ArrowRight: [1, 0],
};

export function bindInput(input, canvas, onPause) {
  const keys = new Set();
  function updateHeld() {
    let mx = 0, mz = 0;
    for (const code of keys) {
      const d = DIRS[code];
      if (d) { mx += d[0]; mz += d[1]; }
    }
    const len = Math.hypot(mx, mz);
    if (len > 0) { mx /= len; mz /= len; }
    input.moveX = mx;
    input.moveZ = mz;
    // Held-state mirrors for the HUD/tests: forward means "moving up-screen".
    input.forward = mz < 0;
    input.back = mz > 0;
    input.left = mx < 0;
    input.right = mx > 0;
    input.sprint = keys.has('ShiftLeft') || keys.has('ShiftRight');
  }
  window.addEventListener('keydown', (e) => {
    if (e.repeat) return;
    keys.add(e.code);
    updateHeld();
    if (e.code === 'KeyE') input.gather = true;
    else if (e.code === 'KeyQ') input.eat = true;
    else if (e.code === 'KeyF') input.thrust = true;
    else if (e.code === 'KeyR') input.feed = true;
    else if (e.code === 'KeyX') input.flare = true;
    else if (e.code === 'KeyB') input.bandage = true;
    else if (e.code === 'KeyV') input.waterskin = true;
    else if (e.code === 'KeyG') input.use = 'salve';
    else if (e.code === 'KeyZ') input.use = 'antidote';
    else if (e.code === 'KeyT') input.use = 'tonic';
    else if (e.code === 'KeyH') input.use = 'kingsalve';
    else if (e.code === 'KeyU') input.use = 'ashdraught';
    else if (e.code === 'KeyJ') input.use = 'incense';
    else if (e.code === 'Escape' && onPause) onPause();
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
  });
  window.addEventListener('keyup', (e) => { keys.delete(e.code); updateHeld(); });
  window.addEventListener('blur', () => { keys.clear(); updateHeld(); });

  // Mouse drag pans the camera focus (the world itself never rotates):
  // drag left and the view slides left with you, clamped to a few metres so
  // the castaway never leaves the frame.
  let dragging = false, lastX = 0, lastY = 0;
  canvas.addEventListener('mousedown', (e) => { dragging = true; lastX = e.clientX; lastY = e.clientY; });
  window.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    input.panX = Math.max(-6, Math.min(6, input.panX - (e.clientX - lastX) * 0.03));
    input.panZ = Math.max(-4, Math.min(6, input.panZ - (e.clientY - lastY) * 0.03));
    lastX = e.clientX; lastY = e.clientY;
  });
  window.addEventListener('mouseup', () => { dragging = false; });
  canvas.addEventListener('dblclick', () => { input.panX = 0; input.panZ = 0; });

  // Touch: a virtual stick — drag in a direction to walk that way
  // (screen-relative, like the keys); release to stop.
  let touchId = null, startX = 0, startY = 0;
  canvas.addEventListener('touchstart', (e) => {
    const t = e.changedTouches[0];
    touchId = t.identifier; startX = t.clientX; startY = t.clientY;
    e.preventDefault();
  }, { passive: false });
  canvas.addEventListener('touchmove', (e) => {
    for (const t of e.changedTouches) {
      if (t.identifier !== touchId) continue;
      const dx = t.clientX - startX, dy = t.clientY - startY;
      const len = Math.hypot(dx, dy);
      if (len > 14) { input.moveX = dx / len; input.moveZ = dy / len; }
    }
    e.preventDefault();
  }, { passive: false });
  canvas.addEventListener('touchend', (e) => {
    for (const t of e.changedTouches) {
      if (t.identifier === touchId) { touchId = null; input.moveX = 0; input.moveZ = 0; }
    }
  });

  // On-screen buttons (craft bar + action row) call straight into the input.
  document.querySelectorAll('[data-craft]').forEach((el) => {
    el.addEventListener('click', () => { input.craft = el.dataset.craft; });
  });
  document.querySelectorAll('[data-act]').forEach((el) => {
    el.addEventListener('click', () => { input[el.dataset.act] = true; });
  });
}
