import React, { useEffect, useMemo, useRef, useState } from 'react';
import type {
  CourseLevel,
  CoursesByLevel,
  RosterColumnDef,
  RosterStudentEntry,
  StudentRecord,
} from '../types/classroom';
import {
  normalizeStdId,
  sanitizeStudentIdInput,
  validateStudentId,
} from '../utils/cloudSync';
import {
  buildLineReportText,
  DEFAULT_STATUS_PRESETS,
  downloadRosterTemplateCsv,
  evaluateStudentSubmissionRows,
  exportSubmissionReportToCsv,
  getRosterCellValue,
  getStatusBadgeClass,
  guessColumnMapping,
  looksLikeHeaderRow,
  openPrintableSubmissionReportWindow,
  parseExcelOrCsvRawMatrix,
  parsePastedRawMatrix,
  setRosterCellValue,
  validateImportedStdId,
} from '../utils/rosterReport';

interface RosterReportModalProps {
  isOpen: boolean;
  onClose: () => void;
  courses: CoursesByLevel;
  records: StudentRecord[];
  roster: RosterStudentEntry[];
  rosterColumns: RosterColumnDef[];
  onSaveRoster: (
    nextRoster: RosterStudentEntry[],
    nextColumns: RosterColumnDef[]
  ) => Promise<void>;
  onRefreshCloud: () => Promise<void>;
  onMergeWrongIdRecords: (
    wrongStdId: string,
    correctStdId: string,
    correctStdName: string
  ) => Promise<number>;
  onAlert: (message: string, title?: string) => void;
}

const DEFAULT_TERMS = ['2/2569', '1/2569', '1/2570', '2/2570'];

export const RosterReportModal: React.FC<RosterReportModalProps> = ({
  isOpen,
  onClose,
  courses,
  records,
  roster,
  rosterColumns,
  onSaveRoster,
  onRefreshCloud,
  onMergeWrongIdRecords,
  onAlert,
}) => {
  const [activeTab, setActiveTab] = useState<'roster' | 'report'>('roster');
  const [selectedTerm, setSelectedTerm] = useState<string>('2/2569');
  const [customTermInput, setCustomTermInput] = useState<string>('');
  const [selectedLevel, setSelectedLevel] = useState<CourseLevel>('m-ton');

  // จัดการคอลัมน์นำเข้าเอง
  const [newColumnLabel, setNewColumnLabel] = useState('');

  // ส่วนนำเข้าจาก Excel / วางตาราง
  const [pasteText, setPasteText] = useState('');
  const [rawMatrix, setRawMatrix] = useState<string[][]>([]);
  const [firstRowIsHeader, setFirstRowIsHeader] = useState(true);
  const [colMapping, setColMapping] = useState<string[]>([]);
  const [parseError, setParseError] = useState('');

  // เพิ่มรายคน
  const [manualDraft, setManualDraft] = useState<Record<string, string>>({});
  const [rosterSearch, setRosterSearch] = useState('');

  // ขั้นตอนที่ 2: กดปุ่มเชื่อมโยงใบงาน (ไม่เหมารวมก่อนกด)
  const [linkedTimestamps, setLinkedTimestamps] = useState<Record<string, string>>({});
  const [linkingBusy, setLinkingBusy] = useState(false);
  const [mergingWrongId, setMergingWrongId] = useState<string | null>(null);

  // แท็บ 2: ตัวกรอง & กำหนดสถานะเอง
  const [courseFilter, setCourseFilter] = useState<string>('all');
  const [lessonScope, setLessonScope] = useState<'unlocked' | 'all'>('unlocked');
  const [completionRule, setCompletionRule] = useState<'assignment_or_inclass' | 'assignment_and_quiz'>(
    'assignment_or_inclass'
  );
  const [reportFilter, setReportFilter] = useState<string>('all');
  const [reportSearch, setReportSearch] = useState<string>('');
  const [customStatusChoices, setCustomStatusChoices] = useState<string[]>(DEFAULT_STATUS_PRESETS);
  const [newStatusChoiceInput, setNewStatusChoiceInput] = useState('');
  const [selectedStdIdsForBulk, setSelectedStdIdsForBulk] = useState<string[]>([]);
  const [bulkStatusValue, setBulkStatusValue] = useState<string>('');
  const [copiedLineText, setCopiedLineText] = useState(false);

  const [busy, setBusy] = useState(false);
  const [statusBanner, setStatusBanner] = useState('');

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const wasOpenRef = useRef(false);

  const termLevelKey = `${selectedTerm}__${selectedLevel}`;
  const linkedTimeText = linkedTimestamps[termLevelKey] || '';

  const termOptions = useMemo(() => {
    const set = new Set<string>(DEFAULT_TERMS);
    roster.forEach((r) => {
      if (r.term) set.add(r.term);
    });
    return Array.from(set);
  }, [roster]);

  const allStatusOptions = useMemo(() => {
    const set = new Set<string>(customStatusChoices);
    roster.forEach((r) => {
      const st = String(r.manualStatus || '').trim();
      if (st) set.add(st);
    });
    return Array.from(set);
  }, [customStatusChoices, roster]);

  useEffect(() => {
    if (!isOpen) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;
    setStatusBanner('');
    setParseError('');
    setRawMatrix([]);
    setColMapping([]);
    setPasteText('');
    setSelectedStdIdsForBulk([]);
    const hasRoster = roster.some(
      (r) => r.term === selectedTerm && r.level === selectedLevel
    );
    setActiveTab(hasRoster ? 'report' : 'roster');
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

  const reportRows = useMemo(
    () =>
      evaluateStudentSubmissionRows(
        rosterForSelection,
        lessonsToCheck,
        records,
        completionRule,
        rosterColumns
      ),
    [rosterForSelection, lessonsToCheck, records, completionRule, rosterColumns]
  );

  const filteredReportRows = useMemo(() => {
    let list = reportRows;
    if (reportFilter === 'unset') {
      list = list.filter((r) => !r.manualStatus);
    } else if (reportFilter === 'mismatch') {
      list = list.filter((r) => r.nameMismatchCandidates.length > 0);
    } else if (reportFilter === 'has_missing') {
      list = list.filter((r) => r.missingCount > 0);
    } else if (reportFilter === 'never_submitted') {
      list = list.filter((r) => r.neverSubmitted);
    } else if (reportFilter === 'complete') {
      list = list.filter((r) => r.missingCount === 0);
    } else if (reportFilter.startsWith('status:')) {
      const targetSt = reportFilter.replace('status:', '');
      list = list.filter((r) => r.manualStatus === targetSt);
    }

    const q = reportSearch.trim().toLowerCase();
    if (q) {
      list = list.filter((r) => {
        const baseMatch =
          r.stdId.toLowerCase().includes(q) ||
          r.stdName.toLowerCase().includes(q) ||
          r.manualStatus.toLowerCase().includes(q) ||
          r.teacherNote.toLowerCase().includes(q);
        if (baseMatch) return true;
        return rosterColumns.some((c) =>
          getRosterCellValue(r.entry, c.key).toLowerCase().includes(q)
        );
      });
    }
    return list;
  }, [reportRows, reportFilter, reportSearch, rosterColumns]);

  const reportStats = useMemo(() => {
    const total = reportRows.length;
    const neverSubmitted = reportRows.filter((r) => r.neverSubmitted).length;
    const hasMissing = reportRows.filter((r) => r.missingCount > 0).length;
    const complete = reportRows.filter((r) => r.missingCount === 0).length;
    const unsetStatus = reportRows.filter((r) => !r.manualStatus).length;
    const ineligibleMarked = reportRows.filter((r) =>
      r.manualStatus.includes('หมดสิทธิ์')
    ).length;
    const mismatchCount = reportRows.filter(
      (r) => r.nameMismatchCandidates.length > 0
    ).length;
    return {
      total,
      neverSubmitted,
      hasMissing,
      complete,
      unsetStatus,
      ineligibleMarked,
      mismatchCount,
    };
  }, [reportRows]);

  const mappedPreviewEntries = useMemo(() => {
    if (rawMatrix.length === 0) return [];
    const dataRows = firstRowIsHeader ? rawMatrix.slice(1) : rawMatrix;
    return dataRows
      .map((cells, rIdx) => {
        let rawStdIdCell = '';
        let entry: RosterStudentEntry = {
          stdId: '',
          stdName: '',
          level: selectedLevel,
          term: selectedTerm,
          groupName: '',
          extraFields: {},
          manualStatus: '',
          teacherNote: '',
        };
        cells.forEach((cellVal, cIdx) => {
          const targetKey = colMapping[cIdx];
          if (!targetKey || targetKey === '__SKIP__') return;
          if (targetKey === 'stdId') rawStdIdCell = cellVal;
          entry = setRosterCellValue(entry, targetKey, cellVal);
        });
        if (!entry.stdName.trim()) {
          const nameParts = rosterColumns
            .filter(
              (c) =>
                c.key !== 'stdId' &&
                (c.label.includes('ชื่อ') || c.label.includes('สกุล') || c.label.toLowerCase().includes('name'))
            )
            .map((c) => getRosterCellValue(entry, c.key).trim())
            .filter(Boolean);
          if (nameParts.length > 0) {
            entry.stdName = nameParts.join(' ');
          }
        }
        return {
          rowKey: `prev_${rIdx}`,
          entry,
          idError: validateImportedStdId(entry.stdId, rawStdIdCell),
        };
      })
      .filter(
        (item) =>
          item.entry.stdId !== '' ||
          item.entry.stdName !== '' ||
          Object.values(item.entry.extraFields || {}).some(Boolean)
      );
  }, [rawMatrix, firstRowIsHeader, colMapping, selectedLevel, selectedTerm, rosterColumns]);

  if (!isOpen) return null;

  const getExportMeta = () => {
    const courseName =
      courseFilter === 'all'
        ? 'ทุกรายวิชาที่เปิดสอน'
        : `${courseFilter} ${levelCoursesMeta.find(([c]) => c === courseFilter)?.[1] || ''}`;
    const scopeLabel =
      lessonScope === 'unlocked'
        ? `เฉพาะครั้งที่เปิดสอนแล้ว (${lessonsToCheck.length} ครั้ง)`
        : `ทุกครั้งในหลักสูตร (${lessonsToCheck.length} ครั้ง)`;

    return {
      term: selectedTerm,
      level: selectedLevel,
      courseLabel: courseName,
      scopeLabel,
      columns: rosterColumns,
    };
  };

  // ---------- กดปุ่มเชื่อมโยงข้อมูลใบงาน (ซิงค์ล่าสุดก่อนเชื่อม) ----------
  const handleLinkSubmissions = async () => {
    setLinkingBusy(true);
    setStatusBanner('');
    await onRefreshCloud();
    const nowText = new Date().toLocaleTimeString('th-TH', {
      hour: '2-digit',
      minute: '2-digit',
    });
    setLinkedTimestamps((prev) => ({
      ...prev,
      [termLevelKey]: nowText,
    }));
    setLinkingBusy(false);
    setStatusBanner(
      `ซิงค์ข้อมูลล่าสุดและเชื่อมโยงรายชื่อเทอม ${selectedTerm} (${selectedLevel === 'm-ton' ? 'ม.ต้น' : 'ม.ปลาย'}) กับใบงานเรียบร้อยแล้ว!`
    );
  };

  const handleMergeWrongId = async (
    wrongStdId: string,
    correctStdId: string,
    correctStdName: string
  ) => {
    setMergingWrongId(`${wrongStdId}__${correctStdId}`);
    const movedCount = await onMergeWrongIdRecords(
      wrongStdId,
      correctStdId,
      correctStdName
    );
    setMergingWrongId(null);
    setStatusBanner(
      `รวมข้อมูล ${movedCount} รายการ จากรหัส "${wrongStdId}" เข้าสู่รหัสจริง "${correctStdId} (${correctStdName})" เรียบร้อยแล้ว! (ข้อมูลคะแนนและใบงานทั้งหมดถูกย้ายตามมาครบ)`
    );
  };

  // ---------- จัดการคอลัมน์ (เพิ่ม / ลบ) ----------
  const handleAddCustomColumn = async () => {
    const label = newColumnLabel.trim();
    if (!label) return;
    if (rosterColumns.some((c) => c.label.toLowerCase() === label.toLowerCase())) {
      onAlert(`มีคอลัมน์ "${label}" อยู่แล้วครับ`);
      return;
    }
    const newCol: RosterColumnDef = {
      key: `col_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      label,
    };
    const nextCols = [...rosterColumns, newCol];
    setNewColumnLabel('');
    setBusy(true);
    await onSaveRoster(roster, nextCols);
    setBusy(false);
    setStatusBanner(`เพิ่มคอลัมน์ "${label}" เรียบร้อยแล้ว`);
  };

  const handleRemoveColumn = async (col: RosterColumnDef) => {
    if (col.required || col.key === 'stdId') {
      onAlert('คอลัมน์ "รหัสนักศึกษา" เป็นตัวเชื่อมหลักกับระบบส่งงาน ไม่สามารถลบได้ครับ');
      return;
    }
    if (!window.confirm(`ต้องการลบคอลัมน์ "${col.label}" ออกใช่หรือไม่?`)) return;
    const nextCols = rosterColumns.filter((c) => c.key !== col.key);
    setBusy(true);
    await onSaveRoster(roster, nextCols);
    setBusy(false);
    setStatusBanner(`ลบคอลัมน์ "${col.label}" แล้ว`);
  };

  // ---------- นำเข้าไฟล์ / วางตาราง + จับคู่คอลัมน์ ----------
  const loadRawMatrixIntoMapper = (matrix: string[][]) => {
    if (matrix.length === 0) {
      setParseError('ไม่พบข้อมูลในตาราง');
      return;
    }
    const isHead = looksLikeHeaderRow(matrix[0]);
    setFirstRowIsHeader(isHead);
    setRawMatrix(matrix);
    const headers = isHead
      ? matrix[0]
      : matrix[0].map((_, idx) => `คอลัมน์ ${idx + 1}`);
    setColMapping(guessColumnMapping(headers, rosterColumns));
  };

  const handleSelectRosterFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setParseError('');
    setStatusBanner('');
    try {
      const matrix = await parseExcelOrCsvRawMatrix(file);
      loadRawMatrixIntoMapper(matrix);
    } catch (err) {
      setParseError((err as Error).message || 'อ่านไฟล์ไม่สำเร็จ');
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleParsePasted = (txt: string) => {
    setParseError('');
    setStatusBanner('');
    const matrix = parsePastedRawMatrix(txt);
    loadRawMatrixIntoMapper(matrix);
  };

  const handleAutoCreateColumnsFromExcel = async () => {
    if (rawMatrix.length === 0) return;
    const sourceHeaders = firstRowIsHeader
      ? rawMatrix[0]
      : rawMatrix[0].map((_, i) => `ข้อมูล_${i + 1}`);

    const updatedCols = [...rosterColumns];
    const nextMapping: string[] = [];

    sourceHeaders.forEach((rawH, idx) => {
      const h = rawH.trim();
      const lower = h.toLowerCase();
      if (!h || lower === 'ลำดับ' || lower === 'ที่' || lower === '#') {
        nextMapping[idx] = '__SKIP__';
        return;
      }
      if (lower.includes('รหัส') || lower === 'id' || lower.includes('stdid')) {
        nextMapping[idx] = 'stdId';
        return;
      }
      const existing = updatedCols.find(
        (c) => c.label.toLowerCase().trim() === lower
      );
      if (existing) {
        nextMapping[idx] = existing.key;
        return;
      }
      const newKey = `col_${Date.now()}_${idx}`;
      updatedCols.push({ key: newKey, label: h });
      nextMapping[idx] = newKey;
    });

    setColMapping(nextMapping);
    setBusy(true);
    await onSaveRoster(roster, updatedCols);
    setBusy(false);
    setStatusBanner('สร้างคอลัมน์จากหัวตาราง Excel และจับคู่ให้อัตโนมัติเรียบร้อยแล้ว!');
  };

  const validMappedRows = mappedPreviewEntries.filter((r) => !r.idError);
  const invalidMappedRows = mappedPreviewEntries.filter((r) => r.idError);

  const handleCommitMappedImport = async () => {
    if (!colMapping.includes('stdId')) {
      onAlert('กรุณาจับคู่อย่างน้อย 1 คอลัมน์เป็น "รหัสนักศึกษา" เพื่อใช้เป็นตัวเชื่อมระบบครับ');
      return;
    }
    if (validMappedRows.length === 0) {
      onAlert('ไม่พบแถวที่มีรหัสนักศึกษาถูกต้อง (10 หลักขึ้นต้น 6) กรุณาตรวจสอบครับ');
      return;
    }

    const map = new Map<string, RosterStudentEntry>();
    roster.forEach((item) => {
      const k = `${item.term}__${item.level}__${normalizeStdId(item.stdId) || item.stdId}`;
      map.set(k, item);
    });

    validMappedRows.forEach(({ entry }) => {
      const norm = normalizeStdId(entry.stdId) || entry.stdId;
      const k = `${selectedTerm}__${selectedLevel}__${norm}`;
      const existing = map.get(k);
      map.set(k, {
        ...entry,
        extraFields: {
          ...(existing?.extraFields || {}),
          ...(entry.extraFields || {}),
        },
        manualStatus: existing?.manualStatus || '',
        teacherNote: existing?.teacherNote || '',
      });
    });

    const nextRoster = Array.from(map.values());
    setBusy(true);
    await onSaveRoster(nextRoster, rosterColumns);
    setBusy(false);

    setRawMatrix([]);
    setColMapping([]);
    setPasteText('');
    setStatusBanner(
      `นำเข้ารายชื่อนักศึกษาเทอม ${selectedTerm} สำเร็จ ${validMappedRows.length} คน! ขั้นต่อไปให้กดปุ่ม "🔗 เชื่อมโยงข้อมูลกับใบงานที่ส่งแล้ว" ในแท็บที่ 2 ครับ`
    );
    setActiveTab('report');
  };

  // ---------- เพิ่มรายบุคคล / แก้ไข / ลบ ----------
  const handleAddSingleStudent = async () => {
    const idCheck = validateStudentId(manualDraft.stdId || '');
    if (!idCheck.valid) {
      onAlert(idCheck.error, 'รหัสนักศึกษาไม่ถูกต้อง');
      return;
    }

    let entry: RosterStudentEntry = {
      stdId: idCheck.clean,
      stdName: '',
      level: selectedLevel,
      term: selectedTerm,
      groupName: '',
      extraFields: {},
      manualStatus: '',
      teacherNote: '',
    };
    rosterColumns.forEach((col) => {
      if (col.key !== 'stdId') {
        entry = setRosterCellValue(entry, col.key, (manualDraft[col.key] || '').trim());
      }
    });

    const map = new Map<string, RosterStudentEntry>();
    roster.forEach((item) => {
      const k = `${item.term}__${item.level}__${normalizeStdId(item.stdId) || item.stdId}`;
      map.set(k, item);
    });
    const key = `${selectedTerm}__${selectedLevel}__${normalizeStdId(entry.stdId) || entry.stdId}`;
    const existing = map.get(key);
    map.set(key, {
      ...entry,
      manualStatus: existing?.manualStatus || '',
      teacherNote: existing?.teacherNote || '',
    });

    setBusy(true);
    await onSaveRoster(Array.from(map.values()), rosterColumns);
    setBusy(false);
    setManualDraft({});
    setStatusBanner(`เพิ่มรหัส ${entry.stdId} เข้าบัญชีเทอม ${selectedTerm} เรียบร้อย`);
  };

  const handleUpdateRosterCell = async (
    targetEntry: RosterStudentEntry,
    colKey: string,
    newValue: string
  ) => {
    const targetNorm = normalizeStdId(targetEntry.stdId) || targetEntry.stdId;
    const nextRoster = roster.map((r) => {
      if (
        r.term === targetEntry.term &&
        r.level === targetEntry.level &&
        (normalizeStdId(r.stdId) || r.stdId) === targetNorm
      ) {
        return setRosterCellValue(r, colKey, newValue);
      }
      return r;
    });
    await onSaveRoster(nextRoster, rosterColumns);
  };

  const handleRemoveOne = async (entry: RosterStudentEntry) => {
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
    await onSaveRoster(nextRoster, rosterColumns);
    setBusy(false);
    setStatusBanner(`นำรหัส ${entry.stdId} ออกจากรายชื่อเทอม ${entry.term} แล้ว`);
  };

  const handleClearTermRoster = async () => {
    if (rosterForSelection.length === 0) return;
    if (
      !window.confirm(
        `ต้องการล้างรายชื่อนักศึกษาทั้งหมด (${rosterForSelection.length} คน) ในเทอม ${selectedTerm} ระดับ ${
          selectedLevel === 'm-ton' ? 'ม.ต้น' : 'ม.ปลาย'
        } ใช่หรือไม่?`
      )
    ) {
      return;
    }
    const nextRoster = roster.filter(
      (r) => !(r.term === selectedTerm && r.level === selectedLevel)
    );
    setBusy(true);
    await onSaveRoster(nextRoster, rosterColumns);
    setBusy(false);
    setStatusBanner(`ล้างรายชื่อเทอม ${selectedTerm} เรียบร้อยแล้ว`);
  };

  // ---------- ครูกำหนดสถานะเอง ----------
  const handleSetStudentStatusAndNote = async (
    targetEntry: RosterStudentEntry,
    patch: { manualStatus?: string; teacherNote?: string }
  ) => {
    const targetNorm = normalizeStdId(targetEntry.stdId) || targetEntry.stdId;
    const nextRoster = roster.map((r) => {
      if (
        r.term === targetEntry.term &&
        r.level === targetEntry.level &&
        (normalizeStdId(r.stdId) || r.stdId) === targetNorm
      ) {
        return { ...r, ...patch };
      }
      return r;
    });
    await onSaveRoster(nextRoster, rosterColumns);
  };

  const handleApplyBulkStatus = async () => {
    if (selectedStdIdsForBulk.length === 0) return;
    const selectedSet = new Set(
      selectedStdIdsForBulk.map((id) => normalizeStdId(id) || id)
    );
    const nextRoster = roster.map((r) => {
      const norm = normalizeStdId(r.stdId) || r.stdId;
      if (r.term === selectedTerm && r.level === selectedLevel && selectedSet.has(norm)) {
        return { ...r, manualStatus: bulkStatusValue };
      }
      return r;
    });
    setBusy(true);
    await onSaveRoster(nextRoster, rosterColumns);
    setBusy(false);
    setSelectedStdIdsForBulk([]);
    setStatusBanner(
      `อัปเดตสถานะของนักศึกษาที่เลือก ${selectedSet.size} คน เป็น "${bulkStatusValue || 'ยังไม่กำหนด'}" เรียบร้อยแล้ว`
    );
  };

  const handleAddCustomStatusChoice = () => {
    const label = newStatusChoiceInput.trim();
    if (!label) return;
    if (!allStatusOptions.includes(label)) {
      setCustomStatusChoices((prev) => [...prev, label]);
    }
    setNewStatusChoiceInput('');
  };

  const headerLabelsForImport =
    rawMatrix.length > 0
      ? firstRowIsHeader
        ? rawMatrix[0]
        : rawMatrix[0].map((_, i) => `คอลัมน์ ${i + 1}`)
      : [];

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
              <i className="fa-solid fa-clipboard-user"></i> ระบบรายชื่อทั้งเทอม &amp; เชื่อมโยงใบงาน (ปลอดภัยต่อเด็ก 100%)
            </h3>
            <p style={{ fontSize: '0.84rem', color: 'var(--text-muted)', marginTop: '2px' }}>
              ขั้นที่ 1: นำเข้ารายชื่อทั้งเทอม → ขั้นที่ 2: กดปุ่มเชื่อมโยงใบงาน (มีระบบสแกนชื่อกันคนกรอกรหัสผิด) → ขั้นที่ 3: ครูเลือกสถานะเอง
            </p>
          </div>
          <button type="button" className="btn btn-sm btn-secondary" disabled={busy || linkingBusy} onClick={onClose}>
            <i className="fa-solid fa-xmark"></i> ปิดหน้าต่าง
          </button>
        </div>

        {/* เลือกเทอม & ระดับชั้น */}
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
            <select value={selectedTerm} onChange={(e) => setSelectedTerm(e.target.value)}>
              {termOptions.map((t) => (
                <option key={t} value={t}>
                  ภาคเรียนที่ {t}
                </option>
              ))}
            </select>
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
            <label>ระดับชั้น</label>
            <select
              value={selectedLevel}
              onChange={(e) => {
                setSelectedLevel(e.target.value as CourseLevel);
                setCourseFilter('all');
                setSelectedStdIdsForBulk([]);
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
            className={`cms-tab-btn ${activeTab === 'roster' ? 'active' : ''}`}
            onClick={() => setActiveTab('roster')}
          >
            <i className="fa-solid fa-users-gear"></i> 1. นำเข้ารายชื่อทั้งเทอม &amp; คอลัมน์ ({rosterForSelection.length} คน)
          </button>
          <button
            type="button"
            className={`cms-tab-btn ${activeTab === 'report' ? 'active' : ''}`}
            onClick={() => setActiveTab('report')}
          >
            <i className="fa-solid fa-link"></i> 2. เชื่อมโยงใบงาน &amp; กำหนดสถานะ ({rosterForSelection.length} คน)
          </button>
        </div>

        {/* ============================================================
            TAB 1: นำเข้ารายชื่อทั้งเทอม + เพิ่ม/ลดคอลัมน์เอง
           ============================================================ */}
        {activeTab === 'roster' && (
          <div>
            <div className="cms-subcard" style={{ marginBottom: '14px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginBottom: '8px' }}>
                <div>
                  <strong style={{ fontSize: '0.92rem', color: 'var(--pastel-purple)' }}>
                    <i className="fa-solid fa-table-columns"></i> คอลัมน์รายชื่อนักศึกษา (เพิ่ม/ลดคอลัมน์เองได้)
                  </strong>
                  <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: '2px' }}>
                    คอลัมน์ &ldquo;รหัสนักศึกษา&rdquo; ใช้เป็นตัวเชื่อมระบบส่งงาน (บังคับมี) ส่วนคอลัมน์อื่นครูเพิ่มหรือลบได้ตามไฟล์ Excel ของครูเลยครับ
                  </p>
                </div>
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginBottom: '10px' }}>
                {rosterColumns.map((col) => (
                  <div
                    key={col.key}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px',
                      padding: '5px 11px',
                      borderRadius: '10px',
                      fontSize: '0.82rem',
                      fontWeight: 600,
                      background: col.required ? '#EEF2FF' : 'white',
                      border: `1px solid ${col.required ? '#818CF8' : 'var(--border-soft)'}`,
                      color: col.required ? 'var(--pastel-purple-dark)' : 'var(--text-dark)',
                    }}
                  >
                    {col.required && <i className="fa-solid fa-link" style={{ fontSize: '0.74rem' }}></i>}
                    <span>{col.label}</span>
                    {!col.required && (
                      <button
                        type="button"
                        onClick={() => handleRemoveColumn(col)}
                        disabled={busy}
                        title={`ลบคอลัมน์ ${col.label}`}
                        style={{
                          border: 'none',
                          background: '#FFE4E6',
                          color: '#BE123C',
                          width: '20px',
                          height: '20px',
                          borderRadius: '6px',
                          cursor: 'pointer',
                          fontSize: '0.72rem',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}
                      >
                        <i className="fa-solid fa-xmark"></i>
                      </button>
                    )}
                  </div>
                ))}
              </div>

              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
                <input
                  type="text"
                  value={newColumnLabel}
                  onChange={(e) => setNewColumnLabel(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleAddCustomColumn();
                  }}
                  placeholder="พิมพ์ชื่อคอลัมน์ที่อยากเพิ่ม (เช่น เบอร์โทร, ชื่อเล่น, ระดับเดิม)..."
                  style={{
                    flex: '1 1 240px',
                    padding: '8px 11px',
                    borderRadius: '10px',
                    border: '1px solid var(--border-soft)',
                    fontSize: '0.84rem',
                    background: 'white',
                  }}
                />
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={busy || !newColumnLabel.trim()}
                  onClick={handleAddCustomColumn}
                >
                  <i className="fa-solid fa-plus"></i> เพิ่มคอลัมน์
                </button>
              </div>
            </div>

            <div className="excel-drop-zone" style={{ marginBottom: '14px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginBottom: '10px' }}>
                <div>
                  <strong style={{ fontSize: '0.92rem', color: 'var(--text-dark)' }}>
                    <i className="fa-solid fa-file-excel" style={{ color: '#059669' }}></i> นำเข้ารายชื่อทั้งเทอม {selectedTerm} ({selectedLevel === 'm-ton' ? 'ม.ต้น' : 'ม.ปลาย'})
                  </strong>
                  <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: '2px' }}>
                    อัปโหลดไฟล์ Excel (.xlsx / .csv) หรือก๊อปปี้ตารางมาวาง แล้วเลือกจับคู่คอลัมน์ได้เอง
                  </p>
                </div>
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn btn-xs btn-outline"
                    onClick={() => downloadRosterTemplateCsv(rosterColumns)}
                  >
                    <i className="fa-solid fa-download"></i> โหลดไฟล์ตัวอย่างตามคอลัมน์ปัจจุบัน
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
                  หรือคัดลอกตารางจาก Excel / Google Sheets แล้ววาง (Ctrl + V) ในช่องด้านล่าง:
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
                  placeholder={`ตัวอย่างตารางจาก Excel:\nรหัสนักศึกษา\tชื่อ-สกุล\tกลุ่ม\tเบอร์โทร\n6912345678\tสมชาย ใจดี\tคลองหลวง\t0812345678`}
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
                  <i className="fa-solid fa-wand-magic-sparkles"></i> อ่านตารางที่วางเพื่อจับคู่คอลัมน์
                </button>
                {rawMatrix.length > 0 && (
                  <button
                    type="button"
                    className="btn btn-xs btn-secondary"
                    onClick={() => {
                      setRawMatrix([]);
                      setColMapping([]);
                      setPasteText('');
                      setParseError('');
                    }}
                  >
                    <i className="fa-solid fa-eraser"></i> ล้างข้อมูลที่นำเข้า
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

            {rawMatrix.length > 0 && (
              <div className="cms-subcard" style={{ borderColor: '#A7F3D0', background: '#F6FEF9', marginBottom: '14px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginBottom: '10px' }}>
                  <div>
                    <strong style={{ fontSize: '0.92rem', color: '#065F46' }}>
                      <i className="fa-solid fa-arrows-left-right-to-line"></i> จับคู่คอลัมน์จาก Excel เข้ากับคอลัมน์ในระบบ
                    </strong>
                    <div style={{ marginTop: '4px', fontSize: '0.8rem' }}>
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={firstRowIsHeader}
                          onChange={(e) => setFirstRowIsHeader(e.target.checked)}
                        />
                        แถวแรกของไฟล์เป็นหัวตาราง (Header)
                      </label>
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="btn btn-xs btn-outline"
                      disabled={busy}
                      onClick={handleAutoCreateColumnsFromExcel}
                    >
                      <i className="fa-solid fa-wand-magic-sparkles"></i> สร้างคอลัมน์ตามหัวตาราง Excel อัตโนมัติ
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      style={{ background: '#059669' }}
                      disabled={busy || validMappedRows.length === 0}
                      onClick={handleCommitMappedImport}
                    >
                      <i className="fa-solid fa-cloud-arrow-up"></i>{' '}
                      {busy ? 'กำลังบันทึก...' : `บันทึกรายชื่อเข้าเทอม (${validMappedRows.length} คน)`}
                    </button>
                  </div>
                </div>

                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))',
                    gap: '8px',
                    marginBottom: '12px',
                  }}
                >
                  {headerLabelsForImport.map((hLabel, idx) => {
                    const sampleVal = (firstRowIsHeader ? rawMatrix[1]?.[idx] : rawMatrix[0]?.[idx]) || '-';
                    return (
                      <div
                        key={idx}
                        style={{
                          background: 'white',
                          border: '1px solid var(--border-hairline)',
                          borderRadius: '10px',
                          padding: '8px 10px',
                        }}
                      >
                        <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)', marginBottom: '2px' }}>
                          จากไฟล์: <strong style={{ color: 'var(--text-dark)' }}>{hLabel || `ช่อง ${idx + 1}`}</strong>
                        </div>
                        <div style={{ fontSize: '0.72rem', color: '#64748B', marginBottom: '6px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          ตัวอย่าง: {sampleVal}
                        </div>
                        <select
                          value={colMapping[idx] || '__SKIP__'}
                          onChange={(e) => {
                            const val = e.target.value;
                            setColMapping((prev) => {
                              const next = [...prev];
                              next[idx] = val;
                              return next;
                            });
                          }}
                          style={{
                            width: '100%',
                            padding: '6px 8px',
                            borderRadius: '8px',
                            border: '1px solid var(--border-soft)',
                            fontSize: '0.8rem',
                            background: colMapping[idx] === 'stdId' ? '#EEF2FF' : 'white',
                            fontWeight: colMapping[idx] === 'stdId' ? 600 : 400,
                          }}
                        >
                          <option value="__SKIP__">-- ข้ามไม่นำเข้าช่องนี้ --</option>
                          {rosterColumns.map((col) => (
                            <option key={col.key} value={col.key}>
                              {col.required ? `🔗 ${col.label} (ตัวเชื่อม)` : col.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    );
                  })}
                </div>

                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '8px' }}>
                  <span className="badge badge-pass">พร้อมนำเข้า: {validMappedRows.length} คน</span>
                  {invalidMappedRows.length > 0 && (
                    <span className="badge badge-fail">รหัสมีปัญหา (ข้าม): {invalidMappedRows.length} แถว</span>
                  )}
                </div>

                <div className="table-container" style={{ maxHeight: '220px', overflowY: 'auto' }}>
                  <table>
                    <thead>
                      <tr>
                        <th style={{ width: '36px' }}>#</th>
                        {rosterColumns.map((col) => (
                          <th key={col.key}>{col.label}</th>
                        ))}
                        <th>ตรวจสอบรหัส</th>
                      </tr>
                    </thead>
                    <tbody>
                      {mappedPreviewEntries.slice(0, 60).map((item, idx) => (
                        <tr key={item.rowKey}>
                          <td>{idx + 1}</td>
                          {rosterColumns.map((col) => (
                            <td key={col.key}>{getRosterCellValue(item.entry, col.key) || '-'}</td>
                          ))}
                          <td>
                            {item.idError ? (
                              <span className="badge badge-fail" style={{ fontSize: '0.7rem' }}>
                                {item.idError}
                              </span>
                            ) : (
                              <span className="badge badge-pass" style={{ fontSize: '0.7rem' }}>
                                พร้อมเชื่อมระบบ
                              </span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            <div className="cms-subcard" style={{ marginBottom: '14px' }}>
              <h4 style={{ fontSize: '0.9rem', color: 'var(--pastel-purple)', marginBottom: '8px' }}>
                <i className="fa-solid fa-user-plus"></i> เพิ่มนักศึกษารายบุคคลเข้าเทอม {selectedTerm}
              </h4>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '8px', alignItems: 'end' }}>
                {rosterColumns.map((col) => (
                  <div key={col.key} className="input-group" style={{ marginBottom: 0 }}>
                    <label>{col.label}</label>
                    <input
                      type="text"
                      inputMode={col.key === 'stdId' ? 'numeric' : 'text'}
                      maxLength={col.key === 'stdId' ? 10 : undefined}
                      value={manualDraft[col.key] || ''}
                      onChange={(e) =>
                        setManualDraft((prev) => ({
                          ...prev,
                          [col.key]:
                            col.key === 'stdId'
                              ? sanitizeStudentIdInput(e.target.value)
                              : e.target.value,
                        }))
                      }
                      placeholder={col.key === 'stdId' ? 'เช่น 6912345678' : col.label}
                    />
                  </div>
                ))}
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

            <div className="cms-subcard">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginBottom: '8px' }}>
                <h4 style={{ fontSize: '0.92rem', color: 'var(--text-dark)', margin: 0 }}>
                  รายชื่อทั้งเทอม {selectedTerm} ({selectedLevel === 'm-ton' ? 'ม.ต้น' : 'ม.ปลาย'}: {rosterForSelection.length} คน)
                </h4>
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  <input
                    type="text"
                    value={rosterSearch}
                    onChange={(e) => setRosterSearch(e.target.value)}
                    placeholder="ค้นหารหัส / ชื่อ / ข้อมูล..."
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

              <div className="table-container" style={{ maxHeight: '280px', overflowY: 'auto' }}>
                <table>
                  <thead>
                    <tr>
                      <th style={{ width: '40px' }}>#</th>
                      {rosterColumns.map((col) => (
                        <th key={col.key}>{col.label}</th>
                      ))}
                      <th style={{ width: '56px' }}>ลบ</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(() => {
                      const q = rosterSearch.trim().toLowerCase();
                      const shown = q
                        ? rosterForSelection.filter((entry) =>
                            rosterColumns.some((col) =>
                              getRosterCellValue(entry, col.key).toLowerCase().includes(q)
                            )
                          )
                        : rosterForSelection;
                      if (shown.length === 0) {
                        return (
                          <tr>
                            <td colSpan={rosterColumns.length + 2} style={{ textAlign: 'center', padding: '16px', color: 'var(--text-muted)' }}>
                              ยังไม่มีรายชื่อในเทอมนี้
                            </td>
                          </tr>
                        );
                      }
                      return shown.map((entry, idx) => (
                        <tr key={entry.stdId}>
                          <td>{idx + 1}</td>
                          {rosterColumns.map((col) => (
                            <td key={col.key}>
                              {col.key === 'stdId' ? (
                                <strong className="font-mono-num">{entry.stdId}</strong>
                              ) : (
                                <input
                                  type="text"
                                  defaultValue={getRosterCellValue(entry, col.key)}
                                  onBlur={(e) => {
                                    const nextVal = e.target.value;
                                    if (nextVal !== getRosterCellValue(entry, col.key)) {
                                      handleUpdateRosterCell(entry, col.key, nextVal);
                                    }
                                  }}
                                  style={{
                                    width: '100%',
                                    minWidth: '110px',
                                    padding: '4px 7px',
                                    borderRadius: '7px',
                                    border: '1px solid var(--border-hairline)',
                                    fontSize: '0.82rem',
                                  }}
                                />
                              )}
                            </td>
                          ))}
                          <td>
                            <button
                              type="button"
                              className="btn btn-xs"
                              style={{ background: 'var(--danger)' }}
                              disabled={busy}
                              onClick={() => handleRemoveOne(entry)}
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

        {/* ============================================================
            TAB 2: กดปุ่มเชื่อมโยงใบงาน + สแกนชื่อกันพลาด + ครูกำหนดสถานะเอง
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
                  กรุณานำเข้ารายชื่อเด็กทั้งเทอม {selectedTerm} ({selectedLevel === 'm-ton' ? 'ม.ต้น' : 'ม.ปลาย'}) ก่อนครับ
                </h4>
                <p style={{ fontSize: '0.85rem', color: 'var(--text-muted)', marginBottom: '14px' }}>
                  เมื่อนำเข้ารายชื่อแล้ว ค่อยมากดปุ่มเชื่อมโยงกับใบงานที่ส่งแล้วในหน้านี้ครับ
                </p>
                <button type="button" className="btn btn-sm" onClick={() => setActiveTab('roster')}>
                  <i className="fa-solid fa-file-excel"></i> ไปหน้า "นำเข้ารายชื่อทั้งเทอม"
                </button>
              </div>
            ) : !linkedTimeText ? (
              /* ขั้นที่ 2: ยังไม่ได้กดปุ่มเชื่อมโยง -> ให้ครูกดปุ่มเชื่อมโยงข้อมูลล่าสุดก่อน */
              <div
                style={{
                  textAlign: 'center',
                  padding: '34px 20px',
                  background: 'linear-gradient(145deg, #F8FAFC 0%, #EEF2FF 100%)',
                  border: '1.5px solid #C7D2FE',
                  borderRadius: '18px',
                }}
              >
                <div
                  style={{
                    width: '60px',
                    height: '60px',
                    borderRadius: '18px',
                    background: 'linear-gradient(135deg, #4F46E5, #06B6D4)',
                    color: 'white',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    margin: '0 auto 14px',
                    fontSize: '1.6rem',
                    boxShadow: '0 8px 20px rgba(79, 70, 229, 0.25)',
                  }}
                >
                  <i className="fa-solid fa-link"></i>
                </div>
                <h4 style={{ fontSize: '1.12rem', color: 'var(--text-dark)', marginBottom: '6px' }}>
                  พร้อมเชื่อมโยงรายชื่อเทอม {selectedTerm} ({rosterForSelection.length} คน) กับใบงานที่ส่งแล้ว
                </h4>
                <p style={{ fontSize: '0.86rem', color: 'var(--text-body)', maxWidth: '580px', margin: '0 auto 16px', lineHeight: 1.6 }}>
                  เมื่อกดปุ่มด้านล่าง ระบบจะ <strong>ซิงค์ข้อมูลล่าสุดจาก Google Sheets</strong> แล้วจับคู่ด้วย <strong>รหัสนักศึกษา</strong> พร้อมระบบ <strong>สแกนชื่อ-นามสกุลกันพลาด</strong> (กรณีเด็กพิมพ์รหัสผิด จะแจ้งเตือนให้ครูรวมงานได้ทันที ไม่ขึ้นว่าไม่ส่งงานมั่ว)
                </p>
                <button
                  type="button"
                  className="btn"
                  style={{ maxWidth: '380px', margin: '0 auto' }}
                  disabled={linkingBusy}
                  onClick={handleLinkSubmissions}
                >
                  {linkingBusy ? (
                    <>
                      <i className="fa-solid fa-spinner fa-spin"></i> กำลังซิงค์ Google Sheets และเชื่อมโยงใบงาน...
                    </>
                  ) : (
                    <>
                      <i className="fa-solid fa-link"></i> กดเชื่อมโยงข้อมูลกับใบงานที่ส่งแล้ว
                    </>
                  )}
                </button>
              </div>
            ) : (
              <div>
                {/* แถบสถานะการเชื่อมโยง + ปุ่มซิงค์/เชื่อมโยงซ้ำ */}
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: '8px',
                    padding: '10px 14px',
                    borderRadius: '12px',
                    background: '#EEF2FF',
                    border: '1px solid #C7D2FE',
                    marginBottom: '12px',
                    fontSize: '0.82rem',
                  }}
                >
                  <span style={{ color: 'var(--pastel-purple-dark)', fontWeight: 600 }}>
                    <i className="fa-solid fa-link"></i> เชื่อมโยงข้อมูลกับใบงานล่าสุดแล้ว (เวลา {linkedTimeText} น.)
                  </span>
                  <button
                    type="button"
                    className="btn btn-xs"
                    disabled={linkingBusy}
                    onClick={handleLinkSubmissions}
                  >
                    <i className={`fa-solid fa-arrows-rotate ${linkingBusy ? 'fa-spin' : ''}`}></i>{' '}
                    {linkingBusy ? 'กำลังอัปเดต...' : 'ซิงค์และเชื่อมโยงล่าสุดอีกครั้ง'}
                  </button>
                </div>

                {/* แจ้งเตือนสำคัญ: กรณีพบชื่อเดียวกันส่งงานไว้ในรหัสอื่น */}
                {reportStats.mismatchCount > 0 && (
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: '8px',
                      padding: '11px 14px',
                      borderRadius: '12px',
                      background: '#FFF7ED',
                      border: '1.5px solid #FB923C',
                      color: '#9A3412',
                      fontSize: '0.83rem',
                      marginBottom: '12px',
                    }}
                  >
                    <span>
                      <i className="fa-solid fa-shield-halved"></i>{' '}
                      <strong>ตรวจพบ {reportStats.mismatchCount} คนที่มีชื่อส่งงานอยู่ภายใต้ "รหัสอื่น"!</strong> (คาดว่าเด็กพิมพ์รหัสผิดตอนส่งงาน) — กดดูแล้วคลิก <strong>&ldquo;รวมงานมารหัสจริง&rdquo;</strong> ในตารางได้เลยครับ เพื่อไม่ให้เด็กเสียสิทธิ์โดยไม่ตั้งใจ
                    </span>
                    <button
                      type="button"
                      className="btn btn-xs"
                      style={{ background: reportFilter === 'mismatch' ? 'var(--pastel-purple)' : '#EA580C' }}
                      onClick={() => setReportFilter(reportFilter === 'mismatch' ? 'all' : 'mismatch')}
                    >
                      {reportFilter === 'mismatch'
                        ? 'แสดงทุกคน'
                        : `กรองดูเฉพาะ ${reportStats.mismatchCount} คนนี้`}
                    </button>
                  </div>
                )}

                <div className="cms-subcard" style={{ marginBottom: '12px' }}>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '10px' }}>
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
                      <label>ขอบเขตครั้งเรียนที่นับ</label>
                      <select
                        value={lessonScope}
                        onChange={(e) => setLessonScope(e.target.value as 'unlocked' | 'all')}
                      >
                        <option value="unlocked">เฉพาะครั้งที่เปิดสอนแล้ว ({lessonsToCheck.length} ครั้ง)</option>
                        <option value="all">ทุกครั้งในหลักสูตร ({(courses[selectedLevel] || []).length} ครั้ง)</option>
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
                      <label>เพิ่มตัวเลือกสถานะใหม่ (ให้ครูใช้เลือก)</label>
                      <div style={{ display: 'flex', gap: '6px' }}>
                        <input
                          type="text"
                          value={newStatusChoiceInput}
                          onChange={(e) => setNewStatusChoiceInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') handleAddCustomStatusChoice();
                          }}
                          placeholder="เช่น ผ่อนผัน, ส่งแก้..."
                        />
                        <button
                          type="button"
                          className="btn btn-sm btn-outline"
                          disabled={!newStatusChoiceInput.trim()}
                          onClick={handleAddCustomStatusChoice}
                        >
                          <i className="fa-solid fa-plus"></i>
                        </button>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="score-breakdown-grid" style={{ marginBottom: '12px' }}>
                  <div className="score-pill-box purple">
                    <span>รายชื่อทั้งหมดในเทอม</span>
                    <strong className="font-mono-num">{reportStats.total} คน</strong>
                  </div>
                  <div className="score-pill-box teal">
                    <span>ส่งงานครบ ({lessonsToCheck.length}/{lessonsToCheck.length})</span>
                    <strong className="font-mono-num" style={{ color: 'var(--success)' }}>
                      {reportStats.complete} คน
                    </strong>
                  </div>
                  <div className="score-pill-box orange">
                    <span>มีงานค้าง / ยังไม่ส่งเลย</span>
                    <strong className="font-mono-num" style={{ color: 'var(--warning)' }}>
                      {reportStats.hasMissing} คน{' '}
                      <small style={{ fontSize: '0.72rem', fontWeight: 500 }}>
                        (0 งาน: {reportStats.neverSubmitted})
                      </small>
                    </strong>
                  </div>
                  <div className="score-pill-box pink">
                    <span>สถานะที่ครูกำหนด</span>
                    <strong className="font-mono-num" style={{ color: '#BE123C' }}>
                      รอครูเลือก {reportStats.unsetStatus}
                      <small style={{ fontSize: '0.72rem', fontWeight: 500, display: 'block', color: 'var(--text-muted)' }}>
                        ตั้งเป็น &ldquo;หมดสิทธิ์สอบ&rdquo; แล้ว: {reportStats.ineligibleMarked} คน
                      </small>
                    </strong>
                  </div>
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginBottom: '10px' }}>
                  <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                    {[
                      { id: 'all', label: `ทั้งหมด (${reportStats.total})` },
                      ...(reportStats.mismatchCount > 0
                        ? [{ id: 'mismatch', label: `🔗 พบงานในรหัสอื่น (${reportStats.mismatchCount})` }]
                        : []),
                      { id: 'unset', label: `ยังไม่กำหนดสถานะ (${reportStats.unsetStatus})` },
                      { id: 'never_submitted', label: `😶 ไม่ส่งเลย 0 งาน (${reportStats.neverSubmitted})` },
                      { id: 'has_missing', label: `⚠️ มีงานค้าง (${reportStats.hasMissing})` },
                      { id: 'complete', label: `✅ ส่งครบ (${reportStats.complete})` },
                    ].map((chip) => (
                      <button
                        key={chip.id}
                        type="button"
                        className={`btn btn-xs ${reportFilter === chip.id ? '' : 'btn-outline'}`}
                        style={
                          chip.id === 'mismatch' && reportFilter !== 'mismatch'
                            ? { borderColor: '#FB923C', color: '#9A3412' }
                            : undefined
                        }
                        onClick={() => setReportFilter(chip.id)}
                      >
                        {chip.label}
                      </button>
                    ))}
                    <select
                      value={reportFilter.startsWith('status:') ? reportFilter : ''}
                      onChange={(e) => setReportFilter(e.target.value || 'all')}
                      style={{
                        padding: '4px 8px',
                        borderRadius: '8px',
                        border: '1px solid var(--border-soft)',
                        fontSize: '0.76rem',
                        background: 'white',
                      }}
                    >
                      <option value="">-- กรองตามสถานะที่ครูตั้ง --</option>
                      {allStatusOptions.map((st) => (
                        <option key={st} value={`status:${st}`}>
                          เฉพาะสถานะ: {st}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="btn btn-xs"
                      style={{ background: '#059669' }}
                      onClick={() => exportSubmissionReportToCsv(filteredReportRows, getExportMeta())}
                    >
                      <i className="fa-solid fa-file-excel"></i> ส่งออก Excel (.csv)
                    </button>
                    <button
                      type="button"
                      className="btn btn-xs"
                      style={{ background: '#0F172A' }}
                      onClick={() => {
                        const ok = openPrintableSubmissionReportWindow(
                          filteredReportRows,
                          getExportMeta()
                        );
                        if (!ok) {
                          onAlert('เบราว์เซอร์บล็อกหน้าต่างป๊อปอัป กรุณาอนุญาต Pop-up เพื่อพิมพ์รายงานครับ');
                        }
                      }}
                    >
                      <i className="fa-solid fa-print"></i> พิมพ์ / PDF
                    </button>
                    <button
                      type="button"
                      className="btn btn-xs btn-outline"
                      onClick={async () => {
                        const text = buildLineReportText(filteredReportRows, getExportMeta());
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
                      {copiedLineText ? 'คัดลอกข้อความแล้ว!' : 'คัดลอกส่ง LINE'}
                    </button>
                  </div>
                </div>

                <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px' }}>
                  <input
                    type="text"
                    value={reportSearch}
                    onChange={(e) => setReportSearch(e.target.value)}
                    placeholder="ค้นหารหัส / ชื่อ / สถานะ / คอลัมน์ที่เพิ่ม..."
                    style={{
                      flex: '1 1 240px',
                      padding: '8px 11px',
                      borderRadius: '10px',
                      border: '1px solid var(--border-soft)',
                      fontSize: '0.84rem',
                      background: 'white',
                    }}
                  />
                  {selectedStdIdsForBulk.length > 0 && (
                    <div
                      style={{
                        display: 'flex',
                        gap: '6px',
                        alignItems: 'center',
                        flexWrap: 'wrap',
                        background: '#EEF2FF',
                        border: '1px solid #C7D2FE',
                        padding: '6px 10px',
                        borderRadius: '10px',
                      }}
                    >
                      <span style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--pastel-purple-dark)' }}>
                        เลือก {selectedStdIdsForBulk.length} คน → ตั้งสถานะเป็น:
                      </span>
                      <select
                        value={bulkStatusValue}
                        onChange={(e) => setBulkStatusValue(e.target.value)}
                        style={{
                          padding: '5px 8px',
                          borderRadius: '8px',
                          border: '1px solid var(--border-soft)',
                          fontSize: '0.8rem',
                          background: 'white',
                        }}
                      >
                        <option value="">— ยังไม่กำหนด —</option>
                        {allStatusOptions.map((st) => (
                          <option key={st} value={st}>
                            {st}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        className="btn btn-xs"
                        disabled={busy}
                        onClick={handleApplyBulkStatus}
                      >
                        นำไปใช้
                      </button>
                    </div>
                  )}
                </div>

                <div className="table-container" style={{ maxHeight: '410px', overflowY: 'auto' }}>
                  <table>
                    <thead>
                      <tr>
                        <th style={{ width: '34px' }}>
                          <input
                            type="checkbox"
                            checked={
                              filteredReportRows.length > 0 &&
                              filteredReportRows.every((r) => selectedStdIdsForBulk.includes(r.stdId))
                            }
                            onChange={(e) => {
                              if (e.target.checked) {
                                setSelectedStdIdsForBulk(filteredReportRows.map((r) => r.stdId));
                              } else {
                                setSelectedStdIdsForBulk([]);
                              }
                            }}
                          />
                        </th>
                        <th style={{ width: '36px' }}>#</th>
                        {rosterColumns.map((col) => (
                          <th key={col.key}>{col.label}</th>
                        ))}
                        <th>ส่งแล้ว (แยกวิชา)</th>
                        <th>รายการงานที่ค้าง</th>
                        <th style={{ minWidth: '175px' }}>สถานะ (ครูกำหนดเอง)</th>
                        <th style={{ minWidth: '140px' }}>หมายเหตุครู</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredReportRows.length === 0 ? (
                        <tr>
                          <td colSpan={rosterColumns.length + 6} style={{ textAlign: 'center', padding: '18px', color: 'var(--text-muted)' }}>
                            ไม่พบรายชื่อนักศึกษาตามเงื่อนไขที่เลือก
                          </td>
                        </tr>
                      ) : (
                        filteredReportRows.map((row, idx) => {
                          const badgeCls = getStatusBadgeClass(row.manualStatus);
                          const isChecked = selectedStdIdsForBulk.includes(row.stdId);

                          return (
                            <tr
                              key={row.stdId}
                              style={
                                row.nameMismatchCandidates.length > 0
                                  ? { background: '#FFF7ED' }
                                  : undefined
                              }
                            >
                              <td>
                                <input
                                  type="checkbox"
                                  checked={isChecked}
                                  onChange={(e) => {
                                    if (e.target.checked) {
                                      setSelectedStdIdsForBulk((prev) => Array.from(new Set([...prev, row.stdId])));
                                    } else {
                                      setSelectedStdIdsForBulk((prev) => prev.filter((id) => id !== row.stdId));
                                    }
                                  }}
                                />
                              </td>
                              <td>{idx + 1}</td>
                              {rosterColumns.map((col) => (
                                <td key={col.key}>
                                  {col.key === 'stdId' ? (
                                    <div>
                                      <strong className="font-mono-num">{row.stdId}</strong>
                                      {row.neverLoggedIn && (
                                        <div>
                                          <span
                                            className="badge badge-fail"
                                            style={{ fontSize: '0.64rem', padding: '1px 5px', marginTop: '3px' }}
                                          >
                                            ไม่พบในรหัสนี้
                                          </span>
                                        </div>
                                      )}
                                      {row.extraOtherLessonCount > 0 && (
                                        <div>
                                          <span
                                            className="badge badge-wait"
                                            style={{ fontSize: '0.64rem', padding: '1px 5px', marginTop: '3px' }}
                                          >
                                            +มีงานในครั้งที่ล็อค {row.extraOtherLessonCount} ครั้ง
                                          </span>
                                        </div>
                                      )}
                                    </div>
                                  ) : (
                                    <span>{getRosterCellValue(row.entry, col.key) || '-'}</span>
                                  )}
                                </td>
                              ))}
                              <td>
                                <strong className="font-mono-num">
                                  {row.completedCount}/{row.totalLessons}
                                </strong>{' '}
                                <small style={{ color: 'var(--text-muted)' }}>({row.submittedPercent}%)</small>
                                <br />
                                <small
                                  style={{
                                    fontWeight: 600,
                                    color: row.missingCount > 0 ? '#BE123C' : 'var(--success)',
                                  }}
                                >
                                  ค้าง {row.missingCount} งาน
                                </small>
                                {row.subjectBreakdown.length > 1 && (
                                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '3px', marginTop: '4px' }}>
                                    {row.subjectBreakdown.map((sb) => (
                                      <span
                                        key={sb.code}
                                        style={{
                                          fontSize: '0.66rem',
                                          padding: '1px 5px',
                                          borderRadius: '5px',
                                          background: sb.completed === sb.total ? '#ECFDF5' : '#F1F5F9',
                                          color: sb.completed === sb.total ? '#065F46' : '#475569',
                                          border: '1px solid #CBD5E1',
                                        }}
                                      >
                                        {sb.code}: {sb.completed}/{sb.total}
                                      </span>
                                    ))}
                                  </div>
                                )}
                              </td>
                              <td>
                                {/* แจ้งเตือนพร้อมปุ่มดึงงาน ถ้านักศึกษากรอกรหัสผิด */}
                                {row.nameMismatchCandidates.length > 0 && (
                                  <div style={{ marginBottom: '6px' }}>
                                    {row.nameMismatchCandidates.map((cand) => {
                                      const mKey = `${cand.wrongStdId}__${row.stdId}`;
                                      return (
                                        <div
                                          key={cand.wrongStdId}
                                          style={{
                                            background: '#FFEDD5',
                                            border: '1px solid #FB923C',
                                            borderRadius: '8px',
                                            padding: '6px 8px',
                                            fontSize: '0.74rem',
                                            marginBottom: '4px',
                                            color: '#9A3412',
                                          }}
                                        >
                                          <div>
                                            <i className="fa-solid fa-triangle-exclamation"></i>{' '}
                                            พบชื่อนี้ส่งงานไว้ที่รหัส <strong className="font-mono-num">{cand.wrongStdId}</strong> ({cand.submittedCount} งาน)
                                          </div>
                                          <button
                                            type="button"
                                            className="btn btn-xs"
                                            style={{ background: '#EA580C', marginTop: '4px' }}
                                            disabled={mergingWrongId === mKey}
                                            onClick={() =>
                                              handleMergeWrongId(
                                                cand.wrongStdId,
                                                row.stdId,
                                                row.stdName
                                              )
                                            }
                                          >
                                            <i className={`fa-solid ${mergingWrongId === mKey ? 'fa-spinner fa-spin' : 'fa-code-merge'}`}></i>{' '}
                                            {mergingWrongId === mKey
                                              ? 'กำลังรวมข้อมูล...'
                                              : `รวมงานจาก ${cand.wrongStdId} มารหัสนี้`}
                                          </button>
                                        </div>
                                      );
                                    })}
                                  </div>
                                )}

                                {row.missingLessons.length === 0 ? (
                                  <span style={{ color: 'var(--success)', fontSize: '0.8rem', fontWeight: 600 }}>
                                    <i className="fa-solid fa-circle-check"></i> ส่งครบ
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
                                <select
                                  value={row.manualStatus}
                                  onChange={(e) =>
                                    handleSetStudentStatusAndNote(row.entry, {
                                      manualStatus: e.target.value,
                                    })
                                  }
                                  style={{
                                    width: '100%',
                                    padding: '6px 8px',
                                    borderRadius: '8px',
                                    border: '1px solid var(--border-soft)',
                                    fontSize: '0.8rem',
                                    fontWeight: row.manualStatus ? 600 : 400,
                                    background: 'white',
                                  }}
                                >
                                  <option value="">— ยังไม่กำหนด —</option>
                                  {allStatusOptions.map((st) => (
                                    <option key={st} value={st}>
                                      {st}
                                    </option>
                                  ))}
                                </select>
                                {row.manualStatus && (
                                  <div style={{ marginTop: '4px' }}>
                                    <span className={`badge ${badgeCls}`} style={{ fontSize: '0.7rem' }}>
                                      {row.manualStatus}
                                    </span>
                                  </div>
                                )}
                              </td>
                              <td>
                                <input
                                  type="text"
                                  defaultValue={row.teacherNote}
                                  placeholder="พิมพ์หมายเหตุ..."
                                  onBlur={(e) => {
                                    const val = e.target.value.trim();
                                    if (val !== row.teacherNote) {
                                      handleSetStudentStatusAndNote(row.entry, {
                                        teacherNote: val,
                                      });
                                    }
                                  }}
                                  style={{
                                    width: '100%',
                                    padding: '5px 8px',
                                    borderRadius: '8px',
                                    border: '1px solid var(--border-hairline)',
                                    fontSize: '0.8rem',
                                  }}
                                />
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
```
