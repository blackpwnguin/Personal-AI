#!/usr/bin/env bun
// Test script for the OllamaClient via the PAI AI dispatcher
// Prerequisites:
// 1) Ollama server running: `ollama serve`
// 2) A model pulled, e.g.: `ollama pull llama3:8b`
// 3) The required environment variables must be set before running the script,
//    or present in `~/.claude/.env` (the script will attempt to load that file):
//    LLM_PROVIDER=OLLAMA
//    LLM_ENDPOINT=http://localhost:11434/v1
//    LLM_MODEL_NAME=llama3:8b
//    LLM_API_KEY=ollama
// Run with: `bun tools/test-ollama-client.ts`

async function loadEnvFromFile(path: string) {
  try {
    const text = await Bun.file(path).text();
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z0-9_]+)=(.*)$/);
      if (m) {
        const k = m[1];
        let v = m[2] || '';
        // Strip optional surrounding quotes
        if ((v.startsWith("\"") && v.endsWith('\"')) || (v.startsWith("'") && v.endsWith("'"))) {
          v = v.slice(1, -1);
        }
        if (!process.env[k]) {
          process.env[k] = v;
        }
      }
    }
  } catch (err) {
    // ignore if file not found
  }
}

async function main() {
  // Try to load env from ~/.claude/.env if present
  const home = process.env.HOME || '';
  if (home) {
    await loadEnvFromFile(`${home}/.claude/.env`);
  }

  // If user didn't export env vars, allow quick inline override example in the console
  console.log('LLM_PROVIDER=', process.env.LLM_PROVIDER);
  if ((process.env.LLM_PROVIDER || '').toUpperCase() !== 'OLLAMA') {
    console.warn('Warning: LLM_PROVIDER is not set to OLLAMA. The dispatcher may fall back to Anthropic.');
  }

  // Dynamic import of the dispatcher after env vars have been loaded
  const { AI } = await import('../src/lib/ai/ClientFactory');

  const payload = {
    system: 'You are PAI, a concise assistant that explains the Personal AI Infrastructure project.',
    messages: [
      { role: 'user', content: 'In one paragraph, what is PAI?' }
    ],
    max_tokens: 300
  } as any;

  try {
    console.log('Sending Anthropic-style payload to AI dispatcher...');
    const resp = await AI.chatFromAnthropicPayload(payload);

    console.log('\n--- RAW RESPONSE ---');
    try {
      console.log(JSON.stringify(resp, null, 2));
    } catch (e) {
      console.log(String(resp));
    }

    const text = AI.extractText(resp);
    console.log('\n--- EXTRACTED TEXT ---');
    console.log(text || '<no text extracted>');
  } catch (err) {
    console.error('Test failed:', err);
    process.exitCode = 2;
  }
}

void main();
