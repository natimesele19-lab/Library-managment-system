import { Component, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ChangeEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import {
  Activity, ArrowDownToLine, ArrowLeft, ArrowUpFromLine, Bell, BookMarked, BookOpen, Building2, CircleAlert,
  CalendarDays, Camera, ChartNoAxesCombined, Check, ChevronDown, ChevronLeft, ChevronRight, CircleDollarSign,
  Clock3, Download, ExternalLink, Eye, EyeOff, FileAudio, FileText, GraduationCap, Languages, LayoutGrid, List, Maximize2, Minimize2, Moon, Play,
  KeyRound, LayoutDashboard, LibraryBig, LogOut, Menu, MoreHorizontal, Package, Pencil, Plus, Search,
  MapPin, Mail, Palette, Phone, Power, QrCode, RotateCcw, Settings, ShieldCheck, SlidersHorizontal, Sun, Trash2, Type, Users, WifiOff, X,
} from "lucide-react";
import {
  Area, AreaChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip,
  XAxis, YAxis,
} from "recharts";
import { api, download, request, setApiTenantId, type ApiRecord } from "./api";
import i18n, { getSafeTranslation } from "./i18n";
import { contrastingText, DEFAULT_LIBRARY_SETTINGS, DEFAULT_PLATFORM_CUSTOMIZATION, PLATFORM_PALETTES, PLATFORM_NAME, useSettings, type BrandColors, type LibrarySettings, type PlatformCustomization } from "./SettingsContext";
import { CameraScanner } from "./CameraScanner";
import { BorrowerLookup } from "./BorrowerLookup";
import { IDCard, type IDCardPatron } from "./IDCard";
import { ExamSheetsPage } from "./ExamSheetsPage";
import { VideoReservationsPage } from "./VideoReservationsPage";
import { PushNotificationControl } from "./PushNotificationControl";
import { PaginationControls } from "./PaginationControls";
import { LandingPage } from "./LandingPage";
import { ResourceCover } from "./ResourceCover";
import { DatePickerInput, ethiopianDateToGregorian, formatEthiopianDate, gregorianDateToEthiopian, todayEthiopianDate } from "./EthiopianDateInput";

const PdfCanvasViewer = lazy(() => import("./PdfCanvasViewer").then((module) => ({ default: module.PdfCanvasViewer })));

type Page = "dashboard" | "notifications" | "books" | "examSheets" | "students" | "staff" | "idCards" | "circulation" | "teacherBorrowing" | "returns" | "borrowerSummary" | "reservations" | "videoReservations" | "inventory" | "media" | "reports" | "settings";
type CrudPage = Exclude<Page, "dashboard" | "notifications" | "idCards" | "circulation" | "teacherBorrowing" | "returns" | "borrowerSummary" | "reservations" | "videoReservations" | "reports" | "settings">;
const isCrudPage = (page: Page): page is CrudPage =>
  page === "books" || page === "examSheets" || page === "students" || page === "staff" || page === "inventory" || page === "media";
type Row = ApiRecord & { [key: string]: unknown };
type ViewMode = "grid" | "list";
type PortalMediaType = "PDF" | "AUDIO" | "VIDEO";
type PortalTab = "dashboard" | "catalog" | "digitalMedia" | "loans" | "reservations" | "videoReservations" | "notifications";
type MediaPreviewInfo = { title: string; type: string; url: string; youtubeUrl?: string };
type BorrowerRow = Row & { name: string; memberCode: string; type: "STUDENT" | "TEACHER"; gender?: string; active?: boolean };
type ActivityAudit = {
  id: string; action: string; entity: string; entityId?: string | null; details?: string | null;
  createdAt: string; user?: { name?: string | null } | null;
};
type Stats = {
  totalBooks: number; totalExamSheets: number; borrowedBooks: number; activeStudents: number; overdueBooks: number;
  overdueStudentBooks: number; overdueTeacherBooks: number;
  borrowersThisMonth: number; finesCollected: number;
  borrowingTrends: { month: string; borrowed: number; returned: number }[];
  categories: { name: string; value: number }[];
  bookCategories: { name: string; count: number }[];
  recentLoans: Row[];
};
function youtubeMediaLink(value: unknown): { videoId?: string; playlistId?: string } | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase().replace(/^www\./, "");
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
    if (host !== "youtu.be" && !["youtube.com", "m.youtube.com", "youtube-nocookie.com"].includes(host)) return null;
    const playlistPath = url.pathname.match(/^\/playlist(?:\/([^/?]+))?\/?$/);
    const playlistPathId = playlistPath?.[1] || "";
    if (url.searchParams.has("list") || playlistPath) {
      const playlistId = url.searchParams.get("list") || playlistPathId;
      return /^[A-Za-z0-9_-]+$/.test(playlistId) ? { playlistId } : null;
    }
    const videoId = host === "youtu.be"
      ? url.pathname.split("/").filter(Boolean)[0] || ""
      : url.searchParams.get("v") || url.pathname.match(/^\/(?:embed|shorts|live|v)\/([^/?]+)/)?.[1] || "";
    return /^[A-Za-z0-9_-]{11}$/.test(videoId) ? { videoId } : null;
  } catch {
    return null;
  }
}
const youtubeVideoId = (value: unknown) => youtubeMediaLink(value)?.videoId || "";
function portalMediaType(item: Row): PortalMediaType | null {
  const filePath = toText(item.filePath || item.url);
  const mediaType = toText(item.mediaType).toUpperCase();
  const mimeType = toText(item.mimeType).toLowerCase();
  if (mediaType === "VIDEO" || youtubeMediaLink(filePath)) return "VIDEO";
  if (mediaType === "PDF" || mimeType === "application/pdf" || /\.pdf(?:$|[?#])/i.test(filePath)) return "PDF";
  if (mediaType === "AUDIO" || mimeType.startsWith("audio/")) return "AUDIO";
  return null;
}
const EMPTY_STATS: Stats = {
  totalBooks: 0,
  totalExamSheets: 0,
  borrowedBooks: 0,
  activeStudents: 0,
  overdueBooks: 0,
  overdueStudentBooks: 0,
  overdueTeacherBooks: 0,
  borrowersThisMonth: 0,
  finesCollected: 0,
  borrowingTrends: [],
  categories: [],
  bookCategories: [],
  recentLoans: [],
};
type FormField = { id?: string; key: string; label: string; labelAm?: string | null; type: string; required?: boolean; entity?: string; placeholder?: string };
type Account = { id: string; name: string; username?: string; email: string; role: string; tenantId?: string | null; patronId?: string; patronType?: "STUDENT" | "TEACHER"; memberCode?: string; mustChangePassword?: boolean };
type PlatformTenant = {
  id: string; slug: string; name: string; city: string; region: string; contactEmail: string; contactPhone: string;
  active: boolean; createdAt: string; adminEmail: string; logoUrl: string; _count?: { books: number; patrons: number; users: number };
  plan: PlatformCustomization["defaultPlan"]; bookQuota: number; memberQuota: number; storageQuotaMb: number;
};
type PlatformMetrics = { totalSchools: number; totalBooks: number; activeMembers: number };
type PlatformTenantDraft = Partial<PlatformTenant> & { adminPassword?: string };
type PortalReservation = Row & { status: "REQUESTED" | "RESERVED" | "FULFILLED" | "CANCELLED"; book?: Row | null; examSheet?: Row | null; bookId?: string | null; examSheetId?: string | null };
type StaffReservation = PortalReservation & { patron: Row };

function savedAccount(): Account | null {
  try {
    const value = localStorage.getItem("library-user");
    return value ? JSON.parse(value) as Account : null;
  } catch {
    localStorage.removeItem("library-user");
    return null;
  }

}

async function uploadLibraryLogo(file: File, endpoint = "/upload"): Promise<string> {
  if (!file.type.startsWith("image/")) throw new Error("Choose an image file for the library logo.");
  if (file.size > 5 * 1024 * 1024) throw new Error("The logo must be 5 MB or smaller.");
  const data = new FormData();
  data.append("file", file);
  const result = await request<{ secure_url: string }>(endpoint, { method: "POST", body: data });
  const logoUrl = secureFileUrl(result.secure_url);
  if (!logoUrl) throw new Error("The server did not return a valid secure logo URL.");
  return logoUrl;
}

const navItems: { page: Page; icon: typeof LayoutDashboard; label: string; section: "main" | "manage" }[] = [
  { page: "dashboard", icon: LayoutDashboard, label: "dashboard", section: "main" },
  { page: "notifications", icon: Bell, label: "notifications", section: "main" },
  { page: "books", icon: BookOpen, label: "books", section: "manage" },
  { page: "examSheets", icon: FileText, label: "examSheets", section: "manage" },
  { page: "students", icon: GraduationCap, label: "students", section: "manage" },
  { page: "staff", icon: Users, label: "staff", section: "manage" },
  { page: "idCards", icon: QrCode, label: "idCards", section: "manage" },
  { page: "circulation", icon: ArrowUpFromLine, label: "borrowBooks", section: "manage" },
  { page: "teacherBorrowing", icon: BookOpen, label: "teacherBorrowing", section: "manage" },
  { page: "returns", icon: RotateCcw, label: "returnBooks", section: "manage" },
  { page: "borrowerSummary", icon: ChartNoAxesCombined, label: "borrowerSummary", section: "manage" },
  { page: "reservations", icon: BookMarked, label: "reservationQueue", section: "manage" },
  { page: "videoReservations", icon: CalendarDays, label: "videoReservations", section: "manage" },
  { page: "inventory", icon: Package, label: "inventory", section: "manage" },
  { page: "media", icon: FileAudio, label: "media", section: "manage" },
  { page: "reports", icon: ChartNoAxesCombined, label: "reports", section: "main" },
  { page: "settings", icon: Settings, label: "settings", section: "main" },
];

const mediaCategories = ["Textbooks", "Course Materials", "Exam Sheets", "Fiction", "Others"];
const pdfCategoryBoxes = ["Textbooks", "Course Materials", "Exam Sheets", "Fiction", "Others"];
const videoGradeCategories = Array.from({ length: 12 }, (_, index) => `Grade ${index + 1}`);
function normalizedPdfCategory(item: Row): string {
  const key = toText(item.key);
  if (key.startsWith("exam-sheet:")) return "Exam Sheets";
  const category = toText(item.category).trim().toLowerCase();
  if (category === "textbook" || category === "textbooks") return "Textbooks";
  if (category === "course material" || category === "course materials") return "Course Materials";
  if (category === "exam sheet" || category === "exam sheets") return "Exam Sheets";
  if (category === "fiction") return "Fiction";
  if (key.startsWith("book:")) return "Textbooks";
  return "Others";
}

const pageConfig: Record<CrudPage, {
  endpoint: string; title: string; description: string; icon: typeof BookOpen; fields: FormField[];
}> = {
  books: {
    endpoint: "/books", title: "booksManagement", description: "searchAndManage", icon: BookMarked,
    fields: [
      { key: "title", label: "title", type: "text", required: true },
      { key: "author", label: "author", type: "text", required: true },
      { key: "isbn", label: "isbn", type: "text" },
      { key: "category", label: "category", type: "text" },
      { key: "copies", label: "quantity", type: "number", required: true },
      { key: "shelfLocation", label: "location", type: "text" },
      { key: "description", label: "description", type: "text" },
      { key: "publisher", label: "publisher", type: "text" },
      { key: "publishedYear", label: "publishedYear", type: "number" },
      { key: "filePath", label: "fileUrl", type: "url" },
    ],
  },
  examSheets: {
    endpoint: "/exam-sheets", title: "examSheets", description: "examSheetsDescription", icon: FileText,
    fields: [
      { key: "title", label: "title", type: "text", required: true },
      { key: "subject", label: "subject", type: "text" },
      { key: "category", label: "category", type: "text" },
      { key: "grade", label: "grade", type: "text" },
      { key: "examYear", label: "examYear", type: "number" },
      { key: "copies", label: "quantity", type: "number", required: true },
      { key: "description", label: "description", type: "text" },
      { key: "filePath", label: "fileUrl", type: "url" },
    ],
  },
  students: {
    endpoint: "/patrons?type=STUDENT", title: "students", description: "searchAndManagePeople", icon: GraduationCap,
    fields: [
      { key: "name", label: "name", type: "text", required: true },
      { key: "gender", label: "gender", type: "select" },
      { key: "email", label: "email", type: "email", required: true },
      { key: "phone", label: "phone", type: "tel" },
      { key: "grade", label: "grade", type: "text" },
      { key: "memberCode", label: "memberCode", type: "text", placeholder: "memberCodePlaceholder" },
    ],
  },
  staff: {
    endpoint: "/patrons?type=TEACHER", title: "staff", description: "searchAndManagePeople", icon: Users,
    fields: [
      { key: "name", label: "name", type: "text", required: true },
      { key: "gender", label: "gender", type: "select" },
      { key: "email", label: "email", type: "email", required: true },
      { key: "phone", label: "phone", type: "tel" },
      { key: "department", label: "department", type: "text" },
      { key: "memberCode", label: "memberCode", type: "text", placeholder: "memberCodePlaceholder" },
    ],
  },
  inventory: {
    endpoint: "/inventory", title: "inventoryManagement", description: "browseInventory", icon: Package,
    fields: [
      { key: "name", label: "asset", type: "text", required: true },
      { key: "category", label: "category", type: "text", required: true },
      { key: "quantity", label: "quantity", type: "number", required: true },
      { key: "location", label: "location", type: "text" },
      { key: "condition", label: "condition", type: "select", required: true },
      { key: "value", label: "value", type: "number" },
      { key: "purchaseDate", label: "purchaseDate", type: "date" },
      { key: "notes", label: "notes", type: "text" },
    ],
  },
  media: {
    endpoint: "/media", title: "mediaHub", description: "resourcesDescription", icon: FileAudio,
    fields: [
      { key: "title", label: "title", type: "text", required: true },
      { key: "author", label: "author", type: "text" },
      { key: "mediaType", label: "type", type: "select", required: true },
    ],
  },
};

const colors = ["#518970", "#92b49c", "#d2a66a", "#afc6b6", "#7896a1"];
const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const amharicMonths = ["ጃን", "ፌብ", "ማር", "ኤፕ", "ሜይ", "ጁን", "ጁላይ", "ኦገስት", "ሴፕ", "ኦክቶ", "ኖቬ", "ዲሴ"];
const toText = (value: unknown) => (value == null ? "" : String(value));
const normalizeDirectPdfUrl = (...values: unknown[]) => {
  const backendFileRoute = /^\/(?:api\/)?(?:books|exam-sheets|media)\/[^/]+\/file\/?$/i;
  for (const value of values) {
    if (typeof value !== "string" || !value.trim()) continue;
    const raw = value.trim();
    const candidate = raw.startsWith("//res.cloudinary.com/")
      ? `https:${raw}`
      : /^res\.cloudinary\.com\//i.test(raw)
        ? `https://${raw}`
        : /^\/[^/]+\/(?:image|raw|auto)\/upload\//i.test(raw)
          ? `https://res.cloudinary.com${raw}`
          : raw;
    let url: URL;
    try {
      url = new URL(candidate);
    } catch {
      continue;
    }
    if (url.username || url.password || backendFileRoute.test(url.pathname)) continue;
    if (url.protocol === "http:" && url.hostname.toLowerCase() === "res.cloudinary.com") url.protocol = "https:";
    if (url.protocol !== "https:" || url.hostname.toLowerCase() !== "res.cloudinary.com" ||
        !/^\/[^/]+\/(?:image|raw|auto)\/upload\//i.test(url.pathname)) continue;
    return url.href;
  }
  return "";
};
const secureFileUrl = (value: unknown) => {
  if (typeof value !== "string") return "";
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !/^\/(?:api\/)?(?:books|exam-sheets|media)\/[^/]+\/file\/?$/i.test(url.pathname)
      ? url.href
      : "";
  } catch {
    return "";
  }
};
function resourceCoverImage(record: Row) {
  const fields = record.customFields;
  const customCover = fields && typeof fields === "object" && !Array.isArray(fields)
    ? Object.entries(fields).find(([key]) => /cover|thumbnail/i.test(key))?.[1]
    : undefined;
  return secureFileUrl(record.coverImage || record.coverUrl || record.coverPath || customCover);
}
const toFiniteNumber = (value: unknown) => {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
};
const formatMoney = (value: unknown, currency: string) => `${toFiniteNumber(value).toFixed(2)} ${currency}`;
const localizeMonths = <T extends { month: string },>(data: T[]) => data.map((item) => {
  const index = monthNames.indexOf(item.month);
  return { ...item, month: i18n.language === "am" && index >= 0 ? amharicMonths[index] : item.month };
});
const dateAfterDays = (days: number) => {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
};

function MediaPreviewDialog({ preview, onClose, t }: {
  preview: MediaPreviewInfo; onClose: () => void; t: (key: string) => string;
}) {
  const viewerRef = useRef<HTMLDivElement>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [fullscreenError, setFullscreenError] = useState("");

  useEffect(() => {
    const updateFullscreen = () => setFullscreen(document.fullscreenElement === viewerRef.current);
    document.addEventListener("fullscreenchange", updateFullscreen);
    return () => document.removeEventListener("fullscreenchange", updateFullscreen);
  }, []);

  async function toggleFullscreen() {
    const viewer = viewerRef.current;
    if (!viewer) return;
    setFullscreenError("");
    try {
      if (document.fullscreenElement === viewer) await document.exitFullscreen();
      else {
        if (document.fullscreenElement) await document.exitFullscreen();
        await viewer.requestFullscreen();
      }
    } catch (cause) {
      setFullscreenError(cause instanceof Error ? cause.message : "Unable to change fullscreen mode.");
    }
  }

  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <div className={`modal media-preview-modal ${preview.type === "PDF" ? "media-preview-pdf-modal" : ""}`} role="dialog" aria-modal="true" ref={viewerRef}>
      <div className="modal-head">
        <div className="modal-title">{preview.title}</div>
        <div className="media-preview-controls">
          {preview.type === "PDF" && <>
            <button type="button" className="button media-preview-fullscreen" onClick={() => void toggleFullscreen()} aria-label={t(fullscreen ? "exitFullScreen" : "fullScreen")} title={t(fullscreen ? "exitFullScreen" : "fullScreen")}>
              {fullscreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}<span>{t(fullscreen ? "exitFullScreen" : "fullScreen")}</span>
            </button>
          </>}
          <button className="row-action" aria-label={t("cancel")} onClick={onClose}><X size={17} /></button>
        </div>
      </div>
      {fullscreenError && <div className="notice" role="alert">{fullscreenError}</div>}
      {preview.type === "VIDEO" && preview.youtubeUrl ? <div className="media-video-preview">
        <iframe title={preview.title} src={preview.url} className="media-video-player" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" allowFullScreen referrerPolicy="strict-origin-when-cross-origin" />
        <a className="button media-video-open-youtube" href={preview.youtubeUrl} target="_blank" rel="noopener noreferrer">{t("openOnYoutube")} <ExternalLink size={13} /></a>
      </div>
        : preview.type === "PDF" ? <Suspense fallback={<div className="pdf-viewer-status" role="status">{t("loading")}</div>}><PdfCanvasViewer url={preview.url} t={t} /></Suspense>
          : preview.type === "IMAGE" ? <img alt={preview.title} src={preview.url} style={{ display: "block", maxWidth: "100%", maxHeight: "70vh", margin: "0 auto" }} />
            : preview.type === "AUDIO" ? <audio controls src={preview.url} style={{ width: "100%", margin: "34px 0" }}>{t("audioPlaybackNotSupported")}</audio>
              : <a className="button" href={preview.url} target="_blank" rel="noopener noreferrer">{t("openFile")}</a>}
    </div>
  </div>;
}

function NotificationsPage({ records, stats, loading, online, clearedIds, onClear, t, onNavigate }: {
  records: ActivityAudit[]; stats: Stats; loading: boolean; online: boolean;
  clearedIds: string[]; onClear: (ids: string[]) => void;
  t: (key: string) => string; onNavigate: (page: Page) => void;
}) {
  const [filter, setFilter] = useState("ALL");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const normalizedSearch = search.trim().toLowerCase();
  const auditEntries = records.map((record) => {
    let details: Record<string, unknown> = {};
    try {
      details = JSON.parse(record.details || "{}") as Record<string, unknown>;
    } catch {
      details = {};
    }
    const entity = record.entity.toUpperCase();
    const action = record.action.toUpperCase();
    const category = entity === "LOAN" || entity === "LOAN_ITEM" ? details.borrowerType === "TEACHER" ? "teacherBorrowing" : "borrowing"
      : entity === "BOOK_RESERVATION" || entity === "VIDEO_RESERVATION" ? "reservations"
        : ["BOOK", "EXAM_SHEET", "MEDIA", "INVENTORY"].includes(entity) ? "collection" : "system";
    const reservationStatus = typeof details.status === "string" ? details.status : "";
    const actionKey = entity === "VIDEO_RESERVATION" && ["PENDING", "APPROVED", "REJECTED", "CANCELLED", "COMPLETED"].includes(reservationStatus)
      ? `videoStatus${reservationStatus}`
      : action === "CREATE" || action === "UPLOAD" ? "notificationCreated"
      : action === "UPDATE" ? "notificationUpdated"
        : action === "DELETE" ? "notificationDeleted"
          : action === "RETURN" || action === "SCAN_RETURN" ? "notificationReturned"
            : action === "FULFILL_BOOK_RESERVATION" ? "notificationReservationFulfilled"
              : action === "FINE_PAYMENT" ? "notificationFinePaid" : "notificationActivity";
    const entityKey = entity === "VIDEO_RESERVATION" ? "videoReservations"
      : entity === "BOOK" ? "books"
      : entity === "EXAM_SHEET" ? "examSheet"
        : entity === "BOOK_RESERVATION" ? "reservationQueue"
          : entity === "LOAN" || entity === "LOAN_ITEM" ? "borrowBooks"
            : entity === "MEDIA" ? "media" : entity === "INVENTORY" ? "inventory" : "system";
    const target: Page = category === "borrowing" || category === "teacherBorrowing"
      ? category === "teacherBorrowing" ? "teacherBorrowing" : "circulation"
      : entity === "VIDEO_RESERVATION" ? "videoReservations"
        : category === "reservations" ? "reservations"
        : entity === "EXAM_SHEET" ? "examSheets" : entity === "MEDIA" ? "media"
          : entity === "INVENTORY" ? "inventory" : entity === "BOOK" ? "books" : "dashboard";
    return {
      id: record.id,
      category,
      title: `${t(actionKey)} · ${t(entityKey)}`,
      description: entity === "VIDEO_RESERVATION"
        ? [typeof details.videoTitle === "string" ? details.videoTitle : "", typeof details.grade === "number" ? `${t("grade")}: ${details.grade}` : "",
          typeof details.ethiopianDate === "string" ? `${t("ethiopianDateLabel")}: ${details.ethiopianDate}` : "",
          typeof details.period === "number" ? `${t("videoPeriod")}: ${details.period}` : "",
          typeof details.rejectionReason === "string" ? details.rejectionReason : ""].filter(Boolean).join(" · ")
        : `${record.user?.name || t("system")} · ${new Date(record.createdAt).toLocaleString(i18n.language)}`,
      icon: category === "borrowing" || category === "teacherBorrowing" ? BookOpen : category === "reservations" ? BookMarked : category === "system" ? CircleAlert : Activity,
      target,
      searchText: `${record.action} ${record.entity} ${record.user?.name || ""}`.toLowerCase(),
    };
  });
  const systemEntries = [
    ...(stats.overdueStudentBooks > 0 ? [{
      id: `system-overdue-student-${stats.overdueStudentBooks}`,
      category: "borrowing",
      title: `${t("overdue")} · ${t("borrowBooks")}`,
      description: t("overdueAlert").replace("{{count}}", String(stats.overdueStudentBooks)),
      icon: CircleAlert,
      target: "circulation" as Page,
      searchText: `${t("overdue")} ${t("borrowBooks")} ${t("notifications")}`.toLowerCase(),
    }] : []),
    ...(stats.overdueTeacherBooks > 0 ? [{
      id: `system-overdue-teacher-${stats.overdueTeacherBooks}`,
      category: "teacherBorrowing",
      title: `${t("overdue")} · ${t("teacherBorrowing")}`,
      description: t("overdueAlert").replace("{{count}}", String(stats.overdueTeacherBooks)),
      icon: CircleAlert,
      target: "teacherBorrowing" as Page,
      searchText: `${t("overdue")} ${t("teacherBorrowing")} ${t("notifications")}`.toLowerCase(),
    }] : []),
    ...(!online ? [{
      id: "system-offline",
      category: "system",
      title: t("offlineStatus"),
      description: t("offlineNotification"),
      icon: CircleAlert,
      target: "dashboard" as Page,
      searchText: `${t("offlineStatus")} ${t("notifications")}`.toLowerCase(),
    }] : []),
  ];
  const allEntries = [...systemEntries, ...auditEntries];
  const legacyOverdueId = `system-overdue-${stats.overdueBooks}`;
  const entries = allEntries
    .filter((entry) => !clearedIds.includes(entry.id) &&
      !(entry.id.startsWith("system-overdue-") && clearedIds.includes(legacyOverdueId)))
    .filter((entry) => filter === "ALL" || entry.category === filter)
    .filter((entry) => !normalizedSearch || `${entry.title} ${entry.description} ${entry.searchText}`.toLowerCase().includes(normalizedSearch));
  const pageCount = Math.max(1, Math.ceil(entries.length / pageSize));
  const currentPage = Math.min(page, pageCount);
  const pageEntries = entries.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const filters = [["ALL", "all"], ["borrowing", "borrowBooks"], ["teacherBorrowing", "teacherBorrowing"], ["collection", "collectionActivity"], ["reservations", "reservationQueue"], ["system", "systemAlerts"]] as const;

  return <section className="notifications-page">
    <div className="page-heading"><div><div className="eyebrow">{t("overview")} · {t("notifications")}</div><h1 className="page-title">{t("notifications")}</h1><p className="page-description">{t("notificationsDescription")}</p></div></div>
    <PushNotificationControl t={t} />
    <div className="notification-tools">
      <div className="notification-filters" role="group" aria-label={t("filterNotifications")}>
        {filters.map(([value, label]) => <button key={value} type="button" className={`button ${filter === value ? "active" : ""}`}
          aria-pressed={filter === value} onClick={() => { setFilter(value); setPage(1); }}>{t(label)}</button>)}
      </div>
      <label className="notification-search"><Search size={14} /><input aria-label={t("search")} placeholder={t("search")} value={search} onChange={(event) => { setSearch(event.target.value); setPage(1); }} /></label>
      <button type="button" className="button button-danger" disabled={!allEntries.some((entry) => !clearedIds.includes(entry.id))}
        onClick={() => {
          if (window.confirm(t("confirmClearNotifications"))) onClear(allEntries.map((entry) => entry.id));
        }}><Trash2 size={13} />{t("clearNotifications")}</button>
    </div>
    {loading ? <div className="panel loading-state">{t("loading")}</div>
      : entries.length ? <div className="notification-feed">{pageEntries.map((entry) => {
        const Icon = entry.icon;
        const categoryLabel = filters.find(([value]) => value === entry.category)?.[1] || "systemAlerts";
        return <article className={`panel notification-card notification-${entry.category}`} key={entry.id}>
          <span className="notification-icon"><Icon size={17} /></span>
          <div className="notification-content"><div className="notification-card-heading"><h2>{entry.title}</h2><span className="notification-category">{t(categoryLabel)}</span></div>
            <p>{entry.description}</p></div>
          <div className="notification-card-actions">
            <button type="button" className="button notification-open" onClick={() => onNavigate(entry.target)}>{t("view")}</button>
            <button type="button" className="button button-danger notification-delete" onClick={() => onClear([entry.id])}><Trash2 size={13} />{t("delete")}</button>
          </div>
        </article>;
      })}</div>
        : <div className="panel empty-state">{normalizedSearch ? t("noMatchingNotifications") : t("noNotifications")}</div>}
    {!loading && <PaginationControls total={entries.length} page={currentPage} pageSize={pageSize}
      onPageChange={setPage} onPageSizeChange={(size) => { setPageSize(size); setPage(1); }} t={t} />}
  </section>;
}

function Brand({ libraryName, logoUrl = "" }: { libraryName: string; logoUrl?: string }) {
  const { t } = useTranslation();
  return <div className="brand">
    <div className="brand-mark">{logoUrl ? <img src={logoUrl} alt="" /> : <LibraryBig size={20} strokeWidth={1.8} />}</div>
    <div><div className="brand-name">{libraryName}</div><div className="brand-caption">{t("tagline")}</div></div>
  </div>;
}

type InstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

function InstallAppControl({ t }: { t: (key: string) => string }) {
  const [installPrompt, setInstallPrompt] = useState<InstallPromptEvent | null>(null);
  const [installed, setInstalled] = useState(() => window.matchMedia("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true);
  const [online, setOnline] = useState(navigator.onLine);
  const [showHelp, setShowHelp] = useState(false);
  const [installError, setInstallError] = useState("");
  const isIos = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

  useEffect(() => {
    const handleInstallPrompt = (event: Event) => {
      event.preventDefault();
      setInstallPrompt(event as InstallPromptEvent);
    };
    const handleInstalled = () => {
      setInstalled(true);
      setInstallPrompt(null);
      setShowHelp(false);
    };
    const handleOnline = () => setOnline(true);
    const handleOffline = () => setOnline(false);
    window.addEventListener("beforeinstallprompt", handleInstallPrompt);
    window.addEventListener("appinstalled", handleInstalled);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("beforeinstallprompt", handleInstallPrompt);
      window.removeEventListener("appinstalled", handleInstalled);
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  async function install() {
    setInstallError("");
    if (!installPrompt) {
      setShowHelp(true);
      return;
    }
    try {
      await installPrompt.prompt();
      const choice = await installPrompt.userChoice;
      setInstallPrompt(null);
      if (choice.outcome === "accepted") setInstalled(true);
    } catch (cause) {
      setInstallError(cause instanceof Error ? cause.message : t("installFailed"));
      setShowHelp(true);
    }
  }

  return <div className="pwa-controls">
    {!installed && <button type="button" className="lang-button pwa-install-button" aria-label={t("installApp")} title={t("installApp")} onClick={() => void install()}>
      <Download size={13} /><span>{t("installApp")}</span>
    </button>}
    {!online && <span className="pwa-offline" role="status"><WifiOff size={13} />{t("offlineStatus")}</span>}
    {showHelp && !installed && <div className="pwa-install-backdrop" onClick={() => setShowHelp(false)}>
      <section className="pwa-install-dialog" role="dialog" aria-modal="true" aria-labelledby="pwa-install-title"
        onClick={(event) => event.stopPropagation()} onKeyDown={(event) => { if (event.key === "Escape") setShowHelp(false); }}>
        <button type="button" className="pwa-install-close" aria-label={t("close")} onClick={() => setShowHelp(false)}><X size={17} /></button>
        <div className="pwa-install-dialog-icon"><Download size={20} /></div>
        <h2 id="pwa-install-title">{t("installApp")}</h2>
        <p>{isIos ? t("installIOSHelp") : /Android/i.test(navigator.userAgent) ? t("installAndroidHelp") : t("installDesktopHelp")}</p>
        {installError && <p className="notice" role="alert">{installError}</p>}
        <button type="button" className="button button-primary" onClick={() => setShowHelp(false)}>{t("close")}</button>
      </section>
    </div>}
  </div>;
}

function Login({ onLogin, onBackToLanding, logoUrl, colors }: {
  onLogin: (token: string, user: Account) => void; onBackToLanding: () => void; logoUrl: string; colors: BrandColors;
}) {
  const { t } = useTranslation();
  type LoginView = "login" | "firstChange" | "resetRequest" | "resetVerify" | "resetPassword";
  const [view, setView] = useState<LoginView>("login");
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [setupToken, setSetupToken] = useState("");
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [resetToken, setResetToken] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      if (view === "login") {
        const result = await api.post<{ token?: string; user?: Account; mustChangePassword?: boolean; setupToken?: string }>("/auth/login", { identifier, password });
        if (result.mustChangePassword && result.setupToken) {
          setSetupToken(result.setupToken);
          setView("firstChange");
          setPassword("");
          setNotice("");
          return;
        }
        if (!result.token || !result.user) throw new Error("Unable to sign in.");
        localStorage.setItem("library-token", result.token);
        localStorage.setItem("library-user", JSON.stringify(result.user));
        onLogin(result.token, result.user);
      } else if (view === "firstChange") {
        if (newPassword !== confirmPassword) {
          setError(t("passwordMismatch"));
          return;
        }
        const result = await api.post<{ token: string; user: Account }>("/auth/first-login-change", { setupToken, newPassword });
        localStorage.setItem("library-token", result.token);
        localStorage.setItem("library-user", JSON.stringify(result.user));
        onLogin(result.token, result.user);
      } else if (view === "resetRequest") {
        const languageCode = (i18n.resolvedLanguage || i18n.language).split("-")[0];
        const language = languageCode === "am" || languageCode === "om" ? languageCode : "en";
        await api.post("/auth/password-reset/request", { phone, language });
        setView("resetVerify");
        setNotice(t("otpSentNotice"));
      } else if (view === "resetVerify") {
        const result = await api.post<{ resetToken: string }>("/auth/password-reset/verify", { phone, code });
        setResetToken(result.resetToken);
        setView("resetPassword");
        setNotice("");
      } else {
        if (newPassword !== confirmPassword) {
          setError(t("passwordMismatch"));
          return;
        }
        await api.post("/auth/password-reset/complete", { resetToken, newPassword });
        setView("login");
        setIdentifier(phone);
        setPassword("");
        setNewPassword("");
        setConfirmPassword("");
        setCode("");
        setResetToken("");
        setSetupToken("");
        setNotice(t("passwordResetSuccess"));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to sign in.");
    } finally {
      setBusy(false);
    }
  }

  function openPasswordReset() {
    setPhone(identifier);
    setView("resetRequest");
    setError("");
    setNotice("");
  }
  function returnToLogin() {
    setView("login");
    setError("");
    setNotice("");
  }
  const title = view === "login" ? t("signIn")
    : view === "firstChange" ? t("setNewPassword")
      : view === "resetRequest" ? t("forgotPassword")
        : view === "resetVerify" ? t("verifyCode") : t("resetPassword");

  return <main className="login-wrap" style={{
    "--login-primary": `var(--ui-accent, ${colors.primary})`,
    "--login-secondary": colors.secondary,
    "--login-primary-text": `var(--ui-accent-text, ${contrastingText(colors.primary)})`,
  } as CSSProperties}>
    <div className="login-grid-overlay" aria-hidden="true" />
    <div className="login-layout">
      <section className="login-form-panel" aria-labelledby="login-form-title">
        <form className="login-card" onSubmit={submit}>
          <div className="login-form-mark">
            <button type="button" className="login-logo-home" aria-label={t("loginLogoHome")} title={t("loginLogoHome")} onClick={onBackToLanding}>
              {logoUrl ? <img src={secureFileUrl(logoUrl)} alt="" /> : <LibraryBig size={19} />}
            </button>
            <span><strong>{PLATFORM_NAME}</strong></span>
          </div>
          <h2 id="login-form-title" className="page-title">{title}</h2>
          {view === "login" ? <>
            <div className="field" style={{ marginBottom: 15 }}><label htmlFor="login-identifier">{t("unifiedLoginIdentifier")}</label><input id="login-identifier" type="text" autoComplete="username" placeholder={t("unifiedLoginPlaceholder")} required value={identifier} onChange={(event) => setIdentifier(event.target.value)} /></div>
            <div className="field"><label htmlFor="login-password">{t("password")}</label><input id="login-password" type="password" autoComplete="current-password" placeholder={t("passwordPlaceholder")} required value={password} onChange={(event) => setPassword(event.target.value)} /></div>
          </> : view === "firstChange" ? <>
            <p className="login-help">{t("firstLoginPasswordHelp")}</p>
            <div className="field"><label htmlFor="first-new-password">{t("newPassword")}</label><input id="first-new-password" type="password" autoComplete="new-password" minLength={6} maxLength={72} required value={newPassword} onChange={(event) => setNewPassword(event.target.value)} /></div>
            <div className="field"><label htmlFor="first-confirm-password">{t("confirmPassword")}</label><input id="first-confirm-password" type="password" autoComplete="new-password" minLength={6} maxLength={72} required value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} /></div>
          </> : view === "resetRequest" ? <>
            <p className="login-help">{t("forgotPasswordHelp")}</p>
            <div className="field"><label htmlFor="reset-phone">{t("phone")}</label><input id="reset-phone" type="tel" autoComplete="tel" required value={phone} onChange={(event) => setPhone(event.target.value)} /></div>
          </> : view === "resetVerify" ? <>
            <p className="login-help">{t("otpSentNotice")}</p>
            <div className="field"><label htmlFor="reset-code">{t("verificationCode")}</label><input id="reset-code" type="text" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" minLength={6} maxLength={6} required value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))} /></div>
          </> : <>
            <p className="login-help">{t("changePasswordHelp")}</p>
            <div className="field"><label htmlFor="reset-new-password">{t("newPassword")}</label><input id="reset-new-password" type="password" autoComplete="new-password" minLength={6} maxLength={72} required value={newPassword} onChange={(event) => setNewPassword(event.target.value)} /></div>
            <div className="field"><label htmlFor="reset-confirm-password">{t("confirmPassword")}</label><input id="reset-confirm-password" type="password" autoComplete="new-password" minLength={6} maxLength={72} required value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} /></div>
          </>}
          {notice && <div className="login-notice" role="status">{notice}</div>}
          {error && <div className="login-error" role="alert">{error}</div>}
          <button className="button button-primary" disabled={busy}>{busy ? t("loading") : view === "login" ? t("signIn") : view === "firstChange" ? t("savePassword") : view === "resetRequest" ? t("sendVerificationCode") : view === "resetVerify" ? t("verifyCode") : t("resetPassword")}<span aria-hidden="true">→</span></button>
          {view === "login" ? <button type="button" className="login-forgot-link" onClick={openPasswordReset}>{t("forgotPassword")}</button>
            : <button type="button" className="login-forgot-link" onClick={returnToLogin}>{t("backToSignIn")}</button>}
        </form>
      </section>
    </div>
  </main>;
}

function PlatformAdminDashboard({ settings, customization, account, darkMode, onToggleTheme, onAccountUpdate, onSaveSettings, onSaveCustomization, onUploadLogo, onSwitchTenant, onSignOut }: {
  settings: LibrarySettings;
  customization: PlatformCustomization;
  account: Account;
  darkMode: boolean;
  onToggleTheme: () => void;
  onAccountUpdate: (account: Account) => void;
  onSaveSettings: (settings: LibrarySettings) => Promise<LibrarySettings>;
  onSaveCustomization: (customization: PlatformCustomization) => Promise<PlatformCustomization>;
  onUploadLogo: (file: File) => Promise<string>;
  onSwitchTenant: (tenantId: string) => Promise<void>;
  onSignOut: () => void;
}) {
  const { t } = useTranslation();
  const [activeTab, setActiveTab] = useState<"overview" | "schools" | "customization" | "profile" | "security">("overview");
  const [tenants, setTenants] = useState<PlatformTenant[]>([]);
  const [metrics, setMetrics] = useState<PlatformMetrics>({ totalSchools: 0, totalBooks: 0, activeMembers: 0 });
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [query, setQuery] = useState("");
  const [settingsDraft, setSettingsDraft] = useState(settings);
  const [customizationDraft, setCustomizationDraft] = useState(customization);
  const [editingTenantId, setEditingTenantId] = useState("");
  const [deletingTenant, setDeletingTenant] = useState<PlatformTenant | null>(null);
  const [deleteConfirmation, setDeleteConfirmation] = useState("");
  const [translationMessage, setTranslationMessage] = useState("");
  const [tenantDraft, setTenantDraft] = useState<PlatformTenantDraft>({});
  const [newSchool, setNewSchool] = useState({
    name: "", slug: "", city: "", region: "", contactEmail: "", contactPhone: "",
    initialAdminName: "", initialAdminEmail: "", initialAdminPassword: "",
  });
  const [profileDraft, setProfileDraft] = useState({ username: account.username || "", email: account.email, currentPassword: "" });
  const [profilePassword, setProfilePassword] = useState({ currentPassword: "", newPassword: "", confirmPassword: "" });

  useEffect(() => { setSettingsDraft(settings); }, [settings]);
  useEffect(() => { setCustomizationDraft(customization); }, [customization]);
  useEffect(() => { setProfileDraft((current) => ({ ...current, username: account.username || "", email: account.email })); }, [account]);

  const reload = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [overview, schoolList] = await Promise.all([
        api.get<PlatformMetrics>("/platform/overview"),
        api.get<PlatformTenant[]>("/platform/tenants"),
      ]);
      setMetrics(overview);
      setTenants(schoolList);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to load platform data.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void reload(); }, [reload]);

  const visibleTenants = useMemo(() => {
    const search = query.trim().toLowerCase();
    return search ? tenants.filter((tenant) =>
      [tenant.name, tenant.slug, tenant.city, tenant.region, tenant.contactEmail].some((value) => value.toLowerCase().includes(search)),
    ) : tenants;
  }, [tenants, query]);

  function updateNewSchool(key: keyof typeof newSchool, value: string) {
    setNewSchool((current) => ({ ...current, [key]: value }));
  }

  async function createSchool(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      await api.post("/platform/tenants", newSchool);
      setNewSchool({
        name: "", slug: "", city: "", region: "", contactEmail: "", contactPhone: "",
        initialAdminName: "", initialAdminEmail: "", initialAdminPassword: "",
      });
      setSuccess(t("schoolCreated"));
      await reload();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to create the school.");
    } finally {
      setBusy(false);
    }
  }

  function editTenant(tenant: PlatformTenant) {
    setEditingTenantId(tenant.id);
    setTenantDraft({
      name: tenant.name, slug: tenant.slug, city: tenant.city, region: tenant.region,
      contactEmail: tenant.contactEmail, contactPhone: tenant.contactPhone,
      adminEmail: tenant.adminEmail || "", adminPassword: "", logoUrl: tenant.logoUrl || "",
    });
  }

  async function saveTenant(event: FormEvent) {
    event.preventDefault();
    if (!editingTenantId) return;
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      await api.put(`/platform/tenants/${editingTenantId}`, tenantDraft);
      setEditingTenantId("");
      setTenantDraft({});
      setSuccess(t("schoolProfileSaved"));
      await reload();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to update the school.");
    } finally {
      setBusy(false);
    }
  }

  async function toggleTenant(tenant: PlatformTenant) {
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      await api.put(`/platform/tenants/${tenant.id}`, { active: !tenant.active });
      setSuccess(t("schoolStatusUpdated", { name: tenant.name, status: tenant.active ? t("suspended").toLowerCase() : t("active").toLowerCase() }));
      await reload();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to change school status.");
    } finally {
      setBusy(false);
    }
  }

  async function deleteTenant(event: FormEvent) {
    event.preventDefault();
    if (!deletingTenant || deleteConfirmation !== deletingTenant.name) return;
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      await api.delete(`/platform/tenants/${deletingTenant.id}`, { confirmName: deleteConfirmation });
      setSuccess(t("deleteSchoolSuccess", { name: deletingTenant.name }));
      setDeletingTenant(null);
      setDeleteConfirmation("");
      await reload();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("deleteSchoolFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function saveSettings(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      const saved = await onSaveSettings(settingsDraft);
      setSettingsDraft(saved);
      setSuccess(t("globalSettingsSaved"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to save global settings.");
    } finally {
      setBusy(false);
    }
  }

  async function saveCustomization(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      const saved = await onSaveCustomization(customizationDraft);
      setCustomizationDraft(saved);
      setSuccess(t("customizationSaved"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("customizationSaveFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function uploadLogo(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setBusy(true);
    setError("");
    try {
      const logoUrl = await onUploadLogo(file);
      setSettingsDraft((current) => ({ ...current, logoUrl }));
      setSuccess(t("logoUploaded"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to upload the logo.");
    } finally {
      setBusy(false);
    }
  }

  function updateSetting<K extends keyof LibrarySettings>(key: K, value: LibrarySettings[K]) {
    setSettingsDraft((current) => ({ ...current, [key]: value }));
  }

  function updateTranslation(language: "en" | "am" | "om", key: string, value: string) {
    const mapKey = language === "en" ? "englishText" : language === "am" ? "amharicText" : "omText";
    setSettingsDraft((current) => ({
      ...current,
      [mapKey]: { ...current[mapKey], [key]: value },
      ...(language === "en" && key in current ? { [key]: value } : {}),
    }));
  }

  function suggestTranslation(key: keyof LibrarySettings) {
    const english = String(settingsDraft[key] ?? "");
    const defaultEnglish = String(DEFAULT_LIBRARY_SETTINGS[key] ?? "");
    const amharic = english === defaultEnglish ? getSafeTranslation("am", key) : "";
    const oromo = english === defaultEnglish ? getSafeTranslation("om", key) : "";
    if ((!amharic || amharic === english) && (!oromo || oromo === english)) {
      setTranslationMessage(t("translationUnavailable"));
      return;
    }
    if (amharic && amharic !== english) updateTranslation("am", key, amharic);
    if (oromo && oromo !== english) updateTranslation("om", key, oromo);
    setTranslationMessage(t("translationOfflineNote"));
  }

  async function saveProfile(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      const saved = await api.put<{ id: string; username: string; email: string }>("/platform/profile", profileDraft);
      onAccountUpdate({ ...account, username: saved.username, email: saved.email });
      setProfileDraft((current) => ({ ...current, username: saved.username, email: saved.email, currentPassword: "" }));
      setSuccess(t("profileSaved"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("profileSaveFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function saveProfilePassword(event: FormEvent) {
    event.preventDefault();
    setError("");
    setSuccess("");
    if (profilePassword.newPassword !== profilePassword.confirmPassword) {
      setError(t("passwordMismatch"));
      return;
    }
    setBusy(true);
    try {
      await api.put("/platform/profile/password", {
        currentPassword: profilePassword.currentPassword,
        newPassword: profilePassword.newPassword,
      });
      setProfilePassword({ currentPassword: "", newPassword: "", confirmPassword: "" });
      setSuccess(t("passwordChanged"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("passwordChangeFailed"));
    } finally {
      setBusy(false);
    }
  }

  return <main className="platform-shell">
    <header className="platform-topbar">
      <a className="platform-brand" href="/" aria-label={t("platformHome")}>
        <span className="platform-brand-mark">{settingsDraft.logoUrl ? <img src={secureFileUrl(settingsDraft.logoUrl)} alt="" /> : <Building2 size={20} />}</span>
        <span><strong>{PLATFORM_NAME}</strong><small>{t("platformControl")}</small></span>
      </a>
      <div className="platform-top-actions">
        <span className="platform-owner-badge"><ShieldCheck size={14} />{t("platformOwner")}</span>
        <InstallAppControl t={t} />
        <button type="button" className="icon-button" aria-label={t(darkMode ? "lightMode" : "darkMode")}
          title={t(darkMode ? "lightMode" : "darkMode")} onClick={onToggleTheme}>
          {darkMode ? <Sun size={15} /> : <Moon size={15} />}
        </button>
        <select className="select-control platform-language-select" aria-label={t("language")} value={i18n.language.split("-")[0]}
          onChange={(event) => { void i18n.changeLanguage(event.target.value); }}>
          <option value="en">{t("english")}</option><option value="am">{t("amharic")}</option><option value="om">{t("afaanOromo")}</option>
        </select>
        <button type="button" className="button" onClick={onSignOut}><LogOut size={14} />{t("signOut")}</button>
      </div>
    </header>
    <div className="platform-content">
      <section className="platform-intro">
        <div><p className="eyebrow">{t("superAdministration")}</p><h1>{t("platformDashboard")}</h1><p>{t("platformDashboardDescription")}</p></div>
        <button type="button" className="button" onClick={() => void reload()} disabled={loading}><RotateCcw size={14} />{t("refreshData")}</button>
      </section>
      {(error || success) && <div className={`notice ${success && !error ? "notice-success" : ""}`} role={error ? "alert" : "status"}>{error || success}</div>}
      <nav className="platform-tabs" role="tablist" aria-label={t("platformSections")}>
        {([
          ["overview", "overview", LayoutDashboard], ["schools", "schoolsAndTenants", Building2],
          ["customization", "customization", Palette], ["profile", "accountProfile", Users],
          ["security", "accountSecurity", KeyRound],
        ] as const).map(([id, label, Icon]) => <button key={id} type="button" role="tab" aria-selected={activeTab === id}
          className={`platform-tab ${activeTab === id ? "active" : ""}`} onClick={() => setActiveTab(id)}>
          <Icon size={15} />{t(label)}
        </button>)}
      </nav>
      {activeTab === "overview" && <section className="platform-metrics" aria-label={t("platformMetrics")}>
        {[
          { label: t("registeredSchools"), value: metrics.totalSchools, icon: Building2 },
          { label: t("booksAcrossSchools"), value: metrics.totalBooks, icon: BookOpen },
          { label: t("activeMembers"), value: metrics.activeMembers, icon: Users },
        ].map((item) => <article className="platform-metric-card" key={item.label}>
          <span className="platform-metric-icon"><item.icon size={18} /></span><span className="platform-metric-label">{item.label}</span>
          <strong>{loading ? "—" : item.value.toLocaleString()}</strong>
        </article>)}
      </section>}
      {activeTab === "schools" && <div className="platform-workspace-grid">
          <section className="panel platform-panel platform-school-list-panel">
            <div className="panel-head"><div><div className="panel-title">{t("schoolsAndInstitutions")}</div><div className="panel-subtitle">{t("manageSchoolWorkspaces")}</div></div>
              <div className="platform-count-pills"><span>{t("totalCount", { count: tenants.length })}</span><span>{t("activeCount", { count: tenants.filter((tenant) => tenant.active).length })}</span><span>{t("suspendedCount", { count: tenants.filter((tenant) => !tenant.active).length })}</span></div>
            </div>
            <div className="platform-school-tools">
              <label className="platform-search"><Search size={14} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("searchSchools")} /></label>
            </div>
            <div className="platform-school-list">
              {loading ? <p className="platform-empty">{t("loadingSchools")}</p> : visibleTenants.length ? visibleTenants.map((tenant) => <article className="platform-school-card" key={tenant.id}>
                <div className="platform-school-card-head">
                  <span className={`platform-school-icon ${tenant.active ? "" : "suspended"}`}><Building2 size={17} /></span>
                  <div className="platform-school-name"><strong>{tenant.name}</strong><span>/{tenant.slug}</span></div>
                  <span className={`platform-status ${tenant.active ? "active" : "suspended"}`}>{tenant.active ? t("active") : t("suspended")}</span>
                </div>
                <div className="platform-school-details">
                  {(tenant.city || tenant.region) && <span><MapPin size={12} />{[tenant.city, tenant.region].filter(Boolean).join(", ")}</span>}
                  {tenant.contactEmail && <span><Mail size={12} />{tenant.contactEmail}</span>}
                  {tenant.contactPhone && <span><Phone size={12} />{tenant.contactPhone}</span>}
                </div>
                <div className="platform-school-stats"><span className="platform-plan-pill">{t(`plan${tenant.plan.charAt(0).toUpperCase()}${tenant.plan.slice(1)}`)}</span>
                  <span>{t("quotaBooks", { current: tenant._count?.books ?? 0, max: tenant.bookQuota })}</span>
                  <span>{t("quotaMembers", { current: tenant._count?.patrons ?? 0, max: tenant.memberQuota })}</span>
                  <span>{t("storageQuotaLabel", { quota: tenant.storageQuotaMb })}</span></div>
                <div className="platform-school-actions">
                  {tenant.active && <button type="button" className="button button-primary" disabled={busy} onClick={() => void onSwitchTenant(tenant.id)}>{t("openWorkspace")} <span aria-hidden="true">→</span></button>}
                  <button type="button" className="button" disabled={busy} onClick={() => editTenant(tenant)}><Pencil size={13} />{t("edit")}</button>
                  <button type="button" className={`button ${tenant.active ? "button-danger" : ""}`} disabled={busy} onClick={() => void toggleTenant(tenant)}>
                    <Power size={13} />{tenant.active ? t("suspend") : t("activate")}
                  </button>
                  <button type="button" className="button button-danger" disabled={busy || tenant.id === "default"}
                    title={tenant.id === "default" ? t("defaultSchoolProtected") : t("deleteSchool")}
                    onClick={() => { setDeletingTenant(tenant); setDeleteConfirmation(""); }}>
                    <Trash2 size={13} />{t("deleteSchool")}
                  </button>
                </div>
              </article>) : <p className="platform-empty">{query ? t("noMatchingSchools") : t("noSchoolsYet")}</p>}
            </div>
            {editingTenantId && <form className="platform-form platform-edit-form" onSubmit={(event) => void saveTenant(event)}>
              <div className="platform-form-heading"><h3>{t("editSchoolProfile")}</h3><button type="button" className="row-action" aria-label={t("cancelEdit")} onClick={() => setEditingTenantId("")}><X size={15} /></button></div>
              <div className="platform-fields">
                {([
                  ["name", "schoolName"], ["slug", "urlSlug"], ["city", "city"], ["region", "region"],
                  ["contactEmail", "contactEmail"], ["contactPhone", "contactPhone"],
                  ["adminEmail", "administratorEmail"], ["adminPassword", "newPassword"],
                ] as const).map(([key, label]) => <label className="field" key={key}><span>{t(label)}</span><input required={key === "name" || key === "slug"} type={key === "adminPassword" ? "password" : key === "adminEmail" ? "email" : "text"} minLength={key === "adminPassword" ? 6 : undefined} autoComplete={key === "adminPassword" ? "new-password" : key === "adminEmail" ? "email" : undefined} value={String(tenantDraft[key] ?? "")} onChange={(event) => setTenantDraft((current) => ({ ...current, [key]: event.target.value }))} /></label>)}
              </div>
              <div className="platform-school-logo-edit">
                <span className="settings-logo-preview">{tenantDraft.logoUrl ? <img src={secureFileUrl(tenantDraft.logoUrl)} alt={t("institutionLogo")} /> : <LibraryBig size={20} />}</span>
                <span>{t("institutionLogo")}</span>
                <label className="button settings-logo-upload">{t("uploadLogo")}<input type="file" accept="image/png,image/jpeg,image/webp" hidden disabled={busy} onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (!file) return;
                  setBusy(true);
                  setError("");
                  void uploadLibraryLogo(file, "/platform/upload").then((logoUrl) => setTenantDraft((current) => ({ ...current, logoUrl })))
                    .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : t("logoUploadError")))
                    .finally(() => setBusy(false));
                }} /></label>
                <button type="button" className="button button-danger" disabled={busy || !tenantDraft.logoUrl}
                  onClick={() => setTenantDraft((current) => ({ ...current, logoUrl: "" }))}>{t("removeLogo")}</button>
              </div>
              <button type="submit" className="button button-primary" disabled={busy}>{busy ? t("saving") : t("saveSchoolProfile")}</button>
            </form>}
          </section>
          <section className="panel platform-panel platform-create-school-panel">
            <div className="panel-head"><div><div className="panel-title">{t("addSchool")}</div><div className="panel-subtitle">{t("createSchoolAdmin")}</div></div><Plus size={16} /></div>
            <form className="platform-form" onSubmit={(event) => void createSchool(event)}>
              <div className="platform-fields">
                {([
                  ["name", "schoolName", true], ["slug", "optionalUrlSlug", false], ["city", "city", false], ["region", "region", false],
                  ["contactEmail", "schoolContactEmail", false], ["contactPhone", "schoolContactPhone", false],
                  ["initialAdminName", "administratorName", true], ["initialAdminEmail", "administratorEmail", true],
                  ["initialAdminPassword", "temporaryPasswordHelp", true],
                ] as const).map(([key, label, required]) => <label className="field" key={key}><span>{t(label)}</span>
                  <input required={required} type={key === "initialAdminPassword" ? "password" : key.toLowerCase().includes("email") ? "email" : "text"}
                    minLength={key === "initialAdminPassword" ? 6 : undefined}
                    autoComplete={key === "initialAdminPassword" ? "new-password" : undefined}
                    value={newSchool[key]} onChange={(event) => updateNewSchool(key, event.target.value)} />
                </label>)}
              </div>
              <button type="submit" className="button button-primary" disabled={busy}><Plus size={14} />{busy ? t("creating") : t("createSchool")}</button>
            </form>
          </section>
      </div>}
      {activeTab === "customization" && <div className="platform-customization-layout">
        <section className="panel platform-panel platform-customization-panel">
          <div className="panel-head"><div><div className="panel-title">{t("customization")}</div><div className="panel-subtitle">{t("customizationHelp")}</div></div><Palette size={16} /></div>
          <form className="platform-form" onSubmit={(event) => void saveCustomization(event)}>
            <div className="customization-section-head"><strong>{t("palette")}</strong><button type="button" className="button" onClick={() => setCustomizationDraft((current) => ({ ...current, palette: DEFAULT_PLATFORM_CUSTOMIZATION.palette }))}><RotateCcw size={13} />{t("resetPalette")}</button></div>
            <div className="platform-palette-grid" role="group" aria-label={t("palette")}>
              {PLATFORM_PALETTES.map((palette) => <button key={palette.id} type="button" className={`platform-palette-option ${customizationDraft.palette === palette.id ? "selected" : ""}`}
                aria-pressed={customizationDraft.palette === palette.id} onClick={() => setCustomizationDraft((current) => ({ ...current, palette: palette.id }))}>
                <span className="platform-palette-swatches" aria-hidden="true"><i style={{ backgroundColor: palette.primary }} /><i style={{ backgroundColor: palette.soft }} /><i style={{ backgroundColor: palette.border }} /></span>
                <span>{palette.label}</span>
              </button>)}
            </div>
            <div className="platform-fields platform-customization-fields">
              <fieldset className="platform-choice-field"><legend><Type size={14} />{t("fontSize")}</legend>
                {(["compact", "normal", "large"] as const).map((scale) => <button key={scale} type="button" className={`button ${customizationDraft.fontScale === scale ? "button-primary" : ""}`}
                  aria-pressed={customizationDraft.fontScale === scale} onClick={() => setCustomizationDraft((current) => ({ ...current, fontScale: scale }))}>{t(`fontScale_${scale}`)}</button>)}
              </fieldset>
              <label className="field"><span>{t("defaultPlan")}</span><select value={customizationDraft.defaultPlan} onChange={(event) => {
                const plan = event.target.value as PlatformCustomization["defaultPlan"];
                const quotas = plan === "starter" ? { maxBooks: 200, maxMembers: 100, maxStorageMb: 1024 }
                  : plan === "plus" ? { maxBooks: 5000, maxMembers: 2500, maxStorageMb: 25600 }
                    : DEFAULT_PLATFORM_CUSTOMIZATION;
                setCustomizationDraft((current) => ({ ...current, defaultPlan: plan, maxBooks: quotas.maxBooks, maxMembers: quotas.maxMembers, maxStorageMb: quotas.maxStorageMb }));
              }}><option value="starter">{t("planStarter")}</option><option value="standard">{t("planStandard")}</option><option value="plus">{t("planPlus")}</option></select></label>
              {([
                ["maxBooks", "maxBooks"], ["maxMembers", "maxMembers"], ["maxStorageMb", "maxStorageMb"],
              ] as const).map(([key, label]) => <label className="field" key={key}><span>{t(label)}</span><input type="number" min={key === "maxStorageMb" ? 64 : 1} step="1" value={customizationDraft[key]}
                onChange={(event) => setCustomizationDraft((current) => ({ ...current, [key]: Math.max(0, Number(event.target.value)) }))} /></label>)}
            </div>
            <div className="platform-preview-wrap">
              <strong>{t("livePreview")}</strong><div className="platform-live-preview"><span className="preview-brand">{PLATFORM_NAME}</span>
                <span className="preview-card">{t("previewCard")}</span><span className="preview-badge">{t("active")}</span>
                <button type="button" className="button button-primary">{t("previewButton")}</button>
                <input aria-label={t("previewInput")} placeholder={t("previewInput")} />
              </div>
            </div>
            <button type="submit" className="button button-primary" disabled={busy}><Check size={14} />{busy ? t("saving") : t("saveCustomization")}</button>
          </form>
        </section>
        <section className="panel platform-panel platform-branding-panel">
          <div className="panel-head"><div><div className="panel-title">{t("globalBrandingLanding")}</div><div className="panel-subtitle">{t("globalBrandingHelp")}</div></div><SlidersHorizontal size={16} /></div>
          <form className="platform-form platform-settings-form" onSubmit={(event) => void saveSettings(event)}>
            <label className="platform-logo-upload">
              <span className="platform-logo-preview">{settingsDraft.logoUrl ? <img src={secureFileUrl(settingsDraft.logoUrl)} alt={t("currentPlatformLogo")} /> : <LibraryBig size={23} />}</span>
              <span><strong>{t("platformLogo")}</strong><small>{t("logoUploadHelp")}</small></span>
              <span className="button">{t("uploadLogo")}</span>
              <input type="file" accept="image/*" onChange={(event) => void uploadLogo(event)} disabled={busy} />
            </label>
            <div className="platform-fields">
              {([
                ["libraryName", "platformName"], ["appTitle", "applicationTitle"],
                ["contactPhone", "contactPhone"], ["contactEmail", "contactEmail"], ["footerCopyright", "footerCopyright"],
              ] as const).map(([key, label]) => <label className="field" key={key}><span>{t(label)}</span>
                <input type={key === "contactEmail" ? "email" : "text"} value={key === "libraryName" ? PLATFORM_NAME : settingsDraft[key]} disabled={key === "libraryName"} onChange={(event) => updateSetting(key, event.target.value)} />
              </label>)}
            </div>
            <section className="platform-translation-editor">
              <div className="customization-section-head"><strong>{t("translationHelper")}</strong><span>{t("translationOfflineNote")}</span></div>
              {([
                "landingTitle", "heroSubtitle", "aboutTitle", "aboutText", "featuresTitle", "catalogTitle", "contactTitle", "announcement",
              ] as const).map((key) => <div className="platform-translation-row" key={key}>
                <label className="field"><span>{t(key)}</span>{["heroSubtitle", "aboutText", "announcement"].includes(key)
                  ? <textarea rows={key === "aboutText" ? 2 : 1} value={settingsDraft[key]} onChange={(event) => {
                    updateSetting(key, event.target.value);
                    updateTranslation("en", key, event.target.value);
                  }} />
                  : <input value={settingsDraft[key]} onChange={(event) => {
                    updateSetting(key, event.target.value);
                    updateTranslation("en", key, event.target.value);
                  }} />}</label>
                <label className="field"><span>{t("amharic")}</span><textarea rows={1} value={settingsDraft.amharicText[key] || ""} onChange={(event) => updateTranslation("am", key, event.target.value)} /></label>
                <label className="field"><span>{t("afaanOromo")}</span><textarea rows={1} value={settingsDraft.omText[key] || ""} onChange={(event) => updateTranslation("om", key, event.target.value)} /></label>
                <button type="button" className="button translation-suggest-button" onClick={() => suggestTranslation(key)}><Languages size={13} />{t("autoTranslate")}</button>
              </div>)}
              {translationMessage && <p className="translation-message" role="status">{translationMessage}</p>}
            </section>
            <button type="submit" className="button button-primary" disabled={busy}><Check size={14} />{busy ? t("saving") : t("saveGlobalSettings")}</button>
          </form>
        </section>
      </div>}
      {activeTab === "profile" && <div className="platform-security-grid platform-single-panel">
        <form className="panel platform-panel platform-security-form" onSubmit={(event) => void saveProfile(event)}>
          <div className="panel-head"><div><div className="panel-title">{t("accountProfile")}</div><div className="panel-subtitle">{t("accountProfileHelp")}</div></div><Users size={16} /></div>
          <div className="platform-form">
            <label className="field"><span>{t("username")}</span><input required minLength={3} maxLength={32} pattern="[A-Za-z0-9._-]{3,32}" title={t("usernameRules")} autoComplete="username" value={profileDraft.username} onChange={(event) => setProfileDraft((current) => ({ ...current, username: event.target.value }))} /><small>{t("usernameRules")}</small></label>
            <label className="field"><span>{t("emailAddress")}</span><input required type="email" maxLength={254} autoComplete="email" value={profileDraft.email} onChange={(event) => setProfileDraft((current) => ({ ...current, email: event.target.value }))} /></label>
            <label className="field"><span>{t("currentPassword")}</span><input required type="password" autoComplete="current-password" value={profileDraft.currentPassword} onChange={(event) => setProfileDraft((current) => ({ ...current, currentPassword: event.target.value }))} /></label>
            <button type="submit" className="button button-primary" disabled={busy}><Check size={14} />{busy ? t("saving") : t("saveProfile")}</button>
          </div>
        </form>
      </div>}
      {activeTab === "security" && <div className="platform-security-grid platform-single-panel">
        <form className="panel platform-panel platform-security-form" onSubmit={(event) => void saveProfilePassword(event)}>
          <div className="panel-head"><div><div className="panel-title">{t("changePassword")}</div><div className="panel-subtitle">{t("changePasswordHelp")}</div></div><KeyRound size={16} /></div>
          <div className="platform-form">
            <label className="field"><span>{t("currentPassword")}</span><input required type="password" autoComplete="current-password" value={profilePassword.currentPassword} onChange={(event) => setProfilePassword((current) => ({ ...current, currentPassword: event.target.value }))} /></label>
            <label className="field"><span>{t("newPassword")}</span><input required type="password" minLength={6} maxLength={72} autoComplete="new-password" value={profilePassword.newPassword} onChange={(event) => setProfilePassword((current) => ({ ...current, newPassword: event.target.value }))} /></label>
            <label className="field"><span>{t("confirmPassword")}</span><input required type="password" minLength={6} maxLength={72} autoComplete="new-password" value={profilePassword.confirmPassword} onChange={(event) => setProfilePassword((current) => ({ ...current, confirmPassword: event.target.value }))} /></label>
            <button type="submit" className="button button-primary" disabled={busy}><Check size={14} />{busy ? t("saving") : t("savePassword")}</button>
          </div>
        </form>
      </div>}
      {deletingTenant && <div className="modal-backdrop" role="presentation" onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) { setDeletingTenant(null); setDeleteConfirmation(""); }
      }}>
        <section className="modal tenant-delete-modal" role="dialog" aria-modal="true" aria-labelledby="tenant-delete-title" aria-describedby="tenant-delete-warning">
          <div className="modal-head"><div className="modal-title" id="tenant-delete-title">{t("deleteSchool")}</div><button type="button" className="row-action" aria-label={t("close")} disabled={busy} onClick={() => { setDeletingTenant(null); setDeleteConfirmation(""); }}><X size={15} /></button></div>
          <form className="platform-form" onSubmit={(event) => void deleteTenant(event)}>
            <p id="tenant-delete-warning" className="tenant-delete-warning">{t("deleteSchoolWarning", { name: deletingTenant.name })}</p>
            <p className="tenant-delete-sms-note">{t("deleteSchoolSmsWarning")}</p>
            <label className="field"><span>{t("typeSchoolName", { name: deletingTenant.name })}</span><input autoFocus value={deleteConfirmation} onChange={(event) => setDeleteConfirmation(event.target.value)} autoComplete="off" /></label>
            <div className="modal-actions"><button type="button" className="button" disabled={busy} onClick={() => { setDeletingTenant(null); setDeleteConfirmation(""); }}>{t("cancel")}</button>
              <button type="submit" className="button button-danger" disabled={busy || deleteConfirmation !== deletingTenant.name}><Trash2 size={14} />{busy ? t("deletingSchool") : t("deleteSchool")}</button></div>
          </form>
        </section>
      </div>}
      <footer className="platform-footer">{settingsDraft.footerCopyright}</footer>
    </div>
  </main>;
}

function App() {
  const { t } = useTranslation();
  const { settings: librarySettings, setSettings: setLibrarySettings, customization, savePlatformCustomization, setLanguage, saveSettings, changeAdminPassword } = useSettings();
  const [token, setToken] = useState(() => localStorage.getItem("library-token"));
  const [currentUser, setCurrentUser] = useState<Account | null>(savedAccount);
  const [darkMode, setDarkMode] = useState(() => localStorage.getItem("library-theme") === "dark");
  const [sessionLoading, setSessionLoading] = useState(Boolean(localStorage.getItem("library-token")) && !savedAccount());
  const [loginPage, setLoginPage] = useState(() => window.location.pathname === "/login");
  const [activeTenantId, setActiveTenantId] = useState(() => localStorage.getItem("library-active-tenant"));
  const [page, setPage] = useState<Page>("dashboard");
  const [reportMonth, setReportMonth] = useState(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  });
  const [menuOpen, setMenuOpen] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const profileMenuRef = useRef<HTMLDivElement>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => localStorage.getItem("library-sidebar-collapsed") === "true");
  const [overviewExpanded, setOverviewExpanded] = useState(() => localStorage.getItem("library-overview-expanded") !== "false");
  const [administrationExpanded, setAdministrationExpanded] = useState(() => localStorage.getItem("library-administration-expanded") !== "false");
  const [records, setRecords] = useState<Row[]>([]);
  const [activityRecords, setActivityRecords] = useState<ActivityAudit[]>([]);
  const notificationStorageKey = `library-admin-notifications-cleared:${activeTenantId || currentUser?.tenantId || "default"}:${currentUser?.id || "anonymous"}`;
  const [clearedNotificationIds, setClearedNotificationIds] = useState<string[]>([]);
  const [online, setOnline] = useState(navigator.onLine);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [mediaPreview, setMediaPreview] = useState<MediaPreviewInfo | null>(null);
  const [borrowers, setBorrowers] = useState<Row[]>([]);
  const [availableBooks, setAvailableBooks] = useState<Row[]>([]);
  const [availableExamSheets, setAvailableExamSheets] = useState<Row[]>([]);
  const [stats, setStats] = useState<Stats>(EMPTY_STATS);
  const [customFields, setCustomFields] = useState<FormField[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [mediaCategoryFilter, setMediaCategoryFilter] = useState("ALL");
  const [modal, setModal] = useState<"record" | "borrow" | "editBorrowing" | "field" | "fine" | "account" | null>(null);
  const [editing, setEditing] = useState<Row | null>(null);
  const [editingBorrowing, setEditingBorrowing] = useState<Row | null>(null);
  const [accountPatron, setAccountPatron] = useState<Row | null>(null);
  const [editingField, setEditingField] = useState<FormField | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [success, setSuccess] = useState("");
  const [scannerMode, setScannerMode] = useState<"issue" | "return" | null>(null);
  const loadSequence = useRef(0);

  useEffect(() => {
    try {
      const saved = localStorage.getItem(notificationStorageKey);
      const parsed: unknown = saved ? JSON.parse(saved) : [];
      setClearedNotificationIds(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : []);
    } catch (cause) {
      console.warn("Unable to load saved notification clear state.", cause);
      setClearedNotificationIds([]);
    }
  }, [notificationStorageKey]);

  useEffect(() => {
    if (!profileMenuOpen) return;
    const closeMenu = (event: PointerEvent) => {
      if (event.target instanceof Node && !profileMenuRef.current?.contains(event.target)) setProfileMenuOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setProfileMenuOpen(false);
    };
    document.addEventListener("pointerdown", closeMenu);
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeMenu);
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [profileMenuOpen]);

  useEffect(() => {
    const group = navItems.find((item) => item.page === page)?.section;
    if (group === "main" && !overviewExpanded) {
      setOverviewExpanded(true);
      localStorage.setItem("library-overview-expanded", "true");
    } else if (group === "manage" && !administrationExpanded) {
      setAdministrationExpanded(true);
      localStorage.setItem("library-administration-expanded", "true");
    }
  }, [page]);

  useEffect(() => {
    const tenantAdminActive = Boolean(token && currentUser && (
      currentUser.role !== "SUPER_ADMIN" || activeTenantId
    ));
    document.title = `${tenantAdminActive ? librarySettings.libraryName : PLATFORM_NAME} | ${librarySettings.appTitle}`;
  }, [activeTenantId, currentUser, librarySettings.appTitle, librarySettings.libraryName, token]);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", darkMode);
    localStorage.setItem("library-theme", darkMode ? "dark" : "light");
  }, [darkMode]);

  useEffect(() => {
    const root = document.documentElement;
    const palette = PLATFORM_PALETTES.find(({ id }) => id === customization.palette) ?? PLATFORM_PALETTES[0];
    root.dataset.palette = palette.id;
    root.dataset.fontScale = customization.fontScale;
    root.style.setProperty("--ui-accent", palette.primary);
    root.style.setProperty("--ui-accent-text", contrastingText(palette.primary));
    root.style.setProperty("--ui-soft", palette.soft);
    root.style.setProperty("--ui-border", palette.border);
    root.style.setProperty("--ui-dark-soft", palette.darkSoft);
    root.style.setProperty("--ui-dark-border", palette.darkBorder);
  }, [customization.fontScale, customization.palette]);

  useEffect(() => {
    const handleOnline = () => setOnline(true);
    const handleOffline = () => setOnline(false);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  useEffect(() => {
    const handleNavigation = () => setLoginPage(window.location.pathname === "/login");
    window.addEventListener("popstate", handleNavigation);
    return () => window.removeEventListener("popstate", handleNavigation);
  }, []);

  useEffect(() => {
    const unauthenticated = () => {
      localStorage.removeItem("library-user");
      setApiTenantId(null);
      setActiveTenantId(null);
      setCurrentUser(null);
      setToken(null);
    };
    window.addEventListener("library:unauthorized", unauthenticated);
    return () => window.removeEventListener("library:unauthorized", unauthenticated);
  }, []);

  useEffect(() => {
    if (!token || currentUser) return;
    let cancelled = false;
    void api.get<Account>("/auth/me").then((account) => {
      if (cancelled) return;
      localStorage.setItem("library-user", JSON.stringify(account));
      setCurrentUser(account);
    }).catch(() => {
      if (cancelled) return;
      localStorage.removeItem("library-token");
      localStorage.removeItem("library-user");
      window.history.replaceState({}, "", "/");
      setLoginPage(false);
      setToken(null);
    }).finally(() => {
      if (!cancelled) setSessionLoading(false);
    });
    return () => { cancelled = true; };
  }, [token, currentUser]);

  useEffect(() => {
    if (currentUser?.role !== "SUPER_ADMIN") return;
    setApiTenantId(null);
    setActiveTenantId(null);
  }, [token, currentUser?.role]);

  useEffect(() => {
    if (!token || currentUser?.role !== "SUPER_ADMIN" || activeTenantId) return;
    let cancelled = false;
    void api.get<LibrarySettings>("/platform/settings").then((settings) => {
      if (!cancelled) setLibrarySettings(settings);
    }).catch((cause: unknown) => {
      if (!cancelled) setError(cause instanceof Error ? cause.message : "Unable to load platform settings.");
    });
    return () => { cancelled = true; };
  }, [token, currentUser?.role, activeTenantId, setLibrarySettings]);

  useEffect(() => {
    if (!token || !currentUser || currentUser.role === "SUPER_ADMIN") return;
    setApiTenantId(currentUser.tenantId ?? null);
    let cancelled = false;
    const endpoint = currentUser.role === "ADMIN" ? "/admin/settings" : "/public/settings";
    void api.get<LibrarySettings>(endpoint).then((settings) => {
      if (!cancelled) setLibrarySettings(settings);
    }).catch((cause: unknown) => {
      if (!cancelled) setError(cause instanceof Error ? cause.message : "Unable to load school settings.");
    });
    return () => { cancelled = true; };
  }, [token, currentUser?.id, currentUser?.role, currentUser?.tenantId, setLibrarySettings]);

  const loanStatusFilter = page === "circulation" || page === "teacherBorrowing" ? statusFilter : "ALL";
  const load = useCallback(async () => {
    if (!token || !currentUser || currentUser.role === "MEMBER" ||
        (currentUser.role === "SUPER_ADMIN" && !activeTenantId)) return;
    const sequence = ++loadSequence.current;
    const isCurrentLoad = () => sequence === loadSequence.current;
    setLoading(true);
    setError("");
    try {
      if (page === "dashboard" || page === "reports") {
        const dashboard = await api.get<Stats>(page === "reports"
          ? `/dashboard?month=${encodeURIComponent(reportMonth)}`
          : "/dashboard");
        if (isCurrentLoad()) setStats(dashboard);
      } else if (page === "notifications") {
        const [activities, dashboard] = await Promise.all([
          api.get<ActivityAudit[]>("/notifications"),
          api.get<Stats>("/dashboard"),
        ]);
        if (isCurrentLoad()) {
          setActivityRecords(activities);
          setStats(dashboard);
        }
      } else if (page === "idCards") {
        const params = new URLSearchParams();
        if (query.trim()) params.set("search", query.trim());
        const patrons = await api.get<Row[]>(`/patrons?${params.toString()}`);
        if (isCurrentLoad()) setRecords(patrons);
      } else if (page === "settings") {
        const [fields, settings] = await Promise.all([
          api.get<FormField[]>("/custom-fields"),
          api.get<LibrarySettings>("/admin/settings"),
        ]);
        if (isCurrentLoad()) {
          setCustomFields(fields);
          setLibrarySettings(settings);
        }
      } else if (page === "circulation" || page === "teacherBorrowing") {
        const patronType = page === "teacherBorrowing" ? "TEACHER" : "STUDENT";
        const loans = await api.get<Row[]>(`/loans?status=${encodeURIComponent(loanStatusFilter)}&type=${patronType}`);
        if (isCurrentLoad()) setRecords(loans);
      } else if (page === "returns") {
        const loans = await api.get<Row[]>("/loans?status=ACTIVE&type=ALL");
        if (isCurrentLoad()) setRecords(loans);
      } else if (page === "reservations") {
        const reservations = await api.get<Row[]>("/reservations");
        if (isCurrentLoad()) setRecords(reservations);
      } else if (page === "videoReservations") {
        if (isCurrentLoad()) setRecords([]);
      } else if (page === "borrowerSummary") {
        if (isCurrentLoad()) setRecords([]);
      } else {
        const config = pageConfig[page];
        const params = new URLSearchParams();
        if (query.trim()) params.set("search", query.trim());
        if (page === "books" && mediaCategoryFilter !== "ALL") params.set("category", mediaCategoryFilter);
        const url = `${config.endpoint}${config.endpoint.includes("?") ? "&" : "?"}${params.toString()}`;
        const nextRecords = await api.get<Row[]>(url);
        if (isCurrentLoad()) setRecords(nextRecords);
        if (page === "books" || page === "students" || page === "staff" || page === "inventory") {
          const fields = await api.get<FormField[]>(`/custom-fields?entity=${page === "books" ? "BOOK" : page === "inventory" ? "INVENTORY" : "PATRON"}`);
          if (isCurrentLoad()) setCustomFields(fields);
        }
      }
    } catch (err) {
      if (isCurrentLoad()) setError(err instanceof Error ? err.message : t("apiOffline"));
    } finally {
      if (isCurrentLoad()) setLoading(false);
    }
  }, [token, currentUser, activeTenantId, page, query, loanStatusFilter, mediaCategoryFilter, reportMonth, t]);

  useEffect(() => {
    const debounce = ["books", "examSheets", "students", "staff", "idCards", "inventory", "media"].includes(page) ? 250 : 0;
    const timer = window.setTimeout(() => { void load(); }, debounce);
    return () => window.clearTimeout(timer);
  }, [page, load]);

  useEffect(() => {
    const refresh = () => { void load(); };
    window.addEventListener("online", refresh);
    window.addEventListener("library:offline-sync-complete", refresh);
    return () => {
      window.removeEventListener("online", refresh);
      window.removeEventListener("library:offline-sync-complete", refresh);
    };
  }, [load]);

  useEffect(() => {
    if (page !== "dashboard" && page !== "notifications") return;
    const interval = window.setInterval(() => { void load(); }, 60_000);
    return () => window.clearInterval(interval);
  }, [page, load]);

  useEffect(() => {
    if (page !== "reservations") return;
    const interval = window.setInterval(() => { void load(); }, 15_000);
    return () => window.clearInterval(interval);
  }, [page, load]);

  const isDataPage = page !== "dashboard" && page !== "notifications" && page !== "idCards" && page !== "reports" && page !== "settings" && page !== "teacherBorrowing" && page !== "borrowerSummary" && page !== "reservations" && page !== "videoReservations";
  const visibleRecords = useMemo(() => {
    if (page === "circulation" || page === "teacherBorrowing") {
      if (!query.trim()) return records;
      const search = query.trim().toLowerCase();
      return records.filter((record) =>
        ["title", "author", "borrowerName", "memberCode", "loanItemId", "id"]
          .some((key) => toText(record[key]).toLowerCase().includes(search)),
      );
    }
    if (page === "returns") {
      const active = records.filter((record) => toText(record.status) !== "RETURNED");
      const filtered = statusFilter === "ALL" ? active : active.filter((record) => toText(record.status) === statusFilter);
      if (!query.trim()) return filtered;
      const search = query.trim().toLowerCase();
      return filtered.filter((record) => ["title", "author", "borrowerName", "memberCode"].some((key) => toText(record[key]).toLowerCase().includes(search)));
    }
    if (page === "media") {
      const search = query.trim().toLowerCase();
      return records.filter((record) =>
        (statusFilter === "ALL" || toText(record.mediaType).toUpperCase() === statusFilter) &&
        (mediaCategoryFilter === "ALL" || (statusFilter === "PDF"
          ? normalizedPdfCategory(record) === mediaCategoryFilter
          : toText(record.category) === mediaCategoryFilter)) &&
        (!search || [record.title, record.author, record.fileName, record.mediaType, record.category].some((value) => toText(value).toLowerCase().includes(search))),
      );
    }
    if (!isDataPage || page !== "books") return records;
    const categoryFiltered = mediaCategoryFilter === "ALL"
      ? records
      : records.filter((record) => toText(record.category).trim() === mediaCategoryFilter);
    if (statusFilter === "AVAILABLE") return categoryFiltered.filter((record) => Number(record.availableCopies ?? record.copies) > 0);
    if (statusFilter === "BORROWED") return categoryFiltered.filter((record) => Number(record.availableCopies ?? 0) < Number(record.copies ?? 0));
    return categoryFiltered;
  }, [records, page, isDataPage, statusFilter, mediaCategoryFilter, query]);

  const signOut = () => {
    localStorage.removeItem("library-token");
    localStorage.removeItem("library-user");
    setApiTenantId(null);
    setActiveTenantId(null);
    window.history.replaceState({}, "", "/");
    setLoginPage(false);
    setCurrentUser(null);
    setToken(null);
  };

  function navigateFromNotification(target: Page) {
    setPage(target);
    setMenuOpen(false);
    setQuery("");
    setSelectedIds([]);
    setStatusFilter(target === "circulation" || target === "teacherBorrowing" ? "OVERDUE" : "ALL");
    setMediaCategoryFilter("ALL");
  }

  async function enterTenant(tenantId: string) {
    setApiTenantId(tenantId);
    setActiveTenantId(tenantId);
    setPage("dashboard");
    setError("");
    setSuccess("");
    try {
      const settings = await api.get<LibrarySettings>("/admin/settings");
      setLibrarySettings(settings);
    } catch (cause) {
      setApiTenantId(null);
      setActiveTenantId(null);
      setError(cause instanceof Error ? cause.message : "Unable to open the selected school.");
    }
  }

  function returnToPlatform() {
    setApiTenantId(null);
    setActiveTenantId(null);
    setPage("dashboard");
    setError("");
    setSuccess("");
  }

  if (!token) {
    const openLogin = () => {
      window.history.pushState({}, "", "/login");
      setLoginPage(true);
      window.scrollTo({ top: 0, behavior: "smooth" });
    };
    if (!loginPage) return <LandingPage settings={librarySettings} onLogin={openLogin} />;
    return <Login onBackToLanding={() => {
      window.history.replaceState({}, "", "/");
      setLoginPage(false);
      window.scrollTo({ top: 0, behavior: "smooth" });
    }} logoUrl={librarySettings.logoUrl} colors={librarySettings.loginColors}
      onLogin={(value, account) => { setApiTenantId(account.role === "SUPER_ADMIN" ? null : account.tenantId ?? null); setActiveTenantId(null); window.history.replaceState({}, "", "/"); setLoginPage(false); setToken(value); setCurrentUser(account); }} />;
  }
  if (sessionLoading || !currentUser) return <div className="loading-state">{t("loading")}</div>;

  if (currentUser.role === "SUPER_ADMIN" && !activeTenantId) return <PlatformAdminDashboard
    settings={librarySettings}
    customization={customization}
    account={currentUser}
    darkMode={darkMode}
    onToggleTheme={() => setDarkMode((enabled) => !enabled)}
    onAccountUpdate={(account) => { localStorage.setItem("library-user", JSON.stringify(account)); setCurrentUser(account); }}
    onSaveSettings={async (nextSettings) => {
      const saved = await api.put<LibrarySettings>("/platform/settings", nextSettings);
      setLibrarySettings(saved);
      await setLanguage(saved.defaultLanguage);
      return saved;
    }}
    onSaveCustomization={savePlatformCustomization}
    onUploadLogo={(file) => uploadLibraryLogo(file, "/platform/upload")}
    onSwitchTenant={enterTenant}
    onSignOut={signOut}
  />;

  if (currentUser.role === "MEMBER") return <SelfServicePortal user={currentUser} libraryName={librarySettings.libraryName} logoUrl={librarySettings.logoUrl} darkMode={darkMode} onToggleTheme={() => setDarkMode((enabled) => !enabled)} onSignOut={signOut} />;

  const changeAdminLanguage = (nextLanguage: "en" | "am" | "om") => {
    if (nextLanguage === "om") void i18n.changeLanguage(nextLanguage);
    else void setLanguage(nextLanguage);
  };
  const clearNotifications = (ids: string[]) => {
    const nextIds = [...new Set([...clearedNotificationIds, ...ids])];
    setClearedNotificationIds(nextIds);
    try {
      localStorage.setItem(notificationStorageKey, JSON.stringify(nextIds));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("notificationClearSaveFailed"));
    }
  };
  const selectedItem = navItems.find((item) => item.page === page);

  function startCreate() {
    setEditing(null);
    setForm({});
    setModal("record");
  }

  function startEdit(record: Row) {
    setEditing(record);
    const values: Record<string, string> = {};
    Object.entries(record).forEach(([key, value]) => {
      if (typeof value === "string" || typeof value === "number") values[key] = String(value);
    });
    if (record.customFields) {
      const customValues = typeof record.customFields === "string"
        ? JSON.parse(record.customFields) as Record<string, unknown>
        : record.customFields as Record<string, unknown>;
      Object.entries(customValues).forEach(([key, value]) => { values[key] = toText(value); });
    }
    setForm(values);
    setModal("record");
  }

  async function saveRecord(event: FormEvent) {
    event.preventDefault();
    if (!isCrudPage(page)) return;
    const config = pageConfig[page];
    setBusy(true);
    setError("");
    try {
      const payload: Record<string, unknown> = {};
      for (const field of config.fields) {
        const value = form[field.key];
        if (value !== undefined && value !== "") payload[field.key] = field.type === "number" ? Number(value) : value;
      }
      const customValues = Object.fromEntries(customFields
        .filter((field) => form[field.key] !== undefined && form[field.key] !== "")
        .map((field) => [field.key, form[field.key]]));
      if (Object.keys(customValues).length) payload.customFields = customValues;
      if (page === "students" || page === "staff") {
        payload.type = page === "students" ? "STUDENT" : "TEACHER";
        if (form.password) payload.password = form.password;
      }
      if ((page === "books" || page === "examSheets") && !payload.copies) payload.copies = 1;
      if (page === "students" || page === "staff") {
        const languageCode = (i18n.resolvedLanguage || i18n.language).split("-")[0];
        payload.language = languageCode === "am" || languageCode === "om" ? languageCode : "en";
      }
      const saved = editing
        ? await api.put<{ onboardingSmsSent?: boolean }>(`${config.endpoint.split("?")[0]}/${editing.id}`, payload)
        : await api.post<{ onboardingSmsSent?: boolean }>(config.endpoint.split("?")[0], payload);
      setModal(null);
      setSuccess(saved.onboardingSmsSent === true ? t("temporaryPasswordSmsSent")
        : saved.onboardingSmsSent === false ? t("temporaryPasswordSmsNotSent") : t("recordSaved"));
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to save record.");
    } finally {
      setBusy(false);
    }
  }

  async function uploadRecordFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || (page !== "books" && page !== "examSheets")) return;
    const data = new FormData();
    data.append("file", file);
    if (editing) {
      data.append("recordType", page === "books" ? "BOOK" : "EXAM_SHEET");
      data.append("recordId", editing.id);
    }
    setBusy(true);
    setError("");
    try {
      const result = await request<{ secure_url: string }>("/upload", { method: "POST", body: data });
      if (!secureFileUrl(result.secure_url)) throw new Error("The server did not return a valid secure file URL.");
      setForm((current) => ({ ...current, filePath: result.secure_url }));
      if (editing) {
        setRecords((current) => current.map((record) => record.id === editing.id ? { ...record, filePath: result.secure_url } : record));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to upload the file.");
    } finally {
      setBusy(false);
    }
  }

  async function deleteRecord(record: Row) {
    if (!isCrudPage(page)) return;
    if (page === "media") {
      if (!window.confirm(t("confirmDeleteMedia"))) return;
    } else if (!window.confirm(t("confirmDeleteRecord", { name: toText(record.title || record.name) }))) return;
    try {
      await api.delete(`${pageConfig[page].endpoint.split("?")[0]}/${record.id}`);
      if (page === "media") setRecords((current) => current.filter((item) => item.id !== record.id));
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to delete record.");
    }
  }

  async function returnLoan(loan: Row) {
    try {
      await api.post(`/loans/items/${loan.loanItemId || loan.id}/return`, {});
      setSuccess(t("returnSuccess"));
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to return this book.");
    }
  }

  async function returnSelectedLoans() {
    if (!selectedIds.length) return;
    setBusy(true);
    setError("");
    try {
      const returned = await api.post<{ fine: number }[]>("/loans/return", { itemIds: selectedIds });
      const totalFine = returned.reduce((total, item) => total + toFiniteNumber(item.fine), 0);
      setSelectedIds([]);
      setSuccess(`${t("returnBatchSuccess")} ${t("fine")}: ${formatMoney(totalFine, t("ethiopianBirr"))}.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to return selected books.");
    } finally {
      setBusy(false);
    }
  }

  async function clearBorrowingHistory() {
    if (!window.confirm(t("confirmClearHistory"))) return;
    setBusy(true);
    setError("");
    try {
      const patronType = page === "teacherBorrowing" ? "TEACHER" : page === "circulation" ? "STUDENT" : undefined;
      const result = await api.delete<{ deletedCount: number }>(`/borrowings/clear${patronType ? `?type=${patronType}` : ""}`);
      setSuccess(`${result.deletedCount} ${t("historyRecordsCleared")}`);
      setSelectedIds([]);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("unableToClearHistory"));
    } finally {
      setBusy(false);
    }
  }

  async function deleteBorrowing(record: Row) {
    if (!window.confirm(`${t("confirmDeleteBorrowing")} "${toText(record.title)}"?`)) return;
    setBusy(true);
    setError("");
    try {
      const patronType = page === "teacherBorrowing" ? "TEACHER" : "STUDENT";
      await api.delete(`/borrowings/${record.loanItemId || record.id}?type=${patronType}`);
      setSuccess(t("recordDeleted"));
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("unableToDeleteRecord"));
    } finally {
      setBusy(false);
    }
  }

  function openBorrowingEdit(record: Row) {
    setEditingBorrowing(record);
    setForm({
      borrowDate: gregorianDateToEthiopian(toText(record.borrowDate) || "2026-09-15") || "",
      dueDate: gregorianDateToEthiopian(toText(record.dueDate)) || "",
    });
    setError("");
    setModal("editBorrowing");
  }

  async function saveBorrowingEdit(event: FormEvent) {
    event.preventDefault();
    if (!editingBorrowing) return;
    const borrowDate = ethiopianDateToGregorian(form.borrowDate || "");
    const dueDate = ethiopianDateToGregorian(form.dueDate || "");
    if (!borrowDate || !dueDate) {
      setError(t("invalidEthiopianDate"));
      return;
    }
    setBusy(true);
    setError("");
    try {
      const patronType = page === "teacherBorrowing" ? "TEACHER" : "STUDENT";
      await api.put(`/loans/items/${editingBorrowing.loanItemId || editingBorrowing.id}?type=${patronType}`, { borrowDate, dueDate });
      setModal(null);
      setEditingBorrowing(null);
      setSuccess(t("recordSaved"));
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to update borrowing record.");
    } finally {
      setBusy(false);
    }
  }

  async function updateReservation(reservation: Row, status: "RESERVED" | "FULFILLED" | "CANCELLED") {
    setBusy(true);
    setError("");
    try {
      await api.put(`/reservations/${reservation.id}`, {
        status,
        ...(status === "FULFILLED" ? { dueDate: dateAfterDays(14) } : {}),
      });
      setSuccess(t(status === "RESERVED" ? "reservationApprovedNotice" : status === "FULFILLED" ? "reservationIssuedNotice" : "reservationCancelledNotice"));
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("reservationFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function deleteReservation(reservation: Row) {
    if (!window.confirm(t("confirmDeleteReservation"))) return;
    setBusy(true);
    setError("");
    try {
      await api.delete(`/reservations/${reservation.id}`);
      setRecords((current) => current.filter((record) => record.id !== reservation.id));
      setSuccess(t("reservationDeleted"));
    } catch (err) {
      setError(err instanceof Error ? err.message : t("reservationFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function clearReservationHistory() {
    if (!window.confirm(t("confirmClearReservationHistory"))) return;
    setBusy(true);
    setError("");
    try {
      const result = await api.delete<{ deletedCount: number }>("/reservations/clear");
      setRecords((current) => current.filter((record) => record.status === "REQUESTED" || record.status === "RESERVED"));
      setSuccess(`${result.deletedCount} ${t("reservationHistoryCleared")}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("reservationFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function saveLibrarySettings(next: LibrarySettings): Promise<boolean> {
    setBusy(true);
    setError("");
    try {
      const savedSettings = await saveSettings(next);
      setLibrarySettings(savedSettings);
      setSuccess(t("settingsSaved"));
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to save library settings.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function changePassword(currentPassword: string, newPassword: string): Promise<boolean> {
    setBusy(true);
    setError("");
    try {
      await changeAdminPassword(currentPassword, newPassword);
      setSuccess(t("passwordChanged"));
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : t("passwordChangeFailed"));
      return false;
    } finally {
      setBusy(false);
    }
  }

  function collectFine(loan: Row) {
    setForm({ loanItemId: loan.id, amount: toFiniteNumber(loan.fineRemaining).toFixed(2) });
    setModal("fine");
  }

  async function payFine(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await api.post(`/loans/items/${form.loanItemId}/fines/pay`, { amount: Number(form.amount) });
      setModal(null);
      setSuccess(t("finePaymentSaved"));
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to record fine payment.");
    } finally {
      setBusy(false);
    }
  }

  async function openBorrowModal(patron?: Row) {
    setError("");
    setForm({
      borrowDate: todayEthiopianDate(),
      dueDate: gregorianDateToEthiopian(dateAfterDays(14)) || "",
      itemKeys: "",
      ...(patron ? { patronId: patron.id } : {}),
    });
    setModal("borrow");
    try {
      const patronType = page === "teacherBorrowing" ? "TEACHER" : "STUDENT";
      const [people, books, examSheets] = await Promise.all([
        api.get<Row[]>(`/patrons?type=${patronType}`), api.get<Row[]>("/books"), api.get<Row[]>("/exam-sheets"),
      ]);
      setBorrowers(people.filter((person) => person.active !== false));
      setAvailableBooks(books.filter((book) => Number(book.availableCopies) > 0));
      setAvailableExamSheets(examSheets.filter((examSheet) => Number(examSheet.availableCopies) > 0));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load borrowers and books.");
    }
  }

  function openPortalAccount(record: Row) {
    setAccountPatron(record);
    setForm({ password: "" });
    setModal("account");
  }

  async function savePortalAccount(event: FormEvent) {
    event.preventDefault();
    if (!accountPatron) return;
    setBusy(true);
    try {
      await api.post(`/patrons/${accountPatron.id}/account`, { password: form.password });
      setModal(null);
      setSuccess(t("accountCreated"));
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to save the patron portal account.");
    } finally {
      setBusy(false);
    }
  }

  function startScanning(mode: "issue" | "return") {
    setError("");
    setScannerMode(mode);
  }

  async function handleScannedCode(code: string) {
    const mode = scannerMode;
    setScannerMode(null);
    if (mode === "issue") {
      const book = availableBooks.find((candidate) => candidate.id === code || candidate.isbn === code);
      if (!book) { setError(t("barcodeNotFound")); return; }
      const selected = (form.itemKeys || "").split(",").filter(Boolean);
      const key = `BOOK:${book.id}`;
      if (!selected.includes(key)) setForm({ ...form, itemKeys: [...selected, key].join(",") });
      setSuccess(t("scanSuccess"));
      return;
    }
    if (mode === "return") {
      try {
        const result = await api.post<{ title: string; borrowerName: string }>("/loans/scan/return", { code });
        setSuccess(`${t("scanReturned")} ${result.title} · ${result.borrowerName}`);
        await load();
      } catch (err) {
        setError(err instanceof Error ? err.message : t("barcodeNotFound"));
      }
    }
  }

  async function previewMedia(record: Row) {
    setError("");
    try {
      const storedUrl = secureFileUrl(record.filePath) || secureFileUrl(record.url);
      const filePath = toText(record.filePath || record.url);
      const youtubeLink = youtubeMediaLink(filePath);
      if (youtubeLink) {
        const url = youtubeLink.playlistId
          ? `https://www.youtube.com/embed/videoseries?list=${encodeURIComponent(youtubeLink.playlistId)}`
          : `https://www.youtube-nocookie.com/embed/${youtubeLink.videoId}`;
        setMediaPreview({ title: toText(record.title), type: "VIDEO", url, youtubeUrl: filePath });
        return;
      }
      const mimeType = toText(record.mimeType).toLowerCase();
      const isPdf = page === "books" || page === "examSheets" || toText(record.mediaType).toUpperCase() === "PDF" ||
        mimeType === "application/pdf" || /\.pdf(?:$|[?#])/i.test(filePath);
      if (isPdf) {
        const pdfUrl = normalizeDirectPdfUrl(record.filePath, record.url, record.secure_url);
        if (!pdfUrl) throw new Error(t("directPdfUnavailable"));
        setMediaPreview({ title: toText(record.title), type: "PDF", url: pdfUrl });
        return;
      }
      const type = mimeType.startsWith("image/") ? "IMAGE"
        : toText(record.mediaType).toUpperCase() === "AUDIO" || mimeType.startsWith("audio/") ? "AUDIO" : "FILE";
      const url = storedUrl || URL.createObjectURL(await download(`/media/${record.id}/file`));
      setMediaPreview({ title: toText(record.title), type, url });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to open media.");
    }
  }

  function closeMediaPreview() {
    if (mediaPreview?.type !== "PDF" && mediaPreview?.url.startsWith("blob:")) URL.revokeObjectURL(mediaPreview.url);
    setMediaPreview(null);
  }

  async function deleteSelected() {
    if (!isCrudPage(page) || !selectedIds.length || !window.confirm(t("confirmDeleteSelected", { count: selectedIds.length }))) return;
    setBusy(true);
    try {
      for (const id of selectedIds) await api.delete(`${pageConfig[page].endpoint.split("?")[0]}/${id}`);
      setSelectedIds([]);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to delete selected records.");
    } finally {
      setBusy(false);
    }
  }

  function toggleSelected(id: string) {
    setSelectedIds((selected) => selected.includes(id) ? selected.filter((current) => current !== id) : [...selected, id]);
  }

  async function exportFile(format: "xlsx" | "docx") {
    try {
      const isBorrowingPage = page === "circulation" || page === "teacherBorrowing";
      const borrowingColumns = [t("id"), t("title"), t("borrower"), t("memberCode"), t("borrowDate"), t("dueDate"), t("status"), t("fine")];
      const rows = visibleRecords.map((record) => {
        if (isBorrowingPage) {
          return {
            [borrowingColumns[0]]: toText(record.loanItemId || record.id),
            [borrowingColumns[1]]: toText(record.title),
            [borrowingColumns[2]]: toText(record.borrowerName),
            [borrowingColumns[3]]: toText(record.memberCode),
            [borrowingColumns[4]]: formatEthiopianDate(toText(record.borrowDate) || "2026-09-15", i18n.language),
            [borrowingColumns[5]]: formatEthiopianDate(toText(record.dueDate), i18n.language),
            [borrowingColumns[6]]: toText(record.status),
            [borrowingColumns[7]]: formatMoney(record.fineRemaining, t("ethiopianBirr")),
          };
        }
        const values = Object.fromEntries(Object.entries(record).filter(([key]) => !["id", "createdAt", "updatedAt"].includes(key)));
        return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, typeof value === "object" ? JSON.stringify(value) : value]));
      });
      if (format === "xlsx") {
        const XLSX = await import("xlsx");
        const worksheet = isBorrowingPage
          ? XLSX.utils.aoa_to_sheet([borrowingColumns, ...rows.map((row) => borrowingColumns.map((column) => toText(row[column])))])
          : XLSX.utils.json_to_sheet(rows);
        const workbook = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(workbook, worksheet, page);
        XLSX.writeFile(workbook, `library-${page}.xlsx`);
      } else {
        const { Document, Packer, Paragraph, Table, TableCell, TableRow, WidthType } = await import("docx");
        const keys = rows.length ? Object.keys(rows[0]) : isBorrowingPage ? borrowingColumns : ["No records"];
        const tableRows = [keys, ...rows.map((row) => keys.map((key) => toText(row[key])))].map((cells) =>
          new TableRow({ children: cells.map((cell) => new TableCell({ children: [new Paragraph(cell)] })) }),
        );
        const doc = new Document({ sections: [{ children: [
          new Paragraph({ text: `Library ${page}`, heading: "Heading1" }),
          new Table({ rows: tableRows, width: { size: 100, type: WidthType.PERCENTAGE } }),
        ] }] });
        const blob = await Packer.toBlob(doc);
        const url = URL.createObjectURL(blob);
        const link = window.document.createElement("a");
        link.href = url;
        link.download = `library-${page}.docx`;
        link.hidden = true;
        window.document.body.append(link);
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t("unableToExportRecords"));
    }
  }

  async function importFile(event: ChangeEvent<HTMLInputElement>) {
    if (!isCrudPage(page)) return;
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      setError(t("importFileLimit"));
      return;
    }
    setBusy(true);
    try {
      let rows: Record<string, unknown>[];
      if (file.name.toLowerCase().endsWith(".docx")) {
        const mammoth = await import("mammoth/mammoth.browser");
        const converted = await mammoth.convertToHtml({ arrayBuffer: await file.arrayBuffer() });
        const html = new DOMParser().parseFromString(converted.value, "text/html");
        const tableRows = Array.from(html.querySelector("table")?.rows || []);
        if (tableRows.length < 2) throw new Error("The Word document must contain a table with a header row and at least one record.");
        const headings = Array.from(tableRows[0].cells, (cell) => cell.textContent?.trim() || "");
        rows = tableRows.slice(1).map((row) => Object.fromEntries(
          headings.map((heading, index) => [heading, row.cells[index]?.textContent?.trim() || ""]),
        ));
      } else {
        const XLSX = await import("xlsx");
        const workbook = XLSX.read(await file.arrayBuffer(), { type: "array", sheetRows: 5001 });
        const worksheet = workbook.Sheets[workbook.SheetNames[0]];
        if (!worksheet) throw new Error("The spreadsheet does not contain a worksheet.");
        const range = XLSX.utils.decode_range(worksheet["!ref"] || "A1");
        if (range.e.r > 5000 || range.e.c >= 50) throw new Error("The spreadsheet is limited to 5,000 rows and 50 columns.");
        rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(worksheet, { defval: "" });
      }
      if (rows.length > 5000) throw new Error(t("importRowsLimit"));
      const baseEndpoint = pageConfig[page].endpoint.split("?")[0];
      const coreKeys = new Set([...pageConfig[page].fields.map((field) => field.key), "customFields"]);
      const customKeys = new Set(customFields.map((field) => field.key));
      let onboardingSmsFailures = 0;
      for (const row of rows) {
        if (page === "students" || page === "staff") row.type = page === "students" ? "STUDENT" : "TEACHER";
        const customValues = typeof row.customFields === "string" ? JSON.parse(row.customFields || "{}") as Record<string, unknown> : {};
        for (const [key, value] of Object.entries(row)) {
          if (coreKeys.has(key) || ["id", "createdAt", "updatedAt", "type", "active", "availableCopies"].includes(key)) continue;
          if (!customKeys.has(key)) throw new Error(`Unknown import column "${key}". Add it as a custom field first.`);
          customValues[key] = value;
        }
        const payload = Object.fromEntries(Object.entries(row).filter(([key]) => coreKeys.has(key)));
        if (Object.keys(customValues).length) payload.customFields = customValues;
        if (page === "students" || page === "staff") {
          payload.type = page === "students" ? "STUDENT" : "TEACHER";
          const languageCode = (i18n.resolvedLanguage || i18n.language).split("-")[0];
          payload.language = languageCode === "am" || languageCode === "om" ? languageCode : "en";
        }
        const created = await api.post<{ onboardingSmsSent?: boolean }>(baseEndpoint, payload);
        if (created.onboardingSmsSent === false) onboardingSmsFailures += 1;
      }
      setSuccess(`${rows.length} ${t("recordsImported")}${onboardingSmsFailures
        ? ` ${t("bulkOnboardingSmsWarning", { count: onboardingSmsFailures })}` : ""}`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to import this file.");
    } finally {
      setBusy(false);
    }
  }

  async function addCustomField(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      const entity = form.entity || (page === "books" ? "BOOK" : page === "inventory" ? "INVENTORY" : "PATRON");
      const values = { label: form.label, labelAm: form.labelAm || null, type: form.type || "text", required: form.required === "true" };
      if (editingField?.id) await api.put(`/custom-fields/${editingField.id}`, values);
      else await api.post("/custom-fields", {
        ...values,
        key: form.label?.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_"),
        entity,
      });
      setModal(null);
      setEditingField(null);
      setForm({});
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to add custom field.");
    } finally {
      setBusy(false);
    }
  }

  async function removeCustomField(id: string) {
    try {
      await api.delete(`/custom-fields/${id}`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to remove this field.");
    }
  }

  async function issueBooks(event: FormEvent) {
    event.preventDefault();
    const borrowDate = ethiopianDateToGregorian(form.borrowDate || "");
    const dueDate = ethiopianDateToGregorian(form.dueDate || "");
    if (!borrowDate || !dueDate) {
      setError(t("invalidEthiopianDate"));
      return;
    }
    setBusy(true);
    try {
      await api.post("/loans", {
        patronId: form.patronId,
        patronType: page === "teacherBorrowing" ? "TEACHER" : "STUDENT",
        items: (form.itemKeys || "").split(",").filter(Boolean).map((key) => {
          const [type, ...idParts] = key.split(":");
          return { type, id: idParts.join(":") };
        }),
        borrowDate,
        dueDate,
      });
      setModal(null);
      setForm({});
      setSuccess(t("borrowSuccess"));
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to create loan.");
    } finally {
      setBusy(false);
    }
  }

  async function uploadMedia(event: ChangeEvent<HTMLInputElement>, category: string) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const data = new FormData();
    data.append("file", file);
    data.append("title", file.name.replace(/\.[^.]+$/, ""));
    data.append("category", category);
    try {
      await request("/media/upload", { method: "POST", body: data });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to upload media.");
    }
  }

  async function addYoutubeVideo(title: string, url: string, category: string) {
    setBusy(true);
    setError("");
    try {
      await api.post("/media/youtube", { title, url, category });
      setSuccess(t("videoAdded"));
      await load();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : t("unableToAddVideo"));
      return false;
    } finally {
      setBusy(false);
    }
  }

  const pageTitle = selectedItem ? t(selectedItem.label) : t("dashboard");

  return <div className={`app-shell ${sidebarCollapsed ? "sidebar-collapsed" : ""}`}>
    <aside className={`sidebar ${menuOpen ? "open" : ""} ${sidebarCollapsed ? "collapsed" : ""}`}>
      <div className="sidebar-brand-row">
        <Brand libraryName={librarySettings.libraryName} logoUrl={librarySettings.logoUrl} />
        <button type="button" className="sidebar-collapse-toggle" aria-label={t(sidebarCollapsed ? "expandSidebar" : "collapseSidebar")}
          title={t(sidebarCollapsed ? "expandSidebar" : "collapseSidebar")}
          onClick={() => {
            const next = !sidebarCollapsed;
            localStorage.setItem("library-sidebar-collapsed", String(next));
            setSidebarCollapsed(next);
          }}>
          {sidebarCollapsed ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}
        </button>
      </div>
      <button type="button" className="nav-caption nav-group-toggle" aria-expanded={overviewExpanded} aria-controls="overview-navigation"
        onClick={() => {
          const next = !overviewExpanded;
          setOverviewExpanded(next);
          localStorage.setItem("library-overview-expanded", String(next));
        }}>
        <span>{t("overview")}</span>{overviewExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
      </button>
      <nav className="nav-list" id="overview-navigation" hidden={!overviewExpanded}>
        {navItems.filter((item) => item.section === "main" && (item.page !== "settings" || currentUser.role === "ADMIN")).map((item) => {
          const Icon = item.icon;
          return <button key={item.page} className={`nav-item ${page === item.page ? "active" : ""}`} title={t(item.label)} aria-label={t(item.label)} onClick={() => { setPage(item.page); setMenuOpen(false); setQuery(""); setSelectedIds([]); setStatusFilter("ALL"); setMediaCategoryFilter("ALL"); }}>
            <Icon size={15} strokeWidth={1.8} /><span className="nav-item-label">{t(item.label)}</span>
          </button>;
        })}
      </nav>
      <button type="button" className="nav-caption nav-group-toggle sidebar-administration-caption" style={{ marginTop: 18 }}
        aria-expanded={administrationExpanded} aria-controls="administration-navigation"
        onClick={() => {
          const next = !administrationExpanded;
          setAdministrationExpanded(next);
          localStorage.setItem("library-administration-expanded", String(next));
        }}>
        <span>{t("adminSettings")}</span>{administrationExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
      </button>
      <nav className="nav-list" id="administration-navigation" hidden={!administrationExpanded}>
        {navItems.filter((item) => item.section === "manage" &&
          (item.page !== "idCards" || currentUser.role === "ADMIN") &&
          (item.page !== "borrowerSummary" || currentUser.role === "ADMIN" || (currentUser.role === "SUPER_ADMIN" && Boolean(activeTenantId)))).map((item) => {
          const Icon = item.icon;
          return <button key={item.page} className={`nav-item ${page === item.page ? "active" : ""}`} title={t(item.label)} aria-label={t(item.label)} onClick={() => { setPage(item.page); setMenuOpen(false); setQuery(""); setSelectedIds([]); setStatusFilter("ALL"); setMediaCategoryFilter("ALL"); }}>
            <Icon size={15} strokeWidth={1.8} /><span className="nav-item-label">{t(item.label)}</span>
            {item.page === "circulation" && stats?.overdueBooks ? <span className="nav-count">{stats.overdueBooks}</span> : null}
          </button>;
        })}
      </nav>
      <div className="sidebar-bottom">
        <div className="sidebar-tip"><div className="sidebar-tip-title">{t("digitalLibrary")}</div><div className="sidebar-tip-text">{t("resourcesDescription")}</div></div>
        {currentUser.role === "SUPER_ADMIN" && <button type="button" className="button platform-return-button" title={t("platformDashboard")} onClick={returnToPlatform}><Building2 size={14} /><span>{t("platformDashboard")}</span></button>}
        <div className="profile">
          <div className="avatar">{t("admin").slice(0, 2)}</div><div style={{ minWidth: 0, flex: 1 }}><div className="profile-name">{t("admin")}</div><div className="profile-role">{t("adminSettings")}</div></div>
          <button className="icon-button" aria-label={t("signOut")} title={t("signOut")} onClick={signOut}><LogOut size={15} /></button>
        </div>
        {t("footerNotice") && <footer className="app-footer">{t("footerNotice")}</footer>}
      </div>
    </aside>
    {menuOpen && <button type="button" className="sidebar-scrim" aria-label={t("closeMenu")} onClick={() => setMenuOpen(false)} />}
    <main className="main-content">
      <header className="topbar">
        <div className="topbar-left">
          <button className="icon-button mobile-menu" aria-label={t("openMenu")} title={t("openMenu")} onClick={() => setMenuOpen(!menuOpen)}><Menu size={18} /></button>
          <div className="breadcrumb"><span>{librarySettings.libraryName}</span><span style={{ margin: "0 8px" }}>/</span><strong>{pageTitle}</strong></div>
        </div>
        <div className="topbar-right">
          {page !== "notifications" && page !== "borrowerSummary" && <label className="search-top"><Search size={14} /><input aria-label={t("search")} placeholder={t("search")} value={query} onChange={(event) => setQuery(event.target.value)} /></label>}
          <button className={`icon-button ${page === "notifications" ? "active" : ""}`} aria-label={t("notifications")} title={t("notifications")} onClick={() => { setPage("notifications"); setMenuOpen(false); setQuery(""); setStatusFilter("ALL"); setMediaCategoryFilter("ALL"); }}><Bell size={15} />{!clearedNotificationIds.includes(`system-overdue-${stats?.overdueBooks ?? 0}`) && ((stats?.overdueStudentBooks && !clearedNotificationIds.includes(`system-overdue-student-${stats.overdueStudentBooks}`)) || (stats?.overdueTeacherBooks && !clearedNotificationIds.includes(`system-overdue-teacher-${stats.overdueTeacherBooks}`))) ? <span className="notify-dot" /> : null}</button>
          <InstallAppControl t={t} />
          <div className="portal-profile-menu admin-profile-menu" ref={profileMenuRef}>
            <button type="button" className="portal-profile-trigger" aria-haspopup="menu" aria-expanded={profileMenuOpen}
              onClick={() => setProfileMenuOpen((open) => !open)}>
              <span className="portal-profile-avatar">{(currentUser?.name || t("admin")).split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase()}</span>
              <span className="admin-profile-name">{currentUser?.name || t("admin")}</span><ChevronDown size={13} className={profileMenuOpen ? "is-open" : ""} />
            </button>
            {profileMenuOpen && <div className="portal-profile-dropdown admin-profile-dropdown" role="menu">
              <div className="portal-profile-summary">
                <span className="portal-profile-avatar">{(currentUser?.name || t("admin")).split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase()}</span>
                <span><strong>{currentUser?.name || t("admin")}</strong><small>{t(currentUser?.role === "ADMIN" ? "schoolAdminRole" : currentUser?.role === "LIBRARIAN" ? "librarianRole" : "admin")}</small></span>
              </div>
              <div className="portal-profile-section">
                <div className="portal-profile-setting">
                  <span><Moon size={15} />{t("appearance")}</span>
                  <button type="button" role="menuitem" className="portal-setting-toggle" aria-label={t(darkMode ? "lightMode" : "darkMode")}
                    onClick={() => setDarkMode((enabled) => !enabled)}>{darkMode ? <Sun size={14} /> : <Moon size={14} />}<span>{t(darkMode ? "lightMode" : "darkMode")}</span></button>
                </div>
                <div className="portal-language-setting">
                  <span className="portal-profile-section-label"><Languages size={14} />{t("language")}</span>
                  <div className="portal-language-options" role="group" aria-label={t("language")}>
                    {(["en", "am", "om"] as const).map((code) => <button key={code} type="button" aria-pressed={i18n.language.split("-")[0] === code}
                      className={i18n.language.split("-")[0] === code ? "active" : ""} onClick={() => changeAdminLanguage(code)}>
                      {t(code === "en" ? "english" : code === "am" ? "amharic" : "afaanOromo")}
                    </button>)}
                  </div>
                </div>
              </div>
              <button type="button" role="menuitem" className="portal-profile-item portal-signout-item" onClick={signOut}><LogOut size={15} /><span>{t("signOut")}</span></button>
            </div>}
          </div>
        </div>
      </header>
      <div className="page-content">
        {(error || success) && <div className={`notice ${success && !error ? "notice-success" : ""}`} role={error ? "alert" : "status"}>
          {error || success}<button className="row-action" style={{ float: "right" }} onClick={() => { setError(""); setSuccess(""); }} aria-label={t("dismiss")} title={t("dismiss")}><X size={13} /></button>
        </div>}
        <PageErrorBoundary key={page} t={t}>
        <div className="page-transition">
        {page === "dashboard" && <Dashboard stats={stats} loading={loading} libraryName={librarySettings.libraryName} t={t} onNavigate={setPage} />}
        {page === "notifications" && <NotificationsPage records={activityRecords} stats={stats} loading={loading} online={online}
          clearedIds={clearedNotificationIds} onClear={clearNotifications} t={t} onNavigate={navigateFromNotification} />}
        {page === "reports" && <Reports stats={stats} loading={loading} libraryName={librarySettings.libraryName} month={reportMonth} onMonthChange={setReportMonth} t={t} />}
        {page === "borrowerSummary" && <BorrowingSummaryPage t={t} />}
        {page === "idCards" && <IDCardsPage records={records} loading={loading} query={query} setQuery={setQuery}
          libraryName={librarySettings.libraryName} logoUrl={librarySettings.logoUrl} t={t} />}
        {page === "examSheets" && <ExamSheetsPage records={visibleRecords} loading={loading} query={query} setQuery={setQuery} busy={busy} libraryName={librarySettings.libraryName} t={t} onOpenFile={previewMedia}
          onCreate={startCreate} onEdit={startEdit} onDelete={deleteRecord} />}
        {page === "reservations" && <ReservationsPage records={visibleRecords as StaffReservation[]} loading={loading} query={query} setQuery={setQuery} busy={busy} libraryName={librarySettings.libraryName} t={t}
          onUpdate={(reservation, status) => void updateReservation(reservation, status)} onDelete={(reservation) => void deleteReservation(reservation)}
          onClearHistory={() => void clearReservationHistory()} />}
        {page === "videoReservations" && <VideoReservationsPage isAdmin user={currentUser} />}
        {page === "settings" && <SettingsPage fields={customFields} loading={loading} t={t} settings={librarySettings} libraryName={librarySettings.libraryName} busy={busy} onSave={saveLibrarySettings}
          onChangeLanguage={setLanguage} onChangePassword={changePassword} onUploadLogo={uploadLibraryLogo}
          onNavigate={setPage}
          onAdd={() => { setEditingField(null); setForm({}); setModal("field"); }}
          onEdit={(field) => { setEditingField(field); setForm({ label: field.label, labelAm: field.labelAm || "", type: field.type, entity: field.entity || "BOOK", required: String(Boolean(field.required)) }); setModal("field"); }}
          onRemove={removeCustomField} />}
        {page !== "dashboard" && page !== "notifications" && page !== "idCards" && page !== "reports" && page !== "settings" && page !== "borrowerSummary" && page !== "reservations" && page !== "videoReservations" && page !== "examSheets" && <DataPage
          page={page} records={visibleRecords} loading={loading} query={query} setQuery={setQuery} statusFilter={statusFilter} setStatusFilter={setStatusFilter}
          libraryName={librarySettings.libraryName} logoUrl={librarySettings.logoUrl}
          mediaCategoryFilter={mediaCategoryFilter} setMediaCategoryFilter={setMediaCategoryFilter}
          onCreate={page === "circulation" || page === "teacherBorrowing" ? openBorrowModal : startCreate}
          onEdit={startEdit} onDelete={deleteRecord} onReturn={returnLoan} onCollectFine={collectFine} onPortalAccount={openPortalAccount}
          onScanReturn={() => startScanning("return")} onExport={exportFile} onImport={importFile} onUpload={uploadMedia} onPreview={previewMedia} onAddYoutubeVideo={addYoutubeVideo}
          selectedIds={selectedIds} onToggleSelected={toggleSelected} onDeleteSelected={deleteSelected} onReturnSelected={returnSelectedLoans}
          onDeleteBorrowing={deleteBorrowing} onEditBorrowing={openBorrowingEdit} onClearHistory={clearBorrowingHistory} onLookupError={setError} busy={busy} t={t}
        />}
        </div>
        </PageErrorBoundary>
      </div>
    </main>
    {scannerMode && <CameraScanner onClose={() => setScannerMode(null)} onScan={handleScannedCode} />}
    {mediaPreview && <MediaPreviewDialog preview={mediaPreview} onClose={closeMediaPreview} t={t} />}
    {modal && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setModal(null); }}>
      <div className="modal" role="dialog" aria-modal="true">
        <div className="modal-head"><div className="modal-title">{modal === "borrow" ? t("issueBooks") : modal === "editBorrowing" ? t("edit") : modal === "field" ? editingField ? t("editField") : t("addField") : modal === "fine" ? t("collectFine") : modal === "account" ? accountPatron?.hasPortalAccount ? t("resetPortalPassword") : t("setPortalPassword") : editing ? t("save") : isDataPage && page === "books" ? t("addBook") : isDataPage && page === "examSheets" ? t("addExamSheet") : isDataPage && page === "students" ? t("addStudent") : t("addRecord")}</div>
          <button className="row-action" aria-label={t("cancel")} onClick={() => setModal(null)}><X size={17} /></button></div>
        {modal === "editBorrowing" ? <form onSubmit={saveBorrowingEdit}>
          <p className="page-description">{t("borrowingDueDateHelp")}</p>
          <div className="form-grid">
            <DatePickerInput label={t("borrowDate")} name="borrowing-borrow-date" value={form.borrowDate || ""} onChange={(value) => setForm({ ...form, borrowDate: value })} required language={i18n.language} placeholder={t("ethiopianDatePlaceholder")} />
            <DatePickerInput label={t("dueDate")} name="borrowing-due-date" value={form.dueDate || ""} onChange={(value) => setForm({ ...form, dueDate: value })} required language={i18n.language} placeholder={t("ethiopianDatePlaceholder")} />
          </div>
          <div className="modal-actions"><button type="button" className="button" onClick={() => { setModal(null); setEditingBorrowing(null); }}>{t("cancel")}</button><button className="button button-primary" disabled={busy}>{t("save")}</button></div>
        </form> : modal === "account" ? <form onSubmit={savePortalAccount}>
          <p className="page-description">{t("accountPasswordHelp")}</p>
          <div className="form-grid"><FieldInput label={t("password")} name="portal-password" value={form.password || ""} onChange={(value) => setForm({ ...form, password: value })} type="password" required /></div>
          <div className="modal-actions"><button type="button" className="button" onClick={() => setModal(null)}>{t("cancel")}</button><button className="button button-primary" disabled={busy}>{t("save")}</button></div>
        </form> : modal === "fine" ? <form onSubmit={payFine}>
          <div className="form-grid"><FieldInput label={`${t("fine")} · ${t("ethiopianBirr")}`} name="amount" value={form.amount || ""} onChange={(value) => setForm({ ...form, amount: value })} required type="number" /></div>
          <div className="modal-actions"><button type="button" className="button" onClick={() => setModal(null)}>{t("cancel")}</button><button className="button button-primary" disabled={busy}>{t("collectFine")}</button></div>
        </form> : modal === "borrow" ? <form onSubmit={issueBooks}>
          <div className="form-grid">
            <FieldSelect label={t("selectBorrower")} value={form.patronId || ""} onChange={(value) => setForm({ ...form, patronId: value })} options={[["", t("selectBorrower")], ...borrowers.map((person) => [person.id, `${toText(person.name)} · ${toText(person.memberCode)}`] as [string, string])]} />
            <div className="book-picker-wrap">
              <SearchableLoanItemSelect books={availableBooks} examSheets={availableExamSheets} selected={(form.itemKeys || "").split(",").filter(Boolean)} onChange={(itemKeys) => setForm({ ...form, itemKeys: itemKeys.join(",") })} t={t} />
              <button type="button" className="button" onClick={() => startScanning("issue")}><Camera size={13} />{t("scanToIssue")}</button>
            </div>
            <DatePickerInput label={t("borrowDate")} name="borrowDate" value={form.borrowDate || ""} onChange={(value) => setForm({ ...form, borrowDate: value })} required language={i18n.language} placeholder={t("ethiopianDatePlaceholder")} />
            <DatePickerInput label={t("dueDate")} name="dueDate" value={form.dueDate || ""} onChange={(value) => setForm({ ...form, dueDate: value })} required language={i18n.language} placeholder={t("ethiopianDatePlaceholder")} />
          </div>
          <div className="modal-actions"><button type="button" className="button" onClick={() => setModal(null)}>{t("cancel")}</button><button className="button button-primary" disabled={busy}>{t("issueBooks")}</button></div>
        </form> : modal === "field" ? <form onSubmit={addCustomField}>
          <div className="form-grid">
            <FieldInput label={t("fieldLabelEn")} name="label" value={form.label || ""} onChange={(value) => setForm({ ...form, label: value })} required />
            <FieldInput label={t("fieldLabelAm")} name="labelAm" value={form.labelAm || ""} onChange={(value) => setForm({ ...form, labelAm: value })} />
            <FieldSelect label={t("fieldType")} value={form.type || "text"} onChange={(value) => setForm({ ...form, type: value })} options={[["text", t("fieldText")], ["number", t("fieldNumber")], ["date", t("fieldDate")], ["select", t("fieldSelect")], ["email", t("fieldEmail")]]} />
            <FieldSelect label={t("entity")} value={form.entity || "BOOK"} disabled={Boolean(editingField)} onChange={(value) => setForm({ ...form, entity: value })} options={[["BOOK", t("books")], ["PATRON", t("userManagement")], ["INVENTORY", t("inventory")]]} />
            <FieldSelect label={t("requiredField")} value={form.required || "false"} onChange={(value) => setForm({ ...form, required: value })} options={[["false", t("no")], ["true", t("yes")]]} />
          </div>
          <div className="modal-actions"><button type="button" className="button" onClick={() => setModal(null)}>{t("cancel")}</button><button className="button button-primary" disabled={busy}>{t("save")}</button></div>
        </form> : isCrudPage(page) && <form onSubmit={saveRecord}>
          <div className="form-grid">
            {[...pageConfig[page].fields, ...customFields.map((field) => ({ ...field, label: field.label }))].map((field) => (
              field.type === "select" ? <FieldSelect key={field.key} label={customFields.some((custom) => custom.key === field.key) ? (i18n.language === "am" ? field.labelAm || field.label : field.label) : t(field.label)} value={form[field.key] || (field.key === "condition" ? "GOOD" : "")} onChange={(value) => setForm({ ...form, [field.key]: value })} options={field.key === "condition" ? [["NEW", t("newAsset")], ["GOOD", t("good")], ["NEEDS_REPAIR", t("repair")], ["WRITTEN_OFF", t("writtenOff")]] : field.key === "gender" ? [["", t("selectGender")], ["Male", t("male")], ["Female", t("female")]] : field.key === "mediaType" ? [["PDF", "PDF"], ["AUDIO", t("audio")], ["VIDEO", t("video")]] : [["PDF", "PDF"], ["AUDIO", "Audio"]]} />
                : <FieldInput key={field.key} label={customFields.some((custom) => custom.key === field.key) ? (i18n.language === "am" ? field.labelAm || field.label : field.label) : t(field.label)} name={field.key} value={form[field.key] || ""} type={field.type === "number" || field.type === "email" || field.type === "date" || field.type === "tel" || field.type === "url" ? field.type : "text"} step={field.key === "value" ? "0.01" : undefined} required={field.required} placeholder={field.placeholder ? t(field.placeholder) : undefined} onChange={(value) => setForm({ ...form, [field.key]: value })} />))}
            {(page === "books" || page === "examSheets") && <label className="button"><ExternalLink size={13} />{t("uploadFile")}<input type="file" accept=".pdf,.jpg,.jpeg,.png,.gif,.webp" hidden disabled={busy} onChange={(event) => void uploadRecordFile(event)} /></label>}
            {(page === "students" || page === "staff") && <>
              {editing || !form.phone ? <FieldInput label={t("portalPassword")} name="patron-portal-password" value={form.password || ""} onChange={(value) => setForm({ ...form, password: value })} type="password" placeholder={t("portalPasswordPlaceholder")} minLength={6} autoComplete="new-password" /> : null}
              <p className="form-help">{t("patronPasswordHelp")}</p>
            </>}
          </div>
          <div className="modal-actions"><button type="button" className="button" onClick={() => setModal(null)}>{t("cancel")}</button><button className="button button-primary" disabled={busy}>{t("save")}</button></div>
        </form>}
      </div>
    </div>}
  </div>;
}

function FieldInput({ label, name, value, onChange, type = "text", step, min, max, required, placeholder, minLength, maxLength, autoComplete }: {
  label: string; name: string; value: string; type?: string; step?: string; min?: number; max?: number; required?: boolean; placeholder?: string; minLength?: number; maxLength?: number; autoComplete?: string; onChange: (value: string) => void;
}) {
  return <div className="field"><label htmlFor={`field-${name}`}>{label}</label><input id={`field-${name}`} type={type} step={step} min={min} max={max} value={value} required={required} minLength={minLength} maxLength={maxLength} autoComplete={autoComplete} placeholder={placeholder} onChange={(event) => onChange(event.target.value)} /></div>;
}

class PageErrorBoundary extends Component<{ children: ReactNode; t: (key: string) => string }, { hasError: boolean }> {
  state = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error: Error) {
    console.error("Page rendering failed.", error);
  }

  render() {
    if (this.state.hasError) {
      return <section className="notice" role="alert">{this.props.t("pageRenderError")} <button className="button" onClick={() => this.setState({ hasError: false })}>{this.props.t("retry")}</button></section>;
    }
    return this.props.children;
  }
}

function FieldSelect({ label, value, onChange, options, disabled = false }: {
  label: string; value: string; onChange: (value: string) => void; options: [string, string][]; disabled?: boolean;
}) {
  return <div className="field"><label>{label}</label><select value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)}>{options.map(([option, title]) => <option key={option} value={option}>{title}</option>)}</select></div>;
}

function SearchableLoanItemSelect({ books, examSheets, selected, onChange, t }: {
  books: Row[]; examSheets: Row[]; selected: string[]; onChange: (ids: string[]) => void; t: (key: string) => string;
}) {
  const [search, setSearch] = useState("");
  const items: { itemType: "BOOK" | "EXAM_SHEET"; itemKey: string; title: unknown; detail: string; availableCopies: unknown; isbn?: unknown }[] = [
    ...books.map((book) => ({ itemType: "BOOK" as const, itemKey: `BOOK:${book.id}`, title: book.title, detail: toText(book.author), availableCopies: book.availableCopies, isbn: book.isbn })),
    ...examSheets.map((sheet) => ({ itemType: "EXAM_SHEET" as const, itemKey: `EXAM_SHEET:${sheet.id}`, title: sheet.title, detail: [toText(sheet.subject), toText(sheet.grade)].filter(Boolean).join(" · "), availableCopies: sheet.availableCopies })),
  ];
  const visible = items.filter((item) => `${toText(item.title)} ${item.detail} ${toText(item.isbn)}`.toLowerCase().includes(search.trim().toLowerCase()));
  const toggle = (itemKey: string) => onChange(selected.includes(itemKey) ? selected.filter((current) => current !== itemKey) : [...selected, itemKey]);
  return <div className="field book-picker">
    <label>{t("selectLoanItems")}</label>
    <label className="table-search book-picker-search"><Search size={14} /><input aria-label={t("searchLoanItems")} placeholder={t("searchLoanItems")} value={search} onChange={(event) => setSearch(event.target.value)} /></label>
    <div className="book-picker-list" role="group" aria-label={t("selectLoanItems")}>
          {visible.length ? visible.map((item) => <label className="book-picker-option" key={item.itemKey}>
        <input type="checkbox" checked={selected.includes(item.itemKey)} onChange={() => toggle(item.itemKey)} />
        <span><strong>{toText(item.title)}</strong><small>{t(item.itemType === "BOOK" ? "book" : "examSheet")} · {item.detail || t("available")} · {toText(item.availableCopies)} {t("availableCopiesLabel")}</small></span>
          </label>) : <div className="book-picker-empty">{t("noLoanItems")}</div>}
    </div>
    <div className="book-picker-footer">{selected.length} {t("selectedBooks")}</div>
  </div>;
}

const portalTabs: PortalTab[] = ["dashboard", "catalog", "digitalMedia", "loans", "reservations", "videoReservations", "notifications"];
function portalTabFromLocation(allowVideoReservations: boolean): PortalTab {
  const requestedTab = new URLSearchParams(window.location.search).get("tab");
  const foundTab = portalTabs.find((tab) => tab === requestedTab) || "dashboard";
  return foundTab === "videoReservations" && !allowVideoReservations ? "dashboard" : foundTab;
}

function SelfServicePortal({ user, libraryName, logoUrl, darkMode, onToggleTheme, onSignOut }: {
  user: Account; libraryName: string; logoUrl: string; darkMode: boolean; onToggleTheme: () => void; onSignOut: () => void;
}) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<PortalTab>(() => portalTabFromLocation(user.patronType === "TEACHER"));
  const [menuOpen, setMenuOpen] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [passwordModalOpen, setPasswordModalOpen] = useState(false);
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [passwordError, setPasswordError] = useState("");
  const [passwordDraft, setPasswordDraft] = useState({ currentPassword: "", newPassword: "", confirmPassword: "" });
  const [passwordVisibility, setPasswordVisibility] = useState({ current: false, next: false, confirm: false });
  const profileMenuRef = useRef<HTMLDivElement>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => localStorage.getItem("library-sidebar-collapsed") === "true");
  function navigatePortalTab(nextTab: PortalTab) {
    setTab(nextTab);
    setMenuOpen(false);
    const url = new URL(window.location.href);
    if (nextTab === "dashboard") url.searchParams.delete("tab");
    else url.searchParams.set("tab", nextTab);
    window.history.pushState({}, "", `${url.pathname}${url.search}${url.hash}`);
  }
  const notificationReadStorageKey = `library-portal-notifications-read:${user.tenantId || "default"}:${user.id}`;
  const notificationClearStorageKey = `library-portal-notifications-cleared:${user.tenantId || "default"}:${user.id}`;
  const [readNotificationIds, setReadNotificationIds] = useState<Set<string>>(() => {
    try {
      const stored = localStorage.getItem(notificationReadStorageKey);
      if (!stored) return new Set();
      const parsed: unknown = JSON.parse(stored);
      return Array.isArray(parsed) ? new Set(parsed.filter((id): id is string => typeof id === "string")) : new Set();
    } catch (cause) {
      console.warn("Unable to load saved notification read state.", cause);
      return new Set();
    }
  });
  const [clearedPortalNotificationIds, setClearedPortalNotificationIds] = useState<Set<string>>(() => {
    try {
      const stored = localStorage.getItem(notificationClearStorageKey);
      if (!stored) return new Set();
      const parsed: unknown = JSON.parse(stored);
      return Array.isArray(parsed) ? new Set(parsed.filter((id): id is string => typeof id === "string")) : new Set();
    } catch (cause) {
      console.warn("Unable to load saved notification clear state.", cause);
      return new Set();
    }
  });
  const [books, setBooks] = useState<Row[]>([]);
  const [examSheets, setExamSheets] = useState<Row[]>([]);
  const [loans, setLoans] = useState<Row[]>([]);
  const [reservations, setReservations] = useState<PortalReservation[]>([]);
  const [videoReservationNotifications, setVideoReservationNotifications] = useState<ActivityAudit[]>([]);
  const [media, setMedia] = useState<Row[]>([]);
  const [query, setQuery] = useState("");
  const [bookCategories, setBookCategories] = useState<string[]>([]);
  const [examSheetCategories, setExamSheetCategories] = useState<string[]>([]);
  const [catalogCategoryFilter, setCatalogCategoryFilter] = useState("ALL");
  const [catalogTypeFilter, setCatalogTypeFilter] = useState<"ALL" | "BOOK" | "EXAM_SHEET">("ALL");
  const [mediaTypeFilter, setMediaTypeFilter] = useState<"ALL" | PortalMediaType>("ALL");
  const [pdfCategoryFilter, setPdfCategoryFilter] = useState("ALL");
  const [videoGradeFilter, setVideoGradeFilter] = useState("ALL");
  const [portalViewMode, setPortalViewMode] = useState<ViewMode>("grid");
  const [catalogPage, setCatalogPage] = useState(1);
  const [catalogPageSize, setCatalogPageSize] = useState(10);
  const [reservationPage, setReservationPage] = useState(1);
  const [reservationPageSize, setReservationPageSize] = useState(10);
  const [notificationPage, setNotificationPage] = useState(1);
  const [notificationPageSize, setNotificationPageSize] = useState(10);
  const [loading, setLoading] = useState({ catalog: true, loans: true, reservations: true, media: true });
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [preview, setPreview] = useState<MediaPreviewInfo | null>(null);
  const [busyReservation, setBusyReservation] = useState("");

  useEffect(() => {
    if (!profileMenuOpen) return;
    const closeMenu = (event: PointerEvent) => {
      if (event.target instanceof Node && !profileMenuRef.current?.contains(event.target)) setProfileMenuOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setProfileMenuOpen(false);
    };
    document.addEventListener("pointerdown", closeMenu);
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeMenu);
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [profileMenuOpen]);

  useEffect(() => {
    if (!passwordModalOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") closePasswordModal();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [passwordModalOpen, passwordBusy]);

  useEffect(() => {
    const loadCatalog = tab === "catalog" || tab === "digitalMedia";
    const loadMedia = tab === "dashboard" || tab === "catalog" || tab === "digitalMedia";
    if (!loadCatalog && !loadMedia) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (loadCatalog) setLoading((state) => ({ ...state, catalog: true }));
      if (loadMedia) setLoading((state) => ({ ...state, media: true }));
      const params = new URLSearchParams();
      if (query.trim()) params.set("search", query.trim());
      const search = params.toString();
      const booksParams = new URLSearchParams(params);
      if (catalogTypeFilter !== "EXAM_SHEET" && catalogCategoryFilter !== "ALL") {
        booksParams.set("category", catalogCategoryFilter);
      }
      void Promise.all([
        loadCatalog ? api.get<Row[]>(`/books?${booksParams.toString()}`) : Promise.resolve(null),
        loadCatalog ? api.get<Row[]>(`/exam-sheets?${search}`) : Promise.resolve(null),
        loadMedia ? api.get<Row[]>(`/media?${search}`) : Promise.resolve(null),
      ]).then(([bookResults, examSheetResults, mediaResults]) => {
        if (cancelled) return;
        if (bookResults) setBooks(bookResults);
        if (examSheetResults) {
          setExamSheets(examSheetResults);
          setExamSheetCategories([...new Set(examSheetResults.map((sheet) => toText(sheet.category).trim()).filter(Boolean))]
            .sort((left, right) => left.localeCompare(right)));
        }
        if (mediaResults) setMedia(mediaResults);
      }).catch((cause: unknown) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : t("apiOffline"));
      }).finally(() => {
        if (cancelled) return;
        setLoading((state) => ({
          ...state,
          ...(loadCatalog ? { catalog: false } : {}),
          ...(loadMedia ? { media: false } : {}),
        }));
      });
    }, 200);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [tab, query, catalogCategoryFilter, catalogTypeFilter, t]);

  useEffect(() => {
    if (tab !== "catalog") return;
    let cancelled = false;
    void api.get<string[]>("/books/categories").then((categories) => {
      if (!cancelled) setBookCategories(categories);
    }).catch((cause: unknown) => {
      if (!cancelled) setError(cause instanceof Error ? cause.message : t("apiOffline"));
    });
    return () => { cancelled = true; };
  }, [tab, t]);

  useEffect(() => {
    let cancelled = false;
    const loadPortalData = async () => {
      const loaders: Promise<void>[] = [];
      if (tab === "dashboard" || tab === "loans") {
        setLoading((state) => ({ ...state, loans: true }));
        loaders.push(api.get<Row[]>("/portal/loans").then((result) => { if (!cancelled) setLoans(result); })
          .catch((cause: unknown) => { if (!cancelled) setError(cause instanceof Error ? cause.message : t("apiOffline")); })
          .finally(() => { if (!cancelled) setLoading((state) => ({ ...state, loans: false })); }));
      }
      if (tab === "catalog" || tab === "reservations") {
        setLoading((state) => ({ ...state, reservations: true }));
        loaders.push(api.get<PortalReservation[]>("/portal/reservations").then((result) => { if (!cancelled) setReservations(result); })
          .catch((cause: unknown) => { if (!cancelled) setError(cause instanceof Error ? cause.message : t("apiOffline")); })
          .finally(() => { if (!cancelled) setLoading((state) => ({ ...state, reservations: false })); }));
      }
      await Promise.all(loaders);
    };
    void loadPortalData();
    return () => { cancelled = true; };
  }, [tab, t]);

  useEffect(() => {
    if (tab !== "notifications") return;
    let cancelled = false;
    const refreshNotifications = async () => {
      try {
        const [loanResults, bookResults, examSheetResults, mediaResults, videoNotifications] = await Promise.all([
          api.get<Row[]>("/portal/loans"), api.get<Row[]>("/books"), api.get<Row[]>("/exam-sheets"), api.get<Row[]>("/media"),
          user.patronType === "TEACHER" ? api.get<ActivityAudit[]>("/portal/video-reservation-notifications") : Promise.resolve([]),
        ]);
        if (cancelled) return;
        setLoans(loanResults);
        setBooks(bookResults);
        setExamSheets(examSheetResults);
        setMedia(mediaResults);
        setVideoReservationNotifications(videoNotifications);
      } catch (cause) {
        if (!cancelled) setError(cause instanceof Error ? cause.message : t("apiOffline"));
      }
    };
    void refreshNotifications();
    const interval = window.setInterval(() => { void refreshNotifications(); }, 60_000);
    return () => { cancelled = true; window.clearInterval(interval); };
  }, [tab, t, user.patronType]);

  useEffect(() => () => { if (preview?.type !== "PDF" && preview?.url.startsWith("blob:")) URL.revokeObjectURL(preview.url); }, [preview]);

  const activeLoans = loans.filter((loan) => loan.status !== "RETURNED");
  const loanHistory = loans.filter((loan) => loan.status === "RETURNED");
  const activeReservations = reservations.filter((item) => item.status === "REQUESTED" || item.status === "RESERVED");
  const currentFine = activeLoans.reduce((sum, loan) => sum + toFiniteNumber(loan.fineRemaining), 0);
  const catalogItems: Array<Row & { catalogType: "BOOK" | "EXAM_SHEET" }> = [
    ...books.map((book): Row & { catalogType: "BOOK" } => ({ ...book, catalogType: "BOOK" })),
    ...examSheets.map((examSheet): Row & { catalogType: "EXAM_SHEET" } => ({ ...examSheet, catalogType: "EXAM_SHEET" })),
  ].sort((left, right) => toText(left.title).localeCompare(toText(right.title)));
  const filteredCatalogItems = catalogTypeFilter === "ALL"
    ? catalogItems
    : catalogItems.filter((item) => item.catalogType === catalogTypeFilter);
  const categoryFilteredCatalogItems = catalogCategoryFilter === "ALL"
    ? filteredCatalogItems
    : filteredCatalogItems.filter((item) => item.catalogType === (catalogTypeFilter === "EXAM_SHEET" ? "EXAM_SHEET" : "BOOK") &&
      toText(item.category).trim() === catalogCategoryFilter);
  const catalogCategoryOptions = catalogTypeFilter === "EXAM_SHEET" ? examSheetCategories : bookCategories;
  const catalogPageCount = Math.max(1, Math.ceil(categoryFilteredCatalogItems.length / catalogPageSize));
  const currentCatalogPage = Math.min(catalogPage, catalogPageCount);
  const pageCatalogItems = categoryFilteredCatalogItems.slice((currentCatalogPage - 1) * catalogPageSize, currentCatalogPage * catalogPageSize);
  const allDigitalMediaItems: Row[] = [
    ...books.flatMap((book): Row[] => {
      const fileUrl = normalizeDirectPdfUrl(book.filePath, book.url, book.secure_url);
      return fileUrl ? [{ ...book, filePath: fileUrl, url: fileUrl, mediaType: "PDF", category: toText(book.category) || t("book"), key: `book:${book.id}` }] : [];
    }),
    ...examSheets.flatMap((sheet): Row[] => {
      const fileUrl = normalizeDirectPdfUrl(sheet.filePath, sheet.url, sheet.secure_url);
      return fileUrl ? [{ ...sheet, filePath: fileUrl, url: fileUrl, mediaType: "PDF", author: sheet.subject, category: t("examSheet"), key: `exam-sheet:${sheet.id}` }] : [];
    }),
    ...media.map((item): Row => ({ ...item, key: `media:${item.id}` })),
  ].sort((left, right) => toText(left.title).localeCompare(toText(right.title)));
  const digitalMediaItems = mediaTypeFilter === "ALL"
    ? allDigitalMediaItems
    : allDigitalMediaItems.filter((item) => portalMediaType(item) === mediaTypeFilter);
  const filteredDigitalMediaItems = digitalMediaItems.filter((item) => {
    const type = portalMediaType(item);
    if (type === "PDF" && mediaTypeFilter === "PDF") return pdfCategoryFilter === "ALL" || normalizedPdfCategory(item) === pdfCategoryFilter;
    if (type === "VIDEO" && mediaTypeFilter === "VIDEO") return videoGradeFilter === "ALL" || toText(item.category) === videoGradeFilter;
    return true;
  });
  const overdueLoans = new Map<string, Row[]>();
  for (const loan of activeLoans.filter((item) => item.status === "OVERDUE")) {
    const loanId = toText(loan.loanId) || loan.id;
    overdueLoans.set(loanId, [...(overdueLoans.get(loanId) || []), loan]);
  }
  const overdueNotifications = [...overdueLoans.entries()].map(([loanId, items]) => ({
    id: `overdue-${loanId}`,
    title: `${t("overdue")} · ${t(user.patronType === "TEACHER" ? "teacherBorrowing" : "borrowBooks")}`,
    description: `${items.map((item) => toText(item.title)).join(", ")} · ${t("dueDate")}: ${formatEthiopianDate(toText(items[0].dueDate), i18n.language)}`,
    kind: "alert",
  }));
  const portalNotifications = [
    ...videoReservationNotifications.map((record) => {
      let details: Record<string, unknown> = {};
      try {
        details = JSON.parse(record.details || "{}") as Record<string, unknown>;
      } catch {
        details = {};
      }
      const status = typeof details.status === "string" ? details.status : "";
      const validStatus = ["PENDING", "APPROVED", "REJECTED", "COMPLETED", "CANCELLED"].includes(status);
      const description = [
        typeof details.videoTitle === "string" ? details.videoTitle : "",
        typeof details.grade === "number" ? `${t("grade")}: ${details.grade}` : "",
        typeof details.ethiopianDate === "string" ? `${t("ethiopianDateLabel")}: ${details.ethiopianDate}` : "",
        typeof details.period === "number" ? `${t("videoPeriod")}: ${details.period}` : "",
        typeof details.rejectionReason === "string" ? details.rejectionReason : "",
      ].filter(Boolean).join(" · ");
      return {
        id: `video-reservation-${record.id}`,
        title: `${t("videoReservations")} · ${validStatus ? t(`videoStatus${status}`) : t("notificationActivity")}`,
        description,
        kind: status === "REJECTED" ? "alert" : "resource",
      };
    }),
    ...overdueNotifications,
    ...activeLoans.filter((loan) => loan.status !== "OVERDUE").flatMap((loan) => {
      const dueDate = new Date(toText(loan.dueDate));
      const daysUntilDue = Math.ceil((dueDate.getTime() - new Date().setHours(0, 0, 0, 0)) / 86_400_000);
      if (Number.isFinite(daysUntilDue) && daysUntilDue >= 0 && daysUntilDue <= 7) return [{ id: `due-${loan.id}`, title: t("dueSoon"), description: `${toText(loan.title)} · ${t("dueDate")}: ${formatEthiopianDate(toText(loan.dueDate), i18n.language)}`, kind: "loan" }];
      return [];
    }),
    ...allDigitalMediaItems.filter((item) => {
      const createdAt = new Date(toText(item.createdAt)).getTime();
      return Number.isFinite(createdAt) && Date.now() - createdAt <= 14 * 86_400_000;
    }).map((item) => ({ id: `resource-${item.key || item.id}`, title: t("newResource"), description: toText(item.title), kind: "resource" })),
  ];
  const unreadPortalNotifications = portalNotifications.filter((notification) => !readNotificationIds.has(notification.id));
  const visiblePortalNotifications = portalNotifications.filter((notification) => !clearedPortalNotificationIds.has(notification.id));
  const notificationPageCount = Math.max(1, Math.ceil(visiblePortalNotifications.length / notificationPageSize));
  const currentNotificationPage = Math.min(notificationPage, notificationPageCount);
  const pagePortalNotifications = visiblePortalNotifications.slice((currentNotificationPage - 1) * notificationPageSize, currentNotificationPage * notificationPageSize);
  const reservationPageCount = Math.max(1, Math.ceil(reservations.length / reservationPageSize));
  const currentReservationPage = Math.min(reservationPage, reservationPageCount);
  const pageReservations = reservations.slice((currentReservationPage - 1) * reservationPageSize, currentReservationPage * reservationPageSize);

  useEffect(() => {
    setCatalogPage(1);
  }, [query, catalogTypeFilter, catalogCategoryFilter]);
  useEffect(() => setReservationPage(1), [reservations]);

  function markPortalNotificationsRead() {
    if (!unreadPortalNotifications.length) return;
    const nextReadIds = new Set(readNotificationIds);
    unreadPortalNotifications.forEach((notification) => nextReadIds.add(notification.id));
    setReadNotificationIds(nextReadIds);
    try {
      localStorage.setItem(notificationReadStorageKey, JSON.stringify([...nextReadIds]));
    } catch (cause) {
      console.warn("Unable to save notification read state.", cause);
      setError(t("notificationReadSaveFailed"));
    }
  }

  function dismissPortalNotifications(ids: string[]) {
    const nextClearedIds = new Set([...clearedPortalNotificationIds, ...ids]);
    const nextReadIds = new Set([...readNotificationIds, ...ids]);
    setClearedPortalNotificationIds(nextClearedIds);
    setReadNotificationIds(nextReadIds);
    try {
      localStorage.setItem(notificationClearStorageKey, JSON.stringify([...nextClearedIds]));
      localStorage.setItem(notificationReadStorageKey, JSON.stringify([...nextReadIds]));
    } catch (cause) {
      console.warn("Unable to save notification clear state.", cause);
      setError(t("notificationClearSaveFailed"));
    }
  }

  function clearPortalNotifications() {
    if (!window.confirm(t("confirmClearNotifications"))) return;
    dismissPortalNotifications(visiblePortalNotifications.map((item) => item.id));
  }

  function openNotifications() {
    markPortalNotificationsRead();
    navigatePortalTab("notifications");
  }

  useEffect(() => {
    const syncTab = () => setTab(portalTabFromLocation(user.patronType === "TEACHER"));
    window.addEventListener("popstate", syncTab);
    return () => window.removeEventListener("popstate", syncTab);
  }, []);

  useEffect(() => {
    if (tab === "notifications") markPortalNotificationsRead();
  }, [tab, loans, books, examSheets, media, readNotificationIds]);

  async function requestReservation(itemType: "BOOK" | "EXAM_SHEET", itemId: string) {
    setBusyReservation(itemId);
    setError("");
    setSuccess("");
    try {
      await api.post("/portal/reservations", itemType === "BOOK" ? { bookId: itemId } : { examSheetId: itemId });
      setReservations(await api.get<PortalReservation[]>("/portal/reservations"));
      setSuccess(t("reservationRequested"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("reservationFailed"));
    } finally {
      setBusyReservation("");
    }
  }

  async function cancelReservation(id: string) {
    setBusyReservation(id);
    setError("");
    try {
      await api.post(`/portal/reservations/${id}/cancel`, {});
      setReservations(await api.get<PortalReservation[]>("/portal/reservations"));
      setSuccess(t("reservationCancelled"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("reservationFailed"));
    } finally {
      setBusyReservation("");
    }
  }

  async function changePortalPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPasswordError("");
    setSuccess("");
    if (passwordDraft.newPassword.length < 6) {
      setPasswordError(t("passwordMinimumLength"));
      return;
    }
    if (passwordDraft.newPassword !== passwordDraft.confirmPassword) {
      setPasswordError(t("passwordMismatch"));
      return;
    }
    setPasswordBusy(true);
    try {
      await api.post("/portal/change-password", {
        currentPassword: passwordDraft.currentPassword,
        newPassword: passwordDraft.newPassword,
      });
      setPasswordModalOpen(false);
      setPasswordDraft({ currentPassword: "", newPassword: "", confirmPassword: "" });
      setPasswordVisibility({ current: false, next: false, confirm: false });
      setSuccess(t("passwordChanged"));
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "";
      setPasswordError(message === "Current password is incorrect." ? t("currentPasswordIncorrect")
        : message === "The new password must differ from the current password." ? t("passwordSame")
          : message || t("passwordChangeFailed"));
    } finally {
      setPasswordBusy(false);
    }
  }

  function closePasswordModal() {
    if (passwordBusy) return;
    setPasswordModalOpen(false);
    setPasswordDraft({ currentPassword: "", newPassword: "", confirmPassword: "" });
    setPasswordVisibility({ current: false, next: false, confirm: false });
    setPasswordError("");
  }

  function closePreview() {
    if (preview?.type !== "PDF" && preview?.url.startsWith("blob:")) URL.revokeObjectURL(preview.url);
    setPreview(null);
  }

  async function openMedia(item: Row) {
    setError("");
    closePreview();
    try {
      const storedUrl = secureFileUrl(item.filePath) || secureFileUrl(item.url);
      const filePath = toText(item.filePath || item.url);
      const youtubeLink = youtubeMediaLink(filePath);
      if (youtubeLink) {
        const url = youtubeLink.playlistId
          ? `https://www.youtube.com/embed/videoseries?list=${encodeURIComponent(youtubeLink.playlistId)}`
          : `https://www.youtube-nocookie.com/embed/${youtubeLink.videoId}`;
        setPreview({ title: toText(item.title), type: "VIDEO", url, youtubeUrl: filePath });
        return;
      }
      const mimeType = toText(item.mimeType).toLowerCase();
      const isPdf = item.catalogType === "BOOK" || item.catalogType === "EXAM_SHEET" ||
        toText(item.mediaType).toUpperCase() === "PDF" || mimeType === "application/pdf" || /\.pdf(?:$|[?#])/i.test(filePath);
      if (isPdf) {
        const pdfUrl = normalizeDirectPdfUrl(item.filePath, item.url, item.secure_url);
        if (!pdfUrl) throw new Error(t("directPdfUnavailable"));
        setPreview({ title: toText(item.title), type: "PDF", url: pdfUrl });
        return;
      }
      const type = mimeType.startsWith("image/") ? "IMAGE"
        : toText(item.mediaType).toUpperCase() === "AUDIO" || mimeType.startsWith("audio/") ? "AUDIO" : "FILE";
      const url = storedUrl || URL.createObjectURL(await download(`/media/${item.id}/file`));
      setPreview({ title: toText(item.title), type, url });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("mediaUnavailable"));
    }
  }

  const portalNavigation = [
    { id: "dashboard", label: t("dashboard"), icon: LayoutDashboard },
    { id: "catalog", label: t("catalogPortal"), icon: BookOpen },
    { id: "digitalMedia", label: t("digitalMedia"), icon: FileText },
    { id: "loans", label: t("myLoans"), icon: ArrowUpFromLine },
    { id: "reservations", label: t("myReservations"), icon: BookMarked },
    ...(user.patronType === "TEACHER" ? [{ id: "videoReservations" as const, label: t("videoReservations"), icon: CalendarDays }] : []),
    { id: "notifications", label: t("notifications"), icon: Bell },
  ] as const;
  const userInitials = user.name.trim().split(/\s+/).slice(0, 2).map((part) => part[0] || "").join("").toUpperCase();
  const portalRole = user.patronType === "TEACHER" ? "teacherRole" : "studentRole";
  const portalPageTitles: Partial<Record<PortalTab, string>> = {
    catalog: "catalogPortal", digitalMedia: "digitalMedia", loans: "myLoans", reservations: "myReservations",
  };
  const portalPageTitle = portalPageTitles[tab];
  const languageOptions = [
    { code: "en", label: t("english") },
    { code: "am", label: t("amharic") },
    { code: "om", label: t("afaanOromo") },
  ] as const;

  return <div className="portal-shell">
    {menuOpen && <button type="button" className="portal-sidebar-scrim" aria-label={t("closeMenu")} onClick={() => setMenuOpen(false)} />}
    <aside className={`portal-sidebar ${menuOpen ? "open" : ""} ${sidebarCollapsed ? "collapsed" : ""}`}>
      <div className="portal-sidebar-brand-row">
        <Brand libraryName={libraryName} logoUrl={logoUrl} />
        <button type="button" className="sidebar-collapse-toggle" aria-label={t(sidebarCollapsed ? "expandSidebar" : "collapseSidebar")}
          title={t(sidebarCollapsed ? "expandSidebar" : "collapseSidebar")}
          onClick={() => {
            const next = !sidebarCollapsed;
            localStorage.setItem("library-sidebar-collapsed", String(next));
            setSidebarCollapsed(next);
          }}>
          {sidebarCollapsed ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}
        </button>
      </div>
      <div className="nav-caption">{t("overview")}</div>
      <nav className="portal-nav-list" aria-label={t("overview")}>
        {portalNavigation.map(({ id, label, icon: Icon }) => <button key={id} type="button" className={`portal-nav-item ${tab === id ? "active" : ""}`}
          aria-current={tab === id ? "page" : undefined} aria-label={label} title={label} onClick={() => {
            if (id === "notifications") openNotifications();
            else navigatePortalTab(id);
          }}>
          <Icon size={16} strokeWidth={1.8} /><span>{label}</span>
          {id === "reservations" && activeReservations.length > 0 && <span className="nav-count">{activeReservations.length}</span>}
          {id === "notifications" && unreadPortalNotifications.length > 0 && <span className="nav-count">{unreadPortalNotifications.length}</span>}
        </button>)}
      </nav>
      <div className="portal-sidebar-profile">
        <div className="portal-sidebar-avatar">{userInitials || "U"}</div>
        <div className="portal-sidebar-user"><strong>{user.name}</strong><span>{t(user.patronType === "TEACHER" ? "teacherRole" : "studentRole")}</span></div>
      </div>
    </aside>
    <div className="portal-main">
      <header className="topbar portal-topbar">
        <div className="portal-topbar-brand">
          <button type="button" className="portal-menu-toggle" aria-label={t(menuOpen ? "closeMenu" : "openMenu")} aria-expanded={menuOpen} onClick={() => setMenuOpen((open) => !open)}><Menu size={19} /></button>
          <Brand libraryName={libraryName} logoUrl={logoUrl} />
        </div>
        <div className="topbar-right">
          <button type="button" className={`icon-button portal-notification-button ${tab === "notifications" ? "active" : ""}`} aria-label={t("notifications")} title={t("notifications")} onClick={openNotifications}><Bell size={16} />{unreadPortalNotifications.length > 0 && <span className="notify-dot" />}</button>
          <InstallAppControl t={t} />
          <div className="portal-profile-menu" ref={profileMenuRef}>
            <button type="button" className="portal-profile-trigger" aria-haspopup="menu" aria-expanded={profileMenuOpen}
              aria-label={`${t("profile")}: ${user.name}`} onClick={() => setProfileMenuOpen((open) => !open)}>
              <span className="portal-profile-avatar">{userInitials || "U"}</span>
              <span className="portal-user hide-mobile">{user.name}</span>
              <ChevronDown size={13} className={profileMenuOpen ? "is-open" : ""} />
            </button>
            {profileMenuOpen && <div className="portal-profile-dropdown" role="menu" aria-label={t("profile")}>
              <div className="portal-profile-summary">
                <span className="portal-profile-avatar">{userInitials || "U"}</span>
                <span><strong>{user.name}</strong><small>{t(portalRole)}</small></span>
              </div>
              <div className="portal-profile-section">
                <span className="portal-profile-section-label">{t("settings")}</span>
                <button type="button" role="menuitem" className="portal-profile-item" onClick={() => {
                  setProfileMenuOpen(false);
                  setPasswordModalOpen(true);
                  setPasswordError("");
                  setError("");
                  setSuccess("");
                }}><KeyRound size={15} /><span>{t("changePassword")}</span></button>
                <div className="portal-profile-setting">
                  <span><Moon size={15} />{t("appearance")}</span>
                  <button type="button" role="menuitem" className="portal-setting-toggle" aria-label={t(darkMode ? "lightMode" : "darkMode")} onClick={onToggleTheme}>
                    {darkMode ? <Sun size={14} /> : <Moon size={14} />}<span>{t(darkMode ? "lightMode" : "darkMode")}</span>
                  </button>
                </div>
                <div className="portal-language-setting">
                  <span className="portal-profile-section-label"><Languages size={14} />{t("language")}</span>
                  <div className="portal-language-options" role="group" aria-label={t("language")}>
                    {languageOptions.map(({ code, label }) => <button key={code} type="button" aria-pressed={i18n.language === code}
                      className={i18n.language === code ? "active" : ""} onClick={() => { void i18n.changeLanguage(code); }}>
                      {label}
                    </button>)}
                  </div>
                </div>
              </div>
              <button type="button" role="menuitem" className="portal-profile-item portal-signout-item" onClick={onSignOut}>
                <LogOut size={15} /><span>{t("signOut")}</span>
              </button>
            </div>}
          </div>
        </div>
      </header>
      <main className="portal-content">
      {error && <div className="notice" role="alert">{error}<button className="row-action" style={{ float: "right" }} onClick={() => setError("")}><X size={13} /></button></div>}
      {success && <div className="notice notice-success" role="status">{success}<button className="row-action" style={{ float: "right" }} onClick={() => setSuccess("")}><X size={13} /></button></div>}
      <div key={tab} className="page-transition">
        {portalPageTitle && <div className="page-heading"><div>
          <div className="eyebrow">{t(user.patronType === "TEACHER" ? "teacherPortal" : "studentPortal")}</div>
          <h1 className="page-title">{t(portalPageTitle)}</h1>
        </div></div>}
        {tab === "dashboard" && <>
          <div className="page-heading"><div><div className="eyebrow">{t(user.patronType === "TEACHER" ? "teacherPortal" : "studentPortal")}</div><h1 className="page-title welcome-greeting-title">{t("welcomeMember")}, {user.name}</h1><p className="page-description">{t("portalDescription")}</p></div></div>
          <div className="portal-stats-grid">
            <section className="panel portal-stat"><div className="stat-label">{t("activeLoans")}</div><strong>{loading.loans ? "…" : activeLoans.length}</strong></section>
            <section className="panel portal-stat"><div className="stat-label">{t("overdueBooks")}</div><strong>{loading.loans ? "…" : activeLoans.filter((loan) => loan.status === "OVERDUE").length}</strong></section>
            <section className="panel portal-stat"><div className="stat-label">{t("fineBalance")}</div><strong>{loading.loans ? "…" : formatMoney(currentFine, t("ethiopianBirr"))}</strong></section>
            <section className="panel portal-stat"><div className="stat-label">{t("borrowingHistory")}</div><strong>{loading.loans ? "…" : loanHistory.length}</strong></section>
          </div>
          <PortalLoanTable loans={activeLoans} loading={loading.loans} emptyLabel={t("noActiveLoans")} t={t} language={i18n.language} />
          <PortalMediaSection media={media} loading={loading.media} onOpen={openMedia} t={t} />
        </>}
        {tab === "catalog" && <>
          <section className="panel portal-search-panel"><label className="table-search"><Search size={14} /><input aria-label={t("searchCatalog")} placeholder={t("searchCatalog")} value={query} onChange={(event) => setQuery(event.target.value)} /></label><select aria-label={t("filterCatalogType")} className="select-control" value={catalogTypeFilter} onChange={(event) => {
            const value = event.target.value;
            if (value === "ALL" || value === "BOOK" || value === "EXAM_SHEET") {
              setCatalogCategoryFilter("ALL");
              setCatalogTypeFilter(value);
            }
          }}><option value="ALL">{t("allItems")}</option><option value="BOOK">{t("booksOnly")}</option><option value="EXAM_SHEET">{t("examSheetsOnly")}</option></select><select aria-label={t("filterByCategory")} className="select-control" value={catalogCategoryFilter} onChange={(event) => setCatalogCategoryFilter(event.target.value)}>
            <option value="ALL">{t("allCategories")}</option>{catalogCategoryOptions.map((category) => <option key={category} value={category}>{category}</option>)}
          </select><span>{categoryFilteredCatalogItems.length} {t("catalogItems").toLowerCase()}</span><ViewModeToggle mode={portalViewMode} onChange={setPortalViewMode} t={t} /></section>
          {loading.catalog ? <div className="loading-state">{t("loading")}</div> : categoryFilteredCatalogItems.length ? <div className={`portal-book-grid ${portalViewMode === "list" ? "is-list" : ""}`}>{pageCatalogItems.map((item) => {
            const isBook = item.catalogType === "BOOK";
            const activeRequest = activeReservations.find((reservation) =>
              isBook ? reservation.bookId === item.id : reservation.examSheetId === item.id);
            const fileUrl = normalizeDirectPdfUrl(item.filePath, item.url, item.secure_url);
            return <article className="panel portal-book" key={`${item.catalogType}:${item.id}`}>
              <ResourceCover variant={isBook ? "book" : "exam"} title={toText(item.title)} imageUrl={resourceCoverImage(item)} />
              <div className="portal-book-id">{t("id")}: {toText(item.id)}</div>
              <div className="portal-book-category">{isBook ? toText(item.category) || t("books") : t("examSheet")}</div>
              <h2>{toText(item.title)}</h2>
              <div className="portal-book-author">{isBook ? toText(item.author) : toText(item.subject) ? `${t("subject")}: ${toText(item.subject)}` : ""}</div>
              {!isBook && (toText(item.grade) || toText(item.examYear)) && <div className="portal-shelf">{[toText(item.grade) && `${t("grade")}: ${toText(item.grade)}`, toText(item.examYear) && `${t("examYear")}: ${toText(item.examYear)}`].filter(Boolean).join(" · ")}</div>}
              {toText(item.description) && <p className="portal-book-description">{toText(item.description)}</p>}
              {isBook && toText(item.shelfLocation) && <div className="portal-shelf">{t("shelfLocation")}: {toText(item.shelfLocation)}</div>}
              <div className="portal-availability"><span className={`availability-dot ${Number(item.availableCopies) > 0 ? "in-stock" : ""}`} />{Number(item.availableCopies) > 0 ? `${toText(item.availableCopies)} ${t("availableCopiesLabel")}` : t("unavailable")}</div>
              {fileUrl && <button className="button" onClick={() => void openMedia({ ...item, mediaType: "PDF" })}><ExternalLink size={13} />{t("openFile")}</button>}
              <button className="button button-primary portal-request-button" disabled={Boolean(activeRequest) || busyReservation === item.id} onClick={() => void requestReservation(item.catalogType, item.id)}>
                {busyReservation === item.id ? t("loading") : activeRequest ? t("requestPending") : t("requestReservation")}
              </button>
            </article>;
          })}</div> : <div className="panel empty-state">{t("noCatalogItems")}</div>}
          {!loading.catalog && <PaginationControls total={categoryFilteredCatalogItems.length} page={currentCatalogPage} pageSize={catalogPageSize}
            onPageChange={setCatalogPage} onPageSizeChange={(size) => { setCatalogPageSize(size); setCatalogPage(1); }} t={t} />}
          <PortalMediaSection media={media} loading={loading.media} onOpen={openMedia} t={t} />
        </>}
        {tab === "digitalMedia" && <>
          {mediaTypeFilter === "ALL" ? <section className="portal-media-picker" aria-labelledby="portal-media-picker-title">
            <div className="portal-media-picker-heading"><div><h2 id="portal-media-picker-title">{t("chooseMediaType")}</h2><p>{t("digitalResourcesHelp")}</p></div></div>
            <div className="portal-media-type-grid">
            {([
              ["PDF", FileText, "pdfDocuments"],
              ["AUDIO", FileAudio, "audioFiles"],
              ["VIDEO", Play, "videos"],
            ] as const).map(([type, Icon, label]) => <button key={type} type="button" className="portal-media-type-card"
              onClick={() => { setMediaTypeFilter(type); setQuery(""); }}>
              <span className="portal-media-type-icon"><Icon size={21} /></span><span className="portal-media-type-copy"><strong>{t(label)}</strong><small>{allDigitalMediaItems.filter((item) => portalMediaType(item) === type).length} {t("resources")}</small></span><ChevronRight size={17} />
            </button>)}
            </div>
          </section> : <>
          <div className="portal-media-selected-toolbar">
            <button type="button" className="button" onClick={() => { setMediaTypeFilter("ALL"); setQuery(""); }}><ArrowLeft size={14} />{t("backToMediaTypes")}</button>
            <div className="media-category-tabs portal-media-category-tabs" role="tablist" aria-label={t("switchMediaType")}>
              {([
                ["PDF", FileText, "pdfDocuments"],
                ["AUDIO", FileAudio, "audioFiles"],
                ["VIDEO", Play, "videos"],
              ] as const).map(([type, Icon, label]) => <button key={type} type="button" role="tab" aria-selected={mediaTypeFilter === type}
                className={`media-category-tab ${mediaTypeFilter === type ? "active" : ""}`}
                onClick={() => { setMediaTypeFilter(type); setQuery(""); }}>
                <Icon size={17} /><span>{t(label)}</span>
              </button>)}
            </div>
          </div>
          <section className="panel portal-search-panel">
            <label className="table-search"><Search size={14} /><input aria-label={t("searchDigitalMedia")} placeholder={t("searchDigitalMedia")} value={query} onChange={(event) => setQuery(event.target.value)} /></label>
            <span>{loading.catalog || loading.media ? "…" : digitalMediaItems.length} {t("digitalMedia").toLowerCase()}</span>
            <ViewModeToggle mode={portalViewMode} onChange={setPortalViewMode} t={t} />
          </section>
          {mediaTypeFilter === "PDF" && <div className="resource-category-grid" role="group" aria-label={t("filterByCategory")}>
            {["ALL", ...pdfCategoryBoxes].map((category) => <button key={category} type="button" className={`resource-category-box ${pdfCategoryFilter === category ? "active" : ""}`} aria-pressed={pdfCategoryFilter === category} onClick={() => setPdfCategoryFilter(category)}>{category === "ALL" ? t("allCategories") : t(category === "Textbooks" ? "categoryTextbooks" : category === "Course Materials" ? "courseMaterials" : category === "Exam Sheets" ? "examSheets" : category === "Fiction" ? "categoryFiction" : "categoryOthers")}</button>)}
          </div>}
          {mediaTypeFilter === "VIDEO" && <div className="resource-category-grid video-grade-grid" role="group" aria-label={t("filterVideosByGrade")}>
            {["ALL", ...videoGradeCategories].map((grade) => <button key={grade} type="button" className={`resource-category-box ${videoGradeFilter === grade ? "active" : ""}`} aria-pressed={videoGradeFilter === grade} onClick={() => setVideoGradeFilter(grade)}>{grade === "ALL" ? t("allGrades") : grade}</button>)}
          </div>}
          <PortalMediaSection media={filteredDigitalMediaItems} loading={loading.catalog || loading.media} onOpen={openMedia} t={t} viewMode={portalViewMode} />
          </>}
        </>}
        {tab === "notifications" && <section className="portal-notifications" aria-label={t("notifications")}>
          <div className="page-heading"><div><div className="eyebrow">{t(user.patronType === "TEACHER" ? "teacherPortal" : "studentPortal")}</div><h2 className="page-title">{t("notifications")}</h2><p className="page-description">{t("portalNotificationsDescription")}</p></div></div>
          <PushNotificationControl t={t} />
          <div className="page-heading portal-notification-actions"><span>{visiblePortalNotifications.length} {t("notifications").toLowerCase()}</span>
            <button type="button" className="button button-danger" disabled={!visiblePortalNotifications.length} onClick={clearPortalNotifications}><Trash2 size={13} />{t("clearNotifications")}</button>
          </div>
          {visiblePortalNotifications.length ? <div className="portal-notification-feed">{pagePortalNotifications.map((notification) => <article className={`portal-notification-card ${notification.kind}`} key={notification.id}>
            <span className="portal-notification-icon">{notification.kind === "alert" ? <CircleAlert size={17} /> : notification.kind === "loan" ? <Clock3 size={17} /> : <Activity size={17} />}</span>
            <div className="portal-notification-content"><h3>{notification.title}</h3><p>{notification.description}</p></div>
            <div className="portal-notification-card-actions">
              {(notification.kind === "alert" || notification.kind === "loan") && <button type="button" className="button" onClick={() => navigatePortalTab("loans")}>{t("view")}</button>}
              <button type="button" className="button button-danger portal-notification-delete" onClick={() => dismissPortalNotifications([notification.id])}><Trash2 size={13} />{t("delete")}</button>
            </div>
          </article>)}</div> : <div className="panel empty-state">{t("noNotifications")}</div>}
          <PaginationControls total={visiblePortalNotifications.length} page={currentNotificationPage} pageSize={notificationPageSize}
            onPageChange={setNotificationPage} onPageSizeChange={(size) => { setNotificationPageSize(size); setNotificationPage(1); }} t={t} />
        </section>}
        {tab === "loans" && <div className="portal-loans-stack">
          <PortalLoanTable loans={activeLoans} loading={loading.loans} emptyLabel={t("noActiveLoans")} t={t} language={i18n.language} />
          <PortalLoanTable loans={loanHistory} loading={loading.loans} emptyLabel={t("noLoanHistory")} history t={t} language={i18n.language} />
        </div>}
        {tab === "videoReservations" && user.patronType === "TEACHER" && <VideoReservationsPage isAdmin={false} user={user} />}
        {tab === "reservations" && <section className="panel">
          <div className="panel-head"><div><div className="panel-title">{t("myReservations")}</div><div className="panel-subtitle">{t("reservationHelp")}</div></div></div>
          {loading.reservations ? <div className="loading-state">{t("loading")}</div> : reservations.length ? <div className="table-wrap"><table className="data-table"><thead><tr><th>{t("id")}</th><th>{t("title")}</th><th>{t("author")}</th><th>{t("date")}</th><th>{t("status")}</th><th>{t("actions")}</th></tr></thead><tbody>
            {pageReservations.map((reservation) => {
              const item = reservation.book || reservation.examSheet;
              return <tr key={reservation.id}><td>{reservation.id}</td><td>{toText(item?.title)}</td><td>{toText(reservation.book?.author || reservation.examSheet?.subject)}</td><td>{formatEthiopianDate(toText(reservation.requestedAt), i18n.language)}</td><td><Status value={reservation.status} t={t} /></td><td>{activeReservations.some((active) => active.id === reservation.id) && <button className="button" disabled={busyReservation === reservation.id} onClick={() => void cancelReservation(reservation.id)}>{t("cancelReservation")}</button>}</td></tr>;
            })}
          </tbody></table></div> : <div className="empty-state">{t("noReservations")}</div>}
          {!loading.reservations && <PaginationControls total={reservations.length} page={currentReservationPage} pageSize={reservationPageSize}
            onPageChange={setReservationPage} onPageSizeChange={(size) => { setReservationPageSize(size); setReservationPage(1); }} t={t} />}
        </section>}
      </div>
      {t("footerNotice") && <footer className="app-footer">{t("footerNotice")}</footer>}
    </main>
    {preview && <MediaPreviewDialog preview={preview} onClose={closePreview} t={t} />}
    {passwordModalOpen && <div className="portal-password-backdrop" onMouseDown={(event) => {
      if (event.target === event.currentTarget) closePasswordModal();
    }}>
      <form className="modal portal-password-modal" role="dialog" aria-modal="true" aria-labelledby="portal-password-title" onSubmit={(event) => void changePortalPassword(event)}>
        <div className="panel-head portal-password-heading">
          <div><div className="modal-title" id="portal-password-title">{t("changePassword")}</div><div className="panel-subtitle">{t("changePasswordHelp")}</div></div>
          <button type="button" className="row-action" aria-label={t("cancel")} disabled={passwordBusy} onClick={closePasswordModal}><X size={15} /></button>
        </div>
        <div className="portal-password-fields">
          {([
            ["currentPassword", "current", "current-password"],
            ["newPassword", "next", "new-password"],
            ["confirmPassword", "confirm", "new-password"],
          ] as const).map(([field, visibility, autocomplete]) => {
            const label = field === "currentPassword" ? t("currentPassword") : field === "newPassword" ? t("newPassword") : t("confirmPassword");
            return <label className="field" key={field}><span>{label}</span>
              <span className="portal-password-input">
                <input autoFocus={field === "currentPassword"} required minLength={field === "currentPassword" ? undefined : 6}
                  type={passwordVisibility[visibility] ? "text" : "password"} autoComplete={autocomplete}
                  value={passwordDraft[field]} onChange={(event) => setPasswordDraft((draft) => ({ ...draft, [field]: event.target.value }))} />
                <button type="button" className="portal-password-visibility" aria-label={passwordVisibility[visibility] ? t("hidePassword") : t("showPassword")}
                  onClick={() => setPasswordVisibility((state) => ({ ...state, [visibility]: !state[visibility] }))}>
                  {passwordVisibility[visibility] ? <EyeOff size={15} /> : <Eye size={15} />}
                </button>
              </span>
            </label>;
          })}
        </div>
        {passwordError && <div className="notice portal-password-error" role="alert">{passwordError}</div>}
        <div className="portal-password-actions">
          <button type="button" className="button" disabled={passwordBusy} onClick={closePasswordModal}>{t("cancel")}</button>
          <button type="submit" className="button button-primary" disabled={passwordBusy}><Check size={14} />{passwordBusy ? t("saving") : t("savePassword")}</button>
        </div>
      </form>
    </div>}
    </div>
  </div>;
}

function PortalLoanTable({ loans, loading, emptyLabel, history = false, t, language }: {
  loans: Row[]; loading: boolean; emptyLabel: string; history?: boolean; t: (key: string) => string; language: string;
}) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const pageCount = Math.max(1, Math.ceil(loans.length / pageSize));
  const currentPage = Math.min(page, pageCount);
  const pageLoans = loans.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  useEffect(() => setPage(1), [loans.length]);
  return <section className="panel portal-loan-panel">
    <div className="panel-head"><div><div className="panel-title">{t(history ? "borrowingHistory" : "activeLoans")}</div><div className="panel-subtitle">{t(history ? "pastTransactions" : "myBorrowedBooks")}</div></div></div>
    {loading ? <div className="loading-state">{t("loading")}</div> : loans.length ? <div className="table-wrap"><table className="data-table portal-loan-table"><thead><tr><th>{t("id")}</th><th>{t("title")}</th><th>{t("author")}</th><th>{t("issuedAt")}</th><th>{t("dueDate")}</th>{history && <th>{t("returned")}</th>}<th>{t("status")}</th><th>{t("fineBalance")}</th></tr></thead><tbody>
      {pageLoans.map((loan) => <tr key={loan.id}><td>{toText(loan.loanItemId || loan.id)}</td><td>{toText(loan.title)}</td><td>{toText(loan.author)}</td><td>{formatEthiopianDate(toText(loan.borrowDate), language)}</td><td>{formatEthiopianDate(toText(loan.dueDate), language)}</td>{history && <td>{formatEthiopianDate(toText(loan.returnedAt), language)}</td>}<td><Status value={toText(loan.status)} t={t} /></td><td>{formatMoney(loan.fineRemaining, t("ethiopianBirr"))}</td></tr>)}
    </tbody></table></div> : <div className="empty-state">{emptyLabel}</div>}
    {!loading && <PaginationControls total={loans.length} page={currentPage} pageSize={pageSize}
      onPageChange={setPage} onPageSizeChange={(size) => { setPageSize(size); setPage(1); }} t={t} />}
  </section>;
}

function ViewModeToggle({ mode, onChange, t }: {
  mode: ViewMode; onChange: (mode: ViewMode) => void; t: (key: string) => string;
}) {
  return <div className="view-mode-toggle" role="group" aria-label={t("viewMode")}>
    <button type="button" className={`button ${mode === "grid" ? "active" : ""}`} aria-pressed={mode === "grid"} title={t("gridView")} onClick={() => onChange("grid")}><LayoutGrid size={14} /><span>{t("gridView")}</span></button>
    <button type="button" className={`button ${mode === "list" ? "active" : ""}`} aria-pressed={mode === "list"} title={t("listView")} onClick={() => onChange("list")}><List size={14} /><span>{t("listView")}</span></button>
  </div>;
}

function PortalMediaSection({ media, loading, onOpen, t, viewMode = "list" }: {
  media: Row[]; loading: boolean; onOpen: (record: Row) => void; t: (key: string) => string; viewMode?: ViewMode;
}) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const pageCount = Math.max(1, Math.ceil(media.length / pageSize));
  const currentPage = Math.min(page, pageCount);
  const pageMedia = media.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  useEffect(() => setPage(1), [media.length]);
  return <section className="panel portal-media-panel">
    <div className="panel-head"><div><div className="panel-title">{t("digitalResources")}</div><div className="panel-subtitle">{t("digitalResourcesHelp")}</div></div></div>
    {loading ? <div className="loading-state">{t("loading")}</div> : media.length ? <div className={`portal-media-grid ${viewMode === "grid" ? "is-grid" : "is-list"}`}>{pageMedia.map((item) => {
      const videoId = youtubeVideoId(toText(item.filePath || item.url));
      const itemType = portalMediaType(item);
      return <article className={`portal-media-item ${videoId ? "has-video-thumbnail" : ""}`} key={toText(item.key) || item.id}
        role={videoId ? "button" : undefined} tabIndex={videoId ? 0 : undefined}
        aria-label={videoId ? `${t("playVideo")}: ${toText(item.title)}` : undefined}
        onClick={videoId ? () => void onOpen(item) : undefined}
        onKeyDown={videoId ? (event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            void onOpen(item);
          }
        } : undefined}>
        {videoId && <div className="portal-media-video" aria-hidden="true">
          <img src={`https://img.youtube.com/vi/${videoId}/hqdefault.jpg`} alt="" loading="lazy" />
          <span><Play size={22} fill="currentColor" /></span>
        </div>}
        {!videoId && (itemType === "PDF" ? <ResourceCover
          variant={toText(item.key).startsWith("book:") ? "book" : toText(item.key).startsWith("exam-sheet:") ? "exam" : "document"}
          title={toText(item.title)} imageUrl={resourceCoverImage(item)} className="portal-media-cover" />
          : <div className="portal-media-icon">{itemType === "VIDEO" ? <Play size={17} /> : <FileAudio size={17} />}</div>)}
        <div className="portal-media-info"><small>{t("id")}: {toText(item.id)}</small><strong>{toText(item.title)}</strong><small>{toText(item.author) || toText(item.mediaType)}</small><span className="media-category-badge">{toText(item.category) || "Other"}</span></div>
        {videoId ? <span className="button">{t("previewMedia")}</span> : <button className="button" onClick={() => void onOpen(item)}>{itemType === "PDF" ? t("openFile") : t("previewMedia")}</button>}
      </article>;
    })}</div> : <div className="empty-state">{t("noDigitalResources")}</div>}
    {!loading && <PaginationControls total={media.length} page={currentPage} pageSize={pageSize}
      onPageChange={setPage} onPageSizeChange={(size) => { setPageSize(size); setPage(1); }} t={t} />}
  </section>;
}

function Dashboard({ stats, loading, libraryName, t, onNavigate }: { stats: Stats | null; loading: boolean; libraryName: string; t: (key: string) => string; onNavigate: (page: Page) => void }) {
  const currentHour = new Date().getHours();
  const greeting = currentHour < 12
    ? t("goodMorning")
    : currentHour < 18
      ? t("goodAfternoon")
      : t("goodEvening");
  const rawChartData = stats?.borrowingTrends?.length ? stats.borrowingTrends : monthNames.map((month) => ({ month, borrowed: 0, returned: 0 }));
  const chartData = localizeMonths(rawChartData);
  const categories = stats?.categories || [];
  const bookCategories = stats?.bookCategories || [];
  const cards = [
    { label: t("totalBooks"), value: stats?.totalBooks ?? "—", icon: BookOpen, tint: "#e9f2ed", color: "#52876f" },
    { label: t("totalExamSheets"), value: stats?.totalExamSheets ?? "—", icon: FileText, tint: "#edf0f8", color: "#7184ae" },
    { label: t("borrowed"), value: stats?.borrowedBooks ?? "—", icon: ArrowUpFromLine, tint: "#f8f0e7", color: "#b5824f" },
    { label: t("activeStudents"), value: stats?.activeStudents ?? "—", icon: Users, tint: "#edf0f8", color: "#7184ae" },
    { label: t("overdue"), value: stats?.overdueBooks ?? "—", icon: Clock3, tint: "#f9ebea", color: "#bb625b" },
  ];
  return <>
    <div className="page-heading"><div><div className="eyebrow">{libraryName} · {t("overview")}</div><h1 className="page-title welcome-greeting-title">{greeting}, {libraryName}</h1><p className="page-description">{t("welcomeSub")}</p></div>
      <div className="heading-actions"><button className="button" onClick={() => onNavigate("reports")}><CalendarDays size={13} /> {t("thisMonth")} <ChevronDown size={12} /></button><button className="button button-primary" onClick={() => onNavigate("circulation")}><Plus size={14} /> {t("issueBooks")}</button></div>
    </div>
    <div className="stats-grid">{cards.map(({ label, value, icon: Icon, tint, color }) => <div className="stat-card" key={label}>
      <div className="stat-top"><span className="stat-label">{label}</span><div className="stat-icon" style={{ background: tint, color }}><Icon size={15} /></div></div>
      <div className="stat-value">{loading ? "…" : value}</div><div className="stat-foot">{t("liveData")}</div>
    </div>)}</div>
    <div className="chart-grid">
      <section className="panel">
        <div className="panel-head"><div><div className="panel-title">{t("borrowingActivity")}</div><div className="panel-subtitle">{t("chartsNote")}</div></div>
          <div className="chart-key"><span className="key-item"><i className="key-dot" /> {t("borrowed")}</span><span className="key-item"><i className="key-dot soft" /> {t("returned")}</span></div></div>
        <div className="panel-content" style={{ height: 205 }}><ResponsiveContainer width="100%" height="100%"><AreaChart data={chartData} margin={{ top: 10, right: 6, left: -23, bottom: 0 }}>
          <defs><linearGradient id="greenFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#61957c" stopOpacity={0.18} /><stop offset="95%" stopColor="#61957c" stopOpacity={0} /></linearGradient></defs>
          <CartesianGrid stroke="#f0f2f1" vertical={false} /><XAxis dataKey="month" tickLine={false} axisLine={false} tick={{ fill: "#a4abad", fontSize: 9 }} />
          <YAxis tickLine={false} axisLine={false} tick={{ fill: "#a4abad", fontSize: 9 }} /><Tooltip contentStyle={{ border: "1px solid #edf0ee", borderRadius: 7, fontSize: 10 }} />
          <Area type="monotone" dataKey="borrowed" stroke="#518970" strokeWidth={2} fill="url(#greenFill)" /><Area type="monotone" dataKey="returned" stroke="#bad0c1" strokeWidth={1.5} fill="transparent" />
        </AreaChart></ResponsiveContainer></div>
      </section>
      <section className="panel">      <div className="panel-head"><div><div className="panel-title">{t("popularCategories")}</div><div className="panel-subtitle">{t("borrowedByCategory")}</div></div><button className="row-action" aria-label={t("actions")}><MoreHorizontal size={16} /></button></div>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: 112 }}>
          {categories.length ? <ResponsiveContainer width="100%" height="100%"><PieChart><Pie data={categories} dataKey="value" nameKey="name" innerRadius={31} outerRadius={47} paddingAngle={3} stroke="none">{categories.map((_, index) => <Cell key={index} fill={colors[index % colors.length]} />)}</Pie><Tooltip /></PieChart></ResponsiveContainer> : <div className="empty-state" style={{ padding: 10 }}>{t("noCategoryActivity")}</div>}
        </div>
        <div className="category-list">{categories.slice(0, 4).map((category, index) => <div className="category-row" key={category.name}><span className="category-name">{category.name}</span><div className="category-track"><div className="category-fill" style={{ width: `${Math.min(100, category.value)}%`, background: colors[index % colors.length] }} /></div><span className="category-value">{category.value}%</span></div>)}</div>
      </section>
    </div>
    <section className="panel book-category-panel">
      <div className="panel-head"><div><div className="panel-title">{t("bookCategorySummary")}</div><div className="panel-subtitle">{t("bookCategorySummaryHelp")}</div></div></div>
      {loading ? <div className="loading-state">{t("loading")}</div> : bookCategories.length ? <div className="book-category-summary">
        {bookCategories.map(({ name, count }) => <div className="book-category-count" key={name}>
          <span>{name}</span><strong>{count}</strong>
        </div>)}
      </div> : <div className="empty-state">{t("noBookCategories")}</div>}
    </section>
    <section className="panel activity-panel">    <div className="panel-head"><div><div className="panel-title">{t("recentActivity")}</div><div className="panel-subtitle">{t("latestCheckouts")}</div></div><button className="button" onClick={() => onNavigate("circulation")}>{t("viewAll")} <ArrowDownToLine size={12} /></button></div>
      <div className="table-wrap"><table className="activity-table"><thead><tr><th>{t("id")}</th><th>{t("bookCatalog")}</th><th>{t("borrower")}</th><th>{t("dueDate")}</th><th>{t("status")}</th></tr></thead><tbody>
        {stats?.recentLoans?.slice(0, 4).map((loan) => <tr key={loan.id}><td>{toText(loan.loanItemId || loan.id)}</td><td><div className="book-info"><div className="book-cover">{toText(loan.title).slice(0, 1)}</div><div><div className="book-title">{toText(loan.title)}</div><div className="book-meta">{toText(loan.author)}</div></div></div></td><td>{toText(loan.borrowerName)}</td><td>{toText(loan.dueDate).slice(0, 10)}</td><td><Status value={toText(loan.status)} t={t} /></td></tr>)}
        {!stats?.recentLoans?.length && !loading && <tr><td colSpan={5}><div className="empty-state">{t("noRecords")}</div></td></tr>}
      </tbody></table></div>
    </section>
  </>;
}

function Status({ value, t }: { value: string; t: (key: string) => string }) {
  const key = value.toLowerCase().replaceAll("_", "-");
  const display = value === "AVAILABLE" ? t("available") : value === "BORROWED" ? t("borrowedStatus") : value === "OVERDUE" ? t("overdue") : value === "RETURNED" ? t("returned") : value === "CHECKED_OUT" ? t("checkedOut")
    : value === "REQUESTED" ? t("reservationPending") : value === "RESERVED" ? t("reservationApproved") : value === "FULFILLED" ? t("reservationIssued") : value === "CANCELLED" ? t("reservationCancelledStatus") : value.replaceAll("_", " ").toLowerCase();
  const localized = value === "GOOD" ? t("good") : value === "NEW" ? t("newAsset") : value === "NEEDS_REPAIR" ? t("repair") : value === "WRITTEN_OFF" ? t("writtenOff") : value === "PDF" ? "PDF" : value === "AUDIO" ? t("audio") : display;
  return <span className={`status-pill status-${key}`}>{localized}</span>;
}

function ReservationsPage({ records, loading, query, setQuery, busy, libraryName, t, onUpdate, onDelete, onClearHistory }: {
  records: StaffReservation[]; loading: boolean; query: string; setQuery: (value: string) => void; busy: boolean;
  libraryName: string; t: (key: string) => string; onUpdate: (reservation: Row, status: "RESERVED" | "FULFILLED" | "CANCELLED") => void;
  onDelete: (reservation: Row) => void; onClearHistory: () => void;
}) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const search = query.trim().toLowerCase();
  const visible = records.filter((reservation) => !search ||
    `${toText(reservation.patron?.name)} ${toText(reservation.book?.title || reservation.examSheet?.title)} ${reservation.status}`.toLowerCase().includes(search));
  const pageCount = Math.max(1, Math.ceil(visible.length / pageSize));
  const currentPage = Math.min(page, pageCount);
  const pageReservations = visible.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  useEffect(() => setPage(1), [query]);
  return <>
    <div className="page-heading"><div><div className="eyebrow">{libraryName} · {t("adminSettings")}</div><h1 className="page-title">{t("reservationQueue")}</h1><p className="page-description">{t("reservationQueueHelp")}</p></div></div>
    <section className="panel">
      <div className="toolbar">      <div className="toolbar-group" style={{ flex: 1 }}><label className="table-search"><Search size={14} /><input aria-label={t("search")} placeholder={t("searchReservations")} value={query} onChange={(event) => { setPage(1); setQuery(event.target.value); }} /></label></div>
        <span className="reservation-count">{records.filter((item) => item.status === "REQUESTED" || item.status === "RESERVED").length} {t("activeReservations")}</span>
        <button className="button" disabled={busy} onClick={onClearHistory}><Trash2 size={13} />{t("clearHistory")}</button>
      </div>
      <div className="table-wrap"><table className="data-table reservation-table"><thead><tr><th>{t("id")}</th><th>{t("patron")}</th><th>{t("title")}</th><th>{t("requestDate")}</th><th>{t("status")}</th><th>{t("actions")}</th></tr></thead><tbody>
        {loading ? <tr><td colSpan={6}><div className="loading-state">{t("loading")}</div></td></tr> : visible.length ? pageReservations.map((reservation) => {
          const active = reservation.status === "REQUESTED" || reservation.status === "RESERVED";
          const item = reservation.book || reservation.examSheet;
          return <tr key={reservation.id}><td>{reservation.id}</td><td>{toText(reservation.patron?.name) || "—"}</td><td>{toText(item?.title) || "—"}</td><td>{new Date(toText(reservation.requestedAt)).toLocaleDateString()}</td><td><Status value={reservation.status} t={t} /></td>
            <td><div className="reservation-actions">
              {reservation.status === "REQUESTED" && <button className="button" disabled={busy} onClick={() => onUpdate(reservation, "RESERVED")}>{t("approveReservation")}</button>}
              {active && <button className="button button-primary" disabled={busy} onClick={() => onUpdate(reservation, "FULFILLED")}>{t("approveAndIssue")}</button>}
              {active && <button className="button button-danger" disabled={busy} onClick={() => onUpdate(reservation, "CANCELLED")}>{t("cancelReservation")}</button>}
              <button className="row-action" title={t("delete")} aria-label={t("delete")} disabled={busy} onClick={() => onDelete(reservation)}><Trash2 size={14} /></button>
            </div></td></tr>;
        }) : <tr><td colSpan={6}><div className="empty-state">{query.trim() ? t("noMatchingReservations") : t("noReservations")}</div></td></tr>}
      </tbody></table></div>
      <PaginationControls total={visible.length} page={currentPage} pageSize={pageSize}
        onPageChange={setPage} onPageSizeChange={(size) => { setPageSize(size); setPage(1); }} t={t} />
    </section>
  </>;
}

function IDCardsPage({ records, loading, query, setQuery, libraryName, logoUrl, t }: {
  records: Row[];
  loading: boolean;
  query: string;
  setQuery: (value: string) => void;
  libraryName: string;
  logoUrl: string;
  t: (key: string) => string;
}) {
  const [printTarget, setPrintTarget] = useState<string | "all" | "selected" | null>(null);
  const [memberTypeFilter, setMemberTypeFilter] = useState<"ALL" | IDCardPatron["type"]>("ALL");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const patrons = records.filter((record): record is Row & { type: IDCardPatron["type"] } =>
    record.type === "STUDENT" || record.type === "TEACHER");
  const visiblePatrons = patrons.filter((record) => memberTypeFilter === "ALL" || record.type === memberTypeFilter);
  const pageCount = Math.max(1, Math.ceil(visiblePatrons.length / pageSize));
  const currentPage = Math.min(page, pageCount);
  const pagePatrons = printTarget === "all" ? visiblePatrons
    : printTarget === "selected" ? visiblePatrons.filter((record) => selectedIds.includes(record.id))
      : visiblePatrons.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const allVisibleSelected = visiblePatrons.length > 0 && visiblePatrons.every((record) => selectedIds.includes(record.id));

  useEffect(() => setPage(1), [query, memberTypeFilter]);

  useEffect(() => {
    const availableIds = new Set(patrons.map((record) => record.id));
    setSelectedIds((current) => current.filter((id) => availableIds.has(id)));
  }, [records]);

  useEffect(() => {
    if (!printTarget) return;
    const finishPrinting = () => setPrintTarget(null);
    window.addEventListener("afterprint", finishPrinting);
    const frame = window.requestAnimationFrame(() => window.print());
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("afterprint", finishPrinting);
    };
  }, [printTarget]);

  return <div className="id-cards-print-root">
    <div className="page-heading id-cards-toolbar">
      <div>
        <div className="eyebrow">{libraryName} · {t("adminSettings")}</div>
        <h1 className="page-title">{t("idCards")}</h1>
        <p className="page-description">{t("idCardsDescription")}</p>
      </div>
      <div className="heading-actions">
        <label className="table-search"><Search size={14} /><input aria-label={t("search")} placeholder={t("search")} value={query} onChange={(event) => { setPage(1); setQuery(event.target.value); }} /></label>
        <select aria-label={t("filterByMemberType")} className="select-control" value={memberTypeFilter} onChange={(event) => {
          const value = event.target.value;
          if (value === "ALL" || value === "STUDENT" || value === "TEACHER") { setMemberTypeFilter(value); setPage(1); }
        }}>
          <option value="ALL">{t("all")}</option><option value="STUDENT">{t("studentsOnly")}</option><option value="TEACHER">{t("teachersOnly")}</option>
        </select>
        <button className="button button-primary mobile-icon-button" title={t("printAllIdCards")} aria-label={t("printAllIdCards")} disabled={loading || visiblePatrons.length === 0} onClick={() => setPrintTarget("all")}>
          <FileText size={13} /><span>{t("printAllIdCards")}</span>
        </button>
      </div>
    </div>
    <div className="id-card-selection-toolbar">
      <button type="button" className="button mobile-icon-button" title={t(allVisibleSelected ? "deselectAll" : "selectAll")} aria-label={t(allVisibleSelected ? "deselectAll" : "selectAll")} disabled={visiblePatrons.length === 0} onClick={() => {
        setSelectedIds((current) => allVisibleSelected
          ? []
          : [...new Set([...current, ...visiblePatrons.map((record) => record.id)])]);
      }}><Check size={13} /><span>{t(allVisibleSelected ? "deselectAll" : "selectAll")}</span></button>
      <button type="button" className="button button-primary mobile-icon-button" title={`${t("printSelectedIds")} (${selectedIds.length})`} aria-label={`${t("printSelectedIds")} (${selectedIds.length})`} disabled={selectedIds.length === 0} onClick={() => setPrintTarget("selected")}>
        <FileText size={13} /><span>{t("printSelectedIds")} ({selectedIds.length})</span>
      </button>
    </div>
    {loading ? <div className="panel loading-state">{t("loading")}</div> : patrons.length ? <>
      {visiblePatrons.length === 0 && <div className="panel empty-state">{t("noMatchingIdCards")}</div>}
      <div className="id-card-list">
      {pagePatrons.map((record) => {
        const patron: IDCardPatron = {
          name: toText(record.name),
          memberCode: toText(record.memberCode || record.id),
          type: record.type,
          email: toText(record.email),
          phone: toText(record.phone),
          gender: toText(record.gender),
          grade: toText(record.grade) || null,
          department: toText(record.department) || null,
        };
        const isTypeVisible = memberTypeFilter === "ALL" || record.type === memberTypeFilter;
        const isPrinting = printTarget === record.id ||
          (printTarget === "all" && isTypeVisible) ||
          (printTarget === "selected" && selectedIds.includes(record.id));
        return <article className="id-card-print-item" data-filtered={isTypeVisible ? "true" : "false"} data-printing={isPrinting ? "true" : undefined} key={record.id}>
          <IDCard patron={patron} institutionName={libraryName} logoUrl={logoUrl} t={t} />
          <div className="id-card-item-actions">
            <label className="id-card-select">
              <input type="checkbox" aria-label={`${t("selectIdCard")} ${patron.name}`} checked={selectedIds.includes(record.id)} onChange={() => {
                setSelectedIds((current) => current.includes(record.id)
                  ? current.filter((id) => id !== record.id)
                  : [...current, record.id]);
              }} />
              {t("selectIdCard")}
            </label>
            <button className="button" onClick={() => setPrintTarget(record.id)}><FileText size={13} />{t("printIdCard")}</button>
          </div>
        </article>;
      })}
      </div>
      {!printTarget && <PaginationControls total={visiblePatrons.length} page={currentPage} pageSize={pageSize}
        onPageChange={setPage} onPageSizeChange={(size) => { setPageSize(size); setPage(1); }} t={t} />}
    </> : <div className="panel empty-state">{t(query.trim() ? "noRecords" : "noIdCards")}</div>}
  </div>;
}

function DataPage({ page, records, loading, query, setQuery, statusFilter, setStatusFilter, mediaCategoryFilter, setMediaCategoryFilter, onCreate, onEdit, onDelete, onReturn, onCollectFine, onPortalAccount, onScanReturn, onExport, onImport, onUpload, onPreview, onAddYoutubeVideo, selectedIds, onToggleSelected, onDeleteSelected, onReturnSelected, onDeleteBorrowing, onEditBorrowing, onClearHistory, onLookupError, busy, libraryName, logoUrl, t }: {
  page: Exclude<Page, "dashboard" | "notifications" | "idCards" | "borrowerSummary" | "reports" | "settings" | "reservations" | "videoReservations">; records: Row[]; loading: boolean; query: string; setQuery: (value: string) => void;
  statusFilter: string; setStatusFilter: (value: string) => void; mediaCategoryFilter: string; setMediaCategoryFilter: (value: string) => void;
  libraryName: string;
  logoUrl: string;
  onCreate: (patron?: Row) => void; onEdit: (record: Row) => void; onDelete: (record: Row) => void;
  onReturn: (record: Row) => Promise<void>; onCollectFine: (record: Row) => void; onPortalAccount: (record: Row) => void; onScanReturn: () => void; onExport: (format: "xlsx" | "docx") => void;
  onImport: (event: ChangeEvent<HTMLInputElement>) => void; onUpload: (event: ChangeEvent<HTMLInputElement>, category: string) => void; onPreview: (record: Row) => void;
  onAddYoutubeVideo: (title: string, url: string, category: string) => Promise<boolean>;
  selectedIds: string[]; onToggleSelected: (id: string) => void; onDeleteSelected: () => void; onReturnSelected: () => void;
  onDeleteBorrowing: (record: Row) => void; onEditBorrowing: (record: Row) => void; onClearHistory: () => void; onLookupError: (message: string) => void; busy: boolean; t: (key: string) => string;
}) {
  const [patrons, setPatrons] = useState<BorrowerRow[]>([]);
  const [selectedPatron, setSelectedPatron] = useState<BorrowerRow | null>(null);
  const [patronLoans, setPatronLoans] = useState<Row[]>([]);
  const [patronLoansLoading, setPatronLoansLoading] = useState(false);
  const [idCardPatron, setIdCardPatron] = useState<IDCardPatron | null>(null);
  const [listingViewMode, setListingViewMode] = useState<ViewMode>(page === "media" ? "grid" : "list");
  const [currentPageIndex, setCurrentPageIndex] = useState(1);
  const [rowsPerPage, setRowsPerPage] = useState(10);
  const [youtubeVideoDialogOpen, setYoutubeVideoDialogOpen] = useState(false);
  const [youtubeTitle, setYoutubeTitle] = useState("");
  const [youtubeUrl, setYoutubeUrl] = useState("");
  const [youtubeCategory, setYoutubeCategory] = useState("Grade 1");
  const config = page === "circulation" ? { title: "borrowBooks", description: "", icon: ArrowUpFromLine } :
    page === "teacherBorrowing" ? { title: "teacherBorrowing", description: "", icon: BookOpen } :
    page === "returns" ? { title: "returnBooks", description: "fineCalculated", icon: RotateCcw } : pageConfig[page];
  const isCirculation = page === "circulation" || page === "teacherBorrowing";
  const isReturnPage = page === "returns";
  const isMedia = page === "media";
  const isInventory = page === "inventory";
  const isPeople = page === "students" || page === "staff";
  const isBorrowerSelectionPage = isCirculation || isReturnPage;
  const supportsViewToggle = page === "books" || page === "examSheets" || page === "students" || page === "staff" || page === "media";

  useEffect(() => {
    setSelectedPatron(null);
    setPatronLoans([]);
  }, [page]);

  useEffect(() => {
    setListingViewMode(page === "media" ? "grid" : "list");
    setCurrentPageIndex(1);
  }, [page]);

  useEffect(() => {
    setCurrentPageIndex(1);
  }, [query, statusFilter, mediaCategoryFilter]);

  const pageCount = Math.max(1, Math.ceil(records.length / rowsPerPage));
  const safePageIndex = Math.min(currentPageIndex, pageCount);
  const pageRecords = records.slice((safePageIndex - 1) * rowsPerPage, safePageIndex * rowsPerPage);

  useEffect(() => {
    if (!isBorrowerSelectionPage) {
      setSelectedPatron(null);
      setPatronLoans([]);
      return;
    }
    let cancelled = false;
    const patronType = page === "circulation" ? "STUDENT" : page === "teacherBorrowing" ? "TEACHER" : "";
    void api.get<BorrowerRow[]>(`/patrons${patronType ? `?type=${patronType}` : ""}`).then((result) => {
      if (!cancelled) setPatrons(result.filter((patron) => patron.active !== false));
    }).catch((cause: unknown) => {
      if (!cancelled) onLookupError(cause instanceof Error ? cause.message : t("unableToLoadBorrowers"));
    });
    return () => { cancelled = true; };
  }, [isBorrowerSelectionPage, page, onLookupError, t]);

  useEffect(() => {
    if (!isBorrowerSelectionPage || !selectedPatron) {
      setPatronLoans([]);
      return;
    }
    let cancelled = false;
    setPatronLoansLoading(true);
    const type = page === "circulation" ? "STUDENT" : page === "teacherBorrowing" ? "TEACHER" : "ALL";
    const params = new URLSearchParams({ status: "ACTIVE", type, patronId: selectedPatron.id });
    void api.get<Row[]>(`/loans?${params}`).then((result) => {
      if (!cancelled) setPatronLoans(result);
    }).catch((cause: unknown) => {
      if (!cancelled) onLookupError(cause instanceof Error ? cause.message : t("unableToLoadBorrowerLoans"));
    }).finally(() => {
      if (!cancelled) setPatronLoansLoading(false);
    });
    return () => { cancelled = true; };
  }, [isBorrowerSelectionPage, page, selectedPatron, records, onLookupError, t]);

  function showIdCard(record: Row) {
    if (record.type !== "STUDENT" && record.type !== "TEACHER") return;
    setIdCardPatron({
      name: toText(record.name),
      memberCode: toText(record.memberCode || record.id),
      type: record.type,
      email: toText(record.email),
      phone: toText(record.phone),
      gender: toText(record.gender),
      grade: toText(record.grade) || null,
      department: toText(record.department) || null,
    });
  }
  const [uploadCategory, setUploadCategory] = useState("Others");
  const headers = isCirculation || isReturnPage
    ? [["id", "id"], ["title", "title"], ["itemType", "itemType"], ["borrowerName", "borrower"], ["memberCode", "memberCode"], ["borrowDate", "borrowDate"], ["dueDate", "dueDate"], ["status", "status"], ["fineRemaining", "fine"]]
    : isPeople
      ? [["memberCode", "id"], ["name", "name"], ["gender", "gender"], ["email", "email"], ["phone", "phone"], [page === "students" ? "grade" : "department", page === "students" ? "grade" : "department"], ["status", "status"]]
      : isInventory
        ? [["id", "id"], ["name", "asset"], ["category", "category"], ["quantity", "quantity"], ["location", "location"], ["condition", "condition"]]
        : isMedia
          ? [["id", "id"], ["title", "title"], ["mediaType", "type"], ["category", "category"], ["fileName", "file"], ["createdAt", "date"]]
          : [["id", "id"], ["title", "title"], ["author", "author"], ["category", "category"], ["isbn", "isbn"], ["availableCopies", "available"]];
  const searchPlaceholder = page === "books" ? t("searchBooks") : page === "students" ? t("searchStudents") : t("search");

  return <>
    <div className="page-heading"><div><div className="eyebrow">{libraryName} · {t("adminSettings")}</div><h1 className="page-title">{t(config.title)}</h1>{config.description && <p className="page-description">{t(config.description)}</p>}</div>
      <div className="heading-actions">{isMedia ? <>
        <button className="button mobile-icon-button" onClick={() => setYoutubeVideoDialogOpen(true)} title={t("addYoutubeVideo")} aria-label={t("addYoutubeVideo")}><Play size={13} /><span>{t("addYoutubeVideo")}</span></button>
        <label className="media-upload-category"><span>{t("category")}</span><select aria-label={t("category")} value={uploadCategory} onChange={(event) => setUploadCategory(event.target.value)}>{mediaCategories.map((category) => <option key={category} value={category}>{category}</option>)}</select></label>
        <label className="button button-primary mobile-icon-button" title={t("uploadMedia")} aria-label={t("uploadMedia")}><Plus size={13} /><span>{t("uploadMedia")}</span><input type="file" accept=".pdf,.mp3,.wav,.m4a,.ogg" hidden onChange={(event) => onUpload(event, uploadCategory)} /></label>
      </> : isCirculation ? <><button className="button button-primary" onClick={() => onCreate()}><Plus size={13} />{t("issueBooks")}</button><button className="button" disabled={busy} onClick={onClearHistory}><Trash2 size={13} />{t("clearHistory")}</button></> : isReturnPage ? <><button className="button" onClick={onScanReturn}><Camera size={13} />{t("scanToReturn")}</button><button className="button" disabled={busy} onClick={onClearHistory}><Trash2 size={13} />{t("clearHistory")}</button></> : <button className="button button-primary" onClick={() => onCreate()}><Plus size={13} />{page === "books" ? t("addBook") : page === "students" ? t("addStudent") : t("addRecord")}</button>}</div>
    </div>
    <section className="panel">
      {isMedia && <div className="media-category-tabs" role="tablist" aria-label={t("filterByType")}>
        {([ 
          ["PDF", FileText, "pdfDocuments"],
          ["AUDIO", FileAudio, "audioFiles"],
          ["VIDEO", Play, "videos"],
        ] as const).map(([type, Icon, label]) => <button key={type} type="button" role="tab" aria-selected={statusFilter === type} className={`media-category-tab ${statusFilter === type ? "active" : ""}`} onClick={() => { setStatusFilter(statusFilter === type ? "ALL" : type); setMediaCategoryFilter("ALL"); }}>
          <Icon size={17} /><span>{t(label)}</span>
        </button>)}
      </div>}
      {isMedia && statusFilter === "PDF" && <div className="resource-category-grid" role="group" aria-label={t("filterByCategory")}>
        {["ALL", ...pdfCategoryBoxes].map((category) => <button key={category} type="button" className={`resource-category-box ${mediaCategoryFilter === category ? "active" : ""}`} aria-pressed={mediaCategoryFilter === category} onClick={() => setMediaCategoryFilter(category)}>{category === "ALL" ? t("allCategories") : t(category === "Textbooks" ? "categoryTextbooks" : category === "Course Materials" ? "courseMaterials" : category === "Exam Sheets" ? "examSheets" : category === "Fiction" ? "categoryFiction" : "categoryOthers")}</button>)}
      </div>}
      {isMedia && statusFilter === "VIDEO" && <div className="resource-category-grid video-grade-grid" role="group" aria-label={t("filterVideosByGrade")}>
        {["ALL", ...videoGradeCategories].map((grade) => <button key={grade} type="button" className={`resource-category-box ${mediaCategoryFilter === grade ? "active" : ""}`} aria-pressed={mediaCategoryFilter === grade} onClick={() => setMediaCategoryFilter(grade)}>{grade === "ALL" ? t("allGrades") : grade}</button>)}
      </div>}
      <div className="toolbar">
        <div className="toolbar-group" style={{ flex: 1 }}>
          <label className="table-search"><Search size={14} /><input aria-label={searchPlaceholder} placeholder={searchPlaceholder} value={query} onChange={(event) => { setCurrentPageIndex(1); setQuery(event.target.value); }} /></label>
          {(isCirculation || isReturnPage || page === "books") && <select aria-label={t("filter")} className="select-control" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
            <option value="ALL">{t("all")}</option>{isCirculation ? <><option value="ACTIVE">{t("activeLoans")}</option><option value="OVERDUE">{t("overdue")}</option><option value="RETURNED">{t("history")}</option></> : isReturnPage ? <><option value="CHECKED_OUT">{t("checkedOut")}</option><option value="OVERDUE">{t("overdue")}</option></> : <><option value="AVAILABLE">{t("available")}</option><option value="BORROWED">{t("borrowedStatus")}</option></>}
          </select>}
          {page === "books" && <select aria-label={t("filterByCategory")} className="select-control" value={mediaCategoryFilter} onChange={(event) => setMediaCategoryFilter(event.target.value)}>
            <option value="ALL">{t("allCategories")}</option>
            {Array.from(new Set(records.map((record) => toText(record.category).trim()).filter(Boolean))).sort((left, right) => left.localeCompare(right)).map((category) => <option key={category} value={category}>{category}</option>)}
          </select>}
        </div>
        <div className="toolbar-group">
          {supportsViewToggle && <ViewModeToggle mode={listingViewMode} onChange={setListingViewMode} t={t} />}
          {isReturnPage && selectedIds.length > 0 && <button className="button button-primary" disabled={busy} onClick={onReturnSelected}><RotateCcw size={12} />{t("returnSelected")} ({selectedIds.length})</button>}
          {isPeople && selectedIds.length > 0 && <button className="button button-danger" onClick={onDeleteSelected}><Trash2 size={12} />{t("deleteSelected")} ({selectedIds.length})</button>}
          {!isCirculation && !isReturnPage && !isMedia && <label className="button toolbar-icon-button" title={t("import")} aria-label={t("import")}><Download size={12} /><span className="toolbar-icon-label">{t("import")}</span><input type="file" accept=".xlsx,.docx" hidden onChange={onImport} /></label>}
          {!isReturnPage && !isMedia && <div className="toolbar-group export-actions"><button className="button toolbar-icon-button" title={t("exportExcel")} aria-label={t("exportExcel")} onClick={() => onExport("xlsx")}><ArrowDownToLine size={12} /><span className="toolbar-icon-label">{t("exportExcel")}</span></button><button className="button toolbar-icon-button" title={t("exportWord")} aria-label={t("exportWord")} onClick={() => onExport("docx")}><FileText size={12} /><span className="toolbar-icon-label">{t("exportWord")}</span></button></div>}
          <button className="button toolbar-icon-button" title={t("filter")} aria-label={t("filter")} onClick={() => { setStatusFilter("ALL"); setMediaCategoryFilter("ALL"); }}><SlidersHorizontal size={12} /><span className="toolbar-icon-label">{t("filter")}</span></button>
        </div>
      </div>
      {isBorrowerSelectionPage && <>
        <section className="panel borrower-identification">
          <BorrowerLookup patrons={patrons} selected={selectedPatron} onSelect={setSelectedPatron}
            onUnknownCode={() => onLookupError(t("borrowerCodeNotFound"))} t={t} />
          {selectedPatron && <div className="borrower-summary">
              <div><span>{selectedPatron.memberCode} · {t(selectedPatron.type === "TEACHER" ? "teacherRole" : "studentRole")}</span><strong>{selectedPatron.name}</strong>{selectedPatron.gender && <small>{t("gender")}: {t(selectedPatron.gender.toLowerCase())}</small>}</div>
            {isCirculation && <button className="button button-primary" onClick={() => onCreate(selectedPatron)}><Plus size={13} />{t("issueToBorrower")}</button>}
          </div>}
          {selectedPatron && <div className="identified-loans">
            <div className="panel-title">{t("activeLoansForBorrower")}</div>
            {patronLoansLoading ? <div className="loading-state">{t("loading")}</div> : patronLoans.length ? <div className="identified-loan-list">
              {patronLoans.map((loan) => <div className="identified-loan" key={toText(loan.loanItemId || loan.id)}>
                <div><small>{t("id")}: {toText(loan.loanItemId || loan.id)}</small><strong>{toText(loan.title)}</strong><small>{t("borrowDate")}: {formatEthiopianDate(toText(loan.borrowDate) || "2026-09-15", i18n.language)} · {t("dueDate")}: {formatEthiopianDate(toText(loan.dueDate), i18n.language)} · <Status value={toText(loan.status)} t={t} /></small></div>
                <button className="button" disabled={busy} onClick={async () => { await onReturn(loan); }}><RotateCcw size={12} />{t("returnBook")}</button>
              </div>)}
            </div> : <div className="empty-state borrower-empty">{t("noActiveLoansForBorrower")}</div>}
          </div>}
        </section>
      </>}
      {supportsViewToggle && listingViewMode === "grid" && <div className={`record-grid ${isMedia ? "media-record-grid" : ""}`}>
        {loading ? <div className="panel loading-state">{t("loading")}</div> : records.length ? pageRecords.map((record) => {
          const title = toText(record.title || record.name || record.asset || record.fileName);
          const recordDetails = headers.filter(([key]) => key !== "title" && key !== "id").slice(0, 4);
          const videoId = isMedia ? youtubeVideoId(record.filePath || record.url) : "";
          if (isMedia) {
            const mediaType = toText(record.mediaType).toUpperCase();
            return <article className="panel record-card media-resource-card" key={record.id}>
              <button type="button" className="media-card-open" aria-label={`${t("openMedia")}: ${title}`} onClick={() => onPreview(record)} />
              <div className={`media-resource-visual media-resource-${mediaType.toLowerCase()}`} aria-hidden="true">
                {mediaType === "PDF" ? <ResourceCover variant="document" title={title} imageUrl={resourceCoverImage(record)} />
                  : videoId ? <img src={`https://img.youtube.com/vi/${videoId}/hqdefault.jpg`} alt="" loading="lazy" />
                    : <span className="media-resource-symbol">{mediaType === "VIDEO" ? <Play size={27} /> : <FileAudio size={27} />}</span>}
                <span className="media-resource-type">{t(mediaType === "PDF" ? "pdfDocuments" : mediaType === "VIDEO" ? "video" : "audio")}</span>
              </div>
              <div className="media-resource-body">
                <div className="record-card-heading">
                  <div className="record-card-icon">{mediaType === "PDF" ? <FileText size={18} /> : videoId || mediaType === "VIDEO" ? <Play size={18} /> : <FileAudio size={18} />}</div>
                  <div><h2>{title || "—"}</h2><small>{toText(record.author) || toText(record.fileName) || t("digitalResources")}</small></div>
                </div>
                <div className="media-resource-meta">
                  <span className="media-category-badge">{toText(record.category) || "Other"}</span>
                  <span>{formatEthiopianDate(toText(record.createdAt), i18n.language)}</span>
                </div>
              </div>
              <div className="media-card-actions">
                <button type="button" className="row-action" title={t("openMedia")} aria-label={t("openMedia")} onClick={() => onPreview(record)}>
                  {mediaType === "PDF" ? <FileText size={14} /> : videoId || mediaType === "VIDEO" ? <Play size={14} /> : <FileAudio size={14} />}
                </button>
                <button type="button" className="row-action media-delete-action" title={t("delete")} aria-label={t("delete")} onClick={() => onDelete(record)}><Trash2 size={14} /></button>
              </div>
            </article>;
          }
          return <article className="panel record-card" key={record.id}>
            {isPeople && <label className="record-card-select"><input type="checkbox" aria-label={`Select ${toText(record.name)}`} checked={selectedIds.includes(record.id)} onChange={() => onToggleSelected(record.id)} />{t("selectAll")}</label>}
            {(page === "books" || (isMedia && toText(record.mediaType).toUpperCase() === "PDF")) && <ResourceCover
              variant={page === "books" ? "book" : "document"} title={title} imageUrl={resourceCoverImage(record)} />}
            <div className="record-card-heading">
              <div className="record-card-icon">{page === "books" ? <BookOpen size={18} /> : page === "examSheets" ? <FileText size={18} /> : isPeople ? <Users size={18} /> : isMedia && toText(record.mediaType).toUpperCase() === "PDF" ? <FileText size={18} /> : isMedia && videoId ? <Play size={18} /> : <FileAudio size={18} />}</div>
              <div><h2>{title || "—"}</h2><small>{toText(isPeople ? record.memberCode : record.id)}</small></div>
            </div>
            {videoId && <button type="button" className="media-video-thumbnail" title={t("playVideo")} aria-label={`${t("playVideo")}: ${title}`} onClick={() => onPreview(record)}>
              <img src={`https://img.youtube.com/vi/${videoId}/hqdefault.jpg`} alt="" loading="lazy" />
              <span><Play size={22} fill="currentColor" /></span>
            </button>}
            <div className="record-card-details">{recordDetails.map(([key, label]) => <div className="record-card-detail" key={key}>
              <span>{t(label)}</span><strong>{key === "mediaType" ? <Status value={toText(record[key])} t={t} /> : toText(record[key]) || "—"}</strong>
            </div>)}</div>
            {normalizeDirectPdfUrl(record.filePath, record.url, record.secure_url) && <button className="button record-card-file" onClick={() => onPreview({ ...record, mediaType: "PDF" })}><ExternalLink size={13} />{t("openFile")}</button>}
            <div className="record-card-actions">
              {isMedia ? <>
                <button className="row-action" title={t("openMedia")} aria-label={t("openMedia")} onClick={() => onPreview(record)}>{toText(record.mediaType) === "PDF" ? <FileText size={14} /> : <FileAudio size={14} />}</button>
                <button className="row-action media-delete-action" title={t("delete")} aria-label={t("delete")} onClick={() => onDelete(record)}><Trash2 size={14} /></button>
              </> : <>
                {isPeople && <>
                  <button className="row-action" title={t("generateIdCard")} aria-label={t("generateIdCard")} onClick={() => showIdCard(record)}><QrCode size={14} /></button>
                  <button className="row-action" title={record.hasPortalAccount ? t("resetPortalPassword") : t("setPortalPassword")} aria-label={record.hasPortalAccount ? t("resetPortalPassword") : t("setPortalPassword")} onClick={() => onPortalAccount(record)}><KeyRound size={14} /></button>
                </>}
                <button className="row-action" title={t("edit")} aria-label={`${t("edit")}: ${title}`} onClick={() => onEdit(record)}><Settings size={14} /></button>
                <button className="row-action" title={t("delete")} aria-label={`${t("delete")}: ${title}`} onClick={() => onDelete(record)}><Trash2 size={14} /></button>
              </>}
            </div>
          </article>;
        }) : <div className="panel empty-state">{t("noRecords")}</div>}
      </div>}
      <div className="table-wrap" hidden={supportsViewToggle && listingViewMode === "grid"}><table className="data-table"><thead><tr>
        {isPeople && <th><input type="checkbox" aria-label={t("selectAll")} checked={records.length > 0 && records.every((record) => selectedIds.includes(record.id))} onChange={(event) => {
          if (event.target.checked) records.forEach((record) => { if (!selectedIds.includes(record.id)) onToggleSelected(record.id); });
          else records.forEach((record) => { if (selectedIds.includes(record.id)) onToggleSelected(record.id); });
        }} /></th>}
        {isReturnPage && <th><input type="checkbox" aria-label={t("selectBorrowedBooks")} checked={records.length > 0 && records.every((record) => selectedIds.includes(toText(record.loanItemId || record.id)))} onChange={(event) => {
          if (event.target.checked) records.forEach((record) => { const id = toText(record.loanItemId || record.id); if (!selectedIds.includes(id)) onToggleSelected(id); });
          else records.forEach((record) => { const id = toText(record.loanItemId || record.id); if (selectedIds.includes(id)) onToggleSelected(id); });
        }} /></th>}
        {headers.map(([key, label]) => <th key={key}>{t(label)}</th>)}<th>{t("actions")}</th>
      </tr></thead><tbody>
        {loading ? <tr><td colSpan={headers.length + 1 + (isPeople || isReturnPage ? 1 : 0)}><div className="loading-state">{t("loading")}</div></td></tr> : records.length ? pageRecords.map((record) => <tr key={record.id}>
          {isPeople && <td><input type="checkbox" aria-label={`Select ${toText(record.name)}`} checked={selectedIds.includes(record.id)} onChange={() => onToggleSelected(record.id)} /></td>}
          {isReturnPage && <td><input type="checkbox" aria-label={`${t("selectBorrowedBooks")}: ${toText(record.title)} · ${toText(record.borrowerName)}`} checked={selectedIds.includes(toText(record.loanItemId || record.id))} onChange={() => onToggleSelected(toText(record.loanItemId || record.id))} /></td>}
          {headers.map(([key]) => <td key={key}>{key === "id" ? toText(isPeople ? record.memberCode || record.id : record.loanItemId || record.id) : key === "status" || key === "condition" || key === "mediaType" ? <Status value={toText(record[key])} t={t} /> : key === "itemType" ? t(record.itemType === "BOOK" ? "book" : "examSheet") : isMedia && key === "category" ? <span className="media-category-badge">{toText(record.category) || "Other"}</span> : key === "title" && isMedia && youtubeMediaLink(record.filePath || record.url) ? <button type="button" className="media-table-preview" title={t("playVideo")} onClick={() => onPreview(record)}>{youtubeVideoId(record.filePath || record.url) ? <img src={`https://img.youtube.com/vi/${youtubeVideoId(record.filePath || record.url)}/hqdefault.jpg`} alt="" loading="lazy" /> : <Play size={17} />}<span>{toText(record.title)}</span><Play size={14} /></button> : key === "title" && page === "books" ? <div className="book-info"><ResourceCover variant="book" title={toText(record.title)} imageUrl={resourceCoverImage(record)} className="book-cover-resource" /><div><div className="book-title">{toText(record.title)}</div><div className="book-meta">{toText(record.author)}</div>{secureFileUrl(record.filePath) && <button className="book-file-link" onClick={() => onPreview({ ...record, mediaType: "PDF" })}>{t("openFile")}</button>}</div></div> : key === "fineRemaining" ? formatMoney(record.fineRemaining, t("ethiopianBirr")) : key === "borrowDate" ? formatEthiopianDate(toText(record.borrowDate) || "2026-09-15", i18n.language) : key === "dueDate" || key === "createdAt" ? formatEthiopianDate(toText(record[key]), i18n.language) : toText(record[key]) || "—"}</td>)}
          <td><div style={{ display: "flex", alignItems: "center", gap: 5 }}>{(isCirculation || isReturnPage) && toText(record.status) !== "RETURNED" && <button className="row-action" title={t("returnBook")} aria-label={t("returnBook")} onClick={() => void onReturn(record)}><Check size={14} /></button>}{isCirculation && <><button className="row-action" title={t("edit")} aria-label={t("edit")} disabled={busy} onClick={() => onEditBorrowing(record)}><Pencil size={14} /></button><button className="row-action media-delete-action" title={t("delete")} aria-label={t("delete")} disabled={busy} onClick={() => onDeleteBorrowing(record)}><Trash2 size={14} /></button></>}{isCirculation && toFiniteNumber(record.fineRemaining) > 0 && <button className="row-action" title={t("collectFine")} onClick={() => onCollectFine(record)}><CircleDollarSign size={14} /></button>}{isMedia && <><button className="row-action" title={t("openMedia")} aria-label={t("openMedia")} onClick={() => onPreview(record)}>{toText(record.mediaType) === "PDF" ? <FileText size={14} /> : <FileAudio size={14} />}</button><button className="row-action media-delete-action" title={t("delete")} aria-label={t("delete")} onClick={() => onDelete(record)}><Trash2 size={14} /></button></>}{!isCirculation && !isReturnPage && !isMedia && <>{secureFileUrl(record.filePath) && <button className="row-action" title={t("openFile")} aria-label={t("openFile")} onClick={() => onPreview({ ...record, mediaType: "PDF" })}><ExternalLink size={14} /></button>}{isPeople && <><button className="row-action" title={t("generateIdCard")} aria-label={t("generateIdCard")} onClick={() => showIdCard(record)}><QrCode size={14} /></button><button className="row-action" title={record.hasPortalAccount ? t("resetPortalPassword") : t("setPortalPassword")} aria-label={record.hasPortalAccount ? t("resetPortalPassword") : t("setPortalPassword")} onClick={() => onPortalAccount(record)}><KeyRound size={14} /></button></>}{<button className="row-action" title={t("edit")} onClick={() => onEdit(record)}><Settings size={13} /></button>}{<button className="row-action" title={t("delete")} onClick={() => onDelete(record)}><Trash2 size={13} /></button>}</>}</div></td>
        </tr>) : <tr><td colSpan={headers.length + 1 + (isPeople || isReturnPage ? 1 : 0)}><div className="empty-state">{t(isReturnPage ? "noActiveReturns" : "noRecords")}</div></td></tr>}
      </tbody></table></div>
      <div className="table-footer"><span>{records.length} {t("all").toLowerCase()} {t(page === "books" ? "books" : isPeople ? "userManagement" : isCirculation ? "activeLoans" : isReturnPage ? "returnBooks" : isMedia ? "media" : "inventory").toLowerCase()}</span><span>{page === "books" ? t("bookCatalog") : libraryName}</span></div>
      <PaginationControls total={records.length} page={safePageIndex} pageSize={rowsPerPage}
        onPageChange={setCurrentPageIndex} onPageSizeChange={(size) => { setRowsPerPage(size); setCurrentPageIndex(1); }} t={t} />
    </section>
    {isMedia && youtubeVideoDialogOpen && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setYoutubeVideoDialogOpen(false); }}>
      <form className="modal" role="dialog" aria-modal="true" aria-labelledby="youtube-video-title" onSubmit={async (event) => {
        event.preventDefault();
        if (await onAddYoutubeVideo(youtubeTitle.trim(), youtubeUrl.trim(), youtubeCategory)) {
          setYoutubeVideoDialogOpen(false);
          setYoutubeTitle("");
          setYoutubeUrl("");
        }
      }}>
        <div className="modal-head"><h2 className="modal-title" id="youtube-video-title">{t("addYoutubeVideo")}</h2><button type="button" className="row-action" aria-label={t("cancel")} onClick={() => setYoutubeVideoDialogOpen(false)}><X size={17} /></button></div>
        <div className="form-grid">
          <label className="field"><span>{t("title")}</span><input required maxLength={200} value={youtubeTitle} onChange={(event) => setYoutubeTitle(event.target.value)} /></label>
          <label className="field"><span>{t("youtubeUrl")}</span><input required type="url" placeholder="https://youtube.com/playlist?list=..." value={youtubeUrl} onChange={(event) => setYoutubeUrl(event.target.value)} /><small className="form-help">{t("youtubeUrlHelp")}</small>{youtubeUrl && !youtubeMediaLink(youtubeUrl) && <small className="form-error" role="alert">{t("youtubeUrlInvalid")}</small>}</label>
          <label className="field"><span>{t("grade")}</span><select value={youtubeCategory} onChange={(event) => setYoutubeCategory(event.target.value)}>{videoGradeCategories.map((grade) => <option key={grade} value={grade}>{grade}</option>)}</select></label>
        </div>
        <div className="modal-actions"><button type="button" className="button" onClick={() => setYoutubeVideoDialogOpen(false)}>{t("cancel")}</button><button type="submit" className="button button-primary" disabled={busy || !youtubeMediaLink(youtubeUrl)}>{t("addYoutubeVideo")}</button></div>
      </form>
    </div>}
    {idCardPatron && <div className="modal-backdrop id-card-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setIdCardPatron(null); }}>
      <div className="modal id-card-modal" role="dialog" aria-modal="true" aria-label={t("generateIdCard")}>
        <div className="modal-head id-card-controls"><div className="modal-title">{t("generateIdCard")}</div><button className="row-action" aria-label={t("cancel")} onClick={() => setIdCardPatron(null)}><X size={17} /></button></div>
        <IDCard patron={idCardPatron} institutionName={libraryName} logoUrl={logoUrl} t={t} />
        <div className="modal-actions id-card-controls"><button className="button" onClick={() => setIdCardPatron(null)}>{t("cancel")}</button><button className="button button-primary" onClick={() => window.print()}>{t("printIdCard")}</button></div>
      </div>
    </div>}
  </>;
}

type BorrowerSummaryRow = {
  id: string;
  borrowerName: string;
  memberCode: string;
  borrowerType: "STUDENT" | "TEACHER";
  grade: string;
  department: string;
  totalBorrowed: number;
  unreturned: number;
  returned: number;
};

type BorrowerSummaryResponse = { rows: BorrowerSummaryRow[]; months: string[] };

function BorrowingSummaryPage({ t }: { t: (key: string) => string }) {
  const [rows, setRows] = useState<BorrowerSummaryRow[]>([]);
  const [months, setMonths] = useState<string[]>([]);
  const [month, setMonth] = useState("ALL");
  const [role, setRole] = useState<"ALL" | "STUDENT" | "TEACHER">("ALL");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError("");
    setRows([]);
    void api.get<BorrowerSummaryResponse>(`/borrower-summary?month=${encodeURIComponent(month)}`).then((result) => {
      if (cancelled) return;
      setRows(result.rows);
      setMonths(result.months);
    }).catch((cause: unknown) => {
      if (!cancelled) setError(cause instanceof Error ? cause.message : t("borrowerSummaryLoadFailed"));
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => { cancelled = true; };
  }, [month, t]);

  const search = query.trim().toLocaleLowerCase();
  const filteredRows = rows.filter((row) =>
    (role === "ALL" || row.borrowerType === role) &&
    (!search || [row.borrowerName, row.memberCode, row.id, row.grade, row.department]
      .some((value) => value.toLocaleLowerCase().includes(search))),
  );
  const summary = filteredRows.reduce((totals, row) => ({
    totalBorrowed: totals.totalBorrowed + row.totalBorrowed,
    unreturned: totals.unreturned + row.unreturned,
    returned: totals.returned + row.returned,
  }), { totalBorrowed: 0, unreturned: 0, returned: 0 });
  const pageCount = Math.max(1, Math.ceil(filteredRows.length / pageSize));
  const safePage = Math.min(page, pageCount);
  const pageRows = filteredRows.slice((safePage - 1) * pageSize, safePage * pageSize);

  function exportCsv() {
    const headers = [
      t("borrower"), t("borrowerId"), t("borrowerType"), t("grade"), t("department"),
      t("totalBorrowedCount"), t("unreturnedBooks"), t("returnedBooks"),
    ];
    const csvRows = filteredRows.map((row) => [
      row.borrowerName, row.memberCode || row.id, t(row.borrowerType === "STUDENT" ? "studentRole" : "teacherRole"),
      row.grade, row.department, row.totalBorrowed, row.unreturned, row.returned,
    ]);
    const csvCell = (value: string | number) => `"${String(value).replace(/"/g, '""')}"`;
    const csv = [headers, ...csvRows].map((line) => line.map(csvCell).join(",")).join("\r\n");
    const url = URL.createObjectURL(new Blob([`\uFEFF${csv}`], { type: "text/csv;charset=utf-8" }));
    const link = window.document.createElement("a");
    link.href = url;
    link.download = `borrower-summary-${month.toLowerCase()}.csv`;
    link.hidden = true;
    window.document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const kpis = [
    { title: "totalBorrowedCount", value: summary.totalBorrowed, icon: BookOpen },
    { title: "unreturnedBooks", value: summary.unreturned, icon: ArrowUpFromLine },
    { title: "returnedBooks", value: summary.returned, icon: RotateCcw },
  ];

  return <div className="borrower-summary-page">
    <div className="page-heading">
      <div><div className="eyebrow">{t("overview")} · {t("borrowerSummary")}</div><h1 className="page-title">{t("borrowerSummary")}</h1><p className="page-description">{t("borrowerSummaryDescription")}</p></div>
      <button type="button" className="button button-primary" onClick={exportCsv} disabled={loading}><Download size={13} />{t("export")}</button>
    </div>
    {error && <div className="notice" role="alert">{error}</div>}
    <div className="report-grid borrower-summary-kpis">{kpis.map(({ title, value, icon: Icon }) =>
      <section className="panel report-card" key={title}>
        <div className="stat-top"><div className="panel-title">{t(title)}</div><div className="stat-icon" style={{ background: "#eaf2ee", color: "#52876f" }}><Icon size={15} /></div></div>
        <div className="report-number">{loading ? "…" : value}</div>
      </section>,
    )}</div>
    <section className="panel borrower-summary-panel">
      <div className="borrower-summary-toolbar">
        <label className="table-search"><Search size={14} /><input type="search" aria-label={t("searchBorrowerSummary")} placeholder={t("searchBorrowerSummary")} value={query} onChange={(event) => { setQuery(event.target.value); setPage(1); }} /></label>
        <label className="borrower-summary-filter"><span>{t("filterByBorrowerType")}</span><select className="select-control" value={role} onChange={(event) => { const value = event.target.value; if (value === "ALL" || value === "STUDENT" || value === "TEACHER") setRole(value); setPage(1); }}>
          <option value="ALL">{t("allBorrowers")}</option><option value="STUDENT">{t("studentRole")}</option><option value="TEACHER">{t("teacherRole")}</option>
        </select></label>
        <label className="borrower-summary-filter"><span>{t("month")}</span><select className="select-control" value={month} onChange={(event) => { setMonth(event.target.value); setPage(1); }}>
          <option value="ALL">{t("allMonths")}</option>
          {months.map((value) => <option key={value} value={value}>{new Intl.DateTimeFormat(i18n.language, { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${value}-01T00:00:00Z`))}</option>)}
        </select></label>
      </div>
      {loading ? <div className="loading-state" role="status">{t("loading")}</div> : pageRows.length ? <div className="borrower-summary-table-wrap">
        <table className="data-table borrower-summary-table">
          <thead><tr><th>{t("borrower")}</th><th>{t("borrowerId")}</th><th>{t("borrowerType")}</th><th>{t("grade")}</th><th>{t("department")}</th><th>{t("totalBorrowedCount")}</th><th>{t("unreturnedBooks")}</th><th>{t("returnedBooks")}</th></tr></thead>
          <tbody>{pageRows.map((row) => <tr key={row.id}>
            <td>{row.borrowerName}</td><td>{row.memberCode || row.id}</td><td>{t(row.borrowerType === "STUDENT" ? "studentRole" : "teacherRole")}</td>
            <td>{row.grade || "—"}</td><td>{row.department || "—"}</td><td>{row.totalBorrowed}</td><td>{row.unreturned}</td><td>{row.returned}</td>
          </tr>)}</tbody>
        </table>
      </div> : <div className="empty-state">{t("noBorrowerSummary")}</div>}
      {!loading && <PaginationControls total={filteredRows.length} page={safePage} pageSize={pageSize}
        onPageChange={setPage} onPageSizeChange={(size) => { setPageSize(size); setPage(1); }} t={t} />}
    </section>
  </div>;
}

function Reports({ stats, loading, libraryName, month, onMonthChange, t }: {
  stats: Stats | null; loading: boolean; libraryName: string; month: string;
  onMonthChange: (month: string) => void; t: (key: string) => string;
}) {
  const now = new Date();
  const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const values = [
    { title: "booksInCollection", value: stats?.totalBooks ?? "—", icon: BookOpen, note: t("totalBooks") },
    { title: "totalExamSheets", value: stats?.totalExamSheets ?? "—", icon: FileText, note: t("totalExamSheets") },
    { title: "borrowersThisMonth", value: stats?.borrowersThisMonth ?? "—", icon: Users, note: t("borrowersThisMonth") },
    { title: "finesCollected", value: formatMoney(stats?.finesCollected, t("ethiopianBirr")), icon: CircleDollarSign, note: t("fineCollection") },
    { title: "overdueRate", value: stats?.totalBooks ? `${Math.round((stats.overdueBooks / stats.totalBooks) * 100)}%` : "—", icon: Activity, note: t("overdue") },
  ];
  return <>
    <div className="page-heading"><div><div className="eyebrow">{libraryName} · {t("reports")}</div><h1 className="page-title">{t("reportSummary")}</h1><p className="page-description">{t("reportDescription")}</p></div><div className="report-heading-actions"><label className="report-month-filter"><span>{t("month")}</span><input type="month" value={month} max={currentMonth} onChange={(event) => { if (/^\d{4}-(0[1-9]|1[0-2])$/.test(event.target.value)) onMonthChange(event.target.value); }} /></label><button className="button" onClick={() => window.print()}><Download size={13} />{t("export")}</button></div></div>
    <div className="report-grid">{values.map(({ title, value, icon: Icon, note }) => <section className="panel report-card" key={title}><div className="stat-top"><div className="panel-title">{t(title)}</div><div className="stat-icon" style={{ background: "#eaf2ee", color: "#52876f" }}><Icon size={15} /></div></div><div className="report-number">{loading ? "…" : value}</div><div className="report-note">{note}</div></section>)}</div>
    <div style={{ height: 14 }} />
    <section className="panel"><div className="panel-head"><div><div className="panel-title">{t("monthlyBorrowing")}</div><div className="panel-subtitle">{t("chartsNote")}</div></div></div><div style={{ height: 270, padding: "8px 18px 18px" }}><ResponsiveContainer width="100%" height="100%"><AreaChart data={localizeMonths(stats?.borrowingTrends || [])} margin={{ top: 10, right: 10, left: -15, bottom: 0 }}><CartesianGrid stroke="#f0f2f1" vertical={false} /><XAxis dataKey="month" tickLine={false} axisLine={false} tick={{ fill: "#a4abad", fontSize: 9 }} /><YAxis tickLine={false} axisLine={false} tick={{ fill: "#a4abad", fontSize: 9 }} /><Tooltip /><Area type="monotone" dataKey="borrowed" stroke="#518970" fill="#edf5ef" /><Area type="monotone" dataKey="returned" stroke="#d2a66a" fill="transparent" /></AreaChart></ResponsiveContainer></div></section>
  </>;
}

type LocalOperationsSettings = {
  defaultLoanDays: number;
  maxActiveLoans: number;
  gracePeriodDays: number;
  reservationApproval: "manual" | "automatic";
  overdueAlerts: boolean;
  pushNotifications: boolean;
  smsNotifications: boolean;
  emailNotifications: boolean;
  quietHoursStart: string;
  quietHoursEnd: string;
  ethiopianCalendar: boolean;
  currencyFormat: "ETB" | "BIRR";
  timezone: string;
};

const DEFAULT_LOCAL_OPERATIONS_SETTINGS: LocalOperationsSettings = {
  defaultLoanDays: 14,
  maxActiveLoans: 3,
  gracePeriodDays: 0,
  reservationApproval: "manual",
  overdueAlerts: true,
  pushNotifications: true,
  smsNotifications: true,
  emailNotifications: false,
  quietHoursStart: "21:00",
  quietHoursEnd: "07:00",
  ethiopianCalendar: true,
  currencyFormat: "ETB",
  timezone: "Africa/Addis_Ababa",
};

function readLocalOperationsSettings(): LocalOperationsSettings {
  const stored = localStorage.getItem("library-operations-settings");
  if (!stored) return { ...DEFAULT_LOCAL_OPERATIONS_SETTINGS };
  let value: unknown;
  try {
    value = JSON.parse(stored) as unknown;
  } catch {
    return { ...DEFAULT_LOCAL_OPERATIONS_SETTINGS };
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ...DEFAULT_LOCAL_OPERATIONS_SETTINGS };
  const source = value as Partial<LocalOperationsSettings>;
  const readNumber = (key: "defaultLoanDays" | "maxActiveLoans" | "gracePeriodDays", min: number, max: number) => {
    const candidate = source[key];
    return typeof candidate === "number" && Number.isInteger(candidate) && candidate >= min && candidate <= max
      ? candidate
      : DEFAULT_LOCAL_OPERATIONS_SETTINGS[key];
  };
  const readBoolean = (key: "overdueAlerts" | "pushNotifications" | "smsNotifications" | "emailNotifications" | "ethiopianCalendar") => {
    const candidate = source[key];
    return typeof candidate === "boolean" ? candidate : DEFAULT_LOCAL_OPERATIONS_SETTINGS[key];
  };
  const readTime = (key: "quietHoursStart" | "quietHoursEnd") => {
    const candidate = source[key];
    return typeof candidate === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(candidate)
      ? candidate
      : DEFAULT_LOCAL_OPERATIONS_SETTINGS[key];
  };
  return {
    defaultLoanDays: readNumber("defaultLoanDays", 1, 365),
    maxActiveLoans: readNumber("maxActiveLoans", 1, 100),
    gracePeriodDays: readNumber("gracePeriodDays", 0, 365),
    reservationApproval: source.reservationApproval === "automatic" ? "automatic" : "manual",
    overdueAlerts: readBoolean("overdueAlerts"),
    pushNotifications: readBoolean("pushNotifications"),
    smsNotifications: readBoolean("smsNotifications"),
    emailNotifications: readBoolean("emailNotifications"),
    quietHoursStart: readTime("quietHoursStart"),
    quietHoursEnd: readTime("quietHoursEnd"),
    ethiopianCalendar: readBoolean("ethiopianCalendar"),
    currencyFormat: source.currencyFormat === "BIRR" ? "BIRR" : "ETB",
    timezone: source.timezone === "UTC" ? "UTC" : "Africa/Addis_Ababa",
  };
}

function SettingsPage({ fields, loading, t, settings, libraryName, busy, onSave, onAdd, onEdit, onRemove, onChangeLanguage, onChangePassword, onUploadLogo, onNavigate }: {
  fields: FormField[]; loading: boolean; t: (key: string) => string; settings: LibrarySettings; busy: boolean;
  libraryName: string;
  onSave: (settings: LibrarySettings) => Promise<boolean>; onAdd: () => void;
  onEdit: (field: FormField) => void; onRemove: (id: string) => void;
  onChangeLanguage: (language: "en" | "am" | "om") => Promise<void>;
  onChangePassword: (currentPassword: string, newPassword: string) => Promise<boolean>;
  onUploadLogo: (file: File) => Promise<string>;
  onNavigate: (page: Page) => void;
}) {
  const [draft, setDraft] = useState(settings);
  const [operations, setOperations] = useState<LocalOperationsSettings>(readLocalOperationsSettings);
  const [operationsStatus, setOperationsStatus] = useState("");
  const [operationsError, setOperationsError] = useState("");
  const [settingsStatus, setSettingsStatus] = useState("");
  const [translations, setTranslations] = useState<{ key: string; english: string; amharic: string; oromo: string }[]>([]);
  const [translationError, setTranslationError] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordError, setPasswordError] = useState("");
  const [logoUploadError, setLogoUploadError] = useState("");
  const settingsTabs = ["general", "borrowing", "interface", "notifications", "security"] as const;
  const [activeSettingsTab, setActiveSettingsTab] = useState<(typeof settingsTabs)[number]>("general");
  const settingsTabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  useEffect(() => {
    setDraft(settings);
    const keys = new Set([...Object.keys(settings.englishText), ...Object.keys(settings.amharicText), ...Object.keys(settings.omText)]);
    keys.delete("footerNotice");
    setTranslations([...keys].map((key) => ({
      key,
      english: settings.englishText[key] || "",
      amharic: settings.amharicText[key] || "",
      oromo: settings.omText[key] || "",
    })));
  }, [settings]);

  async function save(event: FormEvent) {
    event.preventDefault();
    setSettingsStatus("");
    const englishText: Record<string, string> = settings.englishText.footerNotice
      ? { footerNotice: settings.englishText.footerNotice }
      : {};
    const amharicText: Record<string, string> = settings.amharicText.footerNotice
      ? { footerNotice: settings.amharicText.footerNotice }
      : {};
    const omText: Record<string, string> = settings.omText.footerNotice
      ? { footerNotice: settings.omText.footerNotice }
      : {};
    const keys = new Set<string>(["footerNotice"]);
    setTranslationError("");
    for (const row of translations) {
      const key = row.key.trim();
      if (!key && !row.english && !row.amharic && !row.oromo) continue;
      if (!key) {
        setTranslationError(t("translationKeyRequired"));
        return;
      }
      if (!/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(key) || keys.has(key)) {
        setTranslationError(`${t("translationKey")}: ${key}`);
        return;
      }
      keys.add(key);
      if (row.english) englishText[key] = row.english;
      if (row.amharic) amharicText[key] = row.amharic;
      if (row.oromo) omText[key] = row.oromo;
    }
    if (await onSave({ ...draft, englishText, amharicText, omText })) setSettingsStatus(t("settingsSaved"));
  }

  function saveOperations(event: FormEvent) {
    event.preventDefault();
    setOperationsError("");
    try {
      localStorage.setItem("library-operations-settings", JSON.stringify(operations));
      setOperationsStatus(t("localPreferencesSaved"));
    } catch (cause) {
      setOperationsError(cause instanceof Error ? cause.message : t("settingsSaveFailed"));
    }
  }

  function resetOperations() {
    setOperations({ ...DEFAULT_LOCAL_OPERATIONS_SETTINGS });
    setOperationsError("");
    try {
      localStorage.setItem("library-operations-settings", JSON.stringify(DEFAULT_LOCAL_OPERATIONS_SETTINGS));
      setOperationsStatus(t("settingsReset"));
    } catch (cause) {
      setOperationsError(cause instanceof Error ? cause.message : t("settingsSaveFailed"));
    }
  }

  async function savePassword(event: FormEvent) {
    event.preventDefault();
    setPasswordError("");
    if (newPassword !== confirmPassword) {
      setPasswordError(t("passwordMismatch"));
      return;
    }
    if (await onChangePassword(currentPassword, newPassword)) {
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
    }
  }

  async function uploadLogo(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setLogoUploadError("");
    try {
      const logoUrl = await onUploadLogo(file);
      setDraft((current) => ({ ...current, logoUrl }));
    } catch (error) {
      setLogoUploadError(error instanceof Error ? error.message : t("logoUploadError"));
    }
  }

  function navigateSettingsTabs(event: ReactKeyboardEvent<HTMLButtonElement>, index: number) {
    let nextIndex: number;
    if (event.key === "ArrowRight") nextIndex = (index + 1) % settingsTabs.length;
    else if (event.key === "ArrowLeft") nextIndex = (index - 1 + settingsTabs.length) % settingsTabs.length;
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = settingsTabs.length - 1;
    else return;
    event.preventDefault();
    setActiveSettingsTab(settingsTabs[nextIndex]);
    settingsTabRefs.current[nextIndex]?.focus();
  }

  return <div className="settings-page-layout">
    <section className="panel settings-form" aria-labelledby="admin-settings-welcome">
      <div className="settings-body">
        <div className="eyebrow">{libraryName} · {t("adminSettings")}</div>
        <h1 id="admin-settings-welcome" className="page-title">{t("welcome")} {libraryName}</h1>
        <p className="page-description">{t("welcomeSub")}</p>
      </div>
    </section>
    <nav className="admin-settings-tabs" role="tablist" aria-label={t("settingsSections")}>
      {settingsTabs.map((tab, index) => <button
        key={tab}
        ref={(element) => { settingsTabRefs.current[index] = element; }}
        type="button"
        id={`admin-settings-tab-${tab}`}
        className={`admin-settings-tab${activeSettingsTab === tab ? " active" : ""}`}
        role="tab"
        aria-selected={activeSettingsTab === tab}
        aria-controls="admin-settings-panel"
        tabIndex={activeSettingsTab === tab ? 0 : -1}
        onClick={() => setActiveSettingsTab(tab)}
        onKeyDown={(event) => navigateSettingsTabs(event, index)}
      >{t(`settingsTab${tab.charAt(0).toUpperCase()}${tab.slice(1)}`)}</button>)}
    </nav>
    <div id="admin-settings-panel" className="settings-tabpanel" role="tabpanel" aria-labelledby={`admin-settings-tab-${activeSettingsTab}`} tabIndex={0}>
      {activeSettingsTab === "general" && <div className="settings-grid settings-tab-content">
        <form className="panel settings-form settings-general-card" onSubmit={save}>
          <div className="panel-head"><div><div className="panel-title">{t("settings")}</div><div className="panel-subtitle">{t("settingsDescription")}</div></div><ShieldCheck size={16} color="#67957f" /></div>
          <div className="settings-body">
            <section className="settings-section">
              <h2 className="settings-section-title">{t("settingsGeneral")}</h2>
              <div className="form-grid">
                <FieldInput label={t("institutionName")} name="institution-name" value={draft.libraryName} onChange={(value) => setDraft({ ...draft, libraryName: value })} placeholder="Yeka D/M/K/Mihret School" required />
                <FieldInput label={t("finePerDay")} name="fine-per-day" type="number" step="0.01" min={0} value={String(draft.finePerDay)} onChange={(value) => setDraft({ ...draft, finePerDay: Number(value) })} required />
                <div className="field"><label htmlFor="settings-language">{t("language")}</label><select id="settings-language" className="select-control" value={draft.defaultLanguage} onChange={(event) => { const nextLanguage = event.target.value as "en" | "am" | "om"; setDraft({ ...draft, defaultLanguage: nextLanguage }); void onChangeLanguage(nextLanguage); }}><option value="en">{t("english")}</option><option value="am">{t("amharic")}</option><option value="om">{t("afaanOromo")}</option></select></div>
              </div>
            </section>
            <div className="settings-logo-row">
              <span className="settings-logo-preview">{secureFileUrl(draft.logoUrl) ? <img src={secureFileUrl(draft.logoUrl) || undefined} alt={t("institutionLogo")} /> : <LibraryBig size={20} />}</span>
              <div className="settings-logo-copy"><strong>{t("institutionLogo")}</strong><small>{t("logoUploadHelp")}</small></div>
              <label className="button settings-logo-upload">{t("uploadLogo")}<input type="file" accept="image/png,image/jpeg,image/webp" hidden disabled={busy} onChange={(event) => void uploadLogo(event)} /></label>
              <button type="button" className="button button-danger" disabled={busy || !draft.logoUrl} onClick={() => { setLogoUploadError(""); setDraft((current) => ({ ...current, logoUrl: "" })); }}>{t("removeLogo")}</button>
            </div>
            {logoUploadError && <div className="notice" role="alert">{logoUploadError}</div>}
            {draft.logoUrl !== settings.logoUrl && <p className="settings-upload-status">{t(draft.logoUrl ? "logoUploaded" : "logoRemoved")}</p>}
            {settingsStatus && <p className="settings-save-status" role="status">{settingsStatus}</p>}
            <div className="settings-actions"><button className="button button-primary" disabled={busy}><Check size={13} />{busy ? t("saving") : t("saveSettings")}</button></div>
          </div>
        </form>
      </div>}
      {activeSettingsTab === "borrowing" && <div className="settings-grid settings-tab-content">
        <form className="panel settings-form settings-operations-form" onSubmit={saveOperations}>
          <div className="panel-head"><div><div className="panel-title">{t("academicBorrowingRules")}</div><div className="panel-subtitle">{t("localPreferencesNote")}</div></div><BookOpen size={16} color="#67957f" /></div>
          <div className="settings-body">
            <div className="form-grid">
              <FieldInput label={t("defaultLoanDays")} name="default-loan-days" type="number" min={1} max={365} value={String(operations.defaultLoanDays)} onChange={(value) => setOperations({ ...operations, defaultLoanDays: Number(value) })} required />
              <FieldInput label={t("maxActiveLoans")} name="max-active-loans" type="number" min={1} max={100} value={String(operations.maxActiveLoans)} onChange={(value) => setOperations({ ...operations, maxActiveLoans: Number(value) })} required />
              <FieldInput label={t("gracePeriodDays")} name="grace-period-days" type="number" min={0} max={365} value={String(operations.gracePeriodDays)} onChange={(value) => setOperations({ ...operations, gracePeriodDays: Number(value) })} required />
              <label className="field"><span>{t("reservationApprovalPolicy")}</span><select className="select-control" value={operations.reservationApproval} onChange={(event) => setOperations({ ...operations, reservationApproval: event.target.value as LocalOperationsSettings["reservationApproval"] })}><option value="manual">{t("manualApproval")}</option><option value="automatic">{t("automaticApproval")}</option></select></label>
            </div>
            <div className="settings-actions"><button type="submit" className="button button-primary"><Check size={13} />{t("saveSettings")}</button></div>
          </div>
        </form>
        <section className="panel settings-custom-fields settings-grid-wide">
          <div className="panel-head"><div><div className="panel-title">{t("customForms")}</div><div className="panel-subtitle">{t("configureFields")}</div></div><button className="button button-primary" onClick={onAdd}><Plus size={13} />{t("addField")}</button></div>
          {loading ? <div className="loading-state">{t("loading")}</div> : fields.length ? <div className="table-wrap"><table className="data-table"><thead><tr><th>{t("id")}</th><th>{t("fieldLabel")}</th><th>{t("fieldType")}</th><th>{t("entity")}</th><th>{t("requiredField")}</th><th>{t("actions")}</th></tr></thead><tbody>{fields.map((field) => <tr key={field.id || field.key}><td>{field.id || field.key}</td><td>{i18n.language === "am" ? field.labelAm || field.label : field.label}</td><td>{t(`field${field.type.charAt(0).toUpperCase()}${field.type.slice(1)}`)}</td><td>{field.entity || "—"}</td><td>{field.required ? t("yes") : t("no")}</td><td><button className="row-action" onClick={() => onEdit(field)} aria-label={t("edit")}><Settings size={14} /></button><button className="row-action" onClick={() => onRemove(field.id || field.key)} aria-label={t("delete")}><Trash2 size={14} /></button></td></tr>)}</tbody></table></div> : <div className="empty-state">{t("noRecords")}</div>}
        </section>
      </div>}
      {activeSettingsTab === "interface" && <div className="settings-grid settings-tab-content">
        <form className="panel settings-form settings-general-card" onSubmit={save}>
          <div className="panel-head"><div><div className="panel-title">{t("interfaceText")}</div><div className="panel-subtitle">{t("interfaceTextHelp")}</div></div><Languages size={16} color="#67957f" /></div>
          <div className="settings-body">
            <div className="settings-translation-heading">
              <div><div className="panel-title">{t("interfaceText")}</div><div className="panel-subtitle">{t("interfaceTextHelp")}</div></div>
              <button type="button" className="button" onClick={() => setTranslations([...translations, { key: "", english: "", amharic: "", oromo: "" }])}><Plus size={13} />{t("addTranslation")}</button>
            </div>
            {translationError && <div className="notice" role="alert">{translationError}</div>}
            {translations.map((row, index) => <div className="settings-translation-row" key={index}>
              <FieldInput label={t("translationKey")} name={`translation-key-${index}`} value={row.key} onChange={(key) => setTranslations(translations.map((entry, rowIndex) => rowIndex === index ? { ...entry, key } : entry))} placeholder={t("translationKeyExample")} />
              <FieldInput label={t("english")} name={`translation-en-${index}`} value={row.english} onChange={(english) => setTranslations(translations.map((entry, rowIndex) => rowIndex === index ? { ...entry, english } : entry))} />
              <FieldInput label={t("amharic")} name={`translation-am-${index}`} value={row.amharic} onChange={(amharic) => setTranslations(translations.map((entry, rowIndex) => rowIndex === index ? { ...entry, amharic } : entry))} />
              <FieldInput label={t("afaanOromo")} name={`translation-om-${index}`} value={row.oromo} onChange={(oromo) => setTranslations(translations.map((entry, rowIndex) => rowIndex === index ? { ...entry, oromo } : entry))} />
              <button type="button" className="row-action translation-remove" aria-label={t("removeTranslation")} title={t("removeTranslation")} onClick={() => setTranslations(translations.filter((_, rowIndex) => rowIndex !== index))}><Trash2 size={14} /></button>
            </div>)}
            {settingsStatus && <p className="settings-save-status" role="status">{settingsStatus}</p>}
            <div className="settings-actions"><button className="button button-primary" disabled={busy}><Check size={13} />{busy ? t("saving") : t("saveSettings")}</button></div>
          </div>
        </form>
      </div>}
      {activeSettingsTab === "notifications" && <div className="settings-grid settings-tab-content">
        <form className="panel settings-form settings-operations-form" onSubmit={saveOperations}>
          <div className="panel-head"><div><div className="panel-title">{t("notificationsReminders")}</div><div className="panel-subtitle">{t("localPreferencesNote")}</div></div><Bell size={16} color="#67957f" /></div>
          <div className="settings-body">
            <div className="settings-toggle-grid">
              {([
                ["overdueAlerts", "overdueAlerts"], ["pushNotifications", "pushNotifications"],
                ["smsNotifications", "smsNotifications"], ["emailNotifications", "emailNotifications"],
              ] as const).map(([key, label]) => <label className="settings-toggle" key={key}><span>{t(label)}</span><input type="checkbox" checked={operations[key]} onChange={(event) => setOperations({ ...operations, [key]: event.target.checked })} /></label>)}
            </div>
            <div className="form-grid settings-quiet-hours">
              <FieldInput label={t("quietHoursStart")} name="quiet-hours-start" type="time" value={operations.quietHoursStart} onChange={(value) => setOperations({ ...operations, quietHoursStart: value })} />
              <FieldInput label={t("quietHoursEnd")} name="quiet-hours-end" type="time" value={operations.quietHoursEnd} onChange={(value) => setOperations({ ...operations, quietHoursEnd: value })} />
            </div>
            <div className="settings-actions"><button type="submit" className="button button-primary"><Check size={13} />{t("saveSettings")}</button></div>
          </div>
        </form>
        <form className="panel settings-form settings-operations-form" onSubmit={saveOperations}>
          <div className="panel-head"><div><div className="panel-title">{t("calendarRegionalFormat")}</div><div className="panel-subtitle">{t("localPreferencesNote")}</div></div><CalendarDays size={16} color="#67957f" /></div>
          <div className="settings-body">
            <div className="settings-toggle-grid">
              <label className="settings-toggle"><span>{t("ethiopianCalendarDisplay")}</span><input type="checkbox" checked={operations.ethiopianCalendar} onChange={(event) => setOperations({ ...operations, ethiopianCalendar: event.target.checked })} /></label>
            </div>
            <div className="form-grid">
              <label className="field"><span>{t("currencyFormat")}</span><select className="select-control" value={operations.currencyFormat} onChange={(event) => setOperations({ ...operations, currencyFormat: event.target.value as LocalOperationsSettings["currencyFormat"] })}><option value="ETB">ETB</option><option value="BIRR">ብር</option></select></label>
              <label className="field"><span>{t("timezone")}</span><select className="select-control" value={operations.timezone} onChange={(event) => setOperations({ ...operations, timezone: event.target.value })}><option value="Africa/Addis_Ababa">Africa/Addis_Ababa (EAT)</option><option value="UTC">UTC</option></select></label>
            </div>
            <div className="settings-actions"><button type="submit" className="button button-primary"><Check size={13} />{t("saveSettings")}</button></div>
          </div>
        </form>
        <section className="panel settings-form settings-operations-form">
          <div className="panel-head"><div><div className="panel-title">{t("backupExportSystemInfo")}</div><div className="panel-subtitle">{t("auditNote")}</div></div><ShieldCheck size={16} color="#67957f" /></div>
          <div className="settings-body settings-system-actions">
            <div><strong>{t("appVersion")}</strong><span>1.0.0</span></div>
            <button type="button" className="button" onClick={() => onNavigate("reports")}><FileText size={14} />{t("openPdfReports")}</button>
            <button type="button" className="button" onClick={() => onNavigate("videoReservations")}><Download size={14} />{t("openCsvExports")}</button>
            <button type="button" className="button" onClick={resetOperations}><RotateCcw size={14} />{t("resetLocalPreferences")}</button>
            {operationsStatus && <p className="settings-save-status" role="status">{operationsStatus}</p>}
            {operationsError && <p className="notice" role="alert">{operationsError}</p>}
          </div>
        </section>
      </div>}
      {activeSettingsTab === "security" && <div className="settings-grid settings-tab-content">
        <form className="panel settings-form" onSubmit={(event) => void savePassword(event)}>
          <div className="panel-head"><div><div className="panel-title">{t("changePassword")}</div><div className="panel-subtitle">{t("changePasswordHelp")}</div></div><KeyRound size={16} color="#67957f" /></div>
          <div className="settings-body">
            <div className="form-grid">
              <FieldInput label={t("currentPassword")} name="current-password" type="password" autoComplete="current-password" value={currentPassword} onChange={setCurrentPassword} required />
              <FieldInput label={t("newPassword")} name="new-password" type="password" autoComplete="new-password" value={newPassword} onChange={setNewPassword} minLength={6} required />
              <FieldInput label={t("confirmPassword")} name="confirm-password" type="password" autoComplete="new-password" value={confirmPassword} onChange={setConfirmPassword} minLength={6} required />
            </div>
            {passwordError && <div className="notice" role="alert">{passwordError}</div>}
            <div className="settings-actions"><button className="button button-primary" disabled={busy}><Check size={13} />{t("savePassword")}</button></div>
          </div>
        </form>
      </div>}
    </div>
  </div>;
}

export default App;
