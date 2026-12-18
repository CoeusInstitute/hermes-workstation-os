"""Offline contract checks. Run from a disposable, patched Hermes source tree with its dependencies."""
import sys
from typing import cast
import tempfile
from pathlib import Path
from types import SimpleNamespace as Obj
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path.cwd()))
from agent import background_review as review
from gateway.run_turn_runner import TurnRunner, Platform
from gateway import run_turn_runner
from speech.synthesis import providers, streaming
from tools import tts_tool

for module in (providers, streaming, run_turn_runner, review):
    assert Path(module.__file__).resolve().is_relative_to(Path.cwd().resolve()), 'Wrong Hermes checkout'
tuning = getattr(providers, '_elevenlabs_tuning', None)
assert callable(tuning), 'Requires voice settings support in the checked-out source'
assert not tuning({}, {})
assert not tuning({'stability': 'nan', 'style': True, 'speed': 'bad'}, {})
assert tuning({}, {'speed': 5})['voice_settings'].speed == 1.2
section = {'stability': '0.3', 'style': 2, 'similarity_boost': -1, 'speed': .8, 'use_speaker_boost': False}
config = {'elevenlabs': section, 'speed': 1.1}
convert = Mock(return_value=[b'example'])
client = Obj(text_to_speech=Obj(convert=convert))
with tempfile.TemporaryDirectory() as folder, patch.object(tts_tool, '_import_elevenlabs', return_value=lambda **kw: client), \
        patch.object(providers, '_require_key', return_value='test'), patch.object(streaming, '_resolve_key', return_value='test'):
    output = Path(folder) / 'sample.mp3'
    providers._generate_elevenlabs('example', str(output), config)
    assert output.read_bytes() == b'example'
    assert list(streaming.ElevenLabsStreamer(config, section).stream('example')) == [b'example']
    assert [call.kwargs['output_format'] for call in convert.call_args_list] == ['mp3_44100_128', 'pcm_24000']
    for call in convert.call_args_list:
        v = call.kwargs['voice_settings']
        assert (v.stability, v.style, v.similarity_boost, v.speed, v.use_speaker_boost) == (.3, 1, 0, .8, False)
print('PASS: configured and absent voice settings, both paths, SDK transport mocked')

publish = Mock()
authority = Obj(sessions={'test': Obj(event_stream=Obj(publish=publish))})
runner = Obj(_approval_owner=(authority, 'test', 1), _ctx=Obj(source=Obj(platform=Platform.LOCAL)))
send, _ = TurnRunner._make_bg_review_callbacks(cast(TurnRunner, runner))
agent = Obj(background_review_callback=send)
for failure in (None, RuntimeError('control')):
    publish.reset_mock()
    with patch.object(review, '_run_review_in_thread', side_effect=failure) as work:
        target, _ = review.spawn_background_review_thread(agent, [], review_memory=True, task_cfg={})
        try:
            target()
            assert failure is None
        except RuntimeError as exc:
            assert exc is failure
        work.assert_called_once()
    assert [call.args[1]['kind'] for call in publish.call_args_list] == ['review_start', 'review_end']
    assert all(call.args[0] == 'test' and call.kwargs['event_type'] == 'status.update' for call in publish.call_args_list)
runner._approval_owner = None
assert not hasattr(TurnRunner._make_bg_review_callbacks(cast(TurnRunner, runner))[0], 'review_status')
print('PASS: local review status on completion and error; no owner means no status')
