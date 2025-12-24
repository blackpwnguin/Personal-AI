// Simple PAI Dashboard server
import { serve } from 'bun';
import { promises as fs } from 'fs';
import { homedir, cpus, totalmem, freemem } from 'os';
import { join } from 'path';
import { exec as execCb } from 'child_process';
import { promisify } from 'util';
const exec = promisify(execCb);

const PORT = Number(process.env.PAI_DASHBOARD_PORT || 3003);
const TASKS_FILE = join(process.cwd(), 'tasks.md');
const JOURNAL = join(homedir(), 'PAI_Memory', 'journal.md');

const clients = new Set<WebSocket>();
const recentEvents: any[] = [];
function pushEvent(evt: any) {
  recentEvents.unshift(evt);
  if (recentEvents.length > 300) recentEvents.length = 300;
}

// SSE clients (for browser real-time updates)
const sseClients = new Set<{ id: number; controller: any; ka?: any }>();
let nextSseId = 1;
let welcomeSent = false;

function parseTasksFile(txt: string) {
  const lines = txt.split(/\r?\n/);
  const headerLine = lines.find(l => l.trim().startsWith('#')) || '# Tasks';
  const bodyStart = lines.indexOf(headerLine) + 1;
  const afterHeader = lines.slice(bodyStart);
  const archiveIdx = afterHeader.findIndex(l => /^##\s*Archive/i.test(l));
  let active: string[] = [];
  let archive: string[] = [];
  if (archiveIdx === -1) {
    active = afterHeader.map(l=>l.trim()).filter(Boolean);
  } else {
    active = afterHeader.slice(0, archiveIdx).map(l=>l.trim()).filter(Boolean);
    archive = afterHeader.slice(archiveIdx+1).map(l=>l.trim()).filter(Boolean);
  }
  return { header: headerLine, active, archive };
}

async function readTasksJson() {
  const txt = await fs.readFile(TASKS_FILE, 'utf8').catch(()=> '# Tasks\n\n');
  return parseTasksFile(txt);
}

async function writeTasksFromParts(active: string[], archive: string[]) {
  const content = ['# Tasks',''].concat(active, ['','## Archive','']).concat(archive || []).join('\n') + '\n';
  await fs.writeFile(TASKS_FILE, content, 'utf8');
}

async function getGitStatus() {
  try {
    const { stdout } = await exec('git status --porcelain').catch(()=> ({ stdout: '' }));
    const lines = (stdout || '').split(/\r?\n/).map(l=>l.trim()).filter(Boolean);
    const entries = lines.map(l=> ({ raw: l, status: l.slice(0,2).trim(), file: l.slice(3).trim() }));
    const summary = entries.length === 0 ? 'Clean working tree' : `${entries.length} file(s) with uncommitted changes`;
    return { summary, entries };
  } catch (_) {
    return { summary: 'git error', entries: [] };
  }
}

function getSystemHealth() {
  try {
    const cpuInfos = cpus();
    // per-core usage estimate: (1 - idle/total) for each core
    const coreUsages = cpuInfos.map(ci => {
      const t = Object.values(ci.times).reduce((a: any, b: any) => a + b, 0) as number;
      const idle = (ci.times as any).idle as number;
      const usage = t > 0 ? (1 - idle / t) : 0;
      return Math.max(0, Math.min(1, usage));
    });
    const avgUsage = (coreUsages.reduce((a, b) => a + b, 0) / (coreUsages.length || 1)) * 100;
    const total = Number(totalmem());
    const free = Number(freemem());
    const used = Math.max(0, total - free);
    const usedPct = total > 0 ? Math.round((used / total) * 10000) / 100 : 0;
    return {
      cpuPct: Math.round(avgUsage * 100) / 100,
      ram: { total, free, used, usedPct },
      ts: Date.now(),
    };
  } catch (e) {
    return { cpuPct: 0, ram: { total: 0, free: 0, used: 0, usedPct: 0 }, ts: Date.now() };
  }
}

function broadcast(obj: any) {
  const s = JSON.stringify(obj);
  for (const c of clients) {
    try { c.send(s); } catch (_) {}
  }
}

// Ensure broadcasts are recorded for polling
function recordAndBroadcast(obj: any) {
  try { pushEvent(obj); } catch (_) {}
  try { broadcast(obj); } catch (_) {}
  // send to SSE clients
  try {
    const msg = 'data: ' + JSON.stringify(obj) + "\n\n";
    for (const c of sseClients) {
      try { c.controller.enqueue(msg); } catch (_) {}
    }
  } catch (_) {}
}

const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>PAI Dashboard</title>
  <script src="https://cdn.tailwindcss.com"></script>
</head>
<body class="bg-slate-50 text-slate-900">
  <div id="conn-status" class="fixed top-2 right-2 px-2 py-1 rounded text-xs bg-red-500 text-white">DISCONNECTED</div>
  <div class="p-4 grid grid-cols-3 gap-4 h-screen">
    <div class="col-span-1 bg-white rounded shadow p-4 overflow-auto">
      <h2 class="font-bold mb-2">Active Tasks</h2>
      <div id="tasks"></div>
    </div>
    <div class="col-span-1 bg-white rounded shadow p-4 overflow-auto">
      <h2 class="font-bold mb-2">Agent Logs (Live)</h2>
      <div id="logs" class="text-sm font-mono"></div>
    </div>
    <div class="col-span-1 bg-white rounded shadow p-4 overflow-auto">
      <h2 class="font-bold mb-2">Git & Workflow</h2>
      <h3 class="font-semibold mb-1">System Pulse</h3>
      <div id="system-pulse" class="mb-3">
        <div class="text-sm mb-1">CPU</div>
        <div class="w-full bg-slate-200 rounded h-3 overflow-hidden">
          <div id="cpu-bar" class="h-3 rounded bg-green-500" style="width:0%"></div>
        </div>
        <div class="text-sm mt-2">RAM: <span id="ram-readout">--</span></div>
      </div>
      <pre id="git" class="text-sm"></pre>
    </div>
  </div>
  <script>
    console.log('JS: Script started');
    // Poll for logs and task updates (simple and robust)
    async function handleEvent(obj) {
      const logs = document.getElementById('logs');
      try { console.log('JS: handleEvent', obj && obj.type, obj); } catch (_) {}
      if (obj && obj.type === 'tool') {
        const line = document.createElement('div');
        line.textContent = new Date(obj.ts).toLocaleTimeString() + ' [' + obj.tool + '] ' + (obj.detail || '');
        if (logs) logs.prepend(line); else console.log('JS: logs element missing, event:', obj);
      } else if (obj && obj.type === 'tasks-updated') {
        await loadTasks();
      } else if (obj && obj.type === 'git') {
        const gitEl = document.getElementById('git');
        if (gitEl) gitEl.textContent = obj.summary + '\n' + (obj.entries||[]).map(e => '- ' + e.file + ' (' + e.status + ')').join('\n');
      } else if (obj && obj.type === 'health') {
        try {
          const cpuBar = document.getElementById('cpu-bar');
          const ramReadout = document.getElementById('ram-readout');
          const pct = Number(obj.cpuPct) || 0;
          if (cpuBar) {
            cpuBar.style.width = pct + '%';
            cpuBar.className = 'h-3 rounded ' + (pct < 50 ? 'bg-green-500' : (pct < 80 ? 'bg-yellow-400' : 'bg-red-500'));
          }
          if (ramReadout && obj.ram) {
            const totalGB = (obj.ram.total || 0) / 1024 / 1024 / 1024;
            const usedGB = (obj.ram.used || 0) / 1024 / 1024 / 1024;
            const usedPct = obj.ram.usedPct || Math.round((usedGB / (totalGB || 1)) * 100);
            ramReadout.textContent = usedGB.toFixed(1) + 'GB / ' + totalGB.toFixed(1) + 'GB (' + usedPct + '%)';
          }
          // ensure connection indicator shows CONNECTED on first health
          try { const st = document.getElementById('conn-status'); if (st && st.textContent !== 'CONNECTED') { st.textContent = 'CONNECTED'; st.classList.replace('bg-red-500','bg-green-500'); } } catch(_) {}
        } catch (err) {}
      }
    }

    async function loadTasks(){
      const res = await fetch('/api/tasks');
      const j = await res.json();
      const container = document.getElementById('tasks');
      container.innerHTML = '';
      for (const line of j.active) {
        const div = document.createElement('div');
        div.className = 'flex items-center gap-2 py-1';
        const m = line.match(/^-\s*\[(.| )\]\s*(?:#?(\d+)\s*)?(.*)$/);
        const done = m ? (m[1].toLowerCase()==='x') : false;
        const id = m && m[2] ? m[2] : null;
        const text = m ? m[3] : line;
        const cb = document.createElement('input'); cb.type='checkbox'; cb.checked = done; cb.disabled = done; cb.dataset.id = id;
        cb.onchange = async (ev) => {
          const idv = ev.target.dataset.id;
          if (!idv) return;
          await fetch('/api/tasks', { method: 'POST', headers: {'content-type':'application/json'}, body: JSON.stringify({ action: 'complete', id: Number(idv) }) });
        };
        const span = document.createElement('span'); span.textContent = text; span.className='flex-1';
        div.appendChild(cb); div.appendChild(span);
        container.appendChild(div);
      }
    }

    // Use Server-Sent Events for live updates, fallback to one-time logs fetch
    async function pollLogs(){
      try {
        const res = await fetch('/api/logs');
        if (!res.ok) return;
        const arr = await res.json();
        for (const obj of (arr || [])) handleEvent(obj);
      } catch (e) {}
    }

    function setupSSE() {
      try {
        console.log('JS: EventSource connecting...');
        const es = new EventSource('/api/stream');
        es.onopen = function() {
          try {
            const st = document.getElementById('conn-status');
            if (st) { st.textContent = 'CONNECTED'; st.classList.replace('bg-red-500', 'bg-green-500'); }
            console.log('JS: SSE Connected!');
          } catch (e) {}
        };
        es.onmessage = (e) => {
          try { const obj = JSON.parse(e.data); handleEvent(obj); } catch (err) {}
        };
        es.onerror = (ev) => {
          console.error('JS: SSE Error:', ev);
          console.warn('SSE error, falling back to polling', ev);
          // mark disconnected
          try { const st = document.getElementById('conn-status'); if (st) { st.textContent = 'DISCONNECTED'; st.classList.replace('bg-green-500','bg-red-500'); } } catch(_) {}
          // keep polling as a fallback
          setInterval(pollLogs, 1500);
        };
      } catch (e) {
        // EventSource not supported — fallback to polling
        setInterval(pollLogs, 1500);
      }
    }

    loadTasks();
    // initial load of recent logs, then open SSE
    pollLogs().then(() => setupSSE());
    setInterval(()=> fetch('/api/git').then(r=>r.json()).then(j=>{ handleEvent({ type: 'git', ...j }) }), 15000);
  </script>
</body>
</html>`;

serve({
  port: PORT,
  fetch: async (req) => {
    const url = new URL(req.url);
    if (url.pathname === '/ws') {
        try {
          // Prefer Bun.upgradeWebSocket when available
          if (typeof (globalThis as any).Bun !== 'undefined' && typeof (globalThis as any).Bun.upgradeWebSocket === 'function') {
            const { socket, response } = (globalThis as any).Bun.upgradeWebSocket(req);
            const ws = socket as WebSocket;
            clients.add(ws);
            ws.addEventListener('message', (ev) => { try { const obj = JSON.parse(ev.data as string); broadcast(obj); } catch (_) {} });
            ws.addEventListener('close', () => clients.delete(ws));
            return response;
          }
          // Fallback to older runtime shape
          const { 0: sock } = (req as any).websocket();
          const ws = sock as WebSocket;
          clients.add(ws);
          ws.addEventListener('message', (ev) => { try { const obj = JSON.parse(ev.data as string); broadcast(obj); } catch (_) {} });
          ws.addEventListener('close', () => clients.delete(ws));
          return new Response(null, { status: 101 });
        } catch (e) {
          try { console.error('WebSocket upgrade error:', e); } catch (_) {}
          return new Response('WebSocket upgrade failed: ' + (e && e.message ? e.message : String(e)), { status: 500 });
        }
    }

    if (url.pathname === '/' ) {
      try {
        // Inject current tasks and recent logs server-side so the UI shows content even
        // if the browser blocks or the JS errors. This provides an immediate fallback.
        const j = await readTasksJson().catch(()=> ({ header: '# Tasks', active: [], archive: [] }));
        const tasksHtml = (j.active || []).map(line => {
          const m = line.match(/^-\s*\[(.| )\]\s*(?:#?(\d+)\s*)?(.*)$/);
          const done = m ? (m[1].toLowerCase()==='x') : false;
          const id = m && m[2] ? m[2] : null;
          const text = m ? m[3] : line;
          return `<div class="flex items-center gap-2 py-1"><input type=checkbox ${done? 'checked disabled':''} data-id="${id||''}" /> <span class="flex-1">${text}</span></div>`;
        }).join('\n');

        const logs = recentEvents.slice(0,100);
        const logsHtml = (logs || []).map(ev => {
          try { return `<div>${new Date(ev.ts || Date.now()).toLocaleTimeString()} [${ev.type||ev.tool||'evt'}] ${String(ev.detail||'')}</div>`; } catch (_) { return ''; }
        }).join('\n');

        const git = await getGitStatus().catch(()=> ({ summary: 'git unavailable', entries: [] }));
        const dynamic = html.replace('<div id="tasks"></div>', `<div id="tasks">${tasksHtml}</div>`).replace('<div id="logs" class="text-sm font-mono"></div>', `<div id="logs" class="text-sm font-mono">${logsHtml}</div>`).replace('<pre id="git" class="text-sm"></pre>', `<pre id="git" class="text-sm">${git.summary}\n${(git.entries||[]).map(e=>`- ${e.file} (${e.status})`).join('\n')}</pre>`);
        return new Response(dynamic, { headers: { 'content-type': 'text/html' } });
      } catch (e:any) {
        return new Response(html, { headers: { 'content-type': 'text/html' } });
      }
    }

    if (url.pathname === '/api/tasks' && req.method === 'GET') {
      const j = await readTasksJson();
      return new Response(JSON.stringify(j), { headers: { 'content-type': 'application/json' } });
    }

    if (url.pathname === '/api/tasks' && req.method === 'POST') {
      try {
        const body = await req.json();
        const { active, archive } = await readTasksJson();
        if (body.action === 'complete' && typeof body.id === 'number') {
          // find and remove
          let removed = null;
          for (let i=0;i<active.length;i++) {
            const m = active[i].match(/^-\s*\[(.| )\]\s*(?:#?(\d+)\s*)?(.*)$/);
            if (m && Number(m[2]) === body.id) { removed = { line: active[i], id: body.id, text: m[3] }; active.splice(i,1); break; }
          }
          if (removed) {
            const now = new Date().toISOString();
            archive.push(removed.line + `  (completed: ${now})`);
            await writeTasksFromParts(active, archive);
            recordAndBroadcast({ type: 'tasks-updated', ts: Date.now() });
            return new Response(JSON.stringify({ ok: true }), { headers: { 'content-type': 'application/json' } });
          }
          return new Response(JSON.stringify({ ok: false, error: 'not found' }), { headers: { 'content-type': 'application/json' }, status: 404 });
        }
        if (body.action === 'add' && body.text) {
          // compute next id
          const parsed = active.map(l => { const m = l.match(/^-\s*\[(.| )\]\s*(?:#?(\d+)\s*)?(.*)$/); return m ? { id: m[2] ? Number(m[2]) : null, text: m[3] } : null; });
          const maxId = parsed.reduce((m,p)=> (p && p.id && p.id>m? p.id:m), 0);
          const next = maxId + 1;
          active.push(`- [ ] #${next} ${body.text}`);
          await writeTasksFromParts(active, archive);
          recordAndBroadcast({ type: 'tasks-updated', ts: Date.now() });
          return new Response(JSON.stringify({ ok: true }), { headers: { 'content-type': 'application/json' } });
        }
        return new Response(JSON.stringify({ ok: false, error: 'invalid body' }), { headers: { 'content-type': 'application/json' }, status: 400 });
      } catch (e:any) {
        return new Response(JSON.stringify({ ok: false, error: e.message || String(e) }), { headers: { 'content-type': 'application/json' }, status: 500 });
      }
    }

    // Server-Sent Events stream for live logs
    if (url.pathname === '/api/stream' && req.method === 'GET') {
      try {
        const stream = new ReadableStream({
          start(controller) {
            const id = nextSseId++;
            const client = { id, controller, ka: null, hi: null } as any;
            sseClients.add(client);
            try { console.log(`📡 SSE: New client connected (ID: ${id})`); } catch(_) {}

            // send a one-time welcome/system initialization event on first connection
            try {
              if (!welcomeSent) {
                welcomeSent = true;
                recordAndBroadcast({ type: 'tool', tool: 'system', detail: '[SYSTEM]: Sovereign Workspace Initialized. Waiting for input...', ts: Date.now() });
              }
            } catch (_) {}

            // immediately flush a comment so the browser knows the stream is active
            try { controller.enqueue(': ok\n\n'); } catch(_) {}
            // force a small JSON data flush so some clients immediately process the stream
            try { controller.enqueue('data: ' + JSON.stringify({ type: 'tool', tool: 'system', detail: 'Connection established', ts: Date.now() }) + '\n\n'); } catch(_) {}

            // send recent history first (oldest first)
            const history = recentEvents.slice(0, 100).slice().reverse();
            for (const ev of history) {
              try { controller.enqueue('data: ' + JSON.stringify(ev) + '\n\n'); } catch (_) {}
            }

            // health ping every 3s (send a 'health' event)
            client.hi = setInterval(() => {
              try {
                const h = getSystemHealth();
                controller.enqueue('data: ' + JSON.stringify(Object.assign({ type: 'health' }, h)) + '\n\n');
              } catch (_) {}
            }, 3000);

            // keep-alive comment every 15s
            client.ka = setInterval(() => {
              try { controller.enqueue(': keep-alive\n\n'); } catch (_) {}
            }, 15000);

            // cleanup on client disconnect
            try { req.signal.addEventListener('abort', () => {
              clearInterval(client.ka);
              clearInterval(client.hi);
              sseClients.delete(client);
              try { controller.close(); } catch(_) {}
            }); } catch (_) {}
          }
        });
        return new Response(stream, { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive' } });
      } catch (e:any) {
        return new Response('SSE failed: ' + (e && e.message ? e.message : String(e)), { status: 500 });
      }
    }

      if (url.pathname === '/api/events' && req.method === 'POST') {
        try {
          const body = await req.json().catch(() => null);
          if (body) {
            recordAndBroadcast(body);
            return new Response(JSON.stringify({ ok: true }), { headers: { 'content-type': 'application/json' } });
          }
          return new Response(JSON.stringify({ ok: false, error: 'no body' }), { headers: { 'content-type': 'application/json' }, status: 400 });
        } catch (e:any) {
          return new Response(JSON.stringify({ ok: false, error: e.message || String(e) }), { headers: { 'content-type': 'application/json' }, status: 500 });
        }
      }

      if (url.pathname === '/api/logs' && req.method === 'GET') {
        return new Response(JSON.stringify(recentEvents.slice(0, 100)), { headers: { 'content-type': 'application/json' } });
      }

    if (url.pathname === '/api/git') {
      try {
        const { stdout } = await exec('git status --porcelain').catch(()=> ({ stdout: '' }));
        const lines = (stdout || '').split(/\r?\n/).map(l=>l.trim()).filter(Boolean);
        const entries = lines.map(l=> ({ raw: l, status: l.slice(0,2).trim(), file: l.slice(3).trim() }));
        const summary = entries.length === 0 ? 'Clean working tree' : `${entries.length} file(s) with uncommitted changes`;
        return new Response(JSON.stringify({ summary, entries }), { headers: { 'content-type': 'application/json' } });
      } catch (e:any) {
        return new Response(JSON.stringify({ summary: 'git error', entries: [] }), { headers: { 'content-type': 'application/json' } });
      }
    }

    if (url.pathname === '/api/memory') {
      const txt = await fs.readFile(JOURNAL, 'utf8').catch(()=> '');
      return new Response(JSON.stringify({ journal: txt }), { headers: { 'content-type': 'application/json' } });
    }

    return new Response('Not found', { status: 404 });
  }
});

console.log(`🚀 PAI Dashboard listening on http://0.0.0.0:${PORT}`);
