import type { CommandArguments, CommandOptions as ExecutionOptions } from "../engine/commands/command-types.js";

export type { CommandArgumentCompletion } from "../engine/commands/command-types.js";

export interface ParsedOptions extends CommandArguments {
  silent: false;
  reload: true;
  auto: false;
}

export interface CommandOptions extends ExecutionOptions {
  diffReviewFingerprint?: string;
}
