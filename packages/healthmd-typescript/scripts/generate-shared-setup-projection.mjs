import { readFileSync, writeFileSync } from "node:fs";

const source = new URL("../../contracts/shared-setup/v2/shared-setup.schema.json", import.meta.url);
const output = new URL("../src/generated/shared-setup-projection.ts", import.meta.url);
const schema = JSON.parse(readFileSync(source, "utf8"));

function shape(rule) {
  if (rule.$ref) {
    const name = rule.$ref.match(/^#\/\$defs\/([A-Za-z]+)$/)?.[1];
    if (!name || !Object.hasOwn(schema.$defs, name)) throw Error("Unknown Shared Setup shape reference");
    return shape(schema.$defs[name]);
  }
  if (rule.oneOf) {
    const nonNull = rule.oneOf.filter((member) => member.type !== "null");
    if (rule.oneOf.length !== 2 || nonNull.length !== 1) throw Error("Unsupported Shared Setup union");
    return ["nullable", shape(nonNull[0])];
  }
  if (rule.properties) {
    const keys = Object.keys(rule.properties);
    if (rule.required?.length !== keys.length || !keys.every((key) => rule.required.includes(key))) {
      throw Error("Unsupported optional Shared Setup field");
    }
    return Object.fromEntries(keys.map((key) => [key, shape(rule.properties[key])]));
  }
  if (rule.type === "object" && typeof rule.additionalProperties === "object") {
    return ["record", shape(rule.additionalProperties)];
  }
  if (rule.type === "array") return ["array", shape(rule.items)];
  if (rule.enum) return ["enum", rule.enum];
  if (rule.const !== undefined) return ["enum", [rule.const]];
  if (["string", "boolean", "integer"].includes(rule.type)) return rule.type;
  throw Error("Unsupported Shared Setup projection shape");
}

const generated = "// Generated from the Shared Setup v2 contract schema. Do not edit.\n" +
  "export const sharedSetupProjection = " + JSON.stringify(shape(schema), null, 2) + " as const;\n";
if (process.argv.includes("--check")) {
  if (readFileSync(output, "utf8") !== generated) throw Error("Shared Setup projection drift");
} else {
  writeFileSync(output, generated);
}
