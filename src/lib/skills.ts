/**
// Tasks file helpers with Archive support
async function readTasksFile() {
  await ensureTasksFile();
  const txt = await fs.readFile(TASKS_FILE, 'utf8').catch(() => '');
  const lines = txt.split(/\r?\n/);
  const headerLine = lines.find(l => l.trim().startsWith('#')) || '# Tasks';
  const bodyStart = lines.indexOf(headerLine) + 1;
  const afterHeader = lines.slice(bodyStart).map(l => l.replace(/\r?\n/, ''));
  const archiveIdx = afterHeader.findIndex(l => /^##\s*Archive/i.test(l));
  if (archiveIdx === -1) {
    const active = afterHeader.map(l => l.trim()).filter(Boolean);
    return { header: headerLine, activeLines: active, archiveLines: [] as string[] };
  }
  const active = afterHeader.slice(0, archiveIdx).map(l => l.trim()).filter(Boolean);
  const archive = afterHeader.slice(archiveIdx + 1).map(l => l.trim()).filter(Boolean);
  return { header: headerLine, activeLines: active, archiveLines: archive };
}

async function readTasks() {
  const f = await readTasksFile();
  return f.activeLines;
}

async function writeTasks(allLines: string[]) {
  try {
    // split incoming lines into active and done
    const parsed = allLines.map(l => parseTaskLine(l));
    const active = parsed.filter(p => !p.done).map(p => formatTaskLine({ done: false, id: p.id ?? undefined, text: p.text }));
    const done = parsed.filter(p => p.done).map(p => ({ done: true, id: p.id ?? undefined, text: p.text }));

    // load existing archive and append done items with timestamp
    const existing = await readTasksFile().catch(() => ({ header: '# Tasks', activeLines: [], archiveLines: [] as string[] }));
    const newArchive = existing.archiveLines.slice();
    const now = new Date();
    const ts = now.toISOString();
    for (const d of done) {
      const line = formatTaskLine({ done: true, id: d.id, text: d.text }) + `  (completed: ${ts})`;
      newArchive.push(line);
    }

    const contentLines = ['# Tasks', ''].concat(active, ['', '## Archive', '']).concat(newArchive);
    const content = contentLines.join('\n') + '\n';
    if (typeof (globalThis as any).Bun !== 'undefined' && typeof (globalThis as any).Bun.write === 'function') {
      try { (globalThis as any).Bun.write(TASKS_FILE, content); return; } catch (_) {}
    }
    await fs.writeFile(TASKS_FILE, content, 'utf8');
  } catch (_) {}
}
 * Returns either a single ReadResult or an array of ReadResult.
 */
async function readFileContent(paths: string | string[]) {
  if (Array.isArray(paths)) {
    const results = [] as ReadResult[];
    for (const p of paths) results.push(await readSingleFile(p));
    return results;
  }
  return await readSingleFile(paths as string);
}

// --- .aiignore support --------------------------------------------------
let aiIgnorePatterns: string[] | null = null;
let ignoreMatcher: any = null;
async function loadAiIgnore() {
  if (aiIgnorePatterns !== null) return aiIgnorePatterns;
  aiIgnorePatterns = [];
  try {
    const p = join(PROJECT_ROOT, '.aiignore');
    const txt = await fs.readFile(p, 'utf8').catch(() => '');
    aiIgnorePatterns = txt
      .split(/\r?\n/)
      .map(l => l.trim())
      .filter(l => l && !l.startsWith('#'));
    // try to use the 'ignore' library for robust matching
    try {
      const igmod = await import('ignore').catch(() => null);
      if (igmod && typeof igmod.default === 'function') {
        ignoreMatcher = igmod.default();
        ignoreMatcher.add(aiIgnorePatterns);
      }
    } catch (_) {
      ignoreMatcher = null;
    }
  } catch (_) {
    aiIgnorePatterns = [];
  }
  return aiIgnorePatterns;
}

function parseTaskLine(line: string) {
  // Expect lines like '- [ ] #1 Task text' or '- [x] #2 Task text' or legacy '- [ ] Task'
  const m = line.match(/^[-\s]*-?\s*\[(.| )\]\s*(?:#?(\d+)\s*)?(.*)$/);
  if (m) {
    const done = (m[1] || ' ').toLowerCase() === 'x';
    const id = m[2] ? Number(m[2]) : null;
    const text = (m[3] || '').trim();
    return { done, id, text } as { done: boolean; id: number | null; text: string };
  }
  return { done: false, id: null, text: line } as { done: boolean; id: number | null; text: string };
}

function formatTaskLine(t: { done: boolean; text: string; id?: number | null }) {
  const idPart = typeof t.id === 'number' ? ` #${t.id}` : '';
  return `- [${t.done ? 'x' : ' '}]${idPart} ${t.text}`.trim();
}

async function addTask(text: string) {
  const lines = await readTasks();
  // determine next ID
  const parsed = lines.map(l => parseTaskLine(l));
  const maxId = parsed.reduce((m, p) => (p.id && p.id > m ? p.id : m), 0);
  const nextId = maxId + 1;
  lines.push(formatTaskLine({ done: false, id: nextId, text }));
  await writeTasks(lines);
  return lines;
}

async function markTaskDone(identifier: string) {
  const lines = await readTasks();
  let changed = false;
  const parsed = lines.map(l => parseTaskLine(l));

  const idMatch = (identifier || '').toString().trim().match(/^#?(\d+)$/);
  if (idMatch) {
    const id = Number(idMatch[1]);
    for (let i=0;i<parsed.length;i++) {
      if (parsed[i].id === id && !parsed[i].done) { parsed[i].done = true; changed = true; break; }
    }
  } else {
    // Strict text match (case-insensitive full or startsWith). Do NOT fuzzy-match.
    const needle = (identifier || '').toString().trim().toLowerCase();
    for (let i=0;i<parsed.length;i++) {
      const txt = (parsed[i].text || '').toLowerCase();
      if (!parsed[i].done && (txt === needle || txt.startsWith(needle))) { parsed[i].done = true; changed = true; break; }
    }
  }

  const out = parsed.map(p => formatTaskLine({ done: p.done, id: p.id, text: p.text }));
  if (changed) await writeTasks(out);
  return { changed, lines: out };
}

async function getParsedTasks() {
  const lines = await readTasks();
  return lines.map(l => parseTaskLine(l));
}

async function summarizeTasks() {
  const parsed = await getParsedTasks();
  if (!parsed || parsed.length === 0) return 'No tasks found.';
  const todo = parsed.filter(p => !p.done).map(p => `- #${p.id || '?'} ${p.text}`);
  const done = parsed.filter(p => p.done).map(p => `- #${p.id || '?'} ${p.text}`);
  const parts = [] as string[];
  parts.push(`Tasks Summary:`);
  parts.push(`Pending (${todo.length}):`);
  parts.push(todo.slice(0,50).join('\n') || '- (none)');
  parts.push('');
  parts.push(`Completed (${done.length}):`);
  parts.push(done.slice(0,50).join('\n') || '- (none)');
  return parts.join('\n');
}

function suggestCommitMessageFromDone(doneTasks: { done: boolean; id: number | null; text: string }[]) {
  const entries = (doneTasks || []).filter(d => d && d.text).map(d => ({ id: d.id, text: d.text }));
  if (!entries || entries.length === 0) return '';
  const first = entries[0];
  const text = (first.text || '').toLowerCase();
  // determine prefix: refactor > docs > fix > feat > chore
  const isRefactor = /\b(refactor|clean|cleanup|restructure)\b/i.test(text);
  const isDocs = /\b(readme|doc|docs|documentation)\b/i.test(text);
  const isFix = /\b(bug|fix|fixes|fixing|bugfix|hotfix)\b/i.test(text);
  const isFeat = /\b(add|feature|new feature|implement|implementing|create|added)\b/i.test(text);
  const prefix = isRefactor ? 'refactor' : isDocs ? 'docs' : isFix ? 'fix' : isFeat ? 'feat' : 'chore';
  const short = (s: string) => (s.length > 60 ? s.slice(0,57) + '...' : s);
  const idPart = first.id ? ` (#${first.id})` : '';
  if (entries.length === 1) return `${prefix}: ${short(first.text)}${idPart}`;
  // multiple entries: summarize
  const list = entries.slice(0,3).map(e => short(e.text)).join(', ');
  const ids = entries.slice(0,3).map(e => e.id ? `#${e.id}` : '?').join(',');
  return `${prefix}: completed ${entries.length} tasks: ${list} (${ids}${entries.length>3? ', ...':''})`;
}
      try {
        const stat = await fs.stat(p);
        if (stat.isDirectory()) {
          // small protection: don't recurse into node_modules or .git unless explicitly allowed
          if (it === 'node_modules' || it === '.git') continue;
          await walk(p);
        } else if (it === 'package.json') {
          try {
            const txt = await fs.readFile(p, 'utf8');
            const j = JSON.parse(txt);
            pkgs.push({ path: relp, name: j.name, version: j.version, deps: j.dependencies ? Object.keys(j.dependencies) : [] });
          } catch (_) {}
        }
      } catch (_) {}
    }
  }

  await walk(PROJECT_ROOT);

  if (pkgs.length > 0) {
    entries.push('Packages found:');
    for (const pkg of pkgs) {
      entries.push(`- ${pkg.path}: ${pkg.name || 'unknown'}@${pkg.version || '??'} deps=${(pkg.deps || []).slice(0,5).join(',')}`);
    }
  }

  const map = entries.join('\n');
  projectMapCache = { map, updatedAt: Date.now() };
  return map;
}

export async function getProjectMap() {
  if (!projectMapCache) return await buildProjectMap();
  // refresh if older than 5 minutes
  if (Date.now() - projectMapCache.updatedAt > 5 * 60 * 1000) {
    buildProjectMap().catch(() => {});
  }
  return projectMapCache.map;
}

export async function startProjectMapper({ intervalMs = 5 * 60 * 1000 } = {}) {
  // build immediately and schedule background refresh
  await buildProjectMap().catch(() => {});
  setInterval(() => buildProjectMap().catch(() => {}), intervalMs).unref?.();
}

// --- Web search cache --------------------------------------------------
const webCache = new Map<string, { ts: number; data: any }>();
const WEB_CACHE_TTL = 1000 * 60 * 30; // 30 minutes
const CACHE_DIR = join(PROJECT_ROOT, '.cache');
const CACHE_FILE = join(CACHE_DIR, 'web_search.json');
const TASKS_FILE = join(PROJECT_ROOT, 'tasks.md');
const LAST_BRIEFING_FILE = join(CACHE_DIR, 'last_briefing.json');

// --- Tasks / Executive Assistant -------------------------------------
async function ensureTasksFile() {
  try {
    await fs.access(TASKS_FILE).catch(async () => {
      await fs.writeFile(TASKS_FILE, '# Tasks\n\n', 'utf8');
    });
  } catch (_) {}
}

async function readTasks() {
  try {
    await ensureTasksFile();
    const txt = await fs.readFile(TASKS_FILE, 'utf8').catch(() => '');
    const lines = txt.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    // return everything after header
    return lines.slice(lines[0] && lines[0].startsWith('#') ? 1 : 0);
  } catch (_) { return []; }
}

async function writeTasks(lines: string[]) {
  try {
    const content = ['# Tasks', ''].concat(lines).join('\n') + '\n';
    // prefer Bun.write when available for atomicity
    if (typeof (globalThis as any).Bun !== 'undefined' && typeof (globalThis as any).Bun.write === 'function') {
      try { (globalThis as any).Bun.write(TASKS_FILE, content); return; } catch (_) {}
    }
    await fs.writeFile(TASKS_FILE, content, 'utf8');
  } catch (_) {}
}

function parseTaskLine(line: string) {
  // Expect lines like '- [ ] Task text' or '- [x] Task'
  const m = line.match(/^-\s*\[(.| )\]\s*(.*)$/);
  if (m) return { done: (m[1] || ' ').toLowerCase() === 'x', text: m[2].trim() };
  return { done: false, text: line };
}

function formatTaskLine(t: { done: boolean; text: string }) {
  return `- [${t.done ? 'x' : ' '}] ${t.text}`;
}

async function addTask(text: string) {
  const lines = await readTasks();
  lines.push(formatTaskLine({ done: false, text }));
  await writeTasks(lines);
  return lines;
}

async function markTaskDone(text: string) {
  const lines = await readTasks();
  let changed = false;
  const parsed = lines.map(l => parseTaskLine(l));
  for (let i=0;i<parsed.length;i++) {
    if (!parsed[i].done && parsed[i].text.toLowerCase().includes(text.toLowerCase())) {
      parsed[i].done = true; changed = true; break;
    }
  }
  const out = parsed.map(formatTaskLine);
  if (changed) await writeTasks(out);
  return { changed, lines: out };
}

async function summarizeTasks() {
  const lines = await readTasks();
  if (!lines || lines.length === 0) return 'No tasks found.';
  const parsed = lines.map(l => parseTaskLine(l));
  const todo = parsed.filter(p => !p.done).map(p => `- ${p.text}`);
  const done = parsed.filter(p => p.done).map(p => `- ${p.text}`);
  const parts = [] as string[];
  parts.push(`Tasks Summary:`);
  parts.push(`Pending (${todo.length}):`);
  parts.push(todo.slice(0,50).join('\n') || '- (none)');
  parts.push('');
  parts.push(`Completed (${done.length}):`);
  parts.push(done.slice(0,50).join('\n') || '- (none)');
  return parts.join('\n');
}

async function loadLastBriefingDate() {
  try {
    const txt = await fs.readFile(LAST_BRIEFING_FILE, 'utf8').catch(() => '');
    if (!txt) return null;
    const obj = JSON.parse(txt);
    return obj.date || null;
  } catch (_) { return null; }
}

async function saveLastBriefingDate(dateStr: string) {
  try {
    await fs.mkdir(CACHE_DIR, { recursive: true });
    await fs.writeFile(LAST_BRIEFING_FILE, JSON.stringify({ date: dateStr }), 'utf8');
  } catch (_) {}
}

// --- Git awareness ----------------------------------------------------
async function getGitStatus() {
  try {
    const { stdout } = await exec('git status --porcelain');
    const lines = stdout.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    // each line starts with XY then path
    const entries = lines.map(l => ({ raw: l, status: l.slice(0,2).trim(), file: l.slice(3).trim() }));
    if (entries.length === 0) return { summary: 'Clean working tree', entries: [] };
    const summary = `${entries.length} file(s) with uncommitted changes`;
    try { import('./dashboardClient').then(m=>m.sendEvent({ type: 'tool', tool: 'gitStatus', detail: summary, entries })).catch(()=>{}); } catch(_){}
    return { summary, entries };
  } catch (e) {
    return { summary: 'git not available or repo not initialized', entries: [] };
  }
}

async function loadWebCacheFromDisk() {
  try {
    const txt = await fs.readFile(CACHE_FILE, 'utf8').catch(() => '');
    if (!txt) return;
    const obj = JSON.parse(txt);
    for (const k of Object.keys(obj || {})) {
      webCache.set(k, obj[k]);
    }
  } catch (e) {
    // ignore
  }
}

async function saveWebCacheToDisk() {
  try {
    await fs.mkdir(CACHE_DIR, { recursive: true });
    const obj: Record<string, any> = {};
    for (const [k,v] of webCache.entries()) obj[k] = v;
    await fs.writeFile(CACHE_FILE, JSON.stringify(obj, null, 2), 'utf8');
  } catch (e) {
    // ignore
  }
}

async function cachedWebSearch(query: string) {
  const key = query.trim().toLowerCase();
  const now = Date.now();
  const existing = webCache.get(key);
  if (existing && now - existing.ts < WEB_CACHE_TTL) return existing.data;
  const data = await rawWebSearch(query).catch(() => []);
  // attach Source field and normalize
  const normalized = (data || []).map((r: any) => ({ title: r.title, snippet: r.snippet, url: r.url, source: r.source || r.url }));
  webCache.set(key, { ts: now, data: normalized });
  // persist cache
  saveWebCacheToDisk().catch(() => {});
  try { import('./dashboardClient').then(m=>m.sendEvent({ type: 'tool', tool: 'webSearch', detail: query, results: normalized.length })).catch(()=>{}); } catch(_){}
  return normalized;
}

async function rawWebSearch(query: string) {
  // Try to use duck-duck-scrape if available; otherwise fallback to DuckDuckGo HTML scrape
  try {
    const dd = await import('duck-duck-scrape').catch(() => null);
    if (dd && typeof dd.search === 'function') {
      const res = await dd.search(query, { limit: 3 });
      return (res || []).slice(0, 3).map((r: any) => ({ title: r.title, snippet: r.snippet, url: r.url }));
    }
  } catch (_) {}

  // Fallback: query DuckDuckGo HTML and extract snippet-like lines
  try {
    const url = 'https://duckduckgo.com/html/?q=' + encodeURIComponent(query);
    const r = await fetch(url, { headers: { 'User-Agent': 'PAI/1.0' } });
    const txt = await r.text();
    const snippets: Array<any> = [];
    const linkRe = /<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>(.*?)<\/a>/gsi;
    let m;
    while ((m = linkRe.exec(txt)) && snippets.length < 3) {
      const urlFound = m[1];
      const title = m[2].replace(/<[^>]+>/g, '').trim();
      const snippetRe = new RegExp(title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[\s\S]{0,200}?(<div class="result__snippet">([\s\S]*?)<\/div>)', 'i');
      const sn = snippetRe.exec(txt);
      const snippet = sn ? sn[2].replace(/<[^>]+>/g, '').trim() : '';
      snippets.push({ title, snippet, url: urlFound, source: urlFound });
    }
    return snippets;
  } catch (err) {
    return [];
  }
}

// Load cache on module init
loadWebCacheFromDisk().catch(() => {});
// public webSearch uses a cached wrapper
async function webSearch(query: string) {
  return await cachedWebSearch(query);
}

// --- Intent classifier -------------------------------------------------
function classifyIntent(text: string) {
  const lower = (text || '').toLowerCase();
  // find filename-like tokens
  const fileRe = /([\w\-./]+\.(ts|js|json|md|tsx|jsx|py|go))/gi;
  const files = [] as string[];
  let m;
  while ((m = fileRe.exec(text))) {
    files.push(m[1]);
  }

  // heuristics
  if (files.length >= 1 && (/analyz|compare|connection|between|trace|review|diff/i.test(text))) {
    return { type: 'file_read', files: Array.from(new Set(files)) };
  }
  if (files.length >= 1 && /open|show|read|cat|print/i.test(text)) {
    return { type: 'file_read', files: Array.from(new Set(files)) };
  }
  if (lower.startsWith('search:') || lower.includes('search for') || lower.includes('look up') || lower.includes('online')) {
    const q = (text.match(/search:\s*(.*)/i) || [])[1] || text;
    return { type: 'search', query: q.trim() };
  }
  // if mentions code but no files, ask for clarification
  if (/code|function|class|server|skill|module|file|project/i.test(text)) {
    return { type: 'unclear_code', hint: 'user_mentions_code' };
  }
  return { type: 'unknown' };
}

/**
 * Enhanced prepareContext: detect if the prompt needs search or file access,
 * run the appropriate tool, and prepend the results to the system prompt.
 */
export async function prepareContext(payload: any) {
  try {
    // Keep a lifecycle log
    try { console.log('Skill System Check: evaluating tools...'); } catch (_) {}

    const messages: any[] = payload?.messages || [];
    const userMsg = messages.slice().reverse().find((m: any) => (m.role || 'user') === 'user');
    const text: string = (userMsg && userMsg.content) || '';

    const intent = classifyIntent(text || '');

    // Always include the Project Map at the top so the model has project awareness
    const projectMap = await getProjectMap().catch(() => '(project map unavailable)');

      // Handle task modification triggers before anything else
      const userLower = (text || '').toLowerCase();
      // Add task: <text>
      const addMatch = text.match(/^\s*add task:\s*(.+)/i);
      if (addMatch) {
        const taskText = addMatch[1].trim();
        const lines = await addTask(taskText).catch(() => []);
          // broadcast to dashboard (best-effort)
          try { import('./dashboardClient').then(m=>m.sendEvent({ type: 'tool', tool: 'taskAdded', detail: taskText } )).catch(()=>{}); } catch(_){}
        const summary = await summarizeTasks().catch(() => 'No tasks');
        return { prependMessages: [ { role: 'system', content: `Task added: ${taskText}` }, { role: 'system', content: summary } ] };
      }

      // Done / Complete triggers — prefer numeric IDs like 'Done #1' or 'Complete 2'
      const doneMatch = text.match(/^\s*(?:done with|done|complete)\b[:\s]*([\s\S]+)/i);
      if (doneMatch) {
        const matchText = doneMatch[1].trim();
        const res = await markTaskDone(matchText).catch(() => ({ changed: false, lines: [] }));
          try { import('./dashboardClient').then(m=>m.sendEvent({ type: 'tool', tool: 'taskCompleted', detail: matchText, success: !!res.changed } )).catch(()=>{}); } catch(_){}
        const summary = await summarizeTasks().catch(() => 'No tasks');
        return { prependMessages: [ { role: 'system', content: res.changed ? `Marked done: ${matchText}` : `No matching task found for: ${matchText} — try 'Done #1'` }, { role: 'system', content: summary } ] };
      }

      // Docker / MCP quick intents: list containers or show logs
      try {
        const listContainersRe = /\b(list|what|which)\b.*\bcontainers\b.*\brunning\b/i;
        const showLogsRe = /\b(show|show me|display)\b.*\blogs?\b.*\bfor\b\s*([\w\-_.:\/]+)\b/i;
        if (listContainersRe.test(text)) {
          try { import('./dashboardClient').then(dc=>dc.sendEvent({ type: 'tool', tool: 'docker', detail: 'Listing containers...' })).catch(()=>{}); } catch(_){}
          const mm = await import('./mcp-manager').catch(() => null);
          if (mm && mm.listContainers) {
            const out = await mm.listContainers(true).catch(() => ({ ok: false }));
            const parts: any[] = [{ role: 'system', content: `Project Map:\n${projectMap}` }];
            if (!out || !out.ok) {
              parts.push({ role: 'system', content: 'Docker: Unable to list containers — MCP client unavailable or error.' });
            } else {
              const list = (out.containers || []).slice(0,50).map((c: any) => {
                // support different shapes
                const id = c.Id || c.id || c.ID || (c.container && c.container.Id) || '';
                const names = (c.Names && Array.isArray(c.Names)) ? c.Names.join(', ') : (c.Name || c.name || '');
                const status = c.State || c.state || c.Status || c.status || c.StatusText || '';
                const img = c.Image || c.image || '';
                return `- ${id ? id.slice(0,12) : ''} ${names || img} ${status ? '(' + status + ')' : ''}`.trim();
              });
              parts.push({ role: 'system', content: `Docker containers (${list.length}):\n${list.join('\n') || '- (none)'} ` });
            }
            return { prependMessages: parts };
          }
        }

        const lm = text.match(showLogsRe);
        if (lm) {
          const containerId = lm[2];
          try { import('./dashboardClient').then(dc=>dc.sendEvent({ type: 'tool', tool: 'docker', detail: `Fetching logs for ${containerId}` })).catch(()=>{}); } catch(_){}
          const mm = await import('./mcp-manager').catch(() => null);
          if (mm && mm.getContainerLogs) {
            const out = await mm.getContainerLogs(containerId, { tail: 500 }).catch(() => ({ ok: false }));
            const parts: any[] = [{ role: 'system', content: `Project Map:\n${projectMap}` }];
            if (!out || !out.ok) {
              parts.push({ role: 'system', content: `Docker: Unable to fetch logs for '${containerId}'.` });
            } else {
              const logs = typeof out.logs === 'string' ? out.logs : (Array.isArray(out.logs) ? out.logs.join('\n') : JSON.stringify(out.logs));
              const snippet = logs.length > 4000 ? logs.slice(0,4000) + '\n...[truncated]' : logs;
              parts.push({ role: 'system', content: `Logs for ${containerId}:\n${snippet}` });
            }
            return { prependMessages: parts };
          }
        }
      } catch (_) {}

      if (intent.type === 'file_read' && intent.files && intent.files.length > 0) {
        // Read multiple files requested
        const toRead = intent.files.map((f: string) => f.replace(/^\.\//, ''));
        const results = await readFileContent(toRead);
        // Prepare token accounting
        const projTokens = estimateTokens(projectMap);
        const fileResults = Array.isArray(results) ? results as ReadResult[] : [results as ReadResult];
        const fileTokensArr = fileResults.map(r => r.ok ? estimateTokens((r as any).content) : 0);
        const totalFileTokens = fileTokensArr.reduce((a,b) => a+b, 0);
        let totalTokens = projTokens + totalFileTokens + 50; // reserve for system messages
        let truncated = false;

        // If over limit, attempt to truncate least-important parts (file contents)
        if (totalTokens > MAX_INJECT_TOKENS) {
          truncated = true;
          let allowedForFiles = Math.max(0, MAX_INJECT_TOKENS - projTokens - 50);
          const okFiles = fileResults.filter((r: any) => r.ok) as { ok: true; path: string; content: string }[];
          // allocate allowed tokens proportionally by size
          const sizes = okFiles.map(f => f.content.length);
          const totalChars = sizes.reduce((a,b)=>a+b,0) || 1;
          for (let i=0;i<okFiles.length;i++) {
            const f = okFiles[i];
            const proportion = sizes[i] / totalChars;
            const allowedTokens = Math.max(8, Math.floor(allowedForFiles * proportion));
            const truncatedContent = truncateToCharsForTokens(f.content, allowedTokens);
            f.content = truncatedContent;
          }
        }

        const parts: any[] = [];
        if (truncated) parts.push({ role: 'system', content: '[SYSTEM: Context truncated to fit model limits]' });
        parts.push({ role: 'system', content: `Project Map:\n${projectMap}` });
        for (const r of fileResults) {
          if (r.ok) parts.push({ role: 'system', content: `File (${r.path}):\n${r.content}` });
          else parts.push({ role: 'system', content: `Failed to read ${r.path}: ${r.error}` });
        }
        parts.push({ role: 'system', content: 'System: PAI Active — requested files injected for context.' });
        try { import('./dashboardClient').then(m=>m.sendEvent({ type: 'tool', tool: 'readFiles', detail: intent.files.join(', ') })).catch(()=>{}); } catch(_){}
        return { prependMessages: parts };
      }

    if (intent.type === 'search' && intent.query) {
      const q = intent.query;
      const results = await webSearch(q);
      const snippetsArr = (results || []).map((r: any, i: number) => ({ text: `${i+1}. ${r.title || ''}\n${r.snippet || ''}\n${r.url || ''}`, orig: r }));
      const projTokens = estimateTokens(projectMap);
      const searchTokens = snippetsArr.map(s => estimateTokens(s.text)).reduce((a,b)=>a+b,0);
      let truncated = false;
      if (projTokens + searchTokens + 50 > MAX_INJECT_TOKENS) {
        // drop search results entirely as first measure
        truncated = true;
      }

      const parts: any[] = [];
      if (truncated) parts.push({ role: 'system', content: '[SYSTEM: Context truncated to fit model limits — web search results omitted]' });
      parts.push({ role: 'system', content: `Project Map:\n${projectMap}` });
      if (!truncated) parts.push({ role: 'system', content: `Web search results for "${q}":\n\n${snippetsArr.map(s=>s.text).join('\n\n')}` });
      parts.push({ role: 'system', content: 'System: PAI Active — web search results injected for context.' });
      // append git status info
      const git = await getGitStatus().catch(() => ({ summary: 'git unavailable', entries: [] }));
      parts.push({ role: 'system', content: `Git: ${git.summary}${git.entries && git.entries.length ? '\n' + git.entries.slice(0,10).map((e:any)=>`- ${e.file} (${e.status})`).join('\n') : ''}` });
      return { prependMessages: parts };
    }

    if (intent.type === 'unclear_code') {
      // Provide project map and a short list of top-level files to help the user choose
      const top = await fs.readdir(PROJECT_ROOT).catch(() => []);
      const topList = (top || []).slice(0, 50).join('\n');
      return {
        prependMessages: [
          { role: 'system', content: `Project Map:\n${projectMap}` },
          { role: 'system', content: `I detected you mentioned code but it's unclear which files you want. Top-level files and folders:\n${topList}` },
          { role: 'system', content: 'System: Please specify filenames (e.g., server.ts, src/lib/skills.ts) to read them.' },
        ],
      };
    }

    // Morning briefing: if first interaction today or user asked what's on my plate
    const askedBrief = /what('?| i)s on my plate\?|what's on my plate\?|what on my plate/i.test(text || '');
    const lastBrief = await loadLastBriefingDate().catch(() => null);
    const today = new Date().toISOString().slice(0,10);
    if (!lastBrief || lastBrief !== today || askedBrief) {
      const tasksSummary = await summarizeTasks().catch(() => 'No tasks');
      // persist today's briefing so we don't repeat
      await saveLastBriefingDate(today).catch(() => {});
      const git = await getGitStatus().catch(() => ({ summary: 'git unavailable', entries: [] }));
      const gitMsg = `Git: ${git.summary}${git.entries && git.entries.length ? '\n' + git.entries.slice(0,10).map((e:any)=>`- ${e.file} (${e.status})`).join('\n') : ''}`;
      // build commit suggestion from completed tasks
      const parsedTasks = await getParsedTasks().catch(() => [] as any[]);
      const doneTasks = (parsedTasks || []).filter(p => p.done);
      const commitSuggestion = suggestCommitMessageFromDone(doneTasks as any[]);
      const commitMsgPart = commitSuggestion ? { role: 'system', content: `Suggested commit message:\n${commitSuggestion}` } : null;
      const parts: any[] = [ { role: 'system', content: `Project Map:\n${projectMap}` }, { role: 'system', content: `Morning Briefing:\n${tasksSummary}` }, { role: 'system', content: gitMsg } ];
      if (commitMsgPart) parts.push(commitMsgPart);
      // Build a ONE-COMMAND daily workflow suggestion based on git status
      const gitFiles = (git.entries || []).map((e:any)=>e.file || '').filter(Boolean);
      let firstCommand = '';
      const commitMsg = commitSuggestion || 'chore: update';
      if (!gitFiles || gitFiles.length === 0) {
        firstCommand = 'echo "Working tree clean — nothing to commit"';
      } else if (gitFiles.length <= 4) {
        const esc = gitFiles.map(f => f.includes(' ') ? `"${f}"` : f).join(' ');
        firstCommand = `git add ${esc} && git commit -m "${commitMsg}"`;
      } else {
        firstCommand = `git add -A && git commit -m "${commitMsg}"`;
      }
      parts.push({ role: 'system', content: `YOUR DAILY WORKFLOW:\nRun the following command first to record your completed work:\n\n${firstCommand}` });
      return { prependMessages: parts };
    }

    // Default: include Project Map and a minimal skills greeting, but respect token limits
    const projTokens = estimateTokens(projectMap);
    let prepend = [] as any[];
    if (projTokens > MAX_INJECT_TOKENS) {
      const allowed = MAX_INJECT_TOKENS - 20;
      const truncatedMap = truncateToCharsForTokens(projectMap, allowed);
      prepend.push({ role: 'system', content: '[SYSTEM: Context truncated to fit model limits]' });
      prepend.push({ role: 'system', content: `Project Map:\n${truncatedMap}` });
    } else {
      prepend.push({ role: 'system', content: `Project Map:\n${projectMap}` });
    }
    prepend.push({ role: 'system', content: 'System: PAI Active — skills are enabled for this session.' });
    return { prependMessages: prepend };
  } catch (err: any) {
    try { console.warn('Skills.prepareContext error:', err?.message || err); } catch (_) {}
    return { prependMessages: [ { role: 'system', content: 'System: PAI Active — skills available but a tool failed.' } ] };
  }
}

export async function evaluateSkills(_payload: any) {
  // Keep existing simple commands (time/echo)
  try {
    const msgs = _payload?.messages || [];
    const user = msgs.slice().reverse().find((m: any) => (m.role || 'user') === 'user');
    if (user && typeof user.content === 'string') {
      const text = user.content.trim();
      if (text.startsWith('/time')) {
        return { appendToAssistant: `Current server time: ${new Date().toString()}` };
      }
      if (text.startsWith('/echo ')) {
        const rest = text.slice(6);
        return { appendToAssistant: `Echo: ${rest}` };
      }
    }
  } catch (e) {}
  return null;
}

// --- MCP (Docker via MCP) skill wrappers -----------------------------
export async function mcpInit(opts: any = {}) {
  try {
    const m = await import('./mcp-manager').catch(() => null);
    if (!m || !m.initMCP) return { ok: false, error: 'mcp-manager unavailable' };
    const res = await m.initMCP(opts);
    try { import('./dashboardClient').then(dc=>dc.sendEvent({ type: 'tool', tool: 'mcpInit', detail: 'MCP initialized' })).catch(()=>{}); } catch(_){}
    return { ok: true, client: res };
  } catch (err: any) {
    try { import('./dashboardClient').then(dc=>dc.sendEvent({ type: 'tool', tool: 'mcpInit', detail: 'MCP init failed: ' + String(err) })).catch(()=>{}); } catch(_){}
    return { ok: false, error: String(err) };
  }
}

export async function mcpListContainers(all = true) {
  const m = await import('./mcp-manager').catch(() => null);
  if (!m || !m.listContainers) return { ok: false, error: 'mcp-manager unavailable' };
  const res = await m.listContainers(all);
  try { import('./dashboardClient').then(dc=>dc.sendEvent({ type: 'tool', tool: 'mcpList', detail: `listContainers all=${all}`, containers: res.containers ? (res.containers.length||0) : 0 })).catch(()=>{}); } catch(_){}
  return res;
}

export async function mcpGetLogs(containerId: string, opts: any = {}) {
  const m = await import('./mcp-manager').catch(() => null);
  if (!m || !m.getContainerLogs) return { ok: false, error: 'mcp-manager unavailable' };
  const res = await m.getContainerLogs(containerId, opts);
  try { import('./dashboardClient').then(dc=>dc.sendEvent({ type: 'tool', tool: 'mcpLogs', detail: `logs ${containerId}`, ok: !!res.ok })).catch(()=>{}); } catch(_){}
  return res;
}

export async function mcpStartContainer(containerId: string) {
  const m = await import('./mcp-manager').catch(() => null);
  if (!m || !m.startContainer) return { ok: false, error: 'mcp-manager unavailable' };
  const res = await m.startContainer(containerId);
  try { import('./dashboardClient').then(dc=>dc.sendEvent({ type: 'tool', tool: 'mcpStart', detail: `start ${containerId}`, ok: !!res.ok })).catch(()=>{}); } catch(_){}
  return res;
}

export async function mcpStopContainer(containerId: string, force = false) {
  const m = await import('./mcp-manager').catch(() => null);
  if (!m || !m.stopContainer) return { ok: false, error: 'mcp-manager unavailable' };
  const res = await m.stopContainer(containerId, force);
  // If res.requiresConfirmation, dashboard will already have a request event — mirror to caller
  try { import('./dashboardClient').then(dc=>dc.sendEvent({ type: 'tool', tool: 'mcpStop', detail: `stop ${containerId}`, ok: !!res.ok, requiresConfirmation: !!res.requiresConfirmation })).catch(()=>{}); } catch(_){}
  return res;
}

export async function mcpRemoveContainer(containerId: string, opts: any = {}) {
  const m = await import('./mcp-manager').catch(() => null);
  if (!m || !m.removeContainer) return { ok: false, error: 'mcp-manager unavailable' };
  const res = await m.removeContainer(containerId, opts);
  try { import('./dashboardClient').then(dc=>dc.sendEvent({ type: 'tool', tool: 'mcpRemove', detail: `remove ${containerId}`, ok: !!res.ok, requiresConfirmation: !!res.requiresConfirmation })).catch(()=>{}); } catch(_){}
  return res;
}

export default { prepareContext, evaluateSkills, readFileContent, webSearch, getProjectMap, startProjectMapper,
  mcpInit, mcpListContainers, mcpGetLogs, mcpStartContainer, mcpStopContainer, mcpRemoveContainer };