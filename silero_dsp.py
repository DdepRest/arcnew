import io
import json
import os
import re
import subprocess
import tempfile
import numpy as np
import soundfile as sf
from flask import send_file

try:
    from scipy.signal import fftconvolve, sosfilt
    HAS_SCIPY_SIGNAL = True
except Exception:
    fftconvolve = None
    sosfilt = None
    HAS_SCIPY_SIGNAL = False

DEFAULT_SAMPLE_RATE = 48000


def make_ir(sr=48000, seconds=0.12):
    n = int(sr * seconds)
    rng = np.random.default_rng(7)
    t = np.arange(n) / sr
    ir = np.zeros(n)
    ir[int(0.005 * sr)] = 0.20
    ir[int(0.012 * sr)] = 0.12
    ir += rng.standard_normal(n) * np.exp(-t / 0.02) * 0.10
    fade = np.clip((seconds - t) / 0.02, 0.0, 1.0)
    ir *= fade
    ir /= np.max(np.abs(ir))
    return ir


IR = make_ir(DEFAULT_SAMPLE_RATE, 0.12)


def reverb_mix(dry, ir, wet=0.02):
    if not HAS_SCIPY_SIGNAL or fftconvolve is None:
        return dry
    rev = fftconvolve(dry, ir, mode="full")
    dry_rms = np.sqrt(np.mean(dry**2))
    rev_rms = np.sqrt(np.mean(rev**2))
    if rev_rms > 1e-10:
        rev = rev * (dry_rms / rev_rms) * wet
    else:
        rev = np.zeros_like(rev)
    out = np.pad(dry, (0, len(rev) - len(dry))) + rev
    max_val = np.max(np.abs(out))
    if max_val > 0.95:
        out *= 0.95 / max_val
    return out


def _make_biquad_sos(kind, f0, sr, q=0.7071, gain_db=0.0):
    f0 = max(10.0, min(float(f0), sr * 0.48))
    w0 = 2.0 * np.pi * f0 / sr
    cos_w0 = np.cos(w0)
    sin_w0 = np.sin(w0)
    alpha = sin_w0 / (2.0 * max(0.05, float(q)))
    A = 10.0 ** (float(gain_db) / 40.0)
    if kind == "highpass":
        b0 = (1.0 + cos_w0) / 2.0
        b1 = -(1.0 + cos_w0)
        b2 = (1.0 + cos_w0) / 2.0
        a0 = 1.0 + alpha
        a1 = -2.0 * cos_w0
        a2 = 1.0 - alpha
    elif kind == "peaking":
        b0 = 1.0 + alpha * A
        b1 = -2.0 * cos_w0
        b2 = 1.0 - alpha * A
        a0 = 1.0 + alpha / A
        a1 = -2.0 * cos_w0
        a2 = 1.0 - alpha / A
    elif kind == "bandpass":
        b0 = alpha
        b1 = 0.0
        b2 = -alpha
        a0 = 1.0 + alpha
        a1 = -2.0 * cos_w0
        a2 = 1.0 - alpha
    else:  # highshelf
        two_sqrt_a_alpha = 2.0 * np.sqrt(A) * alpha
        b0 = A * ((A + 1.0) + (A - 1.0) * cos_w0 + two_sqrt_a_alpha)
        b1 = -2.0 * A * ((A - 1.0) + (A + 1.0) * cos_w0)
        b2 = A * ((A + 1.0) + (A - 1.0) * cos_w0 - two_sqrt_a_alpha)
        a0 = (A + 1.0) - (A - 1.0) * cos_w0 + two_sqrt_a_alpha
        a1 = 2.0 * ((A - 1.0) - (A + 1.0) * cos_w0)
        a2 = (A + 1.0) - (A - 1.0) * cos_w0 - two_sqrt_a_alpha
    return np.array([b0 / a0, b1 / a0, b2 / a0, 1.0, a1 / a0, a2 / a0], dtype=np.float64)


def _wsola_time_stretch(y, sr, rate):
    if abs(rate - 1.0) <= 0.005 or len(y) < int(sr * 0.06):
        return y
    win_len = max(128, int(sr * 0.030))
    if win_len % 2 != 0:
        win_len += 1
    hop_s = win_len // 2
    hop_a = max(1, int(round(hop_s * rate)))
    tol = max(16, int(sr * 0.005))
    win = np.hanning(win_len).astype(np.float32)
    out_len = int(len(y) / rate) + win_len
    out = np.zeros(out_len, dtype=np.float32)
    norm = np.zeros(out_len, dtype=np.float32)
    out[0:win_len] += y[0:win_len] * win
    norm[0:win_len] += win * win
    nat_pos = hop_s
    in_pos = hop_a
    out_pos = hop_s
    n_samples = len(y)
    while in_pos + win_len + tol < n_samples and out_pos + win_len < out_len:
        best_offset = 0
        if nat_pos + win_len <= n_samples:
            ref = y[nat_pos:nat_pos + hop_s]
            s_start = max(0, in_pos - tol)
            s_end = min(n_samples - win_len, in_pos + tol)
            if s_end > s_start and float(np.dot(ref, ref)) > 1e-8:
                cand_region = y[s_start:s_end + hop_s]
                corr = np.correlate(cand_region, ref, mode="valid")
                best_offset = (s_start + int(np.argmax(corr))) - in_pos
        chosen = in_pos + best_offset
        out[out_pos:out_pos + win_len] += y[chosen:chosen + win_len] * win
        norm[out_pos:out_pos + win_len] += win * win
        nat_pos = chosen + hop_s
        in_pos += hop_a
        out_pos += hop_s
    valid = norm > 1e-4
    out[valid] /= norm[valid]
    return out[:out_pos + hop_s]


def apply_native_dsp_v2(audio_np, sr, req_pitch=0.0, final_speed=1.0):
    if not HAS_SCIPY_SIGNAL or sosfilt is None:
        raise RuntimeError("scipy_signal_unavailable")
    y = np.asarray(audio_np, dtype=np.float32)
    if len(y) == 0:
        return y
    pitch_val = max(0.7, min(1.3, 1.0 + (float(req_pitch) / 100.0)))
    speed_val = max(0.5, min(2.0, float(final_speed)))
    tempo_rate = speed_val / pitch_val
    if abs(tempo_rate - 1.0) > 0.005:
        y = _wsola_time_stretch(y, sr, tempo_rate)
    if abs(pitch_val - 1.0) > 0.005 and len(y) > 4:
        target_len = max(1, int(round(len(y) / pitch_val)))
        x_old = np.linspace(0.0, 1.0, len(y), dtype=np.float32)
        x_new = np.linspace(0.0, 1.0, target_len, dtype=np.float32)
        y = np.interp(x_new, x_old, y).astype(np.float32)

    # Priorities 1-2: 60Hz HPF, 110Hz +3dB warmth, 350Hz -1.5dB mud cut, 2800Hz +2.2dB presence, 11kHz -1dB shelf
    sos_list = [
        _make_biquad_sos("highpass", 60.0, sr, 0.7071, 0.0),
        _make_biquad_sos("peaking", 110.0, sr, 0.8, 3.0),
        _make_biquad_sos("peaking", 350.0, sr, 1.0, -1.5),
        _make_biquad_sos("peaking", 2800.0, sr, 0.9, 2.2),
    ]
    if sr > 22500:
        sos_list.append(_make_biquad_sos("highshelf", 11000.0, sr, 0.7071, -1.0))
    sos_chain = np.vstack(sos_list)
    y = sosfilt(sos_chain, y).astype(np.float32)

    # Dynamic De-Esser (5.4kHz sibilance band reduction)
    if sr >= 16000:
        sib_sos = _make_biquad_sos("bandpass", min(5400.0, sr * 0.42), sr, 1.4, 0.0).reshape(1, 6)
        sib = sosfilt(sib_sos, y).astype(np.float32)
        win = max(1, int(sr * 0.004))
        sib_env = np.sqrt(np.convolve(sib * sib, np.ones(win, dtype=np.float32) / win, mode="same") + 1e-10)
        sib_thresh = 0.045
        sib_reduce = np.where(
            sib_env > sib_thresh,
            np.clip((sib_env - sib_thresh) / (sib_env + 1e-6) * 0.45, 0.0, 0.45),
            0.0,
        )
        y = y - sib * sib_reduce

    # Priority 4: Studio micro-room reverb (2% wet)
    ir = IR if sr == DEFAULT_SAMPLE_RATE else make_ir(sr, 0.12)
    y = reverb_mix(y, ir, wet=0.02).astype(np.float32)

    # Priority 3: Broadcast Glue Compression
    block = max(16, int(sr * 0.002))
    n_blocks = (len(y) + block - 1) // block
    padded = np.pad(y, (0, n_blocks * block - len(y)))
    frames = padded.reshape(n_blocks, block)
    rms_db = 10.0 * np.log10(np.mean(frames * frames, axis=1) + 1e-10)
    thresh_db = -24.0
    ratio = 3.2
    over_db = np.maximum(0.0, rms_db - thresh_db)
    target_gr_db = -over_db * (1.0 - 1.0 / ratio)
    dt = block / float(sr)
    att_c = float(np.exp(-dt / 0.006))
    rel_c = float(np.exp(-dt / 0.120))
    smooth_gr_db = np.zeros_like(target_gr_db)
    cur_gr = 0.0
    for i in range(n_blocks):
        t_gr = float(target_gr_db[i])
        cur_gr = (att_c * cur_gr + (1.0 - att_c) * t_gr) if t_gr < cur_gr else (rel_c * cur_gr + (1.0 - rel_c) * t_gr)
        smooth_gr_db[i] = cur_gr
    block_gain = (10.0 ** (smooth_gr_db / 20.0)) * 2.0
    centers = np.arange(n_blocks, dtype=np.float32) * block + (block * 0.5)
    sample_idx = np.arange(len(y), dtype=np.float32)
    sample_gain = np.interp(sample_idx, centers, block_gain).astype(np.float32)
    y = y * sample_gain

    # Priority 5: Loudness Normalization (-16 LUFS equivalent) & Brickwall Limiter (0.95)
    active_mask = np.abs(y) > 0.005
    active_rms = float(np.sqrt(np.mean(y[active_mask] ** 2))) if np.any(active_mask) else float(np.sqrt(np.mean(y ** 2)))
    if active_rms > 1e-5:
        target_rms = 10.0 ** (-16.0 / 20.0)
        norm_gain = max(0.25, min(3.5, target_rms / active_rms))
        y = y * norm_gain
    limit = 0.95
    knee = 0.82
    abs_y = np.abs(y)
    over_knee = abs_y > knee
    if np.any(over_knee):
        y[over_knee] = np.sign(y[over_knee]) * (knee + (limit - knee) * np.tanh((abs_y[over_knee] - knee) / (limit - knee)))
    return np.clip(y, -limit, limit).astype(np.float32)


def render_wav_response(audio_np, req_sample_rate, req_pitch, final_speed, ffmpeg_bin):
    with tempfile.TemporaryDirectory() as tmpdir:
        raw_path = os.path.join(tmpdir, "raw.wav")
        sf.write(raw_path, audio_np, req_sample_rate)

        if not ffmpeg_bin:
            if HAS_SCIPY_SIGNAL and sosfilt is not None:
                try:
                    dsp_audio = apply_native_dsp_v2(audio_np, req_sample_rate, req_pitch, final_speed)
                    native_path = os.path.join(tmpdir, "native_dsp.wav")
                    sf.write(native_path, dsp_audio, req_sample_rate, subtype='PCM_16')
                    with open(native_path, 'rb') as f:
                        data_bytes = f.read()
                    response = send_file(io.BytesIO(data_bytes), mimetype='audio/wav')
                    response.headers['X-DSP-Engine'] = 'scipy_native_v2'
                    return response
                except Exception as native_err:
                    print(f"[WARN] Native SciPy DSP v2 failed ({native_err}), falling back to basic WAV.", flush=True)
            fallback_audio = reverb_mix(audio_np, IR, wet=0.02)
            peak = float(np.max(np.abs(fallback_audio))) if len(fallback_audio) > 0 else 0.0
            if peak > 1e-6:
                fallback_audio = np.clip(fallback_audio * min(1.8, 0.92 / peak), -0.95, 0.95)
            fallback_path = os.path.join(tmpdir, "fallback.wav")
            sf.write(fallback_path, fallback_audio, req_sample_rate, subtype='PCM_16')
            with open(fallback_path, 'rb') as f:
                data_bytes = f.read()
            response = send_file(io.BytesIO(data_bytes), mimetype='audio/wav')
            response.headers['X-DSP-Error'] = 'ffmpeg_unavailable'
            return response

        try:
            p1_path = os.path.join(tmpdir, "p1.wav")
            p2_path = os.path.join(tmpdir, "p2.wav")
            comp_path = os.path.join(tmpdir, "comp.wav")
            final_path = os.path.join(tmpdir, "final.wav")

            pitch_val = 1.0 + (req_pitch / 100.0)
            filter_parts = []
            if abs(pitch_val - 1.0) > 0.005:
                filter_parts.append(f"asetrate={int(req_sample_rate * pitch_val)},aresample={req_sample_rate},atempo={1.0 / pitch_val:.4f}")
            if abs(final_speed - 1.0) > 0.005:
                filter_parts.append(f"atempo={final_speed:.4f}")
            filter_parts.extend([
                "highpass=f=60",
                "equalizer=f=110:t=q:w=0.8:g=3.0",
                "equalizer=f=350:t=q:w=1.0:g=-1.5",
                "equalizer=f=2800:t=q:w=0.9:g=2.2",
                "deesser=i=0.4:m=0.8",
                "treble=g=-1:f=11000",
            ])
            subprocess.run([ffmpeg_bin, "-y", "-i", raw_path, "-af", ",".join(filter_parts), p1_path],
                           check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

            y, sr = sf.read(p1_path)
            if len(y.shape) > 1:
                y = y.mean(axis=1)
            sf.write(p2_path, reverb_mix(y, IR, wet=0.02), sr)

            comp_filter = "acompressor=threshold=-24dB:ratio=3.2:attack=6:release=120:makeup=2.0"
            subprocess.run([ffmpeg_bin, "-y", "-i", p2_path, "-af", comp_filter, comp_path],
                           check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

            result = subprocess.run(
                [ffmpeg_bin, "-i", comp_path, "-af", "loudnorm=print_format=json", "-f", "null", "-"],
                stderr=subprocess.PIPE,
                text=True,
            )
            match = re.search(r'\{\s*"input_i".*?\}', result.stderr, re.DOTALL)
            gain = (-16.0 - float(json.loads(match.group(0))['input_i'])) if match else 0.0

            final_filter = f"volume={gain}dB,alimiter=limit=0.95:level=false:attack=5:release=100"
            subprocess.run([ffmpeg_bin, "-y", "-i", comp_path, "-af", final_filter, final_path],
                           check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

            with open(final_path, 'rb') as f:
                data = f.read()
            return send_file(io.BytesIO(data), mimetype='audio/wav')
        except Exception as dsp_err:
            print(f"[WARN] DSP pipeline processing failed ({dsp_err}). Returning raw Silero audio.", flush=True)
            fallback_path = os.path.join(tmpdir, "fallback.wav")
            sf.write(fallback_path, audio_np, req_sample_rate, subtype='PCM_16')
            with open(fallback_path, 'rb') as f:
                data = f.read()
            response = send_file(io.BytesIO(data), mimetype='audio/wav')
            response.headers['X-DSP-Error'] = str(dsp_err).replace('\n', ' ')
            return response
