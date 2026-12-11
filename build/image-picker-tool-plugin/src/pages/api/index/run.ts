import type { NextApiRequest, NextApiResponse } from 'next';
import { requireSession } from '@/utils/server';
import '@/lib/characters';
import { listImages } from '@/lib/storyblok';
import { getJudge, NoCharacterChosen } from '@/lib/judge';
import { getProposer } from '@/lib/proposerEngine';
import { indexAsset } from '@/lib/indexer';
import { loadRecords, removeRecords } from '@/lib/tagIndex';

export const config = { maxDuration: 300 };

const BATCH = 6;
const CONCURRENCY = 3;

/**
 * Drops records for images that left the library, then tags the next few
 * images that have no record in the index. The tool calls this repeatedly until nothing is
 * left, so no single request runs into the function's time limit.
 * Body: { batch? }. Answers { indexed, failed, remaining }.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
	const session = await requireSession(req, res);
	if (!session) return;
	try {
		const judge = getJudge();
		const propose = getProposer();
		const [images, records] = await Promise.all([listImages(session), loadRecords(session.spaceId)]);
		const indexed = new Set(records.map((record) => record.assetId));
		const inLibrary = new Set(images.map((image) => image.id));
		await removeRecords(session.spaceId, records.filter((record) => !inLibrary.has(record.assetId)).map((record) => record.assetId));

		const queue = images.filter((image) => !indexed.has(image.id));
		const batch = queue.slice(0, Math.min(Number(req.body?.batch) || BATCH, 20));

		const done: number[] = [];
		const failed: { assetId: number; error: string }[] = [];
		const work = [...batch];
		await Promise.all(
			Array.from({ length: CONCURRENCY }, async () => {
				for (let asset = work.shift(); asset !== undefined; asset = work.shift()) {
					try {
						await indexAsset({ session, asset, judge, propose });
						done.push(asset.id);
					} catch (error) {
						failed.push({ assetId: asset.id, error: (error as Error).message });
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
