"""Monte Carlo season + playoff simulation.

A team's score in a game that hasn't happened comes from its best possible lineup by ESPN projection, each
player's projection plus error sized by how far off projections have been this season for his position
(projections beat past scores at predicting games in this league).
- player_sampler: live odds, using each remaining week's own projections. Players whose NFL game has
  kicked off are locked in their actual slot with their actual points.
- history_sampler: odds as of a past week, using the next week's projections for all remaining weeks.
Completed games are never simulated: their real results are the starting point.
"""
import time

import numpy as np

from .data import BENCH, IR, OUT_STATUSES, League
from .lineup import optimal

N_SIMS = 10_000


def _bracket(n: int) -> list:
    """First-round pairings (as seed indexes, 0-based) + number of byes."""
    return {
        4: ([(0, 3), (1, 2)], 0),
        6: ([(2, 5), (3, 4)], 2),
        8: ([(0, 7), (3, 4), (1, 6), (2, 5)], 0),
    }[n]


def simulate(lg: League, ids: list, wins0, pts0, remaining: list, sampler, rng) -> dict:
    """remaining: [(week, home_idx, away_idx)] regular-season games still to play."""
    N, T = N_SIMS, len(ids)
    wins = np.tile(wins0.astype(float), (N, 1))
    pts = np.tile(pts0.astype(float), (N, 1))
    results = {}
    for wk in sorted({g[0] for g in remaining}):
        S = sampler(wk)
        for w, h, a in remaining:
            if w != wk:
                continue
            hw = S[:, h] > S[:, a]
            wins[:, h] += hw
            wins[:, a] += ~hw
            pts[:, h] += S[:, h]
            pts[:, a] += S[:, a]
            results[(wk, h)] = hw
            results[(wk, a)] = ~hw

    # Seeding: wins, then total points (league tiebreaker)
    order = np.argsort(-(wins * 1e5 + pts), axis=1)  # (N, T) team idx by seed
    seed = np.empty_like(order)
    np.put_along_axis(seed, order, np.arange(T)[None, :].repeat(N, 0), axis=1)

    n_po = lg.playoff_teams
    pairs, byes = _bracket(n_po)
    rows = np.arange(N)
    alive = [order[:, i] for i in range(byes)]  # bye teams advance
    pw = iter(lg.playoff_weeks)
    S = sampler(next(pw))
    winners = []
    for a, b in pairs:
        ta, tb = order[:, a], order[:, b]
        winners.append(np.where(S[rows, ta] > S[rows, tb], ta, tb))
    # 6-team: seed 1 plays winner of 4v5, seed 2 plays winner of 3v6 (no reseeding)
    alive = [alive[0], winners[1], alive[1], winners[0]] if byes else winners
    finalists = alive if len(alive) == 2 else None
    for wk in pw:
        S = sampler(wk)
        nxt = []
        for i in range(0, len(alive), 2):
            ta, tb = alive[i], alive[i + 1]
            nxt.append(np.where(S[rows, ta] > S[rows, tb], ta, tb))
        if len(nxt) == 2:
            finalists = nxt
        alive = nxt
    champ = alive[0]

    made = seed < n_po
    out = {
        "playoff": made.mean(0),
        "bye": (seed < byes).mean(0) if byes else np.zeros(T),
        "champ": np.bincount(champ, minlength=T) / N,
        "final": (np.bincount(finalists[0], minlength=T) + np.bincount(finalists[1], minlength=T)) / N
        if finalists else np.zeros(T),
        "seed_dist": np.stack([(seed == s).mean(0) for s in range(T)], axis=1),  # [team, seed]
        "wins_mean": wins.mean(0),
        "wins_p10": np.percentile(wins, 10, axis=0),
        "wins_p90": np.percentile(wins, 90, axis=0),
        "pts_mean": pts.mean(0),
        # Odds conditional on winning / losing each team's next game (leverage)
        "if_win": {}, "if_loss": {},
    }
    # Playoff odds by how many of its remaining regular-season games each team wins
    out["scenarios"] = {}
    added = wins - wins0[None, :]
    for i in range(T):
        n_left = sum(1 for _, h, a in remaining if i in (h, a))
        rows = []
        for k in range(n_left, -1, -1):
            m = added[:, i] == k
            rows.append({"wins": k, "losses": n_left - k, "share": float(m.mean()),
                         "playoff": float(made[m, i].mean()) if m.any() else None})
        out["scenarios"][i] = rows
    if remaining:
        nxt_wk = min(g[0] for g in remaining)
        for i in range(T):
            r = results.get((nxt_wk, i))
            if r is not None and 0 < r.mean() < 1:
                out["if_win"][i] = float(made[r, i].mean())
                out["if_loss"][i] = float(made[~r, i].mean())
    return out


def team_week_projection(lg: League, roster: list, week: int, now_ms: float) -> tuple[float, float, list]:
    """Mean and sd of a team's score in `week` assuming the best possible lineup for open slots."""
    open_slots = dict(lg.slot_counts)
    fixed, var, lineup = 0.0, 0.0, []
    available = []
    for p in roster:
        kick = lg.pro_game_times.get((p["pro_team"], week))
        locked = kick is not None and kick <= now_ms
        if locked:
            if p["slot"] not in (BENCH, IR) and open_slots.get(p["slot"], 0) > 0:
                open_slots[p["slot"]] -= 1
                fixed += p["actual"]
                lineup.append((p["slot"], p, "locked"))
            continue
        if kick is None or p["status"] in OUT_STATUSES or p["proj"] <= 0:  # healthy IR-slot players can be activated
            continue
        available.append(p)
    for slot, p in optimal(available, {k: v for k, v in open_slots.items() if v > 0}, "proj"):
        fixed += p["proj"]
        var += (lg.proj_error_sd.get(p["pos"], 7.0) * lg.proj_sd_scale) ** 2
        lineup.append((slot, p, "proj"))
    return fixed, float(np.sqrt(var)), lineup


def player_sampler(lg: League, ids: list, rng, now_ms: float | None = None):
    now_ms = now_ms if now_ms is not None else time.time() * 1000
    params = {}
    for wk, rosters in lg.future.items():
        mu, sd = [], []
        for t in ids:
            m, s, _ = team_week_projection(lg, rosters.get(t, []), wk, now_ms)
            mu.append(m)
            sd.append(max(s, 1.0))
        params[wk] = (np.array(mu), np.array(sd))
    last = max(params)

    def sample(week):
        mu, sd = params.get(week, params[last])
        return rng.normal(mu, sd, (N_SIMS, len(ids)))
    return sample, params


def history_sampler(lg: League, ids: list, as_of: int, rng):
    """Projection-based sampler as of the end of week `as_of`, for the odds-history chart.

    Uses each team's best projected lineup for week as_of + 1 (ESPN's projections published right after
    week as_of), applied to every remaining week, since later weeks' projections weren't known yet.
    Same player-level error model as the live odds, so the whole history line is one method.
    """
    nxt = as_of + 1
    played = lg.pw[(lg.pw.week <= as_of) & lg.pw.played].drop_duplicates(["pid", "week"])
    avg = played.groupby("pid").actual.mean()
    rows = lg.pw[lg.pw.week == nxt].copy()
    # A player on bye next week has no projection; for the weeks after, count him at his average so far
    on_bye = [(pt, nxt) not in lg.pro_game_times and pt != 0 for pt in rows.pro_team]
    rows["value"] = np.where(rows.proj > 0, rows.proj, np.where(on_bye, rows.pid.map(avg).fillna(0), 0))
    rows = rows[rows.value > 0]
    mu, sd = [], []
    for t in ids:
        grp = rows[rows.team == t].to_dict("records")
        lineup = optimal(grp, lg.slot_counts, "value")
        mu.append(sum(p["value"] for _, p in lineup))
        sd.append(max(1.0, float(np.sqrt(sum((lg.proj_error_sd.get(p["pos"], 7.0) * lg.proj_sd_scale) ** 2
                                             for _, p in lineup)))))
    mu, sd = np.array(mu), np.array(sd)

    def sample(week):
        return rng.normal(mu, sd, (N_SIMS, len(ids)))
    return sample
