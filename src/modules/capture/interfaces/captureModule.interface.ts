import type { Router } from '../../../shared/http/router';
import type { ObjectStorage, ObjectStorageSettings } from '../../../shared/storage';
import type { CaptureService } from '../application/capture.service';
import type { CaptureImageSink } from '../application/interfaces/captureImageSink.interface';
import type { CaptureTriggerQueue, CaptureTriggerSettings } from '../application/captureTriggerQueue';

/** CAPTURE_* settings (planning-13112026-photo-capture). */
export interface CaptureSettings {
  /** CAPTURE_API_KEY — read/delete key; also the on/off switch: unset = module disabled (503), uploads included. */
  apiKey?: string;
  /** Own bucket (CAPTURE_R2_*), else the main R2 bucket, else local disk (dev). */
  storage: ObjectStorageSettings;
  /** True when `storage` is the main R2 bucket (no CAPTURE_R2_BUCKET). */
  sharedBucket: boolean;
  urlTtlSeconds: number;
  maxImageBytes: number;
  /** CAPTURE_PUBLIC_VIEW_FOLDER — the ONE folder exposed by the key-free `/api/captures/view`. Unset = 503. */
  publicViewFolder?: string;
  /** CAPTURE_TRIGGER_* — opt-in button → tool relay. Unset/disabled = both trigger routes 503. */
  trigger?: CaptureTriggerSettings;
}

export interface CaptureModuleDeps {
  adminToken?: string;
  /** Test hooks. */
  storage?: ObjectStorage;
  now?: () => number;
  /** Told about uploaded / deleted photos (planning-15112026-starlinguide-push). */
  sink?: CaptureImageSink;
  /** Extra listeners added at wiring time (e.g. quiz auto-answer). */
  sinks?: CaptureImageSink[];
}

export interface CaptureModule {
  /** Null when CAPTURE_API_KEY is not set. */
  service: CaptureService | null;
  /** Null when trigger is off or the capture module is off. */
  trigger: CaptureTriggerQueue | null;
  router: Router;
}
