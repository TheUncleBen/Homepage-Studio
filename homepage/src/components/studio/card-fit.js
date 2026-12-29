import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { publishFit } from "./card-look";
import {
  apply,
  candidates,
  ceilingOf,
  fitCard,
  fits,
  floorOf,
  LAST_RESORT,
  layout,
  relaxed,
  standsUp,
} from "./fit.mjs";
import { blocksOf, classOf, lookAt } from "./look.mjs";

const NONE = Object.freeze({});
const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

function useBox(ref) {
  const [box, setBox] = useState({ w: 0, h: 0 });
  useIsoLayoutEffect(() => {
    const node = ref.current?.closest(".studio-panel, .studio-card-preview") || ref.current?.parentElement;
    if (!node) return undefined;
    const read = () => {
      const w = Math.round(node.offsetWidth);
      const h = Math.round(node.offsetHeight);
      setBox((old) => (old.w === w && old.h === h ? old : { w, h }));
    };
    read();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(read);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return box;
}

const MAX_GROWTH = 6;
const MAX_DOUBLINGS = 10;
function neededHeight(node, base, look, blocks, counts) {
  const panel = node.closest(".studio-panel, .studio-card-preview");
  if (!panel) return 0;
  const kept = panel.style.height;
  const width = node.clientWidth;
  const extra = panel.offsetHeight - node.clientHeight;
  const floor = floorOf(look);
  const cap = ceilingOf(look);
  const fitsAt = (height, way, smallest) => {
    panel.style.height = `${height}px`;
    return Boolean(
      layout(node, way.look, way.blocks, counts, width, height - extra, smallest, Math.max(smallest, cap)),
    );
  };
  const yours = { look, blocks };
  let need = 0;
  if (!fitsAt(base, yours, floor)) {
    const auto = relaxed(look, blocks);
    const standsAt = (height) => {
      panel.style.height = `${height}px`;
      const pick = candidates(auto.look, auto.blocks, counts, width, height - extra)[0];
      apply(node, auto.blocks, pick, LAST_RESORT);
      return standsUp(node);
    };
    let high = Math.round(base * MAX_GROWTH);
    for (let i = 0; i < MAX_DOUBLINGS && !standsAt(high); i += 1) high *= 2;
    let found = null;
    for (const way of [yours, auto]) {
      for (let smallest = floor; !found && smallest >= LAST_RESORT - 0.001; smallest -= 0.05)
        if (fitsAt(high, way, smallest)) found = { way, smallest };
      if (found) break;
    }
    const test = found ? (height) => fitsAt(height, found.way, found.smallest) : standsAt;
    if (test(base)) need = 0;
    else if (found || test(high)) {
      let low = base;
      let top = high;
      for (let i = 0; i < 12 && top - low > 1; i += 1) {
        const mid = Math.round((low + top) / 2);
        if (test(mid)) top = mid;
        else low = mid;
      }
      need = top;
    } else need = high;
  }
  panel.style.height = kept;
  return need;
}

function fitAsTallAs(need, node, ...args) {
  const panel = node.closest(".studio-panel");
  if (!panel || need <= panel.offsetHeight) return fitCard(node, ...args);
  const kept = panel.style.height;
  panel.style.height = `${need}px`;
  const result = fitCard(node, ...args);
  panel.style.height = kept;
  return result;
}

export function useBlockFit(card) {
  const ref = useRef(null);
  const box = useBox(ref);
  const look = card.look;
  const effective = useMemo(
    () => (box.w && box.h ? lookAt(look || NONE, box.w, box.h) : look || NONE),
    [look, box.w, box.h],
  );
  const blocks = blocksOf(effective);
  const [drawn, setDrawn] = useState(null);
  const [tick, setTick] = useState(0);
  const report = useCallback(
    (list) => setDrawn((old) => (JSON.stringify(old) === JSON.stringify(list) ? old : list)),
    [],
  );
  const context = useMemo(() => ({ blocks, report }), [blocks, report]);
  const signature = JSON.stringify([
    effective.blocks,
    effective.arrange,
    effective.headerAt,
    effective.header,
    effective.text,
    effective.textSize,
  ]);
  const last = useRef({ key: null, clean: false, split: null });
  useIsoLayoutEffect(() => {
    const node = ref.current;
    if (!node || !box.w) return;
    const key = JSON.stringify([box, signature, drawn, card.baseHeight, card.resizing]);
    const text = node.textContent.replace(/\d/g, "0");
    if (key === last.current.key && last.current.clean && fits(node, last.current.split !== text)) return;
    const counts = Object.fromEntries(drawn || []);
    const shown = drawn ? blocks.filter((block) => Object.hasOwn(counts, block.id)) : [];
    const need = card.baseHeight ? neededHeight(node, card.baseHeight, effective, shown, counts) : 0;
    const result = fitAsTallAs(card.resizing ? 0 : need, node, effective, shown, counts);
    last.current = {
      key,
      clean: Boolean(result?.fits && !result.squeezed && !result.relaxed && !need),
      split: fits(node, true) ? null : text,
    };
    if (result)
      publishFit(card.fitId || card.id, {
        ...result,
        sizeClass: classOf(box.w, box.h),
        box,
        blocks: shown,
        look: effective,
        need,
      });
  }, [box, signature, drawn, tick, card.baseHeight, card.resizing]);
  useEffect(() => {
    const node = ref.current;
    if (!node || typeof MutationObserver === "undefined") return undefined;
    let frame = 0;
    const observer = new MutationObserver(() => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        setTick((n) => n + 1);
      });
    });
    observer.observe(node, {
      childList: true,
      characterData: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-rule", "data-highlight-level"],
    });
    let live = true;
    document.fonts?.ready?.then(() => live && setTick((n) => n + 1));
    return () => {
      live = false;
      observer.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);
  return { ref, effective, context };
}
