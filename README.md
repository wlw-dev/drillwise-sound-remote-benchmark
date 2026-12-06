# Drillwise Sound Remote Benchmark

This repository contains the test protocols, results, and replay tools used to evaluate hands-free music practice in Drillwise. The Sound Remote benchmark measures how reliably the extension recognizes a tap, strum, or other user-defined sound under recorded conditions, and how often unrelated sounds trigger it by mistake.

> This repository is one of four in the Drillwise workspace; the ownership overview of all four is maintained in [drillwise-operations/README.md](../drillwise-operations/README.md) (single source of truth).

- [Reproduce the published benchmark](REPRODUCE.md) or read the [benchmark report](results/v1.0.0/report.md).
- [Current transient replay and historical sound remote experiments](docs/transient-replay-and-history.md).
- [Segmentation benchmarks](docs/segmentation-benchmarks.md) and [browser performance and Apple comparisons](docs/performance-benchmarks.md).
- Current-code tools use the adjacent `../drill-wise` extension checkout with dependencies installed. Record the extension commit and any working-tree changes when publishing results. The published v1.0.0 lab and results use this repository’s historical recognition snapshot. See [reproduction and provenance](REPRODUCE.md).
- Run `npm run benchmark:segmentation` or `npm run compare:segmentation` here for [segmentation measurements](docs/segmentation-benchmarks.md).
- Edit the two benchmark articles and their figures in [site-publication](site-publication/). Run `npm run site:sync-benchmarks` to copy them to `../drill-wise-site`, or `npm run site:sync-benchmarks -- --check` to check for drift. Set `DRILLWISE_SITE_DIR` for a different website checkout. The website checkout handles review and publication.

## Benchmark 的定位

本仓库维护 Drillwise 的采集、评估和回归工具。声音评测台用用户标注的真实录音复现问题、定位算法失败，并比较相邻 `../drill-wise` 中的识别器改动。算法改动进入扩展仓库，评测协议、报告和回归检查在本仓库维护。

**录音标签定义预期结果。** 末尾数字是录音编号。「拍两次手1」和「拍两次手2」属于同一控制音，「响指1」和「拍两次手1」属于不同控制音。分段、校准或分类失败时，保留原始 WAV 和标签，诊断失败原因，并用同一批素材复跑。用独立录音验证改动在安静和真实外放场景中的表现。

运行 `npm run gesture:studio` 打开本地评测台。下面的算法对比保留了各自的实验协议和结果。当前扩展的表现以标明素材和代码版本的评估报告为准。[采集与评估说明](docs/gesture-benchmark.md)

## Which audio matcher works best for hands-free music practice?

Drillwise uses short taps, strums and other user-defined sounds to switch video practice phrases. In this benchmark, the built-in matcher had the best result on the small set of **independently repeated cues**, with **3/3 correct triggers and 0/6 false triggers**. Kymatio + DTW matched the most conditions when **the same recorded cue** was mixed with noise.

| Algorithm | Correct triggers on new takes | False triggers on other cues | Same recording across 11 conditions |
| --- | ---: | ---: | ---: |
| **Drillwise built-in matcher** | **3/3** | **0/6** | 4/11 |
| Essentia.js MFCC + DTW | 3/3 | 2/6 | 4/11 |
| **Kymatio + DTW** | 3/3 | 2/6 | **8/11** |
| find-audio | 1/3 | 0/6 | 3/11 |
| dDTW, fixed weights | 3/3 | 2/6 | 4/11 |
| dDTW, learned weights | 3/3 | 2/6 | 4/11 |
| Olaf / Panako, each | 0/3 | 0/6 | 0/11 |

Measured on December 4, 2026. The independent test used three positive and six negative comparisons. The noise test used one source recording, including its clean version. Three 0 dB conditions failed the shared segmentation step. Kymatio matched all eight conditions that reached the matcher. aubio supplied onset diagnostics.

[English report and protocol](results/v1.0.0/report.md) · [中文完整报告](results/v1.0.0/report.zh.md) · [Download v1.0.0 data](https://github.com/wlw-dev/drillwise-sound-remote-benchmark/releases/tag/v1.0.0)

## Test the current extension against a playing video

Install dependencies in both this repository and the adjacent `../drill-wise` checkout. Run `npm run sound:record` here to open the developer player. `npm run sound:player` opens the same player. The session saves microphone and playback-reference audio under this repository’s ignored `artifacts/sound-player/` directory. Use `npm run sound:replay` for offline analysis or [Gesture Studio](docs/gesture-benchmark.md) for labeled recordings across all three actions.

## What the noise test adds to a cue

![Waveform of the same synthetic three taps on a shared time and amplitude scale, shown clean and with white noise at 10 dB and 0 dB SNR](docs/images/synthetic-taps-waveform.png)

White noise enters the whole signal before segmentation, including the quiet intervals between taps. The figure uses the lab’s synthetic three-tap generator and default noise seed. The table above reports results from a separate, locally recorded cue.

## Spoken-digit recognition

| Algorithm | Correct command ranked first | Correct triggers | False triggers on unknown digits |
| --- | ---: | ---: | ---: |
| Drillwise built-in matcher | 234/270 | 21/270 | 2/630 |
| **Essentia.js MFCC + DTW** | **268/270** | 32/270 | 4/630 |
| **Kymatio + DTW** | 260/270 | **42/270** | 2/630 |

Six speakers from the Free Spoken Digit Dataset supplied 270 enrolled-command trials and 630 unknown-digit trials. Ranking measures which command scored best. Triggering also requires that the score passes the test threshold.

[Reproduce the benchmark](REPRODUCE.md) · [Drillwise Sound Remote guide](https://drillwise.club/en/blog/sound-remote-switch-phrases)

## Run the historical comparison lab

Use Node.js 24 and a recent Chromium browser. Start Docker for the native engines.

```sh
npm ci
npm run sound:setup
npm run sound:lab
```

Open http://127.0.0.1:4179/ and select **Record control sound**. Record the same cue twice. Music starts automatically and the test prompts you to repeat it four times at randomized intervals. The live waveform shows microphone activity. The final hit rate uses the selected algorithm, and switching algorithms rescores the same takes against both references.

Open **Advanced benchmark** for continuous recording, replay, noise conditions and the full algorithm matrix. WAV files stay on your machine under `artifacts/sound-lab/` unless you set `DRILLWISE_SOUND_LAB_DIR`.

## License and citation

Code and the benchmarked Drillwise recognition snapshot are licensed under [AGPLv3](LICENSE). Original report prose and derived results in `results/` use [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). See [third-party notices](THIRD_PARTY_NOTICES.md) and [citation metadata](CITATION.cff).
