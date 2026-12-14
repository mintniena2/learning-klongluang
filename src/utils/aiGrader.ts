import { getLessonAssignmentRubrics } from '../data/assignmentRubricsData';
import type {
  AiGradeResult,
  AssignmentRubricItem,
  Lesson,
  PerTaskGradeResult,
  StudentRecord,
} from '../types/classroom';
import {
  DEFAULT_CMS_SETTINGS,
  loadCmsSettings,
  postCloudPayloadWithResponse,
} from './cloudSync';

const THAI_MONTH_MAP: Record<string, number> = {
  'ม.ค.': 1,
  'มกราคม': 1,
  'ก.พ.': 2,
  'กุมภาพันธ์': 2,
  'มี.ค.': 3,
  'มีนาคม': 3,
  'เม.ย.': 4,
  'เมษายน': 4,
  'พ.ค.': 5,
  'พฤษภาคม': 5,
  'มิ.ย.': 6,
  'มิถุนายน': 6,
  'ก.ค.': 7,
  'กรกฎาคม': 7,
  'ส.ค.': 8,
  'สิงหาคม': 8,
  'ก.ย.': 9,
  'กันยายน': 9,
  'ต.ค.': 10,
  'ตุลาคม': 10,
  'พ.ย.': 11,
  'พฤศจิกายน': 11,
  'ธ.ค.': 12,
  'ธันวาคม': 12,
};

// กลุ่มคำพ้อง / ภาษาพูดที่สื่อความหมายเดียวกัน ช่วยให้โหมดสำรองเข้าใจภาษาของนักศึกษาได้ดีขึ้น
const THAI_CONCEPT_SYNONYMS: string[][] = [
  ['อินเทอร์เน็ต', 'ออนไลน์', 'เน็ต', 'บนเว็บ', 'โซเชียล', 'มือถือ'],
  ['24 ชั่วโมง', 'ตลอดเวลา', 'ทั้งวัน', 'ทุกเวลา', 'ไม่จำกัดเวลา'],
  ['ลดต้นทุน', 'ประหยัด', 'ลดค่าใช้จ่าย', 'ไม่ต้องเช่าร้าน', 'ไม่ต้องมีหน้าร้าน', 'ลงทุนน้อย'],
  ['เข้าถึงลูกค้า', 'ลูกค้าเยอะ', 'ขายได้ทั่วประเทศ', 'หลายพื้นที่', 'ทั่วโลก', 'คนเห็นเยอะ'],
  ['เพิ่มรายได้', 'สร้างรายได้', 'ได้เงิน', 'กำไร', 'อาชีพเสริม', 'อาชีพหลัก', 'หาเงิน'],
  ['จัดส่ง', 'ส่งของ', 'ขนส่ง', 'พัสดุ', 'แจ้งเลข', 'เลขพัสดุ', 'แทร็กกิ้ง'],
  ['ขอโทษ', 'ขออภัย', 'รับผิดชอบ', 'ชดเชย', 'เปลี่ยนสินค้า', 'คืนเงิน', 'แก้ไขให้'],
  ['ใจเย็น', 'สุภาพ', 'รับฟัง', 'ไม่เถียง', 'ไม่โต้เถียง', 'พูดดี', 'พูดเพราะ'],
  ['รักษาความสัมพันธ์', 'ลูกค้าประจำ', 'ซื้อซ้ำ', 'ประทับใจ', 'เชื่อมั่น', 'ไว้ใจ', 'ระยะยาว'],
  ['อนุรักษ์', 'รักษาป่า', 'ปลูกป่า', 'ประหยัดน้ำ', 'ลดมลพิษ', 'ยั่งยืน', 'ไม่ทำลาย'],
  ['ประชาธิปไตย', 'นครรัฐ', 'เอเธนส์', 'ประชาชนมีส่วนร่วม', 'สิทธิเสรีภาพ'],
  ['อุปสงค์', 'ความต้องการซื้อ', 'คนซื้อน้อยลง', 'ซื้อลดลง', 'ประหยัดขึ้น'],
  ['อุปทาน', 'ผู้ผลิต', 'เสนอขาย', 'ผลิตเพิ่ม', 'อยากขายมากขึ้น'],
];

interface ResolvedStyleConfig {
  rawPrompt: string;
  teacherTitle: string;
  politeEnd: string;
  politeSoft: string;
  preferFemale: boolean;
}

function resolveTeacherStyle(stylePrompt?: string): ResolvedStyleConfig {
  const raw = String(stylePrompt || DEFAULT_CMS_SETTINGS.aiStylePrompt || '').trim();
  const wantsMale =
    /(?:ครับ|นะคะ?\s*ไม่ต้อง|ห้ามใช้\s*ค่ะ)/.test(raw) &&
    !/(?:ค่ะ|นะคะ|ห้ามใช้(?:คำว่า)?\s*ครับ)/.test(raw);

  const teacherMatch = raw.match(/แทนตัวเองว่า\s*["“']?([^"”'\s,]+)["”']?/);
  const teacherTitle = teacherMatch && teacherMatch[1] ? teacherMatch[1] : 'คุณครู';

  if (wantsMale) {
    return {
      rawPrompt: raw,
      teacherTitle,
      politeEnd: 'ครับ',
      politeSoft: 'นะครับ',
      preferFemale: false,
    };
  }

  return {
    rawPrompt: raw,
    teacherTitle,
    politeEnd: 'ค่ะ',
    politeSoft: 'นะคะ',
    preferFemale: true,
  };
}

function enforceStyleOnText(text: string, style: ResolvedStyleConfig): string {
  const s = String(text || '').trim();
  if (!s) return s;
  if (style.preferFemale) {
    return s
      .replace(/นะครับ/g, 'นะคะ')
      .replace(/ครับผม/g, 'ค่ะ')
      .replace(/ครับ/g, 'ค่ะ');
  }
  return s;
}

function toGregorianDate(day: number, month: number, rawYear: number): Date | null {
  if (!day || !month || !rawYear) return null;
  const year = rawYear > 2400 ? rawYear - 543 : rawYear;
  const d = new Date(year, month - 1, day, 23, 59, 59);
  return isNaN(d.getTime()) ? null : d;
}

function parseThaiOrIsoDate(text: string): Date | null {
  const s = String(text || '').trim();
  if (!s) return null;

  const isoMatch = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (isoMatch) {
    return toGregorianDate(Number(isoMatch[3]), Number(isoMatch[2]), Number(isoMatch[1]));
  }

  const slashMatch = s.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (slashMatch) {
    return toGregorianDate(Number(slashMatch[1]), Number(slashMatch[2]), Number(slashMatch[3]));
  }

  for (const [mName, mNum] of Object.entries(THAI_MONTH_MAP)) {
    const escaped = mName.replace(/\./g, '\\.');
    const regex = new RegExp(`(\\d{1,2})\\s*${escaped}\\s*(\\d{4})`);
    const hit = s.match(regex);
    if (hit) {
      return toGregorianDate(Number(hit[1]), mNum, Number(hit[2]));
    }
  }

  return null;
}

export function detectSubmissionTiming(
  lesson: Lesson,
  attendedAt?: string
): 'on-time' | 'late' | 'unknown' {
  const dueRef = lesson.dueDate
    ? parseThaiOrIsoDate(lesson.dueDate)
    : parseThaiOrIsoDate(lesson.session);

  if (!dueRef) return 'unknown';

  const submittedDate = attendedAt ? parseThaiOrIsoDate(attendedAt) : new Date();
  if (!submittedDate) return 'unknown';

  const deadline = new Date(dueRef.getTime() + 24 * 60 * 60 * 1000);
  return submittedDate.getTime() <= deadline.getTime() ? 'on-time' : 'late';
}

export function extractStudentAnswersMap(record: StudentRecord): Record<number, string> {
  let raw: unknown = record.assignmentAnswers ?? record.assignmentanswers ?? {};
  if (typeof raw === 'string' && raw.trim().startsWith('{')) {
    try {
      raw = JSON.parse(raw);
    } catch {
      // ignore
    }
  }
  const result: Record<number, string> = {};
  if (typeof raw === 'object' && raw !== null) {
    Object.entries(raw as Record<string, unknown>).forEach(([k, v]) => {
      const idx = Number(k);
      if (!isNaN(idx)) {
        result[idx] = String(v ?? '').trim();
      }
    });
  } else if (typeof raw === 'string' && raw.trim()) {
    result[0] = raw.trim();
  }
  return result;
}

function normalizeThaiForMatch(text: string): string {
  const thaiDigits = '๐๑๒๓๔๕๖๗๘๙';
  const converted = String(text || '').replace(/[๐-๙]/g, (d) => String(thaiDigits.indexOf(d)));
  return converted
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function isLowEffortOrSpamAnswer(answer: string, question = ''): boolean {
  const clean = answer.replace(/\s+/g, '');
  if (clean.length < 4) return true;
  if (/^(.)\1{4,}$/.test(clean)) return true;

  const spamPhrases = [
    'ไม่รู้',
    'ไม่ทราบ',
    'ไม่มี',
    'จำไม่ได้',
    'ขี้เกียจ',
    'ข้าม',
    'ไม่ตอบ',
    'asdf',
    'test',
    '...',
    '---',
  ];
  if (spamPhrases.some((p) => clean.toLowerCase() === p)) return true;

  const qNorm = normalizeThaiForMatch(question).replace(/\s+/g, '');
  if (clean.length >= 25 && qNorm.includes(clean.toLowerCase())) {
    return true;
  }
  return false;
}

function expandVariantsWithSynonyms(term: string): string[] {
  const norm = normalizeThaiForMatch(term);
  if (!norm) return [];
  const variants = new Set<string>([norm]);
  THAI_CONCEPT_SYNONYMS.forEach((group) => {
    if (group.some((g) => norm.includes(g) || g.includes(norm))) {
      group.forEach((g) => variants.add(g));
    }
  });
  return Array.from(variants);
}

function matchKeywordGroup(answerNorm: string, keywordGroup: string): boolean {
  const baseVariants = keywordGroup
    .split('/')
    .map((v) => normalizeThaiForMatch(v))
    .filter(Boolean);

  for (const base of baseVariants) {
    if (answerNorm.includes(base)) return true;
    const expanded = expandVariantsWithSynonyms(base);
    if (expanded.some((v) => answerNorm.includes(v))) return true;
  }
  return false;
}

/**
 * รวมกลุ่มคีย์เวิร์ดที่ซ้ำซ้อนกัน เพื่อไม่ให้หักคะแนนซ้ำจากการขาดคำความหมายใกล้เคียงกัน
 */
function deduplicateKeywordConcepts(keywords: string[]): string[] {
  const unique: string[] = [];
  const seenTokens = new Set<string>();

  keywords.forEach((kw) => {
    const parts = kw
      .split('/')
      .map((s) => normalizeThaiForMatch(s))
      .filter(Boolean);
    const hasOverlap = parts.some((p) => seenTokens.has(p));
    if (!hasOverlap) {
      unique.push(kw);
    }
    parts.forEach((p) => seenTokens.add(p));
  });

  return unique;
}

function buildLessonContextHints(lesson: Lesson, guideText: string): string[] {
  const combined = [
    lesson.title || '',
    guideText || '',
    ...(lesson.pages || []).map((pg) => `${pg.title || ''} ${pg.content || ''}`),
  ].join(' ');

  const rawTokens = combined
    .replace(/[^\u0E00-\u0E7Fa-zA-Z0-9\s]/g, ' ')
    .split(/\s+/)
    .map((t) => normalizeThaiForMatch(t))
    .filter((t) => t.length >= 3);

  const stopWords = new Set([
    'การ',
    'ความ',
    'และ',
    'หรือ',
    'ของ',
    'ที่',
    'ใน',
    'ได้',
    'ให้',
    'เช่น',
    'อย่าง',
    'เป็น',
    'คือ',
    'มี',
    'จะ',
    'ต้อง',
    'เรื่อง',
    'ข้อ',
    'ตอนที่',
    'บทเรียน',
    'นักศึกษา',
  ]);

  return Array.from(new Set(rawTokens.filter((t) => !stopWords.has(t)))).slice(0, 40);
}

function countRequestedItems(question: string): number {
  const m = question.match(/อย่างน้อย\s*(\d+)|มา\s*(\d+)\s*(?:ข้อ|วิธี|ตัวอย่าง|อย่าง|แห่ง|ทวีป|ประโยค|คำ)/);
  if (m) {
    const n = Number(m[1] || m[2]);
    if (n >= 2 && n <= 5) return n;
  }
  if (question.includes('5 ภูมิภาค')) return 5;
  return 1;
}

function estimateDistinctPointsInAnswer(answer: string): number {
  const byLinesOrBullets = answer
    .split(/\n+|(?:\s*\d+[.)]\s*)|(?:-\s+)/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 4);

  if (byLinesOrBullets.length >= 2) {
    return byLinesOrBullets.length;
  }

  const byConnectors = answer
    .split(/(?:,|\/|และ|เช่น|อีกทั้ง|นอกจากนี้|พร้อมทั้ง|ส่วน| รวมถึง)/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 4);

  if (byConnectors.length >= 2) {
    return byConnectors.length;
  }

  // ประโยคอธิบายยาวรวมกันหลายประโยค
  const spaceChunks = answer.split(/\s{2,}/).filter((s) => s.trim().length >= 6);
  if (spaceChunks.length >= 2) return spaceChunks.length;

  return answer.trim().length >= 35 ? 2 : 1;
}

export function gradeWithKeywordsLocal(
  lesson: Lesson,
  record: StudentRecord
): AiGradeResult {
  const cms = loadCmsSettings();
  const style = resolveTeacherStyle(cms.aiStylePrompt);

  const tasks = lesson.assignmentTasks || [];
  const rubrics: AssignmentRubricItem[] = getLessonAssignmentRubrics(lesson);
  const answersMap = extractStudentAnswersMap(record);
  const timing = detectSubmissionTiming(lesson, record.attendedAt || record.attendedat);

  const perTask: PerTaskGradeResult[] = [];
  const allMatched: string[] = [];
  const allMissing: string[] = [];
  const taskFeedbackParts: string[] = [];

  const taskMax = tasks.length > 0 ? Number((10 / tasks.length).toFixed(2)) : 10;
  let totalRaw = 0;

  tasks.forEach((questionText, idx) => {
    const ans = String(answersMap[idx] || '').trim();
    const ansNorm = normalizeThaiForMatch(ans);
    const rubric = rubrics[idx] || { keywords: [], guide: '' };
    const guidelineConcepts = deduplicateKeywordConcepts(rubric.keywords || []);
    const contextHints = buildLessonContextHints(lesson, rubric.guide || '');

    if (!ans) {
      perTask.push({
        taskIndex: idx,
        score: 0,
        maxScore: taskMax,
        matchedKeywords: [],
        missingKeywords: [],
        comment: `ยังไม่ได้ตอบข้อนี้${style.politeEnd}`,
      });
      taskFeedbackParts.push(`ข้อ ${idx + 1} ยังไม่ได้ตอบ${style.politeEnd}`);
      return;
    }

    if (isLowEffortOrSpamAnswer(ans, questionText)) {
      const lowScore = Number((taskMax * 0.2).toFixed(2));
      totalRaw += lowScore;
      const cmt = `คำตอบสั้นเกินไปหรือยังไม่ตรงคำถาม ควรเรียบเรียงคำตอบเพิ่มเติม${style.politeSoft}`;
      perTask.push({
        taskIndex: idx,
        score: lowScore,
        maxScore: taskMax,
        matchedKeywords: [],
        missingKeywords: guidelineConcepts.slice(0, 2).map((k) => k.split('/')[0]),
        comment: cmt,
      });
      taskFeedbackParts.push(`ข้อ ${idx + 1} คำตอบยังไม่ชัดเจน${style.politeSoft}`);
      return;
    }

    // ตรวจแนวคิดจากคีย์เวิร์ดแนวทาง + บริบทบทเรียน (ไม่บังคับต้องตรงคำ)
    const matched: string[] = [];
    const missing: string[] = [];
    guidelineConcepts.forEach((kw) => {
      if (matchKeywordGroup(ansNorm, kw)) {
        matched.push(kw.split('/')[0]);
      } else {
        missing.push(kw.split('/')[0]);
      }
    });

    const contextMatches = contextHints.filter((h) => ansNorm.includes(h));
    const requestedCount = countRequestedItems(questionText);
    const providedPoints = estimateDistinctPointsInAnswer(ans);
    const completenessRatio = requestedCount > 1 ? Math.min(1, providedPoints / requestedCount) : 1;

    // ตรวจความเข้าใจจากใจความจริง:
    // - ตอบสอดคล้องแนวคิด/บริบทบทเรียน และตอบครบตามสิ่งที่โจทย์ถาม -> ให้คะแนนเต็มได้แม้ไม่ตรงคำคีย์เวิร์ด
    const hasConceptualMatch = matched.length > 0 || contextMatches.length >= 2;
    const isSubstantiveOwnWords = ans.length >= 22 && contextMatches.length >= 1;
    const isConciseAccurate = ans.length >= 10 && matched.length >= 1;

    let scoreRatio = 0.7;
    if (hasConceptualMatch && completenessRatio >= 0.85) {
      // เข้าใจตรงประเด็นและตอบครบตามจุดประสงค์ -> เต็ม 100% ของข้อนั้น
      scoreRatio = 1.0;
    } else if (isSubstantiveOwnWords && completenessRatio >= 0.8) {
      // อธิบายด้วยภาษาของตนเองสอดคล้องเนื้อหาบทเรียน -> 95-100%
      scoreRatio = ans.length >= 45 ? 1.0 : 0.92;
    } else if (isConciseAccurate) {
      // ตอบสั้นกระชับแต่ตรงจุด -> 85-95%
      scoreRatio = completenessRatio >= 0.65 ? 0.92 : 0.8;
    } else if (ans.length >= 20) {
      // มีความพยายามอธิบายด้วยตนเองแม้ไม่ตรงคำแนวทาง -> ให้คะแนนตามเนื้อหา ไม่กดต่ำเกินจริง
      scoreRatio = ans.length >= 50 ? 0.82 : 0.72;
    } else {
      scoreRatio = 0.55;
    }

    const sc = Number((taskMax * scoreRatio).toFixed(2));
    totalRaw += sc;

    allMatched.push(...matched);
    // ไม่ยัดคีย์เวิร์ดที่ไม่ได้กล่าวถึงเป็นข้อบกพร่องหากได้คะแนนดีอยู่แล้ว
    const notableMissing = scoreRatio >= 0.9 ? [] : missing.slice(0, 2);
    allMissing.push(...notableMissing);

    let taskComment = '';
    if (scoreRatio >= 0.92) {
      taskComment = `เข้าใจถูกต้องและตอบได้ตรงประเด็นดีมาก${style.politeEnd}`;
      taskFeedbackParts.push(`ข้อ ${idx + 1} ตอบเข้าใจตรงประเด็นดีมาก${style.politeEnd}`);
    } else if (scoreRatio >= 0.75) {
      taskComment =
        notableMissing.length > 0
          ? `ตอบเข้าใจเนื้อหาได้ดีแล้ว${style.politeEnd} (เสริมประเด็น ${notableMissing[0]} อีกเล็กน้อยจะสมบูรณ์ยิ่งขึ้น${style.politeSoft})`
          : `ตอบได้เข้าใจดี${style.politeEnd} หากขยายความเพิ่มอีกนิดจะยอดเยี่ยมเลย${style.politeSoft}`;
      taskFeedbackParts.push(`ข้อ ${idx + 1} ตอบเข้าใจดี${style.politeEnd}`);
    } else {
      taskComment = `พอจับใจความได้บ้าง แต่ยังสั้นหรือไม่ครบประเด็นที่โจทย์ถาม ควรอธิบายเพิ่มเติม${style.politeSoft}`;
      taskFeedbackParts.push(`ข้อ ${idx + 1} ควรอธิบายรายละเอียดเพิ่มเติม${style.politeSoft}`);
    }

    perTask.push({
      taskIndex: idx,
      score: sc,
      maxScore: taskMax,
      matchedKeywords: matched,
      missingKeywords: notableMissing,
      comment: taskComment,
    });
  });

  let finalScore = Math.round(Math.min(10, Math.max(0, totalRaw)) * 2) / 2;

  if (timing === 'late') {
    if (finalScore > 7) finalScore = 7;
    else if (finalScore >= 4.5 && finalScore < 5) finalScore = 5;
  }

  const uniqueMatched = Array.from(new Set(allMatched));
  const uniqueMissing = Array.from(new Set(allMissing));
  const detailText = taskFeedbackParts.join(' | ');

  let feedback = '';
  if (finalScore >= 9) {
    feedback = `${style.teacherTitle}ตรวจแล้วเก่งมาก${style.politeEnd} นักศึกษาอธิบายได้เข้าใจและตรงตามจุดประสงค์ของคำถามครบถ้วน (${detailText}) รักษาความตั้งใจแบบนี้ต่อไป${style.politeSoft}`;
  } else if (finalScore >= 7) {
    feedback = `${style.teacherTitle}ตรวจแล้วทำได้ดี${style.politeEnd} (${detailText}) ตอบได้เข้าใจและตรงประเด็น${style.politeSoft}`;
  } else if (finalScore >= 5) {
    feedback =
      timing === 'late'
        ? `ส่งงานย้อนหลัง (เกณฑ์คะแนน 5-7 คะแนน) เนื้อหาเข้าใจดี${style.politeEnd} (${detailText}) ครั้งหน้าส่งให้ตรงกำหนด${style.politeSoft}`
        : `${style.teacherTitle}ตรวจแล้วพอใช้${style.politeEnd} (${detailText}) ลองทบทวนเนื้อหาแล้วอธิบายเพิ่มอีกนิด${style.politeSoft}`;
  } else {
    feedback = `คำตอบยังไม่ตรงประเด็นหรือสั้นเกินไป${style.politeEnd} (${detailText}) รบกวนนักศึกษาทบทวนเนื้อหาแล้วลองเรียบเรียงคำตอบใหม่อีกครั้ง${style.politeSoft} ${style.teacherTitle}เป็นกำลังใจให้${style.politeSoft}`;
  }

  const confidence: 'high' | 'medium' | 'low' =
    finalScore >= 8 || finalScore <= 3 ? 'high' : 'medium';

  return {
    score: finalScore,
    maxScore: 10,
    mode: 'keyword-only',
    submissionTiming: timing,
    matchedKeywords: uniqueMatched,
    missingKeywords: uniqueMissing,
    feedback: enforceStyleOnText(feedback, style),
    confidence,
    perTask,
  };
}

interface CloudAiApiResponse {
  ok?: boolean;
  mode?: string;
  errorCode?: string;
  error?: string;
  result?: {
    score: number;
    matchedKeywords: string[];
    missingKeywords: string[];
    feedback: string;
    confidence: 'high' | 'medium' | 'low';
    perTask?: PerTaskGradeResult[];
  };
}

export async function evaluateAssignmentWithAi(
  lesson: Lesson,
  record: StudentRecord
): Promise<AiGradeResult> {
  const localBaseline = gradeWithKeywordsLocal(lesson, record);
  const tasks = lesson.assignmentTasks || [];
  const rubrics = getLessonAssignmentRubrics(lesson);
  const answersMap = extractStudentAnswersMap(record);
  const cms = loadCmsSettings();
  const style = resolveTeacherStyle(cms.aiStylePrompt);

  // สรุปเนื้อหาบทเรียนสั้นๆ เพื่อประกอบเป็นแนวทางเมื่อข้อนั้นยังไม่ได้ระบุ guide ไว้
  const lessonSummary = (lesson.pages || [])
    .map((pg) => `${pg.title}: ${String(pg.content || '').slice(0, 220)}`)
    .join(' | ')
    .slice(0, 900);

  const payload = {
    lessonId: lesson.id,
    lessonTitle: `${lesson.code} ${lesson.title}`,
    session: lesson.session,
    submissionTiming: localBaseline.submissionTiming,
    stylePrompt: style.rawPrompt,
    tasks: tasks.map((t, idx) => {
      const baseGuide = (rubrics[idx] && rubrics[idx].guide) || '';
      return {
        taskIndex: idx,
        question: t,
        keywords: (rubrics[idx] && rubrics[idx].keywords) || [],
        guide: baseGuide || (lessonSummary ? `สาระสำคัญบทเรียน: ${lessonSummary}` : ''),
        studentAnswer: answersMap[idx] || '',
      };
    }),
  };

  const cloudRes = await postCloudPayloadWithResponse<CloudAiApiResponse>('aiGradeAssignment', payload);

  if (cloudRes.ok && cloudRes.data?.ok && cloudRes.data.result) {
    const r = cloudRes.data.result;
    let aiScore = Math.round(Math.min(10, Math.max(0, Number(r.score) || 0)) * 2) / 2;
    if (localBaseline.submissionTiming === 'late' && aiScore > 7) {
      aiScore = 7;
    }

    const cleanedPerTask = Array.isArray(r.perTask) && r.perTask.length > 0
      ? r.perTask.map((pt) => ({
          ...pt,
          comment: enforceStyleOnText(pt.comment || '', style),
        }))
      : localBaseline.perTask;

    return {
      score: aiScore,
      maxScore: 10,
      mode: 'ai-hybrid',
      submissionTiming: localBaseline.submissionTiming,
      matchedKeywords: Array.isArray(r.matchedKeywords) ? r.matchedKeywords : localBaseline.matchedKeywords,
      missingKeywords: Array.isArray(r.missingKeywords) ? r.missingKeywords : localBaseline.missingKeywords,
      feedback: enforceStyleOnText(String(r.feedback || localBaseline.feedback), style),
      confidence: r.confidence || 'high',
      perTask: cleanedPerTask,
    };
  }

  let fallbackNote = 'ใช้โหมดตรวจความหมายเบื้องต้นในเครื่อง (ยังไม่ได้เชื่อมต่อ Gemini API Key บน Apps Script)';
  if (cloudRes.data?.errorCode === 'NO_API_KEY') {
    fallbackNote = 'ใช้โหมดตรวจในเครื่อง (กรุณาเพิ่ม GEMINI_API_KEY ใน Apps Script เพื่อเปิดโหมด Gemini AI เต็มรูปแบบ)';
  } else if (cloudRes.error) {
    fallbackNote = `ใช้โหมดตรวจในเครื่อง (${cloudRes.error})`;
  }

  return {
    ...localBaseline,
    note: fallbackNote,
  };
}
