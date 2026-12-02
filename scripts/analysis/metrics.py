"""Power rankings, luck, strength of schedule, injuries, efficiency, and the bonus analyses."""
import math

import numpy as np
import pandas as pd

from .data import BENCH, IR, League
from .lineup import optimal, total

CLOSE_GAME = 5.0
POWER_WEIGHTS = {"form": 0.35, "allplay": 0.25, "record": 0.25, "outlook": 0.15}
FORM_HALF_LIFE = 3.0  # a game this many weeks old counts half as much as last week's
LUCK_WEIGHTS = {"record_luck": 0.6, "opp_luck": 0.2, "short_luck": 0.2}
FORM_CAP_SD = 2.0  # single weeks above league average + this many SDs are capped for recent form


def _z(s: pd.Series) -> pd.Series:
    sd = s.std(ddof=0)
    return (s - s.mean()) / sd if sd > 0 else s * 0


def with_allplay(lg: League) -> pd.DataFrame:
    """Add all-play win share (fraction of the league you outscored that week) and opponent luck."""
    g = lg.games.copy()
    T = g.team.nunique()
    g["allplay"] = g.groupby("week").pts.rank(method="average").sub(1).div(T - 1)
    # Opponent luck: how far below their usual the opponent scored (positive = lucky for you).
    # "Usual" = the opponent's average in their other games, so the game itself doesn't count.
    s, n = g.groupby("team").pts.transform("sum"), g.groupby("team").pts.transform("count")
    excl = ((s - g.pts) / (n - 1)).where(n > 1)  # undefined after a single game
    opp_usual = g[["week", "team"]].assign(usual=excl).rename(columns={"team": "opp"})
    g = g.merge(opp_usual, on=["week", "opp"])
    g["usual"] = g.usual.fillna(g.opp_pts)
    g["opp_luck"] = g.usual - g.opp_pts
    g["margin"] = g.pts - g.opp_pts
    return g.sort_values(["week", "team"]).reset_index(drop=True)


# ---------- Power rankings ----------

def outlook(lg: League, week: int) -> dict:
    """Projected points of each team's best possible lineup for `week` (ESPN projections)."""
    r = lg.pw[(lg.pw.week == week) & (lg.pw.proj > 0) & (lg.pw.slot != IR)]
    out = {}
    for t, grp in r.groupby("team"):
        out[t] = total(optimal(grp.to_dict("records"), lg.slot_counts, "proj"), "proj")
    return out


def power_rankings(lg: League, g: pd.DataFrame) -> list:
    """Power ranking after each completed week."""
    labels = {"form": "recent scoring", "allplay": "all-play record", "record": "actual record",
              "outlook": "next week's projected lineup"}
    history, prev_rank = [], None
    for w in range(1, lg.completed + 1):
        gw = g[g.week <= w]
        weight = 0.5 ** ((w - gw.week) / FORM_HALF_LIFE)
        # Cap any single week at league average + 2 SD so one monster game can't dominate recent form
        cap = gw.pts.mean() + FORM_CAP_SD * gw.pts.std() if len(gw) > 1 else gw.pts.max()
        pts = gw.pts.clip(upper=cap)
        comp = pd.DataFrame({
            "form": (pts * weight).groupby(gw.team).sum() / weight.groupby(gw.team).sum(),
            "allplay": gw.groupby("team").allplay.mean(),
            "record": gw.groupby("team").win.mean(),
        })
        ol = outlook(lg, w + 1)
        # What gets displayed: the real (uncapped) recent average
        form_raw = (gw.pts * weight).groupby(gw.team).sum() / weight.groupby(gw.team).sum()
        comp["outlook"] = pd.Series(ol).reindex(comp.index) if ol else np.nan
        comp["outlook"] = comp.outlook.fillna(comp.outlook.mean() if comp.outlook.notna().any() else 0)
        z = comp.apply(_z)
        score = sum(z[k] * v for k, v in POWER_WEIGHTS.items())
        rating = (50 + 15 * score).clip(0, 100)
        rank = rating.rank(ascending=False, method="first").astype(int)
        rows = []
        for t in comp.index:
            zt = z.loc[t]
            best, worst = zt.idxmax(), zt.idxmin()
            comp_rank = comp.rank(ascending=False, method="min").loc[t].astype(int)
            rows.append({
                "team": int(t), "rank": int(rank[t]), "rating": round(float(rating[t]), 1),
                "move": int(prev_rank[t] - rank[t]) if prev_rank is not None else 0,
                "form": round(float(form_raw[t]), 1), "form_capped": round(float(comp.form[t]), 1), "allplay": round(float(comp.allplay[t]), 3),
                "record": round(float(comp.record[t]), 3), "outlook": round(float(comp.outlook[t]), 1),
                "why": f"Strength: #{comp_rank[best]} in {labels[best]}. Weakness: #{comp_rank[worst]} in {labels[worst]}.",
            })
        history.append({"week": w, "teams": sorted(rows, key=lambda r: r["rank"])})
        prev_rank = rank
    return history


# ---------- Luck ----------

def luck(lg: League, g: pd.DataFrame) -> dict:
    # Shorthanded luck: starter points your opponent was missing (byes + injuries) vs. what the average
    # opponent was missing. Your own absences don't count here (staying healthy isn't luck; injuries have
    # their own section).
    miss = missing_by_game(lg)[["team", "week", "missing", "missing_bye"]]
    g = g.merge(miss, on=["team", "week"], how="left").merge(
        miss.rename(columns={"team": "opp", "missing": "opp_missing", "missing_bye": "opp_missing_bye"}),
        on=["opp", "week"], how="left").fillna({"missing": 0, "missing_bye": 0, "opp_missing": 0, "opp_missing_bye": 0})
    g["short_luck"] = g.opp_missing - g.opp_missing.mean()
    by = g.groupby("team")
    summary = pd.DataFrame({
        "wins": by.win.sum(),
        "xwins": by.allplay.sum(),
        "opp_luck": by.opp_luck.sum(),
        "short_luck": by.short_luck.sum(),
        "opp_missing": by.opp_missing.sum(),
        "missing": by.missing.sum(),
        "allplay_pct": by.allplay.mean(),
        "win_pct": by.win.mean(),
    })
    summary["record_luck"] = summary.wins - summary.xwins
    close = g[g.margin.abs() < CLOSE_GAME]
    summary["close_w"] = close.groupby("team").win.sum().reindex(summary.index).fillna(0)
    summary["close_l"] = (close.groupby("team").win.count() - close.groupby("team").win.sum()).reindex(summary.index).fillna(0)
    # Luck Index: record luck matters most (wins are what count); opponent off-weeks and opponents
    # being shorthanded (byes + injuries) add context
    summary["luck_index"] = sum(w * _z(summary[k]) for k, w in LUCK_WEIGHTS.items())

    cum = g.sort_values("week").assign(
        cum_opp_luck=lambda d: d.groupby("team").opp_luck.cumsum(),
        cum_record_luck=lambda d: d.groupby("team").win.cumsum() - d.groupby("team").allplay.cumsum(),
    )
    return {
        "teams": [{"team": int(t), **{k: round(float(v), 3) for k, v in r.items()}} for t, r in summary.iterrows()],
        "weekly": [{"team": int(r.team), "week": int(r.week), "opp_pts": round(r.opp_pts, 2),
                    "opp_usual": round(r.usual, 2), "opp_luck": round(r.opp_luck, 2),
                    "missing": round(r.missing, 2), "opp_missing": round(r.opp_missing, 2),
                    "opp_missing_bye": round(r.opp_missing_bye, 2), "short_luck": round(r.short_luck, 2),
                    "cum_opp_luck": round(r.cum_opp_luck, 2), "cum_record_luck": round(r.cum_record_luck, 3)}
                   for r in cum.itertuples()],
        "close_games": [{"team": int(r.team), "opp": int(r.opp), "week": int(r.week), "margin": round(r.margin, 2)}
                        for r in close.itertuples()],
    }


# ---------- Strength of schedule ----------

def sos(lg: League, g: pd.DataFrame) -> dict:
    avg = g.groupby("team").pts.mean()
    league_avg = g.pts.mean()
    past = g.assign(opp_avg=g.opp.map(avg)).groupby("team").opp_avg.mean() - league_avg
    rem = {}
    for r in lg.schedule.itertuples():
        rem.setdefault(r.home, []).append(avg[r.away])
        rem.setdefault(r.away, []).append(avg[r.home])
    teams = sorted(lg.teams)
    pts = g.pivot(index="week", columns="team", values="pts")
    opp = g.pivot(index="week", columns="team", values="opp")
    # Schedule swap: team i's record if it had played team j's schedule
    swap = []
    for i in teams:
        row = []
        for j in teams:
            o = opp[j].where(opp[j] != i, j)
            mine = pts[i]
            theirs = pd.Series([pts.at[w, int(o[w])] for w in pts.index], index=pts.index)
            row.append(float((mine > theirs).sum() + 0.5 * (mine == theirs).sum()))
        swap.append(row)
    return {
        "league_avg": round(float(league_avg), 2),
        "teams": [{"team": int(t), "past": round(float(past[t]), 2),
                   "remaining": round(float(np.mean(rem[t]) - league_avg), 2) if t in rem else None,
                   "pa_avg": round(float(g[g.team == t].opp_pts.mean()), 2)} for t in teams],
        "swap": {"teams": teams, "wins": swap},
    }


# ---------- Injuries ----------

def player_averages(lg: League) -> pd.Series:
    """Average points per game in games each player actually played."""
    pl = lg.pw[(lg.pw.week <= lg.completed) & lg.pw.played].drop_duplicates(["pid", "week"])
    return pl.groupby("pid").actual.mean()


def absences(lg: League) -> list:
    """Every game a starter-quality player missed, from injury or his NFL team's bye.

    A team's "healthy" lineup is its best lineup by each player's average in games he played. For each of
    those players who didn't play, the cost is his average minus what his replacement scored (his full
    average if the manager left him in the lineup).
    """
    avg = player_averages(lg)
    pw = lg.pw[lg.pw.week <= lg.completed].copy()
    pw["avg"] = pw.pid.map(avg)
    pw = pw[pw.avg.notna()]
    events = []

    def kind(p, wk):
        if p["played"] or not p["pro_team"]:
            return None
        return "injury" if (p["pro_team"], wk) in lg.pro_game_times else "bye"

    for (wk, t), grp in pw.groupby(["week", "team"]):
        roster = grp.to_dict("records")
        healthy = optimal(roster, lg.slot_counts, "avg")
        missing = [p for _, p in healthy if kind(p, wk)]
        if not missing:
            continue
        miss_ids = {p["pid"] for p in missing}
        healthy_ids = {p["pid"] for _, p in healthy}
        # Substitutes must have actually played that week (a benched player who was also out is no substitute)
        avail = optimal([p for p in roster if p["pid"] not in miss_ids and p["played"]], lg.slot_counts, "avg")
        repl = sorted([p for _, p in avail if p["pid"] not in healthy_ids], key=lambda p: -p["avg"])
        for m in sorted(missing, key=lambda p: -p["avg"]):
            started = m["slot"] not in (BENCH, IR)
            r = None
            if not started:
                r = next((p for p in repl if p["pos"] == m["pos"]), None) or \
                    next((p for p in repl if 23 in p["eligible"] and 23 in m["eligible"]), None)
                if r:
                    repl.remove(r)
            lost = m["avg"] if r is None else max(0.0, m["avg"] - r["actual"])
            events.append({"team": int(t), "week": int(wk), "player": m["name"], "pos": m["pos"], "kind": kind(m, wk),
                           "avg": round(m["avg"], 2), "started_anyway": started,
                           "replacement": r["name"] if r else None,
                           "replacement_pts": round(r["actual"], 2) if r else None, "lost": round(lost, 2)})
    return events


def missing_by_game(lg: League) -> pd.DataFrame:
    """Points missing (byes + injuries) per team per week."""
    ev = pd.DataFrame(absences(lg))
    if ev.empty:
        return pd.DataFrame(columns=["team", "week", "missing", "missing_bye", "missing_inj"])
    by = ev.groupby(["team", "week"])
    return pd.DataFrame({
        "missing": by.lost.sum(),
        "missing_bye": ev[ev.kind == "bye"].groupby(["team", "week"]).lost.sum(),
        "missing_inj": ev[ev.kind == "injury"].groupby(["team", "week"]).lost.sum(),
    }).fillna(0).reset_index()


def injuries(lg: League, g: pd.DataFrame) -> dict:
    events = [e for e in absences(lg) if e["kind"] == "injury"]
    weekly = (pd.DataFrame(events).groupby(["team", "week"]).lost.sum().round(2).reset_index().to_dict("records")
              if events else [])
    weekly = [{"team": int(w["team"]), "week": int(w["week"]), "lost": float(w["lost"])} for w in weekly]
    wk_df = pd.DataFrame(weekly) if weekly else pd.DataFrame(columns=["team", "week", "lost"])
    merged = g.merge(wk_df, on=["team", "week"], how="left").fillna({"lost": 0})
    flipped = merged[(merged.win == 0) & (merged.lost > -merged.margin)]
    ev = pd.DataFrame(events)
    teams = []
    for t in sorted(lg.teams):
        e = ev[ev.team == t] if len(ev) else ev
        by_player = (e.groupby(["player", "pos"]).agg(weeks=("week", "count"), lost=("lost", "sum"))
                     .reset_index().sort_values("lost", ascending=False)) if len(e) else pd.DataFrame()
        teams.append({
            "team": t,
            "lost": round(float(e.lost.sum()) if len(e) else 0, 2),
            "games_missed": int(len(e)),
            "flipped": [{"week": int(r.week), "opp": int(r.opp), "margin": round(r.margin, 2), "lost": round(r.lost, 2)}
                        for r in flipped[flipped.team == t].itertuples()],
            "top_players": [{"player": r.player, "pos": r.pos, "weeks": int(r.weeks), "lost": round(r.lost, 1)}
                            for r in by_player.head(5).itertuples()],
        })
    return {"teams": teams, "weekly": weekly, "events": events}


# ---------- Manager efficiency ----------

def efficiency(lg: League, g: pd.DataFrame) -> dict:
    rows = []
    pw = lg.pw[lg.pw.week <= lg.completed]
    for (wk, t), grp in pw.groupby(["week", "team"]):
        best = total(optimal(grp.to_dict("records"), lg.slot_counts, "actual"), "actual")
        rows.append({"week": wk, "team": t, "optimal": best})
    e = g.merge(pd.DataFrame(rows), on=["week", "team"])
    e["left"] = (e.optimal - e.pts).clip(lower=0)
    e["blown"] = (e.win == 0) & (e.optimal > e.opp_pts)
    by = e.groupby("team")
    return {
        "teams": [{"team": int(t), "efficiency": round(float(r.pts.sum() / r.optimal.sum()), 4),
                   "left": round(float(r.left.sum()), 1), "blown_losses": int(r.blown.sum())}
                  for t, r in by],
        "weekly": [{"team": int(r.team), "week": int(r.week), "actual": round(r.pts, 2),
                    "optimal": round(r.optimal, 2), "blown": bool(r.blown)} for r in e.itertuples()],
    }


# ---------- Bonus ----------

def consistency(g: pd.DataFrame) -> list:
    by = g.groupby("team").pts
    return [{"team": int(t), "mean": round(float(m), 2), "sd": round(float(s), 2),
             "high": round(float(h), 2), "low": round(float(l), 2)}
            for t, m, s, h, l in zip(by.mean().index, by.mean(), by.std(), by.max(), by.min())]


def weekly_heatmap(g: pd.DataFrame) -> list:
    r = g.assign(rank=g.groupby("week").pts.rank(ascending=False, method="min"))
    return [{"team": int(x.team), "week": int(x.week), "pts": round(x.pts, 2), "rank": int(x["rank"])}
            for _, x in r.iterrows()]


def draft_value(lg: League) -> list:
    picks = sorted([p for p in lg.draft if p.get("playerId")], key=lambda p: p["overallPickNumber"])
    pts = {pid: info["points"] for pid, info in lg.players.items()}
    pos_of = {pid: info["pos"] for pid, info in lg.players.items()}
    # fall back to roster data for drafted players outside the top-1000 list
    for r in lg.pw.drop_duplicates("pid").itertuples():
        pos_of.setdefault(r.pid, r.pos)
    season = lg.pw[lg.pw.played & (lg.pw.week <= lg.completed)].drop_duplicates(["pid", "week"]).groupby("pid").actual.sum()
    for pid, v in season.items():
        pts.setdefault(pid, v)
    finish = pd.DataFrame({"pid": list(pts), "pts": list(pts.values())})
    finish["pos"] = finish.pid.map(pos_of)
    finish["pos_rank"] = finish.groupby("pos").pts.rank(ascending=False, method="min")
    # "Par" for a draft slot: what the Nth-best player at that position actually scored this season
    par = {pos: sorted(grp.pts, reverse=True) for pos, grp in finish.groupby("pos")}
    par_pts = lambda pos, k: par[pos][min(k, len(par[pos])) - 1] if par.get(pos) else 0.0
    pos_rank = dict(zip(finish.pid, finish.pos_rank))
    names = {pid: info["name"] for pid, info in lg.players.items()}
    for r in lg.pw.drop_duplicates("pid").itertuples():
        names.setdefault(r.pid, r.name)
    seen, out = {}, []
    for p in picks:
        pid = p["playerId"]
        pos = pos_of.get(pid, "?")
        seen[pos] = seen.get(pos, 0) + 1
        fr = pos_rank.get(pid)
        out.append({"pick": p["overallPickNumber"], "round": p["roundId"], "team": p["teamId"],
                    "player": names.get(pid, str(pid)), "pos": pos, "drafted_pos_rank": seen[pos],
                    "finish_pos_rank": int(fr) if fr else None, "pts": round(float(pts.get(pid, 0)), 1),
                    "value": (seen[pos] - int(fr)) if fr else None,
                    "slot_pts": round(float(par_pts(pos, seen[pos])), 1),
                    "value_pts": round(float(pts.get(pid, 0) - par_pts(pos, seen[pos])), 1),
                    # Steal/bust score: extra points x how big the jump was (WR44 -> WR9 is a ~5x jump,
                    # WR6 -> WR2 is 3x), so both the points and the leap from the draft slot count
                    "score": round(float(pts.get(pid, 0) - par_pts(pos, seen[pos])) * abs(math.log(seen[pos] / fr)), 1)
                    if fr else None})
    return out


def acquisitions(lg: League) -> dict:
    """Points from starters by how the team got them: draft, waiver/free agent, or trade."""
    # ESPN doesn't link executed trades to players, so infer from roster history: a player who moves
    # straight from one team's roster to another's between consecutive weeks was traded; anyone else
    # who joins a team (other than its own draft picks in week 1) came off waivers / free agency.
    drafted = {(p["teamId"], p["playerId"]) for p in lg.draft}
    owner = lg.pw.groupby(["pid", "week"]).team.first().to_dict()
    source = {}
    for (t, pid), weeks in lg.pw.groupby(["team", "pid"]).week:
        src = None
        for w in sorted(weeks):
            if (t, pid, w - 1) in source:  # continuing stint
                src = source[(t, pid, w - 1)]
            elif w == 1 and (t, pid) in drafted:
                src = "Draft"
            elif any(w - 1 <= p <= w for p in lg.adds.get((t, pid), [])):  # claimed off waivers / free agency
                src = "Waiver/FA"
            elif owner.get((pid, w - 1)) not in (None, t):
                src = "Trade"
            else:
                src = "Waiver/FA"
            source[(t, pid, w)] = src

    pw = lg.pw[lg.pw.week <= lg.completed]
    st = pw[~pw.slot.isin([BENCH, IR])].copy()
    st["source"] = [source[(t, p, w)] for t, p, w in zip(st.team, st.pid, st.week)]
    by = st.groupby(["team", "source"]).actual.sum().unstack(fill_value=0)
    top = (st[st.source != "Draft"].groupby(["team", "name", "pos", "source"]).actual.sum()
           .reset_index().sort_values("actual", ascending=False))
    return {
        "teams": [{"team": int(t), **{k: round(float(v), 1) for k, v in r.items()}} for t, r in by.iterrows()],
        "top": [{"team": int(r.team), "player": r.name, "pos": r.pos, "source": r.source,
                 "pts": round(r.actual, 1)} for r in top.head(60).itertuples()],
    }
