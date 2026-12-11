// The tagging rules, enforced in code. A model proposes tags; these functions
// decide whether the proposal is valid. A rejected proposal comes back with the
// reasons, so the model can fix it and try again.
//
// Rules:
//   1. Every tag belongs to a facet (subject, color, ...), and every value to exactly one facet.
//   2. One idea per tag: "orange cat" is rejected with "split into orange + cat".
//   3. Lowercase, singular, US English, letters/spaces/hyphens only, at most three words.
//   4. Closed facets accept only their listed values. Synonyms are mapped first (ginger -> orange).
//   5. Open facets accept a new value only if it passes 1-3 and isn't a near-duplicate of an existing one.
//   6. Each facet has a min and max number of tags, and some only apply when another facet matches
//      (breed only for cats and dogs).
import defaults from '../tagging/schema.json';

export type Facet = {
	name: string;
	description: string;
	min: number;
	max: number;
	open: boolean;
	weight: number;
	when?: { facet: string; in: string[] };
	values: string[];
};

export type Vocabulary = { version: number; facets: Facet[]; synonyms: Record<string, string> };

/** facet -> values, for example { subject: ['cat'], color: ['orange'], pattern: ['tabby'] }. */
export type TagSet = Record<string, string[]>;

/** facet -> value -> 0..1, what a model answered for one image or one piece of text. */
export type FacetScores = Record<string, Record<string, number>>;

export const defaultVocabulary = (): Vocabulary => structuredClone(defaults) as Vocabulary;

const FORMAT = /^[a-z][a-z-]*( [a-z][a-z-]*){0,2}$/;

/** Lowercase, trimmed, single-spaced, US spelling via the synonym map. */
export function normalize(value: string, vocabulary: Vocabulary): string {
	const cleaned = value.toLowerCase().trim().replace(/[_\s]+/g, ' ');
	return vocabulary.synonyms[cleaned] ?? cleaned;
}

/** Which facet a value already belongs to, if any. */
export function facetOf(value: string, vocabulary: Vocabulary): string | undefined {
	return vocabulary.facets.find((facet) => facet.values.includes(value))?.name;
}

/** A plural of an existing value ("cats" for "cat", "breeds" for "breed"). */
function singularOf(value: string, vocabulary: Vocabulary): string | undefined {
	for (const candidate of [value.replace(/ies$/, 'y'), value.replace(/es$/, ''), value.replace(/s$/, '')]) {
		if (candidate !== value && facetOf(candidate, vocabulary)) return candidate;
	}
}

/**
 * Splits a compound value into known values from other facets: "orange cat" -> ["orange", "cat"].
 * Returns nothing when the value is a single idea. "golden retriever" stays one idea, because
 * "retriever" alone isn't a known value.
 */
export function splitCompound(value: string, facetName: string, vocabulary: Vocabulary): string[] | undefined {
	const words = value.split(' ');
	if (words.length < 2) return;
	for (let cut = 1; cut < words.length; cut += 1) {
		const left = words.slice(0, cut).join(' ');
		const right = words.slice(cut).join(' ');
		const leftFacet = facetOf(normalize(left, vocabulary), vocabulary);
		const rightFacet = facetOf(normalize(right, vocabulary), vocabulary);
		if (leftFacet && rightFacet && (leftFacet !== facetName || rightFacet !== facetName)) {
			return [normalize(left, vocabulary), normalize(right, vocabulary)];
		}
	}
}

export type Validation = {
	ok: boolean;
	/** The proposal after normalizing (synonyms mapped, duplicates removed). */
	tags: TagSet;
	/** Values that would be added to open facets. */
	newValues: { facet: string; value: string }[];
	/** Why the proposal was rejected, one line per problem, written for the model to act on. */
	errors: string[];
};

/** Checks a proposed set of tags for one image against every rule. */
export function validateTags(proposal: TagSet, vocabulary: Vocabulary): Validation {
	const errors: string[] = [];
	const tags: TagSet = {};
	const newValues: Validation['newValues'] = [];
	const known = new Set(vocabulary.facets.map((facet) => facet.name));

	for (const name of Object.keys(proposal)) {
		if (!known.has(name)) errors.push(`"${name}" is not a facet. Use only: ${[...known].join(', ')}.`);
	}

	for (const facet of vocabulary.facets) {
		const values = [...new Set((proposal[facet.name] ?? []).map((value) => normalize(value, vocabulary)))];
		tags[facet.name] = values;

		for (const value of values) {
			const owner = facetOf(value, vocabulary);
			if (owner === facet.name) continue;
			if (owner) {
				errors.push(`"${value}" is a ${owner}, not a ${facet.name}. Move it to ${owner}.`);
				continue;
			}
			const parts = splitCompound(value, facet.name, vocabulary);
			if (parts) {
				errors.push(`"${value}" combines two ideas. Split it into ${parts.join(' + ')}, each in its own facet.`);
				continue;
			}
			const singular = singularOf(value, vocabulary);
			if (singular) {
				errors.push(`"${value}" is a plural. Use "${singular}".`);
				continue;
			}
			if (!FORMAT.test(value)) {
				errors.push(`"${value}" breaks the format: lowercase letters, spaces, or hyphens, at most three words.`);
				continue;
			}
			if (!facet.open) {
				errors.push(`"${value}" is not an allowed ${facet.name}. Choose from: ${facet.values.join(', ')}.`);
				continue;
			}
			newValues.push({ facet: facet.name, value });
		}
	}

	for (const facet of vocabulary.facets) {
		const count = tags[facet.name].length;
		const applies = !facet.when || tags[facet.when.facet]?.some((value) => facet.when!.in.includes(value));
		if (!applies) {
			if (count > 0) errors.push(`${facet.name} only applies when ${facet.when!.facet} is ${facet.when!.in.join(' or ')}. Remove it.`);
			continue;
		}
		if (count < facet.min) errors.push(`${facet.name} needs at least ${facet.min} value${facet.min === 1 ? '' : 's'}.`);
		if (count > facet.max) errors.push(`${facet.name} takes at most ${facet.max} value${facet.max === 1 ? '' : 's'}, not ${count}.`);
	}

	return { ok: errors.length === 0, tags, newValues, errors };
}

/** Adds accepted new values to their open facets. Returns a new vocabulary. */
export function withNewValues(vocabulary: Vocabulary, additions: { facet: string; value: string }[]): Vocabulary {
	const next = structuredClone(vocabulary);
	for (const { facet, value } of additions) {
		const target = next.facets.find((item) => item.name === facet);
		if (target?.open && !facetOf(value, next)) target.values.push(value);
	}
	return next;
}

/** Facets that apply given what's already known (breed only once the subject is a cat or dog). */
export function applicableFacets(vocabulary: Vocabulary, scores: FacetScores = {}, threshold = 0.5): Facet[] {
	return vocabulary.facets.filter((facet) => {
		if (!facet.when) return true;
		const subject = scores[facet.when.facet] ?? {};
		return facet.when.in.some((value) => (subject[value] ?? 0) >= threshold);
	});
}

/** The tags to write to Storyblok: every value at or above the threshold, capped by each facet's max. */
export function tagsFromScores(scores: FacetScores, vocabulary: Vocabulary, threshold = 0.5): TagSet {
	const tags: TagSet = {};
	for (const facet of applicableFacets(vocabulary, scores, threshold)) {
		tags[facet.name] = Object.entries(scores[facet.name] ?? {})
			.filter(([, score]) => score >= threshold)
			.sort((a, b) => b[1] - a[1])
			.slice(0, facet.max)
			.map(([value]) => value);
	}
	return tags;
}

/** Facets that need a new value: required, open, and nothing existing scored high enough. */
export function gaps(scores: FacetScores, vocabulary: Vocabulary, threshold = 0.5): Facet[] {
	return applicableFacets(vocabulary, scores, threshold).filter(
		(facet) => facet.open && facet.min > 0 && !Object.values(scores[facet.name] ?? {}).some((score) => score >= threshold),
	);
}
