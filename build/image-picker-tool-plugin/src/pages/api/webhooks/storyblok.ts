// Storyblok's asset webhook: Settings -> Webhooks, triggers Asset created,
// replaced, deleted, and restored, with this URL and a webhook secret.
//
// A webhook arrives with nobody logged in, so there's no OAuth session to call
// the Management API with. Instead of storing an editor's token for background
// work, the webhook only records what changed. The next time anyone opens the
// tool, the panel tags the pending images before it picks anything.
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { NextApiRequest, NextApiResponse } from 'next';
import { markPending, removeRecord } from '@/lib/tagIndex';

// The signature covers the raw body, so Next.js must not parse it first.
export const config = { api: { bodyParser: false } };

async function rawBody(req: NextApiRequest) {
	const chunks: Buffer[] = [];
	for await (const chunk of req) chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
	return Buffer.concat(chunks);
}

/** Storyblok signs the body with HMAC-SHA1 and the webhook secret, hex-encoded, in webhook-signature. */
export function isSigned(body: Buffer, signature: string | undefined, secret: string) {
	if (!signature) return false;
	const expected = Buffer.from(createHmac('sha1', secret).update(body).digest('hex'));
	const received = Buffer.from(signature);
	return expected.length === received.length && timingSafeEqual(expected, received);
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
	if (req.method !== 'POST') return res.status(405).json({ error: 'Method Not Allowed' });
	const secret = process.env.STORYBLOK_WEBHOOK_SECRET;
	if (!secret) return res.status(500).json({ error: 'Set STORYBLOK_WEBHOOK_SECRET, then redeploy.' });

	const body = await rawBody(req);
	if (!isSigned(body, req.headers['webhook-signature'] as string | undefined, secret)) {
		return res.status(401).json({ error: 'Bad signature.' });
	}

	const { action, asset_id: assetId, space_id: spaceId } = JSON.parse(body.toString('utf8'));
	if (!assetId || !spaceId) return res.status(200).json({ ignored: true });
	if (action === 'deleted') await removeRecord(spaceId, assetId);
	else if (action === 'created' || action === 'replaced' || action === 'restored') {
		await markPending(spaceId, { assetId, action, at: new Date().toISOString() });
	}
	return res.status(200).json({ ok: true });
}
