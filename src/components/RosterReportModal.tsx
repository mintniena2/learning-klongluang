import React, { useEffect, useMemo, useRef, useState } from 'react';
import type {
  CourseLevel,
  CoursesByLevel,
  RosterStudentEntry,
  StudentRecord,
} from '../types/classroom';
import {
  normalizeStdId,
  sanitizeStudentIdInput,
  validateStudentId,
} from '../utils/cloudSync';
import {
  buildLineWarningText,
  downloadRosterTemplateCsv,
  evaluateStudentReportRows,
  exportReportToCsv,
  openPrintableReportWindow,
  parsePastedRosterText,
  parseRosterExcelOrCsvFile,
  revalidateParsedRosterRow,
  type ParsedRosterRow,
  type ReportFilterOptions,
} from '../utils/rosterReport';

interface RosterReportModalProps {
  isOpen: boolean;
  onClose: () => void;
  courses: CoursesByLevel;
  records: StudentRecord[];
  roster: RosterStudentEntry[];
  onSaveRoster: (nextRoster: RosterStudentEntry[]) => Promise<void>;
  onAlert: (message: string, title?: string) => void;
}

const DEFAULT_TERMS = ['2/2569', '1/2569', '1/2570', '2/2570'];

export const RosterReportModal: React.FC<RosterReportModalProps> = ({
  isOpen,
  onClose,
  courses,
  records,
  roster,
  onSaveRoster,
  onAlert,
}) => {
  const [activeTab, setActiveTab] = useState<'report' | 'roster'>('report');
  const [selectedTerm, setSelectedTerm] = useState<string>('2/2569');
  const [customTermInput, setCustomTermInput] = useState<string>('');
  const [selectedLevel, setSelectedLevel] = useState<CourseLevel>('m-ton');

  // ตัวกรองหน้ารีพอร์ท
  const [courseFilter, setCourseFilter] = useState<string>('all');
  const [lessonScope, setLessonScope] = useState<'unlocked' | 'all'>('unlocked');
  const [completionRule, setCompletionRule] = useState<'assignment_or_inclass' | 'assignment_and_quiz'>(
    'assignment_or_inclass'
  );
  const [eligibilityMode, setEligibilityMode] = useState<'percent' | 'missing_count'>('percent');
  const [minPercent, setMinPercent] = useState<number>(60);
  const [maxMissingCount, setMaxMissingCount] = useState<number>(2);
  const [statusFilter, setStatusFilter] = useState<'all' | 'ineligible' | 'never_submitted' | 'warning' | 'complete'>('all');
  const [reportSearch, setReportSearch] = useState<string>('');
  const [copiedLineText, setCopiedLineText] = useState(false);

  // ส่วนนำเข้า / จัดการรายชื่อ
  const [pasteText, setPasteText] = useState('');
  const [parsedPreview, setParsedPreview] = useState<ParsedRosterRow[]>([]);
  const [parseError, setParseError] = useState('');
  const [manualId, setManualId] = useState('');
  const [manualName, setManualName] = useState('');
  const [manualGroup, setManualGroup] = useState('');
  const [rosterSearch, setRosterSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [statusBanner, setStatusBanner] = useState('');

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const wasOpenRef = useRef(false);

  const termOptions = useMemo(() => {
    const set = new Set<string>(DEFAULT_TERMS);
    roster.forEach((r) => {
      if (r.term) set.add(r.term);
    });
    return Array.from(set);
  }, [roster]);

  useEffect(() => {
    if (!isOpen) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;
    setStatusBanner('');
    setParseError('');
    setParsedPreview([]);
    setPasteText('');
    setCourseFilter('all');
    const hasRosterInDefault = roster.some(
      (r) => r.term === selectedTerm && r.level === selectedLevel
    );
    setActiveTab(hasRosterInDefault ? 'report' : 'roster');
  }, [isOpen, roster, selectedTerm, selectedLevel]);

  const rosterForSelection = useMemo(
    () =>
      roster
        .filter((r) => r.term === selectedTerm && r.level === selectedLevel)
        .sort((a, b) => a.stdId.localeCompare(b.stdId)),
    [roster, selectedTerm, selectedLevel]
  );

  const levelCoursesMeta = useMemo(() => {
    const list = courses[selectedLevel] || [];
    const map: Record<string, string> = {};
    list.forEach((l) => {
      if (!map[l.code]) map[l.code] = l.title;
    });
    return Object.entries(map);
  }, [courses, selectedLevel]);

  const lessonsToCheck = useMemo(() => {
    let list = courses[selectedLevel] || [];
    if (lessonScope === 'unlocked') {
      list = list.filter((l) => !l.isLocked);
    }
    if (courseFilter !== 'all') {
      list = list.filter((l) => l.code === courseFilter);
    }
    return list;
  }, [courses, selectedLevel, lessonScope, courseFilter]);

  const reportOptions: ReportFilterOptions = useMemo(
    () => ({
      completionRule,
      eligibilityMode,
      minPercent: Math.max(1, Math.min(100, Number(minPercent) || 60)),
      maxMissingCount: Math.max(1, Number(maxMissingCount) || 1),
    }),
    [completionRule, eligibilityMode, minPercent, maxMissingCount]
  );

  const reportRows = useMemo(
    () => evaluateStudentReportRows(rosterForSelection, lessonsToCheck, records, reportOptions),
    [rosterForSelection, lessonsToCheck, records, reportOptions]
  );

  const filteredReportRows = useMemo(() => {
    let list = reportRows;
    if (statusFilter === 'ineligible') {
      list = list.filter((r) => r.status === 'ineligible');
    } else if (statusFilter === 'never_submitted') {
      list = list.filter((r) => r.neverSubmitted);
    } else if (statusFilter === 'warning') {
      list = list.filter((r) => r.status === 'warning');
    } else if (statusFilter === 'complete') {
      list = list.filter((r) => r.status === 'complete');
    }

    const q = reportSearch.trim().toLowerCase();
    if (q) {
      list = list.filter(
        (r) =>
          r.stdId.toLowerCase().includes(q) ||
          r.stdName.toLowerCase().includes(q) ||
          r.groupName.toLowerCase().includes(q)
      );
    }
    return list;
  }, [reportRows, statusFilter, reportSearch]);

  const reportCounts = useMemo(() => {
    const total = reportRows.length;
    const ineligible = reportRows.filter((r) => r.status === 'ineligible').length;
    const warning = reportRows.filter((r) => r.status === 'warning').length;
    const complete = reportRows.filter((r) => r.status === 'complete').length;
    const neverSubmitted = reportRows.filter((r) => r.neverSubmitted).length;
    return { total, ineligible, warning, complete, neverSubmitted };
  }, [reportRows]);

  if (!isOpen) return null;

  const getExportMeta = () => {
    const courseName =
      courseFilter === 'all'
        ? 'ทุกรายวิชาที่เปิดสอน'
        : `${courseFilter} ${(levelCoursesMeta.find(([c]) => c === courseFilter)?.[1] || '')}`;
    const scopeLabel =
      lessonScope === 'unlocked'
        ? `เฉพาะครั้งที่เปิดสอนแล้ว (${lessonsToCheck.length} ครั้ง)`
        : `ทุกครั้งในหลักสูตร (${lessonsToCheck.length} ครั้ง)`;
    const ruleLabel =
      eligibilityMode === 'percent'
        ? `ส่งงานน้อยกว่า ${reportOptions.minPercent}% = หมดสิทธิ์สอบ`
        : `ค้างส่งตั้งแต่ ${reportOptions.maxMissingCount} ครั้งขึ้นไป = หมดสิทธิ์สอบ`;

    return {
      term: selectedTerm,
      level: selectedLevel,
      courseLabel: courseName,
      scopeLabel,
      ruleLabel,
    };
  };

  const upsertRosterEntries = async (incoming: RosterStudentEntry[], successMsg: string) => {
    const map = new Map<string, RosterStudentEntry>();
    roster.forEach((item) => {
      const k = `${item.term}__${item.level}__${normalizeStdId(item.stdId) || item.stdId}`;
      map.set(k, item);
    });
    incoming.forEach((item) => {
      const k = `${item.term}__${item.level}__${normalizeStdId(item.stdId) || item.stdId}`;
      map.set(k, item);
    });

    const nextRoster = Array.from(map.values());
    setBusy(true);
    await onSaveRoster(nextRoster);
    setBusy(false);
    setStatusBanner(successMsg);
  };

  const handleSelectRosterFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setParseError('');
    setStatusBanner('');
    try {
      const parsed = await parseRosterExcelOrCsvFile(file, selectedLevel);
      if (parsed.length === 0) {
        setParseError('ไม่พบข้อมูลรายชื่อในไฟล์ที่เลือก กรุณาตรวจสอบว่าข้อมูลอยู่ในชีตแรก');
      } else {
        setParsedPreview(parsed);
      }
    } catch (err) {
      setParseError((err as Error).message || 'อ่านไฟล์ไม่สำเร็จ');
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleParsePasted = (txt: string) => {
    setParseError('');
    setStatusBanner('');
    const parsed = parsePastedRosterText(txt, selectedLevel);
    if (parsed.length === 0) {
      setParseError('ไม่พบแถวข้อมูลจากข้อความที่วาง กรุณาวางตารางที่มี รหัสนักศึกษา และ ชื่อ-สกุล');
    } else {
      setParsedPreview(parsed);
    }
  };

  const validPreviewRows = parsedPreview.filter((r) => !r.idError);
  const invalidPreviewRows = parsedPreview.filter((r) => r.idError);

  const handleCommitImportedRoster = async () => {
    if (validPreviewRows.length === 0) {
      onAlert('ยังไม่มีรายการที่รหัสนักศึกษาและชื่อถูกต้องพร้อมบันทึกครับ');
      return;
    }
    const entries: RosterStudentEntry[] = validPreviewRows.map((row) => ({
      stdId: row.stdId,
      stdName: row.stdName.trim(),
      level: row.level,
      term: selectedTerm,
      groupName: row.groupName.trim(),
    }));
    await upsertRosterEntries(
      entries,
      `บันทึกรายชื่อนักศึกษาเข้าสู่เทอม ${selectedTerm} สำเร็จ ${entries.length} คน และซิงค์ขึ้นคลาวด์แล้ว!`
    );
    setParsedPreview(invalidPreviewRows);
    if (invalidPreviewRows.length === 0) {
      setPasteText('');
      setActiveTab('report');
    }
  };

  const handleAddSingleStudent = async () => {
    const idCheck = validateStudentId(manualId);
    if (!idCheck.valid) {
      onAlert(idCheck.error, 'รหัสนักศึกษาไม่ถูกต้อง');
      return;
    }
    if (!manualName.trim()) {
      onAlert('กรุณากรอกชื่อ-นามสกุลนักศึกษา');
      return;
    }
    await upsertRosterEntries(
      [
        {
          stdId: idCheck.clean,
          stdName: manualName.trim(),
          level: selectedLevel,
          term: selectedTerm,
          groupName: manualGroup.trim(),
        },
      ],
      `เพิ่ม "${manualName.trim()} (${idCheck.clean})" เข้าบัญชีรายชื่อเทอม ${selectedTerm} เรียบร้อย`
    );
    setManualId('');
    setManualName('');
    setManualGroup('');
  };

  const handleSeedFromExistingRecords = async () => {
    const map = new Map<string, RosterStudentEntry>();
    records.forEach((r) => {
      const rawId = String(r.stdId || r.stdid || '').trim();
      const rawName = String(r.stdName || r.stdname || '').trim();
      const lvl = (r.level === 'm-ปลาย' ? 'm-ปลาย' : 'm-ton') as CourseLevel;
      if (!rawId || rawId.startsWith('__') || lvl !== selectedLevel) return;
      const idCheck = validateStudentId(rawId);
      if (!idCheck.valid) return;
      const norm = normalizeStdId(idCheck.clean);
      if (!map.has(norm)) {
        map.set(norm, {
          stdId: idCheck.clean,
          stdName: rawName || 'ไม่ระบุชื่อ',
          level: selectedLevel,
          term: selectedTerm,
        });
      }
    });

    const list = Array.from(map.values());
    if (list.length === 0) {
      onAlert('ไม่พบข้อมูลนักศึกษาที่มีรหัสถูกต้องในระดับชั้นนี้จากประวัติการเรียน');
      return;
    }
    await upsertRosterEntries(
      list,
      `ดึงรายชื่อนักศึกษาที่เคยเข้าเรียนในระดับ ${selectedLevel === 'm-ton' ? 'ม.ต้น' : 'ม.ปลาย'} เข้าบัญชีเทอม ${selectedTerm} แล้ว ${list.length} คน (สามารถนำเข้า Excel เพิ่มคนที่ยังไม่เคยเข้าเรียนได้เลย)`
    );
  };

  const handleRemoveOneFromRoster = async (entry: RosterStudentEntry) => {
    const targetNorm = normalizeStdId(entry.stdId) || entry.stdId;
    const nextRoster = roster.filter(
      (r) =>
        !(
          r.term === entry.term &&
          r.level === entry.level &&
          (normalizeStdId(r.stdId) || r.stdId) === targetNorm
        )
    );
    setBusy(true);
    await onSaveRoster(nextRoster);
    setBusy(false);
    setStatusBanner(`นำชื่อ "${entry.stdName}" ออกจากบัญชีเทอม ${entry.term} แล้ว`);
  };

  const handleClearTermRoster = async () => {
    if (rosterForSelection.length === 0) return;
    if (
      !window.confirm(
        `ต้องการล้างรายชื่อนักศึกษาทั้งหมด (${rosterForSelection.length} คน) ในเทอม ${selectedTerm} ระดับ ${
          selectedLevel === 'm-ton' ? 'ม.ต้น' : 'ม.ปลาย'
        } ใช่หรือไม่? (ประวัติคะแนนสอบและใบงานจะไม่ถูกลบ)`
      )
    ) {
      return;
    }
    const nextRoster = roster.filter(
      (r) => !(r.term === selectedTerm && r.level === selectedLevel)
    );
    setBusy(true);
    await onSaveRoster(nextRoster);
    setBusy(false);
    setStatusBanner(`ล้างรายชื่อเทอม ${selectedTerm} (${selectedLevel === 'm-ton' ? 'ม.ต้น' : 'ม.ปลาย'}) เรียบร้อย`);
  };

  return (
    <div className="modal active">
      <div className="modal-content modal-xl" onClick={(e) => e.stopPropagation()}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '10px',
            marginBottom: '10px',
          }}
        >
          <div>
            <h3 style={{ color: 'var(--pastel-purple)', fontSize: '1.18rem' }}>
              <i className="fa-solid fa-clipboard-user"></i> ระบบรายชื่อนักศึกษาประจำเทอม &amp; รีพอร์ทงานค้าง / หมดสิทธิ์สอบ
            </h3>
            <p style={{ fontSize: '0.84rem', color: 'var(--text-muted)', marginTop: '2px' }}>
              นำเข้ารายชื่อนักศึกษาแต่ละเทอม เพื่อเช็คยอดงานค้าง รายชื่อคนไม่ส่งงาน และคัดกรองผู้หมดสิทธิ์สอบ
            </p>
          </div>
          <button type="button" className="btn btn-sm btn-secondary" disabled={busy} onClick={onClose}>
            <i className="fa-solid fa-xmark"></i> ปิดหน้าต่าง
          </button>
        </div>

        {/* แถบเลือกเทอม และ ระดับชั้น */}
        <div
          className="cms-subcard"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
            gap: '10px',
            alignItems: 'end',
            marginBottom: '12px',
          }}
        >
          <div className="input-group" style={{ marginBottom: 0 }}>
            <label>ภาคเรียน (เทอม)</label>
            <div style={{ display: 'flex', gap: '6px' }}>
              <select
                value={selectedTerm}
                onChange={(e) => setSelectedTerm(e.target.value)}
                style={{ flex: 1 }}
              >
                {termOptions.map((t) => (
                  <option key={t} value={t}>
                    ภาคเรียนที่ {t}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="input-group" style={{ marginBottom: 0 }}>
            <label>เพิ่มเทอมใหม่ (ถ้าไม่มีในตัวเลือก)</label>
            <div style={{ display: 'flex', gap: '6px' }}>
              <input
                type="text"
                value={customTermInput}
                onChange={(e) => setCustomTermInput(e.target.value)}
                placeholder="เช่น 1/2570"
              />
              <button
                type="button"
                className="btn btn-sm btn-outline"
                disabled={!customTermInput.trim()}
                onClick={() => {
                  const clean = customTermInput.trim();
                  if (clean) {
                    setSelectedTerm(clean);
                    setCustomTermInput('');
                  }
                }}
              >
                ใช้เทอมนี้
              </button>
            </div>
          </div>

          <div className="input-group" style={{ marginBottom: 0 }}>
            <label>ระดับชั้นที่ตรวจสอบ</label>
            <select
              value={selectedLevel}
              onChange={(e) => {
                setSelectedLevel(e.target.value as CourseLevel);
                setCourseFilter('all');
              }}
            >
              <option value="m-ton">มัธยมศึกษาตอนต้น (ม.ต้น)</option>
              <option value="m-ปลาย">มัธยมศึกษาตอนปลาย (ม.ปลาย)</option>
            </select>
          </div>
        </div>

        {statusBanner && (
          <div
            style={{
              background: 'var(--success-bg)',
              border: '1px solid #A7F3D0',
              color: '#065F46',
              padding: '10px 14px',
              borderRadius: '12px',
              fontSize: '0.84rem',
              fontWeight: 600,
              marginBottom: '12px',
            }}
          >
            <i className="fa-solid fa-circle-check"></i> {statusBanner}
          </div>
        )}

        <div className="cms-tabs">
          <button
            type="button"
            className={`cms-tab-btn ${activeTab === 'report' ? 'active' : ''}`}
            onClick={() => setActiveTab('report')}
          >
            <i className="fa-solid fa-chart-column"></i> 1. รีพอร์ทงานค้าง &amp; หมดสิทธิ์สอบ ({rosterForSelection.length} คน)
          </button>
          <button
            type="button"
            className={`cms-tab-btn ${activeTab === 'roster' ? 'active' : ''}`}
            onClick={() => setActiveTab('roster')}
          >
            <i className="fa-solid fa-users-gear"></i> 2. นำเข้า / แก้ไขรายชื่อประจำเทอม ({rosterForSelection.length})
          </button>
        </div>

        {/* ============================================================
            TAB 1: รีพอร์ทงานค้าง & หมดสิทธิ์สอบ
           ============================================================ */}
        {activeTab === 'report' && (
          <div>
            {rosterForSelection.length === 0 ? (
              <div
                style={{
                  textAlign: 'center',
                  padding: '32px 18px',
                  background: '#F8FAFC',
                  border: '1.5px dashed var(--border-soft)',
                  borderRadius: '16px',
                }}
              >
                <i className="fa-solid fa-users-slash" style={{ fontSize: '2.2rem', color: '#94A3B8', marginBottom: '10px' }}></i>
                <h4 style={{ fontSize: '1.04rem', color: 'var(--text-dark)', marginBottom: '6px' }}>
                  ยังไม่มีรายชื่อนักศึกษาในภาคเรียน {selectedTerm} ({selectedLevel === 'm-ton' ? 'ม.ต้น' : 'ม.ปลาย'})
                </h4>
                <p style={{ fontSize: '0.85rem', color: 'var(--text-muted)', marginBottom: '14px' }}>
                  กรุณานำเข้ารายชื่อนักศึกษาจาก Excel หรือวางรายชื่อก่อน เพื่อให้ระบบเปรียบเทียบว่าใครยังไม่ส่งงานครับ
                </p>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setActiveTab('roster')}
                >
                  <i className="fa-solid fa-file-excel"></i> ไปหน้า "นำเข้ารายชื่อนักศึกษา"
                </button>
              </div>
            ) : (
              <div>
                {/* ตั้งค่าเงื่อนไขการคิดงานค้าง และ เกณฑ์หมดสิทธิ์สอบ */}
                <div className="cms-subcard" style={{ marginBottom: '14px' }}>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '10px' }}>
                    <div className="input-group" style={{ marginBottom: 0 }}>
                      <label>ตรวจรายวิชา</label>
                      <select value={courseFilter} onChange={(e) => setCourseFilter(e.target.value)}>
                        <option value="all">-- ทุกวิชาในระดับชั้นนี้ --</option>
                        {levelCoursesMeta.map(([code, title]) => (
                          <option key={code} value={code}>
                            {code} - {title}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="input-group" style={{ marginBottom: 0 }}>
                      <label>ขอบเขตครั้งเรียนที่นำมาคิด</label>
                      <select
                        value={lessonScope}
                        onChange={(e) => setLessonScope(e.target.value as 'unlocked' | 'all')}
                      >
                        <option value="unlocked">เฉพาะครั้งที่เปิดสอนแล้ว (ไม่ล็อค)</option>
                        <option value="all">ทุกครั้งในหลักสูตร (รวมที่ล็อคอยู่)</option>
                      </select>
                    </div>

                    <div className="input-group" style={{ marginBottom: 0 }}>
                      <label>เงื่อนไขถือว่า "ส่งงานแล้ว"</label>
                      <select
                        value={completionRule}
                        onChange={(e) =>
                          setCompletionRule(
                            e.target.value as 'assignment_or_inclass' | 'assignment_and_quiz'
                          )
                        }
                      >
                        <option value="assignment_or_inclass">ส่งใบงาน / มีคะแนนในคาบแล้ว</option>
                        <option value="assignment_and_quiz">ต้องส่งใบงาน + สอบท้ายบทแล้ว</option>
                      </select>
                    </div>

                    <div className="input-group" style={{ marginBottom: 0 }}>
                      <label>เกณฑ์ตัดสิน "หมดสิทธิ์สอบ"</label>
                      <div style={{ display: 'flex', gap: '6px' }}>
                        <select
                          value={eligibilityMode}
                          onChange={(e) =>
                            setEligibilityMode(e.target.value as 'percent' | 'missing_count')
                          }
                          style={{ flex: 1 }}
                        >
                          <option value="percent">ส่งงานน้อยกว่า (%)</option>
                          <option value="missing_count">ค้างส่งตั้งแต่ (ครั้ง)</option>
                        </select>
                        {eligibilityMode === 'percent' ? (
                          <input
                            type="number"
                            min={10}
                            max={100}
                            value={minPercent}
                            onChange={(e) => setMinPercent(Number(e.target.value))}
                            style={{ width: '76px', textAlign: 'center' }}
                            title="ร้อยละขั้นต่ำที่มีสิทธิ์สอบ"
                          />
                        ) : (
                          <input
                            type="number"
                            min={1}
                            max={30}
                            value={maxMissingCount}
                            onChange={(e) => setMaxMissingCount(Number(e.target.value))}
                            style={{ width: '76px', textAlign: 'center' }}
                            title="จำนวนครั้งที่ค้างขึ้นไป"
                          />
                        )}
                      </div>
                    </div>
                  </div>
                  <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: '8px' }}>
                    <i className="fa-solid fa-circle-info" style={{ color: 'var(--pastel-purple)' }}></i>{' '}
                    กำลังตรวจงานทั้งหมด <strong>{lessonsToCheck.length} ครั้ง</strong> | เกณฑ์หมดสิทธิ์สอบ:{' '}
                    <strong style={{ color: '#BE123C' }}>
                      {eligibilityMode === 'percent'
                        ? `ส่งงานต่ำกว่า ${reportOptions.minPercent}%`
                        : `ค้างส่งตั้งแต่ ${reportOptions.maxMissingCount} ครั้งขึ้นไป`}
                    </strong>
                  </div>
                </div>

                {/* การ์ดสรุปยอด 4 ช่อง */}
                <div className="score-breakdown-grid" style={{ marginBottom: '14px' }}>
                  <div className="score-pill-box purple">
                    <span>นักศึกษาในเทอมนี้</span>
                    <strong className="font-mono-num">{reportCounts.total} คน</strong>
                  </div>
                  <div className="score-pill-box teal">
                    <span>ส่งงานครบแล้ว</span>
                    <strong className="font-mono-num" style={{ color: 'var(--success)' }}>
                      {reportCounts.complete} คน
                    </strong>
                  </div>
                  <div className="score-pill-box orange">
                    <span>ค้างงาน (ยังมีสิทธิ์สอบ)</span>
                    <strong className="font-mono-num" style={{ color: 'var(--warning)' }}>
                      {reportCounts.warning} คน
                    </strong>
                  </div>
                  <div className="score-pill-box pink" style={{ background: '#FFF1F2' }}>
                    <span>เข้าข่าย "หมดสิทธิ์สอบ"</span>
                    <strong className="font-mono-num" style={{ color: '#BE123C' }}>
                      {reportCounts.ineligible} คน{' '}
                      <small style={{ fontWeight: 500, fontSize: '0.74rem' }}>
                        (ไม่ส่งเลย {reportCounts.neverSubmitted})
                      </small>
                    </strong>
                  </div>
                </div>

                {/* ตัวกรองสถานะ + ปุ่ม Export */}
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: '8px',
                    marginBottom: '10px',
                  }}
                >
                  <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                    {[
                      { id: 'all', label: `ทั้งหมด (${reportCounts.total})` },
                      { id: 'ineligible', label: `🚫 หมดสิทธิ์สอบ (${reportCounts.ineligible})` },
                      { id: 'never_submitted', label: `😶 ไม่ส่งเลย 0 งาน (${reportCounts.neverSubmitted})` },
                      { id: 'warning', label: `⚠️ มีงานค้าง (${reportCounts.warning})` },
                      { id: 'complete', label: `✅ ส่งครบ (${reportCounts.complete})` },
                    ].map((chip) => (
                      <button
                        key={chip.id}
                        type="button"
                        className={`btn btn-xs ${statusFilter === chip.id ? '' : 'btn-outline'}`}
                        style={
                          statusFilter === chip.id && chip.id === 'ineligible'
                            ? { background: '#E11D48' }
                            : undefined
                        }
                        onClick={() => setStatusFilter(chip.id as typeof statusFilter)}
                      >
                        {chip.label}
                      </button>
                    ))}
                  </div>

                  <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="btn btn-xs"
                      style={{ background: '#059669' }}
                      onClick={() => exportReportToCsv(filteredReportRows, getExportMeta())}
                    >
                      <i className="fa-solid fa-file-excel"></i> ส่งออก Excel (.csv)
                    </button>
                    <button
                      type="button"
                      className="btn btn-xs"
                      style={{ background: '#0F172A' }}
                      onClick={() => {
                        const ok = openPrintableReportWindow(filteredReportRows, getExportMeta());
                        if (!ok) {
                          onAlert('เบราว์เซอร์บล็อกหน้าต่างป๊อปอัป กรุณาอนุญาต Pop-up เพื่อพิมพ์รายงานครับ');
                        }
                      }}
                    >
                      <i className="fa-solid fa-print"></i> พิมพ์ / PDF ใบประกาศ
                    </button>
                    <button
                      type="button"
                      className="btn btn-xs btn-outline"
                      onClick={async () => {
                        const text = buildLineWarningText(filteredReportRows, getExportMeta());
                        try {
                          await navigator.clipboard.writeText(text);
                          setCopiedLineText(true);
                          setTimeout(() => setCopiedLineText(false), 2500);
                        } catch {
                          onAlert('คัดลอกอัตโนมัติไม่สำเร็จ');
                        }
                      }}
                    >
                      <i className="fa-brands fa-line" style={{ color: '#059669' }}></i>{' '}
                      {copiedLineText ? 'คัดลอกข้อความเตือนแล้ว!' : 'คัดลอกแจ้งเตือนส่ง LINE'}
                    </button>
                  </div>
                </div>

                <div className="input-group" style={{ marginBottom: '8px' }}>
                  <input
                    type="text"
                    value={reportSearch}
                    onChange={(e) => setReportSearch(e.target.value)}
                    placeholder="ค้นหารหัส / ชื่อนักศึกษา / กลุ่มเรียนในรีพอร์ท..."
                  />
                </div>

                <div className="table-container" style={{ maxHeight: '390px', overflowY: 'auto' }}>
                  <table>
                    <thead>
                      <tr>
                        <th style={{ width: '40px' }}>#</th>
                        <th>รหัส / ชื่อนักศึกษา</th>
                        <th>ส่งแล้ว</th>
                        <th>ค้างส่ง</th>
                        <th>รายการงานที่ค้าง</th>
                        <th>สถานะสิทธิ์สอบ</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredReportRows.length === 0 ? (
                        <tr>
                          <td colSpan={6} style={{ textAlign: 'center', padding: '18px', color: 'var(--text-muted)' }}>
                            ไม่พบรายชื่อนักศึกษาตามตัวกรองที่เลือก
                          </td>
                        </tr>
                      ) : (
                        filteredReportRows.map((row, idx) => (
                          <tr
                            key={row.stdId}
                            style={row.status === 'ineligible' ? { background: '#FFF5F6' } : undefined}
                          >
                            <td>{idx + 1}</td>
                            <td>
                              <strong className="font-mono-num">{row.stdId}</strong>
                              <br />
                              <span>{row.stdName}</span>
                              {row.groupName && (
                                <>
                                  <br />
                                  <small style={{ color: 'var(--text-muted)' }}>{row.groupName}</small>
                                </>
                              )}
                              {row.neverLoggedIn && (
                                <div>
                                  <span
                                    className="badge badge-fail"
                                    style={{ fontSize: '0.66rem', padding: '1px 6px', marginTop: '3px' }}
                                  >
                                    ยังไม่เคยเข้าเรียนในระบบ
                                  </span>
                                </div>
                              )}
                            </td>
                            <td>
                              <strong className="font-mono-num">
                                {row.completedCount}/{row.totalLessons}
                              </strong>
                              <br />
                              <small style={{ color: 'var(--text-muted)' }}>({row.submittedPercent}%)</small>
                            </td>
                            <td>
                              <strong
                                className="font-mono-num"
                                style={{
                                  fontSize: '1rem',
                                  color: row.missingCount > 0 ? '#BE123C' : 'var(--success)',
                                }}
                              >
                                {row.missingCount}
                              </strong>{' '}
                              <small>ครั้ง</small>
                            </td>
                            <td>
                              {row.missingLessons.length === 0 ? (
                                <span style={{ color: 'var(--success)', fontSize: '0.8rem', fontWeight: 600 }}>
                                  <i className="fa-solid fa-circle-check"></i> ส่งครบทุกครั้ง
                                </span>
                              ) : (
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
                                  {row.missingLessons.map((m) => (
                                    <span
                                      key={m.lessonId}
                                      style={{
                                        display: 'inline-block',
                                        fontSize: '0.72rem',
                                        padding: '2px 7px',
                                        borderRadius: '7px',
                                        background: m.attendedOnly ? '#FFFBEB' : '#FFE4E6',
                                        color: m.attendedOnly ? '#92400E' : '#9F1239',
                                        border: `1px solid ${m.attendedOnly ? '#FDE68A' : '#FECDD3'}`,
                                      }}
                                    >
                                      {m.code} {m.session}
                                      {m.attendedOnly ? ' (ยังไม่ส่งใบงาน)' : ''}
                                    </span>
                                  ))}
                                </div>
                              )}
                            </td>
                            <td>
                              {row.status === 'ineligible' ? (
                                <span className="badge badge-fail">
                                  <i className="fa-solid fa-ban"></i> หมดสิทธิ์สอบ
                                </span>
                              ) : row.status === 'warning' ? (
                                <span className="badge badge-wait">
                                  <i className="fa-solid fa-triangle-exclamation"></i> ค้างงาน ({row.missingCount})
                                </span>
                              ) : (
                                <span className="badge badge-pass">
                                  <i className="fa-solid fa-circle-check"></i> มีสิทธิ์สอบ
                                </span>
                              )}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ============================================================
            TAB 2: นำเข้า / จัดการรายชื่อนักศึกษาประจำเทอม
           ============================================================ */}
        {activeTab === 'roster' && (
          <div>
            <div className="excel-drop-zone" style={{ marginBottom: '14px' }}>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: '8px',
                  marginBottom: '10px',
                }}
              >
                <div>
                  <strong style={{ fontSize: '0.92rem', color: 'var(--text-dark)' }}>
                    <i className="fa-solid fa-file-excel" style={{ color: '#059669' }}></i> นำเข้ารายชื่อนักศึกษา (เทอม {selectedTerm} · {selectedLevel === 'm-ton' ? 'ม.ต้น' : 'ม.ปลาย'})
                  </strong>
                  <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: '2px' }}>
                    รองรับไฟล์ Excel / CSV ที่มีคอลัมน์: <strong>รหัสนักศึกษา (10 หลัก) | ชื่อ-สกุล | กลุ่ม (ถ้ามี)</strong>
                  </p>
                </div>
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                  <button type="button" className="btn btn-xs btn-outline" onClick={downloadRosterTemplateCsv}>
                    <i className="fa-solid fa-download"></i> โหลดไฟล์ตัวอย่าง (.csv)
                  </button>
                  <button
                    type="button"
                    className="btn btn-xs"
                    style={{ background: 'var(--pastel-purple)' }}
                    disabled={busy}
                    onClick={handleSeedFromExistingRecords}
                  >
                    <i className="fa-solid fa-database"></i> ดึงรายชื่อเดิมที่เคยเช็คชื่อแล้ว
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
                    onChange={handleSelectRosterFile}
                  />
                </div>
              </div>

              <div className="input-group" style={{ marginBottom: '8px' }}>
                <label style={{ fontSize: '0.8rem' }}>
                  หรือคัดลอกตารางรายชื่อจาก Excel / Google Sheets แล้ววาง (Ctrl + V) ในช่องด้านล่าง:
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
                  placeholder={`ตัวอย่างที่ก๊อปมาจาก Excel:\n6912345678\tสมชาย ใจดี\tศรช.คลองหลวง\n6912345679\tสมหญิง รักเรียน\tศรช.คลองหลวง`}
                  style={{
                    fontFamily: 'IBM Plex Mono, Noto Sans Thai, monospace',
                    fontSize: '0.82rem',
                    background: 'white',
                  }}
                />
              </div>

              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-xs"
                  disabled={!pasteText.trim()}
                  onClick={() => handleParsePasted(pasteText)}
                >
                  <i className="fa-solid fa-wand-magic-sparkles"></i> ดึงรายชื่อจากข้อความที่วาง
                </button>
                {parsedPreview.length > 0 && (
                  <button
                    type="button"
                    className="btn btn-xs btn-secondary"
                    onClick={() => {
                      setParsedPreview([]);
                      setPasteText('');
                      setParseError('');
                    }}
                  >
                    <i className="fa-solid fa-eraser"></i> ล้างตารางพรีวิว
                  </button>
                )}
              </div>
            </div>

            {parseError && (
              <div className="paste-warning-alert" style={{ marginBottom: '12px' }}>
                <span>
                  <i className="fa-solid fa-triangle-exclamation"></i> {parseError}
                </span>
              </div>
            )}

            {parsedPreview.length > 0 && (
              <div className="cms-subcard" style={{ borderColor: '#A7F3D0', background: '#F6FEF9', marginBottom: '14px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginBottom: '8px' }}>
                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                    <span className="badge badge-pass">พร้อมบันทึก: {validPreviewRows.length} คน</span>
                    {invalidPreviewRows.length > 0 && (
                      <span className="badge badge-fail">ต้องแก้ไข: {invalidPreviewRows.length} คน</span>
                    )}
                  </div>
                  <button
                    type="button"
                    className="btn btn-sm"
                    style={{ background: '#059669' }}
                    disabled={busy || validPreviewRows.length === 0}
                    onClick={handleCommitImportedRoster}
                  >
                    <i className="fa-solid fa-cloud-arrow-up"></i>{' '}
                    {busy ? 'กำลังบันทึก...' : `บันทึกรายชื่อทั้งหมด (${validPreviewRows.length} คน)`}
                  </button>
                </div>

                <div className="table-container" style={{ maxHeight: '240px', overflowY: 'auto' }}>
                  <table>
                    <thead>
                      <tr>
                        <th style={{ width: '36px' }}>#</th>
                        <th>รหัสนักศึกษา (10 หลัก)</th>
                        <th>ชื่อ - นามสกุล</th>
                        <th>กลุ่ม/ศูนย์เรียน</th>
                        <th>สถานะ</th>
                        <th style={{ width: '48px' }}>ลบ</th>
                      </tr>
                    </thead>
                    <tbody>
                      {parsedPreview.map((row, idx) => (
                        <tr key={row.rowKey}>
                          <td>{idx + 1}</td>
                          <td>
                            <input
                              type="text"
                              maxLength={10}
                              value={row.stdId}
                              onChange={(e) =>
                                setParsedPreview((prev) =>
                                  prev.map((it) =>
                                    it.rowKey === row.rowKey
                                      ? revalidateParsedRosterRow({ ...it, stdId: e.target.value })
                                      : it
                                  )
                                )
                              }
                              style={{
                                width: '126px',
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
                              onChange={(e) =>
                                setParsedPreview((prev) =>
                                  prev.map((it) =>
                                    it.rowKey === row.rowKey
                                      ? revalidateParsedRosterRow({ ...it, stdName: e.target.value })
                                      : it
                                  )
                                )
                              }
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
                              type="text"
                              value={row.groupName}
                              onChange={(e) =>
                                setParsedPreview((prev) =>
                                  prev.map((it) =>
                                    it.rowKey === row.rowKey ? { ...it, groupName: e.target.value } : it
                                  )
                                )
                              }
                              style={{
                                width: '120px',
                                padding: '5px 8px',
                                borderRadius: '8px',
                                border: '1px solid var(--border-soft)',
                                fontSize: '0.84rem',
                              }}
                            />
                          </td>
                          <td>
                            {row.idError ? (
                              <span className="badge badge-fail" style={{ fontSize: '0.7rem' }}>
                                {row.idError}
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
                                setParsedPreview((prev) => prev.filter((it) => it.rowKey !== row.rowKey))
                              }
                            >
                              <i className="fa-solid fa-trash"></i>
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* เพิ่มรายชื่อทีละคน */}
            <div className="cms-subcard" style={{ marginBottom: '14px' }}>
              <h4 style={{ fontSize: '0.9rem', color: 'var(--pastel-purple)', marginBottom: '8px' }}>
                <i className="fa-solid fa-user-plus"></i> เพิ่มนักศึกษารายบุคคลเข้าเทอม {selectedTerm}
              </h4>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '8px', alignItems: 'end' }}>
                <div className="input-group" style={{ marginBottom: 0 }}>
                  <label>รหัสนักศึกษา (10 หลัก)</label>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={10}
                    value={manualId}
                    onChange={(e) => setManualId(sanitizeStudentIdInput(e.target.value))}
                    placeholder="เช่น 6912345678"
                  />
                </div>
                <div className="input-group" style={{ marginBottom: 0 }}>
                  <label>ชื่อ - นามสกุล</label>
                  <input
                    type="text"
                    value={manualName}
                    onChange={(e) => setManualName(e.target.value)}
                    placeholder="ชื่อ นามสกุล"
                  />
                </div>
                <div className="input-group" style={{ marginBottom: 0 }}>
                  <label>กลุ่ม/ศูนย์เรียน (ไม่บังคับ)</label>
                  <input
                    type="text"
                    value={manualGroup}
                    onChange={(e) => setManualGroup(e.target.value)}
                    placeholder="เช่น ศรช.คลองหลวง"
                  />
                </div>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={busy}
                  onClick={handleAddSingleStudent}
                >
                  <i className="fa-solid fa-plus"></i> เพิ่มรายชื่อ
                </button>
              </div>
            </div>

            {/* ตารางรายชื่อที่บันทึกไว้แล้ว */}
            <div className="cms-subcard">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginBottom: '8px' }}>
                <h4 style={{ fontSize: '0.92rem', color: 'var(--text-dark)', margin: 0 }}>
                  รายชื่อนักศึกษาในระบบ (เทอม {selectedTerm} · {selectedLevel === 'm-ton' ? 'ม.ต้น' : 'ม.ปลาย'}: {rosterForSelection.length} คน)
                </h4>
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  <input
                    type="text"
                    value={rosterSearch}
                    onChange={(e) => setRosterSearch(e.target.value)}
                    placeholder="ค้นหารหัส/ชื่อ..."
                    style={{
                      padding: '6px 10px',
                      borderRadius: '9px',
                      border: '1px solid var(--border-soft)',
                      fontSize: '0.82rem',
                      background: 'white',
                    }}
                  />
                  {rosterForSelection.length > 0 && (
                    <button
                      type="button"
                      className="btn btn-xs"
                      style={{ background: 'var(--danger)' }}
                      disabled={busy}
                      onClick={handleClearTermRoster}
                    >
                      <i className="fa-solid fa-trash-can"></i> ล้างรายชื่อเทอมนี้
                    </button>
                  )}
                </div>
              </div>

              <div className="table-container" style={{ maxHeight: '240px', overflowY: 'auto' }}>
                <table>
                  <thead>
                    <tr>
                      <th style={{ width: '40px' }}>#</th>
                      <th>รหัสนักศึกษา</th>
                      <th>ชื่อ - นามสกุล</th>
                      <th>กลุ่ม/ศูนย์เรียน</th>
                      <th style={{ width: '60px' }}>ลบ</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(() => {
                      const q = rosterSearch.trim().toLowerCase();
                      const shown = q
                        ? rosterForSelection.filter(
                            (r) =>
                              r.stdId.toLowerCase().includes(q) ||
                              r.stdName.toLowerCase().includes(q) ||
                              (r.groupName || '').toLowerCase().includes(q)
                          )
                        : rosterForSelection;
                      if (shown.length === 0) {
                        return (
                          <tr>
                            <td colSpan={5} style={{ textAlign: 'center', padding: '16px', color: 'var(--text-muted)' }}>
                              ยังไม่มีรายชื่อในเทอมนี้
                            </td>
                          </tr>
                        );
                      }
                      return shown.map((entry, idx) => (
                        <tr key={entry.stdId}>
                          <td>{idx + 1}</td>
                          <td>
                            <strong className="font-mono-num">{entry.stdId}</strong>
                          </td>
                          <td>{entry.stdName}</td>
                          <td>
                            <small style={{ color: 'var(--text-muted)' }}>{entry.groupName || '-'}</small>
                          </td>
                          <td>
                            <button
                              type="button"
                              className="btn btn-xs"
                              style={{ background: 'var(--danger)' }}
                              disabled={busy}
                              onClick={() => handleRemoveOneFromRoster(entry)}
                            >
                              <i className="fa-solid fa-trash"></i>
                            </button>
                          </td>
                        </tr>
                      ));
                    })()}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
