import { expect, test } from '@playwright/test';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from 'vite';

test('单入口录制模板、连续两次试音，关闭麦克风后重放、加噪和比较', async ({ page }) => {
  test.setTimeout(process.env.DRILLWISE_FULL_SOUND_LAB ? 600_000 : 60_000);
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
        for (let i = 0; i < count; i++) {
          const tone = audio.createOscillator(),
            envelope = audio.createGain();
          const at = audio.currentTime + 2.0 + (i >= 2 ? 1.75 : 0) + 0.22 * (i % 2);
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
    await page.goto(origin);
    await page.getByRole('button', { name: '录制参考声音' }).click();
    await expect(page.getByRole('status')).toContainText('已保存模板', { timeout: 12000 });
    const ref = await page.getByLabel('参考声音', { exact: true }).inputValue();
    await page.evaluate(() => localStorage.setItem('count', '4'));
    await page.getByRole('button', { name: '开始连续试音' }).click();
    await expect(page.getByLabel('当前试音').locator('option')).toHaveCount(3, { timeout: 12000 });
    await page.getByRole('button', { name: '关闭麦克风' }).click();
    const probe = await page.getByLabel('当前试音').inputValue();
    expect(probe).not.toBe(ref);
    expect(await page.evaluate(() => localStorage.getItem('micStopped'))).toBe('yes');
    const names = (await readdir(dir)).filter((n) => n.endsWith('.wav'));
    expect(names).toHaveLength(3);
    const wav = await readFile(path.join(dir, probe));
    expect(wav.toString('ascii', 8, 12)).toBe('WAVE');
    await page.getByLabel('算法', { exact: true }).selectOption('mfcc');
    await expect(page.getByLabel('匹配结果')).toContainText('Essentia.js');
    await page.getByLabel('干扰条件').selectOption('white-20');
    const player = page.getByLabel('试听算法输入');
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
    await page.getByLabel('试音标注').selectOption('test-positive');
    await expect(page.getByLabel('试音标注')).toHaveValue('test-positive');
    await page.reload();
    await expect(page.getByLabel('当前试音')).toHaveValue(probe);
    await expect(page.getByLabel('参考声音', { exact: true })).toHaveValue(ref);
    await expect(page.getByLabel('干扰条件')).toHaveValue('white-20');
    await expect(page.getByLabel('算法', { exact: true })).toHaveValue('mfcc');
    await expect(page.getByLabel('试音标注')).toHaveValue('test-positive');
    expect(
      (
        await page.request.post(origin + '/recordings/' + ref, {
          headers: { Origin: 'http://another.test', 'Content-Type': 'audio/wav' },
          data: wav,
        })
      ).status(),
    ).toBe(403);
    const full = !!process.env.DRILLWISE_FULL_SOUND_LAB;
    await page.getByRole('button', { name: '运行全部算法' }).click();
    if (full) {
      await expect(page.getByText('已完成 198 / 198 项')).toBeVisible({ timeout: 480000 });
      await expect(page.locator('button.cell.error')).toHaveCount(0);
      await page.locator('button.cell').first().click();
      for (const method of ['mfcc', 'scattering', 'find', 'aubio', 'soft', 'learned', 'olaf', 'panako']) {
        await page.getByLabel('算法', { exact: true }).selectOption(method);
        await expect(page.getByLabel('匹配结果')).not.toContainText('正在计算');
        await expect(page.getByLabel('匹配结果')).not.toContainText('计算失败');
      }
    } else {
      await expect(page.locator('button.cell').first()).toBeVisible();
      await page.getByRole('button', { name: '停止比较' }).click();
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
    expect(cleanSplit.source).toContain('默认门槛');
    const independent = names.find((n) => n !== ref && n !== probe)!;
    await mark(independent, 'cal-positive');
    const calibrated = await measure();
    expect(calibrated.source).toContain('个人门槛（2 条');
    expect(calibrated.inputHash).toBe(cleanSplit.inputHash);
  } finally {
    await server.close();
    if (previous === undefined) delete process.env.DRILLWISE_SOUND_LAB_DIR;
    else process.env.DRILLWISE_SOUND_LAB_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  }
});
