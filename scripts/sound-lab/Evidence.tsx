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
        起音 <b>{onsets.length}</b> 下 · 音量起伏 <b>{envelopeCount}</b> 次
        {gaps.length > 0 && ' · 间隔 ' + gaps.join(' / ') + ' ms'}
      </p>
      <p>相对起音强度 {strengths.map((s) => Math.round(s * 100) + '%').join(' / ')}</p>
      {sample.spectralShape && (
        <figure>
          <canvas
            ref={spectrum}
            width="360"
            height="128"
            aria-label="六个连续时段的频谱，下方为低音，上方为高音，颜色越深表示能量越强"
          />
          <figcaption>音色变化 · 从左到右是发声顺序，从下到上是低频到高频</figcaption>
        </figure>
      )}
      {onsets.length !== envelopeCount && <p className="issue">两种计数不一致，仅凭次数无法区分这条指令。</p>}
      {weak.length > 0 && (
        <p className="issue">
          第 {weak.join('、')} 下低于次数校验门限 {Math.round(MIN_COUNTED_STROKE_STRENGTH * 100)}%。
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
    { name: '插件', times: baseline, color: '#91532b' },
  ];
  const x = (seconds: number) => 64 + (500 * seconds) / duration;
  return (
    <figure className="onsets">
      <svg viewBox="0 0 600 90" role="img" aria-label="aubio 与插件在同一时间轴上的起音">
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
        距切分起点的毫秒数 ·{' '}
        {lanes
          .map(
            ({ name, times }) =>
              name + ' ' + (times.map((t) => Math.round(t * 1000)).join(' / ') || '无起音'),
          )
          .join(' · ')}
      </figcaption>
    </figure>
  );
}
