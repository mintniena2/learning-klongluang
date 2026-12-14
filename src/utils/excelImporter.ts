import { sanitizeStudentIdInput, validateStudentId } from './cloudSync';

export interface ParsedInClassRow {
  rowKey: string;
  stdId: string;
  stdName: string;
  score: string;
  idError: string;
  scoreError: string;
}

declare global {
  interface Window {
    XLSX?: {
      read: (data: ArrayBuffer, opts: { type: 'array' }) => {
        SheetNames: string[];
        Sheets: Record<string, unknown>;
      };
      utils: {
        sheet_to_json: (
          sheet: unknown,
          opts: { header: number; defval: string }
        ) => unknown[][];
      };
    };
  }
}

function loadSheetJsFromCdn(): Promise<NonNullable<Window['XLSX']>> {
  if (window.XLSX) return Promise.resolve(window.XLSX);

  return new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>('script[data-sheetjs="1"]');
    if (existing) {
      existing.addEventListener('load', () => {
        if (window.XLSX) resolve(window.XLSX);
        else reject(new Error('โหลดตัวอ่านไฟล์ Excel ไม่สำเร็จ'));
      });
      existing.addEventListener('error', () => reject(new Error('ไม่สามารถโหลดตัวอ่าน Excel ได้')));
      return;
    }

    const script = document.createElement('script');
    script.src = 'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js';
    script.async = true;
    script.dataset.sheetjs = '1';
    script.onload = () => {
      if (window.XLSX) resolve(window.XLSX);
      else reject(new Error('โหลดตัวอ่านไฟล์ Excel ไม่สำเร็จ'));
    };
    script.onerror = () =>
      reject(new Error('โหลดตัวอ่านไฟล์ .xlsx ไม่ได้ กรุณาบันทึกไฟล์เป็น .csv หรือก๊อปปี้ตารางจาก Excel มาวางแทนครับ'));
    document.head.appendChild(script);
  });
}

function splitCsvLine(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let cur = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

function detectRowErrors(stdId: string, stdName: string, scoreStr: string): { idError: string; scoreError: string } {
  const idCheck = validateStudentId(stdId);
  let idError = idCheck.valid ? '' : idCheck.error;
  if (!stdName.trim()) {
    idError = idError ? `${idError} · ไม่มีชื่อ-สกุล` : 'กรุณาระบุชื่อ-นามสกุล';
  }

  let scoreError = '';
  if (scoreStr === '') {
    scoreError = 'ยังไม่ได้ระบุคะแนน';
  } else {
    const num = Number(scoreStr);
    if (isNaN(num) || num < 0 || num > 20) {
      scoreError = 'คะแนนต้องอยู่ระหว่าง 0 - 20';
    }
  }

  return { idError, scoreError };
}

function cleanCellStr(val: unknown): string {
  return String(val ?? '').trim();
}

function normalizeIdCell(val: unknown): string {
  const s = cleanCellStr(val).replace(/\.0$/, '');
  return sanitizeStudentIdInput(s);
}

interface DetectedColumns {
  idCol: number;
  firstNameCol: number;
  lastNameCol: number;
  fullNameCol: number;
  scoreCol: number;
}

function detectHeaderColumns(headerCells: string[]): DetectedColumns | null {
  const lower = headerCells.map((c) => c.toLowerCase().trim());
  const looksLikeHeader = lower.some(
    (c) =>
      c.includes('รหัส') ||
      c.includes('ชื่อ') ||
      c.includes('สกุล') ||
      c.includes('คะแนน') ||
      c === 'id' ||
      c === 'name' ||
      c === 'score'
  );
  if (!looksLikeHeader) return null;

  let idCol = -1;
  let firstNameCol = -1;
  let lastNameCol = -1;
  let fullNameCol = -1;
  let scoreCol = -1;

  lower.forEach((c, idx) => {
    if (idCol === -1 && (c.includes('รหัส') || c === 'id' || c.includes('stdid'))) {
      idCol = idx;
    } else if (
      fullNameCol === -1 &&
      (c.includes('ชื่อ-สกุล') || c.includes('ชื่อ-นามสกุล') || c.includes('ชื่อสกุล') || c === 'name')
    ) {
      fullNameCol = idx;
    } else if (lastNameCol === -1 && (c.includes('สกุล') || c.includes('last'))) {
      lastNameCol = idx;
    } else if (firstNameCol === -1 && (c.includes('ชื่อ') || c.includes('first'))) {
      firstNameCol = idx;
    } else if (scoreCol === -1 && (c.includes('คะแนน') || c.includes('score') || c.includes('เต็ม'))) {
      scoreCol = idx;
    }
  });

  if (idCol === -1 && firstNameCol === -1 && fullNameCol === -1 && scoreCol === -1) {
    return null;
  }

  return { idCol, firstNameCol, lastNameCol, fullNameCol, scoreCol };
}

export function parseInClassMatrix(matrix: unknown[][]): ParsedInClassRow[] {
  const nonEmptyRows = matrix
    .map((row) => (Array.isArray(row) ? row.map(cleanCellStr) : []))
    .filter((row) => row.some((c) => c !== ''));

  if (nonEmptyRows.length === 0) return [];

  let startIndex = 0;
  const headerCols = detectHeaderColumns(nonEmptyRows[0]);
  if (headerCols) {
    startIndex = 1;
  }

  const results: ParsedInClassRow[] = [];

  for (let r = startIndex; r < nonEmptyRows.length; r++) {
    const cells = nonEmptyRows[r];
    if (cells.length === 0) continue;

    let stdId = '';
    let stdName = '';
    let score = '';

    if (headerCols) {
      if (headerCols.idCol >= 0) {
        stdId = normalizeIdCell(cells[headerCols.idCol]);
      }
      if (headerCols.fullNameCol >= 0) {
        stdName = cleanCellStr(cells[headerCols.fullNameCol]);
      } else {
        const fn = headerCols.firstNameCol >= 0 ? cleanCellStr(cells[headerCols.firstNameCol]) : '';
        const ln = headerCols.lastNameCol >= 0 ? cleanCellStr(cells[headerCols.lastNameCol]) : '';
        stdName = [fn, ln].filter(Boolean).join(' ');
      }
      if (headerCols.scoreCol >= 0) {
        const rawSc = cleanCellStr(cells[headerCols.scoreCol]).replace(/,/g, '');
        score = rawSc !== '' && !isNaN(Number(rawSc)) ? String(Number(rawSc)) : rawSc;
      }
    }

    // Fallback smart auto-detection per row if header didn't cover everything
    if (!stdId || !stdName || score === '') {
      let idIdx = -1;
      let scoreIdx = -1;

      if (!stdId) {
        // 1) มองหาช่องที่ขึ้นต้นด้วย 6 และมี 10 หลักก่อน
        idIdx = cells.findIndex((c) => /^6\d{9}$/.test(c.replace(/[\s-]/g, '').replace(/\.0$/, '')));
        // 2) ถ้าไม่เจอ ลองหาตัวเลขยาว >= 6 หลัก (อาจกรอกรหัสตกหล่น จะได้โชว์เตือนให้แก้)
        if (idIdx === -1) {
          idIdx = cells.findIndex((c) => /^\d{6,12}$/.test(c.replace(/[\s-]/g, '').replace(/\.0$/, '')));
        }
        if (idIdx >= 0) {
          stdId = normalizeIdCell(cells[idIdx]);
        }
      }

      if (score === '') {
        // หาช่องตัวเลขคะแนนจากขวาไปซ้าย (มักอยู่ท้ายตาราง)
        for (let cIdx = cells.length - 1; cIdx >= 0; cIdx--) {
          if (cIdx === idIdx) continue;
          const valStr = cells[cIdx].replace(/,/g, '');
          if (valStr !== '' && /^-?\d+(\.\d+)?$/.test(valStr)) {
            const num = Number(valStr);
            // ข้ามช่องลำดับ (col 0) หากยังมีตัวเลขอื่น หรือตัวเลขดูเหมือนลำดับเมื่อมีหลายช่อง
            if (cIdx === 0 && cells.length >= 4 && num >= 1 && num <= 200) {
              continue;
            }
            scoreIdx = cIdx;
            score = String(num);
            break;
          }
        }
      }

      if (!stdName) {
        const nameParts: string[] = [];
        cells.forEach((c, cIdx) => {
          if (!c || cIdx === idIdx || cIdx === scoreIdx) return;
          // ข้ามช่องลำดับตัวเลขหน้าสุด เช่น "1", "2", "3"
          if (cIdx === 0 && /^\d{1,3}\.?$/.test(c)) return;
          nameParts.push(c);
        });
        stdName = nameParts.join(' ').replace(/\s+/g, ' ').trim();
      }
    }

    if (!stdId && !stdName && score === '') continue;

    const { idError, scoreError } = detectRowErrors(stdId, stdName, score);
    results.push({
      rowKey: `imp_${Date.now()}_${r}_${Math.random().toString(36).slice(2, 6)}`,
      stdId,
      stdName,
      score,
      idError,
      scoreError,
    });
  }

  return results;
}

export function revalidateInClassRow(row: ParsedInClassRow): ParsedInClassRow {
  const cleanId = sanitizeStudentIdInput(row.stdId);
  const { idError, scoreError } = detectRowErrors(cleanId, row.stdName, row.score.trim());
  return {
    ...row,
    stdId: cleanId,
    idError,
    scoreError,
  };
}

export function parsePastedTableText(rawText: string): ParsedInClassRow[] {
  const lines = String(rawText || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length === 0) return [];

  const matrix = lines.map((line) => {
    if (line.includes('\t')) return line.split('\t').map((s) => s.trim());
    if (line.includes(';')) return splitCsvLine(line, ';');
    if (line.includes(',')) return splitCsvLine(line, ',');
    if (line.includes('|')) return line.split('|').map((s) => s.trim());
    return line.split(/\s{2,}/).map((s) => s.trim());
  });

  return parseInClassMatrix(matrix);
}

export function decodeCsvBytes(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  // ตรวจจับ UTF-8 BOM
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(buffer);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    // หาก Excel เซฟเป็น CSV ภาษาไทยแบบ ANSI (Windows-874 / TIS-620)
    try {
      return new TextDecoder('windows-874').decode(buffer);
    } catch {
      return new TextDecoder('utf-8').decode(buffer);
    }
  }
}

export async function parseExcelOrCsvFile(file: File): Promise<ParsedInClassRow[]> {
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  const buffer = await file.arrayBuffer();

  if (ext === 'csv' || ext === 'txt' || ext === 'tsv') {
    const text = decodeCsvBytes(buffer);
    return parsePastedTableText(text);
  }

  if (ext === 'xlsx' || ext === 'xls') {
    const XLSX = await loadSheetJsFromCdn();
    const workbook = XLSX.read(buffer, { type: 'array' });
    const firstSheetName = workbook.SheetNames[0];
    if (!firstSheetName) return [];
    const sheet = workbook.Sheets[firstSheetName];
    const matrix = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
    return parseInClassMatrix(matrix);
  }

  throw new Error('รองรับเฉพาะไฟล์ .xlsx, .xls หรือ .csv เท่านั้นครับ');
}

export function downloadInClassTemplateCsv(): void {
  const bom = '\uFEFF';
  const rows = [
    ['ชื่อ', 'สกุล', 'รหัสนักศึกษา', 'คะแนนในชั้นเรียน (เต็ม 20)'],
    ['สมชาย', 'ใจดี', '6912345678', '18'],
    ['สมหญิง', 'รักเรียน', '6912345679', '16.5'],
  ];
  const csvContent = bom + rows.map((r) => r.join(',')).join('\r\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'แบบฟอร์มนำเข้าคะแนนในชั้นเรียน.csv';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
