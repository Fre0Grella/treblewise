import inspect

from treblewise_ml import export
from treblewise_ml.retrain import UNSCORED, compare, next_name


def test_the_next_name_follows_the_newest_card_or_export(tmp_path):
    assert next_name(tmp_path) == "tips-v1"
    (tmp_path / "models" / "tips-v9").mkdir(parents=True)
    (tmp_path / "exports").mkdir()
    (tmp_path / "exports" / "tips-v10.onnx").touch()
    (tmp_path / "exports" / "tips-v11-try.onnx").touch()
    assert next_name(tmp_path) == "tips-v11"


def test_compares_the_models_side_by_side():
    summary = {"images": 25, "pcs": 0.52, "dart_accuracy": 0.74, "missed_rate": 0.08, "phantom_rate": 0.06, "confidently_wrong": 0.075}
    table = compare({"tips-v4": summary, "tips-v5": {**summary, "pcs": 0.6}})
    assert "25 held-out photographs" in table
    assert "| Photograph's total right (PCS) | 52.0% | 60.0% | ≥ 90 % |" in table


def test_the_card_has_the_line_the_scores_replace():
    assert UNSCORED in inspect.getsource(export)


def test_the_public_card_never_names_a_contribution():
    assert export.without_ids(["c_7K2MQP4X9DNR.zip", "treblewise-captures-2026-12-22.zip"]) == (["treblewise-captures-2026-12-22.zip"], 1)
