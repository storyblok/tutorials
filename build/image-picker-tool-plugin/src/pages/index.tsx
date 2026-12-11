import Head from 'next/head';
import { useEffect, useMemo, useRef, useState } from 'react';
import { APP_ORIGIN, useAppBridge, useAutoHeight, useToolContext } from '@/hooks';
import { post } from '@/utils/api';

type Slot = {
	uid: string;
	field: string;
	blockName: string;
	fieldName: string;
	label?: string;
	filled: boolean;
	assetId?: number;
};
type Asset = { id: number; filename: string; alt: string };
type Candidate = { asset: Asset; score: number; probability: number; thumbnail: string };
type Pick = {
	uid: string;
	model?: string;
	field: string;
	ranked: Candidate[];
	confidence: number | null;
	context: string;
	screened: number;
	skipped: number;
	truncated: boolean;
	inputTokens: number;
	seconds: number;
	pickedAt: string;
	appliedAssetId?: number;
};
type Progress = { done: number; total: number; failed: number };

/** Below this, the panel asks the editor to check the options before applying. */
const LOW_CONFIDENCE = 0.6;
/** Picks that run at once during "Populate all". */
const CONCURRENCY = 2;

const slotKey = (slot: { uid: string; field: string }) => `${slot.uid}:${slot.field}`;
const percent = (value: number | null | undefined) => `${Math.round((value ?? 0) * 100)}%`;
const fileName = (filename: string) => filename.split('/').pop();
/** The characters by AI Gateway model id: a display name and the input price per million tokens (output is free). */
const CHARACTERS: Record<string, { name: string; price: number }> = {
	'google/gemini-decision-1': { name: 'Decision 1', price: 0.1 },
	'typesafe-ai/jev-1.14.0': { name: 'Jev', price: 0.042 },
	'subquadratic/subq-snap-1.2': { name: 'SubQ Snap', price: 0.04 },
	'perplexity/pplx-decider-v1.3': { name: 'Decider', price: 0.02 },
	'liquid/d1.3-ultra': { name: 'd1.3-ultra', price: 0.042 },
};
const characterName = (model?: string | null) => (model && CHARACTERS[model]?.name) || 'The model';
/** Input price per million tokens on AI Gateway, for the cost estimates. */
const pricePerMillion = (model?: string | null) => (model && CHARACTERS[model]?.price) || 0;
/** AI Gateway prices per million tokens for the writing model: input, output. */
const PROPOSER_PRICES: Record<string, [number, number]> = { 'anthropic/claude-sonnet-5.5': [2, 10] };
const tokens = (count: number) => count.toLocaleString('en-US');
const dollars = (amount: number) => `$${amount.toFixed(4)}`;
const without = <T,>(record: Record<string, T>, key: string) => Object.fromEntries(Object.entries(record).filter(([name]) => name !== key));

/**
 * Reloads the Visual Editor on this story, so the editor shows what the tool
 * saved through the Management API. Storyblok offers tool plugins no way to
 * write into the open editor, and a stale editor would drop the images on its
 * next save.
 */
const reloadEditor = (spaceId: number | string, storyId: number) => {
	const url = `${APP_ORIGIN}/?refresh=${Date.now()}#/me/spaces/${spaceId}/stories/0/0/${storyId}`;
	try {
		window.top?.location.replace(url);
	} catch {
		// Blocked: the panel offers a button instead.
	}
};

export default function Home() {
	const { completed } = useAppBridge({ type: 'tool-plugin', oauth: true });
	const { context, latest } = useToolContext();
	useAutoHeight();

	const story = context?.story;
	const library = useLibraryIndex(completed);
	const [slots, setSlots] = useState<Slot[] | undefined>();
	const [loadError, setLoadError] = useState<string>();
	const [spaceId, setSpaceId] = useState<number | string>();
	const [picks, setPicks] = useState<Record<string, Pick>>({});
	const [selected, setSelected] = useState<Record<string, number>>({});
	const [picking, setPicking] = useState<Record<string, boolean>>({});
	const [errors, setErrors] = useState<Record<string, string>>({});
	const [applying, setApplying] = useState(false);
	const [applyError, setApplyError] = useState<string>();
	const [reloading, setReloading] = useState(false);
	const [progress, setProgress] = useState<Progress>();
	const [showFilled, setShowFilled] = useState(false);

	// Re-read the image fields whenever the editor's content changes.
	const contentKey = useMemo(() => (story ? JSON.stringify(story.content) : ''), [story]);
	useEffect(() => {
		if (!completed || !story) return;
		post<{ slots: Slot[] }>('/api/slots', { content: story.content })
			.then(({ slots }) => setSlots(slots))
			.catch((error) => setLoadError(error.message));
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [completed, contentKey]);

	// Load the stored picks once per story.
	const storyId = story?.id;
	useEffect(() => {
		if (!completed || !storyId) return;
		post<{ spaceId: number; picks: Pick[] }>('/api/picks', { storyId })
			.then((result) => {
				setSpaceId(result.spaceId);
				setPicks(Object.fromEntries(result.picks.map((pick) => [slotKey(pick), pick])));
			})
			.catch((error) => setLoadError(error.message));
	}, [completed, storyId]);

	/** Picks images for one field from the tag index and stores the result. Returns the pick, or undefined on failure. */
	const pickFor = async (slot: Slot): Promise<Pick | undefined> => {
		if (!story) return;
		const key = slotKey(slot);
		setPicking((all) => ({ ...all, [key]: true }));
		setErrors((all) => without(all, key));
		try {
			// Images uploaded since the last run get tagged before anything is ranked.
			await library.ensureTagged();
			const { pick } = await post<{ pick: Pick }>('/api/pick', {
				storyId: story.id,
				storyName: story.name,
				content: story.content,
				uid: slot.uid,
				field: slot.field,
			});
			setPicks((all) => ({ ...all, [key]: pick }));
			setSelected((all) => without(all, key));
			return pick;
		} catch (error) {
			setErrors((all) => ({ ...all, [key]: (error as Error).message }));
		} finally {
			setPicking((all) => without(all, key));
		}
	};

	/**
	 * Saves the images into the editor's current content (unsaved edits
	 * included), then reloads the editor so it shows them.
	 */
	const apply = async (fills: { slot: Slot; asset: Asset }[]) => {
		if (!story || !spaceId || fills.length === 0) return;
		setApplying(true);
		setApplyError(undefined);
		try {
			const fresh = await latest();
			if (!fresh || fresh.story.id !== story.id) throw new Error('Couldn’t read the story from the editor. Try again.');
			await post('/api/fill', {
				storyId: story.id,
				editorContent: fresh.story.content,
				fills: fills.map(({ slot, asset }) => ({ uid: slot.uid, field: slot.field, asset })),
			});
			setReloading(true);
			reloadEditor(spaceId, story.id);
		} catch (error) {
			setApplyError((error as Error).message);
			setApplying(false);
		}
	};

	/** Picks every empty field that has no stored pick yet, then applies the top image to every empty field. */
	const populateAll = async (empty: Slot[]) => {
		const toPick = empty.filter((slot) => !picks[slotKey(slot)]);
		const found: Record<string, Pick> = {};
		let failed = 0;
		await library.ensureTagged();
		setProgress({ done: 0, total: toPick.length, failed: 0 });
		const queue = [...toPick];
		await Promise.all(
			Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
				for (let slot = queue.shift(); slot; slot = queue.shift()) {
					const pick = await pickFor(slot);
					if (pick) found[slotKey(slot)] = pick;
					else failed += 1;
					setProgress((current) => current && { ...current, done: current.done + 1, failed });
				}
			}),
		);
		const fills = empty
			.map((slot) => ({ slot, top: (found[slotKey(slot)] ?? picks[slotKey(slot)])?.ranked[0] }))
			.filter((fill): fill is { slot: Slot; top: Candidate } => Boolean(fill.top))
			.map(({ slot, top }) => ({ slot, asset: top.asset }));
		setProgress(undefined);
		await apply(fills);
	};

	if (!completed) return <p className="muted">Connecting to Storyblok…</p>;
	if (!story) return <p className="muted">Waiting for the story…</p>;
	if (loadError) return <p className="error">{loadError}</p>;
	if (!slots) return <p className="muted">Looking for image fields…</p>;

	const empty = slots.filter((slot) => !slot.filled);
	const visible = slots.filter((slot) => showFilled || !slot.filled || picks[slotKey(slot)]);
	const hiddenCount = slots.length - slots.filter((slot) => !slot.filled || picks[slotKey(slot)]).length;
	const busy = applying || Boolean(progress) || Object.keys(picking).length > 0 || library.running;

	return (
		<>
			<Head>
				<title>Image picker</title>
			</Head>
			<main>
				<LibraryIndex library={library} />
				<PickTotals picks={Object.values(picks)} />
				{empty.length > 0 && (
					<div className="populate">
						<button type="button" className="btn" disabled={busy} onClick={() => populateAll(empty)}>
							Populate all missing images ({empty.length})
						</button>
						<p className="muted small">
							Finds the best image for every empty field and applies the top pick. You can change any of them afterward.
						</p>
					</div>
				)}
				{progress && (
					<p className="muted">
						Picking images: {progress.done} of {progress.total}
						{progress.failed ? `, ${progress.failed} failed` : ''}…
					</p>
				)}
				{applying && !reloading && <p className="muted">Applying…</p>}
				{reloading && (
					<p className="success">
						Applied and saved as a draft. Reloading the editor…{' '}
						<button type="button" className="link" onClick={() => spaceId && reloadEditor(spaceId, story.id)}>
							Reload now
						</button>
					</p>
				)}
				{applyError && <p className="error">{applyError}</p>}

				{slots.length === 0 && <p className="muted">This story has no image fields.</p>}
				{visible.map((slot) => {
					const key = slotKey(slot);
					return (
						<SlotCard
							key={key}
							slot={slot}
							pick={picks[key]}
							selectedId={selected[key]}
							picking={Boolean(picking[key])}
							error={errors[key]}
							busy={busy}
							onPick={() => pickFor(slot)}
							onSelect={(assetId) => setSelected((all) => ({ ...all, [key]: assetId }))}
							onApply={(asset) => apply([{ slot, asset }])}
						/>
					);
				})}
				{hiddenCount > 0 && (
					<label className="toggle">
						<input type="checkbox" checked={showFilled} onChange={(event) => setShowFilled(event.target.checked)} />
						Show other filled fields ({hiddenCount})
					</label>
				)}
			</main>
		</>
	);
}

function SlotCard({ slot, pick, selectedId, picking, error, busy, onPick, onSelect, onApply }: {
	slot: Slot;
	pick?: Pick;
	selectedId?: number;
	picking: boolean;
	error?: string;
	busy: boolean;
	onPick: () => void;
	onSelect: (assetId: number) => void;
	onApply: (asset: Asset) => void;
}) {
	// Selected: what the editor clicked, else what's in the field, else the top pick.
	const inField = pick?.ranked.find((candidate) => candidate.asset.id === slot.assetId);
	const selection = pick?.ranked.find((candidate) => candidate.asset.id === selectedId) ?? inField ?? pick?.ranked[0];
	const alreadyApplied = Boolean(selection && selection.asset.id === slot.assetId);
	const top = pick?.ranked[0];
	const name = characterName(pick?.model);

	return (
		<section className="slot">
			<header>
				<div>
					<strong>{slot.fieldName}</strong>
					<span className="muted"> in {slot.blockName}</span>
					{slot.label && <div className="muted small">{slot.label}</div>}
				</div>
				<button type="button" className="btn secondary" disabled={busy} onClick={onPick}>
					{pick ? 'Pick again' : 'Pick image'}
				</button>
			</header>

			{picking && <p className="muted">Ranking the tagged images…</p>}
			{error && <p className="error">{error}</p>}

			{pick && !picking && top && (
				<>
					<p className={top.probability < LOW_CONFIDENCE ? 'warning' : 'muted'}>
						{name}&apos;s pick: {fileName(top.asset.filename)}, {percent(top.probability)} confident
						{top.probability < LOW_CONFIDENCE ? '. Low confidence: check the options before you apply.' : '.'}
					</p>
					<ul className="grid">
						{pick.ranked.map((candidate, index) => {
							const isSelected = candidate.asset.id === selection?.asset.id;
							return (
								<li key={candidate.asset.id}>
									<button
										type="button"
										className={isSelected ? 'candidate selected' : 'candidate'}
										aria-pressed={isSelected}
										disabled={busy}
										onClick={() => onSelect(candidate.asset.id)}
										title={candidate.asset.alt || candidate.asset.filename}
									>
										{/* eslint-disable-next-line @next/next/no-img-element */}
										<img src={candidate.thumbnail} alt={candidate.asset.alt} />
										<span className="filename">{fileName(candidate.asset.filename)}</span>
										<span>
											{percent(candidate.probability)} · match {candidate.score.toFixed(1)}
										</span>
										{index === 0 && <span className="badge">Top pick</span>}
										{candidate.asset.id === slot.assetId && <span className="badge applied">In the field</span>}
									</button>
								</li>
							);
						})}
					</ul>
					<div className="actions">
						<button
							type="button"
							className="btn"
							disabled={busy || !selection || alreadyApplied}
							onClick={() => selection && onApply(selection.asset)}
						>
							{alreadyApplied ? 'Applied' : 'Apply'}
						</button>
						{selection && !alreadyApplied && <span className="muted small">{fileName(selection.asset.filename)}</span>}
					</div>
					<details className="context">
						<summary>Why this image</summary>
						<p className="muted small">
							{name} tagged this block&apos;s text with the same facets as the {pick.screened} tagged images. Plain code
							ranked the images by how well their tags match (the match score), then {name} compared the top{' '}
							{pick.ranked.length} at higher resolution and chose the one most likely to fit, given what it read about this
							spot:
						</p>
						<pre>{pick.context}</pre>
						<p className="muted small">
							{pick.inputTokens.toLocaleString()} input tokens (about $
							{((pick.inputTokens / 1e6) * pricePerMillion(pick.model)).toFixed(4)}),{' '}
							{pick.seconds} s, picked {new Date(pick.pickedAt).toLocaleString()}.
						</p>
					</details>
				</>
			)}
		</section>
	);
}

/** What the stored picks on this story cost: decision model input tokens (output is free). */
function PickTotals({ picks }: { picks: Pick[] }) {
	if (picks.length === 0) return null;
	const inputTokens = picks.reduce((sum, pick) => sum + pick.inputTokens, 0);
	const cost = picks.reduce((sum, pick) => sum + (pick.inputTokens / 1e6) * pricePerMillion(pick.model), 0);
	const seconds = picks.reduce((sum, pick) => sum + (pick.seconds ?? 0), 0);
	return (
		<p className="muted small">
			Picks on this story: {picks.length}, {tokens(inputTokens)} input tokens, {dollars(cost)}, {seconds.toFixed(0)} s in total.
		</p>
	);
}

type IndexTotals = {
	judgeInputTokens: number;
	proposerCalls: number;
	proposerInputTokens: number;
	proposerOutputTokens: number;
	proposerModel: string | null;
};

type IndexStatus = { images: number; indexed: number; stale: number; values: number; model: string | null; totals?: IndexTotals };

/** What tagging the library has cost: the decision model, plus the writing model when it named new values. */
function TaggingTotals({ status }: { status: IndexStatus }) {
	const totals = status.totals;
	if (!totals || status.indexed === 0) return null;
	const judgeCost = (totals.judgeInputTokens / 1e6) * pricePerMillion(status.model);
	const [input, output] = (totals.proposerModel && PROPOSER_PRICES[totals.proposerModel]) || [0, 0];
	const proposerCost = (totals.proposerInputTokens / 1e6) * input + (totals.proposerOutputTokens / 1e6) * output;
	return (
		<p className="muted small">
			Tagging so far: {characterName(status.model)} {tokens(totals.judgeInputTokens)} input tokens ({dollars(judgeCost)}); writing model{' '}
			{totals.proposerCalls} calls, {tokens(totals.proposerInputTokens)} in / {tokens(totals.proposerOutputTokens)} out ({dollars(proposerCost)}).
		</p>
	);
}

/**
 * The tag index for the whole space. Tagging needs no button: whenever the
 * library has images the index doesn't (new uploads, or a first run), the
 * panel tags them, a few images per request until none are left. It runs when
 * the panel opens and again before any pick, so a pick never ranks against a
 * stale index.
 */
function useLibraryIndex(ready: boolean) {
	const [status, setStatus] = useState<IndexStatus>();
	const [running, setRunning] = useState(false);
	const [failed, setFailed] = useState(0);
	const [error, setError] = useState<string>();
	// One tagging run at a time: callers that arrive mid-run wait for it.
	const inFlight = useRef<Promise<void>>();

	const refresh = () => post<IndexStatus>('/api/index/status', {}).then((next) => (setStatus(next), next));

	const tag = async () => {
		setError(undefined);
		setFailed(0);
		const current = await refresh();
		if (current.indexed >= current.images && current.stale === 0) return; // nothing missing, nothing deleted
		setRunning(true);
		try {
			for (let remaining = Infinity; remaining > 0; ) {
				const result = await post<{ indexed: number[]; failed: { assetId: number; error: string }[]; remaining: number }>(
					'/api/index/run',
					{},
				);
				setFailed((count) => count + result.failed.length);
				await refresh();
				// Stop when a whole batch fails, rather than retrying the same images forever.
				if (result.indexed.length === 0) {
					if (result.failed.length) setError(result.failed[0].error);
					break;
				}
				remaining = result.remaining;
			}
		} finally {
			setRunning(false);
		}
	};

	const ensureTagged = () => {
		inFlight.current ??= tag()
			.catch((reason) => setError((reason as Error).message))
			.finally(() => (inFlight.current = undefined));
		return inFlight.current;
	};

	useEffect(() => {
		if (ready) ensureTagged();
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [ready]);

	return { status, running, failed, error, ensureTagged };
}

/** What the index holds, and the tagging run while one is going. */
function LibraryIndex({ library }: { library: ReturnType<typeof useLibraryIndex> }) {
	const { status, running, failed, error, ensureTagged } = library;
	if (!status) return error ? <p className="error">{error}</p> : null;
	return (
		<section className="index">
			<p className="muted small">
				{running ? 'Tagging new images: ' : ''}
				{status.indexed} of {status.images} images tagged, {status.values} tag values.{' '}
				{status.model ? `Character: ${characterName(status.model)}.` : 'No character chosen yet.'}
			</p>
			<TaggingTotals status={status} />
			{!running && failed > 0 && (
				<p className="warning small">
					{failed} images failed.{' '}
					<button type="button" className="link" onClick={ensureTagged}>
						Try again
					</button>
				</p>
			)}
			{error && <p className="error small">{error}</p>}
		</section>
	);
}
