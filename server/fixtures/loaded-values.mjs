export async function withLoadedValues(request, target, value, cookie) {
  if (!value || 'loaded' in value) return value;
  const read = async path => (await request(path, { cookie })).json ?? {};
  if (/\/studio\/api\/logo$/.test(target)) return { ...value, loaded: (await read(target.replace(/logo$/, 'access'))).dashboard?.logo?.version ?? null };
  if (/\/studio\/api\/(?:my-)?connections$/.test(target) && value.action === 'update') return { ...value, loaded: (await read(target)).connections?.find(item => item.id === value.id) };
  if (/\/studio\/api\/library$/.test(target) && ['rename', 'update'].includes(value.action)) { const list = await read(target); return { ...value, loaded: [...list.widgets ?? [], ...list.looks ?? []].find(item => item.id === value.id && item.scope === value.scope) }; }
  if (['/studio/api/saved-items', '/studio/auth/account/saved'].includes(target) && value.action === 'rename') return { ...value, loaded: { name: (await read(target)).items?.find(item => item.kind === value.kind && item.id === value.id && item.place?.type === value.place?.type && (item.place?.id ?? null) === (value.place?.id ?? null))?.name } };
  if (/\/studio\/(?:api|auth\/account)\/preferences$/.test(target)) return { ...value, loaded: (await read(target)).preferences };
  if (target === '/studio/auth/admin/settings') return { ...value, loaded: (await read('/studio/auth/admin/overview')).settings };
  if (target === '/studio/auth/admin/grants') return { ...value, loaded: (await read('/studio/auth/admin/overview')).grants?.[value.dashboardId] ?? [] };
  const entry = async list => (await read('/studio/auth/admin/overview'))[list]?.find(item => item.id === value.id);
  if (target === '/studio/auth/admin/update') {
    const user = await entry('users');
    return { ...value, loaded: { ...user, role: user?.manualRole } };
  }
  if (target === '/studio/auth/admin/group' && value.action === 'update') return { ...value, loaded: { policyId: null, defaultDashboardId: null, ...await entry('groups') } };
  if (target === '/studio/auth/admin/group' && ['move', 'reorder'].includes(value.action)) return { ...value, loaded: (await read('/studio/auth/admin/overview')).groups?.map(item => item.id) };
  if (target === '/studio/auth/admin/policy' && value.action === 'update') return { ...value, loaded: await entry('policies') };
  if (target === '/studio/auth/account/profile') return { ...value, loaded: (await read('/studio/auth/account')).user };
  return value;
}
