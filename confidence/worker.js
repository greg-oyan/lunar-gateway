import {
  buildJclInputs,
  runBuybackAnalysis,
  runHaloDelayAnalysis,
  runJclModel,
  runRiskMitigationAnalysis,
  runSensitivityAnalysis,
  runTornadoAnalysis,
} from './jcl-model.js';

function simulate(inputs, settings) {
  const result = runJclModel(inputs, settings);
  return { ...result, riskStats: [...result.riskStats] };
}

const analyses = new Map([
  ['runModel', simulate],
  ['runHalo', (inputs, settings) => runHaloDelayAnalysis(inputs, settings.delayDays, settings)],
  ['runBuyback', (inputs, settings) => runBuybackAnalysis(inputs, settings, settings.buybackBudgetUsd)],
  ['runRiskMitigation', runRiskMitigationAnalysis],
  ['runTornado', runTornadoAnalysis],
  ['runSensitivity', runSensitivityAnalysis],
]);

self.addEventListener('message', ({ data: { id, type, inputs, settings = {} } }) => {
  try {
    if (type !== 'runAll' && !analyses.has(type)) throw new Error('Unknown Confidence Lab worker request');
    const compiled = buildJclInputs(inputs);
    const result = type === 'runAll'
      ? {
        model: simulate(compiled, settings),
        halo: analyses.get('runHalo')(compiled, settings),
        buyback: analyses.get('runBuyback')(compiled, settings),
        tornado: runTornadoAnalysis(compiled, settings),
        sensitivity: runSensitivityAnalysis(compiled, settings),
      }
      : analyses.get(type)(compiled, settings);
    self.postMessage({ id, type, result });
  } catch (error) {
    self.postMessage({ id, type, error: error.message });
  }
});
