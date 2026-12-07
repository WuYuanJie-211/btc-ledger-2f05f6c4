import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { gunzipSync } from 'node:zlib';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';

const root = path.resolve(import.meta.dirname, '..');
const project = path.resolve(root, '..');
const kit = path.join(project, 'kit');
const evidence = path.join(project, 'evidence', 'v2');
const python = process.env.VALIDATION_PYTHON || 'E:\\python.exe';
const main = path.join(root, 'main.py');
const adapter = path.join(import.meta.dirname, 'adapter.py');
const ledgerPath = path.join(project, 'temp', 'harness-src', 'sim', 'btc-ledger', 'ledger.ts');
const { LedgerEngine, scoreOf, btcQuotedCandle, parseDecision } = await import(pathToFileURL(ledgerPath));
fs.mkdirSync(evidence, { recursive: true });
const scale = 10n ** 12n;
const interval = 900000;
const universe = ['ETH', 'SOL', 'RAY'];
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const asJson = value => JSON.stringify(value, (_, item) => typeof item === 'bigint' ? item.toString() : item, 2);
const wire = candle => JSON.stringify({
  asset: candle.asset, t: candle.t, open: String(candle.o), high: String(candle.h),
  low: String(candle.l), close: String(candle.c), volume: '0',
});

function loadPractice() {
  const manifest = JSON.parse(fs.readFileSync(path.join(kit, 'dataset', 'manifest.json'), 'utf8'));
  const series = {};
  const rawParts = [];
  for (const file of manifest.files) {
    const compressed = fs.readFileSync(path.join(kit, 'dataset', file.path));
    assert.equal(digest(compressed), file.sha256);
    const raw = gunzipSync(compressed);
    rawParts.push(raw);
    series[file.series] = new Map(raw.toString('utf8').trim().split('\n').map(line => {
      const row = JSON.parse(line);
      return [row.t, { t: row.t, o: BigInt(row.o), h: BigInt(row.h), l: BigInt(row.l), c: BigInt(row.c), v: 0n }];
    }));
  }
  assert.equal(digest(Buffer.concat(rawParts)), manifest.dataset_sha256);
  const steps = [];
  for (let t = manifest.window.start_ms + interval; t <= manifest.window.end_ms; t += interval) {
    const btc = series.BTC.get(t);
    steps.push(btc ? universe.flatMap(asset => {
      const candle = series[asset].get(t);
      return candle ? [btcQuotedCandle(asset, candle, btc)] : [];
    }) : []);
  }
  return { manifest, steps };
}

function program(steps, { start = 0, band = 1, pauseBand = 1, windowSteps = 288, baseline = null, audit = false } = {}) {
  const lines = steps.flat().map(wire);
  const args = baseline
    ? ['-P', '-s', path.join(kit, 'baselines', baseline, 'main.py')]
    : start || band !== 1 || pauseBand !== 1 || windowSteps !== 288 || audit
      ? ['-P', '-s', adapter, main, String(start), String(band), String(windowSteps), String(pauseBand), ...(audit ? ['audit'] : [])]
      : ['-P', '-s', main];
  const before = performance.now();
  const run = spawnSync(python, args, {
    input: lines.join('\n') + '\n', encoding: 'utf8', timeout: 20000,
    maxBuffer: 4 * 1024 * 1024, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', PYTHONHASHSEED: '0' },
  });
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stderr, '');
  assert.ok(run.stdout.endsWith('\n'));
  const rawOutputs = run.stdout.slice(0, -1).split('\n');
  const states = audit ? rawOutputs.map(line => JSON.parse(line)) : null;
  const outputs = audit ? states.map(state => JSON.stringify(state.decision)) : rawOutputs;
  assert.equal(outputs.length, lines.length);
  for (const output of outputs) {
    assert.ok(Buffer.byteLength(output) <= 65536);
    assert.notEqual(parseDecision(output), null, output);
    if (!baseline && JSON.parse(output).action === 'buy') assert.equal(JSON.parse(output).pct, 20);
  }
  return { outputs, states, bytes: run.stdout, sha256: digest(run.stdout), wall_ms: performance.now() - before };
}

function evaluate(steps, options = {}) {
  const execution = program(steps, options);
  const first = options.start ? steps.findIndex(rows => rows.some(row => row.t >= options.start)) : 0;
  const offset = steps.slice(0, first).flat().length;
  let index = offset;
  const engine = new LedgerEngine(universe, steps.slice(first));
  let audited = 0;
  const maxAssetPpm = Object.fromEntries(universe.map(asset => [asset, 0]));
  let maxTotalPpm = 0;
  engine.run((_, candle) => {
    const state = execution.states?.[index];
    if (state && (state.pending === null || state.pending.t === candle.t)) {
      assert.equal(BigInt(state.cash), engine.btc, `cash at ${candle.asset} ${candle.t}`);
      for (const asset of universe) assert.equal(BigInt(state.qty[asset]), engine.qty.get(asset), `qty ${asset} at ${candle.t}`);
      audited++;
    }
    const equity = engine.equity();
    let total = 0n;
    for (const asset of universe) {
      const marked = engine.qty.get(asset) * (engine.latest.get(asset) || 0n) / scale;
      total += marked;
      maxAssetPpm[asset] = Math.max(maxAssetPpm[asset], Number(marked * 1000000n / equity));
    }
    maxTotalPpm = Math.max(maxTotalPpm, Number(total * 1000000n / equity));
    const output = execution.outputs[index++];
    if (!options.baseline && JSON.parse(output).action === 'buy') {
      assert.equal(engine.qty.get(candle.asset), 0n, 'no pyramiding');
      assert.ok(total + equity * 20n / 100n <= equity * 40n / 100n, '40% new-risk cap');
    }
    return output;
  });
  assert.equal(index, execution.outputs.length);
  const score = scoreOf(engine.curve, engine.trades);
  const rejected = engine.log.filter(event => event.kind === 'rejected');
  const accidental = rejected.filter(event => !['no_candle', 'after_end'].includes(event.reason));
  assert.equal(accidental.length, 0, asJson(accidental));
  assert.ok(engine.btc >= 0n);
  const maximumExposure = Math.max(...engine.curve.map(item => Number(item) / 1e12));
  const fills = engine.log.filter(event => event.kind === 'fill');
  const fees = engine.log.reduce((sum, event) => sum + (event.fee || 0n), 0n);
  return {
    final_pbtc: score.final, score_pbtc: score.score, drawdown_ppm: score.drawdown_ppm,
    keep_num: score.keep_num, keep_den: score.keep_den, trades: score.trades,
    rejected: rejected.length, reject_reasons: rejected.map(item => item.reason),
    lines: steps.slice(first).flat().length, wall_ms: Math.round(execution.wall_ms * 100) / 100,
    output_sha256: execution.sha256, max_equity_btc: maximumExposure, audited_balances: audited,
    max_asset_marked_ppm: maxAssetPpm, max_total_marked_ppm: maxTotalPpm,
    first_trade_step: fills[0]?.step ?? null, fees_pbtc: fees,
    _execution: execution,
  };
}

function clean(result) {
  const { _execution, ...rest } = result;
  return rest;
}

function randomFor(seed) {
  let state = seed >>> 0 || 1;
  const uniform = () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return ((state >>> 0) + 0.5) / 4294967296;
  };
  return () => Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform());
}

function synthetic(regime, seed) {
  const normal = randomFor(seed);
  const base = [40000000000, 1500000000, 20000000];
  let previous = [...base];
  const steps = [];
  const origin = Date.UTC(2020, 0, 1);
  for (let k = 0; k < 288; k++) {
    const common = normal();
    const rows = [];
    for (let a = 0; a < universe.length; a++) {
      let drift = 0;
      let volatility = 0.0015;
      let gap = 0;
      if (regime === 'flat') volatility = 0;
      if (regime === 'rally') { drift = 0.0012 + a * 0.00025; volatility = 0.001; }
      if (regime === 'crash') { drift = -0.002; volatility = 0.003; }
      if (regime === 'chop') { drift = -0.15 * Math.log(previous[a] / base[a]); volatility = 0.003; }
      if (regime === 'whipsaw') { drift = (Math.floor(k / 12) % 2 ? -1 : 1) * 0.003; volatility = 0.002; }
      if (regime === 'rally_crash') { drift = k < 144 ? 0.0015 : -0.003; volatility = 0.002; }
      if (regime === 'flash_gap' || regime === 'ray_flash_gap') {
        drift = k < 144 ? 0.0015 : 0;
        volatility = 0.001;
        if (k === 144 && (regime === 'flash_gap' || a === 2)) gap = -0.35;
      }
      if (regime === 'high_volatility') { drift = 0.0004; volatility = 0.025; }
      if (regime === 'missing_candles') { drift = 0.0011; volatility = 0.0015; }
      const opening = Math.max(1, Math.round(previous[a] * (1 + gap)));
      const change = drift + volatility * (0.7 * common + 0.7 * normal());
      const close = Math.max(1, Math.round(opening * Math.exp(change)));
      const high = Math.ceil(Math.max(opening, close) * (1 + volatility));
      const low = Math.max(1, Math.floor(Math.min(opening, close) / (1 + volatility)));
      previous[a] = close;
      const missing = regime === 'missing_candles' && (
        (a === 0 && [1, 50, 51, 160].includes(k))
        || (a === 1 && [99, 100, 101].includes(k)) || k === 120
      );
      if (!missing) rows.push({ asset: universe[a], t: origin + (k + 1) * interval,
        o: BigInt(opening), h: BigInt(high), l: BigInt(low), c: BigInt(close), v: 0n });
    }
    steps.push(rows);
  }
  return steps;
}

async function lockstep(steps) {
  const inputs = steps.flat().map(wire);
  const times = [];
  const outputs = [];
  const child = spawn(python, ['-P', '-s', main], {
    stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
  });
  let stderr = '';
  child.stderr.on('data', value => { stderr += value; });
  let index = 0;
  let sent = performance.now();
  const started = sent;
  const lines = createInterface({ input: child.stdout });
  const timeout = setTimeout(() => child.kill(), 20000);
  lines.on('line', line => {
    assert.ok(index < inputs.length, 'extra stdout line');
    assert.notEqual(parseDecision(line), null);
    times.push(performance.now() - sent);
    outputs.push(line);
    index++;
    if (index < inputs.length) {
      sent = performance.now();
      child.stdin.write(inputs[index] + '\n');
    } else child.stdin.end();
  });
  child.stdin.write(inputs[0] + '\n');
  const status = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  });
  clearTimeout(timeout);
  assert.equal(status, 0);
  assert.equal(stderr, '');
  assert.equal(index, inputs.length);
  const sorted = [...times].sort((a, b) => a - b);
  return {
    lines: index, wall_ms: performance.now() - started,
    p95_line_ms: sorted[Math.floor(sorted.length * 0.95)], max_line_ms: Math.max(...times),
    output_sha256: digest(outputs.join('\n') + '\n'), stderr_bytes: Buffer.byteLength(stderr),
  };
}

const { manifest, steps } = loadPractice();
const first = evaluate(steps);
const second = evaluate(steps);
assert.equal(first._execution.bytes, second._execution.bytes);
fs.writeFileSync(path.join(evidence, 'decisions-1.ndjson'), first._execution.bytes);
fs.writeFileSync(path.join(evidence, 'decisions-2.ndjson'), second._execution.bytes);
const folds = [];
const scenarios = [
  { name: 'base', band: 1, pauseBand: 1 },
  { name: 'entry_0.8', band: 0.8, pauseBand: 1 },
  { name: 'entry_1.2', band: 1.2, pauseBand: 1 },
  { name: 'pause_0.8', band: 1, pauseBand: 0.8 },
  { name: 'pause_1.2', band: 1, pauseBand: 1.2 },
];
for (const scenario of scenarios) {
  for (let from = 96; from < 288; from += 48) {
    const to = from + 48;
    const prefix = Math.max(0, from - 72);
    const rows = steps.slice(prefix, to);
    const timestamp = steps[from][0].t;
    folds.push({
      scenario: scenario.name, entry_band: scenario.band, pause_band: scenario.pauseBand,
      train_bars: from, warmup_bars: from - prefix, test_bars: 48,
      from: new Date(timestamp - interval).toISOString(), to: new Date(steps[to - 1][0].t).toISOString(),
      ...clean(evaluate(rows, { ...scenario, start: timestamp, windowSteps: 48 })),
    });
  }
}
const sensitivity = [0.8, 1, 1.2].map(band => ({ band, ...clean(evaluate(steps, { band })) }));
const pauseSensitivity = [0.8, 1, 1.2].map(pauseBand => ({ band: pauseBand, ...clean(evaluate(steps, { pauseBand })) }));
const balanceAudit = [clean(evaluate(steps, { audit: true }))];
const regimes = ['flat', 'chop', 'crash', 'rally', 'whipsaw', 'rally_crash', 'flash_gap', 'ray_flash_gap', 'high_volatility', 'missing_candles'];
const stresses = [];
for (const regime of regimes) {
  for (const scenario of scenarios) {
    for (let seed = 1; seed <= 20; seed++) {
      const result = clean(evaluate(synthetic(regime, 1000 + seed), scenario));
      assert.ok(result.trades > 0, 'every complete stress window must qualify');
      stresses.push({ regime, seed, scenario: scenario.name, ...result });
    }
  }
  balanceAudit.push(clean(evaluate(synthetic(regime, 1001), { audit: true })));
  console.log('validated', regime);
}
function summarize(regime, scenario) {
  const rows = stresses.filter(row => row.regime === regime && row.scenario === scenario);
  const finals = rows.map(row => Number(row.final_pbtc) / 1e12).sort((a, b) => a - b);
  const scores = rows.map(row => Number(row.score_pbtc) / 1e12).sort((a, b) => a - b);
  return {
    regime, scenario, runs: rows.length, minimum_btc: finals[0], median_btc: finals[10],
    median_score_btc: scores[10], worst_drawdown_ppm: Math.max(...rows.map(row => Number(row.drawdown_ppm))),
    maximum_trades: Math.max(...rows.map(row => row.trades)),
    zero_trade_runs: rows.filter(row => row.trades === 0).length,
    rejected: rows.reduce((total, row) => total + row.rejected, 0),
    max_asset_marked_ppm: Math.max(...rows.flatMap(row => Object.values(row.max_asset_marked_ppm))),
    max_total_marked_ppm: Math.max(...rows.map(row => row.max_total_marked_ppm)),
  };
}
const stressSummary = regimes.map(regime => summarize(regime, 'base'));
const stressNeighborhood = scenarios.map(scenario => ({
  scenario: scenario.name, entry_band: scenario.band, pause_band: scenario.pauseBand,
  regimes: regimes.map(regime => summarize(regime, scenario.name)),
}));
const qualificationGaps = [
  { name: 'qualification_next_ETH_missing', remove: (k, row) => k === 277 && row.asset === 'ETH' },
  { name: 'qualification_next_step_missing', remove: k => k === 277 },
  { name: 'qualification_ETH_absent_near_end', remove: (k, row) => k >= 276 && row.asset === 'ETH' },
  { name: 'first_five_global_steps_missing', remove: k => k < 5 },
  { name: 'five_qualification_global_steps_missing', remove: k => k >= 277 && k <= 281 },
  { name: 'five_alternating_qualification_fill_steps_missing', remove: k => [277, 279, 281, 283, 285].includes(k) },
].map(({ name, remove }) => {
  const rows = synthetic('flat', 1001).map((step, k) => step.filter(row => !remove(k, row)));
  const result = clean(evaluate(rows, { audit: true }));
  assert.ok(result.trades > 0, name);
  assert.ok(result.first_trade_step >= 276, 'qualification must remain deferred');
  balanceAudit.push(result);
  return { name, ...result };
});
const malformed = ['null', '[]', '', '{', '{"asset":"BTC","t":1,"open":"1","close":"1"}',
  '{"asset":"ETH","t":true,"open":"1","close":"1"}',
  '{"asset":"ETH","t":1,"open":"0","close":"1"}',
  '{"asset":"ETH","t":1,"open":"123456789012345678901","close":"1"}',
  '{"asset":"ETH","t":1,"open":"1","close":"NaN"}'];
const malformedRun = spawnSync(python, ['-P', '-s', main], { input: malformed.join('\n') + '\n', encoding: 'utf8', timeout: 5000 });
assert.equal(malformedRun.status, 0);
assert.equal(malformedRun.stderr, '');
assert.deepEqual(malformedRun.stdout.trim().split('\n').map(JSON.parse), malformed.map(() => ({ action: 'hold' })));
const interactive = await lockstep(steps);
assert.equal(interactive.output_sha256, first.output_sha256);
const baseline = clean(evaluate(steps, { baseline: 'momentum-python' }));
const riskRegression = spawnSync(python, ['-B', path.join(import.meta.dirname, 'risk_regression.py')], {
  encoding: 'utf8', timeout: 5000,
});
assert.ifError(riskRegression.error);
assert.equal(riskRegression.status, 0, riskRegression.stderr);
assert.equal(riskRegression.stderr, '');
const report = {
  generated_at: new Date().toISOString(), kit_dataset_digest: JSON.parse(fs.readFileSync(path.join(kit, 'kit.json'))).dataset_sha256,
  candle_digest: manifest.dataset_sha256, strategy_sha256: digest(fs.readFileSync(main)),
  engine: 'Unmodified official sim/btc-ledger/ledger.ts from the hash-verified kit archive',
  policy: 'Review-directed v2 parameters, no optimizer; four rolling 48-bar diagnostic test blocks after the first 96 bars, with 72 past bars warmup, fresh balances and a 48-step qualification horizon. Each block is tested at five independent entry/pause neighborhoods. Practice was already visible, so these are not untouched OOS. All fees, including any deferred qualification, remain in the ledger.',
  practice: clean(first), reproduction: { matches: true, first_sha256: first.output_sha256, second_sha256: second.output_sha256 },
  rolling_oos: folds, entry_band_sensitivity: sensitivity, pause_band_sensitivity: pauseSensitivity, house_momentum: baseline,
  balance_audit: { runs: balanceAudit.length, matching_decision_states: balanceAudit.reduce((sum, row) => sum + row.audited_balances, 0) },
  stress_summary: stressSummary, stress_neighborhood: stressNeighborhood, stress_runs: stresses.length,
  qualification_gap_cases: qualificationGaps, invalid_outputs: 0, timeouts: 0,
  malformed_inputs: { count: malformed.length, all_hold: true }, lockstep: interactive,
  risk_regression: riskRegression.stdout.trim(),
};
fs.writeFileSync(path.join(evidence, 'stress-results.json'), asJson(stresses) + '\n');
fs.writeFileSync(path.join(evidence, 'validation.json'), asJson(report) + '\n');
console.log(asJson({ practice: clean(first), rolling_oos: folds.filter(row => row.scenario === 'base'), stressSummary,
  reproduction: report.reproduction, lockstep: interactive, balance_audit: report.balance_audit }));
