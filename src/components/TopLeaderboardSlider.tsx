import React, { useMemo, useRef, useState } from 'react';
import type { CourseLevel, CoursesByLevel, Lesson, StudentRecord } from '../types/classroom';
import {
  calculateSubjectSummary,
  getRecordAssignmentScore,
  normalizeStdId,
} from '../utils/cloudSync';

interface TopLeaderboardSliderProps {
  courses: CoursesByLevel;
  records: StudentRecord[];
}

interface RankedStudent {
  normId: string;
  maskedId: string;
  stdName: string;
  rawScore: number;
  maxRawScore: number;
  finalScore40: number;
  completedSessions: number;
  totalSessions: number;
  percent: number;
}

interface SubjectLeaderboard {
  level: CourseLevel;
  code: string;
  title: string;
  totalSessions: number;
  maxRawScore: number;
  participantCount: number;
  topStudents: RankedStudent[];
}

function maskStudentId(rawId: string): string {
  const s = String(rawId || '').trim();
  if (s.length >= 8) {
    return `${s.slice(0, 3)}••••${s.slice(-3)}`;
  }
  if (s.length >= 5) {
    return `${s.slice(0, 2)}•••${s.slice(-2)}`;
  }
  return '••••';
}

export const TopLeaderboardSlider: React.FC<TopLeaderboardSliderProps> = ({
  courses,
  records,
}) => {
  const [levelFilter, setLevelFilter] = useState<'all' | CourseLevel>('all');
  const [activeIndex, setActiveIndex] = useState(0);
  const trackRef = useRef<HTMLDivElement | null>(null);

  const leaderboards = useMemo<SubjectLeaderboard[]>(() => {
    const cleanRecords = records.filter((r) => {
      const sid = String(r.stdId || r.stdid || '').trim();
      const lid = String(r.lessonId || r.lessonid || '').trim();
      return sid !== '' && !sid.startsWith('__') && lid !== '' && !lid.startsWith('__');
    });

    const levels: CourseLevel[] = ['m-ton', 'm-ปลาย'];
    const allBoards: SubjectLeaderboard[] = [];

    levels.forEach((lvl) => {
      const lessonList = courses[lvl] || [];
      const grouped: Record<string, { code: string; title: string; sessions: Lesson[] }> = {};
      lessonList.forEach((l) => {
        if (!grouped[l.code]) {
          grouped[l.code] = { code: l.code, title: l.title, sessions: [] };
        }
        grouped[l.code].sessions.push(l);
      });

      Object.values(grouped).forEach((course) => {
        const sessionIds = new Set(course.sessions.map((s) => s.id));
        const totalSessions = course.sessions.length;
        const maxRawScore = totalSessions * 20;

        // กรองรายการที่อยู่ในวิชานี้
        const recsForCourse = cleanRecords.filter(
          (r) =>
            (r.courseCode && r.courseCode === course.code) ||
            (r.lessonTitle && r.lessonTitle.includes(course.code)) ||
            (r.lessonId && sessionIds.has(r.lessonId))
        );

        // รวมคะแนนรายคน (กันซ้ำระดับ lessonId)
        const studentMap = new Map<
          string,
          {
            rawId: string;
            stdName: string;
            sessionScores: Map<string, { quiz: number; assign: number }>;
          }
        >();

        recsForCourse.forEach((r) => {
          const rawId = String(r.stdId || r.stdid || '').trim();
          const normId = normalizeStdId(rawId) || rawId;
          const lid = String(r.lessonId || r.lessonid || '').trim();
          if (!normId || !lid) return;

          if (!studentMap.has(normId)) {
            studentMap.set(normId, {
              rawId,
              stdName: String(r.stdName || r.stdname || '').trim(),
              sessionScores: new Map(),
            });
          }

          const entry = studentMap.get(normId)!;
          if (!entry.stdName && (r.stdName || r.stdname)) {
            entry.stdName = String(r.stdName || r.stdname || '').trim();
          }
          if (rawId.length > entry.rawId.length) {
            entry.rawId = rawId;
          }

          const quiz = Number(r.bestQuizScore) || 0;
          const assign = Number(getRecordAssignmentScore(r)) || 0;
          const prev = entry.sessionScores.get(lid);
          if (!prev || quiz + assign > prev.quiz + prev.assign) {
            entry.sessionScores.set(lid, { quiz, assign });
          }
        });

        const ranked: RankedStudent[] = [];
        studentMap.forEach((entry, normId) => {
          let totalQuiz = 0;
          let totalAssign = 0;
          let completedSessions = 0;

          entry.sessionScores.forEach(({ quiz, assign }) => {
            totalQuiz += quiz;
            totalAssign += assign;
            if (quiz + assign > 0) completedSessions++;
          });

          const rawScore = Number((totalQuiz + totalAssign).toFixed(2));
          if (rawScore <= 0) return;

          const summary = calculateSubjectSummary(totalSessions, totalQuiz, totalAssign);
          const percent = maxRawScore > 0 ? Math.min(100, Math.round((rawScore / maxRawScore) * 100)) : 0;

          ranked.push({
            normId,
            maskedId: maskStudentId(entry.rawId),
            stdName: entry.stdName || 'ไม่ระบุชื่อ',
            rawScore,
            maxRawScore,
            finalScore40: summary.finalScore40,
            completedSessions,
            totalSessions,
            percent,
          });
        });

        ranked.sort((a, b) => {
          if (b.rawScore !== a.rawScore) return b.rawScore - a.rawScore;
          if (b.completedSessions !== a.completedSessions) {
            return b.completedSessions - a.completedSessions;
          }
          return a.stdName.localeCompare(b.stdName, 'th');
        });

        allBoards.push({
          level: lvl,
          code: course.code,
          title: course.title,
          totalSessions,
          maxRawScore,
          participantCount: studentMap.size,
          topStudents: ranked.slice(0, 5),
        });
      });
    });

    // เรียงวิชาที่มีคะแนนแล้วขึ้นมาก่อน เพื่อให้สไลด์แรกๆ โชว์อันดับเด่นทันที
    return allBoards.sort((a, b) => {
      const aHas = a.topStudents.length > 0 ? 1 : 0;
      const bHas = b.topStudents.length > 0 ? 1 : 0;
      return bHas - aHas;
    });
  }, [courses, records]);

  const visibleBoards = useMemo(() => {
    if (levelFilter === 'all') return leaderboards;
    return leaderboards.filter((b) => b.level === levelFilter);
  }, [leaderboards, levelFilter]);

  const scrollBySlide = (dir: 'prev' | 'next') => {
    const el = trackRef.current;
    if (!el) return;
    const step = Math.min(360, el.clientWidth * 0.85);
    el.scrollBy({
      left: dir === 'next' ? step : -step,
      behavior: 'smooth',
    });
  };

  const scrollToCard = (idx: number) => {
    const el = trackRef.current;
    if (!el) return;
    const card = el.children[idx] as HTMLElement | undefined;
    if (card) {
      el.scrollTo({
        left: card.offsetLeft - el.offsetLeft,
        behavior: 'smooth',
      });
      setActiveIndex(idx);
    }
  };

  const handleTrackScroll = () => {
    const el = trackRef.current;
    if (!el || visibleBoards.length === 0) return;
    const children = Array.from(el.children) as HTMLElement[];
    const center = el.scrollLeft + 40;
    let closestIdx = 0;
    let minDist = Infinity;
    children.forEach((ch, idx) => {
      const dist = Math.abs(ch.offsetLeft - el.offsetLeft - center);
      if (dist < minDist) {
        minDist = dist;
        closestIdx = idx;
      }
    });
    setActiveIndex(closestIdx);
  };

  if (leaderboards.length === 0) return null;

  return (
    <section className="leaderboard-showcase">
      <div className="leaderboard-header">
        <div>
          <span className="leaderboard-eyebrow">
            <i className="fa-solid fa-trophy"></i> Hall of Fame · จัดอันดับคะแนนสะสมรายวิชา
          </span>
          <h2 className="leaderboard-title">ทำเนียบ Top 5 คะแนนสะสมแต่ละวิชา</h2>
          <p className="leaderboard-subtitle">
            รวมคะแนนสอบ + ใบงานสะสมทุกครั้งของแต่ละคน (เลื่อนดูรายวิชาด้านข้างได้เลย)
          </p>
        </div>

        <div className="leaderboard-controls">
          <div className="leaderboard-filter-pills">
            <button
              type="button"
              className={`lb-pill-btn ${levelFilter === 'all' ? 'active' : ''}`}
              onClick={() => {
                setLevelFilter('all');
                setActiveIndex(0);
                trackRef.current?.scrollTo({ left: 0, behavior: 'smooth' });
              }}
            >
              ทั้งหมด ({leaderboards.length})
            </button>
            <button
              type="button"
              className={`lb-pill-btn ${levelFilter === 'm-ton' ? 'active' : ''}`}
              onClick={() => {
                setLevelFilter('m-ton');
                setActiveIndex(0);
                trackRef.current?.scrollTo({ left: 0, behavior: 'smooth' });
              }}
            >
              ม.ต้น
            </button>
            <button
              type="button"
              className={`lb-pill-btn ${levelFilter === 'm-ปลาย' ? 'active' : ''}`}
              onClick={() => {
                setLevelFilter('m-ปลาย');
                setActiveIndex(0);
                trackRef.current?.scrollTo({ left: 0, behavior: 'smooth' });
              }}
            >
              ม.ปลาย
            </button>
          </div>

          <div className="leaderboard-nav-arrows">
            <button
              type="button"
              className="lb-arrow-btn"
              aria-label="เลื่อนซ้าย"
              onClick={() => scrollBySlide('prev')}
            >
              <i className="fa-solid fa-chevron-left"></i>
            </button>
            <button
              type="button"
              className="lb-arrow-btn"
              aria-label="เลื่อนขวา"
              onClick={() => scrollBySlide('next')}
            >
              <i className="fa-solid fa-chevron-right"></i>
            </button>
          </div>
        </div>
      </div>

      <div
        ref={trackRef}
        className="leaderboard-slider-track"
        onScroll={handleTrackScroll}
      >
        {visibleBoards.map((board) => (
          <article key={`${board.level}_${board.code}`} className="leaderboard-card">
            <div className="lb-card-top">
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                <span className={`lb-level-tag ${board.level === 'm-ton' ? 'ton' : 'plai'}`}>
                  {board.level === 'm-ton' ? 'ม.ต้น' : 'ม.ปลาย'}
                </span>
                <span className="lb-code-tag font-mono-num">{board.code}</span>
              </div>
              <span className="lb-participants-tag">
                <i className="fa-solid fa-users"></i> {board.participantCount} คน
              </span>
            </div>

            <h3 className="lb-course-title">{board.title}</h3>
            <p className="lb-course-meta">
              {board.totalSessions} ครั้ง · คะแนนสะสมเต็ม {board.maxRawScore} (เทียบ 40)
            </p>

            {board.topStudents.length === 0 ? (
              <div className="lb-empty-state">
                <i className="fa-solid fa-hourglass-half"></i>
                <p>ยังไม่มีคะแนนสะสมในวิชานี้</p>
                <small>รอเปิดเรียนและส่งงานในวิชานี้ครับ</small>
              </div>
            ) : (
              <div className="lb-rank-list">
                {board.topStudents.map((st, idx) => {
                  const rank = idx + 1;
                  const medal =
                    rank === 1 ? '🥇' : rank === 2 ? '🥈' : rank === 3 ? '🥉' : `#${rank}`;
                  return (
                    <div
                      key={st.normId}
                      className={`lb-rank-row ${rank <= 3 ? `rank-${rank}` : ''}`}
                    >
                      <div className="lb-rank-badge">{medal}</div>
                      <div className="lb-student-info">
                        <div className="lb-student-name">{st.stdName}</div>
                        <div className="lb-student-sub font-mono-num">
                          {st.maskedId} · {st.completedSessions}/{st.totalSessions} ครั้ง
                        </div>
                        <div className="lb-progress-bg">
                          <div
                            className={`lb-progress-fill rank-${rank}`}
                            style={{ width: `${st.percent}%` }}
                          />
                        </div>
                      </div>
                      <div className="lb-score-box">
                        <div className="lb-score-main font-mono-num">
                          {st.rawScore}
                          <small>/{st.maxRawScore}</small>
                        </div>
                        <div className="lb-score-40 font-mono-num">
                          {st.finalScore40}/40
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </article>
        ))}
      </div>

      {/* แถบเลือกวิชารวดเร็วด้านล่าง */}
      <div className="leaderboard-quick-jump">
        {visibleBoards.map((board, idx) => (
          <button
            key={`jump_${board.level}_${board.code}`}
            type="button"
            className={`lb-jump-chip ${activeIndex === idx ? 'active' : ''}`}
            onClick={() => scrollToCard(idx)}
          >
            <span className="font-mono-num">{board.code}</span>
          </button>
        ))}
      </div>
    </section>
  );
};
