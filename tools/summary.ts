#!/usr/bin/env bun
import { promises as fs } from 'fs';
import { homedir } from 'os';
import { join } from 'path';

const JOURNAL = join(homedir(), 'PAI_Memory', 'journal.md');
const TASKS_FILE = join(process.cwd(), 'tasks.md');

function todayISO() { return new Date().toISOString().slice(0,10); }

async function readJournal() {
  const txt = await fs.readFile(JOURNAL, 'utf8').catch(()=> '');
  return txt;
}

async function readArchive() {
  const txt = await fs.readFile(TASKS_FILE, 'utf8').catch(()=> '');
  const parts = txt.split(/\r?\n/);
  const idx = parts.findIndex(l => /^##\s*Archive/i.test(l));
  if (idx === -1) return [];
  const archive = parts.slice(idx+1).map(l=> l.trim()).filter(Boolean);
  return archive;
}

function extractTodayFromJournal(txt: string) {
  const lines = txt.split(/\r?\n/);
  const bullets: string[] = [];
  const today = todayISO();
  // look for '## Interaction - TIMESTAMP' blocks
  for (let i=0;i<lines.length;i++) {
    const m = lines[i].match(/^##\s*Interaction\s*-\s*(.*)$/);
    if (m) {
      const ts = m[1] || '';
      if (ts.includes(today)) {
        // scan next 10 lines for '**AI:**' or first non-empty line
        let aiLine = '';
        for (let j=i+1;j<Math.min(i+15, lines.length); j++) {
          if (/^\*\*AI:\*\*/i.test(lines[j])) {
            aiLine = lines[j+1] ? lines[j+1].trim() : '';
            break;
          }
          if (lines[j].trim() && !/^(-{3}|```)/.test(lines[j])) { aiLine = aiLine || lines[j].trim(); }
        }
        if (aiLine) bullets.push(aiLine.replace(/\s+/g,' ').slice(0,200));
      }
    }
  }
  return bullets;
}

function extractTodayFromArchive(archiveLines: string[]) {
  const today = todayISO();
  const out: string[] = [];
  for (const l of archiveLines) {
    // lines like '- [x] #1 Task text  (completed: 2025-12-19T12:34:56.789Z)'
    const m = l.match(/^[-\s]*-?\s*\[(.| )\]\s*(?:#?(\d+)\s*)?(.*)\(completed:\s*([0-9T:\-\.Z]+)\)/i);
    if (m) {
      const id = m[2] ? `#${m[2]}` : '';
      const text = (m[3]||'').trim();
      const ts = m[4] || '';
      if (ts.includes(today)) out.push(`${id} ${text}`.trim());
    }
  }
  return out;
}

async function main(){
  const journal = await readJournal();
  const archive = await readArchive();
  const taskBullets = extractTodayFromArchive(archive);
  const journalBullets = extractTodayFromJournal(journal);

  const bullets: string[] = [];
  for (const t of taskBullets) { if (bullets.length<3) bullets.push(`Completed task: ${t}`); }
  for (const j of journalBullets) { if (bullets.length<3) bullets.push(`Note: ${j}`); }
  if (bullets.length === 0) {
    console.log('No achievements found for today.');
    return;
  }
  console.log('Today\'s 3-point summary:');
  for (const b of bullets) console.log(`- ${b}`);
}

main();
