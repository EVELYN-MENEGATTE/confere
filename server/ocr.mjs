import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import {
  extractLabel, isAmazonOrderLine, isAmazonRecipientHeader, labelPostalCode, labelSection, looksLikeBuyerName
} from './label.mjs';

const run = promisify(execFile);
const tessdata = fileURLToPath(new URL('./tessdata', import.meta.url));
const ocrOptions = { timeout: 22_000, env: { ...process.env, OMP_THREAD_LIMIT: '1' } };
const fields = ['buyer', 'address', 'invoice', 'tracking'];

function orderLines(lines, pageWidth) {
  const sender = lines.find(line => labelSection(line.text) === 'sender');
  const recipient = lines.find(line => labelSection(line.text) === 'recipient');
  if (!sender || !recipient || Math.abs(sender.left - recipient.left) < pageWidth * .24 ||
      Math.abs(sender.top - recipient.top) > Math.max(sender.height, recipient.height) * 2.5) return lines;

  const leftEdge = Math.min(sender.left, recipient.left);
  const columnWidth = Math.abs(sender.left - recipient.left);
  const divider = leftEdge + columnWidth * .75;
  const header = Math.min(sender.top, recipient.top);
  const before = lines.filter(line => line.top < header - 4);
  const body = lines.filter(line => line.top >= header - 4);
  const left = body.filter(line => line.left < divider).sort((a, b) => a.top - b.top);
  const right = body.filter(line => line.left >= divider).sort((a, b) => a.top - b.top);
  return [...before, ...left, ...right];
}

function readWords(tsv) {
  const rows = tsv.split(/\r?\n/).slice(1).map(row => row.split('\t'));
  const page = rows.find(cols => cols[0] === '1');
  const pageWidth = Number(page?.[8]) || 1000;
  const pageHeight = Number(page?.[9]) || 1000;
  const entries = new Map();
  for (const cols of rows) {
    const text = cols.slice(11).join('\t').trim();
    const score = Number(cols[10]);
    if (cols[0] !== '5' || !text || score < 0) continue;
    const line = cols.slice(1, 5).join('.');
    const [left, top, width, height] = cols.slice(6, 10).map(Number);
    const words = entries.get(line) || [];
    words.push({ text, score, left, top, width, height });
    entries.set(line, words);
  }
  const lines = [];
  for (const words of entries.values()) {
    let group = [];
    for (const word of words) {
      const previous = group.at(-1);
      const minGap = Math.min(pageWidth * .075, 4 * Math.max(word.height, previous?.height || 0));
      if (previous && word.left - previous.left - previous.width > minGap) {
        lines.push(group);
        group = [];
      }
      group.push(word);
    }
    if (group.length) lines.push(group);
  }

  let characters = 0;
  let confidence = 0;
  const usable = lines.flatMap(words => {
    const text = words.map(word => word.text).join(' ');
    const size = words.reduce((sum, word) => sum + word.text.length, 0);
    const score = words.reduce((sum, word) => sum + word.score * word.text.length, 0);
    if (!/[\p{L}\d]{2}/u.test(text) || (size < 5 && score / size < 73)) return [];
    characters += size;
    confidence += score;
    const top = Math.min(...words.map(word => word.top));
    const bottom = Math.max(...words.map(word => word.top + word.height));
    return [{
      text, left: Math.min(...words.map(word => word.left)), top,
      right: Math.max(...words.map(word => word.left + word.width)),
      bottom, height: bottom - top, confidence: score / size, words,
    }];
  });
  const ordered = orderLines(usable, pageWidth);
  return {
    text: ordered.map(line => line.text).join('\n'),
    lines: ordered, width: pageWidth, height: pageHeight,
    confidence: characters ? confidence / characters : 0,
  };
}

function amazonRecipientBlock(page) {
  const lines = page.lines || [];
  const header = lines.find(line => isAmazonRecipientHeader(line.text));
  const order = lines.find(line => isAmazonOrderLine(line.text));
  if (!header && !order) return null;
  const anchor = order || header;
  const top = header ? header.top + header.height / 2 : order.top - page.height * .17;
  const bottom = order?.top ?? header.top + page.height * .16;
  const columnEnd = anchor.left + page.width * .337;
  const recipient = lines.filter(line => Math.abs(line.left - anchor.left) < page.width * .065)
    .flatMap(line => {
      const words = line.words.filter(word => word.left < columnEnd);
      const first = words.find(word => /[\p{L}\d]{2}/u.test(word.text));
      if (!first || first.top < top || first.top >= bottom) return [];
      // Right-column ink can enlarge the OCR line box without moving the left column's text.
      return [{
        ...line,
        text: words.map(word => word.text).join(' '),
        top: first.top, height: first.height, left: first.left,
        right: Math.max(...words.map(word => word.left + word.width)),
      }];
    }).sort((a, b) => a.top - b.top);
  const street = recipient.findIndex(line => /^(?:r\.?|rua|av\.?|avenida|alameda|travessa)\s+/i.test(line.text));
  return { header, anchor, recipient, street };
}

function amazonDelivery(page, result) {
  const block = amazonRecipientBlock(page);
  if (!block) return;
  const { recipient, street } = block;
  const postal = recipient.find(line => /^(?:r\s*)?\d{5}[- ]?\d{3}$/i.test(line.text));
  result.postal_code = (postal && labelPostalCode(postal.text)) ||
    recipient.map(line => labelPostalCode(line.text)).find(Boolean) || '';
  if (street >= 0) {
    const address = recipient.slice(street);
    const city = address.findIndex(line => labelPostalCode(line.text));
    result.address = address.slice(0, city < 0 ? 3 : city + 1).map(line => line.text).join('\n');
  }
  const nameArea = street < 0 ? recipient.slice(0, 1) : recipient.slice(0, street);
  const name = nameArea.find(line => looksLikeBuyerName(line.text) && /\s/.test(line.text));
  if (name) result.buyer = name.text;
}

function evaluate(page, { qr: qrValues, barcodes }) {
  const { text, confidence } = page;
  const trustedQR = qrValues.filter(code => extractLabel('', '', { barcodes: [code] }).tracking);
  const result = extractLabel(text, '', { qrValues, barcodes: [...barcodes, ...trustedQR] });
  if (result.platform === 'Amazon') amazonDelivery(page, result);
  const matchingQR = qrValues.find(code => result.tracking && extractLabel('', code).tracking === result.tracking);
  result.qr = matchingQR || (qrValues.length === 1 ? qrValues[0] : '');
  if (!result.tracking && result.qr) result.tracking = extractLabel('', result.qr).tracking;
  const recognized = fields.filter(field => result[field]).length;
  const extra = ['invoice_key', 'printed_at', 'order_ref', 'postal_code', 'platform'].filter(field => result[field]).length;
  const words = text.split(/\s+/).filter(word => /[\p{L}\d]{2}/u.test(word)).length;
  return {
    result,
    page,
    confidence,
    score: confidence + 13 * recognized + 3 * extra + Math.min(words, 40) / 4 + (result.address.includes('\n') ? 4 : 0),
  };
}

async function readPage(image, layout) {
  const { stdout } = await run('tesseract', [image, 'stdout', '--tessdata-dir', tessdata, '-l', 'por',
    '--psm', String(layout), '-c', 'tessedit_create_tsv=1'], ocrOptions);
  return readWords(stdout);
}

async function recognize(image, layout, symbols) {
  return { ...evaluate(await readPage(image, layout), symbols), image };
}

function shopeeNameCrop({ lines, width, height }) {
  const header = lines?.find(line => /destinat[aá]rio/i.test(line.text) && labelSection(line.text) === 'recipient');
  if (!header) return null;
  const margin = Math.max(6, Math.round(header.height * .35));
  const below = lines.filter(line =>
    line.top >= header.bottom - margin / 2 &&
    line.top <= header.bottom + Math.max(header.height * 3.5, height * .035) &&
    Math.abs(line.left - header.left) <= Math.max(header.height * 1.5, width * .045)
  ).sort((left, right) => left.top - right.top);
  const first = below[0];
  const candidate = first && looksLikeBuyerName(first.text) ? first : null;
  const left = Math.max(0, Math.min(header.left, candidate?.left ?? header.left) - margin);
  const top = Math.max(header.bottom, (candidate?.top ?? header.bottom) - margin);
  const next = candidate ? below[1] : first;
  const bottom = Math.min(next?.top ?? height, (candidate?.bottom ?? top + 2.5 * header.height) + margin);
  const right = Math.min(width, Math.max(left + Math.round(width * .59), (candidate?.right ?? left) + margin));
  if (bottom - top < 8 || right - left < 70) return null;
  return { geometry: `${right - left}x${bottom - top}+${left}+${top}`, candidate };
}

function amazonNameCrop(page) {
  const block = amazonRecipientBlock(page);
  if (!block) return null;
  const { header, anchor, recipient, street } = block;
  const address = recipient[street];
  if (!address && !header) return null;
  const lineHeight = address?.height || header.height;
  const beforeStreet = street < 0 ? [] : recipient.slice(0, street);
  const candidate = beforeStreet.at(-1);
  const left = Math.round(Math.max(0, (address?.left ?? anchor.left) - lineHeight * .38));
  const top = Math.round(address
    ? Math.max(0, address.top - Math.max(lineHeight * 1.7, page.height * .026),
      candidate ? candidate.top - candidate.height * .28 : 0)
    : header.top + header.height * .76);
  const bottom = Math.round(Math.min(page.height,
    address ? address.top - 1 : top + lineHeight * 2.25));

  // The sender begins in the adjacent column, sometimes on the same baseline.
  const sender = page.lines.filter(line => line.top >= top - page.height * .13 && line.top <= bottom &&
    line.left > left + page.width * .24 && line.left < left + page.width * .51);
  const right = Math.round(Math.min(page.width, ...sender.map(line => line.left - 2),
    Math.max(left + page.width * .338, (candidate?.right ?? left) + 5)));
  if (right - left < 70 || bottom - top < 8) return null;
  return { left, top, right, bottom, lineHeight };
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
