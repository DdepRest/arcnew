import os
os.environ['OMP_NUM_THREADS'] = '2'
import sys
import gc
import re
import shutil
import platform
import importlib.util
import tempfile
import threading
import torch
torch.set_num_threads(2)
import torchaudio  # noqa: F401
import numpy as np
import soundfile as sf
import warnings
from flask import Flask, request, jsonify
from silero_text_prep import normalize_text
import tts_dict_loader
from silero_dsp import HAS_SCIPY_SIGNAL, render_wav_response
from silero_ruaccent import (
    start_ruaccent_preload,
    ensure_preload_started,
    get_ruaccent_status,
    apply_ruaccent_if_ready,
    iter_tts_stream_bytes,
    synthesize_tts_chunks,
)

warnings.filterwarnings("ignore", category=SyntaxWarning)


def get_ffmpeg_bin():
    env_path = os.environ.get('ARC_FFMPEG_PATH', '').strip()
    if env_path and os.path.isfile(env_path):
        return env_path
    which_bin = shutil.which('ffmpeg')
    if which_bin:
        return which_bin
    return None


app = Flask(__name__)

# Preload model
print("Loading Silero v5.6...", flush=True)

script_dir = os.path.dirname(os.path.abspath(__file__))
appdata_dir = os.environ.get('APPDATA', '')
localappdata_dir = os.environ.get('LOCALAPPDATA', '')

# Automatic cleanup: purge legacy v5.5 models if present
legacy_v55_paths = [
    os.path.join(script_dir, 'resources', 'models', 'silero-v5', 'v5_5_ru.pt'),
    os.path.join(script_dir, 'models', 'silero-v5', 'v5_5_ru.pt'),
    os.path.join(script_dir, 'data', 'models', 'silero-v5', 'v5_5_ru.pt'),
    os.path.join(script_dir, 'data', 'v5_5_ru.pt'),
    os.path.abspath(os.path.join(script_dir, '..', 'models', 'silero-v5', 'v5_5_ru.pt')),
    os.path.join(os.path.dirname(script_dir), 'models', 'silero-v5', 'v5_5_ru.pt'),
    os.path.join(script_dir, 'v5_5_ru.pt'),
    'v5_5_ru.pt',
    os.path.expanduser('~/.cache/torch/hub/snakers4_silero-models_master/v5_5_ru.pt'),
    os.path.expanduser('~/.cache/torch/hub/checkpoints/v5_5_ru.pt'),
    os.path.join(script_dir, 'Voice', 'models', 'v5_5_ru.pt'),
    os.path.join(appdata_dir, 'a.r.c.', 'models', 'silero-v5', 'v5_5_ru.pt') if appdata_dir else None,
    os.path.join(appdata_dir, 'A.R.C.', 'models', 'silero-v5', 'v5_5_ru.pt') if appdata_dir else None,
    os.path.join(appdata_dir, 'Electron', 'models', 'silero-v5', 'v5_5_ru.pt') if appdata_dir else None,
    os.path.join(localappdata_dir, 'ARC_Voice', 'models', 'silero-v5', 'v5_5_ru.pt') if localappdata_dir else None
]
for old_p in legacy_v55_paths:
    if old_p and os.path.exists(old_p):
        try:
            os.remove(old_p)
            print(f"[Silero] Removed legacy model file: {old_p}", flush=True)
        except Exception as del_err:
            print(f"[Silero] Could not remove legacy file {old_p}: {del_err}", flush=True)

candidate_model_paths = [
    os.environ.get('ARC_SILERO_MODEL_PATH'),
    os.path.join(script_dir, 'resources', 'models', 'silero-v5', 'v5_6_ru.pt'),
    os.path.join(script_dir, 'models', 'silero-v5', 'v5_6_ru.pt'),
    os.path.join(script_dir, 'data', 'models', 'silero-v5', 'v5_6_ru.pt'),
    os.path.join(script_dir, 'data', 'v5_6_ru.pt'),
    os.path.abspath(os.path.join(script_dir, '..', 'models', 'silero-v5', 'v5_6_ru.pt')),
    os.path.join(os.path.dirname(script_dir), 'models', 'silero-v5', 'v5_6_ru.pt'),
    os.path.join(script_dir, 'v5_6_ru.pt'),
    'v5_6_ru.pt',
    os.path.expanduser('~/.cache/torch/hub/snakers4_silero-models_master/v5_6_ru.pt'),
    os.path.expanduser('~/.cache/torch/hub/checkpoints/v5_6_ru.pt'),
    os.path.join(script_dir, 'Voice', 'models', 'v5_6_ru.pt'),
    os.path.join(appdata_dir, 'a.r.c.', 'models', 'silero-v5', 'v5_6_ru.pt') if appdata_dir else None,
    os.path.join(appdata_dir, 'A.R.C.', 'models', 'silero-v5', 'v5_6_ru.pt') if appdata_dir else None,
    os.path.join(appdata_dir, 'Electron', 'models', 'silero-v5', 'v5_6_ru.pt') if appdata_dir else None,
    os.path.join(localappdata_dir, 'ARC_Voice', 'models', 'silero-v5', 'v5_6_ru.pt') if localappdata_dir else None
]

model_path = None
for p in candidate_model_paths:
    if p and os.path.exists(p) and os.path.getsize(p) > 10 * 1024 * 1024:
        model_path = p
        print(f"[Silero] Found existing model at: {model_path} ({os.path.getsize(p)} bytes)", flush=True)
        break

if not model_path:
    checked_paths = ", ".join([str(p) for p in candidate_model_paths if p])
    err_msg = (
        f"[Silero] ERROR: Model file 'v5_6_ru.pt' not found in candidate paths: [{checked_paths}]. "
        f"Returning HTTP 503 for TTSService fallback."
    )
    print(err_msg, file=sys.stderr, flush=True)
    print(err_msg, flush=True)
    if 'torch' not in sys.modules:
        sys.exit(1)

device = torch.device('cpu')
model = None
_model_load_lock = threading.Lock()


def try_load_model():
    global model, model_path
    if model is not None:
        return True
    with _model_load_lock:
        if model is not None:
            return True
        if not model_path or not os.path.exists(model_path) or os.path.getsize(model_path) <= 10 * 1024 * 1024:
            model_path = None
            for p in candidate_model_paths:
                if p and os.path.exists(p) and os.path.getsize(p) > 10 * 1024 * 1024:
                    model_path = p
                    print(f"[Silero] Found existing model at: {model_path} ({os.path.getsize(p)} bytes)", flush=True)
                    break
        if not model_path:
            return False
        try:
            loaded = torch.package.PackageImporter(model_path).load_pickle("tts_models", "model")
            loaded.to(device)
            model = loaded
            print(f"Silero v5.6 loaded successfully from {model_path}.", flush=True)
            return True
        except Exception as load_err:
            print(f"[Silero] ERROR loading model from {model_path}: {load_err}", file=sys.stderr, flush=True)
            model = None
            return False


if model_path:
    try_load_model()

sample_rate = 48000
_synth_phrase_count = 0
_synth_lock = threading.Lock()

CACHE_DIR = os.environ.get("ARC_TTS_CACHE_DIR", "").strip() or "tts_cache"
os.makedirs(CACHE_DIR, exist_ok=True)


@app.before_request
def _ensure_ruaccent_preload_before_first_request():
    ensure_preload_started()


@app.route('/presets', methods=['GET'])
def presets():
    return {
        "presets": [
            {"id": "eugene", "name": "Silero v5.6 — Евгений (eugene)"},
            {"id": "aidar", "name": "Silero v5.6 — Айдар (aidar)"},
            {"id": "baya", "name": "Silero v5.6 — Байя (baya)"},
            {"id": "kseniya", "name": "Silero v5.6 — Ксения (kseniya)"},
            {"id": "xenia", "name": "Silero v5.6 — Ксения 2 (xenia)"},
        ]
    }


@app.route("/cache-stats", methods=["GET"])
def cache_stats():
    entries = 0
    size_bytes = 0
    if os.path.exists(CACHE_DIR):
        for root, _dirs, files in os.walk(CACHE_DIR):
            for file in files:
                entries += 1
                try:
                    size_bytes += os.path.getsize(os.path.join(root, file))
                except Exception:
                    pass
    return {"entries": entries, "sizeBytes": size_bytes, "hits": 0, "misses": 0, "evictions": 0}


def _purge_cache_files(files_to_remove):
    for f in files_to_remove:
        try:
            os.remove(os.path.join(CACHE_DIR, f))
        except Exception:
            pass
    print("[INFO] Python Cache cleared", flush=True)


@app.route("/clear-cache", methods=["POST"])
def clear_cache():
    files_to_remove = os.listdir(CACHE_DIR) if os.path.exists(CACHE_DIR) else []
    threading.Thread(target=_purge_cache_files, args=(files_to_remove,), daemon=True).start()
    return {"success": True}


def get_runtime_capabilities():
    ffmpeg_ready = bool(get_ffmpeg_bin())
    scipy_ready = bool(HAS_SCIPY_SIGNAL)
    ruaccent_spec = importlib.util.find_spec("ruaccent") is not None
    ort_spec = importlib.util.find_spec("onnxruntime") is not None
    ru_status = get_ruaccent_status()
    accent_ready = bool(ruaccent_spec and ort_spec and (ru_status["last_error"] is None))
    dsp_ready = bool(ffmpeg_ready and scipy_ready)
    state = "READY" if (accent_ready and dsp_ready) else "DEGRADED"
    errors = []
    if not ffmpeg_ready:
        errors.append("ffmpeg_unavailable")
    if not scipy_ready:
        errors.append("scipy_unavailable")
    if not accent_ready:
        errors.append(ru_status["last_error"] or "ruaccent_or_onnxruntime_unavailable")
    return {
        "state": state, "coreReady": True, "dspReady": dsp_ready, "accentReady": accent_ready,
        "ffmpegReady": ffmpeg_ready, "scipyReady": scipy_ready, "ruaccentLoaded": ru_status["loaded"],
        "onnxruntimeAvailable": ort_spec, "ruaccentAvailable": ruaccent_spec,
        "pythonVersion": f"{sys.version_info[0]}.{sys.version_info[1]}.{sys.version_info[2]}",
        "arch": platform.machine(), "errors": errors,
    }


@app.route("/status", methods=["GET"])
def status():
    dict_diag = tts_dict_loader.get_diagnostics()
    pronunciation_state = dict_diag.get("state", "ERROR")
    deps_diag = get_runtime_capabilities()
    if model is None and not try_load_model():
        return {"status": "degraded", "error": "model_not_found", "model": "silero_v5_6_ru",
                "pronunciationState": pronunciation_state, "dictionaries": dict_diag, "dependencies": deps_diag}, 503
    return {"status": "online", "model": "silero_v5_6_ru", "pronunciationState": pronunciation_state,
            "dictionaries": dict_diag, "dependencies": deps_diag}


def _bump_synth_counter():
    global _synth_phrase_count
    with _synth_lock:
        _synth_phrase_count += 1
        if _synth_phrase_count % 20 == 0:
            gc.collect(0)


@app.route('/tts_stream', methods=['POST'])
def tts_stream():
    if model is None and not try_load_model():
        return jsonify({"error": "Silero model v5_6_ru.pt not found"}), 503
    data = request.json
    text = data.get('text', '')
    if not text:
        return {"error": "No text provided"}, 400
    text = normalize_text(text)
    speaker_id = 'eugene' if data.get('speaker', 'eugene') == 'eugen' else data.get('speaker', 'eugene')
    req_sample_rate = data.get('sample_rate', sample_rate)
    text, req_put_accent, req_put_yo = apply_ruaccent_if_ready(
        text, data.get('put_accent', True), data.get('put_yo', True), "RUAccent stream"
    )
    print(f"[DSP v2] Processing TTS for text length {len(text)} (put_accent={req_put_accent}, put_yo={req_put_yo})", flush=True)

    return app.response_class(
        iter_tts_stream_bytes(
            model, torch, np, text, speaker_id, req_sample_rate, req_put_accent, req_put_yo, _bump_synth_counter
        ),
        mimetype='application/octet-stream',
    )


@app.route('/tts', methods=['POST'])
def tts_endpoint():
    if model is None and not try_load_model():
        return jsonify({"error": "Silero model v5_6_ru.pt not found"}), 503
    data = request.json or {}
    text = data.get('text', '')
    if not text:
        return {"error": "No text provided"}, 400
    try:
        text = normalize_text(text)
        speaker_id = 'eugene' if data.get('speaker', 'eugene') == 'eugen' else data.get('speaker', 'eugene')
        req_sample_rate = data.get('sample_rate', sample_rate)
        final_speed = float(data.get('speed', 1.0))
        text, req_put_accent, req_put_yo = apply_ruaccent_if_ready(
            text, data.get('put_accent', True), data.get('put_yo', True), "RUAccent"
        )
        print(f"[DSP v2] Processing TTS for text length {len(text)} (put_accent={req_put_accent}, put_yo={req_put_yo})", flush=True)

        audio_chunks = synthesize_tts_chunks(
            model, torch, np, text, speaker_id, req_sample_rate, req_put_accent, req_put_yo
        )
        _bump_synth_counter()
        if not audio_chunks:
            return {"error": "No valid text to synthesize"}, 400
        return render_wav_response(
            np.concatenate(audio_chunks), req_sample_rate, float(data.get('pitch', 0)), final_speed, get_ffmpeg_bin()
        )
    except Exception as e:
        import traceback
        traceback.print_exc()
        return {"error": str(e)}, 500


@app.route('/reload_dicts', methods=['POST'])
def reload_dicts():
    try:
        diag = tts_dict_loader.reload()
        state = diag.get("state", "ERROR")
        status_str = "error" if state == "ERROR" else ("degraded" if state == "DEGRADED" else "ok")
        return jsonify({
            "status": status_str, "pronunciationState": state,
            "dictionaries": diag, "message": "Dictionaries reloaded",
        }), (500 if state == "ERROR" else 200)
    except Exception as e:
        return jsonify({"status": "error", "pronunciationState": "ERROR", "error": str(e)}), 500


if __name__ == '__main__':
    print(f"[SILERO SERVER BUILD: 2026-09-08 22:00:00]", flush=True)
    print("Server starting...", flush=True)

    def self_test_normalization():
        diag = tts_dict_loader.get_diagnostics()
        count = len(tts_dict_loader.get_it_dict_compiled())
        print(
            f"[DictLoader] State={diag.get('state')} Loaded {count} IT entries "
            f"(bundledDir={diag.get('bundledDir')}, userDir={diag.get('userDir')}, overrides={diag.get('userOverrideCounts', {}).get('totalOverrides', 0)})",
            flush=True,
        )
        tests = {
            "PayPal": "пэйпэл", "Tesla": "тесла", "server": "сервер", "Jenkins": "дженкинс",
            "webpack": "вебпак", "example dot com": "экзампл точка ком", "main.py": "мэйн точка пай",
            "версия 2.5": "версия два точка пять", "здорово": "здор+ово",
        }
        for word, expected in tests.items():
            res = normalize_text(word).strip()
            tag = "OK" if res == expected else "FAILED"
            extra = "" if res == expected else f" (expected '{expected}')"
            print(f"[DictLoader-Test] {tag}: {word} -> {res}{extra}", flush=True)

    def self_test_dsp():
        ffmpeg_bin = get_ffmpeg_bin()
        if not ffmpeg_bin:
            print("[DSP v2] ffmpeg not found; DSP disabled (raw WAV mode)", flush=True)
            return
        try:
            with tempfile.TemporaryDirectory() as tmpdir:
                raw_path = os.path.join(tmpdir, "test_raw.wav")
                out_path = os.path.join(tmpdir, "test_out.wav")
                sr = 24000
                sf.write(raw_path, np.zeros(sr, dtype=np.float32), sr)
                import subprocess
                subprocess.run([ffmpeg_bin, "-y", "-i", raw_path, "-af", "highpass=f=60", out_path],
                               check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                print("[DSP v2] selftest OK", flush=True)
        except Exception as e:
            print(f"[DSP v2] selftest FAILED: {e}", flush=True)

    self_test_normalization()
    self_test_dsp()
    start_ruaccent_preload()
    app.run(host='127.0.0.1', port=8002, threaded=True)
