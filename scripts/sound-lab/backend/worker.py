"""Local JSON-lines DSP worker. Each template has its own fingerprint index."""

import base64
from contextlib import redirect_stdout
import functools
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

import numpy as np
from numba import njit, set_num_threads
from scipy.io import wavfile
from scipy.signal import resample_poly
from scipy.spatial.distance import cdist

set_num_threads(1)
RATE = 22050
ROOT = Path(tempfile.mkdtemp(prefix="sound-lab-"))


def pcm(encoded):
    return np.frombuffer(base64.b64decode(encoded, validate=True), dtype="<f4")


@functools.lru_cache(4)
def scattering_transform(size):
    from kymatio.numpy import Scattering1D

    return Scattering1D(J=8, Q=12, shape=size, oversampling=1)


def scattering(encoded, minimum):
    signal = resample_poly(pcm(encoded), 160, 441)
    size = max(minimum, 2 ** int(np.ceil(np.log2(len(signal)))))
    start = (size - len(signal)) // 2
    padded = np.pad(signal, (start, size - len(signal) - start))
    rows = scattering_transform(size)(padded)[
        1:, (start + 127) // 128 : (start + len(signal) + 127) // 128
    ]
    return np.log(np.maximum(rows.T, 1e-6)).tolist()


@functools.lru_cache(96)
def spectral(encoded):
    x = pcm(encoded)
    x = x / max(float(np.max(np.abs(x))), 1e-10)
    t = np.arange(-255, 257)
    sigma = RATE * 0.002
    window = np.exp(-((t / sigma) ** 2))
    frames = np.lib.stride_tricks.sliding_window_view(x, 512)[::40]
    power = (
        np.abs(np.fft.rfft(frames * window))
        + np.abs(np.fft.rfft(frames * (-2 * window * t / sigma**2)))
    ) / 2
    freq = np.fft.rfftfreq(512, 1 / RATE)
    return power[:, (freq >= 1000) & (freq <= 9000)]


@njit
def subsequence(costs):
    # Free start/end in the query. Track the origin of the winning path.
    m, n = costs.shape
    prev = np.zeros(n + 1)
    starts = np.arange(n + 1)
    for i in range(m):
        alpha = 2 + 0.9 ** min(i, m - 1 - i)
        row = np.full(n + 1, np.inf)
        origins = np.zeros(n + 1, dtype=np.int64)
        for j in range(1, n + 1):
            value = costs[i, j - 1]
            best, origin = prev[j - 1] + value, starts[j - 1]
            if prev[j] + alpha * value < best:
                best, origin = prev[j] + alpha * value, starts[j]
            if row[j - 1] + alpha * value < best:
                best, origin = row[j - 1] + alpha * value, origins[j - 1]
            row[j], origins[j] = best, origin
        prev, starts = row, origins
    return prev[1:], starts[1:]


def find(template, probe):
    ref, query = spectral(template), spectral(probe)
    # Each segmented probe contains one candidate cue. Use upstream single-match
    # mode in both directions, including the 7% duration tolerance.
    costs = cdist(ref, query)
    m, n = costs.shape
    candidates = []
    ends = np.arange(n)
    for reverse in (False, True):
        scores, starts = subsequence(costs[::-1, ::-1] if reverse else costs)
        eligible = np.abs(ends + 1 - starts - m) <= 0.07 * m
        valid = bool(np.any(eligible))
        j = int(np.argmin(np.where(eligible, scores, np.inf) if valid else scores))
        lo, hi = int(starts[j]), j
        if reverse:
            lo, hi = n - 1 - hi, n - 1 - lo
        candidates.append((not valid, float(scores[j]), lo, hi))
    invalid, score, start, end = min(candidates)
    return dict(
        score=score,
        eligible=not invalid,
        range=[(start * 40 + 256) / RATE, (end * 40 + 256) / RATE],
    )


def run(args, env=None):
    result = subprocess.run(args, capture_output=True, text=True, env=env, timeout=45)
    if result.returncode or "Exception in thread" in result.stderr:
        raise RuntimeError((result.stderr or result.stdout)[-1800:])
    return result.stdout, result.stderr


def write_wave(file, signal):
    wavfile.write(file, RATE, np.round(np.clip(signal, -1, 1) * 32767).astype("<i2"))


def fingerprint(method, template, probe):
    digest = hashlib.sha256(base64.b64decode(template)).hexdigest()
    directory = ROOT / method / digest
    directory.mkdir(parents=True, exist_ok=True)
    marker = directory / "indexed"
    if method == "olaf":
        db = directory / ".olaf/db"
        db.mkdir(parents=True, exist_ok=True)
        env = dict(os.environ, HOME=str(directory))
        ref, query = directory / "ref.raw", directory / "query.raw"
        if not marker.exists():
            resample_poly(pcm(template), 320, 441).astype("<f4").tofile(ref)
            _, log = run(["olaf_core", "store", str(ref), "reference.wav"], env)
            marker.write_text(log)
        resample_poly(pcm(probe), 320, 441).astype("<f4").tofile(query)
        output, query_log = run(["olaf_core", "query", str(query), "query.wav"], env)
        counts = [
            int(m[1])
            for line in output.splitlines()
            if (m := re.match(r"^(\d+),[^,]+,[^,]+, reference\.wav,", line))
        ]
        count = max(counts, default=0)
        counts_in = [
            re.search(r"(\d+) fp's from", text)
            for text in (marker.read_text(), query_log)
        ]
        stats = " · Reference / test fingerprints " + " / ".join(m[1] if m else "?" for m in counts_in)
        return dict(
            score=count, hit=bool(count), reason=f"Found {count} aligned fingerprints" + stats
        )
    ref, query = directory / "reference.wav", directory / "query.wav"
    java = [
        "java",
        "-XX:ActiveProcessorCount=1",
        "-Xmx256m",
        "--add-opens=java.base/java.nio=ALL-UNNAMED",
        "--add-opens=java.base/sun.nio.ch=ALL-UNNAMED",
        "-Dlmdbjava.native.lib=/usr/local/lib/liblmdb.so",
        "-Duser.home=" + str(directory),
        "-jar",
        "/opt/lab/panako.jar",
    ]
    (directory / ".panako").mkdir(exist_ok=True)
    opts = ["STRATEGY=PANAKO", "PANAKO_LMDB_FOLDER=" + str(directory / "db")]
    if not marker.exists():
        write_wave(ref, pcm(template))
        out, log = run(java + ["store", *opts, str(ref)])
        if "Exception" in log or "Error" in log:
            raise RuntimeError(log[-1800:])
        stored = re.search(r"Stored (\d+) fingerprints for", log)
        if not stored and "no prints extracted" not in log:
            raise RuntimeError("Panako did not confirm reference indexing - " + log[-700:])
        marker.write_text(stored[1] if stored else "0")
    write_wave(query, pcm(probe))
    out, log = run(java + ["query", *opts, str(query)])
    if "Exception" in log or "Error" in log:
        raise RuntimeError(log[-1800:])
    matches = [line.split(";") for line in out.splitlines() if str(ref) in line]
    count = max(
        (float(fields[9].strip()) for fields in matches if len(fields) > 9), default=0
    )
    queried = re.search(r"Query for (\d+) prints", log)
    if not queried:
        raise RuntimeError("Panako did not report a query count - " + log[-700:])
    reason = (
        f"Matched {count:g} fingerprints · Reference / test fingerprints {marker.read_text()} / {queried[1]}"
    )
    if int(marker.read_text()) == 0 or int(queried[1]) == 0:
        reason += " · Too few spectral events in the short clip"
    return dict(score=count, hit=count > 0, reason=reason)


@functools.lru_cache(1)
def soft_loss():
    import torch
    from ddtw import SDTW

    torch.set_num_threads(1)
    return SDTW(cost_function="MSE", gamma=0.1, normalization="N", backend="cpu_numba")


def tensor(rows):
    import torch

    return torch.tensor(rows, dtype=torch.float32)[None] / 10


def soft_value(a, b, weights):
    # Symmetric Soft-DTW divergence removes smoothing's self-distance bias.
    fn = soft_loss()
    x, y = a * weights.sqrt(), b * weights.sqrt()

    def dist(first, second):
        return fn(X=first.contiguous(), Y=second.contiguous()).mean()

    return (dist(x, y) + dist(y, x) - dist(x, x) - dist(y, y)) / 2


def handle(req):
    op = req["op"]
    if op == "scattering":
        return scattering(req["audio"], req.get("minimum", 8192))
    if op == "find":
        return find(req["template"], req["probe"])
    if op in ("panako", "olaf"):
        return fingerprint(op, req["template"], req["probe"])
    if op == "aubio":
        file = ROOT / "onsets.wav"
        write_wave(file, pcm(req["audio"]))
        out, _ = run(["aubioonset", "-i", str(file), "-T", "seconds"])
        return [float(line) for line in out.splitlines() if line.strip()]
    import torch

    if op == "train":
        triples = [[tensor(x) for x in tri] for tri in req["triples"]]
        logits = torch.zeros(12, requires_grad=True)
        optimizer = torch.optim.Adam([logits], lr=0.06)
        for _ in range(3):
            for a, p, n in triples:
                w = logits.softmax(0) * 12
                loss = torch.nn.functional.softplus(
                    soft_value(a, p, w) - soft_value(a, n, w)
                )
                optimizer.zero_grad()
                loss.backward()
                optimizer.step()
        return (logits.softmax(0) * 12).detach().tolist()
    if op == "soft":
        with torch.no_grad():
            return float(
                soft_value(
                    tensor(req["a"]), tensor(req["b"]), torch.tensor(req["weights"])
                )
            )
    raise ValueError("unknown operation")


for line in sys.stdin:
    try:
        message = json.loads(line)
        with redirect_stdout(sys.stderr):
            payload = json.dumps({"value": handle(message)}, allow_nan=False)
    except Exception as error:
        payload = json.dumps({"error": f"{type(error).__name__}: {error}"})
    print(payload, flush=True)
