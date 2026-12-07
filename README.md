# BTC Reserve Momentum

A Python 3.13 standard-library entry for make.fun BTC Ledger,
`u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4`.

Run `python3.13 -P -s main.py`. Send one candle JSON per stdin line; the bot writes
and flushes one decision JSON per line. There are no runtime dependencies,
configuration files, network calls or persistent state. See `STRATEGY.md` for the
trading logic, fees, deferred qualification trade and risk limitations.

The official kit's actual universe is ETH, SOL and RAY relative to BTC, despite
the competition slug mentioning 14 assets. Scores are integer pBTC. The composite
is ending BTC multiplied by the worst peak-to-trough equity retention ratio,
floored once; it is not ending BTC minus a drawdown percentage.

## Local Validation

The surrounding workspace holds the downloaded official kit in `../kit`, the
official harness source extracted from its source archive in
`../temp/harness-src`, and generated v2 evidence in `../evidence/v2`. The unmodified
official TypeScript ledger supplies the accounting and score logic.

With Node 24 or another Node version supporting TypeScript stripping:

```powershell
$env:VALIDATION_PYTHON = 'E:\python.exe'
node validation/validate.mjs
```

The validator checks byte-identical reproduction, strict decision parsing,
interactive line flushing, four chronological diagnostic splits, entry-band
sensitivity, 1,000 seeded synthetic runs, malformed input handling and reconstructed
integer balances against the official ledger. Entry bands and the portfolio pause
threshold are each tested independently at 0.8x, 1.0x and 1.2x. The shorter rolling
splits use the same policy with a 48-step horizon so deferred qualification remains
inside each test block. `validation/risk_regression.py` checks the portfolio pause,
permanent halt, 20% buy sizing and deferred qualification state transitions.

Official committed-source grade, using an available Python 3.13 executable on
PATH:

```powershell
node ../kit/cli/makefun.mjs grade-local --kit ../kit --bot . --driver process --save ../evidence/v2/official-grade --json
```

The process driver is useful on this Windows machine, where Docker is absent;
it does not verify the container image or provide the container isolation used
by the server. The workspace-level `REPORT.md` records the exact source commit,
official grade, evidence paths and remaining review requirements. No future
performance or prize placement is promised.

## License

MIT; see `LICENSE`. Built for make.fun.
