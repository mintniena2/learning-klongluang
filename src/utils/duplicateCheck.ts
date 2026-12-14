import type { StudentRecord } from '../types/classroom';
import {
  getRecordTrashKey,
  hasStudentSubmittedAssignment,
  normalizeStdId,
} from './cloudSync';

export interface SelfDuplicateMatch {
  taskA: number;
  taskB: number;
  similarity: number;
}

export interface PeerTaskDuplicate {
  peerStdId: string;
  peerStdName: string;
  taskIndex: number;
  similarity: number;
  peerText: string;
}

export interface PeerDuplicateReport {
  maxSimilarity: number;
  topPeerStdId: string;
  topPeerStdName: string;
  matches: PeerTaskDuplicate[];
}

function cleanTextForCompare(text: string): string {
  return String(text || '')
    .toLowerCase()
    .replace(/[\s\r\n\t.,/#!$%^&*;:{}=\-_`~()'"?؟]+/g, '')
    .trim();
}

function buildTrigrams(cleanStr: string): string[] {
  if (cleanStr.length < 3) return [cleanStr];
  const grams: string[] = [];
  for (let i = 0; i <= cleanStr.length - 3; i++) {
    grams.push(cleanStr.slice(i, i + 3));
  }
  return grams;
}

export function computeThaiSimilarity(textA: string, textB: string): number {
  const a = cleanTextForCompare(textA);
  const b = cleanTextForCompare(textB);
  if (!a || !b) return 0;
  if (a === b) return 100;
  if (a.length < 12 || b.length < 12) return 0;

  const gramsA = buildTrigrams(a);
  const gramsB = buildTrigrams(b);

  const countMap = new Map<string, number>();
  gramsA.forEach((g) => countMap.set(g, (countMap.get(g) || 0) + 1));

  let intersection = 0;
  gramsB.forEach((g) => {
    const cnt = countMap.get(g) || 0;
    if (cnt > 0) {
      intersection++;
      countMap.set(g, cnt - 1);
    }
  });

  const score = (2 * intersection) / (gramsA.length + gramsB.length);
  return Math.round(score * 100);
}

function extractAnswersMap(record: StudentRecord): Record<number, string> {
  let raw: unknown = record.assignmentAnswers ?? record.assignmentanswers ?? {};
  if (typeof raw === 'string' && raw.trim().startsWith('{')) {
    try {
      raw = JSON.parse(raw);
    } catch {
      // ignore
    }
  }
  const map: Record<number, string> = {};
  if (typeof raw === 'object' && raw !== null) {
    const obj = raw as Record<string, unknown>;
    if (obj.inClass) return {};
    Object.entries(obj).forEach(([k, v]) => {
      const idx = Number(k);
      if (!isNaN(idx)) {
        map[idx] = String(v ?? '').trim();
      }
    });
  }
  return map;
}

/**
 * ตรวจหานักศึกษาที่พิมพ์คำตอบซ้ำกันเองในข้อ 1, 2, 3 ของใบงานเดียวกัน
 */
export function findSelfDuplicateTaskPairs(
  answers: Record<number, string>
): SelfDuplicateMatch[] {
  const keys = Object.keys(answers)
    .map(Number)
    .filter((k) => !isNaN(k))
    .sort((a, b) => a - b);

  const matches: SelfDuplicateMatch[] = [];
  for (let i = 0; i < keys.length; i++) {
    for (let j = i + 1; j < keys.length; j++) {
      const idxA = keys[i];
      const idxB = keys[j];
      const textA = cleanTextForCompare(answers[idxA] || '');
      const textB = cleanTextForCompare(answers[idxB] || '');
      if (textA.length < 18 || textB.length < 18) continue;

      const sim = computeThaiSimilarity(answers[idxA] || '', answers[idxB] || '');
      if (sim >= 82) {
        matches.push({ taskA: idxA, taskB: idxB, similarity: sim });
      }
    }
  }
  return matches;
}

/**
 * เปรียบเทียบคำตอบของนักศึกษาทุกคนในครั้งเรียนเดียวกัน (lessonId เดียวกัน)
 */
export function buildDuplicateSummaryMap(
  records: StudentRecord[]
): Map<string, PeerDuplicateReport> {
  const resultMap = new Map<string, PeerDuplicateReport>();
  const byLesson = new Map<string, { rec: StudentRecord; normId: string; ans: Record<number, string> }[]>();

  records.forEach((rec) => {
    const lid = String(rec.lessonId || rec.lessonid || '').trim();
    const sid = String(rec.stdId || rec.stdid || '').trim();
    if (!lid || lid.startsWith('__') || !sid || sid.startsWith('__')) return;
    if (!hasStudentSubmittedAssignment(rec)) return;

    const ans = extractAnswersMap(rec);
    if (Object.keys(ans).length === 0) return;

    const list = byLesson.get(lid) || [];
    list.push({
      rec,
      normId: normalizeStdId(sid) || sid,
      ans,
    });
    byLesson.set(lid, list);
  });

  byLesson.forEach((entries) => {
    if (entries.length < 2) return;

    for (let i = 0; i < entries.length; i++) {
      const target = entries[i];
      const matches: PeerTaskDuplicate[] = [];

      for (let j = 0; j < entries.length; j++) {
        if (i === j) continue;
        const peer = entries[j];
        if (peer.normId === target.normId) continue;

        Object.entries(target.ans).forEach(([idxStr, targetText]) => {
          const taskIndex = Number(idxStr);
          const peerText = peer.ans[taskIndex] || '';
          const cleanT = cleanTextForCompare(targetText);
          const cleanP = cleanTextForCompare(peerText);
          if (cleanT.length < 30 || cleanP.length < 30) return;

          const sim = computeThaiSimilarity(targetText, peerText);
          if (sim >= 78) {
            matches.push({
              peerStdId: String(peer.rec.stdId || peer.rec.stdid || ''),
              peerStdName: String(peer.rec.stdName || peer.rec.stdname || 'ไม่ระบุชื่อ'),
              taskIndex,
              similarity: sim,
              peerText,
            });
          }
        });
      }

      if (matches.length > 0) {
        matches.sort((a, b) => b.similarity - a.similarity);
        const top = matches[0];
        resultMap.set(getRecordTrashKey(target.rec), {
          maxSimilarity: top.similarity,
          topPeerStdId: top.peerStdId,
          topPeerStdName: top.peerStdName,
          matches,
        });
      }
    }
  });

  return resultMap;
}
