# Drillwise Sound Remote Benchmark

Which audio matching algorithm works best for hands-free music practice? In Drillwise, short taps, strums and other user-defined cues can switch video practice phrases.

- **Independent short cues.** Drillwise's matcher recognized **3/3** repeated cues and triggered on **0/6** other sounds. MFCC and Kymatio also matched 3/3 and each triggered on 2/6 others.
- **Noise on the same recording.** Kymatio matched **8/11** conditions, including all 8 that passed segmentation. Drillwise matched **4/11**. Three conditions failed segmentation for every matcher.
- **Spoken digits.** Essentia.js MFCC + DTW ranked the right command first **268/270** times. At the benchmark thresholds, Kymatio triggered correctly **42/270** times, compared with **32/270** for MFCC. Their false-trigger counts were **2/630** and **4/630**, respectively.

These results were measured on 2026-12-04. The noise test uses one source recording. The independent cue test has three positive examples. Each finding links to protocol details and versioned evidence in the reports.

[English report](results/v1.0.0/report.md) · [中文完整报告](results/v1.0.0/report.zh.md) · [Reproduce the benchmark](REPRODUCE.md) · [Drillwise Sound Remote guide](https://drillwise.club/en/blog/sound-remote-switch-phrases)

## Run the local lab

Use Node.js 24 and a recent Chromium browser. Start Docker for the native engines.

```sh
npm ci
npm run sound:setup
npm run sound:lab
```

Open http://127.0.0.1:4179/. Record a template, enable continuous capture and make your cue again. You can stop the microphone and compare the same take across algorithms and noise conditions. Recordings stay on your machine under `artifacts/sound-lab/` unless you set `DRILLWISE_SOUND_LAB_DIR`.

## License and citation

Code and the benchmarked Drillwise recognition snapshot are licensed under [AGPLv3](LICENSE). Original report prose and derived results in `results/` use [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). See [third-party notices](THIRD_PARTY_NOTICES.md) and [citation metadata](CITATION.cff).
