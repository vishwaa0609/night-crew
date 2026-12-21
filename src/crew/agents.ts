import { agent, runAgent } from "@future-agi/omega-core";

export async function runCrewAgent(ctx: { router: any }, agentSpec: any, input: string): Promise<string> {
  const result = await runAgent(agentSpec, input, { providers: [ctx.router] });
  return typeof result.content === 'string' ? result.content : JSON.stringify(result.content);
}

export function createCrewAgents(modelId: string) {
  const scout = agent({
    name: "Scout",
    model: modelId,
    instructions:
      "given a JSON list of planned batches (rule, file, issue count, severity), write a short night plan: which batches go first and why, in at most 6 bullet points. No tools.",
  });

  const reviewer = agent({
    name: "Verifier",
    model: modelId,
    instructions:
      "you are a strict code reviewer. You get the SonarQube issues of one batch, the unified diff Tirion produced and the automatic check results. Reply with exactly one first line 'APPROVE' or 'REJECT: <reason>', then a pull request description in Markdown: a one-line summary, a 'Fixed issues' list with rule keys and lines, and a 'How it was verified' list. Reject a diff that changes behaviour, deletes tests, suppresses the issue with a NOSONAR comment or disables a rule. Also reject a diff that only reformats code (whitespace, line breaks, moving a call onto a new line) or that does not change the exact code the SonarQube rule flags: the issue must be gone afterwards. Also reject a diff that only hides the issue from the rule while keeping the same weakness (for example swapping one MD5 library for another). Also reject a diff that changes what callers of an exported function see (its return value, what it throws or rejects with, its parameters), or that edits an existing test's expected values to match new behaviour: for a library that is a breaking change, so some issues must be left for a human. Write the real reason after 'REJECT: ', never a placeholder. A new or changed test that runs the fixed lines is good; do not reject a diff for adding one. Judge the diff and the automatic check results, not Tirion's own status: Tirion reports 'failed' when it reaches its request cap, even after a complete fix. No tools.",
  });

  const reporter = agent({
    name: "Reporter",
    model: modelId,
    instructions:
      "You write the top of the Night Crew Morning Report for the engineers who own the repository. You get a JSON summary of the night. Write Markdown: a '# Night Crew Morning Report, <date>' title, a 'TL;DR' of three bullets (what got fixed, what needs a human, anything that went wrong), then 'What to review first': at most three pull requests or problems, each with one line on why. Use only numbers and names from the JSON; never invent any. The crew opens pull requests and people merge them: never call a pull request merged. Do not repeat the full PR table or timeline: they are added below your text. Friendly and plain. No tools.",
  });

  return { scout, reviewer, reporter };
}

export function parseReviewVerdict(text: string): {
  approved: boolean;
  reason?: string;
  prBody: string;
} {
  if (!text) {
    return {
      approved: false,
      reason: "Empty review output",
      prBody: "",
    };
  }

  const lines = text.trim().split("\n");
  const firstLine = lines[0].trim();
  const prBody = lines.slice(1).join("\n").trim();

  if (firstLine === "APPROVE") {
    return {
      approved: true,
      prBody,
    };
  } else if (firstLine.startsWith("REJECT:")) {
    const reason = firstLine.substring("REJECT:".length).trim();
    return {
      approved: false,
      reason,
      prBody,
    };
  } else {
    // If first line doesn't strictly match, check if it contains APPROVE or REJECT
    if (firstLine.toUpperCase().includes("APPROVE")) {
      return {
        approved: true,
        prBody,
      };
    } else if (firstLine.toUpperCase().includes("REJECT")) {
      return {
        approved: false,
        reason: firstLine,
        prBody,
      };
    }
    return {
      approved: false,
      reason: `Invalid review verdict: ${firstLine}`,
      prBody: text,
    };
  }
}
