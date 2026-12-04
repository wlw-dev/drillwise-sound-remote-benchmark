"""Prepare the exact local corpus used by the developer lab, from dataset downloads."""

import argparse
from pathlib import Path
import shutil
import subprocess

import numpy as np
from scipy.io import wavfile
from scipy.signal import find_peaks, resample_poly

parser = argparse.ArgumentParser()
for name in ("fsdd", "salamander", "esc", "guitar"):
    parser.add_argument("--" + name, type=Path, required=True)
parser.add_argument("--out", type=Path, default=Path("artifacts/sound-lab-data"))
args = parser.parse_args()
rate = 22050
for folder in ("fsdd", "instruments", "esc", "guitar"):
    (args.out / folder).mkdir(parents=True, exist_ok=True)


def source(directory, name):
    file = directory / name
    if not file.is_file():
        raise FileNotFoundError(file)
    return file


for file in args.fsdd.glob("*.wav"):
    if int(file.stem.rsplit("_", 1)[-1]) in (0, 1, 2, 3, 4, 5, 10, 11, 12, 13, 14):
        shutil.copyfile(file, args.out / "fsdd" / file.name)
for stem in (
    "00_SS3-84-Bb_comp",
    "03_BN1-129-Eb_comp",
    "03_Funk1-97-C_solo",
    "03_Rock2-142-D_comp",
    "04_Jazz1-200-B_solo",
    "05_Jazz3-150-C_comp",
    "03_SS3-98-C_comp",
    "05_Rock3-117-Bb_comp",
):
    file = source(args.guitar, stem + "_mic.wav")
    shutil.copyfile(file, args.out / "guitar" / file.name)


def write(label, i, x):
    x = x / max(abs(x).max(), 0.001) * [0.36, 0.30, 0.42][i]
    pcm = np.zeros(round(rate * 4.8), dtype=np.float32)
    offset = int(rate * (1.75 + [0.01, 0.04, 0.065][i]))
    pcm[offset : offset + len(x)] = x
    wavfile.write(args.out / "instruments" / f"{label}-{i}.wav", rate, pcm)


notes = {}
for midi, name in [(60, "C4"), (63, "Ds4"), (66, "Fs4"), (69, "A4")]:
    file = args.salamander / (name + ".wav")
    if not file.exists():
        mp3 = source(args.salamander, name + ".mp3")
        data = subprocess.check_output(
            [
                "ffmpeg",
                "-loglevel",
                "error",
                "-i",
                str(mp3),
                "-ac",
                "1",
                "-f",
                "s16le",
                "-ar",
                "44100",
                "-",
            ]
        )
        sr, signal = 44100, np.frombuffer(data, dtype="<i2")
    else:
        sr, signal = wavfile.read(file)
    x = signal.astype(float) / 32768
    if x.ndim > 1:
        x = x.mean(axis=1)
    notes[midi] = resample_poly(x, rate, sr)
for label, triad in [
    ("C-major", [60, 64, 67]),
    ("C-minor", [60, 63, 67]),
    ("G-major", [55, 59, 62]),
]:
    for i, duration in enumerate([0.46, 0.58, 0.50]):
        out = np.zeros(int((duration + 0.055) * rate))
        for j, midi in enumerate(triad):
            anchor = min(notes, key=lambda n: abs(n - midi))
            pos = np.arange(int(duration * rate)) * 2 ** (
                (midi - anchor + [0.012, -0.014, 0][i]) / 12
            )
            note = np.interp(pos, np.arange(len(notes[anchor])), notes[anchor])
            tail = int(rate * 0.065)
            note[-tail:] *= np.linspace(1, 0, tail)
            start = int(j * [0.002, 0.009, 0.005][i] * rate)
            out[start : start + len(note)] += (
                note * [[1, 0.9, 1], [0.83, 1, 0.94], [0.95, 1, 0.88]][i][j]
            )
        write(label, i, out)
for label, name in [
    ("wood", "1-101336-A-30.wav"),
    ("clap", "1-104089-A-22.wav"),
    ("click", "1-118206-A-31.wav"),
]:
    file = source(args.esc, name)
    shutil.copyfile(file, args.out / "esc" / name)
    sr, x = wavfile.read(file)
    x = x.astype(float) / 32768
    if label == "wood":
        for i, t in enumerate([0.08, 0.26, 0.45]):
            write(
                label,
                i,
                resample_poly(
                    x[int(sr * (t - 0.015)) : int(sr * (t + 0.145))], rate, sr
                ),
            )
    else:
        x = resample_poly(x, rate, sr)
        env = np.sqrt(np.convolve(x * x, np.ones(220) / 220, "same"))
        peaks, _ = find_peaks(env, distance=rate * 0.25, prominence=0.065 * env.max())
        for i, idx in enumerate(
            sorted(sorted(peaks, key=lambda k: env[k], reverse=True)[:3])
        ):
            clip = x[max(0, idx - int(0.035 * rate)) : idx + int(0.12 * rate)].copy()
            clip[-220:] *= np.linspace(1, 0, 220)
            write(label, i, clip)
