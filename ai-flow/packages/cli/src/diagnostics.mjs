import { existsSync, lstatSync, mkdirSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { lookup } from 'node:dns/promises';
import { connect } from 'node:net';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';

const ENVIRONMENT = /^[a-z][a-z0-9-]{0,49}$/;
const RESOURCE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const HOST = /^[A-Za-z0-9][A-Za-z0-9.:-]{0,252}$/;
const TIMEOUT = 5000;

function requireValue(value, pattern, name) {
  if (!pattern.test(value ?? '')) throw new Error(`Invalid ${name}`);
  return value;
}

function command(commandName, args) {
  const result = spawnSync(commandName, args, { encoding: 'utf8', timeout: TIMEOUT, maxBuffer: 1024 * 1024,
    windowsHide: true });
  if (result.error || result.status !== 0) return { ok: false, reason: result.error?.code ?? `exit ${result.status}` };
  try { return { ok: true, value: JSON.parse(result.stdout) }; }
  catch { return { ok: false, reason: 'unexpected output' }; }
}

function tcpConnect(host, port) {
  return new Promise((resolve) => {
    const started = Date.now();
    const socket = connect({ host, port });
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({ ...result, latency_ms: Date.now() - started });
    };
    socket.setTimeout(TIMEOUT, () => finish({ connected: false, reason: 'timeout' }));
    socket.once('connect', () => finish({ connected: true }));
    socket.once('error', (error) => finish({ connected: false, reason: error.code ?? 'connection-error' }));
  });
}

function headRequest(url) {
  return new Promise((resolve) => {
    const started = Date.now();
    const client = url.protocol === 'https:' ? https : http;
    const request = client.request(url, { method: 'HEAD', timeout: TIMEOUT }, (response) => {
      response.resume();
      resolve({ status_code: response.statusCode ?? null, latency_ms: Date.now() - started });
    });
    request.once('timeout', () => request.destroy(Object.assign(new Error('timeout'), { code: 'TIMEOUT' })));
    request.once('error', (error) => resolve({ status_code: null, reason: error.code ?? 'request-error', latency_ms: Date.now() - started }));
    request.end();
  });
}

export async function diagnose(kind, options, now = new Date()) {
  const timestamp = now.toISOString();
  const environment = requireValue(options.environment, ENVIRONMENT, 'environment');
  let target;
  let data;
  let source;
  let status = 'unknown';
  let evidence = [];
  let errors = [];
  if (kind === 'network') {
    const host = requireValue(options.host, HOST, 'host');
    const port = Number(options.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid port');
    target = { host, port };
    source = 'node:dns + node:net';
    let address = null;
    try { address = (await lookup(host)).address; } catch (error) { errors.push(error.code ?? 'dns-error'); }
    const tcp = address ? await tcpConnect(host, port) : { connected: false, reason: 'dns-unresolved' };
    data = { dns_resolved: Boolean(address), address, tcp };
    status = tcp.connected ? 'observed-reachable' : 'warning';
    evidence = [address ? 'DNS resolved' : 'DNS resolution failed', tcp.connected ? 'TCP connection succeeded' : 'TCP connection failed'];
  } else if (kind === 'service') {
    let url;
    try { url = new URL(options.url); } catch { throw new Error('Invalid service URL'); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
      throw new Error('Service URL must be HTTP(S) without credentials, query or fragment');
    target = { origin: url.origin, endpoint: 'redacted' };
    source = 'HTTP HEAD';
    data = await headRequest(url);
    status = data.status_code >= 200 && data.status_code < 400 ? 'observed-reachable'
      : [405, 501].includes(data.status_code) ? 'unknown' : 'warning';
    evidence = [data.status_code ? `HTTP ${data.status_code}` : 'No HTTP response'];
  } else if (kind === 'docker') {
    const container = requireValue(options.container, RESOURCE, 'container');
    target = { container };
    source = 'docker inspect --format State';
    const result = command('docker', ['inspect', '--format', '{{json .State}}', container]);
    if (result.ok) {
      const state = result.value;
      data = { status: state.Status ?? null, running: state.Running === true,
        exit_code: Number.isInteger(state.ExitCode) ? state.ExitCode : null,
        health: state.Health?.Status ?? null };
      status = data.running && (!data.health || data.health === 'healthy') ? 'observed-running' : 'warning';
      evidence = [`container state: ${data.status ?? 'unknown'}`, `health: ${data.health ?? 'not reported'}`];
    } else { data = {}; errors = [result.reason]; }
  } else if (kind === 'kubernetes') {
    const namespace = requireValue(options.namespace, RESOURCE, 'namespace');
    const pod = requireValue(options.pod, RESOURCE, 'pod');
    target = { namespace, pod };
    source = 'kubectl get pod -o json (status fields only)';
    const result = command('kubectl', ['get', 'pod', pod, '-n', namespace, '-o', 'json']);
    if (result.ok) {
      const podStatus = result.value.status ?? {};
      data = { phase: podStatus.phase ?? null,
        ready: podStatus.conditions?.find((item) => item.type === 'Ready')?.status ?? null,
        containers: (podStatus.containerStatuses ?? []).map((item) => ({ name: item.name,
          ready: item.ready === true, restart_count: item.restartCount ?? null })) };
      status = data.phase === 'Running' && data.ready === 'True' && data.containers.every((item) => item.ready)
        ? 'observed-ready' : 'warning';
      evidence = [`pod phase: ${data.phase ?? 'unknown'}`, `Ready condition: ${data.ready ?? 'unknown'}`];
    } else { data = {}; errors = [result.reason]; }
  } else throw new Error(`Unknown diagnosis kind: ${kind}`);
  return { schema_version: 1, tool: `environment.${kind}`, timestamp, environment,
    scope: 'explicit-target', target, status, data, evidence, source, errors, ttl_seconds: 30 };
}

export function saveDiagnosis(project, report) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(report?.timestamp ?? ''))
    throw new Error('Invalid diagnosis timestamp');
  const dir = path.join(project, '.ai', 'environment', 'state', 'diagnostics');
  for (let parent = dir; parent !== path.dirname(parent); parent = path.dirname(parent)) {
    if (existsSync(parent) && lstatSync(parent).isSymbolicLink()) throw new Error('Environment diagnosis path is a symlink');
  }
  mkdirSync(dir, { recursive: true });
  const name = `${report.timestamp.slice(0, 10).replaceAll('-', '')}-${randomUUID()}.json`;
  writeFileSync(path.join(dir, name), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  return `.ai/environment/state/diagnostics/${name}`;
}
