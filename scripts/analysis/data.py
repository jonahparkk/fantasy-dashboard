"""Load data/raw/*.json into clean tables the analysis modules share."""
import json
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import pandas as pd

RAW = Path(__file__).resolve().parents[2] / "data" / "raw"

POS = {1: "QB", 2: "RB", 3: "WR", 4: "TE", 5: "K", 16: "D/ST"}
SLOT_NAMES = {0: "QB", 2: "RB", 4: "WR", 6: "TE", 16: "D/ST", 17: "K", 20: "BE", 21: "IR", 23: "FLEX"}
BENCH, IR = 20, 21
GAMES_PLAYED_STAT = "210"
OUT_STATUSES = {"OUT", "INJURY_RESERVE", "SUSPENSION"}


def _load(name: str):
    return json.loads((RAW / name).read_text())


@dataclass
class League:
    name: str
    season: int
    teams: dict              # team id -> {name, abbrev, logo}
    slot_counts: dict        # starting lineup slot id -> count
    reg_weeks: int           # regular-season weeks
    playoff_teams: int
    playoff_weeks: list      # scoring periods of each playoff round
    current_week: int        # matchup period in progress / next up
    completed: int           # last fully completed week
    games: pd.DataFrame      # one row per team per completed regular-season game
    schedule: pd.DataFrame   # remaining regular-season matchups: week, home, away
    pw: pd.DataFrame         # player-weeks: every rostered player, every week played so far
    future: dict             # week -> {team id -> list of player dicts with projections}
    players: dict            # player id -> season info (name, pos, points, games)
    draft: list              # draft picks
    pro_game_times: dict     # (proTeamId, week) -> kickoff epoch ms
    proj_error_sd: dict      # position -> sd of (actual - projected)
    proj_sd_scale: float     # widens player errors so team-level spread matches reality
    adds: dict               # (team, player) -> scoring periods of waiver/free-agent adds
    playoff_games: list      # winners-bracket games: week, home, away, home_pts, away_pts, winner


def _stat(p: dict, source: int, split: int, period: int, season: int):
    for s in p.get("stats", []):
        if (s["statSourceId"], s["statSplitTypeId"], s["scoringPeriodId"], s["seasonId"]) == (source, split, period, season):
            return s
    return None


def _player_row(e: dict, week: int, season: int) -> dict:
    p = e["playerPoolEntry"]["player"]
    act = _stat(p, 0, 1, week, season)
    proj = _stat(p, 1, 1, week, season)
    played = bool(act and act["stats"].get(GAMES_PLAYED_STAT, 0) >= 1)
    return {
        "pid": p["id"],
        "name": p["fullName"],
        "pos": POS.get(p["defaultPositionId"], "?"),
        "pro_team": p["proTeamId"],
        "eligible": [s for s in p["eligibleSlots"]],
        "slot": e["lineupSlotId"],
        "acq": e.get("acquisitionType"),
        "status": p.get("injuryStatus"),
        "actual": act["appliedTotal"] if act else 0.0,
        "played": played,
        "proj": proj["appliedTotal"] if proj else 0.0,
    }


def load() -> League:
    L = _load("league.json")
    s = L["settings"]
    sched = s["scheduleSettings"]
    season = L["seasonId"]
    reg_weeks = sched["matchupPeriodCount"]
    n_po = sched["playoffTeamCount"]
    final = L["status"]["finalScoringPeriod"]
    current = L["status"]["currentMatchupPeriod"]

    teams = {t["id"]: {"id": t["id"], "name": (t.get("name") or "").strip(), "abbrev": t.get("abbrev"),
                       "logo": t.get("logo")} for t in L["teams"]}
    slot_counts = {int(k): v for k, v in s["rosterSettings"]["lineupSlotCounts"].items()
                   if v and int(k) not in (BENCH, IR)}

    # Games: completed regular-season matchups
    rows, remaining = [], []
    for m in L["schedule"]:
        h, a, wk = m.get("home"), m.get("away"), m["matchupPeriodId"]
        if not h or not a or wk > reg_weeks:
            continue
        if m.get("winner", "UNDECIDED") == "UNDECIDED":
            remaining.append({"week": wk, "home": h["teamId"], "away": a["teamId"]})
            continue
        for me, op in ((h, a), (a, h)):
            rows.append({"week": wk, "team": me["teamId"], "opp": op["teamId"],
                         "pts": me["totalPoints"], "opp_pts": op["totalPoints"]})
    games = pd.DataFrame(rows)
    games["win"] = (games.pts > games.opp_pts).astype(float) + 0.5 * (games.pts == games.opp_pts)
    completed = int(games.week.max()) if len(games) else 0

    # Player-weeks from each week's historical rosters
    pw = []
    for wk in range(1, current + 1):
        f = RAW / f"week_{wk:02d}.json"
        if not f.exists():
            continue
        W = json.loads(f.read_text())
        for t in W["teams"]:
            for e in t["roster"]["entries"]:
                pw.append({"week": wk, "team": t["id"], **_player_row(e, wk, season)})
    pw = pd.DataFrame(pw)

    # Future rosters + projections (current week from its week file, later weeks from proj files)
    future = {}
    for wk in range(current, final + 1):
        f = RAW / (f"week_{wk:02d}.json" if wk == current else f"proj_{wk:02d}.json")
        if not f.exists():
            continue
        W = json.loads(f.read_text())
        future[wk] = {t["id"]: [_player_row(e, wk, season) for e in t["roster"]["entries"]] for t in W["teams"]}

    # League-wide players (season totals) + draft
    players = {}
    for pe in _load("players.json")["players"]:
        p = pe["player"]
        tot = _stat(p, 0, 0, 0, season)
        weekly = [s for s in p.get("stats", []) if s["statSourceId"] == 0 and s["statSplitTypeId"] == 1
                  and s["seasonId"] == season and s["stats"].get(GAMES_PLAYED_STAT, 0) >= 1]
        players[p["id"]] = {"name": p["fullName"], "pos": POS.get(p["defaultPositionId"], "?"),
                            "points": tot.get("appliedTotal", 0.0) if tot else 0.0, "games": len(weekly) or None}
    draft = _load("draft.json")["draftDetail"].get("picks", [])

    pro = _load("pro_schedule.json")["settings"]["proTeams"]
    times = {}
    for t in pro:
        for wk, gs in t.get("proGamesByScoringPeriod", {}).items():
            times[(t["id"], int(wk))] = gs[0]["date"]

    # How far off ESPN projections are, by position (players who actually started and played)
    st = pw[(pw.week <= completed) & (~pw.slot.isin([BENCH, IR])) & pw.played & (pw.proj > 0)]
    err = (st.actual - st.proj).groupby(st.pos).std()
    proj_error_sd = {k: float(v) for k, v in err.items()}

    # Player errors aren't independent (same game script, same NFL team), so team totals swing more than
    # the per-player spreads imply. Scale player variances so the team-level spread matches this season.
    team_err = st.groupby(["team", "week"]).apply(lambda d: (d.actual - d.proj).sum(), include_groups=False)
    model_var = st.groupby(["team", "week"]).pos.apply(lambda ps: sum(proj_error_sd.get(p, 7.0) ** 2 for p in ps))
    proj_sd_scale = float(np.sqrt(team_err.var() / model_var.mean())) if len(team_err) > 10 else 1.0

    adds = {}
    tx_file = RAW / "transactions.json"
    if tx_file.exists():
        for t in json.loads(tx_file.read_text()).get("transactions", []):
            if t.get("type") in ("WAIVER", "FREEAGENT") and t.get("status") == "EXECUTED":
                for it in t.get("items", []):
                    if it.get("type") == "ADD":
                        adds.setdefault((it["toTeamId"], it["playerId"]), []).append(t.get("scoringPeriodId", 0))

    playoff_games = []
    for m in L["schedule"]:
        h, a = m.get("home"), m.get("away")
        if m["matchupPeriodId"] > reg_weeks and m.get("playoffTierType") == "WINNERS_BRACKET" and h and a:
            playoff_games.append({"week": m["matchupPeriodId"], "home": h["teamId"], "away": a["teamId"],
                                  "home_pts": h.get("totalPoints", 0), "away_pts": a.get("totalPoints", 0),
                                  "winner": m.get("winner", "UNDECIDED")})

    n_rounds = {2: 1, 4: 2, 6: 3, 8: 3}.get(n_po, 3)
    playoff_weeks = list(range(reg_weeks + 1, reg_weeks + 1 + n_rounds))

    return League(s["name"], season, teams, slot_counts, reg_weeks, n_po, playoff_weeks, current,
                  completed, games, pd.DataFrame(remaining, columns=["week", "home", "away"]), pw, future, players, draft,
                  times, proj_error_sd, proj_sd_scale, adds, playoff_games)


def pro_team_played(lg: League, pro_team: int, week: int) -> bool:
    return (pro_team, week) in lg.pro_game_times
