"""Workstation companion: three optional, update-safe backend hooks for Hermes Workstation OS.

1. Live review status: publishes ``status.update`` events with kind ``review_start`` / ``review_end`` on a
   local session's event stream while the post-turn background review runs, so the UI can animate it.
2. ElevenLabs tuning: forwards ``tts.elevenlabs.{stability,similarity_boost,style,speed,use_speaker_boost}``
   (and ``tts.speed`` as a fallback) to the ElevenLabs SDK on both file and streaming synthesis.
3. Cost accounting: records the charge OpenRouter reports on a response instead of a list-price estimate, and
   records session-scoped one-shot inference (voice narration) under its session.

Rules this file keeps:
- It never edits the Hermes checkout. It wraps functions in memory, so ``hermes update`` cannot be broken by it
  and disabling the plugin (plus a gateway restart) removes every effect.
- Every wrap is guarded. If the running Hermes already has the feature, lacks an expected attribute, or another
  plugin already wrapped the same function, the hook does nothing and stock behavior stays.
- A wrapped call that fails before producing output falls back to the original function.
"""
from __future__ import annotations

import functools
import inspect
import logging
import sys
import threading
import time
from datetime import datetime, timezone
from decimal import Decimal

logger = logging.getLogger("workstation-companion")
_MARK = "_wsc_wrapped"
_ORIG = "_wsc_orig"
_STATE: dict[str, str] = {"review": "pending", "voice": "pending", "cost": "pending"}
# One wrap at a time: the load threads and the session hook can reach the same function together, and two
# wraps of one function would send every review event twice.
_LOCK = threading.RLock()


def _locked(fn):
    @functools.wraps(fn)
    def inner(*args, **kwargs):
        with _LOCK:
            return fn(*args, **kwargs)
    return inner


def _source_has(obj, needle: str) -> bool:
    try:
        return needle in inspect.getsource(obj)
    except Exception:
        return False


def _loaded(name: str):
    """The imported module, or None while it is absent or still running its own import (attributes missing)."""
    mod = sys.modules.get(name)
    return None if getattr(getattr(mod, "__spec__", None), "_initializing", False) else mod


def _foreign_wrap(fn, word: str) -> bool:
    """True when another plugin already wrapped ``fn`` for the same purpose (avoid double events/settings)."""
    names = [k for k in getattr(fn, "__dict__", {}) if k not in (_MARK, _ORIG, "__wrapped__")]
    return any(word in k for k in names)


# --- 1. live review status -------------------------------------------------------------------------------

def _emit_review_status(agent, kind: str, text: str = "") -> None:
    try:
        cb = getattr(agent, "background_review_callback", None)
        owner = getattr(cb, "_wsc_review_owner", None)
        if owner is None and cb is not None:
            # Review closures that hold (authority, session) directly instead of going through the turn runner.
            auth = None
            sid = getattr(agent, "session_id", None)
            for cell in getattr(cb, "__closure__", None) or ():
                val = cell.cell_contents
                if isinstance(getattr(val, "sessions", None), dict):
                    auth = val
                elif isinstance(getattr(val, "session_id", None), str):
                    sid = val.session_id
            if auth is not None and sid:
                owner = (auth, sid)
        if not owner:
            return
        authority, session_id = owner[0], owner[1]
        live = authority.sessions.get(session_id) if hasattr(authority, "sessions") else None
        stream = getattr(live, "event_stream", None)
        if stream is not None:
            stream.publish(session_id, {"kind": kind, "text": text}, event_type="status.update", execution={})
    except Exception:
        logger.debug("workstation-companion: review status publish (%s) skipped", kind, exc_info=True)


@_locked
def _tag_review_owner() -> bool:
    """Tag local-viewer review callbacks with (authority, session_id) so status can reach the right stream."""
    rtr = _loaded("gateway.run_turn_runner")
    cls = getattr(rtr, "TurnRunner", None)
    cur = getattr(cls, "_make_bg_review_callbacks", None)
    if cur is None:
        return False
    if getattr(cur, _MARK, False):
        return True
    orig = cur

    @functools.wraps(orig)
    def _make_bg_review_callbacks(self):
        result = orig(self)
        try:
            send = result[0]
            owner = getattr(self, "_approval_owner", None)
            plat = getattr(getattr(getattr(self, "_ctx", None), "source", None), "platform", None)
            if owner is not None and len(owner) >= 2 and str(getattr(plat, "value", plat)).lower() == "local":
                send._wsc_review_owner = (owner[0], owner[1])
        except Exception:
            pass
        return result

    setattr(_make_bg_review_callbacks, _MARK, True)
    setattr(_make_bg_review_callbacks, _ORIG, orig)
    cls._make_bg_review_callbacks = _make_bg_review_callbacks
    return True


def install_review_status(wait_s: float = 60.0) -> str:
    """Wrap ``agent.background_review.spawn_background_review_thread``. Returns the resulting state word."""
    end = time.monotonic() + max(0.0, wait_s)
    br = None
    while True:
        br = _loaded("agent.background_review")
        if br is not None and hasattr(br, "spawn_background_review_thread"):
            break
        if time.monotonic() >= end:
            _STATE["review"] = "unsupported: agent.background_review not loaded"
            return _STATE["review"]
        time.sleep(2)
    return _wrap_review(br)


@_locked
def _wrap_review(br) -> str:
    cur = br.spawn_background_review_thread
    if getattr(cur, _MARK, False):
        _STATE["review"] = "active"
        return _STATE["review"]
    if _source_has(br, "review_start"):
        _STATE["review"] = "native: this Hermes already emits review_start/review_end"
        return _STATE["review"]
    if _foreign_wrap(cur, "review"):
        _STATE["review"] = "skipped: another plugin already wraps the review spawn"
        return _STATE["review"]
    _tag_review_owner()
    orig = cur

    @functools.wraps(orig)
    def spawn_background_review_thread(agent, *args, **kwargs):
        result = orig(agent, *args, **kwargs)
        try:
            if not (isinstance(result, tuple) and len(result) == 2 and callable(result[0])):
                return result  # unknown shape: leave stock behavior untouched
            _tag_review_owner()
            target, prompt = result

            def _tracked_target() -> None:
                _emit_review_status(agent, "review_start", "Self-improvement review")
                try:
                    target()
                finally:
                    _emit_review_status(agent, "review_end", "")

            return _tracked_target, prompt
        except Exception:
            logger.debug("workstation-companion: review wrap skipped", exc_info=True)
            return result

    setattr(spawn_background_review_thread, _MARK, True)
    setattr(spawn_background_review_thread, _ORIG, orig)
    br.spawn_background_review_thread = spawn_background_review_thread
    _STATE["review"] = "active"
    return _STATE["review"]


# --- 2. ElevenLabs tuning --------------------------------------------------------------------------------

def _clamped(raw, lo: float, hi: float):
    if raw is None or raw == "" or isinstance(raw, bool):
        return None
    try:
        val = float(raw)
    except (TypeError, ValueError):
        return None
    if val != val or val in (float("inf"), float("-inf")):
        return None
    return max(lo, min(hi, val))


def voice_settings_kwargs(el_config, tts_config=None) -> dict:
    """Validated ElevenLabs settings from config; empty when nothing is set (SDK defaults then apply)."""
    el = el_config if isinstance(el_config, dict) else {}
    tts = tts_config if isinstance(tts_config, dict) else {}
    out: dict = {}
    for key in ("stability", "similarity_boost", "style"):
        v = _clamped(el.get(key), 0.0, 1.0)
        if v is not None:
            out[key] = v
    raw_speed = el.get("speed")
    if raw_speed is None or raw_speed == "":
        raw_speed = tts.get("speed")
    speed = _clamped(raw_speed, 0.7, 1.2)
    if speed is not None:
        out["speed"] = speed
    if isinstance(el.get("use_speaker_boost"), bool):
        out["use_speaker_boost"] = el["use_speaker_boost"]
    return out


def _voice_settings(el_config, tts_config=None):
    kwargs = voice_settings_kwargs(el_config, tts_config)
    if not kwargs:
        return None
    from elevenlabs import VoiceSettings
    return VoiceSettings(**kwargs)


_UNARY_NEEDS = ("_generate_elevenlabs", "_require_key", "_origin", "_elevenlabs_environment_kwargs",
                "DEFAULT_ELEVENLABS_VOICE_ID", "DEFAULT_ELEVENLABS_MODEL_ID")
_STREAM_NEEDS = ("_elevenlabs_environment_kwargs", "DEFAULT_ELEVENLABS_VOICE_ID",
                 "DEFAULT_ELEVENLABS_STREAMING_MODEL_ID", "DEFAULT_ELEVENLABS_MODEL_ID")


@_locked
def install_voice_settings() -> str:
    """Wrap the ElevenLabs file and streaming synthesis paths. Returns the resulting state word."""
    try:
        from speech.synthesis import providers as sp_mod, streaming as st_mod
        from tools import tts_tool as tt_mod
    except Exception:
        _STATE["voice"] = "unsupported: speech modules not importable"
        return _STATE["voice"]
    parts = []

    cur = getattr(sp_mod, "_generate_elevenlabs", None)
    if cur is None or not all(hasattr(sp_mod, n) for n in _UNARY_NEEDS) or not hasattr(tt_mod, "_generate_elevenlabs"):
        parts.append("file: unsupported")
    elif getattr(cur, _MARK, False):
        parts.append("file: active")
    elif _source_has(sp_mod, "voice_settings"):  # the module, not the function: support may sit in a helper
        parts.append("file: native")
    elif _foreign_wrap(cur, "voice_settings"):
        parts.append("file: skipped (another plugin)")
    else:
        orig = cur

        @functools.wraps(orig)
        def _generate_elevenlabs(text, output_path, tts_config):
            try:
                el = (tts_config.get("elevenlabs") or {}) if isinstance(tts_config, dict) else {}
                vs = _voice_settings(el, tts_config)
                if vs is None:
                    return orig(text, output_path, tts_config)
                api_key = sp_mod._require_key("ELEVENLABS_API_KEY", "elevenlabs", "Get one at https://elevenlabs.io/")
                client = sp_mod._origin()._import_elevenlabs()(api_key=api_key, **sp_mod._elevenlabs_environment_kwargs(el))
                audio = client.text_to_speech.convert(
                    text=text,
                    voice_id=el.get("voice_id", sp_mod.DEFAULT_ELEVENLABS_VOICE_ID),
                    model_id=el.get("model_id", sp_mod.DEFAULT_ELEVENLABS_MODEL_ID),
                    output_format="opus_48000_64" if str(output_path).endswith(".ogg") else "mp3_44100_128",
                    voice_settings=vs,
                )
                with open(output_path, "wb") as fh:
                    fh.writelines(audio)
                return output_path
            except Exception:
                logger.warning("workstation-companion: tuned ElevenLabs synthesis failed; using stock path", exc_info=True)
                return orig(text, output_path, tts_config)

        setattr(_generate_elevenlabs, _MARK, True)
        setattr(_generate_elevenlabs, _ORIG, orig)
        sp_mod._generate_elevenlabs = _generate_elevenlabs
        tt_mod._generate_elevenlabs = _generate_elevenlabs
        parts.append("file: active")

    cls = getattr(st_mod, "ElevenLabsStreamer", None)
    cur_s = getattr(cls, "stream", None)
    if (cur_s is None or not all(hasattr(sp_mod, n) for n in _STREAM_NEEDS)
            or not hasattr(tt_mod, "_import_elevenlabs") or not hasattr(st_mod, "_resolve_key")):
        parts.append("stream: unsupported")
    elif getattr(cur_s, _MARK, False):
        parts.append("stream: active")
    elif _source_has(st_mod, "voice_settings") or _source_has(sp_mod, "voice_settings"):
        parts.append("stream: native")
    elif _foreign_wrap(cur_s, "voice_settings"):
        parts.append("stream: skipped (another plugin)")
    else:
        orig_s = cur_s

        @functools.wraps(orig_s)
        def stream(self, text):
            started = False
            try:
                section = getattr(self, "section", None) or {}
                vs = _voice_settings(section, getattr(self, "tts_config", None))
                if vs is not None:
                    client = tt_mod._import_elevenlabs()(
                        api_key=st_mod._resolve_key("ELEVENLABS_API_KEY", "elevenlabs"),
                        **sp_mod._elevenlabs_environment_kwargs(section),
                    )
                    for chunk in client.text_to_speech.convert(
                        text=text,
                        voice_id=section.get("voice_id", sp_mod.DEFAULT_ELEVENLABS_VOICE_ID),
                        model_id=section.get("streaming_model_id", section.get("model_id", sp_mod.DEFAULT_ELEVENLABS_STREAMING_MODEL_ID)),
                        output_format="pcm_24000",
                        voice_settings=vs,
                    ):
                        started = True
                        yield chunk
                    return
            except Exception:
                if started:
                    raise  # audio already reached the listener: never replay it through the stock path
                logger.warning("workstation-companion: tuned ElevenLabs stream failed; using stock path", exc_info=True)
            yield from orig_s(self, text)

        setattr(stream, _MARK, True)
        setattr(stream, _ORIG, orig_s)
        cls.stream = stream
        parts.append("stream: active")

    _STATE["voice"] = ", ".join(parts)
    return _STATE["voice"]


# --- 3. cost accounting ----------------------------------------------------------------------------------

_COST_NEEDS = ("CostResult", "format_cost_label", "estimate_usage_cost", "base_url_host_matches")


def _usd(value):
    """A finite, non-negative amount as Decimal, else None. Rejects bool, NaN, negatives and absurd exponents."""
    if value is None or isinstance(value, bool):
        return None
    try:
        amount = Decimal(str(value))
    except Exception:
        return None
    return amount if (amount.is_finite() and amount >= 0 and amount.adjusted() < 100) else None


def reported_openrouter_cost(usage, up):
    """The charge OpenRouter reports on a response, as this Hermes's ``CostResult``; None when it reports none."""
    raw = getattr(usage, "raw_usage", None)
    if not isinstance(raw, dict):
        return None
    total = _usd(raw.get("cost"))  # what OpenRouter charged the account
    if raw.get("is_byok") is True:
        # With the user's own provider key, "cost" is only OpenRouter's fee and the provider bills the inference
        # itself. Without both amounts the real total is unknown: keep the stock estimate.
        details = raw.get("cost_details")
        upstream = _usd(details.get("upstream_inference_cost")) if isinstance(details, dict) else None
        total = total + upstream if total is not None and upstream is not None else None
    if total is None:
        return None
    return up.CostResult(
        amount_usd=total, status="actual", source="provider_cost_api",
        label=up.format_cost_label(total).lstrip("~"), fetched_at=datetime.now(timezone.utc),
        pricing_version="openrouter-usage-cost",
    )


def _seam_state(cur, word: str, native: bool) -> str:
    if getattr(cur, _MARK, False):
        return "active"
    # An untagged functools.wraps wrapper counts too. shortcut: an upstream decorator on a target would read the
    # same and leave that seam stock; none of the targets is decorated today, revisit if one becomes so.
    if _foreign_wrap(cur, word) or "__wrapped__" in getattr(cur, "__dict__", {}):
        return "skipped (another plugin)"
    return "native" if native else "ready"


def _probe_reported(discover: bool = True):
    up, prov = _loaded("agent.usage_pricing"), _loaded("providers")
    if up is None or prov is None:
        return "waiting", None
    if not all(hasattr(up, n) for n in _COST_NEEDS) or not hasattr(prov, "get_provider_profile"):
        return "unsupported", None
    if not discover and not getattr(prov, "_discovered", True):
        return "waiting", None  # the load thread never starts provider discovery itself
    try:
        profile = prov.get_provider_profile("openrouter")
    except Exception:
        profile = None
    if profile is None:
        return "waiting", None
    cls = type(profile)
    cur = getattr(cls, "get_usage_cost", None)
    if cls.__name__ != "OpenRouterProfile" or cur is None:
        return "unsupported", None  # never wrap a shared base class: that would reach every provider
    return _seam_state(cur, "cost", "get_usage_cost" in vars(cls)), (up, cls, cur)


def _wrap_reported(target) -> None:
    up, cls, orig = target

    @functools.wraps(orig)
    def get_usage_cost(self, model, usage):
        try:
            reported = reported_openrouter_cost(usage, up)
        except Exception:
            logger.debug("workstation-companion: reported cost unreadable; stock estimate kept", exc_info=True)
            reported = None
        return reported if reported is not None else orig(self, model, usage)

    setattr(get_usage_cost, _MARK, True)
    setattr(get_usage_cost, _ORIG, orig)
    cls.get_usage_cost = get_usage_cost


def _probe_url(_discover: bool = True):
    up, prov = _loaded("agent.usage_pricing"), _loaded("providers")
    if up is None or prov is None:
        return "waiting", None
    if not all(hasattr(up, n) for n in _COST_NEEDS) or not hasattr(prov, "get_provider_profile"):
        return "unsupported", None
    return _seam_state(up.estimate_usage_cost, "cost", False), (up, prov, up.estimate_usage_cost)


def _wrap_url(target) -> None:
    """An OpenRouter endpoint named only by its URL has no provider name, so stock never asks the profile."""
    up, prov, orig = target

    @functools.wraps(orig)
    def estimate_usage_cost(model_name, usage, *args, **kwargs):
        try:
            base_url = kwargs.get("base_url")
            if (not (kwargs.get("provider") or "").strip() and base_url
                    and up.base_url_host_matches(base_url, "openrouter.ai")):
                profile = prov.get_provider_profile("openrouter")
                reported = profile.get_usage_cost(model_name, usage) if profile is not None else None
                if reported is not None:
                    return reported
        except Exception:
            logger.debug("workstation-companion: URL route cost lookup failed; stock estimate kept", exc_info=True)
        return orig(model_name, usage, *args, **kwargs)

    setattr(estimate_usage_cost, _MARK, True)
    setattr(estimate_usage_cost, _ORIG, orig)
    # shortcut: modules that imported estimate_usage_cost by name before this ran keep the stock function; stock
    # auxiliary accounting imports it per call. Rebind those importers if a main route ever has no provider name.
    up.estimate_usage_cost = estimate_usage_cost


def _probe_oneshot(_discover: bool = True):
    gw = _loaded("gateway.session_llm_oneshot")
    if gw is None:
        return "waiting", None
    cur = getattr(gw, "oneshot", None)
    if cur is None or not hasattr(gw, "DeferredReply"):
        return "unsupported", None
    return _seam_state(cur, "oneshot", _source_has(gw, "accounting")), (gw, cur)


def _wrap_oneshot(target) -> None:
    """Give a session-scoped ``llm.oneshot`` the session's accounting scope so Hermes's own writer records it."""
    gw, orig = target

    @functools.wraps(orig)
    async def oneshot(connection, ref, params):
        reply = await orig(connection, ref, params)  # stock validation and authorization run first
        try:
            if not getattr(ref, "session_id", None) or not isinstance(reply, gw.DeferredReply):
                return reply
            # Stock asks only for read access. Recording is a write to the session: it needs the right to submit.
            if "session:submit" not in connection.actor.capabilities:
                return reply
            authority, work = connection.authority, reply.work
        except Exception:
            return reply

        def accounted():
            token = None
            try:
                from agent.aux_accounting import reset_accounting_context, set_accounting_context
                from gateway.session_tui_reads import _context_id
                store = authority.persistence
                tip = _context_id(authority, ref)
                if not store.read_only and tip and store.sessions.get(tip) is not None:
                    token = set_accounting_context(store, tip, persistence=store)
            except Exception:
                logger.debug("workstation-companion: one-shot runs without an accounting scope", exc_info=True)
            try:
                return work()
            finally:
                if token is not None:
                    reset_accounting_context(token)

        reply.work = accounted
        return reply

    setattr(oneshot, _MARK, True)
    setattr(oneshot, _ORIG, orig)
    gw.oneshot = oneshot


_COST_SEAMS = (("reported", _probe_reported, _wrap_reported), ("url", _probe_url, _wrap_url),
               ("oneshot", _probe_oneshot, _wrap_oneshot))


@_locked
def _install_cost_seams(discover: bool) -> str:
    parts = []
    for name, probe, wrap in _COST_SEAMS:
        try:
            state, target = probe(discover)
            if state == "ready":
                wrap(target)
                state = "active"
        except Exception:
            logger.warning("workstation-companion: cost seam %s failed; stock behavior kept", name, exc_info=True)
            state = "unsupported"
        parts.append("%s: %s" % (name, state))
    _STATE["cost"] = ", ".join(parts)
    return _STATE["cost"]


def install_cost_accounting(wait_s: float = 0.0, discover: bool = True) -> str:
    """Wrap every cost seam whose module is loaded. Returns the state words; safe to call again."""
    end = time.monotonic() + max(0.0, wait_s)
    while True:
        state = _install_cost_seams(discover)
        if "waiting" not in state or time.monotonic() >= end:
            return state
        time.sleep(2)


def status() -> dict:
    """Current state of every hook, for `selfcheck.py` and logs."""
    return dict(_STATE)


def _on_session_start(*_args, **_kwargs) -> None:
    # Speech modules can load after plugin registration; re-apply cheaply (idempotent).
    if "active" not in _STATE.get("voice", "") and "native" not in _STATE.get("voice", ""):
        try:
            install_voice_settings()
        except Exception:
            logger.debug("workstation-companion: voice hook retry skipped", exc_info=True)
    # Pricing and gateway modules load after registration too; a seam still waiting is tried again here.
    before = _STATE.get("cost", "")
    if before == "pending" or "waiting" in before:
        try:
            if install_cost_accounting() != before:
                logger.info("workstation-companion: cost accounting -> %s", _STATE["cost"])
        except Exception:
            logger.debug("workstation-companion: cost hook retry skipped", exc_info=True)


def _run(fn, name: str) -> None:
    try:
        logger.info("workstation-companion: %s -> %s", name, fn())
    except Exception:
        logger.warning("workstation-companion: %s hook failed; stock behavior kept", name, exc_info=True)


def register(ctx) -> None:
    # The hook first: if registration fails, the load fails with nothing wrapped.
    ctx.register_hook("on_session_start", _on_session_start)
    # Threads, never imports of agent internals here: plugin discovery can run inside those modules' own import.
    threading.Thread(target=_run, args=(install_review_status, "review status"), name="wsc-review", daemon=True).start()
    threading.Thread(target=_run, args=(install_voice_settings, "elevenlabs tuning"), name="wsc-voice", daemon=True).start()
    threading.Thread(target=_run, args=(functools.partial(install_cost_accounting, 60.0, False), "cost accounting"),
                     name="wsc-cost", daemon=True).start()
