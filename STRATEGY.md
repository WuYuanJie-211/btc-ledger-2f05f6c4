# BTC Reserve Momentum

The numeraire and defensive reserve are BTC. This bot trades the kit's actual
universe, ETH, SOL and RAY, with no asset-specific fitted coefficients or dates.
Every signal uses only candles already received. There is no volume signal,
because this recorder provides no volume.

A genuine filled trend entry meets the minimum-one-trade rule. There is no
startup qualification trade. Only if no buy has filled by bar 277 of the
published 288-bar replay does the bot attempt a minimal 20% qualification entry
in the first available asset. It closes that entry at the following opportunity.
The final twelve bars allow six fill attempts despite five missing steps, the
maximum the final's data-quality rule permits; no new qualification
entry is attempted on the final bar. A penultimate-bar buy can qualify on the
last open and use the engine's final liquidation. The replay horizon is public, and the
clock uses elapsed candle timestamps rather than a future price or an asset's
line count. The short diagnostic splits use their stated 48-bar horizon. A flat
market still incurs the necessary qualification round-trip fee near the end;
trending markets pay no additional qualification fee. Its market risk and fees
remain included in every reported test.

Entries require agreement of 8, 24 and 48-bar relative momentum, two exponential
averages, a 24-bar trend-efficiency filter, and a realized-volatility ceiling.
The 1.2% medium and 1.5% long momentum bands exceed the 0.6% round-trip fee.
Candidates rank by volatility-adjusted medium and long momentum. A snapshot of
all completed histories is taken before each timestamp, preventing an asset
from receiving an advantage because its line is earlier in the universe order.
The current asset must still confirm the snapshot signal before a buy.

There are at most two positions, each opened once with a maximum 20% allocation
of total holdings, including RAY. New buys cannot take marked exposure above
40%. There is no pyramiding. These caps apply at order sizing: gains and changes
between the decision close and fill open can move a position's marked weight
above 20%. A strict continuously marked cap would require repeated full sales,
because the minimum sale is 20% of total holdings. Positions are therefore not
continuously rebalanced, and the bot does not rotate merely because ranks change.
Validation reports the actual peak marked weight as well as enforcing the 20%
buy cap. A sold asset waits 16 bars before re-entry. Fast price jumps and broadly
negative relative momentum prevent new entries.

Exits use a volatility-scaled trailing band of 1.5% to 3.5%, a 2% loss from the
fill price, or a confirmed trend break. A portfolio loss of 3% from its risk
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
setting scoring better on practice. Entry thresholds and the 3% pause threshold
are varied independently by 0.8x/1.0x/1.2x across practice, rolling splits and all
synthetic seeds. The 3.5% lifetime halt remains fixed; it can precede the 3.6%
pause in the upper pause-threshold diagnostic.
The public practice window is only 72 hours; none of these tests establishes a
future ranking or guarantees a prize.
