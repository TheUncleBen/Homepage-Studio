import { createHash } from 'node:crypto';
import { appendFileSync, readdirSync, statSync } from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { promisify } from 'node:util';
import vm from 'node:vm';

const revision = process.env.STUDIO_EXPECTED_REVISION;
const swarmState = process.env.STUDIO_DRY_RUN_SWARM || 'inactive';
const CONTROLLER = 7;
const record = (event, detail = {}) => appendFileSync(process.env.STUDIO_DRY_RUN_LOG, `${JSON.stringify({ event, ...detail })}\n`);
const answer = value => new Response(typeof value === 'string' ? value : JSON.stringify(value));

let revisionNumber = 0;
const snapshots = [];
const stateOf = () => ({ revision: `revision-${revisionNumber}`, settingsYaml: 'title: Fixture\n' });

const fixture = {
  async request(route, body, expectedStatus = 200) {
    record('request', { route, save: body !== undefined, expectedStatus });
    let value = { status: 'ready' };
    if (route.endsWith('/api/save')) {
      snapshots.unshift({ id: `backup-${String(revisionNumber).padStart(3, '0')}`, revision: body.revision });
      snapshots.splice(25);
      revisionNumber += 1;
      value = { ...stateOf(), warnings: [] };
    } else if (route.endsWith('/api/backups')) value = snapshots;
    else if (expectedStatus === 401) value = { code: 'SETUP_REQUIRED' };
    return { text: '<script src="/second/_next/static/app.js"></script>', json: () => structuredClone(value) };
  },
  async ready(base) { record('ready', { base }); },
  async state() { return stateOf(); },
  async freshAndEdit() { record('fixture', { step: 'freshAndEdit' }); return {}; },
  async assertPersisted() { record('fixture', { step: 'assertPersisted' }); },
  async restoreEmpty() { record('fixture', { step: 'restoreEmpty' }); },
  async multiDashboard() { return [{ dashboard: { id: 'second', slug: 'second' } }]; },
  async assertDashboardsPersisted() {},
};

let workerPid = 20;
function runInContainer(script) {
  if (script.includes('process.kill')) { workerPid += 10; return ''; }
  if (script.includes('writeFileSync')) return '';
  if (script.includes('/app/state/backups')) return JSON.stringify(snapshots.map(item => `${item.id}.json`).sort());
  const processes = {
    1: { cmdline: '/sbin/docker-init\0--\0/app/docker/studio-entrypoint.sh\0node\0server/index.mjs\0' },
    [CONTROLLER]: { cmdline: 'node\0server/index.mjs\0' },
  };
  if (script.includes('/cmdline')) {
    const lines = [];
    vm.runInNewContext(script, {
      console: { log: value => lines.push(String(value)) },
      require: () => ({
        readdirSync: () => [...Object.keys(processes), 'self'],
        readFileSync: name => processes[name.split('/')[2]].cmdline,
      }),
    });
    record('controller', { pid: Number(lines[0]) });
    return lines.join('\n');
  }
  const parentPid = Number(script.match(/"parentPid":(\d+)/)?.[1]);
  record('probe', { parentPid });
  return JSON.stringify(['default', 'second'].map((id, index) => ({
    pid: workerPid + index, id, uid: 1000, hostname: '127.0.0.1', mcpWrite: 'false', addresses: ['0100007F'], port: 4000 + index,
    listeners: [{ port: 4000 + index }], configDir: id === 'default' ? '/app/config' : `/app/config/dashboards/${id}`,
  })));
}

let stack;
let stackNumber = 0;
let stackReads = 0;
let containerNumber = 0;
const removing = new Set();
const tagged = new Map();
const pushed = new Map();

function inspectContainer(name) {
  const environment = Object.fromEntries((stack?.Env || []).map(item => [item.name, item.value]));
  return [{
    Id: name, Image: 'sha256:fixture', State: { Health: { Status: 'healthy' } },
    NetworkSettings: { Networks: { fixture: { Gateway: '172.18.0.1' } } },
    Config: {
      Image: environment.STUDIO_IMAGE, User: '1000:1000',
      Labels: { 'org.opencontainers.image.revision': revision, 'com.docker.compose.service': 'studio', 'com.docker.swarm.service.name': `${stack?.Name}_studio` },
    },
    Mounts: [{ Destination: '/app/config', RW: true }, { Destination: '/app/state', RW: true }],
  }];
}

const service = () => [{
  Spec: {
    Mode: { Replicated: { Replicas: 1 } },
    UpdateConfig: { Order: 'stop-first', Monitor: 180000000000 },
    RollbackConfig: { Order: 'stop-first', Monitor: 180000000000 },
    TaskTemplate: { Placement: { Constraints: ['node.hostname == fixture-node'] } },
  },
  UpdateStatus: { State: 'completed' },
}];

function docker(args, env) {
  const line = args.join(' ');
  const detail = { args };
  if (args[0] === 'network' && args[1] === 'create' && env.STUDIO_SECRETS_DIR) detail.secrets = {
    folder: (statSync(env.STUDIO_SECRETS_DIR).mode & 0o777).toString(8),
    files: readdirSync(env.STUDIO_SECRETS_DIR).map(name => (statSync(path.join(env.STUDIO_SECRETS_DIR, name)).mode & 0o777).toString(8)),
  };
  record('docker', detail);
  if (line.includes('{{.Swarm.LocalNodeState}}')) return swarmState;
  if (line.includes('{{json .Swarm}}')) return JSON.stringify({ LocalNodeState: 'active', ControlAvailable: true, Cluster: { ID: 'cluster' } });
  if (args[0] === 'tag') tagged.set(args[2], args[1]);
  if (args[0] === 'push') pushed.set(args[1], tagged.get(args[1]));
  if (args[0] === 'node') return 'fixture-node';
  if (args[0] === 'image' && args[1] === 'inspect') return JSON.stringify(inspectContainer('image').map(item => ({ ...item, Id: 'sha256:fixture' })));
  if (args[0] === 'service' && args[1] === 'inspect') return JSON.stringify(service());
  if (args[0] === 'inspect') return line.includes('Health.Status') ? 'healthy' : JSON.stringify(inspectContainer(args.at(-1)));
  if (line.includes('auth/cli.mjs')) return 'No accounts yet';
  if (args.includes('exec')) return line.endsWith('id -u') ? '1000' : args.includes('-e') ? runInContainer(args[args.indexOf('-e') + 1]) : '';
  if (args[0] === 'stack' && args[1] === 'rm') { removing.add(args[2]); return ''; }
  if (args[0] === 'compose' && args.includes('ps')) return 'container-compose';
  if (args[0] === 'ps' && args.includes('--all') && args.includes('--quiet')) {
    const leaving = [...removing].find(name => line.includes(`=${name}`));
    if (leaving) removing.delete(leaving);
    return leaving ? 'stopped-task' : '';
  }
  if (args[0] === 'ps' && args.includes('--quiet')) return `container-${containerNumber}`;
  return '';
}

function execFile() { throw new Error('The dry run answers only the promise form.'); }
execFile[promisify.custom] = async (command, args, options = {}) => {
  if (command === 'docker') return { stdout: docker(args, options.env || process.env), stderr: '' };
  record('command', { command, args, timeout: options.timeout });
  return { stdout: '', stderr: '' };
};

async function eventually(check) {
  for (let attempt = 1; ; attempt += 1) {
    try { return await check(); } catch (error) { if (attempt === 5) throw error; }
  }
}

function portainerApi(method, route, body) {
  record('portainer', { method, route, body: body && { ...body, StackFileContent: undefined } });
  if (route === '/system/status') return { Version: '2.45.2' };
  if (route === '/auth') return { jwt: 'synthetic-token-for-the-dry-run' };
  if (route === '/endpoints') return { Id: 1 };
  if (method === 'DELETE') { removing.clear(); return {}; }
  if (route.startsWith('/stacks/create/') || method === 'PUT') {
    if (method === 'POST') stackNumber += 1;
    stack = { ...stack, ...body, Id: stackNumber, EndpointId: 1, Type: route.includes('/swarm/') ? 1 : method === 'POST' ? 2 : stack.Type };
    if (method === 'POST') stack.SwarmId = body.SwarmID;
    stackReads = 0;
    containerNumber += 1;
    return stack;
  }
  if (route.endsWith('/file')) return { StackFileContent: stack.StackFileContent };
  if (route.startsWith('/stacks/')) {
    stackReads += 1;
    const Status = stackReads === 1 ? 3 : 1;
    record('stack', { Status });
    return { ...stack, Status };
  }
  return {};
}

globalThis.fetch = async (target, options = {}) => {
  const url = new URL(target);
  if (url.port === '19000') return answer(portainerApi(options.method, `${url.pathname.slice(4)}`, typeof options.body === 'string' ? JSON.parse(options.body) : undefined));
  if (url.pathname === '/') return new Response(null, { status: 302, headers: { location: '/studio/auth/setup' } });
  return new Response('{}', { headers: { 'content-security-policy': "script-src 'self'" } });
};

globalThis.studioDryRun = {
  createDashboardFixture: () => fixture,
  eventually,
  execFile,
  inspectFixtureManifest: async ({ repository }) => ({ reference: `127.0.0.1:15000/${repository}@sha256:${createHash('sha256').update(pushed.get(`127.0.0.1:15000/${repository}:source`)).digest('hex')}` }),
  networkInterfaces: () => ({ fixture: [{ family: 'IPv4', internal: false, address: '192.0.2.1' }] }),
};

const stubs = {
  'node:child_process': 'export const { execFile } = globalThis.studioDryRun;',
  'node:os': 'export const { networkInterfaces } = globalThis.studioDryRun; export const tmpdir = () => process.env.STUDIO_DRY_RUN_TEMP;',
  './acceptance-fixture.mjs': "export const HOME = '/dashboard'; export const { createDashboardFixture, eventually } = globalThis.studioDryRun;",
};
const PORTAINER = './portainer-client.mjs';

registerHooks({
  resolve(specifier, context, next) {
    if (!context.parentURL?.endsWith('-acceptance.mjs')) return next(specifier, context);
    if (Object.hasOwn(stubs, specifier)) return { url: `data:text/javascript,${encodeURIComponent(stubs[specifier])}`, shortCircuit: true };
    if (specifier !== PORTAINER) return next(specifier, context);
    const { url } = next(specifier, context);
    const source = `export * from ${JSON.stringify(url)}; import { PortainerClient as Client } from ${JSON.stringify(url)}; export const { inspectFixtureManifest } = globalThis.studioDryRun; export class PortainerClient extends Client { constructor(origin) { super(origin, { sleep: async () => {} }); } }`;
    return { url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true };
  },
});
