import { unicodeRenderPolicy } from "../../generated/unicode-render-policy.js";

const caseFolds = new Map(unicodeRenderPolicy.full_non_turkic_casefolds);

export function validSharedSetupLabel(value: string | undefined): value is string {
  return value !== undefined && value.length <= 512 && value.trim().length !== 0 &&
    !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(value) && [...value].length <= 256;
}

/** Use the same locale-independent key for source validation and local collision handling. */
export function sharedSetupNameKey(name: string): string {
  const characters: string[] = [];
  for (const character of name.trim()) {
    const replacement = caseFolds.get(character.codePointAt(0)!);
    characters.push(replacement === undefined ? character.toLowerCase() : String.fromCodePoint(...replacement));
  }
  return characters.join("");
}
