"""Monte Carlo season + playoff simulation.

Two ways to draw a team's score for a game that hasn't happened:
- team_sampler: from the team's scores so far (used to rebuild odds as of past weeks, when later
  projections would leak information). Means are pulled toward the league average early in the season.
- player_sampler: from the best possible lineup on the current roster, each player's ESPN projection plus
  error sized by how far off projections have been this season for that position. Players whose NFL game
  has already kicked off are locked in their actual slot with their actual points.
Completed games are never simulated: their real results are the starting point.
"""
import time

import numpy as np

from .data import BENCH, IR, OUT_STATUSES, League
from .lineup import optimal

N_SIMS = 10_000
SHRINK_GAMES = 3  # prior worth this many games at the league average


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


def team_sampler(lg: League, ids: list, as_of: int, rng):
    """Score sampler using only games through week `as_of`."""
    g = lg.games[lg.games.week <= as_of]
    league_mean = g.pts.mean()
    by = g.groupby("team").pts
    n = by.count().reindex(ids).fillna(0).to_numpy()
    avg = by.mean().reindex(ids).fillna(league_mean).to_numpy()
    resid = g.pts - g.groupby("team").pts.transform("mean")
    sd = resid.std() * np.sqrt(len(g) / max(len(g) - len(ids), 1)) if as_of >= 3 else g.pts.std()
    sd = max(float(sd), 15.0)
    mean = (n * avg + SHRINK_GAMES * league_mean) / (n + SHRINK_GAMES)
    # Uncertainty about each team's true mean, drawn once per simulated season
    true_mean = rng.normal(mean, sd / np.sqrt(n + SHRINK_GAMES), (N_SIMS, len(ids)))

    def sample(week):
        return true_mean + rng.normal(0, sd, (N_SIMS, len(ids)))
    return sample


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
