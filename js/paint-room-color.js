/* HSV controls for the editor's existing target color. */
(() => {
  'use strict';

  const wheel = document.getElementById('paintWheel');
  const value = document.getElementById('paintValue');
  const valueNumber = document.getElementById('paintValueNumber');
  const colorInput = document.getElementById('colorInput');
  const hexInput = document.getElementById('hexInput');
  const swatch = document.getElementById('currentSwatch');
  const section = swatch.closest('.color-sec');
  const context = wheel.getContext('2d');
  const redAngle = -2 * Math.PI / 3;
  const fullTurn = 2 * Math.PI;
  const limit = n => Math.max(0, Math.min(1, n));
  let hue = 0, saturation = 0, brightness = 1;
  let shownHex, shownTransparent, pointerId = null;

  function readHex(hex) {
    const [r, g, b] = hex.slice(1).match(/../g).map(pair => parseInt(pair, 16) / 255);
    brightness = Math.max(r, g, b);
    const span = brightness - Math.min(r, g, b);
    // Preserve the axes that RGB cannot encode at black or on the grey axis.
    if (brightness) saturation = span / brightness;
    if (!span) return;
    let sector;
    if (brightness === r) sector = (g - b) / span;
    else if (brightness === g) sector = (b - r) / span + 2;
    else sector = (r - g) / span + 4;
    hue = (sector * 60 + 360) % 360;
  }

  function toHex(v) {
    const channel = offset => {
      const k = (offset + hue / 60) % 6;
      const intensity = v * (1 - saturation * Math.max(0, Math.min(k, 4 - k, 1)));
      return Math.round(255 * intensity).toString(16).padStart(2, '0');
    };
    return '#' + channel(5) + channel(3) + channel(1);
  }

  function radiusFor(rect) {
    return Math.max(1, Math.min(rect.width, rect.height) / 2 - 7);
  }

  function draw() {
    const rect = wheel.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const width = Math.round(rect.width * devicePixelRatio);
    const height = Math.round(rect.height * devicePixelRatio);
    if (wheel.width !== width) wheel.width = width;
    if (wheel.height !== height) wheel.height = height;
    context.setTransform(width / rect.width, 0, 0, height / rect.height, 0, 0);
    context.clearRect(0, 0, rect.width, rect.height);
    const x = rect.width / 2, y = rect.height / 2, radius = radiusFor(rect);
    context.beginPath();
    context.arc(x, y, radius, 0, fullTurn);
    const spectrum = context.createConicGradient(redAngle, x, y);
    ['#f00', '#ff0', '#0f0', '#0ff', '#00f', '#f0f', '#f00'].forEach((color, i) => {
      spectrum.addColorStop(i / 6, color);
    });
    context.fillStyle = spectrum;
    context.fill();
    const whiten = context.createRadialGradient(x, y, 0, x, y, radius);
    whiten.addColorStop(0, '#fff');
    whiten.addColorStop(1, 'rgba(255,255,255,0)');
    context.fillStyle = whiten;
    context.fill();
    context.fillStyle = 'rgba(0,0,0,' + (1 - brightness) + ')';
    context.fill();

    const angle = hue / 360 * fullTurn + redAngle;
    context.beginPath();
    context.arc(x + Math.cos(angle) * saturation * radius, y + Math.sin(angle) * saturation * radius, 5, 0, fullTurn);
    context.strokeStyle = '#202323';
    context.lineWidth = 4;
    context.stroke();
    context.strokeStyle = '#fff';
    context.lineWidth = 2;
    context.stroke();
  }

  function updateControls() {
    const percent = Math.round(brightness * 100);
    value.value = String(percent);
    valueNumber.value = percent + '%';
    value.style.setProperty('--paint-value-end', toHex(1));
    section.style.setProperty('--paint-solid', shownHex);
    const degrees = Math.round(hue) % 360;
    wheel.setAttribute('aria-valuenow', degrees);
    wheel.setAttribute('aria-valuetext', '色相 ' + degrees + ' 度，饱和度 ' + Math.round(saturation * 100) + '%');
    draw();
  }

  function syncFromEditor() {
    // Reopening a project updates the swatch from state without sending an input event.
    const { color, transparent } = window.__paint.state;
    if (color === shownHex && transparent === shownTransparent) return;
    if (color !== shownHex) readHex(color);
    shownHex = color;
    shownTransparent = transparent;
    colorInput.value = color;
    hexInput.value = transparent ? '' : color.slice(1).toUpperCase();
    hexInput.placeholder = transparent ? '透明' : 'RRGGBB';
    updateControls();
  }

  function chooseColor() {
    const hex = toHex(brightness);
    if (hex !== shownHex || shownTransparent) {
      shownHex = hex;
      shownTransparent = false;
      colorInput.value = hex;
      colorInput.dispatchEvent(new Event('input', { bubbles: true }));
    }
    updateControls();
  }

  function pickAt(event) {
    const rect = wheel.getBoundingClientRect();
    const dx = event.clientX - rect.left - rect.width / 2;
    const dy = event.clientY - rect.top - rect.height / 2;
    const distance = Math.hypot(dx, dy);
    saturation = distance < 0.75 ? 0 : limit(distance / radiusFor(rect));
    if (saturation) hue = ((Math.atan2(dy, dx) - redAngle) / fullTurn * 360 + 360) % 360;
    chooseColor();
  }

  wheel.addEventListener('pointerdown', event => {
    if (pointerId !== null || event.button !== 0) return;
    const rect = wheel.getBoundingClientRect();
    const distance = Math.hypot(event.clientX - rect.left - rect.width / 2, event.clientY - rect.top - rect.height / 2);
    if (distance > radiusFor(rect) + 6) return;
    event.preventDefault();
    wheel.focus({ preventScroll: true });
    wheel.setPointerCapture(event.pointerId);
    pointerId = event.pointerId;
    pickAt(event);
  });
  wheel.addEventListener('pointermove', event => {
    if (pointerId === event.pointerId) pickAt(event);
  });
  wheel.addEventListener('pointerup', event => {
    if (pointerId !== event.pointerId) return;
    pickAt(event);
    wheel.releasePointerCapture(pointerId);
    pointerId = null;
  });
  function endDrag(event) {
    if (pointerId === event.pointerId) pointerId = null;
  }
  wheel.addEventListener('pointercancel', endDrag);
  wheel.addEventListener('lostpointercapture', endDrag);
  wheel.addEventListener('keydown', event => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const step = event.shiftKey ? 10 : 1;
    switch (event.key) {
      case 'ArrowLeft': hue = (hue - step + 360) % 360; break;
      case 'ArrowRight': hue = (hue + step) % 360; break;
      case 'ArrowUp': saturation = limit(saturation + step / 100); break;
      case 'ArrowDown': saturation = limit(saturation - step / 100); break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
    chooseColor();
  });
  value.addEventListener('input', () => {
    brightness = Number(value.value) / 100;
    chooseColor();
  });

  const changes = new MutationObserver(syncFromEditor);
  changes.observe(swatch, { attributes: true, attributeFilter: ['class', 'style'] });
  // A restored transparent swatch may have exactly the same style as its predecessor.
  changes.observe(document.getElementById('colorAlphaVal'), { childList: true });
  new ResizeObserver(draw).observe(wheel);
  window.addEventListener('resize', draw);
  syncFromEditor();
})();
