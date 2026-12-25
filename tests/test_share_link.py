"""Mirrors frontend/src/shareLink.test.ts: change the grammar in one and the other's
tests should fail. Cases past the mirrored ones are marked."""

from __future__ import annotations

import base64
import json

import pytest

from tf2_loadout.catalog import ALL_CLASSES
from tf2_loadout.conflicts import MAX_EQUIPPED
from tf2_loadout.share_link import SharedBuild, decode_build, encode_build


def raw_legacy(text: str) -> str:
    """What encodeLoadout wrote before the path grammar, for raw JSON text."""
    return base64.urlsafe_b64encode(text.encode("latin-1")).decode().rstrip("=")


def legacy_payload(cls: str, ids: list) -> str:
    return raw_legacy(json.dumps({"c": cls, "d": ids}, separators=(",", ":")))


class TestEncode:
    def test_writes_a_readable_path(self):
        assert encode_build(SharedBuild("Spy", (5, 7))) == "1/spy/5-7"
        assert encode_build(SharedBuild("Spy", ())) == "1/spy"

    @pytest.mark.parametrize("cls", ALL_CLASSES)
    def test_round_trips(self, cls):
        assert decode_build(encode_build(SharedBuild(cls, (5, 7)))) == SharedBuild(cls, (5, 7))


class TestLegacy:
    def test_still_opens_a_link_shared_before_the_path_grammar(self):
        assert decode_build("eyJjIjoiU3B5IiwiZCI6WzUsN119") == SharedBuild("Spy", (5, 7))

    def test_de_duplicates_and_caps_the_bench(self):
        ids = [1, 1, *range(2, 32)]
        decoded = decode_build(legacy_payload("Spy", ids))
        assert decoded is not None
        assert len(decoded.defindexes) == MAX_EQUIPPED
        assert decoded.defindexes[:2] == (1, 2)

    def test_rejects_an_unknown_class(self):
        assert decode_build(legacy_payload("x" * 500, [1])) is None

    def test_drops_non_integer_negative_and_oversized_ids(self):
        assert decode_build(legacy_payload("Spy", [1.5, -3, 0, 1e300, 7])) == SharedBuild("Spy", (7,))

    def test_rejects_garbage(self):
        assert decode_build("not-base64!!") is None

    # Shared extra cases: also in shareLink.test.ts.
    @pytest.mark.parametrize(
        "text",
        [
            '{"c":[],"d":[5]}',
            '{"c":"spy","d":[5]}',
            '{"c":"Spy","d":5}',
            "null",
            '{"c":"Spy","d":[NaN,5]}',
        ],
    )
    def test_rejects_a_malformed_payload(self, text):
        assert decode_build(raw_legacy(text)) is None

    def test_keeps_only_safe_positive_integers(self):
        text = '{"c":"Spy","d":["5",true,1.5,5.0,1e2,[7],null,9]}'
        assert decode_build(raw_legacy(text)) == SharedBuild("Spy", (5, 100, 9))

    # Python only.
    def test_a_deeply_nested_list_gives_none_rather_than_raising(self):
        text = '{"c":"Spy","d":' + "[" * 100_000 + "]" * 100_000 + "}"
        assert decode_build(raw_legacy(text)) is None


class TestPath:
    @pytest.mark.parametrize(
        ("payload", "defindexes"),
        [
            ("1/spy/5-7", (5, 7)),
            ("1/spy", ()),
            ("1/spy/5.p5027.e45-7", (5, 7)),
            ("1/spy/5.e45.p5027", (5,)),
            ("1/spy/5.s2", (5,)),
            ("1/spy/5-5-7", (5, 7)),
        ],
    )
    def test_reads(self, payload, defindexes):
        assert decode_build(payload) == SharedBuild("Spy", defindexes)

    def test_caps_the_bench(self):
        ids = list(range(1, 31))
        decoded = decode_build("1/spy/" + "-".join(map(str, ids)))
        assert decoded is not None
        assert decoded.defindexes == tuple(ids[:MAX_EQUIPPED])

    @pytest.mark.parametrize(
        "payload",
        [
            "2/spy/5",
            "1/Spy/5",
            "1/foo/5",
            "1/",
            "1/spy/",
            "1/spy/5-",
            "1/spy/5--7",
            "1/spy/0",
            "1/spy/05",
            "1/spy/12345678901",
            "1/spy/5.",
            "1/spy/5.45",
            "1/spy/5.p",
            "1/spy/5/7",
            "1/spy/5-x",
            "1/spy/1\u0662",
            # Python only: re's $ would match before a trailing newline.
            "1/spy/5\n",
        ],
    )
    def test_rejects(self, payload):
        assert decode_build(payload) is None
