import './guard.js';
import { requireString, validateUrl } from './context.js';
import type { SwellRequestContext } from './request-context.js';
import { SwellError } from './error.js';
import { USER_AGENT } from './version.js';

/** The tasks an app asks for. The store's AI settings choose the model that runs each. */
export type SwellAITask = 'swell-design' | 'swell-data';
export type SwellAIData = Record<string, any>;

/** What a request's `swell` field takes. */
export interface SwellAIRequestOptions {
  effort?: 'low' | 'medium' | 'high';
  /** Streams progress events while the model works. */
  progress?: boolean;
  /** The run id from `runs.start`, sent with each of the run's messages. */
  run?: string;
  /** How the gateway trims a run's long tool results. */
  context?: {
    read_tools?: string[];
    write_tools?: string[];
    notes?: Record<string, string>;
    policy?: SwellAIData;
    off?: boolean;
  };
  /** Swell skills the model may open with the `swell_skill` tool, which the app answers with `skills.answer`. */
  skills?: string[];
}

/** A message in the Messages shape that names a task, never a model or a provider. */
export interface SwellAIMessageRequest extends SwellAIData {
  model: SwellAITask;
  max_tokens: number;
  messages: SwellAIData[];
  swell?: SwellAIRequestOptions;
}

/** What every response says of the call. */
export interface SwellAIResult {
  task: string;
  model: string;
  /** What the call cost the store; absent when the response ended without its usage. */
  cost_micros?: number;
  context?: SwellAIData;
}

export interface SwellAIMessage extends SwellAIData {
  content: SwellAIData[];
  stop_reason: string | null;
  swell: SwellAIResult;
}

/** A server-sent event: Messages stream events, then a final `{ type: 'swell' }` event. */
export interface SwellAIStreamEvent extends SwellAIData {
  type: string;
}

export interface SwellAIImageRequest {
  model: 'swell-image';
  prompt: string;
  size?: string;
  quality?: string;
  /** A reference image to edit: a PNG, JPEG or WebP image in base64. */
  image?: { data: string; media_type: 'image/png' | 'image/jpeg' | 'image/webp' };
}

export interface SwellAIRun {
  /** Send as `swell.run` with the run's messages. */
  run: string;
  /**
   * A short-lived key for the run's tools to call the Backend API with, in place of the app's own. It allows only what
   * both the app's permissions and the person's role allow.
   */
  token: string;
  expires_at: string;
  /** What the token allows, or null when the person's role limits nothing. */
  scopes: string[] | null;
}

export interface SwellAISkill extends SwellAIData {
  name: string;
}

/** What an app may pass with one call. */
export interface SwellAICallOptions {
  /** Stops the call, a retry's wait included, when it aborts, such as `AbortSignal.timeout(20_000)`. */
  signal?: AbortSignal;
}

export type AIOptions = ({
  context: SwellRequestContext; storeUrl?: never; secretKey?: never; requestId?: never;
} | {
  context?: never;
  /** The store's URL, such as https://my-store.swell.store: `admin_url` in Swell-Context. */
  storeUrl: string;
  /** The app's secret key. */
  secretKey: string;
  requestId?: string;
}) & {
  /**
   * How many times a call is repeated after the gateway was busy (429), timed out or failed (408, 409, 5xx), or couldn't
   * be reached, waiting a little longer each time (default 0). A refusal, such as `ai_not_enabled`, is never repeated.
   */
  retries?: number;
};

const MAX_RETRIES = 5;
const RETRY_STATUS = (status: number) => status === 408 || status === 409 || status === 429 || status >= 500;

/**
 * Asks the gateway to keep a slow answer alive: past about 20 seconds it starts a 200 JSON response and sends whitespace
 * until the answer is ready, so no proxy in between cuts a long call off. An error after that comes in the body.
 */
const KEEP_ALIVE = { 'Swell-AI-Keep-Alive': '1' };

/** The tool Swell adds for `swell.skills`. */
export const SKILL_TOOL = 'swell_skill';

/**
 * Client for Swell's AI gateway. Apps name a task (`swell-design`, `swell-data`, `swell-image`) and never a provider:
 * the store chooses the model, and each call is charged to the store. It calls the model once per request; the app runs
 * its own tool loop.
 */
export class SwellAI {
  #baseUrl: string;
  #authorization: string;
  #requestId?: string;
  #retries: number;

  readonly messages = {
    /** One message. Resolves to the model's reply, with `swell`: the task, the model that ran it and its cost. */
    create: (body: SwellAIMessageRequest, options?: SwellAICallOptions): Promise<SwellAIMessage> =>
      this.#json('POST', '/messages', { ...body, stream: false }, KEEP_ALIVE, options),
    /** One message, streamed: Messages events, then a final `{ type: 'swell' }` event. */
    stream: (body: SwellAIMessageRequest, options?: SwellAICallOptions): AsyncGenerator<SwellAIStreamEvent> =>
      this.#stream({ ...body, stream: true }, options),
  };

  readonly images = {
    create: (body: SwellAIImageRequest, options?: SwellAICallOptions): Promise<SwellAIData> =>
      this.#json('POST', '/images', body, KEEP_ALIVE, options),
  };

  // `start` is declared as a method, so a stand-in that takes only a string still fits its type.
  readonly runs: {
    /**
     * Starts a run for the dashboard user an app request came from. Pass that request's Swell-Context header as it came.
     * Rejects when it names no dashboard user (a function, a cron, a shopper): use the app's own key then.
     */
    start(swellContext: string | null): Promise<SwellAIRun>;
  } = {
    start: async swellContext => {
      requireString(swellContext, 'Swell-Context');
      return this.#json('POST', '/runs', undefined, { 'Swell-Context': swellContext });
    },
  };

  readonly skills = {
    list: (): Promise<{ commit: string; results: SwellAISkill[] }> => this.#json('GET', '/skills'),
    /** A skill's text: topic null lists the files and sections, "<file>" opens a file, "<file>#<section>" one section. */
    read: (topic: string | null, skills?: string[]): Promise<{ topic: string | null; text: string }> => {
      const query = new URLSearchParams();
      if (topic) query.set('topic', topic);
      if (skills?.length) query.set('skills', skills.join(','));
      const search = query.size ? `?${query}` : '';
      return this.#json('GET', `/skills/read${search}`);
    },
    /**
     * The tool_result for a `swell_skill` tool_use block, from the skills the request named in `swell.skills`.
     * A topic that isn't found answers with an error result, so the model can try another.
     */
    answer: async (toolUse: { id: string; input?: { topic?: string | null } }, skills: string[]): Promise<SwellAIData> => {
      try {
        const { text } = await this.skills.read(toolUse.input?.topic ?? null, skills);
        return { type: 'tool_result', tool_use_id: toolUse.id, content: text };
      } catch (error) {
        if (!(error instanceof SwellError) || error.code !== 'skill_not_found') throw error;
        return { type: 'tool_result', tool_use_id: toolUse.id, content: error.body?.error?.message ?? error.message, is_error: true };
      }
    },
  };

  constructor(options: AIOptions) {
    if (options.context && ['storeUrl', 'secretKey', 'requestId'].some(key => key in options)) {
      throw new Error('context and explicit AI credentials are mutually exclusive');
    }
    const storeUrl = options.context ? options.context.adminUrl : options.storeUrl;
    const secretKey = options.context ? options.context.accessToken : options.secretKey;
    requireString(secretKey, options.context ? 'context.accessToken' : 'secretKey');
    this.#baseUrl = `${validateUrl(storeUrl, options.context ? 'context.adminUrl' : 'storeUrl')}/ai/v1`;
    this.#authorization = `Bearer ${secretKey}`;
    this.#requestId = options.context ? options.context.requestId : options.requestId;
    const retries = options.retries ?? 0;
    if (!Number.isInteger(retries) || retries < 0 || retries > MAX_RETRIES) throw new Error(`retries must be a whole number from 0 to ${MAX_RETRIES}`);
    this.#retries = retries;
  }

  /** The store's AI: whether it's available and enabled for the app, its balance, limits and instructions. */
  status(): Promise<SwellAIData> { return this.#json('GET', '/status'); }

  async #fetch(method: string, path: string, body?: unknown, extra: Record<string, string> = {}, { signal }: SwellAICallOptions = {}): Promise<Response> {
    const headers: Record<string, string> = {
      Authorization: this.#authorization, 'User-Agent': USER_AGENT,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(this.#requestId ? { 'Swell-Request-ID': this.#requestId } : {}),
      ...extra,
    };
    const init: RequestInit = {
      method, headers, redirect: 'manual', ...(body !== undefined ? { body: JSON.stringify(body) } : {}), ...(signal ? { signal } : {}),
    };
    for (let attempt = 0; ; attempt++) {
      let response: Response;
      try {
        response = await fetch(`${this.#baseUrl}${path}`, init);
      } catch (error) {
        // Not reached: repeated unless the caller stopped it
        if (signal?.aborted || attempt >= this.#retries) throw error;
        await wait(retryDelay(attempt), signal);
        continue;
      }
      if (response.ok) return response;
      const text = await response.text();
      if (attempt < this.#retries && RETRY_STATUS(response.status)) {
        await wait(retryDelay(attempt, response.headers.get('retry-after')), signal);
        continue;
      }
      let result;
      try { result = JSON.parse(text); } catch { result = text.trim() || `AI gateway request failed (${response.status})`; }
      throw new SwellError(result, { status: response.status });
    }
  }

  async #json<T>(method: string, path: string, body?: unknown, headers?: Record<string, string>, options?: SwellAICallOptions): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const result = await (await this.#fetch(method, path, body, headers, options)).json();
      // A kept-alive answer went out as a 200 before it was ready: an error after that comes in the body with its status,
      // and is repeated like the same status would be
      if (result?.type === 'error' && result.error && typeof result.error === 'object') {
        const status = Number(result.error.status) || 502;
        if (attempt < this.#retries && RETRY_STATUS(status)) {
          await wait(retryDelay(attempt), options?.signal);
          continue;
        }
        throw new SwellError(result, { status });
      }
      return result as T;
    }
  }

  async *#stream(body: SwellAIData, options?: SwellAICallOptions): AsyncGenerator<SwellAIStreamEvent> {
    const response = await this.#fetch('POST', '/messages', body, undefined, options);
    if (!response.body) throw new SwellError('The AI gateway sent no stream', { status: 502 });
    const decoder = new TextDecoder();
    let buffer = '';
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true }).replace(/\r\n?/g, '\n');
      let end;
      while ((end = buffer.indexOf('\n\n')) !== -1) {
        const event = parseEvent(buffer.slice(0, end));
        buffer = buffer.slice(end + 2);
        if (event) yield event;
      }
    }
    const event = parseEvent(buffer + decoder.decode());
    if (event) yield event;
  }
}

/** How long to wait before repeating a call: the gateway's Retry-After (seconds) up to a minute, else 0.5 s doubling to 8 s. */
function retryDelay(attempt: number, retryAfter?: string | null): number {
  const seconds = Number(retryAfter);
  if (retryAfter && Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds, 60) * 1000;
  return Math.min(500 * 2 ** attempt, 8000);
}

/** Waits `ms`, or rejects with the signal's reason when it aborts first. */
function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve(); }, ms);
    const stop = () => { clearTimeout(timer); reject(signal?.reason); };
    signal?.addEventListener('abort', stop, { once: true });
  });
}

/** One server-sent event's data; an error event throws. */
function parseEvent(block: string): SwellAIStreamEvent | null {
  const data = block.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).replace(/^ /, '')).join('\n');
  if (!data) return null;
  const event = JSON.parse(data);
  if (event?.type === 'error') throw new SwellError(event, { status: 500 });
  return event;
}

/** A client for Swell's AI gateway, from a verified request context or the store's URL and the app's secret key. */
export function createAI(options: AIOptions): SwellAI {
  return new SwellAI(options);
}
