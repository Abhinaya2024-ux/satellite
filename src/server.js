/**
 * AAROHAN HTTP Server & API
 * Serves the interactive 3D Mission Control UI and exposes simulation,
 * CelesTrak ingestion, and Table 3 validation endpoints.
 */

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { DEFAULT_MISSION, LAUNCH_SITES, VEHICLE_PRESETS } from './constants.js';
import { loadCachedCatalogue, refreshFromCelesTrak } from './dataIngestion.js';
import { runAarohanSimulation } from './optimiser.js';
import { benchmarkPropagators, initSgp4, ommFromElements, propagateNumericalJ2, propagateSgp4, runHindcastCheck } from './propagator.js';
import { simulateAscentTrajectory } from './ascent.js';
import { runSyntheticConjunctionTest } from './screening.js';
import { computeLaunchWindows, stateToElements } from './astro.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');
const PORT = Number(process.env.PORT) || 3080;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png'
};

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  return JSON.parse(text);
}

export function createAarohanServer() {
  return http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const pathname = reqUrl.pathname;

      // API: Presets & initial catalogue info
      if (req.method === 'GET' && pathname === '/api/presets') {
        const catalogue = await loadCachedCatalogue({ referenceDate: new Date(DEFAULT_MISSION.launchStartIso) });
        return sendJson(res, 200, {
          sites: LAUNCH_SITES,
          vehicles: VEHICLE_PRESETS,
          defaultMission: DEFAULT_MISSION,
          catalogueSummary: {
            sourceType: catalogue.sourceType,
            sourceLabel: catalogue.sourceLabel,
            fetchedAt: catalogue.fetchedAt,
            validCount: catalogue.validCount,
            staleCount: catalogue.staleCount
          },
          cataloguePreview: catalogue.objects.slice(0, 30)
        });
      }

      // API: Refresh orbital catalogue from CelesTrak GP
      if (req.method === 'POST' && pathname === '/api/catalogue/refresh') {
        const body = await readJsonBody(req);
        const refDate = body.launchStartIso ? new Date(body.launchStartIso) : new Date();
        const result = await refreshFromCelesTrak({ referenceDate: refDate });
        return sendJson(res, 200, {
          ok: true,
          liveRefreshed: result.liveRefreshed,
          refreshWarning: result.refreshWarning || null,
          sourceType: result.sourceType,
          sourceLabel: result.sourceLabel,
          fetchedAt: result.fetchedAt,
          validCount: result.validCount,
          staleCount: result.staleCount,
          cataloguePreview: result.objects.slice(0, 30)
        });
      }

      // API: Run full 8-block AAROHAN optimisation & sensitivity pipeline
      if (req.method === 'POST' && pathname === '/api/simulate') {
        const missionInput = await readJsonBody(req);
        const refDate = missionInput.launchStartIso
          ? new Date(missionInput.launchStartIso)
          : new Date(DEFAULT_MISSION.launchStartIso);
        const catalogue = await loadCachedCatalogue({ referenceDate: refDate });
        const simResult = runAarohanSimulation(missionInput, catalogue);
        return sendJson(res, simResult.ok ? 200 : 400, simResult);
      }

      // API: Run Table 3 validation benchmarks (SGP4 vs Numerical, Hindcast, Synthetic Conjunction)
      if (req.method === 'GET' && pathname === '/api/validation') {
        const refDate = new Date(DEFAULT_MISSION.launchStartIso);
        const catalogue = await loadCachedCatalogue({ referenceDate: refDate });
        const iss = catalogue.objects.find((o) => o.noradId === 25544) || catalogue.objects[0];
        const sso = catalogue.objects.find((o) => o.noradId === 51656) || catalogue.objects[1] || iss;

        const issBenchmark = benchmarkPropagators(iss, 120, 5);
        const ssoBenchmark = benchmarkPropagators(sso, 120, 5);

        // 24h Hindcast check: generate 24h truth state via Numerical (J2+Drag) and compare SGP4 forecast from t0
        const olderSat = initSgp4(iss);
        const startState = propagateSgp4(olderSat, iss.epochMs);
        const targetTimeMs = iss.epochMs + 24 * 3600000;
        const newerState = propagateNumericalJ2(startState.r, startState.v, 24 * 3600, {
          stepS: 30,
          includeDrag: true
        });
        const newerElems = stateToElements(newerState.r, newerState.v);
        const eNew = Math.min(0.25, newerElems.eccentricity);
        const nuRad = (newerElems.trueAnomalyDeg * Math.PI) / 180;
        const E = Math.atan2(Math.sqrt(1 - eNew * eNew) * Math.sin(nuRad), eNew + Math.cos(nuRad));
        const mDeg = (((E - eNew * Math.sin(E)) * 180) / Math.PI + 360) % 360;
        const syntheticNewerOmm = ommFromElements({
          name: iss.name,
          noradId: iss.noradId,
          epochIso: new Date(targetTimeMs).toISOString(),
          semiMajorKm: newerElems.semiMajorKm,
          eccentricity: eNew,
          inclinationDeg: newerElems.inclinationDeg,
          raanDeg: newerElems.raanDeg,
          argPerigeeDeg: newerElems.argPerigeeDeg,
          meanAnomalyDeg: mDeg,
          bstar: iss.bstar
        });
        const hindcast = runHindcastCheck(iss, syntheticNewerOmm);

        // Controlled synthetic conjunction check on Sriharikota 500 km SSO trajectory
        const windows = computeLaunchWindows({
          latDeg: DEFAULT_MISSION.latDeg,
          lonDeg: DEFAULT_MISSION.lonDeg,
          targetInclinationDeg: DEFAULT_MISSION.targetInclinationDeg,
          targetRaanDeg: DEFAULT_MISSION.targetRaanDeg,
          launchStartIso: DEFAULT_MISSION.launchStartIso,
          windowDurationHours: 24,
          minAzimuthDeg: DEFAULT_MISSION.minAzimuthDeg,
          maxAzimuthDeg: DEFAULT_MISSION.maxAzimuthDeg
        });
        const descWin = windows.windows.find((w) => w.azimuthWithinLimits) || windows.windows[0];
        const sampleTraj = simulateAscentTrajectory({
          ...DEFAULT_MISSION,
          launchTimeMs: descWin.launchTimeMs,
          azimuthDeg: descWin.nominalAzimuthDeg,
          vehicle: VEHICLE_PRESETS.pslv_class,
          dtAscentS: 1.5,
          coastHorizonS: 5400,
          recordStepS: 15
        });
        const syntheticConjunction = runSyntheticConjunctionTest(sampleTraj, DEFAULT_MISSION.dSafeKm);

        return sendJson(res, 200, {
          ok: true,
          issBenchmark,
          ssoBenchmark,
          hindcast,
          syntheticConjunction,
          issNewerRadiusKm: Number(Math.hypot(...newerState.r).toFixed(2)),
          catalogueObjects: catalogue.objects
        });
      }

      // Static file serving (/ -> landing page, /app -> Mission Control)
      const safeRelPath =
        pathname === '/'
          ? 'index.html'
          : pathname === '/app'
          ? 'app.html'
          : pathname.replace(/^\/+/, '');
      const fullPath = path.resolve(PUBLIC_DIR, safeRelPath);
      if (!fullPath.startsWith(PUBLIC_DIR)) {
        res.writeHead(403);
        return res.end('Forbidden');
      }

      const content = await fs.readFile(fullPath);
      const ext = path.extname(fullPath);
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      return res.end(content);
    } catch (err) {
      if (err.code === 'ENOENT') {
        res.writeHead(404);
        return res.end('Not found');
      }
      console.error('Server error:', err);
      return sendJson(res, 500, { ok: false, error: err.message });
    }
  });
}

// Start server if executed directly
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const server = createAarohanServer();
  server.listen(PORT, '127.0.0.1', () => {
    console.log(`AAROHAN Mission Control server running at http://127.0.0.1:${PORT}`);
  });
}
