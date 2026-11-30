"""
Export hindcast forecasts to web-ready files for the StormScope Tucson viewer.

For every case folder under an experiment (default: outputs/hindcast_final_p250_m6):
  - regrids each 10-min step to a regular lat/lon grid over REGION
  - writes transparent PNG overlays: storm / rain / strong-core / lightning
    probabilities, one ensemble member, and observed MRMS reflectivity
  - writes the forecast satellite image (clean IR) and, if export_inputs.py has run,
    the observed inputs: the hour before the start, every ABI channel at the start,
    and observed IR during the forecast
  - writes web/data/<case>.json with point timelines and verification scores
  - writes web/data/cases.json (index built from cases.yaml)

    uv run python export_web.py                       # default experiment
    uv run python export_web.py outputs/hindcast_xyz  # another experiment
    cd web && uv run python -m http.server 8000       # then open http://<host>:8000
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402
import xarray as xr  # noqa: E402
import yaml  # noqa: E402
from matplotlib.colors import ListedColormap, BoundaryNorm  # noqa: E402
from scipy.ndimage import gaussian_filter, maximum_filter  # noqa: E402
from scipy.spatial import cKDTree  # noqa: E402

REGION = (29.5, 35.5, -114.5, -107.5)       # S, N, W, E
RES = 0.025                                 # output grid, degrees (~2.5 km)
NBHD = 7                                    # ~21 km box (~10 km radius) neighborhood
GLM_THRESH = 1.0                            # lightning threshold in model glm_density units
                                            # (tune after checking the printed exceedance %)
MST = np.timedelta64(-7, "h")

CITIES = {
    "Tucson": (32.22, -110.97), "Oro Valley": (32.39, -110.97),
    "Marana": (32.44, -111.22), "Vail": (32.05, -110.71),
    "Sierra Vista": (31.55, -110.30), "Nogales": (31.34, -110.93),
    "Douglas": (31.34, -109.55), "Benson": (31.97, -110.29),
    "Willcox": (32.25, -109.83), "Safford": (32.83, -109.71),
    "Casa Grande": (32.88, -111.76), "Sells": (31.91, -111.88),
    "Ajo": (32.37, -112.86), "Phoenix": (33.45, -112.07),
}

def load_locations(path="locations.yaml"):
    """Places for timelines/timing tables; edit locations.yaml to add burn scars, washes, venues."""
    try:
        locs = yaml.safe_load(open(path))["locations"]
        return {l["name"]: (float(l["lat"]), float(l["lon"])) for l in locs}
    except FileNotFoundError:
        return CITIES


NEW_RADIUS_PTS = 21   # ~63 km box (~30 km radius): "new" = no >=35 dBZ this close at start


def new_storm_mask(obs0):
    """True where no storm (>=35 dBZ) was observed within ~30 km at the start time."""
    return ~maximum_filter(np.nan_to_num(obs0) >= 35, size=NEW_RADIUS_PTS)


# probability colors (match the viewer legend): transparent below 10%
PROB_COLORS = ["#17344D", "#1F5784", "#2E7BBE", "#5FA9E6", "#A9D6F7", "#F2A65A"]
PROB_BOUNDS = [0.1, 0.2, 0.35, 0.5, 0.7, 0.9, 1.01]
# NWS-style reflectivity colors from 15 dBZ
REFL_COLORS = ["#04E9E7", "#019FF4", "#0300F4", "#02FD02", "#01C501", "#008E00",
               "#FDF802", "#E5BC00", "#FD9500", "#FD0000", "#D40000", "#BC0000",
               "#F800FD", "#9854C6"]
REFL_BOUNDS = list(range(15, 85, 5))


def target_grid():
    s, n, w, e = REGION
    lats = np.arange(s, n + RES / 2, RES)
    lons = np.arange(w, e + RES / 2, RES)
    return lats, lons


def build_regridder(src_lat, src_lon, lats, lons):
    src_lon = np.where(src_lon > 180, src_lon - 360, src_lon)
    c = np.cos(np.deg2rad(32.5))
    tree = cKDTree(np.c_[src_lat.ravel(), src_lon.ravel() * c])
    LON, LAT = np.meshgrid(lons, lats)
    dist, idx = tree.query(np.c_[LAT.ravel(), LON.ravel() * c])
    inside = (dist < 0.06).reshape(LAT.shape)
    idx = idx.reshape(LAT.shape)

    def regrid(field):
        out = field.ravel()[idx].astype(np.float32)
        out[~inside] = np.nan
        return out
    return regrid, idx


def save_png(arr, path, colors, bounds):
    cmap = ListedColormap(colors)
    cmap.set_under((0, 0, 0, 0))
    cmap.set_bad((0, 0, 0, 0))
    norm = BoundaryNorm(bounds, cmap.N)
    rgba = cmap(norm(np.ma.masked_invalid(arr)))
    rgba[np.isnan(arr) | (arr < bounds[0]), 3] = 0
    rgba[rgba[..., 3] > 0, 3] = 0.85
    plt.imsave(path, rgba, origin="lower")


# GOES clean-IR (band 13) enhancement: warm ground gray, cold cloud tops white then colored
IR_STOPS = [(320, "#1A1F24"), (290, "#5B636B"), (260, "#B9C0C6"), (240, "#F4F6F8"),
            (230, "#8FD3FF"), (220, "#2E7BBE"), (210, "#02FD02"), (200, "#FDF802"),
            (190, "#FD0000"), (180, "#F800FD")]
IR_LEGEND = [c for _, c in IR_STOPS]


def ir_rgba(arr):
    """Brightness temperature (K) -> RGBA using IR_STOPS (transparent where missing)."""
    from matplotlib.colors import to_rgb
    ks = np.array([k for k, _ in IR_STOPS][::-1], float)
    cs = np.array([to_rgb(c) for _, c in IR_STOPS][::-1])
    a = np.clip(np.nan_to_num(arr, nan=ks[-1]), ks[0], ks[-1])
    rgba = np.zeros(arr.shape + (4,), np.float32)
    for ch in range(3):
        rgba[..., ch] = np.interp(a, ks, cs[:, ch])
    rgba[..., 3] = np.where(np.isfinite(arr), 0.88, 0)
    return rgba


def save_ir_png(arr, path):
    if np.isfinite(arr).any() and np.nanmedian(arr) < 100:   # not Kelvin: stretch to look like IR
        lo, hi = np.nanpercentile(arr, [2, 98])
        arr = 320 - (arr - lo) / max(hi - lo, 1e-6) * 130
    plt.imsave(path, ir_rgba(arr), origin="lower")


def save_gray_png(arr, path, invert):
    lo, hi = (np.nanpercentile(arr, [2, 98]) if np.isfinite(arr).any() else (0, 1))
    g = np.clip((arr - lo) / max(hi - lo, 1e-6), 0, 1)
    g = 1 - g if invert else g
    rgba = np.dstack([g, g, g, np.where(np.isfinite(arr), 1.0, 0)]).astype(np.float32)
    plt.imsave(path, np.nan_to_num(rgba), origin="lower")


def save_radar_glm_png(refc, glm, path, glm_thresh):
    """Observed radar with lightning (GLM) marked as bright yellow points on top."""
    cmap = ListedColormap(REFL_COLORS)
    norm = BoundaryNorm(REFL_BOUNDS, cmap.N)
    rgba = cmap(norm(np.ma.masked_invalid(refc)))
    rgba[np.isnan(refc) | (refc < REFL_BOUNDS[0]), 3] = 0
    rgba[rgba[..., 3] > 0, 3] = 0.85
    if np.isfinite(glm).any():
        lit = maximum_filter(np.nan_to_num(glm, nan=-1e9) > glm_thresh, size=3)
        rgba[lit] = (1.0, 0.95, 0.35, 1.0)
    plt.imsave(path, rgba, origin="lower")


# ABI band descriptions for the "what goes in" gallery
ABI_LABELS = {
    1: "Blue visible", 2: "Red visible", 3: "Vegetation (near-IR)", 4: "Cirrus",
    5: "Snow/ice", 6: "Cloud particle size", 7: "Shortwave IR", 8: "Upper-level water vapor",
    9: "Mid-level water vapor", 10: "Lower-level water vapor", 11: "Cloud-top phase",
    12: "Ozone", 13: "Clean longwave IR", 14: "Longwave IR", 15: "Dirty longwave IR",
    16: "CO2 longwave IR",
}


def abi_band(name):
    digits = "".join(ch for ch in name if ch.isdigit())
    return int(digits) if digits else None


def export_inputs(name, ds, leads, t0, regrid, img, products):
    """Observed inputs (hour before start, start-time channels, observed IR) if export_inputs.py ran."""
    p = Path("outputs/inputs") / name / "inputs.zarr"
    if not p.exists():
        return None
    inp = xr.open_zarr(p).load()
    if inp.lat.shape != ds.lat.shape:
        print(f"    inputs grid mismatch for {name}; skipped")
        return None
    valid = ds.valid_mask.values.astype(bool)
    rg = lambda f: regrid(np.where(valid, f, np.nan))
    hist = [int(v) for v in inp.hist.values]
    sat, radar = [], []
    for k, m in enumerate(hist):
        fn = f"in_sat_{k:02d}.png"
        save_ir_png(rg(inp.ir_hist.values[k]), img / fn); sat.append(f"data/img/{name}/{fn}")
        fn = f"in_radar_{k:02d}.png"
        save_radar_glm_png(rg(inp.refc_hist.values[k]), rg(inp.glm_hist.values[k]), img / fn, GLM_THRESH)
        radar.append(f"data/img/{name}/{fn}")
    products["obs_sat"] = []
    for s, L in enumerate(leads):
        f = inp.ir_obs.values[s]
        if np.isfinite(f).any():
            fn = f"obs_sat_{L:03d}.png"
            save_ir_png(rg(f), img / fn); products["obs_sat"].append(f"data/img/{name}/{fn}")
        else:
            products["obs_sat"].append(products["obs_sat"][-1] if products["obs_sat"] else None)
    channels = []
    for c, ch in enumerate([str(v) for v in inp.chan.values]):
        b = abi_band(ch)
        fn = f"chan_{ch}.png"
        save_gray_png(rg(inp.chans0.values[c]), img / fn, invert=(b is None or b >= 7))
        channels.append({"id": ch, "band": b, "label": ABI_LABELS.get(b, ch),
                         "src": f"data/img/{name}/{fn}"})
    glm_hits = float(np.nanmean(inp.glm_hist.values > GLM_THRESH)) if np.isfinite(inp.glm_hist.values).any() else 0
    print(f"    inputs: {len(hist)} frames before start, {len(channels)} channels; "
          f"observed GLM above threshold at {100*glm_hits:.2f}% of points")
    return {
        "leads": hist,
        "valid_mst": [mst_label(t0 + np.timedelta64(m, "m")) for m in hist],
        "sat": sat, "radar": radar, "channels": channels,
        "satellite": inp.attrs.get("satellite", ""),
        "model_history_min": json.loads(inp.attrs.get("model_history_min", "[]")),
        "context": json.loads(inp.attrs.get("context_ring", "[]")),
    }


# ---- Outlook products and confidence outlines -------------------------------------
# Confidence tiers come from the fair tests (season_scores.py: one run every afternoon,
# Jul 1-Sep 15, 2025 and 2026, 153 days). Thresholds were set from 2026 and checked on
# 2025; verified frequencies below are both seasons pooled over each lead window.
# "Storms likely" = the smallest member fraction whose areas verified (storm >=35 dBZ
# within ~10 km) at least 60% of the time; "Storms possible" = at least 30%.
#   observed frequency for 2/6, 3/6, 4/6, 5/6, 6/6 members (both seasons):
#   <=1 h: .38 .52 .67 .79 .92   1-2 h: .35 .46 .57 .66 .75   2-3 h: .28 .36 .44 .51 .63
#   (2025 alone, 2-3 h, 6/6 members: .54 -- the one tier that fell short)
CONF_TIERS = [  # (up to lead minutes, likely threshold, possible threshold, likely verified, possible verified)
    (60, 4 / 6, 2 / 6, 0.67, 0.38),
    (120, 5 / 6, 2 / 6, 0.66, 0.35),
    (180, 6 / 6, 3 / 6, 0.63, 0.36),
]
ARRIVE = [(30, "#F2542D"), (60, "#F2A65A"), (120, "#E8D36A"), (180, "#7FB6D9")]   # minutes, color
OBS_FOOT = "#D9E2E8"


def tiers_for(L):
    for upto, likely, possible, *_ in CONF_TIERS:
        if L <= upto:
            return likely, possible
    return CONF_TIERS[-1][1], CONF_TIERS[-1][2]


def outline(mask, lats, lons, min_pts=8):
    """Smoothed outline(s) of a boolean mask on the lat/lon grid as GeoJSON LineStrings."""
    if not mask.any():
        return []
    sm = gaussian_filter(mask.astype(np.float32), 1.0)
    fig = plt.figure()
    cs = plt.contour(lons, lats, sm, levels=[0.5])
    segs = cs.allsegs[0]
    plt.close(fig)
    lines = []
    for seg in segs:
        if len(seg) >= min_pts:
            lines.append([[round(float(x), 3), round(float(y), 3)] for x, y in seg[::2]] +
                         [[round(float(seg[-1][0]), 3), round(float(seg[-1][1]), 3)]])
    return lines


def conf_fc(likely, possible, lats, lons):
    feats = []
    for tier, m in (("possible", possible), ("likely", likely)):
        for line in outline(m, lats, lons):
            feats.append({"type": "Feature", "properties": {"tier": tier},
                          "geometry": {"type": "LineString", "coordinates": line}})
    return {"type": "FeatureCollection", "features": feats}


def save_arrival_png(first_min, path):
    rgba = np.zeros(first_min.shape + (4,), np.float32)
    lo = 0
    for upto, color in ARRIVE:
        from matplotlib.colors import to_rgb
        sel = (first_min > lo) & (first_min <= upto)
        rgba[sel, :3] = to_rgb(color)
        rgba[sel, 3] = 0.8
        lo = upto
    plt.imsave(path, rgba, origin="lower")


def save_footprint_png(mask, path):
    from matplotlib.colors import to_rgb
    rgba = np.zeros(mask.shape + (4,), np.float32)
    rgba[mask, :3] = to_rgb(OBS_FOOT)
    rgba[mask, 3] = 0.6
    plt.imsave(path, rgba, origin="lower")


# ---- Overlay viewer: forecast contours drawn on top of the observations ----------
OVERLAY_LEVELS = {
    "storm": [0.3, 0.5, 0.7], "new": [0.3, 0.5, 0.7], "rain": [0.3, 0.5, 0.7],
    "strong": [0.3, 0.5, 0.7], "lightning": [0.3, 0.5, 0.7],
    "member": [35, 50],            # dBZ
    "sat": [235, 215],             # K, colder = higher cloud tops (contour encloses colder)
    "max1": [0.3, 0.5, 0.7], "max3": [0.3, 0.5, 0.7],
    "arrive": [60, 180],           # minutes: storms by 1 h, by 3 h
}


def contour_fc(field, levels, lats, lons, below=False):
    """Smoothed contour lines of a gridded field as a GeoJSON FeatureCollection."""
    f = np.array(field, dtype=np.float32)
    if below:                                   # enclose values below the level (cold IR, early arrival)
        f = -np.where(np.isfinite(f), f, 1e6)
        levels = [-v for v in levels]
    f = gaussian_filter(np.nan_to_num(f, nan=np.nanmin(f) if np.isfinite(f).any() else 0), 1.0)
    feats = []
    fig = plt.figure()
    try:
        for lv, orig in zip(levels, OVERLAY_LEVELS_ORDER(levels, below)):
            if not (np.nanmin(f) < lv < np.nanmax(f)):
                continue
            cs = plt.contour(lons, lats, f, levels=[lv])
            for seg in cs.allsegs[0]:
                if len(seg) >= 8:
                    coords = [[round(float(x), 3), round(float(y), 3)] for x, y in seg[::2]]
                    coords.append([round(float(seg[-1][0]), 3), round(float(seg[-1][1]), 3)])
                    feats.append({"type": "Feature", "properties": {"level": orig},
                                  "geometry": {"type": "LineString", "coordinates": coords}})
            plt.clf()
    finally:
        plt.close(fig)
    return {"type": "FeatureCollection", "features": feats}


def OVERLAY_LEVELS_ORDER(levels, below):
    return [-v for v in levels] if below else list(levels)


def first_arrival(stack, leads, thresh=0.5 - 1e-6):
    """Minutes until the field first reaches thresh (inf where never)."""
    hit = np.nan_to_num(stack, nan=0) >= thresh
    out = np.full(stack.shape[1:], np.inf, np.float32)
    for s in range(len(leads) - 1, -1, -1):
        out[hit[s]] = leads[s]
    return out


def export_outlook(name, img, leads, storm_grids, obs_grids, lats, lons, products, out):
    P = np.stack(storm_grids)                     # lead, lat, lon (storm chance)
    O = np.stack(obs_grids) > 0.5                 # observed storm within ~10 km
    L = np.array(leads)
    h1 = L <= 60
    save = lambda key, fn: products.setdefault(key, [f"data/img/{name}/{fn}"] * len(leads))
    save_arrival_png(first_arrival(P, leads), img / "arrive.png"); save("arrive", "arrive.png")
    save_arrival_png(first_arrival(O.astype(np.float32), leads), img / "obs_arrive.png"); save("obs_arrive", "obs_arrive.png")
    with np.errstate(all="ignore"):
        save_png(np.nanmax(P[h1], axis=0), img / "max1.png", PROB_COLORS, PROB_BOUNDS); save("max1", "max1.png")
        save_png(np.nanmax(P, axis=0), img / "max3.png", PROB_COLORS, PROB_BOUNDS); save("max3", "max3.png")
    save_footprint_png(O[h1].any(axis=0), img / "obs_max1.png"); save("obs_max1", "obs_max1.png")
    save_footprint_png(O.any(axis=0), img / "obs_max3.png"); save("obs_max3", "obs_max3.png")

    conf = {"leads": {}, "h1": None, "h3": None}
    lk_all = np.zeros(P.shape[1:], bool); ps_all = np.zeros(P.shape[1:], bool)
    lk_h1 = np.zeros(P.shape[1:], bool); ps_h1 = np.zeros(P.shape[1:], bool)
    for s, lead in enumerate(leads):
        tl, tp = tiers_for(lead)
        p = np.nan_to_num(P[s], nan=0)
        lk, ps = p >= tl - 1e-3, p >= tp - 1e-3
        conf["leads"][str(lead)] = conf_fc(lk, ps, lats, lons)
        lk_all |= lk; ps_all |= ps
        if lead <= 60:
            lk_h1 |= lk; ps_h1 |= ps
    conf["h1"] = conf_fc(lk_h1, ps_h1, lats, lons)
    conf["h3"] = conf_fc(lk_all, ps_all, lats, lons)
    (out / f"{name}_conf.json").write_text(json.dumps(conf, separators=(",", ":")))
    return f"data/{name}_conf.json"


def nbhd_prob(members, thresh):
    hits = members >= thresh
    return np.stack([maximum_filter(h, size=NBHD) for h in hits]).mean(axis=0)


def mst_label(t):
    t = pd.Timestamp(t + MST)
    return t.strftime("%-I:%M %p").lower()


def export_case(case_dir: Path, meta: dict, out: Path):
    name = case_dir.name
    ds = xr.open_zarr(case_dir / "forecast.zarr").load()
    t0 = np.datetime64(ds.attrs["init_time"])
    leads = [int(v) for v in ds.lead.values]
    lats, lons = target_grid()
    regrid, _ = build_regridder(ds.lat.values, ds.lon.values, lats, lons)
    valid = ds.valid_mask.values.astype(bool)

    img = out / "img" / name
    img.mkdir(parents=True, exist_ok=True)

    refc = ds.refc.values.astype(np.float32)          # member, lead, y, x
    glm = ds.glm_density.values.astype(np.float32)
    obs = ds.obs_refc.values
    newmask = new_storm_mask(ds.obs_refc_init.values)
    cities = load_locations()

    # city -> nearest target-grid index
    city_ix = {c: (int(np.abs(lats - la).argmin()), int(np.abs(lons - lo).argmin()))
               for c, (la, lo) in cities.items()}
    points = {c: {"storm": [], "rain": [], "lightning": [], "obs_storm": []} for c in cities}
    products = {k: [] for k in ["storm", "new", "rain", "strong", "lightning", "member", "obs", "sat"]}
    ir_fc = ds.abi13c.values.astype(np.float32) if "abi13c" in ds else None
    glm_frac = []
    storm_grids = []
    obs_grids = []
    overlay = {k: {} for k in ("storm", "new", "rain", "strong", "lightning", "member", "sat")}

    for s, L in enumerate(leads):
        fields = {
            "storm": nbhd_prob(refc[:, s], 35),
            "new": nbhd_prob(refc[:, s], 35) * newmask,
            "rain": nbhd_prob(refc[:, s], 20),
            "strong": nbhd_prob(refc[:, s], 45),
            "lightning": nbhd_prob(glm[:, s], GLM_THRESH),
        }
        glm_frac.append(float((glm[:, s] >= GLM_THRESH)[:, valid].mean()))
        for k, f in fields.items():
            g = regrid(np.where(valid, f, np.nan))
            fn = f"{k}_{L:03d}.png"
            save_png(g, img / fn, PROB_COLORS, PROB_BOUNDS)
            products[k].append(f"data/img/{name}/{fn}")
            overlay[k][str(L)] = contour_fc(g, OVERLAY_LEVELS[k], lats, lons)
            if k == "storm":
                storm_grids.append(g)
            if k in ("storm", "rain", "lightning"):
                for c, (i, j) in city_ix.items():
                    v = g[i, j]
                    points[c][k].append(None if np.isnan(v) else round(float(v), 3))
        for k, f in [("member", refc[0, s]), ("obs", obs[s])]:
            g = regrid(np.where(valid, f, np.nan))
            fn = f"{k}_{L:03d}.png"
            save_png(g, img / fn, REFL_COLORS, REFL_BOUNDS)
            products[k].append(f"data/img/{name}/{fn}")
            if k == "member":
                overlay["member"][str(L)] = contour_fc(g, OVERLAY_LEVELS["member"], lats, lons)
        if ir_fc is not None:
            fn = f"sat_{L:03d}.png"
            g_ir = regrid(np.where(valid, ir_fc[0, s], np.nan))
            overlay["sat"][str(L)] = contour_fc(g_ir, OVERLAY_LEVELS["sat"], lats, lons, below=True)
            save_ir_png(g_ir, img / fn)
            products["sat"].append(f"data/img/{name}/{fn}")
        obs_n = regrid(np.where(valid, maximum_filter(np.nan_to_num(obs[s]) >= 35, size=NBHD), np.nan))
        obs_grids.append(np.nan_to_num(obs_n, nan=0))
        for c, (i, j) in city_ix.items():
            v = obs_n[i, j]
            points[c]["obs_storm"].append(None if np.isnan(v) else int(v > 0.5))

    sc = pd.read_csv(case_dir / "scores.csv")
    def series(T, col):
        d = sc[(sc.thresh_dbz == T) & (sc.nbhd_km == 33)].set_index("lead_min")
        return [None if pd.isna(d[col].get(L)) else round(float(d[col].get(L)), 3) for L in leads]

    data = {
        "name": name, "init_utc": str(t0)[:16], "note": meta.get("note", ""),
        "members": int(refc.shape[0]),
        "leads": leads,
        "valid_mst": [mst_label(t0 + np.timedelta64(L, "m")) for L in leads],
        "bounds": [[REGION[2], REGION[1]], [REGION[3], REGION[1]],
                   [REGION[3], REGION[0]], [REGION[2], REGION[0]]],
        "products": products,
        "points": points,
        "cities": {c: [lo, la] for c, (la, lo) in cities.items()},
        "scores": {
            "fss35": series(35, "fss_stormscope"), "pers35": series(35, "fss_persistence"),
            "fss20": series(20, "fss_stormscope"), "pers20": series(20, "fss_persistence"),
            "bias35": series(35, "freq_bias"), "bias20": series(20, "freq_bias"),
        },
    }
    data["conf"] = export_outlook(name, img, leads, storm_grids, obs_grids, lats, lons, products, out)
    # summary-map contours for the overlay viewer
    P = np.stack(storm_grids)
    with np.errstate(all="ignore"):
        h1 = np.array(leads) <= 60
        overlay["max1"] = {"all": contour_fc(np.nanmax(P[h1], axis=0), OVERLAY_LEVELS["max1"], lats, lons)}
        overlay["max3"] = {"all": contour_fc(np.nanmax(P, axis=0), OVERLAY_LEVELS["max3"], lats, lons)}
    arr = first_arrival(P, leads)
    overlay["arrive"] = {"all": contour_fc(np.where(np.isfinite(arr), arr, 999), OVERLAY_LEVELS["arrive"], lats, lons, below=True)}
    if ir_fc is None:
        del overlay["sat"]
    data["overlay"] = {}
    for k, v in overlay.items():
        fn = f"{name}_ov_{k}.json"
        (out / fn).write_text(json.dumps(v, separators=(",", ":")))
        data["overlay"][k] = {"src": f"data/{fn}", "levels": OVERLAY_LEVELS[k]}
    data["conf_tiers"] = [{"upto": u, "likely_members": round(l * 6), "possible_members": round(p * 6),
                           "likely_verified": lv, "possible_verified": pv} for u, l, p, lv, pv in CONF_TIERS]
    data["inputs"] = export_inputs(name, ds, leads, t0, regrid, img, products)
    if not products["sat"]:
        del products["sat"]
    # NWS warnings/advisories + local storm reports (IEM archive) and verification
    try:
        import nws_events
        from datetime import datetime as _dt, timezone as _tz
        t_init = _dt.fromisoformat(str(t0)[:19]).replace(tzinfo=_tz.utc)
        ev = nws_events.case_events(name, t_init, leads[-1] / 60, REGION,
                                    np.stack(storm_grids), leads, lats, lons)
        (out / f"{name}_nws.json").write_text(json.dumps(ev))
        data["nws"] = f"data/{name}_nws.json"
        v = ev["verify"]["summary"]
        print(f"    NWS storm day: {v['warnings_day']} warnings/advisories, {v['reports_day']} reports; "
              f"in forecast window: {v['warnings_ge50']}/{v['warnings']} "
              f"warnings and {v['reports_ge50']}/{v['reports']} reports had >=50% forecast storm chance")
    except Exception as e:  # network or parsing problem: export the case without NWS layers
        print(f"    NWS events skipped: {e}")
        data["nws"] = None
    (out / f"{name}.json").write_text(json.dumps(data))
    print(f"{name}: {len(leads)} steps exported; lightning exceedance "
          f"{100*np.mean(glm_frac):.2f}% of points (GLM_THRESH={GLM_THRESH})")
    local = pd.Timestamp(t0 + MST)
    return {"name": name, "init_utc": data["init_utc"], "note": data["note"],
            "init_mst": local.strftime("%b %-d, %Y %-I:%M %p MST"),
            "start_label": local.strftime("%-I:%M %p").lower(),
            "day": meta.get("day", local.strftime("%Y-%m-%d")),
            "day_label": meta.get("day_label", local.strftime("%b %-d, %Y")),
            "day_note": meta.get("day_note", meta.get("note", ""))}


def main():
    exp = Path(sys.argv[1] if len(sys.argv) > 1 else "outputs/hindcast_final_p250_m6")
    out = Path("web/data")
    out.mkdir(parents=True, exist_ok=True)
    meta = {c["name"]: c for c in yaml.safe_load(open("cases.yaml"))["cases"]}
    if Path("cases_runs.yaml").exists():   # storm-day runs from pick_inits.py
        runs = yaml.safe_load(open("cases_runs.yaml"))["cases"]
        day_note = {}
        for c in runs:
            day_note.setdefault(c["day"], meta.get(c["name"], {}).get("note") or c.get("note", ""))
        for c in runs:
            c["day_note"] = day_note[c["day"]]
            meta[c["name"]] = c
    index = []
    for case_dir in sorted(p.parent for p in exp.glob("*/forecast.zarr")):
        index.append(export_case(case_dir, meta.get(case_dir.name, {}), out))
    (out / "cases.json").write_text(json.dumps({"experiment": exp.name, "cases": index}))
    print(f"wrote {len(index)} cases to {out}/")


if __name__ == "__main__":
    main()
