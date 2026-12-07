"""Verify risk, minimum sizing and deferred qualification state transitions."""

import runpy
from pathlib import Path

module = runpy.run_path(str(Path(__file__).resolve().parents[1] / "main.py"))
Strategy, UNIT, STEP = module["Strategy"], module["UNIT"], module["STEP"]
strategy = Strategy()
strategy.cash = UNIT * 975 // 1000
strategy.update_risk(STEP)
assert strategy.pause_until == 0, "a 2.5% loss must not trigger the new 3% pause"
strategy.cash = UNIT * 969 // 1000
strategy.update_risk(STEP)
expiry = 49 * STEP
assert strategy.pause_until == expiry
assert not strategy.halted
strategy.update_risk(2 * STEP)
assert strategy.pause_until == expiry, "a marked loss must not extend every pause"
strategy.update_risk(expiry)
assert strategy.risk_peak == strategy.cash
assert strategy.pause_until == expiry, "a flat portfolio must be able to resume"

strategy.qty["ETH"] = UNIT
strategy.latest["ETH"] = UNIT // 100
strategy.cash -= UNIT // 100
strategy.risk_peak = strategy.equity()
strategy.cash -= UNIT * 31 // 1000
strategy.update_risk(expiry + STEP)
assert strategy.pause_until == expiry + 49 * STEP
assert strategy.halted, "lifetime drawdown must permanently stop new trend risk"
strategy.cash = UNIT * 2
strategy.update_risk(expiry + 100 * STEP)
assert strategy.halted, "a subsequent price recovery must not clear the halt"

def candle(bar, asset="ETH", price=UNIT // 100):
    return {"asset": asset, "t": bar * STEP, "open": str(price), "close": str(price)}


strategy = Strategy()
for bar in range(1, 277):
    assert strategy.decide(candle(bar)) == module["HOLD"], "no startup fee tax"
assert strategy.trades == 0
assert strategy.decide(candle(277)) == {"action": "buy", "pct": 20}
assert not strategy.qualified, "an unfilled order cannot qualify"
assert strategy.decide(candle(278)) == {"action": "sell", "pct": 100}
assert strategy.qualified and strategy.trades == 1
assert strategy.decide(candle(279)) == module["HOLD"]
assert strategy.cash == 998_801_800_000 and strategy.trades == 2
assert strategy.decide(candle(288)) == module["HOLD"], "never order on the last step"

strategy = Strategy()
strategy.order("RAY", STEP, "buy", 20)
strategy.fill_known_order("RAY", 2 * STEP, UNIT // 100)
strategy.latest["RAY"] = UNIT // 100
assert strategy.qualified and strategy.qualification_asset is None
strategy.order("RAY", 2 * STEP, "sell", 100)
strategy.fill_known_order("RAY", 3 * STEP, UNIT // 100)
for bar in range(1, 289):
    assert strategy.decide(candle(bar)) == module["HOLD"], "a real fill removes the fallback"

strategy = Strategy()
assert strategy.order("RAY", STEP, "buy", 30) == module["HOLD"], "20% buy cap"
assert strategy.order("RAY", STEP, "buy", 20) == {"action": "buy", "pct": 20}
strategy.fill_known_order("RAY", 2 * STEP, UNIT // 100)
assert strategy.order("RAY", 2 * STEP, "buy", 20) == module["HOLD"], "no pyramiding"

strategy = Strategy()
for bar in range(1, 278):
    strategy.decide(candle(bar))
strategy.decide(candle(278, "SOL"))  # ETH's next candle is absent; no assumed fill.
assert not strategy.qualified and strategy.trades == 0
strategy.decide(candle(279))
assert strategy.pending is not None and strategy.pending["t"] == 279 * STEP
assert not strategy.qualified

strategy = Strategy(window_steps=48)
for bar in range(1, 37):
    assert strategy.decide(candle(bar)) == module["HOLD"]
assert strategy.decide(candle(37)) == {"action": "buy", "pct": 20}
for threshold in (240, 300, 360):
    strategy = Strategy()
    strategy.pause_drawdown_bps = threshold
    strategy.cash = UNIT * (10000 - threshold) // 10000
    strategy.update_risk(STEP)
    assert strategy.pause_until == 0, "drawdown threshold is strict"
    strategy.cash -= 1
    strategy.update_risk(2 * STEP)
    assert strategy.pause_until == 50 * STEP
print("risk regression: 3% pause, expiry, rearm, permanent halt, 20% sizing and deferred qualification passed")
