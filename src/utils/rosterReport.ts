import type {
  CourseLevel,
  CoursesByLevel,
  Lesson,
  RosterColumnDef,
  RosterStudentEntry,
  StudentRecord,
} from '../types/classroom';
import {
  getRecordAssignmentScore,
  hasStudentSubmittedAssignment,
  normalizeStdId,
  parseCourseLevelValue,
  sanitizeStudentIdInput,
  validateStudentId,
} from './cloudSync';
import { decodeCsvBytes } from './excelImporter';

export interface MissingLessonInfo {
  lessonId: string;
  code: string;
  title: string;
  session: string;
  attendedOnly: boolean;
}

export interface SubjectBreakdownItem {
  code: string;
  title: string;
  completed: number;
  total: number;
}

export interface MismatchedIdCandidate {
  wrongStdId: string;
  wrongStdName: string;
  recordCount: number;
  submittedCount: number;
  sessionsText: string;
}

export interface StudentSubmissionReportRow {
  entry: RosterStudentEntry;
  level: CourseLevel;
  stdId: string;
  stdName: string;
  totalLessons: number;
  completedCount: number;
  missingCount: number;
  submittedPercent: number;
  neverSubmitted: boolean;
  neverLoggedIn: boolean;
  totalScoreEarned: number;
  maxPossibleScore: number;
  missingLessons: MissingLessonInfo[];
  subjectBreakdown: SubjectBreakdownItem[];
  extraOtherLessonCount: number;
  crossLevelCount: number;
  crossLevelTarget: CourseLevel | null;
  crossLevelCoursesText: string;
  nameMismatchCandidates: MismatchedIdCandidate[];
  manualStatus: string;
  teacherNote: string;
}

export interface SubjectStatRow {
  level: CourseLevel;
  code: string;
  title: string;
  sessionCount: number;
  studentCount: number;
  completeCount: number;
  partialCount: number;
  zeroCount: number;
  avgPercent: number;
}

export interface ReportExportMeta {
  term: string;
  level: 'all' | CourseLevel;
  courseLabel: string;
  scopeLabel: string;
  columns: RosterColumnDef[];
}

export const DEFAULT_STATUS_PRESETS = [
  'มีสิทธิ์สอบ',
  'รอติดตาม / ผ่อนผัน',
  'หมดสิทธิ์สอบ (มส)',
  'พักการเรียน / ย้าย',
];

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

export function normalizeThaiNameForMatch(name: string): string {
  return String(name || '')
    .trim()
    .replace(/^(?:ว่าที่\s*ร\.ต\.|ว่าที่ร้อยตรี|ด\.ช\.|ด\.ญ\.|เด็กชาย|เด็กหญิง|นางสาว|น\.ส\.|นาย|นาง|คุณ)\s*/g, '')
    .replace(/\s+/g, '')
    .toLowerCase();
}

export function getRosterCellValue(entry: RosterStudentEntry, key: string): string {
  if (key === 'stdId') return entry.stdId || '';
  if (key === 'stdName') return entry.stdName || '';
  if (key === 'groupName') return entry.groupName || '';
  if (key === 'level') {
    return entry.level === 'm-ปลาย' ? 'มัธยมศึกษาตอนปลาย' : 'มัธยมศึกษาตอนต้น';
  }
  return (entry.extraFields && entry.extraFields[key]) || '';
}

export function setRosterCellValue(
  entry: RosterStudentEntry,
  key: string,
  value: string,
  columns?: RosterColumnDef[]
): RosterStudentEntry {
  if (key === 'stdId') {
    return { ...entry, stdId: sanitizeStudentIdInput(value) };
  }
  if (key === 'stdName') {
    return { ...entry, stdName: value };
  }
  if (key === 'groupName') {
    return { ...entry, groupName: value };
  }
  if (key === 'level') {
    const parsed = parseCourseLevelValue(value);
    const nextExtra = { ...(entry.extraFields || {}) };
    if (columns) {
      columns.forEach((c) => {
        if (c.label.includes('ระดับ')) {
          nextExtra[c.key] = value;
        }
      });
    }
    return {
      ...entry,
      level: parsed || entry.level,
      extraFields: nextExtra,
    };
  }
  const parsedFromCustom = parseCourseLevelValue(value);
  return {
    ...entry,
    ...(parsedFromCustom ? { level: parsedFromCustom } : {}),
    extraFields: {
      ...(entry.extraFields || {}),
      [key]: value,
    },
  };
}

export function getDisplayStudentName(
  entry: RosterStudentEntry,
  columns: RosterColumnDef[]
): string {
  if (entry.stdName && entry.stdName.trim()) return entry.stdName.trim();
  const nameCols = columns.filter((c) => {
    const lbl = c.label.toLowerCase();
    if (lbl.includes('ชื่อเล่น') || lbl.includes('nick')) return false;
    return c.key !== 'stdId' && (lbl.includes('ชื่อ') || lbl.includes('สกุล') || lbl.includes('name'));
  });
  const joined = nameCols
    .map((c) => getRosterCellValue(entry, c.key).trim())
    .filter(Boolean)
    .join(' ');
  return joined || '-';
}

export function parsePastedRawMatrix(rawText: string): string[][] {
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

  const maxCols = Math.max(...matrix.map((r) => r.length), 1);
  return matrix.map((r) => {
    const padded = [...r];
    while (padded.length < maxCols) padded.push('');
    return padded;
  });
}

export async function parseExcelOrCsvRawMatrix(file: File): Promise<string[][]> {
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  const buffer = await file.arrayBuffer();

  if (ext === 'csv' || ext === 'txt' || ext === 'tsv') {
    const text = decodeCsvBytes(buffer);
    return parsePastedRawMatrix(text);
  }

  if (ext === 'xlsx' || ext === 'xls') {
    const XLSX = await loadSheetJsFromCdn();
    const workbook = XLSX.read(buffer, { type: 'array' });
    const firstSheetName = workbook.SheetNames[0];
    if (!firstSheetName) return [];
    const sheet = workbook.Sheets[firstSheetName];
    const raw = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
    const cleaned = raw
      .map((row) => (Array.isArray(row) ? row.map((c) => String(c ?? '').trim()) : []))
      .filter((row) => row.some((c) => c !== ''));
    if (cleaned.length === 0) return [];
    const maxCols = Math.max(...cleaned.map((r) => r.length), 1);
    return cleaned.map((r) => {
      const padded = [...r];
      while (padded.length < maxCols) padded.push('');
      return padded;
    });
  }

  throw new Error('รองรับเฉพาะไฟล์ .xlsx, .xls หรือ .csv เท่านั้นครับ');
}

export function looksLikeHeaderRow(row: string[]): boolean {
  const joined = row.join(' ').toLowerCase();
  if (/6\d{9}/.test(joined)) return false;
  return (
    joined.includes('รหัส') ||
    joined.includes('ชื่อ') ||
    joined.includes('สกุล') ||
    joined.includes('ระดับ') ||
    joined.includes('กลุ่ม') ||
    joined.includes('ศูนย์') ||
    joined.includes('เบอร์') ||
    joined.includes('ลำดับ') ||
    joined.includes('id') ||
    joined.includes('name')
  );
}

export function guessColumnMapping(
  headerLabels: string[],
  targetColumns: RosterColumnDef[]
): string[] {
  return headerLabels.map((rawH) => {
    const h = rawH.toLowerCase().trim();
    if (!h) return '__SKIP__';
    if (h === 'ลำดับ' || h === 'ที่' || h === '#' || h === 'no' || h === 'no.') {
      return '__SKIP__';
    }
    if (h.includes('รหัส') || h === 'id' || h.includes('stdid')) {
      return 'stdId';
    }

    const exactMatch = targetColumns.find(
      (c) => c.label.toLowerCase().trim() === h || c.key.toLowerCase() === h
    );
    if (exactMatch) return exactMatch.key;

    if (h.includes('ระดับ') || h.includes('level') || h.includes('ช่วงชั้น')) {
      return 'level';
    }

    if (
      (h.includes('ชื่อ') || h.includes('name')) &&
      !h.includes('ชื่อเล่น') &&
      targetColumns.some((c) => c.key === 'stdName')
    ) {
      return 'stdName';
    }
    if (
      (h.includes('กลุ่ม') || h.includes('ศูนย์') || h.includes('สาขา')) &&
      targetColumns.some((c) => c.key === 'groupName')
    ) {
      return 'groupName';
    }

    const partial = targetColumns.find(
      (c) => c.label.toLowerCase().includes(h) || h.includes(c.label.toLowerCase())
    );
    if (partial) return partial.key;

    return '__SKIP__';
  });
}

export function downloadRosterTemplateCsv(columns: RosterColumnDef[]): void {
  const bom = '\uFEFF';
  const hasLevelCol = columns.some((c) => c.label.includes('ระดับ'));
  const headers = [...columns.map((c) => c.label), ...(hasLevelCol ? [] : ['ระดับชั้น'])];

  const makeRow = (id: string, name: string, lvl: string) => [
    ...columns.map((c) => {
      if (c.key === 'stdId') return id;
      if (c.key === 'stdName') return name;
      if (c.key === 'groupName') return 'ศรช.คลองหลวง';
      if (c.label.includes('ระดับ')) return lvl;
      return '-';
    }),
    ...(hasLevelCol ? [] : [lvl]),
  ];

  const sampleRow1 = makeRow('6912345678', 'สมชาย ใจดี', 'มัธยมศึกษาตอนต้น');
  const sampleRow2 = makeRow('6913456789', 'สมหญิง รักเรียน', 'มัธยมศึกษาตอนปลาย');

  const csvContent =
    bom + [headers, sampleRow1, sampleRow2].map((r) => r.map(escapeCsvCell).join(',')).join('\r\n');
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

export function evaluateStudentSubmissionRows(
  rosterList: RosterStudentEntry[],
  courses: CoursesByLevel,
  records: StudentRecord[],
  lessonScope: 'unlocked' | 'all',
  courseFilter: string,
  completionRule: 'assignment_or_inclass' | 'assignment_and_quiz',
  columns: RosterColumnDef[]
): { rows: StudentSubmissionReportRow[]; subjectStats: SubjectStatRow[] } {
  const studentRecordMap = new Map<string, Map<string, StudentRecord>>();
  const studentCourseSessionMap = new Map<string, Map<string, StudentRecord>>();
  const studentAllRecordsList = new Map<string, StudentRecord[]>();
  const studentAnyLoginSet = new Set<string>();
  const recordsByNormName = new Map<
    string,
    Map<string, { rawId: string; rawName: string; recs: StudentRecord[] }>
  >();

  // สร้างสารบัญบทเรียนทั้งหมดเพื่อจับคู่ระดับชั้นของแต่ละ record
  const lessonLevelMap = new Map<string, CourseLevel>();
  (['m-ton', 'm-ปลาย'] as CourseLevel[]).forEach((lvl) => {
    (courses[lvl] || []).forEach((l) => {
      lessonLevelMap.set(l.id, lvl);
    });
  });

  records.forEach((r) => {
    const sid = String(r.stdId || r.stdid || '').trim();
    const sname = String(r.stdName || r.stdname || '').trim();
    const lid = String(r.lessonId || r.lessonid || '').trim();
    if (!sid || sid.startsWith('__') || !lid || lid.startsWith('__')) return;
    const norm = normalizeStdId(sid) || sid;
    studentAnyLoginSet.add(norm);

    if (!studentRecordMap.has(norm)) {
      studentRecordMap.set(norm, new Map());
      studentCourseSessionMap.set(norm, new Map());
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

    const csKey = `${String(r.courseCode || '').trim()}__${String(r.session || '').trim()}`;
    if (r.courseCode && r.session) {
      studentCourseSessionMap.get(norm)!.set(csKey, lessonMap.get(lid)!);
    }

    const listForId = studentAllRecordsList.get(norm) || [];
    listForId.push(r);
    studentAllRecordsList.set(norm, listForId);

    const normName = normalizeThaiNameForMatch(sname);
    if (normName.length >= 4) {
      if (!recordsByNormName.has(normName)) {
        recordsByNormName.set(normName, new Map());
      }
      const byId = recordsByNormName.get(normName)!;
      if (!byId.has(norm)) {
        byId.set(norm, { rawId: sid, rawName: sname, recs: [] });
      }
      byId.get(norm)!.recs.push(r);
    }
  });

  const getFilteredLessonsForLevel = (lvl: CourseLevel): Lesson[] => {
    let list = courses[lvl] || [];
    if (lessonScope === 'unlocked') {
      list = list.filter((l) => !l.isLocked);
    }
    if (courseFilter !== 'all') {
      list = list.filter((l) => l.code === courseFilter);
    }
    return list;
  };

  const lessonsByLevel: Record<CourseLevel, Lesson[]> = {
    'm-ton': getFilteredLessonsForLevel('m-ton'),
    'm-ปลาย': getFilteredLessonsForLevel('m-ปลาย'),
  };

  const subjectAcc = new Map<
    string,
    {
      level: CourseLevel;
      code: string;
      title: string;
      sessionCount: number;
      studentCount: number;
      completeCount: number;
      partialCount: number;
      zeroCount: number;
      sumPercent: number;
    }
  >();

  const rows: StudentSubmissionReportRow[] = [];

  rosterList.forEach((entry) => {
    const studentLevel: CourseLevel = entry.level === 'm-ปลาย' ? 'm-ปลาย' : 'm-ton';
    const lessonsToCheck = lessonsByLevel[studentLevel] || [];

    // ถ้ากรองเฉพาะรายวิชา และวิชานั้นไม่ได้อยู่ในระดับชั้นของนักศึกษาคนนี้ ให้ข้ามไป
    if (courseFilter !== 'all' && lessonsToCheck.length === 0) {
      return;
    }

    const norm = normalizeStdId(entry.stdId) || entry.stdId;
    const displayName = getDisplayStudentName(entry, columns);
    const lessonMap = studentRecordMap.get(norm);
    const csMap = studentCourseSessionMap.get(norm);

    const missingLessons: MissingLessonInfo[] = [];
    const subjectMap = new Map<string, SubjectBreakdownItem>();
    let completedCount = 0;
    let totalScoreEarned = 0;

    lessonsToCheck.forEach((lesson) => {
      if (!subjectMap.has(lesson.code)) {
        subjectMap.set(lesson.code, {
          code: lesson.code,
          title: lesson.title,
          completed: 0,
          total: 0,
        });
      }
      const subj = subjectMap.get(lesson.code)!;
      subj.total += 1;

      const rec =
        lessonMap?.get(lesson.id) || csMap?.get(`${lesson.code}__${lesson.session}`);
      const hasAssign = rec
        ? hasStudentSubmittedAssignment(rec) || getRecordAssignmentScore(rec) !== null
        : false;
      const hasQuiz = rec
        ? (Number(rec.quizAttempts) || 0) > 0 || (Number(rec.bestQuizScore) || 0) > 0
        : false;

      const isDone =
        completionRule === 'assignment_and_quiz' ? hasAssign && hasQuiz : hasAssign;

      if (rec) {
        const qSc = Number(rec.bestQuizScore) || 0;
        const aSc = Number(getRecordAssignmentScore(rec)) || 0;
        totalScoreEarned += qSc + aSc;
      }

      if (isDone) {
        completedCount++;
        subj.completed += 1;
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

    // อัปเดตสถิติรายวิชา
    subjectMap.forEach((sb) => {
      const accKey = `${studentLevel}__${sb.code}`;
      if (!subjectAcc.has(accKey)) {
        subjectAcc.set(accKey, {
          level: studentLevel,
          code: sb.code,
          title: sb.title,
          sessionCount: sb.total,
          studentCount: 0,
          completeCount: 0,
          partialCount: 0,
          zeroCount: 0,
          sumPercent: 0,
        });
      }
      const acc = subjectAcc.get(accKey)!;
      acc.studentCount += 1;
      if (sb.total > 0 && sb.completed === sb.total) acc.completeCount += 1;
      else if (sb.completed === 0) acc.zeroCount += 1;
      else acc.partialCount += 1;
      acc.sumPercent += sb.total > 0 ? (sb.completed / sb.total) * 100 : 100;
    });

    // ตรวจสอบงานในครั้งที่ล็อคอยู่ (ระดับเดียวกัน) และงานในอีกระดับชั้น (กันกรณีระดับชั้นในรายชื่อผิด)
    const checkedIdSet = new Set(lessonsToCheck.map((l) => l.id));
    let extraOtherLessonCount = 0;
    const crossLevelRecs: StudentRecord[] = [];
    const allForStudent = studentAllRecordsList.get(norm) || [];

    allForStudent.forEach((r) => {
      const lid = String(r.lessonId || r.lessonid || '').trim();
      const hasAnyWork =
        hasStudentSubmittedAssignment(r) ||
        getRecordAssignmentScore(r) !== null ||
        (Number(r.bestQuizScore) || 0) > 0;
      if (!hasAnyWork) return;

      const recLevel =
        lessonLevelMap.get(lid) ||
        (r.level === 'm-ปลาย' ? 'm-ปลาย' : r.level === 'm-ton' ? 'm-ton' : null);

      if (recLevel && recLevel !== studentLevel) {
        crossLevelRecs.push(r);
      } else if (!checkedIdSet.has(lid)) {
        extraOtherLessonCount++;
      }
    });

    const crossLevelTarget: CourseLevel | null =
      crossLevelRecs.length > 0
        ? studentLevel === 'm-ton'
          ? 'm-ปลาย'
          : 'm-ton'
        : null;

    const crossLevelCoursesText = Array.from(
      new Set(
        crossLevelRecs
          .map((r) => `${r.courseCode || ''} ${r.session || ''}`.trim())
          .filter(Boolean)
      )
    )
      .slice(0, 3)
      .join(', ');

    // ระบบกันพลาด: สแกนหาชื่อเดียวกันที่ส่งงานไว้ในรหัสอื่น (กรณีเด็กกรอกรหัสผิด)
    const nameMismatchCandidates: MismatchedIdCandidate[] = [];
    const normName = normalizeThaiNameForMatch(displayName);
    if (normName.length >= 4) {
      const sameNameMap = recordsByNormName.get(normName);
      if (sameNameMap) {
        sameNameMap.forEach((bucket, otherNormId) => {
          if (otherNormId === norm) return;
          const submittedCnt = bucket.recs.filter(
            (r) =>
              hasStudentSubmittedAssignment(r) ||
              getRecordAssignmentScore(r) !== null ||
              (Number(r.bestQuizScore) || 0) > 0
          ).length;
          const sessionsText = bucket.recs
            .slice(0, 3)
            .map((r) => `${r.courseCode || ''} ${r.session || ''}`.trim())
            .filter(Boolean)
            .join(', ');
          nameMismatchCandidates.push({
            wrongStdId: bucket.rawId,
            wrongStdName: bucket.rawName,
            recordCount: bucket.recs.length,
            submittedCount: submittedCnt,
            sessionsText,
          });
        });
      }
    }

    const totalLessons = lessonsToCheck.length;
    const maxPossibleScore = totalLessons * 20;
    const missingCount = missingLessons.length;
    const submittedPercent =
      totalLessons > 0 ? Math.round((completedCount / totalLessons) * 100) : 100;

    rows.push({
      entry,
      level: studentLevel,
      stdId: entry.stdId,
      stdName: displayName,
      totalLessons,
      completedCount,
      missingCount,
      submittedPercent,
      neverSubmitted: totalLessons > 0 && completedCount === 0,
      neverLoggedIn: !studentAnyLoginSet.has(norm),
      totalScoreEarned: Number(totalScoreEarned.toFixed(2)),
      maxPossibleScore,
      missingLessons,
      subjectBreakdown: Array.from(subjectMap.values()),
      extraOtherLessonCount,
      crossLevelCount: crossLevelRecs.length,
      crossLevelTarget,
      crossLevelCoursesText,
      nameMismatchCandidates,
      manualStatus: String(entry.manualStatus || '').trim(),
      teacherNote: String(entry.teacherNote || '').trim(),
    });
  });

  const subjectStats: SubjectStatRow[] = Array.from(subjectAcc.values()).map((acc) => ({
    level: acc.level,
    code: acc.code,
    title: acc.title,
    sessionCount: acc.sessionCount,
    studentCount: acc.studentCount,
    completeCount: acc.completeCount,
    partialCount: acc.partialCount,
    zeroCount: acc.zeroCount,
    avgPercent: acc.studentCount > 0 ? Math.round(acc.sumPercent / acc.studentCount) : 0,
  }));

  return { rows, subjectStats };
}

function escapeCsvCell(val: string | number): string {
  const s = String(val ?? '');
  if (s.includes(',') || s.includes('"') || s.includes('\n')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function exportSubmissionReportToCsv(
  rows: StudentSubmissionReportRow[],
  meta: ReportExportMeta
): void {
  const bom = '\uFEFF';
  const levelLabel =
    meta.level === 'all' ? 'ทุกระดับชั้น' : meta.level === 'm-ton' ? 'ม.ต้น' : 'ม.ปลาย';

  const hasLevelColInCols = meta.columns.some((c) => c.label.includes('ระดับ'));

  const headers = [
    'ลำดับ',
    ...meta.columns.map((c) => c.label),
    ...(hasLevelColInCols ? [] : ['ระดับชั้น (ระบบ)']),
    'ส่งแล้ว (ครั้ง)',
    'ค้างส่ง (ครั้ง)',
    'ร้อยละการส่งงาน (%)',
    'รายการงานที่ค้างส่ง',
    'สถานะ (ครูกำหนด)',
    'หมายเหตุครู',
  ];

  const dataRows = rows.map((r, idx) => {
    const missingText =
      r.missingLessons.length === 0
        ? '-'
        : r.missingLessons.map((m) => `${m.code} ${m.session}`).join(' | ');

    const dynamicCells = meta.columns.map((c) => {
      const val = getRosterCellValue(r.entry, c.key);
      if (c.key === 'stdId') return `="${val}"`;
      return val || '-';
    });

    return [
      idx + 1,
      ...dynamicCells,
      ...(hasLevelColInCols ? [] : [r.level === 'm-ton' ? 'ม.ต้น' : 'ม.ปลาย']),
      r.completedCount,
      r.missingCount,
      `${r.submittedPercent}%`,
      missingText,
      r.manualStatus || 'ยังไม่กำหนด',
      r.teacherNote || '-',
    ]
      .map(escapeCsvCell)
      .join(',');
  });

  const csvContent =
    bom +
    [
      `"รายงานสถิติการส่งงานและตัด มส — ${meta.courseLabel} (${levelLabel}) ภาคเรียน ${meta.term}"`,
      `"ขอบเขต: ${meta.scopeLabel}"`,
      headers.map(escapeCsvCell).join(','),
      ...dataRows,
    ].join('\r\n');

  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `รายงานสถิติงานค้างและสถานะ_${levelLabel}_เทอม_${meta.term.replace(/\//g, '-')}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function buildLineReportText(
  rows: StudentSubmissionReportRow[],
  meta: ReportExportMeta
): string {
  const levelLabel =
    meta.level === 'all' ? 'ทุกระดับชั้น' : meta.level === 'm-ton' ? 'ม.ต้น' : 'ม.ปลาย';
  const targets = rows.filter((r) => r.missingCount > 0 || r.manualStatus !== '');
  if (targets.length === 0) {
    return `📢 แจ้งความคืบหน้าการส่งงาน (${levelLabel} เทอม ${meta.term})\nทุกคนส่งงานครบทุกครั้งแล้วค่ะ ยอดเยี่ยมมาก! 🎉`;
  }

  const lines = [
    `📢 สรุปรายชื่อการส่งงานและติดตามงานค้าง`,
    `ระดับ: ${levelLabel} | ภาคเรียน: ${meta.term}`,
    `รายวิชา: ${meta.courseLabel}`,
    `--------------------------------`,
  ];

  targets.forEach((r, idx) => {
    const statusTag = r.manualStatus ? ` [${r.manualStatus}]` : '';
    const lvlShort = r.level === 'm-ton' ? 'ม.ต้น' : 'ม.ปลาย';
    const missingText =
      r.missingLessons.length > 0
        ? `ค้าง ${r.missingCount} งาน: ${r.missingLessons.map((m) => `${m.code} (${m.session})`).join(', ')}`
        : 'ส่งครบแล้ว';
    lines.push(
      `${idx + 1}. ${r.stdName} (${r.stdId} · ${lvlShort})${statusTag}\n   • ส่งแล้ว ${r.completedCount}/${r.totalLessons} (${r.submittedPercent}%) | ${missingText}${r.teacherNote ? `\n   • หมายเหตุ: ${r.teacherNote}` : ''}`
    );
  });

  lines.push(`--------------------------------`);
  lines.push(`หากมีงานค้าง กรุณารีบเข้าส่งใบงานในระบบออนไลน์นะคะ`);
  return lines.join('\n');
}

export function getStatusBadgeClass(status: string): string {
  const s = status.trim();
  if (!s) return '';
  if (
    s.includes('หมดสิทธิ์') ||
    s.includes('มส') ||
    s.includes('ไม่ผ่าน') ||
    s.includes('พัก') ||
    s.includes('ลาออก')
  ) {
    return 'badge-fail';
  }
  if (s.includes('มีสิทธิ์') || s.includes('ผ่าน') || s.includes('ครบ')) {
    return 'badge-pass';
  }
  return 'badge-wait';
}

export function openPrintableSubmissionReportWindow(
  rows: StudentSubmissionReportRow[],
  meta: ReportExportMeta
): boolean {
  const win = window.open('', '_blank', 'width=1020,height=780');
  if (!win) return false;

  const levelLabel =
    meta.level === 'all'
      ? 'ทุกระดับชั้น (ม.ต้น และ ม.ปลาย)'
      : meta.level === 'm-ton'
        ? 'มัธยมศึกษาตอนต้น (ม.ต้น)'
        : 'มัธยมศึกษาตอนปลาย (ม.ปลาย)';
  const todayText = new Date().toLocaleDateString('th-TH', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });

  const extraCols = meta.columns.filter((c) => c.key !== 'stdId' && c.key !== 'stdName');

  const tableRowsHtml = rows
    .map((r, idx) => {
      const badgeCls = getStatusBadgeClass(r.manualStatus);
      const statusHtml = r.manualStatus
        ? `<span class="${badgeCls === 'badge-fail' ? 'badge-bad' : badgeCls === 'badge-pass' ? 'badge-ok' : 'badge-warn'}">${r.manualStatus}</span>`
        : '<span style="color:#64748b;">ยังไม่กำหนด</span>';

      const missingHtml =
        r.missingLessons.length === 0
          ? '<span style="color:#059669;">ส่งครบทุกครั้ง</span>'
          : r.missingLessons
              .map((m) => `• ${m.code} ${m.session}${m.attendedOnly ? ' (ยังไม่ส่งใบงาน)' : ''}`)
              .join('<br/>');

      const extraCellsHtml = extraCols
        .map((c) => `<td>${getRosterCellValue(r.entry, c.key) || '-'}</td>`)
        .join('');

      return `
        <tr>
          <td style="text-align:center;">${idx + 1}</td>
          <td style="font-family:monospace;font-weight:600;">${r.stdId}</td>
          <td>${r.stdName} <small style="color:#4f46e5;">(${r.level === 'm-ton' ? 'ม.ต้น' : 'ม.ปลาย'})</small>${r.teacherNote ? `<br/><small style="color:#64748b;">หมายเหตุ: ${r.teacherNote}</small>` : ''}</td>
          ${extraCellsHtml}
          <td style="text-align:center;">${r.completedCount} / ${r.totalLessons} (${r.submittedPercent}%)</td>
          <td style="text-align:center;font-weight:700;color:${r.missingCount > 0 ? '#be123c' : '#059669'};">${r.missingCount}</td>
          <td style="font-size:12px;line-height:1.45;">${missingHtml}</td>
          <td style="text-align:center;">${statusHtml}</td>
        </tr>
      `;
    })
    .join('');

  win.document.write(`<!doctype html>
<html lang="th">
<head>
  <meta charset="UTF-8" />
  <title>รายงานสถิติการส่งงานและสถานะนักศึกษา ภาคเรียน ${meta.term}</title>
  <link href="https://fonts.googleapis.com/css2?family=Noto+Sans+Thai:wght@400;500;600;700&display=swap" rel="stylesheet" />
  <style>
    * { box-sizing: border-box; font-family: 'Noto Sans Thai', sans-serif; }
    body { margin: 24px; color: #0f172a; font-size: 13px; }
    h1 { font-size: 18px; margin: 0 0 4px; text-align: center; }
    .sub { text-align: center; color: #475569; font-size: 13px; margin-bottom: 14px; }
    .meta-box { border: 1px solid #cbd5e1; background: #f8fafc; padding: 10px 14px; border-radius: 8px; margin-bottom: 14px; display: flex; justify-content: space-between; flex-wrap: wrap; gap: 8px; }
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
  <h1>รายงานสถิติการส่งงานและสถานะนักศึกษา</h1>
  <div class="sub">ศูนย์การเรียนชุมชน · ภาคเรียนที่ ${meta.term} · ${levelLabel}</div>
  <div class="meta-box">
    <div><strong>รายวิชา:</strong> ${meta.courseLabel}</div>
    <div><strong>ขอบเขตที่ตรวจ:</strong> ${meta.scopeLabel}</div>
    <div><strong>จำนวนในรายงาน:</strong> ${rows.length} คน</div>
    <div><strong>วันที่ออกรายงาน:</strong> ${todayText}</div>
  </div>
  <table>
    <thead>
      <tr>
        <th style="width:40px;">ที่</th>
        <th style="width:105px;">รหัสนักศึกษา</th>
        <th style="width:170px;">ชื่อ - นามสกุล</th>
        ${extraCols.map((c) => `<th>${c.label}</th>`).join('')}
        <th style="width:95px;">ส่งแล้ว</th>
        <th style="width:60px;">ค้างส่ง</th>
        <th>รายการครั้งที่ค้างส่ง</th>
        <th style="width:115px;">สถานะ (ครูกำหนด)</th>
      </tr>
    </thead>
    <tbody>
      ${tableRowsHtml || `<tr><td colspan="${7 + extraCols.length}" style="text-align:center;padding:16px;">ไม่มีข้อมูลนักศึกษาในเงื่อนไขที่เลือก</td></tr>`}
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

export function validateImportedStdId(rawId: string, rawCellBeforeSanitize = ''): string {
  if (/e\+/i.test(rawCellBeforeSanitize)) {
    return 'รหัสใน Excel ถูกย่อเป็น E+09 กรุณาตั้งค่ารูปแบบคอลัมน์เป็น "ข้อความ (Text)" ก่อนนำเข้า';
  }
  const res = validateStudentId(rawId);
  return res.valid ? '' : res.error;
}
