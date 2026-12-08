# Seed a Test Space

`seed.ts` fills an empty Storyblok space with John Texas' Wild Well Control, a
made-up shop for oil and gas disaster gear, and with the content debt Debbie
should find in it: 146 stories, 133 assets and 17 components.

## Setup

1. Create a new space in Storyblok.
2. Log in to the Storyblok CLI in the region of that space:
   `npx storyblok login`.
3. Run `node seed/seed.ts -- <space-id>`. It takes a few minutes.

The script only runs on a new space. It stops if the space has any stories
besides the `home` story that comes with it.

## Expected findings

| Term                | Where                                                    | Why                                                                                    |
| ------------------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Bounced             | `home`, hero teaser                                      | Links to a story that never existed (`3f6c9a2e-7b1d-4e8a-9c5f-2d4b6e8a1c3f`)           |
| Bounced             | `home`, "Blowout Club" banner                            | Links to `https://john-texas.invalid/blowout-club`, a domain that can't exist          |
| Bounced             | `home`, "Flying off the shelves" grid                    | Lists `shop/fire-suppression/tsunami-in-a-box-9000-water-cannon`, which is unpublished |
| Bounced             | `home`, "New arrivals" grid                              | Lists a deleted product (`ed2f82d3-7c3f-497f-ab53-43928eeb7427`)                       |
| Pending transaction | `shop/detection/sniffington-canary-classic-gas-detector` | Its tagline was changed after publishing                                               |
| Dormant account     | Component `testimonial`                                  | No story uses it                                                                       |

## How it works

`snapshot/` is a pull of the author's test space with the Storyblok CLI, in the
folder layout the CLI pushes from. The script copies it to a temporary folder
and pushes components, then assets, then stories. The story push maps every
story and asset ID onto the new space. IDs of stories that aren't in the
snapshot, like the broken links above, stay as they are.
