/**
 * THE MODEL SEAM, IMPLEMENTED.
 *
 * `director.ts` defines `LlmClient { complete(system, user): Promise<string> }`
 * and `LlmDirector` but ships no concrete client — the README calls that "the
 * swap-in point for a real model". This is that point.
 *
 * The transport is deliberately the *lowest common denominator* of the model
 * market: an OpenAI-compatible `POST {baseUrl}/chat/completions`. That one shape
 * reaches OpenAI, OpenRouter (which serves ernie and hundreds of others), Baidu
 * ERNIE's OpenAI-compatible endpoint, and a local llama.cpp server — so "run the
 * latest model" is a `--model=` swap, never a code change.
 *
 * A failure here must THROW, not return a degraded string: the runner already
 * converts a Director rejection into a `stabilizeHorizon()` + a logged
 * "Director error" incident (runner.ts), and a silent empty body would read as a
 * malformed horizon instead of the network fault it is.
 */

import type { LlmClient } from './director';

export interface OpenAiClientOptions {
  /** e.g. `https://api.openrouter.ai/api/v1` — no trailing `/chat/completions`. */
  baseUrl: string;
  /** e.g. `ernie-5.5-flash`, `gpt-4o-mini`, `qwen2.5-72b`. */
  model: string;
  apiKey: string;
  /** Abort the request after this many ms. Defaults to 20 s (well under the 8 s runner budget is NOT required — the runner's own budget keeps the body alive regardless). */
  timeoutMs?: number;
  /** Sampling temperature. Defaults to 0.7 — curious, not unhinged. */
  temperature?: number;
}

interface ChatMessage {
  role: 'system' | 'user';
  content: string;
}

interface ChatCompletionResponse {
  choices?: Array<{ message?: { content?: string } }>;
}

const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_TEMPERATURE = 0.7;

export class OpenAiCompatibleClient implements LlmClient {
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly temperature: number;

  constructor(options: OpenAiClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.model = options.model;
    this.apiKey = options.apiKey;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.temperature = options.temperature ?? DEFAULT_TEMPERATURE;
  }

  async complete(systemPrompt: string, userPrompt: string): Promise<string> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const messages: ChatMessage[] = [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ];

    try {
      const response = await fetch(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model: this.model,
          messages,
          temperature: this.temperature,
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const body = await safeText(response);
        throw new Error(`model endpoint ${response.status} ${response.statusText}: ${body.slice(0, 300)}`);
      }

      const data = (await response.json()) as ChatCompletionResponse;
      const content = data.choices?.[0]?.message?.content;
      if (typeof content !== 'string' || content.trim().length === 0) {
        throw new Error('model returned no content (choices[0].message.content missing)');
      }
      return content;
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        throw new Error(`model request timed out after ${this.timeoutMs}ms`);
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
}

async function safeText(response: Response): Promise<string> {
  try {
    return await response.text();
  } catch {
    return '';
  }
}