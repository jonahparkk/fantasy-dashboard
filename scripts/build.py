"""Turn data/raw/ into docs/data.json for the site.

For now this outputs teams, standings and weekly scores. The analysis modules
(playoff odds, power rankings, luck, SOS, injuries) get added on top of this.
"""
import json
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw"
OUT = ROOT / "docs" / "data.json"


def team_name(t: dict) -> str:
    return t.get("name") or f"{t.get('location', '')} {t.get('nickname', '')}".strip()


def main() -> None:
    league = json.loads((RAW / "league.json").read_text())
    teams = {
        t["id"]: {
            "id": t["id"],
            "name": team_name(t),
            "abbrev": t.get("abbrev"),
            "logo": t.get("logo"),
            "wins": t["record"]["overall"]["wins"],
            "losses": t["record"]["overall"]["losses"],
            "ties": t["record"]["overall"]["ties"],
            "pf": round(t["record"]["overall"]["pointsFor"], 2),
            "pa": round(t["record"]["overall"]["pointsAgainst"], 2),
        }
        for t in league["teams"]
    }

    games = []
    for m in league["schedule"]:
        home, away = m.get("home"), m.get("away")
        if not home or not away:
            continue  # byes
        games.append({
            "week": m["matchupPeriodId"],
            "home": home["teamId"],
            "away": away["teamId"],
            "home_pts": home.get("totalPoints", 0),
            "away_pts": away.get("totalPoints", 0),
            "winner": m.get("winner"),  # HOME / AWAY / TIE / UNDECIDED
            "playoff": m.get("playoffTierType", "NONE") != "NONE",
        })

    s = league["settings"]["scheduleSettings"]
    out = {
        "updated": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "league": league["settings"]["name"],
        "season": league["seasonId"],
        "current_week": league["status"]["currentMatchupPeriod"],
        "regular_season_weeks": s["matchupPeriodCount"],
        "playoff_teams": s["playoffTeamCount"],
        "teams": sorted(teams.values(), key=lambda t: (-t["wins"], -t["pf"])),
        "games": games,
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(out, indent=1))
    print(f"wrote {OUT.relative_to(ROOT)}: {len(teams)} teams, {len(games)} games")


if __name__ == "__main__":
    main()
