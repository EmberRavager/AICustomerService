import { merchantApi, publicApi, loadVisitor, saveVisitor, supportLink, embedCode } from './merchantApi';

function reply(data: unknown, status=200) {
  return {ok: status < 400, status, json: async () => ({success: status < 400, data})};
}

beforeEach(() => {
  localStorage.clear();
  global.fetch = jest.fn(async () => reply({})) as any;
});

test('separates management and visitor authentication', async () => {
  localStorage.setItem('auth_token', 'operator-secret');
  localStorage.setItem('tenant_key', 'legacy-tenant-secret');
  await merchantApi.list();
  await publicApi.history('public-abc', {session_id:'session-a', token:'visitor-only'});
  const calls = (global.fetch as jest.Mock).mock.calls;
  expect(calls[0][0]).toBe('/api/merchant/shops');
  expect(calls[0][1].headers.Authorization).toBe('Bearer operator-secret');
  expect(calls[1][0]).toBe('/api/public/shops/public-abc/sessions/session-a/history');
  expect(calls[1][1].headers.Authorization).toBe('Bearer visitor-only');
  expect(JSON.stringify(calls[1])).not.toContain('legacy-tenant-secret');
  expect(JSON.stringify(calls[1])).not.toContain('operator-secret');
});

test('visitor credentials are scoped to public shop and embedded URL has no credential', () => {
  saveVisitor('one', {session_id: 'one-session', token: 'one-token'});
  saveVisitor('two', {session_id: 'two-session', token: 'two-token'});
  expect(loadVisitor('one')).toEqual({session_id: 'one-session', token: 'one-token'});
  expect(loadVisitor('three')).toBeNull();
  const link = supportLink('shop-a');
  expect(link).toContain('/support/shop-a');
  const html = embedCode('shop-a');
  expect(html).toContain('/support/shop-a?embed=1');
  expect(html).not.toMatch(/tenant_key|one-token|two-token/);
});

test('public shop and session creation never use an operator token', async () => {
  localStorage.setItem('auth_token', 'operator-secret');
  await publicApi.shop('public-abc');
  await publicApi.start('public-abc');
  for (const [,options] of (global.fetch as jest.Mock).mock.calls) {
    expect(options.headers.Authorization).toBeUndefined();
  }
});

test('API errors preserve status for session and auth recovery', async () => {
  (global.fetch as jest.Mock).mockResolvedValueOnce(reply(null, 401));
  await expect(publicApi.history('one', {session_id:'s',token:'t'})).rejects.toMatchObject({status:401});
});
