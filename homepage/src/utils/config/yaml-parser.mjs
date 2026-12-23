import * as yaml from "js-yaml";

const EMPTY_DOCUMENT_ERROR = "expected a document, but the input is empty";
const DEFAULT_SCHEMA = yaml.CORE_SCHEMA.withTags(yaml.timestampTag, yaml.mergeTag, yaml.legacyMapTag);

export function loadYaml(input, options) {
  try {
    return yaml.load(input, { schema: DEFAULT_SCHEMA, ...options });
  } catch (error) {
    if (error?.reason === EMPTY_DOCUMENT_ERROR) return undefined;
    throw error;
  }
}
