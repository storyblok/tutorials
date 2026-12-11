// The image index, in the same private Vercel Blob store as the picks:
//
//   index/{spaceId}/vocabulary.json        the facets and every value in use (grows on open facets)
//   index/{spaceId}/assets/{assetId}.json  one image's facet scores and tags
//   index/{spaceId}/pending/{assetId}.json an image the webhook reported and nobody has tagged yet
//
// Scores live here because ranking needs numbers; Storyblok's asset tags are
// names only, so only the tags above the threshold are written there.
//
// At hundreds of thousands of images, reading every record from Blob for each
// pick gets slow. The ranking needs one query over all scores, which is a job
// for a database table (or a single precomputed file per space), not one blob
// per image. One blob per image keeps this tutorial's setup to one store.
import { BlobNotFoundError, BlobPreconditionFailedError, del, get, head, list, put } from '@vercel/blob';
import { defaultVocabulary, withNewValues, type FacetScores, type TagSet, type Vocabulary } from './tagging';

export type IndexRecord = {
	assetId: number;
	filename: string;
	scores: FacetScores;
	tags: TagSet;
	/** The decision model that scored the image. */
	model: string;
	/** Values the writing model added for this image, if any. */
	added: { facet: string; value: string }[];
	/** The decision model's input tokens for this image. */
	inputTokens: number;
	/** The writing model's tokens, when it was asked to name a new value. */
	proposerUsage?: { inputTokens: number; outputTokens: number };
	indexedAt: string;
};

export type Pending = { assetId: number; action: 'created' | 'replaced' | 'restored'; at: string };

/**
 * Each character keeps its own tag index and picks, so switching JUDGE_MODEL
 * starts from a fresh vocabulary and never overwrites the other's results.
 */
export const modelKey = (model = process.env.JUDGE_MODEL) => (model || 'none').replace(/[^a-zA-Z0-9.-]+/g, '_');

const root = (spaceId: number | string) => `index/${spaceId}/${modelKey()}/`;
const vocabularyPath = (spaceId: number | string) => `${root(spaceId)}vocabulary.json`;
const recordPath = (spaceId: number | string, assetId: number) => `${root(spaceId)}assets/${assetId}.json`;
const pendingPath = (spaceId: number | string, assetId: number) => `${root(spaceId)}pending/${assetId}.json`;

const json = { access: 'private', addRandomSuffix: false, contentType: 'application/json' } as const;

async function readJson<T>(pathname: string): Promise<{ value: T } | undefined> {
	const blob = await get(pathname, { access: 'private', useCache: false });
	if (!blob || blob.statusCode !== 200) return undefined;
	return { value: JSON.parse(await new Response(blob.stream).text()) as T };
}

/**
 * Reads a blob for a conditional write. The etag comes from head(), the same
 * form put() checks ifMatch against; the etag header on a get() response is the
 * CDN's and never matches. head() runs first, so if the blob changes before the
 * content is read, the write fails and is retried instead of overwriting.
 */
async function readForUpdate<T>(pathname: string): Promise<{ value: T; etag: string } | undefined> {
	const meta = await head(pathname).catch((error) => {
		if (error instanceof BlobNotFoundError) return undefined;
		throw error;
	});
	if (!meta) return undefined;
	const current = await readJson<T>(pathname);
	return current && { value: current.value, etag: meta.etag };
}

async function listPaths(prefix: string) {
	const paths: string[] = [];
	let cursor: string | undefined;
	do {
		const page = await list({ prefix, cursor, limit: 1000 });
		paths.push(...page.blobs.map((blob) => blob.pathname));
		cursor = page.hasMore ? page.cursor : undefined;
	} while (cursor);
	return paths;
}

/** The space's vocabulary, or the default rules from src/tagging/schema.json before anything was added. */
export async function loadVocabulary(spaceId: number | string): Promise<Vocabulary> {
	return (await readJson<Vocabulary>(vocabularyPath(spaceId)))?.value ?? defaultVocabulary();
}

/**
 * Adds new values to the vocabulary with a conditional write, so two tagging
 * jobs can't both add "dachshund" or overwrite each other's additions. On a
 * conflict it reloads the vocabulary and applies the additions again.
 */
export async function addValues(spaceId: number | string, additions: { facet: string; value: string }[]): Promise<Vocabulary> {
	for (let attempt = 0; attempt < 5; attempt += 1) {
		const current = await readForUpdate<Vocabulary>(vocabularyPath(spaceId));
		const next = withNewValues(current?.value ?? defaultVocabulary(), additions);
		try {
			await put(vocabularyPath(spaceId), JSON.stringify(next, null, '\t'), {
				...json,
				// Create only if nobody else has; otherwise replace only the version we read.
				...(current ? { allowOverwrite: true, ifMatch: current.etag } : { allowOverwrite: false }),
			});
			return next;
		} catch (error) {
			const conflict = error instanceof BlobPreconditionFailedError || /already exists/i.test((error as Error).message);
			if (!conflict) throw error;
			// Several tagging workers can add values at once; spread the retries out.
			await new Promise((resolve) => setTimeout(resolve, 200 * (attempt + 1) + Math.random() * 300));
		}
	}
	throw new Error('The vocabulary kept changing while saving. Try again.');
}

export async function saveRecord(spaceId: number | string, record: IndexRecord) {
	await put(recordPath(spaceId, record.assetId), JSON.stringify(record), { ...json, allowOverwrite: true });
	await del(pendingPath(spaceId, record.assetId)).catch(() => undefined);
}

export async function loadRecords(spaceId: number | string): Promise<IndexRecord[]> {
	const paths = await listPaths(`${root(spaceId)}assets/`);
	const records = await Promise.all(paths.map(async (path) => (await readJson<IndexRecord>(path))?.value));
	return records.filter((record): record is IndexRecord => Boolean(record));
}

export async function removeRecord(spaceId: number | string, assetId: number) {
	await del([recordPath(spaceId, assetId), pendingPath(spaceId, assetId)]).catch(() => undefined);
}

export async function markPending(spaceId: number | string, pending: Pending) {
	await put(pendingPath(spaceId, pending.assetId), JSON.stringify(pending), { ...json, allowOverwrite: true });
}

export async function loadPending(spaceId: number | string): Promise<number[]> {
	const paths = await listPaths(`${root(spaceId)}pending/`);
	return paths.map((path) => Number(path.split('/').pop()!.replace('.json', ''))).filter(Number.isFinite);
}
