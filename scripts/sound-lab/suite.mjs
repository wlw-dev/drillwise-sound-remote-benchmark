import { execFile, fork } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { Library, legacy, atomic } from './library.mjs';
import { image } from './backend/setup.mjs';
import { calibrate } from './calibration.ts';
import { algorithms, seed, versions, parameters } from './catalog.ts';
import { cases } from './protocol.ts';
import { spokenSuite, instrumentSuite, backgroundSuite } from './corpus.mjs';

const script = fileURLToPath(import.meta.url),
  project = path.resolve(path.dirname(script), '../..');
const data = process.env.DRILLWISE_SOUND_DATA || path.join(project, 'artifacts/sound-lab-data');
const defaultRecordings = process.env.DRILLWISE_SOUND_LAB_DIR || path.join(project, 'artifacts/sound-lab');
const flags = ['--experimental-transform-types'];
const exec = promisify(execFile);

export function runSuite(options) {
  const { progress = () => {}, ...input } = options;
  return new Promise((resolve, reject) => {
    const proc = fork(script, ['--worker', JSON.stringify(input)], {
      execArgv: flags,
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    });
    let result;
    proc.on('message', (m) => {
      if (m.progress) progress(m.progress);
      if (m.report) result = m.report;
    });
    proc.on('error', reject);
    proc.on('exit', (code) =>
      code === 0 && result ? resolve(result) : reject(Error('Regression process exited with code ' + code)),
    );
  });
}
async function evaluate({ recordings = defaultRecordings, only = '', publicOnly = false, progress = () => {} }) {
  if (
    typeof only !== 'string' ||
    only.length > 180 ||
    (only &&
      !/^(fsdd|piano|objects|rhythm|background|playback|legacy|guitar|engines|repeats)(\/[a-zA-Z0-9._-]+)*$/.test(
        only,
      ))
  )
    throw Error('Invalid case ID');
  const library = new Library(recordings),
    section = only.split('/')[0],
    caseId = only.includes('/') ? only : '';
  const report = {
    versions,
    seed,
    only,
    scope: publicOnly ? 'public-corpora' : 'full',
    sources: {
      data,
      recordings,
      nativeImage: image,
      fsdd: 'https://github.com/Jakobovski/free-spoken-digit-dataset',
      piano: 'https://github.com/Tonejs/audio/tree/master/salamander',
      objects: 'https://github.com/karolpiczak/ESC-50',
      guitar: 'https://zenodo.org/records/3371780',
    },
    parameters: {
      speech: 'enroll 0,1; test 10–14; leave-one-speaker-out unknown max ratio',
      ...parameters,
    },
    results: {},
  };
  async function part(key, task) {
    progress(key);
    try {
      report.results[key] = await task();
    } catch (e) {
      report.results[key] = { error: e.message };
    }
  }
  try {
    if (!only || section === 'fsdd')
      await part('fsdd', () =>
        spokenSuite(path.join(data, 'fsdd'), library.engine, caseId, progress, recordings),
      );
    if (!only || ['piano', 'objects', 'rhythm'].includes(section))
      await part('instruments', () => instrumentSuite(path.join(data, 'instruments'), library.engine, only));
    if (!only || section === 'guitar')
      await part('guitar', async () => {
        const { stdout } = await exec(
          process.execPath,
          [
            ...flags,
            path.join(project, 'scripts/benchmark-sound-remote.mjs'),
            path.join(data, 'guitar'),
            path.join(data, 'esc'),
            only,
          ],
          { maxBuffer: 8e6 },
        );
        return JSON.parse(stdout);
      });
    if (!publicOnly && (!only || section === 'legacy'))
      await part('legacy', async () => {
        const { stdout } = await exec(process.execPath, [
          ...flags,
          path.join(project, 'scripts/sound-lab/report.mjs'),
          recordings,
        ]);
        return stdout.trim().split('\n');
      });
    if (!publicOnly && (!only || ['background', 'playback'].includes(section)))
      await part('background', async () => {
        const takes = Object.fromEntries(
          await Promise.all(
            (await library.names())
              .filter((n) => legacy.test(n))
              .map(async (n) => [n, await library.original(n)]),
          ),
        );
        const enrolled = calibrate(takes);
        if (!enrolled.ready || !takes['pause-test.wav']?.sample)
          throw Error('This test requires six valid legacy references and the pause test take');
        return backgroundSuite(path.join(data, 'guitar'), enrolled.profile, takes['pause-test.wav'], only);
      });
    if (!publicOnly && (!only || section === 'repeats'))
      await part('repeats', async () => {
        const rows = [];
        for (const action of ['next', 'previous', 'pause'])
          for (const sound of ['next', 'previous', 'pause']) {
            for (const algorithm of Object.keys(algorithms)) {
              const id = ['repeats', action, sound, algorithm].join('/');
              if (caseId && caseId !== id) continue;
              const result = await library.evaluate({
                ref: action + '-1.wav',
                probe: sound + '-test.wav',
                algorithm,
                condition: 'clean',
                personal: false,
              });
              rows.push({ id, algorithm, expected: action === sound, result });
            }
          }
        if (caseId && !rows.length) throw Error('Case not found ' + caseId);
        const summary = {};
        for (const algorithm of Object.keys(algorithms)) {
          const group = rows.filter((row) => row.algorithm === algorithm);
          const available = group.filter(
            (row) => row.result.outcome !== 'error' && row.result.outcome !== 'diagnostic',
          );
          const positives = available.filter((row) => row.expected),
            negatives = available.filter((row) => !row.expected);
          const hits = (items) => items.filter((row) => row.result.outcome === 'match').length;
          summary[algorithm] = {
            correct: [hits(positives), positives.length],
            falseTriggers: [hits(negatives), negatives.length],
            diagnostics: group.filter((row) => row.result.outcome === 'diagnostic').length,
            errors: group.filter((row) => row.result.outcome === 'error').length,
          };
        }
        return { summary, rows };
      });
    if (!only || section === 'engines')
      await part('engines', async () => {
        const { verifyEngines } = await import('./verify-engines.mjs');
        return verifyEngines(library.engine, data, caseId);
      });
    const reports = path.join(recordings, 'reports');
    await mkdir(reports, { recursive: true });
    const name = only ? 'case-' + only.replaceAll('/', '_') + '.json' : publicOnly ? 'public-suite.json' : 'suite.json';
    await atomic(path.join(reports, name), JSON.stringify(report, null, 2));
    return report;
  } finally {
    library.engine.close();
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === script) {
  if (process.argv[2] === '--local') {
    const library = new Library(defaultRecordings);
    try {
      const names = await library.names(),
        ref = process.argv[3] || names[0],
        probe = process.argv[4] || ref;
      if (!ref) throw Error('Record a reference sound in the lab first');
      const marks = await library.marks(ref),
        rows = [];
      const all = cases(ref, probe, marks);
      for (const item of all) {
        if (
          (process.argv[4] && item.probe !== probe) ||
          (process.argv[5] && item.condition !== process.argv[5]) ||
          (process.argv[6] && item.algorithm !== process.argv[6])
        )
          continue;
        rows.push({ ...item, result: await library.evaluate({ ref, ...item }) });
      }
      if (!rows.length) throw Error('No trials match the requested filters');
      console.log(JSON.stringify({ ref, probe, seed, versions, parameters, marks, rows }, null, 2));
      if (rows.some((r) => r.result.outcome === 'error')) process.exitCode = 1;
    } finally {
      library.engine.close();
    }
  } else if (process.argv[2] === '--worker') {
    const report = await evaluate({
      ...JSON.parse(process.argv[3]),
      progress: (line) => process.send({ progress: line }),
    });
    process.send({ report });
    process.disconnect();
  } else {
    const publicOnly = process.argv[2] === '--public';
    if (publicOnly && process.argv[3]) throw Error('--public runs the complete public corpus');
    const report = await evaluate({
      only: publicOnly ? '' : process.argv[2], publicOnly, progress: (line) => console.error(line),
    });
    console.log(JSON.stringify(report, null, 2));
    if (Object.values(report.results).some((r) => r.error)) process.exitCode = 1;
  }
}
