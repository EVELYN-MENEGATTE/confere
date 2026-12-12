import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { readWords, evaluate, fields, shopeeNameCrop, amazonNameCrop } from './ocr-layout.mjs';
import {
  extractLabel, looksLikeBuyerName
} from './label.mjs';

const run = promisify(execFile);
const tessdata = fileURLToPath(new URL('./tessdata', import.meta.url));
const ocrOptions = { timeout: 22_000, env: { ...process.env, OMP_THREAD_LIMIT: '1' } };
async function readPage(image, layout) {
  const { stdout } = await run('tesseract', [image, 'stdout', '--tessdata-dir', tessdata, '-l', 'por',
    '--psm', String(layout), '-c', 'tessedit_create_tsv=1'], ocrOptions);
  return readWords(stdout);
}

async function recognize(image, layout, symbols) {
  return { ...evaluate(await readPage(image, layout), symbols), image };
}

async function amazonNameRight(image, crop, pageWidth) {
  const { right, top, bottom, lineHeight } = crop;
  const start = Math.max(0, right - 1);
  const width = Math.min(pageWidth - start, Math.round(lineHeight * .8));
  const sampleTop = Math.max(top, Math.round(bottom - lineHeight * 1.27));
  const sampleBottom = Math.max(sampleTop + 1, Math.round(bottom - lineHeight * .32));
  if (width < 4) return right;
  try {
    const { stdout: pixels } = await run('convert', ['-limit', 'thread', '1', image,
      '-crop', `${width}x${sampleBottom - sampleTop}+${start}+${sampleTop}`, '+repage',
      '-colorspace', 'Gray', '-threshold', '56%', '-scale', `${width}x1!`, '-depth', '8', 'gray:-'],
    { encoding: 'buffer', timeout: 5_000 });
    if (pixels.length !== width || pixels[0] > 239) return right;
    const gap = Math.max(3, Math.round(lineHeight * .16));
    for (let column = 1; column + gap < width; column += 1) {
      if (pixels.subarray(column, column + gap).every(value => value > 239)) {
        return start + column + 1;
      }
    }
  } catch {
    // The next OCR pass can use the unadjusted column boundary.
  }
  return right;
}

async function readCroppedName(image, geometry, path) {
  await run('convert', ['-limit', 'thread', '1', image, '-crop', geometry, '+repage',
    '-resize', '180%', '-background', 'white', '-bordercolor', 'white', '-border', '16', path], { timeout: 7_000 });
  return readPage(path, 7);
}

async function amazonBuyer(winner, candidates, temp) {
  const baseline = winner.result.buyer.replace(/\s+(?:BR|BRASIL|BRAZIL)$/i, '').trim();
  winner.result.buyer = looksLikeBuyerName(baseline) ? baseline : '';
  const sources = [winner, ...candidates.filter(candidate => candidate !== winner)];
  for (const [index, source] of sources.entries()) {
    if (!source.image) continue;
    const crop = amazonNameCrop(source.page);
    if (!crop) continue;
    try {
      const right = await amazonNameRight(source.image, crop, source.page.width);
      const geometry = `${right - crop.left}x${crop.bottom - crop.top}+${crop.left}+${crop.top}`;
      const { text, confidence } = await readCroppedName(source.image, geometry, temp + '-buyer-' + index + '.png');
      const name = text.replace(/\s+(?:BR|BRASIL|BRAZIL)$/i, '').trim();
      if (confidence < 74 || !looksLikeBuyerName(name) || !/\s/.test(name)) continue;
      const words = name.toLowerCase().split(/\s+/);
      const originalWord = baseline.toLowerCase().split(/\s+/)[words.length - 1] || '';
      const last = words.at(-1);
      const clippedLastWord = originalWord.length > last.length &&
        (originalWord.startsWith(last) || originalWord.length - last.length >= 2);
      if (clippedLastWord) continue;
      winner.result.buyer = name;
      return confidence < 85;
    } catch {
      // Try the recipient block from the other OCR layout.
    }
  }
  return true;
}

async function shopeeBuyer(winner, temp) {
  const { result, page, image } = winner;
  if (!image || !page.lines?.length ||
      !(/\bsh[o0]pee\b/i.test(page.text) || /^BR\d{12}[A-Z]$|^SPXBR\d{8,}$/i.test(result.tracking))) return false;
  const crop = shopeeNameCrop(page);
  if (!looksLikeBuyerName(result.buyer)) result.buyer = '';
  if (!crop) return true;
  const path = temp + '-buyer.png';
  let selected = crop.candidate;
  try {
    const { text, confidence } = await readCroppedName(image, crop.geometry, path);
    const atLeastAsComplete = !selected || text.split(/\s+/).length >= selected.text.split(/\s+/).length;
    if (atLeastAsComplete && confidence >= 77 && looksLikeBuyerName(text) &&
        (!selected || confidence >= selected.confidence - 6)) {
      selected = { text, confidence };
    }
  } catch {
    // The name can still come from its position in the full-label OCR.
  }
  if (selected && selected.confidence >= 69) result.buyer = selected.text;
  return !selected || selected.confidence < 85;
}

export async function transcribe(image, temp, symbols) {
  const qrValues = symbols.qr;
  const angle = [0, 270, 180, 90][symbols.orientation] || 0;
  let upright = image;
  if (angle) {
    const path = temp + '-upright.png';
    try {
      await run('convert', ['-limit', 'thread', '1', image, '-rotate', String(angle), path], { timeout: 7_000 });
      upright = path;
    } catch {
      // The OCR fallback can still try the original image.
    }
  }
  const prepared = temp + '-prepared.png';
  let cleaned = upright;
  try {
    await run('convert', ['-limit', 'thread', '1', '-limit', 'memory', '128MiB', upright,
      '-auto-level', '-background', 'white', '-deskew', '40%', '+repage', prepared], { timeout: 12_000 });
    cleaned = prepared;
  } catch {
    // Keep OCR available on installations without ImageMagick.
  }

  async function attempts(specs) {
    const outcomes = await Promise.allSettled(specs.map(([path, layout]) => recognize(path, layout, symbols)));
    return outcomes.filter(outcome => outcome.status === 'fulfilled').map(outcome => outcome.value);
  }

  const candidates = await attempts([[cleaned, 11], [upright, 6]]);
  const best = candidates.sort((left, right) => right.score - left.score)[0];
  if (!best && !qrValues.length && !symbols.barcodes.length) throw new Error('OCR indisponível.');
  if (best && !best.result.buyer && !best.result.address) {
    const rotated = await Promise.allSettled([90, 180, 270].map(async (angle) => {
      const path = temp + '-rotated-' + angle + '.png';
      await run('convert', ['-limit', 'thread', '1', cleaned, '-rotate', String(angle), path], { timeout: 7_000 });
      return recognize(path, 11, symbols);
    }));
    candidates.push(...rotated.filter(outcome => outcome.status === 'fulfilled').map(outcome => outcome.value));
  }
  const winner = candidates.sort((left, right) => right.score - left.score)[0] ||
    evaluate({ text: '', confidence: 0 }, symbols);
  const buyerUnclear = winner.result.platform === 'Amazon'
    ? await amazonBuyer(winner, candidates, temp)
    : await shopeeBuyer(winner, temp);
  return {
    ...winner.result,
    qrValues,
    review: {
      unclear: winner.confidence < 75,
      missing: fields.filter(field => !winner.result[field]),
      ...(buyerUnclear && winner.result.buyer ? { buyerUnclear: true } : {}),
    },
  };
}
