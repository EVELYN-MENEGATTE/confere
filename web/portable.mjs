import { imageCanvas } from './photo.mjs';
import { evaluate, readWords, amazonNameCrop, shopeeNameCrop } from './ocr-layout.mjs';
import { buyerFromCloseup, carrierTrackingFromBarcodes, extractLabel, looksLikeBuyerName } from './label.mjs';

const scripts = new Map();
function loadScript(path) {
  if (!scripts.has(path)) {
    scripts.set(path, new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = '/assets/' + path;
      script.onload = resolve;
      script.onerror = () => { scripts.delete(path); script.remove(); reject(new Error('Recurso indisponível.')); };
      document.head.append(script);
    }));
  }
  return scripts.get(path);
}

let ocr;
function loadOCR() {
  ocr ??= loadScript('tesseract.js').then(() => Tesseract.createWorker('por', 1, {
    workerPath: location.origin + '/assets/tesseract-worker.js',
    corePath: location.origin + '/assets',
    langPath: location.origin + '/assets',
    workerBlobURL: false,
    gzip: false,
    cacheMethod: 'none',
    errorHandler: () => {},
  })).catch(error => { ocr = null; throw error; });
  return ocr;
}

let barcodeReady;
async function readBarcodes(canvas, maxNumberOfSymbols = 12, linearOnly = false) {
  barcodeReady ??= loadScript('zxing.js').then(() => ZXingWASM.prepareZXingModule({
    overrides: { locateFile: () => '/assets/zxing_reader.wasm' }, fireImmediately: true,
  })).catch(error => { barcodeReady = null; throw error; });
  await barcodeReady;
  const image = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
  return ZXingWASM.readBarcodes(image, {
    formats: linearOnly ? ['Code128', 'Code39', 'ITF'] : ['QRCode', 'Code128', 'Code39', 'DataMatrix', 'ITF', 'EAN-13', 'EAN-8', 'UPC-A'], maxNumberOfSymbols,
    ...(linearOnly ? { tryDownscale: false, minLineCount: 1 } : { tryDownscale: true }),
    tryHarder: true, tryRotate: true, tryInvert: true,
  });
}

export async function readCameraCodes(video, canvas) {
  if (!video.videoWidth || !video.videoHeight) return [];
  const scale = Math.min(1, 1440 / Math.max(video.videoWidth, video.videoHeight));
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  canvas.getContext('2d', { willReadFrequently: true }).drawImage(video, 0, 0, canvas.width, canvas.height);
  return (await readBarcodes(canvas, 6)).filter(code => code.text).map(({ text, format }) => ({ text, format }));
}

async function symbols(canvas, liveCodes) {
  try {
    const codes = await readBarcodes(canvas);
    const text = (group) => [...new Set(group.map(item => item.text))];
    const qr = codes.filter(item => item.format === 'QRCode');
    const linear = [...codes, ...liveCodes].filter(item => ['Code128', 'Code39', 'ITF'].includes(item.format));
    if (!carrierTrackingFromBarcodes(text(linear))) {
      linear.push(...await readBarcodes(canvas, 8, true).catch(() => []));
    }
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    for (const item of codes.filter(code => ['QRCode', 'DataMatrix'].includes(code.format))) {
      const points = Object.values(item.position);
      const left = Math.min(...points.map(point => point.x));
      const right = Math.max(...points.map(point => point.x));
      const top = Math.min(...points.map(point => point.y));
      const bottom = Math.max(...points.map(point => point.y));
      const pad = Math.max(3, Math.round(Math.min(right - left, bottom - top) * .045));
      ctx.fillRect(left - pad, top - pad, right - left + 2 * pad, bottom - top + 2 * pad);
    }
    return {
      qr: text([...qr, ...liveCodes.filter(item => item.format === 'QRCode')]),
      barcodes: text([...codes.filter(item => item.format !== 'QRCode'), ...linear]),
      tracking: carrierTrackingFromBarcodes(text(linear)),
      linearTracking: [...new Set(text(linear).filter(value => /^(?=.*\d)[0-9A-Z-]{8,32}$/i.test(value)))],
      angle: qr.length && qr.every(item => item.orientation === qr[0].orientation) ? -qr[0].orientation : 0,
    };
  } catch {
    return { qr: [], barcodes: [] };
  }
}

function paper(canvas) {
  const { width, height } = canvas;
  const ctx = canvas.getContext('2d');
  const data = ctx.getImageData(0, 0, width, height).data;
  const level = (x, y) => {
    const offset = 4 * (y * width + x);
    return (data[offset] + data[offset + 1] + data[offset + 2]) / 3;
  };
  let dark = 0;
  for (let index = 0; index < 24; index++) {
    const x = Math.round(index * (width - 1) / 23);
    const y = Math.round(index * (height - 1) / 23);
    dark += [level(x, 0), level(x, height - 1), level(0, y), level(width - 1, y)].filter(value => value < 110).length;
  }
  if (dark < 64) return canvas;
  const columns = [], rows = [];
  for (let x = 0; x < width; x += 2) {
    let light = 0;
    for (let y = 0; y < height; y += 4) if (level(x, y) > 190) light++;
    if (light * 4 >= height * .37) columns.push(x);
  }
  if (!columns.length) return canvas;
  const left = columns[0];
  const right = columns.at(-1);
  for (let y = 0; y < height; y += 2) {
    let light = 0;
    for (let x = left; x <= right; x += 4) if (level(x, y) > 190) light++;
    if (light * 4 >= (right - left) * .38) rows.push(y);
  }
  if (!rows.length) return canvas;
  const top = rows[0];
  const bottom = rows.at(-1);
  const w = right - left, h = bottom - top;
  if (w * h < width * height * .18 || w * h > width * height * .94 || Math.max(w, h) > Math.min(w, h) * 3.4) return canvas;
  const result = document.createElement('canvas');
  result.width = w + 20;
  result.height = h + 20;
  const output = result.getContext('2d', { alpha: false, willReadFrequently: true });
  output.fillStyle = '#fff';
  output.fillRect(0, 0, result.width, result.height);
  output.drawImage(canvas, left, top, w, h, 10, 10, w, h);
  return result;
}

function rotate(source, angle) {
  const canvas = document.createElement('canvas');
  const quarterTurn = Math.abs(angle) === 90;
  canvas.width = quarterTurn ? source.height : source.width;
  canvas.height = quarterTurn ? source.width : source.height;
  const ctx = canvas.getContext('2d', { alpha: false });
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate(angle * Math.PI / 180);
  ctx.drawImage(source, -source.width / 2, -source.height / 2);
  return canvas;
}

function nameRight(canvas, crop) {
  const { right, top, bottom, lineHeight } = crop;
  const from = Math.max(0, right - 1);
  const width = Math.min(canvas.width - from, Math.round(lineHeight * .8));
  const sampleTop = Math.max(top, Math.round(bottom - lineHeight * 1.27));
  const height = Math.max(1, Math.round(bottom - lineHeight * .32) - sampleTop);
  if (width < 4) return right;
  const { data } = canvas.getContext('2d').getImageData(from, sampleTop, width, height);
  const blank = Array.from({ length: width }, (_, x) => {
    let white = 0;
    for (let y = 0; y < height; y++) {
      const i = 4 * (y * width + x);
      if ((data[i] + data[i + 1] + data[i + 2]) / 3 > 143) white++;
    }
    return white / height > .937;
  });
  if (blank[0]) return right;
  const gap = Math.max(3, Math.round(lineHeight * .16));
  for (let x = 1; x + gap < width; x++) {
    if (blank.slice(x, x + gap).every(Boolean)) return from + x + 1;
  }
  return right;
}

function removeSenderCity(name, page) {
  const all = page.lines || [];
  const index = all.findIndex(line => line.text.startsWith(name));
  if (index < 0) return name;
  for (const line of all.slice(0, index)) {
    const city = line.text.match(/^([\p{L} ]+?)\s+[A-Z]{2}\s+\d{5}[- ]?\d{3}(?:\s|$)/u)?.[1];
    if (!city || !name.toUpperCase().endsWith(' ' + city.toUpperCase())) continue;
    const recipient = name.slice(0, -city.length).trim();
    if (looksLikeBuyerName(recipient) && /\s/.test(recipient)) return recipient;
  }
  return name;
}

async function readInvoice(worker, winner, codes) {
  const source = winner.canvas;
  const bottom = winner.page.lines.filter(line => line.top > source.height * .68 && /(?:\d[ .-]?){12}/.test(line.text));
  const candidates = [];
  for (const line of bottom.slice(0, 3)) {
    const top = Math.max(0, line.top - 4);
    const height = Math.min(source.height - top, line.bottom + 5 - top);
    const left = Math.max(0, line.left - 10);
    const width = Math.min(source.width - left, Math.ceil(Math.max(line.right - left, source.width * .68)));
    const { data } = source.getContext('2d').getImageData(left, top, width, height);
    let start = -1;
    for (let y = 0; y <= height; y++) {
      let ink = 0;
      if (y < height) {
        for (let x = 0; x < width; x++) {
          const offset = 4 * (y * width + x);
          if (data[offset] < 186) ink++;
        }
      }
      if (ink > width * .032) {
        if (start < 0) start = y;
      } else if (start >= 0) {
        if (y - start >= 4 && y - start <= Math.max(20, source.height * .036)) {
          candidates.push({ left, top: Math.max(0, top + start - 1), width, height: y - start + 2 });
        }
        start = -1;
      }
    }
    candidates.push({ left, top, width, height });
  }
  try {
    await worker.setParameters({ tessedit_pageseg_mode: '7', tessedit_char_whitelist: '0123456789' });
    for (const { left, top, width, height } of candidates.slice(0, 7)) {
      const crop = document.createElement('canvas');
      crop.width = Math.round(width * 4) + 24;
      crop.height = height * 4 + 24;
      const ctx = crop.getContext('2d', { alpha: false, willReadFrequently: true });
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, crop.width, crop.height);
      ctx.drawImage(source, left, top, width, height, 12, 12, width * 4, height * 4);
      const pixels = ctx.getImageData(0, 0, crop.width, crop.height);
      for (let i = 0; i < pixels.data.length; i += 4) {
        const value = pixels.data[i] < 174 ? 0 : 255;
        pixels.data[i] = pixels.data[i + 1] = pixels.data[i + 2] = value;
      }
      ctx.putImageData(pixels, 0, 0);
      const { data } = await worker.recognize(crop);
      const key = extractLabel(data.text, '', { qrValues: codes.qr, barcodes: codes.barcodes }).invoice_key;
      if (key) return key;
    }
  } finally {
    await worker.setParameters({ tessedit_char_whitelist: '' });
  }
  return '';
}

async function getName(worker, winner, scanned) {
  const { page, result, canvas } = winner;
  let crop = result.platform === 'Amazon' ? amazonNameCrop(page) : null;
  if (crop) crop.right = nameRight(canvas, crop);
  if (result.platform === 'Shopee') {
    const region = shopeeNameCrop(page);
    const geometry = region?.geometry;
    if (region?.candidate?.confidence >= 69 && !scanned.buyer) scanned.buyer = region.candidate.text;
    const match = geometry?.match(/^(\d+)x(\d+)\+(\d+)\+(\d+)$/);
    if (match) {
      const [, width, height, left, top] = match.map(Number);
      crop = { left, top, right: left + width, bottom: top + height };
    }
  }
  if (!crop) return;
  const { left, top, right, bottom } = crop;
  const width = right - left;
  const height = bottom - top;
  const patch = document.createElement('canvas');
  patch.width = width * 2 + 28;
  patch.height = height * 2 + 28;
  const ctx = patch.getContext('2d', { alpha: false });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, patch.width, patch.height);
  ctx.drawImage(canvas, left, top, width, height, 14, 14, width * 2, height * 2);
  const amazon = result.platform === 'Amazon';
  for (const mode of amazon ? ['7', '6'] : ['7']) {
    if (mode === '6') {
      ctx.filter = 'grayscale(1) contrast(1.55)';
      ctx.drawImage(canvas, left, top, width, height, 14, 14, width * 2, height * 2);
    }
    await worker.setParameters({ tessedit_pageseg_mode: mode });
    const { data } = await worker.recognize(patch);
    let name = data.text.replace(/\s+(?:BR|BRASIL|BRAZIL)\s*$/i, '').trim();
    if (amazon) name = removeSenderCity(name, page);
    if (data.confidence < 74 || !/\s/.test(name) || !looksLikeBuyerName(name)) continue;
    const old = result.buyer;
    const lastIndex = name.split(/\s+/).length - 1;
    const oldWord = old.split(/\s+/)[lastIndex]?.toLowerCase() || '';
    const newWord = name.split(/\s+/).at(-1).toLowerCase();
    const clipped = oldWord.length > newWord.length && (oldWord.startsWith(newWord) || oldWord.length - newWord.length >= 2);
    if (amazon ? !clipped : !old || (name.length >= old.length - 2 && name.length <= old.length + 7)) {
      scanned.buyer = name;
      scanned.review.buyerUnclear = false;
      return true;
    }
  }
}

const labelPhotos = new WeakMap();
async function prepareLabelPhoto(blob, liveCodes, max) {
  const canvas = paper(await imageCanvas(blob, max));
  return { canvas, codes: await symbols(canvas, liveCodes) };
}

function labelPhoto(blob, liveCodes) {
  if (!labelPhotos.has(blob)) labelPhotos.set(blob, prepareLabelPhoto(blob, liveCodes, 2600));
  return labelPhotos.get(blob);
}

const barcodeTracking = codes => codes.tracking || (codes.linearTracking?.length === 1 ? codes.linearTracking[0] : '');

export async function readLabelBarcode(blob, liveCodes = []) {
  const { codes } = await labelPhoto(blob, liveCodes);
  const tracking = barcodeTracking(codes);
  return tracking ? { tracking, platform: extractLabel('', tracking).platform } : {};
}

async function recognize(blob, liveCodes, { detailed, stillReviewing = () => true }) {
  if (detailed && !stillReviewing()) return {};
  const [worker, { canvas, codes }] = await Promise.all([
    loadOCR().catch(() => null),
    detailed ? prepareLabelPhoto(blob, liveCodes, 3200) : labelPhoto(blob, liveCodes),
  ]);
  const tracking = barcodeTracking(codes);
  const prioritizeBarcode = result => tracking ? { ...result, tracking } : result;
  if (!worker) return prioritizeBarcode(evaluate(readWords(''), codes).result);
  const read = async (source, mode) => {
    if (detailed && !stillReviewing()) throw new Error('Leitura cancelada.');
    await worker.setParameters({ tessedit_pageseg_mode: mode });
    const { data } = await worker.recognize(source, {}, { tsv: true });
    return { ...evaluate(readWords(data.tsv || ''), codes), canvas: source };
  };
  try {
    const upright = codes.angle ? rotate(canvas, codes.angle) : canvas;
    const candidates = [];
    if (detailed) {
      const contrast = document.createElement('canvas');
      contrast.width = upright.width;
      contrast.height = upright.height;
      const context = contrast.getContext('2d', { alpha: false });
      context.filter = 'grayscale(1) contrast(1.45)';
      context.drawImage(upright, 0, 0);
      candidates.push(await read(contrast, '11'), await read(contrast, '6'), await read(upright, '3'));
    } else candidates.push(await read(upright, '11'), await read(upright, '6'));
    if (!candidates.some(item => item.result.buyer)) {
      const turns = canvas.width > canvas.height ? [-90, 90, 180, 0] : [180, 90, -90, 0];
      for (const angle of turns.filter(turn => turn !== (codes.angle || 0))) {
        const item = await read(angle ? rotate(canvas, angle) : canvas, '11');
        candidates.push(item);
        if (item.result.buyer && item.result.tracking && item.confidence >= 65) {
          candidates.push(await read(item.canvas, '6'));
          break;
        }
      }
    }
    const [winner] = candidates.sort((a, b) => b.score - a.score);
    const result = winner.result;
    let buyer = result.buyer.replace(/\s+(?:BR|BRASIL|BRAZIL)$/i, '').trim();
    if (result.platform === 'Amazon') buyer = removeSenderCity(buyer, winner.page);
    const scanned = {
      ...result,
      buyer,
      review: { buyerUnclear: Boolean(result.buyer) && winner.confidence < 73 },
    };
    for (const field of ['invoice_key', 'order_ref', 'postal_code', 'printed_at']) {
      if (!scanned[field]) scanned[field] = candidates.find(item => item.result[field] &&
        (!item.result.platform || item.result.platform === result.platform))?.result[field] || '';
    }
    for (const candidate of candidates) {
      const refined = await getName(worker, candidate, scanned).catch(() => false);
      if (refined || (scanned.platform !== 'Amazon' && scanned.buyer && !scanned.review.buyerUnclear)) break;
    }
    if (scanned.platform && !scanned.invoice_key) scanned.invoice_key = await readInvoice(worker, winner, codes).catch(() => '');
    return prioritizeBarcode(scanned);
  } catch {
    return prioritizeBarcode(evaluate(readWords(''), codes).result);
  }
}

let scanQueue = Promise.resolve();
function queueScan(read) {
  const next = scanQueue.then(read);
  scanQueue = next.catch(() => {});
  return next;
}

export function scanLabel(file, liveCodes = [], options = {}) {
  return queueScan(() => recognize(file, liveCodes, options));
}

export function scanBuyerName(file) {
  return queueScan(async () => {
    const [worker, canvas] = await Promise.all([loadOCR(), imageCanvas(file, 2000)]);
    for (const mode of ['7', '6']) {
      await worker.setParameters({ tessedit_pageseg_mode: mode });
      const { data } = await worker.recognize(canvas);
      const buyer = buyerFromCloseup(data.text);
      if (buyer && data.confidence >= 65) return buyer;
    }
    return '';
  });
}

export async function prepareVideo(file) {
  const sourceType = file.type.split(';')[0].toLowerCase();
  const mime = ['video/mp4', 'video/webm', 'video/quicktime'].includes(sourceType) ? sourceType
    : /\.mov$/i.test(file.name) ? 'video/quicktime'
      : /\.(mp4|m4v)$/i.test(file.name) ? 'video/mp4' : /\.webm$/i.test(file.name) ? 'video/webm' : '';
  const fallback = mime ? file.slice(0, file.size, mime) : null;
  if (!globalThis.VideoEncoder && fallback) return fallback;
  let input;
  try {
    const { Input, BlobSource, ALL_FORMATS, Output, Mp4OutputFormat, BufferTarget, Conversion } = await import('/assets/mediabunny.mjs');
    input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error();
    const scale = Math.min(1, 1920 / Math.max(track.displayWidth, track.displayHeight));
    const duration = await input.computeDuration();
    if (fallback && scale === 1 && Number.isFinite(duration) && duration > 0 && file.size * 8 / duration <= 1_950_000) return fallback;
    const target = new BufferTarget();
    const output = new Output({ format: new Mp4OutputFormat(), target });
    const conversion = await Conversion.init({
      input, output,
      video: { codec: 'avc', width: Math.max(2, Math.floor(track.displayWidth * scale / 2) * 2), bitrate: 1_700_000 },
      audio: { codec: 'aac', bitrate: 80_000 },
    });
    if (!conversion.isValid || conversion.discardedTracks.length) throw new Error();
    await conversion.execute();
    if (!fallback || (target.buffer && target.buffer.byteLength < file.size)) return new Blob([target.buffer], { type: 'video/mp4' });
  } catch {
    if (!fallback) throw new Error('Este vídeo não pôde ser convertido. Selecione um MP4, MOV ou WebM.');
  } finally {
    input?.dispose();
  }
  return fallback;
}

const time = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' });

export async function downloadPDF(order) {
  await loadScript('pdf-lib.js');
  const { PDFDocument, StandardFonts, rgb } = PDFLib;
  const doc = await PDFDocument.create();
  const [width, height] = [595.28, 841.89];
  const page = doc.addPage([width, height]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(.12, .14, .24);
  const shade = rgb(.34, .36, .45);
  const left = 34;
  function draw(value, x, y, size, maxWidth, face = font, color = ink) {
    let text = String(value || '—').normalize('NFC').replace(/[^\x20-\x7E\xA0-\xFF–—]/g, ' ');
    if (face.widthOfTextAtSize(text, size) > maxWidth) {
      while (text.length && face.widthOfTextAtSize(text + '…', size) > maxWidth) text = text.slice(0, -1);
      text += '…';
    }
    page.drawText(text, { x, y, size, font: face, color });
  }
  const reference = order.order_ref || '#' + String(order.number).padStart(4, '0');
  draw('Conferência de pedido ' + reference, left, height - 50, 22, width - left * 2, bold);
  draw('Registro em ' + time.format(order.created_at) + '  |  Exportação em ' + time.format(Date.now()),
    left, height - 70, 9, width - left * 2, font, shade);
  const information = [
    ['Destinatário', order.buyer], ['Plataforma', order.platform], ['Número do pedido', reference],
    ['Rastreio', order.tracking], ['CEP', order.postal_code],
    ['Chave de acesso da NF-e', order.invoice_key],
  ];
  let y = height - 104;
  for (const [label, value] of information) {
    draw(label, left, y, 10, 145, bold);
    draw(value, left + 150, y, 10, width - 2 * left - 150);
    y -= 18;
  }
  const base = '/api/orders/' + order.id;
  const photos = [
    ...(order.label_photo ? [{ url: base + '/label', name: 'Etiqueta' }] : []),
    ...order.media.filter(item => item.type === 'photo').map(item => ({ url: base + '/media/' + item.id, name: item.name })),
  ];
  if (photos.length) {
    draw('Fotos da conferência', left, y - 2, 12, width - 2 * left, bold);
    const availableWidth = width - left * 2;
    const availableHeight = y - 52;
    const columns = Math.ceil(Math.sqrt(photos.length * availableWidth / availableHeight));
    const rows = Math.ceil(photos.length / columns);
    const boxWidth = availableWidth / columns;
    const boxHeight = availableHeight / rows;
    for (const [index, photo] of photos.entries()) {
      const response = await fetch(photo.url, { cache: 'no-store' });
      if (!response.ok) throw new Error('Não foi possível carregar uma das fotos do pedido.');
      const canvas = await imageCanvas(await response.blob(), Math.ceil(Math.max(boxWidth, boxHeight) * 3));
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', .88));
      if (!blob) throw new Error('Não foi possível incluir uma das fotos no PDF.');
      const image = await doc.embedJpg(await blob.arrayBuffer());
      const x = left + (index % columns) * boxWidth;
      const top = y - 14 - Math.floor(index / columns) * boxHeight;
      const dimensions = image.scaleToFit(Math.max(1, boxWidth - 6), Math.max(1, boxHeight - 14));
      page.drawImage(image, { x: x + (boxWidth - dimensions.width) / 2, y: top - dimensions.height, ...dimensions });
      if (boxHeight >= 22 && boxWidth >= 40) draw(photo.name, x + 3, top - boxHeight + 3, 7, boxWidth - 6, font, shade);
    }
  }
  const url = URL.createObjectURL(new Blob([await doc.save()], { type: 'application/pdf' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'confere-' + reference.replace(/[^a-z\d-]/gi, '') + '.pdf';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
