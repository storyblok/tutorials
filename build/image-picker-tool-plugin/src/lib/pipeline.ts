// Finds the best image for one image field in two rounds, the way search works:
//   1. Screen: every image in the library, small and low detail, in batches.
//      One score question per image ("how well does Image 7 fit this spot?").
//   2. Pick: the top few, larger and high detail, in one request with one
//      choice question over their labels (A, B, C...).
// Decision 1's choice options are text only, so each image is preceded in the
// input by a text part naming its label, and the questions refer to the labels.
import { image, text, type Decide, type InputPart } from './decision';

export type CatalogAsset = { id: number; filename: string; alt: string };
export type LoadImage = (filename: string, size: number) => Promise<string>;
export type Scored = { asset: CatalogAsset; score: number };
export type Ranked = Scored & { label: string; probability: number };

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

// The scale rewards showing the specific subject the block's text names, not just
// the page's topic: on a cat article every cat photo is "on topic", so a topic
// scale scores them all about the same and the shortlist becomes a coin flip.
const FIT_LEVELS = [
	{ label: '1', description: 'Unrelated to the page.' },
	{ label: '2', description: 'Loosely related to the page, but would confuse a reader here.' },
	{ label: '3', description: 'On the page topic, but shows a different subject than the one this block describes.' },
	{ label: '4', description: 'Shows the kind of subject this block describes, but a detail is off (color, breed, pose, setting).' },
	{ label: '5', description: 'Shows the specific subject this block describes: the same animal, breed, color, object, or scene.' },
];

// Keys that hold Storyblok structure, links, or asset data, never page text.
const SKIP_KEYS = new Set(['_uid', '_editable', 'component', 'fieldtype', 'linktype', 'id', 'uuid', 'filename', 'url', 'cached_url', 'focus', 'type']);
const NOT_PROSE = /^(https?:\/\/|#|[0-9a-f-]{36}$|\d+$)/i;

/** The readable text of a story or block: string fields and richtext, skipping structure, links, and assets. */
export function readableText(value: unknown, maxLength = 6000): string {
	const parts: string[] = [];
	const walk = (node: unknown, key: string) => {
		if (typeof node === 'string') {
			const trimmed = node.trim();
			if (trimmed && !SKIP_KEYS.has(key) && !NOT_PROSE.test(trimmed)) parts.push(trimmed);
		} else if (Array.isArray(node)) {
			node.forEach((item) => walk(item, key));
		} else if (node && typeof node === 'object') {
			const record = node as Record<string, unknown>;
			if (record.fieldtype === 'asset' || record.fieldtype === 'multilink') return;
			for (const [childKey, child] of Object.entries(record)) walk(child, childKey);
		}
	};
	walk(value, '');
	return parts.join('\n').slice(0, maxLength);
}

/**
 * What the model reads: the block the image goes into first, since its text names
 * what the image should show, then a shorter slice of the page as background.
 */
export function describeSpot({ storyName, storyContent, block, blockName, fieldName }: {
	storyName: string;
	storyContent: unknown;
	block: unknown;
	blockName: string;
	fieldName: string;
}) {
	const local = readableText(block, 1500);
	const page = readableText(storyContent, 1500);
	return [
		`The image goes in the "${fieldName}" field of a "${blockName}" block.`,
		local
			? `What this image should show, from that block's text:\n${local}`
			: "That block has no text of its own, so the image should fit the page as a whole.",
		`Background, the rest of the page (context only, not what the image should show):\nPage title: ${storyName}${page ? `\n${page}` : ''}`,
	].join('\n\n');
}

function labeledImages(images: string[], labels: string[], detail: 'low' | 'high'): InputPart[] {
	return images.flatMap((dataUrl, index) => [text(`Image ${labels[index]}:`), image(dataUrl, detail)]);
}

/** Runs `worker` over `items` with at most `limit` in flight. */
async function inParallel<T>(items: T[], limit: number, worker: (item: T) => Promise<void>) {
	const queue = [...items];
	await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, async () => {
		while (queue.length) await worker(queue.shift()!);
	}));
}

/** Round 1. Scores every candidate from 1 to 5. Images that fail to load are skipped and reported. */
export async function screen({ spot, candidates, loadImage, decide, batchSize = 8, concurrency = 4, signal }: {
	spot: string;
	candidates: CatalogAsset[];
	loadImage: LoadImage;
	decide: Decide;
	batchSize?: number;
	concurrency?: number;
	signal?: AbortSignal;
}) {
	const scored: Scored[] = [];
	const skipped: { asset: CatalogAsset; reason: string }[] = [];
	let inputTokens = 0;
	const batches: CatalogAsset[][] = [];
	for (let start = 0; start < candidates.length; start += batchSize) batches.push(candidates.slice(start, start + batchSize));

	await inParallel(batches, concurrency, async (batch) => {
		signal?.throwIfAborted();
		const loaded = (
			await Promise.all(
				batch.map(async (asset) => {
					try {
						return { asset, dataUrl: await loadImage(asset.filename, 256) };
					} catch (error) {
						skipped.push({ asset, reason: (error as Error).message });
						return null;
					}
				}),
			)
		).filter((item): item is { asset: CatalogAsset; dataUrl: string } => item !== null);
		if (loaded.length === 0) return;

		const labels = loaded.map((_, index) => String(index + 1));
		const result = await decide({
			input: [
				text(`${spot}\n\nThe candidate images follow, each after its label.`),
				...labeledImages(loaded.map((item) => item.dataUrl), labels, 'low'),
			],
			questions: labels.map((label) => ({
				type: 'score' as const,
				name: `image_${label}`,
				instructions: `How well does Image ${label} show what this block describes?`,
				levels: FIT_LEVELS,
			})),
			signal,
		});
		inputTokens += result.inputTokens;
		loaded.forEach(({ asset }, index) => scored.push({ asset, score: result.answers[index].score ?? 0 }));
	});

	scored.sort((a, b) => b.score - a.score);
	return { scored, skipped, inputTokens };
}

/** Round 2. Shows the shortlist larger and asks which one fits best. Returns it ranked by probability. */
export async function pick({ spot, shortlist, loadImage, decide, signal }: {
	spot: string;
	shortlist: Scored[];
	loadImage: LoadImage;
	decide: Decide;
	signal?: AbortSignal;
}) {
	const labels = [...LETTERS.slice(0, shortlist.length)];
	const images = await Promise.all(shortlist.map(({ asset }) => loadImage(asset.filename, 768)));
	const { answers, inputTokens } = await decide({
		input: [text(`${spot}\n\nThe candidate images follow, each after its label.`), ...labeledImages(images, labels, 'high')],
		questions: [
			{
				type: 'choice',
				name: 'best',
				instructions:
					'Which labeled image best shows what this block describes? Prefer the image that matches the specific subject named in the block\'s text (the same animal, breed, color, object, or scene) over one that only matches the page topic or shares a word with it.',
				choices: labels.map((label) => ({ value: label, description: `Image ${label}` })),
			},
		],
		signal,
	});
	const probabilities = new Map((answers[0].probabilities ?? []).map((entry) => [entry.value, entry.probability]));
	const ranked: Ranked[] = shortlist
		.map((item, index) => ({ ...item, label: labels[index], probability: probabilities.get(labels[index]) ?? 0 }))
		.sort((a, b) => b.probability - a.probability);
	return { ranked, choice: answers[0].choice, confidence: answers[0].confidence ?? null, inputTokens };
}

/** Both rounds for one spot. */
export async function findImage({ spot, catalog, loadImage, decide, shortlistSize = 10, batchSize = 8, maxImages = 1000, signal }: {
	spot: string;
	catalog: CatalogAsset[];
	loadImage: LoadImage;
	decide: Decide;
	shortlistSize?: number;
	batchSize?: number;
	maxImages?: number;
	signal?: AbortSignal;
}) {
	const candidates = catalog.slice(0, maxImages);
	const screened = await screen({ spot, candidates, loadImage, decide, batchSize, signal });
	if (screened.scored.length === 0) throw new Error('None of the library images could be loaded.');
	const picked = await pick({ spot, shortlist: screened.scored.slice(0, shortlistSize), loadImage, decide, signal });
	return {
		...picked,
		screened: candidates.length,
		skipped: screened.skipped.length,
		truncated: catalog.length > candidates.length,
		inputTokens: screened.inputTokens + picked.inputTokens,
	};
}
