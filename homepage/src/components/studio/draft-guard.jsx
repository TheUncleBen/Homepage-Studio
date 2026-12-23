import { createContext, useContext, useLayoutEffect } from "react";

export const EditorDraftContext = createContext(null);

export function editorDraftChanged(original, draft) {
  try {
    return JSON.stringify(original) !== JSON.stringify(draft);
  } catch {
    return true;
  }
}

export function useEditorDraft(dirty, pending = false, discard = null) {
  const report = useContext(EditorDraftContext);
  const heading = (dirty && discard?.heading) || "";
  const description = (dirty && discard?.description) || "";
  useLayoutEffect(() => {
    report?.({
      dirty: Boolean(dirty),
      pending: Boolean(pending),
      ...(heading ? { discard: { heading, description } } : {}),
    });
  }, [report, dirty, pending, heading, description]);
  useLayoutEffect(() => () => report?.({ dirty: false, pending: false }), [report]);
}

export const editorFieldsetStyle = {
  border: 0,
  padding: 0,
  margin: 0,
  minWidth: 0,
};
