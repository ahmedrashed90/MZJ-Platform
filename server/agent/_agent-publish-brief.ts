import { getSql } from "../_db.js";
import { getBulkPublishSettings, defaultPublishTimeFor } from "../_marketing-bulkpublish-settings.js";
import { isStoryType } from "./_agent-publishfix.js";
import { publishTypeFullLabel } from "../../shared/marketing-publish-kinds.js";

/**
 * Daily publishing brief (read-only, no Claude call): every agenda post due on a Riyadh day with its state,
 * actual scheduled time and the problems that would stop it from publishing. Shared by the manager's
 * publish_readiness tool, the "بيان نشر اليوم" panel and the morning notification.
 */
export type BriefRow = {
  plan_no: string; task_no: string; idea: string; date: string; platform: string; post_type: string;
  state: string; time: string | null; time_source: "scheduled" | "expected" | null; issues: string[]; ok: boolean; published: boolean; post_url: string | null;
  link: "recorded" | "missing" | "pending" | "none"; link_source: "auto" | "manual" | null; manual: boolean; timing: "on_time" | "late" | "upcoming";
};
export type Brief = { from: string; to: string; checked: number; published: number; waiting: number; problems: number; late: number; missingLinks: number; rows: BriefRow[] };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function dateOrNull(value: unknown) { const s = String(value ?? "").trim(); return DATE_RE.test(s) ? s : null; }
/** Publishing windows (Riyadh): 9:00–12:00 and 15:00–21:00 (nothing after 21:00). */
export function inPublishHours(hhmm: string | null | undefined) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(hhmm || "")); if (!m) return false;
  const mins = Number(m[1]) * 60 + Number(m[2]);
  return (mins >= 540 && mins <= 720) || (mins >= 900 && mins <= 1260);
}

export async function publishBrief(input: { from?: unknown; to?: unknown; limit?: number } = {}): Promise<Brief> {
  const sql = getSql();
  const from = dateOrNull(input.from), to = dateOrNull(input.to);
  const limit = Math.max(1, Math.min(300, Math.floor(Number(input.limit) || 150)));
  const rows = await sql<any[]>`
    select p.plan_no, t.task_no, i.idea_name, i.media_kind, l.scheduled_on::text as scheduled_on, pf.name as platform, pf.code as platform_code, pt.name as post_type,
      coalesce(l.caption,'') as caption, coalesce(l.hashtags,'') as hashtags, coalesce(l.manual_post_url,'') as manual_url,
      exists(select 1 from marketing.work_item_files f join marketing.files m on m.id=f.file_id
        where f.item_id=l.product_id and f.category='final' and m.status='ready') as final_file_ready,
      s.status as schedule_status, s.publish_options->>'publishTime' as publish_time,
      coalesce(s.publish_options->>'autoPublish','')='true' as auto_publish, coalesce(s.publish_options->>'manualOnly','')='true' as manual_only,
      exists(select 1 from marketing.work_publish_files wf where wf.schedule_id=s.id) as has_files,
      s.publish_result->>'url' as post_url, s.publish_result->>'blockedError' as blocked_error, l.manual_published_on::text as manual_published_on
    from marketing.work_plan_items l join marketing.work_plans p on p.id=l.plan_id
    join marketing.work_items i on i.id=l.product_id join marketing.work_tasks t on t.id=i.task_id
    left join marketing.platform_post_types pt on pt.id=l.post_type_id left join marketing.platforms pf on pf.id=pt.platform_id
    left join lateral (select s2.* from marketing.work_publish_targets tg join marketing.publish_schedule s2 on s2.id=tg.schedule_id
      where tg.line_id=l.id and s2.status<>'cancelled' order by s2.created_at limit 1) s on true
    where p.is_deleted=false and l.is_deleted=false and t.is_deleted=false and p.kind='agenda'
      and l.scheduled_on >= coalesce(${from}::date,(now() at time zone 'Asia/Riyadh')::date)
      and l.scheduled_on <= coalesce(${to}::date,${from}::date,(now() at time zone 'Asia/Riyadh')::date + 3)
    order by l.scheduled_on, s.publish_options->>'publishTime' nulls last, pf.name, pt.name limit ${limit}`;
  // Riyadh "now" and the hours from «جدولة النشر»: a post that is not prepared yet still shows the hour it will get.
  const [clock] = await sql<any[]>`select to_char(now() at time zone 'Asia/Riyadh','YYYY-MM-DD') as day, to_char(now() at time zone 'Asia/Riyadh','HH24:MI') as hhmm`;
  const hours = await getBulkPublishSettings(sql);
  const minutesOf = (day: string, hhmm: string) => { const [y, m, d] = day.split("-").map(Number); const [h, mi] = hhmm.split(":").map(Number); return Date.UTC(y, m - 1, d, h, mi) / 60000; };
  const nowMinutes = minutesOf(clock.day, clock.hhmm);
  const out: BriefRow[] = rows.map((r) => {
    const scheduledTime = /^\d{1,2}:\d{2}/.test(String(r.publish_time || "")) ? String(r.publish_time).slice(0, 5).padStart(5, "0") : null;
    const expectedTime = scheduledTime ? null : r.platform_code && r.post_type ? defaultPublishTimeFor(hours, r.platform_code, r.post_type) : null;
    const effectiveTime = scheduledTime || expectedTime;
    // Late = 30 minutes past its hour; without any hour the end of the publishing day (20:00) is used.
    r.overdue = minutesOf(r.scheduled_on, effectiveTime || "20:00") + 30 < nowMinutes;
    // Manual-only posts (flagged manual, TikTok story, Google video) are published by the owner by hand: shown apart and noted as such.
    const manual = Boolean(r.manual_only) || (/tiktok/i.test(String(r.platform_code || "")) && isStoryType(String(r.post_type || ""))) || (/google|gmb/i.test(String(r.platform_code || "")) && String(r.media_kind || "") === "video");
    const issues: string[] = [];
    const autoUrl = String(r.post_url || "").trim(), manualUrl = String(r.manual_url || "").trim();
    const hasLink = Boolean(autoUrl || manualUrl);
    const published = r.schedule_status === "published" || Boolean(manualUrl) || Boolean(r.manual_published_on);
    // On time = published with its link recorded. Late = its time passed (+30 min) and it is not published, or published without a link.
    // Stories have no permanent link: a published story without one is complete, never «missing».
    const noLinkExpected = !hasLink && isStoryType(String(r.post_type || ""));
    const link: BriefRow["link"] = hasLink ? "recorded" : noLinkExpected ? (published ? "none" : "pending") : published || r.overdue ? "missing" : "pending";
    const timing: BriefRow["timing"] = published && (hasLink || noLinkExpected) ? "on_time" : r.overdue ? "late" : "upcoming";
    if (!published) {
      if (!r.caption.trim()) issues.push("الكابشن فاضي");
      if (!r.hashtags.trim()) issues.push("الهاشتاج فاضي");
      if (!r.final_file_ready) issues.push("الملف النهائي لم يُسلَّم/لم يجهز");
      if (!r.schedule_status) issues.push("لم يُجهَّز للنشر (لا جدول نشر)");
      else {
        if (["failed", "verification_required"].includes(r.schedule_status)) issues.push(`فشل النشر: ${r.schedule_status}`);
        if (r.schedule_status === "waiting" && r.blocked_error) issues.push(`تعذّر بدء النشر: ${String(r.blocked_error).slice(0, 160)}`);
        if (!r.has_files && !manual) issues.push("لا ملفات مربوطة بالنشر");
        if (!r.publish_time) issues.push("لا موعد نشر محدد");
        else if (!inPublishHours(r.publish_time)) issues.push(`الموعد ${r.publish_time} خارج ساعات النشر (9ص–12ظ و3م–9م)`);
        if (!r.auto_publish && !manual) issues.push("النشر الآلي غير مفعّل");
      }
      if (r.overdue) issues.unshift("تأخر في النشر عن موعده");
    } else if (!hasLink && !noLinkExpected) issues.push("منشور لكن رابطه غير مسجّل");
    return {
      plan_no: r.plan_no, task_no: r.task_no, idea: r.idea_name, date: r.scheduled_on, platform: r.platform || "—", post_type: r.post_type ? publishTypeFullLabel(r.post_type, r.media_kind) : "—",
      state: published ? "منشور" : r.schedule_status || "غير مجهز", time: effectiveTime, time_source: scheduledTime ? "scheduled" : expectedTime ? "expected" : null, issues,
      ok: issues.length === 0, published, post_url: autoUrl || manualUrl || null, link, link_source: autoUrl ? "auto" : manualUrl ? "manual" : null, manual, timing,
    };
  });
  out.sort((a, b) => a.date.localeCompare(b.date) || String(a.time || "99:99").localeCompare(String(b.time || "99:99")) || a.platform.localeCompare(b.platform, "ar"));
  const published = out.filter((o) => o.published).length;
  const problems = out.filter((o) => !o.ok).length;
  const late = out.filter((o) => o.timing === "late").length;
  const missingLinks = out.filter((o) => o.link === "missing").length;
  return { late, missingLinks, from: from || out[0]?.date || "", to: to || from || out[out.length - 1]?.date || "", checked: out.length, published, waiting: out.filter((o) => !o.published && o.ok).length, problems, rows: out };
}

export function briefNotificationBody(b: Brief) {
  const bad = b.rows.filter((r) => !r.ok).slice(0, 6).map((r) => `${r.platform} · ${r.post_type} · ${r.idea} — ${r.issues[0]}`);
  return [`${b.checked} منشور اليوم: منشور ${b.published}، جاهز للنشر ${b.waiting}، متأخر ${b.late}، رابط ناقص ${b.missingLinks}.`, ...bad].join("\n");
}

function addDaysIso(iso: string, n: number) { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }

/** Posts whose time has passed (or that are published) but whose link is not recorded, over the last N days up to `today`. */
export async function missingLinks(today: string, days = 7) {
  const brief = await publishBrief({ from: addDaysIso(today, -Math.max(1, Math.min(30, days))), to: today, limit: 300 });
  return brief.rows.filter((r) => r.link === "missing");
}

export function missingLinksBody(rows: BriefRow[]) {
  const byPlatform = new Map<string, number>();
  rows.forEach((r) => byPlatform.set(r.platform, (byPlatform.get(r.platform) || 0) + 1));
  const summary = [...byPlatform.entries()].map(([name, n]) => `${name} (${n})`).join("، ");
  const first = rows.slice(0, 6).map((r) => `${r.date} · ${r.platform} · ${r.post_type} · ${r.idea}`);
  return [`الناقص حسب المنصة: ${summary}`, ...first].join("\n");
}
