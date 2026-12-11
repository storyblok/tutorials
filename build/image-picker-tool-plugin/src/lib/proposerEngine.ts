// Where the writing model plugs in. Act 2 sets PROPOSER_MODEL
// (anthropic/claude-sonnet-5.5) and runs proposerTools() with libfx's
// createFxEngine. Until then, images whose breed or subject isn't in the
// vocabulary keep that facet empty, and nothing new is added.
import type { Propose } from './indexer';

let proposer: Propose | undefined;

/** Act 2 calls this with the fx-based proposer. */
export function registerProposer(next: Propose) {
	proposer = next;
}

export function getProposer(): Propose | undefined {
	return proposer;
}
