import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { Robot } from "@phosphor-icons/react";
import { marketingFetch } from "../api";
import "./agent.css";

/** Slim bar at the top of every marketing page (owner only). Replaces the old floating button. */
export function AgentStrip() {
  const [pending, setPending] = useState<number | null>(null);
  const location = useLocation();
  useEffect(() => {
    let alive = true;
    marketingFetch<{ pending?: number }>("/api/agent").then((r) => { if (alive) setPending(Number(r.pending || 0)); }).catch(() => { if (alive) setPending(null); });
    return () => { alive = false; };
  }, [location.pathname]);
  const path = location.pathname.replace(/\/+$/, "");
  if (path === "/marketing" || path.startsWith("/marketing/agent")) return null;
  return (
    <Link to="/marketing/agent" className={`agent-strip${pending ? " has-pending" : ""}`}>
      <Robot size={18} weight="duotone" />
      <strong>مدير التسويق الذكي</strong>
      <span>{pending ? `${pending} اقتراح بانتظار موافقتك` : "لا توجد اقتراحات معلّقة"}</span>
      <em>فتح الصندوق</em>
    </Link>
  );
}
