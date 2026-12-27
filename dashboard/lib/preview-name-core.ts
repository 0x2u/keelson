/** The number in a preview's name, or null: the agent names the environment of pull request 42 "pr-42", and takes the number alone in its paths. */
export const pullRequestOf = (name: string): string | null => /^(?:pr-)?([1-9]\d{0,5})$/.exec(name)?.[1] ?? null;

export const PREVIEW_NAME_ERROR = "A preview is named after its pull request (pr-42).";
