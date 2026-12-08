/**
 * Landing Page Animated 3D Orbital Hero Canvas + Live Catalogue Count Fetch
 */

const canvas = document.getElementById('heroCanvas');
const ctx = canvas.getContext('2d');

let tick = 0;

function drawHeroScene() {
  tick += 0.015;
  const w = canvas.width;
  const h = canvas.height;
  const cx = w * 0.5;
  const cy = h * 0.52;
  const rEarth = 112;

  ctx.clearRect(0, 0, w, h);

  // Stars
  for (let i = 0; i < 48; i++) {
    const sx = (((i * 199 + 19) % 991) / 991) * w;
    const sy = (((i * 353 + 61) % 977) / 977) * h;
    ctx.fillStyle = `rgba(210, 232, 255, ${0.18 + (i % 4) * 0.08})`;
    ctx.fillRect(sx, sy, 1.5, 1.5);
  }

  // Atmospheric glow
  const halo = ctx.createRadialGradient(cx - 28, cy - 28, rEarth * 0.7, cx, cy, rEarth * 1.28);
  halo.addColorStop(0, 'rgba(56, 189, 248, 0.24)');
  halo.addColorStop(1, 'rgba(56, 189, 248, 0)');
  ctx.beginPath();
  ctx.arc(cx, cy, rEarth * 1.28, 0, Math.PI * 2);
  ctx.fillStyle = halo;
  ctx.fill();

  // Earth sphere
  const earthGrad = ctx.createRadialGradient(cx - 38, cy - 38, 14, cx + 18, cy + 18, rEarth * 1.05);
  earthGrad.addColorStop(0, '#1c4d8d');
  earthGrad.addColorStop(0.55, '#0b2044');
  earthGrad.addColorStop(1, '#040a18');
  ctx.beginPath();
  ctx.arc(cx, cy, rEarth, 0, Math.PI * 2);
  ctx.fillStyle = earthGrad;
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.45)';
  ctx.stroke();

  // Rotating latitude/longitude wireframe arcs inside Earth
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, rEarth, 0, Math.PI * 2);
  ctx.clip();
  ctx.strokeStyle = 'rgba(148, 179, 224, 0.15)';
  ctx.lineWidth = 1;
  for (let lat = -50; lat <= 50; lat += 25) {
    const y = cy + Math.sin((lat * Math.PI) / 180) * rEarth;
    const rx = Math.cos((lat * Math.PI) / 180) * rEarth;
    ctx.beginPath();
    ctx.ellipse(cx, y, rx, rx * 0.2, 0, 0, Math.PI * 2);
    ctx.stroke();
  }
  for (let m = 0; m < 6; m++) {
    const ang = tick * 0.3 + (m * Math.PI) / 6;
    ctx.beginPath();
    ctx.ellipse(cx, cy, Math.abs(Math.cos(ang)) * rEarth, rEarth, 0, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();

  // Inclined orbital rings
  const orbits = [
    { rx: 185, ry: 68, rot: -0.45, color: 'rgba(56, 189, 248, 0.55)', speed: 1.0, satColor: '#38bdf8' },
    { rx: 162, ry: 54, rot: 0.78, color: 'rgba(167, 139, 250, 0.45)', speed: -1.35, satColor: '#a78bfa' },
    { rx: 205, ry: 76, rot: 0.15, color: 'rgba(52, 211, 153, 0.45)', speed: 0.8, satColor: '#34d399' }
  ];

  orbits.forEach((o, idx) => {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(o.rot);
    ctx.strokeStyle = o.color;
    ctx.lineWidth = 1.4;
    ctx.setLineDash(idx === 1 ? [5, 5] : []);
    ctx.beginPath();
    ctx.ellipse(0, 0, o.rx, o.ry, 0, 0, Math.PI * 2);
    ctx.stroke();

    // Moving satellite dot on orbit
    const theta = tick * o.speed + idx * 2.1;
    const sx = Math.cos(theta) * o.rx;
    const sy = Math.sin(theta) * o.ry;

    ctx.fillStyle = o.satColor;
    ctx.beginPath();
    ctx.arc(sx, sy, 4.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = 'rgba(255,255,255,0.22)';
    ctx.beginPath();
    ctx.arc(sx, sy, 9, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  });

  // Ascent arc rising from Earth surface
  const launchX = cx + 48;
  const launchY = cy + 36;
  ctx.fillStyle = '#f59e0b';
  ctx.beginPath();
  ctx.arc(launchX, launchY, 4, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = '#f59e0b';
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.moveTo(launchX, launchY);
  ctx.quadraticCurveTo(cx + 125, cy + 5, cx + 148, cy - 82);
  ctx.stroke();

  requestAnimationFrame(drawHeroScene);
}

drawHeroScene();

// Fetch live catalogue count for header badge
fetch('/api/presets')
  .then((r) => r.json())
  .then((data) => {
    const cs = data.catalogueSummary;
    if (cs) {
      const pill = document.getElementById('liveCatPill');
      pill.innerHTML = `<span class="pulse-dot"></span><span>${cs.validCount} Active Objects Loaded</span>`;
    }
  })
  .catch(() => {});
