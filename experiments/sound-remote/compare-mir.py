"""Run from the plugin root with NumPy, SciPy and Node. Thresholds use enrollment and, for the stricter variants, two separate guitar tracks."""
import json
import subprocess
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np
from numpy.lib.stride_tricks import sliding_window_view
from scipy.fft import dct
from scipy.io import wavfile
from scipy.ndimage import maximum_filter1d
from scipy.signal import resample_poly

RATE, WINDOW, HOP = 22050, 512, 128
MS = HOP * 1000 / RATE
FREQ = np.fft.rfftfreq(WINDOW, 1 / RATE)
HIGH = (FREQ >= 2000) & (FREQ <= 8000)
EDGES = 700 * np.expm1(np.linspace(0, np.log1p(8000 / 700), 34))
MEL = np.array([np.maximum(0, np.minimum((FREQ-a)/(b-a), (c-FREQ)/(c-b)))
                for a, b, c in zip(EDGES, EDGES[1:], EDGES[2:])])
MODES = ['baseline', 'flux', 'super', 'adaptive', 'window600', 'window800', 'floor', 'gate', 'mask', 'nlms', 'dtw', 'delta',
         'super-safe', 'dtw-safe', 'delta-safe']
FIELD = Path('artifacts/sound-player')


def read(directory):
    meta = json.loads((directory / 'details.json').read_text())
    sr, pcm = wavfile.read(directory / 'wave.wav')
    assert sr == RATE and pcm.shape[1] == 2
    return meta, pcm


def spectrum(wave):
    return np.fft.rfft(sliding_window_view(wave, WINDOW)[::HOP] * np.hanning(WINDOW))


def mfcc(magnitude):
    power = np.einsum('tf,bf->tb', magnitude**2, MEL)
    return dct(np.log(np.maximum(power, 1e-10)), norm='ortho', axis=1)[:, 1:14]


def norm(rows):
    return rows / np.maximum(1e-8, np.linalg.norm(rows, axis=-1, keepdims=True))


def flux(mag, superflux):
    x = np.log1p(100 * mag[:, HIGH])
    previous = maximum_filter1d(x, 3, axis=1) if superflux else x
    lag = 2 if superflux else 1
    return np.r_[np.zeros(lag), np.maximum(0, x[lag:] - previous[:-lag]).mean(axis=1)]


def local_peaks(values, adaptive, absolute):
    # Two-hop lookahead for a confirmed local maximum. Threshold history is causal.
    peaks = []
    for i in range(3, len(values)-2):
        if values[i] <= 0 or values[i] != max(values[i-2:i+3]):
            continue
        bg = values[max(0, i-round(500/MS)):i]
        threshold = np.median(bg) + 3*np.median(abs(bg-np.median(bg))) if adaptive else absolute
        if values[i] > max(.0001, threshold):
            peaks.append(i)
    return peaks


def descriptor(cep, at):
    # Average MFCC in the 100 ms neighborhood (bounded at enrollment edges).
    radius = round(50/MS)
    return norm(cep[max(0, at-radius):at+radius+1].mean(axis=0))


def template(pcm, superflux):
    mag = abs(spectrum(pcm))
    f = flux(mag, superflux)
    first = f.argmax()
    other = np.where(abs(np.arange(len(f))-first) >= round(85/MS), f, -1).argmax()
    p, q = sorted([first, other])
    cep = mfcc(mag)
    return q-p, np.array([descriptor(cep, k) for k in [p, q]]), min(f[p], f[q]), cep[max(0,p-4):q+5:2]


def subsequence(seq, tmpl):
    # Open begin/end. Allowed steps (1,1), (2,1), (1,2) bound local warp.
    cost = 1 - np.einsum('if,jf->ij', norm(tmpl), norm(seq))
    rows, cols = cost.shape
    d = np.full((rows+2, cols+2), np.inf)
    start = np.zeros_like(d, dtype=int)
    d[1, 1:] = 0
    start[1, 1:] = np.arange(cols+1)
    j = np.arange(2, cols+2)
    for i in range(2, rows+2):
        candidates = np.array([d[i-1,j-1], d[i-2,j-1]+cost[max(0,i-3)], d[i-1,j-2]])
        which = candidates.argmin(axis=0)
        d[i,j] = candidates[which,j-2] + cost[i-2]
        start[i,j] = np.choose(which, [start[i-1,j-1], start[i-2,j-1], start[i-1,j-2]])
    return d[-1,2:]/rows, start[-1,2:]


def delta(x):
    return np.diff(x, axis=0, prepend=x[:1])


def guitar(prefix):
    sr, wave = wavfile.read(next(Path('artifacts/sound-lab-data/guitar').glob(prefix+'*.wav')))
    if np.issubdtype(wave.dtype, np.integer):
        wave = wave.astype(float) / (1 << (8*wave.itemsize-1))
    return resample_poly(wave, RATE//np.gcd(sr,RATE), sr//np.gcd(sr,RATE))


def model(waves):
    out = {}
    for sup in [False, True]:
        demos = [template(w, sup) for w in waves]
        gaps, shapes, levels, seq = zip(*demos)
        tolerance = max(.06, max(1-(shapes[0]*shapes[1]).sum(axis=1)) * 1.5)
        out[sup] = (np.mean(gaps), shapes, min(levels)*.12, tolerance)
    for mode in ['dtw', 'delta']:
        ts = [delta(x) if mode == 'delta' else x for x in seq]
        cutoff = max(.06, max(subsequence(a,b)[0].min() for a,b in [ts,ts[::-1]]) * 1.3)
        out[mode] = ts, cutoff
    # Calibrate three extra thresholds on separate tracks. No evaluation clip
    # or prompt label enters these thresholds. Keep a 20% margin to the closest impostor.
    gap, shapes, absolute, tolerance = out[True]
    out['super-safe'] = tolerance
    for mode in ['dtw','delta']:
        out[mode+'-safe'] = out[mode]
    for prefix in ['03_BN1','05_Rock3']:
        music = guitar(prefix)[:RATE*12]
        mag = abs(spectrum(music))
        cep = mfcc(mag)
        peaks = local_peaks(flux(mag, True), False, absolute)
        for p in peaks:
            for q in peaks:
                if abs(q-p-gap) <= .15*gap:
                    obs = np.array([descriptor(cep,k) for k in [p,q]])
                    dist = max(np.max(1-(obs*s).sum(axis=1)) for s in shapes)
                    out['super-safe'] = min(out['super-safe'], .8*dist)
        for mode in ['dtw','delta']:
            ts, cutoff = out[mode+'-safe']
            seq = cep[::2] if mode == 'dtw' else delta(cep[::2])
            impostor = np.maximum.reduce([subsequence(seq,t)[0] for t in ts]).min()
            out[mode+'-safe'] = ts, min(cutoff, .8*impostor)
    return out


def residual(mic, ref):
    # Complex subband NLMS. A causal multi-frame filter models up to ~145 ms of delay.
    memory = np.zeros((26, mic.shape[1]), complex)
    weights = np.zeros_like(memory)
    out = np.empty_like(mic)
    for i, (x, y) in enumerate(zip(mic, ref)):
        memory[1:] = memory[:-1]
        memory[0] = y
        error = x - (weights*memory).sum(axis=0)
        weights += .15 * memory.conj()*error / (1e-5+(abs(memory)**2).sum(axis=0))
        out[i] = error
    return abs(out)


def detect(wave, fit):
    mic, ref = [spectrum(w) for w in wave.T]
    raw, backing = abs(mic), abs(ref)
    # Apply the mask to loud reference bins relative to their own frame spectrum.
    mask = 1 / np.sqrt(1 + (backing/(backing.mean(axis=1, keepdims=True)+1e-6))**2)
    mags = {'mask': raw*mask, 'nlms': residual(mic,ref)}
    results = {}
    for mode in MODES[1:]:
        mag = mags.get(mode, raw)
        cep = mfcc(mag)
        if mode.startswith(('dtw', 'delta')):
            ts, cutoff = fit[mode]
            seq = cep[::2]
            if mode.startswith('delta'):
                seq = delta(seq)
            scored = [subsequence(seq,t) for t in ts]
            ok = np.where(np.maximum(scored[0][0], scored[1][0]) <= cutoff)[0]
            events = [(2*j, 2*min(s[1][j] for s in scored)) for j in ok]
            results[mode] = events, len(ok)
            continue
        sup = mode != 'flux'
        gap, shapes, absolute, tolerance = fit[sup]
        f = flux(mag, sup)
        peaks = local_peaks(f, mode not in ('super','flux','super-safe'), absolute)
        reference = flux(backing, sup)
        events, pairs = [], 0
        for p in peaks:
            # Use the first 700 ms as a hard segment, score just two local attacks.
            duration = {'window600': 600, 'window800': 800}.get(mode, 700)
            end = p + round(duration/MS)
            if end >= len(f):
                break
            for q in peaks:
                if abs(q-p-gap) > .15*gap or q+round(50/MS) > end:
                    continue
                pairs += 1
                allowed = fit['super-safe'] if mode == 'super-safe' else tolerance
                if mode == 'floor':
                    history = mag[max(0,p-round(500/MS)):p, HIGH]
                    if not history.size or np.mean(mag[q,HIGH]**2) < 2*np.mean(history**2):
                        continue
                if mode == 'gate':
                    def ref_spike(k):
                        value = max(reference[k-int(50/MS):k-int(np.ceil(20/MS))+1])
                        bg = reference[max(0,k-95):max(1,k-9)]
                        return value > max(.001, 3*np.mean(bg))
                    if p < 10 or ref_spike(p) or ref_spike(q):
                        continue
                    allowed *= 1.3
                obs = np.array([descriptor(cep,k) for k in [p,q]])
                if max(np.max(1-(obs*s).sum(axis=1)) for s in shapes) <= allowed:
                    events.append((end,p))
                    break
        results[mode] = events, pairs
    return results


def field_events(meta, pcm, fit):
    # Never concatenate audio across inactive frames, reference switches or capture gaps.
    frames = np.array(meta['frames'])
    indices = np.flatnonzero((frames[:,3] == 1) & (frames[:,4] == 1))
    events, counts = defaultdict(list), Counter()
    if not len(indices):
        return events, counts
    breaks = (np.diff(indices) != 1) | (np.diff(frames[indices,1]) != 512)
    breaks |= abs(np.diff(frames[indices,0])-512000/RATE) > 1
    breaks |= np.diff(frames[indices,2]) != 0
    for group in np.split(indices, np.where(breaks)[0]+1):
        start = int(frames[group[0],1])-512
        stop = int(frames[group[-1],1])
        if stop-start < 2048:
            continue
        for mode, (found, count) in detect(pcm[start:stop], fit).items():
            if mode in ('gate','mask','nlms') and not frames[group[0],2]:
                continue
            counts[mode] += count
            for j, p in found:
                emit = start + j*HOP+WINDOW
                onset = start + p*HOP+WINDOW//2
                # Schedule on the same 512-sample callbacks as the deployed gate.
                k = group[np.searchsorted(frames[group,1],emit)]
                t = frames[k,0] - (frames[k,1]-onset)*1000/RATE
                if t <= meta['closeAt']:
                    events[mode].append((frames[k,0],t))
    return events, counts


def main():
    baseline = json.loads(subprocess.check_output(['node','--experimental-transform-types',
                           'experiments/sound-remote/mir-baseline.mjs']))
    totals = defaultdict(Counter)
    for session, hits in baseline.items():
        path = FIELD / session
        meta, pcm = read(path/'enrollment')
        frames = {f[0]:f[1] for f in meta['frames']}
        fit = model([pcm[frames[s['start']]-2048:frames[s['end']],0]
                     for s in meta['segments'] if s['accepted']])
        for trial in sorted(path.glob('trial-*')):
            meta, pcm = read(trial)
            if meta.get('partial'):
                continue
            events, counts = field_events(meta,pcm,fit)
            for mode in MODES:
                extra = events[mode]
                base = hits.get(trial.name)
                # Ties go to production. An earlier candidate can preempt a later true hit.
                hit = min(([tuple(base)] if base else []) + extra, key=lambda e:e[0], default=None)
                row = totals[mode]
                condition = meta['type']
                if hit:
                    if condition == 'control':
                        row['false'] += 1
                    elif hit[1] < meta['prompt']:
                        row['early'] += 1
                    elif condition == 'quiet':
                        row['resume'] += 1
                    else:
                        row['confirmed' if meta.get('cueReport') == 'yes' else 'unconfirmed'] += 1
                if extra and condition != 'quiet':
                    row['candidate_windows'] += 1
                if counts[mode] and condition == 'music':
                    row['proposed_windows'] += 1
                if hit and hit != tuple(base or []) and condition == 'music':
                    print(session[:8], trial.name, mode, round(hit[1]-meta['prompt']), flush=True)
        if session.startswith('c5a41150'):
            holdout_fit = fit
    # Same two unseen guitar tracks and 32 conditions as the preceding benchmark.
    tracks = [guitar(prefix) for prefix in ['04_Jazz1', '05_BN3']]
    length = 3*RATE
    for k, track in enumerate(tracks):
        for start in np.linspace(0,min(map(len,tracks))-length,8,dtype=int):
            ref = track[start:start+length]
            leakage = .5*np.r_[np.zeros(1654),ref[:-1654]]
            for interference in [0,tracks[1-k][start:start+length]]:
                obs = np.column_stack((leakage+interference,ref))
                for mode,(found,_) in detect(obs,holdout_fit).items():
                    totals[mode]['extra_music_false'] += bool(found)
    for mode in MODES:
        print(mode, dict(totals[mode]))


if __name__ == '__main__':
    main()
