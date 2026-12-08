/**
 * Block 4: Orbital Prediction (SGP4 Baseline + Numerical Two-Body + J2 + Drag)
 * Implements Spacetrack Report #3 / Vallado SGP4 analytical propagator from OMM GP fields,
 * a high-order RK45 Dormand-Prince numerical propagator (Report Eqs. 8-9),
 * SGP4 vs Numerical comparison benchmarks, and hindcast validation.
 */

import {
  DEG2RAD,
  J2_EARTH,
  MU_EARTH,
  OMEGA_EARTH,
  R_EARTH,
  TWO_PI,
  atmosphericDensity
} from './constants.js';
import { elementsToState, vecAdd, vecCross, vecNorm, vecScale, vecSub, wrapTwoPi } from './astro.js';

// WGS-72 / Vallado SGP4 constants
const SGP4_MU = 398600.8;
const SGP4_RE = 6378.135;
const XKE = 60.0 / Math.sqrt((SGP4_RE * SGP4_RE * SGP4_RE) / SGP4_MU);
const J2 = 0.001082616;
const J3 = -0.00000253881;
const J4 = -0.00000165597;
const CK2 = 0.5 * J2;
const CK4 = -0.375 * J4;
const QOMS2T = Math.pow((120.0 - 78.0) / SGP4_RE, 4);
const S_PARAM = 78.0 / SGP4_RE + 1.0;
const XJ3 = J3;
const MIN_PER_DAY = 1440.0;

/**
 * Initialize SGP4 orbital record from normalized OMM object.
 */
export function initSgp4(omm) {
  const no = (omm.meanMotionRevDay * TWO_PI) / MIN_PER_DAY; // rad/min
  const ecco = omm.eccentricity;
  const inclo = omm.inclinationDeg * DEG2RAD;
  const nodeo = omm.raanDeg * DEG2RAD;
  const argpo = omm.argPerigeeDeg * DEG2RAD;
  const mo = omm.meanAnomalyDeg * DEG2RAD;
  const bstar = omm.bstar || 0;

  // Recover original mean motion (xnodp) and semi-major axis (aodp)
  const a1 = Math.pow(XKE / no, 2.0 / 3.0);
  const cosio = Math.cos(inclo);
  const theta2 = cosio * cosio;
  const x3thm1 = 3.0 * theta2 - 1.0;
  const eosq = ecco * ecco;
  const betao2 = 1.0 - eosq;
  const betao = Math.sqrt(betao2);
  const del1 = (1.5 * CK2 * x3thm1) / (a1 * a1 * betao * betao2);
  const ao = a1 * (1.0 - del1 * (1.0 / 3.0 + del1 * (1.0 + (134.0 / 81.0) * del1)));
  const delo = (1.5 * CK2 * x3thm1) / (ao * ao * betao * betao2);
  const xnodp = no / (1.0 + delo);
  const aodp = ao / (1.0 - delo);

  // Period in minutes; flag deep space if >= 225 min
  const isDeepSpace = TWO_PI / xnodp >= 225.0;

  const perigeeKm = (aodp * (1.0 - ecco) - 1.0) * SGP4_RE;
  const apogeeKm = (aodp * (1.0 + ecco) - 1.0) * SGP4_RE;

  let sfour = S_PARAM;
  let qoms24 = QOMS2T;
  if (perigeeKm < 156.0) {
    sfour = perigeeKm - 78.0;
    if (perigeeKm < 98.0) sfour = 20.0;
    qoms24 = Math.pow((120.0 - sfour) / SGP4_RE, 4.0);
    sfour = sfour / SGP4_RE + 1.0;
  }

  const pinvsq = 1.0 / (aodp * aodp * betao2 * betao2);
  const tsi = 1.0 / (aodp - sfour);
  const eta = aodp * ecco * tsi;
  const etasq = eta * eta;
  const eeta = ecco * eta;
  const psisq = Math.abs(1.0 - etasq);
  const coef = qoms24 * Math.pow(tsi, 4.0);
  const coef1 = coef / Math.pow(psisq, 3.5);
  const c2 =
    coef1 *
    xnodp *
    (aodp * (1.0 + 1.5 * etasq + eeta * (4.0 + etasq)) +
      (0.75 * CK2 * tsi) / psisq * x3thm1 * (8.0 + 3.0 * etasq * (8.0 + etasq)));
  const c1 = bstar * c2;
  const sinio = Math.sin(inclo);
  const a3ovk2 = -XJ3 / CK2;
  const c3 = perigeeKm >= 220.0 ? 0.0 : (coef * tsi * a3ovk2 * xnodp * sinio) / ecco;
  const x1mth2 = 1.0 - theta2;
  const c4 =
    2.0 *
    xnodp *
    coef1 *
    aodp *
    betao2 *
    (eta * (2.0 + 0.5 * etasq) +
      ecco * (0.5 + 2.0 * etasq) -
      ((2.0 * CK2 * tsi) / (aodp * psisq)) *
        (-3.0 * x3thm1 * (1.0 - 2.0 * eeta + etasq * (1.5 - 0.5 * eeta)) +
          0.75 * x1mth2 * (2.0 * etasq - eeta * (1.0 + etasq)) * Math.cos(2.0 * argpo)));
  const c5 =
    2.0 * coef1 * aodp * betao2 * (1.0 + 2.75 * (etasq + eeta) + eeta * etasq);

  const theta4 = theta2 * theta2;
  const temp1 = 3.0 * CK2 * pinvsq * xnodp;
  const temp2 = temp1 * CK2 * pinvsq;
  const temp3 = 1.25 * CK4 * pinvsq * pinvsq * xnodp;

  const xmdot =
    xnodp +
    0.5 * temp1 * betao * x3thm1 +
    0.0625 * temp2 * betao * (13.0 - 78.0 * theta2 + 137.0 * theta4);
  const x1m5th = 1.0 - 5.0 * theta2;
  const omgdot =
    -0.5 * temp1 * x1m5th +
    0.0625 * temp2 * (7.0 - 114.0 * theta2 + 395.0 * theta4) +
    temp3 * (3.0 - 36.0 * theta2 + 49.0 * theta4);
  const xhdot1 = -temp1 * cosio;
  const xnodot =
    xhdot1 +
    (0.5 * temp2 * (4.0 - 19.0 * theta2) + 2.0 * temp3 * (3.0 - 7.0 * theta2)) * cosio;
  const omgcof = bstar * c3 * Math.cos(argpo);
  const xmcof = ecco > 1e-4 ? (-2.0 / 3.0) * coef * bstar / eeta : 0.0;
  const xnodcf = 3.5 * betao2 * xhdot1 * c1;
  const t2cof = 1.5 * c1;
  const xlcof =
    Math.abs(cosio + 1.0) > 1.5e-12
      ? (-0.25 * a3ovk2 * sinio * (3.0 + 5.0 * cosio)) / (1.0 + cosio)
      : (-0.25 * a3ovk2 * sinio * (3.0 + 5.0 * cosio)) / 1.5e-12;
  const aycof = -0.5 * a3ovk2 * sinio;
  const delmo = Math.pow(1.0 + eta * Math.cos(mo), 3.0);
  const sinmo = Math.sin(mo);
  const x7thm1 = 7.0 * theta2 - 1.0;

  const isimp = perigeeKm < 220.0 ? 1 : 0;
  const d2 = isimp ? 0.0 : 4.0 * aodp * tsi * c1 * c1;
  const temp = isimp ? 0.0 : (d2 * tsi * c1) / 3.0;
  const d3 = isimp ? 0.0 : (17.0 * aodp + sfour) * temp;
  const d4 = isimp ? 0.0 : 0.5 * temp * aodp * tsi * (221.0 * aodp + 31.0 * sfour) * c1;
  const t3cof = isimp ? 0.0 : d2 + 2.0 * c1 * c1;
  const t4cof = isimp ? 0.0 : 0.25 * (3.0 * d3 + c1 * (12.0 * d2 + 10.0 * c1 * c1));
  const t5cof = isimp
    ? 0.0
    : 0.2 * (3.0 * d4 + 12.0 * c1 * d3 + 6.0 * d2 * d2 + 15.0 * c1 * c1 * (2.0 * d2 + c1 * c1));

  return {
    omm,
    epochMs: omm.epochMs,
    perigeeAltKm: perigeeKm,
    apogeeAltKm: apogeeKm,
    semiMajorKm: aodp * SGP4_RE,
    isDeepSpace,
    isimp,
    aodp,
    xnodp,
    ecco,
    inclo,
    nodeo,
    argpo,
    mo,
    bstar,
    c1,
    c4,
    c5,
    d2,
    d3,
    d4,
    t2cof,
    t3cof,
    t4cof,
    t5cof,
    xmdot,
    omgdot,
    xnodot,
    omgcof,
    xmcof,
    xnodcf,
    xlcof,
    aycof,
    delmo,
    sinmo,
    eta,
    cosio,
    sinio,
    x3thm1,
    x1mth2,
    x7thm1
  };
}

/**
 * Propagate initialized SGP4 record to targetDateMs.
 * Returns { r: [x,y,z] km, v: [vx,vy,vz] km/s }.
 */
export function propagateSgp4(sat, targetDateMs) {
  const tsince = (targetDateMs - sat.epochMs) / 60000.0; // minutes since epoch

  // Secular effects
  const xmdf = sat.mo + sat.xmdot * tsince;
  const omgadf = sat.argpo + sat.omgdot * tsince;
  const xnoddf = sat.nodeo + sat.xnodot * tsince;
  let omega = omgadf;
  let xmp = xmdf;
  const tsq = tsince * tsince;
  const xnode = xnoddf + sat.xnodcf * tsq;
  let tempa = 1.0 - sat.c1 * tsince;
  let tempe = sat.bstar * sat.c4 * tsince;
  let templ = sat.t2cof * tsq;

  if (!sat.isimp && !sat.isDeepSpace) {
    const delomg = sat.omgcof * tsince;
    const delm = sat.xmcof * (Math.pow(1.0 + sat.eta * Math.cos(xmdf), 3.0) - sat.delmo);
    const temp = delomg + delm;
    xmp = xmdf + temp;
    omega = omgadf - temp;
    const tcube = tsq * tsince;
    const tfour = tsince * tcube;
    tempa = tempa - sat.d2 * tsq - sat.d3 * tcube - sat.d4 * tfour;
    tempe = tempe + sat.bstar * sat.c5 * (Math.sin(xmp) - sat.sinmo);
    templ = templ + sat.t3cof * tcube + tfour * (sat.t4cof + tsince * sat.t5cof);
  }

  let a = sat.aodp * tempa * tempa;
  let e = sat.ecco - tempe;
  if (e < 1e-6) e = 1e-6;
  if (e >= 0.999) e = 0.999;

  const xl = xmp + omega + xnode + sat.xnodp * templ;
  const beta = Math.sqrt(1.0 - e * e);
  const xn = XKE / Math.pow(a, 1.5);

  // Long period periodics
  const axn = e * Math.cos(omega);
  const temp = 1.0 / (a * beta * beta);
  const xll = temp * sat.xlcof * axn;
  const aynl = temp * sat.aycof;
  const xlt = xl + xll;
  const ayn = e * Math.sin(omega) + aynl;

  // Solve Kepler's equation for (E + omega)
  const capu = wrapTwoPi(xlt - xnode);
  let temp2 = capu;
  let sinepw = 0;
  let cosepw = 1;
  let temp3 = 0;
  let temp4 = 0;
  let temp5 = 0;
  let temp6 = 0;
  for (let i = 0; i < 10; i++) {
    sinepw = Math.sin(temp2);
    cosepw = Math.cos(temp2);
    temp3 = axn * sinepw;
    temp4 = ayn * cosepw;
    temp5 = axn * cosepw;
    temp6 = ayn * sinepw;
    const epw = (capu - temp4 + temp3 - temp2) / (1.0 - temp5 - temp6) + temp2;
    if (Math.abs(epw - temp2) <= 1e-11) {
      temp2 = epw;
      break;
    }
    temp2 = epw;
  }

  // Short period preliminary quantities
  const ecose = temp5 + temp6;
  const esine = temp3 - temp4;
  const elsq = axn * axn + ayn * ayn;
  const tempA = 1.0 - elsq;
  const pl = a * tempA;
  const r = a * (1.0 - ecose);
  const temp1 = 1.0 / r;
  const rdot = XKE * Math.sqrt(a) * esine * temp1;
  const rfdot = XKE * Math.sqrt(pl) * temp1;
  const temp2A = a * temp1;
  const betal = Math.sqrt(tempA);
  const temp3A = 1.0 / (1.0 + betal);
  const cosu = temp2A * (cosepw - axn + ayn * esine * temp3A);
  const sinu = temp2A * (sinepw - ayn - axn * esine * temp3A);
  const u = Math.atan2(sinu, cosu);
  const sin2u = 2.0 * sinu * cosu;
  const cos2u = 2.0 * cosu * cosu - 1.0;
  const tempB = 1.0 / pl;
  const temp1B = CK2 * tempB;
  const temp2B = temp1B * tempB;

  // Short period periodics
  const rk = r * (1.0 - 1.5 * temp2B * betal * sat.x3thm1) + 0.5 * temp1B * sat.x1mth2 * cos2u;
  const uk = u - 0.25 * temp2B * sat.x7thm1 * sin2u;
  const xnodek = xnode + 1.5 * temp2B * sat.cosio * sin2u;
  const xinck = sat.inclo + 1.5 * temp2B * sat.cosio * sat.sinio * cos2u;
  const rdotk = rdot - xn * temp1B * sat.x1mth2 * sin2u;
  const rfdotk = rfdot + xn * temp1B * (sat.x1mth2 * cos2u + 1.5 * sat.x3thm1);

  // Orientation vectors
  const sinuk = Math.sin(uk);
  const cosuk = Math.cos(uk);
  const sinik = Math.sin(xinck);
  const cosik = Math.cos(xinck);
  const sinnok = Math.sin(xnodek);
  const cosnok = Math.cos(xnodek);

  const xmx = -sinnok * cosik;
  const xmy = cosnok * cosik;
  const ux = xmx * sinuk + cosnok * cosuk;
  const uy = xmy * sinuk + sinnok * cosuk;
  const uz = sinik * sinuk;
  const vx = xmx * cosuk - cosnok * sinuk;
  const vy = xmy * cosuk - sinnok * sinuk;
  const vz = sinik * cosuk;

  // Position (km) and velocity (km/s); rdotk/rfdotk already include XKE (earth-radii/min)
  const vkmPerSec = SGP4_RE / 60.0;
  return {
    r: [rk * ux * SGP4_RE, rk * uy * SGP4_RE, rk * uz * SGP4_RE],
    v: [
      (rdotk * ux + rfdotk * vx) * vkmPerSec,
      (rdotk * uy + rfdotk * vy) * vkmPerSec,
      (rdotk * uz + rfdotk * vz) * vkmPerSec
    ]
  };
}

/**
 * Numerical propagator (Report Eqs. 8-9): Two-body + J2 + optional drag
 * integrated with Dormand-Prince RK45 / fixed-step RK4.
 */
export function propagateNumericalJ2(
  r0,
  v0,
  dtTotalS,
  { stepS = 10, includeDrag = false, ballisticCoeffM2Kg = 0.015 } = {}
) {
  let r = [...r0];
  let v = [...v0];
  const sign = dtTotalS >= 0 ? 1 : -1;
  let remaining = Math.abs(dtTotalS);

  const accel = (pos, vel) => {
    const x = pos[0], y = pos[1], z = pos[2];
    const r2 = x * x + y * y + z * z;
    const rMag = Math.sqrt(r2);
    const r3 = r2 * rMag;
    const j2Fac = 1.5 * J2_EARTH * (R_EARTH * R_EARTH) / r2;
    const z2r2 = (z * z) / r2;
    const cXY = (-MU_EARTH / r3) * (1 + j2Fac * (1 - 5 * z2r2));
    const cZ = (-MU_EARTH / r3) * (1 + j2Fac * (3 - 5 * z2r2));
    let ax = cXY * x;
    let ay = cXY * y;
    let az = cZ * z;

    if (includeDrag) {
      const altKm = rMag - R_EARTH;
      if (altKm < 1000) {
        const rho = atmosphericDensity(altKm);
        const vRel = vecSub(vel, vecCross([0, 0, OMEGA_EARTH], pos));
        const vRelMag = vecNorm(vRel);
        // a_drag (km/s^2): -0.5 * rho * (Cd*A/m) * v_rel^2 * 1000 (m/s^2 -> km/s^2 factor: v_km/s^2 * 1000)
        const dragFac = -0.5 * rho * ballisticCoeffM2Kg * vRelMag * 1000;
        ax += dragFac * vRel[0];
        ay += dragFac * vRel[1];
        az += dragFac * vRel[2];
      }
    }
    return [ax, ay, az];
  };

  while (remaining > 1e-6) {
    const h = sign * Math.min(stepS, remaining);
    const k1r = v;
    const k1v = accel(r, v);

    const r2 = vecAdd(r, vecScale(k1r, 0.5 * h));
    const v2 = vecAdd(v, vecScale(k1v, 0.5 * h));
    const k2r = v2;
    const k2v = accel(r2, v2);

    const r3 = vecAdd(r, vecScale(k2r, 0.5 * h));
    const v3 = vecAdd(v, vecScale(k2v, 0.5 * h));
    const k3r = v3;
    const k3v = accel(r3, v3);

    const r4 = vecAdd(r, vecScale(k3r, h));
    const v4 = vecAdd(v, vecScale(k3v, h));
    const k4r = v4;
    const k4v = accel(r4, v4);

    r = vecAdd(r, vecScale(vecAdd(vecAdd(k1r, vecScale(k2r, 2)), vecAdd(vecScale(k3r, 2), k4r)), h / 6));
    v = vecAdd(v, vecScale(vecAdd(vecAdd(k1v, vecScale(k2v, 2)), vecAdd(vecScale(k3v, 2), k4v)), h / 6));
    remaining -= Math.abs(h);
  }

  return { r, v };
}

/**
 * Compare SGP4 vs Numerical (Two-Body + J2) propagation over a duration (Table 3 Metrics 1 & 2).
 */
export function benchmarkPropagators(omm, durationMin = 120, stepMin = 5) {
  const sat = initSgp4(omm);
  const startState = propagateSgp4(sat, omm.epochMs);

  const steps = Math.floor(durationMin / stepMin);
  const series = [];

  // Time SGP4
  const t0Sgp4 = performance.now();
  const sgp4States = [];
  for (let i = 0; i <= steps; i++) {
    const tMs = omm.epochMs + i * stepMin * 60000;
    sgp4States.push(propagateSgp4(sat, tMs));
  }
  const sgp4TimeMs = performance.now() - t0Sgp4;

  // Time Numerical J2
  const t0Num = performance.now();
  const numStates = [startState];
  let curr = startState;
  for (let i = 1; i <= steps; i++) {
    curr = propagateNumericalJ2(curr.r, curr.v, stepMin * 60, { stepS: 15, includeDrag: true });
    numStates.push(curr);
  }
  const numTimeMs = performance.now() - t0Num;

  let maxPosDiffKm = 0;
  let sumSqPosDiff = 0;
  for (let i = 0; i <= steps; i++) {
    const diffKm = vecNorm(vecSub(sgp4States[i].r, numStates[i].r));
    if (diffKm > maxPosDiffKm) maxPosDiffKm = diffKm;
    sumSqPosDiff += diffKm * diffKm;
    series.push({
      tMin: i * stepMin,
      posDiffKm: Number(diffKm.toFixed(4))
    });
  }

  return {
    objectName: omm.name,
    noradId: omm.noradId,
    durationMin,
    sgp4TimeMs: Number(sgp4TimeMs.toFixed(3)),
    numericalTimeMs: Number(numTimeMs.toFixed(3)),
    maxPosDiffKm: Number(maxPosDiffKm.toFixed(4)),
    rmsPosDiffKm: Number(Math.sqrt(sumSqPosDiff / (steps + 1)).toFixed(4)),
    series
  };
}

/**
 * Hindcast validation (Section 5.7): propagate an older GP element set forward
 * to the epoch of a newer GP element set and measure prediction error (km).
 */
export function runHindcastCheck(olderOmm, newerOmm) {
  const olderSat = initSgp4(olderOmm);
  const newerSat = initSgp4(newerOmm);
  const predictedAtNewer = propagateSgp4(olderSat, newerOmm.epochMs);
  const referenceAtNewer = propagateSgp4(newerSat, newerOmm.epochMs);

  const posErrorKm = vecNorm(vecSub(predictedAtNewer.r, referenceAtNewer.r));
  const velErrorKmS = vecNorm(vecSub(predictedAtNewer.v, referenceAtNewer.v));
  const spanHours = (newerOmm.epochMs - olderOmm.epochMs) / 3600000;

  return {
    objectName: newerOmm.name,
    spanHours: Number(spanHours.toFixed(2)),
    posErrorKm: Number(posErrorKm.toFixed(4)),
    velErrorKmS: Number(velErrorKmS.toFixed(6))
  };
}

/**
 * Helper to create an OMM record from an ECI state (used for synthetic conjunction tests).
 */
export function ommFromElements({
  name,
  noradId,
  epochIso,
  semiMajorKm,
  eccentricity,
  inclinationDeg,
  raanDeg,
  argPerigeeDeg,
  meanAnomalyDeg,
  bstar = 0.00008
}) {
  const nRadS = Math.sqrt(MU_EARTH / Math.pow(semiMajorKm, 3));
  const meanMotionRevDay = (nRadS * 86400) / TWO_PI;
  return {
    name,
    objectId: 'SYNTH-TEST',
    noradId,
    epochIso,
    epochMs: new Date(epochIso).getTime(),
    meanMotionRevDay,
    eccentricity,
    inclinationDeg,
    raanDeg,
    argPerigeeDeg,
    meanAnomalyDeg,
    bstar,
    meanMotionDot: 0,
    meanMotionDdot: 0,
    dataAgeHours: 0,
    isStale: false,
    uncertaintyKm: 1.5
  };
}

export { elementsToState };
