import { useTranslation } from "next-i18next/pages";

import Block from "components/services/widget/block";
import Container from "components/services/widget/container";
import useWidgetAPI from "utils/proxy/use-widget-api";

export default function Component({ service }) {
  const { t } = useTranslation();

  const { widget } = service;
  const { data, error } = useWidgetAPI(widget, "stats");

  if (error) {
    return <Container service={service} error={error} />;
  }

  if (!data) {
    return (
      <Container service={service}>
        <Block label="sparkyfitness.eaten" />
        <Block label="sparkyfitness.burned" />
        <Block label="sparkyfitness.remaining" />
        <Block label="sparkyfitness.steps" />
      </Container>
    );
  }

  return (
    <Container service={service}>
      <Block label="sparkyfitness.eaten" value={t("common.number", { value: data.eaten })} />
      <Block label="sparkyfitness.burned" value={t("common.number", { value: data.burned })} />
      <Block label="sparkyfitness.remaining" value={t("common.number", { value: data.remaining })} />
      <Block label="sparkyfitness.steps" value={t("common.number", { value: data.steps })} />
    </Container>
  );
}
