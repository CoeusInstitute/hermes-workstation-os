"""Validate skill hub and reference budgets and links without loading content into chat."""
from pathlib import Path
import json
import re
import sys


def validate(hub: str, files: dict[str, str]) -> list[str]:
    errors = []
    if len(hub.encode("utf-8")) > 6000:
        errors.append("hub exceeds 6000 bytes")
    description = re.search(r'^description:\s*["\']?([^\r\n]+)', hub, re.M)
    if not description or len(description[1].rstrip("\"'")) > 60:
        errors.append("description missing or over 60 chars")
    for ref in set(re.findall(r"references/[a-z0-9-]+\.md", hub)):
        if ref not in files:
            errors.append(f"missing {ref}")
    for name, text in files.items():
        if len(text.encode("utf-8")) > 14000:
            errors.append(f"{name} exceeds 14000 bytes")
    return errors


def discover_roots() -> list[Path]:
    this_skill = Path(__file__).resolve().parents[1]
    parent = this_skill.parent
    roots = [this_skill]
    for sibling in ("hermes-workstation-shell", "hermes-workstation-doctor"):
        for cand in (
            parent / sibling,
            parent.parent / "software-development" / sibling,
            parent.parent / "workstation" / sibling,
        ):
            if (cand / "SKILL.md").exists() and cand not in roots:
                roots.append(cand)
                break
    return roots


def main() -> None:
    if "--self-test" in sys.argv:
        small = "---\nname: test\ndescription: Use when testing. Verify bounds.\n---\n"
        assert not validate(small, {})
        assert "hub exceeds 6000 bytes" in validate(small + "x" * 6001, {})
        assert "missing references/absent.md" in validate(small + "\nreferences/absent.md", {})
        assert any("14000" in e for e in validate(small, {"references/large.md": "x" * 14001}))
        print("Positive controls passed: oversize hub, oversize branch, missing branch rejected")

    rows = []
    for root in discover_roots():
        hub = (root / "SKILL.md").read_bytes().decode("utf-8")
        paths = sorted((root / "references").glob("*.md")) if (root / "references").exists() else []
        files = {f"references/{p.name}": p.read_bytes().decode("utf-8") for p in paths}
        errors = validate(hub, files)
        rows.append(
            {
                "skill": root.name,
                "hub_bytes": len(hub.encode("utf-8")),
                "branches": len(files),
                "max_branch_bytes": max((len(t.encode("utf-8")) for t in files.values()), default=0),
                "errors": errors,
            }
        )
    print(json.dumps(rows, indent=2))
    if any(r["errors"] for r in rows):
        raise SystemExit(1)


if __name__ == "__main__":
    main()
