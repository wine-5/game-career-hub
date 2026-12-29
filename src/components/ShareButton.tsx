import { useEffect, useState } from "react";
import { Icon } from "./Icon.tsx";

/** いまの絞り込みの付いた URL を共有する（スマホは共有メニュー、PC はコピー） */
export function ShareButton() {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(t);
  }, [copied]);

  const share = async () => {
    const { origin, pathname, hash } = window.location;
    // ログイン直後の URL に付く認証の情報は、共有する URL に入れない
    const url = origin + pathname + (hash.startsWith("#/") ? hash : "");
    if (typeof navigator.share === "function" && window.matchMedia("(pointer: coarse)").matches) {
      try {
        await navigator.share({ title: document.title, url });
        return;
      } catch (e) {
        // 利用者が閉じただけなら何もしない
        if (e instanceof DOMException && e.name === "AbortError") return;
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      window.prompt("この URL をコピーしてください", url);
    }
  };

  return (
    <button type="button" className="btn btn--ghost btn--sm" onClick={share} title="いまの絞り込みのまま開ける URL を共有する">
      <Icon name={copied ? "check" : "share"} size={14} />
      <span aria-live="polite">{copied ? "コピーしました" : "この条件を共有"}</span>
    </button>
  );
}
