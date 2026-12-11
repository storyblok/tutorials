import type { NextApiRequest, NextApiResponse } from 'next';
import { requireSession } from '@/utils/server';
import { listComponents } from '@/lib/storyblok';
import { findSlots } from '@/lib/slots';

/** The image fields in the story the editor has open. Body: { content }. */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
	const session = await requireSession(req, res);
	if (!session) return;
	try {
		const { content } = req.body;
		const slots = findSlots(content, await listComponents(session));
		return res.status(200).json({ slots });
	} catch (error) {
		return res.status(500).json({ error: (error as Error).message });
	}
}
