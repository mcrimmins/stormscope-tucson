"""
Score a fixed-schedule season test (CPU only; no GPU needed).

Reads every <case>/forecast.zarr under the given folder and computes, for
thunderstorms (>=35 dBZ) at each lead time:

  * hits / misses / false alarms for the "storm chance >= 50%" product
    (7x7-cell neighborhood, about 21 km, the same as the web viewer),
    for StormScope and for persistence (the starting radar held still);
  * reliability: how often storms were observed when StormScope said 10%, 20%, ...;
  * quiet days: days with almost no observed storms, and whether StormScope
    still forecast storms on them.

    uv run python season_scores.py outputs/hindcast_season2026

Writes into that folder:
    season_contingency.csv   counts and POD / FAR / CSI by lead (StormScope and persistence)
    season_reliability.csv   forecast probability bin vs observed frequency, by lead
    season_days.csv          one row per day: observed and forecast storm area, quiet flag
    season_reliability.png   reliability diagram at 1, 2 and 3 h
"""

import sys
from pathlib import Path

import numpy as np
import pandas as pd
import xarray as xr
from scipy.ndimage import maximum_filter

THRESH = 35.0          # dBZ
NBHD = 7               # cells (3 km) -> ~21 km box, matches the viewer
P_YES = 0.5            # "storm chance >= 50%"
LEADS = [30, 60, 90, 120, 150, 180]
QUIET_FRAC = 0.001     # day is "quiet" if observed storm area < 0.1% of the domain at all leads
BINS = np.linspace(0, 1, 11)


def nbhd_any(field_bool):
    return maximum_filter(field_bool.astype(np.uint8), size=NBHD).astype(bool)


def score_case(case_dir: Path):
    ds = xr.open_zarr(case_dir / "forecast.zarr")
    leads = [int(v) for v in ds.lead.values]
    valid = ds.valid_mask.values.astype(bool)
    obs0 = np.nan_to_num(ds.obs_refc_init.values) >= THRESH
    pers_yes = nbhd_any(obs0)
    cont, rel, day = [], [], dict(case=case_dir.name)
    obs_fracs, fc_fracs = [], []
    for L in LEADS:
        if L not in leads:
            continue
        s = leads.index(L)
        o_raw = ds.obs_refc.isel(lead=s).values
        mask = valid & np.isfinite(o_raw)
        if mask.sum() == 0:
            continue
        o_yes = nbhd_any(np.nan_to_num(o_raw) >= THRESH)
        members = ds.refc.isel(lead=s).values.astype(np.float32) >= THRESH
        prob = np.mean([nbhd_any(m) for m in members], axis=0)
        f_yes = prob >= P_YES
        for who, fy in (("stormscope", f_yes), ("persistence", pers_yes)):
            cont.append(dict(case=case_dir.name, lead_min=L, method=who,
                             hits=int((fy & o_yes)[mask].sum()),
                             misses=int((~fy & o_yes)[mask].sum()),
                             false_alarms=int((fy & ~o_yes)[mask].sum()),
                             n=int(mask.sum())))
        idx = np.clip(np.digitize(prob[mask], BINS) - 1, 0, len(BINS) - 2)
        ob = o_yes[mask]
        for b in range(len(BINS) - 1):
            sel = idx == b
            rel.append(dict(case=case_dir.name, lead_min=L, bin=b,
                            n=int(sel.sum()), n_obs=int(ob[sel].sum()),
                            p_sum=float(prob[mask][sel].sum())))
        obs_fracs.append(float((np.nan_to_num(o_raw) >= THRESH)[mask].mean()))
        fc_fracs.append(float(f_yes[mask].mean()))
        day[f"obs_storm_frac_{L}"] = obs_fracs[-1]
        day[f"fcst_ge50_frac_{L}"] = fc_fracs[-1]
    day["quiet"] = bool(obs_fracs) and max(obs_fracs) < QUIET_FRAC
    day["fcst_any_storms"] = bool(fc_fracs) and max(fc_fracs) > 0
    return cont, rel, day


def metrics(g):
    h, m, f = g.hits.sum(), g.misses.sum(), g.false_alarms.sum()
    return pd.Series(dict(hits=h, misses=m, false_alarms=f,
                          POD=h / max(h + m, 1), FAR=f / max(h + f, 1),
                          CSI=h / max(h + m + f, 1),
                          bias=(h + f) / max(h + m, 1)))


def main():
    root = Path(sys.argv[1])
    cases = sorted(p.parent for p in root.glob("*/forecast.zarr"))
    C, R, D = [], [], []
    for c in cases:
        try:
            cont, rel, day = score_case(c)
            C += cont; R += rel; D.append(day)
            print(f"{c.name}: scored")
        except Exception as e:
            print(f"{c.name}: skipped ({e})")
    C, R, D = pd.DataFrame(C), pd.DataFrame(R), pd.DataFrame(D)

    cont = C.groupby(["method", "lead_min"]).apply(metrics).reset_index()
    cont.to_csv(root / "season_contingency.csv", index=False)
    rel = R.groupby(["lead_min", "bin"])[["n", "n_obs", "p_sum"]].sum().reset_index()
    rel["fcst_prob"] = rel.p_sum / rel.n.clip(lower=1)
    rel["obs_freq"] = rel.n_obs / rel.n.clip(lower=1)
    rel.to_csv(root / "season_reliability.csv", index=False)
    D.to_csv(root / "season_days.csv", index=False)

    print(f"\n{len(D)} days scored; {int(D.quiet.sum())} quiet days "
          f"(observed storms < {QUIET_FRAC:.1%} of domain)")
    q = D[D.quiet]
    if len(q):
        print(f"Quiet days where StormScope still forecast >=50% storm chance somewhere: "
              f"{int(q.fcst_any_storms.sum())} of {len(q)}")
    print("\nStorm chance >=50% vs observed thunderstorms (21 km neighborhood):")
    print(cont.round(3).to_string(index=False))
    print("\nReliability (forecast probability -> observed frequency):")
    piv = rel[rel.lead_min.isin([60, 120, 180])].pivot(index="bin", columns="lead_min",
                                                       values=["fcst_prob", "obs_freq"])
    print(piv.round(2).to_string())

    try:
        import matplotlib
        matplotlib.use("Agg")
        import matplotlib.pyplot as plt
        fig, ax = plt.subplots(figsize=(5, 5))
        ax.plot([0, 1], [0, 1], "k--", lw=1, label="perfect")
        for L in (60, 120, 180):
            r = rel[(rel.lead_min == L) & (rel.n > 100)]
            ax.plot(r.fcst_prob, r.obs_freq, "o-", label=f"{L // 60} h")
        ax.set_xlabel("Forecast storm chance")
        ax.set_ylabel("Observed frequency")
        ax.set_title(f"StormScope reliability, {len(D)} days, >=35 dBZ")
        ax.legend()
        fig.savefig(root / "season_reliability.png", dpi=120, bbox_inches="tight")
    except Exception as e:
        print(f"plot skipped: {e}")


if __name__ == "__main__":
    main()
