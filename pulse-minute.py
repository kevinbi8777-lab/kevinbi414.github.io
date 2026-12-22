"""Offline replay only. Usage: python pulse-minute.py bars.json minute.csv output.json

The private 2026-12-04 CSV uses end labels (HH:MM), code, high in CNY, volume
in units and amount in CNY. Keep raw data local. The existing 5-minute signal
identities and later online algorithm are independent of these allocations.
"""
import csv
import json
import runpy
import sys
from collections import defaultdict
from pathlib import Path

here = Path(__file__).resolve().parent
old = runpy.run_path(str(here / "pulse-replay.py"))
import numpy as np
from scipy.optimize import minimize

TOTAL = old["TOTAL"]
DEC = "2026-12-04"
WINDOWS = [("11:25", "11:30"), ("13:35", "13:38"), ("14:45", "14:57")]


def read(name):
    return json.loads((here / name).read_text("utf-8"))


def expand(raw, minute_file, seed, nav):
    observations = old["observations"](seed, raw, nav)
    by_parent = defaultdict(list)
    daily = defaultdict(int)
    seen = set()
    with open(minute_file, encoding="utf-8-sig", newline="") as f:
        for row in csv.DictReader(f):
            code, t = row["code"], row["time"]
            assert (code, t) not in seen
            seen.add((code, t))
            mins = int(t[:2])*60 + int(t[3:])
            assert 570 < mins <= 690 or 780 < mins <= 900
            end = ((mins+4)//5)*5
            high, vol, gross = float(row["high"]), int(row["volume"]), float(row["amount"])
            assert high > 0 and vol > 0 and gross > 0
            daily[code] += vol
            # Bound both money and units even when rounded OHLC and amount disagree.
            by_parent[code, f"{end//60:02}:{end%60:02}"].append((t, min(gross, high*vol)/1e8, high))
    expected = {c for key, c, *_ in observations if key.startswith(DEC)}
    assert len(expected) == 5 and set(daily) == expected
    for c in expected:
        assert sum(r[5] for r in raw[c] if r[0].startswith(DEC)) == daily[c]
        assert sum(code == c for code, _ in seen) == 239
    expanded = []
    for key, code, gap, cap, high, *_, t in observations:
        segments = by_parent[code, t] if key.startswith(DEC) else [(t, cap, high)]
        assert segments
        for label, amount, h in sorted(segments):
            expanded.append((key, code, gap, label, amount, h))
    assert len(expanded) == 7656
    return expanded


def model(rows, seed, nav, previous):
    keys, codes, dist, times, cap, price = map(np.array, zip(*rows))
    calendar = [d["date"] for d in seed["days"]]
    dates = np.array([key[:10] for key in keys])
    day = dates == DEC
    g = np.array([np.isin(codes, group.split()) for group in old["GROUPS"]], dtype=float)
    marks = {d: dict(zip(nav["codes"], np.array(values)/10000)) for d, *values in nav["rows"]}
    assert calendar[30:32] == [old["EARLY"], old["NEXT"]] and calendar[-1] == old["END"]
    assert set(keys) == set(previous) and len(previous) == 203
    previous_keys = list(previous)
    def value(d, start, c):
        return marks[d][c] + sum(n/10000 for ex, sym, n in seed["dividends"] if c == sym and start < ex <= d)
    ret, ref = [], []
    for d in calendar:
        px = np.array([value(d, start, c) for start, c in zip(dates, codes)])
        ret.append(np.where(dates <= d, px/price-1, 0.))
        ref.append(sum(previous[k][1]*value(d, k[:10], k[11:17])-previous[k][0]
                       for k in previous_keys if k[:10] <= d)/1e8)
    ret = np.array(ret)
    other = [i for i, d in enumerate(calendar) if d not in
             ("2026-11-20", old["EARLY"], old["NEXT"], DEC, old["END"])]
    assert len(other) == 43
    through = dates <= DEC
    by_fund = day & np.array([codes == c for c in ("510300", "510310", "588080")])
    bins = day & np.array([(times >= a) & (times <= b) for a, b in WINDOWS])
    budgets = TOTAL*old["WEIGHTS"]/100
    budgets[:3] = [3247, 666, 513]
    # +47 (rounded to whole 100M) and +0.75% constrain the same profit.
    # Choose the high end with one extra 0.01 margin below the rounding boundary.
    target_profit = (np.floor(TOTAL*.00755*100)-1)/100
    matrix = np.vstack([np.ones(len(keys)), ret[-1], ret[30], ret[31]-ret[30], dates <= old["EARLY"],
                        g, g*(ret[-1]-old["RATES"][:, None]/100), through, day, g[[0,4,1,2,3]]*through,
                        by_fund, dates == "2026-11-20", bins, ret[other]])
    targets = np.r_[TOTAL, target_profit, -171, 260, 171/.0361, budgets, np.zeros(6), 5463, 304.5,
                    5463*np.array([55.3,10.6,10.4,8.6,8.3])/100, 114,69,62,867.9,47.5,49,189,
                    np.array(ref)[other]]
    # Tuned loss scales. The last 43 penalties discourage rewriting the previous
    # NAV curve. Neither the fit nor the sensitivity runs are out-of-sample.
    rate_scales = 2*budgets/1e5*np.sqrt(budgets.mean()/budgets)
    rate_scales *= [1,1,1,1,.5,.03]
    weight_scales = TOTAL*.0004*np.array([.5,.5,.3,.8,.45,1])
    weight_scales[-1] = .015
    scales = np.r_[.00015,.0006,.0015,.005,.10, weight_scales, rate_scales,
                   .01,.001,[.81]*5,[.002]*3,.04,[.003]*3,[.12]*len(other)]
    # Reward proximity to original signals. On the minute day, also reward
    # simultaneous activity across the five funds, using all minutes uniformly.
    triggered = dist == 0
    prior = np.where(triggered, .98, .05*np.exp(-dist/10))
    prior += np.where(day, .7*triggered, 1.5*triggered-2*dist/60)
    for t in np.unique(times[day]):
        match = day & (times == t)
        prior[match] += np.log(max(cap[match].sum(), .01)/7)
    strength = np.where(day, 50., 1.)
    floor = .20*triggered

    def solve(omit=()):
        keep = ~np.isin(np.arange(len(scales)), omit)
        norm = np.sqrt(np.mean(matrix[keep]**2, axis=1))
        m, b = matrix[keep]/norm[:, None], targets[keep]/norm
        penalty = (scales[keep]/norm)**2
        def fractions(a):
            return np.clip(prior-(m.T@a)/strength, floor, .98)
        def objective(a):
            x = fractions(a)
            residual = m@(x*cap)-b
            return (-.5*((x-prior)**2*cap*strength).sum()-a@residual+.5*penalty@(a*a),
                    -residual+penalty*a)
        fit = minimize(objective, np.zeros(len(b)), jac=True, method="L-BFGS-B",
                       options=dict(ftol=1e-14, maxiter=4500, maxcor=65, gtol=1e-9, maxls=90))
        if not fit.success:
            raise ValueError(fit.message)
        spend = fractions(fit.x)*cap
        # Reconcile sub-display precision only, using slack on both bounds.
        room = np.minimum(.98*cap-spend, spend-cap*floor).clip(min=0)
        difference = TOTAL-spend.sum()
        assert abs(difference) < .005 and room.sum() > abs(difference)
        spend += difference*room/room.sum()
        assert np.all(spend >= floor*cap-1e-10) and np.all(spend <= .98*cap+1e-10)
        return spend

    x = solve()
    out = defaultdict(lambda: [0., 0., 0.])
    for key, y, h, gap in zip(keys, x, price, dist):
        out[key][0] += y*1e8
        out[key][1] += y*1e8/h
        if gap:
            out[key][2] += y*1e8
    assert len(out) == 203 and abs(x.sum()-TOTAL) < 1e-8
    strict = bins & np.array([times > a for a, _ in WINDOWS])
    no_chinext = solve([10,16])
    checks = dict(windows=(bins@x).tolist(), withoutWaves=(bins@solve([28,29,30])).tolist(),
                  withoutFunds=(by_fund@solve([24,25,26])).tolist(), excludingFirst=(strict@x).tolist(),
                  at1454=x[day & (times == "14:54")].sum(),
                  withoutProfit=ret[-1]@solve([1]),
                  withoutChinext=[100*g[-1]@no_chinext/TOTAL, 100*g[-1]@(no_chinext*ret[-1])/(g[-1]@no_chinext)])
    return dict(entries=out, **checks), x


def generate(bars, minutes):
    seed, nav = read("pulse-seed.json"), read("etf-nav.json")
    raw = json.loads(Path(bars).read_text("utf-8"))
    rows = expand(raw, minutes, seed, nav)
    return model(rows, seed, nav, read("pulse-nav-fit.json")["entries"])


if __name__ == "__main__":
    result, _ = generate(*sys.argv[1:3])
    Path(sys.argv[3]).write_text(json.dumps(result), "utf-8")
