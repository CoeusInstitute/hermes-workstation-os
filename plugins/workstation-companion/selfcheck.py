"""Offline self-check for the workstation-companion plugin. Never touches a running gateway.

    python selfcheck.py            # logic checks with fake modules (any Python 3.10+)
    <hermes python> selfcheck.py --hermes   # also report what THIS Hermes install supports (read-only imports)

Exit 0 = every logic check passed. The --hermes report is information, not a pass/fail gate.
"""
from __future__ import annotations

import asyncio
import functools
import importlib.util
import os
import sys
import tempfile
import types
from contextvars import ContextVar
from decimal import Decimal
from pathlib import Path

sys.dont_write_bytecode = True  # never leave a __pycache__ beside the plugin source

HERE = Path(__file__).resolve().parent
FAILS: list[str] = []


def check(name: str, cond: bool) -> None:
    print(("ok   " if cond else "FAIL ") + name)
    if not cond:
        FAILS.append(name)


def load():
    spec = importlib.util.spec_from_file_location("wsc_under_test", HERE / "__init__.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def fake_modules():
    """Minimal stand-ins shaped like the Hermes internals the plugin wraps."""
    calls = {"convert": [], "orig_file": 0, "orig_stream": 0, "published": []}

    class VoiceSettings:
        def __init__(self, **kw):
            self.kw = kw

    el = types.ModuleType("elevenlabs")
    el.VoiceSettings = VoiceSettings

    class Client:
        def __init__(self, **kw):
            self.text_to_speech = self

        def convert(self, **kw):
            calls["convert"].append(kw)
            if kw.get("text") == "boom":
                raise RuntimeError("provider down")
            return iter([b"a", b"b"])

    sp = types.ModuleType("speech.synthesis.providers")
    sp.DEFAULT_ELEVENLABS_VOICE_ID = "v"
    sp.DEFAULT_ELEVENLABS_MODEL_ID = "m"
    sp.DEFAULT_ELEVENLABS_STREAMING_MODEL_ID = "sm"
    sp._require_key = lambda *a: "k"
    sp._elevenlabs_environment_kwargs = lambda section: {}
    sp._origin = lambda: types.SimpleNamespace(_import_elevenlabs=lambda: Client)

    def _generate_elevenlabs(text, output_path, tts_config):
        calls["orig_file"] += 1
        return "stock"

    sp._generate_elevenlabs = _generate_elevenlabs
    tt = types.ModuleType("tools.tts_tool")
    tt._generate_elevenlabs = _generate_elevenlabs
    tt._import_elevenlabs = lambda: Client
    st = types.ModuleType("speech.synthesis.streaming")
    st._resolve_key = lambda *a: "k"

    class ElevenLabsStreamer:
        def __init__(self, section, tts_config=None):
            self.section, self.tts_config = section, tts_config

        def stream(self, text):
            calls["orig_stream"] += 1
            yield b"stock"

    st.ElevenLabsStreamer = ElevenLabsStreamer
    synth = types.ModuleType("speech.synthesis")
    synth.providers, synth.streaming = sp, st
    speech = types.ModuleType("speech")
    speech.synthesis = synth
    tools = types.ModuleType("tools")
    tools.tts_tool = tt

    br = types.ModuleType("agent.background_review")

    def spawn_background_review_thread(agent, messages_snapshot, *a, **k):
        return (lambda: calls.setdefault("ran", True)), "prompt"

    br.spawn_background_review_thread = spawn_background_review_thread

    class Stream:
        def publish(self, sid, payload, event_type=None, execution=None):
            calls["published"].append((sid, payload["kind"], event_type))

    authority = types.SimpleNamespace(sessions={"s1": types.SimpleNamespace(event_stream=Stream())})

    class TurnRunner:
        _approval_owner = (authority, "s1")
        _ctx = types.SimpleNamespace(source=types.SimpleNamespace(platform="local"))

        def _make_bg_review_callbacks(self):
            return (lambda *a: None), (lambda: None)

    rtr = types.ModuleType("gateway.run_turn_runner")
    rtr.TurnRunner = TurnRunner
    mods = {"elevenlabs": el, "speech": speech, "speech.synthesis": synth, "speech.synthesis.providers": sp,
            "speech.synthesis.streaming": st, "tools": tools, "tools.tts_tool": tt,
            "agent.background_review": br, "gateway.run_turn_runner": rtr}
    return mods, calls, sp, st, br, rtr


def logic_checks() -> None:
    saved = {k: sys.modules.get(k) for k in ("elevenlabs", "speech", "speech.synthesis", "speech.synthesis.providers",
                                              "speech.synthesis.streaming", "tools", "tools.tts_tool",
                                              "agent.background_review", "gateway.run_turn_runner")}
    mods, calls, sp, st, br, rtr = fake_modules()
    sys.modules.update(mods)
    try:
        wsc = load()
        k = wsc.voice_settings_kwargs
        check("clamps and drops invalid values", k({"stability": 7, "similarity_boost": "x", "style": -1, "speed": 9,
                                                   "use_speaker_boost": "yes"}) == {"stability": 1.0, "style": 0.0, "speed": 1.2})
        check("empty config yields no settings", k({}) == {} and k(None, None) == {})
        check("tts.speed is the fallback speed", k({}, {"speed": 0.9}) == {"speed": 0.9})
        check("boolean is not a number", k({"stability": True}) == {})

        check("voice hook installs on both paths", wsc.install_voice_settings() == "file: active, stream: active")
        check("voice hook is idempotent", wsc.install_voice_settings() == "file: active, stream: active")
        out = Path(tempfile.gettempdir()) / ("wsc-selfcheck-%d.tmp" % os.getpid())  # never beside the plugin source
        try:
            r = sp._generate_elevenlabs("hi", str(out), {"elevenlabs": {"stability": 0.4}})
            check("file path forwards voice_settings", r == str(out) and calls["convert"][-1]["voice_settings"].kw == {"stability": 0.4}
                  and out.read_bytes() == b"ab")
        finally:
            out.unlink(missing_ok=True)
        check("file path without settings stays stock", sp._generate_elevenlabs("hi", "x.mp3", {"elevenlabs": {}}) == "stock")
        before = calls["orig_file"]
        check("file path failure falls back to stock", sp._generate_elevenlabs("boom", "x.mp3", {"elevenlabs": {"style": 0.2}}) == "stock"
              and calls["orig_file"] == before + 1)
        s = st.ElevenLabsStreamer({"speed": 1.1})
        check("stream path forwards voice_settings", list(s.stream("hi")) == [b"a", b"b"]
              and calls["convert"][-1]["voice_settings"].kw == {"speed": 1.1} and calls["convert"][-1]["output_format"] == "pcm_24000")
        check("stream path without settings stays stock", list(st.ElevenLabsStreamer({}).stream("hi")) == [b"stock"])
        check("stream failure before audio falls back", list(st.ElevenLabsStreamer({"style": 0.3}).stream("boom")) == [b"stock"])

        check("review hook installs", wsc.install_review_status(0) == "active")
        check("review hook is idempotent", wsc.install_review_status(0) == "active")
        runner = rtr.TurnRunner()
        send, _release = runner._make_bg_review_callbacks()
        agent = types.SimpleNamespace(background_review_callback=send, session_id="s1")
        target, prompt = br.spawn_background_review_thread(agent, [])
        target()
        check("review emits start then end on the local stream", prompt == "prompt" and calls.get("ran") is True
              and calls["published"] == [("s1", "review_start", "status.update"), ("s1", "review_end", "status.update")])
        calls["published"].clear()
        br.spawn_background_review_thread(types.SimpleNamespace(background_review_callback=None, session_id="zz"), [])[0]()
        check("no owner, no event, no error", calls["published"] == [])

        # Controls: native support and foreign wraps must leave stock functions alone.
        mods2, _c2, sp2, _st2, br2, _r2 = fake_modules()
        src = types.ModuleType("agent.background_review")
        src.spawn_background_review_thread = br2.spawn_background_review_thread
        src.spawn_background_review_thread._other_review_enhanced = True
        mods2["agent.background_review"] = src
        sp2._generate_elevenlabs._other_voice_settings = True
        sys.modules.update(mods2)
        wsc2 = load()
        check("skips when another plugin wraps review", wsc2.install_review_status(0).startswith("skipped"))
        check("skips file path wrapped by another plugin", "file: skipped" in wsc2.install_voice_settings())
        # Control: native support that sits in a helper, as compat/hermes-review-voice.patch writes it, must be seen.
        native_src = Path(tempfile.gettempdir()) / ("wsc_native_%d.py" % os.getpid())
        native_src.write_text("def _elevenlabs_tuning(section, config):\n    return {'voice_settings': None}\n", encoding="utf-8")
        try:
            mods4, _c4, sp4, _st4, _br4, _r4 = fake_modules()
            spec = importlib.util.spec_from_file_location("speech.synthesis.providers", native_src)
            real = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(real)
            for key, val in vars(sp4).items():
                if not key.startswith("__"):
                    setattr(real, key, val)
            mods4["speech.synthesis.providers"] = real
            mods4["speech.synthesis"].providers = real
            sys.modules.update(mods4)
            check("native support in a helper leaves both paths stock", load().install_voice_settings() == "file: native, stream: native")
        finally:
            native_src.unlink(missing_ok=True)
        for name in ("agent.background_review", "speech.synthesis.providers", "speech.synthesis.streaming", "tools.tts_tool"):
            sys.modules.pop(name, None)
        sys.modules["speech.synthesis"] = types.ModuleType("speech.synthesis")
        wsc3 = load()
        check("missing modules report unsupported, never raise",
              wsc3.install_review_status(0).startswith("unsupported") and wsc3.install_voice_settings().startswith("unsupported"))
    finally:
        for name, mod in saved.items():
            if mod is None:
                sys.modules.pop(name, None)
            else:
                sys.modules[name] = mod


COST_NAMES = ("agent.usage_pricing", "agent.aux_accounting", "providers", "gateway.session_llm_oneshot",
              "gateway.session_tui_reads")


def module_from_source(name: str, text: str):
    """A module loaded from a real file, for the checks that read source to detect native support."""
    path = Path(tempfile.gettempdir()) / ("wsc_%s_%d.py" % (name.replace(".", "_"), os.getpid()))
    path.write_text(text, encoding="utf-8")
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod, path


def fake_cost_modules():
    """Stand-ins shaped like the pricing and one-shot seams the cost hook wraps."""
    from dataclasses import dataclass

    @dataclass(frozen=True)
    class CostResult:
        amount_usd: object
        status: str
        source: str
        label: str
        fetched_at: object = None
        pricing_version: object = None

    class ProviderProfile:
        def get_usage_cost(self, model, usage):
            return None

    class OpenRouterProfile(ProviderProfile):
        pass

    prov = types.ModuleType("providers")
    prov.ProviderProfile, prov.OpenRouterProfile, prov.lookups = ProviderProfile, OpenRouterProfile, 0
    profiles = {"openrouter": OpenRouterProfile(), "other": ProviderProfile()}

    def get_provider_profile(name):
        prov.lookups += 1
        return profiles.get(name)

    prov.get_provider_profile = get_provider_profile
    up = types.ModuleType("agent.usage_pricing")

    def estimate_usage_cost(model_name, usage, *, provider=None, base_url=None, api_key=None):
        profile = prov.get_provider_profile(provider or "")
        reported = profile.get_usage_cost(model_name, usage) if profile else None
        return reported if reported is not None else CostResult(Decimal("9"), "estimated", "table", "~$9.00")

    up.CostResult, up.estimate_usage_cost = CostResult, estimate_usage_cost
    up.format_cost_label = lambda amount: "~$%.4f" % amount
    up.base_url_host_matches = lambda url, host: str(url).split("//")[-1].split("/")[0] == host

    acct = types.ModuleType("agent.aux_accounting")
    acct._accounting = ContextVar("wsc_selfcheck_accounting", default=None)
    acct.set_accounting_context = lambda store, sid, persistence=None: acct._accounting.set((store, sid))
    acct.reset_accounting_context = lambda token: acct._accounting.reset(token)
    reads = types.ModuleType("gateway.session_tui_reads")
    reads._context_id = lambda authority, ref: "tip-" + ref.session_id
    gw = types.ModuleType("gateway.session_llm_oneshot")
    gw.seen = []

    class DeferredReply:
        def __init__(self, work):
            self.work = work

    async def oneshot(connection, ref, params):
        if ref.session_id == "blocked":
            raise PermissionError("refused")
        return DeferredReply(lambda: gw.seen.append(acct._accounting.get()) or {"text": "ok"})

    gw.DeferredReply, gw.oneshot = DeferredReply, oneshot
    mods = {"agent.usage_pricing": up, "agent.aux_accounting": acct, "providers": prov,
            "gateway.session_llm_oneshot": gw, "gateway.session_tui_reads": reads}
    return mods, up, prov, gw, acct


def cost_checks() -> None:
    saved = {k: sys.modules.get(k) for k in COST_NAMES}
    ns = types.SimpleNamespace
    try:
        mods, up, prov, gw, acct = fake_cost_modules()
        sys.modules.update(mods)
        wsc = load()
        all_active = "reported: active, url: active, oneshot: active"
        prov._discovered = False
        check("load thread never starts provider discovery",
              "reported: waiting" in wsc.install_cost_accounting(0, discover=False) and prov.lookups == 0)
        up.__spec__ = ns(_initializing=True)
        check("a module still running its import is waited for, not written off",
              wsc.install_cost_accounting().startswith("reported: waiting, url: waiting"))
        up.__spec__ = None
        wsc._STATE["voice"] = "native"  # keep the session hook's voice retry out of this check
        wsc._on_session_start()
        check("the session hook finishes what the load thread left waiting", wsc.status()["cost"] == all_active)
        check("cost hook is idempotent", wsc.install_cost_accounting() == all_active and wsc.status()["cost"] == all_active)

        def cost(raw, **route):
            return up.estimate_usage_cost("vendor/model-a", ns(raw_usage=raw), **route)

        r = cost({"cost": 6.1e-06, "is_byok": False, "cost_details": {"upstream_inference_cost": 6.1e-06}}, provider="openrouter")
        check("reported charge replaces the estimate and is counted once", r.status == "actual" and r.source == "provider_cost_api"
              and r.amount_usd == Decimal("0.0000061") and not r.label.startswith("~"))
        byok = {"is_byok": True, "cost_details": {"upstream_inference_cost": 0.02}}
        check("own-key request adds the provider's bill to the OpenRouter fee",
              cost({"cost": 0.001, **byok}, provider="openrouter").amount_usd == Decimal("0.021")
              and cost({"cost": 0, **byok}, provider="openrouter").amount_usd == Decimal("0.02"))
        check("own-key request without both amounts keeps the stock estimate", all(
            cost(raw, provider="openrouter").status == "estimated"
            for raw in (byok, {"cost": 0.001, "is_byok": True}, {"cost": 0, "is_byok": True, "cost_details": {}},
                        {"cost": 0.001, "is_byok": True, "cost_details": {"upstream_inference_cost": None}})))
        free = cost({"cost": 0, "is_byok": False}, provider="openrouter")
        check("a reported zero stays an actual zero", free.status == "actual" and free.amount_usd == Decimal("0"))
        check("unusable amounts keep the stock estimate", all(
            cost(bad, provider="openrouter").status == "estimated"
            for bad in (None, {}, {"cost": -1}, {"cost": True}, {"cost": "NaN"}, {"cost": "Infinity"}, {"cost": "1e500"}, {"cost": "x"})))
        check("another provider is untouched", cost({"cost": 99.0}, provider="other").status == "estimated")
        check("URL-only OpenRouter route uses the reported charge",
              cost({"cost": 0.5}, base_url="https://openrouter.ai/api/v1").amount_usd == Decimal("0.5")
              and cost({"cost": 0.5}, base_url="https://openrouter.ai.example/api/v1").status == "estimated"
              and cost({"cost": 0.5}, provider="other", base_url="https://openrouter.ai/api/v1").status == "estimated")
        result_type, up.CostResult = up.CostResult, None  # an unexpected Hermes shape: building the result fails
        check("a failing wrap falls back to the stock estimate", cost({"cost": 0.5}, provider="openrouter").status == "estimated")
        up.CostResult = result_type

        reads_seen = []
        store = ns(read_only=False,
                   sessions=ns(get=lambda sid: reads_seen.append(sid) or (object() if sid == "tip-s1" else None)))
        writer = ns(capabilities=frozenset({"session:read", "session:submit"}))
        conn = ns(authority=ns(persistence=store), actor=writer)

        def run(sid, connection=conn):
            return asyncio.run(gw.oneshot(connection, ns(session_id=sid), {}))

        reply = run("s1")
        check("session one-shot runs inside the session's accounting scope", isinstance(reply, gw.DeferredReply)
              and reply.work() == {"text": "ok"} and gw.seen[-1] == (store, "tip-s1") and acct._accounting.get() is None)
        read_only = ns(authority=ns(persistence=ns(read_only=True, sessions=store.sessions)), actor=writer)
        check("no session, unknown session and read-only store stay unscoped",
              run("").work() == {"text": "ok"} and gw.seen[-1] is None
              and run("gone").work() == {"text": "ok"} and gw.seen[-1] is None
              and run("s1", read_only).work() == {"text": "ok"} and gw.seen[-1] is None)
        reader = ns(authority=conn.authority, actor=ns(capabilities=frozenset({"session:read"})))
        check("a caller with read access only is answered but not recorded",
              run("s1", reader).work() == {"text": "ok"} and gw.seen[-1] is None
              and run("s1", ns(authority=conn.authority)).work() == {"text": "ok"} and gw.seen[-1] is None)
        del reads_seen[:]
        try:
            run("blocked")
            refused = False
        except PermissionError:
            refused = True
        check("a refused one-shot stays refused and reads nothing", refused and not reads_seen)

        # Controls: another plugin's wraps and native support leave the seams stock.
        mods2, up2, prov2, gw2, _a2 = fake_cost_modules()
        prov2.ProviderProfile.get_usage_cost._other_cost_hook = True
        up2.estimate_usage_cost._other_cost_hook = True
        gw2.oneshot = functools.wraps(gw2.oneshot)(lambda *a, **k: None)  # a wrapper that leaves no name of its own
        stock = (up2.estimate_usage_cost, gw2.oneshot)
        sys.modules.update(mods2)
        check("skips every seam another plugin wraps, tagged or not",
              load().install_cost_accounting().count("skipped (another plugin)") == 3
              and stock == (up2.estimate_usage_cost, gw2.oneshot) and "get_usage_cost" not in vars(prov2.OpenRouterProfile))
        mods3, _up3, prov3, _gw3, _a3 = fake_cost_modules()
        prov3.OpenRouterProfile.get_usage_cost = lambda self, model, usage: None  # this Hermes reads the charge itself
        native_gw, path_gw = module_from_source(
            "gateway.session_llm_oneshot",
            "class DeferredReply:\n    pass\n\n\nasync def oneshot(connection, ref, params):\n    return set_accounting_context(connection, ref)\n")
        try:
            mods3["gateway.session_llm_oneshot"] = native_gw
            sys.modules.update(mods3)
            check("native support leaves the reported charge and the one-shot stock",
                  load().install_cost_accounting() == "reported: native, url: active, oneshot: native")
        finally:
            path_gw.unlink(missing_ok=True)
        mods4, _up4, prov4, _gw4, _a4 = fake_cost_modules()
        prov4.get_provider_profile = lambda name: prov4.ProviderProfile()  # a generic profile stands in for OpenRouter
        sys.modules.update(mods4)
        check("never wraps a profile class shared by other providers", load().install_cost_accounting().startswith("reported: unsupported")
              and not hasattr(prov4.ProviderProfile.get_usage_cost, "_wsc_wrapped"))
        for name in COST_NAMES:
            sys.modules.pop(name, None)
        check("modules not loaded yet report waiting, never raise",
              load().install_cost_accounting() == "reported: waiting, url: waiting, oneshot: waiting")
        sys.modules.update({name: types.ModuleType(name) for name in COST_NAMES})
        check("an unknown Hermes layout reports unsupported, never raises", load().install_cost_accounting()
              == "reported: unsupported, url: unsupported, oneshot: unsupported")
    finally:
        for name, mod in saved.items():
            if mod is None:
                sys.modules.pop(name, None)
            else:
                sys.modules[name] = mod


def hermes_report() -> None:
    """Read-only: import this install's real modules and say what the plugin would do. Wraps nothing."""
    import inspect
    print("\nThis Hermes install:")
    try:
        import agent.background_review as br
        native = "review_start" in inspect.getsource(br)
        print("  review status :", "native support, plugin stays idle" if native else
              ("supported by plugin" if hasattr(br, "spawn_background_review_thread") else "unsupported (no spawn function)"))
    except Exception as e:
        print("  review status : cannot import agent.background_review (%s)" % type(e).__name__)
    try:
        from speech.synthesis import providers as sp, streaming as st
        from tools import tts_tool as tt
        wsc = load()
        file_ok = all(hasattr(sp, n) for n in wsc._UNARY_NEEDS) and hasattr(tt, "_generate_elevenlabs")
        stream_ok = (hasattr(st, "ElevenLabsStreamer") and all(hasattr(sp, n) for n in wsc._STREAM_NEEDS)
                     and hasattr(tt, "_import_elevenlabs") and hasattr(st, "_resolve_key"))
        # Whole modules, as the plugin itself checks: native support may sit in a helper the function calls.
        f_native = "voice_settings" in inspect.getsource(sp)
        s_native = f_native or "voice_settings" in inspect.getsource(st)
        print("  tuning, file  :", "native" if f_native else ("supported by plugin" if file_ok else "unsupported"))
        print("  tuning, stream:", "native" if s_native else ("supported by plugin" if stream_ok else "unsupported"))
    except Exception as e:
        print("  elevenlabs    : cannot import speech modules (%s)" % type(e).__name__)
    try:
        import agent.usage_pricing  # noqa: F401
        import providers  # noqa: F401
        try:
            import gateway.session_llm_oneshot  # noqa: F401
        except Exception:
            pass
        words = {"ready": "supported by plugin", "waiting": "not loaded in this process"}
        for name, probe, _wrap in load()._COST_SEAMS:
            state = probe(True)[0]
            print("  cost, %-8s:" % name, words.get(state, state))
    except Exception as e:
        print("  cost          : cannot import pricing modules (%s)" % type(e).__name__)


if __name__ == "__main__":
    import logging
    logging.disable(logging.CRITICAL)  # fallback paths log tracebacks on purpose; keep the report readable
    logic_checks()
    cost_checks()
    if "--hermes" in sys.argv:
        hermes_report()
    print("\nSELFCHECK %s (%d failed)" % ("FAILED" if FAILS else "PASSED", len(FAILS)))
    sys.exit(1 if FAILS else 0)
