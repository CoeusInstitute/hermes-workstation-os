"""Dumps Hermes's own help for its settings, for the Workstation's Settings tab. Read-only toward Hermes; prints one JSON
document on stdout:
  comments   dotted config key -> the explanation Hermes's source gives for it (hermes_cli/config_defaults.py)
  env        environment variable -> description, prompt, link, whether it is a secret, category
  providers  model providers -> name, how they sign in, the variables that hold their key
Run with Hermes's interpreter: <checkout>/venv/Scripts/python.exe scripts/dump-hermes-help.py <checkout>

A comment is attached to a key only when the source makes the link plain: it sits on the key's own line, or directly above
it, or it starts with the name of a key in the same block ("journal_mode: SQLite journal mode ..."). A wrong explanation
is worse than none, so anything else is dropped."""
import io, json, re, sys, tokenize
from pathlib import Path

try:
    import hermes_bootstrap  # noqa: F401 - activates Hermes PM-managed site-packages when present
except ImportError:
    pass

checkout = Path(sys.argv[1])
sys.path.insert(0, str(checkout))
source = (checkout / "hermes_cli" / "config_defaults.py").read_text(encoding="utf-8")


def flatten(doc, prefix="", out=None):
    out = set() if out is None else out
    if isinstance(doc, dict):
        for name, value in doc.items():
            key = f"{prefix}.{name}" if prefix else str(name)
            out.add(key)
            flatten(value, key, out)
    return out


def config_comments(text: str, known: set) -> dict:
    tokens = list(tokenize.generate_tokens(io.StringIO(text).readline))
    start = next(i for i, t in enumerate(tokens) if t.type == tokenize.NAME and t.string == "DEFAULT_CONFIG" and t.start[1] == 0)
    eq = next(j for j in range(start + 1, len(tokens)) if tokens[j].type == tokenize.OP and tokens[j].string == "=")
    out: dict[str, list[str]] = {}
    path: list[str] = []          # the keys of the dicts we are inside
    opened: list[bool] = []       # for each open bracket: did it open a dict that pushed a key onto `path`
    block: list[str] = []         # comment lines waiting for the next key
    last_key = None
    line_key: dict[int, str] = {}  # source line -> the first key that starts on it
    NAMED = re.compile(r"^([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)*)\s*(?::|—|–|\s-\s)\s*(.*)$")

    def attach(target: str, line: str):
        if target in known and line.strip():
            out.setdefault(target, []).append(line.strip())

    def place(lines: list[str], key: str, here: list[str]):
        """Split a block where a line starts with the name of a key in this block; the unnamed start belongs to `key`."""
        target = ".".join(here + [key])
        for line in lines:
            m = NAMED.match(line)
            if m:
                name = m.group(1)
                # a key inside the section this comment sits above, or a sibling of it
                for candidate in (".".join(here + [key, name]), ".".join(here + [name])):
                    if candidate in known:
                        target, line = candidate, m.group(2)
                        break
            attach(target, line)

    i = eq + 1
    depth = 0
    while i < len(tokens):
        tok = tokens[i]
        if tok.type == tokenize.OP and tok.string in "{[(":
            pushed = tok.string == "{" and last_key is not None and tokens[i - 1].string == ":"
            if pushed:
                path.append(last_key)
            opened.append(pushed)
            depth += 1
            last_key = None
        elif tok.type == tokenize.OP and tok.string in "}])":
            depth -= 1
            if opened.pop():
                path.pop()
            block = []
            last_key = None
            if depth == 0:
                break
        elif tok.type == tokenize.COMMENT:
            raw = tok.string.lstrip("#")
            body = raw.strip()
            if tok.start[0] in line_key:
                attach(line_key[tok.start[0]], body)                  # on a key's own line: about that key
            elif not tok.line.lstrip().startswith("#") or raw.startswith("   "):
                pass                                                  # after a closing bracket, or an indented example: no clear owner
            elif body and not set(body) <= set("─-=#*~ "):
                block.append(body)
        elif tok.type == tokenize.STRING and tokens[i + 1].type == tokenize.OP and tokens[i + 1].string == ":" and opened and (tokens[i - 1].string in "{," or tokens[i - 1].type in (tokenize.NL, tokenize.COMMENT, tokenize.NEWLINE)):
            key = tok.string.strip("\"'")
            if block:
                place(block, key, list(path))
            block = []
            last_key = key
            line_key.setdefault(tok.start[0], ".".join(path + [key]))
        i += 1
    return {key: re.sub(r"\s+", " ", " ".join(lines)).strip() for key, lines in out.items()}


from hermes_cli.config_defaults import DEFAULT_CONFIG, OPTIONAL_ENV_VARS
from hermes_cli.auth import PROVIDER_REGISTRY

env = {}
for name, info in dict(OPTIONAL_ENV_VARS).items():
    info = dict(info) if isinstance(info, dict) else {}
    env[name] = {k: info.get(k) for k in ("description", "prompt", "url", "password", "category", "advanced") if info.get(k) not in (None, "")}
providers = [{"slug": slug, "name": getattr(p, "name", slug), "auth": getattr(p, "auth_type", ""), "env": list(getattr(p, "api_key_env_vars", ()) or ())} for slug, p in PROVIDER_REGISTRY.items()]
json.dump({"comments": config_comments(source, flatten(DEFAULT_CONFIG)), "env": env, "providers": providers}, sys.stdout, ensure_ascii=False)
