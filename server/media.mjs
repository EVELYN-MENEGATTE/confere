import { execFile as runFile } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { transcribe } from './ocr.mjs';
import { buyerFromCloseup } from './label.mjs';

const run = promisify(runFile);
const qrReader = fileURLToPath(new URL('./read-qr.py', import.meta.url));
const ffmpeg = (args, timeout = 900_000) => run('ffmpeg', [
  '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
  '-threads', '2', '-filter_threads', '2', ...args
], { timeout });
const localInput = (path) => ['-protocol_whitelist', 'file', '-i', path];
async function hasDarkBorder(image) {
  const bytes = await readFile(image);
  const dimensionsEnd = bytes.indexOf(10, 3);
  const [width, height] = bytes.toString('ascii', 3, dimensionsEnd).split(' ').map(Number);
  const start = bytes.indexOf(10, dimensionsEnd + 1) + 1;
  if (width * height !== bytes.length - start) return false;
  const dark = [...Array(24).keys()].reduce((hits, index) => {
    const x = Math.round(index * (width - 1) / 23);
    const y = Math.round(index * (height - 1) / 23);
    const samples = [x, (height - 1) * width + x, y * width, y * width + width - 1];
    return hits + samples.filter(offset => bytes[start + offset] < 110).length;
  }, 0);
  return dark >= 66;
}

async function findPaper(image, temp) {
  try {
    if (!await hasDarkBorder(image)) return image;
    const { stdout } = await run('convert', ['-limit', 'thread', '1', '-limit', 'memory', '192MiB',
      image, '-format', '%w %h\n', '-write', 'info:', '-threshold', '74%', '-morphology', 'Close', 'Rectangle:5x5',
      '-define', 'connected-components:verbose=true', '-define', 'connected-components:area-threshold=2000',
      '-connected-components', '8', 'null:'], { timeout: 10_000 });
    const [width, height] = stdout.split('\n', 1)[0].trim().split(/\s+/).map(Number);
    if (!width || !height) return image;
    const area = width * height;
    for (const line of stdout.split('\n').slice(1)) {
      const entry = line.match(/^\s*\d+:\s+((\d+)x(\d+)\+\d+\+\d+)\s+\S+\s+(\d+)\s+(?:gray\((?:255|65535|100%)\)|#(?:ff){3,4})\s*$/i);
      if (!entry) continue;
      const [, crop, paperWidth, paperHeight, white] = entry;
      const size = Number(paperWidth) * Number(paperHeight);
      if (size < .18 * area || size > .9 * area || Number(white) < .69 * size ||
          Math.max(paperWidth, paperHeight) / Math.min(paperWidth, paperHeight) > 3.4) continue;
      const clipped = temp + '-paper.pgm';
      await run('convert', ['-limit', 'thread', '1', image, '-crop', crop, '+repage',
        '-resize', '1800x1800<', '-colorspace', 'Gray', '-depth', '8', clipped], { timeout: 8_000 });
      return clipped;
    }
  } catch {
    // A flat photo can still be read if the paper outline is uncertain.
  }
  return image;
}

export async function scanLabel(input, temp) {
  const decoded = temp + '.pgm';
  await ffmpeg([...localInput(input), '-map', '0:v:0', '-an', '-frames:v', '1',
    '-vf', "scale='min(4000,iw)':'min(4000,ih)':force_original_aspect_ratio=decrease,format=gray",
    '-update', '1', decoded], 50_000);
  const paper = await findPaper(decoded, temp);
  const masked = temp + '-text.pgm';
  const codes = await run('python3', [qrReader, paper, masked], { timeout: 25_000 }).catch(() => null);
  const symbols = codes ? JSON.parse(codes.stdout) : { qr: [], barcodes: [] };
  return transcribe(codes ? masked : paper, temp, symbols);
}

export async function scanBuyerName(input) {
  const tessdata = fileURLToPath(new URL('./tessdata', import.meta.url));
  for (const mode of ['7', '6']) {
    const { stdout } = await run('tesseract', [input, 'stdout', '--tessdata-dir', tessdata, '-l', 'por', '--psm', mode], { timeout: 12_000 });
    const buyer = buyerFromCloseup(stdout);
    if (buyer) return buyer;
  }
  return '';
}

export async function compressPhoto(input, output) {
  const common = [...localInput(input), '-map', '0:v:0', '-an', '-frames:v', '1', '-map_metadata', '-1', '-update', '1'];
  for (const quality of [3, 6, 9, 12]) {
    await ffmpeg([...common, '-q:v', String(quality), output], 60_000);
    if ((await stat(output)).size <= 1_000_000) break;
  }
}

export async function compressVideo(input, output) {
  const { stdout } = await run('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file',
    '-select_streams', 'v:0', '-show_entries', 'stream=width,height:format=duration', '-of', 'json', input], { timeout: 25_000 });
  const video = JSON.parse(stdout);
  if (!video.streams?.[0]?.width) {
    throw new Error('Arquivo sem vídeo.');
  }
  await ffmpeg([...localInput(input), '-map', '0:v:0', '-map', '0:a:0?', '-map_metadata', '-1',
    '-vf', "scale='min(iw,1920)':'min(ih,1920)':force_original_aspect_ratio=decrease:force_divisible_by=2",
    '-c:v', 'libx264', '-threads', '2', '-preset', 'fast', '-crf', '25', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '80k', '-movflags', '+faststart', output]);
  if ((await stat(output)).size < 1024) throw new Error('O vídeo está vazio.');
}
