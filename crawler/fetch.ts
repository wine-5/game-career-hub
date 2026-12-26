// ページの取得・robots.txt の確認・本文の取り出し
import * as cheerio from "cheerio";
import robotsParser from "robots-parser";

export const USER_AGENT =
  "GameCareerHubBot/0.1 (+https://github.com/wine-5/game-career-hub)";

const robotsCache = new Map<string, ReturnType<typeof robotsParser> | null>();

async function getRobots(url: URL) {
  const key = url.origin;
  if (robotsCache.has(key)) return robotsCache.get(key)!;
  const robotsUrl = `${url.origin}/robots.txt`;
  try {
    const res = await fetch(robotsUrl, {
      headers: { "User-Agent": USER_AGENT },
      signal: AbortSignal.timeout(15_000),
    });
    const robots = res.ok ? robotsParser(robotsUrl, await res.text()) : null;
    robotsCache.set(key, robots);
    return robots;
  } catch {
    robotsCache.set(key, null);
    return null;
  }
}

export async function isAllowed(rawUrl: string): Promise<boolean> {
  const url = new URL(rawUrl);
  const robots = await getRobots(url);
  // robots.txt が無い・読めないときは許可とみなす（一般的な解釈）
  return robots ? robots.isAllowed(rawUrl, USER_AGENT) !== false : true;
}

export interface FetchedPage {
  url: string;
  title: string;
  text: string;
  links: { href: string; text: string }[];
  /** 取得したままの HTML（アイコンや見出しを探すときに使う） */
  html: string;
}

export async function fetchPage(rawUrl: string): Promise<FetchedPage> {
  const res = await fetch(rawUrl, {
    headers: { "User-Agent": USER_AGENT, "Accept-Language": "ja,en;q=0.5" },
    redirect: "follow",
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const type = res.headers.get("content-type") ?? "";
  if (!type.includes("html")) throw new Error(`HTML ではない (${type})`);
  const html = await res.text();
  const finalUrl = res.url || rawUrl;
  const $ = cheerio.load(html);

  const links: FetchedPage["links"] = [];
  $("a[href]").each((_, el) => {
    const href = $(el).attr("href");
    if (!href || href.startsWith("#") || href.startsWith("javascript:")) return;
    try {
      const abs = new URL(href, finalUrl);
      abs.hash = "";
      // 画像だけのリンクは alt を文字として使う
      const text = $(el).text().replace(/\s+/g, " ").trim() || ($(el).find("img[alt]").attr("alt") ?? "").trim();
      links.push({ href: abs.toString(), text });
    } catch {
      /* 壊れた URL は無視 */
    }
  });

  $("script, style, noscript, svg, iframe, header nav, footer").remove();
  const title = $("title").first().text().trim();
  // ブロック要素の境目で改行を入れてから空白を詰める
  $("br, p, div, li, h1, h2, h3, h4, h5, h6, tr, dt, dd, section, article").each((_, el) => {
    $(el).append("\n");
  });
  const text = $("body")
    .text()
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n");

  return { url: finalUrl, title, text, links, html };
}

const KEYWORDS =
  /新卒|新卒採用|インターン|intern|graduate|fresh|newgrad|new-grad|entry|エントリー|募集要項|職種|選考|説明会|学生|キャリア採用以外/i;
const SKIP = /\.(pdf|jpg|jpeg|png|gif|zip|mp4)$|mailto:|tel:|twitter\.com|x\.com|facebook\.com|youtube\.com|instagram\.com|linkedin\.com/i;

/**
 * 入口ページから、新卒・インターンに関係しそうな下のページを選ぶ。
 * 同じホストの物だけ。言葉が多く当たる物から順に max 件。
 */
export function pickSubpages(page: FetchedPage, max: number): string[] {
  const base = new URL(page.url);
  const scored = new Map<string, number>();
  for (const l of page.links) {
    if (SKIP.test(l.href)) continue;
    let u: URL;
    try {
      u = new URL(l.href);
    } catch {
      continue;
    }
    if (u.host !== base.host || u.toString() === page.url) continue;
    let score = 0;
    if (KEYWORDS.test(l.text)) score += 2;
    if (KEYWORDS.test(u.pathname)) score += 1;
    if (/中途|career(?!.*fresh)/i.test(l.text)) score -= 2;
    if (score <= 0) continue;
    scored.set(u.toString(), Math.max(score, scored.get(u.toString()) ?? 0));
  }
  return [...scored.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, max)
    .map(([u]) => u);
}

/** 会社が使う応募の受付サイト（ATS）。職種ごとの募集ページ・締切の回はここに書かれていることが多い */
const ATS_HOSTS =
  /(^|\.)(snar\.jp|hrmos\.co|herp\.careers|i-webs\.jp|i-web\.jpn\.com|axol\.jp|talentio\.com|jobcan\.jp|lever\.co|greenhouse\.io|smartrecruiters\.com|workable\.com|recruiterbox\.com|e2r\.jp|miws\.jp|saiyo\.page|jposting\.net|airwork\.net|en-gage\.net|ashbyhq\.com|teamtailor\.com|n-ats\.hrmos\.co|bizreach\.biz|recop\.jp|sonar-ats\.jp|job-gear\.jp)$/i;
/** 規約で自動取得が禁止されている就活ナビサイトなど（辿らない） */
const NAVI_HOSTS =
  /(^|\.)(mynavi\.jp|rikunabi\.com|onecareer\.jp|gaishishukatsu\.com|offerbox\.jp|wantedly\.com|career-tasu\.jp|unistyleinc\.com|goodfind\.jp|labbase\.jp|type\.jp|doda\.jp|en-japan\.com|indeed\.com|levtech\.jp|supporterz\.jp|bizreach\.jp|green-japan\.com|cgworld\.jp|gamebiz\.jp)$/i;
/** 応募の受付サイトのうち、規約で機械的な取得が禁止されている求人検索の側（会社ごとの herp.careers/v1/ とは別） */
const NAVI_PATHS = /^herp\.careers\/careers(\/|$)/i;
/** 社員インタビュー・ニュースなど、募集の日付が書かれていないページ */
const NOT_OPENING = /interview|voice|people|member|staff|news|blog|column|topics|coworker|story|message|environment|benefit|welfare|privacy|policy|faq|company\/|about\/|ir\/|works\/|products?\//i;
/** 職種名・卒業年など、職種ごとの募集ページらしい言葉 */
const ROLE_WORDS =
  /プログラマ|エンジニア|デザイナ|アーティスト|プランナ|ゲームデザイナ|エフェクト|アニメーター|モデラ|ディレクタ|サウンド|企画|職種|募集要項|エントリー|応募|20\d\d|2[789]卒|新卒|インターン/i;

/**
 * 取ったページの中から、職種ごとの募集ページ・応募の受付ページ（締切の回が書かれていることが多い）を選ぶ。
 * - 応募の受付サイト（ATS）は別のホストでも辿る
 * - 同じホストは、職種名・募集の言葉が当たる物だけ
 * - 就活ナビサイト・インタビュー・ニュースは辿らない
 */
export function pickDeepLinks(pages: FetchedPage[], done: Set<string>, max: number): string[] {
  const scored = new Map<string, number>();
  for (const page of pages) {
    const host = new URL(page.url).host;
    for (const l of page.links) {
      if (SKIP.test(l.href) || done.has(l.href)) continue;
      let u: URL;
      try {
        u = new URL(l.href);
      } catch {
        continue;
      }
      if (!/^https?:$/.test(u.protocol) || NAVI_HOSTS.test(u.host) || NAVI_PATHS.test(u.host + u.pathname)) continue;
      if (/^(募集|受付|イベント|開催)終了/.test(l.text)) continue;
      if (/中途|キャリア採用|career(?!.*(fresh|graduate|new))/i.test(l.text)) continue;
      const ats = ATS_HOSTS.test(u.host);
      if (!ats && (u.host !== host || NOT_OPENING.test(u.pathname))) continue;
      let score = 0;
      if (ats) score += 3;
      if (ROLE_WORDS.test(l.text)) score += 2;
      if (/^(募集中|受付中)/.test(l.text)) score += 3;
      if (KEYWORDS.test(u.pathname + u.search)) score += 1;
      if (!ats && score < 2) continue;
      scored.set(u.toString(), Math.max(score, scored.get(u.toString()) ?? 0));
    }
  }
  return [...scored.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, max)
    .map(([u]) => u);
}

export const sleep =(ms: number) => new Promise((r) => setTimeout(r, ms));
