/**
 * Block 3: 3-DOF Point-Mass Ascent & Orbital Insertion Dynamics (Report Eqs. 5-7)
 * Integrates equations of motion in ECI using RK4 with atmospheric drag,
 * two-stage rocket propulsion, parameterised pitch programme, and post-insertion coast.
 */

import {
  DEG2RAD,
  G0,
  MU_EARTH,
  OMEGA_EARTH,
  RAD2DEG,
  R_EARTH,
  atmosphericDensity
} from './constants.js';
import {
  eciToGeodetic,
  siteLocalFrameEci,
  stateToElements,
  vecAdd,
  vecCross,
  vecDot,
  vecNorm,
  vecScale,
  vecSub
} from './astro.js';

/**
 * Simulate 3-DOF ascent and orbital insertion + post-insertion coast arc.
 *
 * Decision / control parameters:
 * - launchTimeMs: liftoff epoch (UTC ms)
 * - azimuthDeg: launch azimuth (deg clockwise from North)
 * - pitchOverDeg: initial gravity-turn pitch kick angle (deg from vertical, e.g. 4-18 deg)
 * - pitchOverTimeS: duration of vertical rise before pitch-over (default 12 s)
 */
export function simulateAscentTrajectory({
  latDeg,
  lonDeg,
  targetAltitudeKm,
  targetInclinationDeg,
  targetRaanDeg,
  targetEccentricity = 0.001,
  tolSemiMajorKm = 25,
  tolEccentricity = 0.01,
  tolInclinationDeg = 0.5,
  launchTimeMs,
  azimuthDeg,
  vehicle,
  pitchOverDeg = 9.5,
  pitchOverTimeS = 12,
  dtAscentS = 1.0,
  coastHorizonS = 5400,
  dtCoastS = 15.0,
  recordStepS = 10.0
}) {
  const launchDate = new Date(launchTimeMs);
  const { rSite, up, east, north } = siteLocalFrameEci(latDeg, lonDeg, launchDate);

  // Initial state in ECI: pad position, Earth-rotation velocity
  let r = [...rSite];
  let v = vecCross([0, 0, OMEGA_EARTH], rSite);

  const azRad = azimuthDeg * DEG2RAD;
  const downrangeDir0 = vecAdd(
    vecScale(north, Math.cos(azRad)),
    vecScale(east, Math.sin(azRad))
  );

  // Target orbital plane normal (for closed-loop upper stage steering)
  const incRad = targetInclinationDeg * DEG2RAD;
  const raanRad = targetRaanDeg * DEG2RAD;
  const hTargetHat = [
    Math.sin(incRad) * Math.sin(raanRad),
    -Math.sin(incRad) * Math.cos(raanRad),
    Math.cos(incRad)
  ];

  // Mass breakdown (kg)
  const stage1Dry = vehicle.stage1DryMassKg;
  const stage1Prop = vehicle.stage1PropMassKg;
  const stage2Dry = vehicle.stage2DryMassKg;
  const stage2Prop = vehicle.stage2PropMassKg;
  const payload = vehicle.payloadMassKg;

  const m0 = stage1Dry + stage1Prop + stage2Dry + stage2Prop + payload;
  const stage1CutoffMass = stage1Dry + stage2Dry + stage2Prop + payload;
  const stage2StartMass = stage2Dry + stage2Prop + payload;
  const stage2DryTotal = stage2Dry + payload;

  let m = m0;
  let stage = 1;
  let t = 0;
  let maxQPa = 0;
  let dvIdealKmS = 0;
  let dvGravityLossKmS = 0;
  let dvDragLossKmS = 0;
  let burnoutAchieved = false;
  let cutoffReason = 'max_burn_time';

  const targetRadiusKm = R_EARTH + targetAltitudeKm;
  const targetCircSpeedKmS = Math.sqrt(MU_EARTH / targetRadiusKm);

  const samples = [];
  let nextRecordT = 0;

  const recordSample = (phase, qPa) => {
    const geo = eciToGeodetic(r, new Date(launchTimeMs + t * 1000));
    samples.push({
      tS: Number(t.toFixed(1)),
      timeMs: launchTimeMs + t * 1000,
      r: [...r],
      v: [...v],
      altKm: Number(geo.altKm.toFixed(3)),
      latDeg: Number(geo.latDeg.toFixed(4)),
      lonDeg: Number(geo.lonDeg.toFixed(4)),
      speedKmS: Number(vecNorm(v).toFixed(4)),
      massKg: Number(m.toFixed(1)),
      qKpa: Number((qPa / 1000).toFixed(3)),
      stage,
      phase
    });
  };

  const computeThrustDir = (rCurr, vCurr, mCurr, tCurr, currentStage) => {
    const rMag = vecNorm(rCurr);
    const rHat = vecScale(rCurr, 1 / rMag);
    const altKm = rMag - R_EARTH;
    const vRel = vecSub(vCurr, vecCross([0, 0, OMEGA_EARTH], rCurr));
    const vRelMag = vecNorm(vRel);

    // Local horizontal vector in current plane / launch azimuth
    let horiz = vecSub(vRel, vecScale(rHat, vecDot(vRel, rHat)));
    let horizMag = vecNorm(horiz);
    if (horizMag < 1e-4) {
      horiz = downrangeDir0;
      horizMag = vecNorm(horiz);
    }
    const horizHat = vecScale(horiz, 1 / horizMag);

    if (tCurr < pitchOverTimeS) {
      return rHat; // Phase 1: Vertical rise
    }
    if (tCurr < pitchOverTimeS + 14) {
      // Phase 2: Smooth pitch-over kick by pitchOverDeg toward launch azimuth
      const frac = (tCurr - pitchOverTimeS) / 14;
      const tilt = frac * pitchOverDeg * DEG2RAD;
      const dir = vecAdd(vecScale(rHat, Math.cos(tilt)), vecScale(downrangeDir0, Math.sin(tilt)));
      return vecScale(dir, 1 / vecNorm(dir));
    }
    if (currentStage === 1) {
      // Phase 3: Gravity turn following relative velocity vector (minimal AoA)
      if (vRelMag > 0.05) {
        return vecScale(vRel, 1 / vRelMag);
      }
      return horizHat;
    }

    // Phase 4 (Stage 2): Centrifugal-compensated radial-velocity & orbital-plane guidance
    const altErrKm = targetAltitudeKm - altKm;
    const vr = vecDot(vCurr, rHat); // radial speed (km/s)
    const vTangMag = vecNorm(vecSub(vCurr, vecScale(rHat, vr)));
    const aThrustCurr = vehicle.stage2ThrustN / (mCurr * 1000);
    const dvRemKmS = Math.max(0.15, targetCircSpeedKmS - vTangMag);
    const tGoS = Math.max(20, Math.min(350, dvRemKmS / Math.max(1e-4, aThrustCurr)));

    // Desired radial velocity approaches 0 smoothly as alt -> targetAltitudeKm
    const desiredVr =
      altErrKm > 0
        ? Math.min(1.05, Math.max(0.0, altErrKm * 0.0042))
        : Math.max(-0.35, altErrKm * 0.015);

    // Effective gravity minus centrifugal relief (km/s^2)
    const gEff = MU_EARTH / (rMag * rMag) - (vTangMag * vTangMag) / rMag;
    const tauS = 7.0;
    const aRadialCmd = (desiredVr - vr) / tauS + gEff;
    const sinPitch = Math.max(-0.45, Math.min(0.92, aRadialCmd / Math.max(1e-5, aThrustCurr)));
    const cosPitch = Math.sqrt(Math.max(0, 1 - sinPitch * sinPitch));

    // Tangential direction projected onto target orbital plane to correct residual RAAN/inc drift
    let tangInTargetPlane = vecCross(hTargetHat, rHat);
    const tangNorm = vecNorm(tangInTargetPlane);
    if (tangNorm > 1e-4) {
      tangInTargetPlane = vecScale(tangInTargetPlane, 1 / tangNorm);
      if (vecDot(tangInTargetPlane, horizHat) < 0) {
        tangInTargetPlane = vecScale(tangInTargetPlane, -1);
      }
    } else {
      tangInTargetPlane = horizHat;
    }

    // Blend current horizontal velocity vector with target-plane tangent (plane steering)
    const blendedHoriz = vecAdd(vecScale(horizHat, 0.5), vecScale(tangInTargetPlane, 0.5));
    const blendedHat = vecScale(blendedHoriz, 1 / vecNorm(blendedHoriz));

    const u = vecAdd(vecScale(blendedHat, cosPitch), vecScale(rHat, sinPitch));
    return vecScale(u, 1 / vecNorm(u));
  };

  const derivatives = (rCurr, vCurr, mCurr, tCurr, currentStage) => {
    const rMag = vecNorm(rCurr);
    const altKm = rMag - R_EARTH;
    const thrustN = currentStage === 1 ? vehicle.stage1ThrustN : vehicle.stage2ThrustN;
    const ispS = currentStage === 1 ? vehicle.stage1IspS : vehicle.stage2IspS;

    // Gravity acceleration (km/s^2)
    const gMag = MU_EARTH / (rMag * rMag);
    const aGrav = vecScale(rCurr, -gMag / rMag);

    // Atmospheric drag acceleration (km/s^2)
    const vRel = vecSub(vCurr, vecCross([0, 0, OMEGA_EARTH], rCurr));
    const vRelMagKmS = vecNorm(vRel);
    const vRelMS = vRelMagKmS * 1000;
    const rho = atmosphericDensity(altKm);
    const qPa = 0.5 * rho * vRelMS * vRelMS;
    // F_drag (N) = 0.5 * rho * v^2 * Cd*A; a_drag (km/s^2) = F_drag / (m * 1000)
    const dragForceN = qPa * vehicle.cdAreaM2;
    const aDrag = vRelMagKmS > 1e-8
      ? vecScale(vRel, -dragForceN / (mCurr * 1000 * vRelMagKmS))
      : [0, 0, 0];

    // Thrust acceleration (km/s^2) = thrustN / (mCurr * 1000)
    const uHat = computeThrustDir(rCurr, vCurr, mCurr, tCurr, currentStage);
    const aThrustMag = thrustN / (mCurr * 1000);
    const aThrust = vecScale(uHat, aThrustMag);

    const dmDt = -thrustN / (ispS * G0 * 1000); // kg/s (since G0 is in km/s^2, G0*1000 = 9.80665 m/s^2)
    const aTotal = vecAdd(vecAdd(aGrav, aDrag), aThrust);

    return {
      dr: vCurr,
      dv: aTotal,
      dm: dmDt,
      qPa,
      aThrustMag,
      aGrav,
      aDrag
    };
  };

  recordSample('ascent-stage1', 0);
  nextRecordT = recordStepS;

  const maxAscentTimeS = vehicle.burnTimeMaxS || 720;

  while (t < maxAscentTimeS) {
    // Stage 1 burnout -> stage separation
    if (stage === 1 && m <= stage1CutoffMass) {
      m = stage2StartMass; // Jettison stage 1 dry mass
      stage = 2;
    }

    // Stage 2 fuel exhaustion
    if (stage === 2 && m <= stage2DryTotal) {
      cutoffReason = 'stage2_propellant_exhausted';
      break;
    }

    // Check orbital insertion cutoff criteria during stage 2
    const rMagNow = vecNorm(r);
    const altNowKm = rMagNow - R_EARTH;
    const vMagNow = vecNorm(v);
    if (stage === 2 && altNowKm >= targetAltitudeKm - 30) {
      const elemsNow = stateToElements(r, v);
      // Cutoff when semi-major axis reaches target radius
      if (elemsNow.semiMajorKm >= targetRadiusKm - 1.5 && vMagNow >= targetCircSpeedKmS * 0.992) {
        burnoutAchieved = true;
        cutoffReason = 'target_orbit_insertion';
        break;
      }
    }

    // Crash / sub-surface safety check
    if (altNowKm < -0.5) {
      cutoffReason = 'impact_ground';
      break;
    }

    // RK4 step
    const h = dtAscentS;
    const k1 = derivatives(r, v, m, t, stage);
    const r2 = vecAdd(r, vecScale(k1.dr, 0.5 * h));
    const v2 = vecAdd(v, vecScale(k1.dv, 0.5 * h));
    const m2 = Math.max(stage === 1 ? stage1CutoffMass : stage2DryTotal, m + 0.5 * h * k1.dm);

    const k2 = derivatives(r2, v2, m2, t + 0.5 * h, stage);
    const r3 = vecAdd(r, vecScale(k2.dr, 0.5 * h));
    const v3 = vecAdd(v, vecScale(k2.dv, 0.5 * h));
    const m3 = Math.max(stage === 1 ? stage1CutoffMass : stage2DryTotal, m + 0.5 * h * k2.dm);

    const k3 = derivatives(r3, v3, m3, t + 0.5 * h, stage);
    const r4 = vecAdd(r, vecScale(k3.dr, h));
    const v4 = vecAdd(v, vecScale(k3.dv, h));
    const m4 = Math.max(stage === 1 ? stage1CutoffMass : stage2DryTotal, m + h * k3.dm);

    const k4 = derivatives(r4, v4, m4, t + h, stage);

    r = vecAdd(r, vecScale(vecAdd(vecAdd(k1.dr, vecScale(k2.dr, 2)), vecAdd(vecScale(k3.dr, 2), k4.dr)), h / 6));
    v = vecAdd(v, vecScale(vecAdd(vecAdd(k1.dv, vecScale(k2.dv, 2)), vecAdd(vecScale(k3.dv, 2), k4.dv)), h / 6));
    m = m + (h / 6) * (k1.dm + 2 * k2.dm + 2 * k3.dm + k4.dm);
    t += h;

    if (k1.qPa > maxQPa) maxQPa = k1.qPa;
    dvIdealKmS += k1.aThrustMag * h;
    // Gravity loss along velocity vector
    const vHat = vecNorm(v) > 1e-6 ? vecScale(v, 1 / vecNorm(v)) : [0, 0, 0];
    dvGravityLossKmS += Math.max(0, -vecDot(k1.aGrav, vHat) * h);
    dvDragLossKmS += vecNorm(k1.aDrag) * h;

    if (t >= nextRecordT - 1e-6) {
      recordSample(stage === 1 ? 'ascent-stage1' : 'ascent-stage2', k1.qPa);
      nextRecordT += recordStepS;
    }
  }

  const insertionTimeS = t;
  const insertionState = { r: [...r], v: [...v], massKg: m, tS: insertionTimeS };
  const achievedElements = stateToElements(r, v);

  // Propellant consumed across both stages
  const stage1UsedKg = stage === 1 ? (m0 - m) : stage1Prop;
  const stage2UsedKg = stage === 2 ? (stage2StartMass - m) : 0;
  const totalPropellantUsedKg = stage1UsedKg + stage2UsedKg;

  // Compute Eq. (11) orbital-insertion accuracy metric E_ins
  const dA = achievedElements.semiMajorKm - targetRadiusKm;
  const dE = achievedElements.eccentricity - targetEccentricity;
  const dI = achievedElements.inclinationDeg - targetInclinationDeg;
  const insertionError = Math.sqrt(
    (dA / tolSemiMajorKm) ** 2 +
    (dE / tolEccentricity) ** 2 +
    (dI / tolInclinationDeg) ** 2
  );

  // Record exact insertion point
  recordSample('insertion', 0);

  // Post-insertion orbital coast arc (two-body + J2) up to coastHorizonS for close-approach screening
  if (achievedElements.perigeeAltKm > 100 && coastHorizonS > t) {
    let tCoast = t;
    let rC = [...r];
    let vC = [...v];
    let nextCoastSample = Math.ceil(t / recordStepS) * recordStepS;
    while (tCoast < coastHorizonS) {
      const step = Math.min(dtCoastS, coastHorizonS - tCoast);
      const rk = rk4TwoBodyJ2Step(rC, vC, step);
      rC = rk.r;
      vC = rk.v;
      tCoast += step;
      if (tCoast >= nextCoastSample - 1e-6 || tCoast >= coastHorizonS - 1e-6) {
        const geo = eciToGeodetic(rC, new Date(launchTimeMs + tCoast * 1000));
        samples.push({
          tS: Number(tCoast.toFixed(1)),
          timeMs: launchTimeMs + tCoast * 1000,
          r: [...rC],
          v: [...vC],
          altKm: Number(geo.altKm.toFixed(3)),
          latDeg: Number(geo.latDeg.toFixed(4)),
          lonDeg: Number(geo.lonDeg.toFixed(4)),
          speedKmS: Number(vecNorm(vC).toFixed(4)),
          massKg: Number(m.toFixed(1)),
          qKpa: 0,
          stage: 2,
          phase: 'orbit-coast'
        });
        nextCoastSample += recordStepS;
      }
    }
  }

  const maxQKpa = maxQPa / 1000;
  const feasibleVehicle =
    cutoffReason !== 'impact_ground' &&
    achievedElements.perigeeAltKm > 130 &&
    maxQKpa <= vehicle.qMaxKpa &&
    Math.abs(dI) <= Math.max(2.0, tolInclinationDeg * 4);

  return {
    launchTimeIso: launchDate.toISOString(),
    launchTimeMs,
    azimuthDeg: Number(azimuthDeg.toFixed(3)),
    pitchOverDeg: Number(pitchOverDeg.toFixed(2)),
    burnoutAchieved,
    cutoffReason,
    feasibleVehicle,
    insertionTimeS: Number(insertionTimeS.toFixed(1)),
    insertionState,
    achievedElements: {
      semiMajorKm: Number(achievedElements.semiMajorKm.toFixed(2)),
      eccentricity: Number(achievedElements.eccentricity.toFixed(5)),
      inclinationDeg: Number(achievedElements.inclinationDeg.toFixed(3)),
      raanDeg: Number(achievedElements.raanDeg.toFixed(3)),
      perigeeAltKm: Number(achievedElements.perigeeAltKm.toFixed(2)),
      apogeeAltKm: Number(achievedElements.apogeeAltKm.toFixed(2))
    },
    insertionError: Number(insertionError.toFixed(4)),
    deltaVBudget: {
      idealKmS: Number(dvIdealKmS.toFixed(3)),
      gravityLossKmS: Number(dvGravityLossKmS.toFixed(3)),
      dragLossKmS: Number(dvDragLossKmS.toFixed(3)),
      finalSpeedKmS: Number(vecNorm(v).toFixed(3))
    },
    propellantUsedKg: Number(totalPropellantUsedKg.toFixed(1)),
    stage1UsedKg: Number(stage1UsedKg.toFixed(1)),
    stage2UsedKg: Number(stage2UsedKg.toFixed(1)),
    maxQKpa: Number(maxQKpa.toFixed(2)),
    samples
  };
}

/**
 * Helper RK4 step for two-body + J2 coast propagation (used by both ascent coast & Block 4).
 */
export function rk4TwoBodyJ2Step(r, v, dtS) {
  const accel = (pos) => {
    const x = pos[0], y = pos[1], z = pos[2];
    const r2 = x * x + y * y + z * z;
    const rMag = Math.sqrt(r2);
    const r3 = r2 * rMag;
    const j2Factor = 1.5 * 1.08262668e-3 * (R_EARTH * R_EARTH) / r2;
    const z2r2 = (z * z) / r2;
    const coeffXY = -MU_EARTH / r3 * (1 + j2Factor * (1 - 5 * z2r2));
    const coeffZ = -MU_EARTH / r3 * (1 + j2Factor * (3 - 5 * z2r2));
    return [coeffXY * x, coeffXY * y, coeffZ * z];
  };

  const k1r = v;
  const k1v = accel(r);

  const r2 = vecAdd(r, vecScale(k1r, 0.5 * dtS));
  const v2 = vecAdd(v, vecScale(k1v, 0.5 * dtS));
  const k2r = v2;
  const k2v = accel(r2);

  const r3 = vecAdd(r, vecScale(k2r, 0.5 * dtS));
  const v3 = vecAdd(v, vecScale(k2v, 0.5 * dtS));
  const k3r = v3;
  const k3v = accel(r3);

  const r4 = vecAdd(r, vecScale(k3r, dtS));
  const v4 = vecAdd(v, vecScale(k3v, dtS));
  const k4r = v4;
  const k4v = accel(r4);

  return {
    r: vecAdd(r, vecScale(vecAdd(vecAdd(k1r, vecScale(k2r, 2)), vecAdd(vecScale(k3r, 2), k4r)), dtS / 6)),
    v: vecAdd(v, vecScale(vecAdd(vecAdd(k1v, vecScale(k2v, 2)), vecAdd(vecScale(k3v, 2), k4v)), dtS / 6))
  };
}
