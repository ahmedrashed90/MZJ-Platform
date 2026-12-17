import { normalizeMarketingPublishFormat, publishFormatRequiresImages, publishFormatRequiresVideo } from "./marketing-publishing.js";

/**
 * One naming for every publish type in the system: «فيديو» or «صورة».
 * The database keeps the platform-specific rows (reel, story, post, Spotlight...) because the publishers route by them,
 * but people only ever choose and read two kinds, and each platform has ONE publish type per kind:
 *   instagram / facebook : video = reel,      image = photo post
 *   tiktok               : video = video,     image = «ستوري» (BulkPublish has no TikTok Story: a video file publishes as a TikTok video, images as a photo slideshow)
 *   snapchat             : video = Spotlight, image = Story
 *   linkedin / google / x: video = video,     image = post
 *   youtube              : video = Shorts or video, no images
 */
export type PublishKind = "video" | "image";

export const PUBLISH_KIND_LABEL: Record<PublishKind, string> = { video: "فيديو", image: "صورة" };

type Group = "instagram" | "facebook" | "tiktok" | "snapchat" | "linkedin" | "youtube" | "google" | "x" | "other";

export function publishPlatformGroup(code: unknown): Group {
  const text = String(code ?? "").trim().toLowerCase();
  if (text.includes("insta")) return "instagram";
  if (text.includes("face") || text === "fb") return "facebook";
  if (text.includes("tik")) return "tiktok";
  if (text.includes("snap")) return "snapchat";
  if (text.includes("linked")) return "linkedin";
  if (text.includes("you")) return "youtube";
  if (text.includes("google")) return "google";
  if (text === "x" || text.includes("twitter")) return "x";
  return "other";
}

const REEL = /reel|ريل/i, VIDEO = /video|فيديو/i, SHORT = /short|شورت/i, SPOTLIGHT = /spotlight|سبوت\s*لايت/i;
const STORY = /story|ستوري|قصة|قصه/i, PHOTO = /photo|image|صور|صورة/i, POST = /post|بوست|منشور/i, CAROUSEL = /carousel|كاروسيل/i;

/** Preference order per platform and kind: the first pattern that matches wins. */
const PREFERRED: Record<Group, Record<PublishKind, RegExp[]>> = {
  instagram: { video: [REEL, VIDEO], image: [PHOTO, POST, CAROUSEL] },
  facebook: { video: [REEL, VIDEO], image: [PHOTO, POST, CAROUSEL] },
  tiktok: { video: [VIDEO, REEL], image: [STORY, PHOTO] },
  snapchat: { video: [SPOTLIGHT, VIDEO], image: [STORY] },
  linkedin: { video: [VIDEO], image: [POST, PHOTO] },
  youtube: { video: [SHORT, VIDEO], image: [] },
  google: { video: [VIDEO], image: [PHOTO, POST] },
  x: { video: [VIDEO], image: [POST, PHOTO] },
  other: { video: [REEL, VIDEO, SHORT], image: [PHOTO, POST, STORY] },
};

/** Which kind a stored publish type name serves when nothing else says (a generic story is an image). */
export function publishKindOfName(name: unknown): PublishKind {
  const text = String(name ?? "");
  if (SPOTLIGHT.test(text)) return "video";
  const format = normalizeMarketingPublishFormat(text);
  if (publishFormatRequiresVideo(format)) return "video";
  if (publishFormatRequiresImages(format)) return "image";
  return "image";
}

/** The label people see for a stored publish type. The media kind of the work item wins when it is known. */
export function publishTypeLabel(name: unknown, mediaKind?: string | null): string {
  if (mediaKind === "video" || mediaKind === "image") return PUBLISH_KIND_LABEL[mediaKind];
  return PUBLISH_KIND_LABEL[publishKindOfName(name)];
}

/** The specific publish type inside its kind (reel, story, photo post...), as one short word. */
const FORMAT_WORD: Record<ReturnType<typeof normalizeMarketingPublishFormat>, string> = {
  reel: "ريل", short: "Shorts", story: "ستوري", carousel: "كاروسيل", photo_post: "بوست صور", video: "فيديو", post: "بوست",
};

/** «فيديو · ريل» / «صورة · ستوري»: the kind AND the specific type, for every place a stored post is read (not chosen).
 *  Two posts of the same platform and kind (an Instagram photo post and an Instagram Story) must never read the same. */
export function publishTypeFullLabel(name: unknown, mediaKind?: string | null): string {
  const kind = publishTypeLabel(name, mediaKind);
  const text = String(name ?? "");
  const word = SPOTLIGHT.test(text) ? "Spotlight" : FORMAT_WORD[normalizeMarketingPublishFormat(text)];
  return !text.trim() || word === kind ? kind : `${kind} · ${word}`;
}

/** «منصة · فيديو · ريل» — platform with the full publish type. */
export function publishTargetFullLabel(platformName: unknown, typeName: unknown, mediaKind?: string | null): string {
  return [String(platformName ?? "").trim(), publishTypeFullLabel(typeName, mediaKind)].filter(Boolean).join(" · ");
}

/** «منصة · فيديو» — the one way a platform and publish type are written together. */
export function publishTargetLabel(platformName: unknown, typeName: unknown, mediaKind?: string | null): string {
  return [String(platformName ?? "").trim(), publishTypeLabel(typeName, mediaKind)].filter(Boolean).join(" · ");
}

/** The single publish type each platform offers for a kind (null when the platform has none). */
export function canonicalPostTypeId<T extends { id: string; name: string }>(
  platformCode: unknown, kind: PublishKind, types: T[], supports: (kind: PublishKind, name: string) => boolean,
): string | null {
  const patterns = PREFERRED[publishPlatformGroup(platformCode)][kind];
  const usable = types.filter(type => supports(kind, type.name));
  if (!usable.length) return null;
  for (const pattern of patterns) {
    const hit = usable.find(type => pattern.test(type.name) && (kind === "video" || !SPOTLIGHT.test(type.name)));
    if (hit) return hit.id;
  }
  // Unknown naming: only a platform that offers this kind at all falls back to its first usable type.
  return patterns.length ? usable[0].id : null;
}
