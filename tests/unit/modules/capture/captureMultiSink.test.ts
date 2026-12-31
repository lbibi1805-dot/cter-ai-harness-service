import { describe, it, expect, vi } from 'vitest';
import { CaptureService, CaptureTriggerQueue, type CaptureImageSink, type CaptureStoredImage } from '../../../../src/modules/capture';
import { logger } from '../../../../src/shared/logging/logger';
import { FakeObjectStorage } from '../../../support/countingAdapters';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 1)]);

function makeService(sink?: CaptureImageSink) {
  const storage = new FakeObjectStorage(() => 1_000);
  return new CaptureService(storage, { urlTtlSeconds: 60, maxImagesPerBatch: 50, now: () => 1_000, ...(sink ? { sink } : {}) });
}

describe('CaptureService multi-sink', () => {
  it('notifies every sink for upload and delete, and isolates a throwing sink', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const storedA: CaptureStoredImage[] = [];
    const deletedA: string[] = [];
    const storedB: CaptureStoredImage[] = [];
    const deletedB: string[] = [];
    const throwing: CaptureImageSink = {
      imageStored: () => { throw new Error('sink boom stored'); },
      imageDeleted: () => { throw new Error('sink boom deleted'); },
    };
    const sinkA: CaptureImageSink = {
      imageStored: (image) => { storedA.push(image); },
      imageDeleted: (folder, index, name) => { deletedA.push(`${folder}/${index}/${name}`); },
    };
    const sinkB: CaptureImageSink = {
      imageStored: (image) => { storedB.push(image); },
      imageDeleted: (folder, index, name) => { deletedB.push(`${folder}/${index}/${name}`); },
    };
    const service = makeService(throwing);
    service.addSink(sinkA);
    service.addSink(sinkB);

    const uploaded = await service.addImage('ldb', 1, PNG);
    expect(uploaded.name).toMatch(/\.png$/);
    expect(storedA).toHaveLength(1);
    expect(storedB).toEqual(storedA);
    expect(storedB[0]).toMatchObject({ folder: 'ldb', index: 1, name: uploaded.name, mimeType: 'image/png', bytes: PNG.length });
    expect(warn.mock.calls.some(([line]) => String(line).includes('image listener failed'))).toBe(true);

    await service.deleteImage('ldb', 1, uploaded.name);
    expect(deletedA).toEqual([`ldb/1/${uploaded.name}`]);
    expect(deletedB).toEqual(deletedA);
    warn.mockRestore();
  });

  it('keeps options.sink working and tolerates no sink at all', async () => {
    const seen: string[] = [];
    const service = makeService({ imageStored: (image) => seen.push(image.name), imageDeleted: () => undefined });
    const image = await service.addImage('ldb', 2, PNG);
    expect(seen).toEqual([image.name]);

    const bare = makeService();
    await expect(bare.addImage('ldb', 1, PNG)).resolves.toMatchObject({ mimeType: 'image/png' });
  });
});

describe('CaptureTriggerQueue.takenWithin', () => {
  function queue(now: { value: number }) {
    return new CaptureTriggerQueue({ enabled: true, folder: 'ldb', index: 1, ttlMs: 30_000, minIntervalMs: 0 }, () => now.value);
  }

  it('is false before any consume, true after a live consume, then false after the window', () => {
    const now = { value: 1_000 };
    const q = queue(now);
    expect(q.takenWithin(20_000)).toBe(false);
    q.request();
    expect(q.takenWithin(20_000)).toBe(false);
    expect(q.consume()).not.toBeNull();
    expect(q.takenWithin(20_000)).toBe(true);
    expect(q.wasTriggeredWithin(20_000)).toBe(true);
    now.value += 20_000;
    expect(q.takenWithin(20_000)).toBe(true);
    now.value += 1;
    expect(q.takenWithin(20_000)).toBe(false);
    expect(q.batchIndex).toBe(1);
  });

  it('does not record a take when the pending command already expired', () => {
    const now = { value: 1_000 };
    const q = queue(now);
    q.request();
    now.value += 30_001;
    expect(q.consume()).toBeNull();
    expect(q.takenWithin(60_000)).toBe(false);
  });

  it('takenWithin(0) bypasses the window check', () => {
    const now = { value: 1_000 };
    const q = queue(now);
    expect(q.takenWithin(0)).toBe(true);
    expect(q.takenWithin(-1)).toBe(true);
  });
});
