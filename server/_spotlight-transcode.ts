/**
 * Snapchat Spotlight videos are published as 720×1280 at 30 fps (1080p or 60 fps files make Snapchat's player misbehave).
 * Final files stay untouched in storage: the conversion happens on the copy that is sent to BulkPublish.
 * Any failure (no ffmpeg binary, timeout, unreadable file) returns null and the caller publishes the original file as before.
 */
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, readFile, rm, access, readdir, copyFile, chmod, constants } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const SPOTLIGHT_WIDTH = 720;
export const SPOTLIGHT_HEIGHT = 1280;
export const SPOTLIGHT_FPS = 30;
const TRANSCODE_TIMEOUT_MS = 40_000;

const canRun = (file: string) => access(file, constants.X_OK).then(() => true, () => false);

let cachedBinary: string | null | undefined;
/** The ffmpeg binary shipped by @ffmpeg-installer. It is loaded lazily and defensively: a missing binary must never break the API. */
async function ffmpegBinary(): Promise<string | null> {
  if (cachedBinary !== undefined) return cachedBinary;
  const candidates: string[] = [];
  try { const mod: any = await import('@ffmpeg-installer/ffmpeg'); const path = mod?.path || mod?.default?.path; if (path) candidates.push(String(path)); } catch { /* fall through to the file search */ }
  try {
    const pnpmDir = join(process.cwd(), 'node_modules', '.pnpm');
    for (const entry of await readdir(pnpmDir)) if (entry.startsWith('@ffmpeg-installer+linux-x64@')) candidates.push(join(pnpmDir, entry, 'node_modules', '@ffmpeg-installer', 'linux-x64', 'ffmpeg'));
  } catch { /* not a pnpm layout */ }
  for (const file of candidates) {
    if (await canRun(file)) return (cachedBinary = file);
    try { await access(file, constants.R_OK); const copy = join(tmpdir(), 'mzj-ffmpeg'); await copyFile(file, copy); await chmod(copy, 0o755); return (cachedBinary = copy); } catch { /* try the next candidate */ }
  }
  return (cachedBinary = null);
}

export function spotlightFfmpegArgs(input: string, output: string): string[] {
  return ['-hide_banner', '-loglevel', 'error', '-y', '-i', input, '-t', '60',
    '-vf', `scale=${SPOTLIGHT_WIDTH}:${SPOTLIGHT_HEIGHT}:force_original_aspect_ratio=decrease,pad=${SPOTLIGHT_WIDTH}:${SPOTLIGHT_HEIGHT}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${SPOTLIGHT_FPS}`,
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p', '-profile:v', 'high',
    '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', output];
}

export async function transcodeSpotlightVideo(bytes: Uint8Array): Promise<Uint8Array | null> {
  let dir = '';
  try {
    const binary = await ffmpegBinary();
    if (!binary) return null;
    dir = await mkdtemp(join(tmpdir(), 'spotlight-'));
    const input = join(dir, 'in.mp4'), output = join(dir, 'out.mp4');
    await writeFile(input, bytes);
    const ok = await new Promise<boolean>(resolve => {
      const child = spawn(binary, spotlightFfmpegArgs(input, output), { stdio: ['ignore', 'ignore', 'ignore'] });
      const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(false); }, TRANSCODE_TIMEOUT_MS);
      child.on('error', () => { clearTimeout(timer); resolve(false); });
      child.on('close', code => { clearTimeout(timer); resolve(code === 0); });
    });
    if (!ok) return null;
    const result = new Uint8Array(await readFile(output));
    return result.byteLength > 1024 ? result : null;
  } catch {
    return null;
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
