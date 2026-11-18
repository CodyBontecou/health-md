#!/usr/bin/env python3
"""Qualify the private failed-resume router through the existing status runner."""
from pathlib import Path
from runpy import run_path

if __name__ == '__main__':
    runner = run_path(str(Path(__file__).with_name('qualify-legacy-failed-job-status.py')))
    runner['main'](resume_refusal=True)
