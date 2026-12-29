import { ArgumentRequirement, InsertInfo, ValueType } from "../types";

export const link: InsertInfo = {
    name: "link to",
    syntax: "{link to: 'passage name or URL', _label: 'label'_}",
    description:
        "Renders a link to a passage name or address. `label` may be omitted; Chapbook will use the passage name or URL as label instead.",
    match: /^link\s+to/i,
    firstArgument: {
        required: ArgumentRequirement.required,
        placeholder: '"passage name or URL"',
        type: ValueType.urlOrPassage,
    },
    requiredProps: {},
    optionalProps: { label: '"label"' },
    completions: ["link to"],
    parse: () => {},
};
