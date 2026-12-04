import { expect, test } from '@playwright/test';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from 'vite';

test('Record and benchmark test takes and complete a guided trial', async ({ page }) => {
  test.setTimeout(process.env.DRILLWISE_FULL_SOUND_LAB ? 600_000 : 90_000);
  const dir = await mkdtemp(path.join(tmpdir(), 'drillwise-sound-test-'));
  const previous = process.env.DRILLWISE_SOUND_LAB_DIR;
  process.env.DRILLWISE_SOUND_LAB_DIR = dir;
  const server = await createServer({
    configFile: path.resolve('scripts/sound-lab/vite.config.mts'),
    server: { port: 0 },
    logLevel: 'error',
  });
  try {
    await server.listen();
    const address = server.httpServer!.address();
    if (!address || typeof address === 'string') throw Error('Missing fixture address');
    const origin = 'http://127.0.0.1:' + address.port;
    await page.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = async () => {
        const audio = new AudioContext(),
          output = audio.createMediaStreamDestination();
        await audio.resume();
        const count = Number(localStorage.getItem('count') || '2');
        const guided = localStorage.getItem('guided') === 'yes';
        for (let i = 0; i < count; i++) {
          const tone = audio.createOscillator(),
            envelope = audio.createGain();
          const at =
            audio.currentTime +
            (guided ? 2.28 : 2.0) +
            (guided ? 4.8 * Math.floor(i / 2) : i >= 2 ? 1.75 : 0) +
            0.22 * (i % 2);
          tone.frequency.value = 440;
          envelope.gain.setValueAtTime(0.24, at);
          envelope.gain.exponentialRampToValueAtTime(0.005, at + 0.09);
          tone.connect(envelope).connect(output);
          tone.start(at);
          tone.stop(at + 0.09);
        }
        const track = output.stream.getAudioTracks()[0]!;
        const stop = track.stop.bind(track);
        track.stop = () => {
          localStorage.setItem('micStopped', 'yes');
          stop();
          void audio.close();
        };
        return output.stream;
      };
    });
    await page.goto(origin + '/?view=advanced');
    await page.getByRole('button', { name: 'Record reference sound' }).click();
    await expect(page.getByRole('status')).toContainText('Reference saved', { timeout: 12000 });
    const ref = await page.getByLabel('Reference sound', { exact: true }).inputValue();
    await page.evaluate(() => localStorage.setItem('count', '4'));
    await page.getByRole('button', { name: 'Start continuous testing' }).click();
    await expect(page.getByLabel('Current test take').locator('option')).toHaveCount(3, { timeout: 12000 });
    await page.getByRole('button', { name: 'Turn off microphone' }).click();
    const probe = await page.getByLabel('Current test take').inputValue();
    expect(probe).not.toBe(ref);
    expect(await page.evaluate(() => localStorage.getItem('micStopped'))).toBe('yes');
    const names = (await readdir(dir)).filter((n) => n.endsWith('.wav'));
    expect(names).toHaveLength(3);
    const wav = await readFile(path.join(dir, probe));
    expect(wav.toString('ascii', 8, 12)).toBe('WAVE');
    await page.getByLabel('Algorithm', { exact: true }).selectOption('mfcc');
    await expect(page.getByLabel('Match result')).toContainText('Essentia.js');
    await page.getByLabel('Noise condition').selectOption('white-20');
    const player = page.getByLabel('Listen to algorithm input');
    await expect(player).toHaveAttribute('src', /white-20/);
    const duration = await player.evaluate(async (node) => {
      const audio = node as HTMLAudioElement;
      await audio.play();
      audio.pause();
      return audio.duration;
    });
    expect(duration).toBeGreaterThan(1);
    const url = origin + (await player.getAttribute('src'));
    const mixed = await (await page.request.get(url)).body();
    expect(mixed.equals(wav)).toBe(false);
    expect((await (await page.request.get(url)).body()).equals(mixed)).toBe(true);
    await page.getByLabel('Test take label').selectOption('test-positive');
    await expect(page.getByLabel('Test take label')).toHaveValue('test-positive');
    await page.reload();
    await expect(page.getByLabel('Current test take')).toHaveValue(probe);
    await expect(page.getByLabel('Reference sound', { exact: true })).toHaveValue(ref);
    await expect(page.getByLabel('Noise condition')).toHaveValue('white-20');
    await expect(page.getByLabel('Algorithm', { exact: true })).toHaveValue('mfcc');
    await expect(page.getByLabel('Test take label')).toHaveValue('test-positive');
    expect(
      (
        await page.request.post(origin + '/recordings/' + ref, {
          headers: { Origin: 'http://another.test', 'Content-Type': 'audio/wav' },
          data: wav,
        })
      ).status(),
    ).toBe(403);
    const full = !!process.env.DRILLWISE_FULL_SOUND_LAB;
    await page.getByRole('button', { name: 'Run all algorithms' }).click();
    if (full) {
      await expect(page.getByText('198 / 198 complete')).toBeVisible({ timeout: 480000 });
      await expect(page.locator('button.cell.error')).toHaveCount(0);
      await page.locator('button.cell').first().click();
      for (const method of ['mfcc', 'scattering', 'find', 'aubio', 'soft', 'learned', 'olaf', 'panako']) {
        await page.getByLabel('Algorithm', { exact: true }).selectOption(method);
        await expect(page.getByLabel('Match result')).not.toContainText('Evaluating');
        await expect(page.getByLabel('Match result')).not.toContainText('Evaluation failed');
      }
    } else {
      await expect(page.locator('button.cell').first()).toBeVisible();
      await page.getByRole('button', { name: 'Stop comparison' }).click();
    }
    // Duplicate bytes under a second filename still belong to the held-out recording.
    const post = (endpoint: string, data: object) =>
      page.request.post(origin + '/lab/' + endpoint, { headers: { Origin: origin }, data });
    const add = async (bytes: Buffer) => {
      const name = 'take-' + Date.now() + '-' + crypto.randomUUID() + '.wav';
      const res = await page.request.post(origin + '/recordings/' + name, {
        headers: { Origin: origin, 'Content-Type': 'audio/wav' },
        data: bytes,
      });
      expect(res.status()).toBe(201);
      return name;
    };
    const duplicate = await add(wav);
    const quiet = Buffer.from(wav);
    for (let i = 44; i < quiet.length; i += 4) quiet.writeFloatLE(quiet.readFloatLE(i) * 0.6, i);
    const other = await add(quiet);
    const mark = (name: string, value: string) => post('label', { ref, probe: name, mark: value });
    await mark(duplicate, 'cal-positive');
    await mark(other, 'cal-negative');
    const measure = async () =>
      (
        await post('evaluate', {
          ref,
          probe,
          condition: 'white-20',
          algorithm: 'baseline',
          personal: true,
        })
      ).json();
    const cleanSplit = await measure();
    expect(cleanSplit.source).toContain('Default threshold');
    const independent = names.find((n) => n !== ref && n !== probe)!;
    await mark(independent, 'cal-positive');
    const calibrated = await measure();
    expect(calibrated.source).toContain('Personal threshold (2 examples');
    expect(calibrated.inputHash).toBe(cleanSplit.inputHash);
    await page.getByRole('link', { name: 'Back to live test' }).click();
    const trial = page.locator('.guided-inline');
    await expect(trial.getByRole('img', { name: 'Live microphone waveform' })).toBeVisible();
    await page.evaluate(() => {
      localStorage.setItem('guided', 'yes');
      localStorage.setItem('count', '12');
      localStorage.removeItem('micStopped');
    });
    await trial.getByRole('button', { name: 'Record control sound' }).click();
    await expect(trial.getByRole('status')).toContainText('Music trial 1 / 4', { timeout: 15000 });
    await expect(trial.getByRole('status')).toContainText('Test complete', { timeout: 26000 });
    await expect(trial.getByText('4 / 4 rounds scored')).toBeVisible();
    await expect(trial.getByRole('heading', { name: 'Hit rate 100% (4 / 4)' })).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem('micStopped'))).toBe('yes');
    const savedCount = (await readdir(dir)).filter((file) => file.endsWith('.wav')).length;
    await trial.getByLabel('Algorithm', { exact: true }).selectOption('mfcc');
    await expect(trial.getByText('4 / 4 rounds scored')).toBeVisible({ timeout: 12000 });
    expect((await readdir(dir)).filter((file) => file.endsWith('.wav'))).toHaveLength(savedCount);
    await expect(page.getByRole('link', { name: 'Advanced benchmark' })).toHaveAttribute(
      'href',
      '?view=advanced',
    );
  } finally {
    await server.close();
    if (previous === undefined) delete process.env.DRILLWISE_SOUND_LAB_DIR;
    else process.env.DRILLWISE_SOUND_LAB_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  }
});
