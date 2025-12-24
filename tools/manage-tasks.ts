#!/usr/bin/env bun
import { promises as fs } from 'fs';
import { spawnSync } from 'child_process';
import { join } from 'path';

const TASKS_FILE = join(process.cwd(), 'tasks.md');

function parseLine(line: string) {
  const m = line.match(/^[-\s]*-?\s*\[(.| )\]\s*(?:#?(\d+)\s*)?(.*)$/);
  if (m) return { done: (m[1] || ' ').toLowerCase() === 'x', id: m[2] ? Number(m[2]) : null, text: (m[3]||'').trim() };
  return { done: false, id: null, text: line };
}

function formatLine(t: { done: boolean; id?: number | null; text: string }) {
  const idPart = typeof t.id === 'number' ? ` #${t.id}` : '';
  return `- [${t.done ? 'x' : ' '}]${idPart} ${t.text}`.trim();
}

function color(s: string, code: string) { return `\x1b[${code}m${s}\x1b[0m`; }
const green = (s:string)=> color(s,'32');
const yellow = (s:string)=> color(s,'33');
const bold = (s:string)=> `\x1b[1m${s}\x1b[0m`;

async function readTasksFile() {
  const txt = await fs.readFile(TASKS_FILE,'utf8').catch(()=> '');
  const lines = txt.split(/\r?\n/);
  const headerLine = lines.find(l => l.trim().startsWith('#')) || '# Tasks';
  const bodyStart = lines.indexOf(headerLine) + 1;
  const afterHeader = lines.slice(bodyStart);
  const archiveIdx = afterHeader.findIndex(l => /^##\s*Archive/i.test(l));
  if (archiveIdx === -1) {
    const active = afterHeader.map(l => l.trim()).filter(Boolean);
    return { header: headerLine, activeLines: active, archiveLines: [] as string[] };
  }
  const active = afterHeader.slice(0, archiveIdx).map(l => l.trim()).filter(Boolean);
  const archive = afterHeader.slice(archiveIdx + 1).map(l => l.trim()).filter(Boolean);
  return { header: headerLine, activeLines: active, archiveLines: archive };
}

async function writeTasksFile(activeLines: string[], archiveLines: string[]) {
  const contentLines = ['# Tasks', ''].concat(activeLines, ['', '## Archive', '']).concat(archiveLines || []);
  const content = contentLines.join('\n') + '\n';
  await fs.writeFile(TASKS_FILE, content, 'utf8');
}

function printTable(parsed: { done: boolean; id: number | null; text: string }[]) {
  if (parsed.length === 0) { console.log('No tasks.'); return; }
  const idWidth = Math.max(2, ...parsed.map(p=> (p.id ? (`#${p.id}`).length : 1)));
  console.log(bold(`${'ID'.padEnd(idWidth)}  STATUS  TASK`));
  console.log('-'.repeat(idWidth + 12));
  for (const p of parsed) {
    const id = p.id ? `#${p.id}` : '-';
    const status = p.done ? green('Done') : yellow('Pending');
    console.log(`${id.padEnd(idWidth)}  ${status}  ${p.text}`);
  }
}

async function main(){
  try {
    const { activeLines, archiveLines } = await readTasksFile();
    const parsed = activeLines.map(parseLine);
    printTable(parsed as any);

    const action = (globalThis as any).prompt?.("Enter task ID to mark done, or 'a' to add a new task (or empty to exit): ") || '';
    if (!action) return;
    if (action.trim().toLowerCase() === 'a') {
      const t = (globalThis as any).prompt?.('Enter new task text: ') || '';
      if (!t) return;
      // compute next id
      const maxId = parsed.reduce((m,p)=> (p.id && p.id>m? p.id:m), 0);
      const next = maxId + 1;
      parsed.push({ done: false, id: next, text: t.trim() });
      const activeOut = parsed.map(p=> formatLine(p as any));
      await writeTasksFile(activeOut, archiveLines);
      console.log('\nTask added. Updated list:\n');
      printTable(parsed as any);
      return;
    }

    // assume numeric id
    const idMatch = action.trim().match(/^#?(\d+)$/);
    if (idMatch) {
      const id = Number(idMatch[1]);
      let found = false;
      let removed: any = null;
      for (let i=0;i<parsed.length;i++) {
        const p = parsed[i];
        if (p.id === id) { p.done = true; found = true; removed = p; parsed.splice(i,1); break; }
      }
      if (!found) { console.log('No task with that ID.'); return; }
      // move removed to archive with timestamp
      const now = new Date().toISOString();
      const archivedLine = formatLine({ done: true, id: removed.id, text: removed.text }) + `  (completed: ${now})`;
      const newArchive = (archiveLines || []).concat([archivedLine]);
      const activeOut = parsed.map(p=> formatLine(p as any));
      await writeTasksFile(activeOut, newArchive);
      console.log('\nTask marked done and archived. Updated list:\n');
      printTable(parsed as any);

      // Build commit suggestion similar to skills rules
      const txt = (removed.text || '').toLowerCase();
      const isRefactor = /\b(refactor|clean|cleanup|restructure)\b/i.test(txt);
      const isDocs = /\b(readme|doc|docs|documentation)\b/i.test(txt);
      const isFix = /\b(bug|fix|fixes|fixing|bugfix|hotfix)\b/i.test(txt);
      const isFeat = /\b(add|feature|new feature|implement|implementing|create|added)\b/i.test(txt);
      const prefix = isRefactor ? 'refactor' : isDocs ? 'docs' : isFix ? 'fix' : isFeat ? 'feat' : 'chore';
      const short = (s:string)=>(s.length>60 ? s.slice(0,57)+'...' : s);
      const commitMsg = `${prefix}: ${short(removed.text)} (#${removed.id})`;

      // Inspect git status to build command
      const gs = spawnSync('git', ['status','--porcelain'], { encoding: 'utf8' });
      const stdout = (gs.stdout || '').toString();
      const files = stdout.split(/\r?\n/).map(l=>l.trim()).filter(Boolean).map(l=> l.slice(3).trim());
      let firstCommand = '';
      if (!files || files.length === 0) {
        console.log('\nNo uncommitted files detected.');
      } else if (files.length <= 4) {
        const esc = files.map(f => f.includes(' ') ? `"${f}"` : f).join(' ');
        firstCommand = `git add ${esc} && git commit -m "${commitMsg}"`;
      } else {
        firstCommand = `git add -A && git commit -m "${commitMsg}"`;
      }

      if (firstCommand) {
        const confirm = (globalThis as any).prompt?.(`Run: ${firstCommand}\nProceed? (y/N): `) || '';
        if (confirm.trim().toLowerCase() === 'y') {
          // run add and commit
          console.log('Running git commands...');
          if (files.length > 0 && files.length <=4) {
            const add = spawnSync('git', ['add', ...files], { stdio: 'inherit' });
          } else {
            const add = spawnSync('git', ['add', '-A'], { stdio: 'inherit' });
          }
          const cm = spawnSync('git', ['commit', '-m', commitMsg], { stdio: 'inherit' });
          console.log('Git command finished.');
        }
      }

      return;
    }

    console.log('Unrecognized input. Exiting.');
  } catch (e:any) {
    console.error('Error:', e.message || e);
  }
}

main();
