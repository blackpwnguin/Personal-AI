import { mkdir, appendFile } from 'fs/promises';
import { homedir } from 'os';
import { join } from 'path';

const PAI_MEMORY_DIR = join(homedir(), 'PAI_Memory');
const JOURNAL_PATH = join(PAI_MEMORY_DIR, 'journal.md');

async function ensureDir() {
  await mkdir(PAI_MEMORY_DIR, { recursive: true });
}

function safeString(str?: string) {
  return (str || '').trim();
}

export async function log(entry: { user?: string; ai?: string; route?: string; requestBody?: any; anthPayload?: any }) {
  try {
    await ensureDir();
    const parts: string[] = [];
    parts.push('---');
    parts.push(new Date().toISOString());
    if (entry.route) parts.push(`Route: ${entry.route}`);
    if (entry.requestBody) parts.push('\n**Request Body:**\n```json\n' + JSON.stringify(entry.requestBody, null, 2) + '\n```');
    if (entry.anthPayload) parts.push('\n**Anthropic Payload:**\n```json\n' + JSON.stringify(entry.anthPayload, null, 2) + '\n```');
    if (entry.user) parts.push('\n**User:**\n' + safeString(entry.user));
    if (entry.ai) parts.push('\n**AI:**\n' + safeString(entry.ai));
    parts.push('\n');

    await appendFile(JOURNAL_PATH, parts.join('\n') + '\n', 'utf8');
  } catch (err) {
    try { console.warn('[PAI History] Failed to write journal:', (err as Error).message); } catch (_) {}
  }
}

export async function saveConversation(user: string, assistant: string) {
  try {
    await ensureDir();
    const timestamp = new Date().toISOString();
    const entry = `\n## Interaction - ${timestamp}\n**User:**\n${safeString(user)}\n\n**AI:**\n${safeString(assistant)}\n\n`;
    await appendFile(JOURNAL_PATH, entry, 'utf8');
  } catch (err) {
    try { console.warn('[PAI History] saveConversation failed:', (err as Error).message); } catch (_) {}
  }
}

export default { log, saveConversation };