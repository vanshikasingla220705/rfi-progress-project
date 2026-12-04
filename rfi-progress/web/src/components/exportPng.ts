import { STRIP_LABEL } from '../format';
import { toLabel } from '../chainage';
import { StripData } from './StripView';

const FILL: Record<string, string> = {
  APPROVED: '#2f7d4f',
  AT_RISK: '#d98a00',
  UNDER_INSPECTION: '#2f63c7',
  REJECTED: '#c2402f',
  NOT_STARTED: '#dadfd8',
};

/** Draw the strip view as an SVG and download it as a PNG (stretch goal). */
export async function exportStripPng(data: StripData, view: { from: number; to: number }, title: string) {
  const W = 1600;
  const left = 90;
  const right = 30;
  const rowH = 34;
  const top = 70;
  const trackW = W - left - right;
  const layers = [...data.layers].reverse();
  const H = top + layers.length * (rowH + 4) + 110;
  const x = (p: number) => left + ((Math.min(Math.max(p, view.from), view.to) - view.from) / (view.to - view.from)) * trackW;
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  let svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" font-family="Public Sans, Arial, sans-serif">`;
  svg += `<rect width="${W}" height="${H}" fill="#ffffff"/>`;
  svg += `<text x="${left}" y="34" font-size="22" font-weight="700" fill="#1f262b">${esc(title)}</text>`;
  layers.forEach((l, i) => {
    const y = top + i * (rowH + 4);
    svg += `<text x="${left - 12}" y="${y + 22}" font-size="15" font-weight="700" text-anchor="end" fill="#1f262b">${l.code}</text>`;
    svg += `<rect x="${left}" y="${y}" width="${trackW}" height="${rowH}" fill="${FILL.NOT_STARTED}"/>`;
    for (const s of l.segments) {
      if (s.to <= view.from || s.from >= view.to || s.status === 'NOT_STARTED') continue;
      svg += `<rect x="${x(s.from)}" y="${y}" width="${Math.max(1, x(s.to) - x(s.from))}" height="${rowH}" fill="${FILL[s.status]}"/>`;
    }
  });
  const ry = top + layers.length * (rowH + 4) + 6;
  svg += `<line x1="${left}" x2="${left + trackW}" y1="${ry}" y2="${ry}" stroke="#1f262b" stroke-width="2"/>`;
  const step = Math.max(100, Math.round((view.to - view.from) / 10 / 100) * 100);
  for (let p = Math.ceil(view.from / step) * step; p <= view.to; p += step) {
    svg += `<line x1="${x(p)}" x2="${x(p)}" y1="${ry}" y2="${ry + 8}" stroke="#1f262b"/>`;
    svg += `<text x="${x(p)}" y="${ry + 24}" font-size="13" text-anchor="middle" fill="#4a545b">${toLabel(p, data.package.segments)}</text>`;
  }
  let lx = left;
  for (const k of Object.keys(FILL)) {
    svg += `<rect x="${lx}" y="${ry + 48}" width="16" height="16" fill="${FILL[k]}"/>`;
    svg += `<text x="${lx + 22}" y="${ry + 61}" font-size="14" fill="#1f262b">${STRIP_LABEL[k]}</text>`;
    lx += 210;
  }
  svg += `</svg>`;

  const img = new Image();
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = reject;
    img.src = url;
  });
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  canvas.getContext('2d')!.drawImage(img, 0, 0);
  URL.revokeObjectURL(url);
  const a = document.createElement('a');
  a.download = `${title.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.png`;
  a.href = canvas.toDataURL('image/png');
  a.click();
}
