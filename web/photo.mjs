export async function imageCanvas(blob, max = Infinity) {
  let image;
  let objectURL;
  try {
    if (globalThis.createImageBitmap) {
      try { image = await createImageBitmap(blob); } catch { /* Try the browser image decoder. */ }
    }
    if (!image) {
      objectURL = URL.createObjectURL(blob);
      image = new Image();
      image.src = objectURL;
      await image.decode();
    }
    const scale = Math.min(1, max / Math.max(image.width, image.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: max !== Infinity });
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally {
    image?.close?.();
    if (objectURL) URL.revokeObjectURL(objectURL);
  }
}

const photoDate = new Intl.DateTimeFormat('pt-BR', {
  day: '2-digit', month: '2-digit', year: 'numeric',
  hour: '2-digit', minute: '2-digit', second: '2-digit',
});
const isValidDate = value => value instanceof Date && Number.isFinite(value.getTime());

async function photoStamp(file, captured) {
  if (captured) return photoDate.format(file.lastModified);
  try {
    const { parse } = await import('./vendor/exifr-7.1.3.mjs');
    const data = await parse(file, { pick: ['DateTimeOriginal', 'CreateDate'] });
    const date = [data?.DateTimeOriginal, data?.CreateDate].find(isValidDate);
    if (date) return photoDate.format(date);
  } catch { /* Some gallery exports discard the original photo date. */ }
  if (file.lastModified > 0) return 'Data do arquivo · ' + photoDate.format(file.lastModified);
  return 'Adicionada em · ' + photoDate.format(Date.now());
}

function stampCanvas(image, text) {
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  const font = Math.max(1, Math.round(canvas.width * .032));
  const inset = Math.max(1, Math.round(font * .48));
  const footer = font + 2 * inset;
  canvas.height = image.height + footer;
  const context = canvas.getContext('2d', { alpha: false });
  context.drawImage(image, 0, 0);
  context.fillStyle = '#202234';
  context.fillRect(0, image.height, canvas.width, footer);
  context.font = `600 ${font}px system-ui, sans-serif`;
  context.fillStyle = '#fff';
  context.textAlign = 'right';
  context.textBaseline = 'middle';
  context.fillText(text, canvas.width - inset, image.height + footer / 2, canvas.width - 2 * inset);
  return canvas;
}

export async function preparePhoto(file, { label = false, stamp = true, captured = false } = {}) {
  try {
    const [image, text] = await Promise.all([
      imageCanvas(file, label ? 3200 : Infinity),
      stamp ? photoStamp(file, captured) : null,
    ]);
    const canvas = text ? stampCanvas(image, text) : image;
    let output;
    for (const quality of label ? [.91, .83, .72] : [.87, .77, .64, .52, .42]) {
      output = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (output && output.size <= 1_000_000) break;
    }
    if (output) return output;
  } catch { /* The browser may not support decoding this image format. */ }
  throw new Error('Não foi possível preparar a foto. Tente uma imagem em JPEG.');
}
