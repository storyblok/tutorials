import { describe, expect, it } from 'vitest';
import { defaultVocabulary, gaps, splitCompound, tagsFromScores, validateTags, withNewValues } from './tagging';
import { rankImages } from './rank';
import { proposerTools } from './proposer';
import { isSigned } from '../pages/api/webhooks/storyblok';
import { createHmac } from 'node:crypto';

const vocabulary = defaultVocabulary();

describe('validateTags', () => {
	it('accepts atomic tags, one idea per facet', () => {
		const result = validateTags({ subject: ['cat'], color: ['orange'], pattern: ['tabby'], setting: ['window'], pose: ['curled'], breed: ['mixed breed'] }, vocabulary);
		expect(result.errors).toEqual([]);
		expect(result.ok).toBe(true);
	});

	it('rejects "orange cat" and says how to split it', () => {
		const result = validateTags({ subject: ['orange cat'], color: ['orange'], breed: ['mixed breed'] }, vocabulary);
		expect(result.ok).toBe(false);
		expect(result.errors.join('\n')).toContain('Split it into orange + cat');
	});

	it('keeps real breed names that contain a color word', () => {
		expect(splitCompound('golden retriever', 'breed', vocabulary)).toBeUndefined();
		expect(splitCompound('russian blue', 'breed', vocabulary)).toBeUndefined();
	});

	it('maps synonyms and US spelling before checking', () => {
		const result = validateTags({ subject: ['Kitten'], color: ['Grey', 'ginger'], breed: ['mixed breed'] }, vocabulary);
		expect(result.tags.subject).toEqual(['cat']);
		expect(result.tags.color).toEqual(['gray', 'orange']);
		expect(result.ok).toBe(true);
	});

	it('moves values to the facet they belong to, and rejects plurals and closed-facet inventions', () => {
		const result = validateTags({ subject: ['dog'], color: ['tabby', 'mauve'], breed: ['dachshunds'] }, vocabulary);
		const errors = result.errors.join('\n');
		expect(errors).toContain('"tabby" is a pattern, not a color');
		expect(errors).toContain('"mauve" is not an allowed color');
		expect(errors).toContain('"dachshunds" is a plural. Use "dachshund"');
	});

	it('enforces counts and conditions', () => {
		const errors = validateTags({ subject: ['plant', 'cat'], color: ['green'], breed: ['beagle'] }, vocabulary).errors.join('\n');
		expect(errors).toContain('subject takes at most 1 value');
		const sofa = validateTags({ subject: ['furniture'], color: ['gray'], breed: ['beagle'] }, vocabulary).errors.join('\n');
		expect(sofa).toContain('breed only applies when subject is cat or dog');
	});

	it('lets open facets grow, closed facets never', () => {
		const result = validateTags({ subject: ['dog'], color: ['white'], breed: ['samoyed'], setting: ['snowfield'] }, vocabulary);
		expect(result.ok).toBe(true);
		expect(result.newValues).toEqual([
			{ facet: 'breed', value: 'samoyed' },
			{ facet: 'setting', value: 'snowfield' },
		]);
		const next = withNewValues(vocabulary, [...result.newValues, { facet: 'color', value: 'mauve' }]);
		expect(next.facets.find((facet) => facet.name === 'breed')!.values).toContain('samoyed');
		expect(next.facets.find((facet) => facet.name === 'color')!.values).not.toContain('mauve');
	});
});

describe('scores to tags', () => {
	const scores = {
		subject: { cat: 0.95, dog: 0.02 },
		breed: { 'maine coon': 0.1, siamese: 0.05 },
		color: { orange: 0.9, white: 0.55, gray: 0.6, black: 0.1 },
		pattern: { tabby: 0.8 },
	};

	it('keeps values above the threshold, capped by each facet max', () => {
		const tags = tagsFromScores(scores, vocabulary);
		expect(tags.subject).toEqual(['cat']);
		expect(tags.color).toEqual(['orange', 'gray', 'white']);
		expect(tags.pattern).toEqual(['tabby']);
	});

	it('flags a required open facet with no good value as a gap for the proposer', () => {
		expect(gaps(scores, vocabulary).map((facet) => facet.name)).toEqual(['breed']);
	});
});

describe('rankImages', () => {
	const orangeWindow = { assetId: 36, filename: 'image36.webp', scores: { subject: { cat: 0.95 }, color: { orange: 0.9 }, pattern: { tabby: 0.8 }, setting: { window: 0.9 }, pose: { curled: 0.8 } } };
	const grayWindow = { assetId: 37, filename: 'image37.png', scores: { subject: { cat: 0.95 }, color: { gray: 0.9 }, pattern: { solid: 0.7 }, setting: { window: 0.9 }, pose: { curled: 0.9 } } };
	const sofa = { assetId: 48, filename: 'image48.jpg', scores: { subject: { furniture: 0.9 }, color: { gray: 0.7 }, setting: { sofa: 0.9 } } };

	it('puts the orange tabby above the gray cat in the same window', () => {
		const field = { subject: { cat: 0.9 }, color: { orange: 0.8, black: 0.4 }, pattern: { tabby: 0.7 }, setting: { window: 0.8, doorstep: 0.4 }, pose: { curled: 0.7 } };
		const ranked = rankImages(field, [grayWindow, sofa, orangeWindow], vocabulary);
		expect(ranked.map((image) => image.assetId)).toEqual([36, 37, 48]);
	});

	it("ignores facets the field doesn't mention", () => {
		const ranked = rankImages({ subject: { cat: 0.9 } }, [grayWindow, orangeWindow], vocabulary);
		expect(ranked[0].match).toBeCloseTo(ranked[1].match);
	});
});

describe('proposer tools', () => {
	it('rejects bad tags with the reasons and accepts valid ones', async () => {
		let accepted: unknown;
		const tools = proposerTools({ vocabulary, current: { subject: ['dog'] }, gaps: [], onAccepted: (result) => (accepted = result) });
		const submit = tools.find((tool) => tool.name === 'submit_tags')!;
		await expect(submit.execute({ tags: { subject: ['white dog'], color: ['white'] } })).rejects.toThrow(/Split it into white \+ dog/);
		await expect(submit.execute({ tags: { subject: ['dog'], color: ['white'], breed: ['samoyed'] } })).resolves.toContain('breed: samoyed');
		expect(accepted).toEqual({ tags: expect.objectContaining({ breed: ['samoyed'] }), newValues: [{ facet: 'breed', value: 'samoyed' }] });
	});
});

describe('webhook signature', () => {
	it('accepts only bodies signed with the secret', () => {
		const body = Buffer.from('{"action":"created","asset_id":1,"space_id":2}');
		const signature = createHmac('sha1', 'secret').update(body).digest('hex');
		expect(isSigned(body, signature, 'secret')).toBe(true);
		expect(isSigned(body, signature, 'other')).toBe(false);
		expect(isSigned(body, undefined, 'secret')).toBe(false);
	});
});

describe('facetQuestions', async () => {
	const { facetQuestions } = await import('./gatewayJudge');
	const facets = vocabulary.facets.filter((facet) => facet.name === 'subject' || facet.name === 'color');

	it('asks one choice for single-value facets and one score per value for the rest, and reads answers back', () => {
		const plans = facetQuestions(facets, 'image');
		expect(plans[0].question).toMatchObject({ type: 'choice', name: 'subject' });
		expect(plans.filter((plan) => plan.question.type === 'score')).toHaveLength(13);
		const scores = {};
		plans[0].read({ probabilities: [{ value: 'household_object', probability: 0.7 }, { value: 'none', probability: 0.3 }] }, scores);
		plans.find((plan) => plan.question.name === 'color__orange')!.read({ score: 3.7 }, scores);
		expect(scores).toEqual({ subject: { 'household object': 0.7 }, color: { orange: 0.9 } });
	});
});
