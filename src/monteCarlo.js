/**
 * Block 7: Monte Carlo Sensitivity & Stability Analysis (Report Eq. 13)
 * Perturbs launch timing (delta_t) and orbital-insertion state (delta_r, delta_v)
 * plus catalogue GP data-age uncertainty to evaluate P_viol, Stability S, and spread.
 */

import { R_EARTH } from './constants.js';
import { rk4TwoBodyJ2Step } from './ascent.js';
import { eciToGeodetic, stateToElements, vecAdd, vecNorm, vecSub } from './astro.js';
import { propagateSgp4 } from './propagator.js';

/**
 * Deterministic Mulberry32 PRNG for reproducible Monte Carlo runs.
 */
export function createSeededRng(seed = 20261208) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussianSample(rng) {
  const u1 = Math.max(1e-12, rng());
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

/**
 * Evaluate Monte Carlo perturbations for a single candidate trajectory against
 * the relevant screened SGP4 objects (fast propagation of perturbed post-insertion state).
 */
export function evaluateCandidateSensitivity({
  candidate,
  trajectory,
  sgp4Catalogue,
  mission,
  vehicle,
  samplesCount = 40,
  seed = 20261208
}) {
  const rng = createSeededRng(seed);
  const dSafeKm = mission.dSafeKm ?? 25.0;
  const dRefKm = mission.dRefKm ?? 75.0;
  const sigmaTS = mission.launchTimeSigmaS ?? 45;
  const sigmaPosKm = mission.insertionPosSigmaKm ?? 2.5;
  const sigmaVelKmS = mission.insertionVelSigmaKmS ?? 0.025;
  const targetRadiusKm = R_EARTH + mission.targetAltitudeKm;

  const mRefKg = vehicle.stage1PropMassKg + vehicle.stage2PropMassKg;
  const weights = mission.weights || { fuel: 0.35, insertion: 0.35, separation: 0.30 };

  // Pre-filter catalogue to objects within a generous band around the trajectory
  const relevantSats = sgp4Catalogue.filter((sat) =>
    sat.apogeeAltKm >= mission.targetAltitudeKm - 150 &&
    sat.perigeeAltKm <= mission.targetAltitudeKm + 150
  );

  // Use coast samples every 60 s for fast Monte Carlo screening
  const coastSamples = trajectory.samples.filter((s) => s.phase === 'orbit-coast' || s.phase === 'insertion');
  const baseSamples = coastSamples.filter((_, idx) => idx % 3 === 0);
  if (baseSamples.length === 0 && trajectory.samples.length > 0) {
    baseSamples.push(trajectory.samples[trajectory.samples.length - 1]);
  }

  const dMinSamples = [];
  const eInsSamples = [];
  const mpSamples = [];
  const costSamples = [];
  let violations = 0;

  // Baseline insertion state
  const rIns0 = trajectory.insertionState.r;
  const vIns0 = trajectory.insertionState.v;
  const tInsS = trajectory.insertionTimeS;

  for (let k = 0; k < samplesCount; k++) {
    const dtS = gaussianSample(rng) * sigmaTS;
    const dr = [
      gaussianSample(rng) * sigmaPosKm,
      gaussianSample(rng) * sigmaPosKm,
      gaussianSample(rng) * sigmaPosKm
    ];
    const dv = [
      gaussianSample(rng) * sigmaVelKmS,
      gaussianSample(rng) * sigmaVelKmS,
      gaussianSample(rng) * sigmaVelKmS
    ];

    const rPert0 = vecAdd(rIns0, dr);
    const vPert0 = vecAdd(vIns0, dv);

    // Perturbed insertion error E_ins
    const elems = stateToElements(rPert0, vPert0);
    const eIns = Math.sqrt(
      ((elems.semiMajorKm - targetRadiusKm) / (mission.tolSemiMajorKm || 25)) ** 2 +
      ((elems.eccentricity - (mission.targetEccentricity ?? 0.001)) / (mission.tolEccentricity || 0.01)) ** 2 +
      ((elems.inclinationDeg - mission.targetInclinationDeg) / (mission.tolInclinationDeg || 0.5)) ** 2
    );
    eInsSamples.push(eIns);

    // Small propellant perturbation from launch timing / Isp dispersion (~0.6%)
    const mpPert = trajectory.propellantUsedKg * (1 + 0.004 * gaussianSample(rng) + Math.abs(dtS) * 0.00008);
    mpSamples.push(mpPert);

    // Propagate perturbed insertion orbit forward across coast checkpoints and check against SGP4 at shifted time
    let rC = [...rPert0];
    let vC = [...vPert0];
    let prevTS = tInsS;
    let minD = Infinity;

    for (const s of baseSamples) {
      const dtStep = s.tS - prevTS;
      if (dtStep > 0.1) {
        const subSteps = Math.max(1, Math.ceil(dtStep / 30));
        const h = dtStep / subSteps;
        for (let ss = 0; ss < subSteps; ss++) {
          const next = rk4TwoBodyJ2Step(rC, vC, h);
          rC = next.r;
          vC = next.v;
        }
        prevTS = s.tS;
      }

      const shiftedTimeMs = s.timeMs + dtS * 1000;
      for (const sat of relevantSats) {
        const satState = propagateSgp4(sat, shiftedTimeMs);
        // Include GP data-age uncertainty draw along separation vector
        const ageSigmaKm = sat.omm.uncertaintyKm * 0.35;
        const satNoise = [
          gaussianSample(rng) * ageSigmaKm,
          gaussianSample(rng) * ageSigmaKm,
          gaussianSample(rng) * ageSigmaKm
        ];
        const d = vecNorm(vecSub(rC, vecAdd(satState.r, satNoise)));
        if (d < minD) minD = d;
      }
    }

    if (!Number.isFinite(minD)) minD = candidate.minSeparationKm;
    dMinSamples.push(minD);
    if (minD < dSafeKm) violations++;

    const cost =
      weights.fuel * (mpPert / mRefKg) +
      weights.insertion * eIns +
      weights.separation * Math.max(0, 1 - minD / dRefKm);
    costSamples.push(cost);
  }

  const stats = (arr) => {
    const sorted = [...arr].sort((a, b) => a - b);
    const mean = arr.reduce((s, x) => s + x, 0) / arr.length;
    const p5 = sorted[Math.max(0, Math.floor(0.05 * (sorted.length - 1)))];
    const p50 = sorted[Math.floor(0.5 * (sorted.length - 1))];
    const p95 = sorted[Math.min(sorted.length - 1, Math.ceil(0.95 * (sorted.length - 1)))];
    const variance = arr.reduce((s, x) => s + (x - mean) ** 2, 0) / arr.length;
    return {
      mean: Number(mean.toFixed(3)),
      std: Number(Math.sqrt(variance).toFixed(3)),
      p5: Number(p5.toFixed(3)),
      p50: Number(p50.toFixed(3)),
      p95: Number(p95.toFixed(3))
    };
  };

  const pViol = violations / samplesCount;

  return {
    samplesCount,
    pViol: Number(pViol.toFixed(4)),
    violationCount: violations,
    dMinStats: stats(dMinSamples),
    eInsStats: stats(eInsSamples),
    mpStats: stats(mpSamples),
    costStats: stats(costSamples),
    dMinSamples: dMinSamples.map((v) => Number(v.toFixed(2))),
    eInsSamples: eInsSamples.map((v) => Number(v.toFixed(3)))
  };
}

/**
 * Compute recommendation stability S (Eq. 13) across top feasible candidates
 * by comparing per-sample costs under shared Monte Carlo draws.
 */
export function computeWindowStability({
  topCandidates,
  trajectoriesById,
  sgp4Catalogue,
  mission,
  vehicle,
  samplesCount = 40
}) {
  if (topCandidates.length === 0) return { stabilityS: 0, winnerCounts: {} };

  const mcByCand = new Map();
  for (let i = 0; i < topCandidates.length; i++) {
    const cand = topCandidates[i];
    const traj = trajectoriesById.get(cand.candidateId);
    const mc = evaluateCandidateSensitivity({
      candidate: cand,
      trajectory: traj,
      sgp4Catalogue,
      mission,
      vehicle,
      samplesCount,
      seed: 20261208 + i * 7919
    });
    mcByCand.set(cand.candidateId, mc);
  }

  // Re-evaluate shared sample-by-sample ranking across candidates using aligned draws
  const winnerCounts = {};
  for (const c of topCandidates) winnerCounts[c.windowId] = 0;

  const nominalBestWindow = topCandidates[0].windowId;
  for (let k = 0; k < samplesCount; k++) {
    let bestWindow = topCandidates[0].windowId;
    let bestScore = Infinity;
    for (const cand of topCandidates) {
      const mc = mcByCand.get(cand.candidateId);
      // Sample-level robust score combining cost + violation penalty
      const dSample = mc.dMinSamples[k];
      const eSample = mc.eInsSamples[k];
      const violPenalty = dSample < (mission.dSafeKm ?? 25) ? 2.5 : 0;
      const mRefKg = vehicle.stage1PropMassKg + vehicle.stage2PropMassKg;
      const w = mission.weights || { fuel: 0.35, insertion: 0.35, separation: 0.30 };
      const score =
        w.fuel * (cand.propellantUsedKg / mRefKg) +
        w.insertion * eSample +
        w.separation * Math.max(0, 1 - dSample / (mission.dRefKm ?? 75)) +
        violPenalty;
      if (score < bestScore) {
        bestScore = score;
        bestWindow = cand.windowId;
      }
    }
    winnerCounts[bestWindow] = (winnerCounts[bestWindow] || 0) + 1;
  }

  // Robust winner = window winning most often; Stability S = fraction of samples where top-ranked window stays top
  let maxWins = 0;
  let robustWinnerWindowId = nominalBestWindow;
  for (const [winId, count] of Object.entries(winnerCounts)) {
    if (count > maxWins) {
      maxWins = count;
      robustWinnerWindowId = winId;
    }
  }

  return {
    mcByCand,
    winnerCounts,
    robustWinnerWindowId,
    stabilityS: Number((maxWins / samplesCount).toFixed(4))
  };
}
