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

export type AIOptions = {
  context: SwellRequestContext; storeUrl?: never; secretKey?: never; requestId?: never;
} | {
  context?: never;
  /** The store's URL, such as https://my-store.swell.store: `admin_url` in Swell-Context. */
  storeUrl: string;
  /** The app's secret key. */
  secretKey: string;
  requestId?: string;
};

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

  readonly messages = {
    /** One message. Resolves to the model's reply, with `swell`: the task, the model that ran it and its cost. */
    create: (body: SwellAIMessageRequest): Promise<SwellAIMessage> =>
      this.#json('POST', '/messages', { ...body, stream: false }),
    /** One message, streamed: Messages events, then a final `{ type: 'swell' }` event. */
    stream: (body: SwellAIMessageRequest): AsyncGenerator<SwellAIStreamEvent> => this.#stream({ ...body, stream: true }),
  };

  readonly images = {
    create: (body: SwellAIImageRequest): Promise<SwellAIData> => this.#json('POST', '/images', body),
  };

  readonly runs = {
    /**
     * Starts a run for the dashboard user an app request came from. Pass that request's Swell-Context header as it came.
     * Rejects when it names no dashboard user (a function, a cron, a shopper): use the app's own key then.
     */
    start: async (swellContext: string): Promise<SwellAIRun> => {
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
  }

  /** The store's AI: whether it's available and enabled for the app, its balance, limits and instructions. */
  status(): Promise<SwellAIData> { return this.#json('GET', '/status'); }

  async #fetch(method: string, path: string, body?: unknown, extra: Record<string, string> = {}): Promise<Response> {
    const headers: Record<string, string> = {
      Authorization: this.#authorization, 'User-Agent': USER_AGENT,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(this.#requestId ? { 'Swell-Request-ID': this.#requestId } : {}),
      ...extra,
    };
    const response = await fetch(`${this.#baseUrl}${path}`, {
      method, headers, redirect: 'manual', ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) {
      const text = await response.text();
      let result;
      try { result = JSON.parse(text); } catch { result = text.trim() || `AI gateway request failed (${response.status})`; }
      throw new SwellError(result, { status: response.status });
    }
    return response;
  }

  async #json<T>(method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<T> {
    return (await this.#fetch(method, path, body, headers)).json() as Promise<T>;
  }

  async *#stream(body: SwellAIData): AsyncGenerator<SwellAIStreamEvent> {
    const response = await this.#fetch('POST', '/messages', body);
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
