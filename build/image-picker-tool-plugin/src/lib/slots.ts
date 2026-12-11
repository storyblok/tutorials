// Finds the image fields in a story and reads or writes them by block _uid.
import type { Component } from './storyblok';

export type Slot = {
	uid: string; // the block's _uid
	field: string; // the asset field's key
	blockName: string;
	fieldName: string;
	/** The block's own title, if it has one, so editors can tell same-type blocks apart. */
	label?: string;
	filled: boolean;
	/** The asset in the field now, if any. */
	assetId?: number;
};

type Block = Record<string, unknown> & { _uid?: string; component?: string };

/** An asset field takes images when it has no filetype limit or allows images. */
const takesImages = (field: { type: string; filetypes?: string[] }) =>
	field.type === 'asset' && (!field.filetypes?.length || field.filetypes.includes('images'));

const isFilled = (value: unknown) =>
	Boolean(value && typeof value === 'object' && typeof (value as { filename?: unknown }).filename === 'string' && (value as { filename: string }).filename);

/** The first heading (or, failing that, the first text) in a richtext document. */
const richtextTitle = (doc: unknown): string | undefined => {
	let firstText: string | undefined;
	const walk = (node: unknown): string | undefined => {
		if (!node || typeof node !== 'object') return undefined;
		const record = node as { type?: string; text?: string; content?: unknown[] };
		if (record.type === 'heading') {
			const text = (record.content ?? []).map((child) => (child as { text?: string }).text ?? '').join('').trim();
			if (text) return text;
		}
		if (record.type === 'text' && record.text?.trim() && !firstText) firstText = record.text.trim();
		for (const child of record.content ?? []) {
			const found = walk(child);
			if (found) return found;
		}
		return undefined;
	};
	return walk(doc) ?? firstText;
};

const short = (text: string) => (text.length > 60 ? `${text.slice(0, 57)}…` : text);

/**
 * A human name for a block, so editors can tell same-type blocks apart:
 * "Maya R., Beagle owner" for a person, else the first title-like text field,
 * else the first heading in a richtext field.
 */
export const blockLabel = (block: Block): string | undefined => {
	const text = (key: string) => (typeof block[key] === 'string' && (block[key] as string).trim()) || undefined;
	const name = text('name') ?? text('author');
	if (name) return short([name, text('title') ?? text('role')].filter(Boolean).join(', '));
	for (const key of ['title', 'headline', 'heading', 'label']) {
		if (text(key)) return short(text(key)!);
	}
	for (const value of Object.values(block)) {
		if (value && typeof value === 'object' && (value as { type?: string }).type === 'doc') {
			const title = richtextTitle(value);
			if (title) return short(title);
		}
	}
	return undefined;
};

/** Every block in the content, depth first, including nested bloks and blocks inside richtext. */
export function* blocks(node: unknown): Generator<Block> {
	for (const { block } of blocksWithParents(node)) yield block;
}

/** Every block with the blocks that contain it, outermost first. */
function* blocksWithParents(node: unknown, parents: Block[] = []): Generator<{ block: Block; parents: Block[] }> {
	if (Array.isArray(node)) {
		for (const item of node) yield* blocksWithParents(item, parents);
	} else if (node && typeof node === 'object') {
		const record = node as Block;
		const isBlock = typeof record.component === 'string' && typeof record._uid === 'string';
		if (isBlock) yield { block: record, parents };
		const inner = isBlock ? [...parents, record] : parents;
		for (const value of Object.values(record)) yield* blocksWithParents(value, inner);
	}
}

/** Every image field in the story, in document order, filled or not. */
export function findSlots(content: unknown, components: Component[]): Slot[] {
	const byName = new Map(components.map((component) => [component.name, component]));
	const slots: Slot[] = [];
	for (const { block, parents } of blocksWithParents(content)) {
		const component = byName.get(block.component!);
		if (!component) continue;
		for (const [field, schema] of Object.entries(component.schema ?? {})) {
			if (!takesImages(schema)) continue;
			// The page itself has no useful label; its sections and the block do.
			const trail = [...parents.slice(1), block].map(blockLabel).filter(Boolean);
			slots.push({
				uid: block._uid!,
				field,
				blockName: component.display_name || component.name,
				fieldName: schema.display_name || field,
				label: trail.length ? trail.join(' › ') : undefined,
				filled: isFilled(block[field]),
				assetId: isFilled(block[field]) ? ((block[field] as { id?: number }).id ?? undefined) : undefined,
			});
		}
	}
	return slots;
}

export function findBlock(content: unknown, uid: string): Block | undefined {
	for (const block of blocks(content)) if (block._uid === uid) return block;
	return undefined;
}

/** Content with one block's field replaced. Returns undefined when the block isn't there. */
export function withField(content: Record<string, unknown>, uid: string, field: string, value: unknown) {
	const copy = structuredClone(content);
	const block = findBlock(copy, uid);
	if (!block) return undefined;
	block[field] = value;
	return copy;
}

/** Content without the editor-only `_editable` markup, ready to save through the Management API. */
export function withoutEditorKeys(content: Record<string, unknown>): Record<string, unknown> {
	return JSON.parse(JSON.stringify(content, (key, value) => (key === '_editable' ? undefined : value)));
}
