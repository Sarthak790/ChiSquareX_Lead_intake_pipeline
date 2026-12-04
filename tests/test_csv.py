import pytest

from app.api.batches import CsvFormatError, parse_csv

SPEC_SAMPLE = (
    "source,raw_text\n"
    'email,"Hi, I\'m Aarav from Northstar Robotics (northstar.ai). Need a custom workflow\n'
    '    integration by next month, budget $12k. Reach me at aarav@northstar.ai"\n'
    'form,"BUY CHEAP FOLLOWERS NOW CLICK HERE!!!"\n'
    'dm,"looking for help with a billing bug on our account, no email attached"\n'
)


def test_spec_sample_parses_including_multiline_field():
    rows = parse_csv(SPEC_SAMPLE, 50)
    assert [r.row_number for r in rows] == [1, 2, 3]
    assert all(r.error is None for r in rows)
    assert "integration by next month" in rows[0].request.raw_text
    assert rows[2].request.source.value == "dm"


def test_header_is_case_and_bom_insensitive_and_external_id_optional():
    rows = parse_csv("﻿Source, RAW_TEXT ,External_ID\nemail,hello there friend,abc\nform,another lead here\n", 50)
    assert rows[0].request.external_id == "abc"
    assert rows[1].request.external_id is None and rows[1].error is None


def test_bad_rows_are_isolated():
    text = ("source,raw_text,external_id\n"
            "email,,1\n"                      # empty raw_text
            "email,a,b,c,d\n"                 # too many columns
            "\n"                              # blank line ignored
            "form,a perfectly fine lead,4\n")
    rows = parse_csv(text, 50)
    assert len(rows) == 3
    assert "empty" in rows[0].error
    assert "malformed row" in rows[1].error
    assert rows[2].error is None


def test_unknown_source_is_normalized_not_failed():
    rows = parse_csv("source,raw_text\nwhatsapp,need a quote please\n", 50)
    assert rows[0].error is None and rows[0].request.source.value == "other"


@pytest.mark.parametrize("text,fragment", [
    ("", "empty"),
    ("source,text\nemail,hi", "missing required column"),
    ("source,raw_text\n", "no data rows"),
    ("source,raw_text,raw_text\na,b,c", "duplicate column"),
])
def test_whole_file_rejections(text, fragment):
    with pytest.raises(CsvFormatError, match=fragment):
        parse_csv(text, 50)


def test_row_limit():
    text = "source,raw_text\n" + "".join(f"email,lead number {i}\n" for i in range(6))
    with pytest.raises(CsvFormatError, match="too many rows"):
        parse_csv(text, 5)
