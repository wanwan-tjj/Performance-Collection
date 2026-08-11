import { describe, expect, it, vi } from 'vitest';
import { apiGet, apiGetBlob } from './api';

describe('api client', () => {
  it('uses FastAPI detail when a request fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false,
      status: 422,
      json: async () => ({ detail: '参数无效' }),
    }));

    await expect(apiGet('/api/test')).rejects.toMatchObject({
      message: '参数无效',
      status: 422,
    });
  });

  it('returns blob responses for exports', async () => {
    const blob = new Blob(['report']);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, blob: async () => blob }));

    await expect(apiGetBlob('/api/export')).resolves.toBe(blob);
  });
});
