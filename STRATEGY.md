# BTC Reserve Momentum

The numeraire and defensive reserve are BTC. This bot trades the kit's actual
universe, ETH, SOL and RAY, with no asset-specific fitted coefficients or dates.
Every signal uses only candles already received. There is no volume signal,
because this recorder provides no volume.

One 20% ETH round trip at startup meets the rule requiring a filled trade even in
a flat market. The order is retried after a missing next candle. This has a real
fee and one-candle market risk, and is included in every reported test.

Entries require agreement of 8, 24 and 48-bar relative momentum, two exponential
averages, a 24-bar trend-efficiency filter, and a realized-volatility ceiling.
The 1.2% medium and 1.5% long momentum bands exceed the 0.6% round-trip fee.
Candidates rank by volatility-adjusted medium and long momentum. A snapshot of
all completed histories is taken before each timestamp, preventing an asset
from receiving an advantage because its line is earlier in the universe order.
The current asset must still confirm the snapshot signal before a buy.

There are at most two positions, opened once at 20% or 30% of total holdings.
New buys cannot take marked exposure above 60%. Positions are not continuously
rebalanced, and the bot does not rotate merely because ranks change. A sold
asset waits 16 bars before re-entry. Fast price jumps and broadly negative
relative momentum prevent new entries.

Exits use a volatility-scaled trailing band of 1.5% to 3.5%, a 2% loss from the
fill price, or a confirmed trend break. A portfolio loss of 2% from its risk
peak starts a 48-bar pause and liquidation. A 3.5% loss from its lifetime peak
halts new risk for the rest of the run. These are decision thresholds rather
than guaranteed loss bounds: exits fill at the next open and gaps can cross them.

The program maintains integer pBTC cash, quantities and pending orders according
to the official fee, sizing and floor rules. There is only one pending order at
a time. Until its fill price is observed, another asset cannot spend an assumed
balance. Missing next-step candles cancel the pending order; missing history
resets that asset's momentum warmup. Every input line gets exactly one JSON
decision and an immediate flush. The program has no dependencies beyond Python
3.13's standard library, randomness, clock access, external files or network.

Core trading parameters are not optimized against the evaluation reports.
Validation uses the official pure ledger engine, chronological rolling splits
with past-only warmup, neighboring parameter checks, and seeded synthetic chop,
crash, rally and missing-candle regimes. The complete practice grade was visible
before split evaluation, so these splits are diagnostic rather than untouched
out-of-sample evidence. The selected parameters are retained despite a neighboring
setting scoring better on practice.
The public practice window is only 72 hours; none of these tests establishes a
future ranking or guarantees a prize.
