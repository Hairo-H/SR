import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

const NAME = /^[a-z][a-z0-9-]{0,49}$/;
const SNAPSHOT_ID = /^[0-9]{8}-[0-9]{9}z-[a-f0-9]{8}$/;
const TTL = { host: 86400, runtime: 3600, project: 3600, docker: 60, kubernetes: 30 };
const MARKERS = ['package.json', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'pyproject.toml',
  'requirements.txt', 'go.mod', 'pom.xml', 'build.gradle', 'Dockerfile', 'docker-compose.yml',
  'compose.yaml', 'Chart.yaml', 'kustomization.yaml'];

function safeName(value) {
  if (!NAME.test(value ?? '')) throw new Error('Environment name must use lowercase letters, digits and hyphens');
  return value;
}

function base(project) { return path.join(project, '.ai', 'environment', 'state'); }
function snapDir(project, environment) { return path.join(base(project), 'snapshots', safeName(environment)); }
function readJson(file) { return JSON.parse(readFileSync(file, 'utf8')); }
function safeDirectory(dir) {
  for (let parent = dir; parent !== path.dirname(parent); parent = path.dirname(parent)) {
    if (existsSync(parent) && lstatSync(parent).isSymbolicLink()) throw new Error('Environment state path is a symlink');
  }
  mkdirSync(dir, { recursive: true });
}
function observation(value, source, observedAt, ttlSeconds) {
  return { value, source, observed_at: observedAt, ttl_seconds: ttlSeconds };
}
function commandVersion(command, args, select) {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: 5000, maxBuffer: 65536,
    windowsHide: true, env: { ...process.env, DOCKER_CLI_HINTS: 'false' } });
  if (result.error || result.status !== 0) return { status: 'unavailable', reason: result.error?.code ?? `exit ${result.status}` };
  try { return { status: 'observed', version: select(result.stdout) }; }
  catch { return { status: 'unavailable', reason: 'unexpected output' }; }
}
function probes(requested) {
  const names = requested ? requested.split(',').map((item) => item.trim()).filter(Boolean) : [];
  for (const name of names) if (!['docker', 'kubernetes'].includes(name)) throw new Error(`Unknown opt-in probe: ${name}`);
  const result = {};
  if (names.includes('docker')) result.docker = commandVersion('docker', ['version', '--format', '{{json .Server.Version}}'],
    (body) => JSON.parse(body.trim()));
  if (names.includes('kubernetes')) result.kubernetes = commandVersion('kubectl', ['version', '-o', 'json'],
    (body) => JSON.parse(body).serverVersion?.gitVersion ?? JSON.parse(body).clientVersion?.gitVersion ?? 'unknown');
  return result;
}

function latestFiles(project, environment) {
  const dir = snapDir(project, environment);
  if (!existsSync(dir)) return [];
  for (let parent = dir; parent !== path.dirname(parent); parent = path.dirname(parent)) {
    if (existsSync(parent) && lstatSync(parent).isSymbolicLink()) throw new Error('Environment snapshots path is a symlink');
  }
  return readdirSync(dir, { withFileTypes: true }).filter((item) => item.isFile() && item.name.endsWith('.json'))
    .map((item) => item.name).sort();
}
export function readSnapshot(project, environment, id) {
  const names = latestFiles(project, environment);
  if (id && !SNAPSHOT_ID.test(id)) throw new Error('Invalid snapshot id');
  const file = id ? `${id}.json` : names.at(-1);
  if (!file || !names.includes(file)) return null;
  return readJson(path.join(snapDir(project, environment), file));
}

export function observationStatus(item, now = Date.now()) {
  const observed = Date.parse(item?.observed_at ?? '');
  return Number.isFinite(observed) && Number.isInteger(item?.ttl_seconds) && now >= observed
    && now - observed <= item.ttl_seconds * 1000 ? 'fresh' : 'stale';
}

export function diffSnapshots(before, after) {
  const changes = [];
  const keys = new Set([...Object.keys(before?.observations ?? {}), ...Object.keys(after?.observations ?? {})]);
  for (const key of [...keys].sort()) {
    const a = before?.observations?.[key]?.value ?? null;
    const b = after?.observations?.[key]?.value ?? null;
    if (JSON.stringify(a) !== JSON.stringify(b)) changes.push({ key, before: a, after: b });
  }
  return changes;
}

export function scanEnvironment(project, { environment, probe = '', now = new Date() }) {
  safeName(environment);
  if (!Number.isFinite(now.getTime())) throw new Error('Invalid scan time');
  const observedAt = now.toISOString();
  const optional = probes(probe);
  const observations = {
    'host.platform': observation(os.platform(), 'node:os', observedAt, TTL.host),
    'host.release': observation(os.release(), 'node:os', observedAt, TTL.host),
    'host.arch': observation(os.arch(), 'node:os', observedAt, TTL.host),
    'runtime.node': observation(process.versions.node, 'node:process', observedAt, TTL.runtime),
    'project.markers': observation(MARKERS.filter((name) => existsSync(path.join(project, name))), 'repository-root', observedAt, TTL.project),
  };
  for (const [name, result] of Object.entries(optional)) {
    observations[`${name}.server_version`] = observation(result, name === 'docker' ? 'docker version' : 'kubectl version',
      observedAt, TTL[name]);
  }
  const previous = readSnapshot(project, environment);
  const id = `${observedAt.slice(0, 10).replaceAll('-', '')}-${observedAt.slice(11, 23).replaceAll(':', '').replace('.', '')}z-${randomUUID().slice(0, 8)}`;
  const snapshot = { schema_version: 1, id, environment, environment_label_source: 'caller',
    scope: 'current-host', observed_at: observedAt, observations };
  const dir = snapDir(project, environment);
  safeDirectory(dir);
  writeFileSync(path.join(dir, `${id}.json`), JSON.stringify(snapshot, null, 2) + '\n', { flag: 'wx' });
  const changes = diffSnapshots(previous, snapshot);
  if (previous && changes.length) {
    const event = { event_type: 'environment.changed', observed_at: observedAt, environment,
      from: previous.id, to: id, changes };
    appendFileSync(path.join(base(project), 'events.jsonl'), JSON.stringify(event) + '\n', 'utf8');
  }
  return { snapshot, changes };
}

export function environmentStatus(project, environment, now = Date.now()) {
  const snapshot = readSnapshot(project, environment);
  if (!snapshot) return { environment, status: 'unknown', reason: 'no snapshot' };
  const freshness = Object.fromEntries(Object.entries(snapshot.observations).map(([key, item]) => [key, observationStatus(item, now)]));
  return { environment, snapshot_id: snapshot.id, observed_at: snapshot.observed_at,
    status: Object.values(freshness).every((value) => value === 'fresh') ? 'fresh' : 'stale', freshness };
}

export function inspectEnvironment(project, environment, category, now = Date.now()) {
  if (!['host', 'runtime', 'project', 'docker', 'kubernetes'].includes(category)) throw new Error('Unknown environment category');
  const snapshot = readSnapshot(project, environment);
  if (!snapshot) return { environment, category, status: 'unknown', observations: {} };
  const selected = Object.fromEntries(Object.entries(snapshot.observations)
    .filter(([key]) => key.startsWith(`${category}.`))
    .map(([key, item]) => [key, { ...item, freshness: observationStatus(item, now) }]));
  return { environment, category, snapshot_id: snapshot.id,
    status: !Object.keys(selected).length ? 'unknown' : Object.values(selected).every((item) => item.freshness === 'fresh') ? 'fresh' : 'stale',
    observations: selected };
}

export function environmentContext(project, { environment, task, now = Date.now() }) {
  if (!task?.trim() || task.length > 500) throw new Error('context requires a short --task');
  const snapshot = readSnapshot(project, environment);
  if (!snapshot) return { task, environment, status: 'unknown', observations: {}, excluded_stale: [] };
  const terms = task.toLowerCase();
  const categories = new Set(['host', 'runtime', 'project']);
  if (/docker|container|容器/.test(terms)) categories.add('docker');
  if (/kubernetes|k8s|pod|集群/.test(terms)) categories.add('kubernetes');
  const selected = Object.entries(snapshot.observations).filter(([key]) => categories.has(key.split('.')[0]));
  return { task, environment, snapshot_id: snapshot.id, observed_at: snapshot.observed_at,
    status: 'historical-observations-only',
    observations: Object.fromEntries(selected.filter(([, item]) => observationStatus(item, now) === 'fresh')),
    excluded_stale: selected.filter(([, item]) => observationStatus(item, now) !== 'fresh').map(([key]) => key),
    unknown_categories: [...categories].filter((category) => !selected.some(([key]) => key.startsWith(`${category}.`))) };
}

export function compareEnvironments(project, left, right, now = Date.now()) {
  const a = readSnapshot(project, left);
  const b = readSnapshot(project, right);
  if (!a || !b) return { left, right, status: 'unknown', reason: 'snapshot missing' };
  const stale = [a, b].flatMap((snapshot) => Object.entries(snapshot.observations)
    .filter(([, item]) => observationStatus(item, now) !== 'fresh')
    .map(([key]) => `${snapshot.environment}:${key}`));
  return { left, right, status: stale.length ? 'stale' : 'observed', target_identity_verified: false, stale,
    changes: diffSnapshots(a, b), left_id: a.id, right_id: b.id };
}

export function environmentDiff(project, environment, fromId, toId) {
  const names = latestFiles(project, environment);
  const from = fromId ? readSnapshot(project, environment, fromId) : names.length > 1 ? readSnapshot(project, environment, names.at(-2).slice(0, -5)) : null;
  const to = readSnapshot(project, environment, toId);
  if (!from || !to) return { environment, status: 'unknown', reason: 'two snapshots required' };
  return { environment, from: from.id, to: to.id, changes: diffSnapshots(from, to) };
}
