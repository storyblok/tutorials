/** @type {import('next').NextConfig} */
const nextConfig = {
	reactStrictMode: true,
	// libfx loads a native addon (@libfx/libfx-linux-x64-gnu on Vercel). Keep it
	// out of the bundle so Node can load it from node_modules.
	serverExternalPackages: ['libfx'],
	// Hosts allowed to reach the dev server (HMR and dev resources) through a
	// tunnel. Add your own domain here if you use a different tunnel.
	allowedDevOrigins: [
		'*.ngrok.app',
		'*.ngrok-free.app',
		'*.ngrok.dev',
		'*.ngrok-free.dev',
	],
};

module.exports = nextConfig;
