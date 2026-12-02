import {
  Pagination,
  PaginationButton,
  PaginationContent,
  PaginationEllipsis,
  PaginationItem,
} from "@cucabot/ui/components/pagination";
import { ChevronLeft, ChevronRight } from "lucide-react";

export function TablePagination({
  pageIndex,
  pageCount,
  rowCount,
  pageSize,
  onPageChange,
}: {
  readonly pageIndex: number;
  readonly pageCount: number;
  readonly rowCount: number;
  readonly pageSize: number;
  readonly onPageChange: (pageIndex: number) => void;
}) {
  if (pageCount <= 1) return null;

  const page = pageIndex + 1;
  const windowStart = Math.max(2, Math.min(page - 1, pageCount - 3));
  const pages =
    pageCount <= 5
      ? Array.from({ length: pageCount }, (_, index) => index + 1)
      : [1, windowStart, windowStart + 1, windowStart + 2, pageCount];

  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p aria-live="polite" className="text-xs text-muted-foreground tabular-nums">
        {pageIndex * pageSize + 1}–{Math.min(page * pageSize, rowCount)} of {rowCount}
      </p>
      <Pagination aria-label="Table pagination">
        <PaginationContent>
          <PaginationItem>
            <PaginationButton
              aria-label="Previous page"
              disabled={page === 1}
              onClick={() => onPageChange(pageIndex - 1)}
            >
              <ChevronLeft />
            </PaginationButton>
          </PaginationItem>
          {pages.map((number, index) => (
            <PaginationItem key={number} className="flex items-center gap-1">
              {number - (pages[index - 1] ?? 0) > 1 ? <PaginationEllipsis /> : null}
              <PaginationButton
                aria-label={`Page ${number}`}
                isActive={number === page}
                onClick={() => onPageChange(number - 1)}
              >
                {number}
              </PaginationButton>
            </PaginationItem>
          ))}
          <PaginationItem>
            <PaginationButton
              aria-label="Next page"
              disabled={page === pageCount}
              onClick={() => onPageChange(pageIndex + 1)}
            >
              <ChevronRight />
            </PaginationButton>
          </PaginationItem>
        </PaginationContent>
      </Pagination>
    </div>
  );
}
