// A judge on AI Gateway's decisions endpoint. Decision models answer typed
// questions with probabilities, so each move becomes a list of questions:
//
//   - A facet that takes one value (subject, breed, pattern) is one choice
//     question over its values plus "none". Each value's probability is its score.
//   - A facet that takes several (color, setting, pose) is one score question
//     per value, on a 1-4 scale, mapped to 0..1.
//   - The final pick is one choice question over labeled images (A, B, C...),
//     because choice options are text: each image follows a text part naming its label.
import { decide, image, text, type Answer, type InputPart, type Question } from './decision';
import type { Judge, JudgeImage } from './judge';
import type { Facet, FacetScores } from './tagging';

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

const IMAGE_LEVELS = [
	{ label: '1', description: 'Not in the image.' },
	{ label: '2', description: 'Only a small part of the image, or in the background.' },
	{ label: '3', description: 'Clearly shown.' },
	{ label: '4', description: 'The main thing about the subject.' },
];

const TEXT_LEVELS = [
	{ label: '1', description: "The text doesn't call for this in the image." },
	{ label: '2', description: 'The text hints at it, or mentions it in passing.' },
	{ label: '3', description: 'The text names it as something the image should show.' },
	{ label: '4', description: 'The text names it as the main thing the image should show.' },
];

/** Question names and choice values: letters, digits, and underscores. */
const key = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, '_');

type Plan = { question: Question; read: (answer: Answer, scores: FacetScores) => void };

/** The questions for a set of facets, and how to read each answer back into facet scores. */
export function facetQuestions(facets: Facet[], target: 'image' | 'text'): Plan[] {
	const about = target === 'image' ? 'the image' : 'the image this text describes';
	const plans: Plan[] = [];
	for (const facet of facets) {
		if (facet.values.length === 0) continue;
		if (facet.max === 1) {
			const byKey = new Map(facet.values.map((value) => [key(value), value]));
			plans.push({
				question: {
					type: 'choice',
					name: key(facet.name),
					instructions: `${facet.description} Which one fits ${about}?`,
					choices: [
						...facet.values.map((value) => ({ value: key(value), description: value })),
						{ value: 'none', description: target === 'image' ? 'None of these, or it does not apply.' : 'The text does not say.' },
					],
				},
				read: (answer, scores) => {
					scores[facet.name] = {};
					for (const { value, probability } of answer.probabilities ?? []) {
						const original = byKey.get(value);
						if (original) scores[facet.name][original] = probability;
					}
				},
			});
		} else {
			for (const value of facet.values) {
				plans.push({
					question: {
						type: 'score',
						name: `${key(facet.name)}__${key(value)}`,
						instructions:
							target === 'image'
								? `${facet.description} How much does the image show this ${facet.name}: ${value}?`
								: `${facet.description} How strongly does the text call for this ${facet.name} in the image: ${value}?`,
						levels: target === 'image' ? IMAGE_LEVELS : TEXT_LEVELS,
					},
					read: (answer, scores) => {
						scores[facet.name] ??= {};
						scores[facet.name][value] = Math.max(0, Math.min(1, ((answer.score ?? 1) - 1) / 3));
					},
				});
			}
		}
	}
	return plans;
}

async function ask(model: string, input: InputPart[], plans: Plan[], signal?: AbortSignal) {
	const { answers, inputTokens } = await decide({ model, input, questions: plans.map((plan) => plan.question), signal });
	const scores: FacetScores = {};
	plans.forEach((plan, index) => plan.read(answers[index], scores));
	return { scores, inputTokens };
}

export function gatewayJudge(model: string): Judge {
	return {
		model,
		scoreImage: (target: JudgeImage, facets, signal) =>
			ask(model, [text('Tag this image from a CMS asset library.'), image(target.dataUrl, 'high')], facetQuestions(facets, 'image'), signal),

		classifyText: (blockText, facets, signal) =>
			ask(
				model,
				[text(`This text is from a web page. An image will go next to it.\n\n${blockText}`)],
				facetQuestions(facets, 'text'),
				signal,
			),

		async pickBest(spot, shortlist, signal) {
			const labels = [...LETTERS.slice(0, shortlist.length)];
			const { answers, inputTokens } = await decide({
				model,
				input: [
					text(`${spot}\n\nThe candidate images follow, each after its label.`),
					...shortlist.flatMap((item, index) => [text(`Image ${labels[index]}:`), image(item.dataUrl, 'high')]),
				],
				questions: [
					{
						type: 'choice',
						name: 'best',
						instructions:
							"Which labeled image best shows what this block describes? Prefer the image that matches the specific subject named in the block's text (the same animal, breed, color, object, or scene) over one that only matches the page topic.",
						choices: labels.map((label) => ({ value: label, description: `Image ${label}` })),
					},
				],
				signal,
			});
			const probabilities = new Map((answers[0].probabilities ?? []).map((entry) => [entry.value, entry.probability]));
			const ranked = shortlist
				.map((item, index) => ({ assetId: item.assetId, probability: probabilities.get(labels[index]) ?? 0 }))
				.sort((a, b) => b.probability - a.probability);
			return { ranked, confidence: answers[0].confidence ?? null, inputTokens };
		},
	};
}
