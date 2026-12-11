import type { NextApiRequest, NextApiResponse } from 'next';
import { requireSession } from '@/utils/server';
import '@/lib/characters';
import { listComponents } from '@/lib/storyblok';
import { findBlock, findSlots } from '@/lib/slots';
import { describeSpot, readableText } from '@/lib/pipeline';
import { getJudge, NoCharacterChosen } from '@/lib/judge';
import { pickByTags } from '@/lib/indexer';
import { resizedUrl } from '@/lib/images';
import { loadRecords, loadVocabulary } from '@/lib/tagIndex';
import { savePick, type StoredPick } from '@/lib/store';

export const config = { maxDuration: 60 };

/**
 * Picks images for one image field from the tag index and stores the result,
 * so the options are still there the next time the tool opens.
 * Body: { storyId, storyName, content, uid, field }, with the content as it is open in the editor.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
	const session = await requireSession(req, res);
	if (!session) return;
	try {
		const { storyId, storyName, content, uid, field } = req.body;
		if (!storyId) return res.status(400).json({ error: 'Missing the story id.' });
		const block = findBlock(content, uid);
		const slot = findSlots(content, await listComponents(session)).find((item) => item.uid === uid && item.field === field);
		if (!block || !slot) return res.status(404).json({ error: 'That image field is no longer in the story.' });

		const judge = getJudge();
		const [records, vocabulary] = await Promise.all([loadRecords(session.spaceId), loadVocabulary(session.spaceId)]);
		if (records.length === 0) return res.status(409).json({ error: 'No images are tagged yet. Reopen the panel to tag the library.' });

		const started = Date.now();
		const spot = describeSpot({ storyName, storyContent: content, block, blockName: slot.blockName, fieldName: slot.fieldName });
		// The block's own text names what the image should show; for a block with
		// no text (a Social Share Image on the page itself), fall back to the page.
		const blockText = readableText(block, 1500) || readableText(content, 1500);
		const result = await pickByTags({ spot, blockText, records, vocabulary, judge });

		const pick: StoredPick = {
			uid,
			field,
			model: judge.model,
			ranked: result.ranked.map((item) => ({
				asset: { id: item.assetId, filename: item.filename, alt: '' },
				score: Math.round(item.match * 100) / 100,
				probability: item.probability,
				thumbnail: resizedUrl(item.filename, 240),
			})),
			confidence: result.confidence,
			context: `${spot}\n\nTags read from the block's text:\n${JSON.stringify(result.field, null, 1)}`,
			screened: records.length,
			skipped: 0,
			truncated: false,
			inputTokens: result.inputTokens,
			seconds: Math.round((Date.now() - started) / 100) / 10,
			pickedAt: new Date().toISOString(),
		};
		await savePick(session.spaceId, storyId, pick);
		return res.status(200).json({ pick });
	} catch (error) {
		if (error instanceof NoCharacterChosen) return res.status(409).json({ error: error.message, needsCharacter: true });
		return res.status(500).json({ error: (error as Error).message });
	}
}
