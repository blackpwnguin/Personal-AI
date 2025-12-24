// PAI Bridge Server: Connects Local LLMs to OpenAI-compatible GUIs
import { AI } from './lib/ai/ClientFactory';
import fs from 'fs';
import * as MCPManager from './lib/mcp-manager';

// Cache for lazy-loaded modules to prevent import loops
let historyModule: any = null;
let skillsModule: any = null;

async function getHistory() {
  if (historyModule) return historyModule;
  try {
    historyModule = await import('./lib/history').catch(() => null);
    return historyModule;
  } catch { return null; }
}

async function getSkills() {
  if (skillsModule) return skillsModule;
  try {
    skillsModule = await import('./lib/skills').catch(() => null);
    return skillsModule;
  } catch { return null; }
}

/** Standard OpenAI-compatible JSON Response */
function jsonResponse(obj: any, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type,Authorization',
    },
  });
}

const server = Bun.serve({
  // CRITICAL FIX: hostname must be 0.0.0.0 to allow Docker to connect
  hostname: "0.0.0.0",
  port: Number(process.env.PORT) || 3001,
  // Allow longer-running LLM responses. Bun expects idleTimeout in seconds
  // and enforces a maximum (255). Support both milliseconds and seconds via
  // environment vars: PAI_IDLE_TIMEOUT_MS (milliseconds) or PAI_IDLE_TIMEOUT (seconds).
  idleTimeout: (() => {
    const ms = Number(process.env.PAI_IDLE_TIMEOUT_MS || 0);
    const secEnv = Number(process.env.PAI_IDLE_TIMEOUT || 0);
    let secs = 60; // default 60s
    if (ms > 0) secs = Math.ceil(ms / 1000);
    else if (secEnv > 0) secs = Math.ceil(secEnv);
    if (secs > 255) secs = 255;
    return secs;
  })(),
  fetch: async (req: Request) => {
    const url = new URL(req.url);

    // 1. CORS Preflight
    if (req.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type,Authorization',
        },
      });
    }

    // 2. Health & Models
    if (url.pathname === '/' && req.method === 'GET') {
      return new Response('PAI Server is Running', { status: 200 });
    }

    if (url.pathname === '/v1/models' && req.method === 'GET') {
      console.log('📡 Open WebUI is fetching models...');
      return jsonResponse({ data: [{ id: 'pai-local-assistant', object: 'model' }] });
    }

    // 3. Chat Completions
    if (url.pathname === '/v1/chat/completions' && req.method === 'POST') {
      const body = await req.json().catch(() => ({}));
      // Load identity and project map to prepend as a system message
      let identityText = '';
      try {
        if (fs.existsSync('identity.md')) identityText = fs.readFileSync('identity.md', 'utf8');
      } catch (_) { identityText = ''; }
      const isStreaming = body.stream === true;
      
      console.log(`💬 Request received: ${isStreaming ? '[STREAMING]' : '[STATIC]'}`);

      const anthPayload: any = {
        model: body.model || process.env.LLM_MODEL_NAME,
        max_tokens: body.max_tokens ?? 4096,
        temperature: body.temperature ?? 0.7,
        stream: isStreaming,
        messages: (body.messages || []).map((m: any) => ({
          role: m.role,
          content: m.content
        }))
      };

      // prepend identity + project map as a system message
      try {
        const skills = await getSkills();
        const projectMap = skills && typeof skills.getProjectMap === 'function' ? await skills.getProjectMap().catch(()=>'(project map unavailable)') : '(project map unavailable)';
        const systemContent = (identityText ? identityText + '\n\n' : '') + 'Project Map:\n' + projectMap;
        // insert at front so downstream tools/models see it first
        anthPayload.messages = [{ role: 'system', content: systemContent }].concat(anthPayload.messages || []);
      } catch (_) {}

      const system = anthPayload.messages.find((m: any) => m.role === 'system')?.content;
      if (system) anthPayload.system = system;

      // Lazy-log to History (Non-blocking)
      getHistory().then(h => {
        if (h?.log) h.log({ type: 'request', model: anthPayload.model });
      }).catch(() => {});

      try {
        const aiResp = await AI.chatFromAnthropicPayload(anthPayload);

        if (isStreaming) {
          return new Response(
            new ReadableStream({
              async start(controller) {
                const encoder = new TextEncoder();
                let assembledText = '';
                try {
                  console.log('🔁 Stream started');
                  for await (const chunk of aiResp) {
                    const content = (chunk && (chunk.content || (chunk.delta && chunk.delta.text))) || '';

                    // accumulate the assistant text
                    if (content) assembledText += content;

                    // Include id, object, created timestamp for OpenAI-like chunks
                    const sse = {
                      id: `chatcmpl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2,8)}`,
                      object: 'chat.completion.chunk',
                      created: Math.floor(Date.now() / 1000),
                      model: anthPayload.model,
                      choices: [ { delta: { content } } ],
                    };

                    controller.enqueue(encoder.encode(`data: ${JSON.stringify(sse)}\n\n`));
                  }

                  // Check for Docker directive in assembledText and perform action if present
                  try {
                    const m = assembledText.match(/\[DOCKER:\s*([^\]\s]+)(?:\s+([^\]]+))?\]/i);
                    if (m) {
                      const action = (m[1] || '').toLowerCase();
                      const arg = m[2] || '';
                      let dockerResult = '';
                      try {
                        if (action === 'list') {
                          const out = await MCPManager.listContainers(true).catch(() => ({ ok: false }));
                          if (out && out.ok && Array.isArray(out.containers)) {
                            const lines = (out.containers || []).slice(0,50).map((c:any)=>{
                              const id = c.Id || c.id || c.ID || '';
                              const names = (c.Names && Array.isArray(c.Names)) ? c.Names.join(', ') : (c.Name || c.name || '');
                              const status = c.State || c.state || c.Status || c.status || '';
                              return `- ${id ? id.slice(0,12) : ''} ${names || ''} ${status ? '('+status+')' : ''}`.trim();
                            });
                            dockerResult = `Docker containers (${lines.length}):\n${lines.join('\n')}`;
                          } else {
                            dockerResult = 'Docker: unable to list containers (MCP client unavailable or error).';
                          }
                        } else if (action === 'logs' || action === 'log') {
                          if (!arg) dockerResult = 'Docker: no container id provided for logs.';
                          else {
                            const out = await MCPManager.getContainerLogs(arg, { tail: 500 }).catch(() => ({ ok: false }));
                            if (out && out.ok) {
                              const logs = typeof out.logs === 'string' ? out.logs : (Array.isArray(out.logs) ? out.logs.join('\n') : JSON.stringify(out.logs));
                              dockerResult = `Logs for ${arg}:\n${logs.slice(0,4000)}${logs.length>4000? '\n...[truncated]':''}`;
                            } else {
                              dockerResult = `Docker: unable to fetch logs for ${arg}.`;
                            }
                          }
                        } else {
                          dockerResult = `Docker: unknown action '${action}'`;
                        }
                      } catch (e) {
                        dockerResult = 'Docker: error performing action: ' + String(e?.message || e);
                      }

                      if (dockerResult) {
                        const extraChunk = {
                          id: `chatcmpl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2,8)}`,
                          object: 'chat.completion.chunk',
                          created: Math.floor(Date.now() / 1000),
                          model: anthPayload.model,
                          choices: [ { delta: { content: `\n\n[DOCKER_RESULT]\n${dockerResult}` } } ],
                        };
                        // append to assembled text and push an extra chunk to the stream
                        assembledText += '\n\n[DOCKER_RESULT]\n' + dockerResult;
                        controller.enqueue(encoder.encode(`data: ${JSON.stringify(extraChunk)}\n\n`));
                      }
                    }
                  } catch (e) {
                    console.warn('Docker directive handling failed:', e?.message || e);
                  }

                  // Estimate token usage (simple heuristic) and emit final chunk with usage
                  const userPrompt = (anthPayload.messages || []).map((m: any) => (m.role === 'user' ? m.content : '')).filter(Boolean).join('\n');
                  const estimateTokens = (s: string) => Math.max(0, Math.ceil((s || '').length / 4));
                  const promptTokens = estimateTokens(userPrompt);
                  const completionTokens = estimateTokens(assembledText);
                  const totalTokens = promptTokens + completionTokens;

                  const finalChunk = {
                    id: `chatcmpl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2,8)}`,
                    object: 'chat.completion.chunk',
                    created: Math.floor(Date.now() / 1000),
                    model: anthPayload.model,
                    choices: [ { index: 0, delta: {}, finish_reason: 'stop' } ],
                    usage: {
                      prompt_tokens: promptTokens,
                      completion_tokens: completionTokens,
                      total_tokens: totalTokens,
                    },
                  };

                  controller.enqueue(encoder.encode(`data: ${JSON.stringify(finalChunk)}\n\n`));

                  // Signal completion
                  controller.enqueue(encoder.encode('data: [DONE]\n\n'));

                  // Persist assembled conversation (best-effort)
                  try {
                    const history = await getHistory();
                    if (history && typeof history.saveConversation === 'function') {
                      const userPrompt = (anthPayload.messages || []).map((m: any) => (m.role === 'user' ? m.content : '')).filter(Boolean).join('\n');
                      await history.saveConversation(userPrompt, assembledText);
                      console.log('📚 Journal updated');
                    } else if (history && typeof history.log === 'function') {
                      // Fallback to old log API
                      history.log({ prompt: (anthPayload.messages || []).map((m: any) => m.content).join('\n'), response: assembledText });
                      console.log('📚 Journal updated (via log)');
                    }
                  } catch (e) {
                    console.warn('Failed to persist conversation:', e?.message || e);
                  }
                } catch (e) {
                  console.error('Streaming error:', e?.message || e);
                } finally {
                  controller.close();
                  console.log('🔚 Stream ended');
                }
              },
            }),
            {
              headers: {
                'Content-Type': 'text/event-stream',
                'Cache-Control': 'no-cache',
                'Connection': 'keep-alive',
                'Access-Control-Allow-Origin': '*',
              },
            }
          );
        }

        // Non-streaming: inspect assistant response for Docker directives and run MCP actions if needed
        try {
          let assistantText = '';
          if (typeof aiResp === 'string') assistantText = aiResp;
          else if (aiResp && aiResp.choices && aiResp.choices[0]) {
            assistantText = (aiResp.choices[0].message && aiResp.choices[0].message.content) || aiResp.choices[0].text || '';
          } else if (aiResp && aiResp.content) assistantText = aiResp.content;

          const dm = assistantText.match(/\[DOCKER:\s*([^\]\s]+)(?:\s+([^\]]+))?\]/i);
          if (dm) {
            const action = (dm[1] || '').toLowerCase();
            const arg = dm[2] || '';
            let dockerResult = '';
            try {
              if (action === 'list') {
                const out = await MCPManager.listContainers(true).catch(() => ({ ok: false }));
                if (out && out.ok && Array.isArray(out.containers)) {
                  const lines = (out.containers || []).slice(0,50).map((c:any)=>{
                    const id = c.Id || c.id || c.ID || '';
                    const names = (c.Names && Array.isArray(c.Names)) ? c.Names.join(', ') : (c.Name || c.name || '');
                    const status = c.State || c.state || c.Status || c.status || '';
                    return `- ${id ? id.slice(0,12) : ''} ${names || ''} ${status ? '('+status+')' : ''}`.trim();
                  });
                  dockerResult = `Docker containers (${lines.length}):\n${lines.join('\n')}`;
                } else {
                  dockerResult = 'Docker: unable to list containers (MCP client unavailable or error).';
                }
              } else if (action === 'logs' || action === 'log') {
                if (!arg) dockerResult = 'Docker: no container id provided for logs.';
                else {
                  const out = await MCPManager.getContainerLogs(arg, { tail: 500 }).catch(() => ({ ok: false }));
                  if (out && out.ok) {
                    const logs = typeof out.logs === 'string' ? out.logs : (Array.isArray(out.logs) ? out.logs.join('\n') : JSON.stringify(out.logs));
                    dockerResult = `Logs for ${arg}:\n${logs.slice(0,4000)}${logs.length>4000? '\n...[truncated]':''}`;
                  } else {
                    dockerResult = `Docker: unable to fetch logs for ${arg}.`;
                  }
                }
              } else {
                dockerResult = `Docker: unknown action '${action}'`;
              }
            } catch (e) {
              dockerResult = 'Docker: error performing action: ' + String(e?.message || e);
            }

            if (dockerResult) {
              const appended = `\n\n[DOCKER_RESULT]\n${dockerResult}`;
              assistantText += appended;
              // try to place back into aiResp structure
              if (typeof aiResp === 'string') aiResp = assistantText;
              else if (aiResp && aiResp.choices && aiResp.choices[0]) {
                if (aiResp.choices[0].message && typeof aiResp.choices[0].message.content === 'string') {
                  aiResp.choices[0].message.content = (aiResp.choices[0].message.content || '') + appended;
                } else if (typeof aiResp.choices[0].text === 'string') {
                  aiResp.choices[0].text = (aiResp.choices[0].text || '') + appended;
                } else {
                  aiResp._dockerResult = dockerResult;
                }
              } else if (aiResp && typeof aiResp === 'object') {
                aiResp._dockerResult = dockerResult;
              }
            }
          }
        } catch (e) { console.warn('Docker post-processing failed:', e?.message || e); }

        return jsonResponse(aiResp);

      } catch (err: any) {
        console.error('[PAI Server] AI Dispatch Error:', err.message);
        return jsonResponse({ error: { message: err.message } }, 502);
      }
    }

    return new Response('Not found', { status: 404 });
  },
});

console.log(`🚀 PAI GUI Server listening on http://0.0.0.0:${server.port}`);

// Start the Project Mapper (build initial map and refresh periodically)
(async () => {
  try {
    const skills = await getSkills();
    const refreshMs = Number(process.env.PAI_PROJECT_MAP_REFRESH_MS) || 5 * 60 * 1000;
    if (skills && typeof skills.startProjectMapper === 'function') {
      skills.startProjectMapper({ intervalMs: refreshMs }).catch(() => {});
      console.log('🗺️ Project mapper started');
      console.log('✅ Infrastructure: Safety Guardrails & Ignore Logic Active');
    }
    // Initialize Docker MCP client (best-effort)
    try {
      await MCPManager.initMCP().catch(() => null);
      console.log('🐳 MCP (Docker) initialization attempted');
    } catch (e) {
      console.warn('MCP init failed:', (e as Error).message || e);
    }
  } catch (e) {
    console.warn('Project mapper failed to start:', (e as Error).message || e);
  }
})();