import json
import threading
import zipfile
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

from treblewise_ml.capture_export import load_export
from treblewise_ml.collect import collect, http_with

ID = "c_7K2MQP4X9DNR"


def contribution(synthetic_export: Path, cid: str = ID) -> bytes:
    """The synthetic export as the app sends it: the same zip with consent.json."""
    target = synthetic_export.with_name(f"{cid}.zip")
    with zipfile.ZipFile(synthetic_export) as source, zipfile.ZipFile(target, "w") as z:
        for info in source.infolist():
            z.writestr(info, source.read(info))
        z.writestr("consent.json", json.dumps({"id": cid, "terms": "contrib-terms-v1", "agreedAt": "x", "adult": True}))
    return target.read_bytes()


class FakeWorker:
    def __init__(self, objects: dict[str, bytes], out: Path, status: dict[str, int] | None = None):
        self.objects, self.status, self.out = objects, status or {}, out
        self.calls: list[tuple[str, str]] = []

    def __call__(self, method: str, path: str) -> tuple[int, bytes]:
        self.calls.append((method, path))
        if path == "/admin/pending":
            return 200, json.dumps({"pending": [{"id": cid} for cid in self.objects]}).encode()
        cid = path.rsplit("/", 1)[1]
        if method == "GET":
            status = self.status.get(cid, 200)
            return status, self.objects[cid] if status == 200 else b""
        # A delete only ever follows the file being filed on disk.
        assert any((self.out / verdict / f"{cid}.zip").exists() for verdict in ("accepted", "rejected"))
        return 204, b""


def test_files_good_and_bad_contributions_then_deletes_them(synthetic_export, tmp_path):
    out = tmp_path / "contrib"
    bad = "c_000000000000"
    worker = FakeWorker({ID: contribution(synthetic_export), bad: b"PK\x03\x04 not really"}, out=out)

    counts = collect(worker, out, log=lambda _: None)

    assert counts == {"accepted": 1, "rejected": 1, "skipped": 0}
    assert (out / "accepted" / f"{ID}.zip").exists()
    assert (out / "rejected" / f"{bad}.zip").exists()
    assert "unreadable" in (out / "rejected" / f"{bad}.reason.txt").read_text()
    assert ("DELETE", f"/admin/contributions/{ID}") in worker.calls
    assert ("DELETE", f"/admin/contributions/{bad}") in worker.calls


def test_rejects_a_consent_that_names_another_contribution(synthetic_export, tmp_path):
    out = tmp_path / "contrib"
    worker = FakeWorker({ID: contribution(synthetic_export, cid="c_111111111111")}, out=out)
    assert collect(worker, out, log=lambda _: None)["rejected"] == 1


def test_leaves_what_it_could_not_download_and_stops_when_the_budget_is_spent(tmp_path):
    out = tmp_path / "contrib"
    other = "c_222222222222"
    worker = FakeWorker({ID: b"", other: b""}, out, status={ID: 404, other: 503})

    assert collect(worker, out, log=lambda _: None) == {"accepted": 0, "rejected": 0, "skipped": 1}
    assert not [call for call in worker.calls if call[0] == "DELETE"]


def test_a_contribution_is_one_group_for_the_split(synthetic_export, tmp_path):
    archive = tmp_path / "sent.zip"
    archive.write_bytes(contribution(synthetic_export))
    samples, _ = load_export(archive)
    assert samples and {s.group for s in samples} == {f"contrib:{ID}"}


def test_names_itself_because_cloudflare_refuses_pythons_default_user_agent():
    agents = []

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            agents.append(self.headers["user-agent"])
            self.send_response(200)
            self.end_headers()

        def log_message(self, *args):
            pass

    with HTTPServer(("127.0.0.1", 0), Handler) as server:
        threading.Thread(target=server.handle_request, daemon=True).start()
        assert http_with(f"http://127.0.0.1:{server.server_port}", "t")("GET", "/")[0] == 200
    assert agents == ["treblewise-collect"]
