import type { NextApiRequest, NextApiResponse } from 'next';
import { requireSession } from '@/utils/server';
import { loadPicks } from '@/lib/store';

/** The stored picks for a story. Body: { storyId }. */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
	const session = await requireSession(req, res);
	if (!session) return;
	try {
		const { storyId } = req.body;
		if (!storyId) return res.status(400).json({ error: 'Missing the story id.' });
		const picks = await loadPicks(session.spaceId, storyId);
		return res.status(200).json({ spaceId: session.spaceId, picks });
	} catch (error) {
		return res.status(500).json({ error: (error as Error).message });
	}
}
