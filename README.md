# Fantasy Dashboard

Live analysis of ESPN fantasy league 1733092010, published with GitHub Pages from `docs/`.

- `scripts/fetch.py` pulls raw ESPN data into `data/raw/` (gitignored)
- `scripts/build.py` computes the analysis and writes `docs/data.json`
- `.github/workflows/update.yml` runs both on a schedule and commits the result

Local: `cp .env.example .env` (fill in cookies), then
`.venv/bin/python scripts/fetch.py && .venv/bin/python scripts/build.py`
