"""Pull raw league data from ESPN's fantasy API into data/raw/.

Private leagues need ESPN_S2 and SWID cookies (env vars or a .env file).
"""
import json
import os
import sys
import time
from pathlib import Path

import requests
from dotenv import load_dotenv

load_dotenv()

LEAGUE_ID = os.getenv("LEAGUE_ID", "1733092010")
SEASON = int(os.getenv("SEASON", "2026"))
BASE = (
    f"https://lm-api-reads.fantasy.espn.com/apis/v3/games/ffl/seasons/{SEASON}"
    f"/segments/0/leagues/{LEAGUE_ID}"
)
RAW = Path(__file__).resolve().parent.parent / "data" / "raw"


def session() -> requests.Session:
    s = requests.Session()
    s.headers["User-Agent"] = "fantasy-dashboard/0.1"
    s2, swid = os.getenv("ESPN_S2"), os.getenv("SWID")
    if s2 and swid:
        s.cookies.set("espn_s2", s2)
        s.cookies.set("SWID", swid)
    return s


def get(s: requests.Session, views: list[str], **params) -> dict:
    query = [("view", v) for v in views] + list(params.items())
    for attempt in range(3):
        r = s.get(BASE, params=query, timeout=30)
        if r.status_code == 401:
            sys.exit("ESPN returned 401: league is private. Set ESPN_S2 and SWID.")
        if r.ok:
            return r.json()
        time.sleep(2 ** attempt)
    r.raise_for_status()


def save(name: str, data: dict) -> None:
    RAW.mkdir(parents=True, exist_ok=True)
    (RAW / name).write_text(json.dumps(data))


def main() -> None:
    s = session()
    league = get(s, ["mTeam", "mSettings", "mStatus", "mStandings", "mMatchupScore", "mSchedule"])
    save("league.json", league)

    current = league["status"]["currentMatchupPeriod"]
    latest = league["status"].get("latestScoringPeriod", current)
    print(f"{league['settings']['name']}: {len(league['teams'])} teams, week {current}")

    # Per-week rosters: lineup slots, player points, injury status for every week played.
    for week in range(1, latest + 1):
        data = get(s, ["mRoster", "mMatchup", "mMatchupScore"], scoringPeriodId=week)
        save(f"week_{week:02d}.json", data)
        print(f"  week {week} ok")


if __name__ == "__main__":
    main()
