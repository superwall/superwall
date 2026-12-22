import { UsageError, type CommandContext } from "@/program/command";
import { renderValue } from "@/core/main/views";
import { attribute, hasLinkage, linkTo, relatedId } from "./json-api";
import { plural } from "./operation";
import { printAscPlan } from "./print";
import { createAscSession, type AscSession } from "./session";
import { KINDS, resolveAscAppId, resolveSubmitProducts } from "./targets";

interface SubmitInput {
  ascApp: string | undefined;
  subscription: string[];
  group: string[];
  iap: string[];
  team: string | undefined;
  key: string | undefined;
}

export interface SubmissionItem {
  relationship: string;
  type: string;
  id: string;
}

interface SubmissionView {
  id: string;
  state?: string;
  reused: boolean;
  kept?: SubmissionItem[];
}

const keyOf = (relationship: string, id: string) => `${relationship} ${id}`;

const ITEM_RELATIONSHIPS = ["appStoreVersion", "subscriptionGroupVersion", "subscriptionVersion", "inAppPurchaseVersion"] as const;

async function listSubmittedItems(session: AscSession, submission: string): Promise<Set<string>> {
  const document = await session.list(`/v1/reviewSubmissions/${submission}/items?include=${ITEM_RELATIONSHIPS.join(",")}&limit=200`);
  if (!document) throw new Error(`Could not read the items of review submission ${submission}.`);
  const present = new Set<string>();
  for (const resource of document.data) {
    if (attribute(resource, "state") === "REMOVED") continue;
    if (!ITEM_RELATIONSHIPS.some((relationship) => hasLinkage(resource, relationship))) {
      throw new Error(
        `Apple didn't say what item ${resource.id} of review submission ${submission} holds, so nothing was added. Check the submission in App Store Connect, then run this again.`,
      );
    }
    for (const relationship of ITEM_RELATIONSHIPS) {
      const id = relatedId(resource, relationship);
      if (id) present.add(keyOf(relationship, id));
    }
  }
  return present;
}

export async function createReviewSubmission(session: AscSession, app: string, platform: string, items: readonly SubmissionItem[]): Promise<SubmissionView> {
  const open = await session.get(`/v1/reviewSubmissions?filter[app]=${app}&filter[state]=READY_FOR_REVIEW&filter[platform]=${platform}&limit=1`);
  const reused = open?.data[0];
  const submission =
    reused ??
    (await session.send(
      "post",
      "/v1/reviewSubmissions",
      { data: { type: "reviewSubmissions", attributes: { platform }, relationships: { app: linkTo("apps", app) } } },
      "submission",
    ));
  if (!submission) throw new Error("Apple opened no review submission.");
  const present = reused ? await listSubmittedItems(session, reused.id) : new Set<string>();
  const kept = items.filter((item) => present.has(keyOf(item.relationship, item.id)));
  for (const item of items.filter((candidate) => !present.has(keyOf(candidate.relationship, candidate.id)))) {
    await session.send(
      "post",
      "/v1/reviewSubmissionItems",
      { data: { type: "reviewSubmissionItems", relationships: { reviewSubmission: linkTo("reviewSubmissions", submission.id), [item.relationship]: linkTo(item.type, item.id) } } },
      "item",
    );
  }
  const submitted = await session.send("patch", `/v1/reviewSubmissions/${submission.id}`, {
    data: { type: "reviewSubmissions", id: submission.id, attributes: { submitted: true } },
  });
  const state = submitted ? attribute(submitted, "state") : undefined;
  return { id: submission.id, ...(state ? { state } : {}), reused: reused !== undefined, ...(kept.length ? { kept } : {}) };
}

export async function runAscSubmit(ctx: CommandContext<"required">, input: SubmitInput): Promise<void> {
  if (!input.ascApp) throw new UsageError("Pass --asc-app <id|bundle id>: the App Store app to submit for.");
  if (input.group.length + input.subscription.length + input.iap.length === 0) throw new UsageError("Say what to submit: --subscription, --group or --iap <id>, each as often as needed.");
  const session = await createAscSession(ctx, { team: input.team, key: input.key });
  const app = await resolveAscAppId(session, input.ascApp);
  const items = await resolveSubmitProducts(session, input);
  const submission = await createReviewSubmission(
    session,
    app,
    "IOS",
    items.map(({ kind, version }) => ({ relationship: KINDS[kind].submitItem, type: KINDS[kind].versionType, id: version.id })),
  );
  if (session.dryRun) return printAscPlan(ctx, session.planned);
  renderValue(
    ctx,
    { reviewSubmission: submission, items },
    `Submitted ${plural(items.length, "item")} for review`,
  );
}
