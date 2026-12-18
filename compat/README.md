# Optional backend compatibility for source maintainers

Workstation runs without this patch. The stock Hermes revision below does not pass tuning to the ElevenLabs SDK or send live background review start/end events. A saved slider is not proof of synthesis. A final `review.summary` is not proof of a live review indicator.

**Do not apply this to an installed Hermes, a managed environment or Desktop.** No setup command does so. This is a proposed upstream change for someone who separately maintains a source fork. It contains no private plugin, vault logic, credentials or review policy. It preserves existing review summaries, selection and delivery, and leaves SDK defaults alone when settings are absent. The existing model and provider still control which values have an effect.

Base: [NousResearch/hermes-agent at 05862f9e4026d618495db4df3da047d9c23c54f2](https://github.com/NousResearch/hermes-agent/commit/05862f9e4026d618495db4df3da047d9c23c54f2). The context in the patch is covered by [the upstream MIT license](../vendor/hermes-shared/LICENSE). The UI install is separate. Never downgrade a working installation to this base.

1. Inspect the user's actual version for `voice_settings` in **both** `speech/synthesis/providers.py` and `streaming.py`, and for `status.update` events with `review_start` and `review_end` in the gateway and review worker. Prefer stock support when present. If absent, report the two limits; a normal installer stops here.
2. Only for an explicitly authorized upstream development task, use a clean disposable source tree at the exact base, with its development dependencies and ElevenLabs SDK. Review [the patch](hermes-review-voice.patch). From that tree, use the OS clone's absolute path:

```powershell
$compat = 'C:\Projects\hermes-workstation-os\compat'
if ((git rev-parse HEAD) -ne '05862f9e4026d618495db4df3da047d9c23c54f2' -or (git status --porcelain)) { throw 'Wrong source revision or local changes' }
git apply --check "$compat\hermes-review-voice.patch"
if ($LASTEXITCODE) { throw 'Not applicable. Do not force.' }
git apply "$compat\hermes-review-voice.patch"
if ($LASTEXITCODE) { throw 'Stop and inspect the tree.' }
python -B "$compat\check_backend.py"
if ($LASTEXITCODE) { throw 'Backend check failed.' }
```

3. The check imports the patched packages from the current directory and asserts their paths. It exercises the real SDK settings object with a mocked audio transport and a synthetic local session callback with a mocked worker. It does not pay for audio or trigger a live review. Run the fork's normal tests. Verify both voice paths with a consenting user and verify a real background review in an isolated development gateway before adoption. Never simulate a review with a timer.
4. To undo only this change in the disposable tree, run `git apply --reverse --check "$compat\hermes-review-voice.patch"` and, only on success, `git apply --reverse "$compat\hermes-review-voice.patch"`; inspect `git diff`. For any other version re-evaluate the upstream interfaces instead of forcing a context match.
