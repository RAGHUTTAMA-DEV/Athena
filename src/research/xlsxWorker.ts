import { parentPort, workerData } from 'node:worker_threads';
import ExcelJS from 'exceljs';

function cellToString(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') {
    if (value instanceof Date) return value.toISOString();
    if ('text' in value && typeof (value as any).text === 'string') return (value as any).text;
    if ('result' in value) return String((value as any).result ?? '');
    if ('richText' in value && Array.isArray((value as any).richText)) {
      return (value as any).richText.map((r: any) => r?.text || '').join('');
    }
    return JSON.stringify(value);
  }
  return String(value);
}

function escapeCsvCell(val: string): string {
  if (val.includes(',') || val.includes('"') || val.includes('\n')) {
    return `"${val.replace(/"/g, '""')}"`;
  }
  return val;
}

async function run() {
  try {
    const raw = workerData?.buffer;
    if (!raw) {
      throw new Error('Missing XLSX buffer in workerData');
    }
    const buffer = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as any);

    const sheetNames: string[] = [];
    const sheets: string[] = [];
    const indexEntries: Array<{ title: string; level: number; source: 'heading' }> = [];

    for (const worksheet of workbook.worksheets) {
      const name = worksheet.name || 'Sheet';
      sheetNames.push(name);
      const rows: string[] = [];
      worksheet.eachRow({ includeEmpty: false }, (row) => {
        const vals = Array.isArray(row.values) ? row.values.slice(1) : [];
        rows.push(vals.map((v) => escapeCsvCell(cellToString(v))).join(','));
      });
      sheets.push(`## Sheet: ${name}\n${rows.join('\n')}`);
      indexEntries.push({ title: `Sheet: ${name}`, level: 1, source: 'heading' });
    }

    parentPort?.postMessage({ ok: true, sheetNames, sheets, indexEntries });
  } catch (err: any) {
    parentPort?.postMessage({ ok: false, error: err?.message || 'Failed to parse XLSX workbook' });
  }
}

run();
