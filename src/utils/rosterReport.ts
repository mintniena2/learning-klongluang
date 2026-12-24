import type {
  CourseLevel,
  Lesson,
  RosterStudentEntry,
  StudentRecord,
} from '../types/classroom';
import {
  getRecordAssignmentScore,
  hasStudentSubmittedAssignment,
  normalizeStdId,
  sanitizeStudentIdInput,
  validateStudentId,
} from './cloudSync';
import { decodeCsvBytes } from './excelImporter';

export interface ParsedRosterRow {
  rowKey: string;
  stdId: string;
  stdName: string;
  level: CourseLevel;
  groupName: string;
  idError: string;
}

export interface MissingLessonInfo {
  lessonId: string;
  code: string;
  title: string;
  session: string;
  attendedOnly: boolean;
}

export type ReportEligibilityStatus = 'complete' | 'warning' | 'ineligible';

export interface StudentReportRow {
  stdId: string;
  stdName: string;
  level: CourseLevel;
  term: string;
  groupName: string;
  totalLessons: number;
  completedCount: number;
  missingCount: number;
  submittedPercent: number;
  neverSubmitted: boolean;
  neverLoggedIn: boolean;
  totalScoreEarned: number;
  maxPossibleScore: number;
  missingLessons: MissingLessonInfo[];
  status: ReportEligibilityStatus;
}

export interface ReportFilterOptions {
  completionRule: 'assignment_or_inclass' | 'assignment_and_quiz';
  eligibilityMode: 'percent' | 'missing_count';
  minPercent: number;
  maxMissingCount: number;
}

export interface ReportExportMeta {
  term: string;
  level: CourseLevel;
  courseLabel: string;
  scopeLabel: string;
  ruleLabel: string;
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

function cleanCell(val: unknown): string {
  return String(val ?? '').trim();
}

function normalizeIdCell(val: unknown): string {
  const s = cleanCell(val).replace(/\.0$/, '');
  return sanitizeStudentIdInput(s);
}

function detectRosterHeader(headerCells: string[]) {
  const lower = headerCells.map((c) => c.toLowerCase().trim());
  const looksLikeHeader = lower.some(
    (c) =>
      c.includes('รหัส') ||
      c.includes('ชื่อ') ||
      c.includes('สกุล') ||
      c.includes('ระดับ') ||
      c.includes('กลุ่ม') ||
      c.includes('ศูนย์') ||
      c === 'id' ||
      c === 'name'
  );
  if (!looksLikeHeader) return null;

  let idCol = -1;
  let firstNameCol = -1;
  let lastNameCol = -1;
  let fullNameCol = -1;
  let levelCol = -1;
  let groupCol = -1;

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
    } else if (levelCol === -1 && (c.includes('ระดับ') || c === 'level')) {
      levelCol = idx;
    } else if (groupCol === -1 && (c.includes('กลุ่ม') || c.includes('ศูนย์') || c.includes('หมายเหตุ'))) {
      groupCol = idx;
    }
  });

  if (idCol === -1 && firstNameCol === -1 && fullNameCol === -1) return null;
  return { idCol, firstNameCol, lastNameCol, fullNameCol, levelCol, groupCol };
}

function parseLevelText(raw: string, fallback: CourseLevel): CourseLevel {
  const s = cleanCell(raw).toLowerCase();
  if (!s) return fallback;
  if (s.includes('ปลาย') || s.includes('plai')) return 'm-ปลาย';
  if (s.includes('ต้น') || s.includes('ton')) return 'm-ton';
  return fallback;
}

function validateRosterRow(stdId: string, stdName: string): string {
  const idCheck = validateStudentId(stdId);
  let err = idCheck.valid ? '' : idCheck.error;
  if (!stdName.trim()) {
    err = err ? `${err} · ไม่มีชื่อ-สกุล` : 'กรุณาระบุชื่อ-นามสกุล';
  }
  return err;
}

export function revalidateParsedRosterRow(row: ParsedRosterRow): ParsedRosterRow {
  const cleanId = sanitizeStudentIdInput(row.stdId);
  return {
    ...row,
    stdId: cleanId,
    idError: validateRosterRow(cleanId, row.stdName),
  };
}

export function parseRosterMatrix(matrix: unknown[][], defaultLevel: CourseLevel): ParsedRosterRow[] {
  const nonEmptyRows = matrix
    .map((row) => (Array.isArray(row) ? row.map(cleanCell) : []))
    .filter((row) => row.some((c) => c !== ''));

  if (nonEmptyRows.length === 0) return [];

  let startIndex = 0;
  const headerCols = detectRosterHeader(nonEmptyRows[0]);
  if (headerCols) startIndex = 1;

  const out: ParsedRosterRow[] = [];

  for (let r = startIndex; r < nonEmptyRows.length; r++) {
    const cells = nonEmptyRows[r];
    if (cells.length === 0) continue;

    let stdId = '';
    let stdName = '';
    let level: CourseLevel = defaultLevel;
    let groupName = '';

    if (headerCols) {
      if (headerCols.idCol >= 0) stdId = normalizeIdCell(cells[headerCols.idCol]);
      if (headerCols.fullNameCol >= 0) {
        stdName = cleanCell(cells[headerCols.fullNameCol]);
      } else {
        const fn = headerCols.firstNameCol >= 0 ? cleanCell(cells[headerCols.firstNameCol]) : '';
        const ln = headerCols.lastNameCol >= 0 ? cleanCell(cells[headerCols.lastNameCol]) : '';
        stdName = [fn, ln].filter(Boolean).join(' ');
      }
      if (headerCols.levelCol >= 0) {
        level = parseLevelText(cells[headerCols.levelCol], defaultLevel);
      }
      if (headerCols.groupCol >= 0) {
        groupName = cleanCell(cells[headerCols.groupCol]);
      }
    }

    if (!stdId || !stdName) {
      let idIdx = -1;
      if (!stdId) {
        idIdx = cells.findIndex((c) => /^6\d{9}$/.test(c.replace(/[\s-]/g, '').replace(/\.0$/, '')));
        if (idIdx === -1) {
          idIdx = cells.findIndex((c) => /^\d{6,12}$/.test(c.replace(/[\s-]/g, '').replace(/\.0$/, '')));
        }
        if (idIdx >= 0) stdId = normalizeIdCell(cells[idIdx]);
      }

      if (!stdName) {
        const parts: string[] = [];
        cells.forEach((c, cIdx) => {
          if (!c || cIdx === idIdx) return;
          if (cIdx === 0 && /^\d{1,3}\.?$/.test(c)) return;
          if (c.includes('ม.ต้น') || c.includes('ม.ปลาย')) {
            level = parseLevelText(c, defaultLevel);
            return;
          }
          parts.push(c);
        });
        stdName = parts.join(' ').replace(/\s+/g, ' ').trim();
      }
    }

    if (!stdId && !stdName) continue;

    out.push({
      rowKey: `rst_${Date.now()}_${r}_${Math.random().toString(36).slice(2, 6)}`,
      stdId,
      stdName,
      level,
      groupName,
      idError: validateRosterRow(stdId, stdName),
    });
  }

  return out;
}

export function parsePastedRosterText(rawText: string, defaultLevel: CourseLevel): ParsedRosterRow[] {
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

  return parseRosterMatrix(matrix, defaultLevel);
}

export async function parseRosterExcelOrCsvFile(
  file: File,
  defaultLevel: CourseLevel
): Promise<ParsedRosterRow[]> {
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  const buffer = await file.arrayBuffer();

  if (ext === 'csv' || ext === 'txt' || ext === 'tsv') {
    const text = decodeCsvBytes(buffer);
    return parsePastedRosterText(text, defaultLevel);
  }

  if (ext === 'xlsx' || ext === 'xls') {
    const XLSX = await loadSheetJsFromCdn();
    const workbook = XLSX.read(buffer, { type: 'array' });
    const firstSheetName = workbook.SheetNames[0];
    if (!firstSheetName) return [];
    const sheet = workbook.Sheets[firstSheetName];
    const matrix = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
    return parseRosterMatrix(matrix, defaultLevel);
  }

  throw new Error('รองรับเฉพาะไฟล์ .xlsx, .xls หรือ .csv เท่านั้นครับ');
}

export function downloadRosterTemplateCsv(): void {
  const bom = '\uFEFF';
  const rows = [
    ['ลำดับ', 'รหัสนักศึกษา', 'ชื่อ-นามสกุล', 'กลุ่ม/ศูนย์เรียน'],
    ['1', '6912345678', 'สมชาย ใจดี', 'ศรช.คลองหลวง'],
    ['2', '6912345679', 'สมหญิง รักเรียน', 'ศรช.คลองหลวง'],
  ];
  const csvContent = bom + rows.map((r) => r.join(',')).join('\r\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'แบบฟอร์มนำเข้ารายชื่อนักศึกษาประจำเทอม.csv';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function evaluateStudentReportRows(
  rosterList: RosterStudentEntry[],
  lessonsToCheck: Lesson[],
  records: StudentRecord[],
  options: ReportFilterOptions
): StudentReportRow[] {
  // จัดกลุ่มบันทึกการเรียนตามรหัสนักศึกษา (normalize) และ lessonId
  const studentRecordMap = new Map<string, Map<string, StudentRecord>>();
  const studentAnyLoginSet = new Set<string>();

  records.forEach((r) => {
    const sid = String(r.stdId || r.stdid || '').trim();
    const lid = String(r.lessonId || r.lessonid || '').trim();
    if (!sid || sid.startsWith('__') || !lid || lid.startsWith('__')) return;
    const norm = normalizeStdId(sid) || sid;
    studentAnyLoginSet.add(norm);

    if (!studentRecordMap.has(norm)) {
      studentRecordMap.set(norm, new Map());
    }
    const lessonMap = studentRecordMap.get(norm)!;
    const prev = lessonMap.get(lid);
    if (!prev) {
      lessonMap.set(lid, r);
    } else {
      const prevAssign = getRecordAssignmentScore(prev);
      const curAssign = getRecordAssignmentScore(r);
      const prevHas = hasStudentSubmittedAssignment(prev) || prevAssign !== null;
      const curHas = hasStudentSubmittedAssignment(r) || curAssign !== null;
      if ((curHas && !prevHas) || (Number(r.bestQuizScore) || 0) > (Number(prev.bestQuizScore) || 0)) {
        lessonMap.set(lid, r);
      }
    }
  });

  const totalLessons = lessonsToCheck.length;
  const maxPossibleScore = totalLessons * 20;

  return rosterList.map((student) => {
    const norm = normalizeStdId(student.stdId) || student.stdId;
    const lessonMap = studentRecordMap.get(norm);
    const missingLessons: MissingLessonInfo[] = [];
    let completedCount = 0;
    let totalScoreEarned = 0;

    lessonsToCheck.forEach((lesson) => {
      const rec = lessonMap?.get(lesson.id);
      const hasAssign = rec
        ? hasStudentSubmittedAssignment(rec) || getRecordAssignmentScore(rec) !== null
        : false;
      const hasQuiz = rec
        ? (Number(rec.quizAttempts) || 0) > 0 || (Number(rec.bestQuizScore) || 0) > 0
        : false;

      const isDone =
        options.completionRule === 'assignment_and_quiz'
          ? hasAssign && hasQuiz
          : hasAssign;

      if (rec) {
        const qSc = Number(rec.bestQuizScore) || 0;
        const aSc = Number(getRecordAssignmentScore(rec)) || 0;
        totalScoreEarned += qSc + aSc;
      }

      if (isDone) {
        completedCount++;
      } else {
        missingLessons.push({
          lessonId: lesson.id,
          code: lesson.code,
          title: lesson.title,
          session: lesson.session,
          attendedOnly: Boolean(rec),
        });
      }
    });

    const missingCount = missingLessons.length;
    const submittedPercent =
      totalLessons > 0 ? Math.round((completedCount / totalLessons) * 100) : 100;
    const neverSubmitted = totalLessons > 0 && completedCount === 0;
    const neverLoggedIn = !studentAnyLoginSet.has(norm);

    let status: ReportEligibilityStatus = 'complete';
    if (totalLessons > 0) {
      const isIneligible =
        options.eligibilityMode === 'percent'
          ? submittedPercent < options.minPercent
          : missingCount >= options.maxMissingCount;

      if (isIneligible) {
        status = 'ineligible';
      } else if (missingCount > 0) {
        status = 'warning';
      }
    }

    return {
      stdId: student.stdId,
      stdName: student.stdName,
      level: student.level,
      term: student.term,
      groupName: student.groupName || '',
      totalLessons,
      completedCount,
      missingCount,
      submittedPercent,
      neverSubmitted,
      neverLoggedIn,
      totalScoreEarned: Number(totalScoreEarned.toFixed(2)),
      maxPossibleScore,
      missingLessons,
      status,
    };
  });
}

function escapeCsvCell(val: string | number): string {
  const s = String(val ?? '');
  if (s.includes(',') || s.includes('"') || s.includes('\n')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function exportReportToCsv(rows: StudentReportRow[], meta: ReportExportMeta): void {
  const bom = '\uFEFF';
  const levelLabel = meta.level === 'm-ton' ? 'ม.ต้น' : 'ม.ปลาย';
  const headers = [
    'ลำดับ',
    'รหัสนักศึกษา',
    'ชื่อ-นามสกุล',
    'ระดับชั้น',
    'ภาคเรียน',
    'กลุ่ม/ศูนย์เรียน',
    'งานที่ต้องส่งทั้งหมด',
    'ส่งแล้ว',
    'ค้างส่ง',
    'ร้อยละการส่งงาน (%)',
    'สถานะสิทธิ์สอบ',
    'รายการงานที่ค้างส่ง',
  ];

  const dataRows = rows.map((r, idx) => {
    const statusText =
      r.status === 'ineligible'
        ? 'หมดสิทธิ์สอบ'
        : r.status === 'warning'
          ? 'มีสิทธิ์สอบ (มีงานค้าง)'
          : 'มีสิทธิ์สอบ (ส่งครบ)';
    const missingText =
      r.missingLessons.length === 0
        ? '-'
        : r.missingLessons.map((m) => `${m.code} ${m.session}`).join(' | ');

    return [
      idx + 1,
      `="${r.stdId}"`,
      r.stdName,
      levelLabel,
      meta.term,
      r.groupName || '-',
      r.totalLessons,
      r.completedCount,
      r.missingCount,
      `${r.submittedPercent}%`,
      statusText,
      missingText,
    ]
      .map(escapeCsvCell)
      .join(',');
  });

  const csvContent =
    bom +
    [
      `"รายงานเช็คงานค้างและสิทธิ์สอบ — ${meta.courseLabel} (${levelLabel}) ภาคเรียน ${meta.term}"`,
      `"ขอบเขต: ${meta.scopeLabel} | เกณฑ์: ${meta.ruleLabel}"`,
      headers.map(escapeCsvCell).join(','),
      ...dataRows,
    ].join('\r\n');

  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `รายงานหมดสิทธิ์สอบ_${levelLabel}_เทอม_${meta.term.replace(/\//g, '-')}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function buildLineWarningText(rows: StudentReportRow[], meta: ReportExportMeta): string {
  const levelLabel = meta.level === 'm-ton' ? 'ม.ต้น' : 'ม.ปลาย';
  const targets = rows.filter((r) => r.missingCount > 0);
  if (targets.length === 0) {
    return `📢 แจ้งผลความคืบหน้าการส่งงาน (${levelLabel} เทอม ${meta.term})\nทุกคนส่งงานครบทุกครั้งแล้วค่ะ ยอดเยี่ยมมาก! 🎉`;
  }

  const lines = [
    `📢 แจ้งเตือนรายชื่อนักศึกษาค้างส่งงาน / เสี่ยงหมดสิทธิ์สอบ`,
    `ระดับ: ${levelLabel} | ภาคเรียน: ${meta.term}`,
    `รายวิชา: ${meta.courseLabel}`,
    `เกณฑ์หมดสิทธิ์สอบ: ${meta.ruleLabel}`,
    `--------------------------------`,
  ];

  targets.forEach((r, idx) => {
    const tag = r.status === 'ineligible' ? '🚫 [เข้าข่ายหมดสิทธิ์สอบ]' : '⚠️ [มีงานค้าง]';
    const missingText = r.missingLessons
      .map((m) => `${m.code} (${m.session})`)
      .join(', ');
    lines.push(
      `${idx + 1}. ${r.stdName} (${r.stdId}) ${tag}\n   • ส่งแล้ว ${r.completedCount}/${r.totalLessons} (${r.submittedPercent}%) | ค้าง ${r.missingCount} งาน: ${missingText}`
    );
  });

  lines.push(`--------------------------------`);
  lines.push(`กรุณารีบเข้าเรียนและส่งใบงานย้อนหลังในระบบออนไลน์โดยด่วนนะคะ`);
  return lines.join('\n');
}

export function openPrintableReportWindow(rows: StudentReportRow[], meta: ReportExportMeta): boolean {
  const win = window.open('', '_blank', 'width=980,height=780');
  if (!win) return false;

  const levelLabel = meta.level === 'm-ton' ? 'มัธยมศึกษาตอนต้น (ม.ต้น)' : 'มัธยมศึกษาตอนปลาย (ม.ปลาย)';
  const todayText = new Date().toLocaleDateString('th-TH', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });

  const totalCount = rows.length;
  const ineligibleCount = rows.filter((r) => r.status === 'ineligible').length;
  const warningCount = rows.filter((r) => r.status === 'warning').length;
  const completeCount = rows.filter((r) => r.status === 'complete').length;

  const tableRowsHtml = rows
    .map((r, idx) => {
      const statusBadge =
        r.status === 'ineligible'
          ? '<span class="badge-bad">หมดสิทธิ์สอบ</span>'
          : r.status === 'warning'
            ? '<span class="badge-warn">มีงานค้าง</span>'
            : '<span class="badge-ok">มีสิทธิ์สอบ (ครบ)</span>';

      const missingHtml =
        r.missingLessons.length === 0
          ? '<span style="color:#059669;">ส่งครบทุกครั้ง</span>'
          : r.missingLessons
              .map((m) => `• ${m.code} ${m.session}${m.attendedOnly ? ' (เช็คชื่อแล้ว ยังไม่ส่งใบงาน)' : ''}`)
              .join('<br/>');

      return `
        <tr>
          <td style="text-align:center;">${idx + 1}</td>
          <td style="font-family:monospace;font-weight:600;">${r.stdId}</td>
          <td>${r.stdName}${r.groupName ? `<br/><small style="color:#64748b;">${r.groupName}</small>` : ''}</td>
          <td style="text-align:center;">${r.completedCount} / ${r.totalLessons} (${r.submittedPercent}%)</td>
          <td style="text-align:center;font-weight:700;color:${r.missingCount > 0 ? '#be123c' : '#059669'};">${r.missingCount}</td>
          <td style="font-size:12px;line-height:1.45;">${missingHtml}</td>
          <td style="text-align:center;">${statusBadge}</td>
        </tr>
      `;
    })
    .join('');

  win.document.write(`<!doctype html>
<html lang="th">
<head>
  <meta charset="UTF-8" />
  <title>รายงานตรวจสอบงานค้างและสิทธิ์สอบ ภาคเรียน ${meta.term}</title>
  <link href="https://fonts.googleapis.com/css2?family=Noto+Sans+Thai:wght@400;500;600;700&display=swap" rel="stylesheet" />
  <style>
    * { box-sizing: border-box; font-family: 'Noto Sans Thai', sans-serif; }
    body { margin: 24px; color: #0f172a; font-size: 13px; }
    h1 { font-size: 18px; margin: 0 0 4px; text-align: center; }
    .sub { text-align: center; color: #475569; font-size: 13px; margin-bottom: 14px; }
    .meta-box { border: 1px solid #cbd5e1; background: #f8fafc; padding: 10px 14px; border-radius: 8px; margin-bottom: 14px; display: flex; justify-content: space-between; flex-wrap: wrap; gap: 8px; }
    .stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-bottom: 14px; }
    .stat-card { border: 1px solid #cbd5e1; border-radius: 8px; padding: 8px 10px; text-align: center; }
    .stat-card strong { display: block; font-size: 18px; margin-top: 2px; }
    table { width: 100%; border-collapse: collapse; margin-top: 8px; }
    th, td { border: 1px solid #cbd5e1; padding: 7px 8px; vertical-align: top; }
    th { background: #0f172a; color: #fff; font-size: 12px; }
    .badge-bad { display:inline-block; padding:2px 8px; border-radius:6px; background:#ffe4e6; color:#9f1239; font-weight:700; font-size:11px; }
    .badge-warn { display:inline-block; padding:2px 8px; border-radius:6px; background:#fef3c7; color:#92400e; font-weight:700; font-size:11px; }
    .badge-ok { display:inline-block; padding:2px 8px; border-radius:6px; background:#d1fae5; color:#065f46; font-weight:700; font-size:11px; }
    .sign-area { margin-top: 32px; display: flex; justify-content: flex-end; }
    .sign-box { text-align: center; width: 260px; line-height: 2; }
    @media print {
      .no-print { display: none; }
      body { margin: 10mm; }
    }
  </style>
</head>
<body>
  <div class="no-print" style="margin-bottom:12px;text-align:right;">
    <button onclick="window.print()" style="padding:8px 16px;background:#4f46e5;color:#fff;border:none;border-radius:8px;cursor:pointer;font-weight:600;">🖨️ พิมพ์ / บันทึกเป็น PDF</button>
  </div>
  <h1>รายงานสรุปการส่งงานและตรวจสอบสิทธิ์สอบ (หมดสิทธิ์สอบ)</h1>
  <div class="sub">ศูนย์การเรียนชุมชน · ภาคเรียนที่ ${meta.term} · ระดับ${levelLabel}</div>
  <div class="meta-box">
    <div><strong>รายวิชา:</strong> ${meta.courseLabel}</div>
    <div><strong>ขอบเขตที่ตรวจ:</strong> ${meta.scopeLabel}</div>
    <div><strong>เกณฑ์หมดสิทธิ์สอบ:</strong> ${meta.ruleLabel}</div>
    <div><strong>วันที่ออกรายงาน:</strong> ${todayText}</div>
  </div>
  <div class="stats">
    <div class="stat-card"><span>นักศึกษาทั้งหมด</span><strong>${totalCount} คน</strong></div>
    <div class="stat-card"><span>ส่งงานครบ</span><strong style="color:#059669;">${completeCount} คน</strong></div>
    <div class="stat-card"><span>มีงานค้าง (ยังมีสิทธิ์)</span><strong style="color:#d97706;">${warningCount} คน</strong></div>
    <div class="stat-card" style="background:#fff1f2;border-color:#fda4af;"><span>เข้าข่ายหมดสิทธิ์สอบ</span><strong style="color:#be123c;">${ineligibleCount} คน</strong></div>
  </div>
  <table>
    <thead>
      <tr>
        <th style="width:42px;">ที่</th>
        <th style="width:105px;">รหัสนักศึกษา</th>
        <th style="width:155px;">ชื่อ - นามสกุล</th>
        <th style="width:100px;">ส่งแล้ว</th>
        <th style="width:65px;">ค้างส่ง</th>
        <th>รายการครั้งที่ค้างส่ง</th>
        <th style="width:110px;">สถานะสิทธิ์สอบ</th>
      </tr>
    </thead>
    <tbody>
      ${tableRowsHtml || '<tr><td colspan="7" style="text-align:center;padding:16px;">ไม่มีข้อมูลนักศึกษาในเงื่อนไขที่เลือก</td></tr>'}
    </tbody>
  </table>
  <div class="sign-area">
    <div class="sign-box">
      ลงชื่อ ...................................................... ครูผู้สอน<br/>
      ( ...................................................... )<br/>
      วันที่ ${todayText}
    </div>
  </div>
</body>
</html>`);
  win.document.close();
  return true;
}
