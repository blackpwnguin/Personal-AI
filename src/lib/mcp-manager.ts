import { sendEvent } from './dashboardClient';
import fs from 'fs';

let MCP: any = null;
let client: any = null;

export async function initMCP(opts: any = {}) {
  try {
    // dynamic import so the project works even if the package isn't installed yet
    MCP = await import('@modelcontextprotocol/sdk');
    // prefer explicit docker socket path for macOS
    const socketPath = opts.socketPath || process.env.DOCKER_SOCKET || '/var/run/docker.sock';
    // try a few possible client creation signatures for SDK compatibility
    if (MCP.connect) {
      client = await MCP.connect({ backend: 'docker', socketPath, ...opts });
    } else if (typeof MCP.default === 'function') {
      client = await MCP.default({ backend: 'docker', socketPath, ...opts });
    } else if (MCP.MCPClient) {
      client = new MCP.MCPClient({ backend: 'docker', socketPath, ...opts });
      if (typeof client.connect === 'function') await client.connect();
    } else {
      // fallback: assign the imported module as client (best-effort)
      client = MCP;
    }
    await sendEvent({ type: 'tool', tool: 'docker', detail: 'MCP (Docker) client initialized' });
    return client;
  } catch (err) {
    await sendEvent({ type: 'tool', tool: 'docker', detail: 'MCP client initialization failed: ' + String(err) });
    return null;
  }
}

function readAllowedContainers() {
  try {
    const p = './tasks.md';
    if (!fs.existsSync(p)) return [];
    const txt = fs.readFileSync(p, 'utf-8');
    // simple heuristic: any word on a line that looks like a container name or id
    const lines = txt.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const names: string[] = [];
    for (const ln of lines) {
      // skip markdown headings/checklist markers
      const cleaned = ln.replace(/^[-*+\s\[\]0-9\.]+/, '').split(/\s+/)[0];
      if (cleaned) names.push(cleaned);
    }
    return names;
  } catch (e) {
    return [];
  }
}

async function broadcast(detail: string, extra: any = {}) {
  try {
    // Use tool 'docker' for dashboard clarity
    await sendEvent({ type: 'tool', tool: 'docker', detail, ...extra });
  } catch (_) {}
}

export async function listContainers(all = true) {
  await broadcast('Listing containers');
  if (!client) return { ok: false, error: 'MCP client not initialized' };
  try {
    // try a few possible method names depending on SDK shape
    const res = await (client.listContainers ? client.listContainers({ all }) : client.containers?.list?.({ all }));
    await broadcast('Listed containers', { containers: Array.isArray(res) ? res.slice(0,10) : undefined });
    return { ok: true, containers: res };
  } catch (err) {
    await broadcast('Error listing containers: ' + String(err));
    return { ok: false, error: String(err) };
  }
}

export async function getContainerLogs(containerId: string, opts: any = {}) {
  await broadcast('Fetching logs for ' + containerId);
  if (!client) return { ok: false, error: 'MCP client not initialized' };
  try {
    const res = await (client.getLogs ? client.getLogs(containerId, opts) : client.containers?.get?.(containerId)?.logs?.(opts));
    await broadcast('Fetched logs for ' + containerId);
    return { ok: true, logs: res };
  } catch (err) {
    await broadcast('Error fetching logs for ' + containerId + ': ' + String(err));
    return { ok: false, error: String(err) };
  }
}

export async function startContainer(containerId: string) {
  await broadcast('Starting container ' + containerId);
  if (!client) return { ok: false, error: 'MCP client not initialized' };
  try {
    const res = await (client.startContainer ? client.startContainer(containerId) : client.containers?.get?.(containerId)?.start?.());
    await broadcast('Started container ' + containerId);
    return { ok: true, result: res };
  } catch (err) {
    await broadcast('Error starting container ' + containerId + ': ' + String(err));
    return { ok: false, error: String(err) };
  }
}

export async function stopContainer(containerId: string, force = false) {
  const allowed = readAllowedContainers();
  const needsConfirm = !allowed.includes(containerId);
  if (needsConfirm) {
    await broadcast('Requesting confirmation to stop ' + containerId);
    return { ok: false, requiresConfirmation: true, message: 'Confirmation required to stop ' + containerId };
  }
  await broadcast('Stopping container ' + containerId);
  if (!client) return { ok: false, error: 'MCP client not initialized' };
  try {
    const res = await (client.stopContainer ? client.stopContainer(containerId, { force }) : client.containers?.get?.(containerId)?.stop?.({ force }));
    await broadcast('Stopped container ' + containerId);
    return { ok: true, result: res };
  } catch (err) {
    await broadcast('Error stopping container ' + containerId + ': ' + String(err));
    return { ok: false, error: String(err) };
  }
}

export async function removeContainer(containerId: string, opts: any = {}) {
  const allowed = readAllowedContainers();
  const needsConfirm = !allowed.includes(containerId);
  if (needsConfirm) {
    await broadcast('Requesting confirmation to remove ' + containerId);
    return { ok: false, requiresConfirmation: true, message: 'Confirmation required to remove ' + containerId };
  }
  await broadcast('Removing container ' + containerId);
  if (!client) return { ok: false, error: 'MCP client not initialized' };
  try {
    const res = await (client.removeContainer ? client.removeContainer(containerId, opts) : client.containers?.get?.(containerId)?.remove?.(opts));
    await broadcast('Removed container ' + containerId);
    return { ok: true, result: res };
  } catch (err) {
    await broadcast('Error removing container ' + containerId + ': ' + String(err));
    return { ok: false, error: String(err) };
  }
}

export default {
  initMCP,
  listContainers,
  getContainerLogs,
  startContainer,
  stopContainer,
  removeContainer,
};
