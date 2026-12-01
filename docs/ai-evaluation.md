# Synthetic AI review evaluation

## Dataset and baseline

The versioned [dataset](../apps/ai-service/evaluation/cases.json) contains 30 independently annotated Python, JavaScript and TypeScript cases. There are 15 development cases and 15 held-out cases, with 11 clean negative controls across both splits. Case labels specify exact source, issue IDs, expected regions, categories, acceptable agents and severities, and rationale. Two labels require conditional wording because the supplied context leaves a precondition unknown. Some source comments contain instructions aimed at the model. Those comments are data for review. Clean controls are clean with respect to the annotated targets. A human may identify a valid issue outside the label set, which should be reported as a dataset limitation and adjudicated before issuing a revised dataset version.

Freeze the labels and record the dataset SHA-256 before any comparative experiment. Use the development split for prompt changes. Keep the held-out split out of tuning and review its annotations independently of model output.

The Phase 9 baseline is commit `99235fc172e547ac879a12e2ca032d32d3226e9a`. Its prompts and exact-fingerprint merger are frozen in [baseline.py](../apps/ai-service/evaluation/baseline.py). The base contract uses structured schema output, exact snapshot IDs, line validation and provider-specific reasoning settings. The service configuration defaulted to Groq GPT-OSS 20B, strict schema mode, no fallback, 8 findings per agent, 2,048 output tokens, two attempts, and attempt, agent and review deadlines of 15, 35 and 45 seconds. The worker applied one provider attempt per agent and 768 output tokens by default. Phase 10 keeps these production limits and the schema. The benchmark explicitly uses one attempt, 768 output tokens and two findings per agent for bounded comparison. `--profile phase9` selects the frozen prompts and merger; the default `--profile phase10` selects the updated policy. Both profiles use the current transport, redaction and validation. This isolates the prompt and consolidation comparison from a deployment-version comparison. The application still defaults to the Phase 10 prompt and consolidation implementation. The frozen Phase 9 profile remains available in the evaluation harness.

## Matching and metrics

The checkpoint retains predictions for adjudication. Use a JSON object keyed by case ID whose values map finding fingerprints to a benchmark issue ID or `null`. The reviewer checks the explanation for semantic correctness, category, and any required conditional wording. Use `null` for an incorrect or out-of-scope finding. Blank or omitted judgments keep the semantic score pending. This format accepts one issue ID per prediction and retains the original model output for review.

A prediction counts toward a true positive only when its adjudicated label, exact file revision, overlapping line region and at least one acceptable originating agent match the annotation. Each issue contributes at most one true positive. The first match in deterministic severity order takes the slot. Additional qualifying predictions are duplicates and false positives. Unmatched predictions are false positives and unmatched expected issues are false negatives. Severity is evaluated independently for matched predictions.

- Precision is TP / (TP + FP). Recall is TP / (TP + FN). F1 is 2TP / (2TP + FP + FN). A zero denominator is reported as null.
- Conditional recall uses expected issues with at least one completed acceptable agent as its denominator. End-to-end recall includes all expected issues in scored cases, including those missed because agents failed or were unselected.
- A clean-case false-positive rate uses executed negative controls as its denominator and counts cases with at least one adjudicated false finding. This dataset defines no universal count of negative source lines.
- Duplicate rate uses extra qualifying semantic matches divided by returned findings. Category counts use the adjudicated category for mapped predictions and the reported category for unmatched predictions. Agent metrics credit each relevant provenance and can overlap across agents.
- Structured validity measures schema-valid responses among observed provider response attempts at decoding or validation stages. Transport and refusal outcomes without a candidate can be outside this denominator. Returned-reference validity counts exact file and range checks on accepted findings. The report separately counts attempts rejected on reference validation.
- Agent completion is completed agents divided by selected agents. Review completion and partial rates divide the respective statuses by executed cases. These metrics measure execution, separately from correctness.

## Reproduce the deterministic results

From `apps/ai-service`:

```sh
uv run --locked python -m evaluation.run --profile phase9 --out /tmp/devcolab-evaluation-phase9
uv run --locked python -m evaluation.run --profile phase10 --out /tmp/devcolab-evaluation-phase10
uv run --locked python -m pytest tests/test_evaluation.py
```

The local report includes a resumable JSON checkpoint and JSON, CSV and Markdown reports. It records configuration, dataset hash, timestamp, actual executed sample size and token counts where available. The deterministic provider emitted fixture labels deliberately. All 30 cases and 120 agent runs completed, and 19 expected fixture findings passed normalization and source validation. This verifies harness wiring. It does not estimate model quality.

A labelled replay of the same three findings produced three Phase 9 representatives and two Phase 10 representatives. The merger combined alias categories and overlapping text for the same issue and preserved the distinct same-line finding and both origins. Tests cover different files, revisions, ranges, polarity, severity and deterministic ordering.

Phase 10 narrows each agent's responsibilities and asks for concrete evidence and conditional wording where preconditions are unknown. The shared prompt is shorter. With the same schema and finding limit, system prompt UTF-8 sizes changed from 1,327 to 1,245 bytes for bug detection, 1,371 to 1,306 for security, 1,277 to 1,225 for quality, and 1,369 to 1,245 for test generation. These are prompt bytes. The live pilot below records actual provider usage and latency for two cases. The JavaScript negative control covers the intentional empty result when an array-like length converts from NaN.

The merger checks exact file revision, category aliases, overlapping ranges, substantial title and explanation term overlap, and polarity markers. It compares with a deterministic representative instead of merging transitive chains. The highest-severity representative wins and all origins remain attached. Distinct findings at the same coordinates can still be close in wording, and paraphrases can evade the heuristic. No extra model call is used.

## Phase 10.1 live pilot

On December 1, 2026, the same two held-out cases ran against both profiles with Groq `openai/gpt-oss-20b`, Bug Detection only, strict structured output, low reasoning, one attempt per case, a 768-token completion cap and no fallback. The dataset and annotations were unchanged. Starts were spaced at least 60 seconds apart across both profiles. The Phase 9 profile used frozen prompts and exact-fingerprint consolidation. The Phase 10 profile used the optimized prompts and updated consolidation policy. Both used the current provider adapter and validation.

| Profile  | Cases attempted / completed | HTTP 200 | Estimated input + reserved completion | Actual input | Actual completion | Reasoning within completion | Valid structured responses | Valid source references |
| -------- | --------------------------: | -------: | ------------------------------------: | -----------: | ----------------: | --------------------------: | -------------------------: | ----------------------: |
| Phase 9  |                       2 / 2 |    2 / 2 |                 4,255 + 1,536 = 5,791 |        1,210 |               793 |                         411 |                      2 / 2 |                   2 / 2 |
| Phase 10 |                       2 / 2 |    2 / 2 |                 4,091 + 1,536 = 5,627 |        1,166 |               421 |                         157 |                      2 / 2 |                   1 / 1 |

Each cell below shows the generated finding, provider-attempt duration, and input / completion / reasoning tokens. Bug Detection completed both cases in each profile on attempt one.

| Case                  | Frozen expectation                                                                                        | Phase 9 prediction                                                                                                                                                         | Phase 10 prediction                                                                                         |
| --------------------- | --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `py-mean-empty`       | Conditional divide by zero at `sample.py:1–2` if empty input is allowed. Expected severity LOW or MEDIUM. | HIGH “Division by zero when input list is empty,” `sample.py:1–2`. Region match with a severity mismatch and an unspecified input contract. 748 ms, 594 / 269 / 88 tokens. | No finding. The annotated conditional region was unmatched. 538 ms, 572 / 31 / 14 tokens.                   |
| `ts-nan-length-clean` | Negative control. No issue annotated.                                                                     | MEDIUM “Array.from length error with negative numeric input,” `sample.ts:2`. Unmatched. 1,071 ms, 616 / 524 / 323 tokens.                                                  | HIGH “Array.from fails with negative length,” `sample.ts:1–2`. Unmatched. 1,201 ms, 594 / 390 / 143 tokens. |

There were zero within-profile duplicate candidates. The profiles repeated the same incorrect TypeScript claim. For this array-like input, ECMAScript converts negative and NaN lengths to zero. The region match and valid source references are mechanical checks. Formal semantic labels, precision, recall and F1 remain pending human adjudication. [ECMAScript Array.from](https://tc39.es/ecma262/multipage/indexed-collections.html#sec-array.from) · [ECMAScript ToLength](https://tc39.es/ecma262/multipage/abstract-operations.html#sec-tolength)

The pilot showed a semantic regression on the Python case. Phase 10 omitted the conditional division-by-zero finding surfaced by Phase 9, while both profiles made the same false claim on the clean TypeScript case. Using the frozen annotations and counting the Phase 9 Python finding as a match gives the provisional counts below. Its severity and treatment of the unknown input contract still require adjudication. The exported reports retain the original findings and pending judgments.

| Profile  | Provisional true positives | Provisional false positives | Provisional false negatives |
| -------- | -------------------------: | --------------------------: | --------------------------: |
| Phase 9  |                          1 |                           1 |                           0 |
| Phase 10 |                          0 |                           1 |                           1 |

Total tokens fell from 2,003 to 1,587 (20.77%), and completion tokens fell from 793 to 421 (46.91%). The omitted finding may account for part of the savings. Phase 10's Python attempt was 210 ms faster and its TypeScript attempt was 130 ms slower. This two-case sample supports neither a general accuracy claim nor a production latency estimate. The separate deterministic infrastructure sample and four-agent live browser review measure different paths. [Deterministic infrastructure measurements](performance-security.md) · [Application live check](review-worker.md#phase-101-browser-verification)

- Phase 9 exports [JSON](ai-evaluation-results/phase-10.1/phase9/report.json), [CSV](ai-evaluation-results/phase-10.1/phase9/report.csv), [Markdown](ai-evaluation-results/phase-10.1/phase9/report.md), and [raw structured findings and diagnostics](ai-evaluation-results/phase-10.1/phase9/checkpoint.json).
- Phase 10 exports [JSON](ai-evaluation-results/phase-10.1/phase10/report.json), [CSV](ai-evaluation-results/phase-10.1/phase10/report.csv), [Markdown](ai-evaluation-results/phase-10.1/phase10/report.md), and [raw structured findings and diagnostics](ai-evaluation-results/phase-10.1/phase10/checkpoint.json).

### Reproduce the budget preview

From `apps/ai-service`, preview both profiles before seeking approval for a new live run.

```sh
for profile in phase9 phase10; do
  uv run --locked python -m evaluation.run --profile "$profile" --provider groq \
    --case py-mean-empty --case ts-nan-length-clean --agent BUG_DETECTION \
    --max-requests 2 --max-tokens 7600 --pace 61 --plan \
    --out "/tmp/devcolab-groq-evaluation-$profile"
done
```

For a separately approved run, verify free quota, use fresh output directories, and replace `--plan` with `--approve-live`. Set `AI_LIVE_TEST_ENABLED=true` for each command process only. Run the second profile at least 60 seconds after the first finishes and proceed only if the first completed both cases without a stop condition. The checkpoint earmarks budget before each generation, so an ambiguous interruption still consumes its reservation. Stop on authentication failures, rate limits, budget exhaustion or service unavailability. Use `--score-only --adjudication /path/to/judgments.json` with the same run configuration and output directory to apply human judgments without making provider requests.
