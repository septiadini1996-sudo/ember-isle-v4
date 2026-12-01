// Renderer for EMBER ISLE v4: hand-written flat 2D canvas, no library, no
// WebGL. The island is a SIDE-VIEW TINY PLANET: the world wraps round a
// small round planet that fills the lower frame, the horizon curving away
// on both sides. An entity's bearing from the island centre is its angle
// round the planet's rim; its distance from the centre is a small radial
// offset in the rim band, so the camp, the pack and the lords all stand on
// the rim in side profile and walk around it. The night is a dark sector
// of the planet that rotates with the front's line, with warm pools of
// light punched round every lit fire and the beacon. The planet body is
// painted once into an offscreen disc (earth, and a rim band tinted by the
// eight zones); everything alive is redrawn every frame from the live
// simulation state, and every flicker and flap is a function of
// state.time alone, so a frozen dossier frame renders the same bytes
// every time.
import { WORLD, PALETTE, NIGHTS, ECLIPSE, CREATURES, PLAYER } from './config.js';
import { zoneAt } from './world.js';
import { lightSources, playerDeepDark } from './sim.js';
import { mulberry32 } from './random.js';

// Ground tint per zone: the rim band reads as eight countries at a glance.
const ZONE_TINTS = {
  crater: [0.42, 0.33, 0.30],
  galewood: [0.20, 0.38, 0.20],
  thornmire: [0.32, 0.36, 0.20],
  goldreed: [0.48, 0.52, 0.24],
  sunfall: [0.40, 0.58, 0.28],
  brineflats: [0.72, 0.68, 0.52],
  frostholm: [0.62, 0.68, 0.70],
  shoreline: [0.85, 0.76, 0.54],
};
const INK = 'rgba(6,9,18,0.97)'; // the dark outline every figure wears
// Camp works stand larger than the world props: in the close-up framing
// the fire, the beacon and the ring must hold their own beside the hero.
const STRUCT_SCALE = 1.3;

// [r,g,b] floats (the config palette's shape) to a CSS colour.
function rgb(c, a = 1) {
  const r = Math.round(c[0] * 255), g = Math.round(c[1] * 255), b = Math.round(c[2] * 255);
  return a === 1 ? `rgb(${r},${g},${b})` : `rgba(${r},${g},${b},${a})`;
}
// One flat shade darker or lighter, for the two-tone flat look.
function shade(c, f) {
  return [Math.min(1, Math.max(0, c[0] * f)), Math.min(1, Math.max(0, c[1] * f)), Math.min(1, Math.max(0, c[2] * f))];
}
function wrapAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}
function lerpC(a, b, k) {
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
}
// How far a HUD label floats above its figure, by the caller's height
// argument (ui.js passes ground height + a lift in metres: 1.7 for a
// creature, the lord's LORD_HEIGHT for a lord, altitude + 1 for a flyer).
// Ground figures get a close label; lords a label clear of the head
// (their glyphs stand ×1.42, so the lord branch carries that scale);
// flyers (lift beyond any lord's) a label just over the wings.
function liftPx(lift) {
  if (lift <= 0) return 0;
  if (lift <= 2) return lift * 40;
  if (lift < 7) return 120 + (lift - 2) * 48;
  return 108 + (lift - 7) * 10;
}

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D unavailable');
    this.ctx = ctx;
    this.disc = null;
    this.darkCanvas = null;
    this.view = null;
    this.world = null;
    // The star field: fixed seeds, unit-square positions, drawn whenever
    // the sky is dark enough — the same sky every night.
    const rnd = mulberry32(4242);
    this.stars = [];
    for (let i = 0; i < 150; i++) this.stars.push({ x: rnd(), y: rnd() * 0.62, r: 0.6 + rnd() * 1.3, p: rnd() * 6.28 });
    // Star clusters: a few tight families high in the sky, seeded like
    // the field itself — the upper sky has its own geography, so a
    // night frame never reads as empty above the hills.
    const crnd = mulberry32(777);
    this.clusters = [];
    for (let i = 0; i < 7; i++) {
      const pts = [];
      const n = 5 + Math.floor(crnd() * 5);
      for (let j = 0; j < n; j++) pts.push({ dx: (crnd() - 0.5) * 0.045, dy: (crnd() - 0.5) * 0.05, r: 0.6 + crnd() * 1.1, p: crnd() * 6.28 });
      this.clusters.push({ x: 0.06 + crnd() * 0.88, y: 0.05 + crnd() * 0.34, pts });
    }
    // Cloud wisps: broad soft bands high in the sky, seeded once and
    // lit by the darkness over their own bearing, like the stars.
    const wrnd = mulberry32(31337);
    this.clouds = [];
    for (let i = 0; i < 5; i++) this.clouds.push({ x: wrnd(), y: 0.05 + wrnd() * 0.22, w: 130 + wrnd() * 190, o: (wrnd() - 0.5) * 44 });
  }

  // Paint the planet once: a dark earth disc with a seeded mottle, and a
  // rim band tinted segment by segment with the zone that owns that
  // bearing of the shore — the island's eight countries wrapped round the
  // rim. A soft shadow just inside the band gives the rim its lip.
  buildStatic(world) {
    this.world = world;
    const S = 2048, C = S / 2;
    const cv = document.createElement('canvas');
    cv.width = S; cv.height = S;
    const g = cv.getContext('2d');
    const earth = g.createRadialGradient(C, C, S * 0.05, C, C, C);
    earth.addColorStop(0, '#251c33');
    earth.addColorStop(0.72, '#1c1628');
    earth.addColorStop(1, '#130e20');
    g.fillStyle = earth;
    g.beginPath(); g.arc(C, C, C, 0, Math.PI * 2); g.fill();
    // Earth mottle: seeded flecks of darker and lighter ground.
    const rnd = mulberry32(99);
    for (let i = 0; i < 950; i++) {
      const a = rnd() * Math.PI * 2, rr = Math.sqrt(rnd()) * C * 0.97;
      const x = C + Math.cos(a) * rr, y = C + Math.sin(a) * rr;
      g.fillStyle = rnd() > 0.5 ? 'rgba(0,0,0,0.07)' : 'rgba(190,170,220,0.045)';
      g.beginPath(); g.arc(x, y, 3 + rnd() * 22, 0, Math.PI * 2); g.fill();
    }
    // The rim band, zone by zone. Image angle for a bearing θ is θ − π/2
    // (bearing 0 at the top of the disc, growing clockwise).
    for (let t = 0; t < Math.PI * 2; t += 0.004) {
      const zone = zoneAt(Math.sin(t) * (WORLD.shore - 2), Math.cos(t) * (WORLD.shore - 2));
      const col = shade(ZONE_TINTS[zone.id] || PALETTE.grass, 0.88);
      g.strokeStyle = rgb(col);
      g.lineWidth = 58;
      g.beginPath();
      g.arc(C, C, C - 29, t - 0.006 - Math.PI / 2, t + 0.006 - Math.PI / 2);
      g.stroke();
    }
    // The lip shadow just inside the band, and the rim's lit edge.
    const lip = g.createRadialGradient(C, C, C * 0.86, C, C, C);
    lip.addColorStop(0, 'rgba(0,0,0,0)');
    lip.addColorStop(0.90, 'rgba(0,0,0,0)');
    lip.addColorStop(0.955, 'rgba(0,0,0,0.34)');
    lip.addColorStop(0.995, 'rgba(0,0,0,0.04)');
    lip.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = lip;
    g.beginPath(); g.arc(C, C, C, 0, Math.PI * 2); g.fill();
    g.strokeStyle = 'rgba(255,214,140,0.20)';
    g.lineWidth = 3;
    g.beginPath(); g.arc(C, C, C - 4, 0, Math.PI * 2); g.stroke();
    g.strokeStyle = 'rgba(3,5,12,0.9)';
    g.lineWidth = 6;
    g.beginPath(); g.arc(C, C, C - 3, 0, Math.PI * 2); g.stroke();
    this.disc = cv;
  }

  // The camera: which bearing stands at the top of the planet, and how
  // big the planet is. A staged shot's eye/target pair becomes a focus
  // (the target's bearing) and a radius (from the eye's distance, matching
  // the framing the shot was composed for); in play the camera follows
  // the castaway's bearing, slid a little by the mouse pan.
  viewFor(state, cam) {
    const W = this.canvas.width, H = this.canvas.height;
    // A staged camera (eye + target) is a dossier frame; a following
    // camera is live play. The play aids — the gather prompt, the
    // darkness warning — belong to play alone and never pose for a
    // frame the sim did not earn.
    this.playCam = !(cam.eye && cam.target);
    let fx, fz, dist;
    if (cam.eye && cam.target) {
      fx = cam.target[0];
      fz = cam.target[2];
      dist = Math.hypot(cam.eye[0] - cam.target[0], cam.eye[1] - cam.target[1], cam.eye[2] - cam.target[2]);
    } else {
      const p = state.player;
      fx = p.x + (cam.panX ?? 0);
      fz = p.z + (cam.panZ ?? 0);
      dist = Math.hypot((cam.height ?? 11) - 0.8, (cam.dist ?? 13.5) + 2.5);
    }
    const R = Math.max(640, Math.min(900, 560 + dist * 22)) * (cam.zoom ?? 1);
    const rimY = H * (cam.rim ?? 0.72);
    return {
      W, H, focus: Math.atan2(fx, fz), focusDist: Math.hypot(fx, fz), R,
      cx: W / 2, cy: rimY + R, pxpm: R / WORLD.shore,
    };
  }

  // Where a world point stands on the planet: bearing → angle round the
  // rim, distance → a radial offset in the rim band, measured against the
  // focus's own distance so whatever the camera watches stands on the
  // crest and things nearer the island's heart step down the near slope.
  // Null when the point is round the far side of the planet.
  posFor(x, z) {
    const v = this.view;
    if (!v) return null;
    const th = Math.atan2(x, z);
    const d = wrapAngle(th - v.focus);
    if (Math.abs(d) > 1.52) return null;
    const dist = Math.hypot(x, z);
    const rad = v.R + Math.max(-48, Math.min(48, (dist - v.focusDist) * 3.2));
    return { x: v.cx + rad * Math.sin(d), y: v.cy - rad * Math.cos(d), a: d, d, rad };
  }

  // Project a world point to CSS pixels in the play area, for the HUD's
  // creature labels and the lord pill: the figure's feet on the rim,
  // lifted by the caller's height argument. Null off the planet window.
  project(x, y, z) {
    if (!this.view || !this.lastCanvas) return null;
    const p = this.posFor(x, z);
    if (!p) return null;
    const v = this.view;
    const rect = this.lastCanvas.getBoundingClientRect();
    const ground = this.world ? this.world.heightAt(x, z) : 0;
    const px = p.x * (rect.width / v.W);
    const py = (p.y - liftPx(y - ground)) * (rect.height / v.H);
    if (px < -rect.width * 0.05 || px > rect.width * 1.05 || py < -rect.height * 0.05 || py > rect.height * 1.05) return null;
    return { x: px, y: py };
  }

  // How dark the world sits, from the sim clock alone: full day, the warm
  // shoulders of dawn and dusk, then night — deepest under the eclipse.
  // The shoulders RAMP across the day's first and last stretch, so in
  // play the light leans in and out continuously, never in a step.
  darknessFor(state) {
    if (state.phase === 'night') {
      const tonight = NIGHTS[Math.min(state.day, 12) - 1];
      return tonight && tonight.eclipse ? 0.68 : 0.60;
    }
    const t = state.phaseT / 100;
    const ramp = (x) => Math.max(0, Math.min(1, x));
    const shoulder = Math.max(ramp((0.14 - t) / 0.12), ramp((t - 0.86) / 0.12));
    return 0.22 * shoulder;
  }

  // How deep a direction from the planet's heart stands in the night:
  // 0 on the day side, 1 deep in the sector, feathered across ±FE at
  // both edges — the night sheet's own feather, from the sheet's own
  // truth: a bearing is dark when its shore point stands west of the
  // front's line (sin θ < front.x / shore). `dir` is the direction's
  // bearing relative to the view's focus.
  sectorDepth(state, v, dir) {
    if (state.phase !== 'night' || !state.front) return 0;
    const fx = state.front.x;
    if (fx >= WORLD.shore) return 1;
    if (fx <= -WORLD.shore) return 0;
    const s = Math.max(-1, Math.min(1, fx / WORLD.shore));
    const tb = Math.asin(s);
    const span = Math.PI + 2 * tb; // the dark run, dusk edge to dawn edge
    let u = (v.focus + dir - (Math.PI - tb)) % (Math.PI * 2);
    if (u < 0) u += Math.PI * 2;
    const FE = 0.085;
    if (u <= span) return Math.max(0, Math.min(1, 0.5 + Math.min(u, span - u) / (2 * FE)));
    const out = Math.min(u - span, Math.PI * 2 - u);
    return Math.max(0, Math.min(1, 0.5 - out / (2 * FE)));
  }

  // Run `paint(alpha)` over the night sector's wedge in bearing space:
  // full strength in the core, feathered across ±FE at both edges in
  // thin slices — the night sheet's construction, so sky and ground
  // agree on where the dark is. The wedge path is current when paint
  // runs; paint may fill it, or clip to it and draw its own shapes.
  sectorPaint(state, v, paint) {
    if (state.phase !== 'night' || !state.front) return;
    const fx = state.front.x;
    if (fx <= -WORLD.shore) return;
    const ctx = this.ctx;
    if (fx >= WORLD.shore) {
      ctx.beginPath();
      ctx.rect(0, 0, v.W, v.H);
      paint(1);
      return;
    }
    const s = Math.max(-1, Math.min(1, fx / WORLD.shore));
    const tb = Math.asin(s);
    const a1 = Math.PI - tb, a2 = Math.PI * 2 + tb;
    const FE = 0.085, SL = 14, R = v.R * 2.6;
    const wedge = (from, to) => {
      ctx.beginPath();
      ctx.moveTo(v.cx, v.cy);
      ctx.arc(v.cx, v.cy, R, from - v.focus - Math.PI / 2, to - v.focus - Math.PI / 2);
      ctx.closePath();
    };
    if (a2 - a1 > 2 * FE) { wedge(a1 + FE, a2 - FE); paint(1); }
    for (let i = 0; i < SL; i++) {
      const f = (i + 0.5) / SL;
      wedge(a1 - FE + (2 * FE * i) / SL, a1 - FE + (2 * FE * (i + 1)) / SL); paint(f);
      wedge(a2 + FE - (2 * FE * (i + 1)) / SL, a2 + FE - (2 * FE * i) / SL); paint(f);
    }
  }

  render(state, cam) {
    const ctx = this.ctx;
    const v = this.viewFor(state, cam);
    this.view = v;
    this.lastCanvas = this.canvas;
    const W = v.W, H = v.H;
    const dark = this.darknessFor(state);
    this.snowy = state.weather === 'snow';

    // A struck lord rocks the frame itself: a micro-shake keyed to
    // the recoil event the sim recorded, gone in a quarter second.
    let shakeX = 0, shakeY = 0;
    for (const e of state.fx || []) {
      if (e.kind !== 'lordhit') continue;
      const a = state.time - e.t;
      if (a >= 0 && a < 0.28) {
        const amp = (1 - a / 0.28) * 3.4;
        shakeX = Math.sin(a * 95) * amp;
        shakeY = Math.cos(a * 83) * amp * 0.6;
      }
    }
    ctx.save();
    if (shakeX || shakeY) ctx.translate(shakeX, shakeY);

    this.sky(state, v, dark);
    if (this.disc) {
      ctx.save();
      ctx.translate(v.cx, v.cy);
      ctx.rotate(-v.focus);
      const k = v.R / (this.disc.width / 2);
      ctx.scale(k, k);
      ctx.drawImage(this.disc, -this.disc.width / 2, -this.disc.height / 2);
      ctx.restore();
      // Snow settles on the rim while a snow night (or the day after
      // it) lasts: the band the world walks on, whitened before
      // anything stands on it, so the night sheet still darkens it
      // and every figure plants its feet in the snow, not under it.
      if (this.snowy) this.snowGround(state, v);
    }

    // Everything that stands on the rim, far bearings first so the
    // centre of the frame — the focus — is drawn on top.
    const items = [];
    const add = (x, z, fn) => {
      const p = this.posFor(x, z);
      if (p) items.push({ ad: Math.abs(p.d), rad: p.rad, fn });
    };
    for (const pt of state.patches || []) add(pt.x, pt.z, () => this.patchFigure(state, pt));
    for (const n of state.world.nodes) if (n.hits > 0) add(n.x, n.z, () => this.nodeFigure(state, n));
    // Worked-out nodes stay on the rim while their regrow runs: a
    // felled tree is a stump with its trunk beside it, a cracked rock
    // a rubble pile — the island keeps the marks of the work at their
    // true places, and the rim round a lived-in camp reads worked.
    for (const n of state.world.nodes) {
      if (n.hits <= 0 && n.regrow > 0 && (n.kind === 'tree' || n.kind === 'rock' || n.kind === 'emberrock')) {
        add(n.x, n.z, () => this.stumpFigure(state, n));
      }
    }
    // Numbered pace signs along the rim, counting the walk back to the
    // fire: each number is the true arc distance from camp, in paces.
    const campTh = Math.atan2(state.fire.x, state.fire.z);
    for (const k of [-3, -2, -1, 1, 2, 3]) {
      const b = campTh + k * 0.34;
      const sx = Math.sin(b) * 43, sz = Math.cos(b) * 43;
      const paces = Math.round(Math.abs(k * 0.34) * 43);
      add(sx, sz, () => this.signFigure(sx, sz, paces));
    }
    this.structures(state, add);
    for (const c of state.creatures) add(c.x, c.z, () => this.creatureFigure(state, c));
    if (state.lord && !state.lord.done) add(state.lord.x, state.lord.z, () => this.lordFigure(state));
    add(state.player.x, state.player.z, () => this.playerFigure(state));
    if (state.rescued || state.shipVisible) add(30, 32, () => this.shipFigure(state));
    // Painter's order for a side view: the crest (large rad) is the far
    // side, the near slope (small rad) stands in front of it — so the
    // boar at the castaway's heels draws over his legs, not behind them.
    items.sort((a, b) => (b.rad - a.rad) || (b.ad - a.ad));
    for (const it of items) it.fn();

    // Beacon smoke climbs over the rim, over everything that walks.
    if (state.beacon.stage >= 1 && state.beacon.fuel > 0) this.smoke(state);

    // Night: a sheet of dark over the world, deeper inside the front's
    // sector, with a hole of light punched around every light the sim
    // counts; then the warm glow that lives inside the holes. The
    // front's wall face is part of the sheet (see nightSheet).
    if (dark > 0 || state.phase === 'night') this.nightSheet(state, v, dark);

    // Rain, when the night's weather brings it: short flat streaks, seeded
    // by the frame's own time slice so a frozen frame is stable.
    if (state.weather === 'rain' || state.weather === 'storm') this.rain(state);

    // Snowfall, when the weather brings it: soft flakes on a slower
    // slice than the rain, drifting sideways as they fall — circles,
    // never streaks, seeded like the rain so a frozen frame is stable.
    if (this.snowy) this.snowfall(state);

    // Warm tint on the day's shoulders.
    if (state.phase === 'day') {
      const t = state.phaseT / 100;
      if (t < 0.12) { ctx.fillStyle = 'rgba(255,150,80,0.10)'; ctx.fillRect(0, 0, W, H); }
      else if (t > 0.88) { ctx.fillStyle = 'rgba(255,110,50,0.12)'; ctx.fillRect(0, 0, W, H); }
    }

    // The Embermoth rides above the sheet and the weather: it is a
    // light itself, small and warm, and its glow is the point of it.
    this.mothFigure(state);

    // The unlit ring's name, in screen space above the stones: the
    // rim's tilt would drag a world-space label diagonal, and a
    // player hunting the hearth needs it level and readable.
    if (!state.fire.lit) {
      const fp = this.posFor(state.fire.x, state.fire.z);
      if (fp) this.pillAt(fp.x, fp.y - 118, 'THE FIRE RING — R WITH WOOD TO RELIGHT', 'rgba(229,72,77,0.9)', 'rgb(255,238,194)', 12);
    }

    // The effect events and the play aids ride above everything:
    // they are the game's own record of the last breath of play.
    this.fxLayer(state, v);
    this.playAids(state);
    ctx.restore();
  }

  // ---- effect events: the sim's own record of what just happened -----
  // Hits, feeds, deaths, flares, raisings and dawn gifts, drawn while
  // they are fresh. Every number and every burst is read off the event
  // the sim pushed when the thing happened — the renderer stages
  // nothing, and an event older than its span is simply not drawn.
  fxLayer(state, v) {
    const ctx = this.ctx;
    const t = state.time;
    // The player-hit edge pulse answers the freshest blow only.
    let phitAge = Infinity;
    for (const e of state.fx || []) if (e.kind === 'phit') phitAge = Math.min(phitAge, t - e.t);
    if (phitAge < 0.5) {
      const a = (1 - phitAge / 0.5) * 0.38;
      const g = ctx.createRadialGradient(v.W / 2, v.H / 2, v.H * 0.34, v.W / 2, v.H / 2, v.H * 0.78);
      g.addColorStop(0, 'rgba(229,72,77,0)');
      g.addColorStop(1, `rgba(229,72,77,${a})`);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, v.W, v.H);
    }
    for (const e of state.fx || []) {
      const age = t - e.t;
      if (age < 0) continue;
      if (e.kind === 'hit' && age < 1.15) {
        const p = this.posFor(e.x, e.z);
        if (!p) continue;
        if (age < 0.2) {
          // The impact flash: a white-hot core and six spikes.
          ctx.save();
          ctx.globalAlpha = 1 - age / 0.2;
          ctx.strokeStyle = 'rgb(255,240,200)'; ctx.lineWidth = 2.4;
          for (let k = 0; k < 6; k++) {
            const an = k * 1.047 + e.t;
            ctx.beginPath();
            ctx.moveTo(p.x + Math.cos(an) * 6, p.y - 36 + Math.sin(an) * 6);
            ctx.lineTo(p.x + Math.cos(an) * (17 + age * 60), p.y - 36 + Math.sin(an) * (17 + age * 60));
            ctx.stroke();
          }
          ctx.fillStyle = 'rgb(255,246,220)';
          ctx.beginPath(); ctx.arc(p.x, p.y - 36, 5.5, 0, Math.PI * 2); ctx.fill();
          ctx.restore();
        }
        // The damage number, lifting off the struck hide.
        ctx.save();
        ctx.globalAlpha = age > 0.9 ? (1.15 - age) / 0.25 : 1;
        this.pillAt(p.x, p.y - 106 - age * 30, `−${e.val} HP`, 'rgba(245,185,33,0.9)', 'rgb(255,238,194)');
        ctx.restore();
      } else if (e.kind === 'phit' && age < 0.9) {
        const p = this.posFor(e.x, e.z);
        if (!p) continue;
        ctx.save();
        ctx.globalAlpha = age > 0.65 ? (0.9 - age) / 0.25 : 1;
        this.pillAt(p.x, p.y - 148 - age * 24, `−${e.val}`, 'rgba(229,72,77,0.95)', 'rgb(255,215,216)', 12);
        ctx.restore();
      } else if ((e.kind === 'chip' || e.kind === 'spark') && age < 0.55) {
        // The gather's impact: wood chips off a tree, sparks off stone.
        const p = this.posFor(e.x, e.z);
        if (!p) continue;
        const spark = e.kind === 'spark';
        for (let k = 0; k < 6; k++) {
          const an = k * 1.13 + e.t * 3;
          const dx = Math.cos(an) * (spark ? 46 : 30) * age * (0.7 + (k % 3) * 0.2);
          const dy = -16 - age * (spark ? 60 : 38) + age * age * (spark ? 130 : 95);
          ctx.save();
          ctx.translate(p.x + dx, p.y + dy);
          ctx.rotate(an + age * 6);
          if (spark) { ctx.fillStyle = `rgba(255,${200 - k * 8},90,${0.9 - age})`; ctx.fillRect(-3.4, -0.8, 6.8, 1.6); }
          else { ctx.fillStyle = `rgba(146,104,58,${0.95 - age})`; ctx.fillRect(-2.6, -1.4, 5.2, 2.8); }
          ctx.restore();
        }
      } else if (e.kind === 'feed' && age < 1.1) {
        // A fed fire answers with sparks: a burst climbing the flame.
        const p = this.posFor(e.x, e.z);
        if (!p) continue;
        const ph = age / 1.1;
        for (let k = 0; k < 12; k++) {
          const off = Math.sin(k * 2.7 + age * 4) * (3 + ph * 8);
          ctx.fillStyle = `rgba(255,${Math.round(190 - ph * 70)},70,${(1 - ph) * 0.9})`;
          ctx.beginPath(); ctx.arc(p.x + off, p.y - 8 - ph * (44 + (k % 4) * 8), Math.max(0.5, 1.9 - ph * 0.9), 0, Math.PI * 2); ctx.fill();
        }
      } else if (e.kind === 'slay' && age < 1.25 && e.c) {
        // Death as ash: the creature's own glyph, redrawn on the
        // scratch canvas in its own colours, rising and thinning
        // while grey motes drift off it.
        if (!this.ashCv) { this.ashCv = document.createElement('canvas'); this.ashCv.width = 160; this.ashCv.height = 110; }
        const g = this.ashCv.getContext('2d');
        g.clearRect(0, 0, 160, 110);
        g.save(); g.translate(70, 100); this.creatureBody(g, state, e.c); g.restore();
        const a = 1 - age / 1.25;
        const scale = e.c.type === 'boar' ? 1.85 : e.c.type === 'wraith' ? 1.7 : 1.4;
        this.place(e.x, e.z, (c2) => {
          c2.save();
          c2.globalAlpha = a * 0.85;
          c2.drawImage(this.ashCv, -70, -100 - age * 18);
          c2.restore();
          for (let k = 0; k < 7; k++) {
            const mx = Math.sin(k * 3.1 + age * 2) * (6 + age * 14);
            c2.fillStyle = `rgba(168,164,158,${a * 0.7})`;
            c2.beginPath(); c2.arc(mx, -20 - age * 34 - (k % 3) * 7, 1.7, 0, Math.PI * 2); c2.fill();
          }
        }, { scale });
      } else if (e.kind === 'flare' && age < 0.8) {
        // The flare's rays: a fan of white-gold light off the bearer.
        const p = this.posFor(e.x, e.z);
        if (!p) continue;
        const a = 1 - age / 0.8;
        ctx.save();
        ctx.strokeStyle = `rgba(255,230,170,${a * 0.55})`; ctx.lineWidth = 2;
        for (let k = 0; k < 8; k++) {
          const an = -Math.PI * 0.85 + (k * Math.PI * 0.7) / 7;
          const r = 26 + age * 130;
          ctx.beginPath();
          ctx.moveTo(p.x + Math.cos(an) * 10, p.y - 52 + Math.sin(an) * 10);
          ctx.lineTo(p.x + Math.cos(an) * r, p.y - 52 + Math.sin(an) * r);
          ctx.stroke();
        }
        ctx.restore();
      } else if (e.kind === 'stageup' && age < 1.6) {
        // A raised beacon stage answers with a beam: a column of gold
        // off the new flame and a ring still spreading at its foot.
        const p = this.posFor(state.beacon.x, state.beacon.z);
        if (!p) continue;
        const a = 1 - age / 1.6;
        const topY = p.y - (28 + state.beacon.stage * 16.2) * STRUCT_SCALE;
        const grd = ctx.createLinearGradient(0, topY - 300, 0, topY);
        grd.addColorStop(0, 'rgba(255,205,105,0)');
        grd.addColorStop(1, `rgba(255,205,105,${a * 0.5})`);
        ctx.fillStyle = grd;
        ctx.fillRect(p.x - 5, topY - 300, 10, 300);
        ctx.strokeStyle = `rgba(255,205,105,${a * 0.7})`; ctx.lineWidth = 1.6;
        ctx.beginPath(); ctx.ellipse(p.x, p.y - 4, Math.max(0.1, age * 55), Math.max(0.1, age * 16), 0, 0, Math.PI * 2); ctx.stroke();
      } else if (e.kind === 'boon' && age < 1.2) {
        // A dawn gift kept: a soft gold bloom round the castaway.
        const p = this.posFor(e.x, e.z);
        if (!p) continue;
        const a = 1 - age / 1.2;
        const g = ctx.createRadialGradient(p.x, p.y - 50, 2, p.x, p.y - 50, 52);
        g.addColorStop(0, `rgba(255,220,130,${a * 0.5})`);
        g.addColorStop(1, 'rgba(255,220,130,0)');
        ctx.fillStyle = g;
        ctx.fillRect(p.x - 52, p.y - 102, 104, 104);
        for (let k = 0; k < 5; k++) {
          ctx.fillStyle = `rgba(255,236,180,${a * 0.9})`;
          ctx.beginPath(); ctx.arc(p.x + Math.sin(k * 2.4 + age * 3) * 16, p.y - 30 - age * 46 - (k % 2) * 9, 1.6, 0, Math.PI * 2); ctx.fill();
        }
      }
    }
  }

  // ---- play aids: what a new player needs in the first minutes --------
  // Live play only — the staged cameras of the dossier never see them.
  playAids(state) {
    if (!this.playCam) return;
    const ctx = this.ctx;
    const p = state.player;
    // The gather prompt: the nearest workable node inside reach gets
    // a gold ring and its verb, found by the same nearest-node rule
    // the sim's gather answers to, so the prompt and the key agree.
    let node = null, nodeD = PLAYER.interactRange;
    for (const n of state.world.nodes) {
      if (n.hits <= 0) continue;
      const d = Math.hypot(n.x - p.x, n.z - p.z);
      if (d < nodeD) { node = n; nodeD = d; }
    }
    if (node) {
      const VERB = {
        tree: 'CHOP TREE', rock: 'MINE ROCK', emberrock: 'MINE EMBER ROCK',
        bush: 'PICK BUSH', reed: 'CUT REEDS', saltpan: 'SCRAPE SALT',
        shroom: 'PICK GLOWCAPS', sandmound: 'DIG SAND', garden: 'PICK GARDEN',
      };
      this.place(node.x, node.z, (c2) => {
        c2.strokeStyle = 'rgba(245,185,33,0.85)'; c2.lineWidth = 2;
        c2.beginPath(); c2.ellipse(0, -2, 20, 6, 0, 0, Math.PI * 2); c2.stroke();
      });
      const s = this.posFor(node.x, node.z);
      if (s) {
        let text = `E — ${VERB[node.kind] || 'GATHER'}`;
        // Swing pips off the node's own wounds: hits taken against
        // hits it stands, quartered — the work left, at a glance.
        if (node.maxHits > 1) {
          const f = Math.round((1 - node.hits / node.maxHits) * 4);
          text += ` ${'●'.repeat(f)}${'○'.repeat(4 - f)}`;
        }
        this.pillAt(s.x, s.y - 118, text, 'rgba(245,185,33,0.9)', 'rgb(255,238,194)', 12);
      }
    }
    // The darkness warning: while the deep dark drains him, it says
    // so — in words, over his head, pulsing with the drain itself.
    if (state.phase === 'night' && playerDeepDark(state)) {
      const s = this.posFor(p.x, p.z);
      if (s) {
        ctx.save();
        ctx.globalAlpha = 0.78 + 0.22 * Math.sin(state.time * 6);
        this.pillAt(s.x, s.y - 168, 'THE DARK TEARS AT YOU — GET TO A LIGHT', 'rgba(229,72,77,0.95)', 'rgb(255,225,226)', 12.5);
        ctx.restore();
      }
    }
  }

  // ---- the Embermoth ---------------------------------------------------------
  // The Embermoth: the one friendly creature. It hovers at the
  // castaway's shoulder on a slow orbit read from state.time alone —
  // the same frozen state always puts it in the same place — and
  // when the sim says it flares (a charge is coming), its halo
  // swells and its wings beat double-time. Its label rides with it:
  // the dossier names the system where the system appears.
  mothFigure(state) {
    if (!state.moth) return;
    const p = state.player;
    const t = state.time;
    const flare = state.moth.flareT > 0 ? Math.min(1, state.moth.flareT) : 0;
    const a = t * 0.7;
    const mx = p.x + Math.cos(a) * 1.9;
    const mz = p.z + Math.sin(a) * 1.9;
    const alt = 118 + Math.sin(t * 2.3) * 7;
    this.place(mx, mz, (ctx) => {
      const R = 15 + flare * 17;
      const g = ctx.createRadialGradient(0, 0, 1, 0, 0, R);
      g.addColorStop(0, `rgba(255,205,105,${0.45 + flare * 0.35})`);
      g.addColorStop(1, 'rgba(255,160,60,0)');
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(0, 0, R, 0, Math.PI * 2); ctx.fill();
      const flap = Math.sin(t * (flare > 0 ? 34 : 20)) * 0.45;
      ctx.fillStyle = 'rgba(255,214,140,0.9)';
      for (const sg of [-1, 1]) {
        ctx.save();
        ctx.translate(sg * 2.5, -1);
        ctx.rotate(sg * (0.5 + flap));
        ctx.beginPath(); ctx.ellipse(sg * 5.5, 0, 6.5, 3.1, 0, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
      }
      ctx.fillStyle = 'rgb(120,72,28)';
      ctx.beginPath(); ctx.ellipse(0, 0, 3.1, 5.2, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = flare > 0 ? 'rgb(255,246,214)' : 'rgb(255,205,105)';
      ctx.beginPath(); ctx.arc(0, -4.6, 2.1, 0, Math.PI * 2); ctx.fill();
      // The label pill: navy field, the creature cyan for its rim,
      // cream words — the panel grammar, at canvas scale.
      const label = 'EMBERMOTH — WARNS BEFORE A CHARGE';
      ctx.font = '900 10.5px system-ui, sans-serif';
      const w = ctx.measureText(label).width + 18;
      ctx.fillStyle = 'rgba(5,8,20,0.92)';
      ctx.beginPath(); ctx.roundRect(-w / 2, -34, w, 17, 4); ctx.fill();
      ctx.strokeStyle = 'rgba(127,231,255,0.85)'; ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.roundRect(-w / 2, -34, w, 17, 4); ctx.stroke();
      ctx.fillStyle = 'rgb(255,238,194)';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(label, 0, -25.2);
    }, { alt, tilt: false });
  }

  // Sky, stars, moon and the far hills, all behind the planet. The sky
  // is a CYCLE, not a backdrop: the day side of the world keeps the
  // teal-to-cream gradient of dawn, and the night sector — the same
  // bearings the sheet darkens on the ground — carries the deep night
  // gradient over it, feathered at both edges. As the front walks the
  // planet the light sweeps round the sky with it, and the ground's
  // sheet (nightSheet) splits its depth the same way, so sky and rim
  // brighten and darken together.
  sky(state, v, dark) {
    const ctx = this.ctx;
    const W = v.W, H = v.H;
    const tonight = NIGHTS[Math.min(state.day, 12) - 1];
    const eclipse = state.phase === 'night' && tonight && tonight.eclipse;
    // The day side's own darkness: the phase clock by day; at night a
    // held dusk on the side the front has not reached — and under the
    // eclipse even that side is dimmed, the whole sky gone strange.
    const kDay = state.phase === 'night'
      ? (eclipse ? 0.42 : 0.20)
      : Math.max(0, Math.min(1, dark / 0.6));
    // Three palettes on one path: DAY (the old sky, untouched), DUSK —
    // the saturated teal-to-cream the day side of a night wears, rich
    // rather than grey — and NIGHT, deepened past the old dark so the
    // sector reads black-blue against the light.
    const PAL_DAY = [[0.36, 0.55, 0.68], [0.58, 0.72, 0.80], [0.92, 0.84, 0.62]];
    const PAL_DUSK = [[0.26, 0.52, 0.67], [0.46, 0.72, 0.79], [0.98, 0.83, 0.52]];
    const PAL_NIGHT = [[0.010, 0.016, 0.075], [0.030, 0.070, 0.160], [0.060, 0.150, 0.250]];
    const grad = (k) => {
      const mix = (a, b, f) => [lerpC(a[0], b[0], f), lerpC(a[1], b[1], f), lerpC(a[2], b[2], f)];
      const pal = k <= 0.35 ? mix(PAL_DAY, PAL_DUSK, k / 0.35) : mix(PAL_DUSK, PAL_NIGHT, (k - 0.35) / 0.65);
      const g = ctx.createLinearGradient(0, 0, 0, H * 0.86);
      g.addColorStop(0, rgb(pal[0]));
      g.addColorStop(0.55, rgb(pal[1]));
      g.addColorStop(1, rgb(pal[2]));
      return g;
    };
    ctx.fillStyle = grad(kDay);
    ctx.fillRect(0, 0, W, H);
    // The night sector over the day side: the deep gradient inside the
    // front's bearings, ramped in at both edges.
    if (state.phase === 'night') {
      const nightGrad = grad(1);
      this.sectorPaint(state, v, (alpha) => {
        ctx.globalAlpha = alpha;
        ctx.fillStyle = nightGrad;
        ctx.fill();
        ctx.globalAlpha = 1;
      });
      // The eclipse dims even the day side of the sky.
      if (eclipse) {
        ctx.fillStyle = 'rgba(5,3,14,0.25)';
        ctx.fillRect(0, 0, W, H);
      }
    }
    // Dawn and dusk breathe gold at the horizon.
    if (state.phase === 'day') {
      const t = state.phaseT / 100;
      if (t < 0.12 || t > 0.88) {
        const gg = ctx.createRadialGradient(W * 0.5, H * 0.84, 10, W * 0.5, H * 0.84, W * 0.55);
        gg.addColorStop(0, 'rgba(255,170,80,0.40)');
        gg.addColorStop(1, 'rgba(255,170,80,0)');
        ctx.fillStyle = gg;
        ctx.fillRect(0, 0, W, H);
      }
    }
    if (kDay > 0.25 || state.phase === 'night') {
      for (let i = 0; i < this.stars.length; i++) {
        const s = this.stars[i];
        const sx = s.x * W, sy = s.y * H;
        // Each star burns by the darkness over its own bearing: full
        // in the sector, faded out on the day side of the sky.
        const dep = this.sectorDepth(state, v, Math.atan2(sx - v.cx, v.cy - sy));
        const kL = kDay + (1 - kDay) * dep;
        const tw = 0.6 + 0.4 * Math.sin(state.time * 1.7 + s.p);
        const a = Math.max(0, (kL - 0.2) * tw);
        if (a <= 0.01) continue;
        ctx.fillStyle = `rgba(230,238,255,${a})`;
        ctx.fillRect(sx, sy, s.r, s.r);
      }
      // The clusters burn by the same law as the lone stars: full in
      // the sector, faded on the day side of the sky.
      for (const cl of this.clusters) {
        for (const s of cl.pts) {
          const sx = (cl.x + s.dx) * W, sy = (cl.y + s.dy) * H;
          const dep = this.sectorDepth(state, v, Math.atan2(sx - v.cx, v.cy - sy));
          const kL = kDay + (1 - kDay) * dep;
          const tw = 0.6 + 0.4 * Math.sin(state.time * 1.7 + s.p);
          const a = Math.max(0, (kL - 0.2) * tw);
          if (a <= 0.01) continue;
          ctx.fillStyle = `rgba(230,238,255,${a})`;
          ctx.fillRect(sx, sy, s.r, s.r);
        }
      }
      // The moon, high right. On the day side of a night sky it fades
      // to a pale ghost of itself; under the eclipse a dark disc eats
      // it and leaves a gold rim and a breathing corona.
      const mx = W * 0.815, my = H * 0.155, mr = 25;
      const mDep = this.sectorDepth(state, v, Math.atan2(mx - v.cx, v.cy - my));
      const mA = eclipse ? 1 : (state.phase === 'night' ? 0.3 + 0.7 * mDep : 1);
      ctx.save();
      ctx.globalAlpha = mA;
      const mg = ctx.createRadialGradient(mx, my, mr * 0.4, mx, my, mr * 3.1);
      mg.addColorStop(0, 'rgba(220,230,255,0.28)');
      mg.addColorStop(1, 'rgba(220,230,255,0)');
      ctx.fillStyle = mg;
      ctx.fillRect(mx - mr * 3.1, my - mr * 3.1, mr * 6.2, mr * 6.2);
      ctx.fillStyle = 'rgb(226,233,246)';
      ctx.beginPath(); ctx.arc(mx, my, mr, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = 'rgba(170,182,205,0.5)';
      ctx.beginPath(); ctx.arc(mx - 8, my + 5, 5, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(mx + 7, my - 9, 3.6, 0, Math.PI * 2); ctx.fill();
      if (eclipse) {
        // The corona first, so the eaten disc stands inside it: a pale
        // gold halo breathing round the shadow, from state.time alone.
        const breathe = 0.85 + 0.15 * Math.sin(state.time * 0.9);
        const cg = ctx.createRadialGradient(mx + 10, my - 6, mr * 0.7, mx + 10, my - 6, mr * 2.7);
        cg.addColorStop(0, 'rgba(255,214,140,0)');
        cg.addColorStop(0.42, `rgba(255,214,140,${0.30 * breathe})`);
        cg.addColorStop(1, 'rgba(255,214,140,0)');
        ctx.fillStyle = cg;
        ctx.fillRect(mx + 10 - mr * 2.7, my - 6 - mr * 2.7, mr * 5.4, mr * 5.4);
        ctx.fillStyle = 'rgb(10,10,20)';
        ctx.beginPath(); ctx.arc(mx + 10, my - 6, mr - 1.5, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = 'rgba(255,190,80,0.9)';
        ctx.lineWidth = 2.5;
        ctx.beginPath(); ctx.arc(mx, my, mr + 1, 0, Math.PI * 2); ctx.stroke();
      }
      ctx.restore();
      // Cloud wisps across the upper sky: three soft lobes on one
      // seeded band per cloud, their strength the darkness over the
      // cloud's own bearing — a whisper by day, a pale drift in the
      // sector, so the top of a night frame carries weather too.
      for (const c of this.clouds) {
        const cxp = c.x * W, cyp = c.y * H;
        const dep = this.sectorDepth(state, v, Math.atan2(cxp - v.cx, v.cy - cyp));
        const kL = kDay + (1 - kDay) * dep;
        const a = 0.028 + 0.075 * kL;
        for (const [ox, oy, ow] of [[0, 0, 1], [-0.45, 0.16, 0.62], [0.48, 0.13, 0.55]]) {
          const gx = cxp + (ox * c.w) + c.o * Math.abs(ox), gy = cyp + oy * c.w * 0.16;
          const cg = ctx.createRadialGradient(gx, gy, 1, gx, gy, c.w * ow * 0.5);
          cg.addColorStop(0, `rgba(205,220,245,${a})`);
          cg.addColorStop(1, 'rgba(205,220,245,0)');
          ctx.fillStyle = cg;
          ctx.save();
          ctx.translate(gx, gy);
          ctx.scale(1, 0.30);
          ctx.beginPath(); ctx.arc(0, 0, c.w * ow * 0.5, 0, Math.PI * 2); ctx.fill();
          ctx.restore();
        }
      }
    }
    // Distant hills: two seeded ridges standing far behind the planet,
    // lit like the sky over their bearings — day-side shade across the
    // whole ridge first, then the sector's deeper shade clipped inside
    // the front's wedge, feather and all.
    const ridgePath = (base, amp, seed) => {
      const rnd = mulberry32(seed);
      const pts = [];
      for (let i = 0; i <= 12; i++) pts.push(base - rnd() * amp);
      const path = new Path2D();
      path.moveTo(-4, H);
      for (let i = 0; i <= 12; i++) {
        const x = (i / 12) * (W + 8) - 4;
        const y = pts[i];
        if (i === 0) path.lineTo(x, y);
        else {
          const px = ((i - 0.5) / 12) * (W + 8) - 4;
          path.quadraticCurveTo(px, pts[i - 1], x, y);
        }
      }
      path.lineTo(W + 4, H);
      path.closePath();
      return path;
    };
    const ridges = [
      { path: ridgePath(H * 0.64, 54, 777), rgb: '10,22,44', day: 0.38 + kDay * 0.4, night: 0.78 },
      { path: ridgePath(H * 0.71, 34, 555), rgb: '7,16,34', day: 0.48 + kDay * 0.4, night: 0.88 },
    ];
    for (const r of ridges) {
      ctx.fillStyle = `rgba(${r.rgb},${r.day})`;
      ctx.fill(r.path);
    }
    if (state.phase === 'night') {
      for (const r of ridges) {
        this.sectorPaint(state, v, (alpha) => {
          ctx.save();
          ctx.clip();
          ctx.globalAlpha = alpha;
          ctx.fillStyle = `rgba(${r.rgb},${r.night})`;
          ctx.fill(r.path);
          ctx.restore();
          ctx.globalAlpha = 1;
        });
      }
    }
  }

  // Run `fn` standing on the rim at a world point: translated to the
  // point's screen place (plus a flyer's altitude), tilted with the rim,
  // optionally flipped to face its direction of travel. Inside `fn` the
  // ground is y = 0, up is −y, and units are screen pixels.
  place(x, z, fn, opts = {}) {
    const p = this.posFor(x, z);
    if (!p) return;
    const ctx = this.ctx;
    ctx.save();
    ctx.translate(p.x, p.y - (opts.alt || 0));
    const t = Math.max(-0.62, Math.min(0.62, p.a));
    if (opts.tilt !== false) ctx.rotate(t);
    if (opts.flip) ctx.scale(opts.flip, 1);
    if (opts.scale) ctx.scale(opts.scale, opts.scale);
    fn(ctx);
    ctx.restore();
  }
  // A camp work, placed at STRUCT_SCALE (see the constant).
  placeStruct(x, z, fn) { this.place(x, z, fn, { scale: STRUCT_SCALE }); }
  out(ctx) { ctx.strokeStyle = INK; ctx.lineWidth = 2; ctx.stroke(); }
  // A flat flame in local pixels: three nested teardrops, outer ember,
  // mid orange, heart gold. `flick` breathes it, from state.time alone.
  flamePx(ctx, x, y, s, flick) {
    const drop = (k, col) => {
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.moveTo(x, y - s * k);
      ctx.bezierCurveTo(x + s * 0.52 * k, y - s * 0.30 * k, x + s * 0.38 * k, y + s * 0.22 * k, x, y + s * 0.28 * k);
      ctx.bezierCurveTo(x - s * 0.38 * k, y + s * 0.22 * k, x - s * 0.52 * k, y - s * 0.30 * k, x, y - s * k);
      ctx.fill();
    };
    drop(1, '#e85d08');
    drop(0.68, '#ff9a1f');
    drop(0.38, '#ffe27a');
    drop(0.20, '#fff6d8'); // the white-hot heart of the flame
  }
  // A pair of logs under a flame, in local pixels.
  logs(ctx, w) {
    ctx.fillStyle = rgb([0.36, 0.24, 0.13]);
    ctx.save(); ctx.rotate(0.5); ctx.fillRect(-w / 2, -3.2, w, 6.4); ctx.restore();
    ctx.fillStyle = rgb([0.42, 0.29, 0.15]);
    ctx.save(); ctx.rotate(-0.55); ctx.fillRect(-w / 2, -3.2, w, 6.4); ctx.restore();
  }

  // A text pill in the panel grammar — deep navy field, a coloured
  // rim, cream words — drawn at a screen point. The moth's label, the
  // damage numbers and the play prompts all speak this one dialect.
  pillAt(x, y, text, border, col, size = 13) {
    const ctx = this.ctx;
    ctx.font = `900 ${size}px system-ui, sans-serif`;
    const w = ctx.measureText(text).width + 20;
    ctx.fillStyle = 'rgba(5,8,20,0.92)';
    ctx.beginPath(); ctx.roundRect(x - w / 2, y - size * 0.85, w, size * 1.7, 4); ctx.fill();
    ctx.strokeStyle = border; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.roundRect(x - w / 2, y - size * 0.85, w, size * 1.7, 4); ctx.stroke();
    ctx.fillStyle = col; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(text, x, y + 0.5);
  }

  // Embers off a flame, in local pixels: a dozen sparks on the rise,
  // each on its own phase of state.time — the same frozen state grows
  // the same plume, and in play the plume climbs and renews itself.
  embers(ctx, t, n = 12, h = 52) {
    for (let k = 0; k < n; k++) {
      const ph = (t * 0.45 + k * 0.618) % 1;
      const x = Math.sin(ph * 7 + k * 2.4) * 5 * ph + Math.sin(k * 12.9) * 3;
      ctx.fillStyle = `rgba(255,${Math.round(175 - ph * 65)},60,${(1 - ph) * 0.75})`;
      ctx.beginPath(); ctx.arc(x, -ph * h, Math.max(0.5, 1.7 - ph * 1.0), 0, Math.PI * 2); ctx.fill();
    }
  }

  // Smoke wisps off the campfire, in local pixels: three soft puffs
  // climbing and thinning on the same time law as the embers.
  wisps(ctx, t) {
    for (let k = 0; k < 3; k++) {
      const ph = (t * 0.16 + k * 0.37) % 1;
      const x = Math.sin(ph * 5 + k * 2.1) * 6 + ph * 12;
      ctx.fillStyle = `rgba(196,196,206,${0.15 * (1 - ph)})`;
      ctx.beginPath(); ctx.arc(x, -26 - ph * 46, 4.5 + ph * 8, 0, Math.PI * 2); ctx.fill();
    }
  }

  // ---- the night front: the darkness sheet --------------------------------
  // The darkness sheet, painted offscreen so the light holes can be cut
  // with destination-out without touching the world beneath. The front's
  // sector — every bearing whose shore point stands west of the front's
  // line — takes an extra depth of dark, feathered at its edges; the
  // front's wall face is painted into the same sheet at the edge beside
  // the action, so the light pools cut through sector and wall alike.
  nightSheet(state, v, dark) {
    const W = v.W, H = v.H;
    if (!this.darkCanvas) this.darkCanvas = document.createElement('canvas');
    const dc = this.darkCanvas;
    if (dc.width !== W || dc.height !== H) { dc.width = W; dc.height = H; }
    const d = dc.getContext('2d');
    d.clearRect(0, 0, W, H);
    d.globalCompositeOperation = 'source-over';
    // The base depth of the night: by day phase it lies on the whole
    // world as one sheet; at night only part of it does — the rest
    // rides the front's sector (below), so the day side's ground keeps
    // its light the way the sky does, and the sector's total depth is
    // what it always was.
    const baseFill = state.phase === 'night' ? dark * 0.30 : dark * 0.52;
    const baseCol = state.phase === 'night' ? '4,6,16' : '5,8,22';
    d.fillStyle = `rgba(${baseCol},${baseFill})`;
    d.fillRect(0, 0, W, H);
    const tonight = NIGHTS[Math.min(state.day, 12) - 1];
    const eclipse = state.phase === 'night' && tonight && tonight.eclipse;
    const lm = eclipse ? ECLIPSE.lightMult : 1;
    let wall = null; // {x, y, ux, uy}: the front's edge on screen, and
    // the unit vector pointing from it into the dark.
    if (state.phase === 'night' && state.front) {
      const fx = state.front.x;
      if (fx >= WORLD.shore) {
        // The front has taken the whole world: the sector's share of
        // the base depth lies everywhere too.
        d.fillStyle = `rgba(5,8,22,${dark * 0.22})`;
        d.fillRect(0, 0, W, H);
        d.fillStyle = 'rgba(2,3,9,0.42)';
        d.fillRect(0, 0, W, H);
      } else if (fx > -WORLD.shore) {
        const s = Math.max(-1, Math.min(1, fx / WORLD.shore));
        const tb = Math.asin(s);
        // Dark bearings run clockwise from π − tb through north and west
        // to 2π + tb. In screen angles (bearing − focus) the wedge is:
        const a1 = Math.PI - tb - v.focus;
        const a2 = Math.PI * 2 + tb - v.focus;
        const baseA = eclipse ? 0.58 : 0.48;
        // The sector, with FEATHERED edges: full depth between the
        // boundaries, and each edge ramped across ±FE radians in thin
        // slices, so the dark arrives as a gradient, never as a seam.
        const FE = 0.085;
        const wedge = (from, to, alpha) => {
          d.fillStyle = `rgba(2,3,9,${alpha})`;
          d.beginPath();
          d.moveTo(v.cx, v.cy);
          d.arc(v.cx, v.cy, v.R * 1.75, from - Math.PI / 2, to - Math.PI / 2);
          d.closePath();
          d.fill();
        };
        // The sector's share of the base depth first (same feather),
        // then the sector's own extra depth over it.
        const baseSectorA = dark * 0.22;
        if (a2 - a1 > 2 * FE) wedge(a1 + FE, a2 - FE, baseSectorA);
        if (a2 - a1 > 2 * FE) wedge(a1 + FE, a2 - FE, baseA);
        const SL = 14;
        for (let i = 0; i < SL; i++) {
          const f = (i + 0.5) / SL;
          wedge(a1 - FE + (2 * FE * i) / SL, a1 - FE + (2 * FE * (i + 1)) / SL, baseSectorA * f);
          wedge(a2 + FE - (2 * FE * (i + 1)) / SL, a2 + FE - (2 * FE * i) / SL, baseSectorA * f);
          wedge(a1 - FE + (2 * FE * i) / SL, a1 - FE + (2 * FE * (i + 1)) / SL, baseA * f);
          wedge(a2 + FE - (2 * FE * (i + 1)) / SL, a2 + FE - (2 * FE * i) / SL, baseA * f);
        }
        // The wall stands at whichever edge of the front lies beside
        // the action: the front line's two shore crossings, or its
        // closest approach to the focus point. Which way is dark is
        // measured, not assumed: step 3 m deeper (world −x) and see
        // where that point lands on screen.
        const cand = [
          { x: Math.sin(tb) * (WORLD.shore - 2), z: Math.cos(tb) * (WORLD.shore - 2) },
          { x: Math.sin(tb) * (WORLD.shore - 2), z: -Math.cos(tb) * (WORLD.shore - 2) },
        ];
        const fzw = Math.cos(v.focus) * v.focusDist;
        if (Math.abs(fzw) > 4) cand.push({ x: fx, z: fzw });
        let best = null;
        for (const c of cand) {
          const th = Math.atan2(c.x, c.z);
          const dd = Math.abs(wrapAngle(th - v.focus));
          if (dd < 1.45 && (!best || dd < best.dd)) best = { ...c, dd };
        }
        if (best) {
          const p = this.posFor(best.x, best.z);
          const q = this.posFor(best.x - 3, best.z);
          if (p && q) {
            const ux = q.x - p.x, uy = q.y - p.y;
            const len = Math.hypot(ux, uy);
            if (len > 0.5) wall = { x: p.x, y: p.y, ux: ux / len, uy: uy / len };
          }
        }
        // The wall's face, painted INTO the sheet — so the light holes
        // punched below cut through it too, and the camp's radial pool
        // is what interrupts it. A soft diagonal gradient band leaning
        // into the dark: deepest at the edge, melting back over ~330 px.
        // No highlight line on the sheet: a light colour laid on a
        // translucent dark sheet composites as a bright shaft in the
        // sky, not as a rim — the edge stays a gradient, nothing more.
        if (wall) {
          const ang = Math.atan2(wall.uy, wall.ux);
          d.save();
          d.translate(wall.x, wall.y);
          d.rotate(ang);
          const wg = d.createLinearGradient(-56, 0, 330, 0);
          wg.addColorStop(0, 'rgba(2,3,10,0)');
          wg.addColorStop(0.145, 'rgba(2,3,10,0.38)');
          wg.addColorStop(0.5, 'rgba(2,3,10,0.18)');
          wg.addColorStop(1, 'rgba(2,3,10,0)');
          d.fillStyle = wg;
          d.fillRect(-56, -H, 386, 2 * H);
          d.restore();
        }
      }
    }
    // Punch the light holes: every source the sim counts, at its true
    // radius — under the eclipse the lesser lights' holes shrink with
    // their radii, and the beacon's stands full.
    d.globalCompositeOperation = 'destination-out';
    const hole = (x, z, r, strength) => {
      const p = this.posFor(x, z);
      if (!p) return;
      const sr = Math.max(6, r * v.pxpm * 0.92);
      const gr = d.createRadialGradient(p.x, p.y - sr * 0.12, sr * 0.12, p.x, p.y - sr * 0.12, sr);
      gr.addColorStop(0, `rgba(0,0,0,${strength})`);
      gr.addColorStop(0.35, `rgba(0,0,0,${strength * 0.90})`);
      gr.addColorStop(0.7, `rgba(0,0,0,${strength * 0.48})`);
      gr.addColorStop(1, 'rgba(0,0,0,0)');
      d.fillStyle = gr;
      d.beginPath();
      d.arc(p.x, p.y - sr * 0.12, sr, 0, Math.PI * 2);
      d.fill();
    };
    for (const s of lightSources(state)) hole(s.x, s.z, s.r, 0.95);
    const p = state.player;
    if (p.torch) hole(p.x, p.z, 3.4 * lm, 0.9);
    if (p.lantern) hole(p.x, p.z, 5 * lm, 0.92);
    d.globalCompositeOperation = 'source-over';
    this.ctx.drawImage(dc, 0, 0);

    // The glow that lives inside the holes: warm discs, additively laid.
    const ctx = this.ctx;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const glow = (x, z, rPx, col, a) => {
      const pp = this.posFor(x, z);
      if (!pp) return;
      const gr = ctx.createRadialGradient(pp.x, pp.y - rPx * 0.25, 0, pp.x, pp.y - rPx * 0.25, rPx);
      gr.addColorStop(0, `rgba(${col},${a})`);
      gr.addColorStop(1, `rgba(${col},0)`);
      ctx.fillStyle = gr;
      ctx.beginPath();
      ctx.arc(pp.x, pp.y - rPx * 0.25, rPx, 0, Math.PI * 2);
      ctx.fill();
    };
    // Every light burns in two layers: the wide warm wash, and a tight
    // hot core at its heart — so a lit place GLOWS at the centre and
    // feathers at the edge, instead of washing flat.
    if (state.fire.lit) {
      glow(state.fire.x, state.fire.z, 11 * v.pxpm * 0.8, '255,140,40', 0.46);
      glow(state.fire.x, state.fire.z, 11 * v.pxpm * 0.30, '255,205,120', 0.50);
    }
    if (state.cacheFire && state.cacheFire.lit) glow(state.cacheFire.x, state.cacheFire.z, 62, '255,140,40', 0.30);
    if (state.decoy && state.decoy.fuel > 0) glow(state.decoy.x, state.decoy.z, 84, '255,140,40', 0.30);
    if (state.beacon.stage >= 1 && state.beacon.fuel > 0) {
      glow(state.beacon.x, state.beacon.z, 74 + state.beacon.stage * 13, '255,180,60', 0.44);
      glow(state.beacon.x, state.beacon.z, (74 + state.beacon.stage * 13) * 0.36, '255,210,130', 0.42);
    }
    for (const post of state.posts || []) glow(post.x, post.z, 56, '255,170,60', 0.30);
    if (p.torch) glow(p.x, p.z, 44, '255,150,50', 0.40);
    if (p.lantern) {
      glow(p.x, p.z, 58, '255,180,70', 0.38);
      glow(p.x, p.z, 21, '255,210,130', 0.36);
    }
    ctx.restore();
  }

  // ---- weather: rain, storm and snow, drawn over the sheet ---------------
  rain(state) {
    const ctx = this.ctx;
    const v = this.view;
    const n = state.weather === 'storm' ? 110 : 60;
    const slice = Math.floor(state.time * 9);
    const rnd = mulberry32(7000 + slice);
    ctx.strokeStyle = 'rgba(205,225,255,0.52)';
    ctx.lineWidth = 1.7;
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const x = rnd() * v.W, y = rnd() * v.H, len = 11 + rnd() * 9;
      ctx.moveTo(x, y);
      ctx.lineTo(x - len * 0.35, y + len);
    }
    ctx.stroke();
    // Splashes where the rain lands: small ticks along the planet's
    // near edge, seeded by the same time slice as the streaks.
    const srnd = mulberry32(9100 + slice);
    ctx.strokeStyle = 'rgba(205,225,255,0.34)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    for (let i = 0; i < 16; i++) {
      const x = srnd() * v.W;
      const dx = x - v.cx;
      if (Math.abs(dx) >= v.R) continue;
      const y = v.cy - Math.sqrt(v.R * v.R - dx * dx) + srnd() * 22;
      if (y > v.H - 4) continue;
      ctx.moveTo(x - 3, y); ctx.lineTo(x + 3, y);
      ctx.moveTo(x, y - 2.4); ctx.lineTo(x, y + 0.6);
    }
    ctx.stroke();
  }

  // The settled snow on the rim band: the disc's own band annulus
  // (radius 0.943R–1.0R on screen), washed white in two passes — the
  // band itself, where feet and structures stand, and a fainter blow
  // of it just inside, on the near slope. Rotationally uniform, like
  // the band it covers, so the planet's turn never moves it.
  snowGround(state, v) {
    const ctx = this.ctx;
    ctx.save();
    ctx.beginPath(); ctx.arc(v.cx, v.cy, v.R * 0.972, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(233,240,250,0.20)';
    ctx.lineWidth = v.R * 0.058;
    ctx.stroke();
    ctx.beginPath(); ctx.arc(v.cx, v.cy, v.R * 0.918, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(233,240,250,0.08)';
    ctx.lineWidth = v.R * 0.045;
    ctx.stroke();
    ctx.beginPath(); ctx.arc(v.cx, v.cy, v.R * 0.996, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(240,246,253,0.28)';
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.restore();
  }

  snowfall(state) {
    const ctx = this.ctx;
    const v = this.view;
    const slice = Math.floor(state.time * 2.4);
    const rnd = mulberry32(12000 + slice);
    // Far layer: small, faint, many.
    ctx.fillStyle = 'rgba(228,238,250,0.50)';
    for (let i = 0; i < 70; i++) {
      const x = rnd() * v.W + Math.sin(slice * 0.9 + i * 1.7) * 7;
      const y = rnd() * v.H;
      const r = 1.1 + rnd() * 0.9;
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    }
    // Near layer: larger soft flakes with a brighter heart.
    for (let i = 0; i < 44; i++) {
      const x = rnd() * v.W + Math.sin(slice * 0.9 + i * 2.3 + 1) * 10;
      const y = rnd() * v.H;
      const r = 2.0 + rnd() * 1.3;
      ctx.fillStyle = 'rgba(233,242,252,0.55)';
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = 'rgba(248,252,255,0.85)';
      ctx.beginPath(); ctx.arc(x, y, r * 0.45, 0, Math.PI * 2); ctx.fill();
    }
  }

  smoke(state) {
    const ctx = this.ctx;
    const b = state.beacon;
    const p = this.posFor(b.x, b.z);
    if (!p) return;
    const top = Math.round((28 + b.stage * 16.2) * STRUCT_SCALE);
    const wind = state.weather === 'storm' ? 1.6 : 0.7;
    for (let i = 0; i < 5; i++) {
      const ph = (state.time * 0.55 + i * 1.13) % 5;
      const x = p.x + ph * 9 * wind + Math.sin(state.time * 0.8 + i) * 3;
      const y = p.y - top - ph * 13;
      const r = 5 + ph * 3.4;
      ctx.fillStyle = `rgba(200,200,208,${0.20 * (1 - ph / 5)})`;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // The Mother's burning ground: an ember scar on the rim.
  patchFigure(state, pt) {
    this.place(pt.x, pt.z, (ctx) => {
      const gr = ctx.createRadialGradient(0, -3, 1, 0, -3, 20);
      gr.addColorStop(0, 'rgba(255,110,25,0.85)');
      gr.addColorStop(0.6, 'rgba(200,60,10,0.4)');
      gr.addColorStop(1, 'rgba(200,60,10,0)');
      ctx.fillStyle = gr;
      ctx.beginPath(); ctx.ellipse(0, -3, 20, 6.5, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = 'rgb(255,170,60)';
      ctx.beginPath(); ctx.ellipse(-5, -3, 3.4, 1.6, 0, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.ellipse(7, -4, 2.4, 1.2, 0, 0, Math.PI * 2); ctx.fill();
    });
  }

  // ---- harvest nodes, in side profile on the rim -------------------------
  nodeFigure(state, n) {
    const s = n.scale;
    if (n.kind === 'tree') {
      const h = (64 + 22 * s);
      this.place(n.x, n.z, (ctx) => {
        ctx.fillStyle = rgb([0.32, 0.23, 0.13]);
        ctx.fillRect(-3, -13, 6, 13);
        const tri = (w, y0, y1, col) => {
          ctx.fillStyle = rgb(col);
          ctx.beginPath();
          ctx.moveTo(-w, y0); ctx.lineTo(w, y0); ctx.lineTo(0, y1);
          ctx.closePath(); ctx.fill(); this.out(ctx);
        };
        tri(26 * s, -8, -h * 0.60, PALETTE.leafDark);
        tri(20 * s, -h * 0.34, -h * 0.84, PALETTE.leafDark);
        tri(13.5 * s, -h * 0.58, -h, PALETTE.leaf);
        ctx.fillStyle = rgb(shade(PALETTE.leaf, 1.25));
        ctx.beginPath();
        ctx.moveTo(-7 * s, -h * 0.60); ctx.lineTo(1, -h * 0.60); ctx.lineTo(-3 * s, -h * 0.92);
        ctx.closePath(); ctx.fill();
        if (this.snowy) {
          // Snow sits on the foliage: a white cap inside each tier,
          // following the same triangles a little way down.
          ctx.fillStyle = 'rgba(238,244,252,0.85)';
          const cap = (w, y0, y1) => {
            ctx.beginPath();
            ctx.moveTo(-w * 0.45, y0 + (y1 - y0) * 0.55); ctx.lineTo(w * 0.45, y0 + (y1 - y0) * 0.55); ctx.lineTo(0, y1);
            ctx.closePath(); ctx.fill();
          };
          cap(26 * s, -8, -h * 0.60);
          cap(20 * s, -h * 0.34, -h * 0.84);
          cap(13.5 * s, -h * 0.58, -h);
        }
      });
    } else if (n.kind === 'rock' || n.kind === 'emberrock') {
      const ember = n.kind === 'emberrock';
      const base = ember ? [0.30, 0.22, 0.20] : PALETTE.rock;
      this.place(n.x, n.z, (ctx) => {
        ctx.fillStyle = rgb(base);
        ctx.beginPath();
        ctx.moveTo(-17 * s, 0); ctx.lineTo(-13 * s, -11 * s); ctx.lineTo(-4 * s, -17 * s);
        ctx.lineTo(9 * s, -14 * s); ctx.lineTo(16 * s, -4 * s); ctx.lineTo(15 * s, 0);
        ctx.closePath(); ctx.fill(); this.out(ctx);
        ctx.fillStyle = rgb(shade(base, 1.32));
        ctx.beginPath();
        ctx.moveTo(-11 * s, -3 * s); ctx.lineTo(-4 * s, -15 * s); ctx.lineTo(7 * s, -12 * s); ctx.lineTo(3 * s, -3 * s);
        ctx.closePath(); ctx.fill();
        if (ember) {
          ctx.strokeStyle = 'rgb(255,110,25)';
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          ctx.moveTo(-9 * s, -4 * s); ctx.lineTo(-1 * s, -8 * s); ctx.lineTo(6 * s, -3 * s);
          ctx.stroke();
          ctx.fillStyle = 'rgb(255,140,40)';
          ctx.beginPath(); ctx.arc(8 * s, -9 * s, 2 * s, 0, Math.PI * 2); ctx.fill();
        }
      });
    } else if (n.kind === 'bush') {
      this.place(n.x, n.z, (ctx) => {
        ctx.fillStyle = rgb(PALETTE.leafDark);
        for (const [bx, by, br] of [[-11, -9, 10.5], [0, -13, 13], [11, -9, 10.5]]) {
          ctx.beginPath(); ctx.arc(bx * s, by * s, br * s, 0, Math.PI * 2); ctx.fill();
        }
        ctx.beginPath(); ctx.ellipse(0, -8 * s, 17 * s, 11 * s, 0, Math.PI, Math.PI * 2); ctx.fill();
        this.out(ctx);
        ctx.fillStyle = rgb(PALETTE.leaf);
        ctx.beginPath(); ctx.arc(-5 * s, -15 * s, 8 * s, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(7 * s, -12 * s, 6 * s, 0, Math.PI * 2); ctx.fill();
        for (const [bx, by] of [[-9, -12], [2, -18], [10, -8], [-2, -7]]) {
          ctx.fillStyle = 'rgb(216,44,64)';
          ctx.beginPath(); ctx.arc(bx * s, by * s, 2.7 * s, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = 'rgba(255,255,255,0.75)';
          ctx.beginPath(); ctx.arc(bx * s - 0.8, by * s - 0.8, 0.9, 0, Math.PI * 2); ctx.fill();
        }
      });
    } else if (n.kind === 'reed') {
      this.place(n.x, n.z, (ctx) => {
        ctx.strokeStyle = rgb([0.55, 0.58, 0.30]);
        ctx.lineWidth = 2.4;
        for (let i = 0; i < 5; i++) {
          const ox = (i - 2) * 4.4 * s;
          ctx.beginPath();
          ctx.moveTo(ox, 0);
          ctx.quadraticCurveTo(ox + (i - 2) * 1.6, -16 * s, ox + (i - 2) * 3.4, -(24 + (i % 3) * 4) * s);
          ctx.stroke();
        }
        ctx.fillStyle = rgb([0.65, 0.55, 0.30]);
        for (let i = 0; i < 5; i += 2) {
          ctx.beginPath(); ctx.arc((i - 2) * 7.4 * s, -(25 + (i % 3) * 4) * s, 2.6 * s, 0, Math.PI * 2); ctx.fill();
        }
      });
    } else if (n.kind === 'saltpan') {
      this.place(n.x, n.z, (ctx) => {
        ctx.fillStyle = rgb([0.93, 0.91, 0.83]);
        ctx.beginPath(); ctx.ellipse(0, -2.5, 20 * s, 5 * s, 0, 0, Math.PI * 2); ctx.fill(); this.out(ctx);
        ctx.fillStyle = 'rgba(255,255,255,0.9)';
        for (const [bx, by] of [[-9, -4], [3, -5.5], [11, -3.5]]) {
          ctx.beginPath(); ctx.arc(bx * s, by * s, 1.5, 0, Math.PI * 2); ctx.fill();
        }
      });
    } else if (n.kind === 'shroom') {
      this.place(n.x, n.z, (ctx) => {
        for (const [ox, k] of [[-10, 0.8], [1, 1.15], [11, 0.7]]) {
          ctx.fillStyle = rgb([0.80, 0.86, 0.78]);
          ctx.fillRect(ox * s - 2 * k, -9 * k * s, 4 * k, 9 * k * s);
          ctx.fillStyle = rgb([0.40, 0.92, 0.72]);
          ctx.beginPath(); ctx.arc(ox * s, -9 * k * s, 7.5 * k * s, Math.PI, Math.PI * 2); ctx.fill(); this.out(ctx);
          ctx.fillStyle = 'rgba(220,255,240,0.85)';
          ctx.beginPath(); ctx.arc(ox * s - 2.4 * k, -12 * k * s, 1.5, 0, Math.PI * 2); ctx.fill();
        }
      });
    } else if (n.kind === 'sandmound') {
      this.place(n.x, n.z, (ctx) => {
        ctx.fillStyle = rgb(shade(PALETTE.sand, 0.95));
        ctx.beginPath(); ctx.ellipse(0, 0, 17 * s, 8 * s, 0, Math.PI, Math.PI * 2); ctx.fill(); this.out(ctx);
        ctx.fillStyle = rgb(PALETTE.sand);
        ctx.beginPath(); ctx.ellipse(-4 * s, -2 * s, 9 * s, 4.5 * s, 0, Math.PI, Math.PI * 2); ctx.fill();
        ctx.fillStyle = rgb([0.90, 0.82, 0.68]);
        ctx.beginPath(); ctx.arc(6 * s, -3 * s, 1.8, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(-8 * s, -1.5 * s, 1.4, 0, Math.PI * 2); ctx.fill();
      });
    } else if (n.kind === 'garden') {
      this.place(n.x, n.z, (ctx) => {
        ctx.fillStyle = rgb([0.35, 0.24, 0.14]);
        ctx.fillRect(-17 * s, -9 * s, 34 * s, 9 * s); this.out(ctx);
        for (let i = 0; i < 4; i++) {
          const ox = (-12 + i * 8) * s;
          ctx.strokeStyle = rgb([0.30, 0.62, 0.25]);
          ctx.lineWidth = 1.8;
          ctx.beginPath(); ctx.moveTo(ox, -9 * s); ctx.lineTo(ox, -15 * s); ctx.stroke();
          ctx.fillStyle = rgb([0.36, 0.68, 0.28]);
          ctx.beginPath(); ctx.ellipse(ox - 3, -16 * s, 3.4, 1.9, -0.5, 0, Math.PI * 2); ctx.fill();
          ctx.beginPath(); ctx.ellipse(ox + 3, -16 * s, 3.4, 1.9, 0.5, 0, Math.PI * 2); ctx.fill();
        }
        ctx.fillStyle = 'rgb(216,44,64)';
        ctx.beginPath(); ctx.arc(9 * s, -12 * s, 2.4, 0, Math.PI * 2); ctx.fill();
      });
    }
  }

  // A worked-out node, drawn only while its regrow timer runs: when
  // the island heals the node back, the mark goes with it.
  stumpFigure(state, n) {
    const s = n.scale;
    if (n.kind === 'tree') {
      this.place(n.x, n.z, (ctx) => {
        ctx.fillStyle = 'rgba(4,6,14,0.30)';
        ctx.beginPath(); ctx.ellipse(0, -1, 15 * s, 3, 0, 0, Math.PI * 2); ctx.fill();
        // The stump: a dark bark stub with a pale cut face.
        ctx.fillStyle = rgb([0.36, 0.26, 0.15]);
        ctx.beginPath(); ctx.rect(-4.5 * s, -11 * s, 9 * s, 11 * s); ctx.fill(); this.out(ctx);
        ctx.fillStyle = rgb([0.78, 0.64, 0.42]);
        ctx.beginPath(); ctx.ellipse(0, -11 * s, 4.5 * s, 1.8 * s, 0, 0, Math.PI * 2); ctx.fill();
        // The trunk, lying where it fell, a last tuft of leaf on it.
        ctx.fillStyle = rgb([0.32, 0.23, 0.13]);
        ctx.save(); ctx.translate(13 * s, -3.4 * s); ctx.rotate(-0.06);
        ctx.fillRect(-13 * s, -3 * s, 26 * s, 6 * s); ctx.restore();
        ctx.fillStyle = rgb(PALETTE.leafDark);
        ctx.beginPath(); ctx.arc(24 * s, -6 * s, 6.5 * s, 0, Math.PI * 2); ctx.fill();
      });
    } else {
      this.place(n.x, n.z, (ctx) => {
        const base = n.kind === 'emberrock' ? [0.30, 0.22, 0.20] : PALETTE.rock;
        ctx.fillStyle = rgb(shade(base, 0.8));
        ctx.beginPath();
        ctx.moveTo(-13 * s, 0); ctx.lineTo(-7 * s, -6 * s); ctx.lineTo(0, -3.4 * s);
        ctx.lineTo(6 * s, -7 * s); ctx.lineTo(13 * s, 0);
        ctx.closePath(); ctx.fill(); this.out(ctx);
        ctx.fillStyle = rgb(shade(base, 1.1));
        ctx.beginPath(); ctx.arc(-4 * s, -2 * s, 2.6 * s, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(5 * s, -1.6 * s, 2 * s, 0, Math.PI * 2); ctx.fill();
      });
    }
  }

  // ---- camp works ----------------------------------------------------------
  // Fire, beacon and placed works are registered on the same painter list
  // as the nodes, so the camp sorts against the trees around it.
  structures(state, add) {
    const t = state.time;
    const flick = 1 + Math.sin(t * 7.3) * 0.12 + Math.sin(t * 13.1) * 0.07;
    {
      // The fire ring stands whether or not it burns: a circle of
      // stones and cold logs, so the hearth can be FOUND before it
      // is lit; while it is out, render() hangs its name over it.
      const f = state.fire;
      add(f.x, f.z, () => this.placeStruct(f.x, f.z, (ctx) => {
        ctx.fillStyle = rgb([0.5, 0.48, 0.45]);
        for (const ox of [-13, -6.5, 0, 6.5, 13]) {
          ctx.beginPath(); ctx.arc(ox, -2, 3.6, 0, Math.PI * 2); ctx.fill();
        }
        this.logs(ctx, 21);
      }));
    }
    if (state.beacon.stage >= 1) {
      const b = state.beacon;
      add(b.x, b.z, () => this.placeStruct(b.x, b.z, (ctx) => {
        const st = b.stage;
        ctx.fillStyle = rgb([0.46, 0.44, 0.42]);
        ctx.beginPath();
        ctx.moveTo(-21, 0); ctx.lineTo(21, 0); ctx.lineTo(14, -11); ctx.lineTo(-14, -11);
        ctx.closePath(); ctx.fill(); this.out(ctx);
        for (let i = 0; i < st; i++) {
          const w = 27 - i * 3.2, y0 = -11 - i * 13;
          ctx.fillStyle = rgb(i % 2 ? [0.40, 0.27, 0.15] : [0.52, 0.50, 0.47]);
          ctx.fillRect(-w / 2, y0 - 13, w, 13); this.out(ctx);
          ctx.fillStyle = 'rgba(255,255,255,0.10)';
          ctx.fillRect(-w / 2, y0 - 13, w, 3.4);
        }
        if (b.fuel > 0) {
          this.flamePx(ctx, 0, -11 - st * 13 - 2, 15 + st * 3.2, flick);
          ctx.save();
          ctx.translate(0, -11 - st * 13 - 12);
          this.embers(ctx, t, 8, 38);
          ctx.restore();
        }
      }));
    }
    // The campfire's flame, registered AFTER the beacon on the
    // beacon's own painter layer (same sort key, so the stable sort
    // keeps it in front). Fire and beacon stand a metre apart at one
    // bearing, so keyed to its own ground the flame sorts behind the
    // beacon tower and is never seen; drawn at the fire's true place
    // on the beacon's layer, it burns in front of the tower it stands
    // beside — the way the camp reads from the rim — big, with its
    // bright heart showing.
    if (state.fire.lit) {
      const f = state.fire, b = state.beacon;
      add(b.x, b.z, () => this.placeStruct(f.x, f.z, (ctx) => {
        this.flamePx(ctx, 0, -4, 44, flick);
        // The plume over the heart of the camp: embers climbing,
        // wisps thinning above them.
        ctx.save();
        ctx.translate(0, -16);
        this.embers(ctx, t);
        this.wisps(ctx, t);
        ctx.restore();
      }));
    }
    for (const s of state.structures) {
      add(s.x, s.z, () => this.structureFigure(s));
    }
    // The ring wall round the fire: in profile it stands as stakes and
    // blocks flanking the fire along the rim, thinned as its health goes.
    if (state.ring && state.ring.hp > 0) {
      const f = state.fire;
      const th = Math.atan2(f.x, f.z);
      const tx = Math.cos(th), tz = -Math.sin(th); // rim tangent at the fire
      const max = state.ring.type === 'stonewall' ? 6 : 3;
      const frac = Math.max(0.2, state.ring.hp / max);
      for (const side of [-1, 1]) {
        for (let k = 1; k <= 3; k++) {
          if (k / 3 > frac + 0.2) continue;
          const wx = f.x + tx * side * k * 2.6, wz = f.z + tz * side * k * 2.6;
          add(wx, wz, () => this.placeStruct(wx, wz, (ctx) => {
            if (state.ring.type === 'stonewall') {
              ctx.fillStyle = rgb([0.52, 0.50, 0.47]);
              ctx.fillRect(-6.5, -17, 13, 17); this.out(ctx);
              ctx.fillStyle = rgb([0.58, 0.56, 0.53]);
              ctx.fillRect(-6.5, -17, 13, 5);
            } else {
              ctx.fillStyle = rgb([0.42, 0.30, 0.17]);
              ctx.beginPath();
              ctx.moveTo(-4.4, 0); ctx.lineTo(-4.4, -19); ctx.lineTo(0, -27); ctx.lineTo(4.4, -19); ctx.lineTo(4.4, 0);
              ctx.closePath(); ctx.fill(); this.out(ctx);
            }
          }));
        }
      }
    }
    // The flint spike row, closer in, flanking the fire the same way.
    if (state.spikes && state.spikes.uses > 0) {
      const f = state.fire;
      const th = Math.atan2(f.x, f.z);
      const tx = Math.cos(th), tz = -Math.sin(th);
      for (const side of [-1, 1]) {
        for (const m of [1.9, 3.8]) {
          const wx = f.x + tx * side * m, wz = f.z + tz * side * m;
          add(wx, wz, () => this.placeStruct(wx, wz, (ctx) => {
            ctx.fillStyle = rgb([0.66, 0.66, 0.70]);
            for (const ox of [-5, 0, 5]) {
              ctx.beginPath();
              ctx.moveTo(ox - 3, 0); ctx.lineTo(ox, -11); ctx.lineTo(ox + 3, 0);
              ctx.closePath(); ctx.fill();
            }
            this.out(ctx);
          }));
        }
      }
    }
    // The salt circle: pale poured dashes on the rim either side.
    if (state.saltCircle) {
      const f = state.fire;
      const th = Math.atan2(f.x, f.z);
      const tx = Math.cos(th), tz = -Math.sin(th);
      for (const side of [-1, 1]) {
        for (const m of [2.4, 4.6, 6.8]) {
          const wx = f.x + tx * side * m, wz = f.z + tz * side * m;
          add(wx, wz, () => this.placeStruct(wx, wz, (ctx) => {
            ctx.fillStyle = 'rgba(240,235,217,0.9)';
            ctx.fillRect(-5.5, -2.6, 11, 2.6);
          }));
        }
      }
    }
    // Lantern posts: little held-back pools of light on poles. A post
    // with a radius of its own is a way lantern — taller, broader in
    // the cage, capped in gold: the road light, not the camp light.
    for (const post of state.posts || []) {
      add(post.x, post.z, () => this.placeStruct(post.x, post.z, (ctx) => {
        if (post.r) {
          ctx.fillStyle = rgb([0.36, 0.25, 0.14]);
          ctx.fillRect(-2.2, -47, 4.4, 47);
          ctx.fillStyle = rgb([0.25, 0.22, 0.18]);
          ctx.fillRect(-6.4, -58, 12.8, 12.5); this.out(ctx);
          ctx.fillStyle = 'rgb(255,205,95)';
          ctx.fillRect(-4.2, -55.8, 8.4, 8.4);
          ctx.fillStyle = 'rgb(240,196,60)';
          ctx.beginPath();
          ctx.moveTo(-7.6, -58); ctx.lineTo(7.6, -58); ctx.lineTo(0, -64);
          ctx.closePath(); ctx.fill(); this.out(ctx);
          return;
        }
        ctx.fillStyle = rgb([0.36, 0.25, 0.14]);
        ctx.fillRect(-1.8, -33, 3.6, 33);
        ctx.fillStyle = rgb([0.25, 0.22, 0.18]);
        ctx.fillRect(-4.6, -41, 9.2, 9.5); this.out(ctx);
        ctx.fillStyle = 'rgb(255,196,80)';
        ctx.fillRect(-2.8, -39.2, 5.6, 5.9);
      }));
    }
    // The decoy pyre: a false campfire with a sign over it.
    if (state.decoy) {
      const d = state.decoy;
      add(d.x, d.z, () => this.placeStruct(d.x, d.z, (ctx) => {
        ctx.fillStyle = rgb([0.36, 0.25, 0.14]);
        ctx.fillRect(-1.6, -20, 3.2, 20);
        ctx.fillStyle = rgb([0.85, 0.76, 0.54]);
        ctx.fillRect(-8, -29, 16, 10); this.out(ctx);
        this.logs(ctx, 17);
        if (d.fuel > 0) {
          this.flamePx(ctx, 0, -3, 22, flick);
          ctx.save();
          ctx.translate(0, -10);
          this.embers(ctx, t, 8, 36);
          ctx.restore();
        }
      }));
    }
    // The way cache's little fire.
    if (state.cacheFire && state.cacheFire.lit) {
      const cf = state.cacheFire;
      add(cf.x, cf.z, () => this.placeStruct(cf.x, cf.z, (ctx) => {
        this.logs(ctx, 12);
        this.flamePx(ctx, 0, -2, 17, flick);
        ctx.save();
        ctx.translate(0, -8);
        this.embers(ctx, t, 6, 28);
        ctx.restore();
      }));
    }
    for (const s of state.snares) {
      if (!s.armed) continue;
      add(s.x, s.z, () => this.placeStruct(s.x, s.z, (ctx) => {
        ctx.strokeStyle = rgb([0.6, 0.5, 0.3]);
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.ellipse(0, -3, 9, 4.6, 0, 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(6, -5); ctx.lineTo(11, -13); ctx.stroke();
      }));
    }
  }

  // One placed work in profile, the simplest flat figure that reads.
  structureFigure(s) {
    const wood = [0.45, 0.32, 0.18], woodDark = [0.38, 0.26, 0.14], stone = [0.50, 0.48, 0.45];
    if (s.id === 'shelter') {
      this.placeStruct(s.x, s.z, (ctx) => {
        ctx.fillStyle = rgb([0.55, 0.42, 0.24]);
        ctx.beginPath();
        ctx.moveTo(-31, 0); ctx.lineTo(31, 0); ctx.lineTo(0, -35);
        ctx.closePath(); ctx.fill(); this.out(ctx);
        ctx.fillStyle = rgb([0.47, 0.35, 0.19]);
        ctx.beginPath();
        ctx.moveTo(0, -35); ctx.lineTo(31, 0); ctx.lineTo(0, 0);
        ctx.closePath(); ctx.fill();
        if (this.snowy) { // snow lying along both roof slopes
          ctx.strokeStyle = 'rgba(238,244,252,0.85)'; ctx.lineWidth = 3.4;
          ctx.beginPath(); ctx.moveTo(-30, -1.5); ctx.lineTo(0, -35); ctx.lineTo(30, -1.5); ctx.stroke();
        }
        ctx.fillStyle = rgb([0.16, 0.11, 0.07]);
        ctx.beginPath();
        ctx.moveTo(-8.5, 0); ctx.lineTo(8.5, 0); ctx.lineTo(0, -19);
        ctx.closePath(); ctx.fill();
      });
    } else if (s.id === 'leanto') {
      this.placeStruct(s.x, s.z, (ctx) => {
        ctx.fillStyle = rgb(woodDark);
        ctx.fillRect(-20, -24, 3.6, 24);
        ctx.fillRect(17, -19, 3.6, 19);
        ctx.fillStyle = rgb(wood);
        ctx.beginPath();
        ctx.moveTo(-26, -27); ctx.lineTo(27, -18); ctx.lineTo(27, -12.5); ctx.lineTo(-26, -21.5);
        ctx.closePath(); ctx.fill(); this.out(ctx);
        if (this.snowy) { // a line of snow along the lean-to's top edge
          ctx.strokeStyle = 'rgba(238,244,252,0.85)'; ctx.lineWidth = 3;
          ctx.beginPath(); ctx.moveTo(-26, -27); ctx.lineTo(27, -18); ctx.stroke();
        }
      });
    } else if (s.id === 'workbench') {
      this.placeStruct(s.x, s.z, (ctx) => {
        ctx.fillStyle = rgb(wood);
        ctx.fillRect(-21, -17, 42, 5.5); this.out(ctx);
        ctx.fillRect(-18, -11.5, 4.5, 11.5);
        ctx.fillRect(13.5, -11.5, 4.5, 11.5);
        ctx.fillStyle = rgb([0.55, 0.55, 0.58]);
        ctx.fillRect(6, -23.5, 11, 6.5); this.out(ctx);
        ctx.fillStyle = rgb([0.40, 0.27, 0.15]);
        ctx.fillRect(-16, -21, 9, 4);
      });
    } else if (s.id === 'kiln') {
      this.placeStruct(s.x, s.z, (ctx) => {
        ctx.fillStyle = rgb(stone);
        ctx.beginPath(); ctx.arc(0, 0, 16.5, Math.PI, Math.PI * 2); ctx.fill();
        ctx.lineTo(16.5, 0); ctx.closePath(); this.out(ctx);
        ctx.fillStyle = rgb(shade(stone, 1.2));
        ctx.beginPath(); ctx.arc(-4, -2, 8, Math.PI, Math.PI * 2); ctx.fill();
        ctx.fillStyle = rgb([0.15, 0.10, 0.08]);
        ctx.beginPath(); ctx.arc(0, -1, 5.6, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = 'rgb(255,110,30)';
        ctx.beginPath(); ctx.arc(0, -1, 2.4, 0, Math.PI * 2); ctx.fill();
      });
    } else if (s.id === 'forge') {
      this.placeStruct(s.x, s.z, (ctx) => {
        ctx.fillStyle = rgb(stone);
        ctx.fillRect(-17, -20, 34, 20); this.out(ctx);
        ctx.fillStyle = rgb([0.35, 0.35, 0.38]);
        ctx.fillRect(7, -33, 8.5, 14); this.out(ctx);
        ctx.fillStyle = rgb([0.12, 0.09, 0.07]);
        ctx.beginPath(); ctx.arc(-4, -6, 6, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = 'rgb(255,110,30)';
        ctx.beginPath(); ctx.arc(-4, -6, 3, 0, Math.PI * 2); ctx.fill();
      });
    } else if (s.id === 'dryingrack') {
      this.placeStruct(s.x, s.z, (ctx) => {
        ctx.fillStyle = rgb(woodDark);
        ctx.fillRect(-17, -27, 3.4, 27);
        ctx.fillRect(13.6, -27, 3.4, 27);
        ctx.fillStyle = rgb(wood);
        ctx.fillRect(-19, -27.5, 38, 3.4);
        ctx.fillStyle = rgb([0.75, 0.45, 0.30]);
        for (const ox of [-11, -2, 7]) ctx.fillRect(ox, -24, 6, 13);
      });
    } else if (s.id === 'smokehouse') {
      this.placeStruct(s.x, s.z, (ctx) => {
        ctx.fillStyle = rgb(woodDark);
        ctx.fillRect(-13, -29, 26, 29); this.out(ctx);
        ctx.fillStyle = rgb(wood);
        ctx.beginPath();
        ctx.moveTo(-17, -29); ctx.lineTo(17, -29); ctx.lineTo(0, -41);
        ctx.closePath(); ctx.fill(); this.out(ctx);
        ctx.fillStyle = rgb([0.30, 0.21, 0.11]);
        ctx.fillRect(5, -47, 5, 8);
      });
    } else if (s.id === 'watchperch') {
      this.placeStruct(s.x, s.z, (ctx) => {
        ctx.strokeStyle = rgb(woodDark);
        ctx.lineWidth = 3.4;
        ctx.beginPath(); ctx.moveTo(-11, 0); ctx.lineTo(-6, -42); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(11, 0); ctx.lineTo(6, -42); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(-11, 0); ctx.lineTo(6, -42); ctx.stroke();
        ctx.fillStyle = rgb(wood);
        ctx.fillRect(-16, -47, 32, 5.5); this.out(ctx);
        ctx.beginPath();
        ctx.moveTo(-18, -47); ctx.lineTo(18, -47); ctx.lineTo(0, -59);
        ctx.closePath(); ctx.fill(); this.out(ctx);
      });
    } else if (s.id === 'bellpost') {
      this.placeStruct(s.x, s.z, (ctx) => {
        ctx.fillStyle = rgb(woodDark);
        ctx.fillRect(-1.8, -31, 3.6, 31);
        ctx.fillRect(-8, -31, 16, 3.2);
        ctx.fillStyle = 'rgb(240,196,60)';
        ctx.beginPath();
        ctx.moveTo(-4.6, -27.5); ctx.lineTo(4.6, -27.5); ctx.lineTo(6.4, -18); ctx.lineTo(-6.4, -18);
        ctx.closePath(); ctx.fill(); this.out(ctx);
        ctx.beginPath(); ctx.arc(0, -16.4, 1.8, 0, Math.PI * 2); ctx.fill();
      });
    } else if (s.id === 'raincatcher') {
      this.placeStruct(s.x, s.z, (ctx) => {
        ctx.fillStyle = rgb(woodDark);
        ctx.fillRect(-1.8, -24, 3.6, 24);
        ctx.fillStyle = rgb([0.55, 0.55, 0.58]);
        ctx.beginPath();
        ctx.moveTo(-13, -33); ctx.lineTo(13, -33); ctx.lineTo(3.4, -23); ctx.lineTo(-3.4, -23);
        ctx.closePath(); ctx.fill(); this.out(ctx);
        ctx.fillStyle = rgb([0.45, 0.55, 0.70]);
        ctx.beginPath(); ctx.ellipse(0, -33, 12, 2.6, 0, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = rgb(wood);
        ctx.fillRect(-8, -11, 16, 11); this.out(ctx);
      });
    } else if (s.id === 'waycache') {
      this.placeStruct(s.x, s.z, (ctx) => {
        ctx.fillStyle = rgb(wood);
        ctx.fillRect(-11, -11, 22, 11); this.out(ctx);
        ctx.fillRect(-8.5, -20.5, 17, 9.5); this.out(ctx);
        ctx.strokeStyle = rgb(woodDark);
        ctx.lineWidth = 1.6;
        ctx.beginPath(); ctx.moveTo(-11, -5.5); ctx.lineTo(11, -5.5); ctx.stroke();
      });
    } else if (s.id === 'stormrod') {
      this.placeStruct(s.x, s.z, (ctx) => {
        ctx.fillStyle = rgb(stone);
        ctx.fillRect(-9, -4, 18, 4); this.out(ctx);
        ctx.fillStyle = rgb([0.30, 0.30, 0.34]);
        ctx.fillRect(-1.4, -56, 2.8, 53);
        ctx.fillRect(-7, -44, 14, 2.4);
        ctx.fillStyle = 'rgb(240,196,60)';
        ctx.beginPath(); ctx.arc(0, -58.5, 3.4, 0, Math.PI * 2); ctx.fill(); this.out(ctx);
      });
    } else if (s.id === 'shroomlog') {
      this.placeStruct(s.x, s.z, (ctx) => {
        ctx.fillStyle = rgb(woodDark);
        ctx.beginPath(); ctx.ellipse(0, -5, 19, 5.5, 0, 0, Math.PI * 2); ctx.fill(); this.out(ctx);
        ctx.fillStyle = rgb([0.55, 0.80, 0.72]);
        for (const [gx, gr] of [[-9, 3.4], [0, 4.2], [9, 3.4]]) {
          ctx.beginPath(); ctx.arc(gx, -10.5, gr, Math.PI, Math.PI * 2); ctx.fill();
          ctx.fillStyle = 'rgba(160,255,220,0.55)';
          ctx.beginPath(); ctx.arc(gx, -10.5, gr * 0.45, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = rgb([0.55, 0.80, 0.72]);
        }
      });
    } else if (s.id === 'vat') {
      this.placeStruct(s.x, s.z, (ctx) => {
        ctx.fillStyle = rgb(stone);
        ctx.fillRect(-15, -21, 30, 21); this.out(ctx);
        ctx.fillStyle = rgb(shade(stone, 1.18));
        ctx.beginPath(); ctx.ellipse(0, -21, 15, 4.2, 0, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = 'rgb(255,110,30)';
        ctx.beginPath(); ctx.ellipse(0, -21, 10.5, 2.8, 0, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = 'rgb(255,196,80)';
        ctx.beginPath(); ctx.ellipse(-3, -21.4, 3.6, 1.1, 0, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = rgb(woodDark);
        ctx.fillRect(13, -30, 3.2, 10);
      });
    } else if (s.id === 'shrine') {
      this.placeStruct(s.x, s.z, (ctx) => {
        ctx.fillStyle = rgb(stone);
        ctx.fillRect(-14, -30, 5.5, 30); this.out(ctx);
        ctx.fillRect(8.5, -30, 5.5, 30); this.out(ctx);
        ctx.fillRect(-16, -36, 32, 6); this.out(ctx);
        // The moth rune between the stones: a gold ring and wings.
        ctx.strokeStyle = 'rgb(240,196,60)'; ctx.lineWidth = 1.8;
        ctx.beginPath(); ctx.arc(0, -19, 3.2, 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(-3, -20); ctx.quadraticCurveTo(-9, -24, -10.5, -19); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(3, -20); ctx.quadraticCurveTo(9, -24, 10.5, -19); ctx.stroke();
        ctx.fillStyle = 'rgb(240,196,60)';
        ctx.beginPath(); ctx.arc(0, -19, 1.3, 0, Math.PI * 2); ctx.fill();
      });
    } else {
      this.placeStruct(s.x, s.z, (ctx) => {
        ctx.fillStyle = rgb(wood);
        ctx.fillRect(-9, -12, 18, 12); this.out(ctx);
      });
    }
  }

  // ---- creatures, in side profile on the rim ------------------------------
  creatureFigure(state, c) {
    if (c.attached) return; // a leech on the castaway is not a figure
    const p = state.player;
    const flying = c.type === 'hawk' || c.type === 'bat';
    // Face the way it travels: toward the castaway, along the rim.
    const thC = Math.atan2(c.x, c.z);
    const thT = Math.atan2(p.x, p.z);
    const flip = wrapAngle(thT - thC) >= 0 ? 1 : -1;
    if (flying) {
      const alt = 26 + Math.max(0, c.y || 0) * 7;
      this.place(c.x, c.z, (ctx) => this.creatureBody(ctx, state, c), { flip, alt, tilt: false, scale: 1.15 });
      return;
    }
    this.place(c.x, c.z, (ctx) => {
      // A soft contact shadow grounds the figure on the rim.
      ctx.fillStyle = 'rgba(4,6,14,0.36)';
      ctx.beginPath(); ctx.ellipse(0, -1, 15, 3.4, 0, 0, Math.PI * 2); ctx.fill();
      // A pool of eye-light under the body — the glow its eyes cast,
      // laid wide and warm enough to read across the frame.
      const eyeCol = {
        wolf: '255,176,58', boar: '255,80,48', hound: '255,120,71',
        lynx: '255,210,58', stalker: '255,144,64', crab: '255,106,58',
        scorpion: '255,176,58', viper: '255,64,64', toad: '255,202,90',
        leech: '255,90,122', wraith: '190,240,255',
      }[c.type] || '255,176,58';
      const charging = c.state === 'charge';
      ctx.fillStyle = `rgba(${eyeCol},${charging ? 0.36 : 0.24})`;
      ctx.beginPath(); ctx.ellipse(0, -1.5, charging ? 29 : 25, charging ? 6.4 : 5.6, 0, 0, Math.PI * 2); ctx.fill();
      // A charging creature kicks up dust behind it: flat puffs that
      // shrink and fade along its run line.
      if (c.state === 'charge') {
        for (let i = 0; i < 3; i++) {
          ctx.fillStyle = `rgba(196,178,150,${0.34 - i * 0.09})`;
          ctx.beginPath();
          ctx.arc(-21 - i * 10, -3.5 - i * 1.5, 3.6 + i * 1.7, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      // A charging creature catches the castaway's light on the side
      // it charges from: its own silhouette, flooded warm and slipped
      // toward him and up a touch, laid under the body — the lords'
      // rim-light treatment, thinner, so the figure reads against
      // the dark sector it runs out of.
      if (charging) {
        const sil = this.creatureSilhouette(state, c);
        if (sil) ctx.drawImage(sil, -70 + 1.3, -100 - 0.8);
      }
      this.creatureBody(ctx, state, c);
      // The flinch: a spear hit inside the last breath paints the
      // creature's own silhouette red over its body, same pose, so
      // the struck figure itself flashes — not a mark beside it.
      const hitEv = (state.fx || []).find((e) => e.kind === 'hit' && e.c === c);
      if (hitEv) {
        const age = state.time - hitEv.t;
        if (age >= 0 && age < 0.3) {
          const sil = this.creatureSilhouette(state, c, 'red');
          if (sil) {
            ctx.save();
            ctx.globalAlpha = (1 - age / 0.3) * 0.8;
            ctx.drawImage(sil, -70, -100);
            ctx.restore();
          }
        }
      }
      // A charging boar stands ×2.95, not ×1.85: in the chase frame it
      // is the second subject, at the castaway's heels inside his
      // light, and at the grazing scale it reads as a dark smudge at
      // the frame's edge. Grazing and fleeing boars keep ×1.85, so no
      // other frame's composition moves.
    }, { flip, scale: c.type === 'boar' ? (c.state === 'charge' ? 2.95 : 1.85) : c.type === 'wraith' ? 1.7 : 1.4 });
  }

  // A charging creature redrawn on a scratch canvas and flooded
  // warm: the underlay that becomes its rim-light. The glyph's local
  // frame (ground at y = 0, facing +x) sits at (70, 100) on the
  // canvas; callers draw the canvas slipped a little toward the
  // facing side, so a thin warm edge survives around the body drawn
  // over it. Same state in, same pose out, like the lords'.
  creatureSilhouette(state, c, flood) {
    if (!this.creatureCv) {
      this.creatureCv = document.createElement('canvas');
      this.creatureCv.width = 160; this.creatureCv.height = 110;
    }
    const cv = this.creatureCv, g = cv.getContext('2d');
    g.clearRect(0, 0, 160, 110);
    g.save();
    g.translate(70, 100);
    this.creatureBody(g, state, c);
    g.restore();
    g.globalCompositeOperation = 'source-in';
    const grad = g.createLinearGradient(0, 55, 0, 110);
    if (flood === 'red') {
      // The flinch flood: struck red, head to foot.
      grad.addColorStop(0, 'rgba(255,70,44,0.95)');
      grad.addColorStop(1, 'rgba(198,32,22,0.92)');
    } else {
      grad.addColorStop(0, 'rgba(255,196,110,0.88)');
      grad.addColorStop(1, 'rgba(216,138,54,0.82)');
    }
    g.fillStyle = grad;
    g.fillRect(0, 0, 160, 110);
    g.globalCompositeOperation = 'source-over';
    return cv;
  }

  // One creature in profile, facing +x, ground at y = 0, units in pixels:
  // a bold silhouette with a dark outline, two-tone shading, glowing eyes.
  creatureBody(ctx, state, c) {
    const ell = (x, y, rx, ry, col) => {
      ctx.fillStyle = rgb(col);
      ctx.beginPath(); ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2); ctx.fill(); this.out(ctx);
    };
    const eye = (x, y, col, r = 1.8) => {
      // A charging creature's eyes burn wider: it comes out of the
      // dark sector at the castaway, and its halo is what reaches
      // him first — wider and stronger than a prowling creature's.
      const hot = c.state === 'charge';
      ctx.fillStyle = col;
      ctx.beginPath(); ctx.arc(x, y, r + (hot ? 4.6 : 2.8), 0, Math.PI * 2); ctx.globalAlpha = hot ? 0.72 : 0.50; ctx.fill(); ctx.globalAlpha = 1;
      ctx.beginPath(); ctx.arc(x, y, r + 0.35, 0, Math.PI * 2); ctx.fill();
    };
    // The gait, keyed to what the sim is actually doing: each state
    // names a stride tempo (a factor of the creature's own config
    // speed) and a swing amplitude. States that hold still — sit,
    // coil, burrow, wait, sting — are absent and get amplitude 0:
    // those legs stand exactly as drawn. The phase is state.time at
    // that tempo plus a spatial offset from the creature's own
    // position, so no two creatures step together and a frozen
    // state freezes mid-stride, deterministically.
    const gaitTab = {
      charge: [1.5, 1.0], flee: [1.5, 0.9], run: [1.5, 0.9], steal: [1.5, 0.9],
      circle: [0.9, 0.7], prowl: [0.55, 0.5], stalk: [1.05, 0.55], creep: [0.8, 0.55],
      graze: [0.5, 0.4], scuttle: [3.3, 0.5],
    };
    const gt = gaitTab[c.state] || [0, 0];
    const gaitPh = state.time * CREATURES[c.type].speed * gt[0] + c.x * 1.7;
    const gaitAmp = gt[1];
    const legs = (col, xs, top, w = 3.4, side = 0) => {
      // Jointed legs: a thigh off the hip and a shin off the knee,
      // the knee bending with the stride, on the diagonal gait —
      // front-near and back-far step together, front-far and
      // back-near half a cycle behind. A single peg reads as a peg,
      // and these animals are not pegs.
      ctx.strokeStyle = rgb(col);
      ctx.lineWidth = w;
      ctx.lineCap = 'round';
      for (const lx of xs) {
        const ang = Math.sin(gaitPh + (((lx > 0) !== (side === 1)) ? Math.PI : 0)) * 0.36 * gaitAmp;
        const L = -top;
        if (!ang) {
          ctx.beginPath(); ctx.moveTo(lx, top); ctx.lineTo(lx, 0); ctx.stroke();
          continue;
        }
        const kx = lx + Math.sin(ang) * L * 0.55, ky = top + Math.cos(ang) * L * 0.55;
        const fx2 = kx + Math.sin(ang * 0.45) * L * 0.45, fy2 = ky + Math.cos(ang * 0.45) * L * 0.45;
        ctx.beginPath(); ctx.moveTo(lx, top); ctx.lineTo(kx, ky); ctx.lineTo(fx2, fy2); ctx.stroke();
      }
      ctx.lineCap = 'butt';
    };
    if (c.type === 'wolf') {
      const col = c.state === 'charge' ? [0.16, 0.15, 0.18] : [0.23, 0.23, 0.27];
      legs(shade(col, 0.75), [-13, 11], -15, 3.4, 0);
      legs(col, [-7, 16], -15, 3.4, 1);
      ell(0, -20, 17.5, 8.6, col);
      ctx.fillStyle = rgb(shade(col, 1.5));
      ctx.beginPath(); ctx.ellipse(-2, -24.5, 13, 4.6, 0, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = rgb(col); ctx.lineWidth = 3.2;
      ctx.beginPath(); ctx.moveTo(-16, -23); ctx.quadraticCurveTo(-23, -26, -25, -31); ctx.stroke();
      ell(16.5, -25, 6.8, 5.6, col); // head
      ctx.fillStyle = rgb(col);
      ctx.beginPath(); ctx.moveTo(19, -27.5); ctx.lineTo(27.5, -24.5); ctx.lineTo(19.5, -21.5); ctx.closePath(); ctx.fill(); this.out(ctx); // snout
      ctx.fillStyle = rgb(shade(col, 0.8));
      ctx.beginPath(); ctx.moveTo(7.5, -28.5); ctx.lineTo(9.5, -34); ctx.lineTo(12, -28); ctx.closePath(); ctx.fill(); // far ear
      ctx.beginPath(); ctx.moveTo(12.5, -29); ctx.lineTo(15.5, -35); ctx.lineTo(17.5, -28.5); ctx.closePath(); ctx.fill(); // ear
      eye(18.5, -26, c.state === 'charge' ? '#ff2a18' : '#ffb62e', 1.7);
    } else if (c.type === 'boar') {
      const col = [0.36, 0.25, 0.16];
      legs(shade(col, 0.72), [-12, 10], -13, 3.8, 0);
      legs(col, [-6, 15], -13, 3.8, 1);
      ell(0, -18.5, 16.5, 10.5, col);
      // The curled tail, tight against the rump.
      ctx.strokeStyle = INK; ctx.lineWidth = 1.8;
      ctx.beginPath(); ctx.arc(-18, -25, 2.8, 0.6, 4.6); ctx.stroke();
      ctx.fillStyle = rgb(shade(col, 1.5));
      ctx.beginPath(); ctx.ellipse(-2, -23.5, 12.5, 4.8, 0, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = rgb(shade(col, 0.7)); ctx.lineWidth = 2.2; // bristle ridge
      ctx.beginPath();
      for (let i = 0; i <= 6; i++) {
        const bx = -13 + i * 4.2, by = -28 + Math.abs(i - 3) * 0.9;
        if (i === 0) ctx.moveTo(bx, by + 3); else ctx.lineTo(bx, by - 2.6), ctx.lineTo(bx + 2.1, by + 3);
      }
      ctx.stroke();
      ell(15.5, -16.5, 8.2, 7, col); // head, low
      ell(23.5, -14.5, 4.4, 3.8, shade(col, 0.8)); // snout disc
      ctx.strokeStyle = 'rgb(246,242,230)'; ctx.lineWidth = 2.4; // the tusks
      ctx.beginPath(); ctx.moveTo(20.5, -10.5); ctx.quadraticCurveTo(25.5, -12, 25, -18.5); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(17.5, -10); ctx.quadraticCurveTo(21.5, -11, 21, -16); ctx.stroke();
      ctx.fillStyle = rgb(col);
      ctx.beginPath(); ctx.moveTo(10, -22.5); ctx.lineTo(13.5, -27); ctx.lineTo(15.5, -21.5); ctx.closePath(); ctx.fill(); // ear
      eye(16.5, -18.5, '#ff5030', 1.6);
    } else if (c.type === 'hound') {
      const col = c.state === 'charge' ? [0.40, 0.19, 0.13] : [0.46, 0.27, 0.19];
      legs(shade(col, 0.75), [-12, 10], -14, 3.4, 0);
      legs(col, [-6, 15], -14, 3.4, 1);
      ell(0, -19, 16, 8, col);
      ctx.strokeStyle = rgb(col); ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(-15, -22); ctx.quadraticCurveTo(-22, -26, -21, -33); ctx.stroke(); // tail up
      ell(15.5, -24, 6.4, 5.4, col);
      ctx.fillStyle = rgb(col);
      ctx.beginPath(); ctx.moveTo(18, -26); ctx.lineTo(26, -23.5); ctx.lineTo(18.5, -20.5); ctx.closePath(); ctx.fill(); this.out(ctx);
      ctx.fillStyle = rgb(shade(col, 0.78)); // floppy ear
      ctx.beginPath(); ctx.ellipse(12.5, -25.5, 3.2, 5.4, 0.25, 0, Math.PI * 2); ctx.fill();
      eye(17.5, -25, '#ff6a2a', 1.6);
    } else if (c.type === 'lynx') {
      const col = [0.55, 0.45, 0.30];
      legs(shade(col, 0.78), [-12, 10], -15, 3.4, 0);
      legs(col, [-6, 15], -15, 3.4, 1);
      ell(0, -20, 15.5, 7.8, col);
      ctx.fillStyle = rgb(shade(col, 0.8));
      for (const [sx, sy] of [[-6, -21], [3, -18], [-11, -18.5]]) {
        ctx.beginPath(); ctx.arc(sx, sy, 1.7, 0, Math.PI * 2); ctx.fill();
      }
      ctx.strokeStyle = rgb(col); ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(-14.5, -22); ctx.lineTo(-19, -19); ctx.stroke(); // short tail
      ell(15, -25.5, 6.2, 5.6, col);
      ctx.strokeStyle = rgb(shade(col, 0.7)); ctx.lineWidth = 1.6; // ear tufts
      ctx.beginPath(); ctx.moveTo(11.5, -30); ctx.lineTo(10.5, -35); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(16.5, -30.5); ctx.lineTo(16.5, -35.5); ctx.stroke();
      ctx.fillStyle = rgb(col);
      ctx.beginPath(); ctx.moveTo(17.5, -27); ctx.lineTo(24, -24.5); ctx.lineTo(18, -22); ctx.closePath(); ctx.fill();
      eye(17, -26.5, '#c8f04a', 1.6);
    } else if (c.type === 'stalker') {
      const col = [0.52, 0.49, 0.43];
      ctx.strokeStyle = rgb(shade(col, 0.8)); ctx.lineWidth = 3.2; // the long legs
      [[-11, -15], [-5, -6], [7, 5], [13, 16]].forEach(([lx, fx], i) => {
        // Each long leg steps in turn while it stalks or creeps.
        const sk = Math.sin(gaitPh + i * Math.PI * 0.9) * 1.6 * gaitAmp;
        ctx.beginPath(); ctx.moveTo(lx, -30); ctx.lineTo(fx + sk, 0); ctx.stroke();
      });
      ell(0, -35, 14.5, 6.8, col);
      ctx.strokeStyle = rgb(col); ctx.lineWidth = 4.4; // long neck, head low
      ctx.beginPath(); ctx.moveTo(11, -37); ctx.quadraticCurveTo(19, -36, 23, -31); ctx.stroke();
      ell(24.5, -30, 5.2, 4.2, col);
      ctx.fillStyle = rgb(col);
      ctx.beginPath(); ctx.moveTo(20.5, -33.5); ctx.lineTo(19, -40); ctx.lineTo(23, -34.5); ctx.closePath(); ctx.fill(); // ear
      ctx.beginPath(); ctx.moveTo(25, -34); ctx.lineTo(25.5, -40.5); ctx.lineTo(28, -33.5); ctx.closePath(); ctx.fill();
      ctx.strokeStyle = rgb(shade(col, 0.85)); ctx.lineWidth = 2.6;
      ctx.beginPath(); ctx.moveTo(-13.5, -36); ctx.quadraticCurveTo(-19, -33, -20, -27); ctx.stroke(); // tail
      eye(26, -31, '#ff8a2a', 1.6);
    } else if (c.type === 'crab') {
      const col = [0.88, 0.34, 0.11];
      ctx.strokeStyle = rgb(shade(col, 0.75)); ctx.lineWidth = 2.6; // legs splayed
      for (const sg of [-1, 1]) for (let i = 0; i < 3; i++) {
        // A scuttling crab's feet patter alternately as it comes.
        const sk = Math.sin(gaitPh + (i + (sg > 0 ? 0.5 : 0)) * Math.PI) * 1.2 * gaitAmp;
        ctx.beginPath(); ctx.moveTo(sg * (6 + i * 4), -7); ctx.lineTo(sg * (13 + i * 4.5) + sk, 0); ctx.stroke();
      }
      ell(0, -11, 15.5, 9, col); // the wide shell
      ctx.fillStyle = rgb(shade(col, 1.25));
      ctx.beginPath(); ctx.ellipse(-3, -14.5, 9.5, 4.6, 0, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = 'rgba(255,150,50,0.85)'; ctx.lineWidth = 1.6; // ember cracks
      ctx.beginPath(); ctx.moveTo(-9, -9); ctx.lineTo(-3, -13); ctx.lineTo(3, -9.5); ctx.stroke();
      for (const sg of [-1, 1]) { // the big claws
        ctx.fillStyle = rgb(shade(col, 1.08));
        ctx.beginPath(); ctx.arc(sg * 19.5, -15, 6.2, 0, Math.PI * 2); ctx.fill(); this.out(ctx);
        ctx.fillStyle = rgb(shade(col, 0.7));
        ctx.beginPath(); ctx.moveTo(sg * 19.5, -20.5); ctx.lineTo(sg * 23.5, -15.5); ctx.lineTo(sg * 15.5, -15.5); ctx.closePath(); ctx.fill();
      }
      ctx.strokeStyle = rgb(shade(col, 0.8)); ctx.lineWidth = 1.8; // eye stalks
      ctx.beginPath(); ctx.moveTo(-3.5, -18); ctx.lineTo(-4.5, -23); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(3.5, -18); ctx.lineTo(4.5, -23); ctx.stroke();
      eye(-4.5, -24, '#ffd23e', 1.5); eye(4.5, -24, '#ffd23e', 1.5);
    } else if (c.type === 'scorpion') {
      const col = [0.60, 0.43, 0.21];
      ctx.strokeStyle = rgb(shade(col, 0.78)); ctx.lineWidth = 2.2;
      for (let i = 0; i < 3; i++) {
        // A creeping scorpion skitters: six feet, fast and small.
        const sk = Math.sin(gaitPh * 1.6 + i * Math.PI) * 1.3 * gaitAmp;
        ctx.beginPath(); ctx.moveTo(-6 + i * 6, -6); ctx.lineTo(-9 + i * 6 + sk, 0); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(-4 + i * 6, -6); ctx.lineTo(-1 + i * 6 - sk, 0); ctx.stroke();
      }
      ell(-8, -8.5, 7.5, 5, shade(col, 0.9));
      ell(0, -9, 8, 5.6, col);
      ell(8, -9.5, 7, 5.2, shade(col, 1.08));
      for (const sg of [0, 1]) { // claws at the front
        ctx.fillStyle = rgb(col);
        ctx.beginPath(); ctx.arc(16 + sg * 4.5, -11 - sg * 2, 4.6 - sg, 0, Math.PI * 2); ctx.fill(); this.out(ctx);
      }
      ctx.strokeStyle = rgb(shade(col, 0.92)); ctx.lineWidth = 3.6; // tail curled over
      ctx.beginPath(); ctx.moveTo(-14, -10); ctx.quadraticCurveTo(-21, -24, -9, -27); ctx.stroke();
      ctx.fillStyle = rgb([0.30, 0.20, 0.10]); // the sting
      ctx.beginPath(); ctx.moveTo(-9, -27); ctx.lineTo(-4.5, -31.5); ctx.lineTo(-5.5, -25.5); ctx.closePath(); ctx.fill();
      eye(11.5, -11.5, '#ffb62e', 1.3);
    } else if (c.type === 'viper') {
      const col = [0.30, 0.42, 0.22];
      ctx.strokeStyle = rgb(col); ctx.lineWidth = 6.4; ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(-19, -3.4);
      ctx.quadraticCurveTo(-10, -8.5, -2, -3.4);
      ctx.quadraticCurveTo(5, -8, 10, -4.6);
      ctx.stroke();
      ctx.lineCap = 'butt';
      ell(15.5, -8.5, 6.2, 4.4, shade(col, 1.1)); // raised head
      ctx.strokeStyle = 'rgb(224,49,49)'; ctx.lineWidth = 1.5; // tongue
      ctx.beginPath(); ctx.moveTo(21, -8); ctx.lineTo(25.5, -7); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(25.5, -7); ctx.lineTo(28, -8.6); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(25.5, -7); ctx.lineTo(28, -5.4); ctx.stroke();
      eye(16.5, -10, '#ffd23e', 1.4);
    } else if (c.type === 'toad') {
      const col = [0.32, 0.40, 0.24];
      ell(0, -9.5, 14.5, 9.5, col);
      ctx.fillStyle = rgb(shade(col, 1.18));
      ctx.beginPath(); ctx.ellipse(-2, -13.5, 9.5, 5, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = rgb(shade(col, 0.82));
      for (const [sx, sy] of [[-8, -11], [4, -8], [-3, -15.5]]) {
        ctx.beginPath(); ctx.arc(sx, sy, 1.6, 0, Math.PI * 2); ctx.fill();
      }
      ell(6.5, -18.5, 3.6, 3.4, shade(col, 1.1)); // eye bump
      eye(7, -19, '#ffd23e', 1.7);
      ctx.strokeStyle = rgb(shade(col, 0.7)); ctx.lineWidth = 1.6; // mouth
      ctx.beginPath(); ctx.arc(9, -10.5, 5.4, 0.5, 1.9); ctx.stroke();
    } else if (c.type === 'leech') {
      ctx.fillStyle = rgb([0.16, 0.14, 0.18]);
      ctx.beginPath(); ctx.ellipse(0, -4, 11, 4.4, 0, Math.PI, Math.PI * 2); ctx.fill();
      ctx.lineTo(11, 0); ctx.lineTo(-11, 0); ctx.closePath(); this.out(ctx);
      ctx.fillStyle = rgb([0.24, 0.20, 0.28]);
      ctx.beginPath(); ctx.ellipse(-3, -5.5, 5.5, 2.2, 0, 0, Math.PI * 2); ctx.fill();
    } else if (c.type === 'bat') {
      const flap = Math.sin(state.time * 14 + c.x * 2) * 5;
      const col = [0.24, 0.20, 0.30];
      ctx.fillStyle = rgb(col);
      for (const sg of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(sg * 2, -12);
        ctx.quadraticCurveTo(sg * 12, -20 - flap, sg * 20, -13 - flap);
        ctx.quadraticCurveTo(sg * 15, -9 - flap * 0.5, sg * 11, -12);
        ctx.quadraticCurveTo(sg * 7, -7, sg * 2, -8);
        ctx.closePath(); ctx.fill(); this.out(ctx);
      }
      ell(0, -10, 4.6, 6, col);
      ctx.fillStyle = rgb(col);
      for (const sg of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(sg * 2.6 - 1.4, -14.5); ctx.lineTo(sg * 2.6 + 1.4, -14.5); ctx.lineTo(sg * 2.6, -19);
        ctx.closePath(); ctx.fill();
      }
      eye(1.8, -11.5, '#ff5030', 1.3);
    } else if (c.type === 'wraith') {
      // A tall shape of ash: no legs — it hangs above the rim on a
      // slow hover, its robe torn into points, its face a pale mask
      // with two cold eyes. It drifts; it does not stride.
      const col = [0.78, 0.76, 0.72];
      const hover = Math.sin(state.time * 2.2 + c.x * 1.7) * 1.6;
      ctx.fillStyle = rgb(shade(col, 0.55));
      ctx.beginPath();
      ctx.moveTo(-9, -34 + hover);
      ctx.lineTo(9, -34 + hover);
      ctx.lineTo(12, -6 + hover);
      ctx.lineTo(6, -11 + hover); ctx.lineTo(2, -4 + hover);
      ctx.lineTo(-3, -10 + hover); ctx.lineTo(-7, -5 + hover); ctx.lineTo(-11, -9 + hover);
      ctx.closePath(); ctx.fill(); this.out(ctx);
      ctx.fillStyle = rgb(shade(col, 0.8)); // the trailing sleeves
      ctx.beginPath(); ctx.moveTo(-8, -30 + hover); ctx.lineTo(-15, -16 + hover); ctx.lineTo(-10, -15 + hover); ctx.lineTo(-5, -26 + hover); ctx.closePath(); ctx.fill();
      ctx.beginPath(); ctx.moveTo(8, -30 + hover); ctx.lineTo(16, -18 + hover); ctx.lineTo(11, -16 + hover); ctx.lineTo(5, -26 + hover); ctx.closePath(); ctx.fill();
      ell(0, -40 + hover, 7.5, 8.5, shade(col, 1.12)); // the pale mask
      eye(-2.6, -41 + hover, '#bff0ff', 1.5); eye(2.6, -41 + hover, '#bff0ff', 1.5);
    } else {
      // hawk: wings spread in a shallow V, circling above the rim.
      // Diving, the beat goes fast and deep and the wings tuck lower.
      const flap = c.state === 'dive'
        ? Math.sin(state.time * 15 + c.x) * 6 - 2
        : Math.sin(state.time * 6 + c.x) * 4;
      const col = [0.16, 0.14, 0.20];
      ctx.fillStyle = rgb(col);
      for (const sg of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(sg * 3, -13);
        ctx.lineTo(sg * 32, -22 - flap);
        ctx.lineTo(sg * 28, -12.5);
        ctx.lineTo(sg * 10, -9.5);
        ctx.lineTo(sg * 3, -8.5);
        ctx.closePath(); ctx.fill(); this.out(ctx);
      }
      ell(0, -11.5, 5, 7.5, col); // body, head up
      ctx.fillStyle = rgb([0.92, 0.90, 0.84]);
      ctx.beginPath(); ctx.arc(0.8, -17.5, 3.1, 0, Math.PI * 2); ctx.fill(); // pale head
      ctx.fillStyle = 'rgb(255,178,46)'; // beak
      ctx.beginPath(); ctx.moveTo(3.4, -18); ctx.lineTo(7.6, -16.4); ctx.lineTo(3.2, -15.2); ctx.closePath(); ctx.fill();
      ctx.fillStyle = rgb(col); // tail fan
      ctx.beginPath(); ctx.moveTo(-3.4, -5.5); ctx.lineTo(3.4, -5.5); ctx.lineTo(5.5, 0.5); ctx.lineTo(-5.5, 0.5); ctx.closePath(); ctx.fill();
      eye(1.8, -17.8, '#ff2a18', 1.4);
    }
  }

  // ---- the castaway, one big profile figure -------------------------------
  playerFigure(state) {
    const p = state.player;
    // Facing: the castaway's world heading against the rim's tangent.
    const th = Math.atan2(p.x, p.z);
    const dot = Math.sin(p.angle) * Math.cos(th) - Math.cos(p.angle) * Math.sin(th);
    const flip = dot >= 0 ? 1 : -1;
    const bob = p.moving ? Math.abs(Math.sin(state.time * 11)) * 2.2 : 0;
    // The walk cycle, on the bob's own clock: the stride phase s
    // swings the two legs against each other, trails the lantern arm
    // a step behind the stride and flutters the cloak's hem. At rest
    // s is 0 and the figure stands in its old pose — but it breathes:
    // a slow rise of everything above the legs, under a pixel, from
    // state.time alone like every other flicker in this renderer.
    const s = p.moving ? Math.sin(state.time * 11) : 0;
    const breath = p.moving ? 0 : (Math.sin(state.time * 1.9) * 0.5 + 0.5) * 0.9;
    const sway = -s * 2.2, swayY = Math.abs(s) * 0.8;
    const fl = p.moving ? Math.sin(state.time * 11 - 0.7) * 1.6 : 0;
    const tonight = NIGHTS[Math.min(state.day, 12) - 1];
    const lm = state.phase === 'night' && tonight && tonight.eclipse ? ECLIPSE.lightMult : 1;
    this.place(p.x, p.z, (ctx) => {
      ctx.fillStyle = 'rgba(4,6,14,0.32)';
      ctx.beginPath(); ctx.ellipse(0, -1, 17, 3.6, 0, 0, Math.PI * 2); ctx.fill();
      ctx.save();
      ctx.translate(0, -bob);
      // Legs: at rest the old mid-stride stance; walking, the stride
      // phase steps them — knee and foot travel with s, against each
      // other, so the run reads as steps and not a glide.
      ctx.strokeStyle = 'rgb(38,38,50)'; ctx.lineWidth = 6.4; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(-1, -44); ctx.lineTo(-9 + 4.5 * s, -22); ctx.lineTo(-11 + 8 * s, -1); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(1, -44); ctx.lineTo(8 - 4.5 * s, -24); ctx.lineTo(13 - 8 * s, -2); ctx.stroke();
      ctx.lineCap = 'butt';
      // Boots: a dark tick at each foot's end, so the stride lands.
      ctx.fillStyle = 'rgba(6,9,18,0.85)';
      ctx.fillRect(-15 + 8 * s, -3.4, 8.4, 3.2);
      ctx.fillRect(9 - 8 * s, -4.4, 8.4, 3.2);
      ctx.save();
      ctx.translate(0, -breath); // everything above the legs breathes
      if (p.hidepack) { // the hide pack, behind the back
        ctx.fillStyle = rgb([0.45, 0.32, 0.20]);
        ctx.fillRect(-19, -74, 10, 19); this.out(ctx);
      }
      // The ember cloak: our one warm accent, bold against the dark.
      // Its hem flutters a step behind the stride (fl), while the
      // shoulders and belt hold still.
      ctx.fillStyle = 'rgb(232,100,30)';
      ctx.beginPath();
      ctx.moveTo(-10.5 + fl, -42); ctx.lineTo(10.5 + fl * 0.6, -42); ctx.lineTo(8, -79); ctx.lineTo(-7.5, -79);
      ctx.closePath(); ctx.fill(); this.out(ctx);
      ctx.fillStyle = 'rgba(120,40,8,0.55)';
      ctx.beginPath();
      ctx.moveTo(2 + fl * 0.85, -42); ctx.lineTo(10.5 + fl * 0.6, -42); ctx.lineTo(8, -79); ctx.lineTo(2.5, -79);
      ctx.closePath(); ctx.fill();
      ctx.fillStyle = 'rgb(246,198,92)'; // belt
      ctx.fillRect(-10.5, -47.5, 21, 3.6);
      // Spear arm, forward and jointed: an upper arm off the
      // shoulder, a forearm off the elbow, the long shaft and tip.
      ctx.strokeStyle = 'rgb(196,80,24)'; ctx.lineWidth = 5.4; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(6, -70); ctx.lineTo(12.5, -63); ctx.stroke();
      ctx.lineWidth = 4.4;
      ctx.beginPath(); ctx.moveTo(12.5, -63); ctx.lineTo(18.5, -55.5); ctx.stroke();
      ctx.lineCap = 'butt';
      if (p.spear || p.emberspear || p.dagger) {
        const long = !(p.dagger && !p.spear && !p.emberspear);
        ctx.strokeStyle = 'rgb(112,76,40)'; ctx.lineWidth = 3.2;
        ctx.beginPath(); ctx.moveTo(9, -44); ctx.lineTo(long ? 33 : 26, long ? -90 : -74); ctx.stroke();
        ctx.fillStyle = p.emberspear ? 'rgb(255,120,30)' : 'rgb(205,208,214)';
        const tx = long ? 33 : 26, ty = long ? -90 : -74;
        ctx.beginPath(); ctx.moveTo(tx - 3.4, ty + 6); ctx.lineTo(tx + 3.4, ty + 6); ctx.lineTo(tx + (long ? 3.4 : 2.4), ty - 7); ctx.closePath(); ctx.fill();
      }
      // Hands: one at the arm's end, and — with a spear carried — a
      // second closed on the shaft ahead of it.
      ctx.fillStyle = 'rgb(232,186,140)';
      ctx.beginPath(); ctx.arc(18.5, -55.5, 2.7, 0, Math.PI * 2); ctx.fill();
      if (p.spear || p.emberspear) {
        ctx.beginPath(); ctx.arc(17, -59.5, 2.5, 0, Math.PI * 2); ctx.fill();
      }
      // Lantern arm, back: the cage and its warm heart. The arm
      // trails the stride (sway), so the light swings as he walks.
      ctx.strokeStyle = 'rgb(196,80,24)'; ctx.lineWidth = 5;
      ctx.beginPath(); ctx.moveTo(-7, -68); ctx.lineTo(-16 + sway, -54 + swayY); ctx.stroke();
      if (p.lantern) {
        ctx.fillStyle = 'rgb(38,32,26)';
        ctx.fillRect(-21.5 + sway, -53 + swayY, 9.5, 12); this.out(ctx);
        ctx.fillStyle = 'rgb(255,198,84)';
        ctx.fillRect(-19.3 + sway, -50.4 + swayY, 5.1, 6.8);
      }
      if (p.torch) this.flamePx(ctx, -17 + sway, -56 + swayY, 13 * (2 - lm) / 1.5, 1 + Math.sin(state.time * 9.1) * 0.15);
      // Head in its hood, face in profile shadow.
      ctx.fillStyle = 'rgb(34,36,48)';
      ctx.beginPath(); ctx.arc(0.5, -86, 10, 0, Math.PI * 2); ctx.fill(); this.out(ctx);
      ctx.beginPath(); ctx.moveTo(-6, -93); ctx.lineTo(2, -101); ctx.lineTo(6.5, -92); ctx.closePath(); ctx.fill(); // hood point
      // The face: one clean cream disc on the facing side of the hood
      // and ONE dark eye under the brim's shadow — a single bold read
      // at dossier distance, where the old layered arcs went muddy.
      ctx.fillStyle = 'rgb(255,238,194)';
      ctx.beginPath(); ctx.arc(4.4, -84.6, 5.4, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = 'rgb(34,36,48)';
      ctx.beginPath(); ctx.arc(3.1, -88.6, 4.6, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = 'rgb(20,16,24)';
      ctx.beginPath(); ctx.arc(6.6, -85.2, 1.55, 0, Math.PI * 2); ctx.fill();
      // Scarf tail, ember red, behind the neck.
      ctx.fillStyle = 'rgb(178,44,28)';
      ctx.beginPath(); ctx.moveTo(-8, -78); ctx.lineTo(-15.5, -70); ctx.lineTo(-7.5, -68.5); ctx.closePath(); ctx.fill();
      ctx.restore(); // the breathing lift
      ctx.restore();
    }, { flip, scale: 1.8 });
  }

  // A pace sign: a stake, a navy board with a gold edge, and the number
  // of paces home burned into it.
  signFigure(x, z, paces) {
    this.place(x, z, (ctx) => {
      ctx.fillStyle = 'rgba(4,6,14,0.30)';
      ctx.beginPath(); ctx.ellipse(0, -1, 8, 2.4, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = 'rgb(74,56,38)';
      ctx.fillRect(-1.6, -17, 3.2, 17); this.out(ctx);
      ctx.fillStyle = 'rgb(16,22,40)';
      ctx.fillRect(-11, -30, 22, 14);
      ctx.strokeStyle = 'rgba(245,185,33,0.85)'; ctx.lineWidth = 1.2;
      ctx.strokeRect(-11, -30, 22, 14);
      ctx.fillStyle = 'rgb(245,197,66)';
      ctx.font = '900 9.5px system-ui, sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(String(paces), 0, -22.8);
    }, { tilt: false, scale: 1.2 });
  }

  // ---- the night lords: giant silhouettes over the camp --------------------
  lordFigure(state) {
    const L = state.lord;
    const thL = Math.atan2(L.x, L.z);
    const thC = Math.atan2(state.fire.x, state.fire.z);
    const flip = wrapAngle(thC - thL) >= 0 ? 1 : -1; // face the camp
    // The stride, keyed to the sim's own lord logic: a lord walks
    // while it is still closing on its target — the decoy or the
    // fire for the Pilgrim, the fire for the Shepherd (unless the
    // salt circle already holds him), the beacon for the King — and
    // stands once it arrives to stamp or to hold. The Mother never
    // arrives: she orbits the fire all night. The phase is
    // state.time, so a frozen frame freezes the stride mid-step.
    let walking = false;
    if (L.type === 'pilgrim') {
      const t = state.decoy && state.decoy.fuel > 0 ? state.decoy : state.fire;
      walking = Math.hypot(L.x - t.x, L.z - t.z) > 4;
    } else if (L.type === 'shepherd') {
      const d = Math.hypot(L.x - state.fire.x, L.z - state.fire.z);
      walking = d > 2.5 && !(state.saltCircle && d < 11.5);
    } else if (L.type === 'king') {
      walking = Math.hypot(L.x - state.beacon.x, L.z - state.beacon.z) > 3;
    } else walking = true; // the mother orbits
    this.lordGait = walking ? Math.sin(state.time * 2.6 + L.x) : 0;
    this.place(L.x, L.z, (ctx) => {
      ctx.fillStyle = 'rgba(4,6,14,0.34)';
      ctx.beginPath(); ctx.ellipse(0, -1, 30, 5, 0, 0, Math.PI * 2); ctx.fill();
      // Gold rim-light: the lord's own silhouette, flooded gold and
      // slipped a few px toward the fire, so a thin gold edge traces the
      // figure where the camp light catches it.
      const sil = this.lordSilhouette(state, L.type);
      if (sil) ctx.drawImage(sil, -190 + 4.6, -338 - 2.8);
      if (L.type === 'pilgrim') this.pilgrim(ctx, state);
      else if (L.type === 'shepherd') this.shepherd(ctx, state);
      else if (L.type === 'mother') this.mother(ctx, state);
      else this.king(ctx, state);
    }, { flip, scale: 1.42 });
  }

  // The lord glyph redrawn on a scratch canvas and flooded gold: the
  // underlay that becomes its rim-light. Same state in, same pose out.
  lordSilhouette(state, type) {
    if (!this.lordCv) {
      this.lordCv = document.createElement('canvas');
      this.lordCv.width = 380; this.lordCv.height = 340;
    }
    const c = this.lordCv, g = c.getContext('2d');
    g.clearRect(0, 0, 380, 340);
    g.save();
    g.translate(190, 338);
    if (type === 'pilgrim') this.pilgrim(g, state);
    else if (type === 'shepherd') this.shepherd(g, state);
    else if (type === 'mother') this.mother(g, state);
    else this.king(g, state);
    g.restore();
    g.globalCompositeOperation = 'source-in';
    const grad = g.createLinearGradient(0, 60, 0, 340);
    grad.addColorStop(0, 'rgba(238,198,96,0.95)');
    grad.addColorStop(1, 'rgba(170,128,44,0.90)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 380, 340);
    g.globalCompositeOperation = 'source-over';
    return c;
  }

  // The Long Pilgrim: stilts to the sky, a long neck, a bone mask with
  // a beak, and the lantern it carries into the dark. ~243 px tall.
  // The body is a near-black silhouette, like the Stride's — the mask
  // is the one pale thing it owns, hanging at the neck's end; the camp
  // light finds the figure only through the gold rim the silhouette
  // underlay lays along its fire-facing edge.
  pilgrim(ctx, state) {
    // Stilt legs: at rest the standing stride — one foot ahead
    // toward the camp, one trailing — and walking (lordGait ≠ 0)
    // the feet trade places around it, the stride that carries the
    // Pilgrim over the fire ring. The hips meet under the body and
    // the crossbars are strung between the stilts wherever they are.
    const s = this.lordGait || 0;
    const fx = 46 + s * 11, bx = -40 - s * 11;
    ctx.strokeStyle = 'rgb(19,19,27)'; ctx.lineWidth = 5.4;
    ctx.beginPath(); ctx.moveTo(fx, 0); ctx.lineTo(2, -138); ctx.stroke(); // front leg
    ctx.beginPath(); ctx.moveTo(bx, 0); ctx.lineTo(-2, -138); ctx.stroke(); // back leg
    ctx.lineWidth = 3.4; // crossbars strung between the stilts
    for (const y of [-72, -110]) {
      const t = -y / 138;
      ctx.beginPath();
      ctx.moveTo(bx + (-2 - bx) * t, y);
      ctx.lineTo(fx + (2 - fx) * t, y);
      ctx.stroke();
    }
    // The body: a long near-black oval on the hips, shoulders at
    // −196 — a silhouette, not a cloak, and not a ball: it hangs
    // between the stilts like a carried weight.
    ctx.fillStyle = 'rgb(13,13,20)';
    ctx.beginPath();
    ctx.moveTo(0, -196);
    ctx.bezierCurveTo(16, -194, 23, -176, 22, -158);
    ctx.bezierCurveTo(21, -146, 10, -137, 0, -136);
    ctx.bezierCurveTo(-10, -137, -21, -146, -22, -158);
    ctx.bezierCurveTo(-23, -176, -16, -194, 0, -196);
    ctx.fill(); this.out(ctx);
    // Feather seams down the body's length: three faint arcs, the
    // only surface the dark body admits to having.
    ctx.strokeStyle = 'rgba(240,200,90,0.13)'; ctx.lineWidth = 1.6;
    for (const sy of [-180, -166, -152]) {
      ctx.beginPath(); ctx.ellipse(0, sy, 17, 6, 0, 0.5, Math.PI - 0.5); ctx.stroke();
    }
    // The long neck: it rises out of the shoulders and leans toward
    // the camp, and the mask hangs at its end. Walking, the neck and
    // mask sway a little with the stride (s), lagging the feet.
    const nx = s * 2.4;
    ctx.strokeStyle = 'rgb(13,13,20)'; ctx.lineWidth = 10.5; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(1, -189); ctx.quadraticCurveTo(8 + s * 1.8, -211, 16 + nx, -224); ctx.stroke();
    ctx.lineCap = 'butt';
    // The bone mask and its long beak, tipped down toward the camp.
    ctx.fillStyle = 'rgb(240,234,218)';
    ctx.beginPath(); ctx.arc(19 + nx, -231, 12.5, 0, Math.PI * 2); ctx.fill(); this.out(ctx);
    ctx.fillStyle = 'rgb(207,199,178)';
    ctx.beginPath(); ctx.moveTo(25 + nx, -238); ctx.lineTo(52 + nx, -214); ctx.lineTo(23 + nx, -222); ctx.closePath(); ctx.fill(); this.out(ctx);
    ctx.fillStyle = 'rgb(16,14,20)';
    ctx.beginPath(); ctx.arc(22 + nx, -233, 2.2, 0, Math.PI * 2); ctx.fill();
    // The lantern arm, out of the body's side, and its warm heart.
    ctx.strokeStyle = 'rgb(24,24,32)'; ctx.lineWidth = 4.4;
    ctx.beginPath(); ctx.moveTo(-15, -168); ctx.lineTo(-33, -150); ctx.stroke();
    ctx.fillStyle = 'rgb(30,27,24)';
    ctx.fillRect(-40, -150, 12, 15); this.out(ctx);
    ctx.fillStyle = 'rgb(255,198,84)';
    ctx.fillRect(-37.4, -147, 6.8, 9);
  }

  // The Pale Shepherd: a tall dark robe, the hood carried on a short
  // neck, the crook, a lantern. Like the Pilgrim, a near-black
  // silhouette with one pale face.
  shepherd(ctx, state) {
    // A robe has no legs to step with: walking, the whole figure
    // rocks a little on the stride phase; at rest it stands exact.
    ctx.save();
    ctx.translate((this.lordGait || 0) * 0.8, 0);
    ctx.fillStyle = 'rgb(15,15,22)'; // robe
    ctx.beginPath();
    ctx.moveTo(-33, 0); ctx.lineTo(33, 0); ctx.lineTo(11, -148); ctx.lineTo(-12, -152);
    ctx.closePath(); ctx.fill(); this.out(ctx);
    // Robe folds: two faint falls of cloth down the robe's front.
    ctx.strokeStyle = 'rgba(240,200,90,0.10)'; ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.moveTo(-6, -140); ctx.quadraticCurveTo(-8, -70, -5, -8); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(7, -140); ctx.quadraticCurveTo(9, -70, 6, -8); ctx.stroke();
    ctx.fillStyle = 'rgba(240,200,90,0.65)';
    ctx.fillRect(-33, -4.4, 66, 4.4); // hem trim
    ctx.fillStyle = 'rgb(15,15,22)'; // the neck the hood rides on
    ctx.fillRect(-4.5, -164, 9, 16);
    ctx.fillStyle = 'rgb(11,11,17)'; // hood
    ctx.beginPath(); ctx.arc(0, -166, 16.5, 0, Math.PI * 2); ctx.fill(); this.out(ctx);
    ctx.fillStyle = 'rgb(232,226,210)'; // pale face
    ctx.beginPath(); ctx.arc(1.5, -164, 9.4, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = 'rgb(14,12,18)';
    ctx.beginPath(); ctx.arc(4.4, -165.5, 1.7, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(4.4, -159.5, 1.7, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgb(112,84,44)'; ctx.lineWidth = 4; // crook staff
    ctx.beginPath(); ctx.moveTo(25, -30); ctx.lineTo(31, -188); ctx.stroke();
    ctx.beginPath(); ctx.arc(24.5, -188, 7.5, Math.PI * 0.9, Math.PI * 2.05); ctx.stroke(); // hook
    ctx.fillStyle = 'rgb(30,27,24)'; // lantern on the staff
    ctx.fillRect(25.5, -128, 11, 13.5); this.out(ctx);
    ctx.fillStyle = 'rgb(255,198,84)';
    ctx.fillRect(28.1, -125.4, 5.8, 8.2);
    ctx.restore();
  }

  // The Ashmother: wide dark wings over a round body, the head on a
  // short neck, antennae, eye spots — a near-black silhouette like
  // the other lords, the burning eye spots its one lit feature.
  mother(ctx, state) {
    const flap = Math.sin(state.time * 2.2) * 0.07;
    for (const sg of [-1, 1]) {
      ctx.save();
      ctx.translate(sg * 16, -104);
      ctx.rotate(sg * (0.42 + flap));
      ctx.fillStyle = 'rgb(25,23,32)';
      ctx.beginPath(); ctx.ellipse(sg * 44, 0, 62, 29, 0, 0, Math.PI * 2); ctx.fill(); this.out(ctx);
      ctx.fillStyle = 'rgba(160,150,170,0.16)';
      ctx.beginPath(); ctx.ellipse(sg * 40, -5, 40, 17, 0, 0, Math.PI * 2); ctx.fill();
      // Wing veins: two pale ribs off the body's edge.
      ctx.strokeStyle = 'rgba(216,200,230,0.20)'; ctx.lineWidth = 1.4;
      ctx.beginPath(); ctx.moveTo(sg * 6, -8); ctx.lineTo(sg * 62, -16); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(sg * 6, 2); ctx.lineTo(sg * 58, 8); ctx.stroke();
      ctx.fillStyle = 'rgb(255,120,30)'; // eye spot
      ctx.beginPath(); ctx.arc(sg * 52, -3, 8.4, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = 'rgb(30,16,8)';
      ctx.beginPath(); ctx.arc(sg * 52, -3, 3.4, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    }
    ctx.fillStyle = 'rgb(17,15,23)'; // the neck between body and head
    ctx.fillRect(-5.5, -120, 11, 22);
    ctx.fillStyle = 'rgb(17,15,23)'; // round body
    ctx.beginPath(); ctx.arc(0, -72, 28, 0, Math.PI * 2); ctx.fill(); this.out(ctx);
    ctx.fillStyle = 'rgb(21,19,27)';
    ctx.beginPath(); ctx.arc(0, -116, 13.5, 0, Math.PI * 2); ctx.fill(); this.out(ctx); // head
    ctx.strokeStyle = 'rgb(14,13,19)'; ctx.lineWidth = 2.4; // antennae
    ctx.beginPath(); ctx.moveTo(-5, -126); ctx.quadraticCurveTo(-14, -142, -22, -146); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(5, -126); ctx.quadraticCurveTo(14, -142, 22, -146); ctx.stroke();
    ctx.strokeStyle = 'rgb(14,13,20)'; ctx.lineWidth = 3.4; // legs
    for (const lx of [-15, -5, 6, 15]) {
      // Her legs trail and sway under her, on the wings' own beat.
      const tr = Math.sin(state.time * 2.2 + lx * 0.8) * 1.3;
      ctx.beginPath(); ctx.moveTo(lx, -48); ctx.lineTo(lx * 1.35 + tr, 0); ctx.stroke();
    }
    eye2(ctx, 4.4, -118, '#ffb62e');
  }

  // The Hollow King: a black robe, a pale face, a crown of gold.
  king(ctx, state) {
    // Like the Shepherd's, the King's robe rocks on the stride
    // phase while he walks the rim toward the beacon.
    ctx.save();
    ctx.translate((this.lordGait || 0) * 0.8, 0);
    ctx.fillStyle = 'rgb(15,15,23)'; // robe
    ctx.beginPath();
    ctx.moveTo(-31, 0); ctx.lineTo(31, 0); ctx.lineTo(16, -156); ctx.lineTo(-16, -156);
    ctx.closePath(); ctx.fill();
    ctx.strokeStyle = 'rgba(240,200,90,0.55)'; ctx.lineWidth = 2; ctx.stroke();
    // Robe folds, as the Shepherd's: two faint falls of cloth.
    ctx.strokeStyle = 'rgba(240,200,90,0.10)'; ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.moveTo(-7, -148); ctx.quadraticCurveTo(-9, -76, -6, -8); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(8, -148); ctx.quadraticCurveTo(10, -76, 7, -8); ctx.stroke();
    ctx.fillStyle = 'rgb(26,24,31)'; // the neck the face rides on
    ctx.fillRect(-4.5, -174, 9, 20);
    ctx.fillStyle = 'rgb(233,228,216)'; // pale face
    ctx.beginPath(); ctx.arc(0, -172, 12, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = 'rgb(5,5,8)'; // hollow eyes
    ctx.beginPath(); ctx.arc(-4.2, -173.5, 2.1, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(4.6, -173.5, 2.1, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = 'rgb(246,198,60)'; // crown of spikes
    for (let i = 0; i < 5; i++) {
      const cx = -13.2 + i * 6.6, h = i === 2 ? 21 : 15;
      ctx.beginPath();
      ctx.moveTo(cx - 3, -182); ctx.lineTo(cx + 3, -182); ctx.lineTo(cx, -182 - h);
      ctx.closePath(); ctx.fill();
    }
    ctx.fillRect(-14.5, -185.5, 29, 4.4);
    ctx.strokeStyle = 'rgb(140,112,52)'; ctx.lineWidth = 3.6; // sceptre
    ctx.beginPath(); ctx.moveTo(27, -52); ctx.lineTo(35, -146); ctx.stroke();
    ctx.fillStyle = 'rgb(246,198,60)';
    ctx.beginPath(); ctx.arc(35.8, -152, 6.4, 0, Math.PI * 2); ctx.fill(); this.out(ctx);
    ctx.restore();
  }

  // ---- the rescue ship, in profile on the horizon ---------------------------
  shipFigure(state) {
    const t = Math.min(1, (state.time - (state.rescueAt || state.time)) / 1 + 0.55);
    const sx = 44 - t * 28, sz = 36 - t * 8;
    const bob = Math.sin(state.time * 1.4) * 2.4;
    this.place(sx, sz, (ctx) => {
      ctx.strokeStyle = 'rgba(220,235,250,0.35)'; ctx.lineWidth = 2; // wake
      ctx.beginPath(); ctx.moveTo(38, -3); ctx.lineTo(74, -8); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(38, -6); ctx.lineTo(70, -15); ctx.stroke();
      ctx.fillStyle = 'rgb(56,36,20)'; // hull
      ctx.beginPath();
      ctx.moveTo(-46, -12); ctx.lineTo(46, -12); ctx.lineTo(34, 1); ctx.lineTo(-36, 1);
      ctx.closePath(); ctx.fill(); this.out(ctx);
      ctx.fillStyle = 'rgb(74,48,26)';
      ctx.fillRect(-40, -15.5, 80, 4);
      ctx.fillStyle = 'rgb(40,26,14)'; // mast
      ctx.fillRect(-1.8, -62, 3.6, 48);
      ctx.fillStyle = 'rgb(243,238,226)'; // sail
      ctx.beginPath(); ctx.moveTo(3.4, -60); ctx.lineTo(3.4, -18); ctx.lineTo(30, -18); ctx.closePath(); ctx.fill(); this.out(ctx);
      ctx.fillStyle = 'rgb(214,206,188)';
      ctx.beginPath(); ctx.moveTo(-3.4, -56); ctx.lineTo(-3.4, -20); ctx.lineTo(-22, -20); ctx.closePath(); ctx.fill();
      ctx.fillStyle = 'rgb(224,44,36)'; // flag
      ctx.beginPath(); ctx.moveTo(1.8, -62); ctx.lineTo(13, -59); ctx.lineTo(1.8, -55.5); ctx.closePath(); ctx.fill();
      ctx.fillStyle = 'rgb(255,198,84)'; // stern lantern
      ctx.beginPath(); ctx.arc(-41, -17, 3.2, 0, Math.PI * 2); ctx.fill();
    }, { tilt: false });
    void bob;
  }
}

// A single glowing eye with its halo, for the lords' smaller faces.
function eye2(ctx, x, y, col) {
  ctx.fillStyle = col;
  ctx.globalAlpha = 0.25;
  ctx.beginPath(); ctx.arc(x, y, 3.6, 0, Math.PI * 2); ctx.fill();
  ctx.globalAlpha = 1;
  ctx.beginPath(); ctx.arc(x, y, 1.8, 0, Math.PI * 2); ctx.fill();
}
