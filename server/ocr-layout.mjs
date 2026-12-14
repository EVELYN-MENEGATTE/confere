import {
  extractLabel, isAmazonOrderLine, isAmazonRecipientHeader, labelPostalCode, labelSection, looksLikeBuyerName
} from './label.mjs';

export const fields = ['buyer', 'address', 'invoice', 'tracking'];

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

export function readWords(tsv) {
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

export function amazonRecipientBlock(page) {
  const lines = page.lines || [];
  const order = lines.find(line => isAmazonOrderLine(line.text));
  const routing = lines.find(line => /^r\s+\d{5}[- ]?\d{3}$/i.test(line.text));
  const bottomLine = order || routing;
  const header = lines.find(line => isAmazonRecipientHeader(line.text) &&
    (!bottomLine || (line.top < bottomLine.top && bottomLine.top - line.top < page.height * .26)));
  const anchor = order || header || routing;
  if (!anchor) return null;
  const top = header ? header.top + header.height / 2 : anchor.top - page.height * .22;
  const bottom = order?.top ?? routing?.bottom ?? header.top + page.height * .19;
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
  const name = nameArea.findLast(line => looksLikeBuyerName(line.text) && /\s/.test(line.text));
  result.buyer = name?.text || '';
}

export function evaluate(page, { qr: qrValues, barcodes }) {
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

export function shopeeNameCrop({ lines, width, height }) {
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

export function amazonNameCrop(page) {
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
