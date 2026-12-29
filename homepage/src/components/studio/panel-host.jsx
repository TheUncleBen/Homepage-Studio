import { useContext, useEffect, useLayoutEffect, useMemo, useRef } from "react";

import { readable } from "./appearance.mjs";
import CardBackground, { backgroundSource } from "./card-background";
import { useCardHistory } from "./card-chart";
import {
  CardLookContext,
  fillColours,
  publishFit,
  resolvedBehaviour,
  resolvedLook,
  useCardFit,
  useCardTheme,
  useLogoColour,
  widgetFields,
} from "./card-look";
import Freshness from "./freshness";
import { COLUMNS, GAP, rowHeight } from "./geometry.mjs";
import { touchesNativeContent, useLongPress, useStackGestures } from "./gestures";
import StudioIcon from "./icons";
import { REFRESH_MS, ruleLevel } from "./look.mjs";
import { resolveNativePanel } from "./native-adapter.mjs";
import NativePanel from "./native-panel";

import { SettingsContext } from "utils/contexts/settings";

const iconOf = (resolved) => resolved?.service?.icon || resolved?.bookmark?.icon || null;

export function useCardPresentation(panel, data, onEdit, onFullView) {
  const settings = useContext(SettingsContext)?.settings;
  const look = useMemo(() => resolvedLook(settings, panel), [settings, panel]);
  const behaviour = useMemo(() => resolvedBehaviour(settings, panel), [settings, panel]);
  const resolved = useMemo(() => resolveNativePanel(panel, data), [panel, data]);
  const theme = useCardTheme();
  const wantsLogo = (look.fill === "tint" || look.fill === "solid") && look.colour === "logo";
  const logoColour = useLogoColour(iconOf(resolved), wantsLogo);
  const colours = useMemo(() => fillColours(look, logoColour, theme), [look, logoColour, theme]);
  const history = useCardHistory(panel, look);
  const latest = history?.latest?.values;
  const ruleAlert = (look.values || []).some((value) => ruleLevel(value.rules, latest?.[value.field]) === "problem");
  const card = useMemo(
    () => ({
      id: panel.id,
      kind: panel.kind,
      look,
      values: look.values,
      header: look.header,
      description: look.description,
      status: look.status,
      statusCheck: behaviour.status,
      errors: behaviour.errors,
      target: behaviour.target,
      refreshMs: REFRESH_MS[behaviour.refresh],
      onFix: onEdit ? (section) => onEdit(panel, typeof section === "string" ? { section } : undefined) : undefined,
      title: panel.title,
      reportFields: (fields) => widgetFields.set(panel.id, fields),
      history,
      ruleAlert,
      onFullView: onFullView ? (chart) => onFullView(panel, chart) : undefined,
    }),
    [panel, look, behaviour, onEdit, onFullView, history, ruleAlert],
  );
  const pictured =
    (look.fill === "picture" || look.fill === "pattern") && Boolean(backgroundSource(look.background, theme));
  const backdrop = pictured ? <CardBackground background={look.background} tokens={theme} /> : null;
  const attributes = {
    "data-fill": colours || pictured ? look.fill : "plain",
    "data-edge": look.edge,
    "data-corners": look.corners,
    "data-numbers": look.numbers,
    "data-align": look.align,
  };
  const colourStyle = colours
    ? {
        "--card-fill": colours.fill,
        "--card-ink": colours.ink,
        "--card-muted": colours.muted,
        ...Object.fromEntries(
          ["good", "warn", "problem"]
            .filter((name) => theme[`${name}-text`])
            .map((name) => [`--card-${name}`, readable(theme[`${name}-text`], [colours.fill])]),
        ),
      }
    : {};
  return { look, behaviour, colours, card, attributes, colourStyle, backdrop };
}

export function CardPreview({ panel, data, override, grid = {}, children, renderNative: RenderNative = NativePanel }) {
  const { card, attributes, colourStyle, backdrop } = useCardPresentation(panel, data, undefined);
  const rect = panel.rect || { w: 6, h: 4 };
  const { width = 1200, gap = GAP, columns = COLUMNS } = grid;
  const column = (width - (columns - 1) * gap) / columns;
  const base = Math.min(rect.h * rowHeight(width, columns, gap) + (rect.h - 1) * gap, 520);
  const need = useCardFit(`preview:${panel.id}`)?.need || 0;
  const size = {
    width: `min(100%, ${Math.round(rect.w * column + (rect.w - 1) * gap)}px)`,
    height: Math.max(base, need),
  };
  return (
    <section
      className="studio-panel studio-card-preview"
      data-panel-kind={panel.kind}
      aria-label={`Preview of ${panel.title}`}
      style={{ ...colourStyle, ...size }}
      {...attributes}
    >
      <div className="studio-panel-slide">
        {backdrop}
        <div className="studio-native-content" inert>
          <CardLookContext.Provider
            value={{ ...card, reportFields: undefined, fitId: `preview:${panel.id}`, baseHeight: base, editing: true }}
          >
            <RenderNative panel={panel} data={data} override={override} />
          </CardLookContext.Provider>
        </div>
      </div>
      {children}
    </section>
  );
}

const SCROLLS = new Set(["kubernetes", "longhorn", "picture", "spacer"]);

export default function PanelHost({
  panel,
  data,
  rect,
  stack,
  active = true,
  selected,
  editing,
  busy = false,
  overlayOpen = false,
  stale = false,
  saved = false,
  moving,
  reducedMotion,
  controller,
  dragOffset = 0,
  onStackDrag,
  onManual,
  onEdit,
  onFullView,
  canEdit = true,
  onSelect,
  onManipulate,
  onUnitKey,
  onLongPress,
  onInvestigate,
  renderNative: RenderNative = NativePanel,
  toolsShown = false,
  offLayout = false,
  override = null,
  baseHeight,
  resizing = false,
}) {
  const investigable = Boolean(onInvestigate) && !editing;
  const nativeContent = useRef(null);
  const slide = useRef(null);
  const presentation = useCardPresentation(panel, data, canEdit ? onEdit : undefined, onFullView);
  const { attributes, colourStyle, backdrop } = presentation;
  const card = useMemo(
    () =>
      baseHeight || editing
        ? {
            ...presentation.card,
            ...(baseHeight ? { baseHeight } : {}),
            ...(editing ? { editing: true } : {}),
            ...(resizing ? { resizing: true } : {}),
          }
        : presentation.card,
    [presentation.card, baseHeight, editing, resizing],
  );
  const previousPresentation = useRef(null);
  const slideAnimation = useRef(null);
  const playback = controller?.();
  const press = useLongPress({
    disabled: busy || overlayOpen || Boolean(stack) || !onLongPress,
    accepts: (event) => !event.target.closest("button,input"),
    onLongPress: (pointer) => onLongPress?.(panel.id, pointer),
  });
  useEffect(() => {
    if (!playback || !active) return undefined;
    const reason = `embedded-focus:${panel.id}`;
    let listening = true;
    const update = () => {
      if (!listening) return;
      const focused = document.activeElement;
      playback.setBlocked(reason, focused?.tagName === "IFRAME" && nativeContent.current?.contains(focused));
    };
    const afterFocus = () => queueMicrotask(update);
    window.addEventListener("blur", afterFocus);
    window.addEventListener("focus", afterFocus);
    document.addEventListener("focusin", afterFocus);
    update();
    return () => {
      listening = false;
      window.removeEventListener("blur", afterFocus);
      window.removeEventListener("focus", afterFocus);
      document.removeEventListener("focusin", afterFocus);
      playback.setBlocked(reason, false);
    };
  }, [playback, active, panel.id]);
  const gestures = useStackGestures({
    controller,
    disabled: editing || busy || overlayOpen || !stack,
    onDrag: onStackDrag,
    onManual,
  });
  const bodyHeld = useRef(0);
  const bodyPress = useLongPress({
    disabled: busy || overlayOpen || !onLongPress,
    accepts: (event) =>
      event.pointerType === "touch" &&
      !event.target.closest(".studio-panel-header,.studio-resize-handle") &&
      !touchesNativeContent(event),
    onLongPress: (pointer) => {
      bodyHeld.current = Date.now();
      onLongPress?.(stack ? stack.id : panel.id, pointer);
    },
  });
  const grows = panel.kind === "informationWidget" && !SCROLLS.has(panel.nativeLocator?.type);
  useLayoutEffect(() => {
    const element = nativeContent.current;
    if (!element || typeof ResizeObserver === "undefined") return undefined;
    const naturalHeight = () => {
      const { style } = element;
      const kept = { height: style.height, minHeight: style.minHeight, flex: style.flex };
      const { scrollTop } = element;
      style.height = "0px";
      style.minHeight = "0px";
      style.flex = "none";
      const height = element.scrollHeight;
      style.height = kept.height;
      style.minHeight = kept.minHeight;
      style.flex = kept.flex;
      element.scrollTop = scrollTop;
      return height;
    };
    let asked = 0;
    const update = () => {
      if (element.scrollWidth > element.clientWidth + 1) element.dataset.studioScrollX = "";
      else delete element.dataset.studioScrollX;
      if (element.scrollHeight > element.clientHeight + 1) element.dataset.studioScrollY = "";
      else delete element.dataset.studioScrollY;
      if (!grows || element.querySelector(".studio-card")) return;
      const box = element.closest(".studio-panel");
      if (!box) return;
      const need = Math.ceil(box.offsetHeight - element.clientHeight + naturalHeight());
      if (Math.abs(need - asked) <= 1) return;
      asked = need;
      publishFit(panel.id, { need, fits: need <= box.offsetHeight + 1 });
    };
    const observer = new ResizeObserver(update);
    observer.observe(element);
    [...element.children].forEach((child) => observer.observe(child));
    const children =
      typeof MutationObserver === "undefined"
        ? null
        : new MutationObserver(() => {
            [...element.children].forEach((child) => observer.observe(child));
            update();
          });
    children?.observe(element, { childList: true });
    update();
    return () => {
      observer.disconnect();
      children?.disconnect();
    };
  }, [panel.id, grows]);
  const duration =
    reducedMotion || stack?.playback.transition === "none" ? 0 : (stack?.playback.transitionDurationMs ?? 250);
  const style = {
    ...rect,
    "--studio-slide-duration": `${duration}ms`,
    ...colourStyle,
  };
  const memberIndex = stack?.panelIds.indexOf(panel.id) ?? 0;
  const snapshot = playback?.getSnapshot();
  const activeIndex = snapshot?.activeIndex ?? 0;
  const direction =
    snapshot?.previousId === panel.id && snapshot.direction ? -snapshot.direction : memberIndex < activeIndex ? -1 : 1;
  const translation =
    stack?.playback.transition === "vertical" ? `translateY(${direction * 100}%)` : `translateX(${direction * 100}%)`;
  let translate = !active && stack && !["none", "fade"].includes(stack.playback.transition) ? translation : "none";
  const nextIndex = stack ? (activeIndex + 1) % stack.panelIds.length : 0;
  const previousIndex = stack ? (activeIndex - 1 + stack.panelIds.length) % stack.panelIds.length : 0;
  const neighbor =
    stack &&
    dragOffset &&
    ((dragOffset < 0 && memberIndex === nextIndex && (snapshot?.loop || activeIndex < stack.panelIds.length - 1)) ||
      (dragOffset > 0 && memberIndex === previousIndex && (snapshot?.loop || activeIndex > 0)));
  const presented = active || Boolean(neighbor);
  if (stack && dragOffset)
    translate = `translateX(${dragOffset + (active ? 0 : dragOffset < 0 ? rect.width : -rect.width)}px)`;
  useLayoutEffect(() => {
    const previous = previousPresentation.current;
    const interrupted =
      slideAnimation.current?.playState === "running" ? getComputedStyle(slide.current).transform : null;
    if (previous?.active !== active || previous?.stackId !== stack?.id || dragOffset || !duration) {
      slideAnimation.current?.cancel();
      slideAnimation.current = null;
    }
    if (
      previous &&
      active !== previous.active &&
      previous?.stackId === stack?.id &&
      snapshot?.direction &&
      duration &&
      ["horizontal", "vertical"].includes(stack?.playback.transition)
    ) {
      const from =
        interrupted ||
        (previous.dragOffset
          ? `translateX(${previous.dragOffset + (active ? (previous.dragOffset < 0 ? rect.width : -rect.width) : 0)}px)`
          : active
            ? `${stack.playback.transition === "vertical" ? "translateY" : "translateX"}(${snapshot.direction * 100}%)`
            : "none");
      slideAnimation.current = slide.current?.animate?.(
        [{ transform: from }, { transform: active ? "none" : translation }],
        {
          duration,
          easing: "cubic-bezier(0.2, 0.8, 0.2, 1)",
        },
      );
    }
    previousPresentation.current = { active, dragOffset, stackId: stack?.id };
  }, [
    active,
    dragOffset,
    duration,
    rect.width,
    snapshot?.direction,
    stack?.id,
    stack?.playback.transition,
    translation,
  ]);
  useEffect(() => () => slideAnimation.current?.cancel(), []);
  return (
    <section
      className={`studio-panel${stack ? " studio-stacked-panel" : ""}${selected ? " studio-selected" : ""}${toolsShown ? " studio-tools-shown" : ""}${moving ? " studio-moving" : ""}${!presented ? " studio-inactive" : ""}${!active ? " studio-noninteractive" : ""}${offLayout ? " studio-off-layout" : ""}${investigable ? " studio-investigable" : ""}`}
      data-panel-id={panel.id}
      data-panel-kind={panel.kind}
      {...attributes}
      data-stack-id={stack?.id}
      aria-label={panel.title}
      aria-hidden={!active || undefined}
      inert={!active}
      style={style}
      {...gestures}
      onPointerDown={(event) => {
        gestures.onPointerDown(event);
        bodyPress.onPointerDown(event);
      }}
      onPointerMove={(event) => {
        gestures.onPointerMove(event);
        bodyPress.onPointerMove(event);
      }}
      onPointerUp={(event) => {
        bodyPress.onPointerUp(event);
        gestures.onPointerUp(event);
      }}
      onPointerCancel={(event) => {
        bodyPress.onPointerCancel(event);
        gestures.onPointerCancel(event);
      }}
      onContextMenu={(event) => {
        if (Date.now() - bodyHeld.current < 1500) return event.preventDefault();
        if (event.defaultPrevented || busy || !onLongPress || event.target.closest("input,textarea,select")) return;
        event.preventDefault();
        onLongPress(stack ? stack.id : panel.id, { clientX: event.clientX, clientY: event.clientY });
      }}
    >
      <div
        ref={slide}
        className="studio-panel-slide"
        style={{
          opacity: presented ? 1 : 0,
          transform: translate,
          transition: dragOffset ? "none" : undefined,
        }}
      >
        {backdrop}
        {!stack && editing && (
          <label className="studio-select-target studio-select-corner">
            <input
              type="checkbox"
              className="studio-select-input"
              aria-label={`Select ${panel.title}`}
              checked={Boolean(selected)}
              disabled={busy}
              onChange={() => onSelect(panel.id)}
            />
            <span className="studio-select-box" aria-hidden="true">
              <StudioIcon name="check" size={13} />
            </span>
          </label>
        )}
        {!stack && editing && (
          <header
            className="studio-panel-header"
            onPointerDown={press.onPointerDown}
            onPointerMove={press.onPointerMove}
            onPointerUp={press.onPointerUp}
            onPointerCancel={press.onPointerCancel}
            onContextMenu={(event) => {
              press.cancel();
              if (busy || !onLongPress) return;
              event.preventDefault();
              onLongPress?.(panel.id, { clientX: event.clientX, clientY: event.clientY });
            }}
          >
            <span className="studio-panel-title studio-sr-only">
              <small>{panel.group || (panel.kind === "informationWidget" ? "Information" : "Dashboard")}</small>
              <strong>{panel.title}</strong>
            </span>
            {editing && (
              <>
                <button
                  className="studio-icon-button studio-move-handle"
                  disabled={busy}
                  aria-label={`Move ${panel.title}. Use arrow keys; Shift and arrow keys resize.`}
                  title="Drag to move · arrows to move · Shift + arrows to resize"
                  onPointerDown={(event) => onManipulate(event, panel.id, "move")}
                  onKeyDown={(event) => onUnitKey(event, panel.id)}
                >
                  <StudioIcon name="grip" />
                </button>
                {canEdit && (
                  <button
                    className="studio-icon-button"
                    disabled={busy}
                    aria-label={`Edit ${panel.title}`}
                    onClick={() => onEdit(panel)}
                  >
                    <StudioIcon name="edit" />
                  </button>
                )}
              </>
            )}
          </header>
        )}
        <div
          ref={nativeContent}
          className="studio-native-content"
          inert={stale}
          aria-hidden={stale || undefined}
          style={{ visibility: stale ? "hidden" : undefined }}
          onFocusCapture={() => controller?.()?.setBlocked("content-focus", true)}
          onBlurCapture={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) controller?.()?.setBlocked("content-focus", false);
          }}
        >
          <CardLookContext.Provider value={card}>
            <RenderNative panel={panel} data={data} {...(override ? { override } : {})} />
          </CardLookContext.Provider>
        </div>
        {investigable && (
          <button
            type="button"
            className="studio-icon-button studio-investigate-button"
            disabled={busy}
            aria-label={`Investigate ${panel.title}`}
            title="Investigate"
            onClick={() => onInvestigate(panel)}
            onFocus={() => controller?.()?.setBlocked("content-focus", true)}
            onBlur={() => controller?.()?.setBlocked("content-focus", false)}
          >
            <StudioIcon name="pulse" />
          </button>
        )}
        {!editing && !stale && <Freshness panelId={panel.id} title={panel.title} />}
        {stale && (
          <div
            className="studio-panel-placeholder studio-panel-refresh"
            style={{
              position: "absolute",
              inset: stack ? "16px 15px 26px" : "56px 15px 16px",
              minHeight: 0,
            }}
          >
            <strong>{saved ? "Changes saved" : "Updating content"}</strong>
            <p>Waiting for refreshed widget data.</p>
          </div>
        )}
        {editing && !stack && (
          <button
            className="studio-resize-handle"
            disabled={busy}
            aria-label={`Resize ${panel.title}. Use arrow keys.`}
            title="Drag to resize · arrow keys"
            onPointerDown={(event) => onManipulate(event, panel.id, "resize")}
            onKeyDown={(event) => onUnitKey(event, panel.id, "resize")}
          >
            <StudioIcon name="resize" size={16} />
          </button>
        )}
      </div>
    </section>
  );
}
