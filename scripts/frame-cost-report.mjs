// The glass against the solid look, from the debug copy's journal
// (SPEC_GLASS_ROW.md, СР19). Reads the
// `[frame-cost]` lines scripts/frame-cost-dev-server.mjs wrote and prints,
// for each action, the records of each look side by side: the page's
// rendering step and its long steps, and the GPU time per second of the
// window server, the app and WebKit's GPU processes. Medians, with the
// middle half of the records in brackets.
//
//   node scripts/frame-cost-report.mjs <journal> [--since <ISO time>]
//
// `--since` keeps the lines written at or after the time, for a journal
// that holds earlier sessions.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const FRAME_COST_LINE = "[frame-cost]";

export const ACTION_NAMES = {
  "element-window-open": "Открытие окна элемента",
  "element-window-close": "Закрытие окна элемента",
  "element-window-to-full": "Из окна в полный вид",
  "element-full-to-window": "Из полного вида в окно",
  "menu-open": "Открытие меню в окне меню",
  "menu-open-page": "Открытие меню на странице",
  "feed-scroll": "Прокрутка ленты",
  "element-scroll": "Прокрутка открытого элемента",
  "element-window-scroll": "Прокрутка элемента в окне",
  "sidebar-scroll": "Прокрутка бокового меню",
};

/** The backend's steps of a menu window opening (`panel` of a record; the
 *  line `element menu panel opened`, SPEC_MENU_WINDOW.md, МО72), in their
 *  order. */
export const PANEL_STEPS = {
  event_to_frame_ms: "От нажатия до кадра меню",
  request_to_frame_ms: "От запроса до кадра меню",
  tab_ms: "Вкладка: от нажатия до запроса",
  to_backend_ms: "Передача бэкенду",
  backend_ms: "Бэкенд: показ окна меню",
  to_panel_ms: "Передача странице окна меню",
  frame_wait_ms: "Ожидание размера окна",
  render_ms: "Отрисовка меню",
  to_frame_ms: "От отрисовки до кадра",
};

/** Each step's median and largest in each look, over the records that
 *  carry the steps. */
export function panelSummary(records) {
  const rows = [];
  for (const [key, name] of Object.entries(PANEL_STEPS)) {
    const of = (look) => records
      .filter((record) => record.look === look && typeof record.panel?.[key] === "number")
      .map((record) => record.panel[key]);
    const glass = of("glass");
    const solid = of("solid");
    if (glass.length === 0 && solid.length === 0) continue;
    const sum = (values) => (values.length === 0 ? null : { count: values.length, median: quartiles(values).median, max: Math.max(...values) });
    rows.push({ key, name, glass: sum(glass), solid: sum(solid) });
  }
  return rows;
}

/** Records this few in either look say nothing of a difference. */
export const FEWEST = 5;

/** The records in `text`, a journal; ANSI colours and line prefixes aside. */
export function parseRecords(text, since = null) {
  const records = [];
  for (const raw of text.split("\n")) {
    const at = raw.indexOf(FRAME_COST_LINE);
    if (at < 0) continue;
    try {
      const record = JSON.parse(raw.slice(at + FRAME_COST_LINE.length).trim());
      if (since && !(record.at >= since)) continue;
      records.push(record);
    } catch {
      // A line cut by the journal's own output is not a record.
    }
  }
  return records;
}

export function quartiles(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const at = (share) => {
    const position = (sorted.length - 1) * share;
    const low = Math.floor(position);
    const high = Math.ceil(position);
    return sorted[low] + (sorted[high] - sorted[low]) * (position - low);
  };
  return { low: at(0.25), median: at(0.5), high: at(0.75) };
}

const perSecond = (ms, record) => (record.gpu?.spanMs > 0 ? (ms / record.gpu.spanMs) * 1000 : null);

/** One look's summary of one action. */
export function summarize(records) {
  const pick = (read) => quartiles(records.map(read).filter((value) => typeof value === "number" && Number.isFinite(value)));
  const frames = records.reduce((total, record) => total + record.frames, 0);
  const long = records.reduce((total, record) => total + record.longFrames, 0);
  return {
    count: records.length,
    meanMs: pick((record) => record.meanMs),
    maxMs: pick((record) => record.maxMs),
    longShare: frames > 0 ? long / frames : null,
    windowServer: pick((record) => perSecond(record.gpu?.windowServerMs, record)),
    app: pick((record) => perSecond(record.gpu?.appMs, record)),
    webkitGpu: pick((record) => perSecond(record.gpu?.webkitGpuMs, record)),
    windowServerBetween: pick((record) => (record.between?.spanMs > 0 ? (record.between.windowServerMs / record.between.spanMs) * 1000 : null)),
  };
}

/** Each action's summary in each look. */
export function compare(records) {
  const actions = new Map();
  for (const record of records) {
    if (record.look !== "glass" && record.look !== "solid") continue;
    const byLook = actions.get(record.action) ?? { glass: [], solid: [] };
    byLook[record.look].push(record);
    actions.set(record.action, byLook);
  }
  return [...actions.entries()].map(([action, byLook]) => ({
    action,
    glass: summarize(byLook.glass),
    solid: summarize(byLook.solid),
  }));
}

const number = (value, digits = 1) => (value === null || value === undefined ? "—" : value.toFixed(digits));
const spread = (q, digits = 1) => (q ? `${number(q.median, digits)} (${number(q.low, digits)}–${number(q.high, digits)})` : "—");
const share = (value) => (value === null ? "—" : `${(value * 100).toFixed(1)} %`);

function table(rows) {
  const widths = rows[0].map((_, column) => Math.max(...rows.map((row) => row[column].length)));
  const line = (row) => `| ${row.map((cell, column) => cell.padEnd(widths[column])).join(" | ")} |`;
  return [line(rows[0]), `|${widths.map((width) => "-".repeat(width + 2)).join("|")}|`, ...rows.slice(1).map(line)].join("\n");
}

export function report(records) {
  const rows = [["Действие", "Вид", "Записей", "Шаг кадра, мс", "Наибольший, мс", "Длинных", "WindowServer, мс/с", "Приложение, мс/с", "GPU WebKit, мс/с"]];
  const notes = [];
  for (const { action, glass, solid } of compare(records)) {
    const name = ACTION_NAMES[action] ?? action;
    for (const [look, summary] of [["сплошной", solid], ["стекло", glass]]) {
      rows.push([
        name,
        look,
        String(summary.count),
        spread(summary.meanMs, 2),
        spread(summary.maxMs),
        share(summary.longShare),
        spread(summary.windowServer),
        spread(summary.app),
        spread(summary.webkitGpu),
      ]);
    }
    if (glass.count < FEWEST || solid.count < FEWEST) {
      notes.push(`${name}: записей меньше ${FEWEST} в одном из видов, разницы по ним не видно.`);
    }
  }
  const panel = panelSummary(records);
  const panelText = [];
  if (panel.length > 0) {
    const cell = (value) => (value ? `${number(value.median)} / ${number(value.max)}` : "—");
    const panelRows = [["Шаг открытия меню в окне меню", "Сплошной: медиана / наибольшее, мс", "Стекло: медиана / наибольшее, мс"]];
    for (const row of panel) panelRows.push([row.name, cell(row.solid), cell(row.glass)]);
    const counts = panel[0];
    panelText.push("", table(panelRows), "", `Разложение по строке бэкенда «element menu panel opened»: записей ${counts.solid?.count ?? 0} в сплошном виде и ${counts.glass?.count ?? 0} в стеклянном.`);
  }
  const between = quartiles(records.map((record) => (record.between?.spanMs > 0 ? (record.between.windowServerMs / record.between.spanMs) * 1000 : null)).filter((value) => value !== null));
  return [
    table(rows),
    "",
    `Между действиями WindowServer тратил ${spread(between)} мс GPU в секунду: это нагрузка экрана без замера, шум, на фоне которого стоят числа GPU.`,
    ...notes,
    ...panelText,
  ].join("\n");
}

function main(argv) {
  const [file, ...rest] = argv;
  if (!file) {
    console.error("node scripts/frame-cost-report.mjs <journal> [--since <ISO time>]");
    process.exit(2);
  }
  const sinceAt = rest.indexOf("--since");
  const since = sinceAt >= 0 ? rest[sinceAt + 1] ?? null : null;
  const records = parseRecords(readFileSync(file, "utf8"), since);
  if (records.length === 0) {
    console.log("В журнале нет записей замера.");
    return;
  }
  console.log(report(records));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main(process.argv.slice(2));
