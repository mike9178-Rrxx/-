'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');
const { makeRecolorFixture } = require('./recolor-fixture.cjs');

const root = path.resolve(__dirname, '..');
const hash = encoded => createHash('sha256').update(encoded).digest('hex');
const files = { '.html':'text/html', '.css':'text/css', '.js':'text/javascript',
  '.svg':'image/svg+xml', '.png':'image/png' };
const server = http.createServer(async (request, response) => {
  const file = path.resolve(root, '.' + new URL(request.url, 'http://localhost').pathname);
  const type = files[path.extname(file)];
  if (!file.startsWith(root + path.sep) || !type) return response.writeHead(404).end();
  try {
    const data = await fs.readFile(file);
    response.writeHead(200, { 'Content-Type': type }).end(data);
  } catch { response.writeHead(404).end(); }
});

async function workflow(browser, url, mode) {
  const context = await browser.newContext({ viewport:{width:1400,height:900}, acceptDownloads:true });
  try {
    await context.addInitScript(fault => {
      const NativeWorker = window.Worker;
      window.workerAttempts = [];
      window.Worker = class extends NativeWorker {
        constructor(url, ...args) {
          const entry = { url: String(url), started:false, posts:0 };
          window.workerAttempts.push(entry);
          if (fault === 'construct' && /(?:recolor|draft)-worker\.js$/.test(entry.url))
            throw new DOMException('Injected local Worker constructor failure', 'SecurityError');
          if (fault === 'draft-post' && entry.url.endsWith('/draft-worker.js')) {
            entry.started = true;
            return { terminate() {}, postMessage() {
              entry.posts++;
              throw new DOMException('Injected draft post failure', 'DataCloneError');
            } };
          }
          super(url, ...args);
          entry.started = true;
          entry.acks = 0;
          this.addEventListener('message', ({data}) => { if (data?.ok === true) entry.acks++; });
          this.count = entry;
        }
        postMessage(...args) { this.count.posts++; return super.postMessage(...args); }
      };
    }, mode);
    const page = await context.newPage();
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.goto(url);
    if (await page.locator('#onboardingDismiss').isVisible()) await page.locator('#onboardingDismiss').click();
    const fixture = await makeRecolorFixture(page);
    const scale = Number(process.env.PAINT_TEST_SCALE) || 1;
    if (scale !== 1) {
      const encoded = await page.evaluate(async ({ png, scale }) => {
        const image = new Image();
        image.src = 'data:image/png;base64,' + png;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.width * scale; canvas.height = image.height * scale;
        canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL('image/png').split(',')[1];
      }, {png:fixture.buffer.toString('base64'), scale});
      fixture.buffer = Buffer.from(encoded, 'base64');
    }
    await page.locator('#fileInput').setInputFiles(fixture);
    await page.waitForFunction(() => __paint.state.srcData && !__paint.state.processing);
    await page.locator('[data-workflow="recolor"]').click();
    const started = performance.now();
    await page.evaluate(async scale => {
      await __paint.recolor.setScope('global');
      await __paint.recolor.setTolerance(110);
      __paint.recolor.setTransferMode('color-filter');
      __paint.setColor('#7A443C');
      __paint.recolor.sample(250 * scale, 130 * scale);
    }, scale);
    await page.waitForFunction(() => __paint.recolor.state().count && !__paint.recolor.state().maskPending);
    const maskMs = performance.now() - started;
    const selection = await page.evaluate(() => ({
      count:__paint.recolor.state().count, backend:__paint.recolor.state().backend,
      mask:ProjectPersistence.encodeBytes(__paint.state.recolor.weights)
    }));
    assert.ok(selection.count > 10000, 'synthetic armor is selected');
    assert.equal(selection.backend, mode === 'http' ? 'worker' : 'chunked');
    await page.locator('#recolorPreviewBtnBar').click();
    await page.waitForFunction(() => __paint.state.recolorPreviewImage && __paint.state.recolor.previewCount);
    const preview = await page.evaluate(() => ProjectPersistence.encodeBytes(__paint.state.recolorPreviewImage.data));
    await page.locator('#recolorApplyBtnBar').click();
    await page.waitForFunction(() => __paint.state.recolorImage && __paint.state.recolor.dirty && !__paint.state.recolor.previewOn);
    const applied = await page.evaluate(() => ProjectPersistence.encodeBytes(__paint.state.recolorImage.data));
    const waitDraft = async name => {
      for (const deadline = Date.now() + 10000; Date.now() < deadline;) {
        if (await page.evaluate(async name => {
          const s = __paint.state;
          if (s.autosaveSavedRevision !== s.autosaveRevision || s.autosaveBusy) return false;
          const draft = await __paint.readAutosaveDraft();
          return draft?.id === s.projectId && !!draft.layers.recolorDataURL &&
            (!name || draft.variants.some(v => v.name === name));
        }, name)) return;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      assert.fail('draft did not persist: ' + mode + ' ' + (name || 'first revision'));
    };
    await waitDraft();
    await page.evaluate(() => __paint.capturePaletteVariant('synthetic saved paint'));
    await waitDraft('synthetic saved paint');
    const hint = await page.locator('#fileWorkerNotice').isVisible();
    const attempts = await page.evaluate(() => workerAttempts);
    const draft = await page.evaluate(async () => {
      const d = await __paint.readAutosaveDraft();
      return { width:d.source.width, height:d.source.height, settings:d.settings.recolor,
        recolor:d.layers.recolorDataURL, source:d.source.dataURL,
        history:d.history, variants:d.variants.map(v => v.name),
        active:d.variants.some(v => v.id === d.currentVariantId) };
    });
    assert.deepEqual(draft.variants, ['synthetic saved paint']);
    await page.reload();
    await page.locator('#recoveryNotice:not([hidden])').waitFor();
    await page.locator('#restoreProjectBtn').click();
    await page.waitForFunction(() => __paint.state.recolorImage && !__paint.state.restoreInProgress && !__paint.state.processing);
    assert.equal(hash(await page.evaluate(() => ProjectPersistence.encodeBytes(__paint.state.recolorImage.data))), hash(applied));
    const [download] = await Promise.all([
      page.waitForEvent('download', {timeout:10000}), page.locator('#saveProjectBtn').click()
    ]);
    const saved = JSON.parse(await fs.readFile(await download.path(), 'utf8'));
    assert.equal(saved.layers.recolorDataURL, draft.recolor, 'portable save contains recovered recolor');
    assert.deepEqual(errors, []);
    return { parity:{count:selection.count, mask:hash(selection.mask), preview:hash(preview), applied:hash(applied), draft:hash(JSON.stringify(draft))},
      maskMs, attempts, hint };
  } finally { await context.close(); }
}

async function cancelTransport(browser, fileUrl) {
  const page = await browser.newPage();
  try {
    await page.addInitScript(() => {
      const NativeWorker = window.Worker;
      window.cancelPosts = 0;
      window.Worker = class extends NativeWorker {
        constructor(url, ...args) {
          if (!String(url).endsWith('/recolor-worker.js')) {
            super(url, ...args);
            return;
          }
          // Probe the transport failure independently of Chrome's native file restriction.
          return {
            postMessage(message) {
              if (message.type === 'photo-background') queueMicrotask(() => this.onmessage({data:{
                type:'photo-background', sourceId:message.sourceId, map:null
              }}));
              if (message.type === 'range') window.parkedRange = message;
              if (message.type === 'cancel') {
                window.cancelPosts++;
                throw new DOMException('Injected cancel transport failure', 'DataCloneError');
              }
            },
            terminate() { window.rangeWorkerTerminated = true; }
          };
        }
      };
    });
    await page.goto(fileUrl);
    await page.locator('#fileInput').setInputFiles(await makeRecolorFixture(page));
    await page.waitForFunction(() => __paint.state.srcData && !__paint.state.processing);
    await page.evaluate(async () => {
      await __paint.recolor.setScope('global');
      await __paint.recolor.setTolerance(110);
      __paint.recolor.sample(250, 130);
    });
    await page.waitForFunction(() => window.parkedRange);
    const first = await page.evaluate(() => __paint.recolor.state().requestId);
    await page.evaluate(() => { __paint.recolor.sample(250, 370); });
    await page.waitForFunction(() => __paint.recolor.state().count && !__paint.recolor.state().maskPending);
    const result = await page.evaluate(() => {
      const s = __paint.state;
      return {cancelPosts, terminated:rangeWorkerTerminated, ...__paint.recolor.state(),
        blue:s.recolor.weights[130 * s.W + 250], red:s.recolor.weights[370 * s.W + 250]};
    });
    assert.ok(result.requestId > first, 'new generation was committed');
    assert.equal(result.cancelPosts, 1);
    assert.ok(result.terminated);
    assert.equal(result.backend, 'chunked');
    assert.equal(result.blue, 0, 'cancelled blue request never writes back');
    assert.equal(result.red, 255, 'new red request completes');
    console.log('Cancel transport fault: prior Worker terminated; only the newest mask was published.');
  } finally { await page.close(); }
}

(async () => {
  try {
    const channel = process.env.PAINT_TEST_BROWSER || 'msedge';
    const browser = await chromium.launch({channel, headless:true});
    try {
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      const httpUrl = 'http://127.0.0.1:' + server.address().port + '/index.html';
      const fileUrl = pathToFileURL(path.join(root, 'index.html')).href;
      if (process.env.PAINT_TEST_CANCEL_ONLY) return await cancelTransport(browser, fileUrl);
      const results = {};
      for (const [url, mode] of [[httpUrl,'http'],[fileUrl,'file'],[fileUrl,'construct'],[fileUrl,'draft-post']])
        results[mode] = await workflow(browser, url, mode);
      for (const key of ['file','construct','draft-post']) {
        assert.deepEqual(results[key].parity, results.http.parity, key + ': exact mask, preview, applied pixels and draft');
      }
      console.log('File Worker paths (click to mask; exact pixels and durable drafts): ' + JSON.stringify(Object.fromEntries(
        Object.entries(results).map(([key, value]) => [key, {maskMs:Math.round(value.maskMs), hint:value.hint, attempts:value.attempts}]))));
      assert.equal(results.http.hint, false);
      assert.equal(results.file.hint, true);
      assert.equal(results.construct.hint, true);
      assert.equal(results['draft-post'].hint, true);
      const drafts = value => value.attempts.filter(x => x.url.endsWith('/draft-worker.js'));
      assert.ok(drafts(results.http).reduce((n, item) => n + item.acks, 0) >= 2, 'real Worker acknowledged both durable writes');
      for (const key of ['file','construct','draft-post']) assert.equal(drafts(results[key]).length, 1, key + ': one failed Worker attempt across drafts');
      assert.equal(drafts(results['draft-post'])[0].posts, 1);
      await cancelTransport(browser, fileUrl);
    } finally { await browser.close(); }
  } finally { server.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
