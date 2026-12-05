"""Paired playback replay. Run from repo root; uses the same corpus as compare-mir.py."""

import json
import runpy
import subprocess
import sys
import tempfile
from collections import Counter
from pathlib import Path

import numpy as np
from scipy.ndimage import maximum_filter1d
from scipy.signal import butter, correlate, lfilter, sosfilt

mir = runpy.run_path(str(Path(__file__).with_name("compare-mir.py")))
RATE, HOP, WINDOW, MS = (mir[k] for k in ("RATE", "HOP", "WINDOW", "MS"))
MODES = [
    "baseline",
    "source",
    "source+match",
    "stable+match",
    "agreement",
    "agreement+match",
    "fingerprint",
    "fingerprint+match",
    "fingerprint+source",
    "isolated",
    "isolated+match",
    "isolated+agreement",
    "segment+agreement",
    "segment+fingerprint",
    "segment+both",
    "segment+reference-match",
    "segment+noise-rescue",
    "segment+standard",
    "segment+residual",
    "segment+shared-delay",
    "segment+shared-delay+agreement",
    "segment+ref",
    "segment+ref+match",
    "segment+ref+agreement",
]


def rises(wave):
    spec = abs(mir["spectrum"](wave))
    x = np.log1p(100 * spec[:, mir["HIGH"]])
    return np.maximum(0, x - np.vstack([x[:2], maximum_filter1d(x, 3, axis=1)[:-2]]))


def fingerprints(wave):
    # Compare new energy only. Summing subbands discards fine tuning changes between strikes.
    mag = abs(mir["spectrum"](wave))
    groups = np.array_split(
        np.where((mir["FREQ"] >= 300) & (mir["FREQ"] <= 9500))[0], 32
    )
    levels = np.array([np.linalg.norm(mag[:, g], axis=1) for g in groups]).T
    windows = np.lib.stride_tricks.sliding_window_view(
        np.pad(levels, ((20, 0), (0, 0)), mode="edge"), 21, axis=0
    )
    above = np.maximum(0, levels - np.median(windows[:, :, :-3], axis=2))
    return mir["norm"](np.sqrt(maximum_filter1d(above, 3, axis=0)))


def enroll(waves, tracks):
    # Assign weight only to bins whose transient survives in every demonstrated strike.
    rng = np.random.default_rng(951)
    stable, prints = [], []
    for wave in waves:
        clean = rises(wave)
        values = clean.mean(axis=1)
        first = values.argmax()
        second = np.where(
            abs(np.arange(len(values)) - first) >= round(85 / MS), values, -1
        ).argmax()
        prints.append(fingerprints(wave)[sorted([first, second])])
        backgrounds = [
            rng.normal(size=len(wave)),
            lfilter([0.04], [1, -0.96], rng.normal(size=len(wave))),
        ]
        for track in tracks:
            at = rng.integers(len(track) - len(wave))
            backgrounds.append(track[at : at + len(wave)])
        copies = [
            rises(
                wave
                + bg * np.linalg.norm(wave) / np.linalg.norm(bg) * 10 ** (-snr / 20)
            )
            for bg in backgrounds
            for snr in [-6, 0, 6, 12]
        ]
        for p in [first, second]:
            local = [
                c[max(0, p - 2) : p + 3].max(axis=0)
                / (1e-4 + np.quantile(c, 0.8, axis=0))
                for c in copies
            ]
            stable.append(np.median(local, axis=0))
    weights = np.log1p(np.min(stable, axis=0))
    weights /= max(1e-8, weights.sum())
    return weights, mir["model"](waves), prints


def isolated(p, q, flux):
    # Same half-second closing context as the baseline. An attack is at least
    # as salient as every other separate event around the putative command.
    a, b = max(0, p - round(250 / MS)), q + round(450 / MS)
    axis = np.arange(a, b)
    outside = (abs(axis - p) > round(60 / MS)) & (abs(axis - q) > round(60 / MS))
    competing = flux[axis[outside]].max()
    return bool(min(flux[p], flux[q]) > max(1e-4, competing))


def reference_copy_test(pcm):
    # A matching transient in the actual video can veto a pair even when both
    # classifiers recognize the cue. Test the plausible delay range independently per strike.
    high = sosfilt(
        butter(3, [2000, 8000], btype="bandpass", fs=RATE, output="sos"), pcm, axis=0
    )
    cache = {}

    def correlations(k):
        if k not in cache:
            pos = k * HOP + WINDOW // 2
            a, b = pos - 176, pos + 662
            left, right = a - round(0.65 * RATE), b + round(0.12 * RATE)
            if left < 0 or right > len(pcm):
                return None
            mic = high[a:b, 0]
            ref = high[left:right, 1]
            power = np.r_[0, np.cumsum(ref * ref)]
            window_power = power[len(mic) :] - power[: -len(mic)]
            dots = correlate(ref, mic, mode="valid", method="fft")
            corr = abs(dots) / np.sqrt(
                1e-14 + np.maximum(0, window_power) * np.dot(mic, mic)
            )
            index = int(corr.argmax())
            aligned = left + index
            background = round(0.10 * RATE)
            clear = False
            if aligned >= background:
                # Fit the path on the attack itself, giving the video the best
                # chance to explain it, then check the unexplained attack against
                # preceding residual background under the very same path.
                gain = dots[index] / max(window_power[index], 1e-12)
                error = mic - gain * high[aligned : aligned + len(mic), 1]
                prior = (
                    high[a - background : a, 0]
                    - gain * high[aligned - background : aligned, 1]
                )
                energy = np.mean(error**2)
                clear = energy > max(
                    1e-10, 0.20 * np.mean(mic**2), 2 * np.mean(prior**2)
                )
            cache[k] = (corr, clear) if np.dot(mic, mic) > 1e-10 else None
        return cache[k]

    def compare(p, q):
        a, b = correlations(p), correlations(q)
        if a is None or b is None:
            return False, False, False, None
        (a, residual_a), (b, residual_b) = a, b
        # A single acoustic path should explain BOTH onsets at a consistent delay.
        # Allow 5 ms of drift or reflection differences either side of the first peak.
        shared = np.minimum(maximum_filter1d(a, 2 * round(0.005 * RATE) + 1), b)
        return (
            bool(max(a.max(), b.max()) < 0.50),
            bool(shared.max() < 0.50),
            bool(residual_a and residual_b),
            int(shared.argmax()) - round(0.65 * RATE),
        )

    return compare


def propose(pcm, model):
    independent = reference_copy_test(pcm)
    weights, fit, prints = model
    mic_print = fingerprints(pcm[:, 0])
    ref_print = fingerprints(pcm[:, 1])
    templates = np.array(prints)
    repeat = (templates[0] * templates[1]).sum(axis=1)
    minimum = np.maximum(0.72, repeat - 0.10)

    def similarity(view):
        return np.einsum("tf,ksf->kst", view, templates).min(axis=0)

    mic_score, ref_score = similarity(mic_print), similarity(ref_print)
    r = rises(pcm[:, 0])
    cep = mir["mfcc"](abs(mir["spectrum"](pcm[:, 0])))
    gap, shapes, absolute, _ = fit[True]
    peaks = mir["local_peaks"](r.mean(axis=1), False, absolute)
    weighted = mir["local_peaks"](np.einsum("tb,b->t", r, weights), True, 0)
    pairs = {}
    for channel, stream in enumerate([peaks, weighted]):
        for p in stream:
            # Wait for the second attack's source history (+120ms) and a 500ms closing interval.
            for q in stream:
                if abs(q - p - gap) > 0.15 * gap:
                    continue
                end = int(np.ceil(((q + round(500 / MS)) * HOP + WINDOW) / 512) * 512)
                if end > len(pcm):
                    continue
                obs = np.array([mir["descriptor"](cep, k) for k in [p, q]])
                distance = max(np.max(1 - (obs * s).sum(axis=1)) for s in shapes)
                if distance <= fit["super-safe"]:
                    pairs[(p, q)] = pairs.get((p, q), 0) | (1 << channel)
    # Agreement must refer to the same two attacks, within two analysis hops.
    result = []
    for (p, q), flags in pairs.items():
        agree = flags == 3 or any(
            (f | flags) == 3 and max(abs(p - a), abs(q - b)) <= 2
            for (a, b), f in pairs.items()
        )
        end = int(np.ceil(((q + round(500 / MS)) * HOP + WINDOW) / 512) * 512)
        # Require a better match than any video transient in the available delay interval.
        matches = []
        for stroke, k in enumerate([p, q]):
            a, b = max(0, k - 2), k + 3
            score = mic_score[stroke, a:b].max()
            ref = ref_score[
                stroke, max(0, k - round(650 / MS)) : k + round(120 / MS) + 1
            ].max()
            matches.append(score >= minimum[stroke] and score > ref + 0.03)
        result.append(
            [
                end,
                p * HOP + WINDOW // 2,
                q * HOP + WINDOW // 2,
                flags,
                agree,
                bool(all(matches)),
                isolated(p, q, r.mean(axis=1)),
                *independent(p, q),
            ]
        )
    return sorted(result)


def main(tmp):
    base = json.loads(
        subprocess.check_output(
            [
                "node",
                "--experimental-transform-types",
                "experiments/sound-remote/mir-baseline.mjs",
                "--candidates",
                "--partial",
            ]
        )
    )
    plugin = (
        json.loads(
            subprocess.check_output(
                [
                    "node",
                    "--experimental-transform-types",
                    "experiments/sound-remote/verify-plugin-fusion.mjs",
                    "--json",
                ]
            )
        )
        if "--plugin" in sys.argv
        else {}
    )
    jobs, records = [], []
    train = [mir["guitar"](n) for n in ["03_BN1", "05_Rock3"]]

    def add(wave, session, model, record, first_time=0, full=False):
        if len(wave) < 2048:
            return
        file = tmp / f"{len(jobs)}.f32"
        wave.astype("<f4").tofile(file)
        pairs = propose(wave, model)
        jobs.append(
            dict(file=str(file), session=str(session), pairs=pairs, fullGate=full)
        )
        record["chunks"].append((len(jobs) - 1, first_time))

    for name, production in base.items():
        session = mir["FIELD"] / name
        meta, wave = mir["read"](session / "enrollment")
        frames = {f[0]: f[1] for f in meta["frames"]}
        model = enroll(
            [
                wave[frames[s["start"]] - 2048 : frames[s["end"]], 0]
                for s in meta["segments"]
                if s["accepted"]
            ],
            train,
        )
        if plugin and plugin[name]["limits"]:
            limits = plugin[name]["limits"]
            expected = model[1]
            assert np.allclose(
                [limits["gap"], limits["level"], limits["cost"]],
                [expected[True][0], expected[True][2], expected["super-safe"]],
                rtol=1e-6,
                atol=1e-8,
            ), name
        for trial in sorted(session.glob("trial-*")):
            m, wave = mir["read"](trial)
            if m.get("partial"):
                continue
            rec = dict(
                meta=m,
                actual=plugin[name]["trials"][trial.name] if plugin else None,
                partial=not (session / "trial-8/details.json").exists(),
                base=production["hits"].get(trial.name),
                candidates=production["candidates"].get(trial.name, []),
                chunks=[],
                name=name[:8] + "/" + trial.name,
            )
            records.append(rec)
            f = np.array(m["frames"])
            idx = np.flatnonzero((f[:, 2] == 1) & (f[:, 3] == 1) & (f[:, 4] == 1))
            if not len(idx):
                continue
            breaks = (
                (np.diff(idx) != 1)
                | (np.diff(f[idx, 1]) != 512)
                | (abs(np.diff(f[idx, 0]) - 512000 / RATE) > 1)
            )
            # The exact confirmed field recordings, re-framed as audio coming
            # exclusively from a video. This stresses models that override a source veto.
            replay_video = (
                not rec["partial"]
                and m["type"] == "music"
                and m.get("cueReport") == "yes"
            )
            if replay_video:
                video_rec = dict(
                    meta=dict(type="field-as-video"),
                    base=None,
                    chunks=[],
                    name="field-as-video",
                )
                records.append(video_rec)
            for group in np.split(idx, np.where(breaks)[0] + 1):
                start = int(f[group[0], 1]) - 512
                add(
                    wave[start : int(f[group[-1], 1])],
                    session,
                    model,
                    rec,
                    f[group[0], 0] - 512000 / RATE,
                )
                if replay_video:
                    ref = wave[start : int(f[group[-1], 1]), 0]
                    mic = (
                        0.8 * np.pad(ref, (1654, 0))[: len(ref)]
                        + 0.12 * np.pad(ref, (1900, 0))[: len(ref)]
                    )
                    add(
                        np.column_stack((mic, ref)),
                        session,
                        model,
                        video_rec,
                        full=True,
                    )
        if name.startswith("c5a41150"):
            hold = session, model
            enrollment, audio = mir["read"](session / "enrollment")
            example = next(s for s in enrollment["segments"] if s["accepted"])
            knock = audio[frames[example["start"]] - 2048 : frames[example["end"]], 0]
    tracks = [mir["guitar"](s) for s in ["04_Jazz1", "05_BN3"]]
    length = 3 * RATE
    for k, track in enumerate(tracks):
        for start in np.linspace(0, min(map(len, tracks)) - length, 8, dtype=int):
            ref = track[start : start + length]
            for bg in [0, tracks[1 - k][start : start + length]]:
                rec = dict(
                    meta=dict(type="holdout"), base=None, chunks=[], name="holdout"
                )
                records.append(rec)
                add(
                    np.column_stack(
                        (0.5 * np.r_[np.zeros(1654), ref[:-1654]] + bg, ref)
                    ),
                    *hold,
                    rec,
                    full=True,
                )
    # Same physical cue put in the video channel versus only in the microphone.
    # Enrollment reuse makes this a source-attribution control, not an independent positive.
    for offset in [0, 3, 6, 9]:
        backing = tracks[0][offset * RATE : (offset + 4) * RATE].copy()
        injection = np.zeros(len(backing))
        injection[2 * RATE : 2 * RATE + len(knock)] = knock * (0.2 / max(abs(knock)))
        for delay in [0, round(0.075 * RATE), round(0.159 * RATE)]:
            for video in [False, True]:
                ref = backing + (injection if video else 0)
                mic = 0.4 * np.pad(ref, (delay, 0))[: len(ref)] + (
                    0 if video else 0.4 * injection
                )
                rec = dict(
                    meta=dict(type="video" if video else "local-synthetic"),
                    base=None,
                    chunks=[],
                    name="source-check",
                )
                records.append(rec)
                add(np.column_stack((mic, ref)), *hold, rec, full=True)
                if video:
                    # Nonlinear speaker, reflection, unrelated background: challenge the veto
                    # when a copy of the enrolled cue is in the video itself.
                    distorted = (
                        np.tanh(5 * mic) / 3 + 0.15 * np.pad(mic, (315, 0))[: len(mic)]
                    )
                    rec = dict(
                        meta=dict(type="video-mixed"),
                        base=None,
                        chunks=[],
                        name="source-check",
                    )
                    records.append(rec)
                    add(
                        np.column_stack(
                            (
                                distorted
                                + 0.2 * tracks[1][offset * RATE :][: len(mic)],
                                ref,
                            )
                        ),
                        *hold,
                        rec,
                        full=True,
                    )
    for action in ["previous", "next"]:
        sr, cue = mir["wavfile"].read("artifacts/sound-lab/" + action + "-test.wav")
        assert sr == RATE
        if np.issubdtype(cue.dtype, np.integer):
            cue = cue.astype(float) / (1 << (8 * cue.itemsize - 1))
        for offset in [0, 3, 6, 9]:
            ref = tracks[0][offset * RATE :][: len(cue)]
            for gain in [0.25, 1, 2]:
                rec = dict(
                    meta=dict(type="direction"), base=None, chunks=[], name="direction"
                )
                records.append(rec)
                add(
                    np.column_stack(
                        (gain * cue + 0.4 * np.pad(ref, (1654, 0))[: len(cue)], ref)
                    ),
                    *hold,
                    rec,
                    full=True,
                )

    def distractors():
        for prefix in ["03_Funk1", "05_Jazz3"]:
            track = mir["guitar"](prefix)
            for t in np.arange(0, len(track) / RATE - 1.15, 0.75):
                clip = track[int(t * RATE) : int((t + 1.15) * RATE)]
                yield np.pad(clip, (RATE, int(3.4 * RATE) - RATE - len(clip)))
        corpus = Path("artifacts/sound-lab-data")
        files = list((corpus / "instruments").glob("*.wav"))
        for speaker in ["jackson", "george"]:
            files += list((corpus / "fsdd").glob("*_" + speaker + "_0.wav"))
        for file in sorted(files):
            sr, x = mir["wavfile"].read(file)
            if np.issubdtype(x.dtype, np.integer):
                x = x.astype(float) / (1 << (8 * x.itemsize - 1))
            x = mir["resample_poly"](
                x, RATE // np.gcd(sr, RATE), sr // np.gcd(sr, RATE)
            )
            if file.parent.name == "fsdd":
                x = np.pad(0.25 * x, (RATE, 3 * RATE - len(x)))
            yield x

    for i, x in enumerate(distractors()):
        rec = dict(
            meta=dict(type="distractor"), base=None, chunks=[], name="distractor"
        )
        records.append(rec)
        ref = tracks[0][(i % 8) * RATE :][: len(x)]
        add(np.column_stack((x, ref)), *hold, rec, full=True)
    if "--plugin" in sys.argv:
        actual = json.loads(
            subprocess.check_output(
                [
                    "node",
                    "--experimental-transform-types",
                    "experiments/sound-remote/fusion-evidence.mjs",
                    "--plugin",
                ],
                input=json.dumps(jobs).encode(),
            )
        )
        totals, hits = Counter(), Counter()
        for rec in records:
            kind = rec["meta"]["type"]
            if kind in ["music", "quiet", "control"]:
                continue
            totals[kind] += 1
            events = [actual[i].get("baseline") for i, _ in rec["chunks"]]
            if any(events):
                hits[kind] += 1
                if kind == "local-synthetic":
                    assert all(
                        1850 <= e[1] <= 2000 + len(knock) * 1000 / RATE
                        for e in events
                        if e
                    )
        print("Plugin gate", dict(hits), dict(totals))
        assert totals == {
            "holdout": 32,
            "distractor": 110,
            "direction": 24,
            "field-as-video": 8,
            "video": 12,
            "video-mixed": 12,
            "local-synthetic": 12,
        }
        assert hits == {"local-synthetic": 3}
    results = json.loads(
        subprocess.check_output(
            [
                "node",
                "--experimental-transform-types",
                "experiments/sound-remote/fusion-evidence.mjs",
            ],
            input=json.dumps(jobs).encode(),
        )
    )
    print("Trial counts", Counter(r["meta"]["type"] for r in records))
    for mode in ["segment+reference-match"] if plugin else MODES:
        count = Counter()
        changed = []
        for rec in records:
            m, base = rec["meta"], rec["base"]
            hits = [base] if base else []
            for index, t in rec["chunks"]:
                result = results[index]
                if result.get("baseline"):
                    hits.append(result["baseline"])
                pairs = jobs[index]["pairs"]
                assert len(pairs) == len(result["checked"])
                for (
                    end,
                    p,
                    q,
                    flags,
                    agree,
                    personal,
                    alone,
                    no_copy,
                    shared_clear,
                    residual_clear,
                    delay,
                ), (
                    local,
                    whole,
                    match,
                    ref_match,
                ) in zip(pairs, result["checked"]):
                    standard = bool(flags & 1)
                    onset, second, emitted = [t + x * 1000 / RATE for x in [p, q, end]]
                    # Require the existing segmenter to capture these SAME two attacks
                    # and recognize pause before using localized evidence to revisit the source veto.
                    candidates = rec.get("candidates", result["candidates"])
                    evidence = [
                        at
                        for at, a, b in candidates
                        if abs(a - onset) <= 100
                        and second <= b + 50
                        and b <= second + 200
                        and t <= a
                        and abs(at - emitted) <= 500
                    ]
                    passes = {
                        "baseline": False,
                        "source": standard and local,
                        "source+match": standard and local and match,
                        "stable+match": bool(flags & 2) and local and match,
                        "agreement": agree and local and whole,
                        "agreement+match": agree and local and whole and match,
                        "fingerprint": personal,
                        "fingerprint+match": personal and match,
                        "fingerprint+source": personal and local and match,
                        "isolated": alone and personal,
                        "isolated+match": alone and personal and match,
                        "isolated+agreement": alone and personal and match and agree,
                        "segment+agreement": evidence and agree and match,
                        "segment+fingerprint": evidence and personal and match,
                        "segment+both": evidence and personal and agree and match,
                        "segment+residual": evidence
                        and standard
                        and match
                        and residual_clear,
                        "segment+noise-rescue": evidence
                        and (standard or bool(flags & 2))
                        and match
                        and delay is not None
                        and (shared_clear or not ref_match),
                        "segment+reference-match": evidence
                        and standard
                        and match
                        and delay is not None
                        and (shared_clear or not ref_match),
                        "segment+standard": evidence and standard and match,
                        "segment+shared-delay": evidence
                        and standard
                        and shared_clear
                        and match,
                        "segment+shared-delay+agreement": evidence
                        and agree
                        and shared_clear
                        and match,
                        "segment+ref": evidence and no_copy and standard,
                        "segment+ref+match": evidence
                        and no_copy
                        and standard
                        and match,
                        "segment+ref+agreement": evidence
                        and no_copy
                        and agree
                        and match,
                    }
                    onset = t + p * 1000 / RATE
                    if passes[mode] and onset <= m.get("closeAt", np.inf):
                        hits.append(
                            [
                                max(emitted, min(evidence))
                                if mode.startswith("segment+")
                                else emitted,
                                onset,
                            ]
                        )
            if plugin and "actual" in rec:
                measured = rec["actual"]
                assert bool(hits) == bool(measured), rec["name"]
                if measured:
                    decision, onset = min(hits, key=lambda h: h[0])
                    assert (
                        abs(measured["start"] - onset) < 1
                        and abs(measured["at"] - decision) <= 512000 / RATE + 1
                    ), rec["name"]
            if not hits:
                continue
            hit = min(hits, key=lambda h: h[0])
            key = m["type"]
            if (
                key == "local-synthetic"
                and not 1850 <= hit[1] <= 2000 + len(knock) * 1000 / RATE
            ):
                key = "synthetic-mistimed"
            if key == "music":
                key = (
                    "early"
                    if hit[1] < m["prompt"]
                    else "confirmed"
                    if m.get("cueReport") == "yes"
                    else "unconfirmed"
                )
                if hit != base:
                    changed.append((rec["name"], key, round(hit[1] - m["prompt"])))
            count[("partial-" if rec.get("partial") else "") + key] += 1
        print(mode, dict(count), changed)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as directory:
        main(Path(directory))
