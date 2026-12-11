# flogit: project notes

- Source is TypeScript run natively by Node (type stripping) for tests and compiled by `tsc` to `dist/`. Relative imports use `.ts`; tsc rewrites them. Use only erasable TS syntax (no enums, namespaces or parameter properties).
- Add packages with `ba <pkg> --ignore-scripts` (refuses versions under 72 hours old and holds dependencies to the same rule via npm --before). If it says BLOCKED, stop and ask.
- iCloud for Windows keeps photos online-only (attributes include RECALL_ON_DATA_ACCESS). File mtime ≈ time taken, so pick_photos pre-filters by mtime ±36h before opening anything; opening a file triggers a download. If iCloud isn't syncing, reads fail with EACCES/EPERM.
- Keep personal details (location, names, paths) out of tracked files: they belong in config.local.json, which is gitignored.
- Facebook form selectors break when Facebook changes its markup. The Location field handling has not yet been checked against the live site.
- EXIF times are read as this PC's local time; photos taken abroad can shift by the time difference (fine for selling at home).
- Facebook create form (checked live 2026-12-11): Description, Colour, Location and meet-up options only appear after a Category is chosen, so fill them after the dropdowns. Option labels use an en dash and lowercase ("Used – good"); matching normalises both. A loading layer can swallow pointer clicks for a few seconds after the page opens; clickSafely falls back to dispatching the click event.
- The listing currency comes from the Facebook account, not this tool: the price is sent as a bare number.
- Adverts.ie Place-ad flow (checked live 2026-12-11): /sell/ -> "Start with a title" + Continue -> category list (when Adverts suggests categories for the title, the full list is behind "None of these seem right"; each click loads /sell/<id>) -> ad form (#title, #description, #brand_new, shipping #so_*, Dropzone photo uploader #photoUpload, #price, #county then #area, a paid DoneDeal upsell which we always set to No) -> "Preview your ad" shows "Your ad has not been saved yet": that is where adverts_preview stops. "Next step: Choose ad type" saves the ad; the ad-type and payment steps after it have not been seen yet.
- Adverts asks for a text-message code (/mfa) before placing ads in a new session; only the seller can do that, in the window. Logged-in signal: the adverts_uid cookie.
- Adverts has no condition list: only "Brand new item" (ticked for condition "new").
