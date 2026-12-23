import {
  clampRect,
  columnsOfPage,
  freePageName,
  intersects,
  pageBoard,
  pageOf,
  pagesOf,
  unitsForBoard,
} from "./geometry.mjs";
import { SIZE_COLUMNS, sizeUnits } from "./layouts.mjs";

// Merges an arrangement draft onto a board someone else saved meanwhile.
// base: the saved board the draft started from; mine: the draft; theirs: the
// board saved since. What the draft changed itself (a panel's place, size,
// page, look; a stack; a page) is made again on theirs, as if it had been
// changed there: what only gave way to it follows theirs and gives way
// again, and what theirs deleted or took to another page stays that way.

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const byId = (list = []) => new Map(list.map((item) => [item.id, item]));
// The draft's value where it changed one, theirs otherwise.
const pick = (before, own, their) => (same(own, before) ? their : own);
const stackIds = (board) => new Map(board.stacks.flatMap((stack) => stack.panelIds.map((id) => [id, stack.id])));

export function rebaseBoard(base, mine, theirs) {
  if (!theirs) return mine;
  if (!mine || !base) return theirs;
  const pages = mergePages(base, mine, theirs);
  const pageIds = new Set(pages.map((page) => page.id));
  const basePanels = byId(base.panels);
  const minePanels = byId(mine.panels);
  const theirPanels = byId(theirs.panels);
  const pageFor = (before, own, their) => {
    const page = pageOf(theirs, their);
    const wanted = before && own ? pick(pageOf(base, before), pageOf(mine, own), page) : page;
    if (pageIds.has(wanted)) return wanted;
    if (pageIds.has(page)) return page;
    // On a page this draft deleted: it goes where the others went.
    const moved = mine.panels.find((item) => {
      const was = basePanels.get(item.id);
      return was && pageOf(base, was) === page && pageIds.has(pageOf(mine, item));
    });
    return moved ? pageOf(mine, moved) : pages[0].id;
  };

  const baseStackOf = stackIds(base);
  const mineStackOf = stackIds(mine);
  const theirStackOf = stackIds(theirs);
  // Deleted, stacked elsewhere, unstacked or moved to another page by theirs.
  const lost = (id, stackId) => {
    const panel = theirPanels.get(id);
    if (!panel) return true;
    if (theirStackOf.get(id) === stackId) return false;
    const before = basePanels.get(id);
    return (
      theirStackOf.get(id) !== baseStackOf.get(id) || Boolean(before && pageOf(base, before) !== pageOf(theirs, panel))
    );
  };
  const baseStacks = byId(base.stacks);
  const mineStacks = byId(mine.stacks);
  const theirStacks = byId(theirs.stacks);
  const added = mine.stacks.filter(
    (stack) => !baseStacks.has(stack.id) && !theirStacks.has(stack.id) && pageIds.has(pageOf(mine, stack)),
  );
  const stacks = [];
  const stackOf = new Map();
  for (const stack of [...theirs.stacks, ...added]) {
    const before = baseStacks.get(stack.id);
    let own = mineStacks.get(stack.id);
    const stayed = before && pageOf(base, before) === pageOf(theirs, stack);
    if (stayed && !own) continue;
    const playback = own ? pick(before?.playback, own.playback, stack.playback) : stack.playback;
    if (before && own && !stayed && pageOf(base, before) === pageOf(mine, own)) own = undefined;
    const known = before?.panelIds ?? [];
    const members =
      own && !same(own.panelIds, known)
        ? [...own.panelIds, ...stack.panelIds.filter((id) => !own.panelIds.includes(id) && !known.includes(id))]
        : stack.panelIds;
    const panelIds = members.filter((id) => !lost(id, stack.id) && !stackOf.has(id));
    // Left with one, that widget stands on its own.
    if (panelIds.length < 2) continue;
    const next = {
      ...stack,
      panelIds,
      pageId: theirStacks.has(stack.id) ? pageFor(before, own, stack) : pageOf(mine, stack),
      playback,
    };
    stacks.push(next);
    for (const id of panelIds) stackOf.set(id, next);
  }

  const fitted = (rect, pageId) => clampRect(rect, columnsOfPage(pages.find((page) => page.id === pageId)));
  const panels = theirs.panels.map((panel) => {
    const before = basePanels.get(panel.id);
    const own = before && minePanels.get(panel.id);
    const pageId = stackOf.get(panel.id)?.pageId ?? pageFor(before, mineStackOf.has(panel.id) ? undefined : own, panel);
    if (!own) return { ...panel, pageId, rect: fitted(panel.rect, pageId) };
    const { look, behaviour, ...rest } = panel;
    return {
      ...rest,
      pageId,
      rect: fitted(pick(before.rect, own.rect, panel.rect), pageId),
      ...lookOf({
        look: pick(before.look, own.look, look),
        behaviour: pick(before.behaviour, own.behaviour, behaviour),
      }),
    };
  });

  const next = { ...theirs, pages, panels, stacks };
  const { rects } = placeUnits(base, mine, theirs, next, "desktop");
  const place = (unit) => (rects.has(unit.id) ? { ...unit, rect: rects.get(unit.id) } : unit);
  next.panels = panels.map(place);
  next.stacks = stacks.map(place);
  if (!same(mine.looks, base.looks)) next.looks = mine.looks;
  // A tablet or phone layout this draft arranged, or let follow desktop
  // again; the server places anything without a place on it.
  const pageIn = (board) =>
    new Map(pagesOf(board).flatMap(({ id }) => unitsForBoard(pageBoard(board, id)).map((unit) => [unit.id, id])));
  for (const size of ["tablet", "phone"]) {
    const mineChanged = !same(mine.layouts?.[size], base.layouts?.[size]);
    const layouts = { ...next.layouts };
    const placed = mineChanged && mine.layouts?.[size] ? placeUnits(base, mine, theirs, next, size) : null;
    if (placed?.arranged) layouts[size] = Object.fromEntries(placed.rects);
    else if (mineChanged && !mine.layouts?.[size]) delete layouts[size];
    else if (layouts[size]) {
      // Theirs' arrangement stands. What went to another page keeps its place
      // when that is free there, else the server puts it at the end.
      const [was, now] = [pageIn(theirs), pageIn(next)];
      const stored = { ...layouts[size] };
      for (const id of Object.keys(stored)) {
        if (!now.has(id) || was.get(id) === now.get(id)) continue;
        const taken = ([other, rect]) =>
          other !== id && now.has(other) && now.get(other) === now.get(id) && intersects(stored[id], rect);
        if (Object.entries(stored).some(taken)) delete stored[id];
      }
      layouts[size] = stored;
    } else continue;
    if (Object.keys(layouts).length) next.layouts = layouts;
    else delete next.layouts;
  }
  return next;
}

function mergePages(base, mine, theirs) {
  if (same(mine.pages, base.pages)) return pagesOf(theirs);
  const before = byId(pagesOf(base));
  const own = byId(pagesOf(mine));
  const their = byId(pagesOf(theirs));
  const shared = (keys, other) => [...keys].filter((id) => other.has(id));
  let ids = new Set([...own.keys(), ...their.keys()]);
  // The draft left the order alone: theirs', with the draft's new pages after the page they follow.
  if (same(shared(own.keys(), before), shared(before.keys(), own))) {
    ids = [...their.keys()];
    [...own.keys()].forEach((id, index, list) => {
      if (before.has(id) || their.has(id)) return;
      const at = ids.indexOf(list[index - 1]);
      ids.splice(index && at < 0 ? ids.length : at + 1, 0, id);
    });
  }
  const pages = [...ids]
    .filter((id) => !before.has(id) || (own.has(id) && their.has(id)))
    .map((id) => {
      const [was, page, now] = [before.get(id), own.get(id), their.get(id)];
      if (!was || !page || !now) return page ?? now;
      const keys = Object.keys({ ...now, ...page });
      const merged = keys.map((key) => [key, pick(was[key], page[key], now[key])]);
      return Object.fromEntries(merged.filter(([, value]) => value !== undefined));
    });
  // Each side deleted the pages the other kept: theirs stay.
  if (!pages.length) return pagesOf(theirs);
  // A name theirs gave another page meanwhile can't be used twice.
  const names = (id) => pages.filter((page) => page.id !== id).map((page) => page.name.toLocaleLowerCase());
  return pages.map((page) => {
    const now = their.get(page.id);
    if (now?.name === page.name || !names(page.id).includes(page.name.toLocaleLowerCase())) return page;
    return { ...page, name: now?.name ?? freePageName({ pages }, page.name) };
  });
}

// Every unit's page and rectangle on one size.
const placesOn = (board, size) =>
  new Map(
    pagesOf(board).flatMap(({ id: pageId }) =>
      sizeUnits(pageBoard(board, pageId), size).map(({ id, rect }) => [id, { pageId, rect }]),
    ),
  );

// The rectangles of the merged board on one size: what the draft placed comes
// first, and the rest moves down where it is in the way (as moveUnit does).
function placeUnits(base, mine, theirs, merged, size) {
  const before = placesOn(base, size);
  const their = placesOn(theirs, size);
  const changed = [...placesOn(mine, size)].filter(([id, place]) => !same(place, before.get(id)));
  // Only moved down, out of the way of something else the draft placed.
  const gaveWay = ([id, { pageId, rect }]) => {
    const was = before.get(id);
    return (
      was?.pageId === pageId &&
      rect.y > was.rect.y &&
      same({ ...rect, y: 0 }, { ...was.rect, y: 0 }) &&
      changed.some(
        ([other, by]) =>
          other !== id && by.pageId === pageId && by.rect.y + by.rect.h === rect.y && intersects(was.rect, by.rect),
      )
    );
  };
  const own = new Map(changed.filter((entry) => !gaveWay(entry)));
  const columns = new Map(merged.pages.map((page) => [page.id, SIZE_COLUMNS[size] ?? columnsOfPage(page)]));
  const units = merged.pages.flatMap(({ id: pageId }) =>
    unitsForBoard(pageBoard(merged, pageId)).map(({ id, rect }) => {
      const place = own.get(id)?.pageId === pageId ? own.get(id) : null;
      const at = place ?? their.get(id) ?? (size === "desktop" ? { rect } : null);
      return {
        id,
        pageId,
        first: Boolean(place) || !their.has(id),
        rect: at && clampRect(at.rect, columns.get(pageId)),
      };
    }),
  );
  const placed = [];
  units
    .filter((unit) => unit.rect)
    .sort((a, b) => Number(b.first) - Number(a.first) || a.rect.y - b.rect.y || a.rect.x - b.rect.x)
    .forEach((unit) => {
      const inTheWay = () =>
        placed.filter((other) => other.pageId === unit.pageId && intersects(unit.rect, other.rect));
      for (let others = inTheWay(); others.length; others = inTheWay())
        unit.rect = { ...unit.rect, y: Math.max(...others.map(({ rect }) => rect.y + rect.h)) };
      placed.push(unit);
    });
  return {
    rects: new Map(placed.map(({ id, rect }) => [id, rect])),
    arranged: placed.some(({ id, pageId }) => own.get(id)?.pageId === pageId),
  };
}

function lookOf(panel) {
  const out = {};
  if (panel.look) out.look = panel.look;
  if (panel.behaviour) out.behaviour = panel.behaviour;
  return out;
}
