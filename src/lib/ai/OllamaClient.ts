import { Readable } from 'stream';

type AnthropicPayload = {
  system?: string;
  messages?: Array<{ role?: string; content?: string }>;
  model?: string;
  stream?: boolean;
  [k: string]: any;
};

export default class OllamaClient {
  endpoint: string;
  model: string;
  apiKey: string;

  constructor(endpoint: string, model: string, apiKey: string) {
    this.endpoint = endpoint.replace(/\/$/, '');
    this.model = model;
    this.apiKey = apiKey;
  }

  private transformToOpenAI(payload: AnthropicPayload) {
    const messages = [];
    if (payload.system) messages.push({ role: 'system', content: payload.system });
    if (payload.messages) {
      payload.messages.forEach(m => messages.push({ role: m.role || 'user', content: m.content || '' }));
    }

    return {
      model: this.model,
      messages,
      stream: payload.stream || false,
      temperature: payload.temperature ?? 0.7,
    };
  }

  async chatFromAnthropicPayload(payload: AnthropicPayload) {
    const body = this.transformToOpenAI(payload);
    const url = `${this.endpoint}/chat/completions`;

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) throw new Error(`Ollama Error: ${await res.text()}`);

    // --- CASE 1: STREAMING ---
    if (payload.stream) {
      return this.handleStream(res);
    }

    // --- CASE 2: STATIC ---
    return await res.json();
  }

  /**
   * Helper to parse the SSE stream from Ollama/OpenAI format
   */
  private async *handleStream(response: Response) {
    const reader = response.body?.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    if (!reader) return;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        
        // Keep the last partial line in the buffer
        buffer = lines.pop() || "";

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed || trimmed === 'data: [DONE]') continue;

          if (trimmed.startsWith('data: ')) {
            const payload = trimmed.slice(6);
            try {
              const obj = JSON.parse(payload);

              // Normalize various possible shapes into { content: string }
              let content = '';
              // OpenAI-style choices.delta.content
              if (obj?.choices && obj.choices.length) {
                const c = obj.choices[0];
                if (c.delta?.content) content = c.delta.content;
                else if (c.delta?.text) content = c.delta.text;
                else if (c.message?.content) content = c.message.content;
                else if (c.text) content = c.text;
              }

              // Direct fields
              if (!content && typeof obj.content === 'string') content = obj.content;
              if (!content && typeof obj === 'string') content = obj as string;

              yield { content, raw: obj };
            } catch (e) {
              // Log the raw chunk for debugging, but continue streaming
              try {
                console.warn('Skipping malformed JSON chunk. Raw payload:', payload);
              } catch (_) {}
            }
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
  }
}