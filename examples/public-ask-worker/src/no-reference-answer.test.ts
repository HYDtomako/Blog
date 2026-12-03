import assert from "node:assert/strict";
import test from "node:test";
import {
  NO_REFERENCE_ANSWER_VARIANTS,
  NO_REFERENCE_ANSWER_VARIANTS_EN,
  selectNoReferenceAnswer,
} from "./no-reference-answer.ts";

/** Resolve the guide tokens the way the worker does for a deployment origin. */
const resolveGuides = (text: string, prefix = "") =>
  text
    .replace(/\{answers\}/g, `${prefix}/answers/`)
    .replace(/\{topics\}/g, `${prefix}/topics/`);

test("no-reference selection is injectable and deterministic in tests", () => {
  assert.equal(selectNoReferenceAnswer(() => 0), resolveGuides(NO_REFERENCE_ANSWER_VARIANTS[0]));
  assert.equal(selectNoReferenceAnswer(() => 0.999999), resolveGuides(NO_REFERENCE_ANSWER_VARIANTS.at(-1)!));
  assert.equal(selectNoReferenceAnswer(() => 1), resolveGuides(NO_REFERENCE_ANSWER_VARIANTS.at(-1)!));
});

test("every variant offers a browse link without asking for keywords", () => {
  for (const variant of [...NO_REFERENCE_ANSWER_VARIANTS, ...NO_REFERENCE_ANSWER_VARIANTS_EN]) {
    assert.doesNotMatch(variant, /关键词|keywords/i);
    assert.match(variant, /\{answers\}|\{topics\}/, variant);
  }
});

test("guide links follow the site locale routing and deployment origin", () => {
  assert.equal(
    selectNoReferenceAnswer(() => 0, "zh-CN", "https://refined-x.com/"),
    resolveGuides(NO_REFERENCE_ANSWER_VARIANTS[0], "https://refined-x.com"),
  );
  assert.equal(
    selectNoReferenceAnswer(() => 0, "en", "https://refined-x.com"),
    resolveGuides(NO_REFERENCE_ANSWER_VARIANTS_EN[0], "https://refined-x.com/en"),
  );
  assert.match(selectNoReferenceAnswer(() => 0, "en", "https://refined-x.com"), /https:\/\/refined-x\.com\/en\/topics\//);
});

test("returns localized English no-reference answers", () => {
  assert.equal(selectNoReferenceAnswer(() => 0, "en"), resolveGuides(NO_REFERENCE_ANSWER_VARIANTS_EN[0], "/en"));
  assert.match(selectNoReferenceAnswer(() => 0, "en"), /public evidence/);
});
