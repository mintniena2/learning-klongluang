import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { CourseLevel, CoursesByLevel, Lesson, StudentRecord } from '../types/classroom';
import {
  getRecordAssignmentScore,
  getTermAttendanceScore,
  normalizeStdId,
  sanitizeStudentIdInput,
  validateStudentId,
} from '../utils/cloudSync';
import {
  downloadInClassTemplateCsv,
  parseExcelOrCsvFile,
  parsePastedTableText,
  revalidateInClassRow,
  type ParsedInClassRow,
} from '../utils/excelImporter';

interface InClassModalProps {
  isOpen: boolean;
  onClose: () => void;
  courses: CoursesByLevel;
  currentLevel: CourseLevel;
  initialLessonId: string;
  initialStdId: string;
  initialStdName: string;
  records: StudentRecord[];
  uniqueStudentsList: { stdId: string; stdName: string }[];
  onRefreshCloud: () => Promise<void>;
  onUpsertRecords: (
    newOrUpdated: StudentRecord[],
    onProgress?: (done: number, total: number) => void
  ) => Promise<void>;
  onAlert: (message: string, title?: string) => void;
}

export const InClassModal: React.FC<InClassModalProps> = ({
  isOpen,
  onClose,
  courses,
  currentLevel,
  initialLessonId,
  initialStdId,
  initialStdName,
  records,
  uniqueStudentsList,
  onRefreshCloud,
  onUpsertRecords,
  onAlert,
}) => {
  const [authed, setAuthed] = useState(false);
  const [pwd, setPwd] = useState('');
  const [modeTab, setModeTab] = useState<'single' | 'excel'>('single');

  const [lessonId, setLessonId] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const [busy, setBusy] = useState(false);

  // Single-entry state
  const [stdId, setStdId] = useState('');
  const [stdName, setStdName] = useState('');
  const [score, setScore] = useState('');
  const [note, setNote] = useState('');
  const [lookupQuery, setLookupQuery] = useState('');
  const [lookupOpen, setLookupOpen] = useState(false);
  const scoreInputRef = useRef<HTMLInputElement | null>(null);
  const wasOpenRef = useRef(false);

  // Excel / Paste bulk import state
  const [pasteText, setPasteText] = useState('');
  const [importedRows, setImportedRows] = useState<ParsedInClassRow[]>([]);
  const [bulkNote, setBulkNote] = useState('');
  const [parseError, setParseError] = useState('');
  const [progressText, setProgressText] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!isOpen) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;
    setAuthed(false);
    setPwd('');
    setStatusMsg('');
    setParseError('');
    setProgressText('');
    setModeTab('single');
    setLessonId(initialLessonId || courses[currentLevel]?.[0]?.id || courses['m-ton']?.[0]?.id || '');
    setStdId(sanitizeStudentIdInput(initialStdId));
    setStdName(initialStdName);
    setScore('');
    setNote('');
    setLookupQuery('');
    setLookupOpen(false);
    setPasteText('');
    setImportedRows([]);
    setBulkNote('');
  }, [isOpen, initialLessonId, initialStdId, initialStdName, courses, currentLevel]);

  const lookupMatches = useMemo(() => {
    const trimmed = lookupQuery.trim();
    if (!trimmed) return [];
    const normQ = normalizeStdId(trimmed);
    const qLower = trimmed.toLowerCase();
    return uniqueStudentsList
      .filter((s) => {
        const sid = s.stdId.toLowerCase();
        const sname = s.stdName.toLowerCase();
        return sid.includes(qLower) || (normQ !== '' && normalizeStdId(sid).includes(normQ)) || sname.includes(qLower);
      })
      .slice(0, 10);
  }, [uniqueStudentsList, lookupQuery]);

  if (!isOpen) return null;

  const findTargetLesson = (): { lesson: Lesson; level: CourseLevel } | null => {
    for (const lvl of ['m-ton', 'm-ปลาย'] as CourseLevel[]) {
      const found = (courses[lvl] || []).find((l) => l.id === lessonId);
      if (found) return { lesson: found, level: lvl };
    }
    return null;
  };

  const buildInClassRecord = (
    targetLesson: Lesson,
    targetLevel: CourseLevel,
    cleanId: string,
    cleanName: string,
    totalScore: number,
    noteText: string
  ): StudentRecord => {
    const quizPart = Number((totalScore / 2).toFixed(2));
    const assignPart = Number((totalScore - quizPart).toFixed(2));
    const isPassed = totalScore >= 10;
    const existingTermAtt = getTermAttendanceScore(cleanId, records);
    const feedbackText = noteText.trim() ? `เรียนในชั้นเรียน (${noteText.trim()})` : 'เรียนในชั้นเรียน';
    const attendedTime = new Date().toLocaleString('th-TH') + ' (ในชั้นเรียน)';

    return {
      stdId: cleanId,
      stdName: cleanName,
      level: targetLevel,
      lessonId: targetLesson.id,
      courseCode: targetLesson.code,
      session: targetLesson.session,
      lessonTitle: `${targetLesson.title} (${targetLesson.code})`,
      attendedAt: attendedTime,
      quizAttempts: 2,
      bestQuizScore: quizPart,
      quizPassed: isPassed,
      assignmentAnswers: { inClass: true, classroomScore: totalScore },
      assignmentScore: assignPart,
      teacherFeedback: feedbackText,
      ...(existingTermAtt !== null ? { termAttendanceScore: existingTermAtt } : {}),
    };
  };

  const verifyPwd = async () => {
    if (pwd.trim() !== '954803') {
      onAlert('รหัสผ่านคุณครูไม่ถูกต้อง!');
      return;
    }
    setAuthed(true);
    await onRefreshCloud();
  };

  const handleSaveSingle = async () => {
    const idCheck = validateStudentId(stdId);
    if (!idCheck.valid) {
      onAlert(idCheck.error, 'รหัสนักศึกษาไม่ถูกต้อง');
      return;
    }
    if (!stdName.trim()) {
      onAlert('กรุณากรอกชื่อ-นามสกุลให้ครบถ้วน');
      return;
    }
    if (score === '' || isNaN(Number(score)) || Number(score) < 0 || Number(score) > 20) {
      onAlert('กรุณากรอกคะแนนในชั้นเรียนเป็นตัวเลขระหว่าง 0 ถึง 20');
      return;
    }

    const found = findTargetLesson();
    if (!found) {
      onAlert('ไม่พบข้อมูลบทเรียนที่เลือก');
      return;
    }

    setBusy(true);
    const rec = buildInClassRecord(
      found.lesson,
      found.level,
      idCheck.clean,
      stdName.trim(),
      Number(score),
      note
    );
    await onUpsertRecords([rec]);
    setBusy(false);

    setStatusMsg(
      `บันทึกคะแนนในชั้นเรียนของ ${rec.stdName} (${rec.stdId}) จำนวน ${score}/20 คะแนน ลงชีตเรียบร้อยแล้ว`
    );
    setStdId('');
    setStdName('');
    setScore('');
    setNote('');
  };

  const handleSelectFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setParseError('');
    setStatusMsg('');
    try {
      const parsed = await parseExcelOrCsvFile(file);
      if (parsed.length === 0) {
        setParseError('ไม่พบข้อมูลรายชื่อในไฟล์ที่เลือก กรุณาตรวจสอบว่าข้อมูลอยู่ในชีตแรกของ Excel');
      } else {
        setImportedRows(parsed);
      }
    } catch (err) {
      setParseError((err as Error).message || 'อ่านไฟล์ไม่สำเร็จ');
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleParsePasted = (textToParse: string) => {
    setParseError('');
    setStatusMsg('');
    const parsed = parsePastedTableText(textToParse);
    if (parsed.length === 0) {
      setParseError('ไม่พบแถวข้อมูลจากข้อความที่วาง กรุณาวางตารางที่มี รหัส ชื่อ-สกุล และคะแนน');
      return;
    }
    setImportedRows(parsed);
  };

  const updateImportedRow = (rowKey: string, patch: Partial<ParsedInClassRow>) => {
    setImportedRows((prev) =>
      prev.map((row) => (row.rowKey === rowKey ? revalidateInClassRow({ ...row, ...patch }) : row))
    );
  };

  const validImportRows = importedRows.filter((r) => !r.idError && !r.scoreError);
  const invalidImportRows = importedRows.filter((r) => r.idError || r.scoreError);

  const handleSaveBulkImport = async () => {
    if (validImportRows.length === 0) {
      onAlert('ยังไม่มีรายการที่ข้อมูลถูกต้องพร้อมบันทึก กรุณาตรวจสอบรหัสนักศึกษา (10 หลักขึ้นต้น 6) และคะแนน (0-20)');
      return;
    }
    const found = findTargetLesson();
    if (!found) {
      onAlert('ไม่พบข้อมูลบทเรียนที่เลือก');
      return;
    }

    setBusy(true);
    const recordsToSave = validImportRows.map((row) =>
      buildInClassRecord(
        found.lesson,
        found.level,
        row.stdId,
        row.stdName.trim(),
        Number(row.score),
        bulkNote
      )
    );

    await onUpsertRecords(recordsToSave, (done, total) => {
      setProgressText(`กำลังบันทึกลง Google Sheets (${done}/${total} คน)...`);
    });

    setBusy(false);
    setProgressText('');
    setStatusMsg(
      `นำเข้าและบันทึกคะแนนในชั้นเรียนสำเร็จทั้งหมด ${recordsToSave.length} คน (${found.lesson.code} ${found.lesson.session}) ลง Google Sheets เรียบร้อยแล้ว!`
    );
    setImportedRows(invalidImportRows);
    if (invalidImportRows.length === 0) {
      setPasteText('');
    }
  };

  const renderIdHint = (rawVal: string) => {
    if (!rawVal) {
      return (
        <div className="std-id-hint neutral">
          <span>
            <i className="fa-solid fa-circle-info"></i> ต้องขึ้นต้นด้วยเลข <strong>6</strong> และมี <strong>10 หลัก</strong>เท่านั้น
          </span>
          <span className="font-mono-num">0/10</span>
        </div>
      );
    }
    const res = validateStudentId(rawVal);
    if (res.valid) {
      return (
        <div className="std-id-hint valid">
          <span>
            <i className="fa-solid fa-circle-check"></i> รูปแบบรหัสนักศึกษาถูกต้อง
          </span>
          <span className="font-mono-num">10/10</span>
        </div>
      );
    }
    return (
      <div className="std-id-hint invalid">
        <span>
          <i className="fa-solid fa-circle-exclamation"></i> {res.error}
        </span>
        <span className="font-mono-num">{rawVal.length}/10</span>
      </div>
    );
  };

  return (
    <div className="modal active">
      <div
        className={`modal-content ${modeTab === 'excel' && authed ? 'modal-xl' : ''}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginBottom: '6px' }}>
          <h3 style={{ color: 'var(--pastel-purple)', margin: 0 }}>
            <i className="fa-solid fa-chalkboard-user"></i> สำหรับเรียนในชั้นเรียน
          </h3>
          <button type="button" className="btn btn-xs btn-secondary" disabled={busy} onClick={onClose}>
            <i className="fa-solid fa-xmark"></i> ปิด
          </button>
        </div>
        <p style={{ fontSize: '0.85rem', color: 'var(--text-muted)', marginBottom: '12px' }}>
          บันทึกคะแนนสำหรับนักศึกษาที่เข้าเรียนในชั้นเรียนกับครู (รองรับทั้งกรอกทีละคน และนำเข้าจาก Excel / วางตาราง)
        </p>

        {!authed ? (
          <div>
            <div className="input-group">
              <label>กรอกรหัสผ่านคุณครูเพื่อเปิดช่องกรอกคะแนน</label>
              <input
                type="password"
                value={pwd}
                onChange={(e) => setPwd(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') verifyPwd();
                }}
                placeholder="กรอกรหัสผ่านคุณครู"
              />
            </div>
            <div className="modal-actions-row">
              <button type="button" className="btn btn-secondary" onClick={onClose}>
                ยกเลิก
              </button>
              <button type="button" className="btn" onClick={verifyPwd}>
                <i className="fa-solid fa-unlock"></i> ยืนยันรหัสผ่าน
              </button>
            </div>
          </div>
        ) : (
          <div>
            {statusMsg && (
              <div
                style={{
                  background: 'var(--success-bg)',
                  color: '#065F46',
                  border: '1px solid #A7F3D0',
                  padding: '10px 12px',
                  borderRadius: '10px',
                  fontSize: '0.85rem',
                  marginBottom: '12px',
                }}
              >
                <i className="fa-solid fa-circle-check"></i> {statusMsg}
              </div>
            )}

            <div className="input-group">
              <label>รายวิชา และครั้งที่เรียน</label>
              <select value={lessonId} onChange={(e) => setLessonId(e.target.value)}>
                {(['m-ton', 'm-ปลาย'] as CourseLevel[]).map((lvl) => (
                  <optgroup key={lvl} label={lvl === 'm-ton' ? 'ระดับ ม.ต้น' : 'ระดับ ม.ปลาย'}>
                    {(courses[lvl] || []).map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.code} {l.title} - {l.session}
                        {l.isLocked ? ' (ล็อคออนไลน์)' : ''}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </div>

            {/* Segmented Switcher */}
            <div className="segmented-tabs">
              <button
                type="button"
                className={`segmented-tab-btn ${modeTab === 'single' ? 'active' : ''}`}
                onClick={() => setModeTab('single')}
              >
                <i className="fa-solid fa-user-plus"></i> กรอกรายบุคคล
              </button>
              <button
                type="button"
                className={`segmented-tab-btn ${modeTab === 'excel' ? 'active' : ''}`}
                onClick={() => setModeTab('excel')}
              >
                <i className="fa-solid fa-file-excel"></i> นำเข้าจาก Excel / วางตาราง
              </button>
            </div>

            {modeTab === 'single' ? (
              <div>
                <div className="std-lookup-wrap">
                  <label style={{ display: 'block', marginBottom: '6px', fontSize: '0.84rem', fontWeight: 600, color: 'var(--text-dark)' }}>
                    <i className="fa-solid fa-magnifying-glass" style={{ color: 'var(--pastel-purple)' }}></i> ค้นหาด่วนด้วยรหัสนักศึกษา หรือ ชื่อ
                  </label>
                  <div className="std-lookup-input-box">
                    <i className="fa-solid fa-magnifying-glass lookup-icon"></i>
                    <input
                      type="text"
                      value={lookupQuery}
                      placeholder="พิมพ์รหัส (เช่น 6912) หรือชื่อนักศึกษา..."
                      onFocus={() => setLookupOpen(true)}
                      onChange={(e) => {
                        setLookupQuery(e.target.value);
                        setLookupOpen(true);
                      }}
                    />
                    {lookupQuery && (
                      <button
                        type="button"
                        className="std-lookup-clear-btn"
                        onClick={() => {
                          setLookupQuery('');
                          setLookupOpen(false);
                        }}
                      >
                        <i className="fa-solid fa-xmark"></i>
                      </button>
                    )}
                  </div>
                  {lookupOpen && lookupQuery.trim().length > 0 && (
                    <div className="std-lookup-dropdown">
                      {lookupMatches.length > 0 ? (
                        lookupMatches.map((u) => {
                          const norm = normalizeStdId(u.stdId);
                          const existing = records.find(
                            (r) =>
                              normalizeStdId(r.stdId || r.stdid) === norm &&
                              String(r.lessonId || r.lessonid || '').trim() === lessonId
                          );
                          const badge = existing
                            ? `ในคาบนี้: ${(Number(existing.bestQuizScore) || 0) + (getRecordAssignmentScore(existing) ?? 0)}/20`
                            : null;
                          return (
                            <button
                              key={u.stdId}
                              type="button"
                              className="std-lookup-item"
                              onClick={() => {
                                setStdId(sanitizeStudentIdInput(u.stdId));
                                setStdName(u.stdName);
                                if (existing) {
                                  const qSc = Number(existing.bestQuizScore) || 0;
                                  const aSc = getRecordAssignmentScore(existing);
                                  setScore(aSc !== null ? String(qSc + aSc) : '');
                                } else {
                                  setScore('');
                                }
                                setLookupQuery('');
                                setLookupOpen(false);
                                setTimeout(() => scoreInputRef.current?.focus(), 50);
                              }}
                            >
                              <div>
                                <strong className="font-mono-num" style={{ color: 'var(--pastel-purple-dark)', fontSize: '0.9rem' }}>
                                  {u.stdId}
                                </strong>
                                <div style={{ fontSize: '0.84rem', color: 'var(--text-dark)' }}>{u.stdName || 'ไม่ระบุชื่อ'}</div>
                              </div>
                              {badge ? (
                                <span className="std-lookup-badge">{badge}</span>
                              ) : (
                                <span style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
                                  เลือก <i className="fa-solid fa-arrow-right"></i>
                                </span>
                              )}
                            </button>
                          );
                        })
                      ) : (
                        <div style={{ padding: '12px', fontSize: '0.84rem', color: 'var(--text-muted)', textAlign: 'center' }}>
                          ไม่พบรหัส &ldquo;{lookupQuery}&rdquo; ในรายชื่อเดิม
                        </div>
                      )}
                    </div>
                  )}
                </div>

                <div className="input-group">
                  <label>รหัสนักศึกษา (พิมพ์ครบ 10 หลักเพื่อดึงชื่ออัตโนมัติได้ทันที)</label>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={10}
                    value={stdId}
                    onChange={(e) => {
                      const cleanVal = sanitizeStudentIdInput(e.target.value);
                      setStdId(cleanVal);
                      if (cleanVal.length === 10) {
                        const norm = normalizeStdId(cleanVal);
                        const hit = uniqueStudentsList.find((u) => normalizeStdId(u.stdId) === norm);
                        if (hit) {
                          setStdName(hit.stdName);
                          const existing = records.find(
                            (r) =>
                              normalizeStdId(r.stdId || r.stdid) === norm &&
                              String(r.lessonId || r.lessonid || '').trim() === lessonId
                          );
                          if (existing) {
                            const qSc = Number(existing.bestQuizScore) || 0;
                            const aSc = getRecordAssignmentScore(existing);
                            if (aSc !== null) setScore(String(qSc + aSc));
                          }
                          setTimeout(() => scoreInputRef.current?.focus(), 50);
                        }
                      }
                    }}
                    placeholder="เช่น 6912345678"
                  />
                  {renderIdHint(stdId)}
                </div>

                <div className="input-group">
                  <label>ชื่อ - นามสกุล นักศึกษา</label>
                  <input
                    type="text"
                    value={stdName}
                    onChange={(e) => setStdName(e.target.value)}
                    placeholder="ชื่อ นามสกุล จริง"
                  />
                </div>

                <div className="input-group">
                  <label>คะแนนในชั้นเรียน (เต็ม 20 คะแนน)</label>
                  <input
                    ref={scoreInputRef}
                    type="number"
                    min={0}
                    max={20}
                    step={0.5}
                    value={score}
                    onChange={(e) => setScore(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !busy) handleSaveSingle();
                    }}
                    placeholder="กรอกคะแนน 0 - 20"
                  />
                  <small style={{ display: 'block', marginTop: '5px', color: 'var(--pastel-purple)', fontSize: '0.8rem' }}>
                    {score === '' || isNaN(Number(score)) || Number(score) < 0 || Number(score) > 20
                      ? 'ระบบจะแบ่งคะแนนเทียบเท่าแบบทดสอบ (10) + ใบงาน (10) เพื่อนำไปคำนวณรวมปลายภาคอัตโนมัติ'
                      : (() => {
                          const total = Number(score);
                          const quizPart = Number((total / 2).toFixed(2));
                          const assignPart = Number((total - quizPart).toFixed(2));
                          return `ระบบจะบันทึกเทียบเท่า: แบบทดสอบ ${quizPart}/10 + ใบงาน ${assignPart}/10 = รวม ${total}/20 คะแนน`;
                        })()}
                  </small>
                </div>

                <div className="input-group">
                  <label>หมายเหตุ / คำแนะนำเพิ่มเติม (ไม่บังคับ)</label>
                  <input
                    type="text"
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder="เช่น ตั้งใจเรียนดีมาก (ค่าเริ่มต้น: เรียนในชั้นเรียน)"
                  />
                </div>

                <div className="modal-actions-row">
                  <button type="button" className="btn btn-secondary" onClick={onClose}>
                    ปิดหน้าต่าง
                  </button>
                  <button type="button" className="btn" disabled={busy} onClick={handleSaveSingle}>
                    {busy ? (
                      <>
                        <i className="fa-solid fa-spinner fa-spin"></i> กำลังบันทึกลงชีต...
                      </>
                    ) : (
                      <>
                        <i className="fa-solid fa-cloud-arrow-up"></i> บันทึกคะแนนในชั้นเรียนลงชีต
                      </>
                    )}
                  </button>
                </div>
              </div>
            ) : (
              <div>
                <div className="excel-drop-zone">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginBottom: '10px' }}>
                    <div>
                      <strong style={{ fontSize: '0.92rem', color: 'var(--text-dark)' }}>
                        <i className="fa-solid fa-file-excel" style={{ color: '#059669' }}></i> นำเข้าไฟล์ Excel หรือวางตาราง
                      </strong>
                      <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: '2px' }}>
                        รองรับคอลัมน์: <strong>ชื่อ | สกุล | รหัสนักศึกษา | คะแนน (0-20)</strong> หรือ <strong>รหัส | ชื่อ-สกุล | คะแนน</strong>
                      </p>
                    </div>
                    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                      <button type="button" className="btn btn-xs btn-outline" onClick={downloadInClassTemplateCsv}>
                        <i className="fa-solid fa-download"></i> โหลดไฟล์ตัวอย่าง (.csv)
                      </button>
                      <button
                        type="button"
                        className="btn btn-xs"
                        style={{ background: '#059669' }}
                        onClick={() => fileInputRef.current?.click()}
                      >
                        <i className="fa-solid fa-folder-open"></i> เลือกไฟล์ Excel (.xlsx / .csv)
                      </button>
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept=".xlsx,.xls,.csv,.tsv,.txt"
                        style={{ display: 'none' }}
                        onChange={handleSelectFile}
                      />
                    </div>
                  </div>

                  <div className="input-group" style={{ marginBottom: '8px' }}>
                    <label style={{ fontSize: '0.8rem' }}>
                      หรือคัดลอกตารางจาก Excel / Google Sheets แล้ววาง (`Ctrl + V`) ในช่องด้านล่างนี้ได้เลย:
                    </label>
                    <textarea
                      rows={4}
                      value={pasteText}
                      onChange={(e) => setPasteText(e.target.value)}
                      onPaste={(e) => {
                        const pasted = e.clipboardData.getData('text');
                        if (pasted && pasted.trim()) {
                          setTimeout(() => handleParsePasted(pasted), 40);
                        }
                      }}
                      placeholder={`ตัวอย่างที่ก๊อปมาจาก Excel:\nสมชาย\tใจดี\t6912345678\t18\nสมหญิง\tรักเรียน\t6912345679\t16.5`}
                      style={{
                        fontFamily: 'IBM Plex Mono, Noto Sans Thai, monospace',
                        fontSize: '0.82rem',
                        background: 'white',
                      }}
                    />
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                    <button
                      type="button"
                      className="btn btn-xs"
                      disabled={!pasteText.trim()}
                      onClick={() => handleParsePasted(pasteText)}
                    >
                      <i className="fa-solid fa-wand-magic-sparkles"></i> ดึงข้อมูลจากข้อความที่วาง
                    </button>
                    {importedRows.length > 0 && (
                      <button
                        type="button"
                        className="btn btn-xs btn-secondary"
                        onClick={() => {
                          setImportedRows([]);
                          setPasteText('');
                          setParseError('');
                        }}
                      >
                        <i className="fa-solid fa-eraser"></i> ล้างตาราง
                      </button>
                    )}
                  </div>
                </div>

                {parseError && (
                  <div className="paste-warning-alert" style={{ marginTop: '10px' }}>
                    <span>
                      <i className="fa-solid fa-triangle-exclamation"></i> {parseError}
                    </span>
                  </div>
                )}

                {importedRows.length > 0 && (
                  <div style={{ marginTop: '12px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginBottom: '8px' }}>
                      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                        <span className="badge badge-pass">พร้อมบันทึก: {validImportRows.length} คน</span>
                        {invalidImportRows.length > 0 && (
                          <span className="badge badge-fail">ต้องแก้ไข: {invalidImportRows.length} คน</span>
                        )}
                      </div>
                      <input
                        type="text"
                        value={bulkNote}
                        onChange={(e) => setBulkNote(e.target.value)}
                        placeholder="หมายเหตุรวม (เช่น คาบเรียนวันที่ 14 ธ.ค.)"
                        style={{
                          padding: '6px 10px',
                          borderRadius: '9px',
                          border: '1px solid var(--border-soft)',
                          fontSize: '0.82rem',
                          width: '250px',
                          background: 'white',
                        }}
                      />
                    </div>

                    {progressText && (
                      <div
                        style={{
                          background: '#FAF5FF',
                          border: '1px solid var(--border-soft)',
                          padding: '8px 12px',
                          borderRadius: '10px',
                          fontSize: '0.82rem',
                          color: 'var(--pastel-purple)',
                          marginBottom: '8px',
                        }}
                      >
                        <i className="fa-solid fa-spinner fa-spin"></i> {progressText}
                      </div>
                    )}

                    <div className="table-container" style={{ maxHeight: '290px', overflowY: 'auto' }}>
                      <table>
                        <thead>
                          <tr>
                            <th style={{ width: '40px' }}>#</th>
                            <th>รหัสนักศึกษา (10 หลัก)</th>
                            <th>ชื่อ - นามสกุล</th>
                            <th style={{ width: '105px' }}>คะแนน (20)</th>
                            <th>สถานะ</th>
                            <th style={{ width: '52px' }}>ลบ</th>
                          </tr>
                        </thead>
                        <tbody>
                          {importedRows.map((row, idx) => {
                            const norm = normalizeStdId(row.stdId);
                            const alreadyExists =
                              !row.idError &&
                              records.some(
                                (r) =>
                                  normalizeStdId(r.stdId || r.stdid) === norm &&
                                  String(r.lessonId || r.lessonid || '').trim() === lessonId
                              );
                            const hasErr = Boolean(row.idError || row.scoreError);

                            return (
                              <tr key={row.rowKey}>
                                <td>{idx + 1}</td>
                                <td>
                                  <input
                                    type="text"
                                    inputMode="numeric"
                                    maxLength={10}
                                    value={row.stdId}
                                    onChange={(e) => updateImportedRow(row.rowKey, { stdId: e.target.value })}
                                    style={{
                                      width: '130px',
                                      padding: '5px 8px',
                                      borderRadius: '8px',
                                      border: `1px solid ${row.idError ? '#E11D48' : 'var(--border-soft)'}`,
                                      fontSize: '0.84rem',
                                    }}
                                  />
                                </td>
                                <td>
                                  <input
                                    type="text"
                                    value={row.stdName}
                                    onChange={(e) => updateImportedRow(row.rowKey, { stdName: e.target.value })}
                                    style={{
                                      width: '100%',
                                      minWidth: '150px',
                                      padding: '5px 8px',
                                      borderRadius: '8px',
                                      border: '1px solid var(--border-soft)',
                                      fontSize: '0.84rem',
                                    }}
                                  />
                                </td>
                                <td>
                                  <input
                                    type="number"
                                    min={0}
                                    max={20}
                                    step={0.5}
                                    value={row.score}
                                    onChange={(e) => updateImportedRow(row.rowKey, { score: e.target.value })}
                                    style={{
                                      width: '82px',
                                      padding: '5px 8px',
                                      borderRadius: '8px',
                                      border: `1px solid ${row.scoreError ? '#E11D48' : 'var(--border-soft)'}`,
                                      fontSize: '0.84rem',
                                    }}
                                  />
                                </td>
                                <td>
                                  {hasErr ? (
                                    <span className="badge badge-fail" style={{ fontSize: '0.7rem' }}>
                                      {row.idError || row.scoreError}
                                    </span>
                                  ) : alreadyExists ? (
                                    <span className="badge badge-wait" style={{ fontSize: '0.7rem' }}>
                                      มีข้อมูลเดิม (จะอัปเดตทับ)
                                    </span>
                                  ) : (
                                    <span className="badge badge-pass" style={{ fontSize: '0.7rem' }}>
                                      พร้อมบันทึก
                                    </span>
                                  )}
                                </td>
                                <td>
                                  <button
                                    type="button"
                                    className="btn btn-xs"
                                    style={{ background: 'var(--danger)' }}
                                    onClick={() =>
                                      setImportedRows((prev) => prev.filter((item) => item.rowKey !== row.rowKey))
                                    }
                                  >
                                    <i className="fa-solid fa-trash"></i>
                                  </button>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                <div className="modal-actions-row" style={{ marginTop: '14px' }}>
                  <button type="button" className="btn btn-secondary" disabled={busy} onClick={onClose}>
                    ปิดหน้าต่าง
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={busy || validImportRows.length === 0}
                    onClick={handleSaveBulkImport}
                  >
                    {busy ? (
                      <>
                        <i className="fa-solid fa-spinner fa-spin"></i> {progressText || 'กำลังนำเข้าข้อมูล...'}
                      </>
                    ) : (
                      <>
                        <i className="fa-solid fa-cloud-arrow-up"></i> บันทึกนำเข้าทั้งหมด ({validImportRows.length} คน) ลง Google Sheets
                      </>
                    )}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
