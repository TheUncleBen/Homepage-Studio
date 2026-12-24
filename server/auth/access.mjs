export const LEVELS = ['none', 'view', 'arrange', 'admin'];
export const GRANT_LEVELS = ['view', 'arrange'];
export const rank = level => LEVELS.indexOf(level);
export const atLeast = (level, required) => rank(level) >= rank(required);

export function userGroupIds(data, user) {
  const idpNames = new Set(user.oidcGroups ?? []);
  const local = new Set(user.groupIds ?? []);
  return data.groups.filter(group => (group.kind === 'idp' ? idpNames.has(group.name) : local.has(group.id))).map(group => group.id);
}

export function dashboardLevel(data, user, dashboardId) {
  if (!user || user.disabled) return 'none';
  if (user.role === 'admin') return 'admin';
  const subjects = new Set(['user:' + user.id, ...userGroupIds(data, user).map(id => 'group:' + id)]);
  let best = 'none';
  for (const grant of data.grants[dashboardId] ?? []) {
    if (subjects.has(grant.subject) && rank(grant.level) > rank(best)) best = grant.level;
  }
  return best;
}

export function dashboardOperations(data, user, dashboardId) {
  const none = { monitoring: false, logs: false };
  if (!user || user.disabled) return none;
  if (user.role === 'admin') return { monitoring: true, logs: true };
  const subjects = new Set(['user:' + user.id, ...userGroupIds(data, user).map(id => 'group:' + id)]);
  const out = { ...none };
  for (const grant of data.grants[dashboardId] ?? []) {
    if (!subjects.has(grant.subject)) continue;
    if (grant.monitoring === true) out.monitoring = true;
    if (grant.logs === true) out.logs = true;
  }
  return out;
}

export function effectivePolicy(data, user) {
  const byId = new Map(data.policies.map(policy => [policy.id, policy]));
  const fallback = byId.get('default');
  if (user.policyId && byId.has(user.policyId)) return { ...byId.get(user.policyId) };
  const policies = userGroupIds(data, user)
    .map(id => data.groups.find(group => group.id === id)?.policyId)
    .filter(id => id && byId.has(id))
    .map(id => byId.get(id));
  if (!policies.length) return { ...fallback };
  const minimum = key => {
    const values = policies.map(policy => policy[key]);
    const finite = values.filter(value => value !== null && value !== undefined);
    return finite.length ? Math.min(...finite) : null;
  };
  return {
    id: policies.map(policy => policy.id).join('+'),
    name: policies.map(policy => policy.name).join(' + '),
    idleMinutes: minimum('idleMinutes'),
    absoluteMinutes: minimum('absoluteMinutes'),
    persistent: policies.every(policy => policy.persistent),
    stepUpMinutes: Math.min(...policies.map(policy => policy.stepUpMinutes)),
    maxSessions: minimum('maxSessions'),
  };
}

export function landingDashboard(data, user, dashboards) {
  const usable = id => typeof id === 'string' && dashboards.some(entry => entry.id === id && !entry.archived) && dashboardLevel(data, user, id) !== 'none';
  if (usable(user.defaultDashboardId)) return user.defaultDashboardId;
  if (user.role === 'admin') return null;
  const mine = new Set(userGroupIds(data, user));
  for (const group of data.groups) {
    if (mine.has(group.id) && usable(group.defaultDashboardId)) return group.defaultDashboardId;
  }
  return null;
}

const VIEW_GET = new Set(['/studio/api/board', '/studio/api/access', '/studio/catalog.json', '/studio/logo', '/studio/api/preferences', '/studio/api/history', '/studio/api/panel-status']);
const VIEW_POST = new Set(['/studio/api/preferences', '/studio/api/client-errors']);
const ARRANGE_POST = new Set(['/studio/api/history/probe', '/studio/api/board', '/studio/api/undo', '/studio/api/redo', '/studio/api/discovery-visibility', '/studio/api/appearance', '/studio/api/logo', '/studio/api/images', '/studio/api/images/delete', '/studio/api/my-images', '/studio/api/my-images/delete', '/studio/api/my-images/use', '/studio/api/library', '/studio/api/library/use']);
const ARRANGE_GET = new Set(['/studio/api/appearance', '/studio/api/images', '/studio/api/my-images', '/studio/api/library', '/studio/edit', '/studio/settings']);
const STEP_UP = new Set(['POST /studio/api/save', 'POST /studio/api/import', 'POST /studio/api/restore', 'GET /studio/api/export', 'POST /studio/api/connections', 'POST /studio/api/my-connections', 'POST /studio/api/my-connections/use']);

export function requiredLevel(method, path) {
  if (!path.startsWith('/studio/')) {
    if (path === '/api/mcp' || path.startsWith('/api/mcp/')) return { level: 'blocked' };
    return { level: 'view' };
  }
  const read = method === 'GET' || method === 'HEAD';
  if (read && VIEW_GET.has(path)) return { level: 'view' };
  if (read && /^\/studio\/api\/images\/[a-f0-9]{24}$/.test(path)) return { level: 'view' };
  if (method === 'POST' && VIEW_POST.has(path)) return { level: 'view' };
  if (read && ARRANGE_GET.has(path)) return { level: 'arrange' };
  if (read && /^\/studio\/api\/my-images\/[a-f0-9]{24}$/.test(path)) return { level: 'arrange' };
  if (method === 'POST' && ARRANGE_POST.has(path)) return { level: 'arrange' };
  const stepUp = STEP_UP.has(`${read ? 'GET' : method} ${path}`) || (read && path.startsWith('/studio/api/backups/'));
  return { level: 'admin', stepUp };
}

export function validGrantList(list, data) {
  if (!Array.isArray(list) || list.length > 500) return false;
  const users = new Set(data.users.map(user => 'user:' + user.id));
  const groups = new Set(data.groups.map(group => 'group:' + group.id));
  const seen = new Set();
  for (const grant of list) {
    if (!grant || typeof grant !== 'object' || Object.keys(grant).some(key => !['subject', 'level', 'monitoring', 'logs'].includes(key))) return false;
    if (grant.monitoring !== undefined && typeof grant.monitoring !== 'boolean') return false;
    if (grant.logs !== undefined && typeof grant.logs !== 'boolean') return false;
    if (!GRANT_LEVELS.includes(grant.level) || typeof grant.subject !== 'string' || seen.has(grant.subject)) return false;
    if (!users.has(grant.subject) && !groups.has(grant.subject)) return false;
    seen.add(grant.subject);
  }
  return true;
}
