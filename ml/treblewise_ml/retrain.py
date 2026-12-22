"""
Collects the contributed photographs, trains on everything, compares the result
with the live model, and leaves a draft release to approve
(docs/design/photo-contributions.md). Run on the home server through
`./retrain.sh`, which sets the tokens.

It never publishes. The live model changes only when someone approves the draft:

    python -m treblewise_ml.publish --name <name> --approve
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import urllib.request
from pathlib import Path

from .collect import URL, collect, http_with

ML = Path(__file__).resolve().parent.parent
MANIFEST = "https://fre0grella.github.io/treblewise/models/manifest.json"
OWN = ["data/oche/*.zip", "data/contrib/accepted/*.zip"]
UNSCORED = "Paste `python -m treblewise_ml.evaluate` on the held-out test split here before this model scores games."


def next_name(ml: Path) -> str:
    """One past the newest model with a card or an export; a run that failed before that is redone under its name."""
    names = [p.name for p in (ml / "models").glob("tips-v*")] + [p.stem for p in (ml / "exports").glob("tips-v*.onnx")]
    numbers = [int(m[1]) for m in (re.fullmatch(r"tips-v(\d+)", n) for n in names) if m]
    return f"tips-v{max(numbers, default=0) + 1}"


def compare(scores: dict[str, dict]) -> str:
    """The models side by side, on the same held-out photographs."""
    images = next(iter(scores.values()))["images"]
    rows = [
        ("Photograph's total right (PCS)", "pcs", "≥ 90 %"),
        ("Darts right", "dart_accuracy", ""),
        ("Missed darts", "missed_rate", ""),
        ("Phantom darts", "phantom_rate", ""),
        ("Confidently wrong darts", "confidently_wrong", "≤ 1 %"),
    ]
    lines = [f"On {images} held-out photographs:", "", f"| | {' | '.join(scores)} | Gate |", "|---" * (len(scores) + 2) + "|"]
    lines += [f"| {label} | {' | '.join(f'{s[key]:.1%}' for s in scores.values())} | {gate} |" for label, key, gate in rows]
    return "\n".join(lines)


def score(checkpoints: dict[str, Path]) -> str:
    from . import sources
    from .evaluate import evaluate
    from .train import load_checkpoint, pick_device

    samples = sources.load(argparse.Namespace(oche=OWN), verbose=False)
    held_out = sources.split(samples)["test"]
    if not held_out:
        return "Not evaluated: there are no held-out photographs."
    device = pick_device()
    return compare({name: evaluate(load_checkpoint(path, device), held_out, device) for name, path in checkpoints.items()})


def live_model() -> str:
    with urllib.request.urlopen(MANIFEST, timeout=30) as response:
        return json.load(response)["name"]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--epochs", type=int, default=60)
    args = parser.parse_args()
    os.chdir(ML)

    def step(module: str, *arguments: str) -> None:
        subprocess.run([sys.executable, "-u", "-m", f"treblewise_ml.{module}", *arguments], check=True)

    name, live = next_name(ML), live_model()
    print(f"== {name}, to compare with {live}, the live model")
    print("collected:", collect(http_with(URL, os.environ["TREBLEWISE_CONTRIB_TOKEN"]), Path("data/contrib")))

    step("train", "--oche", *OWN, "--dartscribe", "data/dartscribe", "--init", "runs/sideview/best.pt",
         "--epochs", str(args.epochs), "--lr", "3e-4", "--workers", "2", "--out", f"runs/{name}")  # fmt: skip

    checkpoints = {n: Path(f"runs/{n}/best.pt") for n in (live, name)}
    if not checkpoints[live].exists():
        print(f"no {checkpoints[live]}: {name} is scored alone")
        del checkpoints[live]
    result = score(checkpoints)
    print("\n" + result + "\n")

    step("export", "--checkpoint", f"runs/{name}/best.pt", "--name", name)
    card = Path("models") / name / "CARD.md"
    text = card.read_text(encoding="utf-8")
    if UNSCORED not in text:
        raise SystemExit(f"{card} has nowhere to put the scores: export.py's wording changed")
    card.write_text(text.replace(UNSCORED, result), encoding="utf-8")

    if not os.environ.get("GH_TOKEN"):
        print(f"no GH_TOKEN, so no draft release. With one: python -m treblewise_ml.publish --name {name}")
        return
    step("publish", "--name", name)
    # The draft holds the card now. Left here, it would block the pull that brings the approved one.
    shutil.rmtree(card.parent)


if __name__ == "__main__":
    main()
