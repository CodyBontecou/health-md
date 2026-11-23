import { formatAgentDataUtcInstant, parseAgentDataStoredDate } from "../domain/agent-data-time.js";

const firstCalendarDay = parseAgentDataStoredDate("-262143-01-01")!.days;
const lastCalendarDay = parseAgentDataStoredDate("+262142-12-31")!.days;

function formatCalendarDay(days: bigint): string | undefined {
  if (days < firstCalendarDay || days > lastCalendarDay) return;
  const midnight = formatAgentDataUtcInstant({ seconds: days * 86_400n, nanos: 0 });
  return midnight.slice(0, midnight.indexOf("T"));
}

export interface DirectDateOptions {
  readonly yesterday?: boolean;
  readonly last?: number;
  readonly from?: string;
  readonly to?: string;
  readonly all?: boolean;
}

export type DirectV1DateSelection =
  | { readonly allAvailable: Readonly<Record<string, never>> }
  | { readonly exact: { readonly start: string; readonly end: string } };

export type DirectV2DateSelection =
  | { readonly type: "all_available" }
  | { readonly type: "exact"; readonly start_date: string; readonly end_date: string };

export class DirectDateSelectionError extends Error {
  readonly code = "healthmd_invalid_arguments";
}

/** Resolve CLI date options against the caller's local calendar day. */
export function resolveDirectDateSelection(options: DirectDateOptions, localToday: string): DirectV1DateSelection {
  const { from, to, last } = options;
  if ((from === undefined) !== (to === undefined)) {
    throw new DirectDateSelectionError("--from and --to must be provided together");
  }
  const selected = Number(options.all === true) + Number(options.yesterday === true)
    + Number(last !== undefined) + Number(from !== undefined);
  if (selected !== 1) {
    throw new DirectDateSelectionError("choose exactly one date range: --yesterday, --last, --from/--to, or --all");
  }
  if (options.all) return { allAvailable: {} };
  if (from !== undefined && to !== undefined) {
    const start = parseAgentDataStoredDate(from);
    if (start === undefined) throw new DirectDateSelectionError("--from must be YYYY-MM-DD");
    const end = parseAgentDataStoredDate(to);
    if (end === undefined) throw new DirectDateSelectionError("--to must be YYYY-MM-DD");
    if (start.days > end.days) throw new DirectDateSelectionError("--from must not be after --to");
    return { exact: { start: start.text, end: end.text } };
  }

  if (last === 0) throw new DirectDateSelectionError("--last must be greater than zero");
  if (last !== undefined && (!Number.isInteger(last) || last < 0 || last > 0xffffffff)) {
    throw new DirectDateSelectionError("--last is outside the supported calendar");
  }
  const today = parseAgentDataStoredDate(localToday);
  if (today === undefined) throw new DirectDateSelectionError("invalid local calendar date");
  const start = formatCalendarDay(today.days - BigInt(last ?? 1));
  if (start === undefined) {
    throw new DirectDateSelectionError(last === undefined
      ? "date range is outside the supported calendar" : "--last is outside the supported calendar");
  }
  const end = formatCalendarDay(today.days - 1n);
  if (end === undefined) throw new DirectDateSelectionError("date range is outside the supported calendar");
  return { exact: { start, end } };
}

export function projectDirectV2DateSelection(selection: DirectV1DateSelection): DirectV2DateSelection {
  if ("allAvailable" in selection) return { type: "all_available" };
  return { type: "exact", start_date: selection.exact.start, end_date: selection.exact.end };
}
