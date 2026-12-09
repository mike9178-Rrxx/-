'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const sample = [
  { code: 'C1', line: 'Mr.Color', name: '白色', finish: '光泽', hex: '#FFFFFF' },
  { code: 'H1', line: 'Aqueous Hobby Color', name: '白色', finish: '光泽', hex: '#FAFAF8' },
  { code: 'C2', line: 'Mr.Color', name: '黑色', finish: '光泽', hex: '#000000' },
  { code: 'H2', line: 'Aqueous Hobby Color', name: '黑色', finish: '消光', hex: '#171718' },
  { code: 'C3', line: 'Mr.Color', name: '红色', finish: '光泽', hex: '#CD2629' },
  { code: 'C8', line: 'Mr.Color', name: '银色', finish: '金属', hex: '#A9AFBC' },
];
// These RGB samples exercise behavior only. They are not sourced color-card values.
const librarySource = fs.readFileSync(path.join(root, 'js/paint-library.js'), 'utf8');
const matchSource = fs.readFileSync(path.join(root, 'js/paint-match.js'), 'utf8');
const context = vm.createContext({});
vm.runInContext(librarySource, context);
vm.runInContext(matchSource, context);
const match = vm.runInContext('PaintMatch', context);
const library = vm.runInContext('PaintLibrary', context);
const codes = paints => Array.from(paints, paint => paint.code);
assert.equal(match.search(sample, 'c1')[0].name, '白色');
assert.deepEqual(codes(match.search(sample, '白')), ['C1', 'H1']);
assert.deepEqual(codes(match.search(sample, '', 'Mr.Color', '金属')), ['C8']);
assert.ok(match.nearest(sample, '#FFFFFF', 3).some(({ paint }) => paint.code === 'C1'));
assert.ok(match.nearest(sample, '#000000', 3).some(({ paint }) => paint.code === 'C2'));
assert.equal(match.nearest(sample, '#FFFFFF', 1)[0].delta, 0);
assert.deepEqual(Array.from(match.nearest(sample, 'invalid', 3)), []);
assert.equal(library.get('bad-id'), null);
const counts = [
  library.entries.filter(paint => paint.line === 'Mr.Color').length,
  library.entries.filter(paint => paint.line === 'Aqueous Hobby Color').length
];
assert.deepEqual(counts, [64, 55]);
assert.equal(new Set(codes(library.entries)).size, 119);
for (const { code, line, name, finish, hex } of library.entries) {
  assert.match(code, /^[CH][1-9][0-9]*$/);
  assert.equal(line, code.startsWith('C') ? 'Mr.Color' : 'Aqueous Hobby Color');
  assert.ok(name && ['光泽', '半光泽', '消光', '金属', '透明'].includes(finish));
  assert.match(hex, /^#[A-F0-9]{6}$/);
}
assert.equal(library.get('C1').name, '白色');
assert.equal(library.get('C2').hex, '#231F20');
assert.ok(match.search(library.entries, '白').some(paint => paint.code === 'H1'));
assert.ok(match.nearest(library.entries, '#FFFFFF').some(({ paint }) => paint.code === 'C1'));
assert.ok(match.nearest(library.entries, '#000000').some(({ paint }) => paint.code === 'C2'));
assert.equal(library.get('H90').gloss, '光泽');
assert.ok(match.search(library.entries, 'H90', '', '光泽').some(paint => paint.code === 'H90'));
console.log('PASS offline search, filters, Lab/CIE76 and 119 official swatches (64 C / 55 H)');

async function testFilePage() {
  const { chromium } = require('playwright');
  const { pathToFileURL } = require('node:url');
  async function pick(page, [x, y]) {
    const point = await page.evaluate(([x, y]) => {
      const { panX, panY, zoom } = __paint.state;
      const box = document.querySelector('#view').getBoundingClientRect();
      return [box.left + panX + (x + .5) * zoom, box.top + panY + (y + .5) * zoom];
    }, [x, y]);
    await page.mouse.click(...point);
    await page.waitForFunction(() => {
      const selection = __paint.recolor.state();
      return selection.count > 0 && !selection.maskPending;
    });
    assert.deepEqual(await page.evaluate(() => __paint.recolor.state().seeds.map(seed => [seed.x, seed.y])), [[x, y]]);
  }
  const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--disable-background-networking'] });
  try {
    const session = await browser.newContext({ viewport: { width: 1600, height: 1000 }, acceptDownloads: true, offline: true });
    const page = await session.newPage();
    page.setDefaultTimeout(10000);
    const errors = [], network = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => {
      if (/^https?:/.test(request.url())) network.push(new URL(request.url()).origin);
    });
    const url = pathToFileURL(path.join(root, 'index.html')).href;
    const panel = page.locator('#paintLibraryPanel');
    await page.goto(url);
    const onboarding = page.locator('#onboardingDismiss');
    async function loadSyntheticImage() {
      const drawing = await page.evaluate(() => {
        const c = document.createElement('canvas');
        c.width = 300; c.height = 220;
        const g = c.getContext('2d');
        g.fillStyle = '#fbf9e6'; g.fillRect(0, 0, 300, 220);
        g.fillStyle = '#4093c0'; g.fillRect(35, 42, 117, 133);
        g.fillStyle = '#703e34'; g.fillRect(175, 60, 82, 105);
        return c.toDataURL('image/png').split(',')[1];
      });
      await page.locator('#fileInput').setInputFiles({ name: 'synthetic-mixer.png', mimeType: 'image/png', buffer: Buffer.from(drawing, 'base64') });
      await page.waitForFunction(() => __paint.state.name === 'synthetic-mixer.png' && __paint.state.srcData && !__paint.state.processing);
      await page.locator('[data-workflow="recolor"]').first().click();
    }
    if (await onboarding.isVisible()) await onboarding.click();
    await loadSyntheticImage();
    await panel.locator('summary').click();
    assert.equal(await page.locator('#paintLibraryList button').count(), library.entries.length);
    assert.match(await panel.textContent(), /屏幕色与实物漆色会有差别，仅供参考，以实物为准/);
    console.log('PASS production catalog entry point via file://, no network');
    const query = page.locator('#paintLibraryQuery'), line = page.locator('#paintLibraryLine');
    const output = page.locator('#paintLibrarySelected');
    const code = name => page.locator('#paintLibraryList button[data-paint-code="' + name + '"]');
    await query.fill('C1');
    assert.match(await code('C1').textContent(), /白色/);
    await query.fill('白');
    assert.equal(await code('C1').count(), 1); assert.equal(await code('H1').count(), 1);
    await line.selectOption('Aqueous Hobby Color');
    assert.equal(await code('H1').count(), 1); assert.equal(await code('C1').count(), 0);
    await line.selectOption('Mr.Color');
    await query.fill('');
    await page.locator('#paintLibraryFinish').selectOption('金属');
    assert.equal(await code('C8').count(), 1); assert.equal(await code('C1').count(), 0);
    await page.locator('#paintLibraryFinish').selectOption('');
    await code('C1').click();
    assert.equal(await page.locator('#hexInput').inputValue(), 'FFFFFF');
    assert.equal(await output.textContent(), '郡士 Mr.Color C1 白色');
    await code('C3').click();
    const redMatch = page.locator('#paintLibraryMatches [data-paint-code="C3"]');
    assert.match(await redMatch.textContent(), /红色.*ΔE 0\.0/);
    await redMatch.click();
    assert.equal(await page.locator('#hexInput').inputValue(), library.get('C3').hex.slice(1));
    await code('C1').click();
    await page.locator('#hexInput').fill('FFFFFF');
    await page.locator('#hexInput').press('Enter');
    assert.ok(await output.isHidden(), 'Typing the same HEX does not identify a commercial paint');
    await code('C1').click();
    console.log('PASS C1 search, both filters, selecting C1, red match, and distinct manual HEX (official catalog)');

    await pick(page, [85, 101]);
    const parts = page.locator('#photoPartsPanel');
    if (await parts.getAttribute('open') === null) await parts.locator('summary').click();
    await page.locator('#photoPartName').fill('合成左肩');
    await page.locator('#rememberPhotoPart').click();
    await page.waitForFunction(() => __paint.state.photoParts.length === 1);
    await page.locator('#recolorPreviewBtnBar').click();
    await page.waitForFunction(() => __paint.state.recolor.previewCount > 0);
    await page.locator('#recolorApplyBtnBar').click();
    await page.waitForFunction(() => __paint.state.history.some(e => e.value?.libraryPartPaint?.code === 'C1'));
    await page.evaluate(() => {
      const original = CanvasRenderingContext2D.prototype.fillText;
      window.sheetLines = [];
      CanvasRenderingContext2D.prototype.fillText = function(value, ...args) {
        if (this.canvas.id === 'referenceCanvas') window.sheetLines.push(String(value));
        return original.call(this, value, ...args);
      };
    });
    await page.locator('#exportReferenceBtn').click();
    const dialog = page.locator('#referenceSheetDialog');
    const first = dialog.locator('.reference-entry').first();
    assert.equal(await first.locator('input[data-field="code"]').getAttribute('placeholder'), '郡士 Mr.Color C1 白色');
    await dialog.getByRole('button', { name: '添加部位', exact: true }).click();
    const manual = dialog.locator('.reference-entry').last();
    await manual.locator('[data-field=part]').fill('手填零件');
    await manual.locator('[data-field=hex]').fill('#FFFFFF');
    await manual.locator('[data-field=code]').fill('手填品牌 X7');
    assert.equal(await manual.locator('[data-field=code]').inputValue(), '手填品牌 X7');
    const [png] = await Promise.all([page.waitForEvent('download'),page.locator('#saveReferencePNG').click()]);
    const pngBytes=fs.readFileSync(await png.path());
    assert.equal(pngBytes.subarray(1,4).toString(), 'PNG');
    assert.deepEqual(await page.evaluate(() => [window.sheetLines.includes('郡士 Mr.Color C1 白色'),window.sheetLines.includes('手填品牌 X7')]),[true,true]);
    console.log('PASS automatic provenance after painting a named part; exported real PNG with both brand/code and manual text');

    const save = page.waitForEvent('download');
    await page.evaluate(() => __paint.saveProject());
    const saved = fs.readFileSync(await (await save).path());
    const project = JSON.parse(saved);
    assert.equal(project.settings.paintLibraryCode, 'C1');
    const check = async (json,name) => {
      await page.evaluate(() => {window.savedIdBeforeOpen=__paint.state.srcData;});
      await page.locator('#projectInput').setInputFiles({ name, mimeType: 'application/json', buffer: json });
      await page.waitForFunction(() => !__paint.state.restoreInProgress && !__paint.state.processing &&
        __paint.state.srcData && __paint.state.srcData!==window.savedIdBeforeOpen);
    };
    await check(saved,'with-paint.gundam-paint.json');
    assert.equal(await output.textContent(),'郡士 Mr.Color C1 白色');
    delete project.settings.paintLibraryCode;
    delete project.selection.referenceSheets;
    for (const item of project.history) if (item.value) delete item.value.libraryPartPaint;
    await check(Buffer.from(JSON.stringify(project)),'legacy.gundam-paint.json');
    assert.ok(await output.isHidden());
    assert.equal(await page.locator('#hexInput').inputValue(),'FFFFFF');
    assert.deepEqual(errors,[]);
    assert.deepEqual(network,[]);
    console.log('PASS real .gundam-paint.json export/reopen with code and old project without code; file:// with 0 network requests');
  } finally { await browser.close(); }
}

if (!process.argv.includes('--unit')) testFilePage().catch(error => { console.error(error); process.exitCode = 1; });
