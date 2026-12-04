# Drillwise Sound Remote Benchmark · v1.0.0

This benchmark measures short sounds, such as taps and strums, used to switch video practice phrases. Measured December 4, 2026. Drillwise matched 3/3 independent repeats and accepted 0/6 other sounds. Kymatio matched the largest number of noisy variants of one recording.

[Drillwise Sound Remote guide](https://drillwise.club/en/blog/sound-remote-switch-phrases) · [JSON](benchmark.json) · [Spoken CSV](spoken.csv) · [Repeats CSV](repeats.csv) · [Noise CSV](noise.csv)

## Independent repeats and false triggers

Three private cues, each with a separate positive take and the other two cues as negatives, evaluated with offline default thresholds. The full three-command plugin configuration separately scored 9/9 with zero wrong actions or misses over three leave-one-out folds.

| Algorithm | Correct trigger | False trigger on other sounds |
| --- | ---: | ---: |
| Drillwise | 3/3 | 0/6 |
| Essentia.js MFCC + DTW | 3/3 | 2/6 |
| Kymatio + DTW | 3/3 | 2/6 |
| find-audio | 1/3 | 0/6 |
| aubio | 9 onset diagnostics | — |
| dDTW (fixed) | 3/3 | 2/6 |
| dDTW (learned) | 3/3 | 2/6 |
| Olaf | 0/3 | 0/6 |
| Panako | 0/3 | 0/6 |

## Noisy reproduction of one recording

Eleven conditions cover clean audio, white noise, pink noise and simulated practice at 20, 10 and 0 dB, plus 75 ms playback echo. Mixing precedes segmentation. All three 0 dB conditions failed common segmentation. Both denominators are shown below.

| Algorithm | Matches / segmented | Matches / all conditions |
| --- | ---: | ---: |
| Drillwise | 4/8 | 4/11 |
| Essentia.js MFCC + DTW | 4/8 | 4/11 |
| Kymatio + DTW | 8/8 | 8/11 |
| find-audio | 3/8 | 3/11 |
| dDTW (fixed) | 4/8 | 4/11 |
| dDTW (learned) | 4/8 | 4/11 |
| Olaf | 0/8 | 0/11 |
| Panako | 0/8 | 0/11 |

## Spoken cues and public corpora

Six FSDD speakers enrolled three groups of digits with two templates per digit. Each speaker’s trigger threshold was established on unknown words from the other five speakers.

| Algorithm | Ranked first | Correct triggers | Wrong actions | Unknown-word false triggers |
| --- | ---: | ---: | ---: | ---: | ---: |
| Drillwise | 234/270 | 21/270 | 0/270 | 2/630 |
| Essentia.js MFCC + DTW | 268/270 | 32/270 | 0/270 | 4/630 |
| Kymatio + DTW | 260/270 | 42/270 | 0/270 | 2/630 |

All three methods ranked 9/9 first in each of the piano-chord, object-timbre and repetition-count tests. Drillwise rejected all 6,441 GuitarSet-derived duplicate command pairs. Using private templates, it had zero false triggers across 248 guitar clips with and without simulated playback. Olaf and Panako found a longer GuitarSet excerpt and matched 0/3 independent short cues each. aubio detected all three onsets in the controlled test.

Follow the [reproduction instructions](../../REPRODUCE.md) for the public corpora. The independent repeats, noisy template, legacy leave-one-out and guitar-background/playback tests using private templates publish derived results only. The noise comparison uses one source recording and the independent repeat test has three positive examples.

## Suggested citation

Drillwise (2026). *Drillwise Sound Remote Benchmark, v1.0.0*. [GitHub release](https://github.com/wlw-dev/drillwise-sound-remote-benchmark/releases/tag/v1.0.0).
