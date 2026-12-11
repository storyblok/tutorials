import { useEffect, useState } from 'react';
import { APP_ORIGIN, TOOL_ID } from '@/hooks/shared';

export type Story = {
	id: number;
	name: string;
	slug: string;
	updated_at: string;
	content: Record<string, unknown>;
	// partial type definition
};

type ToolContext = {
	action: 'get-context';
	language: string;
	story: Story;
};

const requestContext = () =>
	window.parent.postMessage({ action: 'tool-changed', tool: TOOL_ID, event: 'getContext' }, APP_ORIGIN);

/**
 * The story open in the Visual Editor. Storyblok sends no event when the story
 * changes, so the tool asks again every `pollMs` and whenever `refresh()` runs.
 */
export function useToolContext(pollMs = 5000) {
	const [context, setContext] = useState<ToolContext | undefined>(undefined);

	useEffect(() => {
		const handleContext = ({ origin, data }: MessageEvent<ToolContext>) => {
			if (origin === APP_ORIGIN && data?.action === 'get-context') setContext(data);
		};
		window.addEventListener('message', handleContext);
		requestContext();
		const timer = window.setInterval(requestContext, pollMs);
		return () => {
			window.removeEventListener('message', handleContext);
			window.clearInterval(timer);
		};
	}, [pollMs]);

	return { context, refresh: requestContext, latest };
}

/**
 * Asks the editor for its content right now, instead of using the last poll,
 * which can be up to `pollMs` old. Falls back to undefined after `timeoutMs`.
 */
function latest(timeoutMs = 3000): Promise<ToolContext | undefined> {
	return new Promise((resolve) => {
		const handle = ({ origin, data }: MessageEvent<ToolContext>) => {
			if (origin !== APP_ORIGIN || data?.action !== 'get-context') return;
			window.removeEventListener('message', handle);
			window.clearTimeout(timer);
			resolve(data);
		};
		const timer = window.setTimeout(() => {
			window.removeEventListener('message', handle);
			resolve(undefined);
		}, timeoutMs);
		window.addEventListener('message', handle);
		requestContext();
	});
}
