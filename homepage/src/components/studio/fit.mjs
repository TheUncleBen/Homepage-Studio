export const TEXT_FLOOR = Object.freeze({ small: 0.8, medium: 0.9, large: 1 });
export const FIXED_TEXT = Object.freeze({ small: 0.85, medium: 1, large: 1.2 });
export const MAX_SCALE = 1.6;
export const LAST_RESORT = 0.4;
const MAX_COMBOS = 48;
const NAMES = ".studio-value-label, .studio-bar-label, .studio-chart-name";
export const NAME_LINES = 2;
export const SMALLEST_NAME = 10;
export const LONG_NAME_SCALE = 2 / 3;
const HOLE = 0.34;
const SPACE_UNDER_LETTERS = 0.155;

export const floorOf = (look) => (look.text === "fixed" ? FIXED_TEXT : TEXT_FLOOR)[look.textSize] ?? 0.9;
export const ceilingOf = (look) => (look.text === "fixed" ? floorOf(look) : MAX_SCALE);

function overruns(node) {
  const range = typeof document !== "undefined" && document.createRange?.();
  if (range && typeof range.getClientRects === "function") {
    range.selectNodeContents(node);
    const box = node.getBoundingClientRect();
    const rects = [...range.getClientRects()];
    if (rects.length) return rects.some((rect) => rect.right > box.right + 0.02 || rect.left < box.left - 0.02);
  }
  return node.scrollWidth > node.clientWidth;
}

function drawnSize(node) {
  const { width, height } = node.getBoundingClientRect();
  return Math.min(height, width || height);
}

function breaksWord(node) {
  const { overflowWrap, wordBreak } = node.style;
  node.style.overflowWrap = "normal";
  node.style.wordBreak = "normal";
  const broken = overruns(node);
  node.style.overflowWrap = overflowWrap;
  node.style.wordBreak = wordBreak;
  return broken;
}

const nameInHole = (round) => {
  const name = !round.hasAttribute("data-tiny") && round.querySelector(".studio-chart-name");
  return name && name.textContent ? name : null;
};

function holeHolds(round) {
  const name = nameInHole(round);
  if (name && (drawnSize(round) < 110 || breaksWord(name))) return false;
  const parts = name
    ? name.parentElement.children
    : round.querySelectorAll(".studio-chart-hole > .studio-chart-centre");
  const box = round.getBoundingClientRect();
  const x = (box.left + box.right) / 2;
  const y = (box.top + box.bottom) / 2;
  const range = document.createRange();
  return [...parts].every((part) => {
    range.selectNodeContents(part);
    return [...range.getClientRects()].every(
      ({ left, right, top, bottom }) =>
        Math.hypot(Math.max(x - left, right - x), Math.max(y - top, bottom - y)) <= drawnSize(round) * HOLE,
    );
  });
}

const tails = new Map();
function roomUnder(name, style) {
  const key = `${style.fontStyle} ${style.fontWeight} 100px ${style.fontFamily}|${style.textTransform}|${name.textContent}`;
  if (!tails.has(key)) {
    let room = SPACE_UNDER_LETTERS;
    try {
      const pen = document.createElement("canvas").getContext("2d");
      pen.font = key.slice(0, key.indexOf("|"));
      const text = style.textTransform === "uppercase" ? name.textContent.toUpperCase() : name.textContent;
      const { actualBoundingBoxDescent: ink, fontBoundingBoxDescent: all } = pen.measureText(text);
      if (Number.isFinite(ink) && Number.isFinite(all)) room = Math.min(room, Math.max(0, (all - ink) / 100));
    } catch {
      room = SPACE_UNDER_LETTERS;
    }
    tails.set(key, room);
  }
  return tails.get(key);
}

const nameCut = (block) => {
  const { bottom, height } = block.getBoundingClientRect();
  if (!height) return false;
  const range = document.createRange();
  return [...block.querySelectorAll(NAMES)].some((name) => {
    range.selectNodeContents(name);
    const style = getComputedStyle(name);
    const room = Number.parseFloat(style.fontSize) * roomUnder(name, style);
    return [...(range.getClientRects?.() ?? [])].some((line) => line.bottom > bottom + room);
  });
};

function namesFit(card, whole) {
  const scale = Number.parseFloat(card.style.getPropertyValue("--s")) || 1;
  for (const node of card.querySelectorAll(NAMES)) {
    const style = getComputedStyle(node);
    const size = Number.parseFloat(style.fontSize);
    const lines = Math.round(node.clientHeight / Number.parseFloat(style.lineHeight));
    if (!(lines > 1)) continue;
    if (lines > NAME_LINES && (size > SMALLEST_NAME || scale < LONG_NAME_SCALE)) return false;
    if ((whole || node.clientWidth < size * 3) && breaksWord(node)) return false;
  }
  return true;
}

export function fits(card, whole = false) {
  const over = (node) => node.scrollWidth > node.clientWidth + 1 || node.scrollHeight > node.clientHeight + 1;
  if (over(card)) return false;
  const body = card.querySelector(".studio-blocks");
  if (body && over(body)) return false;
  for (const block of card.querySelectorAll(".studio-block")) {
    if (block.dataset.clip !== undefined) {
      const line = block.querySelector(".studio-log-line");
      if (block.scrollWidth > block.clientWidth + 1) return false;
      if (line && block.clientHeight < line.offsetHeight * 2) return false;
    } else if (block.querySelector(".studio-chart-note")) {
      if (block.scrollWidth > block.clientWidth + 1) return false;
    } else if (over(block) || nameCut(block)) return false;
  }
  const head = card.querySelector(".studio-card-head");
  if (head) {
    const box = head.getBoundingClientRect();
    for (const part of head.children) {
      const r = part.getBoundingClientRect();
      if (r.height && (r.top < box.top - 1 || r.bottom > box.bottom + 1)) return false;
    }
  }
  for (const node of card.querySelectorAll(
    ".studio-card-head, .studio-value, .studio-value-number, .studio-value-label, .studio-block-legend, .studio-chart-parts, .studio-chart-legend, .studio-chart-legend li, .studio-chart-legend li > *, .studio-bar-label, .studio-bar-value, .studio-block-caption",
  ))
    if (node.scrollWidth > node.clientWidth + 1) return false;
  if (!namesFit(card, whole)) return false;
  for (const round of card.querySelectorAll(".studio-chart-round")) if (!holeHolds(round)) return false;
  const header = Number.parseFloat(card.style.getPropertyValue("--s")) || 1;
  if (header > 0.7)
    for (const node of card.querySelectorAll(".studio-card-name strong, .studio-card-name small, .studio-card-note")) {
      if (node.scrollHeight > node.clientHeight + 1) return false;
      if (Math.round(node.clientHeight / Number.parseFloat(getComputedStyle(node).lineHeight)) > NAME_LINES)
        return false;
      if (breaksWord(node)) return false;
    }
  if (header > 0.7)
    for (const node of card.querySelectorAll(".studio-status-text"))
      if (node.offsetParent && node.scrollWidth > node.clientWidth + 1) return false;
  const scale = Math.min(1, Number.parseFloat(card.style.getPropertyValue("--s")) || 1);
  for (const node of card.querySelectorAll(".studio-chart-round, svg.studio-chart-gauge"))
    if (drawnSize(node) < (node.querySelector(".studio-chart-centre") ? 60 : 36) * scale) return false;
  for (const node of card.querySelectorAll(".studio-chart-svg"))
    if (node.getBoundingClientRect().height < 28 * scale) return false;
  return true;
}

export function standsUp(card) {
  const short = (node) => node.scrollHeight > node.clientHeight + 1;
  if (short(card)) return false;
  const body = card.querySelector(".studio-blocks");
  if (body && short(body)) return false;
  for (const block of card.querySelectorAll(".studio-block"))
    if (
      block.dataset.clip === undefined &&
      !block.querySelector(".studio-chart-note") &&
      (short(block) || nameCut(block))
    )
      return false;
  return true;
}

export function shapeOrder(width, height) {
  const ratio = width / height;
  if (height < 110) return ["row", "list", "grid"];
  if (ratio < 0.8) return ["list", "grid", "row"];
  if (ratio > 2.3) return ["row", "grid", "list"];
  return ["grid", "list", "row"];
}
export function columnOptions(count, chosen = "auto") {
  if (count <= 1) return [1];
  if (chosen !== "auto") return [Math.min(Number(chosen), count)];
  const out = new Set();
  for (let rows = 1; rows <= count; rows += 1) out.add(Math.ceil(count / rows));
  return [...out];
}

export function blockVariants(block, count, width, height) {
  if (block.type === "numbers") {
    const out = [];
    const arranges = (block.arrange || "auto") === "auto" ? shapeOrder(width, height) : [block.arrange];
    for (const arrange of arranges)
      for (const columns of arrange === "row" ? [0] : columnOptions(count, block.columns || "auto"))
        out.push({ arrange, columns });
    return out;
  }
  if (block.type === "pie") {
    const legend = block.legend || "auto";
    if (legend === "off" && block.style !== "pie") return [{ legend }, { legend, under: true }];
    if (legend !== "auto") return [{ legend }];
    return width / height > 1.3
      ? [{ legend: "beside" }, { legend: "below" }]
      : [{ legend: "below" }, { legend: "beside" }];
  }
  return [{}];
}

export function candidates(look, blocks, counts, width, height) {
  const many = blocks.length;
  const ratio = width / height;
  const arrange = look.arrange || "auto";
  const dirs =
    many < 2
      ? ["col"]
      : arrange !== "auto"
        ? [arrange === "grid" && many < 3 ? "row" : arrange]
        : many >= 3
          ? ratio > 1.4
            ? ["row", "grid", "col"]
            : ratio < 0.8
              ? ["col", "grid", "row"]
              : ["grid", "col", "row"]
          : ratio > 1.4
            ? ["row", "col"]
            : ["col", "row"];
  const headerAt = look.headerAt || "auto";
  const inlines =
    look.header === "hidden" || !blocks.length
      ? [false]
      : headerAt === "left"
        ? [true]
        : headerAt === "top"
          ? [false]
          : ratio > 2.4
            ? [false, true]
            : [false];
  let combos = [[]];
  for (const block of blocks) {
    const variants = blockVariants(block, counts[block.id] ?? 0, width, height);
    const next = [];
    for (const combo of combos)
      for (const variant of variants) {
        if (next.length >= MAX_COMBOS) break;
        next.push([...combo, variant]);
      }
    combos = next;
  }
  const out = [];
  for (const variants of combos)
    for (const dir of dirs) for (const inline of inlines) out.push({ variants, dir, inline });
  return out;
}

export const relaxed = (look, blocks) => ({
  look: { ...look, arrange: "auto", headerAt: "auto" },
  blocks: blocks.map((block) =>
    block.type === "numbers"
      ? { ...block, arrange: "auto", columns: "auto" }
      : block.type === "pie"
        ? { ...block, legend: "auto" }
        : block,
  ),
});

export function apply(card, blocks, pick, scale) {
  card.style.setProperty("--s", String(scale));
  if (!pick) return;
  if (pick.inline) card.setAttribute("data-inline", "");
  else card.removeAttribute("data-inline");
  const body = card.querySelector(".studio-blocks");
  if (body) body.dataset.dir = pick.dir;
  blocks.forEach((block, index) => {
    const node = card.querySelector(`.studio-block[data-block="${CSS.escape(block.id)}"]`);
    const variant = pick.variants[index] || {};
    if (!node) return;
    if (variant.arrange) node.dataset.arrange = variant.arrange;
    if (variant.columns !== undefined) node.style.setProperty("--columns", String(variant.columns || 1));
    if (variant.legend) {
      node.dataset.legend = variant.legend;
      node.toggleAttribute("data-under", Boolean(variant.under));
      node
        .querySelector(".studio-chart-round")
        ?.toggleAttribute("data-tiny", variant.legend !== "off" || Boolean(variant.under));
    }
  });
}

export function layout(card, look, blocks, counts, width, height, floor = floorOf(look), cap = ceilingOf(look)) {
  const low = floor;
  const high = Math.max(low, cap);
  const all = candidates(look, blocks, counts, width, height);
  const at = (pick, scale, whole = true) => {
    apply(card, blocks, pick, scale);
    return fits(card, whole);
  };
  const grow = (pick, from, whole = true) => {
    let lo = from;
    let hi = high;
    if (hi <= lo) return lo;
    if (at(pick, hi, whole)) return hi;
    for (let i = 0; i < 6; i += 1) {
      const mid = (lo + hi) / 2;
      if (at(pick, mid, whole)) lo = mid;
      else hi = mid;
    }
    return lo;
  };
  let best = null;
  for (const pick of all) {
    const start = best ? Math.min(high, best.scale + 0.02) : low;
    if (best && start <= best.scale) continue;
    if (at(pick, start)) best = { ...pick, scale: grow(pick, start) };
  }
  if (best) return best;
  const pick = all.find((one) => at(one, low, false));
  return pick ? { ...pick, scale: high > floorOf(look) ? low : grow(pick, low, false) } : null;
}

function smallerNames(card, { look, blocks }, counts, width, height, from) {
  const all = candidates(look, blocks, counts, width, height);
  const larger = () =>
    [...card.querySelectorAll(NAMES)].some(
      (node) => Number.parseFloat(getComputedStyle(node).fontSize) > SMALLEST_NAME,
    );
  for (let scale = from - 0.05; scale >= LAST_RESORT - 0.001 && larger(); scale -= 0.05) {
    const pick = all.find((one) => {
      apply(card, blocks, one, scale);
      return fits(card, true);
    });
    if (pick) return { pick, scale };
  }
  return null;
}

export function fitCard(card, look, blocks, counts) {
  const width = card.clientWidth;
  const height = card.clientHeight;
  if (!width || !height) return null;
  const floor = floorOf(look);
  let best = layout(card, look, blocks, counts, width, height);
  let squeezed = false;
  let relax = false;
  let used = { look, blocks };
  for (let f = floor - 0.05; !best && f >= LAST_RESORT; f -= 0.05) {
    best = layout(card, look, blocks, counts, width, height, f, floor - 0.01);
    if (best) squeezed = true;
  }
  if (!best) {
    const r = relaxed(look, blocks);
    for (let f = floor; !best && f >= LAST_RESORT; f -= 0.05) {
      best = layout(card, r.look, r.blocks, counts, width, height, f, floor);
      if (best) {
        relax = true;
        squeezed = f < floor;
        used = r;
      }
    }
  }
  if (!best) {
    used = relaxed(look, blocks);
    const first = candidates(used.look, used.blocks, counts, width, height)[0];
    apply(card, used.blocks, first, LAST_RESORT);
    return { pick: first, scale: LAST_RESORT, squeezed: true, relaxed: true, fits: false, width, height };
  }
  let scale = Math.max(LAST_RESORT, best.scale - (best.scale > floor ? 0.02 : 0));
  apply(card, used.blocks, best, scale);
  if (!namesFit(card, true)) {
    let whole = smallerNames(card, used, counts, width, height, scale);
    if (!whole && !relax) {
      const auto = relaxed(look, blocks);
      const pick = candidates(auto.look, auto.blocks, counts, width, height).find((one) => {
        apply(card, auto.blocks, one, scale);
        return fits(card, true);
      });
      whole = pick ? { pick, scale } : smallerNames(card, auto, counts, width, height, scale);
      if (whole) {
        used = auto;
        relax = true;
      }
    }
    if (whole) {
      best = { ...whole.pick, scale: whole.scale };
      scale = whole.scale;
    }
    apply(card, used.blocks, best, scale);
  }
  for (const node of card.querySelectorAll(".studio-chart-round")) {
    node.toggleAttribute("data-tiny", drawnSize(node) < 110 || Boolean(node.closest("[data-under]")));
    if (nameInHole(node) && !fits(card)) node.setAttribute("data-tiny", "");
  }
  return { pick: best, scale, squeezed, relaxed: relax, fits: true, width, height };
}
