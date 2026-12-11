// Act 2: fill the slots. Each character is registered by its AI Gateway model
// id; JUDGE_MODEL picks the one that runs. PROPOSER_MODEL turns on the writing
// model that names new tag values.
import { registerJudge } from './judge';
import { gatewayJudge } from './gatewayJudge';
import { registerProposer } from './proposerEngine';
import { fxProposer } from './fxProposer';

// Five characters, same questions. Set JUDGE_MODEL to one of these ids.
registerJudge(['google/gemini-decision-1', 'typesafe-ai/jev-1.14.0', 'subquadratic/subq-snap-1.2'], gatewayJudge);
// Decider and d1.3-ultra take at most 8 images per request, so their short list is 8, not 10.
registerJudge(['perplexity/pplx-decider-v1.3', 'liquid/d1.3-ultra'], (model) => ({ ...gatewayJudge(model), maxImages: 8 }));

if (process.env.PROPOSER_MODEL) registerProposer(fxProposer(process.env.PROPOSER_MODEL, 'high'));
