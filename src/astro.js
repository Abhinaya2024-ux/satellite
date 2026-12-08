/**
 * Astrodynamics core:
 * - Sidereal time (GMST / LST)
 * - Reference frame transforms (ECI <-> ECEF <-> Geodetic)
 * - Orbital elements <-> Cartesian state vector
 * - Launch geometry & launch window solver (Report Eqs. 1-4)
 */

import {
  DEG2RAD,
  MU_EARTH,
  OMEGA_EARTH,
  RAD2DEG,
  R_EARTH,
  TWO_PI
} from './constants.js';

export function wrapTwoPi(angleRad) {
  const res = angleRad % TWO_PI;
  return res < 0 ? res + TWO_PI : res;
}

export function wrap360(angleDeg) {
  const res = angleDeg % 360;
  return res < 0 ? res + 360 : res;
}

export function wrap180(angleDeg) {
  let res = wrap360(angleDeg);
  if (res > 180) res -= 360;
  return res;
}

export function vecNorm(v) {
  return Math.hypot(v[0], v[1], v[2]);
}

export function vecDot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function vecCross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0]
  ];
}

export function vecSub(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

export function vecAdd(a, b) {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

export function vecScale(v, s) {
  return [v[0] * s, v[1] * s, v[2] * s];
}

/**
 * Compute Julian Date from JS Date (UTC).
 */
export function dateToJulianDate(date) {
  return date.getTime() / 86400000 + 2440587.5;
}

/**
 * Greenwich Mean Sidereal Time (rad) from Date (Vallado / IAU 1982).
 */
export function gmstRad(date) {
  const jd = dateToJulianDate(date);
  const T = (jd - 2451545.0) / 36525.0;
  let gmstSec =
    67310.54841 +
    (876600 * 3600 + 8640184.812866) * T +
    0.093104 * T * T -
    6.2e-6 * T * T * T;
  gmstSec = ((gmstSec % 86400) + 86400) % 86400;
  return (gmstSec / 86400) * TWO_PI;
}

/**
 * Local Sidereal Time (rad) at longitude lonDeg.
 */
export function lstRad(date, lonDeg) {
  return wrapTwoPi(gmstRad(date) + lonDeg * DEG2RAD);
}

/**
 * Geodetic (spherical-earth simplified WGS84 radius) site position in ECEF (km).
 */
export function geodeticToEcef(latDeg, lonDeg, altKm = 0) {
  const lat = latDeg * DEG2RAD;
  const lon = lonDeg * DEG2RAD;
  const r = R_EARTH + altKm;
  return [
    r * Math.cos(lat) * Math.cos(lon),
    r * Math.cos(lat) * Math.sin(lon),
    r * Math.sin(lat)
  ];
}

/**
 * Rotate ECEF vector to ECI at epoch Date.
 */
export function ecefToEci(vec, date) {
  const theta = gmstRad(date);
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  return [
    c * vec[0] - s * vec[1],
    s * vec[0] + c * vec[1],
    vec[2]
  ];
}

/**
 * Rotate ECI vector to ECEF at epoch Date.
 */
export function eciToEcef(vec, date) {
  const theta = gmstRad(date);
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  return [
    c * vec[0] + s * vec[1],
    -s * vec[0] + c * vec[1],
    vec[2]
  ];
}

/**
 * Convert ECI position (km) at Date to { latDeg, lonDeg, altKm }.
 */
export function eciToGeodetic(rEci, date) {
  const rEcef = eciToEcef(rEci, date);
  const rMag = vecNorm(rEcef);
  const latDeg = Math.asin(Math.max(-1, Math.min(1, rEcef[2] / rMag))) * RAD2DEG;
  const lonDeg = Math.atan2(rEcef[1], rEcef[0]) * RAD2DEG;
  return {
    latDeg,
    lonDeg,
    altKm: rMag - R_EARTH
  };
}

/**
 * Compute ECI unit vectors { up, east, north } at a launch site (latDeg, lonDeg) at Date.
 */
export function siteLocalFrameEci(latDeg, lonDeg, date) {
  const rSite = ecefToEci(geodeticToEcef(latDeg, lonDeg, 0), date);
  const rNorm = vecNorm(rSite);
  const up = vecScale(rSite, 1 / rNorm);
  const kAxis = [0, 0, 1];
  let east = vecCross(kAxis, up);
  const eastNorm = vecNorm(east);
  east = eastNorm > 1e-10 ? vecScale(east, 1 / eastNorm) : [0, 1, 0];
  const north = vecCross(up, east);
  return { rSite, up, east, north };
}

/**
 * Convert ECI Cartesian state (r [km], v [km/s]) to classical Keplerian orbital elements.
 */
export function stateToElements(r, v, mu = MU_EARTH) {
  const rMag = vecNorm(r);
  const vMag = vecNorm(v);
  const h = vecCross(r, v);
  const hMag = vecNorm(h);

  const k = [0, 0, 1];
  const n = vecCross(k, h);
  const nMag = vecNorm(n);

  const rv = vecDot(r, v);
  const eVec = [
    ((vMag * vMag - mu / rMag) * r[0] - rv * v[0]) / mu,
    ((vMag * vMag - mu / rMag) * r[1] - rv * v[1]) / mu,
    ((vMag * vMag - mu / rMag) * r[2] - rv * v[2]) / mu
  ];
  const e = vecNorm(eVec);

  const specificEnergy = (vMag * vMag) / 2 - mu / rMag;
  const a = Math.abs(specificEnergy) > 1e-9 ? -mu / (2 * specificEnergy) : Infinity;

  const inc = Math.acos(Math.max(-1, Math.min(1, h[2] / hMag)));

  let raan = 0;
  if (nMag > 1e-10) {
    raan = Math.acos(Math.max(-1, Math.min(1, n[0] / nMag)));
    if (n[1] < 0) raan = TWO_PI - raan;
  }

  let argP = 0;
  if (nMag > 1e-10 && e > 1e-8) {
    argP = Math.acos(Math.max(-1, Math.min(1, vecDot(n, eVec) / (nMag * e))));
    if (eVec[2] < 0) argP = TWO_PI - argP;
  }

  let nu = 0;
  if (e > 1e-8) {
    nu = Math.acos(Math.max(-1, Math.min(1, vecDot(eVec, r) / (e * rMag))));
    if (rv < 0) nu = TWO_PI - nu;
  }

  const perigeeKm = Number.isFinite(a) ? a * (1 - e) - R_EARTH : rMag - R_EARTH;
  const apogeeKm = Number.isFinite(a) && e < 1 ? a * (1 + e) - R_EARTH : Infinity;

  return {
    semiMajorKm: a,
    eccentricity: e,
    inclinationDeg: inc * RAD2DEG,
    raanDeg: wrap360(raan * RAD2DEG),
    argPerigeeDeg: wrap360(argP * RAD2DEG),
    trueAnomalyDeg: wrap360(nu * RAD2DEG),
    perigeeAltKm: perigeeKm,
    apogeeAltKm: apogeeKm,
    specificEnergy
  };
}

/**
 * Convert classical orbital elements (a [km], e, i [deg], raan [deg], argP [deg], meanAnomaly [deg])
 * to ECI state vector (r [km], v [km/s]).
 */
export function elementsToState({
  semiMajorKm,
  eccentricity,
  inclinationDeg,
  raanDeg,
  argPerigeeDeg,
  meanAnomalyDeg,
  mu = MU_EARTH
}) {
  const a = semiMajorKm;
  const e = eccentricity;
  const inc = inclinationDeg * DEG2RAD;
  const raan = raanDeg * DEG2RAD;
  const argP = argPerigeeDeg * DEG2RAD;
  const M = wrapTwoPi(meanAnomalyDeg * DEG2RAD);

  // Solve Kepler's equation M = E - e sin(E)
  let E = e < 0.8 ? M : Math.PI;
  for (let iter = 0; iter < 15; iter++) {
    const f = E - e * Math.sin(E) - M;
    const fp = 1 - e * Math.cos(E);
    const dE = f / fp;
    E -= dE;
    if (Math.abs(dE) < 1e-11) break;
  }

  const sinE = Math.sin(E);
  const cosE = Math.cos(E);
  const sqrtOneMinusE2 = Math.sqrt(Math.max(0, 1 - e * e));
  const rMag = a * (1 - e * cosE);

  const xOrb = a * (cosE - e);
  const yOrb = a * sqrtOneMinusE2 * sinE;

  const vFactor = Math.sqrt(mu * a) / rMag;
  const vxOrb = -vFactor * sinE;
  const vyOrb = vFactor * sqrtOneMinusE2 * cosE;

  const cO = Math.cos(raan);
  const sO = Math.sin(raan);
  const cW = Math.cos(argP);
  const sW = Math.sin(argP);
  const cI = Math.cos(inc);
  const sI = Math.sin(inc);

  const px = cO * cW - sO * sW * cI;
  const py = sO * cW + cO * sW * cI;
  const pz = sW * sI;

  const qx = -cO * sW - sO * cW * cI;
  const qy = -sO * sW + cO * cW * cI;
  const qz = cW * sI;

  return {
    r: [px * xOrb + qx * yOrb, py * xOrb + qy * yOrb, pz * xOrb + qz * yOrb],
    v: [px * vxOrb + qx * vyOrb, py * vxOrb + qy * vyOrb, pz * vxOrb + qz * vyOrb]
  };
}

/**
 * Solve launch-window geometry (Report Eqs. 1-4) for all planar opportunities
 * within [launchStartIso, launchStartIso + windowDurationHours].
 */
export function computeLaunchWindows({
  latDeg,
  lonDeg,
  targetInclinationDeg,
  targetRaanDeg,
  launchStartIso,
  windowDurationHours,
  minAzimuthDeg = 0,
  maxAzimuthDeg = 360
}) {
  const phi = latDeg * DEG2RAD;
  const inc = targetInclinationDeg * DEG2RAD;

  // Check geometric reachability: min direct inclination = |lat|
  const sinBeta = Math.cos(inc) / Math.cos(phi);
  if (Math.abs(sinBeta) > 1.0 + 1e-9) {
    return {
      feasibleGeometry: false,
      reason: `Target inclination ${targetInclinationDeg.toFixed(2)}° is lower than launch-site latitude |${latDeg.toFixed(2)}°| (Eq. 1).`,
      windows: []
    };
  }

  const clampedSinBeta = Math.max(-1, Math.min(1, sinBeta));
  const cosBetaMag = Math.sqrt(Math.max(0, 1 - clampedSinBeta * clampedSinBeta));

  // Ascending (northward) and descending (southward) azimuths from Eq. (1)
  const azimuthAscDeg = wrap360(Math.atan2(clampedSinBeta, cosBetaMag) * RAD2DEG);
  const azimuthDescDeg = wrap360(Math.atan2(clampedSinBeta, -cosBetaMag) * RAD2DEG);

  // Eq. (2): Delta alpha = arcsin(tan(phi) / tan(i))
  const tanRatio = Math.tan(phi) / Math.tan(inc);
  const deltaAlphaRad = Math.asin(Math.max(-1, Math.min(1, tanRatio)));
  const raanRad = targetRaanDeg * DEG2RAD;

  // Eq. (3): Ascending & descending local sidereal time targets
  const lstAscRad = wrapTwoPi(raanRad + deltaAlphaRad);
  const lstDescRad = wrapTwoPi(raanRad + Math.PI - deltaAlphaRad);

  const startDate = new Date(launchStartIso);
  const startMs = startDate.getTime();
  const endMs = startMs + windowDurationHours * 3600000;
  const lstStart = lstRad(startDate, lonDeg);

  // Earth sidereal day ~ 86164.09 s
  const siderealPeriodS = TWO_PI / OMEGA_EARTH;

  const branches = [
    { branch: 'ascending', lstTarget: lstAscRad, azimuthDeg: azimuthAscDeg },
    { branch: 'descending', lstTarget: lstDescRad, azimuthDeg: azimuthDescDeg }
  ];

  const windows = [];
  for (const b of branches) {
    const deltaLst = wrapTwoPi(b.lstTarget - lstStart);
    let firstOffsetS = deltaLst / OMEGA_EARTH;
    // Allow slightly negative window if close to boundary, else step forward by sidereal day
    for (let k = 0; k < Math.ceil((windowDurationHours * 3600) / siderealPeriodS) + 2; k++) {
      const tOffsetS = firstOffsetS + k * siderealPeriodS;
      const tMs = startMs + tOffsetS * 1000;
      if (tMs >= startMs && tMs <= endMs) {
        const azimuthOk = isAzimuthWithinLimits(b.azimuthDeg, minAzimuthDeg, maxAzimuthDeg);
        windows.push({
          windowId: `${b.branch.toUpperCase()}-${windows.length + 1}`,
          branch: b.branch,
          launchTimeIso: new Date(tMs).toISOString(),
          launchTimeMs: tMs,
          offsetFromStartHours: Number((tOffsetS / 3600).toFixed(3)),
          nominalAzimuthDeg: Number(b.azimuthDeg.toFixed(3)),
          azimuthWithinLimits: azimuthOk,
          targetLstDeg: Number((b.lstTarget * RAD2DEG).toFixed(3))
        });
      }
    }
  }

  windows.sort((a, b) => a.launchTimeMs - b.launchTimeMs);
  // Re-number cleanly in chronological order
  windows.forEach((w, idx) => {
    w.windowIndex = idx + 1;
    w.windowId = `W${idx + 1}-${w.branch === 'ascending' ? 'ASC' : 'DESC'}`;
  });

  return {
    feasibleGeometry: true,
    minDirectInclinationDeg: Math.abs(latDeg),
    siteRotationalSpeedKmS: Number((OMEGA_EARTH * R_EARTH * Math.cos(phi)).toFixed(4)),
    azimuthAscDeg: Number(azimuthAscDeg.toFixed(3)),
    azimuthDescDeg: Number(azimuthDescDeg.toFixed(3)),
    windows
  };
}

export function isAzimuthWithinLimits(azDeg, minDeg, maxDeg) {
  const az = wrap360(azDeg);
  const min = wrap360(minDeg);
  const max = wrap360(maxDeg);
  if (min <= max) return az >= min && az <= max;
  return az >= min || az <= max;
}
