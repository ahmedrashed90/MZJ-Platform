export type IdeaFull = {
  code: string; title: string; kind?: string; audienceAndGoal?: string; message?: string; hook?: string; script?: string; screenText?: string;
  visualDescription?: string; creativeTreatment?: string; productionNotes?: string; qualityNotes?: string; shootingAssets?: string; imageCount?: number;
  imageSlides?: { title?: string; screenText?: string; visualDescription?: string; supportingText?: string; notes?: string }[];
  scenes?: { number?: number; startSecond?: number; endSecond?: number; title?: string; visual?: string; voiceOver?: string; screenText?: string; camera?: string; sound?: string; transition?: string }[];
  captionsByPlatform?: Record<string, string>; hashtagsByPlatform?: Record<string, string>; marketingCategory?: string; reviewStatus?: string;
  marketingTaskNo?: string; executionMethod?: string;
};
const PLATFORM_NAMES: Record<string, string> = { instagram: "إنستجرام", facebook: "فيسبوك", tiktok: "تيك توك", snapchat: "سناب شات", linkedin: "لينكد إن", youtube: "يوتيوب", google: "جوجل" };
const clean = (value?: string) => String(value || "").replace(/الشريحة\s+\d+\s+\(I\d+\)\s*[:—-]?\s*/g, "").trim();

/** Same sections and wording as the strategy brief (briefCard in planner.js). */
export function IdeaBrief({ idea }: { idea: IdeaFull }) {
  const isVideo = idea.kind === "video";
  const slides = idea.imageSlides?.length ? idea.imageSlides : [{ title: "التصميم", screenText: idea.screenText || idea.script || "", visualDescription: idea.visualDescription || idea.creativeTreatment || "" }];
  const total = Math.max(1, Number(idea.imageCount) || 1);
  const captions = Object.entries(idea.captionsByPlatform || {}).filter(([, v]) => v);
  const tags = Object.entries(idea.hashtagsByPlatform || {}).filter(([, v]) => v);
  return (
    <section className="ideas-brief">
      <div className="ideas-card-head"><span className="ideas-pill">{isVideo ? "فيديو" : "صورة"}</span>{idea.marketingCategory ? <span className="ideas-cat">{idea.marketingCategory}</span> : null}</div>
      <h2>{idea.title}</h2>
      <p>{idea.audienceAndGoal}</p>
      <p><b>الرسالة:</b> {idea.message}</p>
      {isVideo ? (
        <>
          <h3>الهوك</h3><p className="ideas-quote">{idea.hook}</p>
          <h3>الفويس أوفر كاملًا</h3><p className="ideas-quote">{idea.script}</p>
          <h3>السيناريو مشهدًا بمشهد</h3>
          {(idea.scenes || []).map((sc, i) => (
            <div key={i} className="ideas-scene">
              <strong>المشهد {sc.number ?? i + 1} | {sc.startSecond ?? ""}–{sc.endSecond ?? ""} ثانية · {sc.title}</strong>
              <p><b>المشهد:</b> {sc.visual}</p><p><b>الفويس أوفر:</b> {sc.voiceOver}</p><p><b>نص الشاشة:</b> {sc.screenText}</p>
              <p><b>الكاميرا:</b> {sc.camera}</p><p><b>الصوت:</b> {sc.sound}</p><p><b>الانتقال:</b> {sc.transition}</p>
            </div>
          ))}
          <h3>مطلوبات التصوير</h3><p>{idea.shootingAssets}</p>
          <h3>شروط التنفيذ</h3><p>{idea.qualityNotes}</p>
        </>
      ) : (
        <>
          <h3>التصميم صورة بصورة</h3>
          {slides.map((sl, i) => (
            <div key={i} className="ideas-scene">
              <strong>الصورة {i + 1} من {total} {sl.title ? `— ${sl.title}` : ""}</strong>
              <p><b>النص النهائي للتصميم:</b></p><p className="ideas-quote">{clean(sl.screenText)}</p>
              <p><b>التصور البصري:</b> {clean(sl.visualDescription)}</p>
              {"supportingText" in sl && sl.supportingText ? <p><b>النص المساند:</b> {sl.supportingText}</p> : null}
              {"notes" in sl && sl.notes ? <p><b>ملاحظات الصورة:</b> {sl.notes}</p> : null}
            </div>
          ))}
          <h3>متابعة القصة / النص المساند</h3><p>{idea.script || ""}</p>
          <h3>تنبيهات التنفيذ</h3><p>{idea.productionNotes}</p>
        </>
      )}
      <h3>الكابشن حسب المنصة</h3>
      {captions.length ? captions.map(([k, v]) => <p key={k}><b>{PLATFORM_NAMES[k] || k}:</b> {v}</p>) : <p>صورة ضمن نفس الفكرة أو قصة مساندة.</p>}
      <h3>الهاشتاج</h3>
      {tags.length ? tags.map(([k, v]) => <p key={k}><b>{PLATFORM_NAMES[k] || k}:</b> {v}</p>) : <p>لا توجد هاشتاجات مطلوبة لهذا الأصل.</p>}
    </section>
  );
}
