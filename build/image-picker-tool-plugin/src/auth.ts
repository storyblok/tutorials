import {
	authHandler,
	AuthHandlerParams,
	getSessionStore,
} from '@storyblok/app-extension-auth';
import type { NextApiRequest, NextApiResponse } from 'next';

// On Vercel, the production URL is known without configuration. BASE_URL wins
// when it's set, for example for a custom domain.
const baseUrl =
	process.env.BASE_URL ||
	(process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : '');

// Checked per request, not at import, so the first deploy can build before the
// tool is registered in Storyblok and its client ID and secret exist.
export const missingEnv = () =>
	[
		['CLIENT_ID', process.env.CLIENT_ID],
		['CLIENT_SECRET', process.env.CLIENT_SECRET],
		['BASE_URL', baseUrl],
	]
		.filter(([, value]) => !value)
		.map(([name]) => name);

export const sessionKey = 'auth';

export const authParams: AuthHandlerParams = {
	clientId: process.env.CLIENT_ID ?? '',
	clientSecret: process.env.CLIENT_SECRET ?? '',
	baseUrl,
	sessionKey,
	successCallback: '/',
	errorCallback: '/401',
	endpointPrefix: '/api/connect',
};

export const initOauthFlowUrl = `${authParams.endpointPrefix}/storyblok`;

export const appSessionCookies = getSessionStore(authParams);

const connect = authHandler(authParams);
export const handleConnect = (req: NextApiRequest, res: NextApiResponse) => {
	const missing = missingEnv();
	if (missing.length) {
		return res.status(500).json({ error: `Set these environment variables, then redeploy: ${missing.join(', ')}.` });
	}
	return connect(req, res);
};
