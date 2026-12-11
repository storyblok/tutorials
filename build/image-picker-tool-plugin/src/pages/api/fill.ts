import type { NextApiRequest, NextApiResponse } from 'next';
import { requireSession } from '@/utils/server';
import { getStory, saveStoryContent } from '@/lib/storyblok';
import { withField, withoutEditorKeys } from '@/lib/slots';
import { markApplied } from '@/lib/store';
import type { CatalogAsset } from '@/lib/pipeline';

type Fill = { uid: string; field: string; asset: CatalogAsset };

/**
 * Writes images into one or more fields and saves the story once, as a draft.
 * Body: { storyId, editorContent, fills: [{ uid, field, asset }] }.
 *
 * A tool plugin can't type into the editor's form, so it saves through the
 * Management API and the panel then reloads the Visual Editor. The images go
 * into the editor's current content, not the last saved version, so any
 * unsaved edits are saved with them instead of being lost on the reload.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
	const session = await requireSession(req, res);
	if (!session) return;
	try {
		const { storyId, editorContent, fills } = req.body as {
			storyId: number;
			editorContent: Record<string, unknown>;
			fills: Fill[];
		};
		if (!Array.isArray(fills) || fills.length === 0) return res.status(400).json({ error: 'Nothing to apply.' });
		if (fills.some((fill) => !fill.asset?.id || !fill.asset?.filename)) {
			return res.status(400).json({ error: 'Missing the image to apply.' });
		}
		if (!editorContent || typeof editorContent.component !== 'string') {
			return res.status(400).json({ error: 'Missing the story content from the editor.' });
		}

		// Confirms the story exists in this space before writing to it.
		const saved = await getStory(session, Number(storyId));

		let content: Record<string, unknown> | undefined = withoutEditorKeys(editorContent);
		for (const { uid, field, asset } of fills) {
			content = withField(content, uid, field, {
				fieldtype: 'asset',
				id: asset.id,
				filename: asset.filename,
				alt: asset.alt ?? '',
				name: '',
				title: '',
				copyright: '',
				focus: '',
			});
			if (!content) return res.status(404).json({ error: 'One of those blocks is no longer in the story.' });
		}

		await saveStoryContent(session, saved.id, content);
		await markApplied(
			session.spaceId,
			saved.id,
			fills.map(({ uid, field, asset }) => ({ uid, field, assetId: asset.id })),
		);
		return res.status(200).json({ ok: true, applied: fills.length });
	} catch (error) {
		return res.status(500).json({ error: (error as Error).message });
	}
}
