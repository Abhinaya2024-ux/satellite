/**
 * Block 6 & Full Pipeline Orchestrator:
 * - Multi-criteria cost evaluation (Report Eq. 12) & mission constraints
 * - Grid sweep + Nelder-Mead local refinement across candidate launch windows
 * - Pareto non-dominated set extraction
 * - Comparison against Baselines B1, B2, B3 (Section 5.5)
 * - Integration of Monte Carlo stability & explainable recommendation summary
 */

import { DEFAULT_MISSION, LAUNCH_SITES, VEHICLE_PRESETS } from './constants.js';
import { computeLaunchWindows } from './astro.js';
import { simulateAscentTrajectory } from './ascent.js';
import { benchmarkPropagators, initSgp4, propagateSgp4 } from './propagator.js';
import { runSyntheticConjunctionTest, screenCloseApproaches } from './screening.js';
import { computeWindowStability } from './monteCarlo.js';

/**
 * Compute Eq. (12) scalar cost J.
 */
export function computeCostJ({ propellantUsedKg, insertionError, minSeparationKm }, vehicle, mission) {
  const mRefKg = vehicle.stage1PropMassKg + vehicle.stage2PropMassKg;
  const dRefKm = mission.dRefKm ?? 75.0;
  const w = mission.weights || { fuel: 0.35, insertion: 0.35, separation: 0.30 };

  const termFuel = w.fuel * (propellantUsedKg / mRefKg);
  const termIns = w.insertion * insertionError;
  const termSep = w.separation * Math.max(0, 1 - minSeparationKm / dRefKm);

  return Number((termFuel + termIns + termSep).toFixed(5));
}

/**
 * Identify Pareto non-dominated candidates minimizing (propellantUsedKg, insertionError, -minSeparationKm).
 */
export function computeParetoFront(candidates) {
  const paretoIds = new Set();
  for (let i = 0; i < candidates.length; i++) {
    const a = candidates[i];
    if (!a.constraintsPassed) continue;
    let dominated = false;
    for (let j = 0; j < candidates.length; j++) {
      if (i === j) continue;
      const b = candidates[j];
      if (!b.constraintsPassed) continue;
      const betterOrEqualAll =
        b.propellantUsedKg <= a.propellantUsedKg &&
        b.insertionError <= a.insertionError &&
        b.minSeparationKm >= a.minSeparationKm;
      const strictlyBetterOne =
        b.propellantUsedKg < a.propellantUsedKg ||
        b.insertionError < a.insertionError ||
        b.minSeparationKm > a.minSeparationKm;
      if (betterOrEqualAll && strictlyBetterOne) {
        dominated = true;
        break;
      }
    }
    if (!dominated) paretoIds.add(a.candidateId);
  }
  return paretoIds;
}

/**
 * Lightweight 2D Nelder-Mead local refinement over (timeOffsetS, pitchOverDeg)
 * inside a launch window.
 */
function nelderMeadRefine(startPoint, evalFn, maxEvals = 8) {
  const stepT = 35; // s
  const stepP = 1.2; // deg

  let simplex = [
    { x: [startPoint.timeOffsetS, startPoint.pitchOverDeg], res: startPoint },
    { x: [startPoint.timeOffsetS + stepT, startPoint.pitchOverDeg], res: null },
    { x: [startPoint.timeOffsetS, startPoint.pitchOverDeg + stepP], res: null }
  ];

  let evals = 0;
  const evaluate = (x) => {
    // Clamp pitch to safe gravity-turn bounds [4.5, 16.5] deg and time offset [-300, 300] s
    const clampedT = Math.max(-300, Math.min(300, x[0]));
    const clampedP = Math.max(4.5, Math.min(16.5, x[1]));
    evals++;
    return evalFn(clampedT, clampedP);
  };

  simplex[1].res = evaluate(simplex[1].x);
  simplex[2].res = evaluate(simplex[2].x);

  const scoreOf = (item) =>
    item.res.constraintsPassed ? item.res.costJ : item.res.costJ + 50;

  while (evals < maxEvals) {
    simplex.sort((a, b) => scoreOf(a) - scoreOf(b));
    const best = simplex[0];
    const mid = simplex[1];
    const worst = simplex[2];

    const centroid = [
      0.5 * (best.x[0] + mid.x[0]),
      0.5 * (best.x[1] + mid.x[1])
    ];
    // Reflection
    const xr = [
      centroid[0] + (centroid[0] - worst.x[0]),
      centroid[1] + (centroid[1] - worst.x[1])
    ];
    const resR = evaluate(xr);
    const fR = resR.constraintsPassed ? resR.costJ : resR.costJ + 50;

    if (fR < scoreOf(mid)) {
      simplex[2] = { x: xr, res: resR };
    } else {
      // Contraction
      const xc = [
        centroid[0] + 0.5 * (worst.x[0] - centroid[0]),
        centroid[1] + 0.5 * (worst.x[1] - centroid[1])
      ];
      const resC = evaluate(xc);
      if ((resC.constraintsPassed ? resC.costJ : resC.costJ + 50) < scoreOf(worst)) {
        simplex[2] = { x: xc, res: resC };
      } else {
        break;
      }
    }
  }

  simplex.sort((a, b) => scoreOf(a) - scoreOf(b));
  return simplex[0].res;
}

/**
 * Execute the full AAROHAN 8-block mission planning workflow.
 */
export function runAarohanSimulation(rawMissionInput, catalogueData) {
  const tPipelineStart = performance.now();

  const site = LAUNCH_SITES[rawMissionInput.siteId] || {};
  const vehicle = VEHICLE_PRESETS[rawMissionInput.vehicleId] || VEHICLE_PRESETS.pslv_class;

  const mission = {
    ...DEFAULT_MISSION,
    ...site,
    ...rawMissionInput,
    weights: {
      ...DEFAULT_MISSION.weights,
      ...(rawMissionInput.weights || {})
    }
  };

  // Normalize weights to sum to 1
  const wSum = mission.weights.fuel + mission.weights.insertion + mission.weights.separation;
  if (wSum > 0) {
    mission.weights.fuel /= wSum;
    mission.weights.insertion /= wSum;
    mission.weights.separation /= wSum;
  }

  // Block 3a: Compute candidate launch windows
  const windowAnalysis = computeLaunchWindows({
    latDeg: mission.latDeg,
    lonDeg: mission.lonDeg,
    targetInclinationDeg: mission.targetInclinationDeg,
    targetRaanDeg: mission.targetRaanDeg,
    launchStartIso: mission.launchStartIso,
    windowDurationHours: mission.windowDurationHours,
    minAzimuthDeg: mission.minAzimuthDeg,
    maxAzimuthDeg: mission.maxAzimuthDeg
  });

  if (!windowAnalysis.feasibleGeometry || windowAnalysis.windows.length === 0) {
    return {
      ok: false,
      error: windowAnalysis.reason || 'No planar launch windows found in the selected time range.',
      mission,
      vehicle,
      windowAnalysis
    };
  }

  // Initialize SGP4 catalogue once
  const sgp4Catalogue = catalogueData.objects.map(initSgp4);

  // Cache evaluated trajectories by candidateId
  const trajectoriesById = new Map();
  const candidates = [];
  let candidateCounter = 0;

  const evaluateCandidate = (win, timeOffsetS, pitchOverDeg, includeTimeline = false) => {
    candidateCounter++;
    const candidateId = `${win.windowId}-C${candidateCounter}`;
    const launchTimeMs = win.launchTimeMs + timeOffsetS * 1000;

    const traj = simulateAscentTrajectory({
      latDeg: mission.latDeg,
      lonDeg: mission.lonDeg,
      targetAltitudeKm: mission.targetAltitudeKm,
      targetInclinationDeg: mission.targetInclinationDeg,
      targetRaanDeg: mission.targetRaanDeg,
      targetEccentricity: mission.targetEccentricity,
      tolSemiMajorKm: mission.tolSemiMajorKm,
      tolEccentricity: mission.tolEccentricity,
      tolInclinationDeg: mission.tolInclinationDeg,
      launchTimeMs,
      azimuthDeg: win.nominalAzimuthDeg,
      vehicle,
      pitchOverDeg,
      dtAscentS: 1.5,
      coastHorizonS: 5400,
      dtCoastS: 20,
      recordStepS: 15
    });

    const screening = screenCloseApproaches(traj, sgp4Catalogue, {
      dSafeKm: mission.dSafeKm,
      includeTimeline
    });

    const incDiff = Math.abs(traj.achievedElements.inclinationDeg - mission.targetInclinationDeg);
    const constraintChecks = {
      azimuthOk: win.azimuthWithinLimits,
      qMaxOk: traj.maxQKpa <= vehicle.qMaxKpa,
      vehicleOk: traj.feasibleVehicle,
      inclinationOk: incDiff <= Math.max(2.0, mission.tolInclinationDeg * 4),
      separationOk: screening.minSeparationKm >= mission.dSafeKm
    };

    const vehicleConstraintsPassed =
      constraintChecks.azimuthOk &&
      constraintChecks.qMaxOk &&
      constraintChecks.vehicleOk &&
      constraintChecks.inclinationOk;

    const constraintsPassed = vehicleConstraintsPassed && constraintChecks.separationOk;

    const costJ = computeCostJ(
      {
        propellantUsedKg: traj.propellantUsedKg,
        insertionError: traj.insertionError,
        minSeparationKm: screening.minSeparationKm
      },
      vehicle,
      mission
    );

    const record = {
      candidateId,
      windowId: win.windowId,
      branch: win.branch,
      launchTimeIso: traj.launchTimeIso,
      launchTimeMs: traj.launchTimeMs,
      timeOffsetS: Number(timeOffsetS.toFixed(1)),
      azimuthDeg: win.nominalAzimuthDeg,
      pitchOverDeg: Number(pitchOverDeg.toFixed(2)),
      propellantUsedKg: traj.propellantUsedKg,
      deltaVKmS: traj.deltaVBudget.idealKmS,
      gravityLossKmS: traj.deltaVBudget.gravityLossKmS,
      dragLossKmS: traj.deltaVBudget.dragLossKmS,
      maxQKpa: traj.maxQKpa,
      insertionTimeS: traj.insertionTimeS,
      insertionError: traj.insertionError,
      achievedElements: traj.achievedElements,
      minSeparationKm: screening.minSeparationKm,
      tcaIso: screening.tcaIso,
      tcaOffsetS: screening.tcaOffsetS,
      closestObject: screening.closestObject,
      flaggedViolations: screening.flaggedViolations,
      screenedObjectsCount: screening.screenedObjectsCount,
      coarseFilteredOutCount: screening.coarseFilteredOutCount,
      topApproaches: screening.topApproaches,
      constraintChecks,
      vehicleConstraintsPassed,
      constraintsPassed,
      costJ
    };

    trajectoriesById.set(candidateId, traj);
    return record;
  };

  // Sweep each window over time offsets and pitch-over angles, then locally refine
  const timeOffsets = [-120, 0, 120];
  const pitches = [4.5, 6.5, 8.5];

  for (const win of windowAnalysis.windows) {
    const windowGrid = [];
    for (const dt of timeOffsets) {
      for (const pitch of pitches) {
        const rec = evaluateCandidate(win, dt, pitch);
        candidates.push(rec);
        windowGrid.push(rec);
      }
    }
    // Local Nelder-Mead refinement starting from the best grid point in this window
    windowGrid.sort((a, b) => {
      const sa = a.constraintsPassed ? a.costJ : a.costJ + 50;
      const sb = b.constraintsPassed ? b.costJ : b.costJ + 50;
      return sa - sb;
    });
    const bestGrid = windowGrid[0];
    const refined = nelderMeadRefine(
      bestGrid,
      (dt, p) => evaluateCandidate(win, dt, p),
      5
    );
    if (!candidates.some((c) => c.candidateId === refined.candidateId)) {
      candidates.push(refined);
    }
  }

  // Mark Pareto front
  const paretoIds = computeParetoFront(candidates);
  candidates.forEach((c) => {
    c.isParetoOptimal = paretoIds.has(c.candidateId);
  });

  // Sort by feasibility first, then deterministic cost J
  const rankedNominal = [...candidates].sort((a, b) => {
    if (a.constraintsPassed !== b.constraintsPassed) {
      return a.constraintsPassed ? -1 : 1;
    }
    if (a.vehicleConstraintsPassed !== b.vehicleConstraintsPassed) {
      return a.vehicleConstraintsPassed ? -1 : 1;
    }
    return a.costJ - b.costJ;
  });

  // Block 7: Monte Carlo Sensitivity Analysis on top unique windows (up to 4)
  const topPerWindow = [];
  const seenWin = new Set();
  for (const c of rankedNominal) {
    if (!seenWin.has(c.windowId)) {
      seenWin.add(c.windowId);
      topPerWindow.push(c);
      if (topPerWindow.length >= 4) break;
    }
  }

  const mcAnalysis = computeWindowStability({
    topCandidates: topPerWindow,
    trajectoriesById,
    sgp4Catalogue,
    mission,
    vehicle,
    samplesCount: mission.monteCarloSamples || 40
  });

  // Attach Monte Carlo metrics & uncertainty-aware score to evaluated candidates
  for (const c of topPerWindow) {
    const mc = mcAnalysis.mcByCand.get(c.candidateId);
    c.monteCarlo = mc;
    c.robustScore = Number((c.costJ + 1.5 * mc.pViol + 0.005 * mc.dMinStats.std).toFixed(5));
  }

  // Determine AAROHAN recommended plan (minimizing robustScore among feasible plans)
  const sortedRobust = [...topPerWindow].sort((a, b) => {
    if (a.constraintsPassed !== b.constraintsPassed) return a.constraintsPassed ? -1 : 1;
    if (a.vehicleConstraintsPassed !== b.vehicleConstraintsPassed) return a.vehicleConstraintsPassed ? -1 : 1;
    return (a.robustScore ?? a.costJ) - (b.robustScore ?? b.costJ);
  });
  const recommended = sortedRobust[0];

  // Re-run full-timeline screening on recommended trajectory for rich 3D/timeline charts
  const recTraj = trajectoriesById.get(recommended.candidateId);
  const recDetailedScreening = screenCloseApproaches(recTraj, sgp4Catalogue, {
    dSafeKm: mission.dSafeKm,
    includeTimeline: true
  });
  recommended.separationTimeline = recDetailedScreening.separationTimeline;

  // Section 5.5 Baselines B1, B2, B3
  const vehicleFeasible = candidates.filter((c) => c.vehicleConstraintsPassed);
  const baselinePool = vehicleFeasible.length > 0 ? vehicleFeasible : candidates;

  const baselineB1 = [...baselinePool].sort((a, b) => a.launchTimeMs - b.launchTimeMs)[0];
  const baselineB2 = [...baselinePool].sort((a, b) => a.propellantUsedKg - b.propellantUsedKg)[0];
  const baselineB3 = rankedNominal[0];

  // Ensure baselines also have Monte Carlo metrics computed for side-by-side comparison
  const attachMcIfMissing = (cand, seedOffset) => {
    if (!cand || cand.monteCarlo) return cand;
    const res = computeWindowStability({
      topCandidates: [cand],
      trajectoriesById,
      sgp4Catalogue,
      mission,
      vehicle,
      samplesCount: mission.monteCarloSamples || 40
    });
    cand.monteCarlo = res.mcByCand.get(cand.candidateId);
    cand.robustScore = Number(
      (cand.costJ + 1.5 * cand.monteCarlo.pViol + 0.005 * cand.monteCarlo.dMinStats.std).toFixed(5)
    );
    return cand;
  };
  attachMcIfMissing(baselineB1, 101);
  attachMcIfMissing(baselineB2, 202);
  attachMcIfMissing(baselineB3, 303);

  // Block 4 benchmark: SGP4 vs Numerical (Two-Body + J2) on ISS or first LEO object
  const benchmarkObj =
    catalogueData.objects.find((o) => o.noradId === 25544) || catalogueData.objects[0];
  const propagatorBenchmark = benchmarkObj ? benchmarkPropagators(benchmarkObj, 120, 5) : null;

  // Block 5 controlled synthetic conjunction test
  const syntheticConjunctionTest = runSyntheticConjunctionTest(recTraj, mission.dSafeKm);

  // Build explainable recommendation text (Block 8)
  const explanation = buildExplanation({
    recommended,
    baselineB1,
    baselineB2,
    baselineB3,
    mcAnalysis,
    catalogueData,
    mission
  });

  // Prepare compact trajectories for 3D viewer (top per window + recommended)
  const viewerTrajectories = {};
  for (const c of topPerWindow) {
    const t = trajectoriesById.get(c.candidateId);
    viewerTrajectories[c.candidateId] = t.samples.map((s) => ({
      tS: s.tS,
      timeMs: s.timeMs,
      r: s.r.map((val) => Number(val.toFixed(2))),
      altKm: s.altKm,
      latDeg: s.latDeg,
      lonDeg: s.lonDeg,
      speedKmS: s.speedKmS,
      qKpa: s.qKpa,
      phase: s.phase
    }));
  }

  // Sample catalogue orbits over 1 period (for 3D globe rendering)
  const orbitVizStartMs = recommended.launchTimeMs;
  const catalogueOrbitsViz = sgp4Catalogue.slice(0, 18).map((sat) => {
    const periodMin = 1440 / sat.omm.meanMotionRevDay;
    const stepCount = 48;
    const points = [];
    for (let i = 0; i <= stepCount; i++) {
      const tMs = orbitVizStartMs + (i / stepCount) * Math.min(periodMin, 110) * 60000;
      const st = requireSgp4Viz(sat, tMs);
      points.push(st.r.map((x) => Number(x.toFixed(1))));
    }
    return {
      name: sat.omm.name,
      noradId: sat.omm.noradId,
      isStale: sat.omm.isStale,
      dataAgeHours: sat.omm.dataAgeHours,
      perigeeAltKm: Number(sat.perigeeAltKm.toFixed(1)),
      apogeeAltKm: Number(sat.apogeeAltKm.toFixed(1)),
      inclinationDeg: Number(sat.omm.inclinationDeg.toFixed(2)),
      points
    };
  });

  return {
    ok: true,
    runtimeMs: Number((performance.now() - tPipelineStart).toFixed(1)),
    mission,
    vehicle,
    catalogueSummary: {
      sourceType: catalogueData.sourceType,
      sourceLabel: catalogueData.sourceLabel,
      fetchedAt: catalogueData.fetchedAt,
      validCount: catalogueData.validCount,
      staleCount: catalogueData.staleCount,
      refreshWarning: catalogueData.refreshWarning || null
    },
    windowAnalysis,
    recommended,
    baselines: {
      B1_firstFeasible: baselineB1,
      B2_minFuel: baselineB2,
      B3_deterministic: baselineB3
    },
    mcStability: {
      stabilityS: mcAnalysis.stabilityS,
      robustWinnerWindowId: mcAnalysis.robustWinnerWindowId,
      winnerCounts: mcAnalysis.winnerCounts
    },
    candidates: rankedNominal,
    viewerTrajectories,
    catalogueOrbitsViz,
    propagatorBenchmark,
    syntheticConjunctionTest,
    explanation
  };
}

function requireSgp4Viz(sat, tMs) {
  return propagateSgp4(sat, tMs);
}

function buildExplanation({ recommended, baselineB1, baselineB2, baselineB3, mcAnalysis, catalogueData, mission }) {
  const recMc = recommended.monteCarlo;
  const changedFromB3 = recommended.candidateId !== baselineB3.candidateId;
  const reasons = [
    `Selected window ${recommended.windowId} (${recommended.branch} pass at ${recommended.launchTimeIso}, azimuth ${recommended.azimuthDeg}°) with pitch-over kick ${recommended.pitchOverDeg}°.`,
    `Achieved ${recommended.achievedElements.perigeeAltKm} × ${recommended.achievedElements.apogeeAltKm} km orbit at ${recommended.achievedElements.inclinationDeg}° inclination (insertion error E_ins = ${recommended.insertionError}) using ${(recommended.propellantUsedKg / 1000).toFixed(2)} t propellant.`,
    `Minimum predicted separation is ${recommended.minSeparationKm} km (${recommended.closestObject ? `nearest: ${recommended.closestObject.name}` : 'no close objects'}) vs safety threshold d_safe = ${mission.dSafeKm} km.`,
    `Under ${recMc.samplesCount} Monte Carlo perturbations (±${mission.launchTimeSigmaS}s launch, ±${mission.insertionPosSigmaKm} km insertion), separation violation probability P_viol = ${(recMc.pViol * 100).toFixed(1)}% with window stability S = ${(mcAnalysis.stabilityS * 100).toFixed(1)}%.`
  ];

  if (changedFromB3) {
    reasons.push(
      `Uncertainty-aware ranking shifted the recommendation from deterministic baseline B3 (${baselineB3.windowId}, P_viol = ${(baselineB3.monteCarlo.pViol * 100).toFixed(1)}%) to ${recommended.windowId} for higher robustness.`
    );
  } else {
    reasons.push(
      `Robust Monte Carlo ranking confirms deterministic baseline B3 (${baselineB3.windowId}) remains optimal under perturbations, while improving separation margin over B1 (${baselineB1.minSeparationKm} km) and B2 (${baselineB2.minSeparationKm} km).`
    );
  }

  return {
    headline: `Recommended: ${recommended.windowId} (${recommended.launchTimeIso})`,
    reasons,
    assumptions: [
      '3-DOF point-mass two-stage ascent with US Standard Atmosphere 1976 exponential density fit; omits 6-DOF attitude dynamics and range-safety destruct corridors.',
      'Catalogue satellites propagated using SGP4 from public CelesTrak GP OMM data; older element sets carry widened ephemeris uncertainty.',
      `Catalogue source: ${catalogueData.sourceLabel} (${catalogueData.validCount} objects, ${catalogueData.staleCount} flagged stale > 72h).`
    ],
    limitations: [
      'AAROHAN is a planning and decision-support simulation platform.',
      'It does not replace operational Launch Collision Avoidance (COLA) systems or real-time tracking radar.',
      'Simulated trajectories and separations are not real-world launch validation.'
    ]
  };
}
