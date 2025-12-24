// Minimal Anthropic client wrapper to provide a consistent interface
import type { AnthropicPayload } from './OllamaClient';

export default class AnthropicClient {
  apiKey: string;
  model: string;

  constructor(apiKey: string, model: string) {
    this.apiKey = apiKey;
    this.model = model;
  }

  async chatFromAnthropicPayload(payload: AnthropicPayload) {
    // The payload is expected to already be in Anthropic-style format.
    const body: any = {
      model: this.model || payload.model,
      ...payload
    };

    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': this.apiKey,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify(body)
    });

    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Anthropic API error ${res.status}: ${text}`);
    }

    const data = await res.json();
    return data;
  }

  // Normalize Anthropic response to plain text where possible
  extractText(anthResp: any): string {
    try {
      // Anthropic sometimes returns `completion` or nested `content` arrays
      if (typeof anthResp === 'string') return anthResp;
      if (anthResp?.completion) return anthResp.completion;
      if (anthResp?.content && Array.isArray(anthResp.content) && anthResp.content[0]?.text) return anthResp.content[0].text;
      if (anthResp?.message?.content) return anthResp.message.content;
      // last-resort: inspect choices
      if (anthResp?.choices && anthResp.choices.length) {
        return anthResp.choices[0].text || anthResp.choices[0].message?.content || '';
      }
    } catch (err) {
      // ignore and fallthrough
    }
    return '';
  }
}
