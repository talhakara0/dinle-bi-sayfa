import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const url = process.env.DINLE_URL ?? 'http://127.0.0.1:8765';
const browser = await chromium.launch({
  channel: 'chrome',
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
});
try {
  const page = await browser.newPage({
    viewport: { width: 1300, height: 900 },
    acceptDownloads: true,
    permissions: ['microphone'],
  });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));

  async function assertViewportFit(contentSelector) {
    const gaps = await page.evaluate((selector) => {
      const shell = document.querySelector('.app-shell').getBoundingClientRect();
      const content = document.querySelector(selector).getBoundingClientRect();
      return {
        left: shell.left,
        right: innerWidth - shell.right,
        bottom: innerHeight - content.bottom,
        overflow: document.documentElement.scrollWidth - innerWidth,
      };
    }, contentSelector);
    assert.ok(gaps.left <= 36 && gaps.right <= 36 && gaps.bottom <= 38, JSON.stringify(gaps));
    assert.equal(gaps.overflow, 0);
  }

  async function openExample() {
    await page.goto(url);
    await assertViewportFit('#drop');
    await page.getByRole('button', { name: 'Örnek PDF’yi aç' }).click();
    await page.waitForSelector('#play:enabled');
    await assertViewportFit('.player');
  }

  async function assertWav(button, minSeconds) {
    const download = page.waitForEvent('download', { timeout: 90_000 });
    await page.locator(button).click();
    const file = await download;
    const data = await readFile(await file.path());
    assert.match(file.suggestedFilename(), /\.wav$/);
    assert.equal(data.toString('ascii', 0, 4), 'RIFF');
    assert.equal(data.readUInt32LE(40), data.length - 44);
    assert.ok((data.length - 44) / 96000 > minSeconds);
    return (data.length - 44) / 96000;
  }

  await openExample();
  await page.waitForFunction(() => document.querySelector('#timeline-status').textContent === 'Toplam kitap süresi.');
  const fullDuration = Number(await page.locator('#seek').getAttribute('max'));
  assert.ok(fullDuration > 20);
  await page.getByRole('button', { name: /^Bölümler/ }).click();
  await page.getByRole('searchbox', { name: 'Bölüm ara' }).fill('mavi');
  await page.locator('.chapter-button').filter({ hasText: 'Mavi Defter' }).click();
  await page.waitForFunction(() => document.querySelector('#page-text').textContent.includes('Balıkçı'));
  assert.equal(await page.locator('#page-input').inputValue(), '2');
  assert.ok(Number(await page.locator('#seek').inputValue()) > 0);
  const secondChapterStart = Number(await page.locator('#seek').inputValue());
  await page.getByRole('button', { name: /^Bölümler/ }).click();
  await page.getByRole('button', { name: 'Mavi Defter bölümünü WAV olarak hazırla' }).click();
  await page.locator('#chapter-export-save').waitFor({ timeout: 90_000 });
  const sectionDuration = await assertWav('#chapter-export-save', 1);
  assert.ok(Math.abs(fullDuration - secondChapterStart - sectionDuration) < 0.051);
  await page.getByRole('button', { name: 'Bölümleri kapat' }).click();
  await page.locator('#seek').fill('0');
  await page.waitForFunction(() => document.querySelector('#page-text').textContent.includes('Güneş'));
  assert.equal(await page.locator('#page-input').inputValue(), '1');
  assert.equal(await page.locator('#facing-leaf').isHidden(), true);
  await page.getByRole('button', { name: 'Çift sayfa' }).click();
  await page.waitForFunction(() => document.querySelector('#facing-text').textContent.includes('Balıkçı'));
  await page.getByRole('button', { name: 'Tek sayfa' }).click();
  await page.locator('#facing-leaf').waitFor({ state: 'hidden' });
  assert.match(await page.locator('#page-text').innerText(), /Güneş/);
  await page.locator('#play').click();
  await page.waitForSelector('#page-text .spoken', { timeout: 90_000 });
  await page.locator('#add-note').click();
  assert.equal(await page.locator('#play').textContent(), 'Devam et');
  const quote = await page.locator('#note-quote').innerText();
  assert.ok(quote.trim());
  await page.locator('#note-body').fill('Kitap deneme notu.');
  await page.locator('#record-note').click();
  await page.getByText('Kayıt alınıyor…').waitFor();
  await page.waitForTimeout(500);
  await page.locator('#record-note').click();
  await page.waitForFunction(() => document.querySelector('#recording-preview').readyState >= 2);
  await page.locator('#save-note').click();
  await page.getByRole('button', { name: 'Notlarım 1' }).waitFor();
  await assertWav('#download-clip', 0.25);
  console.log('Kelime vurgusu, duraklatma, cümle alıntısı ve bölüm WAV doğrulandı.');

  await openExample();
  await page.getByRole('button', { name: 'Notlarım 1' }).click();
  assert.equal(await page.locator('#notes-list blockquote').innerText(), quote);
  assert.match(await page.locator('#notes-list').innerText(), /Kitap deneme notu/);
  await page.getByRole('button', { name: 'Sesli notu dinle' }).click();
  await page.waitForFunction(() => document.querySelector('#note-audio').currentTime > 0.05);
  await page.getByRole('button', { name: 'Buradan dinle' }).click();
  await page.waitForSelector('#page-text .spoken', { timeout: 90_000 });
  console.log('Yazılı ve sesli notun kalıcılığı ve kaydedilen konumdan okuma doğrulandı.');

  await page.locator('#next').click();
  await page.waitForFunction(() => document.querySelector('#page-text').textContent.includes('Balıkçı'));
  await page.locator('#view-mode').click();
  await page.waitForFunction(() => document.querySelector('canvas').getAttribute('aria-label').startsWith('2.'));
  await page.locator('#view-mode').click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#facing-leaf').waitFor({ state: 'hidden' });
  await assertViewportFit('.player');
  await page.locator('#download-book').click();
  await page.getByRole('button', { name: 'WAV dosyasını indir' }).waitFor({ timeout: 90_000 });
  const wavDuration = await assertWav('#download-book', 20);
  assert.ok(Math.abs(fullDuration - wavDuration) < 1 / 48000);
  assert.deepEqual(errors, []);
  console.log('Bölüm arama, kitap genelinde ileri/geri gitme ve toplam sürenin WAV ile eşleşmesi doğrulandı.');
} finally {
  await browser.close();
}
