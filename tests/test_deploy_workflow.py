"""Guards on .github/workflows/deploy.yml.

That workflow is the only thing that builds production's .cache/, so a new cache
file it doesn't carry, a dropped flag, or a secret in the wrong job would ship
silently. These are text checks rather than a YAML parse: what matters is file
names, flags and where each secret is referenced.
"""

from __future__ import annotations

import re
from collections import Counter
from pathlib import Path

from tf2_loadout import build_info

WORKFLOW = Path(__file__).resolve().parents[1] / ".github" / "workflows" / "deploy.yml"


def _text() -> str:
    return WORKFLOW.read_text(encoding="utf-8")


def _jobs() -> tuple[str, str]:
    refresh, sep, deploy = _text().partition("\n  deploy:\n")
    assert sep, "no top-level deploy job"
    return refresh, deploy


def test_workflow_caches_every_data_file():
    # Refresh restore, refresh save, deploy restore. Whole `path:` list lines only:
    # other steps name .cache/prices.json too.
    paths = Counter(
        line.strip() for line in _text().splitlines() if re.fullmatch(r"\s+\.cache/\S+", line)
    )
    assert paths == {f".cache/{name}": 3 for name in build_info.DATA_FILES.values()}


def test_workflow_keeps_an_unchanged_catalog():
    assert "--catalog-if-changed" in _text()


def test_workflow_deploys_with_the_commit():
    assert '--build-arg GIT_SHA="$GIT_SHA"' in _text()


def test_secrets_only_reach_steps_through_env():
    lines = [line for line in _text().splitlines() if "secrets." in line]
    assert lines
    for line in lines:
        assert re.fullmatch(r"\s+[A-Z_]+: \$\{\{ secrets\.[A-Z_]+ \}\}\s*", line), line


def test_fly_token_is_only_in_the_deploy_job():
    # A runner receives every secret its job references when the job starts, so the
    # job split is the boundary, not the step.
    refresh, deploy = _jobs()
    assert "secrets.FLY_API_TOKEN" not in refresh
    assert "secrets.FLY_API_TOKEN" in deploy
    for key in ("STEAM_API_KEY", "BACKPACK_TF_API_KEY"):
        assert f"secrets.{key}" in refresh
        assert f"secrets.{key}" not in deploy


def test_deploy_refuses_a_stale_hand_off():
    # A re-run of the deploy job alone reuses the original run's commit and cache,
    # so a late one would roll production back.
    _, deploy = _jobs()
    guard = deploy.find("stat -c %Y .cache/prices.json")
    assert guard != -1
    assert guard < deploy.index("flyctl deploy")
