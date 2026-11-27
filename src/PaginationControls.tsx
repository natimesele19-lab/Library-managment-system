import { ChevronLeft, ChevronRight } from "lucide-react";

export function PaginationControls({ total, page, pageSize, onPageChange, onPageSizeChange, t }: {
  total: number;
  page: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
  t: (key: string) => string;
}) {
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const currentPage = Math.min(Math.max(1, page), pageCount);
  const start = total === 0 ? 0 : (currentPage - 1) * pageSize + 1;
  const end = Math.min(currentPage * pageSize, total);
  const visiblePages = Array.from({ length: pageCount }, (_, index) => index + 1)
    .filter((number) => number === 1 || number === pageCount || Math.abs(number - currentPage) <= 1);

  return <div className="pagination-bar">
    <span className="pagination-range">{t("showingRange").replace("{{start}}", String(start)).replace("{{end}}", String(end)).replace("{{total}}", String(total))}</span>
    <div className="pagination-controls">
      <label className="pagination-size"><span>{t("rowsPerPage")}</span>
        <select className="select-control" aria-label={t("rowsPerPage")} value={pageSize}
          onChange={(event) => onPageSizeChange(Number(event.target.value))}>
          {[10, 25, 50].map((size) => <option key={size} value={size}>{size}</option>)}
        </select>
      </label>
      <div className="pagination-pages" aria-label={t("pagination")}>
        <button type="button" className="pagination-button" aria-label={t("previousPage")} disabled={currentPage <= 1}
          onClick={() => onPageChange(currentPage - 1)}><ChevronLeft size={14} /></button>
        {visiblePages.map((number, index) => <span className="pagination-page-group" key={number}>
          {index > 0 && number - visiblePages[index - 1] > 1 && <span className="pagination-ellipsis">…</span>}
          <button type="button" className={`pagination-button ${number === currentPage ? "active" : ""}`}
            aria-label={`${t("page")} ${number}`} aria-current={number === currentPage ? "page" : undefined}
            onClick={() => onPageChange(number)}>{number}</button>
        </span>)}
        <button type="button" className="pagination-button" aria-label={t("nextPage")} disabled={currentPage >= pageCount}
          onClick={() => onPageChange(currentPage + 1)}><ChevronRight size={14} /></button>
      </div>
    </div>
  </div>;
}
