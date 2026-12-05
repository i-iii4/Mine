// The text after the name, one rule for the search row and the feed element
// (SPEC_SEARCH_OVERLAY.md, «Повтор имени в тексте»; SPEC_ELEMENT_UNIFIED.md, Е17).
import { describe, expect, it } from "vitest";
import { plainTextAfterName, withoutRepeatedName } from "./repeatedName";

describe("plainTextAfterName", () => {
  it("drops a heading that lies whole in the name", () => {
    expect(plainTextAfterName("The Man Under The City", "The Man Under The City")).toBe("");
    expect(plainTextAfterName("Свободная футболка (2)", "Свободная футболка")).toBe("");
  });

  it("goes on at the first new word of a heading or a text that begins with the name", () => {
    expect(plainTextAfterName("Every sea king knows the wind that carries a wager for glor",
      "Every sea king knows the wind that carries a wager for glory or fall; there's no way back."))
      .toBe("or fall; there's no way back.");
  });

  it("keeps whole what does not begin with the name", () => {
    expect(plainTextAfterName("Notes 2026-12-05", "Sunset in Tokyo")).toBe("Sunset in Tokyo");
    expect(plainTextAfterName("Cat", "Category of things")).toBe("Category of things");
  });

  it("cuts the heading a text begins with only when it is given", () => {
    const name = "Свободная футболка оверсайз графит";
    const text = "Свободная футболка Хлопок плотный";
    expect(plainTextAfterName(name, text)).toBe(text);
    expect(plainTextAfterName(name, text, "Свободная футболка")).toBe("Хлопок плотный");
    // A heading the name does not hold whole is not cut.
    expect(plainTextAfterName(name, "Свободная футболка мужская Хлопок", "Свободная футболка мужская"))
      .toBe("Свободная футболка мужская Хлопок");
  });

  it("shows nothing for an empty text", () => {
    expect(withoutRepeatedName("Name", null)).toEqual({ nameMatch: null, text: null, textMatch: null });
    expect(plainTextAfterName("Name", "")).toBe("");
  });
});

describe("a name the clipper or the app made from the text with something added (05.12.2026)", () => {
  it("leaves out a quoted post's author line the name skipped", () => {
    expect(plainTextAfterName(
      "UI so clean even my deadlines look good ⚡ Invoices so clean clients pay early",
      "UI so clean even my deadlines look good ⚡ Edo @edo_lunardi Invoices so clean clients pay early 🫧",
    )).toBe("🫧");
  });

  it("reads past the app's own suffix: a taken name, a merge, an old hyphenated name", () => {
    expect(plainTextAfterName("Here's everything that happened in Personal AI Agents this week from OpenAI, Spa (2)",
      "Here's everything that happened in Personal AI Agents this week from OpenAI, SpaceXSI, Meta, Google"))
      .toBe("Meta, Google");
    expect(plainTextAfterName("эксперимент с системой памяти, которая постоянно переписывает себя сеть Хопфилд — merged",
      "эксперимент с системой памяти, которая постоянно переписывает себя: сеть Хопфилда запоминает алфавит."))
      .toBe("запоминает алфавит.");
    expect(plainTextAfterName("llm-knowledge-bases-something-i-m-finding-very-useful-recently-using-llms-to-b-3",
      "LLM Knowledge Bases Something I'm finding very useful recently: using LLMs to build personal knowledge bases"))
      .toBe("personal knowledge bases");
  });

  it("does not take an emoji's variation selector for a word", () => {
    expect(plainTextAfterName("fall-winter-of-venturon-fr-photography-jsegerberg-styling-and-modelling-f",
      "Fall Winter of @venturon_fr ❄️ Photography @jsegerberg Styling and modelling @formbark #gorpcore"))
      .toBe("#gorpcore");
  });

  it("does not cut the text of a name that only begins the same way", () => {
    // A common start shorter than three words is chance.
    expect(plainTextAfterName("Cat food brands", "Cat videos of food and brands")).toBe("Cat videos of food and brands");
    // A number after one word is part of the name, not a suffix.
    expect(plainTextAfterName("Report 2", "Report 2025 numbers")).toBe("Report 2025 numbers");
    // A date in a name with spaces is not an old hyphenated suffix.
    expect(plainTextAfterName("Notes 2026-12-05", "Notes 2026-12-04 the day before")).toBe("Notes 2026-12-04 the day before");
    // More than four of the text's words left out: not the name.
    expect(plainTextAfterName("Design notes on type and color",
      "Design notes on many things: layout, grids, motion, sound, type and color"))
      .toBe("Design notes on many things: layout, grids, motion, sound, type and color");
  });
});

