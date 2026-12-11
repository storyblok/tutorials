import type { NextApiRequest, NextApiResponse } from 'next';
import { requireSession } from '@/utils/server';
import { listImages } from '@/lib/storyblok';
import { loadPending, loadRecords, loadVocabulary } from '@/lib/tagIndex';

/** How much of the library is tagged, and which character (if any) is in the slot. */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
	const session = await requireSession(req, res);
	if (!session) return;
	try {
		const [images, records, pending, vocabulary] = await Promise.all([
			listImages(session),
			loadRecords(session.spaceId),
			loadPending(session.spaceId),
			loadVocabulary(session.spaceId),
		]);
		const indexed = new Set(records.map((record) => record.assetId));
		return res.status(200).json({
			images: images.length,
			indexed: images.filter((image) => indexed.has(image.id)).length,
			pending: pending.length,
			values: vocabulary.facets.reduce((sum, facet) => sum + facet.values.length, 0),
			model: process.env.JUDGE_MODEL || null,
			// What tagging has cost so far, for the run totals line.
			totals: {
				judgeInputTokens: records.reduce((sum, record) => sum + (record.inputTokens ?? 0), 0),
				proposerCalls: records.filter((record) => record.proposerUsage).length,
				proposerInputTokens: records.reduce((sum, record) => sum + (record.proposerUsage?.inputTokens ?? 0), 0),
				proposerOutputTokens: records.reduce((sum, record) => sum + (record.proposerUsage?.outputTokens ?? 0), 0),
				proposerModel: process.env.PROPOSER_MODEL || null,
			},
		});
	} catch (error) {
		return res.status(500).json({ error: (error as Error).message });
	}
}
