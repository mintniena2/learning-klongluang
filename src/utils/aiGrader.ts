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
  return String(text || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function isLowEffortOrSpamAnswer(answer: string): boolean {
  const clean = answer.replace(/\s+/g, '');
  if (clean.length < 8) return true;
  if (/^(.)\1{4,}$/.test(clean)) return true;
  const spamPhrases = ['ไม่รู้', 'ไม่ทราบ', 'ไม่มี', 'จำไม่ได้', 'ขี้เกียจ', 'asdf', 'test', '...'];
  if (spamPhrases.some((p) => clean.toLowerCase() === p)) return true;
  return false;
}

function matchKeywordGroup(answerNorm: string, keywordGroup: string): boolean {
  const variants = keywordGroup
    .split('/')
    .map((v) => normalizeThaiForMatch(v))
    .filter(Boolean);
  return variants.some((v) => answerNorm.includes(v));
}

export function gradeWithKeywordsLocal(
  lesson: Lesson,
  record: StudentRecord
): AiGradeResult {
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

  tasks.forEach((_, idx) => {
    const ans = String(answersMap[idx] || '').trim();
    const ansNorm = normalizeThaiForMatch(ans);
    const rubric = rubrics[idx] || { keywords: [], guide: '' };
    const keywords = rubric.keywords || [];

    if (!ans) {
      perTask.push({
        taskIndex: idx,
        score: 0,
        maxScore: taskMax,
        matchedKeywords: [],
        missingKeywords: keywords,
        comment: 'ยังไม่ได้ตอบข้อนี้ค่ะ',
      });
      allMissing.push(...keywords);
      taskFeedbackParts.push(`ข้อ ${idx + 1} ยังไม่ได้ตอบค่ะ`);
      return;
    }

    if (isLowEffortOrSpamAnswer(ans)) {
      const lowScore = Number((taskMax * 0.2).toFixed(2));
      totalRaw += lowScore;
      perTask.push({
        taskIndex: idx,
        score: lowScore,
        maxScore: taskMax,
        matchedKeywords: [],
        missingKeywords: keywords,
        comment: 'คำตอบสั้นเกินไปหรือยังไม่ตรงประเด็น ควรอธิบายเพิ่มเติมนะคะ',
      });
      allMissing.push(...keywords);
      taskFeedbackParts.push(`ข้อ ${idx + 1} คำตอบสั้นเกินไป ควรอธิบายเพิ่มเติมนะคะ`);
      return;
    }

    if (keywords.length === 0) {
      const lengthFactor = ans.length >= 60 ? 0.9 : ans.length >= 25 ? 0.78 : 0.65;
      const sc = Number((taskMax * lengthFactor).toFixed(2));
      totalRaw += sc;
      const cmt = ans.length >= 40 ? 'ตอบได้ครบถ้วนดีค่ะ' : 'ควรขยายความรายละเอียดเพิ่มเติมนะคะ';
      perTask.push({
        taskIndex: idx,
        score: sc,
        maxScore: taskMax,
        matchedKeywords: [],
        missingKeywords: [],
        comment: cmt,
      });
      taskFeedbackParts.push(`ข้อ ${idx + 1} ${cmt}`);
      return;
    }

    const matched: string[] = [];
    const missing: string[] = [];
    keywords.forEach((kw) => {
      if (matchKeywordGroup(ansNorm, kw)) {
        matched.push(kw.split('/')[0]);
      } else {
        missing.push(kw.split('/')[0]);
      }
    });

    allMatched.push(...matched);
    allMissing.push(...missing);

    const ratio = matched.length / keywords.length;
    let scoreRatio = 0;
    if (ratio >= 0.8) scoreRatio = 1.0;
    else if (ratio >= 0.6) scoreRatio = 0.88;
    else if (ratio >= 0.4) scoreRatio = 0.72;
    else if (ratio > 0) scoreRatio = 0.52;
    else scoreRatio = ans.length >= 50 ? 0.45 : 0.25;

    const sc = Number((taskMax * scoreRatio).toFixed(2));
    totalRaw += sc;

    let taskComment = '';
    if (missing.length === 0) {
      taskComment = 'ตอบได้ตรงประเด็นครบถ้วนดีมากค่ะ';
      taskFeedbackParts.push(`ข้อ ${idx + 1} ตอบได้ครบถ้วนดีมากค่ะ`);
    } else if (matched.length > 0) {
      taskComment = `ตอบได้ตรงประเด็นเรื่อง ${matched.slice(0, 2).join(', ')} แล้ว (เสริมเรื่อง ${missing.slice(0, 2).join(', ')} จะดีมากค่ะ)`;
      taskFeedbackParts.push(`ข้อ ${idx + 1} ได้ใจความแล้ว ควรเสริมเรื่อง ${missing.slice(0, 2).join(', ')}`);
    } else {
      taskComment = 'ยังไม่พบคำสำคัญตามบทเรียน ควรทบทวนเนื้อหาเพิ่มเติมนะคะ';
      taskFeedbackParts.push(`ข้อ ${idx + 1} ยังไม่ตรงประเด็น ควรทบทวนเรื่อง ${missing.slice(0, 2).join(', ')}`);
    }

    perTask.push({
      taskIndex: idx,
      score: sc,
      maxScore: taskMax,
      matchedKeywords: matched,
      missingKeywords: missing,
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
  if (finalScore >= 8.5) {
    feedback = `คุณครูตรวจแล้วเก่งมากค่ะ! ตอบคำถามได้ครอบคลุมประเด็นสำคัญของบทเรียนครบถ้วน (${detailText}) รักษาความตั้งใจแบบนี้ต่อไปนะคะ`;
  } else if (finalScore >= 7) {
    feedback = `คุณครูตรวจแล้วทำได้ดีค่ะ (${detailText}) หากเสริมประเด็นที่ขาดอีกเล็กน้อยจะสมบูรณ์ยิ่งขึ้นนะคะ`;
  } else if (finalScore >= 5) {
    feedback =
      timing === 'late'
        ? `ส่งงานย้อนหลัง (เกณฑ์คะแนน 5-7 คะแนน) เนื้อหาพอใช้ค่ะ (${detailText}) ครั้งหน้าส่งให้ตรงกำหนดและอธิบายเพิ่มอีกนิดนะคะ`
        : `คุณครูตรวจแล้วพอใช้ค่ะ (${detailText}) ลองทบทวนอินโฟกราฟิกแล้วเติมประเด็นที่ขาดเพิ่มนะคะ`;
  } else {
    feedback = `คำตอบยังไม่ถูกต้องหรือสั้นเกินไปค่ะ (${detailText}) รบกวนนักศึกษาทบทวนอินโฟกราฟิกแล้วเรียบเรียงคำตอบให้ตรงคำถามมากขึ้นนะคะ คุณครูเป็นกำลังใจให้ค่ะ`;
  }

  const confidence: 'high' | 'medium' | 'low' =
    allMatched.length + allMissing.length === 0
      ? 'low'
      : finalScore >= 8 || finalScore <= 3
        ? 'high'
        : 'medium';

  return {
    score: finalScore,
    maxScore: 10,
    mode: 'keyword-only',
    submissionTiming: timing,
    matchedKeywords: uniqueMatched,
    missingKeywords: uniqueMissing,
    feedback,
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

  const payload = {
    lessonId: lesson.id,
    lessonTitle: `${lesson.code} ${lesson.title}`,
    session: lesson.session,
    submissionTiming: localBaseline.submissionTiming,
    stylePrompt: cms.aiStylePrompt || DEFAULT_CMS_SETTINGS.aiStylePrompt,
    tasks: tasks.map((t, idx) => ({
      taskIndex: idx,
      question: t,
      keywords: (rubrics[idx] && rubrics[idx].keywords) || [],
      guide: (rubrics[idx] && rubrics[idx].guide) || '',
      studentAnswer: answersMap[idx] || '',
    })),
  };

  const cloudRes = await postCloudPayloadWithResponse<CloudAiApiResponse>('aiGradeAssignment', payload);

  if (cloudRes.ok && cloudRes.data?.ok && cloudRes.data.result) {
    const r = cloudRes.data.result;
    let aiScore = Math.round(Math.min(10, Math.max(0, Number(r.score) || 0)) * 2) / 2;
    if (localBaseline.submissionTiming === 'late' && aiScore > 7) {
      aiScore = 7;
    }

    return {
      score: aiScore,
      maxScore: 10,
      mode: 'ai-hybrid',
      submissionTiming: localBaseline.submissionTiming,
      matchedKeywords: Array.isArray(r.matchedKeywords) ? r.matchedKeywords : localBaseline.matchedKeywords,
      missingKeywords: Array.isArray(r.missingKeywords) ? r.missingKeywords : localBaseline.missingKeywords,
      feedback: String(r.feedback || localBaseline.feedback),
      confidence: r.confidence || 'high',
      perTask:
        Array.isArray(r.perTask) && r.perTask.length > 0 ? r.perTask : localBaseline.perTask,
    };
  }

  let fallbackNote = 'ใช้ระบบวิเคราะห์คีย์เวิร์ดอัตโนมัติ (ยังไม่ได้เชื่อมต่อ Gemini API Key บน Apps Script)';
  if (cloudRes.data?.errorCode === 'NO_API_KEY') {
    fallbackNote = 'ใช้ระบบคีย์เวิร์ดอัตโนมัติ (กรุณาเพิ่ม GEMINI_API_KEY ใน Apps Script เพื่อเปิดโหมด AI เต็มรูปแบบ)';
  } else if (cloudRes.error) {
    fallbackNote = `ใช้ระบบคีย์เวิร์ดอัตโนมัติ (${cloudRes.error})`;
  }

  return {
    ...localBaseline,
    note: fallbackNote,
  };
}
