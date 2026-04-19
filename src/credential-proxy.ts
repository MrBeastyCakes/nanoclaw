/**
 * Credential proxy for container isolation.
 * Containers connect here instead of directly to the upstream LLM API.
 * The proxy injects real credentials so containers never see them.
 *
 * Translation layer:
 *   Containers run @anthropic-ai/claude-agent-sdk which speaks Anthropic format.
 *   This proxy translates /v1/messages (Anthropic) → /v1/chat/completions (OpenAI)
 *   before forwarding to the configured upstream (default: https://ollama.com/v1).
 *   Responses are translated back to Anthropic format, including SSE streams.
 *
 * .env vars (all optional with defaults shown):
 *   OLLAMA_API_KEY   — Bearer token for upstream (required)
 *   OLLAMA_BASE_URL  — Upstream base URL  (default: https://ollama.com/v1)
 *   OLLAMA_MODEL     — Model to use        (default: qwen3.5:cloud)
 */
import { createServer, Server, IncomingMessage, ServerResponse } from 'http';
import { request as httpsRequest } from 'https';
import { request as httpRequest, RequestOptions } from 'http';

import { readEnvFile } from './env.js';
import { logger } from './logger.js';
import { bus } from './events.js';

export type AuthMode = 'api-key' | 'oauth';

export interface ProxyConfig {
  authMode: AuthMode;
}

// ── Anthropic request types ───────────────────────────────────────────────────

interface AnthropicTool {
  name: string;
  description?: string;
  input_schema: Record<string, unknown>;
}

interface AnthropicContentBlock {
  type: 'text' | 'tool_use' | 'tool_result' | 'image';
  text?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
  content?: string | AnthropicContentBlock[];
}

interface AnthropicMessage {
  role: 'user' | 'assistant';
  content: string | AnthropicContentBlock[];
}

interface AnthropicRequest {
  model: string;
  messages: AnthropicMessage[];
  system?: string | AnthropicContentBlock[];
  max_tokens?: number;
  tools?: AnthropicTool[];
  tool_choice?: { type: string; name?: string };
  stream?: boolean;
  temperature?: number;
  top_p?: number;
  stop_sequences?: string[];
}

// ── OpenAI request/response types ────────────────────────────────────────────

interface OpenAIMessage {
  role: string;
  content: string | null;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
}

interface OpenAIRequest {
  model: string;
  messages: OpenAIMessage[];
  max_tokens?: number;
  tools?: Array<{
    type: 'function';
    function: {
      name: string;
      description?: string;
      parameters: Record<string, unknown>;
    };
  }>;
  tool_choice?:
    | string
    | { type: string; function?: { name: string } };
  stream?: boolean;
  temperature?: number;
  top_p?: number;
  stop?: string[];
}

interface OpenAIResponse {
  id: string;
  model: string;
  choices: Array<{
    index: number;
    message: {
      role: string;
      content: string | null;
      tool_calls?: Array<{
        id: string;
        type: string;
        function: { name: string; arguments: string };
      }>;
    };
    finish_reason: string | null;
  }>;
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
  };
}

// ── Anthropic → OpenAI request translation ───────────────────────────────────

function extractText(content: string | AnthropicContentBlock[]): string {
  if (typeof content === 'string') return content;
  return content
    .filter((b) => b.type === 'text')
    .map((b) => b.text ?? '')
    .join('');
}

function translateRequest(body: AnthropicRequest, model: string): OpenAIRequest {
  const messages: OpenAIMessage[] = [];

  // system → prepend system message
  if (body.system) {
    const text = extractText(body.system);
    if (text) messages.push({ role: 'system', content: text });
  }

  for (const msg of body.messages) {
    if (typeof msg.content === 'string') {
      messages.push({ role: msg.role, content: msg.content });
      continue;
    }

    const blocks = msg.content as AnthropicContentBlock[];

    if (msg.role === 'assistant') {
      const text = blocks
        .filter((b) => b.type === 'text')
        .map((b) => b.text ?? '')
        .join('');
      const toolUses = blocks.filter((b) => b.type === 'tool_use');

      const m: OpenAIMessage = { role: 'assistant', content: text || null };
      if (toolUses.length > 0) {
        m.tool_calls = toolUses.map((b) => ({
          id: b.id ?? `call_${Math.random().toString(36).slice(2)}`,
          type: 'function' as const,
          function: {
            name: b.name!,
            arguments: JSON.stringify(b.input ?? {}),
          },
        }));
      }
      messages.push(m);
    } else {
      // user role — may contain tool_result blocks
      const toolResults = blocks.filter((b) => b.type === 'tool_result');
      const textBlocks = blocks.filter((b) => b.type === 'text');

      if (toolResults.length > 0) {
        for (const tr of toolResults) {
          const resultText =
            typeof tr.content === 'string'
              ? tr.content
              : Array.isArray(tr.content)
                ? extractText(tr.content)
                : '';
          messages.push({
            role: 'tool',
            tool_call_id: tr.tool_use_id ?? '',
            content: resultText,
          });
        }
        if (textBlocks.length > 0) {
          messages.push({
            role: 'user',
            content: textBlocks.map((b) => b.text ?? '').join(''),
          });
        }
      } else {
        messages.push({
          role: 'user',
          content: textBlocks.map((b) => b.text ?? '').join(''),
        });
      }
    }
  }

  const req: OpenAIRequest = { model, messages, stream: body.stream };
  if (body.max_tokens) req.max_tokens = body.max_tokens;
  if (body.temperature !== undefined) req.temperature = body.temperature;
  if (body.top_p !== undefined) req.top_p = body.top_p;
  if (body.stop_sequences?.length) req.stop = body.stop_sequences;

  if (body.tools?.length) {
    req.tools = body.tools.map((t) => ({
      type: 'function' as const,
      function: {
        name: t.name,
        description: t.description,
        parameters: t.input_schema,
      },
    }));
  }

  if (body.tool_choice) {
    if (body.tool_choice.type === 'auto') req.tool_choice = 'auto';
    else if (body.tool_choice.type === 'any') req.tool_choice = 'required';
    else if (body.tool_choice.type === 'tool') {
      req.tool_choice = { type: 'function', function: { name: body.tool_choice.name! } };
    }
  }

  return req;
}

// ── OpenAI → Anthropic response translation ──────────────────────────────────

function oaiFinishToStopReason(reason: string | null): string {
  if (reason === 'tool_calls') return 'tool_use';
  if (reason === 'length') return 'max_tokens';
  return 'end_turn';
}

function translateResponse(oai: OpenAIResponse): Record<string, unknown> {
  const choice = oai.choices[0];
  const content: AnthropicContentBlock[] = [];

  if (choice?.message.content) {
    content.push({ type: 'text', text: choice.message.content });
  }
  for (const tc of choice?.message.tool_calls ?? []) {
    let input: Record<string, unknown> = {};
    try { input = JSON.parse(tc.function.arguments); } catch { /* leave empty */ }
    content.push({ type: 'tool_use', id: tc.id, name: tc.function.name, input });
  }

  return {
    id: oai.id,
    type: 'message',
    role: 'assistant',
    content,
    model: oai.model,
    stop_reason: oaiFinishToStopReason(choice?.finish_reason ?? null),
    stop_sequence: null,
    usage: {
      input_tokens: oai.usage?.prompt_tokens ?? 0,
      output_tokens: oai.usage?.completion_tokens ?? 0,
    },
  };
}

// ── OpenAI SSE → Anthropic SSE translation ───────────────────────────────────

type ToolBlockState = { id: string; name: string; index: number };

function translateStream(
  oaiStream: IncomingMessage,
  res: ServerResponse,
  msgId: string,
  model: string,
): void {
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  });

  const emit = (event: string, data: Record<string, unknown>) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  let initialized = false;
  let textOpen = false;
  let contentIdx = 0;
  const toolBlocks = new Map<number, ToolBlockState>();
  let outputTokens = 0;

  const ensureInit = () => {
    if (initialized) return;
    initialized = true;
    emit('message_start', {
      type: 'message_start',
      message: {
        id: msgId,
        type: 'message',
        role: 'assistant',
        content: [],
        model,
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 0, output_tokens: 0 },
      },
    });
  };

  const closeAll = (stopReason: string) => {
    if (textOpen) {
      emit('content_block_stop', { type: 'content_block_stop', index: contentIdx - 1 });
      textOpen = false;
    }
    for (const tb of toolBlocks.values()) {
      emit('content_block_stop', { type: 'content_block_stop', index: tb.index });
    }
    toolBlocks.clear();
    emit('message_delta', {
      type: 'message_delta',
      delta: { stop_reason: stopReason, stop_sequence: null },
      usage: { output_tokens: outputTokens },
    });
    emit('message_stop', { type: 'message_stop' });
    res.end();
  };

  let buf = '';
  oaiStream.on('data', (chunk: Buffer) => {
    buf += chunk.toString();
    const lines = buf.split('\n');
    buf = lines.pop() ?? '';

    for (const line of lines) {
      if (!line.startsWith('data: ')) continue;
      const payload = line.slice(6).trim();
      if (payload === '[DONE]') { closeAll('end_turn'); return; }

      let parsed: Record<string, unknown>;
      try { parsed = JSON.parse(payload); } catch { continue; }

      ensureInit();

      type OAIDelta = {
        content?: string | null;
        tool_calls?: Array<{
          index: number;
          id?: string;
          function?: { name?: string; arguments?: string };
        }>;
      };
      type OAIChoice = { delta: OAIDelta; finish_reason: string | null };
      const choices = parsed.choices as OAIChoice[] | undefined;
      if (!choices?.length) continue;

      const { delta, finish_reason } = choices[0];

      // text delta
      if (delta.content) {
        if (!textOpen) {
          emit('content_block_start', {
            type: 'content_block_start',
            index: contentIdx,
            content_block: { type: 'text', text: '' },
          });
          textOpen = true;
          contentIdx++;
        }
        outputTokens += Math.ceil(delta.content.length / 4);
        emit('content_block_delta', {
          type: 'content_block_delta',
          index: contentIdx - 1,
          delta: { type: 'text_delta', text: delta.content },
        });
      }

      // tool_calls delta
      for (const tc of delta.tool_calls ?? []) {
        if (!toolBlocks.has(tc.index)) {
          if (textOpen) {
            emit('content_block_stop', { type: 'content_block_stop', index: contentIdx - 1 });
            textOpen = false;
          }
          const tb: ToolBlockState = {
            id: tc.id ?? `call_${tc.index}`,
            name: tc.function?.name ?? '',
            index: contentIdx,
          };
          toolBlocks.set(tc.index, tb);
          emit('content_block_start', {
            type: 'content_block_start',
            index: contentIdx,
            content_block: { type: 'tool_use', id: tb.id, name: tb.name, input: {} },
          });
          contentIdx++;
        }
        const tb = toolBlocks.get(tc.index)!;
        if (tc.id && !tb.id) tb.id = tc.id;
        if (tc.function?.name && !tb.name) tb.name = tc.function.name;
        if (tc.function?.arguments) {
          emit('content_block_delta', {
            type: 'content_block_delta',
            index: tb.index,
            delta: { type: 'input_json_delta', partial_json: tc.function.arguments },
          });
        }
      }

      if (finish_reason) { closeAll(oaiFinishToStopReason(finish_reason)); return; }
    }
  });

  oaiStream.on('end', () => {
    if (!res.writableEnded) {
      if (!initialized) ensureInit();
      closeAll('end_turn');
    }
  });

  oaiStream.on('error', () => { if (!res.writableEnded) res.end(); });
}

// ── Proxy server ──────────────────────────────────────────────────────────────

export function startCredentialProxy(
  port: number,
  host = '127.0.0.1',
): Promise<Server> {
  const secrets = readEnvFile([
    'OLLAMA_API_KEY',
    'OLLAMA_BASE_URL',
    'OLLAMA_MODEL',
  ]);

  const apiKey = secrets.OLLAMA_API_KEY ?? '';
  const overrideModel = secrets.OLLAMA_MODEL || 'qwen3.5:cloud';
  const upstreamUrl = new URL(secrets.OLLAMA_BASE_URL || 'https://ollama.com/v1');
  const isHttps = upstreamUrl.protocol === 'https:';
  const makeRequest = isHttps ? httpsRequest : httpRequest;
  // Base path of the upstream (e.g. "/v1" from "https://ollama.com/v1")
  const basePath = upstreamUrl.pathname.replace(/\/$/, '');

  function passthroughRequest(
    req: import('http').IncomingMessage,
    res: ServerResponse,
    body: Buffer,
  ): void {
    const headers: Record<string, string | number | string[] | undefined> = {
      ...(req.headers as Record<string, string>),
      host: upstreamUrl.host,
      authorization: `Bearer ${apiKey}`,
      'content-length': body.length,
    };
    delete headers['connection'];
    delete headers['keep-alive'];
    delete headers['transfer-encoding'];
    delete headers['x-api-key'];

    const upstream = makeRequest(
      {
        hostname: upstreamUrl.hostname,
        port: upstreamUrl.port || (isHttps ? 443 : 80),
        path: req.url,
        method: req.method,
        headers,
      } as RequestOptions,
      (upRes) => {
        res.writeHead(upRes.statusCode!, upRes.headers);
        upRes.pipe(res);
      },
    );
    upstream.on('error', (err) => {
      logger.error({ err, url: req.url }, 'Credential proxy upstream error');
      if (!res.headersSent) { res.writeHead(502); res.end('Bad Gateway'); }
    });
    upstream.write(body);
    upstream.end();
  }

  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const body = Buffer.concat(chunks);

        const isMessages =
          req.url === '/v1/messages' || req.url?.startsWith('/v1/messages?');

        if (!isMessages) {
          passthroughRequest(req, res, body);
          return;
        }

        // ── Translate /v1/messages → /v1/chat/completions ──────────────────
        let anthropicBody: AnthropicRequest;
        try {
          anthropicBody = JSON.parse(body.toString('utf-8'));
        } catch (err) {
          logger.error({ err }, 'Failed to parse Anthropic request body');
          res.writeHead(400);
          res.end('Bad Request: invalid JSON');
          return;
        }

        const specialistModel = req.headers['x-nanoclaw-model'] as string | undefined;
        const activeModel = specialistModel || overrideModel;

        if (specialistModel) {
          bus.emit('specialist_start', { model: specialistModel, group: 'active' });
        }

        const isStreaming = !!anthropicBody.stream;
        const openaiBody = translateRequest(anthropicBody, activeModel);
        const openaiBodyStr = JSON.stringify(openaiBody);
        const upstreamPath = `${basePath}/chat/completions`;
        const msgId = `msg_${Date.now().toString(36)}`;

        const headers: Record<string, string | number | string[] | undefined> = {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(openaiBodyStr),
          host: upstreamUrl.host,
          authorization: `Bearer ${apiKey}`,
          accept: isStreaming ? 'text/event-stream' : 'application/json',
        };

        logger.debug(
          { path: upstreamPath, model: activeModel, streaming: isStreaming },
          'Translating /v1/messages → /v1/chat/completions',
        );

        const upstream = makeRequest(
          {
            hostname: upstreamUrl.hostname,
            port: upstreamUrl.port || (isHttps ? 443 : 80),
            path: upstreamPath,
            method: 'POST',
            headers,
          } as RequestOptions,
          (upRes) => {
            if (isStreaming) {
              translateStream(upRes, res, msgId, activeModel);
              return;
            }

            const respChunks: Buffer[] = [];
            upRes.on('data', (c) => respChunks.push(c));
            upRes.on('end', () => {
              const respStr = Buffer.concat(respChunks).toString('utf-8');
              if (upRes.statusCode !== 200) {
                res.writeHead(upRes.statusCode!, { 'content-type': 'application/json' });
                res.end(respStr);
                return;
              }
              try {
                const oaiResp: OpenAIResponse = JSON.parse(respStr);
                const translated = JSON.stringify(translateResponse(oaiResp));
                if (specialistModel) {
                  const preview = (oaiResp.choices?.[0]?.message?.content ?? '').slice(0, 200);
                  bus.emit('specialist_done', { model: specialistModel, group: 'active', preview });
                }
                res.writeHead(200, {
                  'content-type': 'application/json',
                  'content-length': Buffer.byteLength(translated),
                });
                res.end(translated);
              } catch (err) {
                logger.error({ err, respStr }, 'Failed to translate OpenAI response');
                res.writeHead(502);
                res.end('Bad Gateway: response translation failed');
              }
            });
          },
        );

        upstream.on('error', (err) => {
          logger.error({ err, url: upstreamPath }, 'Credential proxy upstream error');
          if (!res.headersSent) { res.writeHead(502); res.end('Bad Gateway'); }
        });

        upstream.write(openaiBodyStr);
        upstream.end();
      });
    });

    server.listen(port, host, () => {
      logger.info(
        { port, host, upstream: upstreamUrl.host, model: overrideModel },
        'Credential proxy started (Ollama/OpenAI mode)',
      );
      resolve(server);
    });

    server.on('error', reject);
  });
}

/** Detect which auth mode the host is configured for. */
export function detectAuthMode(): AuthMode {
  const secrets = readEnvFile(['OLLAMA_API_KEY']);
  // Ollama always uses API-key (Bearer) auth — no OAuth exchange
  return secrets.OLLAMA_API_KEY ? 'api-key' : 'oauth';
}
