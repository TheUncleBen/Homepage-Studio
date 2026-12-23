import { useContext } from "react";

import { CardLookContext } from "components/studio/card-look";
import { CollectContext } from "utils/studio/collect-context";

export default function withWidgetFields(service, defaultFields, maxFields = 4) {
  const configuredFields = service.widget.fields;
  const fields = (configuredFields?.length ? configuredFields : defaultFields).slice(0, maxFields);

  return {
    ...service,
    widget: {
      ...service.widget,
      fields,
    },
  };
}

export function useUncappedFields() {
  const card = useContext(CardLookContext);
  const collect = useContext(CollectContext);
  return Boolean(card || collect);
}

export function useWidgetFields(service, defaultFields, maxFields = 4) {
  const uncapped = useUncappedFields();
  return withWidgetFields(service, defaultFields, uncapped ? Infinity : maxFields);
}
