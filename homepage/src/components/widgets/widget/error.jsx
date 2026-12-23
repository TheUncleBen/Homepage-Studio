import { useTranslation } from "next-i18next/pages";
import { useContext } from "react";
import { BiError } from "react-icons/bi";

import Container from "./container";
import PrimaryText from "./primary_text";
import WidgetIcon from "./widget_icon";

import CardError from "components/studio/card-error";
import { CardLookContext } from "components/studio/card-look";

export default function Error({ options, error }) {
  const { t } = useTranslation();
  const card = useContext(CardLookContext);
  if (card && error) return <CardError card={card} service={{ name: card.title }} error={error} compact />;

  return (
    <Container options={options} additionalClassNames="information-widget-error">
      <PrimaryText>{t("widget.api_error")}</PrimaryText>
      <WidgetIcon icon={BiError} size="l" />
    </Container>
  );
}
