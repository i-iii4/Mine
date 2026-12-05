import { feedTextParts } from "@/lib/feedDisplay";

/** The text parts without the name: the heading, the text and the author, as
 *  every element showed them before 05.12.2026. Tests of those lines' rules
 *  pass it, so the name's line does not enter them (SPEC_FEED_DISPLAY.md, Д32). */
export const WITHOUT_NAME = feedTextParts({ name: false, headingAndText: true, author: true });
