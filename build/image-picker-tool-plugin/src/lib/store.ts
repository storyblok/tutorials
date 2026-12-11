// Stores each image field's latest pick in a private Vercel Blob store, so the
// options are still there the next time anyone opens the tool on that story.
// One blob per field: picks for different fields never overwrite each other.
import { get, list, put } from '@vercel/blob';
import type { CatalogAsset } from './pipeline';
import { modelKey } from './tagIndex';

export type StoredCandidate = {
	asset: CatalogAsset;
	/** Screening fit, 1 to 5. */
	score: number;
	/** Decision 1's probability that this is the best image. */
	probability: number;
	thumbnail: string;
};

export type StoredPick = {
	uid: string;
	field: string;
	model: string;
	/** Best first. */
	ranked: StoredCandidate[];
	confidence: number | null;
	/** What Decision 1 was told about the spot: page title, page text, field, and block. */
	context: string;
	screened: number;
	skipped: number;
	truncated: boolean;
	inputTokens: number;
	seconds: number;
	pickedAt: string;
	/** The asset last applied to the field through the tool. */
	appliedAssetId?: number;
	appliedAt?: string;
};


const folder = (spaceId: number | string, storyId: number | string) => `picks/${spaceId}/${modelKey()}/${storyId}/`;
const pathFor = (spaceId: number | string, storyId: number | string, uid: string, field: string) =>
	`${folder(spaceId, storyId)}${uid}__${field}.json`;

async function read(pathname: string): Promise<StoredPick | undefined> {
	const blob = await get(pathname, { access: 'private', useCache: false });
	if (!blob || blob.statusCode !== 200) return undefined;
	return JSON.parse(await new Response(blob.stream).text()) as StoredPick;
}

export async function savePick(spaceId: number | string, storyId: number | string, pick: StoredPick) {
	await put(pathFor(spaceId, storyId, pick.uid, pick.field), JSON.stringify(pick), {
		access: 'private',
		addRandomSuffix: false,
		allowOverwrite: true,
		contentType: 'application/json',
	});
}

/** Every stored pick for a story. */
export async function loadPicks(spaceId: number | string, storyId: number | string): Promise<StoredPick[]> {
	const { blobs } = await list({ prefix: folder(spaceId, storyId) });
	const picks = await Promise.all(blobs.map((blob) => read(blob.pathname)));
	return picks.filter((pick): pick is StoredPick => Boolean(pick));
}

/** Records which asset each field got, so the panel can mark it as applied. */
export async function markApplied(spaceId: number | string, storyId: number | string, fills: { uid: string; field: string; assetId: number }[]) {
	const appliedAt = new Date().toISOString();
	await Promise.all(
		fills.map(async ({ uid, field, assetId }) => {
			const pick = await read(pathFor(spaceId, storyId, uid, field));
			if (pick) await savePick(spaceId, storyId, { ...pick, appliedAssetId: assetId, appliedAt });
		}),
	);
}
