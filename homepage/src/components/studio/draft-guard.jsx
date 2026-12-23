import { createContext, useContext, useId, useLayoutEffect } from "react";

export const EditorDraftContext = createContext(null);
export const EditorLeaveContext = createContext((action) => action());

export function editorDraftChanged(original, draft) {
  try {
    return JSON.stringify(original) !== JSON.stringify(draft);
  } catch {
    return true;
  }
}

const drafts = new WeakMap();
function reportDraft(report, id, draft) {
  if (!report) return;
  const held = drafts.get(report) ?? new Map();
  drafts.set(report, held);
  if (draft) held.set(id, draft);
  else held.delete(id);
  const all = [...held.values()];
  const discard = all.find((item) => item.discard)?.discard;
  report({
    dirty: all.some((item) => item.dirty),
    pending: all.some((item) => item.pending),
    ...(discard ? { discard } : {}),
  });
}

export function useEditorDraft(dirty, pending = false, discard = null) {
  const report = useContext(EditorDraftContext);
  const id = useId();
  const heading = (dirty && discard?.heading) || "";
  const description = (dirty && discard?.description) || "";
  useLayoutEffect(() => {
    reportDraft(report, id, {
      dirty: Boolean(dirty),
      pending: Boolean(pending),
      ...(heading ? { discard: { heading, description } } : {}),
    });
  }, [report, id, dirty, pending, heading, description]);
  useLayoutEffect(() => () => reportDraft(report, id, null), [report, id]);
}

export const editorFieldsetStyle = {
  border: 0,
  padding: 0,
  margin: 0,
  minWidth: 0,
};
