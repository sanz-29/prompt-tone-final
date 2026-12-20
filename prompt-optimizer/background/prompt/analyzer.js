import { AppError, ERROR_CODES } from "../security/errors.js";
import { validatePromptText } from "../security/schemas.js";
import { detectDomainSignals } from "./intentDetector.js";

const GREETING_PATTERN =
  /^(?:hi|hello|hey|thanks|thank you|ok|okay|yes|no)[.!\s]*$/i;
const VAGUE_OBJECTIVE_PATTERN =
  /^(?:please\s+)?(?:help(?:\s+me)?(?:\s+with)?|assist(?:\s+me)?(?:\s+with)?|do|make|fix|improve|handle|sort|deal\s+with)\s+(?:this|it|that|something|stuff|things|my\s+(?:stuff|things|project|work))(?:\s+(?:better|please|for\s+me))?[.?!]*$/i;
const ACTION_VERB_PATTERN =
  /\b(?:write|create|draft|explain|describe|analy[sz]e|compare|build|design|develop|generate|summari[sz]e|list|provide|give|make|help|teach|show|find|evaluate|review|refactor|debug|fix|improve|optimi[sz]e|translate|convert|calculate|solve|plan|outline|brainstorm|research|investigate|recommend|suggest|propose|prepare|rewrite|edit|proofread|code|implement|use|choose|rank)\b/i;
const QUESTION_START_PATTERN =
  /^(?:what|why|how|when|where|who|which|can|could|should|would|is|are|do|does|did)\b/i;
const EXPLICIT_CONTEXT_PATTERN =
  /\b(?:given|currently|because|since|audience|readers|users|customers|project|codebase|dataset|data|we\s+use|we\s+are|we're|i\s+use|i\s+am|i'm|for\s+my|for\s+our|for\s+a|for\s+an|based\s+on|this\s+(?:function|code|error|dataset|document|project|request|prompt))\b/i;
const CONTEXT_HEADER_PATTERN = /(?:^|\s)(?:context|background)\s*:/i;
const SOFT_CONTEXT_PATTERN = /\b(?:about|for|with|using|without|from|in)\b/i;
const CONSTRAINTS_PATTERN =
  /\b(?:must|should|shall|need\s+to|needs\s+to|required?|requirements?|constraints?|only|avoid|don't|do\s+not|never|without|exclude|include|limit|limited|at\s+most|at\s+least|no\s+more\s+than|under|within|keep|preserve|unchanged|exactly)\b|\b\d+\s*(?:words?|sentences?|paragraphs?|items?|steps?|characters?|minutes?|examples?)\b/i;
const FORMAT_HINTS = Object.freeze([
  ["json", /\bjson\b/i],
  ["yaml", /\byaml\b/i],
  ["csv", /\bcsv\b/i],
  ["xml", /\bxml\b/i],
  ["markdown", /\bmarkdown\b/i],
  ["table", /\btable\b/i],
  ["bullet list", /\bbullet(?:ed)?(?:\s+list|\s+points?)?\b/i],
  ["numbered list", /\bnumbered(?:\s+list)?\b/i],
  ["outline", /\boutline\b/i],
  ["diff", /\bdiff\b/i],
  ["report", /\breport\b/i],
  ["essay", /\bessay\b/i],
  ["summary", /\bsummary\b/i],
  ["checklist", /\bchecklist\b/i],
  ["step-by-step", /\bstep[- ]by[- ]step\b/i],
  ["sections", /\bsections?\b/i],
  ["template", /\btemplate\b/i],
  ["code block", /\bcode\s+block\b/i],
  ["list", /\b(?:list|bullets)\b/i],
  ["paragraphs", /\bparagraphs?\b/i],
  ["schema", /\bschema\b/i]
]);
const QUANTITY_PATTERN = /\b\d+\b|\b(?:first|second|third)\b/i;

function uniq(items) {
  return [...new Set(items)];
}

function collectFormatHints(normalized) {
  const hints = [];
  for (const [label, pattern] of FORMAT_HINTS) {
    if (pattern.test(normalized)) {
      hints.push(label);
    }
  }
  return uniq(hints);
}

/**
 * Deterministic local analysis of a user prompt. It reports observed
 * structure only and never fills missing facts with invented details.
 */
export function analyzePrompt(prompt) {
  const normalized = validatePromptText(prompt);
  const words = normalized.split(/\s+/).filter(Boolean);

  const isQuestion = normalized.endsWith("?") || QUESTION_START_PATTERN.test(normalized);
  const hasActionVerb = ACTION_VERB_PATTERN.test(normalized);
  let objectiveClarity;
  if (
    words.length < 2 ||
    GREETING_PATTERN.test(normalized) ||
    VAGUE_OBJECTIVE_PATTERN.test(normalized)
  ) {
    objectiveClarity = "vague";
  } else if (hasActionVerb || isQuestion) {
    objectiveClarity = "clear";
  } else {
    objectiveClarity = "partial";
  }

  const hasExplicitContext =
    CONTEXT_HEADER_PATTERN.test(normalized) || EXPLICIT_CONTEXT_PATTERN.test(normalized);
  let contextAvailability;
  if (hasExplicitContext) {
    contextAvailability = "present";
  } else if (words.length >= 12 || SOFT_CONTEXT_PATTERN.test(normalized)) {
    contextAvailability = "limited";
  } else {
    contextAvailability = "missing";
  }

  const hasConstraints = CONSTRAINTS_PATTERN.test(normalized);
  const outputFormatHints = collectFormatHints(normalized);
  const outputFormatSpecified = outputFormatHints.length > 0;
  const domainSignals = detectDomainSignals(normalized);

  let specificityScore = 0;
  if (words.length >= 12) specificityScore += 1;
  if (contextAvailability === "present") specificityScore += 1;
  if (hasConstraints) specificityScore += 1;
  if (outputFormatSpecified) specificityScore += 1;
  if (domainSignals.length > 0) specificityScore += 1;
  if (QUANTITY_PATTERN.test(normalized)) specificityScore += 1;

  const specificity =
    specificityScore >= 4 ? "high" : specificityScore >= 2 ? "medium" : "low";

  const missingInformation = [];
  if (objectiveClarity === "vague") missingInformation.push("clear objective");
  if (contextAvailability === "missing") missingInformation.push("context");
  if (!hasConstraints) missingInformation.push("constraints");
  if (!outputFormatSpecified) missingInformation.push("output format");

  const ambiguity =
    objectiveClarity === "vague"
      ? "high"
      : missingInformation.length >= 2
        ? "medium"
        : "low";

  return Object.freeze({
    charCount: normalized.length,
    wordCount: words.length,
    objectiveClarity,
    contextAvailability,
    missingConstraints: !hasConstraints,
    outputFormatSpecified,
    outputFormatHints: Object.freeze(outputFormatHints),
    specificity,
    ambiguity,
    domainSignals,
    missingInformation: Object.freeze(missingInformation)
  });
}

export function assertAnalyzedPrompt(analysis) {
  if (analysis === null || typeof analysis !== "object" || Array.isArray(analysis)) {
    throw new AppError(ERROR_CODES.INVALID_PAYLOAD);
  }
  return analysis;
}
