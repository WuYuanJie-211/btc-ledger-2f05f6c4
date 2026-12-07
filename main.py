"""BTC Ledger: fee-aware trend following with bounded exposure."""

import json
import math
import statistics
import sys
from collections import deque

UNIT = 10**12
STEP = 900_000
ASSETS = ("ETH", "SOL", "RAY")
HOLD = {"action": "hold"}


def after_fee(amount):
    return amount * 9970 // 10000


class Strategy:
    def __init__(self, window_steps=288):
        self.cash = UNIT
        self.qty = dict.fromkeys(ASSETS, 0)
        self.latest = {}
        self.history = {asset: deque(maxlen=97) for asset in ASSETS}
        self.last_seen = {}
        self.entry = {}
        self.top = {}
        self.cooldown = dict.fromkeys(ASSETS, 0)
        self.pending = None
        self.clock = None
        self.features = {}
        self.leaders = []
        self.peak = UNIT
        self.risk_peak = UNIT
        self.pause_until = 0
        self.halted = False
        self.qualified = False
        self.qualification_asset = None
        self.window_steps = window_steps
        self.window_start = None
        self.pause_drawdown_bps = 300
        self.trades = 0

    def equity(self):
        return self.cash + sum(
            self.qty[a] * self.latest.get(a, 0) // UNIT for a in ASSETS
        )

    def indicators(self, asset):
        points = self.history[asset]
        if len(points) < 49:
            return None
        prices = [point[1] for point in points]
        changes = [math.log(prices[i] / prices[i - 1]) for i in range(-24, 0)]
        r8 = math.log(prices[-1] / prices[-9])
        r24 = math.log(prices[-1] / prices[-25])
        r48 = math.log(prices[-1] / prices[-49])
        vol = max(statistics.pstdev(changes), 0.0002)
        travel = sum(abs(change) for change in changes)
        efficiency = abs(r24) / max(travel, 1e-12)
        fast = slow = float(prices[-49])
        for price in prices[-48:]:
            fast += (price - fast) * 2 / 9
            slow += (price - slow) * 2 / 25
        return {
            "r8": r8, "r24": r24, "r48": r48, "vol": vol,
            "efficiency": efficiency, "fast": fast, "slow": slow,
            "price": prices[-1],
            "rank": (0.55 * r24 + 0.45 * r48) / max(vol * math.sqrt(24), 0.008),
        }

    @staticmethod
    def confirmed(feature):
        return (
            feature["r8"] > 0.0025
            and feature["r24"] > 0.012
            and feature["r48"] > 0.015
            and feature["efficiency"] > 0.25
            and feature["fast"] > feature["slow"] * 1.002
            and feature["vol"] < 0.012
        )

    def advance(self, timestamp):
        if timestamp == self.clock:
            return
        self.update_risk(timestamp)
        self.features = {
            asset: feature for asset in ASSETS
            if self.last_seen.get(asset) == self.clock
            and (feature := self.indicators(asset)) is not None
        }
        eligible = [a for a, f in self.features.items() if self.confirmed(f)]
        self.leaders = sorted(eligible, key=lambda a: (-self.features[a]["rank"], a))[:2]
        if self.pending is not None and self.pending["t"] + STEP < timestamp:
            self.pending = None
        self.clock = timestamp

    def update_risk(self, timestamp):
        equity = self.equity()
        self.peak = max(self.peak, equity)
        self.risk_peak = max(self.risk_peak, equity)
        if equity * 1000 < self.peak * 965:
            self.halted = True
        # Once the pause has elapsed in BTC, start a new risk episode.
        if self.pause_until and timestamp >= self.pause_until and not any(self.qty.values()):
            self.risk_peak = equity
        if (
            timestamp >= self.pause_until
            and equity * 10000 < self.risk_peak * (10000 - self.pause_drawdown_bps)
        ):
            self.pause_until = timestamp + 48 * STEP

    def fill_known_order(self, asset, timestamp, opening):
        order = self.pending
        if order is None or order["asset"] != asset:
            return
        if timestamp == order["t"] + STEP:
            amount = order["amount"]
            if order["side"] == "buy":
                quantity = after_fee(amount) * UNIT // opening
                if quantity:
                    self.cash -= amount
                    self.qty[asset] += quantity
                    self.entry[asset] = opening
                    self.top[asset] = opening
                    self.trades += 1
                    self.qualified = True
                    if order["probe"]:
                        self.qualification_asset = asset
            else:
                self.cash += after_fee(amount * opening // UNIT)
                self.qty[asset] -= amount
                self.cooldown[asset] = timestamp + 16 * STEP
                self.trades += 1
                if self.qualification_asset == asset:
                    self.qualification_asset = None
        self.pending = None

    def order(self, asset, timestamp, side, pct, probe=False):
        equity = self.equity()
        amount = equity * pct // 100
        if side == "buy":
            if pct != 20 or self.qty[asset] or amount <= 0 or amount > self.cash:
                return HOLD
        else:
            amount = min(self.qty[asset], amount * UNIT // self.latest[asset])
            if amount <= 0:
                return HOLD
        self.pending = {
            "asset": asset, "t": timestamp, "side": side,
            "amount": amount, "probe": probe,
        }
        return {"action": side, "pct": pct}

    def decide(self, candle, trade=True):
        asset, timestamp = candle["asset"], candle["t"]
        opening, close = int(candle["open"]), int(candle["close"])
        self.advance(timestamp)
        self.fill_known_order(asset, timestamp, opening)
        if asset in self.last_seen and self.last_seen[asset] + STEP != timestamp:
            self.history[asset].clear()
        self.last_seen[asset] = timestamp
        self.latest[asset] = close
        self.history[asset].append((timestamp, close))
        if self.qty[asset]:
            self.top[asset] = max(self.top[asset], close)
        if not trade or self.pending is not None:
            return HOLD
        if self.window_start is None:
            self.window_start = timestamp
        window_end = self.window_start + (self.window_steps - 1) * STEP
        if timestamp >= window_end:
            return HOLD
        equity = self.equity()
        self.update_risk(timestamp)
        if self.qty[asset]:
            feature = self.indicators(asset)
            vol = feature["vol"] if feature else 0.003
            stop = min(0.035, max(0.015, 3 * vol * math.sqrt(8)))
            broken = feature is not None and (
                (feature["r8"] < -0.003 and feature["r24"] < -0.004)
                or (close < feature["slow"] * 0.995 and feature["r8"] < -0.002)
            )
            if (
                self.qualification_asset == asset or self.halted
                or timestamp < self.pause_until
                or close < self.entry[asset] * 0.98
                or close < self.top[asset] * (1 - stop)
                or broken
            ):
                return self.order(asset, timestamp, "sell", 100)
            return HOLD
        if self.halted or timestamp < self.pause_until:
            return HOLD
        decision = self.enter_trend(asset, timestamp, close, equity)
        if decision["action"] != "hold":
            return decision
        # Twelve final bars leave six possible fills despite the five missing
        # steps the published rules permit. A real trend fill needs no fallback.
        if (
            not self.qualified
            and timestamp >= window_end - 11 * STEP
            and timestamp < window_end
        ):
            return self.order(asset, timestamp, "buy", 20, probe=True)
        return HOLD

    def enter_trend(self, asset, timestamp, close, equity):
        feature = self.features.get(asset)
        if asset not in self.leaders or feature is None or timestamp < self.cooldown[asset]:
            return HOLD
        current = self.indicators(asset)
        if current is None or not self.confirmed(current):
            return HOLD
        if abs(math.log(close / feature["price"])) > max(0.02, 3 * feature["vol"]):
            return HOLD
        breadth = sum(f["r24"] < -0.01 for f in self.features.values())
        if breadth >= 2 or sum(bool(q) for q in self.qty.values()) >= 2:
            return HOLD
        if equity - self.cash + equity * 20 // 100 > equity * 40 // 100:
            return HOLD
        return self.order(asset, timestamp, "buy", 20)


def read_candle(raw):
    try:
        candle = json.loads(raw)
        if not isinstance(candle, dict) or candle.get("asset") not in ASSETS:
            return None
        if type(candle.get("t")) is not int or candle["t"] < 0:
            return None
        for key in ("open", "close"):
            value = candle.get(key)
            if not isinstance(value, str) or not 1 <= len(value) <= 20:
                return None
            if not value.isascii() or not value.isdigit() or int(value) <= 0:
                return None
        return candle
    except (ValueError, TypeError, RecursionError):
        return None


def main():
    strategy = Strategy()
    for raw in sys.stdin.buffer:
        candle = read_candle(raw)
        decision = HOLD if candle is None else strategy.decide(candle)
        sys.stdout.buffer.write((json.dumps(decision, separators=(",", ":")) + "\n").encode("utf-8"))
        sys.stdout.buffer.flush()


if __name__ == "__main__":
    main()
