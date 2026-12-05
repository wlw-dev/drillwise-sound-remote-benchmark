// Node 24: compare.mjs <directory from prepare.py> <Apple phrases.jsonl>
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
registerHooks({ resolve(specifier, context, next) {
  if (specifier.startsWith('.') && context.parentURL?.endsWith('.ts')) {
    const candidate = new URL(specifier + '.ts', context.parentURL);
    if (existsSync(candidate)) return next(candidate.href, context);
  }
  return next(specifier, context);
} });
const { decodedPeaks } = await import('../../../drill-wise/src/core/full-waveform.ts');
const { extractBoundaryFeatures } = await import('../../../drill-wise/src/core/boundary-features.ts');
const { balancedPhrases } = await import('../../../drill-wise/src/core/phrases.ts');
const [dir, report] = process.argv.slice(2);
const barGroup = 16 * 60 / 129;
function bestOverlap(ranges, [start, end]) {
  const intersection = ([a,b]) => Math.max(0, Math.min(b,end)-Math.max(a,start));
  const score = ([a,b]) => intersection([a,b])/(Math.max(b,end)-Math.min(a,start));
  return ranges.reduce((best, range) => !best || score(range) > score(best) ? range : best, null);
}
for (const line of readFileSync(report,'utf8').trim().split('\n')) {
  const { file, phrases: apple } = JSON.parse(line);
  // prepare.py writes canonical mono 22.05 kHz 16-bit little-endian WAVs.
  const wav = readFileSync(path.join(dir,file));
  assert.equal(wav.toString('ascii',36,40),'data');
  const samples = Float32Array.from({ length: (wav.length-44)/2 }, (_,i) => wav.readInt16LE(44+i*2)/32768);
  const audio = { sampleRate:22050, length:samples.length, numberOfChannels:1, getChannelData:() => samples };
  const signal = new AbortController().signal;
  const peaks = await decodedPeaks(audio,signal), features = await extractBoundaryFeatures(audio,signal);
  const drillwise = balancedPhrases(peaks, 0.05, 0.8, true, 8, features).map(p => [p.startTime,p.endTime]);
  const offset = file === 'mixed.wav' ? 3.2+4.7 : 0;
  const reference = [offset+barGroup,offset+barGroup*2];
  const methods = {};
  for (const [name,ranges] of Object.entries({drillwise,apple})) {
    const best = bestOverlap(ranges,reference);
    const delta = best?.map((bound,i) => bound-reference[i]);
    methods[name] = { count:ranges.length, best, delta, direct:!!delta && delta.every(d=>Math.abs(d)<=0.3) };
  }
  console.log(JSON.stringify({file,reference,methods}));
}
