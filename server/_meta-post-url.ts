/**
 * Resolve the public link of a post that was just published on Facebook or Instagram.
 * Best effort by design: the post is already public when this runs, so a failed lookup
 * must never turn a successful publish into a failure. Only a URL returned by Meta is
 * ever stored; nothing is composed or guessed.
 */
type GraphGet = (path: string, params: Record<string, string>) => Promise<any>;

const clean = (value: unknown) => String(value ?? "").trim();
const obj = (value: unknown): Record<string, any> => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, any>) : {});

function absolute(url: string, host: string) {
  const value = clean(url);
  if (!value) return "";
  if (/^https:\/\//i.test(value)) return value;
  if (value.startsWith("/")) return `https://${host}${value}`;
  return "";
}

/** Candidate node ids, most specific first, taken from the publish response shapes used by the publishers. */
export function metaPublishedIdCandidates(platform: string, resultInput: unknown): string[] {
  const result = obj(resultInput);
  const publish = obj(result.publish);
  const ids: string[] = [];
  const add = (value: unknown) => { const id = clean(value); if (id && !ids.includes(id)) ids.push(id); };
  if (platform === "instagram") {
    add(publish.id); add(result.id);
    return ids;
  }
  const stories = Array.isArray(result.stories) ? result.stories : [];
  add(result.post_id); add(publish.post_id); add(obj(stories[0]).publish?.post_id);
  add(result.video_id); add(publish.id);
  add(result.id);
  add(obj(Array.isArray(result.uploads) ? result.uploads[0] : null).post_id);
  return ids;
}

export async function resolveMetaPostUrl(platform: string, resultInput: unknown, graph: GraphGet, wait: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms))): Promise<string> {
  if (platform !== "facebook" && platform !== "instagram") return "";
  const candidates = metaPublishedIdCandidates(platform, resultInput);
  const host = platform === "instagram" ? "www.instagram.com" : "www.facebook.com";
  const fieldSets = platform === "instagram" ? [["permalink"]] : [["permalink_url"], ["link"]];
  for (let attempt = 0; attempt < 2; attempt += 1) {
    for (const id of candidates) {
      for (const fields of fieldSets) {
        try {
          const node = await graph(`/${encodeURIComponent(id)}`, { fields: fields.join(",") });
          const url = absolute(clean(node?.permalink_url || node?.permalink || node?.link), host);
          if (url) return url;
        } catch {
          // A photo node has no permalink_url and a post node has no link: try the next field set / id.
        }
      }
    }
    if (attempt === 0) await wait(2500);
  }
  return "";
}
