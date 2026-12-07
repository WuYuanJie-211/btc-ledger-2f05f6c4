"""Verify pause expiry and permanent halt without market-dependent fitting."""

import runpy
from pathlib import Path

module = runpy.run_path(str(Path(__file__).resolve().parents[1] / "main.py"))
Strategy, UNIT, STEP = module["Strategy"], module["UNIT"], module["STEP"]
strategy = Strategy()
strategy.cash = UNIT * 975 // 1000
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
strategy.cash -= UNIT * 21 // 1000
strategy.update_risk(expiry + STEP)
assert strategy.pause_until == expiry + 49 * STEP
assert strategy.halted, "lifetime drawdown must permanently stop new trend risk"
strategy.cash = UNIT * 2
strategy.update_risk(expiry + 100 * STEP)
assert strategy.halted, "a subsequent price recovery must not clear the halt"
print("risk regression: pause trigger, non-extension, expiry, rearm and permanent halt passed")
