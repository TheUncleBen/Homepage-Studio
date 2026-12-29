import { useContext, useEffect, useLayoutEffect, useRef } from "react";

import { CardLookContext } from "./card-look";
import { dashboardPath } from "./dashboard-path.mjs";
import { LONG_NAME_SCALE, NAME_LINES, SMALLEST_NAME } from "./fit.mjs";
import { IMAGE_REFERENCE } from "./uploaded-images";

export const FILLER_TYPES = Object.freeze(["heading", "note", "picture", "spacer"]);
export const isFiller = (type) => FILLER_TYPES.includes(type);

const SIZES = ["xs", "sm", "md", "lg", "xl", "2xl", "3xl", "4xl"];
const size = (value, fallback) => (SIZES.includes(value) ? value : fallback);

const LINK = /\bhttps?:\/\/[^\s<>"']+/g;
export function noteParts(text) {
  const parts = [];
  let last = 0;
  for (const match of String(text ?? "").matchAll(LINK)) {
    const address = match[0].replace(/[.,;:!?)\]]+$/, "");
    if (match.index > last) parts.push({ text: text.slice(last, match.index) });
    parts.push({ link: address });
    last = match.index + address.length;
  }
  if (last < String(text ?? "").length) parts.push({ text: String(text).slice(last) });
  return parts;
}

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

function wrapHeading(box, base) {
  const text = box.firstElementChild;
  const panel = base ? box.closest(".studio-panel, .studio-card-preview") : null;
  const kept = panel?.style.height;
  const content = box.parentElement;
  const top = content.style.paddingTop;
  content.style.paddingTop = getComputedStyle(content).paddingBottom;
  if (panel) panel.style.height = `${base}px`;
  box.removeAttribute("data-wrap");
  box.style.removeProperty("--studio-heading-size");
  if (text.scrollWidth > text.clientWidth + 1) {
    box.setAttribute("data-wrap", "");
    const lines = Math.round(text.clientHeight / Number.parseFloat(getComputedStyle(text).lineHeight));
    if (lines > NAME_LINES)
      box.style.setProperty("--studio-heading-size", `max(${SMALLEST_NAME}px, ${LONG_NAME_SCALE}em)`);
  }
  if (panel) panel.style.height = kept;
  content.style.paddingTop = top;
}

function Heading({ options }) {
  const text = typeof options.text === "string" ? options.text.trim() : "";
  const textSize = size(options.text_size, "xl");
  const base = useContext(CardLookContext)?.baseHeight;
  const ref = useRef(null);
  useIsoLayoutEffect(() => {
    const box = ref.current;
    if (!box) return undefined;
    wrapHeading(box, base);
    if (typeof ResizeObserver === "undefined") return undefined;
    let width = box.clientWidth;
    const observer = new ResizeObserver(() => {
      if (box.clientWidth === width) return;
      width = box.clientWidth;
      wrapHeading(box, base);
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, [text, textSize, base]);
  return (
    <div ref={ref} className={`studio-filler studio-filler-heading studio-datetime-${textSize}`}>
      <h2 className="studio-filler-text">{text || "Heading"}</h2>
    </div>
  );
}

function Note({ options }) {
  const card = useContext(CardLookContext);
  const text = typeof options.text === "string" ? options.text : "";
  const newTab = (card?.target ?? "new") === "new";
  return (
    <div className={`studio-filler studio-filler-note studio-filler-note-${size(options.text_size, "sm")}`}>
      <p className="studio-filler-text">
        {text.trim() ? (
          noteParts(text).map((part, index) =>
            part.link ? (
              <a
                key={index}
                href={part.link}
                {...(newTab ? { target: "_blank", rel: "noopener noreferrer" } : { rel: "noreferrer" })}
              >
                {part.link}
              </a>
            ) : (
              <span key={index}>{part.text}</span>
            ),
          )
        ) : (
          <span className="studio-filler-hint">Write your note in its settings.</span>
        )}
      </p>
    </div>
  );
}

function Picture({ options }) {
  const reference = typeof options.image === "string" ? options.image : "";
  if (!IMAGE_REFERENCE.test(reference))
    return (
      <div className="studio-filler studio-filler-picture studio-filler-picture-empty">
        <p className="studio-filler-hint">Choose a picture in its settings.</p>
      </div>
    );
  return (
    <div className="studio-filler studio-filler-picture">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={dashboardPath(reference)}
        alt={typeof options.alt === "string" ? options.alt : ""}
        loading="lazy"
        decoding="async"
        style={{ objectFit: options.fit === "fit" ? "contain" : "cover" }}
      />
    </div>
  );
}

function Spacer() {
  return (
    <div className="studio-filler studio-filler-spacer" aria-hidden="true">
      <span>Spacer</span>
    </div>
  );
}

const COMPONENTS = { heading: Heading, note: Note, picture: Picture, spacer: Spacer };

export default function Filler({ widget }) {
  const Component = COMPONENTS[widget?.type];
  return Component ? <Component options={widget.options ?? {}} /> : null;
}
