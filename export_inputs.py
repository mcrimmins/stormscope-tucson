"""
Fetch the observations StormScope sees, for the web viewer's "what goes in" views.

For every case folder under an experiment (default: outputs/hindcast_final_p250_m6)
this saves outputs/inputs/<case>/inputs.zarr on the same cropped 3 km grid as the
forecast, containing:

  ir_hist    GOES clean-IR (abi13c) every 10 min for the hour BEFORE the start (-60..0)
  refc_hist  MRMS composite reflectivity, same times
  glm_hist   GLM lightning density (model units), same times
  ir_obs     observed GOES clean-IR at each forecast lead (+10..+180), to compare
             with StormScope's forecast satellite image
  chans0     all GOES ABI channels the model uses, at the start time
  attrs      channel names, the model's own input history leads, and the outline
             of the full area the model sees (REGION plus padding)

Uses the CPU only (models are loaded for their grids/regridders, never run), so it
can run while the GPU is busy. Downloads are cached by earth2studio
(~/.cache/earth2studio); clear that cache when the project wraps up.

    uv run python export_inputs.py --only 2026-07-12_1910z      # test one case first
    uv run python export_inputs.py                              # all cases
    uv run python export_inputs.py --obs-step 30                # fewer satellite downloads
"""

from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

import numpy as np
import torch
import xarray as xr

import hindcast as H
from earth2studio.data import GOES, MRMS, fetch_data

HIST_MIN = list(range(-60, 1, 10))     # -60, -50, ..., 0


def to_model_grid(model, goes, t, variables, ys, xs, device):
    """Fetch GOES channels at time t and interpolate to the cropped model grid."""
    x, _ = fetch_data(goes, time=[t], variable=np.array(variables),
                      lead_time=np.array([np.timedelta64(0, "m")]), device=device)
    x = model.input_interp(x.to(torch.float32))
    return x[0, 0][:, ys, xs].float().cpu().numpy()          # [C, H, W]


def boundary_ring(lat, lon, step=8):
    lon = np.where(lon > 180, lon - 360, lon)
    top = list(zip(lon[0, ::step], lat[0, ::step]))
    right = list(zip(lon[::step, -1], lat[::step, -1]))
    bottom = list(zip(lon[-1, ::-step], lat[-1, ::-step]))
    left = list(zip(lon[::-step, 0], lat[::-step, 0]))
    ring = top + right + bottom + left
    ring.append(ring[0])
    return [[round(float(a), 3), round(float(b), 3)] for a, b in ring]


def export_case(case_dir, model, model_mrms, out_root, obs_step, device):
    name = case_dir.name
    dest = out_root / name / "inputs.zarr"
    if dest.exists():
        print(f"{name}: already done")
        return
    fc = xr.open_zarr(case_dir / "forecast.zarr")
    t0 = np.datetime64(fc.attrs["init_time"])
    leads = [int(v) for v in fc.lead.values]
    t_start = time.time()

    sat = H.goes_satellite_for(t0)
    goes = GOES(satellite=sat, scan_mode="C")
    glat, glon = GOES.grid(satellite=sat, scan_mode="C")
    model.build_input_interpolator(glat, glon)
    ys, xs = H.output_slices(model_mrms)
    chans = [str(v) for v in model.input_coords()["variable"]]
    ir = "abi13c" if "abi13c" in chans else chans[-1]

    # radar regridder (built from an MRMS fetch, as in hindcast.build_initial_state)
    mrms = MRMS()
    radar_vars = np.array([v for v in model_mrms.variables
                           if v not in set(model_mrms.glm_variables)])
    _, xc = fetch_data(mrms, time=[t0], variable=radar_vars,
                       lead_time=np.array([np.timedelta64(0, "m")]), device=device)
    model_mrms.build_input_interpolator(xc["lat"], xc["lon"])

    Hh, Ww = fc.lat.shape
    nan = lambda *s: np.full(s, np.nan, np.float32)
    ir_hist, refc_hist, glm_hist = nan(len(HIST_MIN), Hh, Ww), nan(len(HIST_MIN), Hh, Ww), nan(len(HIST_MIN), Hh, Ww)
    chans0 = nan(len(chans), Hh, Ww)
    ir_obs = nan(len(leads), Hh, Ww)

    for k, m in enumerate(HIST_MIN):
        t = t0 + np.timedelta64(m, "m")
        try:
            if m == 0:
                chans0[:] = to_model_grid(model, goes, t, chans, ys, xs, device)
                ir_hist[k] = chans0[chans.index(ir)]
            else:
                ir_hist[k] = to_model_grid(model, goes, t, [ir], ys, xs, device)[0]
        except Exception as e:
            print(f"  {name}: GOES missing at {m:+d} min ({e})")
        try:
            refc_hist[k] = H.fetch_obs_refc(mrms, model_mrms, radar_vars, t, ys, xs, device)
        except Exception as e:
            print(f"  {name}: MRMS missing at {m:+d} min ({e})")
        try:
            gc = model_mrms.input_coords().copy()
            gc["time"] = np.array([t])
            xg, _ = model_mrms.fetch_glm(gc, device=device)
            glm_hist[k] = xg[0, -1, 0][ys, xs].float().cpu().numpy()
        except Exception as e:
            print(f"  {name}: GLM missing at {m:+d} min ({e})")

    for s, L in enumerate(leads):
        if L % obs_step:
            continue
        try:
            ir_obs[s] = to_model_grid(model, goes, t0 + np.timedelta64(L, "m"), [ir], ys, xs, device)[0]
        except Exception as e:
            print(f"  {name}: GOES missing at +{L} min ({e})")

    lat_full, lon_full = H.to_np(model_mrms.latitudes), H.to_np(model_mrms.longitudes)
    hist_leads = [int(v / np.timedelta64(1, "m")) for v in model.input_coords()["lead_time"]]
    ds = xr.Dataset(
        {"ir_hist": (("hist", "y", "x"), ir_hist), "refc_hist": (("hist", "y", "x"), refc_hist),
         "glm_hist": (("hist", "y", "x"), glm_hist), "ir_obs": (("lead", "y", "x"), ir_obs),
         "chans0": (("chan", "y", "x"), chans0)},
        coords={"hist": HIST_MIN, "lead": leads, "chan": chans,
                "lat": (("y", "x"), fc.lat.values), "lon": (("y", "x"), fc.lon.values)},
        attrs={"init_time": str(t0), "satellite": sat, "ir_channel": ir,
               "model_history_min": json.dumps(hist_leads),
               "context_ring": json.dumps(boundary_ring(lat_full, lon_full))},
    )
    dest.parent.mkdir(parents=True, exist_ok=True)
    ds.to_zarr(dest, mode="w")
    finite = lambda a: f"{np.isfinite(a).mean():.0%}"
    print(f"{name}: saved in {time.time() - t_start:.0f}s · IR before {finite(ir_hist)}, "
          f"radar {finite(refc_hist)}, GLM {finite(glm_hist)} (max {np.nanmax(glm_hist) if np.isfinite(glm_hist).any() else 'n/a'}), "
          f"IR during {finite(ir_obs[[i for i, L in enumerate(leads) if L % obs_step == 0]])} · "
          f"{ir} range {np.nanmin(ir_hist):.1f}–{np.nanmax(ir_hist):.1f}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("experiment", nargs="?", default="outputs/hindcast_final_p250_m6")
    ap.add_argument("--only", default=None, help="comma-separated case names")
    ap.add_argument("--padding", type=int, default=250, help="must match the hindcast runs")
    ap.add_argument("--obs-step", type=int, default=10,
                    help="minutes between observed satellite frames during the forecast")
    args = ap.parse_args()

    H.FULL_DOMAIN = False
    device = torch.device("cpu")
    model, model_mrms = H.load_models(device, H.MODEL_NAME, False, args.padding)
    cases = sorted(p.parent for p in Path(args.experiment).glob("*/forecast.zarr"))
    if args.only:
        want = set(args.only.split(","))
        cases = [c for c in cases if c.name in want]
    out_root = Path("outputs/inputs")
    for c in cases:
        try:
            export_case(c, model, model_mrms, out_root, args.obs_step, device)
        except Exception as e:
            print(f"!!! {c.name} failed: {e}")


if __name__ == "__main__":
    main()
