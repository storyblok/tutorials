// Ranks the indexed images for one image field, with plain code and no model.
// The field's text and every image were scored against the same facets, so
// ranking is a weighted overlap: for each facet the field cares about, how
// strongly does the image show the same values?
//
//   image score = sum over facets f of  weight(f) * sum over values v of field[f][v] * image[f][v]
//
// A facet the field doesn't mention (no value at or above `mentioned`) is left
// out, so a field that never names a color doesn't penalize any color.
import type { FacetScores, Vocabulary } from './tagging';

export type IndexedImage = { assetId: number; filename: string; scores: FacetScores };
export type RankedImage = IndexedImage & { match: number };

export function rankImages(field: FacetScores, images: IndexedImage[], vocabulary: Vocabulary, { limit = 10, mentioned = 0.3 } = {}): RankedImage[] {
	const facets = vocabulary.facets.filter((facet) => Object.values(field[facet.name] ?? {}).some((score) => score >= mentioned));
	return images
		.map((image) => {
			let match = 0;
			for (const facet of facets) {
				const imageScores = image.scores[facet.name] ?? {};
				for (const [value, fieldScore] of Object.entries(field[facet.name] ?? {})) {
					match += facet.weight * fieldScore * (imageScores[value] ?? 0);
				}
			}
			return { ...image, match };
		})
		.sort((a, b) => b.match - a.match)
		.slice(0, limit);
}
