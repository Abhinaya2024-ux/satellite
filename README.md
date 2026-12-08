# AAROHAN — Satellite Launch Trajectory & Launch Window Optimisation

Software prototype for **Team TRINETRA** (GNITS – NRSC Hackathon 2026).

> **Scope Note:** AAROHAN is a planning and decision-support simulation platform. It does not replace operational Launch Collision Avoidance (COLA) processes or present simulated outputs as real-world launch validation.

## Implemented Architecture (8 Functional Blocks)

1. **Mission Input (`src/constants.js`, `public/index.html`)** — Launch site presets (Sriharikota SDSC SHAR, Kourou, Cape Canaveral, Vandenberg), target orbit parameters, launch window span, simplified 2-stage vehicle presets, and multi-criteria weights.
2. **Orbital Data Acquisition (`src/dataIngestion.js`, `data/celestrak_snapshot.json`)** — CelesTrak GP OMM JSON fetcher with local caching, epoch data-age checks, staleness flags (`> 72 h`), and automatic offline fallback.
3. **Trajectory Generation (`src/astro.js`, `src/ascent.js`)** — Launch-window RAAN / Local Sidereal Time solver (Eqs. 1–4) and 3-DOF point-mass RK4 ascent + gravity turn + standard atmosphere drag + post-insertion coast (Eqs. 5–7).
4. **Orbital Prediction (`src/propagator.js`)** — SGP4 baseline propagator + RK4 Numerical Two-Body + J2 + Drag propagator (Eqs. 8–9), speed/accuracy benchmarking, and hindcast validation.
5. **Close-Approach Screening (`src/screening.js`)** — Coarse altitude-band filtering, cubic Hermite interpolation, golden-section Time-of-Closest-Approach (TCA) refinement (Eq. 10), and controlled synthetic conjunction tests.
6. **Optimisation & Baselines (`src/optimiser.js`)** — Grid sweep + Nelder-Mead refinement over Eq. (12), Pareto front extraction, and comparison against Baselines B1 (First Feasible), B2 (Min Fuel), and B3 (Deterministic).
7. **Monte Carlo Sensitivity (`src/monteCarlo.js`)** — Perturbations of launch time ($\delta t$), insertion state ($\delta\mathbf{r}, \delta\mathbf{v}$), and data-age ephemeris uncertainty to compute violation probability $P_{\text{viol}}$ and recommendation stability $S$ (Eq. 13).
8. **3D Visualisation & Explainability (`public/globe3d.js`, `public/app.js`)** — Zero-dependency interactive 3D ECI Earth globe, ascent/coast timeline scrubber, separation/Pareto/Monte Carlo charts, and explainable recommendation summary.

## Quick Start

```powershell
# Run automated unit and API integration tests
npm test

# Run the CLI reference scenario (Sriharikota -> 500 km SSO)
npm run demo

# Start the interactive 3D Mission Control web server
npm start
```

Then open `http://127.0.0.1:3080` in your browser.
