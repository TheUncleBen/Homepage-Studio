import { useContext, useMemo } from "react";

import Error from "./error";
import { BlockHighlightContext } from "./highlight-context";

import CardError from "components/studio/card-error";
import { CardLookContext } from "components/studio/card-look";
import CardValues from "components/studio/card-values";
import { SettingsContext } from "utils/contexts/settings";
import { buildHighlightConfig } from "utils/highlights";
import { CollectContext } from "utils/studio/collect-context";

const ALIASED_WIDGETS = {
  pialert: "netalertx",
  hoarder: "karakeep",
  jellyseerr: "seerr",
  overseerr: "seerr",
};

function filterFields(children, service) {
  const childrenArray = Array.isArray(children) ? children : [children];

  let visibleChildren = childrenArray;
  let fields = service?.widget?.fields;
  if (typeof fields === "string") fields = JSON.parse(service.widget.fields);
  const type = service?.widget?.type;
  if (fields && type) {
    visibleChildren = childrenArray?.filter((child) =>
      fields.some((field) => {
        let fullField = field;
        if (!field.includes(".")) {
          fullField = `${type}.${field}`;
        }
        let matches = fullField === (child?.props?.field || child?.props?.label);
        if (matches) {
          return true;
        } else if (ALIASED_WIDGETS[type]) {
          matches = fullField.replace(type, ALIASED_WIDGETS[type]) === (child?.props?.field || child?.props?.label);

          return matches;
        }
        return false;
      }),
    );
  }
  return visibleChildren;
}

export default function Container({ error = false, children, service }) {
  const { settings } = useContext(SettingsContext);
  const card = useContext(CardLookContext);
  const collect = useContext(CollectContext);

  const highlightConfig = useMemo(
    () => buildHighlightConfig(settings?.blockHighlights, service?.widget?.highlight, service?.widget?.type),
    [settings?.blockHighlights, service?.widget?.highlight, service?.widget?.type],
  );

  if (collect) {
    collect(error, error ? [] : filterFields(children, service));
    return null;
  }
  if (error && card) return <CardError card={card} service={service} error={error} />;
  if (error) {
    if (settings.hideErrors || service.widget.hide_errors) {
      return null;
    }

    return <Error service={service} error={error} />;
  }

  const visibleChildren = filterFields(children, service);
  const content = card ? (
    <CardValues card={card} items={visibleChildren} />
  ) : (
    <div className="relative flex flex-row w-full service-container">{visibleChildren}</div>
  );

  if (!highlightConfig) {
    return content;
  }

  return <BlockHighlightContext.Provider value={highlightConfig}>{content}</BlockHighlightContext.Provider>;
}
