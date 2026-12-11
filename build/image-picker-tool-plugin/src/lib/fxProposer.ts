// The writing model that names new tag values, run as an fx agent on the
// server. libfx loads its native addon on Node (no JSPI, no WebAssembly), and
// model calls go through AI Gateway with the same credential as the judge.
import { createFxEngine } from 'libfx';
import { gatewayToken } from './decision';
import type { Propose } from './indexer';
import { PROPOSER_INSTRUCTIONS, proposerTools } from './proposer';

export function fxProposer(model: string, effort: 'low' | 'medium' | 'high' = 'high'): Propose {
	return async ({ dataUrl, vocabulary, current, gaps }) => {
		let accepted: { tags: Record<string, string[]>; newValues: { facet: string; value: string }[] } | undefined;
		const tools = proposerTools({ vocabulary, current, gaps, onAccepted: (result) => (accepted = result) });
		const engine = await createFxEngine({
			apiKey: await gatewayToken(),
			model: { id: model, effort },
			instructions: PROPOSER_INSTRUCTIONS,
			// libfx calls execute(input, context); ours ignore the context.
			tools: tools as never,
		});
		try {
			const turn = engine.prompt([
				{
					type: 'text',
					text: `This image needs a value for: ${gaps.map((facet) => facet.name).join(', ')}.\nTags it already has: ${JSON.stringify(current)}.`,
				},
				{ type: 'image', mimeType: 'image/jpeg', data: dataUrl.replace(/^data:image\/\w+;base64,/, '') },
			]);
			for await (const event of turn) void event; // run the turn to its end
			const { usage, stopReason } = await turn.result;
			if (!accepted) return undefined;
			return { ...accepted, usage: { inputTokens: usage.inputTokens ?? 0, outputTokens: usage.outputTokens ?? 0 }, stopReason };
		} finally {
			await engine.close();
		}
	};
}
