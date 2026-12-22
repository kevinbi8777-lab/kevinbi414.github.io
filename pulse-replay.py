"""Rebuild the historical 203-event fit, independently from the live rule.

Offline only. Run python pulse-replay.py bars.json output.json using NumPy and
SciPy. Input is unadjusted 5-minute data {code: [[date_time,o,h,l,c,volume],...]}
where timestamps mark bar ends and volume is in shares. The public snapshot
contains derived values only. No fit is run on the live feed.
"""
import json
import os
import sys
from collections import defaultdict
from pathlib import Path
from statistics import median

os.environ["OPENBLAS_NUM_THREADS"] = "1"
import numpy as np
from scipy.optimize import minimize

# The video reports only six weights, summing to 97.5%. Do not renormalize.
GROUPS = ["510300 510310 510330 159919 515330", "510500 159922",
          "512100 159845 560010 159629 159633", "588000 588080",
          "510050", "159915 159952 159949"]
TOTAL = 6208.60  # 100 million CNY
WEIGHTS = np.array([52.3, 10.7, 8.3, 11, 9.6, 5.6])
RATES = np.array([-.70, 4.26, 3.70, 2.27, .30, 2.09])
EARLY, NEXT, END = "2026-11-26", "2026-11-27", "2026-12-21"


def observations(seed, raw):
    closes = {(d["date"], c): d["close"][j] for d in seed["days"]
              for j, c in enumerate(seed["codes"])}
    anchors = defaultdict(list)
    for d in seed["days"]:
        for e in d["calibrated"]:
            anchors[e["code"], d["date"]].append(e)
    tape = defaultdict(dict)
    for code, rows in raw.items():
        for stamp, o, h, l, p, n in rows:
            day, t = stamp.split()
            if (code, day) not in anchors or t == "09:35":
                continue
            u = int(t[:2]) * 60 + int(t[-2:])
            assert t not in tape[code, day]
            tape[code, day][t] = (u if u <= 690 else u - 90, (o+h+l+p)/4*n, h)
    assert tape.keys() == anchors.keys()
    result = []
    for (code, day), bars in tape.items():
        # Preserve original signal times. Assign each interval once, to the
        # closest qualifying signal in trading minutes. Break ties earlier.
        signals = []
        for e in anchors[code, day]:
            t = e["from"]
            prior = [q for s, (_, q, _) in bars.items() if s < t and (s < "12:00") == (t < "12:00")]
            ref = median(prior[-12:])
            key = day + "-" + code + "-" + t
            ticks = [(u, key) for s, (u, q, _) in bars.items() if t <= s <= e["time"] and q > 3*ref]
            assert len(ticks) == e["bars"]
            signals.extend(ticks)
        def r(date, h):
            if day > date:
                return 0.
            div = sum(x/10000 for ex, c, x in seed["dividends"] if c == code and day < ex <= date)
            return (closes[date, code]+div)/h - 1
        for u, amount, high in bars.values():
            if not amount:
                continue
            distance, key = min((abs(u-s), k) for s, k in signals)
            early = r(EARLY, high)
            result.append((key, code, distance, amount/1e8, high, r(END, high),
                           early, r(NEXT, high)-early, day <= EARLY))
    return result


def fit(rows):
    keys, codes, dist, cap, price, final, early, change, held = map(np.array, zip(*rows))
    g = np.array([np.isin(codes, group.split()) for group in GROUPS], dtype=float)
    # Constrained least squares. Weights are model tuning parameters, not
    # confidence intervals. Use the three more precise investment readouts.
    budgets = TOTAL * WEIGHTS / 100
    budgets[:3] = [3247, 666, 513]
    matrix = np.vstack([np.ones(len(cap)), final, early, change, held, g, g*(final-RATES[:, None]/100)])
    targets = np.r_[TOTAL, TOTAL*.0075, -171, 260, 171/.0361, budgets, np.zeros(6)]
    scales = np.array([.002, .01, .04, .5, 1] + [TOTAL/100*.02]*6 + list(.001*budgets/100))
    scales[5:8] *= .5
    scales[11:] *= np.sqrt(budgets.mean()/budgets)
    norm = np.sqrt(np.mean(matrix**2, axis=1))
    m, b = matrix/norm[:, None], targets/norm
    penalty = (scales/norm)**2
    prior = np.where(dist == 0, .85, .35*np.exp(-dist/30))
    low = (dist == 0)*.20
    # The dual has only 17 multipliers regardless of the number of bars.
    def fractions(a):
        return np.clip(prior-m.T@a, low, .98)
    def objective(a):
        x = fractions(a)
        residual = m@(x*cap)-b
        return (-.5*((x-prior)**2*cap).sum()-a@residual+.5*penalty@(a*a),
                -residual+penalty*a)
    res = minimize(objective, np.zeros(len(b)), jac=True, method="L-BFGS-B",
                   options=dict(ftol=1e-14, maxiter=4000, maxcor=50, gtol=1e-9))
    if not res.success:
        raise ValueError(res.message)
    spend = fractions(res.x)*cap
    out = defaultdict(lambda: [0., 0., 0.])
    for key, y, h, gap in zip(keys, spend, price, dist):
        out[key][0] += y*1e8
        out[key][1] += y*1e8/h
        if gap:
            out[key][2] += y*1e8
    assert len(out) == 203 and abs(spend.sum()-TOTAL) < .005
    return out


if __name__ == "__main__":
    seed = json.loads(Path(__file__).with_name("pulse-seed.json").read_text("utf8"))
    data = json.loads(Path(sys.argv[1]).read_text("utf8"))
    out = fit(observations(seed, data))
    Path(sys.argv[2]).write_text(json.dumps(out), "utf8")
