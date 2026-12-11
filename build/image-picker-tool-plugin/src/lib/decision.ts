// Calls a decision model (Gemini Decision 1 or Jev) through Vercel AI Gateway's
// decisions endpoint. Every request shape lives in this file, so a change to the
// API is a change here.
import { getVercelOidcToken } from '@vercel/oidc';

export const MODEL = 'google/gemini-decision-1';
export const GATEWAY_URL = 'https://ai-gateway.vercel.sh/v1/decisions';

export type InputPart =
	| { type: 'input_text'; text: string }
	| { type: 'input_image'; image_url: string; detail: 'low' | 'high' };

export type Question =
	| { type: 'score'; name: string; instructions: string; levels: { label: string; description: string }[] }
	| { type: 'choice'; name: string; instructions: string; choices: { value: string; description: string }[] };

export type Answer = {
	type?: string;
	score?: number;
	choice?: string;
	confidence?: number;
	probabilities?: { value: string; probability: number }[];
};

export type DecideRequest = { input: InputPart[]; questions: Question[]; model?: string; signal?: AbortSignal };
export type DecideResult = { answers: Answer[]; inputTokens: number };
export type Decide = (request: DecideRequest) => Promise<DecideResult>;

export const text = (value: string): InputPart => ({ type: 'input_text', text: value });

/** AI Gateway accepts images only as base64 data URLs. */
export const image = (dataUrl: string, detail: 'low' | 'high' = 'low'): InputPart => ({
	type: 'input_image',
	image_url: dataUrl,
	detail,
});

/**
 * The gateway credential. AI_GATEWAY_API_KEY wins when it's set (local
 * development); on Vercel, the project's OIDC token is used, so no key is stored.
 */
export async function gatewayToken() {
	return process.env.AI_GATEWAY_API_KEY || (await getVercelOidcToken());
}

/** Timeouts, rate limits, and gateway errors: worth another try. */
const RETRYABLE = new Set([408, 429, 500, 502, 503, 504]);
const ATTEMPTS = 3;

/**
 * Sends one decisions request, retrying timeouts and rate limits twice with a
 * growing delay. Throws with the gateway's own message on any other non-2xx
 * response, or when the last attempt fails.
 */
export const decide: Decide = async ({ input, questions, model = MODEL, signal }) => {
	const request = JSON.stringify({ model, input: [{ role: 'user', content: input }], questions });
	let response: Response | undefined;
	let body = '';
	for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
		response = await fetch(GATEWAY_URL, {
			method: 'POST',
			headers: {
				authorization: `Bearer ${await gatewayToken()}`,
				'content-type': 'application/json',
				// Jev takes images only with this opt-in header (images are a preview feature).
				...(model.startsWith('typesafe-ai/') && input.some((part) => part.type === 'input_image')
					? { 'TypeSafe-Danger-Zone-Images': 'true' }
					: {}),
			},
			body: request,
			signal,
		});
		body = await response.text();
		if (response.ok || !RETRYABLE.has(response.status) || attempt === ATTEMPTS) break;
		await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** attempt));
	}
	if (!response || !response.ok) {
		throw new Error(`AI Gateway answered ${response?.status}: ${body.slice(0, 300)}`);
	}
	const json = JSON.parse(body);
	if (!Array.isArray(json.answers) || json.answers.length !== questions.length) {
		throw new Error(`Expected ${questions.length} answers, got ${json.answers?.length ?? 'none'}.`);
	}
	return {
		answers: json.answers,
		inputTokens: json.usage?.input_tokens ?? json.usage?.total_input_tokens ?? 0,
	};
};
