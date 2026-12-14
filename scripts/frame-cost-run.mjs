// The frame cost run in the debug copy at one command (SPEC_GLASS_ROW.md,
// СР19): the copy that `bun run dev:side` keeps open goes through the
// actions the glass could slow, in the glass and in the solid look, by
// itself (src/dev/frameCostRun.ts), and gives everything back. This command
// asks the copy's dev server to start the run, prints its progress, and at
// the end the glass against the solid look over this run's records
// (frame-cost-report.mjs). Exits with 1 when the run refused, failed or did
// not give everything back; Ctrl+C stops the run, and the copy gives
// everything back before it ends.
//
//   bun run frame-cost:run [--origin http://localhost:1420]
//
// The hitch trace of Instruments (`xctrace --template 'Animation
// Hitches'`) is not taken: with the developer tools' security on its
// default, attaching to the app asks for the administrator's password in a
// system window (SPEC_GLASS_ROW.md, СР19).
import { pathToFileURL } from "node:url";
import { TextDecoder } from "node:util";
import { report, ACTION_NAMES } from "./frame-cost-report.mjs";
import { RUN_HEADER, RUN_PATH } from "./frame-cost-dev-server.mjs";

const DEFAULT_ORIGIN = "http://localhost:1420";

const LOOK_NAMES = { glass: "стекло", solid: "сплошной" };

/** Why the looks go in their order, printed with the result. */
export const ORDER_REASON =
  "Виды шли в порядке стекло, сплошной, сплошной, стекло: у каждого вида одно место на краю прогона и одно в середине, "
  + "поэтому разогрев копии и плавный рост или спад нагрузки машины ложатся на оба вида поровну и не решают сравнение.";

/** The lines of the dev server's answer, as they come. */
export async function* lines(body) {
  const decoder = new TextDecoder();
  let rest = "";
  for await (const chunk of body) {
    rest += decoder.decode(chunk, { stream: true });
    let at;
    while ((at = rest.indexOf("\n")) >= 0) {
      const line = rest.slice(0, at).trim();
      rest = rest.slice(at + 1);
      if (line) yield JSON.parse(line);
    }
  }
  if (rest.trim()) yield JSON.parse(rest);
}

/** What the person reads at the end: the result, what was left out and
 *  whether the copy is as it was. Returns the text and the exit code. */
export function summary(done, records) {
  const out = [];
  if (records.length > 0) {
    out.push(report(records), "", ORDER_REASON);
  }
  const excluded = done.excluded ?? [];
  if (excluded.length > 0) {
    out.push("", "Не замерялось:");
    for (const item of excluded) out.push(`- ${ACTION_NAMES[item.action] ?? item.action}: ${item.reason}.`);
  }
  out.push("", "Пропущенные кадры по трассе Instruments не записаны: подключение к процессу копии спрашивает пароль администратора в системном окне, пока не выполнено `sudo DevToolsSecurity -enable`.");
  const restored = done.restored ?? [];
  if (restored.length > 0) {
    out.push("", "Вернуть как было не удалось:");
    for (const problem of restored) out.push(`- ${problem}`);
  } else if (done.material) {
    out.push("", `Копия возвращена как была: вид «${LOOK_NAMES[done.material] ?? done.material}», лента на прежнем месте, окна и меню закрыты.`);
  }
  if (done.focusNote) out.push("", done.focusNote);
  if (done.error) out.push("", `Прогон не закончен: ${done.error}.`);
  if (typeof done.seconds === "number") out.push("", `Прогон шёл ${done.seconds} с.`);
  return { text: out.join("\n"), code: done.ok ? 0 : 1 };
}

async function main(argv) {
  const originAt = argv.indexOf("--origin");
  const origin = originAt >= 0 ? argv[originAt + 1] : DEFAULT_ORIGIN;
  const controller = new globalThis.AbortController();
  process.once("SIGINT", () => {
    console.error("\nОстанавливаю: копия возвращает всё на место.");
    controller.abort();
  });
  let response;
  try {
    response = await fetch(`${origin}${RUN_PATH}`, {
      method: "POST",
      headers: { [RUN_HEADER]: "run" },
      signal: controller.signal,
    });
  } catch (error) {
    console.error(`Отладочная копия не отвечает на ${origin}: ${error.cause?.code ?? error.message}. Запустите \`bun run dev:side\`.`);
    process.exit(1);
  }
  if (!response.ok || !response.body) {
    console.error(`Сервер разработки ответил ${response.status}: в этой копии нет замера. Нужна отладочная сборка (\`bun run dev:side\`).`);
    process.exit(1);
  }
  const records = [];
  try {
    for await (const line of lines(response.body)) {
      if (line.type === "refused") {
        console.error("Прогон не начат:");
        for (const reason of line.reasons) console.error(`- ${reason}`);
        process.exit(1);
      }
      if (line.type === "start") {
        const meta = line.meta ?? {};
        console.log(`Прогон начат. Тема ${meta.theme}, движение ${meta.motion}, окно ${meta.width}×${meta.height}, масштаб ${meta.scale}, меню ${meta.menus === "window" ? "отдельным окном" : "на странице"}, вид элемента ${meta.elementView === "peek" ? "окно" : "полная страница"}.`);
        console.log("Окно копии занято около двух минут; Ctrl+C останавливает прогон.");
      } else if (line.type === "progress") {
        console.log(`  ${line.line}`);
      } else if (line.type === "record") {
        records.push(line.record);
      } else if (line.type === "done") {
        const { text, code } = summary(line, records);
        console.log(`\n${text}`);
        process.exit(code);
      }
    }
  } catch (error) {
    if (controller.signal.aborted) {
      console.error("Команда прервана; прогон в копии остановлен.");
      process.exit(1);
    }
    throw error;
  }
  console.error("Сервер разработки закрыл ответ до конца прогона: копия перезапустилась или остановилась.");
  process.exit(1);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main(process.argv.slice(2));
