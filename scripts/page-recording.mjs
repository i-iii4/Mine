// The recording Playwright makes of a page, for the audits that judge what the
// screen showed: a screenshot makes WebKit draw the page anew for it.
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { webkit } from "playwright";

/** The ffmpeg Playwright records with: it decodes the recording's VP8 and
 *  writes PNG, so the machine's own ffmpeg is not needed. */
export function playwrightFfmpeg() {
  const browsers = dirname(dirname(webkit.executablePath()));
  for (const folder of readdirSync(browsers).filter((name) => name.startsWith("ffmpeg-")).sort().reverse()) {
    const binary = readdirSync(join(browsers, folder)).find((name) => name.startsWith("ffmpeg"));
    if (binary) return join(browsers, folder, binary);
  }
  throw new Error(`Playwright's ffmpeg is not installed in ${browsers}: run \`bunx playwright install ffmpeg\``);
}
