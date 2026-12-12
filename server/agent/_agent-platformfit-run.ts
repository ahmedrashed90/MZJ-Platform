import { getSql } from "../_db.js";
import type { SessionUser } from "../_auth.js";
import { catalogPlatforms, postTypeCatalog, saveStrategyDraftEntry } from "../marketing/strategy-drafts.js";
import { createProposal, ensureProposalSchema, normalizePayload } from "./_agent-proposals.js";
import { groupOfCode, planPlatforms, summarizeFit, type FitCatalog, type FitGroup, type FitIdea } from "./_agent-platformfit.js";

/**
 * Phase 4. For an open agenda draft whose ideas have no platforms yet, adds ONE «اقتراح منصات» to the approvals inbox
 * (rule-based, no Claude). Applying it is the owner's click: it saves the platforms of each idea through the normal entry save,
 * sending each idea's CURRENT publish day back unchanged, then checks that no day moved. Entries that already have platforms are left alone.
 */
type Sql = ReturnType<typeof getSql>;
type EntryRow = { id: string; item_id: string; idea_code: string; marketing_category: string; day: string; version: number; platforms: unknown; media_kind: "video" | "image"; idea_name: string };
export const fitRef = (draftId: string) => `platformfit:${draftId}`;

async function draftEntryRows(sql: Sql, draftId: string) {
  return sql<EntryRow[]>`select e.id::text,e.item_id::text,e.idea_code,e.marketing_category,coalesce(e.scheduled_on,e.target_on)::text as day,e.version,e.platforms,i.media_kind,i.idea_name
    from marketing.strategy_plan_draft_entries e join marketing.work_items i on i.id=e.item_id where e.draft_id=${draftId}::uuid order by coalesce(e.scheduled_on,e.target_on),e.added_at`;
}
const hasPlatforms = (value: unknown) => Array.isArray(value) && value.length > 0;

async function catalogFor(sql: Sql) {
  const platforms = catalogPlatforms(await postTypeCatalog(sql));
  const fit: FitCatalog = {};
  for (const p of platforms) {
    const g = groupOfCode(p.platformCode);
    if (!g) continue;
    const kinds = new Set<string>(p.postTypes.flatMap((t: { mediaKinds: string[] }) => t.mediaKinds));
    fit[g] = { video: kinds.has("video"), image: kinds.has("image") };
  }
  return { platforms, fit };
}

export async function watchPlatformFit() {
  await ensureProposalSchema();
  const sql = getSql();
  const drafts = await sql<{ id: string; name: string }[]>`select id::text,name from marketing.strategy_plan_drafts where kind='agenda' and status='draft'`;
  const created: string[] = [];
  for (const draft of drafts) {
    const ref = fitRef(draft.id);
    const [{ n }] = await sql<{ n: string }[]>`select count(*)::text as n from marketing.agent_proposals where target_ref=${ref}`;
    if (Number(n) > 0) continue;
    const entries = await draftEntryRows(sql, draft.id);
    if (entries.length < 9 || entries.some((e) => hasPlatforms(e.platforms))) continue;
    const { fit } = await catalogFor(sql);
    const ideas: FitIdea[] = entries.map((e) => ({ entryId: e.id, code: e.idea_code, title: e.idea_name, kind: e.media_kind, category: e.marketing_category, day: e.day }));
    const plan = planPlatforms(ideas, fit);
    await createProposal({
      kind: "platform_suggestion", target_ref: ref, title: `اقتراح المنصات لـ «${draft.name}»`, body: summarizeFit(draft.name, plan),
      platformPlan: { draftId: draft.id, items: plan.items.map((i) => ({ entryId: i.entryId, code: i.code, groups: i.groups, reason: i.reason })) },
    });
    created.push(draft.name);
  }
  return { created };
}

export async function applyPlatformFit(proposalId: string, user: SessionUser) {
  await ensureProposalSchema();
  const sql = getSql();
  const [proposal] = await sql<{ id: string; status: string; kind: string; payload: unknown }[]>`select id::text,status,kind,payload from marketing.agent_proposals where id=${proposalId}::uuid`;
  if (!proposal || proposal.kind !== "platform_suggestion") throw new Error("الاقتراح غير موجود");
  if (!["pending", "approved"].includes(proposal.status)) throw new Error("تم البت في هذا الاقتراح");
  const plan = normalizePayload(proposal.payload)?.platformPlan as { draftId: string; items: { entryId: string; groups: FitGroup[] }[] } | undefined;
  if (!plan?.draftId || !Array.isArray(plan.items)) throw new Error("الاقتراح لا يحمل خطة منصات");
  const [draft] = await sql<{ status: string; kind: string }[]>`select status,kind from marketing.strategy_plan_drafts where id=${plan.draftId}::uuid`;
  if (!draft || draft.kind !== "agenda" || draft.status !== "draft") throw new Error("مسودة الأجندة لم تعد مفتوحة للتعديل");
  const { platforms } = await catalogFor(sql);
  const before = await draftEntryRows(sql, plan.draftId);
  const byId = new Map(before.map((e) => [e.id, e]));
  const applied: string[] = [], skipped: string[] = [], failed: string[] = [];
  for (const item of plan.items) {
    const entry = byId.get(item.entryId);
    if (!entry) { failed.push(`${item.entryId}: الفكرة لم تعد في المسودة`); continue; }
    if (hasPlatforms(entry.platforms)) { skipped.push(entry.idea_code); continue; }
    const selected = item.groups.map((g) => {
      const platform = platforms.find((p) => groupOfCode(p.platformCode) === g);
      const type = platform?.postTypes.find((t: { mediaKinds: string[] }) => t.mediaKinds.includes(entry.media_kind));
      return platform && type ? { platformId: platform.platformId, postTypes: [{ postTypeId: type.id }] } : null;
    });
    if (!selected.length || selected.some((s) => !s)) { failed.push(`${entry.idea_code}: نوع النشر غير متاح`); continue; }
    try {
      // The idea's own current publish day is sent back as it is; only the platforms change.
      await saveStrategyDraftEntry(sql, user, { draftId: plan.draftId, entryId: entry.id, version: entry.version, scheduledOn: entry.day, platforms: selected });
      applied.push(entry.idea_code);
    } catch (error) { failed.push(`${entry.idea_code}: ${error instanceof Error ? error.message : "تعذر الحفظ"}`); }
  }
  const after = await draftEntryRows(sql, plan.draftId);
  const moved = after.filter((e) => byId.get(e.id) && byId.get(e.id)!.day !== e.day).map((e) => e.idea_code);
  if (moved.length) throw new Error(`تحذير: تغيّر تاريخ ${moved.join("، ")} أثناء التطبيق. راجع المسودة قبل أي خطوة.`);
  const note = `طُبّق على ${applied.length} فكرة${skipped.length ? `، وتُركت ${skipped.length} لأن لها منصات` : ""}${failed.length ? `، وتعذر ${failed.length}` : ""}. لم يتغير أي تاريخ.`;
  if (!failed.length) await sql`update marketing.agent_proposals set status='done', decided_by=${user.id}::uuid, decided_at=now(), decision_note=${note} where id=${proposalId}::uuid`;
  return { applied: applied.length, skipped: skipped.length, failed, note };
}
