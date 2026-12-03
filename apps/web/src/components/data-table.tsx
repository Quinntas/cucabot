import { Button } from "@cucabot/ui/components/button";
import { Input } from "@cucabot/ui/components/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@cucabot/ui/components/table";
import { cn } from "@cucabot/ui/lib/utils";
import {
  type ColumnDef,
  type RowData,
  columnFilteringFeature,
  createFilteredRowModel,
  createPaginatedRowModel,
  createSortedRowModel,
  filterFn_includesString,
  globalFilteringFeature,
  rowPaginationFeature,
  rowSortingFeature,
  sortFn_alphanumeric,
  sortFn_basic,
  sortFn_datetime,
  sortFn_text,
  tableFeatures,
  useTable,
} from "@tanstack/react-table";
import { ArrowDown, ArrowUp, Search } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef } from "react";
import { TablePagination } from "#components/table-pagination";

/** Features shared by every dashboard table (client-side sort, search, pagination). */
export const dataTableFeatures = tableFeatures({
  rowSortingFeature,
  columnFilteringFeature,
  globalFilteringFeature,
  rowPaginationFeature,
  sortedRowModel: createSortedRowModel(),
  filteredRowModel: createFilteredRowModel(),
  paginatedRowModel: createPaginatedRowModel(),
  sortFns: {
    alphanumeric: sortFn_alphanumeric,
    text: sortFn_text,
    datetime: sortFn_datetime,
    basic: sortFn_basic,
  },
  filterFns: { includesString: filterFn_includesString },
});

export type DataTableFeatures = typeof dataTableFeatures;
export type DataTableColumn<TData extends RowData> = ColumnDef<DataTableFeatures, TData>;

export interface DataTableProps<TData extends RowData> {
  readonly data: ReadonlyArray<TData>;
  readonly columns: ReadonlyArray<DataTableColumn<TData>>;
  readonly searchPlaceholder?: string;
  readonly empty: ReactNode;
  readonly toolbar?: ReactNode;
  readonly pageSize?: number;
  /** Set to false on polling tables so background refreshes keep the current page. */
  readonly autoResetPageIndex?: boolean;
  /** Changing this key resets pagination to page 1 without remounting search or sort state. */
  readonly resetPageKey?: string;
}

/** TanStack Table v9 + shadcn table with search, sorting and pagination. */
export function DataTable<TData extends RowData>({
  data,
  columns,
  searchPlaceholder,
  empty,
  toolbar,
  pageSize = 10,
  autoResetPageIndex = true,
  resetPageKey,
}: DataTableProps<TData>) {
  // Query results and module-level columns are referentially stable; copying
  // inside memos keeps row models from being invalidated on every render.
  const rows = useMemo(() => [...data], [data]);
  const columnDefs = useMemo(() => [...columns], [columns]);
  const table = useTable({
    features: dataTableFeatures,
    columns: columnDefs,
    data: rows,
    globalFilterFn: "includesString",
    autoResetPageIndex,
    initialState: { pagination: { pageIndex: 0, pageSize } },
  });
  const pageCount = table.getPageCount();
  const pageIndex = table.state.pagination.pageIndex;
  const previousResetPageKey = useRef(resetPageKey);

  useEffect(() => {
    if (previousResetPageKey.current !== resetPageKey) {
      previousResetPageKey.current = resetPageKey;
      table.setPageIndex(0);
      return;
    }
    if (!autoResetPageIndex && pageCount > 0 && pageIndex >= pageCount) {
      table.setPageIndex(pageCount - 1);
    }
  }, [autoResetPageIndex, pageCount, pageIndex, resetPageKey, table]);

  const pageRows = table.getRowModel().rows;

  return (
    <div className="flex flex-col gap-3">
      {searchPlaceholder === undefined && toolbar === undefined ? null : (
        <div className="flex flex-wrap items-center gap-2">
          {searchPlaceholder === undefined ? null : (
            <div className="relative w-full max-w-xs">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                aria-label={searchPlaceholder}
                placeholder={searchPlaceholder}
                className="pl-8"
                value={String(table.state.globalFilter ?? "")}
                onChange={(event) => {
                  table.setGlobalFilter(event.target.value);
                  if (!autoResetPageIndex) {
                    table.setPageIndex(0);
                  }
                }}
              />
            </div>
          )}
          <div className="ml-auto flex items-center gap-2">{toolbar}</div>
        </div>
      )}
      <div className="overflow-hidden rounded-lg border bg-card">
        <Table>
          <TableHeader className="bg-muted/60">
            {table.getHeaderGroups().map((group) => (
              <TableRow key={group.id} className="hover:bg-transparent">
                {group.headers.map((header) => {
                  const sorted = header.column.getIsSorted();
                  return (
                    <TableHead key={header.id} className="h-10 px-4 text-xs font-medium">
                      {header.isPlaceholder ? null : header.column.getCanSort() ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="-ml-2 h-7 gap-1 px-2 text-xs font-medium text-muted-foreground hover:text-foreground"
                          onClick={(event) => {
                            header.column.getToggleSortingHandler()?.(event);
                            if (!autoResetPageIndex) {
                              table.setPageIndex(0);
                            }
                          }}
                        >
                          <table.FlexRender header={header} />
                          {sorted === "asc" ? <ArrowUp className="size-3" /> : null}
                          {sorted === "desc" ? <ArrowDown className="size-3" /> : null}
                        </Button>
                      ) : (
                        <table.FlexRender header={header} />
                      )}
                    </TableHead>
                  );
                })}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody>
            {pageRows.length === 0 ? (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={columns.length} className="p-6">
                  {empty}
                </TableCell>
              </TableRow>
            ) : (
              pageRows.map((row) => (
                <TableRow key={row.id}>
                  {row.getAllCells().map((cell) => (
                    <TableCell
                      key={cell.id}
                      className={cn("px-4 py-3 align-middle whitespace-normal")}
                    >
                      <table.FlexRender cell={cell} />
                    </TableCell>
                  ))}
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>
      <TablePagination
        pageIndex={pageIndex}
        pageCount={pageCount}
        rowCount={table.getRowCount()}
        pageSize={table.state.pagination.pageSize}
        onPageChange={(nextPageIndex) => table.setPageIndex(nextPageIndex)}
      />
    </div>
  );
}
