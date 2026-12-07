"""Past-only warmup and parameter sensitivity for the development validator."""

import json
import runpy
import sys

module = runpy.run_path(sys.argv[1])
strategy = module["Strategy"]()
start = int(sys.argv[2])
band = float(sys.argv[3])
audit = len(sys.argv) > 4 and sys.argv[4] == "audit"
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
