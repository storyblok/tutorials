// The empty slot. Everything else in the tool is wired up; these three moves
// are the only places a decision model is needed. Act 2 picks a character
// (Decision 1 or Jev) and fills the slot by registering a judge for its model id.
import type { Facet, FacetScores } from './tagging';

export type JudgeImage = { assetId: number; dataUrl: string };

export type Judge = {
	/** The AI Gateway model id, for example google/gemini-decision-1. */
	model: string;
	/** The most images the model accepts in one request, when it caps them (Decider: 8). */
	maxImages?: number;
	/** Scores one image against every facet value: 0 (not shown) to 1 (clearly shown). */
	scoreImage(image: JudgeImage, facets: Facet[], signal?: AbortSignal): Promise<{ scores: FacetScores; inputTokens: number }>;
	/** Scores a field's text against the same facets, so text and images can be compared. */
	classifyText(text: string, facets: Facet[], signal?: AbortSignal): Promise<{ scores: FacetScores; inputTokens: number }>;
	/** Looks at the shortlist and ranks it for the spot, best first, with each image's probability. */
	pickBest(
		spot: string,
		shortlist: JudgeImage[],
		signal?: AbortSignal,
	): Promise<{ ranked: { assetId: number; probability: number }[]; confidence: number | null; inputTokens: number }>;
};

export class NoCharacterChosen extends Error {
	constructor(model: string | undefined) {
		super(
			model
				? `No judge is registered for ${model}. Register one in src/lib/judge.ts.`
				: 'Choose your character: set JUDGE_MODEL to google/gemini-decision-1 or typesafe-ai/jev-1.14.0.',
		);
		this.name = 'NoCharacterChosen';
	}
}

const judges = new Map<string, (model: string) => Judge>();

/** Act 2 calls this once per character. */
export function registerJudge(models: string[], create: (model: string) => Judge) {
	for (const model of models) judges.set(model, create);
}

/** The judge for JUDGE_MODEL. Throws NoCharacterChosen until one is set and registered. */
export function getJudge(model = process.env.JUDGE_MODEL): Judge {
	const create = model ? judges.get(model) : undefined;
	if (!model || !create) throw new NoCharacterChosen(model);
	return create(model);
}
