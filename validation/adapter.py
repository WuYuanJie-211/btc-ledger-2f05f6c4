"""Past-only warmup and parameter sensitivity for the development validator."""

import json
import runpy
import sys

module = runpy.run_path(sys.argv[1])
start = int(sys.argv[2])
band = float(sys.argv[3])
window_steps = int(sys.argv[4])
pause_band = float(sys.argv[5])
audit = len(sys.argv) > 6 and sys.argv[6] == "audit"
strategy = module["Strategy"](window_steps=window_steps)
strategy.pause_drawdown_bps = round(300 * pause_band)
if band != 1:
    original = strategy.confirmed

    def confirmed(feature):
        adjusted = dict(feature)
        for key in ("r8", "r24", "r48"):
            adjusted[key] /= band
        return original(adjusted)

    strategy.confirmed = confirmed

for line in sys.stdin.buffer:
    candle = module["read_candle"](line)
    decision = module["HOLD"] if candle is None else strategy.decide(
        candle, trade=candle["t"] >= start
    )
    result = {
        "decision": decision, "cash": str(strategy.cash),
        "qty": {asset: str(quantity) for asset, quantity in strategy.qty.items()},
        "pending": strategy.pending,
    } if audit else decision
    sys.stdout.buffer.write((json.dumps(result, separators=(",", ":")) + "\n").encode("utf-8"))
    sys.stdout.buffer.flush()
