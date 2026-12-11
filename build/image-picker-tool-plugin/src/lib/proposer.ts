// The agent that names new tags. Decision models can only score values they're
// given, so when no existing value fits (a breed the vocabulary has never seen),
// a writing model proposes one. It works like the fx article's related-talks
// agent: the model looks things up and proposes, and code decides what's valid.
//
// The tools are defined here in libfx's shape. Act 2 runs them with
// createFxEngine and Claude Sonnet 5.5 through AI Gateway.
import { validateTags, type Facet, type TagSet, type Vocabulary } from './tagging';

export type ProposerTool = {
	name: string;
	description: string;
	inputSchema: Record<string, unknown>;
	idempotent: boolean;
	execute(input: Record<string, unknown>): Promise<unknown>;
};

export const PROPOSER_INSTRUCTIONS = `You tag images in a CMS asset library. The user message shows one image and names the facets that need a value.

Call list_tags first to see the facets and the values that already exist. Reuse an existing value whenever one fits, even if you'd have worded it differently.

Every tag holds one idea and belongs to one facet: an orange tabby cat is subject "cat", color "orange", pattern "tabby", never "orange cat" or "orange tabby". Use lowercase, singular, US English.

Submit with submit_tags. If it rejects your tags, fix exactly what it names and submit again. After it accepts, reply with one short sentence and stop.`;

/**
 * The agent's tools for one image. `current` is what the decision model already
 * scored above the threshold; the agent completes it. `onAccepted` receives the
 * tags and the new values once submit_tags accepts them.
 */
export function proposerTools({
	vocabulary,
	current,
	gaps,
	onAccepted,
	maxNewValues = 2,
}: {
	vocabulary: Vocabulary;
	current: TagSet;
	gaps: Facet[];
	onAccepted: (result: { tags: TagSet; newValues: { facet: string; value: string }[] }) => void;
	maxNewValues?: number;
}): ProposerTool[] {
	return [
		{
			name: 'list_tags',
			description: 'Lists every facet, its rules, and the values that already exist. Also shows the tags this image already has.',
			inputSchema: { type: 'object', properties: {}, additionalProperties: false },
			idempotent: true,
			async execute() {
				return {
					facets: vocabulary.facets.map(({ name, description, min, max, open, when, values }) => ({ name, description, min, max, open, when, values })),
					thisImage: current,
					needsAValue: gaps.map((facet) => facet.name),
				};
			},
		},
		{
			name: 'submit_tags',
			description: 'Submits the complete tags for this image, as facet name to a list of values. Checked against the rules before it is accepted.',
			inputSchema: {
				type: 'object',
				properties: { tags: { type: 'object', additionalProperties: { type: 'array', items: { type: 'string' } } } },
				required: ['tags'],
				additionalProperties: false,
			},
			idempotent: true,
			async execute(input) {
				const result = validateTags((input.tags ?? {}) as TagSet, vocabulary);
				const errors = [...result.errors];
				if (result.newValues.length > maxNewValues) {
					errors.push(`Add at most ${maxNewValues} new values per image. Reuse existing values for the rest.`);
				}
				// A thrown error reaches the model as a failed tool result, with the reasons.
				if (errors.length) throw new Error(`Rejected:\n- ${errors.join('\n- ')}`);
				onAccepted({ tags: result.tags, newValues: result.newValues });
				return `Accepted. New values: ${result.newValues.map((item) => `${item.facet}: ${item.value}`).join(', ') || 'none'}.`;
			},
		},
	];
}
