// Adapted from marketplace-lister-mcp (https://github.com/noobsplzwin/marketplace-lister-mcp),
// Copyright (c) 2026 Leo Zheng, MIT License. See NOTICE.
// Changed: shared by every site adapter.
import os from "node:os";
import path from "node:path";
import type { Locator, Page } from "playwright";

/** Click normally; if an invisible layer swallows the pointer, send the click event straight to the element. */
export async function clickSafely(loc: Locator): Promise<void> {
  await loc.scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => {});
  try {
    await loc.click({ timeout: 5000 });
  } catch {
    await loc.dispatchEvent("click", undefined, { timeout: 5000 });
  }
}

/**
 * Run a form-filling step; on failure, say what was on screen (visible fields and a screenshot) so the
 * selectors can be fixed when the site changes its markup.
 */
export async function withDiagnostics<T>(page: Page, site: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    const shot = path.join(os.tmpdir(), `flogit-${site}-error-${Date.now()}.png`);
    await page.screenshot({ path: shot, fullPage: true }).catch(() => {});
    const fields = await page
      .evaluate(() =>
        [...document.querySelectorAll("input:not([type=hidden]):not([type=file]), textarea, select, [role=combobox]")]
          .filter((el) => (el as HTMLElement).offsetParent)
          .map((el) =>
            (
              (el as HTMLInputElement).labels?.[0]?.innerText ||
              (el.closest("label") as HTMLElement | null)?.innerText ||
              el.getAttribute("aria-label") ||
              el.getAttribute("name") ||
              el.tagName
            )
              .replace(/\s+/g, " ")
              .slice(0, 40),
          ),
      )
      .catch(() => []);
    throw new Error(`${e instanceof Error ? e.message.split("\n")[0] : String(e)}\nVisible fields: ${fields.join(" | ")}\nScreenshot: ${shot}`);
  }
}
