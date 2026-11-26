// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { downloadBlob, REVOKE_DELAY_MS } from '../../src/ui/download';

afterEach(() => vi.useRealTimers());

describe('downloadBlob', () => {
  it('revokes the object URL only after a delay of about 10 s', () => {
    vi.useFakeTimers();
    const revoke = vi.fn();
    (URL as unknown as { createObjectURL: () => string }).createObjectURL = () => 'blob:y';
    (URL as unknown as { revokeObjectURL: (u: string) => void }).revokeObjectURL = revoke;
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    downloadBlob(new Blob(['x']), 'f.json');
    vi.advanceTimersByTime(1000);
    expect(revoke).not.toHaveBeenCalled();
    expect(REVOKE_DELAY_MS).toBeGreaterThanOrEqual(10_000);
    vi.advanceTimersByTime(REVOKE_DELAY_MS);
    expect(revoke).toHaveBeenCalledWith('blob:y');
  });
});
