import Image from "next/image";
import { useContext } from "react";

import { useCardTheme } from "components/studio/card-look";
import { dashboardPath } from "components/studio/dashboard-path.mjs";
import { builtInIcon, builtInIconUrl, setIcon } from "components/studio/icon-source.mjs";
import { SettingsContext } from "utils/contexts/settings";
import { ThemeContext } from "utils/contexts/theme";

export default function ResolvedIcon({ icon, width = 32, height = 32, alt = "logo" }) {
  const { settings } = useContext(SettingsContext);
  const { theme } = useContext(ThemeContext);
  const { mode } = useCardTheme();

  if (icon.startsWith("http") || icon.startsWith("/")) {
    return (
      <Image
        src={icon.startsWith("/studio/api/images/") ? dashboardPath(icon) : icon}
        width={width}
        height={height}
        style={{
          width,
          height,
          objectFit: "contain",
          maxHeight: "100%",
          maxWidth: "100%",
        }}
        alt={alt}
      />
    );
  }

  const fromSet = setIcon(icon);

  if (fromSet && fromSet.set !== "sh") {
    const iconColor =
      fromSet.colour ??
      (settings.iconStyle === "theme"
        ? `rgb(var(--color-${theme === "dark" ? 300 : 900}) / var(--tw-text-opacity, 1))`
        : "linear-gradient(180deg, rgb(var(--color-logo-start)), rgb(var(--color-logo-stop)))");
    const mask = `url("${fromSet.url}") no-repeat center / contain`;

    return (
      <div
        style={{
          width,
          height,
          maxWidth: "100%",
          maxHeight: "100%",
          background: iconColor,
          mask,
          WebkitMask: mask,
        }}
      />
    );
  }

  const builtIn = fromSet ? null : builtInIcon(icon);
  if (!fromSet && !builtIn) return null;
  return (
    <Image
      src={fromSet ? fromSet.url : builtInIconUrl(builtIn.name, { dark: mode === "dark" })}
      width={width}
      height={height}
      style={{
        width,
        height,
        objectFit: "contain",
        maxHeight: "100%",
        maxWidth: "100%",
      }}
      alt={alt}
    />
  );
}
