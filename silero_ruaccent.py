import gc
import os
import re
import sys
import threading

_script_dir = os.path.dirname(os.path.abspath(__file__))

ruaccent_instance = None
_ruaccent_init_attempted = False
_ruaccent_init_in_progress = False
_ruaccent_last_error = None
_ruaccent_ready_event = threading.Event()
_ruaccent_lock = threading.Lock()


def _load_ruaccent_instance(accentizer, workdir):
    if not hasattr(accentizer, "load"):
        return
    try:
        accentizer.load(omograph_model_size="small", use_cuda=False, workdir=workdir)
    except TypeError:
        accentizer.load(omograph_model_size="small", use_cuda=False)


def _init_ruaccent_worker():
    global ruaccent_instance, _ruaccent_init_attempted, _ruaccent_init_in_progress, _ruaccent_last_error
    try:
        import ruaccent
        import onnxruntime  # noqa: F401
        try:
            from onnxruntime.quantization import quantize_dynamic, QuantType
            has_onnx_quant = True
        except Exception:
            quantize_dynamic = None
            QuantType = None
            has_onnx_quant = False

        ruaccent_dir = os.environ.get("ARC_RUACCENT_DIR", "").strip()
        if not ruaccent_dir:
            ruaccent_dir = os.path.join(_script_dir, "models", "ruaccent")
        os.makedirs(ruaccent_dir, exist_ok=True)

        int8_marker = os.path.join(ruaccent_dir, ".int8_ready")
        try:
            accentizer = ruaccent.RUAccent()
            _load_ruaccent_instance(accentizer, ruaccent_dir)

            if has_onnx_quant and not os.path.exists(int8_marker):
                quantized_any = False
                for root, _, files in os.walk(ruaccent_dir):
                    for file in files:
                        if file.endswith(".onnx") and not file.endswith(".int8.tmp"):
                            fp32_path = os.path.join(root, file)
                            tmp_int8_path = fp32_path + ".int8.tmp"
                            try:
                                print(f"[RUAccent] Quantizing {file} to INT8 in-place...", flush=True)
                                quantize_dynamic(fp32_path, tmp_int8_path, weight_type=QuantType.QUInt8)
                                if os.path.exists(tmp_int8_path) and os.path.getsize(tmp_int8_path) > 1024:
                                    os.replace(tmp_int8_path, fp32_path)
                                    quantized_any = True
                            except Exception as q_err:
                                print(f"[WARN] RUAccent quantization error for {file}: {q_err}", flush=True)
                                if os.path.exists(tmp_int8_path):
                                    try:
                                        os.remove(tmp_int8_path)
                                    except Exception:
                                        pass
                if quantized_any:
                    try:
                        with open(int8_marker, "w", encoding="utf-8") as mf:
                            mf.write("int8")
                    except Exception:
                        pass
                    accentizer = ruaccent.RUAccent()
                    _load_ruaccent_instance(accentizer, ruaccent_dir)
                    gc.collect()

            ruaccent_instance = accentizer
            _ruaccent_last_error = None
            print("RUAccent loaded (int8)", flush=True)
        except Exception as load_err:
            _ruaccent_last_error = str(load_err)
            print(f"[RUAccent] Initialization error/fallback: {load_err}", file=sys.stderr, flush=True)
            print(f"[RUAccent] Initialization info/fallback: {load_err}", flush=True)
            ruaccent_instance = None
    except Exception as import_err:
        _ruaccent_last_error = str(import_err)
        print(f"[RUAccent] Module not available ({import_err}), using built-in dictionaries", flush=True)
        ruaccent_instance = None
    finally:
        _ruaccent_init_attempted = True
        _ruaccent_init_in_progress = False
        _ruaccent_ready_event.set()


def start_ruaccent_preload():
    global _ruaccent_init_in_progress
    if _ruaccent_init_attempted or _ruaccent_ready_event.is_set():
        return
    with _ruaccent_lock:
        if _ruaccent_init_attempted or _ruaccent_init_in_progress or _ruaccent_ready_event.is_set():
            return
        _ruaccent_init_in_progress = True
        threading.Thread(target=_init_ruaccent_worker, name="ruaccent-preload", daemon=True).start()


def ensure_preload_started():
    if not _ruaccent_init_attempted and not _ruaccent_init_in_progress:
        start_ruaccent_preload()


def get_ruaccent(timeout=5.0):
    if _ruaccent_init_attempted:
        return ruaccent_instance
    start_ruaccent_preload()
    ready = _ruaccent_ready_event.wait(timeout=timeout)
    if not ready:
        print(f"[RUAccent] Initialization timed out after {timeout}s; returning None without blocking Flask.", file=sys.stderr, flush=True)
        print(f"[RUAccent] Initialization timed out after {timeout}s; returning None without blocking Flask.", flush=True)
        return None
    return ruaccent_instance


def get_ruaccent_status():
    return {
        "loaded": ruaccent_instance is not None,
        "last_error": _ruaccent_last_error,
    }


def apply_ruaccent_if_ready(text, req_put_accent, req_put_yo, log_prefix="RUAccent"):
    accentizer = get_ruaccent()
    if accentizer is not None:
        try:
            if hasattr(accentizer, "process_all"):
                text = accentizer.process_all(text)
            elif hasattr(accentizer, "process"):
                text = accentizer.process(text)
            req_put_accent = False
            req_put_yo = False
        except Exception as acc_err:
            print(f"[WARN] {log_prefix} processing error: {acc_err}", flush=True)
    return text, req_put_accent, req_put_yo


def split_tts_sentences(text):
    parts = re.split(r'(\.\.\.|[:.,?!;\n—]+)', text)
    sentences = []
    for i in range(0, len(parts) - 1, 2):
        sentences.append((parts[i].strip(), parts[i + 1].strip()))
    if len(parts) % 2 != 0 and parts[-1].strip():
        sentences.append((parts[-1].strip(), ""))
    return sentences


def compute_pause_ms(punct, streaming=False):
    if '...' in punct:
        return 600
    if '\n' in punct:
        return 500 if streaming else 800
    if ':' in punct:
        return 350
    if '.' in punct or '!' in punct or '?' in punct:
        return 350 if streaming else 400
    if ';' in punct or '—' in punct:
        return 200 if streaming else 250
    if ',' in punct:
        return 150
    return 0


def iter_tts_stream_bytes(model, torch_mod, np_mod, text, speaker_id, req_sample_rate, req_put_accent, req_put_yo, on_done):
    for sentence, punct in split_tts_sentences(text):
        chunk_text = sentence + punct
        if not chunk_text.strip() or not re.search(r'[А-Яа-яA-Za-zЁё]', chunk_text):
            continue
        try:
            with torch_mod.inference_mode():
                audio_tensor = model.apply_tts(
                    text=chunk_text, speaker=speaker_id, sample_rate=req_sample_rate,
                    put_accent=req_put_accent, put_yo=req_put_yo
                )
                yield audio_tensor.numpy().tobytes()
            pause_ms = compute_pause_ms(punct, streaming=True)
            if pause_ms > 0:
                yield np_mod.zeros(int(req_sample_rate * (pause_ms / 1000.0)), dtype=np_mod.float32).tobytes()
        except Exception as e:
            print(f"[WARN] TTS generation failed for chunk '{chunk_text}': {e}", flush=True)
    on_done()


def synthesize_tts_chunks(model, torch_mod, np_mod, text, speaker_id, req_sample_rate, req_put_accent, req_put_yo):
    audio_chunks = []
    with torch_mod.inference_mode():
        for sentence, punct in split_tts_sentences(text):
            chunk_text = sentence + punct
            if not chunk_text.strip() or not re.search(r'[А-Яа-яЁё]', chunk_text):
                continue
            try:
                chunk_tensor = model.apply_tts(
                    text=chunk_text, speaker=speaker_id, sample_rate=req_sample_rate,
                    put_accent=req_put_accent, put_yo=req_put_yo
                )
            except Exception as chunk_err:
                print(f"[WARN] apply_tts failed on chunk '{chunk_text}' ({chunk_err}), retrying plain Cyrillic...", flush=True)
                plain_chunk = re.sub(r'[^А-Яа-яЁё\s.,?!;:\-]', ' ', chunk_text.replace('+', '')).strip()
                if not plain_chunk or not re.search(r'[А-Яа-яЁё]', plain_chunk):
                    continue
                try:
                    chunk_tensor = model.apply_tts(
                        text=plain_chunk, speaker=speaker_id, sample_rate=req_sample_rate,
                        put_accent=False, put_yo=req_put_yo
                    )
                except Exception as retry_err:
                    print(f"[WARN] Retry apply_tts also failed for '{plain_chunk}': {retry_err}", flush=True)
                    continue
            audio_chunks.append(chunk_tensor.numpy())
            pause_ms = compute_pause_ms(punct, streaming=False)
            if pause_ms > 0:
                audio_chunks.append(np_mod.zeros(int(req_sample_rate * (pause_ms / 1000.0)), dtype=np_mod.float32))
    return audio_chunks

