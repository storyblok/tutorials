import type { NextApiRequest, NextApiResponse } from 'next';
import { requireSession } from '@/utils/server';
import '@/lib/characters';
import { getAsset, isImageAsset, listImages } from '@/lib/storyblok';
import { getJudge, NoCharacterChosen } from '@/lib/judge';
import { getProposer } from '@/lib/proposerEngine';
import { indexAsset } from '@/lib/indexer';
import { loadPending, loadRecords, removeRecord } from '@/lib/tagIndex';

export const config = { maxDuration: 300 };

const BATCH = 6;
const CONCURRENCY = 3;

/**
 * Tags the next few untagged images: the ones the webhook reported first, then
 * any image without a record. The tool calls this repeatedly until nothing is
 * left, so no single request runs into the function's time limit.
 * Body: { batch? }. Answers { indexed, failed, remaining }.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
	const session = await requireSession(req, res);
	if (!session) return;
	try {
		const judge = getJudge();
		const propose = getProposer();
		const [images, records, pending] = await Promise.all([listImages(session), loadRecords(session.spaceId), loadPending(session.spaceId)]);
		const indexed = new Set(records.map((record) => record.assetId));
		const byId = new Map(images.map((image) => [image.id, image]));

		// Webhook first (new and replaced images), then everything never tagged.
		const queue = [...new Set([...pending, ...images.filter((image) => !indexed.has(image.id)).map((image) => image.id)])];
		const batch = queue.slice(0, Math.min(Number(req.body?.batch) || BATCH, 20));

		const done: number[] = [];
		const failed: { assetId: number; error: string }[] = [];
		const work = [...batch];
		await Promise.all(
			Array.from({ length: CONCURRENCY }, async () => {
				for (let assetId = work.shift(); assetId !== undefined; assetId = work.shift()) {
					try {
						const asset = byId.get(assetId) ?? (await getAsset(session, assetId));
						// A pending image may have been deleted or made private since the webhook fired.
						if (!isImageAsset(asset)) {
							await removeRecord(session.spaceId, assetId);
							continue;
						}
						await indexAsset({ session, asset, judge, propose });
						done.push(assetId);
					} catch (error) {
						failed.push({ assetId, error: (error as Error).message });
					}
				}
			}),
		);
		return res.status(200).json({ indexed: done, failed, remaining: Math.max(0, queue.length - batch.length) + failed.length });
	} catch (error) {
		if (error instanceof NoCharacterChosen) return res.status(409).json({ error: error.message, needsCharacter: true });
		return res.status(500).json({ error: (error as Error).message });
	}
}
