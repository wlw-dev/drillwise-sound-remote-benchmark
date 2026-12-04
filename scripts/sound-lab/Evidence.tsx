import { useEffect, useMemo, useRef } from 'react';
import {
  MIN_COUNTED_STROKE_STRENGTH,
  SOUND_HOP,
  SOUND_SAMPLE_RATE,
  soundStrokeEvidence,
  type SoundSample,
} from '../../src/core/sound-recognition';

export function Evidence({ sample }: { sample: SoundSample }) {
  const { onsets, strengths, envelopeCount } = useMemo(() => soundStrokeEvidence(sample), [sample]);
  const canvas = useRef<HTMLCanvasElement>(null),
    spectrum = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const g = canvas.current?.getContext('2d');
    if (!g) return;
    const w = 360,
      h = 40,
      dx = w / sample.rms.length;
    g.clearRect(0, 0, w, h);
    g.fillStyle = '#a2beb6';
    sample.rms.forEach((r, i) => g.fillRect(i * dx, h * (1 - r), Math.max(1, dx - 1), h * r));
    g.fillStyle = '#245c50';
    for (const onset of onsets) g.fillRect(onset * dx, 0, 2, h);
  }, [sample, onsets]);
  useEffect(() => {
    const rows = sample.spectralShape,
      g = spectrum.current?.getContext('2d');
    if (!g || !rows?.length) return;
    const width = g.canvas.width / rows.length,
      height = g.canvas.height / rows[0]!.length;
    rows.forEach((row, phase) =>
      row.forEach((strength, band) => {
        g.fillStyle = 'hsl(165 40% ' + (97 - (78 * strength) / 255) + '%)';
        g.fillRect(phase * width, (row.length - 1 - band) * height, width, height);
      }),
    );
  }, [sample]);
  const gaps = onsets
    .slice(1)
    .map((n, i) => Math.round(((n - onsets[i]!) * SOUND_HOP * 1000) / SOUND_SAMPLE_RATE));
  const weak = strengths.flatMap((s, i) => (s < MIN_COUNTED_STROKE_STRENGTH ? [i + 1] : []));
  return (
    <div className="evidence">
      <canvas ref={canvas} width="360" height="40" aria-hidden="true" />
      <p>
        Onsets <b>{onsets.length}</b> · Envelope peaks <b>{envelopeCount}</b>
        {gaps.length > 0 && ' · Gaps ' + gaps.join(' / ') + ' ms'}
      </p>
      <p>Relative onset strength {strengths.map((s) => Math.round(s * 100) + '%').join(' / ')}</p>
      {sample.spectralShape && (
        <figure>
          <canvas
            ref={spectrum}
            width="360"
            height="128"
            aria-label="Spectrum across six consecutive windows. Lower frequencies at the bottom and stronger energy shown darker."
          />
          <figcaption>Timbre over time · Low to high frequencies from bottom to top</figcaption>
        </figure>
      )}
      {onsets.length !== envelopeCount && <p className="issue">The onset and envelope counts differ. Count alone cannot distinguish this cue.</p>}
      {weak.length > 0 && (
        <p className="issue">
          Onsets {weak.join(', ')} fall below the {Math.round(MIN_COUNTED_STROKE_STRENGTH * 100)}% count threshold.
        </p>
      )}
    </div>
  );
}

export function OnsetComparison({
  aubio,
  baseline,
  duration,
}: {
  aubio: number[];
  baseline: number[];
  duration: number;
}) {
  const lanes = [
    { name: 'aubio', times: aubio, color: '#23644d' },
    { name: 'Drillwise', times: baseline, color: '#91532b' },
  ];
  const x = (seconds: number) => 64 + (500 * seconds) / duration;
  return (
    <figure className="onsets">
      <svg viewBox="0 0 600 90" role="img" aria-label="aubio and Drillwise onsets on the same timeline">
        {[0, 0.25, 0.5, 0.75, 1].map((fraction) => {
          const t = duration * fraction;
          return (
            <g key={fraction}>
              <line x1={x(t)} x2={x(t)} y1="8" y2="58" stroke="#c4d2cb" />
              <text x={x(t)} y="78" textAnchor="middle">
                {Math.round(t * 1000)}
              </text>
            </g>
          );
        })}
        {lanes.map(({ name, times, color }, i) => {
          const y = 18 + 25 * i;
          return (
            <g key={name}>
              <text x="0" y={y + 4}>
                {name}
              </text>
              <line x1={x(0)} x2={x(duration)} y1={y} y2={y} stroke="#d5e0da" />
              {times.map((t, j) => (
                <line key={j} x1={x(t)} x2={x(t)} y1={y - 8} y2={y + 8} stroke={color} strokeWidth="3" />
              ))}
            </g>
          );
        })}
      </svg>
      <figcaption>
        Milliseconds from segment start ·{' '}
        {lanes
          .map(
            ({ name, times }) =>
              name + ' ' + (times.map((t) => Math.round(t * 1000)).join(' / ') || 'No onsets'),
          )
          .join(' · ')}
      </figcaption>
    </figure>
  );
}
