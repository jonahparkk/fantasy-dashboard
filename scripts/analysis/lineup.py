"""Best possible lineup for a roster, given the league's starting slots."""

# Positions each slot accepts, used to fill the most restrictive slots first (QB before FLEX, etc.)
SLOT_BREADTH = {0: 1, 2: 1, 4: 1, 6: 1, 16: 1, 17: 1, 3: 2, 5: 2, 23: 3, 7: 4}


def optimal(players: list[dict], slot_counts: dict, value: str) -> list[tuple[int, dict]]:
    """Return [(slot, player)] maximizing the sum of player[value].

    Filling single-position slots first, each with the best remaining eligible player, then flex slots
    with the best leftover, is optimal when every player has one natural position (true in standard
    ESPN leagues).
    """
    pool = sorted(players, key=lambda p: p[value], reverse=True)
    used, lineup = set(), []
    for slot in sorted(slot_counts, key=lambda s: SLOT_BREADTH.get(s, 9)):
        for _ in range(slot_counts[slot]):
            pick = next((p for p in pool if p["pid"] not in used and slot in p["eligible"]), None)
            if pick is not None:
                used.add(pick["pid"])
                lineup.append((slot, pick))
    return lineup


def total(lineup, value: str) -> float:
    return sum(p[value] for _, p in lineup)
