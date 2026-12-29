// 絞り込みの条件を URL（#/?role=programmer&type=internship）に写し、その URL を開いた人に同じ画面を見せる。
import { useEffect, useRef } from "react";
import { DESIGN_KINDS, ROLES, type DesignKind, type Role } from "../types.ts";
import { DEFAULT_FILTERS, type Filters } from "../components/FilterBar.tsx";
import { HOLIDAY_STEPS, OVERTIME_STEPS, SALARY_STEPS, isConditionSort, type ConditionFilter } from "./conditions.ts";

/** 募集一覧の絞り込み一式 */
export interface HomeState {
  role: Role | "all";
  design: DesignKind | "all";
  filters: Filters;
}

const oneOf = <T extends string>(v: string | null, list: readonly T[]): T | null => list.find((x) => x === v) ?? null;
const step = (v: string | null, steps: number[]) => steps.find((n) => String(n) === v) ?? 0;

/** "#/companies?open=1" → { path: "companies", params }。条件が無ければ params は null */
export function parseHash(hash: string): { path: string; params: URLSearchParams | null } {
  const [path, query] = hash.replace(/^#\/?/, "").split("?");
  return { path, params: query ? new URLSearchParams(query) : null };
}

/** いまの URL に、この画面（path）の条件が付いていれば返す */
export function currentParams(path: string): URLSearchParams | null {
  const h = parseHash(window.location.hash);
  return h.path === path ? h.params : null;
}

export function readConditions(p: URLSearchParams): ConditionFilter {
  return {
    salaryMin: step(p.get("salary"), SALARY_STEPS),
    holidaysMin: step(p.get("holidays"), HOLIDAY_STEPS),
    overtimeMax: step(p.get("overtime"), OVERTIME_STEPS),
  };
}

export function writeConditions(p: URLSearchParams, f: ConditionFilter) {
  if (f.salaryMin) p.set("salary", String(f.salaryMin));
  if (f.holidaysMin) p.set("holidays", String(f.holidaysMin));
  if (f.overtimeMax) p.set("overtime", String(f.overtimeMax));
}

/** URL の条件を読む。書かれていない項目は、開いた人の前回の設定ではなく初期値にする */
export function readHome(p: URLSearchParams): HomeState {
  const sort = p.get("sort") ?? "";
  return {
    role: oneOf(p.get("role"), ROLES) ?? "all",
    design: oneOf(p.get("design"), DESIGN_KINDS) ?? "all",
    filters: {
      ...DEFAULT_FILTERS,
      ...readConditions(p),
      type: oneOf(p.get("type"), ["internship", "newgrad", "event"] as const) ?? "all",
      tag: p.get("tag") || "all",
      pref: p.get("pref") || "all",
      query: p.get("q") ?? "",
      onlyNew: p.get("new") === "1",
      showClosed: p.get("closed") === "1",
      sort: sort === "new" || sort === "company" || isConditionSort(sort) ? sort : DEFAULT_FILTERS.sort,
    },
  };
}

/** 初期値と違う項目だけを書く（URL を短くするため） */
export function writeHome({ role, design, filters: f }: HomeState): string {
  const p = new URLSearchParams();
  if (role !== "all") p.set("role", role);
  if (role === "artist" && design !== "all") p.set("design", design);
  if (f.type !== "all") p.set("type", f.type);
  if (f.pref !== "all") p.set("pref", f.pref);
  if (f.tag !== "all") p.set("tag", f.tag);
  if (f.query.trim()) p.set("q", f.query.trim());
  writeConditions(p, f);
  if (f.onlyNew) p.set("new", "1");
  if (f.showClosed) p.set("closed", "1");
  if (f.sort !== DEFAULT_FILTERS.sort) p.set("sort", f.sort);
  return p.toString();
}

function replaceHash(path: string, query: string) {
  const { hash } = window.location;
  // ログインから戻った直後の #access_token=... は消さない
  if (hash && !hash.startsWith("#/")) return;
  const next = `#/${path}${query ? `?${query}` : ""}`;
  if (hash === next || (!hash && next === "#/")) return;
  try {
    window.history.replaceState(window.history.state, "", next);
  } catch {
    /* 短い間に書き換えすぎると断るブラウザがある。次の変更で追いつく */
  }
}

/**
 * 条件が変わるたびに URL へ写し、条件付きの URL へ移ったら onRead で画面へ反映する。
 * active が false の間（別の画面を見ている間）は URL を書き換えない。
 */
export function useFilterUrl(path: string, query: string, active: boolean, onRead: (p: URLSearchParams) => void) {
  const latest = useRef({ query, onRead });
  latest.current = { query, onRead };

  useEffect(() => {
    if (active) replaceHash(path, query);
  }, [path, query, active]);

  useEffect(() => {
    const on = (e: HashChangeEvent) => {
      // location は先に書き換わっていることがあるので、移った先の URL を見る
      const h = parseHash(new URL(e.newURL).hash);
      if (h.path !== path) return;
      if (h.params) latest.current.onRead(h.params);
      else replaceHash(path, latest.current.query);
    };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, [path]);
}
