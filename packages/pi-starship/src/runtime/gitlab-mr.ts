import { formatTerminalHyperlink } from "../format/terminal-safety.js";
import type { GitlabMrSnapshot } from "../modules/types.js";
import { optionalReviewTimestamp, TERMINAL_REVIEW_LIFETIME_MS } from "./review-expiry.js";
import type { WorkspaceExec } from "./types.js";

const QUERY_TIMEOUT_MS = 10_000;
const MR_OUTPUT_BYTES = 128 * 1024;
const REVIEW_OUTPUT_BYTES = 64 * 1024;
const REVIEWERS_PAGE_SIZE = 100;

const ENVIRONMENT_OVERRIDES = new Set([
  "API_HOST",
  "API_PROTOCOL",
  "CI_JOB_TOKEN",
  "CI_REPOSITORY_URL",
  "GIT_COMMON_DIR",
  "GIT_DIR",
  "GIT_NAMESPACE",
  "GIT_REMOTE_ALIAS",
  "GIT_WORK_TREE",
  "GITLAB_ACCESS_TOKEN",
  "GITLAB_API_HOST",
  "GITLAB_API_PROTOCOL",
  "GITLAB_CI",
  "GITLAB_GROUP",
  "GITLAB_HEAD_REPO",
  "GITLAB_HOST",
  "GITLAB_REPO",
  "GITLAB_SSH_HOST",
  "GITLAB_SUBFOLDER",
  "GITLAB_TOKEN",
  "GITLAB_URI",
  "GITLAB_URL",
  "GL_HOST",
  "GLAB_API_PROTOCOL",
  "GLAB_DEBUG",
  "GLAB_DEBUG_HTTP",
  "GLAB_REMOTE_ALIAS",
  "OAUTH_TOKEN",
  "REMOTE_ALIAS",
]);

const NONINTERACTIVE_ENVIRONMENT = {
  CHECK_UPDATE: "false",
  GLAB_CHECK_UPDATE: "false",
  GLAB_ENABLE_CI_AUTOLOGIN: "false",
  GLAB_NO_PROMPT: "true",
  NO_PROMPT: "true",
};

type Review = "" | "R×" | "R✓";

interface QueryOptions {
  cwd: string;
  needsReview: boolean;
  signal?: AbortSignal;
  platform?: NodeJS.Platform;
  environment?: Readonly<Record<string, string | undefined>>;
}

export async function queryGitlabMr(exec: WorkspaceExec, options: QueryOptions): Promise<GitlabMrSnapshot | undefined> {
  if (options.signal?.aborted) return undefined;
  const deadline = performance.now() + QUERY_TIMEOUT_MS;
  const command = (options.platform ?? process.platform) === "win32" ? "glab.exe" : "glab";
  const environment = gitlabMrEnvironment(options.environment);
  const readJson = async (args: string[], maxOutputBytes: number): Promise<unknown> => {
    const timeout = Math.floor(deadline - performance.now());
    if (timeout < 1 || options.signal?.aborted) return undefined;
    try {
      const result = await exec(command, args, {
        cwd: options.cwd,
        signal: options.signal,
        timeout,
        maxOutputBytes,
        environment,
      });
      if (
        options.signal?.aborted ||
        performance.now() > deadline ||
        result.killed ||
        result.truncated ||
        result.code !== 0 ||
        Buffer.byteLength(result.stdout) + Buffer.byteLength(result.stderr) > maxOutputBytes
      ) {
        return undefined;
      }
      return JSON.parse(result.stdout);
    } catch {
      return undefined;
    }
  };

  const mr = record(await readJson(["mr", "view", "--output", "json"], MR_OUTPUT_BYTES));
  const iid = positiveInteger(mr?.iid);
  const state = mr && presentationState(mr);
  if (options.signal?.aborted || !mr || !iid || !state) return undefined;

  let expiresAt: number | undefined;
  let review: Review = "";
  if (state === "merged" || state === "closed") {
    try {
      const at = optionalReviewTimestamp(state === "merged" ? mr.merged_at : mr.closed_at);
      const now = Date.now();
      if (at === undefined || at > now) return undefined;
      expiresAt = at + TERMINAL_REVIEW_LIFETIME_MS;
      if (now >= expiresAt) return undefined;
    } catch {
      return undefined;
    }
  } else if (options.needsReview) {
    if (mr.detailed_merge_status === "requested_changes") {
      review = "R×";
    } else {
      const projectId = positiveInteger(mr.target_project_id);
      const owningProjectId = mr.project_id === undefined ? projectId : positiveInteger(mr.project_id);
      if (projectId && projectId === owningProjectId) {
        const path = `projects/${projectId}/merge_requests/${iid}`;
        const [reviewers, approvals] = await Promise.all([
          readJson(
            ["api", "--method", "GET", `${path}/reviewers?per_page=${REVIEWERS_PAGE_SIZE}`],
            REVIEW_OUTPUT_BYTES,
          ),
          readJson(["api", "--method", "GET", `${path}/approvals`], REVIEW_OUTPUT_BYTES),
        ]);
        if (options.signal?.aborted) return undefined;
        review = summarizeReview(reviewers, approvals);
      }
    }
  }

  const pipeline = pipelineSymbol(record(mr.head_pipeline)?.status);
  return Object.freeze({
    number: String(iid),
    link: formatTerminalHyperlink(mr.web_url, `!${iid}`),
    state,
    pipeline,
    review,
    status: compactStatus(state, pipeline, review),
    ...(expiresAt === undefined ? {} : { expiresAt }),
  });
}

export function gitlabMrSnapshotEqual(
  left: GitlabMrSnapshot | undefined,
  right: GitlabMrSnapshot | undefined,
): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function gitlabMrEnvironment(
  source: Readonly<Record<string, string | undefined>> = process.env,
): Record<string, string | undefined> {
  const entries = Object.entries(source).filter(([name]) => {
    const key = name.toUpperCase();
    return (
      !ENVIRONMENT_OVERRIDES.has(key) &&
      !Object.hasOwn(NONINTERACTIVE_ENVIRONMENT, key) &&
      !/^(?:GIT_CONFIG(?:_|$)|CI_(?:PROJECT|SERVER)_)/u.test(key)
    );
  });
  return { ...Object.fromEntries(entries), ...NONINTERACTIVE_ENVIRONMENT };
}

function presentationState(mr: Record<string, unknown>): GitlabMrSnapshot["state"] | undefined {
  if (mr.state === "merged" || mr.state === "closed") return mr.state;
  if (mr.state !== "opened") return undefined;
  const draft = Object.hasOwn(mr, "draft") ? mr.draft : mr.work_in_progress;
  return typeof draft === "boolean" ? (draft ? "draft" : "open") : undefined;
}

function pipelineSymbol(status: unknown): string {
  switch (status) {
    case "success":
      return "✓";
    case "failed":
      return "×";
    case "created":
    case "waiting_for_resource":
    case "preparing":
    case "pending":
    case "running":
    case "scheduled":
      return "…";
    case "manual":
      return "!";
    case "canceled":
      return "⊘";
    case "skipped":
      return "-";
    default:
      return "";
  }
}

function summarizeReview(reviewers: unknown, approvals: unknown): Review {
  if (!Array.isArray(reviewers)) return "";
  let reviewersKnown = reviewers.length < REVIEWERS_PAGE_SIZE;
  for (const value of reviewers) {
    const reviewer = record(value);
    if (!positiveInteger(record(reviewer?.user)?.id)) {
      reviewersKnown = false;
      continue;
    }
    switch (reviewer?.state) {
      case "requested_changes":
        return "R×";
      case "unreviewed":
      case "review_started":
      case "reviewed":
      case "approved":
      case "unapproved":
        break;
      default:
        reviewersKnown = false;
    }
  }
  if (!reviewersKnown) return "";
  const approval = record(approvals);
  if (approval?.approvals_left !== 0 || (Object.hasOwn(approval, "approved") && approval.approved !== true)) {
    return "";
  }
  return Array.isArray(approval.approved_by) &&
    approval.approved_by.some((value) => positiveInteger(record(record(value)?.user)?.id))
    ? "R✓"
    : "";
}

function compactStatus(state: GitlabMrSnapshot["state"], pipeline: string, review: Review): string {
  if (state === "merged") return "M";
  if (state === "closed") return "C";
  if (state === "draft") return "D";
  if (pipeline === "×") return pipeline;
  if (review === "R×") return review;
  if (pipeline === "…" || pipeline === "!") return pipeline;
  return review || pipeline;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}
