/**
 * Block 5: Close-Approach Screening & Synthetic Conjunction Verification
 * Implements coarse altitude band filtering, grid separation evaluation,
 * fine TCA golden-section refinement (Report Eq. 10), and synthetic conjunction tests.
 */

import { initSgp4, ommFromElements, propagateSgp4 } from './propagator.js';
import { stateToElements, vecAdd, vecNorm, vecScale, vecSub } from './astro.js';

/**
 * Cubic/linear velocity-assisted interpolation of candidate trajectory state at timeMs.
 */
export function interpolateTrajectoryAt(samples, timeMs) {
  if (!samples || samples.length === 0) return null;
  if (timeMs <= samples[0].timeMs) return samples[0].r;
  const last = samples[samples.length - 1];
  if (timeMs >= last.timeMs) return last.r;

  // Binary search for bracket
  let lo = 0;
  let hi = samples.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (samples[mid].timeMs <= timeMs) lo = mid;
    else hi = mid;
  }

  const a = samples[lo];
  const b = samples[hi];
  const dtS = (b.timeMs - a.timeMs) / 1000;
  if (dtS <= 1e-6) return a.r;

  const u = (timeMs - a.timeMs) / (b.timeMs - a.timeMs);
  // Cubic Hermite interpolation using position and velocity (km, km/s)
  const u2 = u * u;
  const u3 = u2 * u;
  const h00 = 2 * u3 - 3 * u2 + 1;
  const h10 = u3 - 2 * u2 + u;
  const h01 = -2 * u3 + 3 * u2;
  const h11 = u3 - u2;

  return [
    h00 * a.r[0] + h10 * dtS * a.v[0] + h01 * b.r[0] + h11 * dtS * b.v[0],
    h00 * a.r[1] + h10 * dtS * a.v[1] + h01 * b.r[1] + h11 * dtS * b.v[1],
    h00 * a.r[2] + h10 * dtS * a.v[2] + h01 * b.r[2] + h11 * dtS * b.v[2]
  ];
}

/**
 * Golden-section search to refine minimum separation between tLoMs and tHiMs.
 */
function refineMinimumSeparation(samples, sat, tLoMs, tHiMs, iterations = 18) {
  const phi = (Math.sqrt(5) - 1) / 2;
  let a = tLoMs;
  let b = tHiMs;

  const distAt = (tMs) => {
    const rCand = interpolateTrajectoryAt(samples, tMs);
    const satState = propagateSgp4(sat, tMs);
    return vecNorm(vecSub(rCand, satState.r));
  };

  let c = b - phi * (b - a);
  let d = a + phi * (b - a);
  let fc = distAt(c);
  let fd = distAt(d);

  for (let i = 0; i < iterations; i++) {
    if (fc < fd) {
      b = d;
      d = c;
      fd = fc;
      c = b - phi * (b - a);
      fc = distAt(c);
    } else {
      a = c;
      c = d;
      fc = fd;
      d = a + phi * (b - a);
      fd = distAt(d);
    }
  }

  const tBest = 0.5 * (a + b);
  return { tMs: tBest, distKm: distAt(tBest) };
}

/**
 * Screen a candidate trajectory against pre-initialized SGP4 catalogue objects.
 *
 * Returns:
 * - minSeparationKm (d_min)
 * - tcaIso, tcaOffsetS
 * - closestObject { name, noradId, dataAgeHours, isStale, uncertaintyKm }
 * - flaggedViolations (count of objects with d_min < dSafeKm)
 * - coarseFilteredOutCount
 * - topApproaches (top 5 closest objects)
 * - separationTimeline (time series of instantaneous minimum distance to any screened object)
 */
export function screenCloseApproaches(
  trajectory,
  sgp4Catalogue,
  {
    dSafeKm = 25.0,
    altitudeBandMarginKm = 80.0,
    includeTimeline = false
  } = {}
) {
  const tStartMs = performance.now();
  const samples = trajectory.samples;
  if (!samples || samples.length < 2) {
    return {
      minSeparationKm: Infinity,
      tcaIso: null,
      tcaOffsetS: null,
      closestObject: null,
      flaggedViolations: 0,
      screenedObjectsCount: 0,
      coarseFilteredOutCount: 0,
      topApproaches: [],
      separationTimeline: [],
      screeningTimeMs: 0
    };
  }

  // Trajectory altitude span (for coarse altitude filter)
  let trajMinAlt = Infinity;
  let trajMaxAlt = -Infinity;
  for (const s of samples) {
    if (s.altKm < trajMinAlt) trajMinAlt = s.altKm;
    if (s.altKm > trajMaxAlt) trajMaxAlt = s.altKm;
  }

  // Coarse altitude filter: remove objects whose perigee-apogee band cannot overlap trajectory
  const candidates = [];
  let coarseFilteredOutCount = 0;
  for (const sat of sgp4Catalogue) {
    const overlaps =
      sat.apogeeAltKm >= trajMinAlt - altitudeBandMarginKm &&
      sat.perigeeAltKm <= trajMaxAlt + altitudeBandMarginKm;
    if (overlaps) {
      candidates.push(sat);
    } else {
      coarseFilteredOutCount++;
    }
  }

  // Track global minimum separation at each sample timestamp if timeline requested
  const timelineMin = includeTimeline ? new Array(samples.length).fill(Infinity) : null;
  const timelineObj = includeTimeline ? new Array(samples.length).fill('') : null;

  const objectResults = [];

  for (const sat of candidates) {
    const dists = new Array(samples.length);
    let minGridIdx = 0;
    let minGridDist = Infinity;

    for (let i = 0; i < samples.length; i++) {
      const satState = propagateSgp4(sat, samples[i].timeMs);
      const d = vecNorm(vecSub(samples[i].r, satState.r));
      dists[i] = d;
      if (d < minGridDist) {
        minGridDist = d;
        minGridIdx = i;
      }
      if (includeTimeline && d < timelineMin[i]) {
        timelineMin[i] = d;
        timelineObj[i] = sat.omm.name;
      }
    }

    // Fine TCA search around all local minima (plus global grid minimum)
    let bestD = minGridDist;
    let bestTMs = samples[minGridIdx].timeMs;

    for (let i = 0; i < samples.length; i++) {
      const isLocalMin =
        (i === 0 || dists[i] <= dists[i - 1]) &&
        (i === samples.length - 1 || dists[i] <= dists[i + 1]);
      if (isLocalMin && dists[i] < Math.max(dSafeKm * 6, minGridDist * 2.5)) {
        const loIdx = Math.max(0, i - 1);
        const hiIdx = Math.min(samples.length - 1, i + 1);
        const refined = refineMinimumSeparation(
          samples,
          sat,
          samples[loIdx].timeMs,
          samples[hiIdx].timeMs
        );
        if (refined.distKm < bestD) {
          bestD = refined.distKm;
          bestTMs = refined.tMs;
        }
      }
    }

    objectResults.push({
      name: sat.omm.name,
      noradId: sat.omm.noradId,
      minSeparationKm: Number(bestD.toFixed(3)),
      tcaMs: bestTMs,
      tcaIso: new Date(bestTMs).toISOString(),
      tcaOffsetS: Number(((bestTMs - trajectory.launchTimeMs) / 1000).toFixed(1)),
      violatesDSafe: bestD < dSafeKm,
      dataAgeHours: sat.omm.dataAgeHours,
      isStale: sat.omm.isStale,
      uncertaintyKm: sat.omm.uncertaintyKm
    });
  }

  objectResults.sort((a, b) => a.minSeparationKm - b.minSeparationKm);
  const closest = objectResults[0] || null;
  const flaggedViolations = objectResults.filter((o) => o.violatesDSafe).length;

  const separationTimeline = includeTimeline
    ? samples.map((s, idx) => ({
        tS: s.tS,
        phase: s.phase,
        altKm: s.altKm,
        minDistKm: Number((Number.isFinite(timelineMin[idx]) ? timelineMin[idx] : 9999).toFixed(2)),
        nearestObject: timelineObj[idx]
      }))
    : [];

  return {
    minSeparationKm: closest ? closest.minSeparationKm : 9999,
    tcaIso: closest ? closest.tcaIso : null,
    tcaOffsetS: closest ? closest.tcaOffsetS : null,
    closestObject: closest,
    flaggedViolations,
    screenedObjectsCount: candidates.length,
    coarseFilteredOutCount,
    topApproaches: objectResults.slice(0, 6),
    separationTimeline,
    screeningTimeMs: Number((performance.now() - tStartMs).toFixed(2))
  };
}

/**
 * Controlled simulation with injected synthetic conjunctions (Table 3 Metric 4):
 * Places synthetic satellites at known cross-track offsets from a point along the trajectory
 * and verifies how many are accurately flagged below dSafeKm.
 */
export function runSyntheticConjunctionTest(trajectory, dSafeKm = 25.0) {
  const samples = trajectory.samples;
  // Pick a sample during post-insertion orbit coast (or near burnout)
  const targetSample =
    samples.find((s) => s.phase === 'orbit-coast' && s.tS >= trajectory.insertionTimeS + 300) ||
    samples[Math.floor(samples.length * 0.7)];

  const baseElems = stateToElements(targetSample.r, targetSample.v);
  const rNorm = vecNorm(targetSample.r);
  const hHat = (() => {
    const c = [
      targetSample.r[1] * targetSample.v[2] - targetSample.r[2] * targetSample.v[1],
      targetSample.r[2] * targetSample.v[0] - targetSample.r[0] * targetSample.v[2],
      targetSample.r[0] * targetSample.v[1] - targetSample.r[1] * targetSample.v[0]
    ];
    const n = vecNorm(c);
    return vecScale(c, 1 / n);
  })();

  const rUnit = vecScale(targetSample.r, 1 / rNorm);
  const injectedOffsetsKm = [2.0, 7.5, 14.0, 19.0, 120.0];
  const syntheticSats = injectedOffsetsKm.map((offsetKm, idx) => {
    const isControl = offsetKm >= dSafeKm;
    // Crossing conjunctions are offset cross-track; non-violating control is placed in a +120 km radial shell
    const rTarget = isControl
      ? vecAdd(targetSample.r, vecScale(rUnit, offsetKm))
      : vecAdd(targetSample.r, vecScale(hHat, offsetKm));
    const vSpeed = vecNorm(targetSample.v);
    const vTarget = isControl
      ? vecScale(targetSample.v, 0.99)
      : vecAdd(vecScale(targetSample.v, 0.92), vecScale(hHat, vSpeed * 0.39));

    const toOmm = (rVec, vVec) => {
      const injElems = stateToElements(rVec, vVec);
      const e = Math.min(0.25, injElems.eccentricity);
      const nuRad = (injElems.trueAnomalyDeg * Math.PI) / 180;
      const E = Math.atan2(Math.sqrt(1 - e * e) * Math.sin(nuRad), e + Math.cos(nuRad));
      const Mdeg = (((E - e * Math.sin(E)) * 180) / Math.PI + 360) % 360;
      return ommFromElements({
        name: `SYNTH-CONJ-${idx + 1} (${offsetKm}km)`,
        noradId: 90000 + idx,
        epochIso: new Date(targetSample.timeMs).toISOString(),
        semiMajorKm: injElems.semiMajorKm,
        eccentricity: e,
        inclinationDeg: injElems.inclinationDeg,
        raanDeg: injElems.raanDeg,
        argPerigeeDeg: injElems.argPerigeeDeg,
        meanAnomalyDeg: Mdeg,
        bstar: 0
      });
    };

    // 1-step osculating-to-mean compensation so SGP4 epoch position matches rTarget within <0.2 km
    let sat = initSgp4(toOmm(rTarget, vTarget));
    const sgp4Pos0 = propagateSgp4(sat, targetSample.timeMs).r;
    const errVec = vecSub(sgp4Pos0, rTarget);
    if (vecNorm(errVec) < 40) {
      sat = initSgp4(toOmm(vecSub(rTarget, errVec), vTarget));
    }
    return sat;
  });

  const screening = screenCloseApproaches(trajectory, syntheticSats, { dSafeKm });
  const expectedFlagged = injectedOffsetsKm.filter((d) => d < dSafeKm).length;
  const detectedFlagged = screening.flaggedViolations;
  const missedCount = Math.max(0, expectedFlagged - detectedFlagged);

  return {
    dSafeKm,
    injectedOffsetsKm,
    expectedFlagged,
    detectedFlagged,
    missedCount,
    missedFraction: expectedFlagged > 0 ? Number((missedCount / expectedFlagged).toFixed(3)) : 0,
    detectedApproaches: screening.topApproaches,
    targetEpochIso: new Date(targetSample.timeMs).toISOString(),
    targetOrbitalRadiusKm: Number(rNorm.toFixed(2)),
    baseSemiMajorKm: Number(baseElems.semiMajorKm.toFixed(2))
  };
}
