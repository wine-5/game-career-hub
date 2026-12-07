import type { CSSProperties } from "react";
import type { CompanyResult, Opening, Role } from "../types.ts";
import { ROLE_LABEL } from "../types.ts";
import { ROLE_COLOR, currentRound, daysUntil, formatDate } from "../lib/util.ts";
import { Icon } from "./Icon.tsx";

/** 30 日以内の締切を時系列で並べる（上で選んだ職種・条件で絞った募集だけ） */
export function DeadlineRail({ items, companies, role }: {
  items: Opening[];
  companies: Map<string, CompanyResult>;
  role: Role | "all";
}) {
  const upcoming = items
    .map((o) => ({ o, d: daysUntil(o.deadline) }))
    .filter((x): x is { o: Opening; d: number } => x.d !== null && x.d >= 0 && x.d <= 30)
    .sort((a, b) => a.d - b.d)
    .slice(0, 12);
  const label = role === "all" ? "" : ROLE_LABEL[role];

  return (
    <aside className="rail">
      <h2 className="rail__title">
        <Icon name="clock" size={16} /> 締切が近い募集
        <small>{label ? `${label}・` : ""}30日以内</small>
      </h2>
      {upcoming.length === 0 ? (
        <p className="rail__empty">30日以内に締切の{label ? `${label}の` : ""}募集はありません。</p>
      ) : (
        <ol className="rail__list">
          {upcoming.map(({ o, d }) => (
            <li key={o.id} className={`rail__item ${d <= 3 ? "is-hot" : d <= 7 ? "is-warm" : ""}`}>
              <div className="rail__date">
                <b>{formatDate(o.deadline)}</b>
                <span>{d === 0 ? "今日まで" : `あと${d}日`}</span>
              </div>
              <a className="rail__body" href={o.sourceUrl} target="_blank" rel="noopener noreferrer">
                <span className="rail__company">{companies.get(o.companyId)?.name}</span>
                <span className="rail__name">{o.title}</span>
                {/* 締切が何回かある時は、何回目の締切かを出す */}
                {o.rounds && o.rounds.length > 1 && (
                  <span className="rail__round">{currentRound(o)?.label}の締切（全{o.rounds.length}回）</span>
                )}
                {/* 職種を選んでいない時は、どの職種の募集かを色の点で出す */}
                {role === "all" && o.roles.length > 0 && (
                  <span className="rail__roles">
                    {o.roles.filter((r) => r !== "other").map((r) => (
                      <span key={r} className="rail__role" style={{ "--role": ROLE_COLOR[r] } as CSSProperties}>{ROLE_LABEL[r]}</span>
                    ))}
                  </span>
                )}
              </a>
            </li>
          ))}
        </ol>
      )}
    </aside>
  );
}
