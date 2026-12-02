import { useEffect, useState } from 'react';

export const PAGE_SIZE = 50;

// Shows a long list 50 at a time. Filters, search and Export still cover
// every record; only what's drawn on screen is limited. Goes back to page 1
// whenever `resetKey` changes (e.g. the filters).
export function usePaged(list, resetKey) {
  const [page, setPage] = useState(1);
  useEffect(() => {
    setPage(1);
  }, [resetKey]);
  const pages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
  const current = Math.min(page, pages);
  const start = (current - 1) * PAGE_SIZE;
  return { rows: list.slice(start, start + PAGE_SIZE), page: current, pages, setPage, start, total: list.length };
}

export function Pager({ paged, noun = 'records' }) {
  const { page, pages, setPage, start, rows, total } = paged;
  if (total <= PAGE_SIZE) return null;
  const go = (p) => {
    setPage(p);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  return (
    <div className="pager" data-testid="pager">
      <span className="pager-count">
        {start + 1}–{start + rows.length} of {total} {noun}
      </span>
      <div className="pager-buttons">
        <button className="btn btn-sm" type="button" disabled={page <= 1} onClick={() => go(1)} title="First page">
          «
        </button>
        <button className="btn btn-sm" type="button" disabled={page <= 1} onClick={() => go(page - 1)}>
          ‹ Previous
        </button>
        <span className="pager-page">
          Page {page} of {pages}
        </span>
        <button className="btn btn-sm" type="button" disabled={page >= pages} onClick={() => go(page + 1)}>
          Next ›
        </button>
        <button className="btn btn-sm" type="button" disabled={page >= pages} onClick={() => go(pages)} title="Last page">
          »
        </button>
      </div>
    </div>
  );
}
