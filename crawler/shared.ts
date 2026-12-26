// 収集の各スクリプトで共有する物（置き場・取得・結果の取り込み）
import { createHash } from "node:crypto";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { CompanyEntry, CompanyResult, JobsData, Opening } from "../src/types.ts";
import { DESIGN_KINDS, FLOW_KINDS, ROLES, type DesignKind } from "../src/types.ts";
import { fetchPage, isAllowed, pickDeepLinks, pickSubpages, sleep, type FetchedPage } from "./fetch.ts";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const COMPANIES_FILE = path.join(ROOT, "data/companies.json");
export const STATE_FILE = path.join(ROOT, "data/state.json");
export const OUT_FILE = path.join(ROOT, "public/data/jobs.json");
export const RULES_FILE = path.join(ROOT, "crawler/EXTRACTION_RULES.md");
export const SETTINGS_FILE = path.join(ROOT, "data/settings.json");
/** 収集の途中の物（git には入れない） */
export const WORK_DIR = path.join(ROOT, ".work");

export const MAX_SUBPAGES = 6; // 入口ページから辿る下のページの数
export const MAX_DEEP_PAGES = 20; // 下のページからさらに辿る、職種ごとの募集・応募の受付ページの数
export const MAX_CHARS_PER_PAGE = 60_000; // 1 ページから整理に回す文字数の上限
export const WAIT_MS = 1_500; // 同じサイトへの連続アクセスの間隔

/** 会社ごとの「最後に整理した時のページの中身」の hash */
export type State = Record<string, { hash: string }>;

export interface PromptPage {
  url: string;
  title: string;
  text: string;
}

export interface ExtractedOpening {
  title: string;
  type: Opening["type"];
  roles: Opening["roles"];
  designKinds?: string[];
  graduationYears: number[];
  applyStart: string;
  deadline: string;
  rounds?: { label: string; deadline: string }[];
  period: string;
  format: Opening["format"];
  location: string;
  summary: string;
  sourceUrl: string;
  flow?: Opening["flow"];
  flowSourceUrl?: string;
  flowNote?: string;
}

export interface ExtractedFlowStep {
  kind: string;
  label: string;
  roles?: string[];
}

export interface Extracted {
  digest: string;
  previous?: { text: string; sourceUrl: string } | null;
  conditions?: { salary?: number | null; salaryLabel?: string; holidays?: number | null; overtime?: number | null; sourceUrl: string } | null;
  openings: ExtractedOpening[];
}

export async function readJson<T>(file: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as T;
  } catch {
    return fallback;
  }
}

export async function writeJson(file: string, data: unknown) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(data, null, 2) + "\n", "utf8");
}

export const sha1 = (s: string) => createHash("sha1").update(s).digest("hex");
export const todayJst = () => new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);

export function parseArgs(argv: string[]) {
  return {
    force: argv.includes("--force"),
    only: argv.find((a) => a.startsWith("--only="))?.slice(7).split(",").filter(Boolean),
  };
}

export async function loadAll() {
  const { companies } = await readJson<{ companies: CompanyEntry[] }>(COMPANIES_FILE, { companies: [] });
  const state = await readJson<State>(STATE_FILE, {});
  const prev = await readJson<JobsData>(OUT_FILE, { updatedAt: null, model: null, companies: [] });
  const { targetGraduationYear } = await loadSettings();
  return { companies, state, prev, targetGraduationYear };
}

export interface CompanyList {
  $comment?: string;
  companies: CompanyEntry[];
}

export async function loadCompanyList(): Promise<CompanyList> {
  return readJson<CompanyList>(COMPANIES_FILE, { companies: [] });
}

/** companies.json を、1 社 1 行の読みやすい形で書き戻す */
export async function saveCompanyList(data: CompanyList) {
  const lines = data.companies.map((c) => "    " + JSON.stringify(c));
  const body =
    `{\n  "$comment": ${JSON.stringify(data.$comment ?? "")},\n  "companies": [\n` + lines.join(",\n") + `\n  ]\n}\n`;
  await writeFile(COMPANIES_FILE, body, "utf8");
}

export async function loadSettings() {
  return readJson<{ targetGraduationYear: number }>(SETTINGS_FILE, { targetGraduationYear: 2028 });
}

/** 会社の一覧の側（名前・タグ・URL・有効か）を、前回の結果に重ねる */
export function baseResult(c: CompanyEntry, old: CompanyResult | undefined): CompanyResult {
  return {
    lastChecked: null, lastChanged: null, error: null, digest: "", openings: [],
    ...old,
    id: c.id, name: c.name, tags: c.tags, url: c.url, enabled: c.enabled, note: c.note,
    links: c.links, logo: c.logo, locations: c.locations, site: c.site,
  };
}

/**
 * 入口ページと、新卒・インターンらしい下のページを取ってくる。
 * extra（会社に登録した新卒・インターンのページ）は必ず含める。
 */
export async function collectPages(startUrl: string, extra: string[] = []): Promise<FetchedPage[]> {
  if (!(await isAllowed(startUrl))) throw new Error("robots.txt で自動アクセスが禁止されている");
  const start = await fetchPage(startUrl);
  const pages = [start];
  const subs = [...new Set([...extra, ...pickSubpages(start, MAX_SUBPAGES)])]
    .filter((u) => u !== start.url && u !== startUrl)
    .slice(0, MAX_SUBPAGES + extra.length);
  const tryFetch = async (u: string) => {
    await sleep(WAIT_MS);
    try {
      if (!(await isAllowed(u))) return;
      const p = await fetchPage(u);
      if (!pages.some((x) => x.url === p.url)) pages.push(p);
    } catch (e) {
      console.warn(`    下のページを取れなかった ${u}: ${(e as Error).message}`);
    }
  };
  for (const sub of subs) await tryFetch(sub);
  // もう 1 段: 職種ごとの募集ページ・応募の受付サイト（締切の回が書かれていることが多い）
  const done = new Set([startUrl, ...subs, ...pages.map((p) => p.url)]);
  for (const deep of pickDeepLinks(pages, done, MAX_DEEP_PAGES)) await tryFetch(deep);
  return pages;
}

export function toPromptPages(pages: FetchedPage[]): PromptPage[] {
  return pages.map((p) => ({
    url: p.url,
    title: p.title,
    text: p.text.length > MAX_CHARS_PER_PAGE ? p.text.slice(0, MAX_CHARS_PER_PAGE) : p.text,
  }));
}

export function hashPages(pages: PromptPage[]): string {
  return sha1(pages.map((p) => p.url + "\n" + p.text).join("\n---\n"));
}

const DATE = /^(\d{4}-\d{2}-\d{2})?$/;
const TYPES = ["internship", "newgrad", "event", "other"];
const FORMATS = ["online", "onsite", "hybrid", "unknown"];

/** 整理した結果の形を確かめる。おかしな所を文で返す（無ければ空の配列） */
export function validateExtracted(x: unknown): string[] {
  const errs: string[] = [];
  const e = x as Extracted;
  if (!e || typeof e !== "object") return ["JSON のオブジェクトではない"];
  if (typeof e.digest !== "string") errs.push("digest が文字列ではない");
  if (e.conditions != null) {
    const k = e.conditions;
    if (typeof k.sourceUrl !== "string") errs.push("conditions.sourceUrl が文字列ではない");
    for (const [f, lo, hi] of [["salary", 100000, 2000000], ["holidays", 50, 200], ["overtime", 0, 200]] as const) {
      const v = k[f];
      if (v != null && (typeof v !== "number" || v < lo || v > hi)) errs.push(`conditions.${f} は ${lo}〜${hi} の数か null にする: ${v}`);
    }
  }
  if (e.previous != null && (typeof e.previous.text !== "string" || typeof e.previous.sourceUrl !== "string"))
    errs.push("previous は { text, sourceUrl } の形か null にする");
  if (!Array.isArray(e.openings)) return [...errs, "openings が配列ではない"];
  e.openings.forEach((o, i) => {
    const at = `openings[${i}]`;
    if (!o.title || typeof o.title !== "string") errs.push(`${at}.title が無い`);
    if (!TYPES.includes(o.type)) errs.push(`${at}.type が ${TYPES.join("/")} のどれでもない: ${o.type}`);
    if (!Array.isArray(o.roles) || o.roles.some((r) => !(ROLES as readonly string[]).includes(r)))
      errs.push(`${at}.roles に知らない職種がある: ${JSON.stringify(o.roles)}`);
    if (o.designKinds !== undefined && (!Array.isArray(o.designKinds) || o.designKinds.some((d) => !(DESIGN_KINDS as readonly string[]).includes(d))))
      errs.push(`${at}.designKinds は ${DESIGN_KINDS.join("/")} の配列にする: ${JSON.stringify(o.designKinds)}`);
    if (!Array.isArray(o.graduationYears) || o.graduationYears.some((y) => !Number.isInteger(y) || y < 2000 || y > 2100))
      errs.push(`${at}.graduationYears は西暦の整数の配列にする`);
    for (const k of ["applyStart", "deadline"] as const)
      if (typeof o[k] !== "string" || !DATE.test(o[k])) errs.push(`${at}.${k} は YYYY-MM-DD か空文字にする: ${o[k]}`);
    if (o.rounds !== undefined) {
      if (!Array.isArray(o.rounds)) errs.push(`${at}.rounds は配列にする`);
      else
        o.rounds.forEach((r, j) => {
          if (typeof r.label !== "string" || !r.label) errs.push(`${at}.rounds[${j}].label が無い`);
          if (typeof r.deadline !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(r.deadline))
            errs.push(`${at}.rounds[${j}].deadline は YYYY-MM-DD にする: ${r.deadline}`);
        });
    }
    for (const k of ["period", "location", "summary", "sourceUrl"] as const)
      if (typeof o[k] !== "string") errs.push(`${at}.${k} が文字列ではない`);
    if (!FORMATS.includes(o.format)) errs.push(`${at}.format が ${FORMATS.join("/")} のどれでもない: ${o.format}`);
    if (o.flow !== undefined) {
      if (!Array.isArray(o.flow)) errs.push(`${at}.flow は配列にする`);
      else
        o.flow.forEach((s, j) => {
          if (!(FLOW_KINDS as readonly string[]).includes(s.kind)) errs.push(`${at}.flow[${j}].kind が ${FLOW_KINDS.join("/")} のどれでもない: ${s.kind}`);
          if (typeof s.label !== "string" || !s.label) errs.push(`${at}.flow[${j}].label が無い`);
          if (s.roles !== undefined && (!Array.isArray(s.roles) || s.roles.some((r) => !(ROLES as readonly string[]).includes(r))))
            errs.push(`${at}.flow[${j}].roles に知らない職種がある`);
        });
    }
  });
  return errs;
}

/**
 * 締切が何回かある募集は、回を日付の順に並べ、deadline を今日以降でいちばん近い回にする
 * （全部過ぎていれば最後の回）。画面でも読み込む時に同じように決め直す。
 */
function withRounds(o: ExtractedOpening, today: string): Pick<Opening, "rounds" | "deadline"> {
  const rounds = [...new Map((o.rounds ?? []).map((r) => [r.deadline, { label: r.label.trim(), deadline: r.deadline }])).values()]
    .sort((a, b) => a.deadline.localeCompare(b.deadline));
  if (rounds.length < 2) return { rounds: undefined, deadline: o.deadline || rounds[0]?.deadline || "" };
  return { rounds, deadline: (rounds.find((r) => r.deadline >= today) ?? rounds.at(-1)!).deadline };
}

/**
 * 整理した結果を、会社の結果に取り込む（ID を振り、初めて見た日を引き継ぐ）。
 * 対象の卒業年（targetYear）向けと分かる募集だけを残す。
 */
export function mergeExtracted(
  result: CompanyResult,
  ex: Extracted,
  pageUrls: Set<string>,
  today: string,
  now: string,
  targetYear: number,
) {
  const oldOpenings = new Map(result.openings.map((o) => [o.id, o]));
  const seen = new Set<string>();
  const openings: Opening[] = [];
  let skipped = 0;
  for (const o of ex.openings) {
    if (!o.graduationYears.includes(targetYear)) {
      skipped++;
      continue;
    }
    const id = sha1(`${result.id}|${o.type}|${o.title.trim()}`).slice(0, 12);
    if (seen.has(id)) continue;
    seen.add(id);
    openings.push({
      ...o,
      title: o.title.trim(),
      id,
      companyId: result.id,
      roles: o.roles.length ? [...new Set(o.roles)] : ["other"],
      // デザイナーの区分は、デザイナー・エフェクトの募集の時だけ残す
      designKinds:
        o.designKinds?.length && o.roles.some((r) => r === "artist" || r === "effect")
          ? ([...new Set(o.designKinds)] as DesignKind[])
          : undefined,
      ...withRounds(o, today),
      sourceUrl: pageUrls.has(o.sourceUrl) ? o.sourceUrl : result.url,
      // 流れの出典は読んだページの中の URL に限る（無ければ募集のページ）
      flowSourceUrl: o.flow?.length ? (o.flowSourceUrl && pageUrls.has(o.flowSourceUrl) ? o.flowSourceUrl : undefined) : undefined,
      flowNote: o.flow?.length && o.flowNote ? o.flowNote : undefined,
      firstSeen: oldOpenings.get(id)?.firstSeen ?? today,
    });
  }
  const before = new Set(oldOpenings.keys());
  result.openings = openings;
  result.digest = ex.digest;
  // 待遇の数字も、読んだページに書かれていた時だけ残す（出典の無い数字は載せない）
  const k = ex.conditions;
  result.conditions =
    k && pageUrls.has(k.sourceUrl) && (k.salary != null || k.holidays != null || k.overtime != null)
      ? {
          ...(k.salary != null ? { salary: k.salary, salaryLabel: k.salaryLabel || undefined } : {}),
          ...(k.holidays != null ? { holidays: k.holidays } : {}),
          ...(k.overtime != null ? { overtime: k.overtime } : {}),
          sourceUrl: k.sourceUrl,
        }
      : undefined;
  // 前の年の動きは、ページから読めた時だけ残す（出典はそのページの URL に限る）
  result.previous =
    ex.previous?.text && pageUrls.has(ex.previous.sourceUrl) ? { text: ex.previous.text.trim(), sourceUrl: ex.previous.sourceUrl } : undefined;
  result.lastChanged = now;
  result.error = null;
  return {
    skipped,
    added: openings.filter((o) => !before.has(o.id)),
    removed: [...before].filter((id) => !seen.has(id)).map((id) => oldOpenings.get(id)!),
  };
}

export { sleep };
