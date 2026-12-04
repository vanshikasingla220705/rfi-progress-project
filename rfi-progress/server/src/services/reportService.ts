/** Weekly progress report per package as a PDF (stretch goal). */
import PDFDocument from 'pdfkit';
import { clock } from '../clock';
import { query, reader } from '../db';
import { rangeLabel } from '../domain/chainage';
import { formatIst } from '../domain/rules';
import { Actor, loadPackage } from './context';
import { getStrip, getStuck, plannedVsActual } from './progressService';

const COLORS: Record<string, string> = {
  APPROVED: '#2f8f5b',
  AT_RISK: '#e08a1e',
  UNDER_INSPECTION: '#3b6fd8',
  REJECTED: '#c8463d',
  NOT_STARTED: '#e6e8ec',
};

export async function weeklyReportPdf(actor: Actor, packageId: number): Promise<Buffer> {
  const now = clock.now();
  const weekAgo = new Date(now.getTime() - 7 * 86400_000);
  const pkg = await loadPackage(reader, packageId);
  const [strip, pva, stuck] = await Promise.all([
    getStrip(actor, packageId),
    plannedVsActual(actor, packageId),
    getStuck(actor, packageId),
  ]);
  const approvals = await query(
    `SELECT r.rfi_number, l.code, s.from_m, s.to_m, s.approved_at
       FROM approved_stretch s JOIN rfi r ON r.id = s.rfi_id JOIN layer l ON l.id = s.layer_id
      WHERE s.package_id = $1 AND s.approved_at > $2 AND s.split_from_id IS NULL
      ORDER BY s.approved_at`,
    [packageId, weekAgo],
  );

  const doc = new PDFDocument({ size: 'A4', margin: 40, info: { Title: `${pkg.code} weekly progress` } });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));

  doc.fontSize(18).fillColor('#111').text(`${pkg.code} - ${pkg.name}`);
  doc.fontSize(10).fillColor('#555').text(`Weekly progress report, ${formatIst(weekAgo)} to ${formatIst(now)} IST`);
  doc.text(`Progress is worked out only from approved RFIs. Package length ${(pkg.lengthM / 1000).toFixed(3)} km.`);
  doc.moveDown();

  // Layer table
  doc.fontSize(12).fillColor('#111').text('Progress by layer');
  doc.moveDown(0.3);
  const cols = [40, 110, 190, 270, 350, 430];
  const head = ['Layer', 'Done km', 'Planned km', 'Done %', 'At risk km', 'Schedule'];
  doc.fontSize(9).fillColor('#555');
  let y = doc.y;
  head.forEach((h, i) => doc.text(h, cols[i], y));
  y += 14;
  doc.fillColor('#111');
  for (const l of pva.layers) {
    const s = strip.layers.find((x) => x.code === l.code)!;
    const sched =
      l.schedule.status === 'BEHIND'
        ? `${l.schedule.days} days behind`
        : l.schedule.status === 'AHEAD'
          ? `${l.schedule.days} days ahead`
          : l.schedule.status === 'ON_TRACK'
            ? 'On track'
            : 'No plan';
    const row = [
      l.code,
      l.actualKm.toFixed(3),
      l.schedule.plannedKmToday.toFixed(3),
      `${((l.actualKm / pva.package.lengthKm) * 100).toFixed(1)}%`,
      (s.atRiskM / 1000).toFixed(3),
      sched,
    ];
    row.forEach((v, i) => doc.text(v, cols[i], y));
    y += 14;
  }
  doc.y = y + 10;

  // Strip
  doc.x = 40;
  doc.fontSize(12).text('Strip view (chainage across, layers down)', 40);
  y = doc.y + 6;
  const x0 = 80;
  const width = 470;
  const scale = width / pkg.lengthM;
  for (const l of [...strip.layers].reverse()) {
    doc.fontSize(8).fillColor('#111').text(l.code, 40, y + 2);
    for (const seg of l.segments) {
      doc.rect(x0 + seg.from * scale, y, Math.max(0.5, (seg.to - seg.from) * scale), 12).fill(COLORS[seg.status]);
    }
    y += 16;
  }
  doc.fontSize(7).fillColor('#555');
  for (const t of strip.package.ticks.filter((_, i) => i % 2 === 0)) doc.text(t.label, x0 + t.pos * scale - 10, y, { lineBreak: false });
  y += 14;
  let lx = 40;
  for (const [k, c] of Object.entries(COLORS)) {
    doc.rect(lx, y, 8, 8).fill(c);
    doc.fillColor('#333').text(k.replace('_', ' ').toLowerCase(), lx + 11, y, { lineBreak: false });
    lx += 95;
  }
  doc.y = y + 20;
  doc.x = 40;

  const section = (title: string, lines: string[], empty: string) => {
    if (doc.y > 720) doc.addPage();
    doc.fontSize(12).fillColor('#111').text(title, 40);
    doc.moveDown(0.2);
    doc.fontSize(9).fillColor('#222');
    if (!lines.length) doc.fillColor('#777').text(empty);
    for (const l of lines) {
      if (doc.y > 780) doc.addPage();
      doc.text(`• ${l}`, 46);
    }
    doc.moveDown();
  };
  section(
    `Approved this week (${approvals.length})`,
    approvals.map((a) => `${a.rfi_number}: ${a.code} ${rangeLabel(a.from_m, a.to_m, pkg.alignment)}, ${formatIst(a.approved_at)}`),
    'No approvals this week.',
  );
  section(
    `Stuck stretches (approved over ${stuck.thresholdDays} days ago, next layer not started)`,
    stuck.stuck.slice(0, 40).map((s) => `${s.layer} ${s.label} (${s.lengthM} m): ${s.nextLayer} not started for ${s.idleDays === s.maxIdleDays ? s.idleDays : `${s.idleDays}-${s.maxIdleDays}`} days`),
    'None.',
  );
  section(
    `RFIs waiting more than ${stuck.thresholdHours} hours for inspection`,
    stuck.waiting.map((r) => `${r.number}: ${r.layerCode} ${r.fromLabel} to ${r.toLabel}, waiting ${Math.round(r.hoursWaiting ?? 0)} h (${r.statusLabel})`),
    'None.',
  );
  doc.fontSize(7).fillColor('#999').text(`Generated ${formatIst(now)} IST by ${actor.fullName}`, 40, 800);
  doc.end();
  return done;
}
