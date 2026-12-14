// The run of the frame cost in the debug copy (SPEC_GLASS_ROW.md, СР19): it
// refuses where the measurement would not be honest, presses as a person's
// press reaches the app's handlers, and balances the looks over time.
import { LOOK_ORDER, describeFocusBack, press, refusals } from "./frameCostRun";

afterEach(() => {
  document.body.innerHTML = "";
  document.documentElement.removeAttribute("data-reduce-transparency");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const FEED = `<div data-grid-scroll><div data-feed-grid-item-slug="a"><div data-element-slug="a"></div></div></div>`;

it("starts from the feed on screen with nothing open", () => {
  vi.stubGlobal("CSS", { supports: () => true });
  document.body.innerHTML = FEED;
  expect(refusals()).toEqual([]);

  document.body.insertAdjacentHTML("beforeend", "<div data-floating-menu></div>");
  expect(refusals()).toEqual([expect.stringContaining("открыт элемент или меню")]);

  document.body.innerHTML = `<div data-grid-scroll></div>`;
  expect(refusals()).toEqual(["в ленте нет элементов"]);

  document.body.innerHTML = "";
  expect(refusals()).toEqual([expect.stringContaining("лента не показана")]);
});

it("refuses a window off screen, Reduce transparency and a WebKit without the blur", () => {
  vi.stubGlobal("CSS", { supports: () => false });
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  document.body.innerHTML = FEED;
  document.documentElement.setAttribute("data-reduce-transparency", "");
  const reasons = refusals();
  expect(reasons).toEqual([
    expect.stringContaining("не на экране"),
    expect.stringContaining("Уменьшить прозрачность"),
    expect.stringContaining("не рисует размытие"),
  ]);
});

it("presses with the pointer's and the mouse's events, the mouse's left out when the press is taken", () => {
  const seen: string[] = [];
  const button = document.createElement("button");
  document.body.append(button);
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
    button.addEventListener(type, (event) => seen.push(`${type}:${(event as MouseEvent).button}`));
  }
  press(button);
  expect(seen).toEqual(["pointerdown:0", "mousedown:0", "pointerup:0", "mouseup:0", "click:0"]);

  seen.length = 0;
  button.addEventListener("pointerdown", (event) => event.preventDefault());
  press(button);
  expect(seen).toEqual(["pointerdown:0", "pointerup:0", "click:0"]);
});

it("gives each look the same mean place in the run", () => {
  const place = (look: string) => {
    const at = LOOK_ORDER.flatMap((value, index) => (value === look ? [index] : []));
    return at.reduce((sum, index) => sum + index, 0) / at.length;
  };
  expect(LOOK_ORDER.filter((look) => look === "glass")).toHaveLength(2);
  expect(place("glass")).toBe(place("solid"));
});

it("says where the app's activity went after the run", () => {
  expect(describeFocusBack({ active: false, held: false, given_back: true })).toMatch(/возвращён/);
  expect(describeFocusBack({ active: true, held: false, given_back: false })).toMatch(/остаётся у копии/);
  expect(describeFocusBack({ active: false, held: false, given_back: false })).toMatch(/у другого приложения/);
  expect(describeFocusBack(null)).toMatch(/не ответил/);
});
