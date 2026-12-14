import * as v from "valibot";

export const nodeKind = v.picklist(["function", "class", "method", "call", "decorator"]);
export const label = v.pipe(v.string(), v.minLength(1), v.maxLength(240));
export const maxNodes = 2000;
