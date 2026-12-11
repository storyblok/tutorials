// Loads a Storyblok asset as a base64 data URL, resized by Storyblok's image service.
import type { LoadImage } from './pipeline';

export const resizedUrl = (filename: string, size: number) => `${filename}/m/${size}x0/filters:format(jpeg):quality(80)`;

export const loadImage: LoadImage = async (filename, size) => {
	const response = await fetch(resizedUrl(filename, size));
	if (!response.ok) throw new Error(`HTTP ${response.status}`);
	return `data:image/jpeg;base64,${Buffer.from(await response.arrayBuffer()).toString('base64')}`;
};
