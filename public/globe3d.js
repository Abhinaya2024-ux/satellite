/**
 * Upgraded Interactive 3D ECI Globe & Trajectory Renderer
 * Features atmospheric limb Fresnel glow, shaded landmasses, graticule,
 * target orbital plane ring, pulsing launch-site beacon, glowing 3-DOF ascent arc,
 * catalogue orbits, and closest-approach TCA vector callout.
 */

const R_EARTH = 6378.137;
const DEG2RAD = Math.PI / 180;

// Refined continental & island polygons (lon, lat)
const CONTINENT_POLYGONS = [
  // Eurasia (with sharper India, Arabian Peninsula, SE Asia, Kamchatka, Europe)
  [
    [-9, 37], [-9, 43], [-2, 43], [-4, 48], [2, 51], [8, 54], [10, 58], [5, 61], [15, 69], [28, 71],
    [42, 68], [60, 70], [74, 73], [104, 77], [135, 72], [170, 66], [162, 56], [142, 54], [132, 43],
    [126, 35], [122, 39], [118, 38], [121, 31], [117, 23], [109, 20], [106, 10], [103, 2], [100, 7],
    [97, 16], [91, 22], [86, 20], [80.3, 13.7], [79.8, 9.3], [77.5, 8.1], [75.5, 11.5], [72.8, 19.0],
    [68.5, 23.5], [62, 25], [56, 26], [51, 25], [56, 22], [53, 16], [44, 13], [35, 29], [33, 31],
    [35, 36], [27, 37], [24, 38], [19, 40], [14, 41], [12, 44], [7, 43], [3, 41], [-5, 36], [-9, 37]
  ],
  // Sri Lanka
  [[80.0, 9.6], [81.8, 7.6], [80.5, 6.0], [79.7, 7.8], [80.0, 9.6]],
  // Japan
  [[130, 32], [136, 34], [141, 38], [145, 44], [140, 41], [135, 36], [130, 32]],
  // UK & Ireland
  [[-5, 50], [1.5, 51], [1, 55], [-3, 58], [-6, 56], [-5, 50]],
  // Africa
  [
    [-17, 15], [-16, 24], [-6, 36], [10, 37], [22, 33], [32, 31], [39, 20], [43, 12], [51, 12],
    [45, 2], [40, -10], [40, -18], [34, -26], [28, -33], [19, -35], [15, -24], [12, -12], [9, 4],
    [2, 6], [-8, 5], [-17, 15]
  ],
  // Madagascar
  [[44, -25], [47, -25], [50, -14], [47, -13], [44, -20], [44, -25]],
  // Australia
  [[114, -22], [122, -17], [131, -12], [137, -14], [142, -11], [149, -20], [153, -27], [150, -37], [140, -38], [131, -32], [116, -34], [114, -22]],
  // North America
  [
    [-166, 65], [-156, 71], [-132, 70], [-95, 70], [-78, 63], [-64, 59], [-55, 52], [-66, 45],
    [-75, 36], [-81, 25], [-84, 30], [-90, 29], [-97, 26], [-96, 19], [-88, 21], [-83, 10],
    [-86, 12], [-96, 16], [-106, 21], [-115, 30], [-124, 42], [-125, 49], [-140, 60], [-166, 65]
  ],
  // South America
  [
    [-79, 9], [-72, 12], [-62, 10], [-50, 1], [-35, -6], [-39, -18], [-44, -23], [-53, -34],
    [-64, -42], [-68, -54], [-74, -52], [-73, -40], [-71, -20], [-81, -5], [-79, 9]
  ],
  // Greenland
  [[-52, 60], [-42, 60], [-22, 72], [-26, 82], [-56, 82], [-68, 76], [-52, 60]]
];

function gmstRadFromMs(ms) {
  const jd = ms / 86400000 + 2440587.5;
  const T = (jd - 2451545.0) / 36525.0;
  let gmstSec =
    67310.54841 +
    (876600 * 3600 + 8640184.812866) * T +
    0.093104 * T * T -
    6.2e-6 * T * T * T;
  gmstSec = ((gmstSec % 86400) + 86400) % 86400;
  return (gmstSec / 86400) * Math.PI * 2;
}

export class Globe3D {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.yaw = -2.1;
    this.pitch = 0.25;
    this.zoom = 1.08;
    this.velYaw = 0;
    this.velPitch = 0;
    this.autoRotate = true;
    this.showCatalogue = true;
    this.showTargetPlane = true;

    this.site = { latDeg: 13.7199, lonDeg: 80.2304 };
    this.targetOrbit = { altitudeKm: 500, inclinationDeg: 97.4, raanDeg: 75 };
    this.trajectory = [];
    this.catalogueOrbits = [];
    this.closestApproach = null;
    this.currentIndex = 0;
    this._tick = 0;

    this._dragging = false;
    this._lastX = 0;
    this._lastY = 0;
    this._bindEvents();
    this._resize();
    window.addEventListener('resize', () => this._resize());
    this._loop();
  }

  _resize() {
    const rect = this.canvas.parentElement.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.max(320, Math.floor(rect.width * dpr));
    this.canvas.height = Math.max(260, Math.floor(rect.height * dpr));
    this.dpr = dpr;
  }

  _bindEvents() {
    this.canvas.addEventListener('mousedown', (e) => {
      this._dragging = true;
      this.velYaw = 0;
      this.velPitch = 0;
      this._lastX = e.clientX;
      this._lastY = e.clientY;
    });
    window.addEventListener('mouseup', () => {
      this._dragging = false;
    });
    window.addEventListener('mousemove', (e) => {
      if (!this._dragging) return;
      const dx = e.clientX - this._lastX;
      const dy = e.clientY - this._lastY;
      this._lastX = e.clientX;
      this._lastY = e.clientY;
      this.velYaw = dx * 0.0075;
      this.velPitch = dy * 0.0075;
      this.yaw += this.velYaw;
      this.pitch = Math.max(-1.45, Math.min(1.45, this.pitch + this.velPitch));
    });
    this.canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.zoom = Math.max(0.55, Math.min(3.2, this.zoom * (e.deltaY > 0 ? 0.92 : 1.09)));
      },
      { passive: false }
    );
  }

  focusOnSite() {
    const activeSample = this.trajectory[this.currentIndex] || this.trajectory[0];
    const epochMs = activeSample ? activeSample.timeMs : Date.now();
    const gmst = gmstRadFromMs(epochMs);
    const siteLonEci = this.site.lonDeg * DEG2RAD + gmst;
    // Rotate yaw so siteLonEci faces viewer (+Y camera depth axis)
    this.yaw = Math.PI / 2 - siteLonEci;
    this.pitch = this.site.latDeg * DEG2RAD;
    this.zoom = 1.25;
  }

  resetCamera() {
    this.yaw = -2.1;
    this.pitch = 0.25;
    this.zoom = 1.08;
    this.velYaw = 0;
    this.velPitch = 0;
  }

  setSceneData({ site, targetOrbit, trajectory, catalogueOrbits, closestApproach }) {
    if (site) this.site = site;
    if (targetOrbit) this.targetOrbit = targetOrbit;
    this.trajectory = trajectory || [];
    this.catalogueOrbits = catalogueOrbits || [];
    this.closestApproach = closestApproach || null;
    this.currentIndex = Math.min(this.currentIndex, Math.max(0, this.trajectory.length - 1));
  }

  setCurrentIndex(idx) {
    this.currentIndex = Math.max(0, Math.min(Math.max(0, this.trajectory.length - 1), idx));
  }

  _project(eciKm) {
    const cy = Math.cos(this.yaw);
    const sy = Math.sin(this.yaw);
    const cp = Math.cos(this.pitch);
    const sp = Math.sin(this.pitch);

    const x1 = eciKm[0] * cy - eciKm[1] * sy;
    const y1 = eciKm[0] * sy + eciKm[1] * cy;
    const z1 = eciKm[2];

    const xCam = x1;
    const yCam = z1 * cp - y1 * sp;
    const zCam = z1 * sp + y1 * cp;

    const w = this.canvas.width;
    const h = this.canvas.height;
    const scale = (Math.min(w, h) * 0.31 * this.zoom) / R_EARTH;
    const persp = 1 / (1 - zCam / (R_EARTH * 7.5));

    return {
      x: w * 0.5 + xCam * scale * persp,
      y: h * 0.5 - yCam * scale * persp,
      depth: zCam,
      scale
    };
  }

  _ecefToEci(lonDeg, latDeg, gmstRad, altKm = 0) {
    const r = R_EARTH + altKm;
    const lat = latDeg * DEG2RAD;
    const lon = lonDeg * DEG2RAD + gmstRad;
    return [
      r * Math.cos(lat) * Math.cos(lon),
      r * Math.cos(lat) * Math.sin(lon),
      r * Math.sin(lat)
    ];
  }

  _loop() {
    this._tick++;
    if (!this._dragging) {
      if (Math.abs(this.velYaw) > 0.0001 || Math.abs(this.velPitch) > 0.0001) {
        this.yaw += this.velYaw;
        this.pitch = Math.max(-1.45, Math.min(1.45, this.pitch + this.velPitch));
        this.velYaw *= 0.92;
        this.velPitch *= 0.92;
      } else if (this.autoRotate) {
        this.yaw += 0.0014;
      }
    }
    this._render();
    requestAnimationFrame(() => this._loop());
  }

  _drawOrbitLoop(points, strokeStyle, lineWidth, centerProj, earthRadiusPx, dashed = false) {
    const ctx = this.ctx;
    ctx.save();
    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth = lineWidth * this.dpr;
    if (dashed) ctx.setLineDash([5 * this.dpr, 5 * this.dpr]);

    ctx.beginPath();
    let started = false;
    for (const pt of points) {
      const p = this._project(pt);
      const occluded =
        p.depth < 0 && Math.hypot(p.x - centerProj.x, p.y - centerProj.y) < earthRadiusPx * 0.995;
      if (!occluded) {
        if (!started) {
          ctx.moveTo(p.x, p.y);
          started = true;
        } else {
          ctx.lineTo(p.x, p.y);
        }
      } else {
        started = false;
      }
    }
    ctx.stroke();
    ctx.restore();
  }

  _render() {
    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;
    ctx.clearRect(0, 0, w, h);

    // Subtle multi-depth starfield
    for (let i = 0; i < 65; i++) {
      const sx = (((i * 211 + 37) % 997) / 997) * w;
      const sy = (((i * 397 + 83) % 991) / 991) * h;
      const alpha = 0.15 + ((i * 29) % 5) * 0.08;
      ctx.fillStyle = `rgba(210, 230, 255, ${alpha})`;
      const size = ((i % 3) === 0 ? 1.6 : 1.1) * this.dpr;
      ctx.fillRect(sx, sy, size, size);
    }

    const activeSample = this.trajectory[this.currentIndex] || this.trajectory[0];
    const epochMs = activeSample ? activeSample.timeMs : Date.now();
    const gmst = gmstRadFromMs(epochMs);

    const centerProj = this._project([0, 0, 0]);
    const earthRadiusPx = R_EARTH * centerProj.scale;

    // Outer atmospheric halo
    const haloGrad = ctx.createRadialGradient(
      centerProj.x - earthRadiusPx * 0.28,
      centerProj.y - earthRadiusPx * 0.28,
      earthRadiusPx * 0.72,
      centerProj.x,
      centerProj.y,
      earthRadiusPx * 1.16
    );
    haloGrad.addColorStop(0, 'rgba(56, 189, 248, 0.18)');
    haloGrad.addColorStop(0.55, 'rgba(56, 189, 248, 0.10)');
    haloGrad.addColorStop(1, 'rgba(56, 189, 248, 0)');
    ctx.beginPath();
    ctx.arc(centerProj.x, centerProj.y, earthRadiusPx * 1.16, 0, Math.PI * 2);
    ctx.fillStyle = haloGrad;
    ctx.fill();

    // Ocean sphere shading (directional sun-lit gradient)
    const sphereGrad = ctx.createRadialGradient(
      centerProj.x - earthRadiusPx * 0.36,
      centerProj.y - earthRadiusPx * 0.34,
      earthRadiusPx * 0.08,
      centerProj.x + earthRadiusPx * 0.15,
      centerProj.y + earthRadiusPx * 0.15,
      earthRadiusPx * 1.05
    );
    sphereGrad.addColorStop(0, '#163b72');
    sphereGrad.addColorStop(0.55, '#0b1e40');
    sphereGrad.addColorStop(1, '#040a18');

    ctx.beginPath();
    ctx.arc(centerProj.x, centerProj.y, earthRadiusPx, 0, Math.PI * 2);
    ctx.fillStyle = sphereGrad;
    ctx.fill();

    // Clip Earth surface details inside globe disk
    ctx.save();
    ctx.beginPath();
    ctx.arc(centerProj.x, centerProj.y, earthRadiusPx, 0, Math.PI * 2);
    ctx.clip();

    // Graticule
    ctx.lineWidth = 0.65 * this.dpr;
    ctx.strokeStyle = 'rgba(148, 179, 224, 0.12)';
    for (let lat = -60; lat <= 60; lat += 30) {
      ctx.beginPath();
      let started = false;
      for (let lon = -180; lon <= 180; lon += 8) {
        const p = this._project(this._ecefToEci(lon, lat, gmst));
        if (p.depth > -200) {
          if (!started) { ctx.moveTo(p.x, p.y); started = true; }
          else ctx.lineTo(p.x, p.y);
        } else {
          started = false;
        }
      }
      ctx.stroke();
    }
    for (let lon = -180; lon < 180; lon += 30) {
      ctx.beginPath();
      let started = false;
      for (let lat = -85; lat <= 85; lat += 6) {
        const p = this._project(this._ecefToEci(lon, lat, gmst));
        if (p.depth > -200) {
          if (!started) { ctx.moveTo(p.x, p.y); started = true; }
          else ctx.lineTo(p.x, p.y);
        } else {
          started = false;
        }
      }
      ctx.stroke();
    }

    // Filled landmasses & glowing coastlines
    ctx.lineWidth = 1.15 * this.dpr;
    ctx.strokeStyle = 'rgba(52, 211, 153, 0.55)';
    ctx.fillStyle = 'rgba(20, 72, 82, 0.42)';
    for (const poly of CONTINENT_POLYGONS) {
      ctx.beginPath();
      let visiblePts = 0;
      let started = false;
      for (const [lon, lat] of poly) {
        const p = this._project(this._ecefToEci(lon, lat, gmst));
        if (p.depth > 0) visiblePts++;
        if (p.depth > -900) {
          if (!started) { ctx.moveTo(p.x, p.y); started = true; }
          else ctx.lineTo(p.x, p.y);
        } else {
          started = false;
        }
      }
      if (visiblePts >= 2) {
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
    }
    ctx.restore();

    // Globe rim stroke
    ctx.beginPath();
    ctx.arc(centerProj.x, centerProj.y, earthRadiusPx, 0, Math.PI * 2);
    ctx.lineWidth = 1.4 * this.dpr;
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.45)';
    ctx.stroke();

    // Target orbital plane ring (dashed cyan)
    if (this.showTargetPlane && this.targetOrbit) {
      const rTgt = R_EARTH + (this.targetOrbit.altitudeKm || 500);
      const inc = (this.targetOrbit.inclinationDeg || 97.4) * DEG2RAD;
      const raan = (this.targetOrbit.raanDeg || 75) * DEG2RAD;
      const planePts = [];
      for (let u = 0; u <= 360; u += 5) {
        const ur = u * DEG2RAD;
        const x = rTgt * (Math.cos(raan) * Math.cos(ur) - Math.sin(raan) * Math.sin(ur) * Math.cos(inc));
        const y = rTgt * (Math.sin(raan) * Math.cos(ur) + Math.cos(raan) * Math.sin(ur) * Math.cos(inc));
        const z = rTgt * (Math.sin(ur) * Math.sin(inc));
        planePts.push([x, y, z]);
      }
      this._drawOrbitLoop(planePts, 'rgba(56, 189, 248, 0.25)', 1.1, centerProj, earthRadiusPx, true);
    }

    // Catalogue satellites
    let closestSatPoint = null;
    if (this.showCatalogue) {
      for (const sat of this.catalogueOrbits) {
        const isClosest = this.closestApproach && this.closestApproach.noradId === sat.noradId;
        const stroke = isClosest
          ? 'rgba(251, 113, 133, 0.72)'
          : sat.isStale
          ? 'rgba(245, 158, 11, 0.26)'
          : 'rgba(167, 139, 250, 0.22)';

        this._drawOrbitLoop(sat.points, stroke, isClosest ? 1.7 : 0.85, centerProj, earthRadiusPx, false);

        if (sat.points.length > 0) {
          const frac = this.trajectory.length > 1 ? this.currentIndex / (this.trajectory.length - 1) : 0;
          const idx = Math.min(sat.points.length - 1, Math.floor(frac * (sat.points.length - 1)));
          const satEci = sat.points[idx];
          if (isClosest) closestSatPoint = satEci;

          const mp = this._project(satEci);
          const occ = mp.depth < 0 && Math.hypot(mp.x - centerProj.x, mp.y - centerProj.y) < earthRadiusPx;
          if (!occ) {
            ctx.fillStyle = isClosest ? '#fb7185' : sat.isStale ? '#f59e0b' : '#a78bfa';
            ctx.beginPath();
            ctx.arc(mp.x, mp.y, (isClosest ? 4.4 : 2.3) * this.dpr, 0, Math.PI * 2);
            ctx.fill();
            if (isClosest) {
              ctx.font = `600 ${10 * this.dpr}px "Segoe UI", sans-serif`;
              ctx.fillStyle = '#fecdd3';
              ctx.fillText(sat.name, mp.x + 8 * this.dpr, mp.y - 6 * this.dpr);
            }
          }
        }
      }
    }

    // Launch site pulsing beacon
    const siteEci = this._ecefToEci(this.site.lonDeg, this.site.latDeg, gmst, 0);
    const siteProj = this._project(siteEci);
    if (siteProj.depth > -200) {
      const pulse = 5 + Math.sin(this._tick * 0.08) * 3;
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.55)';
      ctx.lineWidth = 1.2 * this.dpr;
      ctx.beginPath();
      ctx.arc(siteProj.x, siteProj.y, pulse * this.dpr, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = '#f59e0b';
      ctx.beginPath();
      ctx.arc(siteProj.x, siteProj.y, 4.2 * this.dpr, 0, Math.PI * 2);
      ctx.fill();

      ctx.font = `600 ${10 * this.dpr}px "Segoe UI", sans-serif`;
      ctx.fillStyle = '#fde68a';
      ctx.fillText('LAUNCH SITE', siteProj.x + 8 * this.dpr, siteProj.y + 3 * this.dpr);
    }

    // Candidate ascent & orbital coast trajectory
    if (this.trajectory.length > 1) {
      const phaseColor = {
        'ascent-stage1': '#f59e0b',
        'ascent-stage2': '#38bdf8',
        'insertion': '#ffffff',
        'orbit-coast': '#34d399'
      };

      for (let i = 1; i < this.trajectory.length; i++) {
        const prev = this.trajectory[i - 1];
        const curr = this.trajectory[i];
        const p1 = this._project(prev.r);
        const p2 = this._project(curr.r);
        const occ = p2.depth < 0 && Math.hypot(p2.x - centerProj.x, p2.y - centerProj.y) < earthRadiusPx * 0.995;
        if (occ) continue;

        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.lineWidth = (curr.phase === 'orbit-coast' ? 2.2 : 3.4) * this.dpr;
        ctx.strokeStyle = phaseColor[curr.phase] || '#38bdf8';
        ctx.stroke();
      }

      if (activeSample) {
        const sp = this._project(activeSample.r);
        // Active spacecraft glow
        ctx.fillStyle = 'rgba(56, 189, 248, 0.28)';
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, 9 * this.dpr, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, 4.8 * this.dpr, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 2 * this.dpr;
        ctx.stroke();

        // Conjunction vector line from spacecraft to closest object
        if (closestSatPoint && this.closestApproach) {
          const cp = this._project(closestSatPoint);
          ctx.save();
          ctx.strokeStyle = 'rgba(251, 113, 133, 0.72)';
          ctx.lineWidth = 1.2 * this.dpr;
          ctx.setLineDash([4 * this.dpr, 4 * this.dpr]);
          ctx.beginPath();
          ctx.moveTo(sp.x, sp.y);
          ctx.lineTo(cp.x, cp.y);
          ctx.stroke();
          ctx.restore();
        }
      }
    }
  }
}
