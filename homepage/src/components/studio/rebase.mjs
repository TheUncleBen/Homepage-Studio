import {
  clampRect,
  columnsOfPage,
  freePageName,
  intersects,
  MAX_PAGES,
  pageBoard,
  pageOf,
  pagesOf,
  unitsForBoard,
  unitTitle,
} from "./geometry.mjs";
import { SIZE_COLUMNS, SIZES, sizeUnits } from "./layouts.mjs";

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const byId = (list = []) => new Map(list.map((item) => [item.id, item]));
const pick = (before, own, their) => (same(own, before) ? their : own);
const stackIds = (board) => new Map(board.stacks.flatMap((stack) => stack.panelIds.map((id) => [id, stack.id])));

export function addLeftOut(list, entries) {
  for (const entry of entries)
    if (!list.some((item) => item.kind === entry.kind && item.id === entry.id && item.name === entry.name))
      list.push(entry);
  return list;
}

export function leftOutNotices(list) {
  const named = (kind) => list.filter((item) => item.kind === kind).map((item) => `“${item.name}”`);
  const changed = named("changed");
  const held = new Set(list.filter((item) => item.kind === "page").map((item) => item.id));
  return [
    changed.length === 1 &&
      `Saved, except 1 change. Someone else changed ${changed[0]} first. Check it and make your change again.`,
    changed.length > 1 &&
      `Saved, except ${changed.length} changes. Someone else changed these first: ${changed.slice(0, -1).join(", ")} and ${changed.at(-1)}. Check them and make your changes again.`,
    ...named("name").map(
      (name) => `Saved, except the new name ${name}. Another page already uses it. Choose a different name.`,
    ),
    ...list
      .filter((item) => item.kind === "renamed" && !held.has(item.id))
      .map((item) => `“${item.name}” is already in use. This page was saved as “${item.to}”.`),
    ...list
      .filter((item) => item.kind === "widget-renamed")
      .map((item) => `“${item.name}” is already in use. This widget was saved as “${item.to}”.`),
    ...named("size").map(
      (name) =>
        `Saved, except the new size of ${name}. It no longer fits beside a widget someone else moved. Resize it again.`,
    ),
    ...named("page").map(
      (name) =>
        `Saved, except the new page ${name}. This dashboard already has ${MAX_PAGES} pages, the most allowed. Delete a page, then save again.`,
    ),
  ].filter(Boolean);
}

function stackChanged(from, to, id) {
  const was = from.stacks.find((stack) => stack.id === id);
  const now = to.stacks.find((stack) => stack.id === id);
  if (!was || !now) return was !== now;
  const left = byId(to.panels);
  if (
    pageOf(from, was) !== pageOf(to, now) ||
    !same(was.playback, now.playback) ||
    !same(
      was.panelIds.filter((panelId) => left.has(panelId)),
      now.panelIds,
    )
  )
    return true;
  return SIZES.some(
    (size) =>
      arrangedOn(from, to, size) &&
      sameColumns([from, to], pageOf(to, now), size) &&
      placedIn(placesOn(from, size), placesOn(to, size)).own.has(id),
  );
}

export function rebaseBoard(base, mine, theirs, leftOut = [], editedStacks = []) {
  if (!theirs) return mine;
  if (!mine || !base) return theirs;
  const leave = (kind, id, name, to) => addLeftOut(leftOut, [{ kind, id, name, ...(to && { to }) }]);
  const leaveUnit = (id, kind = "changed") => leave(kind, id, unitTitle(base, id));
  const pages = mergePages(base, mine, theirs, leave);
  const pageIds = new Set(pages.map((page) => page.id));
  const basePanels = byId(base.panels);
  const minePanels = byId(mine.panels);
  const theirPanels = byId(theirs.panels);
  const pageFor = (before, own, their) => {
    const page = pageOf(theirs, their);
    const wanted = before && own ? pick(pageOf(base, before), pageOf(mine, own), page) : page;
    if (pageIds.has(wanted)) return wanted;
    if (pageIds.has(page)) return page;
    const moved = mine.panels.find((item) => {
      const was = basePanels.get(item.id);
      return was && pageOf(base, was) === page && pageIds.has(pageOf(mine, item));
    });
    return moved ? pageOf(mine, moved) : pages[0].id;
  };

  const baseStackOf = stackIds(base);
  const mineStackOf = stackIds(mine);
  const theirStackOf = stackIds(theirs);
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
  const held = new Set(
    [...editedStacks].filter(
      (id) =>
        baseStacks.has(id) &&
        stackChanged(base, mine, id) &&
        stackChanged(base, theirs, id) &&
        stackChanged(mine, theirs, id) &&
        stackChanged(theirs, mine, id),
    ),
  );
  held.forEach((id) => leaveUnit(id));
  const added = mine.stacks.filter(
    (stack) => !baseStacks.has(stack.id) && !theirStacks.has(stack.id) && pageIds.has(pageOf(mine, stack)),
  );
  const stacks = [];
  const stackOf = new Map();
  for (const stack of [...theirs.stacks, ...added]) {
    const before = baseStacks.get(stack.id);
    let own = held.has(stack.id) ? undefined : mineStacks.get(stack.id);
    const stayed = before && pageOf(base, before) === pageOf(theirs, stack);
    if (stayed && !own && !held.has(stack.id)) continue;
    const playback = own ? pick(before?.playback, own.playback, stack.playback) : stack.playback;
    if (before && own && !stayed && pageOf(base, before) === pageOf(mine, own)) own = undefined;
    const known = before?.panelIds ?? [];
    const members =
      own && !same(own.panelIds, known)
        ? [...own.panelIds, ...stack.panelIds.filter((id) => !own.panelIds.includes(id) && !known.includes(id))]
        : stack.panelIds;
    const panelIds = members.filter((id) => !lost(id, stack.id) && !stackOf.has(id));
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

  const pageName = (id) => pagesOf(base).find((page) => page.id === id)?.name;
  for (const stack of mine.stacks) {
    if (held.has(stack.id)) continue;
    const known = baseStacks.get(stack.id)?.panelIds;
    const kept = stacks.find((item) => item.id === stack.id)?.panelIds ?? [];
    for (const id of stack.panelIds) {
      if (known?.includes(id) || kept.includes(id)) continue;
      const pageId = pageOf(mine, stack);
      if (lost(id, stack.id)) leaveUnit(id);
      else if (known) leaveUnit(stack.id);
      else if (!pageIds.has(pageId) && pageName(pageId)) leave("changed", pageId, pageName(pageId));
    }
  }
  const minePages = new Set(pagesOf(mine).map((page) => page.id));
  for (const [id, before] of basePanels) {
    const own = minePanels.get(id);
    if (own && !theirPanels.has(id) && minePages.has(pageOf(base, before)) && !same(lookOf(own), lookOf(before)))
      leaveUnit(id);
  }
  const leavePlace = (id, { pageId }) => {
    if (!pageIds.has(pageId) && pageName(pageId)) leave("changed", pageId, pageName(pageId));
    else leaveUnit(id);
  };
  const rules = { held, minePages, leaveUnit, leavePlace };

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
  const { rects } = placeUnits(base, mine, theirs, next, "desktop", rules);
  const place = (unit) => (rects.has(unit.id) ? { ...unit, rect: rects.get(unit.id) } : unit);
  next.panels = panels.map(place);
  next.stacks = stacks.map(place);
  if (!same(mine.looks, base.looks)) next.looks = mine.looks;
  const pageIn = (board) =>
    new Map(pagesOf(board).flatMap(({ id }) => unitsForBoard(pageBoard(board, id)).map((unit) => [unit.id, id])));
  for (const size of ["tablet", "phone"]) {
    const mineChanged = !same(mine.layouts?.[size], base.layouts?.[size]);
    const layouts = { ...next.layouts };
    const placed = mineChanged && mine.layouts?.[size] ? placeUnits(base, mine, theirs, next, size, rules) : null;
    if (placed?.arranged) layouts[size] = Object.fromEntries(placed.rects);
    else if (mineChanged && !mine.layouts?.[size]) delete layouts[size];
    else if (layouts[size]) {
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

export function withinPageLimit(saved, board) {
  const pages = pagesOf(board);
  const known = byId(pagesOf(saved));
  const added = pages.filter((page) => !known.has(page.id));
  const extra = pages.length > MAX_PAGES ? added.slice(MAX_PAGES - pages.length) : [];
  if (!extra.length) return { board, left: [] };
  const left = byId(extra);
  const waits = (unit) => left.has(pageOf(board, unit));
  const before = byId(saved.panels);
  const waiting = new Set(board.panels.filter(waits).map((panel) => panel.id));
  const stacks = board.stacks.filter((stack) => !waits(stack));
  const kept = byId(stacks);
  const restored = saved.stacks
    .filter((stack) => !kept.has(stack.id))
    .map((stack) => ({ ...stack, panelIds: stack.panelIds.filter((id) => waiting.has(id)) }))
    .filter((stack) => stack.panelIds.length > 1);
  const units = new Set([...waiting, ...[...board.stacks.filter(waits), ...restored].map((stack) => stack.id)]);
  const sent = {
    ...board,
    pages: pages.filter((page) => !left.has(page.id)),
    panels: board.panels.map((panel) => (waiting.has(panel.id) ? (before.get(panel.id) ?? panel) : panel)),
    stacks: [...stacks, ...restored],
  };
  if (board.layouts)
    sent.layouts = Object.fromEntries(
      Object.entries(board.layouts).map(([size, rects]) => [
        size,
        Object.fromEntries([
          ...Object.entries(rects).filter(([id]) => !units.has(id)),
          ...Object.entries(saved.layouts?.[size] ?? {}).filter(([id]) => units.has(id)),
        ]),
      ]),
    );
  return {
    board: rebaseBoard(saved, sent, saved),
    left: extra.map(({ id, name }) => ({ kind: "page", id, name })),
  };
}

function mergePages(base, mine, theirs, leave) {
  if (same(mine.pages, base.pages)) return pagesOf(theirs);
  const before = byId(pagesOf(base));
  const own = byId(pagesOf(mine));
  const their = byId(pagesOf(theirs));
  const shared = (keys, other) => [...keys].filter((id) => other.has(id));
  let ids = [...new Set([...own.keys(), ...their.keys()])];
  if (same(shared(own.keys(), before), shared(before.keys(), own))) {
    ids = [...their.keys()];
    [...own.keys()].forEach((id, index, list) => {
      if (before.has(id) || their.has(id)) return;
      const at = ids.indexOf(list[index - 1]);
      ids.splice(index && at < 0 ? ids.length : at + 1, 0, id);
    });
  }
  for (const [id, was] of before)
    if (own.has(id) && !their.has(id) && !same(own.get(id), was)) leave("changed", id, was.name);
  const kept = (id) => !before.has(id) || (own.has(id) && their.has(id));
  const pages = ids.filter(kept).map((id) => {
    const [was, page, now] = [before.get(id), own.get(id), their.get(id)];
    if (!was || !page || !now) return page ?? now;
    const keys = Object.keys({ ...now, ...page });
    const merged = keys.map((key) => [key, pick(was[key], page[key], now[key])]);
    return Object.fromEntries(merged.filter(([, value]) => value !== undefined));
  });
  if (!pages.length) {
    for (const [id, was] of before) if (!their.has(id)) leave("changed", id, was.name);
    return pagesOf(theirs);
  }
  const names = (id) => pages.filter((page) => page.id !== id).map((page) => page.name.toLocaleLowerCase());
  return pages.map((page) => {
    const now = their.get(page.id);
    if (now?.name === page.name || !names(page.id).includes(page.name.toLocaleLowerCase())) return page;
    if (now) leave("name", page.id, page.name);
    const name = now?.name ?? freePageName({ pages }, page.name);
    if (!now) leave("renamed", page.id, page.name, name);
    return { ...page, name };
  });
}

const placesOn = (board, size) =>
  new Map(
    pagesOf(board).flatMap(({ id: pageId }) =>
      sizeUnits(pageBoard(board, pageId), size).map(({ id, rect }) => [id, { pageId, rect }]),
    ),
  );

const sameSize = (a, b) => a.w === b.w && a.h === b.h;
const samePlace = (a, b) => a.x === b.x && a.y === b.y;
const arrangedOn = (from, to, size) =>
  size === "desktop" || Boolean(to.layouts?.[size] && !same(to.layouts[size], from.layouts?.[size]));
const sameColumns = (boards, pageId, size) =>
  size !== "desktop" ||
  new Set(boards.map((board) => columnsOfPage(pagesOf(board).find((page) => page.id === pageId)))).size === 1;

function placedIn(before, after) {
  const changed = [...after].filter(([id, place]) => !same(place, before.get(id)));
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
  return { changed: new Set(changed.map(([id]) => id)), own: new Map(changed.filter((entry) => !gaveWay(entry))) };
}

function placeUnits(base, mine, theirs, merged, size, { held, minePages, leaveUnit, leavePlace }) {
  const before = placesOn(base, size);
  const their = placesOn(theirs, size);
  const after = placesOn(mine, size);
  const { changed, own } = placedIn(before, after);
  held.forEach((id) => own.delete(id));
  const mergedPlaces = placesOn(merged, "desktop");
  const rearranged = new Set(
    [...their].filter(([id, place]) => !same(place, before.get(id))).map(([, at]) => at.pageId),
  );
  const resized = [];
  for (const [id, place] of [...own]) {
    const was = before.get(id);
    const now = their.get(id);
    if (!was) continue;
    const { pageId, rect } = place;
    if (mergedPlaces.get(id)?.pageId !== pageId) {
      own.delete(id);
      if (minePages.has(was.pageId)) leavePlace(id, place);
      continue;
    }
    if (!now || !arrangedOn(base, theirs, size)) continue;
    if (was.pageId !== pageId) {
      if (now.pageId === was.pageId && sameColumns([base, theirs], was.pageId, size) && sameSize(rect, was.rect))
        own.set(id, { pageId, rect: { ...rect, w: now.rect.w, h: now.rect.h } });
      continue;
    }
    if (now.pageId !== pageId || !rearranged.has(pageId) || !sameColumns([base, mine, theirs], pageId, size)) continue;
    if (sameSize(rect, was.rect)) {
      if (sameSize(now.rect, was.rect)) continue;
      own.delete(id);
      leaveUnit(id);
    } else {
      const grown = { ...rect, x: was.rect.x, y: was.rect.y };
      const chosen =
        !samePlace(rect, was.rect) &&
        ![...after].some(([other, at]) => other !== id && at.pageId === pageId && intersects(grown, at.rect));
      resized.push({ id, fallback: chosen ? { pageId, rect: { ...now.rect, x: rect.x, y: rect.y } } : null });
      if (samePlace(rect, was.rect)) own.set(id, { pageId, rect: { ...rect, x: now.rect.x, y: now.rect.y } });
    }
  }
  const columns = new Map(merged.pages.map((page) => [page.id, SIZE_COLUMNS[size] ?? columnsOfPage(page)]));
  const arrange = () => {
    const units = [...mergedPlaces].map(([id, { pageId, rect }]) => {
      const place = own.get(id)?.pageId === pageId ? own.get(id) : null;
      const at = place ?? their.get(id) ?? (size === "desktop" ? { rect } : null);
      return {
        id,
        pageId,
        first: Boolean(place) || !their.has(id),
        rect: at && clampRect(at.rect, columns.get(pageId)),
      };
    });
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
    return placed;
  };
  const gives = (id) => changed.has(id) && !own.has(id) && same(their.get(id), before.get(id));
  let placed = arrange();
  for (let index = 0; index < resized.length;) {
    const { id, fallback } = resized[index];
    const wanted = own.get(id);
    if (fallback) own.set(id, fallback);
    else own.delete(id);
    const without = arrange();
    const spared = byId(without);
    own.set(id, wanted);
    const pushes = placed.some((unit) =>
      unit.id === id ? unit.rect.y > wanted.rect.y : unit.rect.y > spared.get(unit.id).rect.y && !gives(unit.id),
    );
    if (!pushes) {
      index += 1;
      continue;
    }
    if (fallback) own.set(id, fallback);
    else own.delete(id);
    placed = without;
    leaveUnit(id, "size");
    resized.splice(index, 1);
    index = 0;
  }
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
