/**
 * CLI Demo Runner for AAROHAN
 * Executes the Sriharikota -> 500 km Sun-Synchronous Orbit reference scenario
 * from Report Table 2 and prints structured output metrics.
 */

import { DEFAULT_MISSION } from './constants.js';
import { loadCachedCatalogue } from './dataIngestion.js';
import { runAarohanSimulation } from './optimiser.js';

async function main() {
  console.log('=== AAROHAN: Satellite Launch Trajectory & Launch Window Optimisation ===');
  const catalogue = await loadCachedCatalogue({
    referenceDate: new Date(DEFAULT_MISSION.launchStartIso)
  });
  console.log(
    `Loaded ${catalogue.validCount} catalogue objects (${catalogue.staleCount} stale >72h) from ${catalogue.sourceType}`
  );

  const result = runAarohanSimulation(DEFAULT_MISSION, catalogue);
  if (!result.ok) {
    console.error('Simulation failed:', result.error);
    process.exit(1);
  }

  console.log(`\nPipeline completed in ${result.runtimeMs} ms`);
  console.log(`Found ${result.windowAnalysis.windows.length} planar windows in 24h.`);
  console.log(`\n${result.explanation.headline}`);
  for (const r of result.explanation.reasons) {
    console.log(` - ${r}`);
  }

  console.log('\n--- Baseline Comparison ---');
  const rows = [
    ['AAROHAN (Robust)', result.recommended],
    ['B1 (First Feasible)', result.baselines.B1_firstFeasible],
    ['B2 (Min Fuel)', result.baselines.B2_minFuel],
    ['B3 (Deterministic)', result.baselines.B3_deterministic]
  ];
  for (const [label, c] of rows) {
    console.log(
      `${label.padEnd(20)} | ${c.windowId.padEnd(9)} | Prop: ${(c.propellantUsedKg / 1000).toFixed(2)} t | E_ins: ${c.insertionError} | d_min: ${c.minSeparationKm} km | P_viol: ${(c.monteCarlo.pViol * 100).toFixed(1)}%`
    );
  }

  console.log('\n--- Validation Benchmarks ---');
  console.log(
    `SGP4 vs Numerical J2 (${result.propagatorBenchmark.objectName}): max diff = ${result.propagatorBenchmark.maxPosDiffKm} km | SGP4: ${result.propagatorBenchmark.sgp4TimeMs} ms vs Num: ${result.propagatorBenchmark.numericalTimeMs} ms`
  );
  console.log(
    `Synthetic Conjunction Test: ${result.syntheticConjunctionTest.detectedFlagged}/${result.syntheticConjunctionTest.expectedFlagged} violations detected (missed fraction: ${result.syntheticConjunctionTest.missedFraction})`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
