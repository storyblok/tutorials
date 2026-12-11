// Tags images once and picks from the tags, so a pick no longer looks at the
// whole library. Model-agnostic: the judge (Decision 1 or Jev) and the
// proposer (the writing model that names new values) are passed in.
//
// Indexing one image:
//   1. The judge scores the image against every existing value of every facet.
//   2. Values at or above the threshold become its tags.
//   3. A required open facet with nothing above the threshold (a breed nobody
//      has tagged yet) goes to the proposer, which names a value. Code checks
//      it against the rules, adds it to the vocabulary, and the judge scores it
//      like every other value.
//   4. The scores go to the index; the tags go onto the asset in Storyblok.
//
// Picking for one field:
//   1. The judge scores the field's text against the same facets.
//   2. Plain code ranks every indexed image by how well its scores overlap (rank.ts).
//   3. The judge looks at the top ten and picks.
import type { AppSession } from '@storyblok/app-extension-auth';
import { loadImage } from './images';
import type { Judge } from './judge';
import { rankImages, type RankedImage } from './rank';
import { setAssetTags } from './storyblok';
import { addValues, loadVocabulary, saveRecord, type IndexRecord } from './tagIndex';
import { applicableFacets, gaps, tagsFromScores, type Facet, type FacetScores, type TagSet, type Vocabulary } from './tagging';

export const TAG_THRESHOLD = 0.5;
export const INDEX_IMAGE_SIZE = 512;
export const PICK_IMAGE_SIZE = 768;

export type Propose = (input: {
	dataUrl: string;
	vocabulary: Vocabulary;
	current: TagSet;
	gaps: Facet[];
}) => Promise<
	| { tags: TagSet; newValues: { facet: string; value: string }[]; usage?: { inputTokens: number; outputTokens: number } }
	| undefined
>;

const merge = (a: FacetScores, b: FacetScores): FacetScores => {
	const merged = structuredClone(a);
	for (const [facet, values] of Object.entries(b)) merged[facet] = { ...merged[facet], ...values };
	return merged;
};

/** Only the facets that apply, given what the judge saw (no breed for a sofa). */
const applicableScores = (scores: FacetScores, vocabulary: Vocabulary): FacetScores =>
	Object.fromEntries(applicableFacets(vocabulary, scores, TAG_THRESHOLD).map((facet) => [facet.name, scores[facet.name] ?? {}]));

/** The tag names this tool manages, so an editor's own asset tags are never removed. */
export const managedNames = (vocabulary: Vocabulary) => new Set(vocabulary.facets.flatMap((facet) => facet.values));

export async function indexAsset({
	session,
	asset,
	judge,
	propose,
	signal,
}: {
	session: AppSession;
	asset: { id: number; filename: string };
	judge: Judge;
	propose?: Propose;
	signal?: AbortSignal;
}): Promise<IndexRecord> {
	let vocabulary = await loadVocabulary(session.spaceId);
	const image = { assetId: asset.id, dataUrl: await loadImage(asset.filename, INDEX_IMAGE_SIZE) };

	const first = await judge.scoreImage(image, vocabulary.facets, signal);
	let inputTokens = first.inputTokens;
	let scores = applicableScores(first.scores, vocabulary);
	let added: IndexRecord['added'] = [];
	let proposerUsage: IndexRecord['proposerUsage'];

	const missing = gaps(scores, vocabulary, TAG_THRESHOLD);
	if (missing.length && propose) {
		const proposal = await propose({ dataUrl: image.dataUrl, vocabulary, current: tagsFromScores(scores, vocabulary, TAG_THRESHOLD), gaps: missing });
		proposerUsage = proposal?.usage;
		if (proposal?.newValues.length) {
			vocabulary = await addValues(session.spaceId, proposal.newValues);
			added = proposal.newValues;
			// Score only the new values, so they carry numbers like every other value.
			const newFacets = vocabulary.facets
				.filter((facet) => added.some((item) => item.facet === facet.name))
				.map((facet) => ({ ...facet, values: added.filter((item) => item.facet === facet.name).map((item) => item.value) }));
			const second = await judge.scoreImage(image, newFacets, signal);
			inputTokens += second.inputTokens;
			scores = applicableScores(merge(scores, second.scores), vocabulary);
		}
	}

	const tags = tagsFromScores(scores, vocabulary, TAG_THRESHOLD);
	const record: IndexRecord = {
		assetId: asset.id,
		filename: asset.filename,
		scores,
		tags,
		model: judge.model,
		added,
		inputTokens,
		proposerUsage,
		indexedAt: new Date().toISOString(),
	};
	await saveRecord(session.spaceId, record);
	await setAssetTags(session, asset.id, Object.values(tags).flat(), managedNames(vocabulary));
	return record;
}

export async function pickByTags({
	spot,
	blockText,
	records,
	vocabulary,
	judge,
	shortlistSize = 10,
	signal,
}: {
	/** What the final pick reads: the block, its text, and the page around it (pipeline.describeSpot). */
	spot: string;
	/** The text the field is classified from: the block's own text. */
	blockText: string;
	records: IndexRecord[];
	vocabulary: Vocabulary;
	judge: Judge;
	shortlistSize?: number;
	signal?: AbortSignal;
}) {
	const classified = await judge.classifyText(blockText, vocabulary.facets, signal);
	const field = applicableScores(classified.scores, vocabulary);
	const shortlist: RankedImage[] = rankImages(
		field,
		records.map(({ assetId, filename, scores }) => ({ assetId, filename, scores })),
		vocabulary,
		{ limit: Math.min(shortlistSize, judge.maxImages ?? shortlistSize) },
	);
	if (shortlist.length === 0) throw new Error('No images are tagged yet. Reopen the panel to tag the library.');

	const images = await Promise.all(shortlist.map(async (item) => ({ assetId: item.assetId, dataUrl: await loadImage(item.filename, PICK_IMAGE_SIZE) })));
	const picked = await judge.pickBest(spot, images, signal);
	const byId = new Map(shortlist.map((item) => [item.assetId, item]));
	return {
		field,
		ranked: picked.ranked.map(({ assetId, probability }) => ({ ...byId.get(assetId)!, probability })),
		confidence: picked.confidence,
		inputTokens: classified.inputTokens + picked.inputTokens,
	};
}
