"""Mirror lessons from Hermes skills into a notes folder (for example an Obsidian vault folder).

Source of truth stays in the skills: the lessons-learned topic files (references/*.md) and each
other skill's Pitfalls section. This writes one generated note per source plus a hub note,
"Lessons Learned.md". Dry run by default; --apply writes. It only overwrites or removes notes
carrying its own marker, so a hand-written note in the folder is never touched, and it refuses to
write anywhere outside --vault-dir. Standard library only.

  python vault_mirror.py --skills-dir <HERMES_HOME>/skills --vault-dir "<notes folder>" [--apply]
  python vault_mirror.py --self-test

Skills whose frontmatter says `sensitivity: restricted` or `sensitivity: confidential`, and skills
named with --exclude, are left out. When the skills folder holds a `.usage.json` usage record,
only skills the agent created or patched are mirrored and archived ones are skipped; without it,
every skill with a Pitfalls section is mirrored.
shortcut: no per-lesson dates (skills store rules undated); a note records when its source last
changed. Upgrade to a first-seen ledger if a dated log is wanted.
"""
import argparse
import datetime
import glob
import json
import os
import re
import shutil
import tempfile

MARK = "generated_by: lessons-learned/scripts/vault_mirror.py"
HUB = "Lessons Learned.md"
SENSITIVE_RE = re.compile(r"^sensitivity:\s*(?:restricted|confidential)\b", re.M | re.I)
SECRET_RE = re.compile(r"\b\d{3}-\d{2}-\d{4}\b|sk-[A-Za-z0-9]{20,}|password\s*[:=]\s*\S")
# Stable note names for the shipped topics; any other references/*.md is named from its first heading.
TOPIC_LABELS = {
    "windows-shell": "Windows Shell",
    "verification-and-reporting": "Verification and Reporting",
    "file-edits": "File Edits",
    "app-debugging": "App Behaviour Debugging",
    "delegation": "Delegation",
    "node-npm": "Node and npm",
    "web-page-reading": "Web Page Reading",
    "web-ui-layout": "Web UI Layout",
    "generated-content-pipelines": "Generated Content Pipelines",
    "ci-and-scheduled-automation": "CI and Scheduled Automation",
}


def read(p):
    with open(p, encoding="utf-8", errors="replace") as f:
        return f.read()


def mtime_day(p):
    return datetime.date.fromtimestamp(os.path.getmtime(p)).isoformat()


def hidden(rel):
    """Folders starting with a dot (.archive, .hub) hold no live lessons."""
    return any(part.startswith(".") for part in rel.replace(os.sep, "/").split("/")[:-1])


def target(vault, name):
    """Absolute path of a note, refusing any name that would land outside the vault folder."""
    root = os.path.normcase(os.path.realpath(vault))
    p = os.path.realpath(os.path.join(vault, name))
    if os.path.normcase(os.path.dirname(p)) != root:
        raise ValueError(f"refusing to write outside --vault-dir: {name!r}")
    return p


def find_topics(skills_dir):
    """Every topic file of the lessons-learned skill, so new topics mirror automatically."""
    pattern = os.path.join(skills_dir, "**", "lessons-learned", "references")
    for d in sorted(glob.glob(pattern, recursive=True)):
        if hidden(os.path.relpath(os.path.join(d, "x"), skills_dir)):
            continue
        topics = []
        for p in sorted(glob.glob(os.path.join(d, "*.md"))):
            stem = os.path.basename(p)[:-3]
            label = TOPIC_LABELS.get(stem)
            if not label:
                m = re.match(r"\A#\s+([^\r\n]+)", read(p)[:400])
                label = re.sub(r'[\\/:*?"<>|]', " ", m.group(1)).strip() if m else stem.replace("-", " ").title()
            topics.append((stem, label, p))
        return topics
    return []


def pitfalls(text):
    """Body of the first Pitfalls section, bounded by the next heading of the same or higher level."""
    m = re.search(r"^(#+) [^\n]*Pitfalls[^\n]*\n", text, re.M)
    if not m:
        return ""
    rest = text[m.end():]
    end = re.search(r"^#{1,%d} " % len(m.group(1)), rest, re.M)
    return (rest[: end.start()] if end else rest).strip()


def note(title, source, changed, body):
    n = len(re.findall(r"^- ", body, re.M))
    head = (
        f'---\ntitle: "{title}"\nsource: "{source}"\nupdated: "{changed}"\n{MARK}\n'
        'tags:\n  - "lessons"\n---\n\n'
        f"# {title}\n\n"
        f"> [!info] Generated copy\n> Source: {source} (last changed {changed}). "
        "Edit the skill, not this note; rerun the mirror to refresh. Hub: [[Lessons Learned]].\n\n"
    )
    return head + body.strip() + "\n", n


def build(skills_dir, exclude=()):
    usage_path = os.path.join(skills_dir, ".usage.json")
    usage = json.loads(read(usage_path)) if os.path.exists(usage_path) else {}
    out, hub_topics, hub_skills = {}, [], []
    ll = usage.get("lessons-learned", {})
    for stem, label, p in find_topics(skills_dir):
        body = re.sub(r"\A# [^\n]*\n", "", read(p)).strip()
        if not re.search(r"^- ", body, re.M):
            continue
        title = f"Lessons - {label}"
        changed = max(mtime_day(p), (ll.get("last_patched_at") or "")[:10])
        out[title + ".md"], n = note(title, f"skill lessons-learned, references/{stem}.md", changed, body)
        hub_topics.append((title, n))
    seen = set()
    for p in sorted(glob.glob(os.path.join(skills_dir, "**", "SKILL.md"), recursive=True)):
        rel = os.path.relpath(p, skills_dir).replace(os.sep, "/")
        if "/" not in rel:
            continue
        name = rel.split("/")[-2]
        u = usage.get(name, {})
        # stale = idle but still installed and loadable, so its lessons are live; only archived/hidden/duplicate are out
        if hidden(rel) or name in exclude or name in seen or u.get("state") == "archived":
            continue
        if usage and not (u.get("created_by") in ("agent", "learn") or (u.get("patch_count") or 0) > 0):
            continue
        raw = read(p)
        if SENSITIVE_RE.search(raw[:1500]):
            continue
        body = pitfalls(raw)
        if not re.search(r"^- ", body, re.M):
            continue
        seen.add(name)
        title = f"Lessons - {name}"
        changed = (u.get("last_patched_at") or u.get("created_at") or mtime_day(p))[:10]
        out[title + ".md"], n = note(title, f"skill {name}, Pitfalls section", changed, body)
        hub_skills.append((title, n))
    total = sum(n for _, n in hub_topics + hub_skills)
    out[HUB] = (
        f"---\ntitle: \"Lessons Learned\"\n{MARK}\ntags:\n  - \"lessons\"\n---\n\n# Lessons Learned\n\n"
        f"{total} lessons from errors and failed methods, copied from the skills that hold them. "
        "A lesson is filed once, in the skill that loads when the same task comes up again; these notes are "
        "the readable copy.\n\n## Lessons no single skill owns\n\n"
        + "".join(f"- [[{t}]] ({n})\n" for t, n in hub_topics)
        + "\n## Lessons by skill\n\n"
        + "".join(f"- [[{t}]] ({n})\n" for t, n in hub_skills)
    )
    return out, total


def run(skills_dir, vault_dir, apply=False, exclude=(), quiet=True):
    """Bring the vault folder in line with the skills. Writes only files whose content changed."""
    if not os.path.isdir(skills_dir):
        raise SystemExit(f"--skills-dir is not a folder: {skills_dir}")
    out, total = build(skills_dir, exclude)
    counted = sum(len(re.findall(r"^- ", t, re.M)) for k, t in out.items() if k != HUB)
    if counted != total:  # every parsed lesson must be in exactly one note
        raise RuntimeError(f"lesson count mismatch: {counted} != {total}")
    for name, text in out.items():
        if SECRET_RE.search(text):
            raise SystemExit(f"refusing to mirror {name}: it contains a secret-shaped value")
    paths = {name: target(vault_dir, name) for name in out}
    blocked = [n for n, p in paths.items() if os.path.exists(p) and MARK not in read(p)]
    say = (lambda *a: None) if quiet else print
    say(f"{len(out)} notes, {total} lessons; hand-written notes left alone: {blocked or 'none'}")
    if not apply:
        for name, text in sorted(out.items()):
            say(f"  would write {name} ({len(text.encode('utf-8'))} bytes)")
        return {"notes": len(out), "lessons": total, "changed": 0, "removed": [], "blocked": blocked}
    os.makedirs(vault_dir, exist_ok=True)
    changed = 0
    for name, text in out.items():
        p, data = paths[name], text.encode("utf-8")
        if name in blocked or (os.path.exists(p) and open(p, "rb").read() == data):
            continue
        fd, tmp = tempfile.mkstemp(prefix=".mirror-", dir=os.path.dirname(p))
        try:
            with os.fdopen(fd, "wb") as f:
                f.write(data)
            os.replace(tmp, p)
        finally:
            if os.path.exists(tmp):
                os.unlink(tmp)
        changed += 1
    # a generated note whose source was removed, archived or lost its Pitfalls would otherwise linger
    stale = [f for f in sorted(os.listdir(vault_dir)) if f.endswith(".md") and f not in out
             and os.path.isfile(target(vault_dir, f)) and MARK in read(target(vault_dir, f))]
    for f in stale:
        os.remove(target(vault_dir, f))
    say(f"changed {changed}; removed generated notes whose source is gone: {stale or 'none'}")
    return {"notes": len(out), "lessons": total, "changed": changed, "removed": stale, "blocked": blocked}


def self_test():
    """Exercise the mirror end to end in a temp folder; touches nothing else."""
    root = tempfile.mkdtemp(prefix="vault-mirror-test-")
    try:
        skills, vault = os.path.join(root, "skills"), os.path.join(root, "vault")

        def put(rel, text, base=skills):
            p = os.path.join(base, rel)
            os.makedirs(os.path.dirname(p), exist_ok=True)
            with open(p, "w", encoding="utf-8", newline="\n") as f:
                f.write(text)
            return p

        pit = "# S\n\n## Pitfalls\n\n- **Rule.** Why: x. Fix: y.\n\n## Next\n\n- not a lesson\n"
        put("harness/lessons-learned/SKILL.md", "# Lessons Learned\n\n- index line\n")
        topic = put("harness/lessons-learned/references/windows-shell.md", "# Windows\n\n- **A.** a\n- **B.** b\n")
        put("dev/tool-a/SKILL.md", pit)
        put("dev/tool-b/SKILL.md", pit)
        put("dev/private/SKILL.md", "---\nname: private\nsensitivity: restricted\n---\n" + pit)
        put("dev/skip-me/SKILL.md", pit)
        put(".archive/old/SKILL.md", pit)
        hand = put("Lessons - tool-b.md", "hand-written\n", base=vault)

        r = run(skills, vault)
        assert r["lessons"] == 5 and r["changed"] == 0, r  # A, B, tool-a, tool-b, skip-me (not excluded yet)
        assert sorted(os.listdir(vault)) == ["Lessons - tool-b.md"], "a dry run wrote files"
        r = run(skills, vault, apply=True, exclude={"skip-me"})
        names = sorted(os.listdir(vault))
        assert names == sorted([HUB, "Lessons - Windows Shell.md", "Lessons - tool-a.md", "Lessons - tool-b.md"]), names
        assert read(hand) == "hand-written\n" and r["blocked"] == ["Lessons - tool-b.md"], r
        assert "not a lesson" not in read(os.path.join(vault, "Lessons - tool-a.md"))
        assert run(skills, vault, apply=True, exclude={"skip-me"})["changed"] == 0, "rerun is not idempotent"

        put(".usage.json", json.dumps({"tool-a": {"created_by": "agent"}, "tool-b": {"state": "archived"}}))
        os.remove(topic)
        r = run(skills, vault, apply=True, exclude={"skip-me"})
        assert r["removed"] == ["Lessons - Windows Shell.md"] and r["lessons"] == 1, r
        assert os.path.exists(hand), "a hand-written note was removed"

        for bad in ("../escape.md", os.path.join(root, "elsewhere.md")):
            try:
                target(vault, bad)
                raise AssertionError(f"target() accepted {bad!r}")
            except ValueError:
                pass
        os.remove(os.path.join(skills, ".usage.json"))
        put("dev/leaky/SKILL.md", "# L\n\n## Pitfalls\n\n- password: hunter2\n")
        try:
            run(skills, vault, apply=True)
            raise AssertionError("a secret-shaped value was mirrored")
        except SystemExit:
            pass
        assert not os.path.exists(os.path.join(root, "escape.md"))
    finally:
        shutil.rmtree(root, ignore_errors=True)
    print("self-test passed")
    return 0


def main(argv=None):
    ap = argparse.ArgumentParser(description="Mirror Hermes skill lessons into a notes folder.")
    ap.add_argument("--skills-dir", help="the Hermes skills folder, e.g. <HERMES_HOME>/skills")
    ap.add_argument("--vault-dir", help="the notes folder to write; nothing outside it is touched")
    ap.add_argument("--apply", action="store_true", help="write the notes; without it this is a dry run")
    ap.add_argument("--exclude", action="append", default=[], metavar="SKILL", help="leave a skill out (repeatable)")
    ap.add_argument("--self-test", action="store_true", help="run the built-in test in a temp folder and exit")
    a = ap.parse_args(argv)
    if a.self_test:
        return self_test()
    if not (a.skills_dir and a.vault_dir):
        ap.error("--skills-dir and --vault-dir are both required")
    run(a.skills_dir, a.vault_dir, apply=a.apply, exclude=set(a.exclude), quiet=False)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
