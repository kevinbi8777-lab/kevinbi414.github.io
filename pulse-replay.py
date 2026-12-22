"""Rebuild the historical 203-event fit, independently from the live rule.

Offline only. Run python pulse-replay.py bars.json output.json using NumPy and
SciPy. Append --nav for the separate NAV fit and December 4 checks. Input is unadjusted 5-minute data {code: [[date_time,o,h,l,c,volume],...]}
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


def observations(seed, raw, nav=None):
    closes = {(d["date"], c): d["close"][j] for d in seed["days"]
              for j, c in enumerate(seed["codes"])}
    if nav is not None:
        closes = {(d, c): v/10000 for d, *values in nav["rows"]
                  for c, v in zip(nav["codes"], values)}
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
        for t, (u, amount, high) in bars.items():
            if not amount:
                continue
            distance, key = min((abs(u-s), k) for s, k in signals)
            early = r(EARLY, high)
            result.append((key, code, distance, amount/1e8, high, r(END, high),
                           early, r(NEXT, high)-early, day <= EARLY) + ((t,) if nav is not None else ()))
    return result


def fit(rows, use_nav=False):
    keys, codes, dist, cap, price, final, early, change, held = map(np.array, zip(*(r[:9] for r in rows)))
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
    if use_nav:
        dates = np.array([k[:10] for k in keys])
        times = np.array([r[9] for r in rows])
        through = dates <= "2026-12-04"
        day = dates == "2026-12-04"
        # Bucket boundaries overlap the indicated time windows at 5m resolution.
        windows = day & np.array([np.isin(times, ["11:25", "11:30"]),
                                  np.isin(times, ["13:35", "13:40"]), times >= "14:45"])
        by_fund = day & np.array([codes == c for c in ["510300", "510310", "588080"]])
        matrix = np.vstack([matrix, through, day, g[[0, 4, 1, 2, 3]]*through,
                            by_fund, dates == "2026-11-20", windows])
        targets = np.r_[targets, 5463, 304.5, 5463*np.array([55.3, 10.6, 10.4, 8.6, 8.3])/100,
                        114, 69, 62, 867.9, 47.5, 49, 189]
        scales[2:5] = [.01, .05, .15]
        scales = np.r_[scales, .05, .025, [3]*5, [.08]*3, .1, [.35]*3]
    norm = np.sqrt(np.mean(matrix**2, axis=1))
    m, b = matrix/norm[:, None], targets/norm
    penalty = (scales/norm)**2
    prior = np.where(dist == 0, .85, .35*np.exp(-dist/30))
    if use_nav:
        prior = np.where(dist == 0, .98, .05*np.exp(-dist/10))
    low = (dist == 0)*.20
    # The dual has one multiplier per target regardless of the number of bars.
    def fractions(a):
        return np.clip(prior-m.T@a, low, .98)
    def objective(a):
        x = fractions(a)
        residual = m@(x*cap)-b
        return (-.5*((x-prior)**2*cap).sum()-a@residual+.5*penalty@(a*a),
                -residual+penalty*a)
    res = minimize(objective, np.zeros(len(b)), jac=True, method="L-BFGS-B",
                   options=dict(ftol=1e-13, maxiter=4000, maxcor=55, gtol=1e-9, maxls=80) if use_nav else
                   dict(ftol=1e-14, maxiter=4000, maxcor=50, gtol=1e-9))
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
    if use_nav:
        return {"entries": out, "windows": (windows@spend).tolist()}
    return out


if __name__ == "__main__":
    seed = json.loads(Path(__file__).with_name("pulse-seed.json").read_text("utf8"))
    data = json.loads(Path(sys.argv[1]).read_text("utf8"))
    nav = json.loads(Path(__file__).with_name("etf-nav.json").read_text("utf8")) if "--nav" in sys.argv else None
    out = fit(observations(seed, data, nav), nav is not None)
    Path(sys.argv[2]).write_text(json.dumps(out), "utf8")
