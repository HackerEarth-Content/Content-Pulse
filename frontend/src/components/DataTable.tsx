import { useMemo, useState } from "react";
import type { ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { num } from "../format";
import { EmptyState } from "./ui";
import { Icon } from "./Icon";

export interface Column<T> {
  key: string;
  header: ReactNode;
  cell: (row: T) => ReactNode;
  /** Makes the column sortable. Nulls always sort last. */
  sortValue?: (row: T) => string | number | null | undefined;
  /** Right-aligned, tabular figures. */
  numeric?: boolean;
  className?: string;
}

type Dir = "ascending" | "descending";

/** A sortable, paginated table with a real empty state.
 *
 *     <DataTable rows={members} rowKey={(m) => m.id}
 *       columns={[{ key: "name", header: "Person", cell: (m) => m.name, sortValue: (m) => m.name },
 *                 { key: "effort", header: "Effort", numeric: true, cell: (m) => duration(m.mins), sortValue: (m) => m.mins }]}
 *       defaultSort={{ key: "effort", dir: "descending" }}
 *       rowHref={(m) => `/members/${m.id}`} />
 *
 * With `rowHref`, the first cell is a real link (keyboard/middle-click work)
 * and the whole row is clickable. Sorting is client-side over `rows`. */
export function DataTable<T>({
  rows,
  columns,
  rowKey,
  defaultSort,
  pageSize = 25,
  empty = { title: "Nothing to show" },
  rowHref,
  caption,
  stickyFirst = false,
  capped = false,
}: {
  rows: T[];
  columns: Column<T>[];
  rowKey: (row: T) => string | number;
  defaultSort?: { key: string; dir: Dir };
  /** 0 disables paging. */
  pageSize?: number;
  empty?: { title: string; hint?: string };
  rowHref?: (row: T) => string | null | undefined;
  caption?: string;
  stickyFirst?: boolean;
  capped?: boolean;
}) {
  const navigate = useNavigate();
  const [sort, setSort] = useState<{ key: string; dir: Dir } | null>(defaultSort ?? null);
  const [page, setPage] = useState(0);

  const sorted = useMemo(() => {
    const col = sort && columns.find((c) => c.key === sort.key);
    if (!col?.sortValue) return rows;
    const sign = sort!.dir === "ascending" ? 1 : -1;
    return [...rows].sort((a, b) => {
      const x = col.sortValue!(a);
      const y = col.sortValue!(b);
      if (x === y) return 0;
      if (x === null || x === undefined) return 1;
      if (y === null || y === undefined) return -1;
      return (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y))) * sign;
    });
  }, [rows, columns, sort]);

  if (rows.length === 0) return <EmptyState title={empty.title} hint={empty.hint} />;

  const pages = pageSize > 0 ? Math.ceil(sorted.length / pageSize) : 1;
  const current = Math.min(page, pages - 1);
  const visible = pageSize > 0 ? sorted.slice(current * pageSize, (current + 1) * pageSize) : sorted;

  const toggle = (key: string) => {
    setPage(0);
    setSort((s) =>
      s?.key === key ? { key, dir: s.dir === "ascending" ? "descending" : "ascending" } : { key, dir: "descending" }
    );
  };

  return (
    <div className={`table-scroll${capped ? " table-scroll--capped" : ""}${stickyFirst ? " sticky-col" : ""}`}>
      <table>
        {caption ? <caption className="visually-hidden">{caption}</caption> : null}
        <thead>
          <tr>
            {columns.map((c) => {
              const dir = sort?.key === c.key ? sort.dir : undefined;
              const cls = [c.numeric ? "num" : "", c.className ?? ""].filter(Boolean).join(" ") || undefined;
              return c.sortValue ? (
                <th key={c.key} className={cls} aria-sort={dir ?? "none"} scope="col">
                  <button type="button" className="th-sort" onClick={() => toggle(c.key)}>
                    {c.header}
                    <Icon
                      name={dir === "ascending" ? "chevron-up" : dir === "descending" ? "chevron-down" : "sort"}
                      size={12}
                    />
                  </button>
                </th>
              ) : (
                <th key={c.key} className={cls} scope="col">
                  {c.header}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {visible.map((row) => {
            const href = rowHref?.(row) ?? null;
            return (
              <tr
                key={rowKey(row)}
                className={href ? "row-link" : undefined}
                onClick={
                  href
                    ? (e) => {
                        if ((e.target as HTMLElement).closest("a,button,input,select,textarea,label")) return;
                        navigate(href);
                      }
                    : undefined
                }
              >
                {columns.map((c, i) => (
                  <td key={c.key} className={[c.numeric ? "num" : "", c.className ?? ""].filter(Boolean).join(" ") || undefined}>
                    {href && i === 0 ? <Link to={href}>{c.cell(row)}</Link> : c.cell(row)}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
      {pages > 1 ? (
        <div className="table-foot">
          <span>
            {num(current * pageSize + 1)}–{num(Math.min(sorted.length, (current + 1) * pageSize))} of {num(sorted.length)}
          </span>
          <span style={{ display: "flex", gap: 4 }}>
            <button type="button" className="btn-quiet" aria-label="Previous page" disabled={current === 0} onClick={() => setPage(current - 1)}>
              <Icon name="chevron-left" />
            </button>
            <button type="button" className="btn-quiet" aria-label="Next page" disabled={current >= pages - 1} onClick={() => setPage(current + 1)}>
              <Icon name="chevron-right" />
            </button>
          </span>
        </div>
      ) : null}
    </div>
  );
}
