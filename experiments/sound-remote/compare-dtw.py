"""Offline MFCC + bounded DTW on local sound-player recordings (NumPy, SciPy).

Run with python3 experiments/sound-remote/compare-dtw.py artifacts/sound-player.
Scores are diagnostic distances. Lower is closer. Prompt times only label output.
"""
import argparse
import json
from pathlib import Path

import numpy as np
from scipy.fft import dct
from scipy.io import wavfile
from numpy.lib.stride_tricks import sliding_window_view

HOP = 220
WINDOW = 552


def read(directory):
    meta = json.loads((directory / 'details.json').read_text())
    rate, pcm = wavfile.read(directory / 'wave.wav')
    if rate != 22050 or pcm.ndim != 2 or pcm.shape[1] != 2:
        raise ValueError(f'Unexpected recording format in {directory}')
    return meta, pcm


def features(wave, derivative):
    windows = sliding_window_view(wave, WINDOW)[::HOP]
    power = abs(np.fft.rfft(windows * np.hanning(WINDOW), 1024)) ** 2
    frequencies = np.fft.rfftfreq(1024, 1 / 22050)
    edges = 700 * np.expm1(np.linspace(0, np.log1p(8000 / 700), 34))
    banks = [np.maximum(0, np.minimum((frequencies - a) / (b - a),
                                       (c - frequencies) / (c - b)))
             for a, b, c in zip(edges, edges[1:], edges[2:])]
    cepstra = dct(np.log(np.maximum(np.einsum('tf,bf->tb', power, banks), 1e-10)),
                  norm='ortho', axis=1)[:, 1:14]
    if derivative:
        cepstra = np.diff(cepstra, axis=0, prepend=cepstra[:1])
    return cepstra / np.maximum(np.linalg.norm(cepstra, axis=1, keepdims=True), 1e-9)


def distance(sequence, template):
    # Score each fixed-duration window independently, allowing internal tempo variation.
    length = len(template)
    count = len(sequence) - length + 1
    costs = 1 - np.einsum('tf,sf->ts', template, sequence)
    prev = np.full((length + 1, count), np.inf)
    prev[0] = 0
    for i in range(length):
        row = np.full_like(prev, np.inf)
        for j in range(max(0, i - length // 5), min(length, i + length // 5 + 1)):
            local = costs[i, j:j + count]
            row[j + 1] = np.minimum(np.minimum(prev[j + 1], row[j]) + local,
                                    prev[j] + 2 * local)
        prev = row
    return prev[-1] / (2 * length)


def inspect(session, derivative, compare_reference):
    meta, wave = read(session / 'enrollment')
    frames = np.array(meta['frames'])
    templates = []
    for cue in meta['segments']:
        if cue['accepted']:
            start, end = np.interp([cue['start'], cue['end']], frames[:, 0], frames[:, 1]).round().astype(int)
            templates.append(features(wave[start - 2048:end, 0], derivative))
    if len(templates) != 2 or meta.get('issue'):
        return
    for trial in sorted(session.glob('trial-*')):
        meta, wave = read(trial)
        if meta.get('partial'):
            continue
        frames = np.array(meta['frames'])
        seq = features(wave[:, 0], derivative)
        scores = [distance(seq, t) for t in templates]
        n = min(map(len, scores))
        worst = np.maximum(scores[0][:n], scores[1][:n])
        start = np.arange(n) * HOP
        end = start + (max(map(len, templates)) - 1) * HOP + WINDOW
        # Exclude gaps and windows containing any inactive capture frame.
        invalid = (frames[:, 4] == 0) | (np.abs(np.diff(frames[:, 0], prepend=frames[0, 0]) - 512000 / 22050) > 1)
        cumulative = np.r_[0, np.cumsum(invalid)]
        lo = np.searchsorted(frames[:, 1], start, side='right')
        hi = np.searchsorted(frames[:, 1], end, side='left')
        valid = cumulative[hi + 1] == cumulative[lo]
        if compare_reference and meta['type'] != 'quiet':
            # Compare the same two demonstrations with both recorded channels.
            # A negative margin means the microphone is the closer match even
            # at the video's best alignment. Missing reference is inconclusive.
            ref = features(wave[:, 1], derivative)
            ref_scores = np.maximum.reduce([distance(ref, t)[:n] for t in templates])
            power_sum = np.r_[0, np.cumsum(wave[:, 1].astype(float) ** 2)]
            audible = power_sum[end] - power_sum[start] > 1e-10
            ref_scores[~audible] = np.inf
            lag = int(np.ceil(.65 * 22050 / HOP))
            lead = int(np.ceil(.12 * 22050 / HOP))
            reference_distance = np.full(n, np.inf)
            for shift in range(-lag, lead + 1):
                left, right = max(0, -shift), min(n, n - shift)
                reference_distance[left:right] = np.minimum(
                    reference_distance[left:right], ref_scores[left + shift:right + shift])
            starts = np.arange(n) - lag
            ends = np.arange(n) + lead
            valid &= (starts >= 0) & (ends < n)
            # Check recorded reference availability and continuity throughout
            # the latency interval. The future side adds 120 ms of lookahead.
            unavailable = (frames[:, 2] == 0) | invalid
            missing = np.r_[0, np.cumsum(unavailable)]
            valid &= missing[hi[np.clip(ends, 0, n-1)] + 1] == missing[lo[np.clip(starts, 0, n-1)]]
            valid &= np.isfinite(reference_distance)
            worst = worst - reference_distance
        time = np.interp(start + 2048, frames[:, 1], frames[:, 0])
        positive = (time >= meta.get('prompt', np.inf)) & (time <= meta['closeAt'])
        def best(mask):
            return f'{worst[mask].min():.3f}' if mask.any() else '-'
        print(session.name[:8], trial.name, meta['type'], best(valid & positive), best(valid & ~positive))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('recordings', type=Path)
    parser.add_argument('--derivative', action='store_true', help='Compare changes in cepstra over time')
    parser.add_argument('--compare-reference', action='store_true', help='For playback rows report microphone minus best reference distance')
    args = parser.parse_args()
    print('session trial condition best-in-cue-window best-outside')
    for directory in sorted(args.recordings.iterdir()):
        if (directory / 'enrollment/details.json').exists():
            inspect(directory, args.derivative, args.compare_reference)
