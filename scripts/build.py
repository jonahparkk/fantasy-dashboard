"""Turn data/raw/ into docs/data.json for the site."""
import json
import math
import sys
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from analysis import metrics, sim  # noqa: E402
from analysis.data import load  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "docs" / "data.json"


def r(x, n=4):
    return round(float(x), n)


def main() -> None:
    lg = load()
    g = metrics.with_allplay(lg)
    ids = sorted(lg.teams)
    ix = {t: i for i, t in enumerate(ids)}
    rng = np.random.default_rng(2026)

    # Full regular-season schedule (completed + remaining) as (week, home_idx, away_idx)
    full = [(int(x.week), ix[x.team], ix[x.opp]) for x in g.itertuples() if x.team < x.opp]
    full += [(int(x.week), ix[x.home], ix[x.away]) for x in lg.schedule.itertuples()]

    def start(as_of):
        gw = g[g.week <= as_of]
        wins = gw.groupby("team").win.sum().reindex(ids).fillna(0).to_numpy()
        pts = gw.groupby("team").pts.sum().reindex(ids).fillna(0).to_numpy()
        return wins, pts, [m for m in full if m[0] > as_of]

    # Odds history: as of each completed week, using only what was known then
    history = []
    for w in range(1, lg.completed):
        wins, pts, rem = start(w)
        res = sim.simulate(lg, ids, wins, pts, rem, sim.history_sampler(lg, ids, w, rng), rng)
        history.append({"week": w, "playoff": [r(x) for x in res["playoff"]], "champ": [r(x) for x in res["champ"]]})

    # Now: player-level model with best possible lineups + locked actuals for games already started
    wins, pts, rem = start(lg.completed)
    base_sampler, params = sim.player_sampler(lg, ids, rng)
    decided = {}
    for pg in lg.playoff_games:  # playoff games already played keep their real scores
        if pg["winner"] != "UNDECIDED":
            decided.setdefault(pg["week"], {}).update({pg["home"]: pg["home_pts"], pg["away"]: pg["away_pts"]})

    def sampler(week):
        S = base_sampler(week)
        for t, p in decided.get(week, {}).items():
            S[:, ix[t]] = p
        return S
    now = sim.simulate(lg, ids, wins, pts, rem, sampler, rng)
    history.append({"week": lg.completed, "playoff": [r(x) for x in now["playoff"]], "champ": [r(x) for x in now["champ"]]})

    # This week's matchups: projected scores + win probability
    matchups = []
    cw = lg.current_week
    if cw in params:
        mu, sd = params[cw]
        games_now = [(w, h, a) for w, h, a in rem if w == cw] or [
            (pg["week"], ix[pg["home"]], ix[pg["away"]]) for pg in lg.playoff_games
            if pg["week"] == cw and pg["winner"] == "UNDECIDED"]
        for w, h, a in games_now:
            p = 0.5 * (1 + math.erf((mu[h] - mu[a]) / math.sqrt(2 * (sd[h] ** 2 + sd[a] ** 2))))
            matchups.append({"home": ids[h], "away": ids[a], "home_proj": r(mu[h], 1), "away_proj": r(mu[a], 1),
                             "home_win": r(p, 3)})

    # Current standings place (wins, then points for) and ESPN's own playoff odds, for comparison
    cur = g.groupby("team").agg(w=("win", "sum"), pf=("pts", "sum")).reindex(ids)
    place = {t: i + 1 for i, t in enumerate(sorted(ids, key=lambda t: (-cur.w[t], -cur.pf[t])))}
    espn = {t["id"]: (t.get("currentSimulationResults") or {}).get("playoffPct")
            for t in json.loads((ROOT / "data" / "raw" / "league.json").read_text())["teams"]}

    projection = []
    for t in ids:
        i = ix[t]
        projection.append({
            "team": t, "playoff": r(now["playoff"][i]), "bye": r(now["bye"][i]), "final": r(now["final"][i]),
            "champ": r(now["champ"][i]), "wins_mean": r(now["wins_mean"][i], 2),
            "wins_p10": r(now["wins_p10"][i], 1), "wins_p90": r(now["wins_p90"][i], 1),
            "seed_dist": [r(x) for x in now["seed_dist"][i]],
            "if_win": r(now["if_win"][i]) if i in now["if_win"] else None,
            "if_loss": r(now["if_loss"][i]) if i in now["if_loss"] else None,
            "place": place[t],
            "espn_playoff": r(espn[t]) if espn.get(t) is not None else None,
            "scenarios": [{**s, "share": r(s["share"]), "playoff": r(s["playoff"]) if s["playoff"] is not None else None}
                          for s in now["scenarios"][i]],
        })

    standings = g.groupby("team").agg(wins=("win", "sum"), games=("win", "count"), pf=("pts", "sum"), pa=("opp_pts", "sum"))
    teams = [{**lg.teams[t], "wins": r(standings.wins[t], 1), "losses": r(standings.games[t] - standings.wins[t], 1),
              "pf": r(standings.pf[t], 2), "pa": r(standings.pa[t], 2)} for t in ids]

    out = {
        "updated": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "league": lg.name, "season": lg.season,
        "current_week": cw, "completed_week": lg.completed,
        "regular_season_weeks": lg.reg_weeks, "playoff_teams": lg.playoff_teams, "playoff_weeks": lg.playoff_weeks,
        "team_ids": ids,
        "teams": teams,
        "games": [{"week": int(x.week), "team": int(x.team), "opp": int(x.opp), "pts": r(x.pts, 2),
                   "opp_pts": r(x.opp_pts, 2), "win": r(x.win, 1), "allplay": r(x.allplay, 3)} for x in g.itertuples()],
        "odds_history": history,
        "projection": projection,
        "matchups": matchups,
        "power": metrics.power_rankings(lg, g),
        "luck": metrics.luck(lg, g),
        "sos": metrics.sos(lg, g),
        "injuries": metrics.injuries(lg, g),
        "efficiency": metrics.efficiency(lg, g),
        "consistency": metrics.consistency(g),
        "heatmap": metrics.weekly_heatmap(g),
        "draft": metrics.draft_value(lg),
        "acquisitions": metrics.acquisitions(lg),
        "model": {"sims": sim.N_SIMS, "proj_sd_scale": r(lg.proj_sd_scale, 3), "playoffs_started": bool(lg.playoff_games), "proj_error_sd": {k: r(v, 2) for k, v in lg.proj_error_sd.items()},
                  "power_weights": metrics.POWER_WEIGHTS, "luck_weights": metrics.LUCK_WEIGHTS, "form_cap": r(float(g.pts.mean() + metrics.FORM_CAP_SD * g.pts.std()), 0), "close_game": metrics.CLOSE_GAME},
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    if OUT.exists():  # skip rewriting when only the timestamp would change (avoids no-op commits)
        try:
            old = json.loads(OUT.read_text())
            if {**old, "updated": None} == json.loads(json.dumps({**out, "updated": None})):
                print("no changes")
                return
        except (json.JSONDecodeError, KeyError):
            pass
    OUT.write_text(json.dumps(out, separators=(",", ":")))
    print(f"wrote {OUT.relative_to(ROOT)} ({OUT.stat().st_size // 1024} KB)")


if __name__ == "__main__":
    main()
