/**
 * Block 2: Orbital Data Acquisition & Caching Module
 * Downloads CelesTrak GP OMM JSON data (with local caching and offline fallback),
 * validates fields, computes element-set data age, and flags stale elements.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, '..', 'data');
const SNAPSHOT_PATH = path.join(DATA_DIR, 'celestrak_snapshot.json');
const CACHE_PATH = path.join(DATA_DIR, 'celestrak_cache.json');

const CELESTRAK_ACTIVE_URL = 'https://celestrak.org/NORAD/elements/gp.php?GROUP=active&FORMAT=json';
const CELESTRAK_ISS_URL = 'https://celestrak.org/NORAD/elements/gp.php?CATNR=25544&FORMAT=json';

const REQUIRED_FIELDS = [
  'OBJECT_NAME',
  'NORAD_CAT_ID',
  'EPOCH',
  'MEAN_MOTION',
  'ECCENTRICITY',
  'INCLINATION',
  'RA_OF_ASC_NODE',
  'ARG_OF_PERICENTER',
  'MEAN_ANOMALY'
];

/**
 * Parse OMM epoch string (ISO without Z is UTC in CelesTrak GP JSON) to Date.
 */
export function parseOmmEpoch(epochStr) {
  if (!epochStr) return null;
  const trimmed = String(epochStr).trim();
  const hasTz = /Z$|[+-]\d{2}:?\d{2}$/.test(trimmed);
  const d = new Date(hasTz ? trimmed : `${trimmed}Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Validate and normalize an OMM record, attaching data-age metadata relative to referenceDate.
 */
export function normalizeOmmRecord(raw, referenceDate = new Date(), staleThresholdHours = 72) {
  if (!raw || typeof raw !== 'object') return null;
  for (const field of REQUIRED_FIELDS) {
    if (raw[field] === undefined || raw[field] === null || raw[field] === '') {
      return null;
    }
  }
  const epochDate = parseOmmEpoch(raw.EPOCH);
  if (!epochDate) return null;

  const meanMotion = Number(raw.MEAN_MOTION);
  const eccentricity = Number(raw.ECCENTRICITY);
  const inclination = Number(raw.INCLINATION);
  const raan = Number(raw.RA_OF_ASC_NODE);
  const argPerigee = Number(raw.ARG_OF_PERICENTER);
  const meanAnomaly = Number(raw.MEAN_ANOMALY);
  const bstar = Number(raw.BSTAR ?? 0);
  const mmDot = Number(raw.MEAN_MOTION_DOT ?? 0);
  const mmDdot = Number(raw.MEAN_MOTION_DDOT ?? 0);

  if (
    !Number.isFinite(meanMotion) || meanMotion <= 0 ||
    !Number.isFinite(eccentricity) || eccentricity < 0 || eccentricity >= 1 ||
    !Number.isFinite(inclination) || !Number.isFinite(raan) ||
    !Number.isFinite(argPerigee) || !Number.isFinite(meanAnomaly)
  ) {
    return null;
  }

  const ageHours = (referenceDate.getTime() - epochDate.getTime()) / 3600000;
  const isStale = ageHours > staleThresholdHours;
  // Ephemeris uncertainty grows with element age (catalogue-grade GP accuracy heuristic, km)
  const uncertaintyKm = Math.max(1.0, 1.5 + 0.35 * Math.max(0, ageHours));

  return {
    name: String(raw.OBJECT_NAME).trim(),
    objectId: String(raw.OBJECT_ID ?? ''),
    noradId: Number(raw.NORAD_CAT_ID),
    epochIso: epochDate.toISOString(),
    epochMs: epochDate.getTime(),
    meanMotionRevDay: meanMotion,
    eccentricity,
    inclinationDeg: inclination,
    raanDeg: raan,
    argPerigeeDeg: argPerigee,
    meanAnomalyDeg: meanAnomaly,
    bstar: Number.isFinite(bstar) ? bstar : 0,
    meanMotionDot: Number.isFinite(mmDot) ? mmDot : 0,
    meanMotionDdot: Number.isFinite(mmDdot) ? mmDdot : 0,
    dataAgeHours: Number(ageHours.toFixed(2)),
    isStale,
    uncertaintyKm: Number(uncertaintyKm.toFixed(2))
  };
}

/**
 * Load catalogue from disk cache or bundled snapshot.
 */
export async function loadCachedCatalogue({ referenceDate = new Date(), staleThresholdHours = 72, maxObjects = 400 } = {}) {
  let rawPayload = null;
  let sourceType = 'snapshot';

  try {
    const cacheText = await fs.readFile(CACHE_PATH, 'utf8');
    rawPayload = JSON.parse(cacheText);
    sourceType = 'local-cache';
  } catch {
    const snapText = await fs.readFile(SNAPSHOT_PATH, 'utf8');
    rawPayload = JSON.parse(snapText);
    sourceType = 'bundled-snapshot';
  }

  const rawObjects = Array.isArray(rawPayload) ? rawPayload : (rawPayload.objects || []);
  const fetchedAt = rawPayload.metadata?.fetchedAt || new Date().toISOString();

  const normalized = [];
  let rejected = 0;
  let staleCount = 0;
  for (const item of rawObjects) {
    const rec = normalizeOmmRecord(item, referenceDate, staleThresholdHours);
    if (!rec) {
      rejected++;
      continue;
    }
    if (rec.isStale) staleCount++;
    normalized.push(rec);
    if (normalized.length >= maxObjects) break;
  }

  return {
    sourceType,
    sourceLabel: rawPayload.metadata?.source || 'CelesTrak GP OMM Data',
    fetchedAt,
    totalRaw: rawObjects.length,
    validCount: normalized.length,
    rejectedCount: rejected,
    staleCount,
    objects: normalized
  };
}

/**
 * Attempt live HTTP fetch from CelesTrak GP JSON endpoints; cache locally on success.
 * Falls back gracefully to cached/snapshot data if offline or blocked.
 */
export async function refreshFromCelesTrak({
  referenceDate = new Date(),
  staleThresholdHours = 72,
  maxObjects = 400,
  timeoutMs = 8000
} = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const [activeRes, issRes] = await Promise.all([
      fetch(CELESTRAK_ACTIVE_URL, { signal: controller.signal }),
      fetch(CELESTRAK_ISS_URL, { signal: controller.signal })
    ]);
    if (!activeRes.ok) {
      throw new Error(`CelesTrak HTTP ${activeRes.status}`);
    }
    const activeJson = await activeRes.json();
    const issJson = issRes.ok ? await issRes.json() : [];

    // Merge ISS at front if not duplicated
    const byId = new Map();
    for (const rec of [...(Array.isArray(issJson) ? issJson : []), ...(Array.isArray(activeJson) ? activeJson : [])]) {
      if (rec && rec.NORAD_CAT_ID !== undefined && !byId.has(rec.NORAD_CAT_ID)) {
        byId.set(rec.NORAD_CAT_ID, rec);
      }
    }

    const merged = Array.from(byId.values());
    const fetchedAt = new Date().toISOString();
    const cachePayload = {
      metadata: {
        source: 'CelesTrak Live GP OMM Query (GROUP=active + ISS CATNR=25544)',
        fetchedAt,
        group: 'active+iss'
      },
      objects: merged.slice(0, Math.max(maxObjects, 600))
    };

    await fs.writeFile(CACHE_PATH, JSON.stringify(cachePayload, null, 2), 'utf8');
    const loaded = await loadCachedCatalogue({ referenceDate, staleThresholdHours, maxObjects });
    return { ...loaded, liveRefreshed: true };
  } catch (err) {
    const fallback = await loadCachedCatalogue({ referenceDate, staleThresholdHours, maxObjects });
    return {
      ...fallback,
      liveRefreshed: false,
      refreshWarning: `Live CelesTrak fetch unavailable (${err.message}); using ${fallback.sourceType}.`
    };
  } finally {
    clearTimeout(timer);
  }
}
