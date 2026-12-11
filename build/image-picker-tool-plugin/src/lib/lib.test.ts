import { describe, expect, it, vi } from 'vitest';
import { findSlots, withField, withoutEditorKeys } from './slots';
import { describeSpot, findImage, pick, readableText, screen, type CatalogAsset } from './pipeline';
import type { Component } from './storyblok';

const components: Component[] = [
	{ name: 'page', schema: { body: { type: 'bloks' } } },
	{
		name: 'hero',
		display_name: 'Hero',
		schema: {
			headline: { type: 'text' },
			image: { type: 'asset', display_name: 'Background', filetypes: ['images'] },
			video: { type: 'asset', filetypes: ['videos'] },
		},
	},
	{ name: 'card', schema: { photo: { type: 'asset' }, title: { type: 'text' } } },
];

const content = {
	_uid: 'root',
	component: 'page',
	body: [
		{ _uid: 'h1', component: 'hero', headline: 'Ride the Alps', image: { fieldtype: 'asset', filename: '' } },
		{ _uid: 'c1', component: 'card', title: 'Gear list', photo: { fieldtype: 'asset', filename: 'https://a.storyblok.com/f/1/x.jpg' } },
	],
};

describe('findSlots', () => {
	it('finds image fields, skips non-image asset fields, and marks filled ones', () => {
		expect(findSlots(content, components)).toEqual([
			{ uid: 'h1', field: 'image', blockName: 'Hero', fieldName: 'Background', label: 'Ride the Alps', filled: false },
			{ uid: 'c1', field: 'photo', blockName: 'card', fieldName: 'photo', label: 'Gear list', filled: true },
		]);
	});

	it('labels slots with the section and block they sit in', () => {
		const story = {
			_uid: 'root',
			component: 'page',
			body: [
				{
					_uid: 'h',
					component: 'hero',
					description: { type: 'doc', content: [{ type: 'heading', content: [{ type: 'text', text: 'Choosing your first dog' }] }] },
				},
				{ _uid: 's', component: 'cards', title: 'Five breeds to know', cards: [{ _uid: 'c', component: 'card', title: 'Border Collie' }] },
				{ _uid: 't', component: 'testimonial', name: 'Maya R.', title: 'Beagle owner' },
			],
		};
		const labelled = [
			...components,
			{ name: 'cards', schema: {} },
			{ name: 'testimonial', schema: { image: { type: 'asset' } } },
		];
		expect(findSlots(story, labelled).map((slot) => slot.label)).toEqual([
			'Choosing your first dog',
			'Five breeds to know › Border Collie',
			'Maya R., Beagle owner',
		]);
	});
});

describe('withField', () => {
	it('replaces one field by block uid without touching the original', () => {
		const updated = withField(content, 'h1', 'image', { filename: 'new.jpg' });
		expect((updated!.body as { image: unknown }[])[0].image).toEqual({ filename: 'new.jpg' });
		expect(content.body[0].image?.filename).toBe('');
		expect(withField(content, 'missing', 'image', {})).toBeUndefined();
	});
});

describe('withoutEditorKeys', () => {
	it('drops the editor markup and keeps everything else', () => {
		const editor = { component: 'page', _editable: 'x', body: [{ _uid: 'a', _editable: 'y', title: 'Hi', icon: { filename: '' } }] };
		expect(withoutEditorKeys(editor)).toEqual({ component: 'page', body: [{ _uid: 'a', title: 'Hi', icon: { filename: '' } }] });
	});
});

describe('readableText and describeSpot', () => {
	it('keeps prose, skips structure and assets, and names the spot', () => {
		expect(readableText(content)).toBe('Ride the Alps\nGear list');
		const spot = describeSpot({ storyName: 'Alps tour', storyContent: content, block: content.body[0], blockName: 'Hero', fieldName: 'Background' });
		expect(spot.startsWith('The image goes in the "Background" field of a "Hero" block.')).toBe(true);
		expect(spot).toContain("What this image should show, from that block's text:\nRide the Alps");
		expect(spot.indexOf('What this image should show')).toBeLessThan(spot.indexOf('Page title: Alps tour'));
	});
});

const asset = (id: number): CatalogAsset => ({ id, filename: `https://a.storyblok.com/f/1/${id}.jpg`, alt: `image ${id}` });
const loadImage = async (filename: string, size: number) => `data:image/jpeg;base64,${size}:${filename}`;

describe('screen', () => {
	it('labels images by position and maps scores back to the right asset across parallel batches', async () => {
		const decide = vi.fn(async ({ input, questions }) => {
			// Score each image by the asset id hidden in its data URL, so a mix-up would show.
			const images = input.filter((part: { type: string }) => part.type === 'input_image');
			return {
				answers: questions.map((_: unknown, index: number) => ({ score: Number(/\/(\d+)\.jpg/.exec(images[index].image_url)![1]) / 10 })),
				inputTokens: 10,
			};
		});
		const { scored, inputTokens } = await screen({ spot: 's', candidates: [1, 2, 3, 4, 5].map(asset), loadImage, decide, batchSize: 2, concurrency: 3 });
		expect(decide).toHaveBeenCalledTimes(3);
		expect(scored.map((item) => item.asset.id)).toEqual([5, 4, 3, 2, 1]);
		expect(scored[0].score).toBe(0.5);
		expect(inputTokens).toBe(30);
		const first = decide.mock.calls[0][0];
		expect(first.input[1]).toEqual({ type: 'input_text', text: 'Image 1:' });
		expect(first.questions[0].instructions).toBe('How well does Image 1 show what this block describes?');
	});
});

describe('pick', () => {
	it('ranks the shortlist by the choice probabilities', async () => {
		const decide = async () => ({
			answers: [{ choice: 'B', confidence: 0.7, probabilities: [{ value: 'A', probability: 0.3 }, { value: 'B', probability: 0.7 }] }],
			inputTokens: 5,
		});
		const { ranked, confidence } = await pick({ spot: 's', shortlist: [asset(1), asset(2)].map((a) => ({ asset: a, score: 4 })), loadImage, decide });
		expect(ranked.map((item) => [item.label, item.asset.id])).toEqual([['B', 2], ['A', 1]]);
		expect(confidence).toBe(0.7);
	});
});

describe('findImage', () => {
	it('fails clearly when no image loads', async () => {
		const failing = async () => {
			throw new Error('HTTP 404');
		};
		await expect(findImage({ spot: 's', catalog: [asset(1)], loadImage: failing, decide: vi.fn() })).rejects.toThrow('could be loaded');
	});
});
