"""
Pulls contributed photographs from the contributions Worker to this machine
(docs/design/photo-contributions.md). Run by hand on the home server for now:

    TREBLEWISE_CONTRIB_TOKEN=... python -m treblewise_ml.collect

Every contribution waiting is downloaded, checked and filed under
`data/contrib/accepted/` or `data/contrib/rejected/` (with the reason beside
it), and only then deleted from R2: the bucket is a mailbox, not an archive.
Rejected ones stay until someone has looked at them. Train on the accepted ones
with `--oche "data/contrib/accepted/*.zip"`; each contribution is one group for
the split (`capture_export.load_export`).

Only outbound HTTPS: nothing on this machine is reachable from outside.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import urllib.error
import urllib.request
import zipfile
from collections.abc import Callable
from pathlib import Path

from .capture_export import load_export

URL = "https://treblewise-contributions.marco-galeri.workers.dev"
ID = re.compile(r"^c_[0-9A-Z]{12}$")
# The app stores its JPEGs without compressing them, so a contribution unpacks
# to about its own size; anything far bigger is a zip bomb.
MAX_UNPACKED = 100_000_000

# (method, path) -> (status, body)
Http = Callable[[str, str], tuple[int, bytes]]


def http_with(url: str, token: str) -> Http:
    def request(method: str, path: str) -> tuple[int, bytes]:
        # Cloudflare refuses Python's default user agent (403, "error code: 1010").
        headers = {"authorization": f"Bearer {token}", "user-agent": "treblewise-collect"}
        req = urllib.request.Request(url + path, method=method, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=120) as response:
                return response.status, response.read()
        except urllib.error.HTTPError as error:
            return error.code, error.read()

    return request


def check(path: Path, expected_id: str) -> str | None:
    """Why the contribution can't be used, or None when it can."""
    try:
        with zipfile.ZipFile(path) as z:
            if sum(info.file_size for info in z.infolist()) > MAX_UNPACKED:
                return "unpacks to more than 100 MB"
            consent = json.loads(z.read("consent.json"))
        if consent.get("id") != expected_id or consent.get("adult") is not True or not consent.get("terms"):
            return f"consent.json does not match: {consent!r}"
        _, report = load_export(path)
    except Exception as error:  # anything at all in a file from the internet: reject it, keep going
        return f"unreadable: {error!r}"
    if report.kept == 0:
        return f"no usable photographs: {report.skipped}"
    return None


def collect(http: Http, out: Path, log: Callable[[str], None] = print) -> dict[str, int]:
    counts = {"accepted": 0, "rejected": 0, "skipped": 0}
    status, body = http("GET", "/admin/pending")
    if status != 200:
        raise SystemExit(f"GET /admin/pending: {status} {body[:200]!r}")
    for folder in ("incoming", "accepted", "rejected"):
        (out / folder).mkdir(parents=True, exist_ok=True)

    for item in json.loads(body)["pending"]:
        cid = item["id"]
        if not ID.match(cid):
            continue
        status, data = http("GET", f"/admin/contributions/{cid}")
        if status == 503:
            log("today's download budget is spent: the rest waits for tomorrow")
            break
        if status != 200:
            # 404: its upload hasn't finished (the record comes first), or it was withdrawn.
            log(f"{cid}: {status}, left for next time")
            counts["skipped"] += 1
            continue

        incoming = out / "incoming" / f"{cid}.zip"
        incoming.write_bytes(data)
        reason = check(incoming, cid)
        verdict = "rejected" if reason else "accepted"
        if reason:
            (out / "rejected" / f"{cid}.reason.txt").write_text(reason + "\n", encoding="utf-8")
        incoming.replace(out / verdict / f"{cid}.zip")
        counts[verdict] += 1
        log(f"{cid}: {verdict}" + (f" ({reason})" if reason else ""))

        # Only once it is on disk.
        status, _ = http("DELETE", f"/admin/contributions/{cid}")
        if status != 204:
            log(f"{cid}: delete answered {status}; it will be downloaded again next time")
    return counts


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--url", default=URL)
    parser.add_argument("--out", default=str(Path(__file__).resolve().parents[1] / "data" / "contrib"))
    args = parser.parse_args()
    token = os.environ.get("TREBLEWISE_CONTRIB_TOKEN")
    if not token:
        raise SystemExit("set TREBLEWISE_CONTRIB_TOKEN to the Worker's ADMIN_TOKEN")
    print(collect(http_with(args.url, token), Path(args.out)))


if __name__ == "__main__":
    main()
