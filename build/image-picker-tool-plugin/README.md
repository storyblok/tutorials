---
title:
description:
tags:
---

# The Asset Library Dungeon: A Choose-Your-Own-Adventure With Decision Models

This repository includes all the code necessary to follow our *The Asset Library Dungeon* tutorial: a Storyblok tool plugin that fills empty image fields from your asset library with a decision model.


[![Try Storyblok free](https://img.shields.io/badge/Try%20Storyblok-dad4ff.svg?style=for-the-badge&logo=data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIzMiIgaGVpZ2h0PSIzMiIgZmlsbD0ibm9uZSI+PHBhdGggZD0iTTQuNzA3IDIuNTM4aDIyLjUyOXYyMy41ODdINC43MDd6IiBzdHlsZT0iZmlsbDojZmZmIi8+PHBhdGggZmlsbD0iIzFmMWYxZiIgZmlsbC1ydWxlPSJldmVub2RkIiBkPSJNMS43NDMgMi42MDFBMi41OTcgMi41OTcgMCAwIDEgNC4zMzUgMGgyMy4zM2EyLjU5NyAyLjU5NyAwIDAgMSAyLjU5MiAyLjYwMXYyMy40MTFhMi41OTcgMi41OTcgMCAwIDEtMi41OTIgMi42MDJIMTIuNTQ4bC0zLjg3MiAzLjIwOGEuNzcuNzcgMCAwIDEtMS4yNjEtLjU5N3YtMi42MTFoLTMuMDhhMi41OTcgMi41OTcgMCAwIDEtMi41OTItMi42MDJabTUuNjcgMi4xMjdoMTIuNDYyYzIuNjkxIDAgNC44NzMgMi4xOSA0Ljg3MyA0Ljg5IDAgMi4xNjQtMS40IDQtMy4zNDIgNC42NDRhNC44ODcgNC44ODcgMCAwIDEgMy45OSA0LjgxYzAgMi43MDEtMi4xODEgNC44OS00Ljg3MyA0Ljg5SDcuNDEzdi05LjQ1NFptMTAuMzY0IDQuNEgxMS45NXYyLjkzNGg1LjgyOGMuODA4IDAgMS40NjItLjY1NiAxLjQ2Mi0xLjQ2NyAwLS44MS0uNjU0LTEuNDY3LTEuNDYyLTEuNDY3em0tNS44MjggNi41Mmg2LjMxNGMuODk3IDAgMS42MjQuNzMgMS42MjQgMS42MyAwIC45MDEtLjcyNyAxLjYzLTEuNjI0IDEuNjNoLTYuMzE0eiIgY2xpcC1ydWxlPSJldmVub2RkIiBzdHlsZT0ic3Ryb2tlLXdpZHRoOjEuNTE3NzUiLz48L3N2Zz4K&labelColor=ffffff)](https://app.storyblok.com/#/signup?utm_source=docs)

## Get started

> [!CAUTION]
> Tool plugins are only available on [specific plans](https://www.storyblok.com/pricing), and only users with access to an organization or the Partner Portal can register them. The tool also runs on Vercel, because Storyblok loads it in an iframe over HTTPS, and it needs a Vercel Blob store and AI Gateway.

### 1. Clone this project from the repository

```sh
git clone --no-checkout --depth 1 --filter=tree:0 https://github.com/storyblok/tutorials.git && cd tutorials
git sparse-checkout set --no-cone /build/image-picker-tool-plugin
git checkout && cd build/image-picker-tool-plugin
```

### 2. Install all dependencies

```sh
npm install
```

**No Storyblok account yet? [Sign up now](https://www.storyblok.com?utm_source=github.com&utm_medium=readme&utm_campaign=tutorials) to experience a 14-day free trial of all features.**

### 3. Deploy and register the tool

Deploy once to get a URL:

```sh
npx vercel@68.9.0 deploy --prod
```

In Storyblok, open **Extensions** → **Tools** → **Create new**. Turn on **App Bridge**, set **Index to your page** to the Vercel URL and **Redirection endpoint** to `{your URL}/api/connect/callback`. In Vercel, connect a private Blob store to the project.

### 4. Add environment variables

Add these to the Vercel project (see `.env.local.example`), then deploy again:

```txt
CLIENT_ID=<FROM_THE_TOOL_SETTINGS>
CLIENT_SECRET=<FROM_THE_TOOL_SETTINGS>
NEXT_PUBLIC_TOOL_ID=<THE_TOOL_SLUG>
JUDGE_MODEL=<YOUR_CHARACTER>
PROPOSER_MODEL=anthropic/claude-sonnet-5.5
```

`JUDGE_MODEL` is your character: `google/gemini-decision-1`, `typesafe-ai/jev-1.14.0`, `subquadratic/subq-snap-1.2`, `perplexity/pplx-decider-v1.3`, or `liquid/d1.3-ultra`. On Vercel, the project's OIDC token authenticates to AI Gateway, so no API key is needed.

### 5. Install it in a space

Open the tool's **Install Link**, choose a space, and open any story. The tool tags the asset library the first time it opens. Then select **Populate all missing images**.

Happy building!
