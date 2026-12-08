/**
 * Physical constants, standard atmosphere parameters, and mission presets
 * for AAROHAN (Satellite Launch Trajectory and Launch Window Optimisation).
 */

export const MU_EARTH = 398600.4418; // km^3 / s^2 (WGS84 / EGM96)
export const R_EARTH = 6378.137; // km (equatorial radius)
export const J2_EARTH = 1.08262668e-3; // zonal harmonic J2
export const OMEGA_EARTH = 7.2921150e-5; // rad / s (sidereal rotation rate)
export const G0 = 9.80665e-3; // km / s^2 (standard gravity)
export const DEG2RAD = Math.PI / 180;
export const RAD2DEG = 180 / Math.PI;
export const TWO_PI = 2 * Math.PI;

/**
 * Exponential layered atmosphere table (US Standard Atmosphere 1976 fit).
 * Each row: [baseAltitudeKm, baseDensityKgPerM3, scaleHeightKm]
 */
const ATMO_LAYERS = [
  [0, 1.225, 7.249],
  [25, 3.899e-2, 6.349],
  [30, 1.774e-2, 6.682],
  [40, 3.972e-3, 7.554],
  [50, 1.057e-3, 8.382],
  [60, 3.206e-4, 7.714],
  [70, 8.770e-5, 6.549],
  [80, 1.905e-5, 5.799],
  [90, 3.396e-6, 5.382],
  [100, 5.297e-7, 5.877],
  [110, 9.661e-8, 7.263],
  [120, 2.438e-8, 9.473],
  [130, 8.484e-9, 12.636],
  [140, 3.845e-9, 16.149],
  [150, 2.070e-9, 22.523],
  [180, 5.464e-10, 29.740],
  [200, 2.789e-10, 37.105],
  [250, 7.248e-11, 45.546],
  [300, 2.418e-11, 53.628],
  [350, 9.518e-12, 53.298],
  [400, 3.725e-12, 58.515],
  [450, 1.585e-12, 60.828],
  [500, 6.967e-13, 63.822],
  [600, 1.454e-13, 71.835],
  [700, 3.614e-14, 88.667],
  [800, 1.170e-14, 124.64],
  [900, 5.245e-15, 181.05]
];

/**
 * Compute atmospheric density in kg/m^3 at geometric altitude h (km).
 */
export function atmosphericDensity(altitudeKm) {
  if (altitudeKm < 0) return ATMO_LAYERS[0][1];
  if (altitudeKm > 1000) return 0;
  let layer = ATMO_LAYERS[0];
  for (let i = ATMO_LAYERS.length - 1; i >= 0; i--) {
    if (altitudeKm >= ATMO_LAYERS[i][0]) {
      layer = ATMO_LAYERS[i];
      break;
    }
  }
  const [h0, rho0, H] = layer;
  return rho0 * Math.exp(-(altitudeKm - h0) / H);
}

/**
 * Launch site presets (including SDSC SHAR Sriharikota from Report Table 2).
 */
export const LAUNCH_SITES = {
  sriharikota: {
    id: 'sriharikota',
    name: 'Satish Dhawan Space Centre (Sriharikota)',
    latDeg: 13.7199,
    lonDeg: 80.2304,
    minAzimuthDeg: 35,
    maxAzimuthDeg: 195 // Southward/Polar/Eastward corridor over Bay of Bengal
  },
  kourou: {
    id: 'kourou',
    name: 'Guiana Space Centre (Kourou)',
    latDeg: 5.236,
    lonDeg: -52.768,
    minAzimuthDeg: 5,
    maxAzimuthDeg: 115
  },
  cape_canaveral: {
    id: 'cape_canaveral',
    name: 'Cape Canaveral Space Force Station',
    latDeg: 28.3922,
    lonDeg: -80.6077,
    minAzimuthDeg: 35,
    maxAzimuthDeg: 120
  },
  vandenberg: {
    id: 'vandenberg',
    name: 'Vandenberg Space Force Base',
    latDeg: 34.742,
    lonDeg: -120.5724,
    minAzimuthDeg: 140,
    maxAzimuthDeg: 205
  }
};

/**
 * Simplified two-stage launch vehicle presets grounded in Table 2 / Section 5.4.
 */
export const VEHICLE_PRESETS = {
  pslv_class: {
    id: 'pslv_class',
    name: 'PSLV-Class Small-EO Launcher (2-Stage Equivalent)',
    stage1ThrustN: 4950000, // 4.95 MN effective liftoff thrust
    stage1IspS: 280,
    stage1PropMassKg: 205000,
    stage1DryMassKg: 24000,
    stage2ThrustN: 460000, // 460 kN upper stage (~380s burn for smooth orbital insertion)
    stage2IspS: 345,
    stage2PropMassKg: 54000,
    stage2DryMassKg: 4200,
    payloadMassKg: 1800,
    cdAreaM2: 7.2, // Cd * A (m^2)
    qMaxKpa: 75, // Max dynamic pressure constraint (kPa)
    burnTimeMaxS: 720
  },
  sslv_class: {
    id: 'sslv_class',
    name: 'SSLV-Class Small-Sat Launcher',
    stage1ThrustN: 2550000,
    stage1IspS: 275,
    stage1PropMassKg: 102000,
    stage1DryMassKg: 12000,
    stage2ThrustN: 240000,
    stage2IspS: 335,
    stage2PropMassKg: 27000,
    stage2DryMassKg: 2200,
    payloadMassKg: 600,
    cdAreaM2: 3.8,
    qMaxKpa: 80,
    burnTimeMaxS: 720
  },
  lvm3_class: {
    id: 'lvm3_class',
    name: 'LVM3-Class Heavy LEO Launcher',
    stage1ThrustN: 9900000,
    stage1IspS: 285,
    stage1PropMassKg: 430000,
    stage1DryMassKg: 48000,
    stage2ThrustN: 980000,
    stage2IspS: 425,
    stage2PropMassKg: 110000,
    stage2DryMassKg: 9500,
    payloadMassKg: 8000,
    cdAreaM2: 14.0,
    qMaxKpa: 70,
    burnTimeMaxS: 750
  }
};

export const DEFAULT_MISSION = {
  siteId: 'sriharikota',
  latDeg: 13.7199,
  lonDeg: 80.2304,
  minAzimuthDeg: 35,
  maxAzimuthDeg: 195,
  targetAltitudeKm: 500,
  targetInclinationDeg: 97.4,
  targetRaanDeg: 75.0,
  targetEccentricity: 0.001,
  tolSemiMajorKm: 25,
  tolEccentricity: 0.01,
  tolInclinationDeg: 0.5,
  launchStartIso: '2026-12-08T05:00:00Z',
  windowDurationHours: 24,
  vehicleId: 'pslv_class',
  dSafeKm: 25.0,
  dRefKm: 75.0,
  weights: {
    fuel: 0.35,
    insertion: 0.35,
    separation: 0.30
  },
  monteCarloSamples: 40,
  launchTimeSigmaS: 45,
  insertionPosSigmaKm: 2.5,
  insertionVelSigmaKmS: 0.025
};
