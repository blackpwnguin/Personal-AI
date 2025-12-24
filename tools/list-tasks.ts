#!/usr/bin/env bun
import { promises as fs } from 'fs';
import { join } from 'path';

const TASKS_FILE = join(process.cwd(), 'tasks.md');

function parseLine(line: string) {
  const m = line.match(/^[-\s]*-?\s*\[(.| )\]\s*(?:#?(\d+)\s*)?(.*)$/);
  if (m) return { done: (m[1] || ' ').toLowerCase() === 'x', id: m[2] ? Number(m[2]) : null, text: (m[3]||'').trim() };
  return { done: false, id: null, text: line };
}

function color(s: string, code: string) { return `\x1b[${code}m${s}\x1b[0m`; }
const green = (s:string)=> color(s,'32');
const yellow = (s:string)=> color(s,'33');
const gray = (s:string)=> color(s,'2');
const bold = (s:string)=> `\x1b[1m${s}\x1b[0m`;

async function main(){
  try {
    const txt = await fs.readFile(TASKS_FILE,'utf8').catch(()=> '');
    const lines = txt.split(/\r?\n/).map(l=>l.trim()).filter(Boolean);
    const body = lines.slice(lines[0] && lines[0].startsWith('#') ? 1 : 0);
    const parsed = body.map(parseLine);
    if (parsed.length === 0) {
      console.log(gray('No tasks found in tasks.md'));
      return;
    }
    // compute widths
    const idWidth = Math.max(2, ...parsed.map(p=> (p.id ? (`#${p.id}`).length : 1)));
    const statusWidth = 6;
    const taskWidth = Math.max(20, ...parsed.map(p=>p.text.length));

    // header
    console.log(bold(`${'ID'.padEnd(idWidth)}  ${'STATUS'.padEnd(statusWidth)}  TASK`));
    console.log('-'.repeat(idWidth + statusWidth + 8));
    for (const p of parsed) {
      const id = p.id ? `#${p.id}` : '-';
      const status = p.done ? green('Done') : yellow('Pending');
      const text = p.text;
      console.log(`${id.padEnd(idWidth)}  ${status.padEnd(statusWidth + (p.done?0:0))}  ${text}`);
    }
  } catch (e:any) {
    console.error('Error reading tasks:', e.message || e);
    process.exit(2);
  }
}

main();
