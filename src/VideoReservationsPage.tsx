import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { CalendarDays, Check, Download, Pencil, Plus, Printer, Trash2, X } from "lucide-react";
import { api } from "./api";
import { DatePickerInput, ethiopianDateToGregorian, formatEthiopianDate } from "./EthiopianDateInput";

type VideoSection = { id: string; grade: number; name: string; isActive: boolean };
type VideoTeacher = { id: string; name: string; memberCode: string };
type VideoReservation = {
  id: string;
  teacherId: string;
  teacher: VideoTeacher;
  videoTitle: string;
  videoUrl?: string | null;
  videoUrls?: string[];
  grade: number;
  sectionId?: string | null;
  sectionName?: string | null;
  section?: { id: string; name: string } | null;
  ethiopianDate: string;
  period: number;
  status: "PENDING" | "APPROVED" | "REJECTED" | "COMPLETED" | "CANCELLED";
  rejectionReason?: string | null;
  reviewedBy?: { id: string; name: string } | null;
  reviewedAt?: string | null;
  notes?: string | null;
};
type Availability = { period: number; sectionId: string | null };
type ReservationDraft = {
  teacherId: string;
  videoTitle: string;
  videoUrls: string[];
  grade: string;
  sectionId: string;
  ethiopianDate: string;
  period: string;
  notes: string;
};
const emptyDraft = (teacherId = ""): ReservationDraft => ({
  teacherId, videoTitle: "", videoUrls: ["", "", ""], grade: "", sectionId: "", ethiopianDate: "", period: "", notes: "",
});
const grades = Array.from({ length: 12 }, (_, index) => index + 1);
const statuses = ["PENDING", "APPROVED", "REJECTED", "COMPLETED", "CANCELLED"] as const;

export function VideoReservationsPage({ isAdmin, user }: {
  isAdmin: boolean;
  user: { id: string; name: string; patronId?: string };
}) {
  const { t, i18n } = useTranslation();
  const [sections, setSections] = useState<VideoSection[]>([]);
  const [teachers, setTeachers] = useState<VideoTeacher[]>([]);
  const [reservations, setReservations] = useState<VideoReservation[]>([]);
  const [pendingApprovalCount, setPendingApprovalCount] = useState(0);
  const [availability, setAvailability] = useState<Availability[]>([]);
  const [draft, setDraft] = useState<ReservationDraft>(() => emptyDraft(isAdmin ? "" : user.patronId));
  const [editing, setEditing] = useState<VideoReservation | null>(null);
  const [sectionGrade, setSectionGrade] = useState("1");
  const [newSectionName, setNewSectionName] = useState("");
  const [sectionNames, setSectionNames] = useState<Record<string, string>>({});
  const [filters, setFilters] = useState({ date: "", grade: "ALL", section: "ALL", period: "ALL", teacherId: "ALL", status: "ALL" });
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const reservationVideoUrls = (reservation: VideoReservation) => {
    const urls = reservation.videoUrls?.filter(Boolean).slice(0, 3) || [];
    return urls.length ? urls : reservation.videoUrl ? [reservation.videoUrl] : [];
  };

  const loadSections = useCallback(async () => {
    const result = await api.get<VideoSection[]>(`/grade-sections${isAdmin ? "?includeInactive=true" : ""}`);
    setSections(result);
  }, [isAdmin]);

  const loadReservations = useCallback(async () => {
    const params = new URLSearchParams();
    if (filters.date) params.set("ethiopianDate", filters.date);
    if (filters.grade !== "ALL") params.set("grade", filters.grade);
    if (filters.section !== "ALL") params.set("section", filters.section);
    if (filters.period !== "ALL") params.set("period", filters.period);
    if (isAdmin && filters.teacherId !== "ALL") params.set("teacherId", filters.teacherId);
    if (filters.status !== "ALL") params.set("status", filters.status);
    setReservations(await api.get<VideoReservation[]>(`/video-reservations?${params.toString()}`));
  }, [filters, isAdmin]);

  const refresh = useCallback(async () => {
    setError("");
    try {
      const tasks: Promise<unknown>[] = [loadSections(), loadReservations()];
      if (isAdmin) tasks.push(api.get<VideoReservation[]>("/video-reservations?status=PENDING").then((items) => setPendingApprovalCount(items.length)));
      await Promise.all(tasks);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("videoReservationsLoadFailed"));
    } finally {
      setLoading(false);
    }
  }, [isAdmin, loadReservations, loadSections, t]);

  useEffect(() => { void refresh(); }, [refresh]);

  useEffect(() => {
    if (!isAdmin) return;
    let active = true;
    void api.get<VideoTeacher[]>("/video-reservations/teachers").then((result) => {
      if (active) setTeachers(result);
    }).catch((cause: unknown) => {
      if (active) setError(cause instanceof Error ? cause.message : t("videoReservationsLoadFailed"));
    });
    return () => { active = false; };
  }, [isAdmin, t]);

  useEffect(() => {
    if (!draft.ethiopianDate || !/^\d{4}-\d{2}-\d{2}$/.test(draft.ethiopianDate) || !draft.grade) {
      setAvailability([]);
      return;
    }
    let active = true;
    const params = new URLSearchParams({ ethiopianDate: draft.ethiopianDate, grade: draft.grade });
    void api.get<Availability[]>(`/video-reservations/availability?${params.toString()}`).then((result) => {
      if (active) setAvailability(result);
    }).catch((cause: unknown) => {
      if (active) setError(cause instanceof Error ? cause.message : t("videoAvailabilityLoadFailed"));
    });
    return () => { active = false; };
  }, [draft.ethiopianDate, draft.grade, t]);

  const formSections = useMemo(() => sections.filter((section) =>
    section.isActive && String(section.grade) === draft.grade), [draft.grade, sections]);
  const filterSections = useMemo(() => sections.filter((section) =>
    section.isActive && (filters.grade === "ALL" || String(section.grade) === filters.grade)), [filters.grade, sections]);
  const occupiedPeriods = new Set(availability.filter((slot) => {
    const isCurrentEditingSlot = editing?.ethiopianDate === draft.ethiopianDate &&
      editing.grade === Number(draft.grade) && editing.sectionId === (draft.sectionId || null) &&
      editing.period === slot.period && editing.sectionId === slot.sectionId;
    return !isCurrentEditingSlot && slot.period >= 1 &&
      (draft.sectionId ? slot.sectionId === null || slot.sectionId === draft.sectionId : true);
  }).map((slot) => slot.period));

  function setDraftValue<K extends keyof ReservationDraft>(key: K, value: ReservationDraft[K]) {
    setDraft((current) => ({ ...current, [key]: value, ...(key === "grade" ? { sectionId: "" } : {}) }));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      const payload = {
        teacherId: draft.teacherId, videoTitle: draft.videoTitle.trim(),
        videoUrls: draft.videoUrls.map((url) => url.trim()).filter(Boolean),
        videoUrl: draft.videoUrls.find((url) => url.trim())?.trim() || null,
        grade: Number(draft.grade), sectionId: draft.sectionId || null, ethiopianDate: draft.ethiopianDate,
        period: Number(draft.period), notes: draft.notes.trim() || null,
      };
      if (editing) await api.patch(`/video-reservations/${editing.id}`, payload);
      else await api.post("/video-reservations", payload);
      setEditing(null);
      setDraft(emptyDraft(isAdmin ? "" : user.patronId));
      setSuccess(t(editing ? "videoReservationUpdated" : "videoReservationSubmitted"));
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("videoReservationSaveFailed"));
    } finally {
      setBusy(false);
    }
  }

  function startEdit(reservation: VideoReservation) {
    setEditing(reservation);
    setDraft({
      teacherId: reservation.teacherId, videoTitle: reservation.videoTitle,
      videoUrls: (() => {
        const urls = reservationVideoUrls(reservation);
        return [urls[0] || "", urls[1] || "", urls[2] || ""];
      })(),
      grade: String(reservation.grade), sectionId: reservation.sectionId || "",
      ethiopianDate: reservation.ethiopianDate, period: String(reservation.period), notes: reservation.notes || "",
    });
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function changeStatus(reservation: VideoReservation, status: "CANCELLED" | "COMPLETED") {
    setBusy(true);
    setError("");
    try {
      await api.patch(`/video-reservations/${reservation.id}`, { status });
      setSuccess(t(status === "CANCELLED" ? "videoReservationCancelled" : "videoReservationCompleted"));
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("videoReservationSaveFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function review(reservation: VideoReservation, status: "APPROVED" | "REJECTED") {
    const rejectionReason = status === "REJECTED" ? window.prompt(t("videoRejectionReasonPrompt")) || "" : "";
    setBusy(true);
    setError("");
    try {
      await api.patch(`/video-reservations/${reservation.id}/review`, { status, rejectionReason });
      setSuccess(t(status === "APPROVED" ? "videoReservationApproved" : "videoReservationRejected"));
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("videoReservationSaveFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function remove(reservation: VideoReservation) {
    if (!window.confirm(t("confirmDeleteVideoReservation"))) return;
    setBusy(true);
    setError("");
    try {
      await api.delete(`/video-reservations/${reservation.id}`);
      setSuccess(t("videoReservationDeleted"));
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("videoReservationSaveFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function saveSection(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api.post("/grade-sections", { grade: Number(sectionGrade), name: newSectionName.trim() });
      setNewSectionName("");
      await loadSections();
      setSuccess(t("videoSectionAdded"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("videoSectionSaveFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function updateSection(section: VideoSection, data: { name?: string; isActive?: boolean }) {
    setBusy(true);
    setError("");
    try {
      await api.patch(`/grade-sections/${section.id}`, data);
      await loadSections();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("videoSectionSaveFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function deleteSection(section: VideoSection) {
    if (!window.confirm(t("confirmDeleteVideoSection"))) return;
    setBusy(true);
    setError("");
    try {
      await api.delete(`/grade-sections/${section.id}`);
      await loadSections();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("videoSectionSaveFailed"));
    } finally {
      setBusy(false);
    }
  }

  function exportCsv() {
    const cells = [
      [t("videoTeacher"), t("videoTitle"), t("videoLink1"), t("videoLink2"), t("videoLink3"), t("grade"), t("videoSection"), t("ethiopianDateLabel"), t("videoPeriod"), t("status")],
      ...reservations.map((reservation) => [
        reservation.teacher.name, reservation.videoTitle, ...[0, 1, 2].map((index) => reservationVideoUrls(reservation)[index] || ""), String(reservation.grade),
        reservation.section?.name || reservation.sectionName || t("wholeGrade"),
        reservation.ethiopianDate, String(reservation.period), t(`videoStatus${reservation.status}`),
      ]),
    ];
    const csv = cells.map((row) => row.map((value) => `"${value.replace(/"/g, '""')}"`).join(",")).join("\r\n");
    const url = URL.createObjectURL(new Blob([`\uFEFF${csv}`], { type: "text/csv;charset=utf-8" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "video-reservations.csv";
    anchor.click();
    URL.revokeObjectURL(url);
  }

  return <div className="video-reservations-page">
    <div className="page-heading">
      <div><div className="eyebrow">{t("videoReservations")}</div><h1 className="page-title">{t("videoReservations")}</h1>
        <p className="page-description">{t("videoReservationsDescription")}</p></div>
      {isAdmin && <div className="video-reservation-tools">
        <button type="button" className="video-pending-badge" onClick={() => setFilters((current) => ({ ...current, status: "PENDING" }))}>
          {t("videoPendingApprovals")}: {pendingApprovalCount}
        </button>
        <button type="button" className="button" onClick={exportCsv}><Download size={14} />{t("videoExportCsv")}</button>
        <button type="button" className="button" onClick={() => window.print()}><Printer size={14} />{t("videoPrint")}</button>
      </div>}
    </div>
    {(error || success) && <div className={`notice ${success && !error ? "notice-success" : ""}`} role={error ? "alert" : "status"}>
      {error || success}<button type="button" className="row-action" style={{ float: "right" }} aria-label={t("dismiss")} onClick={() => { setError(""); setSuccess(""); }}><X size={13} /></button>
    </div>}

    {isAdmin && <section className="panel video-section-management">
      <div className="panel-head"><div><div className="panel-title">{t("videoSectionManagement")}</div><div className="panel-subtitle">{t("videoSectionManagementHelp")}</div></div></div>
      <div className="video-section-toolbar">
        <label className="field"><span>{t("grade")}</span><select value={sectionGrade} onChange={(event) => setSectionGrade(event.target.value)}>{grades.map((grade) => <option key={grade} value={grade}>{grade}</option>)}</select></label>
        <form className="video-section-add" onSubmit={(event) => void saveSection(event)}>
          <label className="field"><span>{t("videoSectionName")}</span><input required maxLength={32} value={newSectionName} onChange={(event) => setNewSectionName(event.target.value)} /></label>
          <button className="button button-primary" disabled={busy}><Plus size={14} />{t("videoAddSection")}</button>
        </form>
      </div>
      <div className="video-section-list">{sections.filter((section) => String(section.grade) === sectionGrade).map((section) => <div className={`video-section-row ${section.isActive ? "" : "inactive"}`} key={section.id}>
        <input aria-label={t("videoSectionName")} maxLength={32} value={sectionNames[section.id] ?? section.name}
          onChange={(event) => setSectionNames((current) => ({ ...current, [section.id]: event.target.value }))} />
        <span>{t(section.isActive ? "active" : "inactive")}</span>
        <button type="button" className="button" disabled={busy || (sectionNames[section.id] ?? section.name).trim() === section.name || !(sectionNames[section.id] ?? section.name).trim()}
          onClick={() => void updateSection(section, { name: (sectionNames[section.id] ?? section.name).trim() })}><Pencil size={13} />{t("save")}</button>
        <button type="button" className="button" disabled={busy} onClick={() => void updateSection(section, { isActive: !section.isActive })}>
          {section.isActive ? t("videoDeactivate") : t("activate")}
        </button>
        <button type="button" className="button button-danger" disabled={busy} aria-label={t("delete")} onClick={() => void deleteSection(section)}><Trash2 size={13} /></button>
      </div>)}{!sections.some((section) => String(section.grade) === sectionGrade) && <div className="empty-state">{t("videoNoSections")}</div>}</div>
    </section>}

    <section className="panel video-booking-panel">
      <div className="panel-head"><div><div className="panel-title">{t(editing ? "editVideoReservation" : "newVideoReservation")}</div><div className="panel-subtitle">{t("videoReservationApprovalHelp")}</div></div><CalendarDays size={17} /></div>
      <form className="video-booking-form" onSubmit={(event) => void submit(event)}>
        {isAdmin ? <label className="field"><span>{t("videoTeacher")}</span><select required value={draft.teacherId} onChange={(event) => setDraftValue("teacherId", event.target.value)}>
          <option value="">{t("selectTeacher")}</option>{teachers.map((teacher) => <option key={teacher.id} value={teacher.id}>{teacher.name} · {teacher.memberCode}</option>)}
        </select></label> : <label className="field"><span>{t("videoTeacher")}</span><input readOnly value={user.name} /></label>}
        <label className="field"><span>{t("videoTitleAm")}</span><input required maxLength={200} value={draft.videoTitle} onChange={(event) => setDraftValue("videoTitle", event.target.value)} /></label>
        {draft.videoUrls.map((url, index) => <label className="field" key={index}><span>{t(`videoLink${index + 1}`)}</span><input type="url" placeholder="https://" value={url}
          onChange={(event) => setDraftValue("videoUrls", draft.videoUrls.map((current, currentIndex) => currentIndex === index ? event.target.value : current))} /></label>)}
        <label className="field"><span>{t("grade")}</span><select required value={draft.grade} onChange={(event) => setDraftValue("grade", event.target.value)}>
          <option value="">{t("selectGrade")}</option>{grades.map((grade) => <option key={grade} value={grade}>{grade}</option>)}
        </select></label>
        <label className="field"><span>{t("videoSection")}</span><select value={draft.sectionId} onChange={(event) => setDraftValue("sectionId", event.target.value)} disabled={!draft.grade}>
          <option value="">{t("wholeGrade")}</option>{formSections.map((section) => <option key={section.id} value={section.id}>{section.name}</option>)}
        </select></label>
        <DatePickerInput label={t("ethiopianDateLabel")} name="video-reservation-date" value={draft.ethiopianDate} required
          onChange={(value) => setDraftValue("ethiopianDate", value)} language={i18n.language} placeholder={t("ethiopianDatePlaceholder")} />
        <label className="field"><span>{t("videoPeriod")}</span><select required value={draft.period} onChange={(event) => setDraftValue("period", event.target.value)} disabled={!draft.grade || !draft.ethiopianDate}>
          <option value="">{t("selectPeriod")}</option>{Array.from({ length: 7 }, (_, index) => index + 1).map((period) => <option key={period} value={period} disabled={occupiedPeriods.has(period)}>
            {period}{occupiedPeriods.has(period) ? ` · ${t("videoSlotUnavailable")}` : ""}
          </option>)}
        </select></label>
        <label className="field video-notes-field"><span>{t("notes")}</span><textarea maxLength={500} value={draft.notes} onChange={(event) => setDraftValue("notes", event.target.value)} /></label>
        <div className="video-booking-actions">
          <button className="button button-primary" disabled={busy || !draft.teacherId}>
            {editing ? <Check size={14} /> : <Plus size={14} />}{t(editing ? "save" : "submitVideoReservation")}
          </button>
          {editing && <button type="button" className="button" onClick={() => { setEditing(null); setDraft(emptyDraft(isAdmin ? "" : user.patronId)); }}>{t("cancel")}</button>}
        </div>
      </form>
    </section>

    <section className="panel video-schedule-panel">
      <div className="panel-head"><div><div className="panel-title">{t("videoReservationSchedule")}</div><div className="panel-subtitle">{t("videoReservationScheduleHelp")}</div></div></div>
      <div className="video-reservation-filters">
        <DatePickerInput label={t("ethiopianDateLabel")} name="video-filter-date" value={filters.date} onChange={(date) => setFilters((current) => ({ ...current, date }))} language={i18n.language} placeholder={t("ethiopianDatePlaceholder")} />
        <label className="field"><span>{t("grade")}</span><select value={filters.grade} onChange={(event) => setFilters((current) => ({ ...current, grade: event.target.value, section: "ALL" }))}>
          <option value="ALL">{t("allGrades")}</option>{grades.map((grade) => <option key={grade} value={grade}>{grade}</option>)}
        </select></label>
        <label className="field"><span>{t("videoSection")}</span><select value={filters.section} onChange={(event) => setFilters((current) => ({ ...current, section: event.target.value }))}>
          <option value="ALL">{t("allSections")}</option><option value="WHOLE">{t("wholeGrade")}</option>{filterSections.map((section) => <option key={section.id} value={section.id}>{section.grade} · {section.name}</option>)}
        </select></label>
        <label className="field"><span>{t("videoPeriod")}</span><select value={filters.period} onChange={(event) => setFilters((current) => ({ ...current, period: event.target.value }))}>
          <option value="ALL">{t("allPeriods")}</option>{Array.from({ length: 7 }, (_, index) => index + 1).map((period) => <option key={period} value={period}>{period}</option>)}
        </select></label>
        {isAdmin && <label className="field"><span>{t("videoTeacher")}</span><select value={filters.teacherId} onChange={(event) => setFilters((current) => ({ ...current, teacherId: event.target.value }))}>
          <option value="ALL">{t("allTeachers")}</option>{teachers.map((teacher) => <option key={teacher.id} value={teacher.id}>{teacher.name}</option>)}
        </select></label>}
        <label className="field"><span>{t("status")}</span><select value={filters.status} onChange={(event) => setFilters((current) => ({ ...current, status: event.target.value }))}>
          <option value="ALL">{t("allStatuses")}</option>{statuses.map((status) => <option key={status} value={status}>{t(`videoStatus${status}`)}</option>)}
        </select></label>
      </div>
      {loading ? <div className="loading-state">{t("loading")}</div> : reservations.length ? <div className="table-wrap">
        <table className="data-table video-reservation-table"><thead><tr>
          <th>{t("videoTeacher")}</th><th>{t("videoTitle")}</th><th>{t("grade")}</th><th>{t("videoSection")}</th><th>{t("ethiopianDateLabel")}</th><th>{t("videoPeriod")}</th><th>{t("status")}</th><th>{t("reviewDetails")}</th><th>{t("actions")}</th>
        </tr></thead><tbody>{reservations.map((reservation) => {
          const canManageReservation = isAdmin || reservation.teacherId === user.patronId;
          const canEdit = canManageReservation && (isAdmin || reservation.status === "PENDING" || reservation.status === "APPROVED");
          return <tr key={reservation.id}>
            <td>{reservation.teacher.name}</td>
            <td><strong>{reservation.videoTitle}</strong>{reservationVideoUrls(reservation).map((url, index) => <a className="video-reservation-link" key={url} href={url} target="_blank" rel="noreferrer">{t(`videoLink${index + 1}`)}</a>)}</td>
            <td>{reservation.grade}</td><td>{reservation.section?.name || reservation.sectionName || t("wholeGrade")}</td>
            <td>{formatEthiopianDate(ethiopianDateToGregorian(reservation.ethiopianDate) || "", i18n.language)}<small className="video-date-key">{reservation.ethiopianDate}</small></td>
            <td>{reservation.period}</td><td><span className={`video-status-badge video-status-${reservation.status.toLowerCase()}`}>{t(`videoStatus${reservation.status}`)}</span></td>
            <td>{reservation.rejectionReason || reservation.reviewedBy?.name || "—"}</td>
            <td><div className="video-row-actions">
              {isAdmin && reservation.status === "PENDING" && <>
                <button type="button" className="button button-primary" disabled={busy} onClick={() => void review(reservation, "APPROVED")}><Check size={12} />{t("videoApprove")}</button>
                <button type="button" className="button button-danger" disabled={busy} onClick={() => void review(reservation, "REJECTED")}><X size={12} />{t("videoReject")}</button>
              </>}
              {canEdit && <button type="button" className="button" disabled={busy} onClick={() => startEdit(reservation)}><Pencil size={12} />{t("edit")}</button>}
              {canManageReservation && (isAdmin || reservation.status === "PENDING" || reservation.status === "APPROVED") && reservation.status !== "CANCELLED" && reservation.status !== "COMPLETED" &&
                <button type="button" className="button" disabled={busy} onClick={() => void changeStatus(reservation, "CANCELLED")}>{t("cancel")}</button>}
              {isAdmin && reservation.status === "APPROVED" && <button type="button" className="button" disabled={busy} onClick={() => void changeStatus(reservation, "COMPLETED")}>{t("markCompleted")}</button>}
              {isAdmin && <button type="button" className="button button-danger" disabled={busy} aria-label={t("delete")} onClick={() => void remove(reservation)}><Trash2 size={12} /></button>}
            </div></td>
          </tr>;
        })}</tbody></table>
      </div> : <div className="empty-state">{t("videoNoReservations")}</div>}
    </section>
  </div>;
}
