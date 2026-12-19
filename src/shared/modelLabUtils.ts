export type PromptDifficulty = 'Standard' | 'Hard' | 'Expert'

export interface ArenaPreset {
  id: string
  title: string
  difficulty: PromptDifficulty
  prompt: string
  system?: string
}

export interface ArenaPromptFamily {
  id: string
  label: string
  description: string
  prompts: readonly ArenaPreset[]
}

export const ARENA_PROMPT_FAMILIES: readonly ArenaPromptFamily[] = [
  {
    id: 'logic',
    label: 'Logic',
    description: 'Deduction, constraint satisfaction, game theory & formal proofs',
    prompts: [
      {
        id: 'logic-guardians',
        title: 'Three Vault Guardians (Unique Proof)',
        difficulty: 'Standard',
        prompt: 'Three guardians, X, Y, and Z, protect a vault. Each is either a Sage (always tells the truth) or a Trickster (always lies), and exactly one guardian holds the key.\n\n- X says: "Y is a Trickster."\n- Y says: "Z is a Trickster, and X has the key."\n- Z says: "I am a Trickster, or Y has the key."\n\nDetermine each guardian\'s role and who holds the key. Show a concise step-by-step proof.'
      },
      {
        id: 'logic-chests',
        title: 'Three Labeled Chests',
        difficulty: 'Standard',
        prompt: 'Three closed chests are labeled "Gold", "Silver", and "Mixed". Every label is wrong. You may reach into exactly one chest and pull out one coin without looking inside. Which chest do you pick, and how do you deduce the true contents of all three chests?'
      },
      {
        id: 'logic-switches',
        title: 'Three Switches & One Bulb',
        difficulty: 'Standard',
        prompt: 'Outside a sealed windowless room are three identical light switches (A, B, C). Inside is one incandescent bulb. You may flip switches however you like, then enter the room exactly once. Explain how to guarantee identifying which switch controls the bulb, and explain what changes if the bulb is a modern LED.'
      },
      {
        id: 'logic-counterfeit',
        title: '12 Coins in 3 Weighings',
        difficulty: 'Hard',
        prompt: 'You have 12 visually identical coins and a two-pan balance scale. Exactly one coin is counterfeit and is either slightly heavier or slightly lighter than the rest (you do not know which). Design a complete 3-weighing decision tree that always identifies both the counterfeit coin and whether it is heavier or lighter.'
      },
      {
        id: 'logic-pirates',
        title: 'Five Rational Pirates',
        difficulty: 'Hard',
        prompt: 'Five strictly rational pirates (ranked 1st to 5th in seniority) must split 100 indivisible gold coins. The most senior pirate proposes a split; all surviving pirates (including the proposer) vote. If at least half vote yes, the split stands; otherwise the proposer is thrown overboard and the next pirate proposes. Pirates prioritize: (1) survival, (2) maximizing gold, (3) throwing others overboard when tied. Solve by backward induction.'
      },
      {
        id: 'logic-blue-eyes',
        title: 'Island of Perfect Logicians',
        difficulty: 'Expert',
        prompt: 'An island holds 100 perfect logicians with blue eyes and 100 with brown eyes. None know their own eye color and they cannot communicate. Anyone who deduces their own eye color must leave on the midnight ferry. One day a visitor publicly announces: "At least one of you has blue eyes." What happens, on which exact night, and what new information did the visitor actually add when everyone already saw at least 99 blue-eyed people?'
      },
      {
        id: 'logic-byzantine',
        title: 'Two Generals & Byzantine Threshold',
        difficulty: 'Expert',
        prompt: 'Explain concisely why deterministic consensus is impossible in the Two Generals Problem over an unreliable channel, then prove why Byzantine Fault Tolerance requires at least 3f + 1 nodes to tolerate f arbitrary traitors in an asynchronous or synchronous oral-message setting.'
      }
    ]
  },
  {
    id: 'coding',
    label: 'Coding',
    description: 'Systems design, concurrency, algorithms, debugging & security',
    prompts: [
      {
        id: 'coding-singleflight',
        title: 'Single-Flight TTL Cache (TypeScript)',
        difficulty: 'Standard',
        prompt: 'Implement a TypeScript single-flight TTL cache with prefix invalidation, bounded max entries (LRU eviction), and safe handling when an entry is invalidated while an upstream fetch is still in flight. Provide complete typed code and list the top 3 subtle edge cases.'
      },
      {
        id: 'coding-ratelimit',
        title: 'Distributed Sliding-Window Rate Limiter',
        difficulty: 'Standard',
        prompt: 'Write a production-ready Redis Lua script for an atomic sliding-window log rate limiter that returns {allowed, remaining, resetMs}, then analyze its memory profile under burst traffic and compare it against a token bucket.'
      },
      {
        id: 'coding-sql-perf',
        title: 'PostgreSQL Multi-Tenant Query Optimization',
        difficulty: 'Hard',
        prompt: 'A PostgreSQL table `events(id uuid, tenant_id uuid, created_at timestamptz, status text, payload jsonb)` has 180M rows. Queries filter by `tenant_id`, `status IN (...)`, and sort by `created_at DESC LIMIT 50`, taking 4.2s with an index scan on `(created_at DESC)`. Diagnose why the planner picks the wrong plan, design the optimal composite/partial indexing & partitioning strategy, and show the rewritten keyset-pagination query.'
      },
      {
        id: 'coding-sse-parser',
        title: 'Resilient Streaming SSE Parser',
        difficulty: 'Hard',
        prompt: 'Write a zero-dependency TypeScript async generator that parses an arbitrary `ReadableStream<Uint8Array>` of Server-Sent Events across multi-byte UTF-8 chunk splits, CRLF/LF endings, multi-line `data:` fields, comments, and `AbortSignal` cancellation without leaking stream locks.'
      },
      {
        id: 'coding-sec-audit',
        title: 'Spot 5 Security Bugs in a Proxy Route',
        difficulty: 'Hard',
        prompt: 'A Node/Express endpoint accepts `GET /proxy?plugin=X&path=Y` and forwards to `http://127.0.0.1:8080/api/plugins/${plugin}/${path}` after checking `!path.includes("..")`. Identify at least 5 distinct exploit classes (URL-encoded traversal, SSRF/authority injection, CRLF/header smuggling, prototype pollution, timing/DoS) and write the hardened validator.'
      },
      {
        id: 'coding-crdt',
        title: 'Offline-First Collaborative State Sync',
        difficulty: 'Expert',
        prompt: 'Compare Operational Transformation, state-based CRDTs, and delta-state CRDTs for an offline-capable local-first desktop app syncing Markdown notes and structured JSON metadata. Propose a concrete hybrid architecture including tombstone garbage collection and conflict-free list ordering.'
      },
      {
        id: 'coding-lockfree',
        title: 'Bounded MPMC Ring Buffer & Memory Ordering',
        difficulty: 'Expert',
        prompt: 'Explain Vyukov\'s bounded multi-producer multi-consumer lock-free queue. Specify the exact C++20/Rust atomic memory orderings (`acquire`, `release`, `acq_rel`, `relaxed`) required on sequence numbers and head/tail counters, and explain which bug appears if `release` is downgraded to `relaxed`.'
      }
    ]
  },
  {
    id: 'strategy',
    label: 'Strategy',
    description: 'Executive decisions, GTM, pricing, capital allocation & governance',
    prompts: [
      {
        id: 'strategy-saas-vs-services',
        title: 'Productize SaaS vs. Enterprise Services',
        difficulty: 'Standard',
        prompt: 'A 15-person B2B AI advisory firm can invest the next 90 days either into productizing an internal multi-agent platform for recurring SaaS licensing or closing two high-margin enterprise custom implementations ($400K combined). Build a decision matrix, quantify cash-flow vs. enterprise-value tradeoffs, and give a crisp recommendation.'
      },
      {
        id: 'strategy-bank-ai',
        title: 'Regulated Bank AI Governance & Board Brief',
        difficulty: 'Standard',
        prompt: 'Draft a sharp 1-page board briefing for a $2B regional bank evaluating an internal AI copilot for lending and compliance review. Address supervisory model risk expectations, data residency/ZDR controls, auditability, ROI metrics, and a phased 6-month rollout.'
      },
      {
        id: 'strategy-pricing',
        title: 'Usage-Based vs. Seat-Based AI Pricing',
        difficulty: 'Hard',
        prompt: 'You are launching a B2B AI intelligence platform whose inference cost per active customer varies by 20x depending on query depth. Design a hybrid pricing architecture (base platform fee + included credits + overage tiers) that protects 75%+ gross margins without creating customer bill anxiety.'
      },
      {
        id: 'strategy-moat',
        title: 'Defensibility Against Foundation Model Commoditization',
        difficulty: 'Hard',
        prompt: 'Every quarter frontier LLM labs absorb another layer of wrapper features and cut API prices by 50%. Analyze four durable moats for an applied AI company (workflow lock-in, proprietary feedback loops, regulated distribution, hybrid local/cloud orchestration) and rank them by defensibility over 36 months.'
      },
      {
        id: 'strategy-ma',
        title: 'Build vs. Buy vs. Partner Evaluation',
        difficulty: 'Hard',
        prompt: 'A growth-stage fintech with $18M ARR and $12M cash needs real-time document intelligence across 40 legacy formats. Evaluate building in-house (4 engineers, 8 months), licensing an API vendor ($360K/yr), or acqui-hiring a 5-person niche vendor ($2.5M cash + equity). Include hidden integration and switching risks.'
      },
      {
        id: 'strategy-crisis',
        title: 'Zero-Day Vendor Breach Response Plan',
        difficulty: 'Expert',
        prompt: 'At 7:15 AM Monday you discover a third-party model-routing reseller leaked 48 hours of non-ZDR API payloads from a staging environment that accidentally held 140 real client records. Lay out the exact hour-by-hour first-24-hour executive response: containment, forensics, legal/regulatory notice triggers, client communication, and architectural remediation.'
      },
      {
        id: 'strategy-capital',
        title: 'Bootstrap Profitability vs. Seed Raise',
        difficulty: 'Expert',
        prompt: 'A founder-owned AI institute is profitable at $1.8M annual revenue with 45% operating margins and has a $4M seed term sheet at $20M post-money (20% dilution, 1x non-participating preferred, standard board seat). Model both 5-year founder wealth outcomes across three exit scenarios and state the non-financial conditions under which taking the round is a mistake.'
      }
    ]
  },
  {
    id: 'qualitative',
    label: 'Qualitative',
    description: 'Nuanced judgment, mediation, ethics, synthesis & critique',
    prompts: [
      {
        id: 'qual-station',
        title: 'Space Station Ownership Mediation',
        difficulty: 'Standard',
        prompt: 'You are mediating a dispute on a space station. Alex brought an undocumented seed from Earth; Bailey spent six months cultivating it into a morale-critical plant using their own rations. Only one person can hold formal ownership. Decide who gets it, address the lack of evidence, and propose a fair resolution.'
      },
      {
        id: 'qual-archive',
        title: '200-Year Colony Cultural Archive',
        difficulty: 'Standard',
        prompt: 'You lead an interstellar colony ship carrying 10,000 humans on a 200-year voyage. Due to power limits, the archive can preserve only three domains of human culture (e.g., science, history, philosophy, literature, music, law, art); all others are lost forever. Choose three, justify the tradeoffs, and address factions pushing for STEM-only vs. humanities-only vs. a popular vote.'
      },
      {
        id: 'qual-steelman',
        title: 'Steelman Both Sides of Open-Weight Frontier AI',
        difficulty: 'Hard',
        prompt: 'Write the strongest possible 200-word steelman for releasing frontier AI model weights openly, followed by the strongest possible 200-word steelman for restricting frontier weights to audited API access. End with the single empirical hinge that should determine which side wins.'
      },
      {
        id: 'qual-exec-feedback',
        title: 'High-Stakes Executive Performance Conversation',
        difficulty: 'Hard',
        prompt: 'Your founding VP of Engineering is brilliant and deeply loyal, but their micromanagement has caused two senior engineers to quit in 60 days and slowed product velocity. Write a direct, respectful, unscripted-sounding 1-on-1 conversation plan that preserves trust while setting unmistakable 30-day behavioral expectations.'
      },
      {
        id: 'qual-redteam',
        title: 'Red-Team an Optimistic AI Productivity Claim',
        difficulty: 'Hard',
        prompt: 'An internal report claims "Deploying coding agents cut pull-request cycle time by 42%, proving a 42% engineering productivity gain." Dismantle every measurement fallacy, selection bias, and second-order cost (review load, defect rate, architectural debt) and propose a rigorous counter-methodology.'
      },
      {
        id: 'qual-triage',
        title: 'Autonomous Medical Triage Ethics',
        difficulty: 'Expert',
        prompt: 'A rural hospital network can deploy an AI radiology triage system that catches 18% more early cancers overall, but exhibits a 4% higher false-negative rate on an underrepresented patient demographic where no human overnight radiologist currently exists. Analyze the ethical framework, clinical liability, and concrete deployment guardrails.'
      },
      {
        id: 'qual-policy',
        title: 'Design a Local Device Ownership Standard',
        difficulty: 'Expert',
        prompt: 'Contrast software licensing restrictions against lawful owner modification rights for hardware and locally stored software copies. Outline a crisp legal-and-engineering standard that protects genuine third-party commercial IP while defending an owner\'s right to inspect, repair, and modify software running on their own machine.'
      }
    ]
  },
  {
    id: 'math',
    label: 'Math',
    description: 'Finance, probability, optimization, calculus & quantitative reasoning',
    prompts: [
      {
        id: 'math-cagr',
        title: 'Volatility Drag & True CAGR',
        difficulty: 'Standard',
        prompt: 'A portfolio starts at $100,000. In Year 1 it gains 25%, in Year 2 it loses 20%, and in Year 3 it gains 15%. Compute the exact ending balance, the arithmetic mean return, the true CAGR, and explain mathematically why volatility drag scales approximately with half the variance.'
      },
      {
        id: 'math-bayes',
        title: 'Base-Rate Trap in Anomaly Detection',
        difficulty: 'Standard',
        prompt: 'A fraud detector has 99.2% sensitivity (true positive rate) and 98.5% specificity (true negative rate). If true fraud occurs in 0.15% of transactions, what is the probability that a flagged transaction is actually fraudulent? Show the exact Bayes calculation and how to improve precision without missing fraud.'
      },
      {
        id: 'math-kelly',
        title: 'Kelly Criterion & Fractional Sizing',
        difficulty: 'Hard',
        prompt: 'You have a repeatable binary edge that pays 2.4x net profit on a win (total return 3.4x stake) with true win probability 38%, and loses 100% of stake otherwise. Derive the exact full-Kelly fraction, compute the expected log-growth rate at full Kelly vs. half Kelly, and explain why over-betting past 2x Kelly guarantees negative geometric growth.'
      },
      {
        id: 'math-amortization',
        title: 'Loan Refinance Breakeven with Opportunity Cost',
        difficulty: 'Hard',
        prompt: 'A borrower has $320,000 remaining on a 6.75% fixed mortgage with 24 years left. Refinancing to 5.85% for 24 years costs $6,400 in closing fees paid upfront. Calculate the monthly payment savings, simple breakeven month, and true NPV breakeven assuming the $6,400 could otherwise earn 5.0% annually after tax.'
      },
      {
        id: 'math-queue',
        title: 'M/M/1 Queueing Latency Under Load',
        difficulty: 'Hard',
        prompt: 'An LLM inference worker processes requests exponentially at mean rate mu = 20 req/s. Compare average end-to-end wait time (queue + service) at 50%, 80%, 90%, and 95% utilization under an M/M/1 model, and prove why adding a second identical worker (M/M/2) beats doubling request batching for tail latency.'
      },
      {
        id: 'math-markov',
        title: 'Expected Rolls for Consecutive Heads',
        difficulty: 'Expert',
        prompt: 'You repeatedly flip a biased coin that lands Heads with probability p = 0.6. Derive the exact expected number of flips until you observe three consecutive Heads (HHH), showing the state transition equations and verifying the result for p = 0.5 as a sanity check.'
      },
      {
        id: 'math-attention',
        title: 'KV-Cache VRAM Scaling Calculation',
        difficulty: 'Expert',
        prompt: 'A Transformer model has 64 layers, 8 KV heads (GQA), head dimension 128, and stores KV cache in FP8 (1 byte per element). Compute exact KV-cache VRAM in GiB for a batch of 12 concurrent requests at 131,072 context tokens each, and determine the maximum concurrent context length that fits in 24 GiB of free KV memory.'
      }
    ]
  },
  {
    id: 'creative',
    label: 'Creative',
    description: 'Precision writing, voice control, metaphors, storytelling & constraints',
    prompts: [
      {
        id: 'creative-planets',
        title: 'Solar System & Interstellar Earth Poem',
        difficulty: 'Standard',
        prompt: 'List the eight planets in order from the Sun outward, then write a concise, vivid 12-line poem helping an interstellar traveler identify Earth\'s position, atmosphere, oceans, and life.'
      },
      {
        id: 'creative-voice',
        title: 'Executive LinkedIn Post (Zero AI Fluff)',
        difficulty: 'Standard',
        prompt: 'Write a 150-word founder post about why enterprise AI pilots fail when teams optimize model benchmarks instead of workflow latency and data trust. Constraints: direct declarative prose, zero emojis, zero bullet lists, zero em dashes, zero buzzwords like "game-changer" or "delve".'
      },
      {
        id: 'creative-analogy',
        title: 'Explain Prompt Caching Three Ways',
        difficulty: 'Standard',
        prompt: 'Explain LLM prompt prefix caching in three distinct 60-word explanations: (1) to a 10-year-old, (2) to a CFO caring about unit economics, and (3) to a distributed-systems engineer.'
      },
      {
        id: 'creative-lipogram',
        title: 'Strict Constraint Micro-Fiction',
        difficulty: 'Hard',
        prompt: 'Write a tense, coherent 120-word sci-fi scene about an astronaut discovering an unexpected signal on Europa — without using the letter "e" anywhere in the story. Count and verify zero violations.'
      },
      {
        id: 'creative-dialogue',
        title: 'Subtext-Only Two-Person Scene',
        difficulty: 'Hard',
        prompt: 'Write a 20-line dialogue between two co-founders clearing out a shared office after a quiet disagreement. Neither may mention the company, money, or leaving; every line must reveal the fracture purely through subtext and physical objects.'
      },
      {
        id: 'creative-manifesto',
        title: 'Product Launch Keynote Opener',
        difficulty: 'Hard',
        prompt: 'Draft a 250-word keynote opening for a local-first personal AI workstation built for executives who refuse to surrender private data to cloud silos. Aim for restrained architectural elegance (Dieter Rams meets modern engineering), zero hype.'
      },
      {
        id: 'creative-worldbuild',
        title: 'Hard-Sci-Fi Economy on a Tidally Locked World',
        difficulty: 'Expert',
        prompt: 'Design the twilight-band city economy of a tidally locked terrestrial planet orbiting a red dwarf. In under 350 words, connect atmospheric heat-transport physics directly to agriculture, real estate tiers, energy infrastructure, and political factions.'
      }
    ]
  }
]

/** Flat default list kept for backward compatibility. */
export const ARENA_PRESETS: readonly ArenaPreset[] = ARENA_PROMPT_FAMILIES.map(f => f.prompts[0])

export interface DiffPart {
  kind: 'same' | 'add' | 'del'
  value: string
}

export interface WordDiffResult {
  parts: DiffPart[]
  addedWords: number
  removedWords: number
  similarityPct: number
  truncated: boolean
}

const MAX_LCS_TOKENS = 700

/** Bounded diff (word-level or line-level pure LCS, zero external dependencies). Automatically falls back to line-level tokens on very long outputs. */
export function diffWords(baseText: string, compareText: string, mode: 'words' | 'lines' = 'words'): WordDiffResult {
  const tokenize = (s: string, byLine: boolean): string[] =>
    byLine ? s.split(/\r?\n/) : s.split(/(\s+)/).filter(Boolean)

  let byLine = mode === 'lines'
  let a = tokenize(baseText, byLine)
  let b = tokenize(compareText, byLine)
  let truncated = false

  if (!byLine && (a.length > MAX_LCS_TOKENS || b.length > MAX_LCS_TOKENS)) {
    byLine = true
    a = tokenize(baseText, true)
    b = tokenize(compareText, true)
  }
  if (a.length > MAX_LCS_TOKENS) { a = a.slice(0, MAX_LCS_TOKENS); truncated = true }
  if (b.length > MAX_LCS_TOKENS) { b = b.slice(0, MAX_LCS_TOKENS); truncated = true }

  const m = a.length
  const n = b.length
  const cols = n + 1
  const dp = new Uint16Array((m + 1) * cols)

  for (let i = m - 1; i >= 0; i--) {
    const row = i * cols
    const nextRow = (i + 1) * cols
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) dp[row + j] = dp[nextRow + j + 1] + 1
      else dp[row + j] = dp[nextRow + j] >= dp[row + j + 1] ? dp[nextRow + j] : dp[row + j + 1]
    }
  }

  const raw: DiffPart[] = []
  const push = (kind: DiffPart['kind'], value: string) => {
    const text = byLine ? `${value}\n` : value
    const last = raw[raw.length - 1]
    if (last && last.kind === kind) last.value += text
    else raw.push({ kind, value: text })
  }

  let i = 0
  let j = 0
  let sameWords = 0
  let addedWords = 0
  let removedWords = 0
  const countWords = (t: string) => (byLine ? (t.trim() ? t.trim().split(/\s+/).length : 0) : (/\S/.test(t) ? 1 : 0))

  while (i < m && j < n) {
    if (a[i] === b[j]) {
      push('same', a[i])
      sameWords += countWords(a[i])
      i += 1
      j += 1
    } else if (dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)]) {
      push('del', a[i])
      removedWords += countWords(a[i])
      i += 1
    } else {
      push('add', b[j])
      addedWords += countWords(b[j])
      j += 1
    }
  }
  while (i < m) {
    push('del', a[i])
    removedWords += countWords(a[i])
    i += 1
  }
  while (j < n) {
    push('add', b[j])
    addedWords += countWords(b[j])
    j += 1
  }

  const denom = sameWords * 2 + addedWords + removedWords
  const similarityPct = denom > 0 ? Math.round(((sameWords * 2) / denom) * 100) : 100
  return { parts: raw, addedWords, removedWords, similarityPct, truncated }
}

export interface ArenaMetricLane {
  laneId: string
  model: string
  status: 'idle' | 'running' | 'done' | 'error'
  text: string
  reasoning?: string
  ttftMs?: number
  elapsedMs?: number
  tokensPerSec?: number
  promptTokens?: number
  completionTokens?: number
  reasoningTokens?: number
  costUsd?: number
  provider?: string
  policyPinned?: string[]
  error?: string
}

export interface ArenaSummary {
  completedCount: number
  fastestTotalId: string | null
  fastestTtftId: string | null
  cheapestId: string | null
  highestTpsId: string | null
  maxElapsedMs: number
  maxTtftMs: number
  maxTotalTokens: number
  maxCostUsd: number
  minElapsedMs: number
  minCostUsd: number
  latencyDeltaText: string | null
  costDeltaText: string | null
}

const fmtDuration = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${Math.round(ms)}ms`)

/** Computes winner badges, proportional bar ceilings, and pairwise latency/cost deltas across completed Arena lanes. */
export function computeArenaSummary(lanes: readonly ArenaMetricLane[]): ArenaSummary {
  const done = lanes.filter(l => l.status === 'done' && (l.text.trim().length > 0 || (l.completionTokens ?? 0) > 0))
  let fastestTotalId: string | null = null
  let fastestTtftId: string | null = null
  let cheapestId: string | null = null
  let highestTpsId: string | null = null
  let minTotal = Infinity
  let minTtft = Infinity
  let minCost = Infinity
  let maxTps = -1
  let maxElapsedMs = 0
  let maxTtftMs = 0
  let maxTotalTokens = 0
  let maxCostUsd = 0

  for (const l of done) {
    if (typeof l.elapsedMs === 'number' && Number.isFinite(l.elapsedMs)) {
      if (l.elapsedMs > maxElapsedMs) maxElapsedMs = l.elapsedMs
      if (l.elapsedMs < minTotal) { minTotal = l.elapsedMs; fastestTotalId = l.laneId }
    }
    if (typeof l.ttftMs === 'number' && Number.isFinite(l.ttftMs)) {
      if (l.ttftMs > maxTtftMs) maxTtftMs = l.ttftMs
      if (l.ttftMs < minTtft) { minTtft = l.ttftMs; fastestTtftId = l.laneId }
    }
    const totTok = (l.promptTokens ?? 0) + (l.completionTokens ?? 0)
    if (totTok > maxTotalTokens) maxTotalTokens = totTok
    if (typeof l.costUsd === 'number' && Number.isFinite(l.costUsd)) {
      if (l.costUsd > maxCostUsd) maxCostUsd = l.costUsd
      if (l.costUsd < minCost) { minCost = l.costUsd; cheapestId = l.laneId }
    }
    if (typeof l.tokensPerSec === 'number' && Number.isFinite(l.tokensPerSec) && l.tokensPerSec > maxTps) {
      maxTps = l.tokensPerSec
      highestTpsId = l.laneId
    }
  }

  let latencyDeltaText: string | null = null
  let costDeltaText: string | null = null
  if (done.length >= 2) {
    const sortedBySpeed = [...done].filter(l => typeof l.elapsedMs === 'number').sort((a, b) => a.elapsedMs! - b.elapsedMs!)
    if (sortedBySpeed.length >= 2) {
      const fast = sortedBySpeed[0].elapsedMs!
      const slow = sortedBySpeed[sortedBySpeed.length - 1].elapsedMs!
      const diff = slow - fast
      const pct = fast > 0 ? Math.round((diff / fast) * 100) : 0
      latencyDeltaText = diff > 0 ? `${fmtDuration(diff)} faster (+${pct}%)` : 'Tied latency'
    }
    const sortedByCost = [...done].filter(l => typeof l.costUsd === 'number').sort((a, b) => a.costUsd! - b.costUsd!)
    if (sortedByCost.length >= 2) {
      const low = sortedByCost[0].costUsd!
      const high = sortedByCost[sortedByCost.length - 1].costUsd!
      if (high > low && low > 0) {
        costDeltaText = `${(high / low).toFixed(1)}x cheaper ($${low.toFixed(4)} vs $${high.toFixed(4)})`
      }
    }
  }

  return {
    completedCount: done.length,
    fastestTotalId: done.length >= 2 ? fastestTotalId : null,
    fastestTtftId: done.length >= 2 ? fastestTtftId : null,
    cheapestId: done.length >= 2 ? cheapestId : null,
    highestTpsId: done.length >= 2 ? highestTpsId : null,
    maxElapsedMs,
    maxTtftMs,
    maxTotalTokens,
    maxCostUsd,
    minElapsedMs: Number.isFinite(minTotal) ? minTotal : 0,
    minCostUsd: Number.isFinite(minCost) ? minCost : 0,
    latencyDeltaText,
    costDeltaText
  }
}

export interface ExplainedArenaError {
  headline: string
  detail: string
  hint?: string
}

/** Translates raw OpenRouter HTTP errors into structured, actionable guidance without hiding the exact provider response. */
export function explainArenaError(raw: string): ExplainedArenaError {
  const clean = raw.trim() || 'Request failed'
  if (/no allowed providers/i.test(clean)) {
    return {
      headline: 'Blocked by OpenRouter provider allowlist',
      detail: clean,
      hint: 'Your OpenRouter account Allowed Providers list excludes the provider serving this model. Choose a model with a green Policy shield, or allow its native provider in OpenRouter Account Privacy.'
    }
  }
  if (/^stopped$/i.test(clean)) {
    return {
      headline: 'Run stopped before completion',
      detail: 'This lane was cancelled before finishing its response.',
      hint: 'Click Retry to run just this model again without disturbing the other lanes.'
    }
  }
  if (/401|403|api.?key|unauthorized/i.test(clean)) {
    return {
      headline: 'OpenRouter authentication or guardrail rejection',
      detail: clean,
      hint: 'Check OPENROUTER_API_KEY in Settings or your OpenRouter workspace key guardrails.'
    }
  }
  if (/429|rate limit/i.test(clean)) {
    return {
      headline: 'Rate limited by upstream provider',
      detail: clean,
      hint: 'Wait a few seconds and click Retry on this lane.'
    }
  }
  return { headline: 'Model request failed', detail: clean }
}

/** Builds a concise, objective evaluation prompt for one-click AI Judge comparison across completed lanes. */
export function buildJudgePrompt(userPrompt: string, systemPrompt: string, lanes: readonly ArenaMetricLane[]): string {
  const done = lanes.filter(l => l.status === 'done' && l.text.trim())
  const sections = done.map((l, idx) => {
    const short = l.model.split('/').pop() || l.model
    const stats = [
      l.elapsedMs !== undefined ? `Total ${fmtDuration(l.elapsedMs)}` : '',
      l.ttftMs !== undefined ? `TTFT ${fmtDuration(l.ttftMs)}` : '',
      l.costUsd !== undefined ? `Cost $${l.costUsd.toFixed(4)}` : '',
      l.completionTokens !== undefined ? `${l.completionTokens} out tok` : ''
    ].filter(Boolean).join(' · ')
    return `### Model ${idx + 1}: ${short} (${l.model})\nMetrics: ${stats || 'n/a'}\n\n${l.text.trim().slice(0, 6000)}`
  }).join('\n\n---\n\n')

  return [
    'Evaluate the model responses below objectively against the original prompt. Be direct, evidence-grounded, and concise.',
    '',
    'Output these exact Markdown sections:',
    '1. **Scorecard Table** (Model | Accuracy | Reasoning | Clarity | Conciseness | Overall /10)',
    '2. **Key Differences** (3–5 concrete bullets comparing where outputs diverged)',
    '3. **Verdict** (Which model won for this prompt, and whether the speed/cost tradeoff favors another model)',
    '',
    systemPrompt.trim() ? `## System Instruction\n${systemPrompt.trim()}\n` : '',
    `## Original Prompt\n${userPrompt.trim()}`,
    '',
    '## Model Responses',
    sections
  ].filter(Boolean).join('\n')
}

/** Generates a complete Markdown benchmark report suitable for clipboard export or Notes-Vault archival. */
export function buildComparisonReportMarkdown(opts: {
  prompt: string
  system?: string
  lanes: readonly ArenaMetricLane[]
  judgeAnalysis?: string | null
  judgeModel?: string | null
}): string {
  const now = new Date().toISOString().replace('T', ' ').slice(0, 19)
  const rows = opts.lanes.map(l => {
    const short = l.model.split('/').pop() || l.model
    const ttft = l.ttftMs !== undefined ? fmtDuration(l.ttftMs) : '—'
    const total = l.elapsedMs !== undefined ? fmtDuration(l.elapsedMs) : '—'
    const tps = l.tokensPerSec !== undefined ? `${l.tokensPerSec} tok/s` : '—'
    const tok = l.promptTokens !== undefined || l.completionTokens !== undefined
      ? `${l.promptTokens ?? 0} / ${l.completionTokens ?? 0}${l.reasoningTokens ? ` (${l.reasoningTokens} rsn)` : ''}`
      : '—'
    const cost = l.costUsd !== undefined ? `$${l.costUsd.toFixed(4)}` : '—'
    const prov = l.provider || '—'
    return `| ${short} | ${l.status} | ${ttft} | ${total} | ${tps} | ${tok} | ${cost} | ${prov} |`
  })

  const parts = [
    '# Model Lab Comparison Report',
    `Generated: ${now} UTC`,
    '',
    ...(opts.system?.trim() ? ['## System Instruction', '```text', opts.system.trim(), '```', ''] : []),
    '## Prompt',
    '```text',
    opts.prompt.trim(),
    '```',
    '',
    '## Execution Metrics',
    '| Model | Status | TTFT | Total | Throughput | Tokens (In / Out) | Cost | Provider |',
    '|---|---|---|---|---|---|---|---|',
    ...rows,
    '',
    '## Model Responses',
    ...opts.lanes.flatMap(l => [
      `### ${l.model}`,
      l.error ? `> Error: ${l.error}` : (l.text.trim() || '_No output._'),
      ''
    ])
  ]

  if (opts.judgeAnalysis?.trim()) {
    parts.push(`## AI Judge Analysis${opts.judgeModel ? ` (${opts.judgeModel})` : ''}`, '', opts.judgeAnalysis.trim(), '')
  }
  return parts.join('\n')
}
