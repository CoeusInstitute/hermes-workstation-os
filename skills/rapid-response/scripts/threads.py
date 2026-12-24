"""Rapid Response threads, read only. No argument: one line per thread. An id or words of a title: that thread."""
import json
import os
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding='utf-8', errors='replace')
store = Path(os.environ.get('HERMES_HOME') or Path(os.environ['LOCALAPPDATA']) / 'hermes') / 'workstation' / 'rapid-ask.json'
if not store.exists():
    sys.exit(f'no Rapid Response threads yet ({store})')
doc = json.loads(store.read_text(encoding='utf-8'))
tabs = doc.get('tabs', [])
wanted = ' '.join(sys.argv[1:]).strip().lower()
if not wanted:
    for t in tabs:
        print(f"{'*' if t['id'] == doc.get('activeTabId') else ' '} {t['id']} | {t.get('title')} | {len(t.get('messages', []))} messages | {t.get('model')} | {t.get('updatedAt')}")
    sys.exit()
hits = [t for t in tabs if t['id'].lower() == wanted] or [t for t in tabs if wanted in (t.get('title') or '').lower()]
if not hits:
    sys.exit(f'no thread matches "{wanted}"; run without an argument for the list')
for t in hits:
    print(f"# {t.get('title')} ({t['id']})")
    for m in t.get('messages', []):
        print(f"\n[{m.get('role')}{' ' + m['model'] if m.get('model') else ''}] {m.get('content')}")
