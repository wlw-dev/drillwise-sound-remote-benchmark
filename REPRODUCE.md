# Reproduce the benchmark

## Public corpora

Download and extract the original datasets from the links in [Third-party notices](THIRD_PARTY_NOTICES.md). Use the FSDD recordings directory, Salamander mono source notes, ESC-50 audio directory and GuitarSet audio_mono-mic directory. Preparing the data requires Python with NumPy and SciPy and FFmpeg for MP3 notes.

```sh
python3 scripts/sound-lab/prepare-data.py --fsdd /data/fsdd/recordings --salamander /data/salamander --esc /data/esc50/audio --guitar /data/guitarset/audio_mono-mic
npm run sound:setup
npm run sound:benchmark -- --public
```

The public suite covers FSDD, piano triads, object timbre, strike count, GuitarSet command conflicts, and public fingerprint and synthetic onset controls. It writes `public-suite.json` under the recording directory's `reports/` folder. Set `DRILLWISE_SOUND_DATA` to use a different prepared corpus directory. The FSDD protocol enrolls takes 0–1, tests takes 10–14, and uses the other five speakers' unknown scores to set each acceptance threshold. Learned weights use takes 2–3 and defaults use takes 4–5, alongside disjoint synthetic development takes.

## Your own microphone and existing recordings

Run the local lab and record your own cues. The deterministic built-in accompaniment makes noise tests available immediately. Each seeded variant is mixed into the original WAV before segmentation. Use the same input for each algorithm. The independent tests count only labeled positive/negative examples and exclude matching source content from calibration.

The original nine WAVs remain private. If you already have them, point `DRILLWISE_SOUND_LAB_DIR` to their folder and run `npm run sound:report` or `npm run sound:benchmark`. That enables the legacy, private-repeat and background/echo regressions. The published noise results are derived from one of those recordings. To generate a local synthetic take for trying the lab without a microphone, run `npm run sound:demo`.

## Checks and provenance

Run `npm run check`, `npm test`, and `npx playwright install chromium` followed by `DRILLWISE_FULL_SOUND_LAB=1 npm run test:e2e`. The browser test simulates microphone input and checks a 198-cell run against all backends.

The recognition snapshot and benchmark originated from Drillwise commits `8a75292` and `457ac17`. The [release data](results/v1.0.0/benchmark.json) lists the source hashes, runtime version, parameters and seed. The indexed Drillwise code in this repository is a historical research baseline.
