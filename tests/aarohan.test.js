import test from 'node:test';
import assert from 'node:assert/strict';

import { DEFAULT_MISSION, LAUNCH_SITES, VEHICLE_PRESETS } from '../src/constants.js';
import { computeLaunchWindows, elementsToState, stateToElements } from '../src/astro.js';
import { loadCachedCatalogue } from '../src/dataIngestion.js';
import { benchmarkPropagators, initSgp4, propagateSgp4, runHindcastCheck } from '../src/propagator.js';
import { simulateAscentTrajectory } from '../src/ascent.js';
import { runSyntheticConjunctionTest, screenCloseApproaches } from '../src/screening.js';
import { runAarohanSimulation } from '../src/optimiser.js';
import { createAarohanServer } from '../src/server.js';

test('Launch geometry rejects inclination below launch site latitude (Eq. 1)', () => {
  const res = computeLaunchWindows({
    latDeg: 28.3922,
    lonDeg: -80.6077,
    targetInclinationDeg: 10.0,
    targetRaanDeg: 75,
    launchStartIso: DEFAULT_MISSION.launchStartIso,
    windowDurationHours: 24
  });
  assert.equal(res.feasibleGeometry, false);
  assert.equal(res.windows.length, 0);
});

test('Sriharikota 500 km SSO produces ascending & descending windows with valid azimuths', () => {
  const res = computeLaunchWindows({
    latDeg: LAUNCH_SITES.sriharikota.latDeg,
    lonDeg: LAUNCH_SITES.sriharikota.lonDeg,
    targetInclinationDeg: 97.4,
    targetRaanDeg: 75.0,
    launchStartIso: DEFAULT_MISSION.launchStartIso,
    windowDurationHours: 24,
    minAzimuthDeg: 35,
    maxAzimuthDeg: 195
  });
  assert.equal(res.feasibleGeometry, true);
  assert.equal(res.windows.length, 2);
  const desc = res.windows.find((w) => w.branch === 'descending');
  const asc = res.windows.find((w) => w.branch === 'ascending');
  assert.ok(desc && desc.azimuthWithinLimits);
  assert.ok(asc && !asc.azimuthWithinLimits);
  assert.ok(Math.abs(desc.nominalAzimuthDeg - 187.6) < 0.5);
});

test('Orbital elements <-> Cartesian state round-trip is accurate', () => {
  const input = {
    semiMajorKm: 6878.137,
    eccentricity: 0.002,
    inclinationDeg: 97.4,
    raanDeg: 75.0,
    argPerigeeDeg: 90.0,
    meanAnomalyDeg: 45.0
  };
  const { r, v } = elementsToState(input);
  const out = stateToElements(r, v);
  assert.ok(Math.abs(out.semiMajorKm - input.semiMajorKm) < 1e-4);
  assert.ok(Math.abs(out.eccentricity - input.eccentricity) < 1e-6);
  assert.ok(Math.abs(out.inclinationDeg - input.inclinationDeg) < 1e-4);
  assert.ok(Math.abs(out.raanDeg - input.raanDeg) < 1e-4);
});

test('Catalogue ingestion validates OMM fields and flags stale element sets (>72h)', async () => {
  const cat = await loadCachedCatalogue({
    referenceDate: new Date(DEFAULT_MISSION.launchStartIso),
    staleThresholdHours: 72
  });
  assert.ok(cat.validCount >= 15);
  assert.ok(cat.staleCount >= 1);
  const staleObj = cat.objects.find((o) => o.isStale);
  assert.ok(staleObj);
  assert.ok(staleObj.dataAgeHours > 72);
  assert.ok(staleObj.uncertaintyKm > 10);
});

test('SGP4 vs Numerical (Two-Body + J2) propagator agrees within 2 km over 120 min on ISS', async () => {
  const cat = await loadCachedCatalogue({ referenceDate: new Date(DEFAULT_MISSION.launchStartIso) });
  const iss = cat.objects.find((o) => o.noradId === 25544);
  assert.ok(iss);
  const bench = benchmarkPropagators(iss, 120, 5);
  assert.ok(bench.maxPosDiffKm < 2.0, `Expected <2 km diff, got ${bench.maxPosDiffKm}`);

  const newerOmm = {
    ...iss,
    epochMs: iss.epochMs + 24 * 3600000,
    epochIso: new Date(iss.epochMs + 24 * 3600000).toISOString(),
    meanAnomalyDeg: (iss.meanAnomalyDeg + iss.meanMotionRevDay * 360) % 360
  };
  const hindcast = runHindcastCheck(iss, newerOmm);
  assert.ok(Number.isFinite(hindcast.posErrorKm));
});

test('Controlled synthetic conjunction simulation detects all 4 injected close approaches (< d_safe)', () => {
  const wins = computeLaunchWindows(DEFAULT_MISSION);
  const desc = wins.windows.find((w) => w.azimuthWithinLimits);
  const traj = simulateAscentTrajectory({
    ...DEFAULT_MISSION,
    launchTimeMs: desc.launchTimeMs,
    azimuthDeg: desc.nominalAzimuthDeg,
    vehicle: VEHICLE_PRESETS.pslv_class,
    dtAscentS: 1.5,
    coastHorizonS: 5400,
    recordStepS: 15
  });
  assert.ok(traj.achievedElements.perigeeAltKm > 130);
  const testRes = runSyntheticConjunctionTest(traj, DEFAULT_MISSION.dSafeKm);
  assert.equal(testRes.expectedFlagged, 4);
  assert.equal(testRes.detectedFlagged, 4);
  assert.equal(testRes.missedCount, 0);
});

test('Full 8-block AAROHAN simulation produces recommendation, baselines B1-B3, and Monte Carlo metrics', async () => {
  const cat = await loadCachedCatalogue({ referenceDate: new Date(DEFAULT_MISSION.launchStartIso) });
  const sim = runAarohanSimulation({ ...DEFAULT_MISSION, monteCarloSamples: 20 }, cat);
  assert.equal(sim.ok, true);
  assert.ok(sim.recommended);
  assert.ok(sim.baselines.B1_firstFeasible);
  assert.ok(sim.baselines.B2_minFuel);
  assert.ok(sim.baselines.B3_deterministic);
  assert.ok(sim.recommended.monteCarlo.samplesCount === 20);
  assert.ok(sim.mcStability.stabilityS > 0 && sim.mcStability.stabilityS <= 1);
  assert.ok(sim.candidates.some((c) => c.isParetoOptimal));
});

test('HTTP Server serves UI and JSON API endpoints (/api/presets, /api/simulate, /api/validation)', async () => {
  const server = createAarohanServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes('AAROHAN'));
    assert.ok(html.includes('/app'));

    const appRes = await fetch(`${baseUrl}/app`);
    assert.equal(appRes.status, 200);
    const appHtml = await appRes.text();
    assert.ok(appHtml.includes('globeCanvas'));

    const presetsRes = await fetch(`${baseUrl}/api/presets`);
    assert.equal(presetsRes.status, 200);
    const presets = await presetsRes.json();
    assert.ok(presets.sites.sriharikota);

    const simRes = await fetch(`${baseUrl}/api/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...DEFAULT_MISSION, monteCarloSamples: 15 })
    });
    assert.equal(simRes.status, 200);
    const sim = await simRes.json();
    assert.equal(sim.ok, true);
    assert.ok(sim.recommended.windowId);

    const valRes = await fetch(`${baseUrl}/api/validation`);
    assert.equal(valRes.status, 200);
    const val = await valRes.json();
    assert.equal(val.ok, true);
    assert.equal(val.syntheticConjunction.missedCount, 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
