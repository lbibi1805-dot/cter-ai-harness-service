/** The image types the quiz model can read (the capture API also stores WebP/GIF, the quiz cannot read those). */
export const QUIZ_AUTO_MIME_TYPES: readonly string[] = ['image/png', 'image/jpeg'];

/** Structural view of a capture upload (avoids the domain depending on the capture module). */
export interface QuizAutoImageLike {
  folder: string;
  index: number;
  name: string;
  mimeType: string;
}

export interface QuizAutoCandidateRules {
  /** Allowlist of folders (normalized). */
  folders: readonly string[];
  /** With the trigger relay on, only the trigger batch and a command taken within the window pass (F4). */
  triggerEnabled: boolean;
  triggerBatchIndex: number;
}

/** `${folder}/${index}/${name}` — the capture key, same shape as the capture object's path below `captures/`. */
export function captureKey(ref: { folder: string; index: number; name: string }): string {
  return `${ref.folder}/${ref.index}/${ref.name}`;
}

/**
 * F2–F4 of the auto-answer filter (02 §3): folder allowlist, PNG/JPEG, and when the trigger relay is on
 * the photo must be in the trigger batch and a trigger command must have been taken within the window.
 * F5 (dedupe) is a store lookup and lives in the service.
 */
export function isQuizAutoCandidate(image: QuizAutoImageLike, rules: QuizAutoCandidateRules, triggerFresh: boolean): boolean {
  if (!rules.folders.includes(image.folder)) return false;
  if (!QUIZ_AUTO_MIME_TYPES.includes(image.mimeType)) return false;
  if (rules.triggerEnabled) {
    if (image.index !== rules.triggerBatchIndex) return false;
    if (!triggerFresh) return false;
  }
  return true;
}
