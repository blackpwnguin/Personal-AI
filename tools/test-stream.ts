// tools/test-stream.ts
// Simple test client that POSTs a streaming request to the local PAI GUI server

const url = process.env.PAI_GUI_URL || 'http://127.0.0.1:3002/v1/chat/completions';

const body = {
  model: process.env.LLM_MODEL_NAME || 'pai-local-assistant',
  messages: [
    { role: 'user', content: 'Hello PAI, please stream a short response.' }
  ],
  stream: true,
};

console.log('Sending streaming request to', url);

const res = await fetch(url, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

if (!res.ok) {
  console.error('Server returned error:', res.status, await res.text());
  process.exit(1);
}

const reader = res.body?.getReader();
if (!reader) {
  console.error('No response body to read');
  process.exit(1);
}

const decoder = new TextDecoder();
let buffer = '';

console.log('Streaming response:');

try {
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    // SSE messages are separated by double-newlines
    const parts = buffer.split('\n\n');
    buffer = parts.pop() || '';

    for (const part of parts) {
      const lines = part.split('\n').map(l => l.trim()).filter(Boolean);
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (payload === '[DONE]') {
          console.log('[DONE]');
          continue;
        }
        try {
          const obj = JSON.parse(payload);
          console.log('SSE CHUNK:', JSON.stringify(obj));
        } catch (e) {
          console.log('SSE RAW:', payload);
        }
      }
    }
  }
} finally {
  try { reader.releaseLock(); } catch (_) {}
}

console.log('Stream ended');
