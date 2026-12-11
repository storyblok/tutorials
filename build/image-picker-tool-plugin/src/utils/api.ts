import { APP_BRIDGE_TOKEN_HEADER_KEY, KEY_TOKEN } from '@/utils/const';

/** POSTs JSON to one of the tool's API routes with the App Bridge token. Throws the route's error message. */
export async function post<T>(path: string, body: unknown): Promise<T> {
	const response = await fetch(path, {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			[APP_BRIDGE_TOKEN_HEADER_KEY]: sessionStorage.getItem(KEY_TOKEN) || '',
		},
		body: JSON.stringify(body),
	});
	const json = await response.json().catch(() => ({}));
	if (!response.ok) throw new Error(json.error || `Request failed with status ${response.status}.`);
	return json as T;
}
