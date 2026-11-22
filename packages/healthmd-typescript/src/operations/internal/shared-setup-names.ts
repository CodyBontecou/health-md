import { sharedSetupCaseFold } from "../../generated/shared-setup-case-fold.js";

const caseFolds = new Map(sharedSetupCaseFold.trim().split(/\s+/).map((row) => {
  const [scalar, mapping] = row.split(":") as [string, string];
  return [parseInt(scalar, 16), String.fromCodePoint(...mapping.split(".").map((value) => parseInt(value, 16)))];
}));

export function trimSharedSetupName(value: string): string {
  return value.replace(/^[\u0009-\u000d\u001c-\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+|[\u0009-\u000d\u001c-\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$/gu, "");
}

export function validSharedSetupLabel(value: string | undefined): value is string {
  return value !== undefined && value.length <= 512 && value.trim().length !== 0 &&
    !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(value) && [...value].length <= 256;
}

export function validSharedSetupName(value: string | undefined): value is string {
  return value !== undefined && value.length !== 0 && value.length <= 512 &&
    value === trimSharedSetupName(value) &&
    !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(value) && [...value].length <= 256;
}

/** Use the same locale-independent key for source validation and local collision handling. */
export function sharedSetupNameKey(name: string): string {
  const characters: string[] = [];
  for (const character of trimSharedSetupName(name)) {
    const replacement = caseFolds.get(character.codePointAt(0)!);
    characters.push(replacement ?? character);
  }
  return characters.join("");
}
