/* 工程名称和配色卡片只读取现有工程及其已保存快照。 */
(() => {
  'use strict';
  const name = document.getElementById('roomProjectName');
  const list = document.getElementById('variantList');
  const emptyName = name?.textContent || '';
  const palettes = new WeakMap();
  const originals = new WeakMap();
  const limit = 4;
  let pendingPalette = Promise.resolve();

  function updateName() {
    if (!name) return;
    const state = window.__paint?.state;
    const text = state?.img ? state.projectName || state.name : emptyName;
    if (name.textContent !== text) name.textContent = text;
    name.title = text;
  }

  function frequentColors(counts) {
    return [...counts].sort((a, b) => b[1] - a[1]).slice(0, limit).map(entry => entry[0]);
  }

  function fillColors(colors) {
    const counts = new Map();
    function count(pixel) {
      if (!pixel) return;
      const rgb = pixel & 0xffffff;
      counts.set(rgb, (counts.get(rgb) || 0) + 1);
    }
    if (colors instanceof Uint32Array) {
      const step = Math.max(1, Math.ceil(colors.length / 4096));
      for (let i = 0; i < colors.length; i += step) count(colors[i]);
      if (!counts.size) count(colors.find(pixel => pixel !== 0));
    } else {
      const data = typeof colors === 'string' ? colors : colors?.data;
      if (!data) return [];
      // Sixteen base64 characters cover exactly three packed pixels.
      function sample(start) {
        const bytes = atob(data.slice(start, start + 256));
        for (let i = 0; i + 3 < bytes.length; i += 4) {
          count(bytes.charCodeAt(i) | bytes.charCodeAt(i + 1) << 8 |
            bytes.charCodeAt(i + 2) << 16 | bytes.charCodeAt(i + 3) << 24);
        }
      }
      const stride = Math.max(256, Math.ceil(data.length / (64 * 16)) * 16);
      for (let start = 0; start < data.length; start += stride) sample(start);
      // A small isolated fill can fall entirely between the sampled windows.
      if (!counts.size) {
        const first = data.search(/[^A=]/);
        if (first >= 0) sample(first - first % 16);
      }
    }
    return frequentColors(counts);
  }

  function sampleImage(image) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 64;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(image, 0, 0, 64, 64);
    return ctx.getImageData(0, 0, 64, 64).data;
  }

  function imageColors(pixels, original) {
    const counts = new Map();
    const samples = new Map();
    for (let i = 0; i < pixels.length; i += 4) {
      if (!pixels[i + 3]) continue;
      const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
      if (original && r === original[i] && g === original[i + 1] && b === original[i + 2] &&
          pixels[i + 3] === original[i + 3]) continue;
      const bin = (r >> 5) << 6 | (g >> 5) << 3 | b >> 5;
      counts.set(bin, (counts.get(bin) || 0) + 1);
      if (!samples.has(bin)) samples.set(bin, r << 16 | g << 8 | b);
    }
    return frequentColors(counts).map(bin => samples.get(bin));
  }

  async function paletteFor(variant, source) {
    const fills = fillColors(variant.colors);
    if (fills.length === limit || !source) return { colors: fills, label: '方案取色' };
    if (!originals.has(source)) originals.set(source, sampleImage(source));
    const original = originals.get(source);
    if (variant.settings?.recolorDirty !== false && variant.recolorData?.startsWith('data:image/png;base64,')) {
      const image = new Image();
      image.src = variant.recolorData;
      await image.decode();
      const pixels = sampleImage(image);
      const changed = imageColors(pixels, original);
      const colors = [...new Set([...fills, ...changed])].slice(0, limit);
      if (colors.length) return { colors, label: '方案取色' };
      if (variant.settings?.recolorDirty) return { colors: imageColors(pixels), label: '方案取色' };
    }
    if (fills.length) return { colors: fills, label: '方案取色' };
    return { colors: imageColors(original), label: '原图取色' };
  }

  function updateVariants() {
    const state = window.__paint?.state;
    if (!state) return;
    list.querySelectorAll('.variant-select').forEach((button, i) => {
      const variant = state.variants[i];
      if (!variant) return;
      if (variant.id === state.currentVariantId) button.setAttribute('aria-current', 'true');
      if (!palettes.has(variant)) {
        const source = state.srcCanvas;
        // Restore up to eight saved cards without decoding all their PNGs at once.
        pendingPalette = pendingPalette.then(() => {
          if (!state.variants.includes(variant)) return { colors: [] };
          return paletteFor(variant, source);
        }).catch(() => ({ colors: [] }));
        palettes.set(variant, pendingPalette);
      }
      palettes.get(variant).then(({ colors, label }) => {
        if (!colors.length || !list.contains(button) || button.querySelector('.variant-colors')) return;
        const group = document.createElement('span');
        group.className = 'variant-colors';
        group.setAttribute('aria-hidden', 'true');
        group.title = label;
        for (const rgb of colors) {
          const chip = document.createElement('i');
          const hex = '#' + rgb.toString(16).padStart(6, '0');
          chip.className = 'variant-swatch';
          chip.style.backgroundColor = hex;
          chip.title = label + ' ' + hex.toUpperCase();
          group.append(chip);
        }
        button.append(group);
      });
    });
  }

  if (name) {
    new MutationObserver(updateName).observe(document.querySelector('title'), { childList: true, subtree: true, characterData: true });
    updateName();
  }
  if (list) {
    new MutationObserver(updateVariants).observe(list, { childList: true });
    updateVariants();
  }
})();
