import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const styles = join(dirname(fileURLToPath(import.meta.url)), "..", "styles");
const read = (name) => readFileSync(join(styles, name), "utf8");

export const studioCss = () => `${read("studio-ui.css")}\n${read("studio.css")}`;
