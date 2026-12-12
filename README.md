# flogit

Take photos of things you want to sell, then tell Claude "list what I photographed in the last hour". It picks the photos, groups them into items, drafts each listing, fills in the marketplace form and **publishes only after you've seen it and said yes**.

| Site | Status |
|---|---|
| Facebook Marketplace | ✅ v0.1 |
| Adverts.ie | ✅ v0.1 (free Basic ads) |
| Vinted (vinted.ie) | ✅ v0.1 |

## How it works
- A Claude Code plugin: an MCP server (TypeScript + Playwright) plus a skill describing the workflow.
- Photos come from your iCloud Photos folder (by time taken) or any folder you name. They're copied as upright JPEGs with EXIF/GPS removed; originals are never changed.
- Each site gets its own browser profile in `~/.flogit/profiles/`. You sign in yourself, once, on the site's own page. The tool never sees your password.
- Each item is a folder (`~/flogit-items/batch-…/01-armchair/`) with its photos and a `listing.json`.

## Setup
Needs Node.js 22.6+ and Google Chrome or Microsoft Edge.
```
npm ci --ignore-scripts
npm run build
cp config.example.json config.local.json   # then edit: location, sign-off lines, folders, Adverts delivery options
```
Then in Claude Code:
```
/plugin marketplace add <path to this folder>
/plugin install flogit@flogit
```

`config.local.json`, photos, item folders and browser profiles are all gitignored.

## Development
```
npm test        # unit tests (node:test)
npm run build   # compile to dist/
```

## Credits
The Facebook browser automation, login flow and price comparison are adapted from [marketplace-lister-mcp](https://github.com/noobsplzwin/marketplace-lister-mcp) by Leo Zheng (MIT); see `NOTICE`. Ideas also came from [facebook-marketplace-bot](https://github.com/GeorgiKeranov/facebook-marketplace-bot), [vinted-refresh](https://github.com/gianfrancodemarco/vinted-refresh), [revinted](https://github.com/gniax/revinted) (MIT; the Vinted adapter follows its approach of driving the form by `data-testid`, no code copied) and [Adverts-API](https://github.com/johnflan/Adverts-API).

Automating listings may be against a marketplace's terms of use. This tool posts one item at a time with your approval; use it at your own risk.
