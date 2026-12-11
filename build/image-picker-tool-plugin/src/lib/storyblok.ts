// Management API calls, made with the OAuth token Storyblok issued when the
// tool was installed. No personal access token is involved.
import type { AppSession } from '@storyblok/app-extension-auth';
import type { CatalogAsset } from './pipeline';

const MAPI_HOSTS: Record<string, string> = {
	eu: 'mapi.storyblok.com',
	us: 'api-us.storyblok.com',
	ca: 'api-ca.storyblok.com',
	ap: 'api-ap.storyblok.com',
	cn: 'app.storyblokchina.cn',
};

// Decision 1 reads PNG, JPEG, WebP, HEIC, HEIF, GIF, BMP, and TIFF. SVG isn't on the list.
const IMAGE_TYPES = /^image\/(png|jpe?g|webp|heic|heif|gif|bmp|tiff)$/;
const IMAGE_EXTENSIONS = /\.(png|jpe?g|webp|heic|heif|gif|bmp|tiff?)$/i;
const CACHE_MS = 5 * 60 * 1000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function mapi<T>(session: AppSession, path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
	const host = MAPI_HOSTS[session.region] ?? MAPI_HOSTS.eu;
	for (let attempt = 0; ; attempt++) {
		const response = await fetch(`https://${host}/v1/spaces/${session.spaceId}${path}`, {
			method: init.method ?? 'GET',
			headers: { authorization: `Bearer ${session.accessToken}`, 'content-type': 'application/json' },
			body: init.body === undefined ? undefined : JSON.stringify(init.body),
		});
		// The Management API rate-limits by plan. Back off and retry on 429.
		if (response.status === 429 && attempt < 5) {
			await sleep(1000 * (attempt + 1));
			continue;
		}
		const text = await response.text();
		if (!response.ok) throw new Error(`${init.method ?? 'GET'} ${path} answered ${response.status}: ${text.slice(0, 200)}`);
		return (text ? JSON.parse(text) : {}) as T;
	}
}

async function listAll<T>(session: AppSession, path: string, key: string): Promise<T[]> {
	const items: T[] = [];
	for (let page = 1; ; page++) {
		const separator = path.includes('?') ? '&' : '?';
		const result = await mapi<Record<string, T[]>>(session, `${path}${separator}per_page=100&page=${page}`);
		const pageItems = result[key] ?? [];
		items.push(...pageItems);
		if (pageItems.length < 100) return items;
	}
}

// A short cache per space, so picking images for three fields doesn't list the library three times.
const cache = new Map<string, { expires: number; value: Promise<unknown> }>();
function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
	const hit = cache.get(key);
	if (hit && hit.expires > Date.now()) return hit.value as Promise<T>;
	const value = load();
	cache.set(key, { expires: Date.now() + CACHE_MS, value });
	value.catch(() => cache.delete(key));
	return value;
}

type Asset = {
	id: number;
	filename: string;
	alt?: string | null;
	title?: string | null;
	short_filename?: string;
	content_type?: string;
	is_private?: boolean;
	deleted_at?: string | null;
};

/** Every public image in the space's asset library. */
export function listImages(session: AppSession): Promise<CatalogAsset[]> {
	return cached(`assets:${session.spaceId}`, async () => {
		const assets = await listAll<Asset>(session, '/assets', 'assets');
		return assets
			.filter((asset) => !asset.is_private && !asset.deleted_at)
			.filter((asset) => IMAGE_TYPES.test(asset.content_type ?? '') || IMAGE_EXTENSIONS.test(asset.filename ?? ''))
			.map((asset) => ({
				id: asset.id,
				filename: asset.filename,
				alt: (asset.alt || asset.title || asset.short_filename || '').trim(),
			}));
	});
}

export type SchemaField = { type: string; display_name?: string; filetypes?: string[] };
export type Component = { name: string; display_name?: string | null; schema: Record<string, SchemaField> };

export function listComponents(session: AppSession): Promise<Component[]> {
	return cached(`components:${session.spaceId}`, () => listAll<Component>(session, '/components', 'components'));
}

export type Story = { id: number; name: string; content: Record<string, unknown> };

export async function getStory(session: AppSession, storyId: number) {
	const { story } = await mapi<{ story: Story }>(session, `/stories/${storyId}`);
	return story;
}

/** Saves the story's content as a draft. Doesn't publish. */
export async function saveStoryContent(session: AppSession, storyId: number, content: Record<string, unknown>) {
	await mapi(session, `/stories/${storyId}`, { method: 'PUT', body: { story: { content } } });
}

/** One asset, for the webhook path: the payload carries only the asset's id. */
export async function getAsset(session: AppSession, assetId: number) {
	return mapi<Asset & { internal_tag_ids?: string[]; internal_tags_list?: { id: number; name: string }[] }>(session, `/assets/${assetId}`);
}

export const isImageAsset = (asset: Asset) =>
	!asset.is_private && !asset.deleted_at && (IMAGE_TYPES.test(asset.content_type ?? '') || IMAGE_EXTENSIONS.test(asset.filename ?? ''));

type InternalTag = { id: number; name: string; object_type: 'asset' | 'component' };

/**
 * Writes the index's tags onto the asset as Storyblok asset tags, creating any
 * tag that doesn't exist yet. Tags the index didn't write (an editor's own,
 * like "approved") are kept: only tags whose names are in `managed` are replaced.
 */
export async function setAssetTags(session: AppSession, assetId: number, names: string[], managed: Set<string>) {
	const { internal_tags: existing = [] } = await mapi<{ internal_tags: InternalTag[] }>(session, '/internal_tags?by_object_type=asset');
	const byName = new Map(existing.map((tag) => [tag.name.toLowerCase(), tag]));
	for (const name of names) {
		if (byName.has(name)) continue;
		try {
			const { internal_tag } = await mapi<{ internal_tag: InternalTag }>(session, '/internal_tags', {
				method: 'POST',
				body: { internal_tag: { name, object_type: 'asset' } },
			});
			byName.set(name, internal_tag);
		} catch (error) {
			// Another job created it in the meantime: look it up instead.
			const { internal_tags: found = [] } = await mapi<{ internal_tags: InternalTag[] }>(
				session,
				`/internal_tags?by_object_type=asset&search=${encodeURIComponent(name)}`,
			);
			const match = found.find((tag) => tag.name.toLowerCase() === name);
			if (!match) throw error;
			byName.set(name, match);
		}
	}
	const asset = await getAsset(session, assetId);
	const kept = (asset.internal_tags_list ?? []).filter((tag) => !managed.has(tag.name.toLowerCase())).map((tag) => tag.id);
	const ids = [...new Set([...kept, ...names.map((name) => byName.get(name)!.id)])];
	await mapi(session, `/assets/${assetId}`, { method: 'PUT', body: { asset: { internal_tag_ids: ids } } });
}
