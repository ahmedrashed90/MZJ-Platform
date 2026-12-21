export type PublisherCreator = {
  avatarUrl: string;
  username: string;
  nickname: string;
  privacyLevelOptions: string[];
  commentDisabled: boolean;
  duetDisabled: boolean;
  stitchDisabled: boolean;
  maxVideoPostDurationSec: number | null;
};

export type PublisherPost = {
  id: string;
  status: "draft" | "uploading" | "processing" | "published" | "failed";
  title: string;
  mediaName: string;
  mediaSize: number;
  providerStatus: string;
  error: string;
  progress: number;
  privacyLevel: string;
  createdAtIso: string;
  publishedAtIso: string;
};

export type PublisherSession = {
  ok: boolean;
  configured: boolean;
  storageConfigured: boolean;
  account: { displayName: string; avatarUrl: string } | null;
  posts: PublisherPost[];
  maxVideoMb: number;
  contactEmail: string;
};

export class PublisherApiError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const ENDPOINT = "/api/publisher";

async function parse(response: Response) {
  let payload: any = {};
  try { payload = await response.json(); } catch { payload = {}; }
  if (!response.ok || payload?.ok === false) throw new PublisherApiError(String(payload?.code || "request_failed"), String(payload?.error || "Something went wrong. Please try again."));
  return payload;
}

export async function loadSession(): Promise<PublisherSession> {
  return parse(await fetch(ENDPOINT, { credentials: "same-origin", headers: { Accept: "application/json" } }));
}

export async function publisherAction<T = any>(body: Record<string, unknown>): Promise<T> {
  return parse(await fetch(ENDPOINT, {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(body),
  }));
}

/** Short English + Arabic messages for the login result codes the server puts in /publisher?error=... */
export const LOGIN_ERRORS: Record<string, string> = {
  login_cancelled: "Login was cancelled. · تم إلغاء تسجيل الدخول.",
  scope_missing: "Both permissions are required to post videos. Please log in again and allow them. · الصلاحيتان مطلوبتان للنشر، سجّل الدخول من جديد ووافق عليهما.",
  state_invalid: "The login session expired. Please try again. · انتهت جلسة تسجيل الدخول، حاول من جديد.",
  not_configured: "MZJ Publisher is not available right now. · الخدمة غير متاحة حالياً.",
  login_failed: "We could not complete the login with TikTok. Please try again. · تعذر إكمال تسجيل الدخول عبر تيك توك، حاول من جديد.",
};
