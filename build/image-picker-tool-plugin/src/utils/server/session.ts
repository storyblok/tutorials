import type { NextApiRequest, NextApiResponse } from 'next';
import type { AppSession } from '@storyblok/app-extension-auth';
import { getAppSession } from './oauth';
import { verifyAppBridgeHeader } from './appBridge';

/**
 * The OAuth session for a request, or undefined after answering 401/403/405.
 * Requires both the App Bridge token (proves the request comes from this tool
 * inside Storyblok) and the OAuth session (the token the Management API takes),
 * and checks that both are for the same space.
 */
export async function requireSession(req: NextApiRequest, res: NextApiResponse): Promise<AppSession | undefined> {
	if (req.method !== 'POST') {
		res.status(405).json({ error: 'Method Not Allowed' });
		return;
	}
	const bridge = await verifyAppBridgeHeader(req);
	if (!bridge.ok) {
		res.status(401).json({ error: 'The App Bridge token is missing or expired. Reopen the tool.' });
		return;
	}
	const session = await getAppSession(req, res);
	if (!session) {
		res.status(401).json({ error: 'Not signed in to Storyblok. Reopen the tool.' });
		return;
	}
	if (String(session.spaceId) !== String(bridge.result.space_id)) {
		res.status(403).json({ error: 'The session and the App Bridge token are for different spaces.' });
		return;
	}
	return session;
}
