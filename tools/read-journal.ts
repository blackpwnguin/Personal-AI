import { readFile } from 'fs/promises';
import { homedir } from 'os';
import { join } from 'path';

const JOURNAL = join(homedir(), 'PAI_Memory', 'journal.md');

async function readLastInteractions(count = 3) {
  try {
    const raw = await readFile(JOURNAL, 'utf8');
    if (!raw) {
      console.log('No journal entries found at', JOURNAL);
      return;
    }

    // Split by interaction markers written by saveConversation ("## Interaction - ")
    const parts = raw.split(/\n## Interaction - /g).filter(Boolean);
    const last = parts.slice(-count);

    last.forEach((p, i) => {
      const header = p.split('\n')[0];
      const content = p.slice(header.length + 1).trim();
      console.log('==============================');
      console.log(`Entry ${i + 1} — ${header}`);
      console.log('------------------------------');
      console.log(content);
      console.log();
    });
  } catch (err: any) {
    if (err.code === 'ENOENT') {
      console.log('No journal file found at', JOURNAL);
      return;
    }
    console.error('Failed to read journal:', err.message || err);
  }
}

const n = parseInt(process.argv[2] || '3', 10) || 3;
readLastInteractions(n).catch(err => console.error(err));
