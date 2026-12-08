import { Globe3D } from '/globe3d.js';

const SCENARIOS = {
  sriharikota_sso: {
    siteId: 'sriharikota',
    targetAltitudeKm: 500,
    targetInclinationDeg: 97.4,
    targetRaanDeg: 75,
    vehicleId: 'pslv_class',
    dSafeKm: 25
  },
  cape_iss: {
    siteId: 'cape_canaveral',
    targetAltitudeKm: 420,
    targetInclinationDeg: 51.64,
    targetRaanDeg: 184,
    vehicleId: 'lvm3_class',
    dSafeKm: 25
  },
  kourou_polar: {
    siteId: 'kourou',
    targetAltitudeKm: 700,
    targetInclinationDeg: 98.2,
    targetRaanDeg: 68,
    vehicleId: 'sslv_class',
    dSafeKm: 25
  }
};

const els = {
  siteSelect: document.getElementById('siteSelect'),
  latDeg: document.getElementById('latDeg'),
  lonDeg: document.getElementById('lonDeg'),
  minAzDeg: document.getElementById('minAzDeg'),
  maxAzDeg: document.getElementById('maxAzDeg'),
  targetAltKm: document.getElementById('targetAltKm'),
  targetIncDeg: document.getElementById('targetIncDeg'),
  targetRaanDeg: document.getElementById('targetRaanDeg'),
  windowHours: document.getElementById('windowHours'),
  launchStartIso: document.getElementById('launchStartIso'),
  vehicleSelect: document.getElementById('vehicleSelect'),
  dSafeKm: document.getElementById('dSafeKm'),
  mcSamples: document.getElementById('mcSamples'),
  sigmaTimeS: document.getElementById('sigmaTimeS'),
  sigmaPosKm: document.getElementById('sigmaPosKm'),
  wFuel: document.getElementById('wFuel'),
  wIns: document.getElementById('wIns'),
  wSep: document.getElementById('wSep'),
  w1Val: document.getElementById('w1Val'),
  w2Val: document.getElementById('w2Val'),
  w3Val: document.getElementById('w3Val'),
  runSimBtn: document.getElementById('runSimBtn'),
  refreshCatBtn: document.getElementById('refreshCatBtn'),
  runValBtn: document.getElementById('runValBtn'),
  exportReportBtn: document.getElementById('exportReportBtn'),
  catalogueBadge: document.getElementById('catalogueBadge'),
  runtimeBadge: document.getElementById('runtimeBadge'),
  globeCanvas: document.getElementById('globeCanvas'),
  playPauseBtn: document.getElementById('playPauseBtn'),
  speedBtn: document.getElementById('speedBtn'),
  focusSiteBtn: document.getElementById('focusSiteBtn'),
  resetCamBtn: document.getElementById('resetCamBtn'),
  autoRotateChk: document.getElementById('autoRotateChk'),
  showCatChk: document.getElementById('showCatChk'),
  showPlaneChk: document.getElementById('showPlaneChk'),
  timeScrubber: document.getElementById('timeScrubber'),
  timelineLabel: document.getElementById('timelineLabel'),
  hudTime: document.getElementById('hudTime'),
  hudAlt: document.getElementById('hudAlt'),
  hudSpeed: document.getElementById('hudSpeed'),
  hudQ: document.getElementById('hudQ'),
  hudPhase: document.getElementById('hudPhase'),
  hudClosestObj: document.getElementById('hudClosestObj'),
  hudClosestDist: document.getElementById('hudClosestDist')
};

const globe = new Globe3D(els.globeCanvas);
let presetsData = null;
let lastSim = null;
let activeTraj = [];
let playTimer = null;
let playbackSpeed = 1;

// Tabs switching
document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.tab-content').forEach((c) => c.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById(`tab-${btn.dataset.tab}`).classList.add('active');
  });
});

function applyScenarioPreset(scenarioKey) {
  const preset = SCENARIOS[scenarioKey];
  if (!preset || !presetsData) return false;
  document.querySelectorAll('.chip-btn').forEach((c) => {
    c.classList.toggle('active', c.dataset.scenario === scenarioKey);
  });

  els.siteSelect.value = preset.siteId;
  const site = presetsData.sites[preset.siteId];
  if (site) {
    els.latDeg.value = site.latDeg;
    els.lonDeg.value = site.lonDeg;
    els.minAzDeg.value = site.minAzimuthDeg;
    els.maxAzDeg.value = site.maxAzimuthDeg;
  }
  els.targetAltKm.value = preset.targetAltitudeKm;
  els.targetIncDeg.value = preset.targetInclinationDeg;
  els.targetRaanDeg.value = preset.targetRaanDeg;
  els.vehicleSelect.value = preset.vehicleId;
  els.dSafeKm.value = preset.dSafeKm;
  return true;
}

// Scenario quick-switch chips
document.querySelectorAll('.chip-btn').forEach((chip) => {
  chip.addEventListener('click', async () => {
    if (!applyScenarioPreset(chip.dataset.scenario)) return;
    await runSimulation();
    globe.focusOnSite();
  });
});

// Weight slider labels
[
  [els.wFuel, els.w1Val],
  [els.wIns, els.w2Val],
  [els.wSep, els.w3Val]
].forEach(([slider, label]) => {
  slider.addEventListener('input', () => {
    label.textContent = Number(slider.value).toFixed(2);
  });
});

els.autoRotateChk.addEventListener('change', () => {
  globe.autoRotate = els.autoRotateChk.checked;
});
els.showCatChk.addEventListener('change', () => {
  globe.showCatalogue = els.showCatChk.checked;
});
els.showPlaneChk.addEventListener('change', () => {
  globe.showTargetPlane = els.showPlaneChk.checked;
});
els.focusSiteBtn.addEventListener('click', () => globe.focusOnSite());
els.resetCamBtn.addEventListener('click', () => globe.resetCamera());

els.speedBtn.addEventListener('click', () => {
  const speeds = [1, 3, 8];
  playbackSpeed = speeds[(speeds.indexOf(playbackSpeed) + 1) % speeds.length];
  els.speedBtn.textContent = `${playbackSpeed}×`;
});

els.timeScrubber.addEventListener('input', () => {
  const idx = Number(els.timeScrubber.value);
  updateTimelineHud(idx);
});

els.playPauseBtn.addEventListener('click', () => {
  if (playTimer) {
    clearInterval(playTimer);
    playTimer = null;
    els.playPauseBtn.textContent = '▶ Play';
    return;
  }
  if (!activeTraj.length) return;
  els.playPauseBtn.textContent = '⏸ Pause';
  playTimer = setInterval(() => {
    let idx = Number(els.timeScrubber.value) + playbackSpeed;
    if (idx >= activeTraj.length) idx = 0;
    els.timeScrubber.value = String(idx);
    updateTimelineHud(idx);
  }, 55);
});

els.exportReportBtn.addEventListener('click', () => {
  if (!lastSim) return;
  const blob = new Blob([JSON.stringify(lastSim, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `aarohan-report-${lastSim.recommended.windowId}.json`;
  a.click();
  URL.revokeObjectURL(url);
});

function updateTimelineHud(idx) {
  globe.setCurrentIndex(idx);
  const s = activeTraj[idx];
  if (!s) return;
  els.hudTime.textContent = `${s.tS.toFixed(0)} s`;
  els.hudAlt.textContent = `${s.altKm.toFixed(1)} km`;
  els.hudSpeed.textContent = `${s.speedKmS.toFixed(2)} km/s`;
  els.hudQ.textContent = `${s.qKpa.toFixed(1)} kPa`;
  els.hudPhase.textContent = s.phase;
  els.timelineLabel.textContent = `T+${s.tS.toFixed(0)} s`;
}

function gatherMissionInput() {
  return {
    siteId: els.siteSelect.value,
    latDeg: Number(els.latDeg.value),
    lonDeg: Number(els.lonDeg.value),
    minAzimuthDeg: Number(els.minAzDeg.value),
    maxAzimuthDeg: Number(els.maxAzDeg.value),
    targetAltitudeKm: Number(els.targetAltKm.value),
    targetInclinationDeg: Number(els.targetIncDeg.value),
    targetRaanDeg: Number(els.targetRaanDeg.value),
    windowDurationHours: Number(els.windowHours.value),
    launchStartIso: els.launchStartIso.value.trim(),
    vehicleId: els.vehicleSelect.value,
    dSafeKm: Number(els.dSafeKm.value),
    monteCarloSamples: Number(els.mcSamples.value),
    launchTimeSigmaS: Number(els.sigmaTimeS.value),
    insertionPosSigmaKm: Number(els.sigmaPosKm.value),
    weights: {
      fuel: Number(els.wFuel.value),
      insertion: Number(els.wIns.value),
      separation: Number(els.wSep.value)
    }
  };
}

async function loadPresets() {
  const res = await fetch('/api/presets');
  presetsData = await res.json();

  Object.values(presetsData.sites).forEach((s) => {
    const opt = document.createElement('option');
    opt.value = s.id;
    opt.textContent = s.name;
    els.siteSelect.appendChild(opt);
  });

  Object.values(presetsData.vehicles).forEach((v) => {
    const opt = document.createElement('option');
    opt.value = v.id;
    opt.textContent = v.name;
    els.vehicleSelect.appendChild(opt);
  });

  const d = presetsData.defaultMission;
  els.siteSelect.value = d.siteId;
  els.latDeg.value = d.latDeg;
  els.lonDeg.value = d.lonDeg;
  els.minAzDeg.value = d.minAzimuthDeg;
  els.maxAzDeg.value = d.maxAzimuthDeg;
  els.targetAltKm.value = d.targetAltitudeKm;
  els.targetIncDeg.value = d.targetInclinationDeg;
  els.targetRaanDeg.value = d.targetRaanDeg;
  els.windowHours.value = d.windowDurationHours;
  els.launchStartIso.value = d.launchStartIso;
  els.vehicleSelect.value = d.vehicleId;
  els.dSafeKm.value = d.dSafeKm;
  els.mcSamples.value = d.monteCarloSamples;
  els.sigmaTimeS.value = d.launchTimeSigmaS;
  els.sigmaPosKm.value = d.insertionPosSigmaKm;

  els.siteSelect.addEventListener('change', () => {
    const s = presetsData.sites[els.siteSelect.value];
    if (s) {
      els.latDeg.value = s.latDeg;
      els.lonDeg.value = s.lonDeg;
      els.minAzDeg.value = s.minAzimuthDeg;
      els.maxAzDeg.value = s.maxAzimuthDeg;
    }
  });

  const cs = presetsData.catalogueSummary;
  setCatalogueBadge(`Catalogue: ${cs.validCount} objs (${cs.staleCount} stale)`);
  renderCatalogueTable(presetsData.cataloguePreview);
}

function setCatalogueBadge(text) {
  els.catalogueBadge.innerHTML = `<span class="pulse-dot"></span><span>${text}</span>`;
}

async function runSimulation() {
  els.runSimBtn.disabled = true;
  els.runtimeBadge.textContent = 'Running 8-block pipeline...';
  try {
    const res = await fetch('/api/simulate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(gatherMissionInput())
    });
    const data = await res.json();
    if (!data.ok) {
      alert(data.error || 'Simulation error');
      els.runtimeBadge.textContent = 'Infeasible geometry';
      return;
    }
    lastSim = data;
    renderSimulation(data);
    els.runtimeBadge.textContent = `Solved in ${data.runtimeMs} ms`;
    const cs = data.catalogueSummary;
    setCatalogueBadge(`Catalogue: ${cs.validCount} objs (${cs.staleCount} stale • ${cs.sourceType})`);
  } finally {
    els.runSimBtn.disabled = false;
  }
}

function renderSimulation(data) {
  const rec = data.recommended;
  document.getElementById('kpiWindow').textContent = rec.windowId;
  document.getElementById('kpiWindowSub').textContent = `${rec.launchTimeIso.slice(11, 19)} UTC • Az ${rec.azimuthDeg}°`;

  document.getElementById('kpiSep').textContent = `${rec.minSeparationKm} km`;
  document.getElementById('kpiSepSub').textContent = rec.closestObject ? `Near ${rec.closestObject.name}` : 'Clear';

  document.getElementById('kpiIns').textContent = rec.insertionError.toFixed(2);
  document.getElementById('kpiInsSub').textContent = `${rec.achievedElements.perigeeAltKm}×${rec.achievedElements.apogeeAltKm} km @ ${rec.achievedElements.inclinationDeg}°`;

  document.getElementById('kpiFuel').textContent = `${(rec.propellantUsedKg / 1000).toFixed(2)} t`;
  document.getElementById('kpiFuelSub').textContent = `Max-q ${rec.maxQKpa} kPa`;

  document.getElementById('kpiMc').textContent = `${(rec.monteCarlo.pViol * 100).toFixed(1)}% / ${(data.mcStability.stabilityS * 100).toFixed(0)}%`;
  document.getElementById('kpiMcSub').textContent = `P_viol / Stability S (${rec.monteCarlo.samplesCount} runs)`;

  // Explainability
  document.getElementById('explainHeadline').textContent = data.explanation.headline;
  fillList('explainReasons', data.explanation.reasons);
  fillList('explainAssumptions', data.explanation.assumptions);
  fillList('explainLimitations', data.explanation.limitations);

  // Baselines Table
  const bBody = document.querySelector('#baselinesTable tbody');
  bBody.innerHTML = '';
  [
    ['AAROHAN (Uncertainty-Aware)', rec, true],
    ['B1: First Feasible (No COLA)', data.baselines.B1_firstFeasible, false],
    ['B2: Min Fuel (No COLA)', data.baselines.B2_minFuel, false],
    ['B3: Deterministic Screening', data.baselines.B3_deterministic, false]
  ].forEach(([label, c, highlight]) => {
    if (!c) return;
    const tr = document.createElement('tr');
    if (highlight) tr.className = 'selected-row';
    tr.innerHTML = `
      <td><strong>${label}</strong></td>
      <td class="mono">${c.windowId}</td>
      <td class="mono">${c.launchTimeIso.slice(0, 19)}Z</td>
      <td class="mono">${(c.propellantUsedKg / 1000).toFixed(2)}</td>
      <td class="mono">${c.insertionError}</td>
      <td class="mono">${c.minSeparationKm}</td>
      <td class="mono">${c.monteCarlo ? (c.monteCarlo.pViol * 100).toFixed(1) : '—'}</td>
      <td class="mono">${c.costJ}</td>
    `;
    bBody.appendChild(tr);
  });

  // Candidates Table
  const cBody = document.querySelector('#candidatesTable tbody');
  cBody.innerHTML = '';
  data.candidates.forEach((c) => {
    const tr = document.createElement('tr');
    if (c.candidateId === rec.candidateId) tr.className = 'selected-row';
    const statusPill = c.constraintsPassed
      ? '<span class="pill ok">FEASIBLE</span>'
      : c.vehicleConstraintsPassed
      ? '<span class="pill warn">SEP VIOL</span>'
      : '<span class="pill bad">CONSTR FAIL</span>';
    const paretoBadge = c.isParetoOptimal ? ' <span class="pill pareto">PARETO</span>' : '';

    tr.innerHTML = `
      <td class="mono">${c.candidateId}${paretoBadge}</td>
      <td class="mono">${c.windowId}</td>
      <td class="mono">${c.pitchOverDeg}</td>
      <td class="mono">${c.achievedElements.perigeeAltKm}×${c.achievedElements.apogeeAltKm}</td>
      <td class="mono">${c.achievedElements.inclinationDeg}</td>
      <td class="mono">${(c.propellantUsedKg / 1000).toFixed(2)}</td>
      <td class="mono">${c.insertionError}</td>
      <td class="mono">${c.minSeparationKm}</td>
      <td>${c.closestObject ? c.closestObject.name : '—'}</td>
      <td>${statusPill}</td>
      <td class="mono">${c.costJ}</td>
    `;
    tr.addEventListener('click', () => {
      if (data.viewerTrajectories[c.candidateId]) {
        selectCandidateForGlobe(c, data);
        cBody.querySelectorAll('tr').forEach((r) => r.classList.remove('selected-row'));
        tr.classList.add('selected-row');
      }
    });
    cBody.appendChild(tr);
  });

  selectCandidateForGlobe(rec, data);
  drawSeparationChart(rec.separationTimeline || [], data.mission.dSafeKm);
  drawParetoChart(data.candidates, rec.candidateId);
  drawMcHistogram(rec.monteCarlo.dMinSamples || [], data.mission.dSafeKm);
}

function selectCandidateForGlobe(cand, data) {
  const traj =
    data.viewerTrajectories[cand.candidateId] ||
    data.viewerTrajectories[data.recommended.candidateId] ||
    [];
  activeTraj = traj;
  els.timeScrubber.max = String(Math.max(0, traj.length - 1));
  els.timeScrubber.value = String(Math.min(traj.length - 1, Math.floor(traj.length * 0.2)));

  els.hudClosestObj.textContent = cand.closestObject ? cand.closestObject.name : 'No Objects';
  els.hudClosestDist.textContent = `${cand.minSeparationKm} km (d_safe ${data.mission.dSafeKm} km)`;

  globe.setSceneData({
    site: { latDeg: data.mission.latDeg, lonDeg: data.mission.lonDeg },
    targetOrbit: {
      altitudeKm: data.mission.targetAltitudeKm,
      inclinationDeg: data.mission.targetInclinationDeg,
      raanDeg: data.mission.targetRaanDeg
    },
    trajectory: traj,
    catalogueOrbits: data.catalogueOrbitsViz,
    closestApproach: cand.closestObject
  });
  updateTimelineHud(Number(els.timeScrubber.value));
}

function fillList(id, items) {
  const ul = document.getElementById(id);
  ul.innerHTML = '';
  (items || []).forEach((text) => {
    const li = document.createElement('li');
    li.textContent = text;
    ul.appendChild(li);
  });
}

function renderCatalogueTable(objects) {
  const tbody = document.querySelector('#catalogueTable tbody');
  if (!tbody) return;
  tbody.innerHTML = '';
  (objects || []).forEach((o) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td class="mono">${o.noradId}</td>
      <td>${o.name}</td>
      <td class="mono">${o.epochIso}</td>
      <td class="mono">${o.inclinationDeg.toFixed(2)}</td>
      <td class="mono">${o.meanMotionRevDay.toFixed(4)}</td>
      <td class="mono">${o.dataAgeHours}</td>
      <td class="mono">±${o.uncertaintyKm}</td>
      <td>${o.isStale ? '<span class="pill warn">STALE (&gt;72h)</span>' : '<span class="pill ok">NOMINAL</span>'}</td>
    `;
    tbody.appendChild(tr);
  });
}

async function runValidationSuite() {
  els.runValBtn.disabled = true;
  els.runtimeBadge.textContent = 'Running Table 3 validation...';
  try {
    const res = await fetch('/api/validation');
    const data = await res.json();
    if (!data.ok) return;

    const b = data.issBenchmark;
    document.getElementById('propBenchSummary').innerHTML =
      `<strong>${b.objectName}</strong> (120 min): Max diff = <strong>${b.maxPosDiffKm} km</strong> | RMS = <strong>${b.rmsPosDiffKm} km</strong><br/>` +
      `Wall-clock time: SGP4 = <strong>${b.sgp4TimeMs} ms</strong> vs Numerical (RK4 + J₂ + Drag) = <strong>${b.numericalTimeMs} ms</strong>`;

    const sc = data.syntheticConjunction;
    document.getElementById('synthSummary').innerHTML =
      `<strong>Controlled Synthetic Conjunction Test (d<sub>safe</sub> = ${sc.dSafeKm} km):</strong><br/>` +
      `Injected offsets: <span class="mono">[${sc.injectedOffsetsKm.join(', ')}]</span> km<br/>` +
      `Detected: <strong>${sc.detectedFlagged} / ${sc.expectedFlagged}</strong> violations • Missed fraction: <strong>${sc.missedFraction}</strong>`;

    const hc = data.hindcast;
    document.getElementById('hindcastSummary').innerHTML =
      `<strong>Hindcast Propagation Check (${hc.objectName}, +${hc.spanHours}h):</strong><br/>` +
      `Position error = <strong>${hc.posErrorKm} km</strong> | Velocity error = <strong>${hc.velErrorKmS} km/s</strong>`;

    drawPropErrorChart(b.series);
    renderCatalogueTable(data.catalogueObjects);

    document.querySelector('[data-tab="validation"]').click();
    els.runtimeBadge.textContent = 'Validation complete';
  } finally {
    els.runValBtn.disabled = false;
  }
}

async function refreshCatalogue() {
  els.refreshCatBtn.disabled = true;
  els.runtimeBadge.textContent = 'Querying CelesTrak GP...';
  try {
    const res = await fetch('/api/catalogue/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ launchStartIso: els.launchStartIso.value.trim() })
    });
    const data = await res.json();
    setCatalogueBadge(`Catalogue: ${data.validCount} objs (${data.staleCount} stale • ${data.sourceType})`);
    renderCatalogueTable(data.cataloguePreview);
    els.runtimeBadge.textContent = data.liveRefreshed
      ? 'Live CelesTrak GP refreshed'
      : data.refreshWarning || 'Using cached snapshot';
  } finally {
    els.refreshCatBtn.disabled = false;
  }
}

// --- Crisp Canvas Charts with Gridlines & Gradient Fills ---
function setupChart(canvas) {
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  const pad = { l: 54, r: 16, t: 18, b: 32 };

  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#060c18';
  ctx.fillRect(0, 0, w, h);

  // Subtle horizontal gridlines
  ctx.strokeStyle = 'rgba(142, 166, 203, 0.12)';
  ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const y = pad.t + (i / 4) * (h - pad.t - pad.b);
    ctx.beginPath();
    ctx.moveTo(pad.l, y);
    ctx.lineTo(w - pad.r, y);
    ctx.stroke();
  }

  return { ctx, w, h, pad };
}

function drawSeparationChart(timeline, dSafeKm) {
  const canvas = document.getElementById('sepChart');
  const { ctx, w, h, pad } = setupChart(canvas);
  if (!timeline.length) return;

  const maxT = timeline[timeline.length - 1].tS;
  const maxD = Math.max(dSafeKm * 2, ...timeline.map((p) => p.minDistKm));
  const xOf = (t) => pad.l + (t / maxT) * (w - pad.l - pad.r);
  const yOf = (d) => h - pad.b - (Math.min(d, maxD) / maxD) * (h - pad.t - pad.b);

  // Area fill under curve
  const grad = ctx.createLinearGradient(0, pad.t, 0, h - pad.b);
  grad.addColorStop(0, 'rgba(56, 189, 248, 0.35)');
  grad.addColorStop(1, 'rgba(56, 189, 248, 0.02)');
  ctx.beginPath();
  timeline.forEach((p, idx) => {
    const x = xOf(p.tS);
    const y = yOf(p.minDistKm);
    if (idx === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.lineTo(xOf(maxT), h - pad.b);
  ctx.lineTo(xOf(0), h - pad.b);
  ctx.closePath();
  ctx.fillStyle = grad;
  ctx.fill();

  // Safety threshold line
  ctx.strokeStyle = '#fb7185';
  ctx.lineWidth = 1.4;
  ctx.setLineDash([5, 4]);
  ctx.beginPath();
  ctx.moveTo(pad.l, yOf(dSafeKm));
  ctx.lineTo(w - pad.r, yOf(dSafeKm));
  ctx.stroke();
  ctx.setLineDash([]);

  // Curve stroke
  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  timeline.forEach((p, idx) => {
    const x = xOf(p.tS);
    const y = yOf(p.minDistKm);
    if (idx === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();

  ctx.fillStyle = '#fda4af';
  ctx.font = '11px Consolas, monospace';
  ctx.fillText(`d_safe = ${dSafeKm} km`, pad.l + 6, yOf(dSafeKm) - 5);
  ctx.fillStyle = '#8ea6cb';
  ctx.fillText('0 s', pad.l, h - 10);
  ctx.fillText(`${Math.round(maxT)} s`, w - 54, h - 10);
  ctx.fillText(`${Math.round(maxD)} km`, 6, pad.t + 10);
  ctx.fillText('0 km', 6, h - pad.b);
}

function drawParetoChart(candidates, recId) {
  const canvas = document.getElementById('paretoChart');
  const { ctx, w, h, pad } = setupChart(canvas);
  if (!candidates.length) return;

  const props = candidates.map((c) => c.propellantUsedKg / 1000);
  const seps = candidates.map((c) => c.minSeparationKm);
  const minP = Math.min(...props) - 0.3;
  const maxP = Math.max(...props) + 0.3;
  const maxS = Math.max(50, ...seps) * 1.1;

  const xOf = (p) => pad.l + ((p - minP) / Math.max(0.1, maxP - minP)) * (w - pad.l - pad.r);
  const yOf = (s) => h - pad.b - (s / maxS) * (h - pad.t - pad.b);

  // Connect Pareto front points
  const paretoPts = candidates
    .filter((c) => c.isParetoOptimal)
    .sort((a, b) => a.propellantUsedKg - b.propellantUsedKg);
  if (paretoPts.length > 1) {
    ctx.strokeStyle = 'rgba(167, 139, 250, 0.5)';
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    paretoPts.forEach((c, idx) => {
      const x = xOf(c.propellantUsedKg / 1000);
      const y = yOf(c.minSeparationKm);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.setLineDash([]);
  }

  candidates.forEach((c) => {
    const x = xOf(c.propellantUsedKg / 1000);
    const y = yOf(c.minSeparationKm);
    const isRec = c.candidateId === recId;
    if (isRec) {
      ctx.beginPath();
      ctx.arc(x, y, 10, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(52, 211, 153, 0.25)';
      ctx.fill();
    }
    ctx.beginPath();
    ctx.arc(x, y, isRec ? 5.5 : c.isParetoOptimal ? 4.5 : 3.2, 0, Math.PI * 2);
    ctx.fillStyle = isRec ? '#34d399' : c.isParetoOptimal ? '#a78bfa' : '#64748b';
    ctx.fill();
  });

  ctx.fillStyle = '#8ea6cb';
  ctx.font = '11px Consolas, monospace';
  ctx.fillText(`${minP.toFixed(1)} t`, pad.l, h - 10);
  ctx.fillText(`${maxP.toFixed(1)} t`, w - 58, h - 10);
  ctx.fillText(`${Math.round(maxS)} km`, 6, pad.t + 10);
  ctx.fillStyle = '#34d399';
  ctx.fillText('● Recommended', pad.l + 6, pad.t + 12);
  ctx.fillStyle = '#a78bfa';
  ctx.fillText('● Pareto', pad.l + 115, pad.t + 12);
}

function drawMcHistogram(samples, dSafeKm) {
  const canvas = document.getElementById('mcChart');
  const { ctx, w, h, pad } = setupChart(canvas);
  if (!samples.length) return;

  const minV = Math.min(dSafeKm * 0.8, ...samples);
  const maxV = Math.max(dSafeKm * 1.4, ...samples);
  const bins = 12;
  const counts = new Array(bins).fill(0);
  const span = Math.max(1, maxV - minV);
  samples.forEach((v) => {
    const b = Math.min(bins - 1, Math.floor(((v - minV) / span) * bins));
    counts[b]++;
  });
  const maxC = Math.max(1, ...counts);
  const barW = (w - pad.l - pad.r) / bins;

  counts.forEach((cnt, idx) => {
    const binCenter = minV + ((idx + 0.5) / bins) * span;
    const bh = (cnt / maxC) * (h - pad.t - pad.b);
    ctx.fillStyle = binCenter < dSafeKm ? '#fb7185' : '#34d399';
    ctx.fillRect(pad.l + idx * barW + 3, h - pad.b - bh, Math.max(2, barW - 6), bh);
  });

  // dSafe marker
  if (dSafeKm >= minV && dSafeKm <= maxV) {
    const xSafe = pad.l + ((dSafeKm - minV) / span) * (w - pad.l - pad.r);
    ctx.strokeStyle = '#fb7185';
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(xSafe, pad.t);
    ctx.lineTo(xSafe, h - pad.b);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  ctx.fillStyle = '#8ea6cb';
  ctx.font = '11px Consolas, monospace';
  ctx.fillText(`${Math.round(minV)} km`, pad.l, h - 10);
  ctx.fillText(`${Math.round(maxV)} km`, w - 58, h - 10);
  ctx.fillText(`${maxC} runs`, 6, pad.t + 10);
}

function drawPropErrorChart(series) {
  const canvas = document.getElementById('propChart');
  const { ctx, w, h, pad } = setupChart(canvas);
  if (!series || !series.length) return;

  const maxT = series[series.length - 1].tMin;
  const maxE = Math.max(0.1, ...series.map((s) => s.posDiffKm));
  const xOf = (t) => pad.l + (t / maxT) * (w - pad.l - pad.r);
  const yOf = (e) => h - pad.b - (e / maxE) * (h - pad.t - pad.b);

  const grad = ctx.createLinearGradient(0, pad.t, 0, h - pad.b);
  grad.addColorStop(0, 'rgba(245, 158, 11, 0.35)');
  grad.addColorStop(1, 'rgba(245, 158, 11, 0.02)');
  ctx.beginPath();
  series.forEach((p, idx) => {
    const x = xOf(p.tMin);
    const y = yOf(p.posDiffKm);
    if (idx === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.lineTo(xOf(maxT), h - pad.b);
  ctx.lineTo(xOf(0), h - pad.b);
  ctx.closePath();
  ctx.fillStyle = grad;
  ctx.fill();

  ctx.strokeStyle = '#f59e0b';
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  series.forEach((p, idx) => {
    const x = xOf(p.tMin);
    const y = yOf(p.posDiffKm);
    if (idx === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();

  ctx.fillStyle = '#8ea6cb';
  ctx.font = '11px Consolas, monospace';
  ctx.fillText('0 min', pad.l, h - 10);
  ctx.fillText(`${maxT} min`, w - 58, h - 10);
  ctx.fillText(`${maxE.toFixed(2)} km`, 6, pad.t + 10);
  ctx.fillText('0 km', 6, h - pad.b);
}

els.runSimBtn.addEventListener('click', runSimulation);
els.refreshCatBtn.addEventListener('click', refreshCatalogue);
els.runValBtn.addEventListener('click', runValidationSuite);

// Boot (supports ?scenario= deep links from the landing page)
await loadPresets();
const urlScenario = new URLSearchParams(window.location.search).get('scenario');
if (urlScenario) applyScenarioPreset(urlScenario);
await runSimulation();
globe.focusOnSite();
