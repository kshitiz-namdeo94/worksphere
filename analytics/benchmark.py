"""Thin launcher so the benchmark also runs as `python analytics/benchmark.py`
from the repo root (or `python benchmark.py` from analytics/). The real
implementation lives in app/benchmark.py; run `python -m app.benchmark`
from the analytics/ directory for the canonical form."""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from app.benchmark import main

if __name__ == "__main__":
    raise SystemExit(main())
