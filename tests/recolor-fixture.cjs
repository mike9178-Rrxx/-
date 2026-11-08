const name = 'recolor-fixture.png';

// Draw a repeatable colored image with shadows and highlights for recolor tests.
async function makeRecolorFixture(page) {
  const dataUrl = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 480;
    const ctx = canvas.getContext('2d');

    ctx.fillStyle = '#e2e2e2';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const blue = ctx.createLinearGradient(100, 0, 540, 0);
    blue.addColorStop(0, '#1041aa');
    blue.addColorStop(1, '#5c9bfa');
    ctx.fillStyle = blue;
    ctx.fillRect(100, 52, 440, 244);

    ctx.fillStyle = '#9c472f';
    ctx.fillRect(180, 330, 280, 90);

    return canvas.toDataURL('image/png');
  });

  return {
    name,
    mimeType: 'image/png',
    buffer: Buffer.from(dataUrl.split(',')[1], 'base64')
  };
}

module.exports = { makeRecolorFixture, name };
