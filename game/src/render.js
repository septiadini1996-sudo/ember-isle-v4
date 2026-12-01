// Renderer for EMBER ISLE v4: hand-written flat 2D canvas, no library, no
// WebGL. The island is drawn straight down from above — ground tinted by its
// eight zones, trees and rocks and camp works as flat shapes with clean
// silhouettes and one flat shade apiece, the castaway and every creature as
// flat figures with readable shapes, the night lords as large flat
// silhouettes, and the night front as a wall of dark that swallows the west
// of the island with holes of light punched around every lit fire and the
// beacon. Terrain is painted once into an offscreen canvas from the seeded
// world; everything alive is redrawn every frame from the live simulation
// state, and every flicker and flap is a function of state.time alone, so a
// frozen dossier frame renders the same bytes every time.
import { WORLD, PALETTE, NIGHTS, ECLIPSE } from './config.js';
import { zoneAt } from './world.js';
import { lightSources } from './sim.js';
import { mulberry32 } from './random.js';

// Ground tint per zone: the island reads as eight countries at a glance.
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

// [r,g,b] floats (the config palette's shape) to a CSS colour.
function rgb(c, a = 1) {
  const r = Math.round(c[0] * 255), g = Math.round(c[1] * 255), b = Math.round(c[2] * 255);
  return a === 1 ? `rgb(${r},${g},${b})` : `rgba(${r},${g},${b},${a})`;
}
// One flat shade darker or lighter, for the two-tone flat look.
function shade(c, f) {
  return [Math.min(1, Math.max(0, c[0] * f)), Math.min(1, Math.max(0, c[1] * f)), Math.min(1, Math.max(0, c[2] * f))];
}

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D unavailable');
    this.ctx = ctx;
    this.staticCanvas = null;
    this.darkCanvas = null;
    this.view = null;
  }

  // Paint the island once: water in three flat depth bands, then the land
  // cell by cell — zone tint, sand at the shore, rock on the high ground,
  // ember rock in the crater heart, with the same per-cell shade variation
  // the world has always had so the ground reads as facets, not a slab.
  buildStatic(world) {
    const EXT = 150; // metres: the painted square spans -150..150
    const PX = 3; // pixels per metre on the offscreen painting
    const cv = document.createElement('canvas');
    cv.width = EXT * 2 * PX;
    cv.height = EXT * 2 * PX;
    const g = cv.getContext('2d');
    const toPx = (m) => (m + EXT) * PX;
    // Water first, the whole square: three flat bands by depth.
    g.fillStyle = rgb(shade(PALETTE.water, 0.55));
    g.fillRect(0, 0, cv.width, cv.height);
    // Land and shallows, cell by cell at 1.5 m.
    const CELL = 1.5;
    for (let x = -EXT; x < EXT; x += CELL) {
      for (let z = -EXT; z < EXT; z += CELL) {
        const cx = x + CELL / 2, cz = z + CELL / 2;
        const r = Math.hypot(cx, cz);
        const y = world.heightAt(cx, cz);
        let col;
        if (r >= WORLD.shore) {
          // Seabed: two shallower bands inside the deep.
          const depth = -y;
          col = depth < 1.2 ? shade(PALETTE.water, 1.25) : depth < 3 ? PALETTE.water : shade(PALETTE.water, 0.8);
        } else {
          col = ZONE_TINTS[zoneAt(cx, cz).id] || PALETTE.grass;
          if (r > WORLD.shore - 3 || y < 0.9) col = PALETTE.sand;
          else if (y > 3.4) col = r < 14 ? PALETTE.emberRock : PALETTE.rock;
          const ix = Math.round(x / CELL), iz = Math.round(z / CELL);
          const v = 0.92 + ((ix * 7 + iz * 13) % 5 + 5) % 5 * 0.02;
          col = shade(col, v);
        }
        g.fillStyle = rgb(col);
        g.fillRect(toPx(x), toPx(z), CELL * PX + 1, CELL * PX + 1);
      }
    }
    // The beacon ground: a ring of dark stones at the camp heart, static
    // because the beacon ground never moves.
    g.fillStyle = rgb(PALETTE.rock);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const sx = Math.cos(a) * 2.2, sz = 24 + Math.sin(a) * 2.2;
      g.beginPath();
      g.arc(toPx(sx), toPx(sz), 0.38 * PX, 0, Math.PI * 2);
      g.fill();
    }
    this.staticCanvas = cv;
    this.staticExtent = EXT;
    this.staticPx = PX;
  }

  // The camera: straight down. A staged shot's eye/target pair becomes a
  // centre (the target) and a scale (from the eye's distance, matching the
  // framing the shot was composed for); in play the camera follows the
  // castaway by translation only, slid a few metres by the mouse pan.
  viewFor(state, cam) {
    const W = this.canvas.width, H = this.canvas.height;
    let cx, cz, dist;
    if (cam.eye && cam.target) {
      cx = cam.target[0];
      cz = cam.target[2];
      dist = Math.hypot(cam.eye[0] - cam.target[0], cam.eye[1] - cam.target[1], cam.eye[2] - cam.target[2]);
    } else {
      const p = state.player;
      cx = p.x + (cam.panX ?? 0);
      cz = p.z + (cam.panZ ?? 0) - 1.2;
      dist = Math.hypot((cam.height ?? 11) - 0.8, (cam.dist ?? 13.5) + 2.5);
    }
    return { cx, cz, scale: H / (dist * 2.05), W, H };
  }

  // Project a world point to CSS pixels in the play area, or null when it
  // falls well outside the frame. The HUD uses this for creature intent
  // labels and the lord pill. (Height is ignored: from directly above, a
  // flying creature's label sits on its shadow.)
  project(x, y, z) {
    if (!this.view || !this.lastCanvas) return null;
    const v = this.view;
    const rect = this.lastCanvas.getBoundingClientRect();
    const px = ((x - v.cx) * v.scale + v.W / 2) * (rect.width / v.W);
    const py = ((z - v.cz) * v.scale + v.H / 2) * (rect.height / v.H);
    if (px < -rect.width * 0.05 || px > rect.width * 1.05 || py < -rect.height * 0.05 || py > rect.height * 1.05) return null;
    return { x: px, y: py };
  }

  // Screen-space helpers, bound to the current view.
  X(v, x) { return (x - v.cx) * v.scale + v.W / 2; }
  Y(v, z) { return (z - v.cz) * v.scale + v.H / 2; }

  disc(v, x, z, r, col) {
    const ctx = this.ctx;
    ctx.fillStyle = rgb(col);
    ctx.beginPath();
    ctx.arc(this.X(v, x), this.Y(v, z), Math.max(0.6, r * v.scale), 0, Math.PI * 2);
    ctx.fill();
  }
  shadow(v, x, z, r) {
    const ctx = this.ctx;
    ctx.fillStyle = 'rgba(4,6,14,0.28)';
    ctx.beginPath();
    ctx.ellipse(this.X(v, x) + r * v.scale * 0.18, this.Y(v, z) + r * v.scale * 0.22, r * v.scale, r * v.scale * 0.82, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  // How dark the world sits, from the sim clock alone: full day, the warm
  // shoulders of dawn and dusk, then night — deepest under the eclipse.
  darknessFor(state) {
    if (state.phase === 'night') {
      const tonight = NIGHTS[Math.min(state.day, 12) - 1];
      return tonight && tonight.eclipse ? 0.68 : 0.60;
    }
    const t = state.phaseT / 100;
    if (t < 0.12 || t > 0.88) return 0.22; // dawn / dusk shoulder
    return 0;
  }

  render(state, cam) {
    const ctx = this.ctx;
    const canvas = this.canvas;
    const v = this.viewFor(state, cam);
    this.view = v;
    this.lastCanvas = canvas;
    const W = v.W, H = v.H;

    // Backdrop beyond the painted island, then the island itself.
    const dark = this.darknessFor(state);
    ctx.fillStyle = rgb(shade(PALETTE.water, state.phase === 'night' ? 0.4 : 0.7));
    ctx.fillRect(0, 0, W, H);
    if (this.staticCanvas) {
      const ext = this.staticExtent;
      ctx.drawImage(
        this.staticCanvas,
        this.X(v, -ext), this.Y(v, -ext),
        ext * 2 * v.scale, ext * 2 * v.scale,
      );
    }

    // The Mother's burning ground, under everything that walks.
    for (const pt of state.patches || []) {
      this.disc(v, pt.x, pt.z, 1.6, [1.0, 0.45, 0.10]);
      this.disc(v, pt.x, pt.z, 1.0, [1.0, 0.65, 0.20]);
    }

    // Harvest nodes and placed works, north first so south overlaps north.
    const figures = [];
    for (const n of state.world.nodes) if (n.hits > 0) figures.push({ z: n.z, f: () => this.nodeFigure(v, n) });
    this.structures(state, v, figures);
    figures.sort((a, b) => a.z - b.z);
    for (const it of figures) it.f();

    // Beacon smoke: soft grey discs climbing and drifting with the wind.
    if (state.beacon.stage >= 1 && state.beacon.fuel > 0) this.smoke(state, v);

    // Creatures, the lord, the castaway, the ship — again north first.
    const actors = [];
    for (const c of state.creatures) actors.push({ z: c.z, f: () => this.creatureFigure(v, state, c) });
    if (state.lord && !state.lord.done) actors.push({ z: state.lord.z, f: () => this.lordFigure(v, state) });
    actors.push({ z: state.player.z, f: () => this.playerFigure(v, state) });
    if (state.rescued || state.shipVisible) actors.push({ z: 36, f: () => this.shipFigure(v, state) });
    actors.sort((a, b) => a.z - b.z);
    for (const it of actors) it.f();

    // Rain, when the night's weather brings it: short flat streaks, seeded
    // by the frame's own time slice so a frozen frame is stable.
    if (state.weather === 'rain' || state.weather === 'storm') this.rain(state, v);

    // Night: a sheet of dark over the world, deeper west of the front,
    // with a hole of light punched around every light the sim counts.
    if (dark > 0 || state.phase === 'night') this.nightSheet(state, v, dark);

    // Warm tint on the day's shoulders.
    if (state.phase === 'day') {
      const t = state.phaseT / 100;
      if (t < 0.12) { ctx.fillStyle = 'rgba(255,150,80,0.10)'; ctx.fillRect(0, 0, W, H); }
      else if (t > 0.88) { ctx.fillStyle = 'rgba(255,110,50,0.12)'; ctx.fillRect(0, 0, W, H); }
    }
  }

  // The darkness sheet, painted offscreen so the light holes can be cut
  // with destination-out without touching the world beneath.
  nightSheet(state, v, dark) {
    const W = v.W, H = v.H;
    if (!this.darkCanvas) this.darkCanvas = document.createElement('canvas');
    const dc = this.darkCanvas;
    if (dc.width !== W || dc.height !== H) { dc.width = W; dc.height = H; }
    const d = dc.getContext('2d');
    d.clearRect(0, 0, W, H);
    d.globalCompositeOperation = 'source-over';
    d.fillStyle = `rgba(5,8,22,${dark})`;
    d.fillRect(0, 0, W, H);
    const night = state.phase === 'night' && state.front;
    if (night) {
      // West of the front the dark is deep: an extra sheet up to the
      // front's line, feathered at its edge.
      const fx = this.X(v, state.front.x);
      const grad = d.createLinearGradient(Math.max(0, fx - 26), 0, fx, 0);
      grad.addColorStop(0, 'rgba(3,4,12,0.34)');
      grad.addColorStop(1, 'rgba(3,4,12,0)');
      d.fillStyle = 'rgba(3,4,12,0.34)';
      d.fillRect(0, 0, Math.max(0, fx - 26), H);
      d.fillStyle = grad;
      d.fillRect(Math.max(0, fx - 26), 0, 26, H);
    }
    // Punch the light holes: every source the sim counts, at its true
    // radius — under the eclipse the lesser lights' holes shrink with
    // their radii, and the beacon's stands full.
    d.globalCompositeOperation = 'destination-out';
    const hole = (x, z, r, strength) => {
      const sx = this.X(v, x), sy = this.Y(v, z), sr = Math.max(2, r * v.scale);
      const gr = d.createRadialGradient(sx, sy, sr * 0.15, sx, sy, sr);
      gr.addColorStop(0, `rgba(0,0,0,${strength})`);
      gr.addColorStop(0.7, `rgba(0,0,0,${strength * 0.55})`);
      gr.addColorStop(1, 'rgba(0,0,0,0)');
      d.fillStyle = gr;
      d.beginPath();
      d.arc(sx, sy, sr, 0, Math.PI * 2);
      d.fill();
    };
    for (const s of lightSources(state)) hole(s.x, s.z, s.r, 0.94);
    const p = state.player;
    const tonight = NIGHTS[Math.min(state.day, 12) - 1];
    const lm = state.phase === 'night' && tonight && tonight.eclipse ? ECLIPSE.lightMult : 1;
    if (p.torch) hole(p.x, p.z, 3.4 * lm, 0.9);
    if (p.lantern) hole(p.x, p.z, 5 * lm, 0.92);
    d.globalCompositeOperation = 'source-over';
    this.ctx.drawImage(dc, 0, 0);

    // The glow that lives inside the holes: warm discs, additively laid.
    const ctx = this.ctx;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const glow = (x, z, r, col, a) => {
      const sx = this.X(v, x), sy = this.Y(v, z), sr = Math.max(2, r * v.scale);
      const gr = ctx.createRadialGradient(sx, sy, 0, sx, sy, sr);
      gr.addColorStop(0, `rgba(${col},${a})`);
      gr.addColorStop(1, `rgba(${col},0)`);
      ctx.fillStyle = gr;
      ctx.beginPath();
      ctx.arc(sx, sy, sr, 0, Math.PI * 2);
      ctx.fill();
    };
    if (state.fire.lit) glow(state.fire.x, state.fire.z, 9 * lm, '255,140,40', 0.22);
    if (state.cacheFire && state.cacheFire.lit) glow(state.cacheFire.x, state.cacheFire.z, 6 * lm, '255,140,40', 0.18);
    if (state.decoy && state.decoy.fuel > 0) glow(state.decoy.x, state.decoy.z, 7 * lm, '255,140,40', 0.18);
    if (state.beacon.stage >= 1 && state.beacon.fuel > 0) glow(state.beacon.x, state.beacon.z, 8 + state.beacon.stage, '255,180,60', 0.27);
    for (const post of state.posts || []) glow(post.x, post.z, 4.5 * lm, '255,170,60', 0.20);
    if (p.torch) glow(p.x, p.z, 2.6 * lm, '255,150,50', 0.28);
    if (p.lantern) glow(p.x, p.z, 3.6 * lm, '255,180,70', 0.26);
    ctx.restore();

    if (night) {
      // The front's leading edge catches what light is left: a pale
      // indigo rim down the wall's face, and a fainter second wall
      // seven metres behind it for depth.
      const fx = this.X(v, state.front.x);
      ctx.fillStyle = 'rgba(110,130,210,0.30)';
      ctx.fillRect(fx - 1.5, 0, 3, H);
      ctx.fillStyle = 'rgba(110,130,210,0.10)';
      ctx.fillRect(fx - 8, 0, 5, H);
      const fx2 = this.X(v, state.front.x - 7);
      ctx.fillStyle = 'rgba(110,130,210,0.13)';
      ctx.fillRect(fx2 - 1, 0, 2, H);
    }
  }

  rain(state, v) {
    const ctx = this.ctx;
    const n = state.weather === 'storm' ? 110 : 60;
    const slice = Math.floor(state.time * 9);
    const rnd = mulberry32(7000 + slice);
    ctx.strokeStyle = 'rgba(190,210,240,0.35)';
    ctx.lineWidth = Math.max(1, v.scale * 0.05);
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const x = rnd() * v.W, y = rnd() * v.H, len = 9 + rnd() * 8;
      ctx.moveTo(x, y);
      ctx.lineTo(x - len * 0.35, y + len);
    }
    ctx.stroke();
  }

  smoke(state, v) {
    const ctx = this.ctx;
    const b = state.beacon;
    const wind = state.weather === 'storm' ? 1.6 : 0.7;
    for (let i = 0; i < 5; i++) {
      const ph = (state.time * 0.55 + i * 1.13) % 5;
      const x = b.x + ph * 0.9 * wind + Math.sin(state.time * 0.8 + i) * 0.3;
      const z = b.z - ph * 0.55;
      const r = (0.8 + ph * 0.55) * 0.5;
      ctx.fillStyle = `rgba(200,200,208,${0.20 * (1 - ph / 5)})`;
      ctx.beginPath();
      ctx.arc(this.X(v, x), this.Y(v, z), Math.max(1, r * v.scale), 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Run `fn` in metre space at a world point, rotated: figures are drawn
  // facing local -y (north) at natural size, then scaled by the view.
  at(v, x, z, rot, fn) {
    const ctx = this.ctx;
    ctx.save();
    ctx.translate(this.X(v, x), this.Y(v, z));
    if (rot) ctx.rotate(rot);
    ctx.scale(v.scale, v.scale);
    fn(ctx);
    ctx.restore();
  }
  // A flat flame: three nested teardrops, outer ember, mid orange, heart
  // gold. `flick` breathes it, from state.time alone.
  flame(v, x, z, size, flick) {
    const ctx = this.ctx;
    const sx = this.X(v, x), sy = this.Y(v, z);
    const s = size * v.scale * flick;
    const drop = (k, col) => {
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.moveTo(sx, sy - s * k);
      ctx.bezierCurveTo(sx + s * 0.52 * k, sy - s * 0.30 * k, sx + s * 0.38 * k, sy + s * 0.22 * k, sx, sy + s * 0.28 * k);
      ctx.bezierCurveTo(sx - s * 0.38 * k, sy + s * 0.22 * k, sx - s * 0.52 * k, sy - s * 0.30 * k, sx, sy - s * k);
      ctx.fill();
    };
    drop(1, '#e85d08');
    drop(0.68, '#ff9a1f');
    drop(0.38, '#ffe27a');
  }

  // ---- harvest nodes -----------------------------------------------------
  nodeFigure(v, n) {
    const s = n.scale;
    this.shadow(v, n.x, n.z, 1.3 * s);
    if (n.kind === 'tree') {
      this.disc(v, n.x, n.z, 0.30 * s, PALETTE.trunk);
      this.disc(v, n.x, n.z, 1.55 * s, PALETTE.leafDark);
      this.disc(v, n.x - 0.45 * s, n.z - 0.4 * s, 1.15 * s, PALETTE.leaf);
      this.disc(v, n.x + 0.55 * s, n.z + 0.35 * s, 0.8 * s, shade(PALETTE.leaf, 1.18));
    } else if (n.kind === 'rock' || n.kind === 'emberrock') {
      const ember = n.kind === 'emberrock';
      const base = ember ? [0.30, 0.22, 0.20] : PALETTE.rock;
      this.at(v, n.x, n.z, n.rot, (ctx) => {
        ctx.fillStyle = rgb(base);
        ctx.beginPath();
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * Math.PI * 2;
          const rr = (i % 2 ? 0.95 : 1.15) * s;
          const px = Math.cos(a) * rr, py = Math.sin(a) * rr;
          if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = rgb(shade(base, 1.3));
        ctx.beginPath();
        ctx.moveTo(-0.5 * s, -0.4 * s);
        ctx.lineTo(0.45 * s, -0.55 * s);
        ctx.lineTo(0.1 * s, 0.25 * s);
        ctx.closePath();
        ctx.fill();
        if (ember) {
          ctx.strokeStyle = 'rgb(255,110,25)';
          ctx.lineWidth = 0.10 * s;
          ctx.beginPath();
          ctx.moveTo(-0.55 * s, 0.1 * s);
          ctx.lineTo(0.05 * s, -0.15 * s);
          ctx.lineTo(0.5 * s, 0.3 * s);
          ctx.stroke();
          this.disc(v, n.x + 0.3 * s, n.z - 0.3 * s, 0.12 * s, [1.0, 0.5, 0.1]);
        }
      });
    } else if (n.kind === 'bush') {
      this.disc(v, n.x, n.z, 0.95 * s, PALETTE.leafDark);
      this.disc(v, n.x - 0.4 * s, n.z - 0.25 * s, 0.62 * s, PALETTE.leaf);
      this.disc(v, n.x - 0.4 * s, n.z - 0.3 * s, 0.16 * s, [0.85, 0.15, 0.25]);
      this.disc(v, n.x + 0.45 * s, n.z + 0.2 * s, 0.15 * s, [0.85, 0.15, 0.25]);
      this.disc(v, n.x + 0.1 * s, n.z - 0.55 * s, 0.14 * s, [0.9, 0.25, 0.3]);
    } else if (n.kind === 'reed') {
      const ctx = this.ctx;
      ctx.strokeStyle = rgb([0.55, 0.58, 0.30]);
      ctx.lineWidth = Math.max(1, 0.09 * s * v.scale);
      ctx.beginPath();
      for (let i = 0; i < 5; i++) {
        const ox = Math.cos(i * 2.4) * 0.4 * s, oz = Math.sin(i * 2.4) * 0.4 * s;
        ctx.moveTo(this.X(v, n.x + ox), this.Y(v, n.z + oz));
        ctx.lineTo(this.X(v, n.x + ox * 1.4), this.Y(v, n.z + oz * 1.4 - 0.5 * s));
      }
      ctx.stroke();
      for (let i = 0; i < 5; i += 2) {
        const ox = Math.cos(i * 2.4) * 0.56 * s, oz = Math.sin(i * 2.4) * 0.56 * s;
        this.disc(v, n.x + ox, n.z + oz - 0.5 * s, 0.13 * s, [0.65, 0.55, 0.30]);
      }
    } else if (n.kind === 'saltpan') {
      this.disc(v, n.x, n.z, 1.15 * s, [0.92, 0.90, 0.82]);
      this.disc(v, n.x, n.z, 0.7 * s, [0.97, 0.96, 0.90]);
      this.disc(v, n.x - 0.2 * s, n.z - 0.15 * s, 0.3 * s, [1.0, 1.0, 0.97]);
    } else if (n.kind === 'shroom') {
      for (let i = 0; i < 3; i++) {
        const ox = Math.cos(i * 2.1) * 0.42 * s, oz = Math.sin(i * 2.1) * 0.42 * s;
        this.disc(v, n.x + ox, n.z + oz, 0.30 * s, [0.45, 0.95, 0.75]);
        this.disc(v, n.x + ox, n.z + oz, 0.12 * s, [0.75, 1.0, 0.9]);
      }
    } else if (n.kind === 'sandmound') {
      this.disc(v, n.x, n.z, 1.0 * s, shade(PALETTE.sand, 0.94));
      this.disc(v, n.x - 0.25 * s, n.z - 0.2 * s, 0.62 * s, PALETTE.sand);
      this.disc(v, n.x + 0.35 * s, n.z + 0.15 * s, 0.13 * s, [0.95, 0.90, 0.80]);
      this.disc(v, n.x - 0.3 * s, n.z + 0.35 * s, 0.10 * s, [0.90, 0.82, 0.70]);
    } else if (n.kind === 'garden') {
      this.at(v, n.x, n.z, n.rot, (ctx) => {
        ctx.fillStyle = rgb([0.35, 0.24, 0.14]);
        ctx.fillRect(-0.8 * s, -0.6 * s, 1.6 * s, 1.2 * s);
        ctx.fillStyle = rgb([0.30, 0.62, 0.25]);
        for (let i = 0; i < 4; i++) {
          ctx.beginPath();
          ctx.arc(Math.cos(i * 1.7) * 0.42 * s, Math.sin(i * 1.7) * 0.3 * s, 0.15 * s, 0, Math.PI * 2);
          ctx.fill();
        }
      });
      this.disc(v, n.x + 0.3 * s, n.z - 0.3 * s, 0.11 * s, [0.85, 0.15, 0.25]);
    }
  }

  // ---- camp works ----------------------------------------------------------
  // Fire, beacon and placed works are pushed onto the same painter list as
  // the nodes, so the camp sorts against the trees around it.
  structures(state, v, figures) {
    const t = state.time;
    const flick = 1 + Math.sin(t * 7.3) * 0.12 + Math.sin(t * 13.1) * 0.07;
    if (state.fire.lit) {
      const f = state.fire;
      figures.push({ z: f.z, f: () => {
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * Math.PI * 2;
          this.disc(v, f.x + Math.cos(a) * 0.95, f.z + Math.sin(a) * 0.95, 0.26, [0.5, 0.48, 0.45]);
        }
        this.at(v, f.x, f.z, 0.5, (ctx) => { ctx.fillStyle = rgb([0.4, 0.27, 0.15]); ctx.fillRect(-0.75, -0.13, 1.5, 0.26); });
        this.at(v, f.x, f.z, 1.9, (ctx) => { ctx.fillStyle = rgb([0.45, 0.3, 0.16]); ctx.fillRect(-0.75, -0.13, 1.5, 0.26); });
        this.flame(v, f.x, f.z, 1.15, flick);
      } });
    }
    if (state.beacon.stage >= 1) {
      const b = state.beacon;
      figures.push({ z: b.z, f: () => {
        this.shadow(v, b.x, b.z, 1.5);
        this.disc(v, b.x, b.z, 1.3, [0.5, 0.48, 0.45]);
        this.disc(v, b.x, b.z, 0.95, [0.58, 0.56, 0.53]);
        for (let i = 0; i < 3 + b.stage; i++) {
          const a = (i / (3 + b.stage)) * Math.PI;
          this.at(v, b.x, b.z, a, (ctx) => { ctx.fillStyle = rgb([0.4, 0.27, 0.15]); ctx.fillRect(-1.3, -0.16, 2.6, 0.32); });
        }
        if (b.fuel > 0) this.flame(v, b.x, b.z, 1.5 + b.stage * 0.22, flick);
      } });
    }
    for (const s of state.structures) {
      figures.push({ z: s.z, f: () => this.structureFigure(v, s) });
    }
    // The ring wall round the fire, thinned as its health is spent.
    if (state.ring && state.ring.hp > 0) {
      const f = state.fire;
      const max = state.ring.type === 'stonewall' ? 6 : 3;
      const n = Math.max(2, Math.round((state.ring.hp / max) * 12));
      figures.push({ z: f.z + 7.2, f: () => {
        for (let i = 0; i < n; i++) {
          const a = (i / 12) * Math.PI * 2;
          const x = f.x + Math.cos(a) * 7.2, z = f.z + Math.sin(a) * 7.2;
          if (state.ring.type === 'stonewall') {
            this.at(v, x, z, -a, (ctx) => { ctx.fillStyle = rgb([0.52, 0.50, 0.47]); ctx.fillRect(-0.75, -0.3, 1.5, 0.6); });
          } else {
            this.disc(v, x, z, 0.20, [0.42, 0.3, 0.17]);
            this.disc(v, x, z, 0.10, [0.55, 0.42, 0.22]);
          }
        }
      } });
    }
    // The flint spike row, closer in.
    if (state.spikes && state.spikes.uses > 0) {
      const f = state.fire;
      figures.push({ z: f.z + 5.4, f: () => {
        for (let i = 0; i < 9; i++) {
          const a = (i / 9) * Math.PI * 2 + 0.3;
          const x = f.x + Math.cos(a) * 5.4, z = f.z + Math.sin(a) * 5.4;
          this.at(v, x, z, a, (ctx) => {
            ctx.fillStyle = rgb([0.62, 0.62, 0.66]);
            ctx.beginPath();
            ctx.moveTo(0, -0.3); ctx.lineTo(0.16, 0.2); ctx.lineTo(-0.16, 0.2);
            ctx.closePath(); ctx.fill();
          });
        }
      } });
    }
    // The salt circle: a pale poured ring no lord crosses.
    if (state.saltCircle) {
      const f = state.fire;
      figures.push({ z: f.z + 6.3, f: () => {
        for (let i = 0; i < 14; i++) {
          const a = (i / 14) * Math.PI * 2;
          const x = f.x + Math.cos(a) * 6.3, z = f.z + Math.sin(a) * 6.3;
          this.at(v, x, z, -a, (ctx) => { ctx.fillStyle = 'rgba(240,235,217,0.9)'; ctx.fillRect(-0.55, -0.18, 1.1, 0.36); });
        }
      } });
    }
    // Lantern posts: little held-back pools of light.
    for (const post of state.posts || []) {
      figures.push({ z: post.z, f: () => {
        this.disc(v, post.x, post.z, 0.14, [0.4, 0.28, 0.16]);
        this.disc(v, post.x, post.z, 0.30, [1.0, 0.72, 0.28]);
      } });
    }
    // The decoy pyre: a false campfire with a sign over it.
    if (state.decoy) {
      const d = state.decoy;
      figures.push({ z: d.z, f: () => {
        this.at(v, d.x, d.z, 0.5, (ctx) => { ctx.fillStyle = rgb([0.4, 0.27, 0.15]); ctx.fillRect(-0.65, -0.11, 1.3, 0.22); });
        this.at(v, d.x, d.z + 1.1, 0, (ctx) => { ctx.fillStyle = rgb([0.85, 0.76, 0.54]); ctx.fillRect(-0.4, -0.25, 0.8, 0.5); });
        if (d.fuel > 0) this.flame(v, d.x, d.z, 0.9, flick);
      } });
    }
    // The way cache's little fire.
    if (state.cacheFire && state.cacheFire.lit) {
      const cf = state.cacheFire;
      figures.push({ z: cf.z, f: () => this.flame(v, cf.x, cf.z, 0.7, flick) });
    }
    for (const s of state.snares) {
      if (!s.armed) continue;
      figures.push({ z: s.z, f: () => {
        this.at(v, s.x, s.z, 0.3, (ctx) => { ctx.fillStyle = rgb([0.6, 0.5, 0.3]); ctx.fillRect(-0.45, -0.45, 0.9, 0.9); });
      } });
    }
  }

  // One placed work, the simplest flat figure that reads at dossier size.
  structureFigure(v, s) {
    const wood = [0.45, 0.32, 0.18], woodDark = [0.38, 0.26, 0.14], stone = [0.50, 0.48, 0.45];
    this.shadow(v, s.x, s.z, 1.2);
    if (s.id === 'shelter') {
      this.at(v, s.x, s.z, 0.4, (ctx) => {
        ctx.fillStyle = rgb(wood);
        ctx.fillRect(-1.3, -1.0, 2.6, 2.0);
        ctx.fillStyle = rgb([0.55, 0.42, 0.24]);
        ctx.beginPath();
        ctx.moveTo(0, -1.25); ctx.lineTo(1.15, 0.4); ctx.lineTo(-1.15, 0.4);
        ctx.closePath(); ctx.fill();
      });
    } else if (s.id === 'leanto') {
      this.at(v, s.x, s.z, 0.3, (ctx) => {
        ctx.fillStyle = rgb(wood);
        ctx.fillRect(-1.0, -0.8, 2.0, 1.6);
        ctx.fillStyle = rgb(woodDark);
        ctx.fillRect(-1.0, -0.8, 2.0, 0.3);
      });
    } else if (s.id === 'workbench') {
      this.at(v, s.x, s.z, 0.2, (ctx) => {
        ctx.fillStyle = rgb(wood);
        ctx.fillRect(-1.0, -0.5, 2.0, 1.0);
        ctx.fillStyle = rgb([0.55, 0.55, 0.58]);
        ctx.fillRect(0.15, -0.2, 0.5, 0.4);
      });
    } else if (s.id === 'kiln') {
      this.disc(v, s.x, s.z, 1.05, stone);
      this.disc(v, s.x, s.z, 0.55, shade(stone, 1.2));
      this.disc(v, s.x, s.z + 0.85, 0.24, [0.15, 0.10, 0.08]);
    } else if (s.id === 'forge') {
      this.at(v, s.x, s.z, 0.15, (ctx) => {
        ctx.fillStyle = rgb(stone);
        ctx.fillRect(-0.9, -0.6, 1.8, 1.2);
        ctx.fillStyle = rgb([0.35, 0.35, 0.38]);
        ctx.fillRect(0.0, -0.2, 0.6, 0.4);
      });
      this.disc(v, s.x, s.z - 0.1, 0.22, [1.0, 0.45, 0.08]);
    } else if (s.id === 'dryingrack') {
      this.at(v, s.x, s.z, 0, (ctx) => {
        ctx.fillStyle = rgb(wood);
        ctx.fillRect(-1.0, -0.08, 2.0, 0.16);
        ctx.fillStyle = rgb([0.75, 0.45, 0.30]);
        for (let i = -1; i <= 1; i++) ctx.fillRect(i * 0.55 - 0.15, -0.4, 0.3, 0.8);
      });
    } else if (s.id === 'smokehouse') {
      this.at(v, s.x, s.z, 0.25, (ctx) => {
        ctx.fillStyle = rgb(woodDark);
        ctx.fillRect(-0.65, -0.65, 1.3, 1.3);
        ctx.fillStyle = rgb(wood);
        ctx.beginPath();
        ctx.moveTo(0, -0.95); ctx.lineTo(0.8, 0.3); ctx.lineTo(-0.8, 0.3);
        ctx.closePath(); ctx.fill();
      });
    } else if (s.id === 'watchperch') {
      this.disc(v, s.x, s.z, 0.85, wood);
      this.disc(v, s.x, s.z, 0.5, [0.55, 0.42, 0.24]);
      this.disc(v, s.x - 0.5, s.z - 0.5, 0.12, woodDark);
      this.disc(v, s.x + 0.5, s.z - 0.5, 0.12, woodDark);
      this.disc(v, s.x - 0.5, s.z + 0.5, 0.12, woodDark);
      this.disc(v, s.x + 0.5, s.z + 0.5, 0.12, woodDark);
    } else if (s.id === 'bellpost') {
      this.disc(v, s.x, s.z, 0.16, woodDark);
      this.disc(v, s.x, s.z, 0.34, [1.0, 0.78, 0.25]);
    } else if (s.id === 'raincatcher') {
      this.disc(v, s.x, s.z, 0.85, [0.55, 0.55, 0.58]);
      this.disc(v, s.x, s.z, 0.55, [0.45, 0.55, 0.70]);
    } else if (s.id === 'waycache') {
      this.at(v, s.x, s.z, 0.35, (ctx) => {
        ctx.fillStyle = rgb(wood);
        ctx.fillRect(-0.55, -0.4, 1.1, 0.8);
        ctx.fillStyle = rgb(woodDark);
        ctx.fillRect(-0.4, -0.55, 0.8, 0.3);
      });
    } else {
      this.disc(v, s.x, s.z, 0.7, wood);
    }
  }

  // ---- the castaway --------------------------------------------------------
  playerFigure(v, state) {
    const p = state.player;
    this.shadow(v, p.x, p.z, 0.55);
    const a = p.angle;
    const theta = Math.atan2(Math.sin(a), -Math.cos(a));
    const bob = p.moving ? Math.sin(state.time * 11) * 0.05 : 0;
    this.at(v, p.x, p.z, theta, (ctx) => {
      ctx.fillStyle = rgb([0.22, 0.22, 0.28]);
      ctx.fillRect(-0.30, 0.05 + bob, 0.22, 0.5); // legs
      ctx.fillRect(0.08, 0.05 - bob, 0.22, 0.5);
      ctx.fillStyle = rgb([0.85, 0.65, 0.45]);
      ctx.fillRect(-0.52, -0.30, 0.16, 0.55); // arms
      ctx.fillRect(0.36, -0.30, 0.16, 0.55);
      ctx.fillStyle = rgb([0.15, 0.45, 0.5]);
      ctx.beginPath();
      ctx.ellipse(0, -0.05, 0.34, 0.42, 0, 0, Math.PI * 2); // torso
      ctx.fill();
      if (p.hidepack) {
        ctx.fillStyle = rgb([0.45, 0.32, 0.20]);
        ctx.fillRect(-0.25, 0.28, 0.5, 0.3); // the hide pack, behind
      }
      ctx.fillStyle = rgb([0.85, 0.65, 0.45]);
      ctx.beginPath();
      ctx.arc(0, -0.52, 0.21, 0, Math.PI * 2); // head
      ctx.fill();
      ctx.fillStyle = rgb([0.85, 0.72, 0.4]);
      ctx.beginPath();
      ctx.arc(0, -0.52, 0.34, 0, Math.PI * 2); // straw hat brim
      ctx.fill();
      ctx.beginPath();
      ctx.arc(0, -0.52, 0.17, 0, Math.PI * 2);
      ctx.fill();
    });
    // Held things, at the same world offsets the sim has always used.
    const fx = Math.sin(a), fz = Math.cos(a);
    const tonight = NIGHTS[Math.min(state.day, 12) - 1];
    const lm = state.phase === 'night' && tonight && tonight.eclipse ? ECLIPSE.lightMult : 1;
    if (p.spear || p.emberspear || p.dagger) {
      const hx = p.x - fx * 0.5, hz = p.z - fz * 0.5;
      const len = p.dagger && !p.spear && !p.emberspear ? 0.9 : 2.1;
      const ctx = this.ctx;
      ctx.strokeStyle = rgb([0.4, 0.27, 0.15]);
      ctx.lineWidth = Math.max(1, 0.07 * v.scale);
      ctx.beginPath();
      ctx.moveTo(this.X(v, hx - fx * len * 0.4), this.Y(v, hz - fz * len * 0.4));
      ctx.lineTo(this.X(v, hx + fx * len * 0.6), this.Y(v, hz + fz * len * 0.6));
      ctx.stroke();
      this.disc(v, hx + fx * len * 0.62, hz + fz * len * 0.62, 0.09,
        p.emberspear ? [1.0, 0.5, 0.1] : [0.78, 0.78, 0.8]);
    }
    if (p.torch) {
      const hx = p.x + fx * 0.5, hz = p.z + fz * 0.5;
      this.flame(v, hx, hz, 0.42 * (2 - lm) / 1.5, 1 + Math.sin(state.time * 9.1) * 0.15);
    }
    if (p.lantern) {
      const hx = p.x + fx * 0.55, hz = p.z + fz * 0.55;
      this.disc(v, hx, hz, 0.17, [0.3, 0.26, 0.2]);
      this.disc(v, hx, hz, 0.11, [1.0, 0.75, 0.3]);
    }
  }

  // ---- creatures -------------------------------------------------------------
  creatureFigure(v, state, c) {
    if (c.attached) return; // a leech on the castaway is not a figure
    const p = state.player;
    const flying = c.type === 'hawk' || c.type === 'bat';
    const dx = p.x - c.x, dz = p.z - c.z;
    const theta = Math.atan2(dx, -dz);
    if (flying) {
      // The shadow stays on the ground; the body rides above it.
      const ctx = this.ctx;
      ctx.fillStyle = 'rgba(4,6,14,0.30)';
      ctx.beginPath();
      ctx.ellipse(this.X(v, c.x), this.Y(v, c.z), 0.9 * v.scale, 0.6 * v.scale, 0, 0, Math.PI * 2);
      ctx.fill();
      const ox = -c.y * 0.45, oz = -c.y * 0.45;
      this.at(v, c.x + ox, c.z + oz, theta, (g) => this.creatureBody(g, state, c));
      return;
    }
    this.shadow(v, c.x, c.z, 0.6);
    this.at(v, c.x, c.z, theta, (g) => this.creatureBody(g, state, c));
  }

  // One creature, drawn facing local -y at natural size (metres).
  creatureBody(ctx, state, c) {
    const body = (rx, ry, col) => {
      ctx.fillStyle = rgb(col);
      ctx.beginPath();
      ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
    };
    const head = (y, r, col) => {
      ctx.fillStyle = rgb(col);
      ctx.beginPath();
      ctx.arc(0, y, r, 0, Math.PI * 2);
      ctx.fill();
    };
    const eyes = (x, y, col) => {
      ctx.fillStyle = rgb(col, 1);
      for (const s of [-1, 1]) {
        ctx.beginPath();
        ctx.arc(s * x, y, 0.045, 0, Math.PI * 2);
        ctx.fill();
      }
    };
    const legs = (col, n = 4) => {
      ctx.fillStyle = rgb(col);
      const spots = n === 4 ? [[-0.2, 0.35], [0.2, 0.35], [-0.2, -0.35], [0.2, -0.35]] : [[-0.3, 0.1], [0.3, 0.1], [-0.3, -0.25], [0.3, -0.25]];
      for (const [lx, lz] of spots) ctx.fillRect(lx - 0.07, lz - 0.07, 0.14, 0.14);
    };
    const ears = (col, x, y, s) => {
      ctx.fillStyle = rgb(col);
      for (const sg of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(sg * x - 0.07 * s, y);
        ctx.lineTo(sg * x + 0.07 * s, y);
        ctx.lineTo(sg * x, y - 0.24 * s);
        ctx.closePath();
        ctx.fill();
      }
    };
    if (c.type === 'wolf') {
      const col = c.state === 'charge' ? [0.25, 0.22, 0.24] : [0.32, 0.32, 0.36];
      legs([0.22, 0.22, 0.24]);
      ctx.strokeStyle = rgb(col);
      ctx.lineWidth = 0.13;
      ctx.beginPath(); ctx.moveTo(0, 0.55); ctx.lineTo(0.08, 0.95); ctx.stroke();
      body(0.28, 0.62, col);
      head(-0.60, 0.23, col);
      ears(col, 0.13, -0.72, 1);
      ctx.fillStyle = rgb([0.22, 0.22, 0.24]);
      ctx.fillRect(-0.09, -0.92, 0.18, 0.22);
      eyes(0.10, -0.66, c.state === 'charge' ? [1.0, 0.15, 0.1] : [1.0, 0.8, 0.2]);
    } else if (c.type === 'boar') {
      const col = [0.4, 0.28, 0.18];
      legs([0.28, 0.19, 0.12]);
      body(0.34, 0.58, col);
      head(-0.50, 0.26, col);
      head(-0.70, 0.13, [0.3, 0.2, 0.12]);
      ctx.fillStyle = rgb([0.95, 0.93, 0.85]);
      for (const sg of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(sg * 0.16 - 0.03, -0.62);
        ctx.lineTo(sg * 0.16 + 0.03, -0.62);
        ctx.lineTo(sg * 0.20, -0.82);
        ctx.closePath();
        ctx.fill();
      }
      eyes(0.11, -0.52, [0.1, 0.08, 0.06]);
    } else if (c.type === 'crab') {
      const col = [0.9, 0.35, 0.12];
      ctx.strokeStyle = rgb([0.7, 0.25, 0.08]);
      ctx.lineWidth = 0.08;
      for (let i = -1; i <= 1; i++) {
        ctx.beginPath(); ctx.moveTo(-0.35, i * 0.22); ctx.lineTo(-0.62, i * 0.3); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(0.35, i * 0.22); ctx.lineTo(0.62, i * 0.3); ctx.stroke();
      }
      body(0.48, 0.36, col);
      head(-0.38, 0.20, col);
      head(0.38, 0.20, shade(col, 1.1));
      eyes(0.09, -0.1, [0.1, 0.1, 0.1]);
    } else if (c.type === 'hound') {
      const col = c.state === 'charge' ? [0.42, 0.20, 0.14] : [0.48, 0.28, 0.20];
      legs([0.36, 0.18, 0.12]);
      ctx.strokeStyle = rgb(col);
      ctx.lineWidth = 0.11;
      ctx.beginPath(); ctx.moveTo(0, 0.5); ctx.lineTo(-0.05, 0.8); ctx.stroke();
      body(0.24, 0.58, col);
      head(-0.55, 0.20, col);
      ears(col, 0.11, -0.65, 0.9);
      eyes(0.09, -0.60, [1.0, 0.35, 0.1]);
    } else if (c.type === 'viper') {
      const col = [0.30, 0.42, 0.22];
      head(0.48, 0.20, shade(col, 0.85));
      head(0.14, 0.18, col);
      head(-0.22, 0.17, shade(col, 1.1));
      head(-0.52, 0.16, col);
      eyes(0.07, -0.58, [1.0, 0.85, 0.2]);
    } else if (c.type === 'bat') {
      const flap = Math.sin(state.time * 14 + c.x * 2) * 0.5;
      const col = [0.24, 0.20, 0.30];
      ctx.fillStyle = rgb(col);
      for (const sg of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(sg * 0.1, -0.1);
        ctx.lineTo(sg * 1.0, -0.15 + flap * 0.4 * sg * sg);
        ctx.lineTo(sg * 0.8, 0.3 + flap * 0.2);
        ctx.lineTo(sg * 0.1, 0.2);
        ctx.closePath();
        ctx.fill();
      }
      body(0.17, 0.28, col);
      ears(col, 0.08, -0.22, 0.7);
    } else if (c.type === 'toad') {
      const col = [0.32, 0.40, 0.24];
      body(0.55, 0.5, col);
      head(-0.38, 0.14, shade(col, 1.15));
      head(0.38, 0.14, shade(col, 1.15));
      // Stalked eyes sit on the two bumps; drawn in local space directly.
      ctx.fillStyle = rgb([1.0, 0.8, 0.2]);
      for (const sg of [-1, 1]) {
        ctx.beginPath();
        ctx.arc(sg * 0.2, -0.42, 0.05, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (c.type === 'stalker') {
      const col = [0.55, 0.52, 0.46];
      ctx.strokeStyle = rgb([0.45, 0.42, 0.38]);
      ctx.lineWidth = 0.11;
      for (const [lx, lz] of [[-0.5, 0.5], [0.5, 0.5], [-0.5, -0.5], [0.5, -0.5]]) {
        ctx.beginPath(); ctx.moveTo(lx * 0.4, lz * 0.4); ctx.lineTo(lx, lz); ctx.stroke();
      }
      body(0.30, 0.52, col);
      head(-0.55, 0.19, col);
      ears(col, 0.12, -0.66, 1.2);
      eyes(0.09, -0.60, [1.0, 0.6, 0.15]);
    } else if (c.type === 'lynx') {
      const col = [0.58, 0.48, 0.32];
      legs([0.48, 0.39, 0.26]);
      ctx.strokeStyle = rgb(col);
      ctx.lineWidth = 0.11;
      ctx.beginPath(); ctx.moveTo(0, 0.45); ctx.lineTo(0.05, 0.68); ctx.stroke();
      body(0.25, 0.48, col);
      head(-0.48, 0.20, col);
      ears([0.40, 0.32, 0.20], 0.12, -0.58, 1.1);
      eyes(0.09, -0.52, [0.9, 0.95, 0.3]);
    } else if (c.type === 'leech') {
      body(0.20, 0.32, [0.16, 0.14, 0.18]);
      head(-0.25, 0.10, [0.22, 0.18, 0.24]);
    } else if (c.type === 'scorpion') {
      const col = [0.62, 0.45, 0.22];
      ctx.strokeStyle = rgb([0.50, 0.36, 0.18]);
      ctx.lineWidth = 0.07;
      for (let i = 0; i < 3; i++) {
        ctx.beginPath(); ctx.moveTo(-0.25, (i - 1) * 0.22); ctx.lineTo(-0.5, (i - 1) * 0.3); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(0.25, (i - 1) * 0.22); ctx.lineTo(0.5, (i - 1) * 0.3); ctx.stroke();
      }
      body(0.28, 0.44, col);
      head(-0.42, 0.17, col);
      head(0.42, 0.17, col);
      // The tail arcs over the back, sting forward.
      head(0.30, 0.13, shade(col, 0.9));
      head(0.02, 0.14, shade(col, 0.95));
      head(-0.28, 0.12, col);
      ctx.fillStyle = rgb([0.30, 0.20, 0.10]);
      ctx.beginPath();
      ctx.moveTo(-0.05, -0.42); ctx.lineTo(0.05, -0.42); ctx.lineTo(0, -0.58);
      ctx.closePath(); ctx.fill();
    } else {
      // hawk, wings spread, circling above.
      const flap = Math.sin(state.time * 6 + c.x) * 0.35;
      const col = [0.18, 0.16, 0.22];
      ctx.fillStyle = rgb(col);
      for (const sg of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(sg * 0.12, -0.15);
        ctx.lineTo(sg * 1.15, -0.1 + (sg > 0 ? -flap : flap) * 0.4);
        ctx.lineTo(sg * 0.95, 0.35);
        ctx.lineTo(sg * 0.12, 0.25);
        ctx.closePath();
        ctx.fill();
      }
      body(0.19, 0.5, col);
      ctx.fillStyle = rgb([0.95, 0.75, 0.3]);
      ctx.beginPath();
      ctx.moveTo(-0.08, -0.48); ctx.lineTo(0.08, -0.48); ctx.lineTo(0, -0.68);
      ctx.closePath(); ctx.fill();
      eyes(0.08, -0.38, [1.0, 0.2, 0.1]);
    }
  }

  // ---- the night lords ---------------------------------------------------------
  // Each a large flat silhouette that reads at dossier size: the Shepherd's
  // crook and lantern, the Mother's wings, the Pilgrim's stilts, the King's
  // crown.
  lordFigure(v, state) {
    const L = state.lord;
    this.shadow(v, L.x, L.z, 1.6);
    if (L.type === 'shepherd') {
      const theta = Math.atan2(state.fire.x - L.x, -(state.fire.z - L.z));
      this.at(v, L.x, L.z, theta, (ctx) => {
        ctx.fillStyle = rgb([0.30, 0.32, 0.42]);
        ctx.beginPath(); ctx.arc(0, 0, 1.2, 0, Math.PI * 2); ctx.fill(); // robe
        ctx.fillStyle = rgb([0.22, 0.22, 0.30]);
        ctx.beginPath(); ctx.arc(0, -0.55, 0.58, 0, Math.PI * 2); ctx.fill(); // hood
        ctx.fillStyle = rgb([0.88, 0.85, 0.78]);
        ctx.beginPath(); ctx.arc(0, -0.5, 0.4, 0, Math.PI * 2); ctx.fill(); // pale head
        ctx.strokeStyle = rgb([0.45, 0.35, 0.2]);
        ctx.lineWidth = 0.13;
        ctx.beginPath(); ctx.moveTo(1.05, 0.7); ctx.lineTo(1.2, -1.3); ctx.stroke(); // crook staff
        ctx.beginPath(); ctx.arc(1.05, -1.35, 0.28, Math.PI * 0.6, Math.PI * 1.9); ctx.stroke(); // crook hook
        ctx.fillStyle = rgb([0.25, 0.22, 0.18]);
        ctx.fillRect(-1.45, -0.25, 0.42, 0.5); // lantern
        ctx.fillStyle = rgb([1.0, 0.75, 0.3]);
        ctx.fillRect(-1.36, -0.16, 0.24, 0.32);
      });
    } else if (L.type === 'mother') {
      const flap = Math.sin(state.time * 2.2) * 0.25;
      this.at(v, L.x, L.z, 0, (ctx) => {
        ctx.fillStyle = rgb([0.62, 0.58, 0.66]);
        for (const sg of [-1, 1]) {
          ctx.beginPath();
          ctx.ellipse(sg * 1.95, 0, 1.55, 0.85, sg * (0.35 + flap * 0.4), 0, Math.PI * 2); // wings
          ctx.fill();
          ctx.fillStyle = rgb([0.95, 0.55, 0.2]);
          ctx.beginPath(); ctx.arc(sg * 1.95, -0.2, 0.26, 0, Math.PI * 2); ctx.fill(); // eye spots
          ctx.fillStyle = rgb([0.62, 0.58, 0.66]);
        }
        ctx.fillStyle = rgb([0.36, 0.30, 0.38]);
        ctx.beginPath(); ctx.arc(0, 0, 1.05, 0, Math.PI * 2); ctx.fill(); // round body
        ctx.fillStyle = rgb([0.42, 0.36, 0.44]);
        ctx.beginPath(); ctx.arc(0, -1.0, 0.5, 0, Math.PI * 2); ctx.fill(); // head
        ctx.strokeStyle = rgb([0.3, 0.26, 0.34]);
        ctx.lineWidth = 0.08;
        ctx.beginPath(); ctx.moveTo(-0.2, -1.3); ctx.lineTo(-0.45, -1.8); ctx.stroke(); // antennae
        ctx.beginPath(); ctx.moveTo(0.2, -1.3); ctx.lineTo(0.45, -1.8); ctx.stroke();
      });
    } else if (L.type === 'pilgrim') {
      const stride = Math.sin(state.time * 1.8) * 0.5;
      this.at(v, L.x, L.z, 0, (ctx) => {
        ctx.strokeStyle = rgb([0.38, 0.36, 0.42]);
        ctx.lineWidth = 0.15;
        ctx.beginPath(); ctx.moveTo(-0.45, 1.9); ctx.lineTo(-0.45, -0.5); ctx.stroke(); // stilt legs
        ctx.beginPath(); ctx.moveTo(0.45, 1.9 - stride * 0.3); ctx.lineTo(0.45, -0.5 - stride * 0.3); ctx.stroke();
        ctx.fillStyle = rgb([0.80, 0.76, 0.68]);
        ctx.beginPath(); ctx.ellipse(0, 0, 1.3, 1.65, 0, 0, Math.PI * 2); ctx.fill(); // bone-white cloak
        ctx.fillStyle = rgb([0.92, 0.89, 0.82]);
        ctx.beginPath(); ctx.arc(0, -1.15, 0.42, 0, Math.PI * 2); ctx.fill(); // mask head
        ctx.beginPath();
        ctx.moveTo(-0.14, -1.35); ctx.lineTo(0.14, -1.35); ctx.lineTo(0, -2.3); // long beak, tipped down
        ctx.closePath(); ctx.fill();
      });
    } else {
      // king
      const theta = Math.atan2(state.beacon.x - L.x, -(state.beacon.z - L.z));
      this.at(v, L.x, L.z, theta, (ctx) => {
        ctx.fillStyle = rgb([0.10, 0.10, 0.18]);
        ctx.beginPath(); ctx.arc(0, 0, 1.4, 0, Math.PI * 2); ctx.fill(); // black robe
        ctx.fillStyle = rgb([0.88, 0.86, 0.80]);
        ctx.beginPath(); ctx.arc(0, -0.6, 0.45, 0, Math.PI * 2); ctx.fill(); // pale face
        ctx.fillStyle = rgb([0.05, 0.05, 0.08]);
        for (const sg of [-1, 1]) {
          ctx.beginPath(); ctx.arc(sg * 0.15, -0.62, 0.06, 0, Math.PI * 2); ctx.fill(); // hollow eyes
        }
        ctx.fillStyle = rgb([1.0, 0.78, 0.25]);
        for (let i = 0; i < 5; i++) { // crown of gold spikes
          const a = -Math.PI / 2 + (i - 2) * 0.5;
          const cx = Math.cos(a) * 0.42, cy = -0.6 + Math.sin(a) * 0.42;
          ctx.beginPath();
          ctx.moveTo(cx - 0.09, cy);
          ctx.lineTo(cx + 0.09, cy);
          ctx.lineTo(cx + Math.cos(a) * 0.3, cy + Math.sin(a) * 0.3);
          ctx.closePath(); ctx.fill();
        }
        ctx.strokeStyle = rgb([0.55, 0.45, 0.2]);
        ctx.lineWidth = 0.13;
        ctx.beginPath(); ctx.moveTo(1.25, 0.6); ctx.lineTo(1.4, -1.1); ctx.stroke(); // sceptre
        ctx.fillStyle = rgb([1.0, 0.78, 0.25]);
        ctx.beginPath(); ctx.arc(1.4, -1.2, 0.17, 0, Math.PI * 2); ctx.fill();
      });
    }
  }

  // ---- the rescue ship ---------------------------------------------------------
  shipFigure(v, state) {
    const t = Math.min(1, (state.time - (state.rescueAt || state.time)) / 1 + 0.55);
    const sx = 44 - t * 28, sz = 36 - t * 8;
    const bob = Math.sin(state.time * 1.4) * 0.3;
    const ctx = this.ctx;
    // Wake: two pale lines trailing behind her.
    ctx.strokeStyle = 'rgba(220,235,250,0.35)';
    ctx.lineWidth = Math.max(1, 0.14 * v.scale);
    ctx.beginPath();
    ctx.moveTo(this.X(v, sx + 4), this.Y(v, sz + 2));
    ctx.lineTo(this.X(v, sx + 11), this.Y(v, sz + 5));
    ctx.moveTo(this.X(v, sx + 4), this.Y(v, sz - 2));
    ctx.lineTo(this.X(v, sx + 11), this.Y(v, sz - 4));
    ctx.stroke();
    this.at(v, sx, sz + bob * 0.2, 0.3, (g) => {
      g.fillStyle = rgb([0.35, 0.22, 0.12]);
      g.beginPath(); g.ellipse(0, 0, 5.6, 1.9, 0, 0, Math.PI * 2); g.fill(); // hull
      g.fillStyle = rgb([0.45, 0.3, 0.16]);
      g.beginPath(); g.ellipse(0, 0, 4.4, 1.35, 0, 0, Math.PI * 2); g.fill(); // deck
      g.fillStyle = rgb([0.95, 0.92, 0.85]);
      g.beginPath();
      g.moveTo(0.2, -0.3); g.lineTo(0.2, -3.1); g.lineTo(2.7, -0.3); // sail
      g.closePath(); g.fill();
      g.fillStyle = rgb([0.3, 0.2, 0.12]);
      g.beginPath(); g.arc(0, 0, 0.28, 0, Math.PI * 2); g.fill(); // mast base
      g.fillStyle = rgb([0.9, 0.2, 0.15]);
      g.beginPath();
      g.moveTo(0.2, -3.1); g.lineTo(1.1, -2.8); g.lineTo(0.2, -2.5); // flag
      g.closePath(); g.fill();
      g.fillStyle = rgb([1.0, 0.85, 0.4]);
      g.beginPath(); g.arc(-4.6, 0, 0.3, 0, Math.PI * 2); g.fill(); // stern lantern
    });
  }
}
