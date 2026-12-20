import { AppError, ERROR_CODES } from "../security/errors.js";
import { validatePromptText } from "../security/schemas.js";

/**
 * Local, deterministic intent detection. No network, storage, or logging.
 * Scores are explainable heuristics, not calibrated probabilities.
 */
export const DOMAIN_MODES = Object.freeze([
  "coding",
  "learning",
  "research",
  "business",
  "creative"
]);

const RAW_SIGNALS = Object.freeze({
  coding: {
    phrases: [
      "write a function", "write a program", "write code", "write a script",
      "fix this bug", "fix the bug", "debug this", "code review", "unit test",
      "unit tests", "stack trace", "source code", "api endpoint", "sql query",
      "regular expression", "pull request", "command line", "web app",
      "react component", "refactor this function", "refactor the code"
    ],
    strong: [
      "programming", "code", "coding", "software", "developer", "function",
      "functions", "algorithm", "debug", "refactor", "api", "database", "sql",
      "javascript", "typescript", "python", "java", "c++", "c#", "ruby", "rust",
      "react", "vue", "angular", "node.js", "django", "flask", "docker",
      "kubernetes", "regex", "compiler", "backend", "frontend", "repository",
      "endpoint"
    ],
    common: [
      "program", "method", "class", "variable", "array", "script", "test",
      "tests", "bug", "error", "compile", "runtime", "framework", "library",
      "html", "css", "git", "server", "client", "package", "npm", "pip"
    ],
    patterns: [
      { label: "code fence", weight: 3, source: "```" },
      { label: "arrow function", weight: 2, source: "=>" },
      { label: "code file extension", weight: 2, regex: /\\.(?:js|jsx|ts|tsx|py|java|cpp|cs|go|rs|rb|php|sql)\b/i },
      { label: "shell command", weight: 2, regex: /(?:^|\s)(?:npm|npx|pip|git|docker|curl)\s+[a-z]/i }
    ]
  },
  learning: {
    phrases: [
      "teach me", "help me learn", "help me understand", "help me study",
      "step by step", "step-by-step", "for beginners", "explain like i'm",
      "explain like im", "study plan", "study guide", "practice problems",
      "lesson plan", "homework help", "quiz me", "learn how to",
      "i want to learn"
    ],
    strong: [
      "learn", "learning", "teach", "teaching", "tutor", "tutoring", "lesson",
      "study", "student", "beginner", "homework", "exam", "quiz", "exercise",
      "exercises", "vocabulary", "grammar", "tutorial", "coursework",
      "curriculum", "syllabus", "practice", "fundamentals"
    ],
    common: [
      "explain", "explanation", "understand", "concept", "concepts", "example",
      "examples", "intermediate", "flashcard", "flashcards", "revision",
      "revise", "grade", "school", "college", "university", "course", "drill"
    ],
    patterns: [
      { label: "learner age", weight: 3, regex: /\bfor a \d+-year-old\b/i },
      { label: "grade level", weight: 3, regex: /\bgrade \d+\b/i }
    ]
  },
  research: {
    phrases: [
      "research question", "literature review", "systematic review",
      "compare and contrast", "source quality", "cite sources",
      "academic paper", "research paper", "find sources", "analyze the evidence",
      "research the", "investigate the", "survey the literature",
      "primary sources", "secondary sources", "peer reviewed", "evidence based",
      "meta analysis", "study design", "structured findings", "research on",
      "limitations of"
    ],
    strong: [
      "research", "evidence", "sources", "source", "citation", "citations",
      "cite", "references", "literature", "scholarly", "academic", "hypothesis",
      "methodology", "empirical", "peer-reviewed", "thesis", "dissertation",
      "experiment", "survey", "systematic", "findings", "limitations", "journal",
      "study", "studies", "analyze", "analyse", "analysis", "compare",
      "comparison", "evaluate"
    ],
    common: [
      "paper", "papers", "data", "statistics", "statistical", "scope", "method",
      "methods", "review", "critique", "assess", "claim", "claims", "argument",
      "arguments", "investigate", "examine"
    ],
    patterns: [
      { label: "scholarly identifier", weight: 3, regex: /\b(?:doi|issn|isbn)\b/i }
    ]
  },
  business: {
    phrases: [
      "business plan", "marketing plan", "business proposal", "project proposal",
      "executive summary", "target audience", "success criteria",
      "return on investment", "swot analysis", "brand strategy", "sales pitch",
      "business strategy", "meeting agenda", "professional email",
      "customer persona", "go to market", "key deliverables", "action plan",
      "for my business", "for our company", "for a client", "cover letter",
      "business model"
    ],
    strong: [
      "business", "marketing", "sales", "strategy", "strategic", "stakeholder",
      "stakeholders", "client", "clients", "customer", "customers", "revenue",
      "profit", "roi", "budget", "pricing", "product", "launch", "campaign",
      "brand", "branding", "company", "startup", "enterprise", "corporate",
      "professional", "proposal", "deliverable", "deliverables", "kpi", "kpis",
      "operations", "management", "consulting", "consultant", "finance",
      "financial", "investor", "investors", "pitch", "memo", "swot", "persona"
    ],
    common: [
      "market", "growth", "objective", "objectives", "audience", "plan",
      "planning", "team", "organization", "organisation", "service", "services",
      "offer", "offers", "lead", "leads", "conversion", "workflow", "resume"
    ],
    patterns: []
  },
  creative: {
    phrases: [
      "short story", "write a poem", "write a song", "song lyrics",
      "creative writing", "brainstorm ideas", "film script", "screenplay",
      "character sketch", "world building", "once upon a time", "fairy tale",
      "science fiction", "flash fiction", "blog post", "social media post",
      "video script", "podcast intro", "story about", "poem about", "song about",
      "short film", "write a story", "creative brief"
    ],
    strong: [
      "story", "stories", "poem", "poems", "poetry", "novel", "fiction",
      "character", "characters", "plot", "narrative", "screenplay", "script",
      "dialogue", "lyrics", "song", "songs", "creative", "imagination",
      "imaginative", "brainstorm", "slogan", "tagline", "caption", "captions",
      "fantasy", "sci-fi", "horror", "romance", "comedy", "joke", "jokes",
      "pun", "riddle", "metaphor", "haiku", "limerick", "blog", "podcast"
    ],
    common: [
      "tone", "style", "mood", "scene", "setting", "voice", "narrator",
      "readers", "fictional", "imagine"
    ],
    patterns: []
  }
});

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const WORD_BOUNDARY = "(?:^|[^a-z0-9_])";
const WORD_END = "(?=$|[^a-z0-9_])";

function compilePhrase(phrase, weight, label) {
  const body = escapeRegExp(phrase).replace(/ /g, "\\s+");
  return {
    label,
    weight,
    regex: new RegExp(`${WORD_BOUNDARY}${body}${WORD_END}`, "i")
  };
}

function compilePattern(pattern) {
  if (pattern.regex) {
    return { label: pattern.label, weight: pattern.weight, regex: pattern.regex };
  }
  return compilePhrase(pattern.source, pattern.weight, pattern.label);
}

const SIGNALS = Object.freeze(
  Object.fromEntries(
    DOMAIN_MODES.map((mode) => {
      const raw = RAW_SIGNALS[mode];
      const compiled = [
        ...raw.phrases.map((phrase) => compilePhrase(phrase, 4, phrase)),
        ...raw.strong.map((word) => compilePhrase(word, 2, word)),
        ...raw.common.map((word) => compilePhrase(word, 1, word)),
        ...raw.patterns.map(compilePattern)
      ];
      return [mode, Object.freeze(compiled)];
    })
  )
);

function normalizeText(prompt) {
  return prompt.toLowerCase().replace(/\s+/g, " ").trim();
}

function scoreMode(mode, normalized) {
  let score = 0;
  const matched = [];
  for (const signal of SIGNALS[mode]) {
    if (signal.regex.test(normalized)) {
      score += signal.weight;
      if (matched.length < 4) {
        matched.push(signal.label);
      }
    }
  }
  return { mode, score, matched };
}

function scoreAll(normalized) {
  return DOMAIN_MODES.map((mode) => scoreMode(mode, normalized)).sort(
    (left, right) =>
      right.score - left.score ||
      DOMAIN_MODES.indexOf(left.mode) - DOMAIN_MODES.indexOf(right.mode)
  );
}

function toResult(selected, confidence, reason, top, scores) {
  const alternatives = scores
    .filter((item) => item.mode !== selected && item.score > 0)
    .slice(0, 2)
    .map((item) => Object.freeze({ mode: item.mode, heuristicScore: item.score }));

  return Object.freeze({
    mode: selected,
    confidence,
    reason,
    heuristicScore: selected === "general" ? 0 : top.score,
    alternatives: Object.freeze(alternatives),
    method: "local-heuristic"
  });
}

/**
 * Detect the likely optimization mode from one prompt.
 * Returns `general` with `low` confidence when evidence is weak or tied.
 */
export function detectIntent(prompt) {
  const normalized = normalizeText(validatePromptText(prompt));
  const scores = scoreAll(normalized);
  const top = scores[0];
  const second = scores[1];
  const margin = top.score - (second ? second.score : 0);

  let selected = "general";
  let confidence = "low";
  if (top.score >= 4 && margin >= 2) {
    selected = top.mode;
    confidence = "high";
  } else if (top.score >= 3 && margin >= 1) {
    selected = top.mode;
    confidence = "medium";
  }

  if (selected === "general") {
    return toResult(
      selected,
      "low",
      "Insufficient distinct domain signal; defaulted to general.",
      top,
      scores
    );
  }

  const labels = top.matched.length > 0 ? `: ${top.matched.join(", ")}` : "";
  return toResult(
    selected,
    confidence,
    `Matched ${selected} signals${labels}.`,
    top,
    scores
  );
}

/**
 * Ordered domain labels with positive heuristic evidence (used by analyzer).
 */
export function detectDomainSignals(prompt) {
  const normalized = normalizeText(validatePromptText(prompt));
  return Object.freeze(
    scoreAll(normalized)
      .filter((item) => item.score > 0)
      .map((item) => item.mode)
  );
}
