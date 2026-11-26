// The notices of failed actions of this tab (src/lib/actionFailures.ts): one
// per kind of action, each closed by its own cross. The shape is the one of
// every failure notice (DESIGN_SYSTEM.md, «Сбой после закрытия окна»): the
// title, what the failure left in the quiet tone, the error in the
// destructive tone. A note iCloud is bringing down is a state of the file,
// not a failure (SPEC_CLOUD_STORAGE.md, «Чего не делаем»): its lines are in
// the quiet tone, the percent stands on the title's line, and it has no
// cross (SPEC_EDITING.md, Л2.8).

import { dismissActionFailure, useActionFailures, type ActionFailure } from "@/lib/actionFailures";
import { NoticePanel } from "./NoticePanel";

export function ActionFailureNotices({ failures }: { failures: readonly ActionFailure[] }) {
  return (
    <>
      {failures.map((failure) => (
        <NoticePanel
          key={failure.kind}
          title={failure.title}
          aside={failure.download?.percent == null ? undefined : (
            // The count of the opening's notice, in the same place and tone
            // (DESIGN_SYSTEM.md, «Уведомления», «Счёт хода»).
            <p className="shrink-0 text-sm text-muted-foreground tabular-nums" data-action-download-percent={failure.kind}>
              {failure.download.percent}%
            </p>
          )}
          onClose={failure.download ? undefined : () => dismissActionFailure(failure.kind)}
        >
          {failure.summary && (
            <p className="text-sm text-muted-foreground" data-action-failure-summary={failure.kind}>
              {failure.summary}
            </p>
          )}
          {failure.messages.map((message, index) => failure.download ? (
            <p
              // Lines of one notice are fixed once reported.
              key={index}
              className="text-sm text-muted-foreground"
              data-action-download-notice={failure.kind}
            >
              {message}
            </p>
          ) : (
            <p
              key={index}
              className="text-sm text-destructive"
              data-action-failure-notice={failure.kind}
            >
              {message}
            </p>
          ))}
        </NoticePanel>
      ))}
    </>
  );
}

/** The notices of this tab's store, for a surface without App's stack: the
 *  tests of a component that reports a failure. */
export function ActionFailureNoticeStack() {
  return <ActionFailureNotices failures={useActionFailures()} />;
}
