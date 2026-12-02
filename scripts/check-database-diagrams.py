"""Check diagram table/column/FK coverage without opening an application database.

Run from any directory: python scripts/check-database-diagrams.py
Only the standard library is required. Desktop DDL runs in an in-memory SQLite DB.
"""

import ast
import re
import sqlite3
import struct
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ART = ROOT / "docs/database-diagrams"
NS = {"s": "http://www.w3.org/2000/svg"}


def _source_schema():
    """Cross-check documented backend columns against models; read local desktop DDL."""
    source = (ROOT / "docs/MANAGED_CLOUD_DATABASE.md").read_text(encoding="utf-8")
    documented = {}
    for table, body in re.findall(r"### `([^`]+)`[^\n]*\n(.*?)(?=\n### |\n## |\Z)", source, re.S):
        cols = re.findall(r"^\| `([^`]+)` \| ([^|]+) \| (Yes|No) \|", body, re.M)
        if cols:
            documented[table] = [(n, t.strip(), q == "Yes") for n, t, q in cols]

    pg, pg_fks = {}, set()
    types = {"Text": "text", "Boolean": "boolean", "BigInteger": "bigint", "Integer": "integer", "UUID": "uuid", "JSONB": "jsonb", "timestamp": "timestamptz"}
    for path in sorted((ROOT / "apps/backend/src/vaak_backend/domain/models").glob("*.py")):
        for table in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if not isinstance(table, ast.Call) or not isinstance(table.func, ast.Attribute) or table.func.attr != "Table":
                continue
            name = ast.literal_eval(table.args[0])
            pg[name] = []
            for col in table.args[2:]:
                if not isinstance(col, ast.Call) or not isinstance(col.func, ast.Attribute) or col.func.attr != "Column":
                    continue
                column = ast.literal_eval(col.args[0])
                options = {k.arg: ast.literal_eval(k.value) for k in col.keywords if k.arg in {"primary_key", "nullable", "unique"}}
                pk = options.get("primary_key", False)
                t = col.args[1]
                fn = t.func if isinstance(t, ast.Call) else t
                kind = fn.id if isinstance(fn, ast.Name) else fn.attr
                typ = f"varchar({ast.literal_eval(t.args[0])})" if kind == "String" else f"numeric({','.join(str(ast.literal_eval(a)) for a in t.args)})" if kind == "Numeric" else types[kind]
                keys = ["PK"] if pk else []
                for arg in col.args[2:]:
                    if isinstance(arg, ast.Call) and isinstance(arg.func, ast.Attribute) and arg.func.attr == "ForeignKey":
                        keys.append("FK")
                        pg_fks.add(f"{name}.{column}->{ast.literal_eval(arg.args[0])}")
                if options.get("unique"):
                    keys.append("UQ")
                pg[name].append(dict(name=column, type=typ, null=options.get("nullable", not pk), keys=", ".join(keys)))
            assert [(c["name"],c["type"],c["null"]) for c in pg[name]] == documented[name], f"Document/model mismatch: {name}"
    assert set(pg) == set(documented), "Document/model table mismatch"
    # Alembic creates this bookkeeping table separately from application metadata.
    pg["alembic_version"] = [dict(name="version_num", type="varchar(32)", null=False, keys="PK")]

    rust = (ROOT / "apps/desktop/src-tauri/src/storage/dictation_records.rs").read_text(encoding="utf-8")
    ddl = re.search(r'fn ensure_schema\(.*?r#"(.*?)"#', rust, re.S).group(1)
    local, local_fks = {}, set()
    with sqlite3.connect(":memory:") as db:
        db.executescript(ddl)
        # Existing v1 installations add these fields; fresh schema already includes them.
        additions = re.search(r"fn add_timeline_columns_if_missing.*?in \[(.*?)\]", rust, re.S).group(1)
        existing = {r[1] for r in db.execute("PRAGMA table_info(dictation_records)")}
        for name, typ in re.findall(r'\("([a-z_]+)", "(TEXT|INTEGER)"\)', additions):
            if name not in existing:
                db.execute(f"ALTER TABLE dictation_records ADD COLUMN {name} {typ}")
        for (table,) in db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"):
            fks = list(db.execute(f"PRAGMA foreign_key_list({table})"))
            local_fks.update(f"{table}.{r[3]}->{r[2]}.{r[4]}" for r in fks)
            local[table] = [dict(name=n, type=t, null=not (nn or pk and t == "INTEGER"), keys=", ".join(k for k, yes in (("PK", pk), ("FK", any(r[3] == n for r in fks))) if yes)) for _,n,t,nn,_,pk in db.execute(f"PRAGMA table_info({table})")]
    return (("02-postgresql-schema", pg, pg_fks), ("03-desktop-sqlite-schema", local, local_fks))


def _check():
    """Fail if a table, column, type, nullability, key or FK is missing or stale."""
    total = 0
    for stem, tables, fks in _source_schema():
        svg = ET.parse(ART / f"{stem}.svg")
        groups = svg.findall(".//s:g[@data-table]", NS)
        assert len(groups) == len(tables) and {g.attrib["data-table"] for g in groups} == set(tables), stem
        for group in groups:
            table = group.attrib["data-table"]
            actual = [dict(name=c.attrib["data-column"], type=c.attrib["data-type"], null=c.attrib["data-nullable"] == "true", keys=c.attrib["data-keys"]) for c in group.findall("s:g[@data-column]", NS)]
            assert actual == tables[table], f"Diagram/source mismatch: {table}"
            for col in group.findall("s:g[@data-column]", NS):
                text = [t.text for t in col.findall("s:text", NS)]
                assert col.attrib["data-column"] in text and col.attrib["data-type"] in text, col.attrib
            total += len(actual)
        assert {p.attrib["data-fk"] for p in svg.findall(".//s:path[@data-fk]", NS)} == fks, f"FK mismatch: {stem}"
        print(f"PASS {stem}: {len(tables)} tables, {sum(map(len, tables.values()))} columns, {len(fks)} FKs")
    for stem in ("01-system-overview", "02-postgresql-schema", "03-desktop-sqlite-schema"):
        root = ET.parse(ART / f"{stem}.svg").getroot()
        png = (ART / f"{stem}.png").read_bytes()
        assert png[:8] == b"\x89PNG\r\n\x1a\n", f"Invalid PNG: {stem}"
        assert struct.unpack(">II", png[16:24]) == (int(root.attrib["width"]), int(root.attrib["height"])), f"PNG/SVG size mismatch: {stem}"
    print(f"PASS: {total} columns covered; 3 SVGs and 3 PNGs present. No persistent database opened.")


if __name__ == "__main__":
    _check()
