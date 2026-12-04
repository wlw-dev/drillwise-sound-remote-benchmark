import { readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spoken } from './corpus.mjs';
import { Engine, fitThreshold } from './engine.mjs';
import { development } from './development.mjs';
const engine = new Engine();
try {
  const dir = path.join(
    process.env.DRILLWISE_SOUND_DATA ||
      fileURLToPath(new URL('../../artifacts/sound-lab-data/', import.meta.url)),
    'fsdd',
  );
  const speakers = (await readdir(dir)).flatMap((n) => /^0_(.+)_2\.wav$/.exec(n)?.slice(1) ?? []).sort();
  if (speakers.length !== 6) throw Error('Prepare FSDD takes 2–5 for all six speakers first');
  const groups = [{ get: development, train: [0, 1], threshold: [2, 4] }];
  for (const speaker of speakers)
    groups.push({
      get: (g, i) => spoken(path.join(dir, g + '_' + speaker + '_' + i + '.wav')),
      train: [2, 3],
      threshold: [4, 5],
    });
  const triples = [],
    pairs = [];
  for (const { get, train, threshold } of groups)
    for (let g = 0; g < 6; g++) {
      const takes = [get(g, train[0]), get(g, train[1]), get((g + 1) % 6, train[1])];
      if (takes.every((t) => t.sample))
        triples.push(await Promise.all(takes.map((t) => engine.feature(t, 'mfcc'))));
      const ref = get(g, threshold[0]);
      for (const other of [g, (g + 1) % 6, (g + 3) % 6]) {
        const query = get(other, threshold[1]);
        if (ref.sample && query.sample) pairs.push({ ref, query, positive: g === other });
      }
    }
  const weights = await engine.native.request({ op: 'train', triples });
  const thresholds = {},
    samples = {};
  for (const method of ['baseline', 'mfcc', 'scattering', 'find', 'soft', 'learned']) {
    const examples = [];
    for (const { ref, query, positive } of pairs) {
      let measurement;
      if (method === 'learned') {
        const [a, b] = await Promise.all([ref, query].map((t) => engine.feature(t, 'mfcc')));
        measurement = { score: await engine.native.request({ op: 'soft', a, b, weights }) };
      } else measurement = await engine.compare(method, ref, query);
      examples.push({ positive, ...measurement });
    }
    thresholds[method] = fitThreshold(examples);
    samples[method] = examples.length;
  }
  await writeFile(
    new URL('./defaults.json', import.meta.url),
    JSON.stringify(
      {
        training: 'Synthetic groups 0–5 weights 0/1, cutoffs 2/4; FSDD digits 0–5 weights 2/3, cutoffs 4/5',
        speakers,
        triples: triples.length,
        samples,
        weights,
        thresholds,
      },
      null,
      2,
    ) + '\n',
  );
} finally {
  engine.close();
}
