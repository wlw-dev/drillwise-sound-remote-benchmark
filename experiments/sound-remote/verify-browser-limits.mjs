// Compare Chromium enrollment with the offline SciPy thresholds on the same accepted takes.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, existsSync } from 'node:fs';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';
import { calibration } from './calibration-audio.mjs';
const python = spawnSync(
  'python3',
  [
    '-c',
    `
import json,runpy
m=runpy.run_path('experiments/sound-remote/compare-mir.py')
result={}
for p in m['FIELD'].iterdir():
    if not (p/'trial-8/details.json').exists(): continue
    meta,pcm=m['read'](p/'enrollment')
    ends={f[0]:f[1] for f in meta['frames']}
    fit=m['model']([pcm[ends[s['start']]-2048:ends[s['end']],0] for s in meta['segments'] if s['accepted']])
    result[p.name]=[fit[True][0],fit[True][2],fit['super-safe']]
print(json.dumps(result))
`,
  ],
  { encoding: 'utf8' },
);
assert.equal(python.status, 0, python.stderr);
const expected = JSON.parse(python.stdout);
const server = await createServer({
  configFile: false,
  server: { host: '127.0.0.1', port: 0 },
  logLevel: 'error',
});
await server.listen();
let browser;
try {
  browser = await chromium.launch({
    channel: 'chromium',
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
  });
  const page = await browser.newPage();
  await page.goto(server.resolvedUrls.local[0] + 'scripts/sound-player/player-test.html');
  for (const name of readdirSync('artifacts/sound-player').sort()) {
    const dir = 'artifacts/sound-player/' + name;
    if (!existsSync(dir + '/trial-8/details.json')) continue;
    const takes = calibration(dir).map(({ clean, pcm }) => ({ clean, pcm: Array.from(pcm) }));
    const actual = await page.evaluate(async (entries) => {
      const engine = await import('/src/core/sound-recognition.ts'),
        { fusionLimits } = await import('/src/core/sound-fusion.ts');
      for (const { clean, pcm } of entries) engine.enrollFusion(clean, Float32Array.from(pcm));
      const { gap, level, cost } = fusionLimits(entries.map((e) => e.clean.fusion));
      return [gap, level, cost];
    }, takes);
    actual.forEach((x, i) => assert.ok(Math.abs(x - expected[name][i]) < 1e-7, name + ' ' + i));
    console.log(name.slice(0, 8), actual);
  }
} finally {
  await browser?.close();
  await server.close();
}
